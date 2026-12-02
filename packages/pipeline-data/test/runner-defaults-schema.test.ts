// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org default connector (`pipeline_runner_defaults`), against the shipped
 * init script (PGlite): one row per org, deleting the connector row cascades
 * the default away, tenant isolation, the drizzle mirror, and the ownership
 * entry that makes an org purge / export cover it.
 */

import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { ORG_DATA_OWNERSHIP } from '../src/api/org-data-ownership.js';
import { schema } from '../src/database/drizzle-schema.js';
import { asTenant, bootInitDb } from '../src/testing/pglite-init.js';

const ORG_A = 'org-a';
const ORG_B = 'org-b';

let db: PGlite;
beforeAll(async () => { db = await bootInitDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec('DELETE FROM pipeline_runner_defaults; DELETE FROM pipeline_runners;');
});

async function runner(org: string, label: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    "INSERT INTO pipeline_runners (org_id, label, status) VALUES ($1, $2, 'active') RETURNING id", [org, label]);
  return r.rows[0]!.id;
}

describe('pipeline_runner_defaults', () => {
  it('holds one default per org, replaced by an upsert', async () => {
    const a = await runner(ORG_A, 'prod');
    const b = await runner(ORG_A, 'staging');
    await db.query('INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, $2, $3)', [ORG_A, a, 'u1']);
    await expect(db.query('INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, $2, $3)', [ORG_A, b, 'u1'])).rejects.toThrow();
    await db.query(
      'INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, $2, $3) ON CONFLICT (org_id) DO UPDATE SET runner_id = EXCLUDED.runner_id',
      [ORG_A, b, 'u2']);
    const rows = await db.query<{ runner_id: string; set_at: Date }>('SELECT runner_id, set_at FROM pipeline_runner_defaults WHERE org_id = $1', [ORG_A]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.runner_id).toBe(b);
    expect(rows.rows[0]!.set_at).toBeInstanceOf(Date);
  });

  it('a team may point at its parent\'s connector, and deleting the connector row removes every default on it', async () => {
    const parentRunner = await runner(ORG_A, 'shared');
    await db.query('INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, $2, $3), ($4, $2, $3)', [ORG_A, parentRunner, 'u1', ORG_B]);
    await db.query('DELETE FROM pipeline_runners WHERE id = $1', [parentRunner]);
    expect((await db.query('SELECT 1 FROM pipeline_runner_defaults')).rows).toHaveLength(0);
  });

  it('refuses a default naming no connector', async () => {
    await expect(db.query('INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, gen_random_uuid(), $2)', [ORG_A, 'u1'])).rejects.toThrow();
  });

  it('is own-org only: another org neither sees nor writes it', async () => {
    const a = await runner(ORG_A, 'prod');
    await db.query('INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, $2, $3)', [ORG_A, a, 'u1']);
    await asTenant(db, { orgId: ORG_B }, async (q) => {
      expect((await q.query('SELECT 1 FROM pipeline_runner_defaults')).rows).toHaveLength(0);
    });
    await expect(asTenant(db, { orgId: ORG_B }, (q) => q.query(
      'INSERT INTO pipeline_runner_defaults (org_id, runner_id, set_by) VALUES ($1, $2, $3)', [ORG_A, a, 'u1']))).rejects.toThrow();
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      expect((await q.query('SELECT 1 FROM pipeline_runner_defaults')).rows).toHaveLength(1);
    });
  });

  it('the drizzle table mirrors the SQL columns', () => {
    const t = schema.pipelineRunnerDefault;
    expect(getTableName(t)).toBe('pipeline_runner_defaults');
    expect(Object.values(getTableColumns(t)).map((c) => c.name).sort()).toEqual(['org_id', 'runner_id', 'set_at', 'set_by']);
  });

  it('an org purge removes it (hard), and the export carries it', () => {
    expect(ORG_DATA_OWNERSHIP.pipeline.hard.map((t) => t.name)).toContain('pipeline_runner_defaults');
  });
});
