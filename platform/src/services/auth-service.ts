// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import crypto from 'crypto';
import { createLogger, PLAN_TIERS, SYSTEM_ORG_ID, SYSTEM_ORG_SLUG, type PlanTier } from '@pipeline-builder/api-core';
import { isAdminOrgRole, type OrgRole } from '@pipeline-builder/api-core/wire-vocabulary';
import type { ClientSession } from 'mongoose';
import { DUPLICATE_CREDENTIALS, RESERVED_ORG_NAME, ONBOARDING_USER_NOT_FOUND, ONBOARDING_NO_ORG, ACCOUNT_EMAIL_UNVERIFIED, OAUTH_LINK_REQUIRES_SIGN_IN, SSO_SUPERADMIN_REFUSED } from './auth-errors.js';
import { seedDefaultRoles } from './roles-service.js';
import { deleteAllSlots, deleteSlot } from './session/session-store.js';
import { config } from '../config/index.js';
import { accessTokenVersion } from '../helpers/access-version.js';
import { isBootstrapSuperAdminEmail } from '../helpers/bootstrap-admin.js';
import { type OrgAuthority, resolveOrgAuthority } from '../helpers/org-authority.js';
import { toOrgId } from '../helpers/org-id.js';
import { publishSessionSlotRevocation, publishUserRevocation } from '../helpers/session-revocation.js';
import { User, Organization, UserOrganization, type UserDocument } from '../models/index.js';
import { withMongoTransaction } from '../utils/mongo-tx.js';

const logger = createLogger('auth-service');

/**
 * Tier for the platform's own system org: always `unlimited`.
 *
 * It used to be `enterprise` whenever billing was ON, "so it reconciles like a
 * normal high-tier org". But the system org is not a customer, and `enterprise`
 * is a SELLABLE tier with finite caps — so the platform's own org was metered
 * against limits someone might lower, and counted as a subscriber in anything
 * that aggregates orgs by tier.
 *
 * `unlimited` is the tier built for this. Its limits are hard-wired to -1 and
 * deliberately not env-overridable, STANDARD_TIERS excludes it so it is never
 * offered for sale, and it is already team-capable.
 *
 * Billing handles it without a special case, which is why this is safe with
 * billing ON: the `unlimited` plan is seeded precisely "so the tier→plan
 * mapping resolves, but never offered for sale" — priced 0/0 with every
 * feature, filtered out of GET /plans, and skipped by the provider-config
 * validation as "never sold". Entitlement sync resolves it like any other plan.
 *
 * Sysadmin capability never depended on this: feature-flags.ts grants sysadmins
 * everything regardless of tier. This only stops the system org being metered
 * and counted as a paying enterprise account.
 *
 * Single source for both the org row and the register() planId echo.
 */
function systemOrgTier(): PlanTier {
  return 'unlimited';
}

interface RegisterInput {
  username: string;
  email: string;
  password: string;
  organizationName?: string;
  planId?: string;
  /** Signing up from an invitation: join THAT org instead of creating one. */
  invitationToken?: string;
}

interface RegisterResult {
  sub: string;
  email: string;
  /** `owner` of the org this registration created; the invited role when it joined one. */
  role: OrgRole;
  organizationId: string;
  organizationName: string;
  /** The new org's plan. Absent when the account joined an existing org by invitation. */
  planId?: string;
  /** Set when the account was created by accepting an invitation (no org of its own was made). */
  /** Set when the registration ACCEPTED an invitation, with what that grant
   *  conferred — the Roles it named, and any dropped because the inviter's
   *  authority had lapsed. Carried so the `invitation.accept` audit this path
   *  writes records the same facts the other two accept paths do. */
  invitation?: { invitationId: string; role: string; grantedRoleIds?: string[]; droppedRoleIds?: string[] };
}

interface VerificationDispatch {
  /** Pre-hashed token to send via email link. The hash is what gets persisted; the raw token is what the user clicks. */
  rawToken: string;
  email: string;
  /** Pre-existing verified state — caller skips sending the email entirely if true. */
  alreadyVerified: boolean;
}

