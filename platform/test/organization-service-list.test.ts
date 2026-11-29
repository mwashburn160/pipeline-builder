// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for `organizationService.list` — focused on the recently-added
 * `tier` filter and the `kmsConfigured` / `idpConfigured` derived
 * fields that drive the sysadmin orgs page facets.
 *
 * Mongoose chain shape:
 *   Organization.find(filter).populate(...).sort(...).skip(n).limit(m).lean()
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';
const mockOrgFind = jest.fn<AnyFn>();
const mockOrgFindById = jest.fn<AnyFn>();
const mockOrgUpdateOne = jest.fn<AnyFn>();
const mockOrgFindOne = jest.fn<AnyFn>();
const mockOrgCount = jest.fn<AnyFn>();
const mockUserOrgCount = jest.fn<AnyFn>();
const mockUserOrgAggregate = jest.fn<(...a: unknown[]) => Promise<unknown[]>>();
const mockIdpFind = jest.fn<AnyFn>();
const mockIdpDistinct = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  decryptSecret: jest.fn<AnyFn>(),
  encryptSecret: jest.fn<AnyFn>(),
  isEncryptedBlob: jest.fn(() => false),
  // `organization-service.setTier` now reseeds quotas from PLAN_TIERS so
  // every PlanTierLimits field stays in lockstep with api-core. Mirror the
  // real shape — `setTier` does `{...PLAN_TIERS[newTier].limits}`. The
  // tier-config in this file's `../src/config` mock supplies the numeric
  // shape the *list* tests assert on; this PLAN_TIERS mock supplies the
  // shape `setTier` actually spreads into `org.quotas`.
  PLAN_TIERS: {
    developer: {
      label: 'Developer',
      limits: {
        plugins: 10,
        pipelines: 5,
        apiCalls: 1000,
        aiCalls: 100,
        storageBytes: 1073741824,
        dashboards: 5,
        alertRules: 5,
        alertDestinations: 5,
        idpConfigs: 1,
        seats: 1,
      },
    },
    pro: {
      label: 'Pro',
      limits: {
        plugins: 100,
        pipelines: 50,
        apiCalls: 10000,
        aiCalls: 1000,
        storageBytes: 107374182400,
        dashboards: 200,
        alertRules: 500,
        alertDestinations: 50,
        idpConfigs: 5,
        seats: 3,
      },
    },
    enterprise: {
      label: 'Enterprise',
      limits: {
        plugins: -1,
        pipelines: -1,
        apiCalls: -1,
        aiCalls: -1,
        storageBytes: -1,
        dashboards: -1,
        alertRules: -1,
        alertDestinations: -1,
        idpConfigs: -1,
        seats: -1,
      },
    },
  },
}));

jest.unstable_mockModule('mongoose', () => {
  class Schema {
    constructor() { /* no-op */ }
    index() { /* no-op */ }
    method() { /* no-op */ }
    pre() { /* no-op */ }
    post() { /* no-op */ }
    virtual() { return this; }
    set() { /* no-op */ }
    static Types = { Mixed: class {}, ObjectId: class {} };
  }
  // setTier/setSeatLimit wrap their writes in withMongoTransaction, which calls
  // mongoose.connection.transaction(fn) — run the body once with a fake session
  // (no real Mongo tx in unit tests).
  const connection = { transaction: async (fn: (s: unknown) => Promise<unknown>) => fn({ id: 'test-session' }) };
  return { default: { connection }, Types: { ObjectId: class {} }, Schema, models: {}, model: jest.fn<AnyFn>() };
});

jest.unstable_mockModule('../src/middleware/quota.js', () => ({
  getOrganizationQuotaStatus: jest.fn<AnyFn>(),
  QuotaType: {},
}));

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({
  quota: {
    tier: {
      developer: { plugins: 10, pipelines: 5, apiCalls: 1000, aiCalls: 100 },
      pro: { plugins: 100, pipelines: 50, apiCalls: 10000, aiCalls: 1000 },
      enterprise: { plugins: -1, pipelines: -1, apiCalls: -1, aiCalls: -1 },
    },
  },
}));

jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (id: string) => id }));

jest.unstable_mockModule('../src/models/index.js', () => ({
  // Linking stubs: user-profile/auth SUTs import these from the models barrel.
  PersonalAccessToken: {},
  UserPreferences: {},
  Organization: {
    find: (...a: unknown[]) => mockOrgFind(...a),
    findById: (...a: unknown[]) => mockOrgFindById(...a),
    findOne: (...a: unknown[]) => mockOrgFindOne(...a),
    countDocuments: (...a: unknown[]) => mockOrgCount(...a),
    updateOne: (...a: unknown[]) => mockOrgUpdateOne(...a),
  },
  User: { updateOne: jest.fn<AnyFn>() },
  UserOrganization: { countDocuments: (...a: unknown[]) => mockUserOrgCount(...a), create: jest.fn<AnyFn>(), distinct: () => ({ session: () => Promise.resolve([]) }), aggregate: (...a: unknown[]) => mockUserOrgAggregate(...a) },
  // seats.js (pulled in via organization-service) links against Invitation.
  Invitation: { distinct: () => ({ session: () => Promise.resolve([]) }) },
  OrgIdpConfig: {
    find: (...a: unknown[]) => mockIdpFind(...a),
    exists: jest.fn<AnyFn>(),
  },
  // Consumed transitively via organization-service.js -> roles-service.js.
  Role: { create: jest.fn<AnyFn>(), find: jest.fn<AnyFn>(), findOne: jest.fn<AnyFn>(), exists: jest.fn<AnyFn>() },
  RoleAssignment: { create: jest.fn<AnyFn>(), find: jest.fn<AnyFn>(), exists: jest.fn<AnyFn>(), countDocuments: jest.fn<AnyFn>() },
}));

const { organizationService } = await import('../src/services/organization-service.js');
const { ORG_SLUG_IMMUTABLE } = await import('../src/services/org-errors.js');


// Build a chain matching Organization.find(...).populate(...).sort(...).skip(...).limit(...).lean()
function makeFindChain(rows: unknown[]) {
  const chain: any = {};
  chain.populate = jest.fn(() => chain);
  chain.sort = jest.fn(() => chain);
  chain.skip = jest.fn(() => chain);
  chain.limit = jest.fn(() => chain);
  chain.lean = jest.fn(() => Promise.resolve(rows));
  return chain;
}

beforeEach(() => {
  mockOrgFind.mockReset();
  mockOrgFindById.mockReset();
  mockOrgFindOne.mockReset();
  mockOrgCount.mockReset();
  mockUserOrgCount.mockReset();
  mockUserOrgAggregate.mockReset();
  mockUserOrgAggregate.mockResolvedValue([]);
  mockIdpFind.mockReset();
  mockIdpDistinct.mockReset();
  mockIdpFind.mockReturnValue({ distinct: () => mockIdpDistinct() });
  mockIdpDistinct.mockResolvedValue([]);
});

