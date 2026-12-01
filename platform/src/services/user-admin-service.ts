// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger } from '@pipeline-builder/api-core';
import { isAdminOrgRole, type OrgRole } from '@pipeline-builder/api-core/wire-vocabulary';
import { Types } from 'mongoose';
import type { RoleAssignmentActor } from './role-authority.js';
import { RL_ROLE_NOT_FOUND } from './roles-errors.js';
import { assertActorMayAssignBuiltinAdmin, assignBuiltinAdminRole, ensureBaselineRole, recomputeUserOrgRole, removeBuiltinAdminRole } from './roles-service.js';
import { deleteAllSlots } from './session/session-store.js';
import { deleteUserCascade } from './user-cascade.js';
import { UA_USER_NOT_FOUND, UA_USERNAME_TAKEN, UA_EMAIL_TAKEN, UA_ORG_NOT_FOUND, UA_CANNOT_CHANGE_OWNER, UA_SEAT_LIMIT, UA_ROLES_NEED_ORG } from './user-errors.js';
import type { GrantableOrgRole } from '../constants/member-roles.js';
import { loadActiveOrgInfo } from '../helpers/active-org-info.js';
import { toOrgId } from '../helpers/org-id.js';
import { assertNewPasswordAcceptable } from '../helpers/password-policy.js';
import { withSeatGuard } from '../helpers/seats.js';
import { publishUserRevocation, publishUserDeletionRevocation } from '../helpers/session-revocation.js';
import { orgFeatureOverrides } from '../helpers/user-response.js';
import { User, Organization, UserOrganization, Role, RoleAssignment, type UserData } from '../models/index.js';
import { withMongoTransaction } from '../utils/mongo-tx.js';
import { escapeRegex } from '../utils/regex.js';

const logger = createLogger('user-admin-service');

interface ListFilter {
  /** Restrict to a specific org (system-admin only); narrows the userId set. */
  scopedOrgId?: string;
  /** Optional role filter — applied within the org scope. */
  role?: string;
  /** Free-text search on username/email. */
  search?: string;
}

interface ListResult {
  users: Array<UserData & { _id: Types.ObjectId }>;
  total: number;
  /** Per-user memberships, indexed by userId-string. */
  membershipsByUser: Map<string, Array<{ organizationId: Types.ObjectId | string; role: string }>>;
  /** Org-id → name for response shaping. */
  orgNameMap: Map<string, string>;
}

class UserAdminService {
  /**
   * Resolve user IDs that are members of an org. Used by the admin list to
   * compute the org-scope filter; org-admin callers always pass their own
   * org, system-admins pass an arbitrary one or omit.
   */
  async getUserIdsInOrg(orgId: string): Promise<Types.ObjectId[]> {
    const ids = await UserOrganization.find({ organizationId: toOrgId(orgId), isActive: true }).distinct('userId');
    return ids as Types.ObjectId[];
  }

  /** User IDs that hold a specific role within an org — for the role filter. */
  async getUserIdsByRoleInOrg(orgId: string, role: OrgRole): Promise<Types.ObjectId[]> {
    const ids = await UserOrganization.find({ organizationId: toOrgId(orgId), role, isActive: true }).distinct('userId');
    return ids as Types.ObjectId[];
  }

