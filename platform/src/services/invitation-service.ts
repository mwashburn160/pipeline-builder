// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger } from '@pipeline-builder/api-core';
import { isAdminOrgRole } from '@pipeline-builder/api-core/wire-vocabulary';
import mongoose from 'mongoose';
import { INV_ORG_NOT_FOUND, INV_UNAUTHORIZED, INV_ADMIN_REQUIRES_ADMIN, INV_ALREADY_MEMBER, INV_ALREADY_SENT, INV_MAX_REACHED, INV_SEAT_LIMIT, INV_INVITER_NOT_FOUND, INV_NOT_FOUND, INV_ACCEPTED, INV_EXPIRED, INV_REVOKED, INV_USER_NOT_FOUND, INV_EMAIL_MISMATCH, INV_OAUTH_NOT_ALLOWED, INV_EMAIL_NOT_ALLOWED, INV_NOT_PENDING } from './invitation-errors.js';
import { rolePermissionsFor } from './role-permissions.js';
import { assignBuiltinAdminRole, assignRoles, ensureBaselineRole, partitionAssignableRoles, recomputeUserOrgRole } from './roles-service.js';
import { config } from '../config/index.js';
import { GRANTABLE_ORG_ROLES, type GrantableOrgRole } from '../constants/member-roles.js';
import { INVITATION_STATUSES, INVITATION_TYPES, type InvitationStatus, type InvitationType } from '../constants/vocabulary.js';
import { resolveOrgAuthority } from '../helpers/org-authority.js';
import { isAncestorOrg } from '../helpers/org-hierarchy.js';
import { toOrgId } from '../helpers/org-id.js';
import { seatCapacityAvailable, seatCapacityStillWithinCap, withSeatGuard } from '../helpers/seats.js';
import { Invitation, type InvitationDocument, Organization, type OrganizationDocument, Role, User, type UserDocument, UserOrganization } from '../models/index.js';
import type { OAuthProviderName } from '../types/oauth-provider.js';
import { emailService } from '../utils/email.js';
import { generateInvitationToken, hashInvitationToken } from '../utils/invitation-token.js';
import { withMongoTransaction } from '../utils/mongo-tx.js';
import { escapeRegex } from '../utils/regex.js';

const logger = createLogger('invitation-service');

/** The refusal for an invitation that is no longer pending, by its status. */
const INVITATION_STATUS_ERROR: Record<Exclude<InvitationStatus, 'pending'>, string> = {
  accepted: INV_ACCEPTED,
  expired: INV_EXPIRED,
  revoked: INV_REVOKED,
};

interface SendInvitationInput {
  orgId: string;
  inviterId: string;
  /**
   * The caller may manage this org's invitations — `invitations:manage`, which
   * the route gate already proved, or ownership of the org.
   *
   * This used to be `inviterIsAdmin` and it was the ONLY check, which made
   * `invitations:manage` unusable: the route admitted the permission, the
   * service then demanded the coarse admin label, and every send by a holder
   * who was not an admin failed with INV_UNAUTHORIZED. The shipped `People
   * Manager` template grants exactly that permission and is deliberately not an
   * admin, so every invitation it sent was refused.
   */
  inviterCanManage: boolean;
  /**
   * The caller is an admin/owner — the CEILING for inviting an admin.
   *
   * Kept separate from the permission above: `invitations:manage` lets you
   * onboard people, it does not let you mint a peer who holds every
   * org-assignable permission. Mirrors the Role-assignment ceiling
   * (`assertActorMayAssignRole`), where only an admin may hand out the built-in
   * Admin Role.
   */
  inviterIsAdmin: boolean;
  email: string;
  role: GrantableOrgRole;
  /** Roles to assign on acceptance, already bounded by the inviter's ceiling. */
  roleIds?: string[];
  invitationType: InvitationType;
  allowedOAuthProviders?: OAuthProviderName[];
}

/**
 * What became of the invitation email.
 *
 * Three states, not a boolean, because the two failure shapes need different
 * words and `emailService.send` reports BOTH of them as success-ish: it returns
 * `true` when email is disabled (a deliberate no-op for deployments that run
 * without mail) and `false` only when a configured transport refused. A plain
 * boolean therefore said "sent" for an invitation nobody was ever going to
 * receive — the admin saw "Sent 1", the invitee got nothing, and the accept
 * link is not retrievable afterwards because the token never leaves the server
 * in a listing.
 */
export type InvitationDelivery = 'sent' | 'not-configured' | 'failed';

/**
 * Read `emailService.send`'s boolean against the deployment's mail config.
 *
 * `true` from a mail-less deployment means "skipped", not "delivered" — that
 * conflation is the whole bug this type exists to stop.
 */
function deliveryOf(sent: boolean): InvitationDelivery {
  if (!config.email.enabled) return 'not-configured';
  return sent ? 'sent' : 'failed';
}

interface SendInvitationResult {
  invitation: InvitationDocument;
  /** The plaintext token — for the accept link only. The row stores its hash. */
  token: string;
  delivery: InvitationDelivery;
}

/** Minimal, secret-free invitation facts the controllers surface into audit
 *  events. NEVER carries the invitation TOKEN — email + role + ids only. */
