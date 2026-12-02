// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0
/**
 * The vulnerability rescan's run history (`plugin_vuln_rescan_runs`), against
 * the shipped init script (PGlite): one row per pass with the cron slot it ran
 * for, at most ONE running pass at a time (the guard two pods racing a slot hit),
 * the trigger / outcome vocabularies, a finished time exactly when the pass is no
 * longer running, system-org-only access, and the drizzle mirror.
 */
import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { schema } from '../src/database/drizzle-schema.js';
import { asTenant, bootInitDb } from '../src/testing/pglite-init.js';

const SYSTEM_ORG = '000000000000000000000001';
let db: PGlite;

beforeAll(async () => { db = await bootInitDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => { await db.exec('TRUNCATE plugin_vuln_rescan_runs;'); });

function insert(q: PGlite, over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { slot_at: '2026-12-02T01:00:00Z', trigger: 'schedule', ...over };
  const cols = Object.keys(row);
  const params = cols.map((_, i) => '$' + String(i + 1));
  return q.query(
    'INSERT INTO plugin_vuln_rescan_runs (' + cols.join(', ') + ') VALUES (' + params.join(', ') + ') RETURNING id',
    Object.values(row),
  );
}

describe('plugin_vuln_rescan_runs', () => {
  it('starts a pass as running, and finishes it with its counts', async () => {
    const { rows } = await insert(db);
    const id = (rows[0] as { id: string }).id;
    const started = await db.query<{ outcome: string; finished_at: Date | null; started_at: Date; heartbeat_at: Date }>(
      'SELECT outcome, finished_at, started_at, heartbeat_at FROM plugin_vuln_rescan_runs WHERE id = $1', [id]);
    expect(started.rows[0]).toMatchObject({ outcome: 'running', finished_at: null });
    expect(started.rows[0]!.started_at).toBeInstanceOf(Date);
    expect(started.rows[0]!.heartbeat_at).toBeInstanceOf(Date);
    await db.query(
      "UPDATE plugin_vuln_rescan_runs SET outcome = 'completed', finished_at = now(), total = 3, rescanned = 3, failed_images = 0, listed = 1, new_critical_or_high = 0, flagged = 0 WHERE id = $1",
      [id]);
    expect((await db.query("SELECT 1 FROM plugin_vuln_rescan_runs WHERE outcome = 'completed'")).rows).toHaveLength(1);
  });

  it('allows at most ONE running pass', async () => {
    await insert(db);
    await expect(insert(db, { slot_at: '2026-12-03T01:00:00Z' })).rejects.toThrow();
    await db.query("UPDATE plugin_vuln_rescan_runs SET outcome = 'failed', finished_at = now(), error = 'x', retry_at = now()");
    await expect(insert(db, { slot_at: '2026-12-03T01:00:00Z' })).resolves.toBeDefined();
  });

  it('refuses an unknown trigger or outcome, and a finish time that disagrees with the outcome', async () => {
    await expect(insert(db, { trigger: 'cron' })).rejects.toThrow();
    await expect(insert(db, { outcome: 'done' })).rejects.toThrow();
    await expect(insert(db, { outcome: 'completed' })).rejects.toThrow(); // finished without a finish time
    await expect(insert(db, { finished_at: '2026-12-02T02:00:00Z' })).rejects.toThrow(); // running with one
  });

  it('is system-org only: a customer org neither sees nor writes it', async () => {
    await insert(db);
    await asTenant(db, { orgId: 'org-a' }, async (q) => {
      expect((await q.query('SELECT 1 FROM plugin_vuln_rescan_runs')).rows).toHaveLength(0);
    });
    await expect(asTenant(db, { orgId: 'org-a' }, (q) =>
      insert(q, { slot_at: '2026-12-04T01:00:00Z', outcome: 'failed', finished_at: '2026-12-04T02:00:00Z' }))).rejects.toThrow();
    await asTenant(db, { orgId: SYSTEM_ORG }, async (q) => {
      expect((await q.query('SELECT 1 FROM plugin_vuln_rescan_runs')).rows).toHaveLength(1);
    });
  });

  it('is RLS-enabled and FORCEd', async () => {
    const r = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'plugin_vuln_rescan_runs'");
    expect(r.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it('the drizzle table mirrors the SQL columns', () => {
    const t = schema.pluginVulnRescanRun;
    expect(getTableName(t)).toBe('plugin_vuln_rescan_runs');
    expect(Object.values(getTableColumns(t)).map((c) => c.name).sort()).toEqual([
      'error', 'failed_images', 'finished_at', 'flagged', 'heartbeat_at', 'id', 'listed', 'new_critical_or_high',
      'outcome', 'requested_by', 'rescanned', 'retry_at', 'slot_at', 'started_at', 'total', 'trigger',
    ]);
  });
});