class AuthService {
  /**
   * Provision an owner org for a brand-new user inside an existing transaction:
   * create the Organization (applying the system-tenant fields when `isSystemOrg`),
   * the owner `UserOrganization` membership, set the user's `lastActiveOrgId`,
   * persist the user, and seed default permission Roles. Shared by `register`
   * (email) and `findOrCreateOAuthUser` (social/SSO) so the two provisioning
   * paths — including the security-sensitive system-org branch and its
   * billing-aware tier — can't drift. Caller is responsible for the reserved-
   * `system`-name authorization check before passing `isSystemOrg: true`.
   */
  private async provisionOwnerOrg(
    user: UserDocument,
    opts: { name: string; isSystemOrg: boolean; markOnboardingOrg?: boolean },
    session: ClientSession,
  ) {
    const orgData: Record<string, unknown> = {
      name: opts.isSystemOrg ? SYSTEM_ORG_SLUG : opts.name,
      owner: user._id,
    };
    if (opts.isSystemOrg) {
      // Seed the FULL tier preset so no quota falls back to a finite DEFAULT_TIER cap.
      const systemTier = systemOrgTier();
      orgData._id = SYSTEM_ORG_ID; // fixed well-known ObjectId
      orgData.slug = SYSTEM_ORG_SLUG;
      orgData.isSystem = true;
      orgData.tier = systemTier;
      orgData.quotas = { ...PLAN_TIERS[systemTier].limits };
    }

    const [org] = await Organization.create([orgData], { session });
    await UserOrganization.create(
      [{ userId: user._id, organizationId: org._id, role: 'owner' }],
      { session },
    );
    // `lastActiveOrgId` is typed `string`; stringify the ObjectId.
    user.lastActiveOrgId = String(org._id);
    // Pin the onboarding rename target to THIS provisioned org (social signup).
    if (opts.markOnboardingOrg) user.onboardingOrgId = String(org._id);
    await user.save({ session });
    // Seed default permission Roles. The system org also gets Super Admin, and
    // its first user joins Super Admin + Admin (→ isSuperAdmin), bootstrapping
    // platform admin without the env-var list.
    await seedDefaultRoles(org._id, user._id, { isSystemOrg: opts.isSystemOrg }, session);
    return org;
  }

