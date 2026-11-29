// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Regression tests for the expired-invitation seat/pending leak.
 *
 * Invitations expire LAZILY (no TTL index / reaper flips them only periodically),
 * so a `status:'pending'` row can outlive its `expiresAt`. The pooled seat check
 * and the pooled-usage read must count only GENUINELY-LIVE invites — i.e. the
 * Invitation query must carry an `expiresAt: { $gt: now }` guard — otherwise an
 * org whose invites are never accepted stays pinned at its seat ceiling forever.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
jest.unstable_mockModule('mongoose', () => {
  const api = { Types: { ObjectId: class {} } };
  return { ...api, default: api };
});

jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (id: string) => id }));

const mockResolveOrgLineage = jest.fn<(...a: unknown[]) => Promise<{ rootOrgId: string }>>();
const mockExpandOrgScope = jest.fn<(...a: unknown[]) => Promise<string[]>>();
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({
  isAncestorOrg: async () => false,
  resolveOrgLineage: mockResolveOrgLineage,
  expandOrgScope: mockExpandOrgScope,
}));

// Both seats.ts callers query distinct differently: seatCapacityAvailable
// chains `.session()`, pooledSeatUsage awaits the query directly. So each mock
// returns a thenable (resolves the array when awaited) that ALSO carries a
// `.session()` returning the same array.
const queryResolving = <T>(value: T) => {
  const p = Promise.resolve(value);
  return Object.assign(p, { session: () => p }) as unknown;
};

// Capture the filter each Invitation.distinct receives.
const invDistinctFilters: Array<Record<string, unknown>> = [];
const mockInvDistinct = jest.fn((_field: string, filter: Record<string, unknown>) => {
  invDistinctFilters.push(filter);
  // Emulate Mongo semantics: only return an email if the row genuinely matches
  // the filter. If the caller omitted the `expiresAt` guard, a stale (expired
  // but still `pending`) email would leak in — which is exactly the bug.
  const expiresGuard = filter.expiresAt as { $gt?: Date } | undefined;
  const matched = seededInvitations
    .filter(r => r.status === (filter.status as string))
    .filter(r => (expiresGuard?.$gt ? r.expiresAt > expiresGuard.$gt : true))
    .map(r => r.email);
  return queryResolving([...new Set(matched)]);
});

// UserOrganization.distinct → array of member ids.
const mockUoDistinct = jest.fn((..._args: unknown[]) => queryResolving(seededMembers));

// Supports both chains used in seats.ts:
//   findById().select().session().lean()  (seatCapacityAvailable)
//   findById().select().lean()            (pooledSeatUsage)
const mockOrgFindById = jest.fn((..._args: unknown[]) => {
  // pooledSeatUsage reads `quotas.seats`; pooledFeatureEntitlements reads
  // `featureEntitlements` off the same (root) doc — both are served here.
  const leaf = { lean: () => Promise.resolve({ quotas: { seats: seatLimit }, featureEntitlements: seededFeatures }) };
  const withSession = { session: () => leaf, lean: leaf.lean };
  return { select: () => withSession } as unknown;
});

jest.unstable_mockModule('../src/models/index.js', () => ({
  // Linking stubs: user-profile/auth SUTs import these from the models barrel.
  PersonalAccessToken: {},
  UserPreferences: {},
  Invitation: { distinct: (...a: unknown[]) => mockInvDistinct(a[0] as string, a[1] as Record<string, unknown>) },
  Organization: { findById: (...a: unknown[]) => mockOrgFindById(...a) },
  UserOrganization: {
    distinct: (...a: unknown[]) => mockUoDistinct(...a),
    exists: () => ({ session: () => Promise.resolve(alreadySeated ? { _id: 'm' } : null) }),
  },
}));

// Test-controlled fixtures the mocks read.
let seatLimit = 3;
let seededMembers: string[] = [];
let seededInvitations: Array<{ email: string; status: string; expiresAt: Date }> = [];
let seededFeatures: string[] | undefined = [];
let alreadySeated = false;

const { seatCapacityAvailable, pooledSeatUsage, pooledFeatureEntitlements, withSeatGuard } = await import('../src/helpers/seats.js');

const future = () => new Date(Date.now() + 60_000);
const past = () => new Date(Date.now() - 60_000);

beforeEach(() => {
  jest.clearAllMocks();
  invDistinctFilters.length = 0;
  seatLimit = 3;
  seededMembers = [];
  seededInvitations = [];
  seededFeatures = [];
  alreadySeated = false;
  mockResolveOrgLineage.mockResolvedValue({ rootOrgId: 'root-1' });
  mockExpandOrgScope.mockResolvedValue(['root-1']);
});

