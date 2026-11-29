// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Quota's org-scoped WRITES against a real MongoDB, with the same
 * `strictQuery: true` the service runs under (api-server `connectMongo`).
 *
 *  - `purgeOrg` must delete only the purged org's rows. Under `strictQuery` a
 *    filter naming a path the model does not declare is STRIPPED, so a
 *    `deleteMany` keyed on the wrong field becomes `deleteMany({})` and wipes
 *    every tenant's rows — a mock that only checks the filter it was handed
 *    cannot see that.
 *  - `syncEntitlements` (billing's entitlement-sync leg) must refuse a push
 *    older than the last one applied: billing's durable retry redelivers a
 *    failed sync with its ORIGINAL `occurredAt`, and applying it after a newer
 *    plan change rolled the account's tier and limits back.
 *
 * Gated behind RUN_MONGO_INTEGRATION (skipped locally, REQUIRED on CI).
 */

import { it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { integrationSuite, MONGOD_VERSION } from './helpers/integration-gate.js';

const suite = integrationSuite();

suite('quota org-scoped writes (real Mongo)', () => {
  let mongod: { getUri: () => string; stop: () => Promise<boolean> };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let mongoose: any, Organization: any, QuotaNotice: any, QuotaNoticeSettings: any, AiDraftOutcomeBucket: any, quotaService: any;
  /* eslint-enable @typescript-eslint/no-explicit-any */

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = (await import('mongoose')).default;
    mongod = await MongoMemoryServer.create({ binary: { version: MONGOD_VERSION } });
    process.env.MONGODB_URI = mongod.getUri();
    // What the running service sets (api-server connectMongo).
    mongoose.set('strictQuery', true);
    await mongoose.connect(mongod.getUri());
    ({ Organization } = await import('../src/models/organization.js'));
    ({ QuotaNotice, QuotaNoticeSettings } = await import('../src/models/quota-notice.js'));
    ({ AiDraftOutcomeBucket } = await import('../src/models/ai-draft-outcome.js'));
    await Promise.all([Organization.init(), QuotaNotice.init(), QuotaNoticeSettings.init(), AiDraftOutcomeBucket.init()]);
    ({ quotaService } = await import('../src/services/quota-service.js'));
  }, 180_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      Organization.deleteMany({}), QuotaNotice.deleteMany({}), QuotaNoticeSettings.deleteMany({}), AiDraftOutcomeBucket.deleteMany({}),
    ]);
  });

  async function seedOrg(fields: Record<string, unknown> = {}): Promise<string> {
    const id = new mongoose.Types.ObjectId();
    await Organization.collection.insertOne({
      _id: id, name: `org-${id}`, slug: `o${id}`, tier: 'developer', parentOrgId: null, quotas: { plugins: 100 }, usage: {}, ...fields,
    });
    return id.toHexString();
  }

  it('purgeOrg drops only the purged org\'s notices, settings and draft outcomes', async () => {
    const gone = await seedOrg();
    const kept = await seedOrg();
    for (const rootOrgId of [gone, kept]) {
      await QuotaNotice.create({ rootOrgId, quotaType: 'plugins', periodResetAt: '2026-12-01', threshold: 80 });
      await QuotaNoticeSettings.create({ orgId: rootOrgId, enabled: true });
      await AiDraftOutcomeBucket.create({ orgId: rootOrgId, rootOrgId, hour: new Date(), feature: 'pipeline-generate', outcome: 'accepted', count: 1 });
    }

    const tables = await quotaService.purgeOrg(gone);

    expect(tables).toMatchObject({ organizations: 1, quotaNotices: 1, quotaNoticeSettings: 1, aiDraftOutcomeBuckets: 1 });
    expect(await QuotaNotice.countDocuments({ rootOrgId: kept })).toBe(1);
    expect(await QuotaNotice.countDocuments({ rootOrgId: gone })).toBe(0);
    expect(await QuotaNoticeSettings.countDocuments({ orgId: kept })).toBe(1);
    expect(await AiDraftOutcomeBucket.countDocuments({ orgId: kept })).toBe(1);
    expect(await AiDraftOutcomeBucket.countDocuments({ orgId: gone })).toBe(0);
  });

  it('syncEntitlements applies a newer push and refuses an older one (a stale retry)', async () => {
    const orgId = await seedOrg();

    const newer = await quotaService.syncEntitlements(orgId, { tier: 'pro', quotas: { plugins: 500 } }, new Date('2026-11-02T00:00:00Z'));
    expect(newer.applied).toBe(true);
    expect(newer.quota.tier).toBe('pro');

    // The earlier change's retry lands after the newer one: it must not win.
    const stale = await quotaService.syncEntitlements(orgId, { tier: 'developer', quotas: { plugins: 100 } }, new Date('2026-11-01T00:00:00Z'));
    expect(stale.applied).toBe(false);
    expect(stale.quota.tier).toBe('pro');
    expect(stale.quota.quotas.plugins.limit).toBe(500);

    const doc = await Organization.collection.findOne({ _id: new mongoose.Types.ObjectId(orgId) });
    expect(doc.tier).toBe('pro');
    expect(doc.quotas.plugins).toBe(500);
  });

  it('syncEntitlements re-applies a redelivery of the SAME change (idempotent)', async () => {
    const orgId = await seedOrg();
    const at = new Date('2026-11-02T00:00:00Z');
    await quotaService.syncEntitlements(orgId, { tier: 'pro' }, at);
    const again = await quotaService.syncEntitlements(orgId, { tier: 'pro' }, at);
    expect(again.applied).toBe(true);
  });

  it('syncEntitlements still refuses a team and a missing org', async () => {
    const root = await seedOrg();
    const team = await seedOrg({ parentOrgId: root });
    await expect(quotaService.syncEntitlements(team, { tier: 'pro' }, new Date())).rejects.toThrow(/is a team/);
    await expect(quotaService.syncEntitlements(new mongoose.Types.ObjectId().toHexString(), { tier: 'pro' }, new Date()))
      .rejects.toThrow(/Organization not found/);
  });
});