  /**
   * Register a new user + organization + membership in a single Mongo transaction.
   * The org name normalizes (trims, falls back to username); when it equals
   * 'system' (case-insensitive), the org is created with the system tier
   * + unlimited quotas + the literal `system` _id.
   *
   * Throws `DUPLICATE_CREDENTIALS` if email or username is already taken.
   */
  async register(input: RegisterInput): Promise<RegisterResult> {
    // The invitee's inviter is mailed AFTER this transaction commits, never from
    // inside it: `session.withTransaction` retries transient errors by re-running
    // the body, so a send from in there goes out once per attempt and a terminal
    // failure announces a registration that rolled back. Assigned per attempt —
    // a failed attempt throws before reaching the flush, so no stale notice can
    // escape.
    let notifyAccepted: (() => void) | undefined;
    // The generic is PINNED. Returning the call directly used to let the
    // method's own return type flow into the callback; capturing the result in
    // a const breaks that inference chain, and the union of the two branch
    // shapes widens `role` to `string`.
    const result = await withMongoTransaction<RegisterResult>(async (session) => {
      const { username, email, password, organizationName, planId, invitationToken } = input;

      const existing = await User.exists({
        $or: [{ email: email.toLowerCase() }, { username: username.toLowerCase() }],
      }).session(session);

      if (existing) {
        throw new Error(DUPLICATE_CREDENTIALS);
      }

      // Signing up from an invitation joins the INVITING org — and creates no
      // org of its own. This path used to fall through to provisionOwnerOrg
      // below, so every invitee also became the owner of a personal org named
      // after their username (with that org's billing and compliance hooks),
      // while the invite was accepted separately. See acceptForRegistration.
      if (invitationToken) {
        const user = new User({ username, email, password });
        await user.save({ session });
        // Imported HERE, not at the top: a static import pulled invitation-service
        // (and through it the Invitation model, seats, roles and email) into every
        // module that imports auth-service — user-profile-service among them —
        // for a path only an invitation signup takes.
        const { invitationService } = await import('./invitation-service.js');
        const joined = await invitationService.acceptForRegistration(invitationToken, user, session);
        notifyAccepted = joined.notifyAccepted;
        return {
          sub: user._id.toString(),
          email: user.email,
          role: joined.role === 'admin' ? 'admin' : 'member',
          organizationId: joined.organizationId,
          organizationName: joined.organizationName,
          invitation: {
            invitationId: joined.invitationId,
            role: joined.role,
            ...(joined.grantedRoleIds && { grantedRoleIds: joined.grantedRoleIds }),
            ...(joined.droppedRoleIds && { droppedRoleIds: joined.droppedRoleIds }),
          },
        };
      }

      const trimmedOrgName = organizationName?.trim();
      const effectiveOrgName = trimmedOrgName && trimmedOrgName.length >= 2
        ? trimmedOrgName
        : username;

      const user = new User({ username, email, password });

      // The system tenant is identified by its well-known slug/name 'system'
      // (SYSTEM_ORG_SLUG); its `_id` is the fixed SYSTEM_ORG_ID ObjectId. Creating
      // it runs seedDefaultRoles({isSystemOrg:true}), which flags the creator
      // `isSuperAdmin` — a platform-wide grant. SECURITY: this MUST NOT be
      // reachable by an arbitrary self-serve registration (otherwise the first
      // anonymous POST /auth/register with organizationName:'system' mints a
      // platform superadmin, since mongodb-init doesn't pre-seed the system org).
      // Reserve the name: only an operator-authorized email
      // (BOOTSTRAP_SUPERADMIN_EMAILS) may create/join it; any other caller is
      // rejected outright — they may not create the system org NOR a normal org
      // literally named 'system' (which isSystemOrgId() would misclassify by name).
      const wantsSystemOrg = effectiveOrgName.toLowerCase() === SYSTEM_ORG_SLUG;
      const isSystemOrg = wantsSystemOrg && isBootstrapSuperAdminEmail(email);
      if (wantsSystemOrg && !isSystemOrg) {
        throw new Error(RESERVED_ORG_NAME);
      }

      const org = await this.provisionOwnerOrg(user, { name: effectiveOrgName, isSystemOrg }, session);

      return {
        sub: user._id.toString(),
        email: user.email,
        role: 'owner',
        organizationId: String(org._id),
        organizationName: org.name,
        // For the system org, echo its tier as the plan — `unlimited`, which is
        // a real seeded plan, so the mapping resolves on the billing side.
        planId: isSystemOrg ? systemOrgTier() : (planId || 'developer'),
      };
    });
    notifyAccepted?.();
    return result;
  }

  /**
   * Persist the durable "paid-signup billing bootstrap still pending" marker on
   * an org (see Organization.pendingBillingPlanId). Called when the
   * fire-and-forget billing subscription couldn't be provisioned at signup, so
   * the reconcile pass retries it later — the paid-plan intent is never
   * silently lost.
   *
   * `firstAttemptAt` is kept once set (a re-mark never resets the marker's age,
   * the plan-not-found window or the Idempotency-Key); `attempts` accumulates.
   */
  async setPendingBillingPlan(
    orgId: string,
    planId: string,
    { firstAttemptAt, attempts }: { firstAttemptAt: Date; attempts: number },
  ): Promise<void> {
    await Organization.updateOne(
      { _id: toOrgId(orgId) },
      [{
        $set: {
          pendingBillingPlanId: planId,
          pendingBillingFirstAttemptAt: { $ifNull: ['$pendingBillingFirstAttemptAt', firstAttemptAt] },
          pendingBillingAttempts: { $add: [{ $ifNull: ['$pendingBillingAttempts', 0] }, attempts] },
        },
      }],
      { updatePipeline: true },
    );
  }

  /** Count one more provisioning attempt on a marked org (a reconcile pass that did not resolve it). */
  async recordPendingBillingAttempt(orgId: string): Promise<void> {
    await Organization.updateOne(
      { _id: toOrgId(orgId), pendingBillingPlanId: { $exists: true, $ne: null } },
      { $inc: { pendingBillingAttempts: 1 } },
    );
  }