describe('organizationService.list — tier filter + derived facets', () => {
  it('does not filter by tier when no tier argument is passed', async () => {
    mockOrgFind.mockReturnValue(makeFindChain([]));
    mockOrgCount.mockResolvedValue(0);

    await organizationService.list({ offset: 0, limit: 10 });
    expect(mockOrgFind).toHaveBeenCalledWith({});
  });

  it('adds the tier predicate to the Mongo filter when provided', async () => {
    mockOrgFind.mockReturnValue(makeFindChain([]));
    mockOrgCount.mockResolvedValue(0);

    await organizationService.list({ tier: 'pro', offset: 0, limit: 10 });
    expect(mockOrgFind).toHaveBeenCalledWith({ tier: 'pro' });
  });

  it('combines search regex with the tier filter', async () => {
    mockOrgFind.mockReturnValue(makeFindChain([]));
    mockOrgCount.mockResolvedValue(0);

    await organizationService.list({ search: 'acme', tier: 'enterprise', offset: 0, limit: 10 });
    expect(mockOrgFind).toHaveBeenCalledWith({
      $or: [
        { name: { $regex: 'acme', $options: 'i' } },
        { slug: { $regex: 'acme', $options: 'i' } },
      ],
      tier: 'enterprise',
    });
  });

  it('narrows to the requested ids when given', async () => {
    mockOrgFind.mockReturnValue(makeFindChain([]));
    mockOrgCount.mockResolvedValue(0);

    await organizationService.list({ ids: ['a'.repeat(24), 'b'.repeat(24)], offset: 0, limit: 10 });
    expect(mockOrgFind).toHaveBeenCalledWith({ _id: { $in: ['a'.repeat(24), 'b'.repeat(24)] } });
  });

  it('reports ownerId as the POPULATED owner\'s id, not "[object Object]"', async () => {
    // Regression: `.populate('owner', 'username email').lean()` yields a plain
    // object, and `owner.toString()` stringified it as "[object Object]".
    const rows = [
      { _id: 'o1', name: 'a', slug: 'a', owner: { _id: { toString: () => 'u-owner' }, username: 'x', email: 'x@e.com' } },
      { _id: 'o2', name: 'b', slug: 'b', owner: null },
    ];
    mockOrgFind.mockReturnValue(makeFindChain(rows));
    mockOrgCount.mockResolvedValue(2);

    const { organizations } = await organizationService.list({ offset: 0, limit: 10 });
    expect(organizations.map((o) => o.ownerId)).toEqual(['u-owner', undefined]);
  });

  it('derives kmsConfigured=true iff the org has an ACTIVE config (keyId AND ciphertext)', async () => {
    const rows = [
      { _id: 'o1', name: 'a', slug: 'a', kmsConfig: { keyId: 'alias/x', ciphertextBase64: 'AQID' } },
      { _id: 'o2', name: 'b', slug: 'b' },
      { _id: 'o3', name: 'c', slug: 'c', kmsConfig: {} },
      // A partial config is no config to the providers (and GET kms-config says so).
      { _id: 'o4', name: 'd', slug: 'd', kmsConfig: { keyId: 'alias/x' } },
    ];
    mockOrgFind.mockReturnValue(makeFindChain(rows));
    mockOrgCount.mockResolvedValue(4);
    mockUserOrgCount.mockResolvedValue(0);

    const { organizations } = await organizationService.list({ offset: 0, limit: 10 });
    expect(organizations.map((o) => [o.id, o.kmsConfigured])).toEqual([
      ['o1', true],
      ['o2', false],
      ['o3', false],
      ['o4', false],
    ]);
  });

  it('derives idpConfigured by intersecting page ids with OrgIdpConfig.distinct()', async () => {
    const rows = [
      { _id: 'o1', name: 'a', slug: 'a' },
      { _id: 'o2', name: 'b', slug: 'b' },
      { _id: 'o3', name: 'c', slug: 'c' },
    ];
    mockOrgFind.mockReturnValue(makeFindChain(rows));
    mockOrgCount.mockResolvedValue(3);
    mockUserOrgCount.mockResolvedValue(0);
    // Only o1 and o3 have an IdP doc on file.
    mockIdpDistinct.mockResolvedValue(['o1', 'o3']);

    const { organizations } = await organizationService.list({ offset: 0, limit: 10 });
    expect(organizations.map((o) => [o.id, o.idpConfigured])).toEqual([
      ['o1', true],
      ['o2', false],
      ['o3', true],
    ]);
  });

  it('echoes the org tier on each summary row when present', async () => {
    mockOrgFind.mockReturnValue(makeFindChain([
      { _id: 'o1', name: 'a', slug: 'a', tier: 'pro' },
      { _id: 'o2', name: 'b', slug: 'b' },
    ]));
    mockOrgCount.mockResolvedValue(2);
    mockUserOrgCount.mockResolvedValue(0);

    const { organizations } = await organizationService.list({ offset: 0, limit: 10 });
    expect(organizations[0].tier).toBe('pro');
    expect(organizations[1].tier).toBeUndefined();
  });
});