describe('seat capacity — expired invitations must not reserve a seat', () => {
  it('scopes the pending-invite query with an expiresAt > now guard', async () => {
    seededInvitations = [{ email: 'live@x.io', status: 'pending', expiresAt: future() }];
    await seatCapacityAvailable('org-1', 1);
    expect(invDistinctFilters).toHaveLength(1);
    const filter = invDistinctFilters[0];
    expect(filter.status).toBe('pending');
    expect(filter.expiresAt).toEqual({ $gt: expect.any(Date) });
  });

  it('does NOT count an expired-but-still-pending invite toward the cap', async () => {
    // limit 3, no members. One live pending + two expired-but-unswept pending.
    seatLimit = 3;
    seededInvitations = [
      { email: 'live@x.io', status: 'pending', expiresAt: future() },
      { email: 'stale1@x.io', status: 'pending', expiresAt: past() },
      { email: 'stale2@x.io', status: 'pending', expiresAt: past() },
    ];
    // used = 1 live invite → adding 2 must fit under the limit of 3 (would FAIL
    // at 3 used if the two stale rows were counted).
    expect(await seatCapacityAvailable('org-1', 2)).toBe(true);
  });

  it('still counts a genuinely-live pending invite toward the cap', async () => {
    seatLimit = 1;
    seededInvitations = [{ email: 'live@x.io', status: 'pending', expiresAt: future() }];
    // used = 1 (the live invite) → no room for one more.
    expect(await seatCapacityAvailable('org-1', 1)).toBe(false);
  });

  it('pooledSeatUsage excludes expired-but-pending invites from `used`', async () => {
    seatLimit = 10;
    seededMembers = ['m1'];
    seededInvitations = [
      { email: 'live@x.io', status: 'pending', expiresAt: future() },
      { email: 'stale@x.io', status: 'pending', expiresAt: past() },
    ];
    const { used, limit } = await pooledSeatUsage('org-1');
    expect(limit).toBe(10);
    // 1 member + 1 LIVE invite = 2 (the stale invite is not counted).
    expect(used).toBe(2);
    expect(invDistinctFilters[0].expiresAt).toEqual({ $gt: expect.any(Date) });
  });
});

describe('pooledFeatureEntitlements — the account (root) feature set', () => {
  it('resolves to root and returns the root org featureEntitlements', async () => {
    seededFeatures = ['sso', 'audit_log'];
    const features = await pooledFeatureEntitlements('org-1');
    expect(features).toEqual(['sso', 'audit_log']);
    // Pooled at the ROOT: the passed org id is resolved to its root first.
    expect(mockResolveOrgLineage).toHaveBeenCalledWith('org-1');
  });

  it('returns [] for an account with no purchased features (model default absent)', async () => {
    seededFeatures = undefined; // simulate a doc with no featureEntitlements field
    const features = await pooledFeatureEntitlements('org-1');
    expect(features).toEqual([]);
  });
});

describe('withSeatGuard', () => {
  it('runs the write when the account has room', async () => {
    seatLimit = 2;
    seededMembers = ['m1'];
    const write = jest.fn(async () => { seededMembers = ['m1', 'u1']; return 'ok'; });
    await expect(withSeatGuard({ userId: 'u1', orgId: 'org-1', errorCode: 'FULL' }, write)).resolves.toBe('ok');
    expect(write).toHaveBeenCalled();
  });

  it('refuses before writing when the account is at its cap', async () => {
    seatLimit = 1;
    seededMembers = ['m1'];
    const write = jest.fn(async () => undefined);
    await expect(withSeatGuard({ userId: 'u1', orgId: 'org-1', errorCode: 'FULL' }, write)).rejects.toThrow('FULL');
    expect(write).not.toHaveBeenCalled();
  });

  it('throws after the write when the post-write recount is over the cap (so the tx rolls back)', async () => {
    seatLimit = 2;
    seededMembers = ['m1'];
    // A concurrent writer took the last seat between the pre-check and ours.
    const write = jest.fn(async () => { seededMembers = ['m1', 'other', 'u1']; });
    await expect(withSeatGuard({ userId: 'u1', orgId: 'org-1', errorCode: 'FULL' }, write)).rejects.toThrow('FULL');
    expect(write).toHaveBeenCalled();
  });

  it('skips both checks for someone already seated in the account', async () => {
    seatLimit = 1;
    seededMembers = ['m1', 'm2'];
    alreadySeated = true;
    await expect(withSeatGuard({ userId: 'm1', orgId: 'org-1', errorCode: 'FULL' }, async () => 'ok')).resolves.toBe('ok');
  });

  it('checks for a write with no user (an invite), and honours consumesSeat: false and a structured refusal', async () => {
    seatLimit = 1;
    seededMembers = ['m1'];
    await expect(withSeatGuard({ orgId: 'org-1', refuse: () => new Error('STRUCTURED') }, async () => 'x')).rejects.toThrow('STRUCTURED');
    await expect(withSeatGuard({ orgId: 'org-1', errorCode: 'FULL', consumesSeat: false }, async () => 'x')).resolves.toBe('x');
  });
});

describe('seat counts inside a transaction', () => {
  // Mongoose leaves operations run in PARALLEL on one transaction session
  // undefined (the driver may start the transaction twice or interleave them),
  // so a count made with a session must issue its reads one at a time.
  it('reads members, THEN pending invitations, when given a session', async () => {
    let releaseMembers!: (ids: string[]) => void;
    mockUoDistinct.mockImplementationOnce(() => {
      const p = new Promise<string[]>((resolve) => { releaseMembers = resolve; });
      return Object.assign(p, { session: () => p });
    });
    const pending = seatCapacityAvailable('org-1', 1, {} as never);
    // Let the lineage / root reads settle, up to the member read.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(mockUoDistinct).toHaveBeenCalledTimes(1);
    expect(mockInvDistinct).not.toHaveBeenCalled();
    releaseMembers([]);
    await expect(pending).resolves.toBe(true);
    expect(mockInvDistinct).toHaveBeenCalledTimes(1);
  });
});
