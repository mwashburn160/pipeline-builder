// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Types, type ClientSession } from 'mongoose';
import { expandOrgScope, resolveOrgLineage } from './org-hierarchy.js';
import { toOrgId } from './org-id.js';
import { Invitation, Organization, UserOrganization } from '../models/index.js';

/**
 * Seats used across `orgIds`: distinct ACTIVE members plus the distinct emails of
 * LIVE pending invitations (each reserves a seat until accepted or expired).
 *
 * Only GENUINELY-LIVE invites count. Invitations expire lazily (status flips to
 * 'expired' on re-invite/view/accept or via the reaper), so a `status:'pending'`
 * row can outlive its `expiresAt`; the `expiresAt > now` guard keeps an org
 * whose invites are never accepted from sitting at its seat ceiling forever.
 *
 * Inside a transaction (`session` given) the two reads run ONE AT A TIME:
 * Mongoose leaves operations run in parallel on one transaction session
 * undefined. Outside one they run together.
 */
export async function seatsUsedAcross(orgIds: readonly string[], session?: ClientSession | null): Promise<number> {
  const ids = orgIds.map(toOrgId);
  const members = () => UserOrganization.distinct('userId', { organizationId: { $in: ids }, isActive: true }).session(session ?? null);
  const invites = () => Invitation.distinct('email', { organizationId: { $in: ids }, status: 'pending', expiresAt: { $gt: new Date() } }).session(session ?? null);
  if (session) {
    const memberIds = await members();
    const pendingEmails = await invites();
    return memberIds.length + pendingEmails.length;
  }
  const [memberIds, pendingEmails] = await Promise.all([members(), invites()]);
  return memberIds.length + pendingEmails.length;
}

/**
 * Whether an org's account has room for `addCount` more member(s).
 *
 * Seats POOL AT THE ROOT (docs/billing-bundles.md "Pooling across teams"): the limit is the
 * ROOT org's `quotas.seats`, and usage is the LIVE count of **distinct active
 * humans** across the whole subtree (a person on several teams is ONE seat)
 * plus pending invites (each reserves a seat until accepted/expired). A limit
 * of `-1` means unlimited.
 *
 * Flat orgs resolve to themselves (`rootOrgId === orgId`, subtree `[self]`), so
 * this is a no-op wrapper for the vast majority of accounts.
 *
 * NOTES:
 * - Pending invites are keyed by email; a pending email that already belongs to
 *   an active member in a sibling team may be over-counted (rare — the per-org
 *   `INV_ALREADY_MEMBER` guard blocks the common case). Over-counting errs
 *   toward blocking slightly early, which is the safe direction for a cap.
 * - Read-then-write, not an atomic reservation — a small overshoot is possible
 *   under concurrent invites/adds against the same account. This is the PRE-write
 *   check; the write paths pair it with a post-write re-check
 *   ({@link seatCapacityStillWithinCap}) inside the same transaction to shrink the
 *   window. See that function's note for the residual limitation.
 */
export async function seatCapacityAvailable(
  orgId: string,
  addCount: number,
  session?: ClientSession | null,
): Promise<boolean> {
  const { rootOrgId } = await resolveOrgLineage(orgId);

  const root = await Organization.findById(toOrgId(rootOrgId))
    .select('quotas.seats').session(session ?? null).lean();
  const seatLimit = root?.quotas?.seats ?? -1;
  if (seatLimit === -1) return true;

  // Every org-id field is now a plain ObjectId, and `.map(toOrgId)` casts the
  // 24-hex scope ids accordingly, so the same id set feeds both the membership
  // and (strict-ObjectId) Invitation queries directly.
  const used = await seatsUsedAcross(await expandOrgScope(rootOrgId), session);
  return used + addCount <= seatLimit;
}

/**
 * Post-write seat re-check for the transactional reservation pattern.
 *
 * Call this AFTER inserting the membership / pending-invite row, still inside the
 * SAME `withMongoTransaction` and threading the same `session`. It recounts pooled
 * usage — now INCLUDING the row this transaction just wrote (a transaction's own
 * uncommitted writes are visible to its later reads) — and returns `false` if the
 * account is now OVER its seat cap. The caller must then `throw` so the surrounding
 * transaction aborts and rolls the write back.
 *
 * Effectively this is `seatCapacityAvailable(orgId, 0, session)`: `used` already
 * counts the just-written seat, so the `+0` comparison asserts the POST-write
 * invariant `used <= seatLimit`. Distinct-human semantics still hold — a user who
 * already held a seat elsewhere doesn't raise the distinct count, so re-adding them
 * can't trip this.
 *
 * WHY (and the residual window): the pre-write check + this post-write re-check are
 * BOTH read-then-compare against a MongoDB snapshot. Two transactions that INSERT
 * DISTINCT documents (different member ids / invite emails) do NOT write-conflict
 * under WiredTiger, so neither sees the other's still-uncommitted row and both
 * post-write re-checks can pass — leaving a bounded overshoot possible. This
 * re-check DOES close the common cases (a later transaction whose snapshot already
 * reflects the other's commit; a same-document retry). Fully closing the race would
 * need a single serialization point every writer contends on — e.g. a per-account
 * seat-counter document bumped in each transaction so concurrent writers
 * write-conflict and one retries — i.e. a schema change. Consistent with the
 * documented "over-count errs toward blocking early" stance, the residual error is
 * a small overshoot, not a hard failure.
 */