describe('organizationService.setTier', () => {
  beforeEach(() => { mockOrgUpdateOne.mockReset().mockResolvedValue({ matchedCount: 1 }); });
  /** The `$set` of the root's own tier write (a query update, not `org.save`). */
  const tierSet = () => {
    const call = mockOrgUpdateOne.mock.calls.find((c) => (c[1] as { $set?: { tier?: unknown } })?.$set?.tier !== undefined);
    expect(call).toBeDefined();
    expect(call![2]).toEqual(expect.objectContaining({ session: { id: 'test-session' } }));
    return (call![1] as { $set: Record<string, unknown> }).$set;
  };
  // Helper: build a Mongoose-shaped doc with markModified + save spies so we
  // can assert the doc is NOT saved (the write is a query-level update a
  // retried transaction body re-applies).
  function makeOrgDoc(initial: { _id: string; tier?: string; quotas?: unknown }) {
    return {
      _id: initial._id,
      tier: initial.tier,
      quotas: initial.quotas,
      markModified: jest.fn<AnyFn>(),
      save: jest.fn<AnyFn>().mockResolvedValue(undefined),
    } as unknown as { _id: string; tier?: string; quotas?: unknown; markModified: jest.Mock; save: jest.Mock };
  }

  it('returns null when the org does not exist', async () => {
    mockOrgFindById.mockResolvedValue(null);
    const result = await organizationService.setTier('missing-org', 'pro');
    expect(result).toBeNull();
  });

  it('is a no-op when newTier equals existing tier', async () => {
    const org = makeOrgDoc({ _id: 'o1', tier: 'pro', quotas: { plugins: 100 } });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.setTier('o1', 'pro');

    expect(result).toEqual({ id: 'o1', previousTier: 'pro', tier: 'pro' });
    expect(org.save).not.toHaveBeenCalled();
    expect(mockOrgUpdateOne).not.toHaveBeenCalled();
  });

  it('updates tier and reseeds quotas from the new tier config', async () => {
    const org = makeOrgDoc({ _id: 'o1', tier: 'developer', quotas: { plugins: 10 } });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.setTier('o1', 'pro');

    expect(result).toEqual({ id: 'o1', previousTier: 'developer', tier: 'pro' });
    expect(org.tier).toBe('pro');
    // Quotas reseeded from PLAN_TIERS.pro.limits — schema requires every
    // PlanTierLimits field (storageBytes/dashboards/etc.), so the spread
    // brings them all over.
    expect(org.quotas).toEqual({
      plugins: 100,
      pipelines: 50,
      apiCalls: 10000,
      aiCalls: 1000,
      storageBytes: 107374182400,
      dashboards: 200,
      alertRules: 500,
      alertDestinations: 50,
      idpConfigs: 5,
      seats: 3,
    });
    expect(org.save).not.toHaveBeenCalled();
    expect(tierSet()).toEqual({ tier: 'pro', quotas: org.quotas });
  });

  it('preserves a bundle-raised seat cap while lowering non-purchased dims on a tier change', async () => {
    // Team account carrying a seat_pack bundle: pooled seat cap raised to 15 on
    // the org doc (team base 10 + 5 purchased). Downgrading the tier to pro must
    // NOT strand those paid-for seats, but must still reseed the other dims.
    const org = makeOrgDoc({ _id: 'o1', tier: 'team', quotas: { plugins: 999, seats: 15 } });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.setTier('o1', 'pro');

    expect(result?.tier).toBe('pro');
    // seats preserved (15 > pro base 3) — purchased capacity survives the reseed.
    expect((org.quotas as { seats: number }).seats).toBe(15);
    // a non-purchased dim reseeds down to the new tier base (pro plugins = 100).
    expect((org.quotas as { plugins: number }).plugins).toBe(100);
    expect((tierSet().quotas as { seats: number }).seats).toBe(15);
  });

  it('preserves an unlimited (-1) seat cap across a tier reseed', async () => {
    const org = makeOrgDoc({ _id: 'o1', tier: 'enterprise', quotas: { plugins: 5, seats: -1 } });
    mockOrgFindById.mockResolvedValue(org);

    await organizationService.setTier('o1', 'pro');
    // -1 (unlimited) outranks pro's finite base of 3 → stays unlimited.
    expect((org.quotas as { seats: number }).seats).toBe(-1);
    expect((org.quotas as { plugins: number }).plugins).toBe(100);
  });

  it('reseeds seats to the new tier base when the current cap holds no purchased capacity', async () => {
    // developer base seats (1), no bundle. Upgrading to pro should take the new
    // pro base (3) — nothing purchased to preserve.
    const org = makeOrgDoc({ _id: 'o1', tier: 'developer', quotas: { plugins: 10, seats: 1 } });
    mockOrgFindById.mockResolvedValue(org);

    await organizationService.setTier('o1', 'pro');
    expect((org.quotas as { seats: number }).seats).toBe(3);
  });

  it('reports the pre-change tier and reseeds every limit on an upgrade to enterprise', async () => {
    const org = makeOrgDoc({ _id: 'o1', tier: 'developer', quotas: { plugins: 10 } });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.setTier('o1', 'enterprise');

    expect(result?.previousTier).toBe('developer');
    expect(result?.tier).toBe('enterprise');
    expect(org.tier).toBe('enterprise');
    // PLAN_TIERS.enterprise (mock): every limit -1.
    expect(org.quotas).toEqual({
      plugins: -1,
      pipelines: -1,
      apiCalls: -1,
      aiCalls: -1,
      storageBytes: -1,
      dashboards: -1,
      alertRules: -1,
      alertDestinations: -1,
      idpConfigs: -1,
      seats: -1,
    });
  });

  it('saves without reseeding quotas if no tier config exists', async () => {
    // Unknown tier passed in (TypeScript would normally reject this; testing
    // the config-lookup guard). This branch keeps the system safe if the
    // tier vocab and the quota config drift apart.
    const org = makeOrgDoc({ _id: 'o1', tier: 'developer', quotas: { plugins: 10 } });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.setTier('o1', 'ghost-tier' as never);
    expect(result?.tier).toBe('ghost-tier');
    // quotas unchanged since the tier config lookup returned undefined.
    expect(org.quotas).toEqual({ plugins: 10 });
    expect(tierSet()).toEqual({ tier: 'ghost-tier' });
  });
});

