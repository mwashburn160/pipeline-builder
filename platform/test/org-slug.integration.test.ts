// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Real-Mongo test for the Organization model's slug pre-validate hook: names
 * with no ASCII alphanumerics must not all collapse onto one empty slug (the
 * second such org used to get "-1"), and long names must yield a slug the
 * edit schema and the per-org namespace both accept.
 *
 * Gated behind RUN_MONGO_INTEGRATION (skipped by default).
 */

import { it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { integrationSuite } from './helpers/integration-gate.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0000000000000000000000000000000000000000000000000000000000000000';
process.env.JWT_SECRET ||= 'test-only-jwt-secret';

const MONGOD_VERSION = process.env.MONGOMS_VERSION || '6.0.14';
const suite = integrationSuite();

suite('Organization slug generation (real Mongo)', () => {
  let mongod: { getUri: () => string; stop: () => Promise<boolean> };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let mongoose: any, m: any, slugRule: any;
  /* eslint-enable @typescript-eslint/no-explicit-any */

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = (await import('mongoose')).default;
    mongod = await MongoMemoryServer.create({ binary: { version: MONGOD_VERSION } });
    process.env.MONGODB_URI = mongod.getUri();
    await mongoose.connect(process.env.MONGODB_URI);
    m = await import('../src/models/index.js');
    await m.Organization.init();
    slugRule = await import('../src/constants/org-slug.js');
  }, 180_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  beforeEach(async () => {
    await m.Organization.deleteMany({});
  });

  const create = (name: string) => m.Organization.create({ name, owner: new mongoose.Types.ObjectId() });

  it('gives non-Latin names distinct org<hex> slugs', async () => {
    const a = await create('日本語チーム');
    const b = await create('日本語チーム');
    const c = await create('🚀🔥🎉');
    for (const org of [a, b, c]) expect(org.slug).toMatch(/^org[0-9a-f]{6}$/);
    expect(new Set([a.slug, b.slug, c.slug]).size).toBe(3);
  });

  it('suffixes colliding Latin names', async () => {
    expect((await create('Acme Corp')).slug).toBe('acmecorp');
    expect((await create('Acme Corp')).slug).toBe('acmecorp2');
    expect((await create('ACME corp')).slug).toBe('acmecorp3');
  });

  it('truncates a long name so base<n> fits the slug rule', async () => {
    const name = 'Extraordinarily Long Organization Name For Testing Truncation Behaviour';
    const first = await create(name);
    const second = await create(name);
    for (const org of [first, second]) {
      expect(org.slug.length).toBeLessThanOrEqual(slugRule.ORG_SLUG_MAX);
      expect(org.slug).toMatch(slugRule.ORG_SLUG_PATTERN);
    }
    expect(second.slug).toBe(`${first.slug}2`);
    for (const org of [first, second]) expect(org.slug).not.toMatch(/[-_]/);
  });

  it('keeps the slug through a rename: a slug is set once, at creation', async () => {
    const org = await create('Acme Corp');
    org.name = 'Globex Industries';
    await org.save();
    const reread = await m.Organization.findById(org._id).lean();
    expect(reread.name).toBe('Globex Industries');
    expect(reread.slug).toBe('acmecorp');
  });

  it('ignores a direct slug write on an existing org (the field is immutable)', async () => {
    const org = await create('Acme Corp');
    org.slug = 'other';
    await org.save();
    expect((await m.Organization.findById(org._id).lean()).slug).toBe('acmecorp');
  });

  it('refuses a slug change through organizationService.update, and accepts the stored slug', async () => {
    const { organizationService } = await import('../src/services/organization-service.js');
    const { ORG_SLUG_IMMUTABLE } = await import('../src/services/org-errors.js');
    const org = await create('Acme Corp');
    await expect(organizationService.update(String(org._id), { slug: 'acme' })).rejects.toThrow(ORG_SLUG_IMMUTABLE);
    const ok = await organizationService.update(String(org._id), { name: 'Acme Renamed', slug: 'acmecorp' });
    expect(ok?.organization).toMatchObject({ name: 'Acme Renamed', slug: 'acmecorp' });
  });

  it('names a team\'s pipelines <root-slug>-<team-slug>, a root\'s after its slug', async () => {
    const { organizationService } = await import('../src/services/organization-service.js');
    const root = await create('Acme');
    const team = await m.Organization.create({ name: 'Front-End_Team', owner: new mongoose.Types.ObjectId(), parentOrgId: root._id });
    expect(team.slug).toBe('frontendteam');
    expect(await organizationService.getPipelineOrganization(String(root._id))).toEqual({ slug: 'acme', rootSlug: null, organization: 'acme' });
    expect(await organizationService.getPipelineOrganization(String(team._id))).toEqual({ slug: 'frontendteam', rootSlug: 'acme', organization: 'acme-frontendteam' });
    await m.Organization.updateOne({ _id: team._id }, { $set: { deletedAt: new Date() } });
    expect(await organizationService.getPipelineOrganization(String(team._id))).toBeNull();
  });

  it('refuses a hyphenated or underscored slug at save, saying the rule', async () => {
    const { ORG_SLUG_PATTERN_MESSAGE } = await import('../src/constants/org-slug.js');
    for (const slug of ['acme-corp', 'acme_corp', '9lives']) {
      const err = await m.Organization.create({ name: 'Acme', slug, owner: new mongoose.Types.ObjectId() }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect(String(err.message)).toContain(ORG_SLUG_PATTERN_MESSAGE);
    }
  });
});