  /** Clear the pending-billing marker (resolved: provisioned, refused, or never billable). */
  async clearPendingBillingPlan(orgId: string): Promise<void> {
    await Organization.updateOne(
      { _id: toOrgId(orgId) },
      { $unset: { pendingBillingPlanId: '', pendingBillingFirstAttemptAt: '', pendingBillingAttempts: '' } },
    );
  }

  /**
   * List orgs carrying a pending-billing marker (for the reconcile pass). Sparse
   * lookup against the `pendingBillingPlanId` index — empty on the common no-op.
   *
   * BOUNDED + ordered: returns at most `limit` orgs, OLDEST first attempt first,
   * so a single pass can't walk an unbounded backlog serially and overlap the
   * next interval. Any leftovers are picked up (still oldest-first) on the
   * following pass. `isTeam`: the org has since been moved under a parent, and
   * billing lives at the root.
   */
  async listPendingBillingOrgs(limit?: number): Promise<Array<{
    orgId: string; planId: string; firstAttemptAt: Date; attempts: number; isTeam: boolean;
  }>> {
    const query = Organization.find({ pendingBillingPlanId: { $exists: true, $ne: null } })
      .select('_id pendingBillingPlanId pendingBillingFirstAttemptAt pendingBillingAttempts parentOrgId')
      .sort({ pendingBillingFirstAttemptAt: 1 });
    if (limit && limit > 0) query.limit(limit);
    const orgs = await query.lean();
    return orgs.map((o) => ({
      orgId: String(o._id),
      planId: String(o.pendingBillingPlanId),
      // A marker with no first-attempt time reads as "now": it starts its
      // windows fresh rather than looking decades old.
      firstAttemptAt: o.pendingBillingFirstAttemptAt instanceof Date ? o.pendingBillingFirstAttemptAt : new Date(),
      attempts: typeof o.pendingBillingAttempts === 'number' ? o.pendingBillingAttempts : 0,
      isTeam: !!o.parentOrgId,
    }));
  }

  /** How many orgs carry a pending-billing marker, and the oldest first attempt among them (null when none). */
  async pendingBillingStats(): Promise<{ count: number; oldestFirstAttemptAt: Date | null }> {
    const filter = { pendingBillingPlanId: { $exists: true, $ne: null } };
    const count = await Organization.countDocuments(filter);
    if (count === 0) return { count: 0, oldestFirstAttemptAt: null };
    const oldest = await Organization.findOne(filter)
      .sort({ pendingBillingFirstAttemptAt: 1 })
      .select('pendingBillingFirstAttemptAt')
      .lean();
    const at = (oldest as { pendingBillingFirstAttemptAt?: unknown } | null)?.pendingBillingFirstAttemptAt;
    return { count, oldestFirstAttemptAt: at instanceof Date ? at : null };
  }

  /** Whether the org is a team (has a parent). Billing lives at the root, so a team is never billed. */
  async isTeamOrg(orgId: string): Promise<boolean> {
    return !!(await Organization.exists({ _id: toOrgId(orgId), parentOrgId: { $nin: [null, ''] } }));
  }

  /** Record that billing refused the plan chosen at signup (see Organization.billingSetupRefusedAt). */
  async recordBillingSetupRefused(orgId: string, reason: string): Promise<void> {
    await Organization.updateOne(
      { _id: toOrgId(orgId) },
      { $set: { billingSetupRefusedAt: new Date(), billingSetupRefusedReason: reason } },
    );
  }

  /** Clear a refusal record (a later provisioning succeeded). */
  async clearBillingSetupRefused(orgId: string): Promise<void> {
    await Organization.updateOne(
      { _id: toOrgId(orgId) },
      { $unset: { billingSetupRefusedAt: '', billingSetupRefusedReason: '' } },
    );
  }

  /**
   * Resolve a User by email-or-username + verify the password.
   * Returns null on no-match or wrong password (controller responds 401).
   */
  async findByCredentials(identifier: string, password: string) {
    // `+isSuperAdmin` is needed because the schema marks the field
    // `select: false`; without an explicit opt-in the JWT issued from
    // this user object would never carry the sysadmin claim and a real
    // super-admin would silently lose privileges on login.
    const user = await User.findOne({
      $or: [{ email: identifier.toLowerCase() }, { username: identifier.toLowerCase() }],
    }).select('+password +isSuperAdmin');

    if (!user || !(await user.comparePassword(password))) return null;
    return user;
  }