export interface InvitationAuditInfo {
  invitationId: string;
  organizationId: string;
  email: string;
  role: string;
  /**
   * The Roles the acceptance actually GRANTED, and the ones it dropped.
   *
   * Both belong in the audit trail because accepting an invitation that names
   * Roles IS a privilege grant, and the event recorded only the coarse role —
   * so a trail could say someone joined as a `member` while the same act had
   * handed them `Security Officer`. The dropped list matters just as much in the
   * other direction: it is the only durable record that the invitation promised
   * something the inviter had since lost the authority to give, which is a
   * question somebody WILL ask when the person cannot do the job.
   *
   * Ids, not names: an audit row must stay true after a Role is renamed.
   * Omitted entirely when the invitation named none.
   */
  grantedRoleIds?: string[];
  droppedRoleIds?: string[];
}

/** {@link InvitationAuditInfo} plus the id of the user who accepted — resolved
 *  server-side on the OAuth-accept path where there is no `req.user`. */
/**
 * What the inviter needs to be told, carried OUT of the accepting transaction
 * so the mail is sent once, after commit. See {@link InvitationService.processAcceptance}.
 */
interface AcceptNotice {
  inviterEmail: string;
  inviterUsername: string;
  inviteeUsername: string;
  orgName: string;
}

/** What `processAcceptance` resolved: the coarse role actually granted, and the
 *  invitation's named Roles it granted and dropped. */
interface AcceptedRoles {
  /** `member` when an ADMIN invitation's inviter no longer holds admin authority. */
  role: GrantableOrgRole;
  granted: string[];
  dropped: string[];
}

export interface InvitationAcceptResult extends InvitationAuditInfo {
  userId: string;
}

/** Id of a user reference after `.populate(path, 'username email')`: the user
 *  document, null when the account is gone, or the bare id if not populated. */
function refId(ref: unknown): string | undefined {
  if (ref == null) return undefined;
  if (typeof ref === 'object' && '_id' in ref) return String(ref._id);
  return String(ref);
}

/**
 * One row of the dashboard's invitation list.
 *
 * The listing used to hand back the lean documents as-is, so `invitedBy`
 * arrived as the populated `{ _id, username, email }` OBJECT where the client
 * declares a string id — rendered as text it crashed the page (React #31) —
 * and the row had `_id` but no `id`, which revoke/resend/selection key on.
 * References are flattened back to ids and the inviter's display name is
 * carried separately as `inviterName`.
 */
export function toInvitationListItem<T extends { _id: unknown; invitedBy?: unknown; acceptedBy?: unknown }>(inv: T) {
  const { _id, invitedBy, acceptedBy, ...rest } = inv;
  const inviter = invitedBy as { username?: string; email?: string } | null | undefined;
  return {
    ...rest,
    id: String(_id),
    invitedBy: refId(invitedBy) ?? '',
    inviterName: (typeof inviter === 'object' && (inviter?.username || inviter?.email)) || '',
    ...(acceptedBy != null && { acceptedBy: refId(acceptedBy) }),
  };
}

function getExpirationDate(): Date {
  return new Date(Date.now() + config.invitation.expirationDays * 24 * 60 * 60 * 1000);
}

/** The audit fields for an acceptance's Role grant, omitted when it named none. */
function roleAuditFields(roles: AcceptedRoles): Pick<InvitationAuditInfo, 'grantedRoleIds' | 'droppedRoleIds'> {
  return {
    ...(roles.granted.length > 0 && { grantedRoleIds: roles.granted }),
    ...(roles.dropped.length > 0 && { droppedRoleIds: roles.dropped }),
  };
}

class InvitationService {
  /**
   * Token validity check used by both accept paths. Marks expired invitations
   * as such on the way out (cheap GC). Throws INV_NOT_FOUND / INV_ACCEPTED /
   * INV_EXPIRED / INV_REVOKED.
   */
  private async validateToken(token: string, session: mongoose.ClientSession): Promise<InvitationDocument> {
    const invitation = await Invitation.findOne({ tokenHash: hashInvitationToken(token) }).session(session);
    if (!invitation) throw new Error(INV_NOT_FOUND);
    if (invitation.status !== 'pending') throw new Error(INVITATION_STATUS_ERROR[invitation.status]);
    if (invitation.isExpired()) {
      // Recorded OUTSIDE the accept transaction: the INV_EXPIRED throw below
      // aborts that transaction, so a write inside it was rolled back and the
      // row stayed 'pending' forever. Conditional on still-pending so it never
      // clobbers a concurrent accept/revoke.
      await Invitation.updateOne({ _id: invitation._id, status: 'pending' }, { $set: { status: 'expired' } });
      throw new Error(INV_EXPIRED);
    }
    return invitation;
  }

  /**
   * The INVITER's authority in the org right now, as the Role-assignment
   * ceiling at acceptance needs it: the admin label and the permission bundle.
   *
   * Read fresh rather than taken from a token claim, because the only token in
   * scope at acceptance belongs to the INVITEE — and a claim captured when the
   * invitation was written would be exactly the stale authority this
   * re-validation exists to catch.
   *
   * Resolved through `resolveOrgAuthority`, so a parent-org admin who invited
   * into one of its TEAMS (no membership row there) keeps the authority the
   * send was checked against. Reading the team's own membership row alone
   * found nothing for them, so every Role a team invitation named was dropped
   * at acceptance.
   */
  private async inviterAuthorityNow(
    inviterId: mongoose.Types.ObjectId,
    organizationId: mongoose.Types.ObjectId,
    session: mongoose.ClientSession,
  ): Promise<{ inOrg: boolean; isOrgAdmin: boolean; permissions: string[] }> {
    const authority = await resolveOrgAuthority(String(inviterId), String(organizationId));
    if (!authority) return { inOrg: false, isOrgAdmin: false, permissions: [] };
    return {
      inOrg: true,
      isOrgAdmin: isAdminOrgRole(authority.role),
      permissions: await rolePermissionsFor(String(inviterId), authority.permissionOrgIds, session),
    };
  }