  /**
   * Run the listing query + fetch all per-user memberships + resolve org
   * names — three DB calls, returns the materials for the controller's
   * response shaping. Caller already computed the user-id scope.
   */
  async list(scopedUserIds: Types.ObjectId[] | null, filter: ListFilter, offset: number, limit: number): Promise<ListResult> {
    const mongoFilter: Record<string, unknown> = {};
    if (scopedUserIds !== null) mongoFilter._id = { $in: scopedUserIds };
    if (filter.search) {
      // Escape regex metacharacters — a search of `.*` shouldn't match
      // everything, and `(` shouldn't be a syntax error that fails the
      // query. Treat the search string as a literal substring.
      const safe = escapeRegex(filter.search);
      mongoFilter.$or = [
        { username: { $regex: safe, $options: 'i' } },
        { email: { $regex: safe, $options: 'i' } },
      ];
    }

    const [users, total] = await Promise.all([
      User.find(mongoFilter)
        .select('_id username email isEmailVerified lastActiveOrgId createdAt updatedAt')
        .sort({ createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      User.countDocuments(mongoFilter),
    ]);

    const userIds = users.map(u => u._id);
    const allMemberships = userIds.length > 0
      ? await UserOrganization.find({ userId: { $in: userIds } }).lean()
      : [];

    const membershipsByUser = new Map<string, Array<{ organizationId: Types.ObjectId | string; role: string }>>();
    for (const m of allMemberships) {
      const uid = m.userId.toString();
      if (!membershipsByUser.has(uid)) membershipsByUser.set(uid, []);
      membershipsByUser.get(uid)!.push(m);
    }

    const allOrgIds = [...new Set(allMemberships.map(m => m.organizationId.toString()))];
    const orgs = allOrgIds.length > 0
      // The `.toString()` dedup above flattened the ObjectId org ids to strings;
      // cast them back to ObjectId (24-hex → ObjectId) so the `_id` filter
      // matches the stored ObjectId values.
      ? await Organization.find({ _id: { $in: allOrgIds.map(id => toOrgId(id)) } }).select('_id name').lean()
      : [];
    const orgNameMap = new Map(orgs.map(o => [o._id.toString(), o.name]));

    return { users, total, membershipsByUser, orgNameMap };
  }

  /**
   * Return the full user record (for org-admin selection of fields callers
   * may need) plus their memberships and org map for response shaping.
   * Throws UA_USER_NOT_FOUND if the user is gone.
   */
  async getByIdWithOrgs(id: string) {
    // Include `isSuperAdmin` so admin-facing UIs reflect the actual flag
    // (the schema field defaults to `select: false` to keep it out of
    // ordinary queries).
    const user = await User.findById(id)
      .select('_id username email isEmailVerified isSuperAdmin lastActiveOrgId featureOverrides createdAt updatedAt')
      .lean();
    if (!user) throw new Error(UA_USER_NOT_FOUND);

    const memberships = await UserOrganization.find({ userId: user._id }).lean();
    const orgIds = memberships.map(m => m.organizationId);
    const orgs = orgIds.length > 0
      ? await Organization.find({ _id: { $in: orgIds } }).select('_id name slug tier').lean()
      : [];
    const orgMap = new Map(orgs.map(o => [o._id.toString(), o]));

    return { user, memberships, orgMap };
  }

  /**
   * Verify a user is an active member of an org — used for org-admin auth
   * checks ("can this org-admin see this user?"). Returns true on match.
   */
  async hasMembershipInOrg(userId: string | Types.ObjectId, orgId: string): Promise<boolean> {
    const m = await UserOrganization.findOne({
      userId, organizationId: toOrgId(orgId), isActive: true,
    });
    return !!m;
  }

  /**
   * Best-effort lookup of a user's "primary" org for audit attribution.
   * Used by sysadmin-impersonation paths (e.g. `admin.user.delete`) to fill
   * the `affectedOrgId` audit field — answering "which org was hit?" when a
   * sysadmin acts on a user whose own org differs from the sysadmin's own.
   *
   * Preference: `lastActiveOrgId` if set; otherwise the first active
   * membership we find. Returns undefined if the user has no memberships.
   */
  async lookupPrimaryOrgId(userId: string | Types.ObjectId): Promise<string | undefined> {
    const user = await User.findById(userId).select('lastActiveOrgId').lean();
    if (user?.lastActiveOrgId) return user.lastActiveOrgId.toString();
    const membership = await UserOrganization.findOne({ userId, isActive: true })
      .select('organizationId').lean();
    return membership?.organizationId.toString();
  }

  /**
   * Create a new user (system-admin only). Mirrors auth-service.register()'s
   * transaction + user-construction pattern, but skips org creation: an admin
   * either leaves the user org-less or assigns them to an EXISTING org. The
   * account is created pre-verified (`isEmailVerified: true`) — admin-created
   * users skip the email round-trip.
   *
   * The password is hashed by the User model's `pre('save')` hook (same as
   * register()); NEVER hash here. Uniqueness is checked per-field so the 409
   * tells the admin which field collided. Throws UA_USERNAME_TAKEN /
   * UA_EMAIL_TAKEN / UA_ORG_NOT_FOUND.
   */
  async createUser(input: {
    username: string;
    email: string;
    password: string;
    isSuperAdmin?: boolean;
    organizationId?: string;
    role?: OrgRole;
    roleIds?: string[];
  }): Promise<{ id: string; username: string; email: string; isSuperAdmin: boolean; isEmailVerified: boolean; organizationId?: string; role?: OrgRole }> {
    const username = input.username.trim().toLowerCase();
    const email = input.email.trim().toLowerCase();

    // Roles are org-scoped — there's no org to attach them to when the user is
    // created org-less. Fail fast before any DB work. (The zod schema enforces
    // the same rule; this guards direct service callers.)
    if (input.roleIds?.length && !input.organizationId) throw new Error(UA_ROLES_NEED_ORG);
    // The org it joins may set a stricter minimum; and no breached password.
    await assertNewPasswordAcceptable(input.password, {
      ...(input.organizationId ? { extraOrgIds: [input.organizationId] } : {}),
    });

    // User + (optional) membership + role assignments are written together so a
    // failed insert (e.g. bad org/role) can't leave an orphaned user behind.
    // Mirrors register().
    const created = await withMongoTransaction(async (session) => {
      // Separate existence checks — a combined `$or` can't tell the caller
      // WHICH field is taken, and the two collisions map to distinct 409s.
      if (await User.exists({ username }).session(session)) throw new Error(UA_USERNAME_TAKEN);
      if (await User.exists({ email }).session(session)) throw new Error(UA_EMAIL_TAKEN);

      const user = new User({
        username,
        email,
        password: input.password,
        isSuperAdmin: !!input.isSuperAdmin,
        isEmailVerified: true,
      });

      let orgObjectId: Types.ObjectId | undefined;
      if (input.organizationId) {
        const org = await Organization.findById(toOrgId(input.organizationId)).session(session);
        if (!org) throw new Error(UA_ORG_NOT_FOUND);
        // The account's pooled seat cap applies to EVERY path that writes a
        // membership — explicit Roles or not, a sysadmin create included
        // (the same guard updateUserById's org assignment applies).
        await withSeatGuard({ userId: user._id, orgId: String(org._id), session, errorCode: UA_SEAT_LIMIT }, async () => {
          await UserOrganization.create(
            [{ userId: user._id, organizationId: org._id, role: input.role ?? 'member' }],
            { session },
          );
        });
        user.lastActiveOrgId = String(org._id);
        orgObjectId = org._id;
      }

      // Persist the user before group assignment so recomputeUserOrgRole can
      // read/flip its `isSuperAdmin` + tokenVersion (it queries the User doc).
      await user.save({ session });

      // Single-source RBAC: a role-less membership resolves to ZERO permissions,
      // so EVERY membership gets the built-in Member Role floor — on the
      // explicit-Roles path too (the supplied Roles add to it, never replace it).
      if (orgObjectId) await ensureBaselineRole(user._id, orgObjectId, session);

      // Optional role assignment. Guarded above to require an org; each role
      // must belong to that org. Mirrors addUserToRole's upsert + recompute.
      if (input.roleIds?.length && orgObjectId) {
        for (const roleId of input.roleIds) {
          const role = await Role.findOne({ _id: roleId, organizationId: orgObjectId }).session(session);
          if (!role) throw new Error(RL_ROLE_NOT_FOUND);
          // Superadmin role-ceiling (addUserToRole's RL_REQUIRES_SUPERADMIN) is
          // already satisfied: this endpoint is hard-gated to platform superadmins
          // in the controller, so no extra actor check is needed here.
          await RoleAssignment.updateOne(
            { userId: user._id, roleId },
            { $setOnInsert: { userId: user._id, roleId, organizationId: orgObjectId } },
            { upsert: true, session },
          );
        }
        // Derives the cached UserOrganization.role, flips User.isSuperAdmin for a
        // Super Admin role, and bumps tokenVersion once — do NOT set the role
        // manually or double-bump tokenVersion for this path.
        await recomputeUserOrgRole(user._id, orgObjectId, session);
      } else if (orgObjectId && isAdminOrgRole(input.role)) {
        // No explicit Roles supplied: an admin/owner ALSO gets the built-in Admin
        // Role so their effective PERMISSIONS match the coarse role — setting
        // `membership.role='admin'` alone yields coarse-admin/zero-perms and is
        // reverted by the next recomputeUserOrgRole. We assign Roles and let
        // recompute DERIVE the cached role (it preserves the 'owner' label).
        await assignBuiltinAdminRole(user._id, orgObjectId, session);
        await recomputeUserOrgRole(user._id, orgObjectId, session);
      }

      return {
        id: String(user._id),
        username: user.username,
        email: user.email,
        isSuperAdmin: user.isSuperAdmin ?? false,
        isEmailVerified: user.isEmailVerified,
        organizationId: input.organizationId,
        role: input.organizationId ? (input.role ?? 'member') : undefined,
      };
    });
    // Post-commit: a role assignment (via recomputeUserOrgRole) may have bumped
    // the new user's tokenVersion — publish the now-current value (best-effort).
    await publishUserRevocation(created.id);
    return created;
  }

  /**
   * Mutating update of a user record: username, email, password, role-in-org,
   * and (system-admin only) organization assignment. Returns the saved
   * user + the change list. Validation errors throw UA_USERNAME_TAKEN /
   * UA_EMAIL_TAKEN / UA_USER_NOT_FOUND / UA_ORG_NOT_FOUND.
   */
  async updateUserById(
    id: string,
    body: {
      username?: string;
      email?: string;
      /** Ownership is not assignable here — it moves only via transferOwnership. */
      role?: GrantableOrgRole;
      organizationId?: string | null;
      password?: string;
    },
    options: {
      /** Set for a caller confined to one org (not a platform admin): role
       *  changes apply to that org, and org reassignment is refused. */
      scopeOrgId?: string;
      /** The caller's authority, for the Admin-Role assignment ceiling. */
      actor: RoleAssignmentActor;
    },
  ) {
    const changes: string[] = [];
    // An admin RESET is a password being set: the person's org policy
    // (strictest across their orgs, plus a target org being assigned) and the
    // breached-password check apply — checked BEFORE the transaction, so the
    // breach lookup's network round-trip never holds one open.
    if (typeof body.password === 'string') {
      await assertNewPasswordAcceptable(body.password, {
        userId: id,
        ...(body.organizationId ? { extraOrgIds: [body.organizationId] } : {}),
      });
    }

    // The reads + writes below interleave across User + UserOrganization +
    // Organization, so run them in a single transaction: a partial apply (e.g.
    // role updated but the seat-capped org assignment then throws) would leave
    // the user record inconsistent otherwise.
    const updatedUser = await withMongoTransaction(async (session) => {
      // The body may re-run on a transient error: start each attempt clean.
      changes.length = 0;
      const user = await User.findById(id).select('+password +emailVerificationToken +emailVerificationExpires').session(session);
      if (!user) throw new Error(UA_USER_NOT_FOUND);

      if (body.username !== undefined) {
        const exists = await User.findOne({
          username: body.username.trim().toLowerCase(),
          _id: { $ne: new Types.ObjectId(id) },
        }).session(session);
        if (exists) throw new Error(UA_USERNAME_TAKEN);
        user.username = body.username.trim().toLowerCase();
        changes.push('username');
      }

      if (body.email !== undefined) {
        const exists = await User.findOne({
          email: body.email.trim().toLowerCase(),
          _id: { $ne: new Types.ObjectId(id) },
        }).session(session);
        if (exists) throw new Error(UA_EMAIL_TAKEN);
        user.email = body.email.trim().toLowerCase();
        user.isEmailVerified = false;
        // A verification link mailed to the OLD address must not verify the new
        // one (see user-profile-service.updateProfile).
        user.emailVerificationToken = undefined;
        user.emailVerificationExpires = undefined;
        changes.push('email');
      }

      // Role applies to the user's membership in a specific org. An org-scoped
      // caller changes the role in their own org; a platform admin targets the
      // supplied organizationId or falls back to the user's last-active org.
      if (body.role !== undefined) {
        const targetOrgId = options.scopeOrgId
          ?? (body.organizationId || user.lastActiveOrgId?.toString());
        if (targetOrgId) {
          const oid = toOrgId(targetOrgId);
          const membership = await UserOrganization.findOne({
            userId: user._id, organizationId: oid,
          }).session(session);
          if (membership) {
            // Owner guard: refuse to change the role of an org OWNER's membership
            // (mirrors the owner protection in org-members-service.removeMember /
            // transferOwnership). The controller only blocks SETTING role:'owner' —
            // without this an admin could DEMOTE the owner here and orphan the org.
            if (membership.role === 'owner') throw new Error(UA_CANNOT_CHANGE_OWNER);
            if (membership.role !== body.role) {
              // Single-source RBAC: route the coarse-role change THROUGH Role
              // assignment rather than setting `membership.role` directly (a
              // split-brain we retired in updateMemberRole — a direct set gives
              // coarse-admin with member-level perms and is reverted by the next
              // recompute). Promote → grant the built-in Admin Role; demote →
              // strip it. The Member floor is always re-asserted so a demoted
              // user still resolves to the member bundle. recomputeUserOrgRole
              // (run inside ensureBaselineRole) then DERIVES the cached coarse
              // role AND bumps tokenVersion on the privilege change — so we set
              // neither manually here (leaving user.tokenVersion untouched also
              // keeps user.save() from clobbering that $inc).
              // Granting OR revoking Admin is bounded by the caller's own
              // permissions (a members:manage delegate isn't an admin).
              await assertActorMayAssignBuiltinAdmin(oid, options.actor, session);
              if (body.role === 'admin') {
                await assignBuiltinAdminRole(user._id, oid, session);
              } else if (body.role === 'member') {
                await removeBuiltinAdminRole(user._id, oid, session);
              }
              await ensureBaselineRole(user._id, oid, session);
              changes.push('role');
            }
          }
        }
      }

      if (body.password !== undefined) {
        user.password = body.password;
        // HARD revocation: an admin password reset ends every session.
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        changes.push('password');
      }

      // Organization assignment is system-admin-only. Empty string or null
      // removes the user from every org; otherwise we ensure a membership
      // exists in the target org and update lastActiveOrgId.
      if (!options.scopeOrgId && body.organizationId !== undefined) {
        if (body.organizationId === null || body.organizationId === '') {
          // An OWNER's membership can't go this way: deleting it would leave the
          // org with no owner (the same guard as the role change above).
          if (await UserOrganization.exists({ userId: user._id, role: 'owner' }).session(session)) {
            throw new Error(UA_CANNOT_CHANGE_OWNER);
          }
          await UserOrganization.deleteMany({ userId: user._id }).session(session);
          // Removing the user from EVERY org also strips every RoleAssignment —
          // otherwise the grants are orphaned and a later re-add resurrects the
          // old role (see removeMember). Mirrors the user-delete cleanup below.
          await RoleAssignment.deleteMany({ userId: user._id }, { session });
          // Every membership just ended, so the user's access tokens (org, role,
          // permissions) must stop working: bump claimsVersion, query-level so
          // the `user.save()` below doesn't clobber it. The post-commit publish
          // then carries the NEW version to the stateless services.
          await User.updateOne({ _id: user._id }, { $inc: { claimsVersion: 1 } }, { session });
          user.lastActiveOrgId = undefined;
          changes.push('organizationId (removed)');
        } else {
          const newOrg = await Organization.findById(toOrgId(body.organizationId)).session(session);
          if (!newOrg) throw new Error(UA_ORG_NOT_FOUND);
          const existingMembership = await UserOrganization.findOne({
            userId: user._id, organizationId: toOrgId(body.organizationId),
          }).session(session);
          if (!existingMembership) {
            // Enforce the account's pooled seat cap even for a sysadmin assignment
            // (resolved at the root). A user who already holds a seat elsewhere
            // in the account consumes no new seat.
            const targetOrgId = String(body.organizationId);
            await withSeatGuard({ userId: user._id, orgId: targetOrgId, session, errorCode: UA_SEAT_LIMIT }, async () => {
              await UserOrganization.create(
                [{ userId: user._id, organizationId: toOrgId(targetOrgId), role: 'member' }],
                { session },
              );
              // Single-source RBAC: give the newly-assigned plain member the
              // built-in Member Role floor.
              await ensureBaselineRole(user._id, toOrgId(targetOrgId), session);
            });
          }
          user.lastActiveOrgId = String(body.organizationId);
          changes.push('organizationId');
        }
      }

      await user.save({ session });
      // ...and every refresh-session slot goes with the bumped tokenVersion.
      if (changes.includes('password')) await deleteAllSlots(user._id, session);
      return user;
    });

    // Post-commit: a password reset (tokenVersion) or role change (claimsVersion,
    // via the Role services) moved the access version — publish the now-current value so the stateless services see
    // it immediately. Unconditional + idempotent (best-effort): a no-bump edit
    // just re-publishes the unchanged version.
    await publishUserRevocation(String(updatedUser._id));
    // A password reset is a HARD revocation: access keys don't follow
    // `tokenVersion`, so revoke them explicitly (post-commit — the transaction
    // body may retry).
    // (Lazily imported: the key service drags in the token-signing graph,
    // which no other branch here needs.)
    const accessKeysRevoked = changes.includes('password')
      ? await (await import('./api-key-service.js')).apiKeyService.revokeAllForUser(String(updatedUser._id))
      : 0;

    // An org-scoped caller gets the target's name/role in the CALLER's org —
    // never the target's (possibly foreign) last-active org.
    const viewOrgId = options.scopeOrgId ?? updatedUser.lastActiveOrgId?.toString();
    const { organizationName, activeOrgRole } = await loadActiveOrgInfo(updatedUser._id, viewOrgId);
    return { user: updatedUser, changes, organizationName, activeOrgRole, accessKeysRevoked };
  }

  /**
   * Delete a user and everything keyed to them (see {@link deleteUserCascade}).
   * Throws UA_USER_NOT_FOUND, USER_OWNER_HAS_ORGS or RL_LAST_PRIVILEGED_MEMBER.
   * Caller is responsible for the self-delete check.
   */
  async deleteUserById(id: string): Promise<void> {
    const deleted = await withMongoTransaction((session) => deleteUserCascade(session, id));
    if (!deleted) throw new Error(UA_USER_NOT_FOUND);
    // Revoke the deleted user's outstanding tokens on the stateless services
    // (platform's requireAuth already rejects the missing user). Best-effort.
    await publishUserDeletionRevocation(id, deleted.accessVersion);
    // GDPR: the person's ecosystem content (listing reviews) is scrubbed by the
    // plugin service, delivered through the cascade outbox leg `deleteUserCascade`
    // wrote in the same transaction — retried until it lands, never lost.
    logger.info('User deleted by admin', { userId: id });
  }

  /**
   * Replace ONE organization's entry in a user's per-org `featureOverrides` and
   * return the saved user + that org's info for computing resolved features.
   * Every other org's overrides are left untouched. An empty `overrides` clears
   * the entry. The caller has already authorized `orgId` (an org admin's own
   * org; a sysadmin's chosen one). Throws UA_USER_NOT_FOUND.
   */
  async updateFeatures(id: string, orgId: string, overrides: Record<string, boolean>) {
    // `+isSuperAdmin` (schema is `select: false`) is required because the
    // caller resolves feature flags with a sysadmin-bypass branch; the two
    // version fields are needed to bump them below.
    const user = await User.findById(id).select('_id username email isEmailVerified isSuperAdmin lastActiveOrgId featureOverrides tokenVersion claimsVersion');
    if (!user) throw new Error(UA_USER_NOT_FOUND);

    // The overrides being replaced in THIS org — the audit row's `before`.
    const previousOverrides: Record<string, boolean> = orgFeatureOverrides(user.featureOverrides, orgId) ?? {};
    if (!user.featureOverrides) user.featureOverrides = new Map();
    if (Object.keys(overrides).length > 0) {
      user.featureOverrides.set(orgId, new Map(Object.entries(overrides)));
    } else {
      user.featureOverrides.delete(orgId);
    }
    // Resolved feature flags are baked into the access token (utils/token.ts), so
    // a grant/revoke here must invalidate the user's outstanding tokens — else the
    // stale feature set lingers until natural expiry. A CLAIMS change: bump
    // claimsVersion so every service rejects the old access tokens and the next
    // refresh reissues one carrying the new features (the sessions stay valid).
    user.claimsVersion = (user.claimsVersion || 0) + 1;
    await user.save();

    // Post-commit: publish the now-current tokenVersion so the stateless services
    // drop the outstanding tokens immediately (best-effort).
    await publishUserRevocation(String(user._id));

    // The org the overrides were written for — its tier drives the response's
    // resolved features (not the user's possibly-different last-active org).
    const { organizationName, activeOrgRole, tier } = await loadActiveOrgInfo(user._id, orgId);
    return { user, organizationName, activeOrgRole, tier, previousOverrides };
  }
}

export const userAdminService = new UserAdminService();