  /**
   * Resolve a sign-in identifier (email or username) to the account it names,
   * WITHOUT a password — for the failed-login audit only, so a guess against a
   * real account is filed against that account and its org. Never used to
   * decide anything a caller sees.
   */
  async resolveIdentifier(identifier: string): Promise<{ userId: string; orgId?: string } | null> {
    const user = await User.findOne({
      $or: [{ email: identifier.toLowerCase() }, { username: identifier.toLowerCase() }],
    }).select('_id lastActiveOrgId').lean<{ _id: { toString(): string }; lastActiveOrgId?: { toString(): string } | null }>();
    if (!user) return null;
    return { userId: user._id.toString(), ...(user.lastActiveOrgId ? { orgId: user.lastActiveOrgId.toString() } : {}) };
  }

  /**
   * Load a user for token (re)issue. `+isSuperAdmin` because the schema marks it
   * `select: false` and the reissued access token must carry the real flag —
   * without it every refresh would silently downgrade a sysadmin.
   */
  async findForTokenIssue(userId: string) {
    return User.findById(userId).select('+isSuperAdmin');
  }

  /**
   * Sign one device out: drop its refresh-session slot. Other devices keep
   * their sessions. Used on logout and when a rotated refresh token is reused
   * (the slot is presumed stolen).
   */
  async revokeRefreshSession(userId: string, sessionId: string): Promise<void> {
    await deleteSlot(userId, sessionId);
    // The slot's live access token dies with it: platform's requireAuth checks
    // the slot; every other service reads `revoke:sid:<sid>`.
    await publishSessionSlotRevocation(sessionId);
  }

  /**
   * Sign out everywhere: bump tokenVersion (every outstanding access and refresh
   * token is rejected, and every slot opened at the old version is dead) and
   * drop every refresh-session slot. Returns the versions the bump produced
   * (`null` when the user is gone).
   */
  async invalidateAllSessions(userId: string): Promise<{ tokenVersion: number; claimsVersion: number } | null> {
    const updated = await User.findOneAndUpdate(
      { _id: userId },
      { $inc: { tokenVersion: 1 } },
      { returnDocument: 'after', projection: { tokenVersion: 1, claimsVersion: 1 } },
    ).lean();
    await deleteAllSlots(userId);
    // Post-commit: publish the version THIS bump produced so the stateless
    // services reject outstanding tokens immediately (best-effort).
    if (!updated) return null;
    await publishUserRevocation(userId, accessTokenVersion(updated));
    return { tokenVersion: updated.tokenVersion ?? 0, claimsVersion: updated.claimsVersion ?? 0 };
  }

  /**
   * Verify the user may work inside the target org. Authority is an active
   * membership there OR admin authority inherited from an ancestor org (a parent
   * admin opening one of its teams) — the one rule in helpers/org-authority.ts
   * that token issuance applies too, so the switch and the token it produces
   * can't disagree. Nothing is written to the team's roster for inherited
   * authority.
   *
   * Writes NOTHING: the caller still has gates to apply (`team_access:open` for
   * an inherited switch, the org's MFA requirement at re-issue), and
   * `lastActiveOrgId` is where the next sign-in lands — set by
   * {@link setLastActiveOrg} only once the switch has actually happened.
   *
   * Returns the user (with tokenVersion selected for re-issuing tokens) plus the
   * resolved authority on success, or null when the caller holds none there or
   * the org is soft-deleted.
   */
  async resolveSwitchTarget(userId: string, organizationId: string): Promise<{ user: UserDocument; authority: OrgAuthority } | null> {
    const authority = await resolveOrgAuthority(userId, organizationId);
    if (!authority) return null;

    // Refuse to make a SOFT-DELETED (tombstoned) org the active one — mirrors
    // the token chokepoint (`resolveMembership`), which won't scope a token to a
    // dying org.
    const org = await Organization.findById(toOrgId(organizationId)).select('deletedAt').lean();
    if (!org || (org as { deletedAt?: Date | null }).deletedAt) return null;

    // `+isSuperAdmin` — switching orgs reissues a JWT and must preserve
    // the sysadmin claim. Schema marks the field `select: false`.
    const user = await User.findById(userId).select('+isSuperAdmin');
    return user ? { user, authority } : null;
  }