  /** Common acceptance bookkeeping: create membership, set lastActiveOrgId, mark accepted, notify inviter. */
  private async processAcceptance(
    invitation: InvitationDocument,
    user: UserDocument,
    org: OrganizationDocument,
    acceptedVia: 'email' | OAuthProviderName,
    session: mongoose.ClientSession,
  ): Promise<{ notice: AcceptNotice | null; roles: AcceptedRoles }> {
    const invitedRoleIds = (invitation.roleIds ?? []).map(String);

    // The inviter's authority RIGHT NOW, read once for every re-validation below:
    // an invitation can sit pending for days, during which the person who sent it
    // may have lost the admin label, a permission, or the org relationship that
    // let them grant what it promises — the same window
    // `redeemImpersonationRequest` re-resolves for.
    const inviterDoc = await User.findById(invitation.invitedBy).select('+isSuperAdmin').session(session);
    const inviterIsSuperAdmin = (inviterDoc as { isSuperAdmin?: boolean } | null)?.isSuperAdmin === true;
    const inviterNow = await this.inviterAuthorityNow(invitation.invitedBy, org._id as mongoose.Types.ObjectId, session);

    // The invitation ITSELF is re-checked, not only the privileges it carries:
    // admitting anyone into the org is the authority `POST /invitation/send`
    // gated (the org's owner, or `invitations:manage`). An inviter who has
    // since been removed, deactivated, or stripped of that permission no longer
    // vouches for it, so a plain member invitation they sent must stop
    // admitting people too. A platform superadmin inviter keeps the standing
    // the send route gave them. Refused as revoked — which is what the
    // inviter's removal does to their pending invitations
    // (`revokePendingInvitationsBy`); this is the backstop for a lost authority
    // that revocation does not see (a permission change, an inherited
    // parent-org authority).
    const inviterIsOwner = !!inviterDoc && String((org as { owner?: unknown }).owner ?? '') === String(invitation.invitedBy);
    const inviterMayInvite = inviterIsSuperAdmin
      || (inviterNow.inOrg && (inviterIsOwner || inviterNow.permissions.includes('invitations:manage')));
    if (!inviterMayInvite) {
      logger.warn('Invitation refused at acceptance — the inviter no longer has authority to invite into the org', {
        invitationId: String(invitation._id),
        organizationId: String(org._id),
      });
      throw new Error(INV_REVOKED);
    }

    // The coarse ADMIN grant takes the same re-check the named Roles do (send
    // time required the inviter to be an admin): an admin invitation whose sender
    // has since been demoted or removed joins the invitee as a member.
    const memberRole: GrantableOrgRole = invitation.role === 'admin' && (inviterIsSuperAdmin || inviterNow.isOrgAdmin)
      ? 'admin'
      : 'member';
    if (invitation.role === 'admin' && memberRole === 'member') {
      logger.warn('Admin invitation accepted as member — the inviter no longer has admin authority', {
        invitationId: String(invitation._id),
        organizationId: String(org._id),
      });
    }
    await UserOrganization.create([{
      userId: user._id, organizationId: org._id, role: memberRole,
    }], { session });

    // Single-source RBAC: a role-less membership resolves to ZERO permissions, so
    // give EVERY membership the built-in Member Role floor. An ADMIN invitee ALSO
    // gets the built-in Admin Role so their effective PERMISSIONS match the coarse
    // role — setting `membership.role='admin'` alone yields coarse-admin/zero-perms
    // and is reverted by the next recomputeUserOrgRole. We assign Roles and let
    // recompute DERIVE the cached role (mirrors user-admin-service.createUser).
    await ensureBaselineRole(user._id, org._id, session);
    if (memberRole === 'admin') {
      await assignBuiltinAdminRole(user._id, org._id, session);
    }

    // The invitation's named Roles, RE-VALIDATED against the inviter's CURRENT
    // authority rather than trusted from send time. A Role that no longer passes
    // is DROPPED and recorded, not fatal: the invitee did nothing wrong, and
    // refusing their acceptance over their inviter's demotion is the worse
    // trade. They join with the coarse role either way.
    let grantedRoleIds: string[] = [];
    let droppedRoleIds: string[] = [];
    if (invitedRoleIds.length > 0) {
      const { eligible, rejected } = await partitionAssignableRoles(
        org._id as never,
        invitedRoleIds,
        { isSuperAdmin: inviterIsSuperAdmin, ...inviterNow },
        session,
      );
      grantedRoleIds = eligible.map(String);
      droppedRoleIds = rejected.map((r) => r.roleId);
      if (droppedRoleIds.length > 0) {
        logger.warn('Invitation Roles dropped at acceptance — the inviter no longer has the authority', {
          invitationId: String(invitation._id),
          organizationId: String(org._id),
          dropped: droppedRoleIds,
        });
      }
      await assignRoles(user._id, org._id, eligible, session);
    }

    if (memberRole === 'admin' || invitedRoleIds.length > 0) {
      await recomputeUserOrgRole(user._id, org._id, session);
    }

    if (!user.lastActiveOrgId) {
      user.lastActiveOrgId = String(org._id);
      await user.save({ session });
    }

    invitation.status = 'accepted';
    invitation.acceptedAt = new Date();
    invitation.acceptedBy = user._id;
    invitation.acceptedVia = acceptedVia;
    await invitation.save({ session });

    // Seat capacity is enforced at SEND time (a pending invite reserves a seat),
    // but a cap reduction (billing downgrade) between send and accept can leave
    // the account over its NEW cap as reserved invites accept — the one seat path
    // with neither a pre- nor post-write accept check. Re-count now, AFTER the
    // invite is flipped to 'accepted' (so this invitee's reservation is no longer
    // double-counted alongside their new membership) and abort the whole
    // acceptance tx if over cap. seatCapacityStillWithinCap counts DISTINCT member
    // userIds, so an invitee who already held a seat elsewhere isn't falsely
    // blocked.
    if (!(await seatCapacityStillWithinCap(String(org._id), session))) {
      throw new Error(INV_SEAT_LIMIT);
    }

    // The inviter's notification is RETURNED, not sent, because this runs
    // inside the caller's transaction. `session.withTransaction` RETRIES
    // transient errors (WriteConflict, TransientTransactionError) by re-running
    // the whole body — so a send from here goes out again on every attempt, and
    // a terminal failure at commit announces an acceptance that rolled back.
    // Neither is recoverable: mail is not transactional. `send()` above already
    // does it this way, mailing on the line AFTER its transaction closes; this
    // is the same rule applied to the path that reaches it one call deeper.
    const roles: AcceptedRoles = { role: memberRole, granted: grantedRoleIds, dropped: droppedRoleIds };

    const inviter = await User.findById(invitation.invitedBy).session(session);
    // A missing inviter costs the NOTICE, never the Role resolution — the grant
    // happened and has to be reportable either way.
    if (!inviter) return { notice: null, roles };
    return {
      notice: {
        inviterEmail: inviter.email,
        inviterUsername: inviter.username,
        inviteeUsername: user.username,
        orgName: org.name,
      },
      roles,
    };
  }


