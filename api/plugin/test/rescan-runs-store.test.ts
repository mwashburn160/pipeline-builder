// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The rescan's run-history store (services/rescan-runs.ts) against the REAL
 * `plugin_vuln_rescan_runs` table (PGlite + the shipped init script): starting
 * a pass, refusing a second running one, heartbeats, finishing (completed with
 * its counts and covered slot, or failed with a retry time), the newest row, the
 * failures for a slot, the last completion, the recent list and pruning.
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

const { rescanRunStore } = await import('../src/services/rescan-runs.js');

afterAll(async () => { await raw.close(); });
beforeEach(async () => { await raw.exec('TRUNCATE plugin_vuln_rescan_runs'); });

const at = (iso: string) => new Date(iso);
const COUNTS = { total: 4, rescanned: 3, failed: 1, listed: 2, newCriticalOrHigh: 1, flagged: 0 };

describe('rescanRunStore', () => {
  it('starts a running pass, and refuses a second one while it runs', async () => {
    const id = await rescanRunStore.start({ slotAt: at('2026-12-02T01:00:00Z'), trigger: 'schedule', requestedBy: null });
    expect(id).toEqual(expect.any(String));
    expect(await rescanRunStore.start({ slotAt: at('2026-12-02T01:00:00Z'), trigger: 'manual', requestedBy: 'u-1' })).toBeNull();
    const latest = await rescanRunStore.latest();
    expect(latest).toMatchObject({ id, outcome: 'running', trigger: 'schedule', slotAt: at('2026-12-02T01:00:00Z') });
  });

  it('completes a pass with its counts and the slot it covered', async () => {
    const id = (await rescanRunStore.start({ slotAt: at('2026-12-01T01:00:00Z'), trigger: 'schedule', requestedBy: null }))!;
    await rescanRunStore.complete(id, { slotAt: at('2026-12-02T01:00:00Z'), counts: COUNTS });
    const row = (await raw.query<any>('SELECT * FROM plugin_vuln_rescan_runs WHERE id = $1', [id])).rows[0];
    expect(row).toMatchObject({ outcome: 'completed', total: 4, rescanned: 3, failed_images: 1, listed: 2, new_critical_or_high: 1, flagged: 0 });
    expect(row.slot_at).toEqual(at('2026-12-02T01:00:00Z'));
    expect(row.finished_at).toBeInstanceOf(Date);
    expect(await rescanRunStore.lastCompletedAt()).toEqual(row.finished_at);
  });

  it('fails a pass with its error and retry time, and counts the failures for its slot', async () => {
    const slot = at('2026-12-02T01:00:00Z');
    const a = (await rescanRunStore.start({ slotAt: slot, trigger: 'schedule', requestedBy: null }))!;
    await rescanRunStore.fail(a, { outcome: 'stale_db', error: 'db too old', retryAt: at('2026-12-02T01:05:00Z') });
    const b = (await rescanRunStore.start({ slotAt: slot, trigger: 'schedule', requestedBy: null }))!;
    await rescanRunStore.fail(b, { outcome: 'failed', error: 'boom', retryAt: at('2026-12-02T01:20:00Z') });
    expect(await rescanRunStore.failuresForSlot(slot)).toBe(2);
    expect(await rescanRunStore.latest()).toMatchObject({ id: b, outcome: 'failed', retryAt: at('2026-12-02T01:20:00Z') });
    expect(await rescanRunStore.lastCompletedAt()).toBeNull();
  });

  it('refreshes a running pass\'s heartbeat', async () => {
    const id = (await rescanRunStore.start({ slotAt: at('2026-12-02T01:00:00Z'), trigger: 'schedule', requestedBy: null }))!;
    await raw.query("UPDATE plugin_vuln_rescan_runs SET heartbeat_at = '2026-01-01T00:00:00Z' WHERE id = $1", [id]);
    await rescanRunStore.heartbeat(id);
    const hb = (await raw.query<{ heartbeat_at: Date }>('SELECT heartbeat_at FROM plugin_vuln_rescan_runs WHERE id = $1', [id])).rows[0]!.heartbeat_at;
    expect(hb.getTime()).toBeGreaterThan(at('2026-06-01T00:00:00Z').getTime());
  });

  it('lists the most recent runs, newest first, with the requester', async () => {
    for (const [i, slot] of ['2026-11-30', '2026-12-01', '2026-12-02'].entries()) {
      const id = (await rescanRunStore.start({ slotAt: at(`${slot}T01:00:00Z`), trigger: i === 2 ? 'manual' : 'schedule', requestedBy: i === 2 ? 'u-9' : null }))!;
      await raw.query('UPDATE plugin_vuln_rescan_runs SET started_at = $2 WHERE id = $1', [id, at(`${slot}T01:00:30Z`)]);
      await rescanRunStore.complete(id, { slotAt: at(`${slot}T01:00:00Z`), counts: COUNTS });
    }
    const recent = await rescanRunStore.recent(2);
    expect(recent.map((r) => r.slotAt.toISOString())).toEqual(['2026-12-02T01:00:00.000Z', '2026-12-01T01:00:00.000Z']);
    expect(recent[0]).toMatchObject({ trigger: 'manual', requestedBy: 'u-9', outcome: 'completed', total: 4 });
  });

  it('prunes finished runs older than a cutoff, never a running one', async () => {
    const old = (await rescanRunStore.start({ slotAt: at('2025-01-01T01:00:00Z'), trigger: 'schedule', requestedBy: null }))!;
    await rescanRunStore.complete(old, { slotAt: at('2025-01-01T01:00:00Z'), counts: COUNTS });
    await raw.query("UPDATE plugin_vuln_rescan_runs SET started_at = '2025-01-01T01:00:00Z' WHERE id = $1", [old]);
    const running = (await rescanRunStore.start({ slotAt: at('2026-12-02T01:00:00Z'), trigger: 'schedule', requestedBy: null }))!;
    await raw.query("UPDATE plugin_vuln_rescan_runs SET started_at = '2025-01-01T01:00:00Z' WHERE id = $1", [running]);
    expect(await rescanRunStore.prune(at('2026-01-01T00:00:00Z'))).toBe(1);
    expect((await raw.query('SELECT id FROM plugin_vuln_rescan_runs')).rows).toEqual([{ id: running }]);
  });
});