  /** Record the org the user's next sign-in opens in — after a completed switch. */
  async setLastActiveOrg(userId: string, organizationId: string): Promise<void> {
    await User.updateOne({ _id: userId }, { $set: { lastActiveOrgId: organizationId } });
  }

  /**
   * Generate + persist an email-verification token for the user. Returns
   * the raw token (caller emails it to the user) or marks already-verified.
   */
  async createVerificationToken(userId: string): Promise<VerificationDispatch | null> {
    const user = await User.findById(userId).select('+emailVerificationToken +emailVerificationExpires');
    if (!user) return null;

    if (user.isEmailVerified) {
      return { rawToken: '', email: user.email, alreadyVerified: true };
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    user.emailVerificationToken = crypto.createHash('sha256').update(rawToken).digest('hex');
    user.emailVerificationExpires = new Date(Date.now() + config.auth.verificationTokenTtlMs);
    await user.save();

    return { rawToken, email: user.email, alreadyVerified: false };
  }

  /**
   * OAuth login flow: find a user by their provider ID, fall back to
   * email-match (linking the OAuth account in that case), or auto-create
   * a fresh user with a personal org. Username generation strips
   * non-`[a-z0-9_-]` from the OAuth-supplied name/email and probes for
   * the first un-taken `<base><n>` form so concurrent OAuth registrations
   * don't collide.
   */
  async findOrCreateOAuthUser(
    providerName: string,
    userInfo: { id: string; email: string; name?: string; picture?: string },
    opts: {
      markOnboarding?: boolean;
      /** Set by the SSO callback: the id_token's issuer. The subject is matched
       *  only together with it, and platform administrators are refused. The
       *  caller must already have checked the org's authority over the ASSERTED
       *  email; `assertTrusted` is that same check, run again on the email of
       *  the account a subject match lands on. */
      sso?: { issuer: string; assertTrusted: (email: string) => Promise<void> };
    } = {},
  ) {
    const sso = opts.sso;
    const refuseSuperAdmin = <T extends { isSuperAdmin?: boolean }>(u: T): T => {
      if (sso && u.isSuperAdmin) throw new Error(SSO_SUPERADMIN_REFUSED);
      return u;
    };

    // `+isSuperAdmin` opts in to a schema field with `select: false`; the
    // returned user feeds JWT issuance and must carry the real flag.
    const byOAuth = await User.findOne({
      [`oauth.${providerName}.id`]: userInfo.id,
      ...(sso ? { [`oauth.${providerName}.issuer`]: sso.issuer } : {}),
    }).select('+isSuperAdmin');
    if (byOAuth) {
      refuseSuperAdmin(byOAuth);
      // The issuer is not proof of WHICH org's IdP signed: a SAML entity id is
      // whatever an admin typed, and a generic OIDC discovery document claims any
      // issuer it likes, so a second org can present another org's issuer plus a
      // victim's subject and an email at a domain it DID verify. The account a
      // subject match lands on must therefore be one THIS org has authority over
      // too — the check the caller ran on the asserted email, on the stored one.
      if (sso && byOAuth.email.toLowerCase() !== userInfo.email.toLowerCase()) await sso.assertTrusted(byOAuth.email);
      return byOAuth;
    }

    const byEmail = await User.findOne({ email: userInfo.email.toLowerCase() }).select('+isSuperAdmin');
    if (byEmail) {
      refuseSuperAdmin(byEmail);
      // Hardening: only auto-link a (provider-verified) social identity onto a
      // pre-existing account when that account's OWN email is verified. An
      // UNVERIFIED pre-existing account is an unproven email claim — silently
      // linking would let someone who plants an unverified password account on a
      // victim's address get the victim signed into it on their first social
      // login. Reject instead; the victim verifies (or resets) their existing
      // account first, then links. Verified accounts link seamlessly as before.
      if (!byEmail.isEmailVerified) throw new Error(ACCOUNT_EMAIL_UNVERIFIED);
      // Never auto-link a SOCIAL provider onto an account protected by a second
      // factor (authenticator app or passkey): the provider identity would then
      // sign in on its own, standing in for the factor the person set up. They
      // sign in the way they already can. (SSO links are the org's decision —
      // the caller has checked its DNS-verified authority over the address.)
      if (!sso) {
        const { loadSignInMethods } = await import('../helpers/sign-in-methods.js');
        const methods = await loadSignInMethods(String(byEmail._id));
        if (methods.hasTotp || methods.passkeyCount > 0) throw new Error(OAUTH_LINK_REQUIRES_SIGN_IN);
      }
      await User.updateOne({ _id: byEmail._id }, {
        $set: { [`oauth.${providerName}`]: { id: userInfo.id, email: userInfo.email, name: userInfo.name, picture: userInfo.picture, issuer: sso?.issuer, linkedAt: new Date() } },
      });
      return byEmail;
    }

    const baseUsername = (userInfo.name || userInfo.email.split('@')[0])
      .toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30);
    let username = baseUsername;
    let suffix = 1;
    // The OAuth-created org's name is derived from `username`. SECURITY: reserve
    // the well-known `system` slug so a federated identity that normalizes to
    // 'system' can never auto-create/claim the privileged system org (which would
    // flag the user `isSuperAdmin`). Unless the email is operator-authorized
    // (BOOTSTRAP_SUPERADMIN_EMAILS), treat 'system' as unavailable — the probe
    // loop folds it to a namespaced `system<n>`, so the privileged branch below
    // stays unreachable for self-serve callers.
    const emailAuthorizedForSystemOrg = isBootstrapSuperAdminEmail(userInfo.email);
    while (
      await User.exists({ username })
      || (username.toLowerCase() === SYSTEM_ORG_SLUG && !emailAuthorizedForSystemOrg)
    ) {
      username = `${baseUsername}${suffix++}`;
    }

    // BUILT inside the transaction body, once per attempt: the body may be re-run
    // on a transient error, and re-saving a document an aborted attempt already
    // saved can be treated as an update of a row that never committed.
    const buildUser = () => new User({
      username,
      email: userInfo.email.toLowerCase(),
      isEmailVerified: true,
      // First social signup collected no org name / plan, so flag the user for
      // the onboarding screen. SSO callers pass `markOnboarding: false` — their
      // users sign in to an enforced org, not a self-named personal one.
      needsOnboarding: opts.markOnboarding !== false,
      tokenVersion: 0,
      oauth: { [providerName]: { id: userInfo.id, email: userInfo.email, name: userInfo.name, picture: userInfo.picture, issuer: sso?.issuer, linkedAt: new Date() } },
    });

    // Auto-create personal org + owner membership + default Roles in a single
    // transaction (mirrors register()): a partial apply would leave an org with
    // no owner membership or no permission Roles. `save()` happens inside the
    // tx so the whole identity lands atomically.
    let newUser!: UserDocument;
    await withMongoTransaction(async (session) => {
      newUser = buildUser();
      // Same well-known-slug handling as register() (via the shared helper): if
      // the derived org name is 'system', create it as the system tenant. The
      // username-probe loop above already folded 'system' to a namespaced form
      // for any non-operator-authorized email, so this can only be true for an
      // operator-authorized bootstrap identity.
      const isSystemOrg = username.toLowerCase() === SYSTEM_ORG_SLUG;
      // Pin the onboarding rename target only for the social-signup path (same
      // condition as needsOnboarding); SSO/system paths don't rename later.
      await this.provisionOwnerOrg(newUser, { name: username, isSystemOrg, markOnboardingOrg: opts.markOnboarding !== false }, session);
    });

    return newUser;
  }