  /**
   * Mail the inviter that their invitation was accepted. Call only AFTER the
   * accepting transaction has committed — see {@link processAcceptance}.
   *
   * Fire-and-forget by design: the acceptance is already durable, and a mail
   * outage must not fail a join that succeeded.
   */
  private notifyAccepted(notice: AcceptNotice): void {
    emailService.sendInvitationAccepted(notice.inviterEmail, notice.inviterUsername, notice.inviteeUsername, notice.orgName)
      .catch(error => logger.error('Failed to send acceptance notification', { error }));
  }

  /**
   * Tombstone an invitation as accepted (status + acceptedAt/By/Via) without
   * creating a membership — used on the already-a-member path so the audit
   * trail still records the click. See the callers for why this write must
   * survive the transaction commit.
   */
  private async tombstoneAccepted(
    invitation: InvitationDocument,
    user: UserDocument,
    via: 'email' | OAuthProviderName,
    session: mongoose.ClientSession,
  ): Promise<void> {
    invitation.status = 'accepted';
    invitation.acceptedAt = new Date();
    invitation.acceptedBy = user._id;
    invitation.acceptedVia = via;
    await invitation.save({ session });
  }

  /**
   * Send a new invitation to an email. Validates ownership/admin-ship,
   * detects existing membership + pending invitations, enforces the
   * per-org pending cap, and triggers the invitation email. Wrapped in a
   * single Mongo transaction so half-completed sends can't leak rows.
   */
  async send(input: SendInvitationInput): Promise<SendInvitationResult> {
    // Minted once, outside the retryable transaction: only the hash is written,
    // and the plaintext goes into the emailed link (never the database).
    const { token, tokenHash } = generateInvitationToken();
    const { invitation, inviterName, organizationName, allowedOAuthProviders } = await withMongoTransaction(async (session) => {
      const org = await Organization.findById(toOrgId(input.orgId)).session(session);
      // Same rule as accept: a soft-deleted org or team takes no new members, so
      // an invitation into one could never be accepted.
      if (!org || (org as { deletedAt?: Date | null }).deletedAt) throw new Error(INV_ORG_NOT_FOUND);

      const isOwner = org.owner.toString() === input.inviterId;
      if (!isOwner && !input.inviterCanManage) {
        throw new Error(INV_UNAUTHORIZED);
      }
      // The ceiling, checked separately so a `invitations:manage` holder who is
      // not an admin gets "you may not invite an admin" rather than a blanket
      // refusal of a request that would have worked as a member invite.
      if (input.role === 'admin' && !isOwner && !input.inviterIsAdmin) {
        throw new Error(INV_ADMIN_REQUIRES_ADMIN);
      }

      const existingUser = await User.findOne({ email: input.email.toLowerCase() }).session(session);
      if (existingUser) {
        const existingMembership = await UserOrganization.findOne({
          userId: existingUser._id, organizationId: toOrgId(input.orgId),
        }).session(session);
        if (existingMembership) throw new Error(INV_ALREADY_MEMBER);
      }

      const existingInvitation = await Invitation.findOne({
        email: input.email.toLowerCase(),
        organizationId: toOrgId(input.orgId),
        status: 'pending',
      }).session(session);

      if (existingInvitation && !existingInvitation.isExpired()) {
        throw new Error(INV_ALREADY_SENT);
      }

      // Expire a stale (expired-but-still-pending) invite for this email up
      // front so it stops counting toward the pending / seat ceilings below
      // (otherwise a re-invite over-counts its own prior invite by one). Any
      // later throw rolls this back with the transaction.
      if (existingInvitation) {
        existingInvitation.status = 'expired';
        await existingInvitation.save({ session });
      }

      // Count only GENUINELY-LIVE pending invites toward the per-org cap.
      // Invitations expire lazily, so a `status:'pending'` row can outlive its
      // `expiresAt`; without the `expiresAt > now` guard an org whose invites
      // are never accepted would sit at its pending ceiling forever and be
      // unable to invite anyone new. (The same-email stale row is already
      // flipped to 'expired' just above; this guard covers OTHER emails' stale
      // rows. The reaper backstops the data self-healing.)
      const pendingCount = await Invitation.countDocuments({
        organizationId: toOrgId(input.orgId), status: 'pending', expiresAt: { $gt: new Date() },
      }).session(session);
      if (pendingCount >= config.invitation.maxPendingPerOrg) {
        throw new Error(INV_MAX_REACHED);
      }

      // Seat-limit enforcement — pooled at the account ROOT (a pending invite
      // always reserves a seat, so there is no already-seated shortcut).
      const created = await withSeatGuard({ orgId: input.orgId, session, errorCode: INV_SEAT_LIMIT }, async () => {
        const data: Record<string, unknown> = {
          email: input.email.toLowerCase(),
          organizationId: toOrgId(input.orgId),
          invitedBy: input.inviterId,
          role: input.role,
          tokenHash,
          expiresAt: getExpirationDate(),
          invitationType: input.invitationType,
        };
        // Already validated against the inviter's ceiling by the controller,
        // once for the whole batch; re-validated at acceptance.
        if (input.roleIds?.length) {
          data.roleIds = input.roleIds.map((id) => new mongoose.Types.ObjectId(id));
        }
        if (input.allowedOAuthProviders && input.invitationType !== 'email') {
          data.allowedOAuthProviders = input.allowedOAuthProviders;
        }

        const [invite] = await Invitation.create([data], { session });
        return invite;
      });

      const inviter = await User.findById(input.inviterId).session(session);
      if (!inviter) throw new Error(INV_INVITER_NOT_FOUND);

      // Return the fields the email needs; SEND it after commit (below). The send is
      // a non-idempotent side effect and must not run inside the retryable
      // transaction body — a commit-retry would otherwise re-send the invitation.
      return { invitation: created, inviterName: inviter.username, organizationName: org.name, allowedOAuthProviders: created.allowedOAuthProviders };
    });

    const emailSent = await emailService.sendInvitation({
      recipientEmail: input.email.toLowerCase(),
      inviterName,
      organizationName,
      invitationToken: token,
      expiresAt: invitation.expiresAt,
      role: input.role,
      invitationType: input.invitationType,
      allowedOAuthProviders,
    });

    return { invitation, token, delivery: deliveryOf(emailSent) };
  }

