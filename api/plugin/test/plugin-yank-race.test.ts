// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pluginService.yankVersion` / `unyankVersion` against a REAL Postgres
 * (PGlite, the shipped postgres-init.sql, as the RLS-enforced app role): two
 * callers holding the SAME pre-read row. The already-(un)yanked check reads
 * that row, so only the UPDATE's own condition can stop the second caller from
 * overwriting the first yank's time and reason (and notifying twice).
 */

import { describe, it, expect, afterAll, beforeEach, jest } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

const realPipelineData = await import('@pipeline-builder/pipeline-data');
const { bootTestDb } = await import('./helpers/pglite-db.js');
const testDb = await bootTestDb(() => realPipelineData.getTenantContext());
const raw = testDb.raw;

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  ...realPipelineData,
  withTenantTx: testDb.withTenantTx,
}));

const { pluginService } = await import('../src/services/plugin-service.js');
const { schema } = realPipelineData;
const { eq } = await import('drizzle-orm');

afterAll(async () => { await raw.close(); });

const ORG = 'aaaaaaaaaaaaaaaaaaaaaaa1';
let id = '';

const asOrg = <T>(fn: () => Promise<T>) => realPipelineData.runWithTenantContext({ orgId: ORG, isSuperAdmin: false }, fn);
const rowNow = async () => (await raw.query<any>('SELECT yanked_at, yank_reason FROM plugins WHERE id = $1', [id])).rows[0];
const loaded = () => asOrg(() => testDb.withTenantTx(async (tx) => (await tx.select().from(schema.plugin).where(eq(schema.plugin.id, id)))[0]!));

beforeEach(async () => {
  await raw.exec('DELETE FROM plugins');
  const r = await raw.query<{ id: string }>(
    "INSERT INTO plugins (org_id, name, version, created_by, updated_by, visibility) VALUES ($1, 'lint', '1.0.0', 'u-1', 'u-1', 'org') RETURNING id", [ORG]);
  id = r.rows[0]!.id;
  jest.spyOn(pluginService as any, 'afterWrite').mockResolvedValue(undefined as never);
  jest.spyOn(pluginService as any, 'refreshDeclared').mockImplementation(() => undefined);
});

describe('a stale pre-read row', () => {
  it('REGRESSION: the second yank is a 409 and the first yank\'s reason stands', async () => {
    const stale = await loaded();
    await asOrg(() => pluginService.yankVersion(stale, ORG, 'u-1', 'first'));
    await expect(asOrg(() => pluginService.yankVersion(stale, ORG, 'u-2', 'second'))).rejects.toMatchObject({ statusCode: 409 });
    expect((await rowNow()).yank_reason).toBe('first');
  });

  it('the second unyank is a 409 too', async () => {
    await asOrg(async () => pluginService.yankVersion(await loaded(), ORG, 'u-1', 'r'));
    const stale = await loaded();
    await asOrg(() => pluginService.unyankVersion(stale, ORG, 'u-1'));
    await expect(asOrg(() => pluginService.unyankVersion(stale, ORG, 'u-2'))).rejects.toMatchObject({ statusCode: 409 });
  });
});