  /**
   * Finish first-run onboarding for a social-signup user: optionally rename the
   * auto-created personal org, then clear `needsOnboarding`. Plan provisioning
   * (billing) is fire-and-forget in the controller, mirroring register().
   *
   * This is a FIRST-RUN endpoint, not a general rename route — it no-ops once the
   * user is already onboarded (the canonical rename is `PATCH /organization/:id
   * /identity` behind the full `org_settings:write` guard). Only the org owner/admin
   * may rename; a mere member's rename is skipped (the flag still clears so the
   * user isn't stuck). Idempotent.
   *
   * The rename is a direct `org.save()`: the model's `pre('validate')` hook
   * regenerates + de-duplicates the slug, so — exactly like register() —
   * duplicate org NAMES are allowed (only slugs are unique). The reserved
   * `system` name is refused for non-operator emails, matching register() /
   * findOrCreateOAuthUser.
   *
   * Throws `ONBOARDING_USER_NOT_FOUND` / `ONBOARDING_NO_ORG` / `RESERVED_ORG_NAME`.
   */
  async completeOnboarding(
    userId: string,
    input: { organizationName?: string } = {},
  ): Promise<{ organizationId: string; organizationName: string }> {
    const user = await User.findById(userId);
    if (!user) throw new Error(ONBOARDING_USER_NOT_FOUND);
    // Rename the org auto-provisioned at signup — NOT whatever `lastActiveOrgId`
    // is now (the user may have switched active org before finishing onboarding).
    const orgId = user.onboardingOrgId || user.lastActiveOrgId;
    if (!orgId) throw new Error(ONBOARDING_NO_ORG);

    const org = await Organization.findById(orgId);
    if (!org) throw new Error(ONBOARDING_NO_ORG);

    // First-run only: once onboarded, return the current org unchanged so this
    // can't be used as an alternate, less-guarded org-rename route.
    if (!user.needsOnboarding) {
      return { organizationId: orgId, organizationName: org.name };
    }

    const desired = input.organizationName?.trim();
    if (desired && desired !== org.name) {
      // Reserve the well-known `system` name for operator-authorized emails only
      // — the same invariant register()/findOrCreateOAuthUser enforce, so a
      // personal org can't be renamed to `system` (which isSystemOrgId matches
      // by name, misclassifying the tenant).
      if (desired.toLowerCase() === SYSTEM_ORG_SLUG && !isBootstrapSuperAdminEmail(user.email)) {
        throw new Error(RESERVED_ORG_NAME);
      }
      const membership = await UserOrganization
        .findOne({ userId: user._id, organizationId: orgId, isActive: true })
        .select('role').lean();
      if (isAdminOrgRole(membership?.role)) {
        // Direct save: the pre('validate') hook regenerates + de-duplicates the
        // slug, so duplicate names are accepted (parity with register()).
        org.name = desired;
        await org.save();
      }
    }

    user.needsOnboarding = false;
    await user.save();

    return { organizationId: orgId, organizationName: org.name };
  }