  /**
   * Accept an invitation as the currently-logged-in user. Verifies the
   * caller's email matches the invitee, that the OAuth/email accept method
   * is allowed by the invitation, and that they're not already a member.
   * Throws INV_USER_NOT_FOUND / INV_EMAIL_MISMATCH / INV_ALREADY_MEMBER /
   * etc. on the various failure cases.
   */
  async accept(token: string, userId: string, oauthProvider?: OAuthProviderName): Promise<InvitationAcceptResult> {
    // `alreadyMember` is set inside the tx and acted on AFTER commit. If we
    // threw INV_ALREADY_MEMBER from inside the tx body, withTransaction
    // would roll back the `invitation.status = 'accepted'` write — losing
    // the audit-trail tombstone we explicitly want to keep.
    let result: InvitationAcceptResult | null = null;
    // Reassigned on every transaction attempt, so a retry discards the previous
    // attempt's notice and only the committed one is ever mailed.
    let notice: AcceptNotice | null = null;
    let acceptedRoles: AcceptedRoles = { role: 'member', granted: [], dropped: [] };
    const alreadyMember = await withMongoTransaction(async (session) => {
      const invitation = await this.validateToken(token, session);

      const user = await User.findById(userId).session(session);
      if (!user) throw new Error(INV_USER_NOT_FOUND);

      // The provider is the CLIENT's claim (a request header), so it only counts
      // when the account really holds a linked identity at that provider. Taken
      // at its word, any signed-in invitee could name `google` and satisfy an
      // invitation restricted to Google sign-in — and the trail would record an
      // `acceptedVia` that never happened.
      if (oauthProvider) {
        if (!user.oauth?.[oauthProvider]?.id) throw new Error(INV_OAUTH_NOT_ALLOWED);
        if (!invitation.canAcceptViaOAuth(oauthProvider)) throw new Error(INV_OAUTH_NOT_ALLOWED);
      } else {
        if (!invitation.canAcceptViaEmail()) throw new Error(INV_EMAIL_NOT_ALLOWED);
      }

      if (user.email !== invitation.email) throw new Error(INV_EMAIL_MISMATCH);

      const org = await Organization.findById(invitation.organizationId).session(session);
      // A soft-deleted org (inside its restore window) is gone for joining: an
      // invitation minted before the delete must not re-populate it.
      if (!org || (org as { deletedAt?: Date | null }).deletedAt) throw new Error(INV_ORG_NOT_FOUND);

      const existingMembership = await UserOrganization.findOne({
        userId: user._id, organizationId: org._id,
      }).session(session);

      if (existingMembership) {
        // Tombstone the invitation as accepted so the audit trail records
        // the click, then signal the caller (outside the tx) to surface
        // INV_ALREADY_MEMBER without rolling back the status update.
        await this.tombstoneAccepted(invitation, user, oauthProvider || 'email', session);
        return true;
      }

      const outcome = await this.processAcceptance(invitation, user, org, oauthProvider || 'email', session);
      notice = outcome.notice;
      acceptedRoles = outcome.roles;
      // Facts the controller audits as `invitation.accept` (a privilege grant).
      // No token — email + role + ids only.
      result = {
        invitationId: String(invitation._id),
        organizationId: String(invitation.organizationId),
        email: invitation.email,
        role: acceptedRoles.role,
        ...roleAuditFields(acceptedRoles),
        userId,
      };
      return false;
    });

    if (alreadyMember) throw new Error(INV_ALREADY_MEMBER);
    if (notice) this.notifyAccepted(notice);
    return result!;
  }