describe('organizationService.update — self-serve identity (name/slug)', () => {
  // Mongoose-shaped org doc with a save() spy; slug uniqueness is probed via
  // Organization.findOne(...).select('_id').lean().
  function makeOrgDoc(initial: { _id: string; name?: string; slug?: string; description?: string }) {
    return {
      _id: initial._id,
      name: initial.name ?? 'Acme',
      slug: initial.slug ?? 'acme',
      description: initial.description ?? '',
      save: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
  }

  it('returns null when the org does not exist', async () => {
    mockOrgFindById.mockResolvedValue(null);
    expect(await organizationService.update('missing', { name: 'New' })).toBeNull();
  });

  it('updates the name and returns the summary plus what it replaced', async () => {
    const org = makeOrgDoc({ _id: 'o1', name: 'Old', slug: 'old' });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.update('o1', { name: 'New Name' });

    expect(org.name).toBe('New Name');
    expect(org.save).toHaveBeenCalled();
    expect(result).toEqual({
      organization: { id: 'o1', name: 'New Name', slug: 'old', description: '' },
      before: { id: 'o1', name: 'Old', slug: 'old', description: '' },
    });
  });

  it('refuses a slug change: a slug is set once, at creation', async () => {
    const org = makeOrgDoc({ _id: 'o1', slug: 'old' });
    mockOrgFindById.mockResolvedValue(org);

    await expect(organizationService.update('o1', { slug: 'new-slug' })).rejects.toThrow(ORG_SLUG_IMMUTABLE);
    expect(org.slug).toBe('old');
    expect(org.save).not.toHaveBeenCalled();
  });

  it('accepts the stored slug back unchanged (normalized), with a rename', async () => {
    const org = makeOrgDoc({ _id: 'o1', name: 'Old', slug: 'old' });
    mockOrgFindById.mockResolvedValue(org);

    const result = await organizationService.update('o1', { name: 'Renamed', slug: '  OLD ' });

    expect(org.slug).toBe('old');
    expect(org.save).toHaveBeenCalled();
    expect(result?.organization).toEqual({ id: 'o1', name: 'Renamed', slug: 'old', description: '' });
  });
});

describe('organizationService.getPipelineOrganization — the identity an org\'s pipelines carry', () => {
  // Chain: Organization.findById(toOrgId(id)).select(...).lean()
  const orgs = (rows: Record<string, unknown>) =>
    mockOrgFindById.mockImplementation((id: unknown) => ({ select: () => ({ lean: () => Promise.resolve(rows[String(id)] ?? null) }) }));

  it('is the slug for a top-level org', async () => {
    orgs({ root: { slug: 'acme', parentOrgId: null } });
    expect(await organizationService.getPipelineOrganization('root')).toEqual({ slug: 'acme', rootSlug: null, organization: 'acme' });
  });

  it('is <root-slug>-<team-slug> for a team, walking to the ROOT ancestor', async () => {
    orgs({
      team: { slug: 'frontend', parentOrgId: 'mid' },
      mid: { slug: 'eng', parentOrgId: 'root' },
      root: { slug: 'acme', parentOrgId: null },
    });
    expect(await organizationService.getPipelineOrganization('team')).toEqual({ slug: 'frontend', rootSlug: 'acme', organization: 'acme-frontend' });
  });

  it('is null for an unknown or soft-deleted org', async () => {
    orgs({ gone: { slug: 'gone', parentOrgId: null, deletedAt: new Date() } });
    expect(await organizationService.getPipelineOrganization('missing')).toBeNull();
    expect(await organizationService.getPipelineOrganization('gone')).toBeNull();
  });
});

describe('organizationService.checkParentEligible — team nesting (org → team hierarchy)', () => {
  // Chain: Organization.findById(toOrgId(id)).select('parentOrgId').lean()
  const findByIdReturns = (doc: unknown) =>
    mockOrgFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(doc) }) });

  it('returns "not-found" when the parent does not exist', async () => {
    findByIdReturns(null);
    expect(await organizationService.checkParentEligible('missing')).toBe('not-found');
  });

  it('returns "ok" when the parent is a root org on a team/enterprise tier', async () => {
    findByIdReturns({ parentOrgId: null, tier: 'enterprise' });
    expect(await organizationService.checkParentEligible('root-1')).toBe('ok');
  });

  it('returns "tier-forbidden" when the root org is on developer/pro (teams gated)', async () => {
    findByIdReturns({ parentOrgId: null, tier: 'pro' });
    expect(await organizationService.checkParentEligible('root-1')).toBe('tier-forbidden');
  });

  it('returns "not-root" when the parent is itself a team (one nesting level max)', async () => {
    findByIdReturns({ parentOrgId: 'root-1', tier: 'enterprise' });
    expect(await organizationService.checkParentEligible('team-1')).toBe('not-root');
  });
});