  /**
   * Look up a user by the hash of the supplied verification token, mark
   * them verified, and clear the token fields. Returns the user on
   * success, null when the token is invalid or expired.
   */
  async verifyEmailWithToken(rawToken: string) {
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    const user = await User.findOne({
      emailVerificationToken: hashedToken,
      emailVerificationExpires: { $gt: new Date() },
    }).select('+emailVerificationToken +emailVerificationExpires');

    if (!user) return null;

    user.isEmailVerified = true;
    user.emailVerificationToken = undefined;
    user.emailVerificationExpires = undefined;
    await user.save();
    logger.info('Email verified', { userId: user._id.toString(), email: user.email });
    return user;
  }

  /**
   * Directly mark a user's email verified WITHOUT the token round-trip — used by
   * the admin/superadmin self-verify action so a privileged operator can skip the
   * resend + click-link flow (e.g. in an environment with no outbound email).
   * Idempotent; returns the user, or `null` when the id doesn't resolve.
   */
  async markEmailVerifiedById(userId: string) {
    const user = await User.findById(userId).select('+emailVerificationToken +emailVerificationExpires');
    if (!user) return null;
    if (!user.isEmailVerified) {
      user.isEmailVerified = true;
      user.emailVerificationToken = undefined;
      user.emailVerificationExpires = undefined;
      await user.save();
      logger.info('Email marked verified directly (admin self-verify)', {
        userId: user._id.toString(), email: user.email,
      });
    }
    return user;
  }
}

export const authService = new AuthService();