  /**
   * Accept an invitation for an account BEING CREATED, inside the caller's
   * registration transaction (`authService.register` with an `invitationToken`).
   *
   * Signing up from an invite must join the INVITING org and nothing else. The
   * email/password path used to register first — which provisions a personal
   * org with the invitee as owner, plus its billing and compliance hooks — and
   * accept separately, so every invitee ended up owning an org they never asked
   * for. {@link acceptViaOAuth} already creates its new user with no org of its
   * own; this gives the email path the same shape.
   *
   * Same checks as {@link accept} (pending, unexpired, email-acceptable, the
   * invited email, a live org) and the same {@link processAcceptance}
   * bookkeeping. No already-member branch: the account did not exist a moment
   * ago. Any refusal — including the seat cap — throws and rolls the whole
   * registration back, so no account is left behind without its membership.
   *
   * @param user the new user, already saved in `session`.
   */
  async acceptForRegistration(
    token: string,
    user: UserDocument,
    session: mongoose.ClientSession,
  ): Promise<InvitationAcceptResult & { organizationName: string; notifyAccepted?: () => void }> {
    const invitation = await this.validateToken(token, session);
    if (!invitation.canAcceptViaEmail()) throw new Error(INV_EMAIL_NOT_ALLOWED);
    if (user.email !== invitation.email) throw new Error(INV_EMAIL_MISMATCH);

    const org = await Organization.findById(invitation.organizationId).session(session);
    if (!org || (org as { deletedAt?: Date | null }).deletedAt) throw new Error(INV_ORG_NOT_FOUND);

    // This method runs inside the CALLER's transaction (authService.register),
    // so it cannot mail after commit itself — the notice is handed up for the
    // caller to flush once its own transaction has committed.
    const { notice, roles } = await this.processAcceptance(invitation, user, org, 'email', session);
    return {
      ...roleAuditFields(roles),
      invitationId: String(invitation._id),
      organizationId: String(invitation.organizationId),
      organizationName: org.name,
      email: invitation.email,
      role: roles.role,
      userId: String(user._id),
      notifyAccepted: notice ? () => this.notifyAccepted(notice) : undefined,
    };
  }

  /**
   * Accept an invitation via OAuth, creating the User if they don't exist
   * yet (and linking the OAuth identity if they do). Used by the
   * /invitation/accept-oauth endpoint when the invitee comes through
   * an OAuth provider for the first time.
   */
  async acceptViaOAuth(
    token: string,
    oauthProvider: OAuthProviderName,
    oauthData: { id: string; email: string; name?: string; picture?: string },
  ): Promise<InvitationAcceptResult> {
    // Same already-member-after-commit pattern as `accept` — see comment there.
    let result: InvitationAcceptResult | null = null;
    // Same retry rule as `accept`: reassigned per attempt, mailed after commit.
    let notice: AcceptNotice | null = null;
    let acceptedRoles: AcceptedRoles = { role: 'member', granted: [], dropped: [] };
    const alreadyMember = await withMongoTransaction(async (session) => {
      const invitation = await this.validateToken(token, session);

      if (!invitation.canAcceptViaOAuth(oauthProvider)) throw new Error(INV_OAUTH_NOT_ALLOWED);
      if (oauthData.email.toLowerCase() !== invitation.email) throw new Error(INV_EMAIL_MISMATCH);

      // Same identity rules as social login (authService.findOrCreateOAuthUser):
      // match the provider identity first; only fall back to linking by email
      // when that existing account's OWN email is verified. An unverified
      // account is an unproven claim on the address — linking would sign its
      // planter into the invitee's identity.
      let user = await User.findOne({ [`oauth.${oauthProvider}.id`]: oauthData.id }).session(session);
      if (!user) {
        user = await User.findOne({ email: oauthData.email.toLowerCase() }).session(session);
        // Key must match ACCOUNT_EMAIL_UNVERIFIED in auth-service.ts (mapped to
        // 409 by OAUTH_ERROR_MAP, which the accept-oauth controller spreads in).
        if (user && !user.isEmailVerified) throw new Error('ACCOUNT_EMAIL_UNVERIFIED');
      }

      if (!user) {
        // The local part may already be someone's username; probe for a free one.
        const baseUsername = oauthData.email.split('@')[0].toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30) || 'user';
        let username = baseUsername;
        for (let suffix = 1; await User.exists({ username }).session(session); suffix += 1) {
          username = `${baseUsername}${suffix}`;
        }
        user = new User({
          email: oauthData.email.toLowerCase(),
          username,
          isEmailVerified: true,
          tokenVersion: 0,
          oauth: { [oauthProvider]: { id: oauthData.id, email: oauthData.email, name: oauthData.name, picture: oauthData.picture, linkedAt: new Date() } },
        });
        await user.save({ session });
      } else if (!user.oauth?.[oauthProvider as keyof typeof user.oauth]) {
        // Same rule as social login: never auto-link a provider onto an account
        // a second factor protects (key must match auth-errors.ts — mapped to 409
        // by OAUTH_ERROR_MAP, which the accept-oauth controller spreads in).
        const { loadSignInMethods } = await import('../helpers/sign-in-methods.js');
        const methods = await loadSignInMethods(String(user._id), session);
        if (methods.hasTotp || methods.passkeyCount > 0) throw new Error('OAUTH_LINK_REQUIRES_SIGN_IN');
        await User.findByIdAndUpdate(user._id, {
          $set: { [`oauth.${oauthProvider}`]: { id: oauthData.id, email: oauthData.email, name: oauthData.name, picture: oauthData.picture, linkedAt: new Date() } },
        }, { session });
      }

      const org = await Organization.findById(invitation.organizationId).session(session);
      // A soft-deleted org (inside its restore window) is gone for joining: an
      // invitation minted before the delete must not re-populate it.
      if (!org || (org as { deletedAt?: Date | null }).deletedAt) throw new Error(INV_ORG_NOT_FOUND);

      const existingMembership = await UserOrganization.findOne({
        userId: user._id, organizationId: org._id,
      }).session(session);

      if (existingMembership) {
        await this.tombstoneAccepted(invitation, user, oauthProvider, session);
        return true;
      }

      const outcome = await this.processAcceptance(invitation, user, org, oauthProvider, session);
      notice = outcome.notice;
      acceptedRoles = outcome.roles;
      // The accepting user is resolved/created server-side here (no `req.user`),
      // so surface their id for the controller's actor attribution.
      result = {
        invitationId: String(invitation._id),
        organizationId: String(invitation.organizationId),
        email: invitation.email,
        role: acceptedRoles.role,
        ...roleAuditFields(acceptedRoles),
        userId: String(user._id),
      };
      return false;
    });