export async function seatCapacityStillWithinCap(
  orgId: string,
  session?: ClientSession | null,
): Promise<boolean> {
  return seatCapacityAvailable(orgId, 0, session);
}

/**
 * Whether `userId` already occupies a seat somewhere in the account subtree of
 * `orgId`. Seats count DISTINCT humans across the root's subtree, so a user
 * already active anywhere in the account consumes NO new seat when added/
 * reactivated/assigned elsewhere. Callers use the result to decide whether a
 * seat-capacity check even applies (and to gate the post-write re-check).
 */
export async function userHasSeatInAccount(
  userId: Types.ObjectId | string,
  orgId: string,
  session?: ClientSession | null,
): Promise<boolean> {
  // From the ROOT, not from `orgId`: a person already active in the root (or a
  // sibling team) holds a seat too, and `expandOrgScope(orgId)` only walks DOWN.
  const { rootOrgId } = await resolveOrgLineage(orgId);
  const subtreeIds = (await expandOrgScope(rootOrgId)).map(toOrgId);
  return !!(await UserOrganization.exists({
    userId, organizationId: { $in: subtreeIds }, isActive: true,
  }).session(session ?? null));
}

export interface SeatGuardOptions {
  /** The person taking the seat. When set and they already hold one in the
   *  account, no new seat is consumed and neither check runs. Omit for a write
   *  that always reserves a new seat (a pending invite). */
  userId?: Types.ObjectId | string;
  /** Any org in the account; seats are resolved at its root. */
  orgId: string;
  session?: ClientSession | null;
  /** Thrown (as `new Error(errorCode)`) when the account is at its cap. */
  errorCode?: string;
  /** Builds the error to throw instead, for callers with a structured refusal. */
  refuse?: () => Promise<Error> | Error;
  /** False when this write takes no seat at all (e.g. an inactive SCIM create). Default true. */
  consumesSeat?: boolean;
}

/**
 * Run a seat-taking write under the pooled seat cap: the pre-write capacity
 * check, the write, then the post-write re-check inside the SAME transaction
 * (see {@link seatCapacityStillWithinCap}) — throwing `errorCode` from either so
 * the surrounding transaction aborts and rolls the write back. A person who
 * already holds a seat in the account consumes no new one, so both checks are
 * skipped for them.
 */
export async function withSeatGuard<T>(opts: SeatGuardOptions, insert: () => Promise<T>): Promise<T> {
  const session = opts.session ?? null;
  const refusal = async (): Promise<Error> => (opts.refuse ? opts.refuse() : new Error(opts.errorCode));
  const consumes = opts.consumesSeat !== false
    && !(opts.userId !== undefined && await userHasSeatInAccount(opts.userId, opts.orgId, session));
  if (consumes && !(await seatCapacityAvailable(opts.orgId, 1, session))) throw await refusal();
  const result = await insert();
  if (consumes && !(await seatCapacityStillWithinCap(opts.orgId, session))) throw await refusal();
  return result;
}

/**
 * Current pooled seat usage + limit for an org's account (root). `used` =
 * distinct active members across the subtree + pending invites (same count the
 * capacity check uses). Used by the billing over-cap gate when removing a seat
 * bundle would strand members. `limit` is `-1` for unlimited.
 *
 * `tier` is the ACCOUNT's (root) tier — the one that decides how to get another
 * seat (api-core `seatRemedy`: a seat pack on Team+, an upgrade below), since
 * seats pool at the root and a team inherits its parent's tier.
 */
export async function pooledSeatUsage(
  orgId: string,
): Promise<{ limit: number; used: number; tier?: string }> {
  const { rootOrgId } = await resolveOrgLineage(orgId);
  const root = await Organization.findById(toOrgId(rootOrgId)).select('quotas.seats tier').lean();
  const limit = root?.quotas?.seats ?? -1;
  const tier = (root as { tier?: string } | null)?.tier;

  // Org-id fields are plain ObjectId now (see seatCapacityAvailable): the cast
  // scope id set feeds both queries directly.
  const used = await seatsUsedAcross(await expandOrgScope(rootOrgId));
  return { limit, used, ...(tier ? { tier } : {}) };
}

/**
 * The account's purchased feature entitlements (e.g. `sso`, `audit_log`).
 *
 * Feature entitlements POOL AT THE ROOT the same way seats do: billing syncs
 * them onto the ROOT org (and `setSeatLimit` propagates them onto descendants),
 * so the root's `featureEntitlements` is the authoritative account-level set.
 * This resolves `orgId` to its root and returns that array (empty for an account
 * with no purchased features — the model default). Used by billing's
 * entitlement-drift reconciler to compare enforced vs. expected features.
 */
export async function pooledFeatureEntitlements(orgId: string): Promise<string[]> {
  const { rootOrgId } = await resolveOrgLineage(orgId);
  const root = await Organization.findById(toOrgId(rootOrgId)).select('featureEntitlements').lean();
  return root?.featureEntitlements ?? [];
}