    if (alreadyMember) throw new Error(INV_ALREADY_MEMBER);
    if (notice) this.notifyAccepted(notice);
    return result!;
  }

  /**
   * Public preview by token — also opportunistically marks the invitation
   * expired if the TTL has lapsed. Returns a partial-shape invitation with
   * `isValid` / `canAcceptVia*` derived for the frontend.
   */
  async getByToken(token: string) {
    const invitation = await Invitation.findOne({ tokenHash: hashInvitationToken(token) })
      .populate('organizationId', 'name slug')
      .populate('invitedBy', 'username');
    if (!invitation) return null;

    if (invitation.status === 'pending' && invitation.isExpired()) {
      // Conditional on the row still being the lapsed one this read saw, as in
      // `validateToken`: a resend that re-armed it meanwhile (new expiry, new
      // token) must not be clobbered to `expired` by a preview of the old link.
      await Invitation.updateOne(
        { _id: invitation._id, status: 'pending', expiresAt: { $lte: new Date() } },
        { $set: { status: 'expired' } },
      );
      invitation.status = 'expired';
    }

    return invitation;
  }

  /**
   * List invitations for an org with optional status / type / role filters, a
   * case-insensitive email `search`, and pagination. Populates the invitedBy +
   * acceptedBy user references for the dashboard's "who invited whom" UI.
   */
  async listForOrg(orgId: string, opts: {
    status?: string;
    invitationType?: string;
    role?: string;
    search?: string;
    offset: number;
    limit: number;
  }) {
    const query: Record<string, unknown> = { organizationId: toOrgId(orgId) };
    if ((INVITATION_STATUSES as readonly unknown[]).includes(opts.status)) {
      query.status = opts.status;
    }
    if ((INVITATION_TYPES as readonly unknown[]).includes(opts.invitationType)) {
      query.invitationType = opts.invitationType;
    }
    if ((GRANTABLE_ORG_ROLES as readonly unknown[]).includes(opts.role)) {
      query.role = opts.role;
    }
    // Email search — a case-insensitive substring match on the invitee address,
    // escaped so metacharacters can't change the query semantics (ReDoS/search
    // correctness), mirroring the member-roster search.
    if (opts.search && opts.search.trim()) {
      query.email = new RegExp(escapeRegex(opts.search.trim()), 'i');
    }

    const [invitations, total] = await Promise.all([
      Invitation.find(query)
        // The token is the invitation's bearer credential (anyone holding it can
        // accept); not even its hash leaves the server in a listing.
        .select('-tokenHash')
        .populate('invitedBy', 'username email')
        .populate('acceptedBy', 'username email')
        .sort({ createdAt: -1 })
        .skip(opts.offset)
        .limit(opts.limit)
        .lean(),
      Invitation.countDocuments(query),
    ]);

    // Resolve the named Roles to NAMES for the listing. The raw `roleIds` ride
    // along in the row (it spreads the document), but a review queue showing
    // opaque ObjectIds answers nothing — and "what will accepting this actually
    // grant?" is the question the queue exists to answer, now that an
    // invitation can confer more than the coarse word in its Role column.
    //
    // One extra read per page, for the ids on that page only, and skipped
    // entirely when no invitation on it names a Role.
    const wantedRoleIds = [...new Set(
      invitations.flatMap((inv) => ((inv as { roleIds?: unknown[] }).roleIds ?? []).map(String)),
    )];
    const roleNameById = new Map<string, string>();
    if (wantedRoleIds.length > 0) {
      const roles = await Role.find({ _id: { $in: wantedRoleIds }, organizationId: toOrgId(orgId) })
        .select('_id name').lean();
      for (const r of roles) roleNameById.set(String(r._id), String(r.name));
    }

    return {
      invitations: invitations.map((inv) => {
        const item = toInvitationListItem(inv);
        const ids = ((inv as { roleIds?: unknown[] }).roleIds ?? []).map(String);
        // A Role deleted since the invitation was sent resolves to nothing — the
        // acceptance would drop it too, so the queue must not promise it.
        const names = ids.map((id) => roleNameById.get(id)).filter((n): n is string => !!n);
        return { ...item, ...(names.length > 0 && { roleNames: names.sort() }) };
      }),
      total,
    };
  }

  /**
   * The invitation `invitationId` if the caller's org may manage it: one in
   * `actorOrgId` itself or in one of its teams — the same reach
   * `POST /invitation/send` grants with `targetOrgId`. Scoped to the actor's
   * own org alone, an invitation an admin sent into a team could be neither
   * revoked nor re-sent by them. Anything else reads as not found.
   */
  private async findManageable(
    invitationId: string,
    actorOrgId: string,
    extra: Record<string, unknown> = {},
  ): Promise<InvitationDocument> {
    if (!mongoose.isValidObjectId(invitationId)) throw new Error(INV_NOT_FOUND);
    const invitation = await Invitation.findOne({ _id: invitationId, ...extra });
    if (!invitation) throw new Error(INV_NOT_FOUND);
    const invitationOrgId = String(invitation.organizationId);
    if (invitationOrgId !== String(toOrgId(actorOrgId)) && !(await isAncestorOrg(actorOrgId, invitationOrgId))) {
      throw new Error(INV_NOT_FOUND);
    }
    return invitation;
  }

  /**
   * Revoke a pending invitation in the caller's org or one of its teams.
   * Verifies the caller is that org's owner or may manage invitations. Throws
   * INV_NOT_FOUND / INV_NOT_PENDING / INV_UNAUTHORIZED.
   */
  async revoke(invitationId: string, orgId: string, userId: string, canManage: boolean): Promise<InvitationAuditInfo> {
    const invitation = await this.findManageable(invitationId, orgId);
    if (invitation.status !== 'pending') throw new Error(INV_NOT_PENDING);

    const org = await Organization.findById(invitation.organizationId);
    if (!org || (org.owner.toString() !== userId && !canManage)) {
      throw new Error(INV_UNAUTHORIZED);
    }

    // CONDITIONAL on still being pending: an accept that committed after the read
    // above must not be overwritten to `revoked` (a document `save()` filters on
    // `_id` only) — the membership would exist while the trail says revoked.
    const revoked = await Invitation.updateOne({ _id: invitation._id, status: 'pending' }, { $set: { status: 'revoked' } });
    if (revoked.matchedCount === 0) throw new Error(INV_NOT_PENDING);
    invitation.status = 'revoked';

    return {
      invitationId: String(invitation._id),
      organizationId: String(invitation.organizationId),
      email: invitation.email,
      role: invitation.role,
    };
  }

  /**
   * Re-send an invitation email and reset its expiry — one in the caller's org
   * or one of its teams. Verifies caller authz against the invitation's org.
   * Returns the new expiry, the new plaintext token (the previous link is dead),
   * the org it belongs to, and what became of the email (when it did not go,
   * the caller hands the new link over instead — the old one is dead).
   */
  async resend(invitationId: string, orgId: string, userId: string, canManage: boolean): Promise<{ expiresAt: Date; delivery: InvitationDelivery; token: string; email: string; role: string; organizationId: string }> {
    const invitation = await this.findManageable(invitationId, orgId, { status: 'pending' });
    const invitationOrgId = String(invitation.organizationId);

    const org = await Organization.findById(invitation.organizationId);
    // Same rule as send/accept: a soft-deleted org or team takes no new members,
    // so its pending invitation is neither re-armed nor re-mailed.
    if (org && (org as { deletedAt?: Date | null }).deletedAt) throw new Error(INV_ORG_NOT_FOUND);
    if (!org || (org.owner.toString() !== userId && !canManage)) {
      throw new Error(INV_UNAUTHORIZED);
    }

    const inviter = await User.findById(invitation.invitedBy);
    if (!inviter) throw new Error(INV_INVITER_NOT_FOUND);

    // A LAPSED (expired-but-still-pending) invite no longer counts toward seat
    // usage (`seats.ts` guards `expiresAt > now`); re-arming it re-reserves a seat,
    // so re-check capacity against the (possibly billing-reduced) cap first. A
    // still-live invite already holds its seat — no re-check needed.
    if (invitation.expiresAt.getTime() < Date.now() && !(await seatCapacityAvailable(invitationOrgId, 1))) {
      throw new Error(INV_SEAT_LIMIT);
    }

    // Conditional, like revoke: one accepted or revoked since the read above is
    // neither re-armed nor re-mailed. Only the token's hash is stored, so the
    // resend mints a NEW token: the previous link stops working.
    const expiresAt = getExpirationDate();
    const { token, tokenHash } = generateInvitationToken();
    const rearmed = await Invitation.updateOne({ _id: invitation._id, status: 'pending' }, { $set: { expiresAt, tokenHash } });
    if (rearmed.matchedCount === 0) throw new Error(INV_NOT_FOUND);
    invitation.expiresAt = expiresAt;

    const emailSent = await emailService.sendInvitation({
      recipientEmail: invitation.email,
      inviterName: inviter.username,
      organizationName: org.name,
      invitationToken: token,
      expiresAt: invitation.expiresAt,
      role: invitation.role,
      invitationType: invitation.invitationType,
      allowedOAuthProviders: invitation.allowedOAuthProviders,
    });

    return { expiresAt: invitation.expiresAt, delivery: deliveryOf(emailSent), token, email: invitation.email, role: invitation.role, organizationId: invitationOrgId };
  }
}

export const invitationService = new InvitationService();
