// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The rescan's scheduling decision (queue/rescan-schedule.ts), pure: given the
 * time, the cron schedule, the newest run row and whether a Run now is pending,
 * WHAT happens this tick — one pass per slot, one catch-up after downtime, a
 * fresh install waiting for the next slot, the failure backoff, a dead pass's
 * running row, and Run now.
 */

import { describe, it, expect } from '@jest/globals';
import { parseCron } from '@pipeline-builder/api-core';
import { backoffMs, coveredSlot, decideRescan, type RescanRunView } from '../src/queue/rescan-schedule.js';

const DAILY = parseCron('0 1 * * *')!;
const at = (iso: string) => new Date(iso);
const BOOT = at('2026-11-30T12:00:00Z');

function run(over: Partial<RescanRunView> = {}): RescanRunView {
  return {
    id: 'r-1',
    slotAt: at('2026-12-01T01:00:00Z'),
    trigger: 'schedule',
    outcome: 'completed',
    startedAt: at('2026-12-01T01:00:30Z'),
    heartbeatAt: at('2026-12-01T02:00:00Z'),
    retryAt: null,
    ...over,
  };
}

const decide = (now: string, latest: RescanRunView | null, over: Partial<Parameters<typeof decideRescan>[0]> = {}) =>
  decideRescan({ now: at(now), schedule: DAILY, timeZone: 'UTC', latest, startedAt: BOOT, manualRequested: false, ...over });

describe('decideRescan — one pass per slot', () => {
  it('runs the slot that just passed (trigger schedule)', () => {
    expect(decide('2026-12-02T01:00:30Z', run())).toEqual({ kind: 'run', trigger: 'schedule', slotAt: at('2026-12-02T01:00:00Z'), manual: false });
  });

  it('skips once a pass has run for the latest slot, until the next slot', () => {
    expect(decide('2026-12-01T09:00:00Z', run())).toEqual({ kind: 'wait', reason: 'not_due', until: at('2026-12-02T01:00:00Z') });
  });

  it('after downtime across several slots, runs ONE catch-up pass for the latest slot', () => {
    // Last pass ran for 2026-11-28; pods were down until 2026-12-02 09:00.
    const latest = run({ slotAt: at('2026-11-28T01:00:00Z') });
    expect(decide('2026-12-02T09:00:00Z', latest)).toEqual({ kind: 'run', trigger: 'catch_up', slotAt: at('2026-12-02T01:00:00Z'), manual: false });
  });

  it('a pass that ran past the next slot covers it — no second pass', () => {
    // The pass for 12-01 started at 01:00 and completed 12-02 02:00: its row is stamped with the slot it covered.
    const slotAt = coveredSlot(at('2026-12-01T01:00:00Z'), at('2026-12-02T02:00:00Z'), DAILY, 'UTC');
    expect(slotAt).toEqual(at('2026-12-02T01:00:00Z'));
    expect(decide('2026-12-02T03:00:00Z', run({ slotAt })).kind).toBe('wait');
  });

  it('a pass that finished before the next slot covers only its own', () => {
    expect(coveredSlot(at('2026-12-01T01:00:00Z'), at('2026-12-01T03:00:00Z'), DAILY, 'UTC')).toEqual(at('2026-12-01T01:00:00Z'));
  });
});

describe('decideRescan — fresh install', () => {
  it('waits for the NEXT slot after startup, never the one before it', () => {
    expect(decide('2026-11-30T13:00:00Z', null)).toEqual({ kind: 'wait', reason: 'fresh_install', until: at('2026-12-01T01:00:00Z') });
  });

  it('runs the first slot that falls after startup', () => {
    expect(decide('2026-12-01T01:00:20Z', null)).toEqual({ kind: 'run', trigger: 'schedule', slotAt: at('2026-12-01T01:00:00Z'), manual: false });
  });
});

describe('decideRescan — a running pass', () => {
  it('waits while the pass is running and its heartbeat is fresh', () => {
    const latest = run({ outcome: 'running', heartbeatAt: at('2026-12-02T01:30:00Z'), slotAt: at('2026-12-02T01:00:00Z') });
    expect(decide('2026-12-02T01:35:00Z', latest)).toEqual({ kind: 'wait', reason: 'running', until: null });
  });

  it('a running row whose heartbeat stopped belonged to a dead pod — it is interrupted', () => {
    const latest = run({ outcome: 'running', heartbeatAt: at('2026-12-02T01:30:00Z'), slotAt: at('2026-12-02T01:00:00Z') });
    expect(decide('2026-12-02T01:41:00Z', latest)).toEqual({ kind: 'interrupted', runId: 'r-1' });
  });

  it('a Run now waits behind a running pass (it stays queued)', () => {
    const latest = run({ outcome: 'running', heartbeatAt: at('2026-12-02T01:30:00Z'), slotAt: at('2026-12-02T01:00:00Z') });
    expect(decide('2026-12-02T01:35:00Z', latest, { manualRequested: true })).toEqual({ kind: 'wait', reason: 'running', until: null });
  });
});

describe('decideRescan — failure backoff', () => {
  it('waits until the failed pass\'s retry time', () => {
    const latest = run({ slotAt: at('2026-12-02T01:00:00Z'), outcome: 'failed', retryAt: at('2026-12-02T01:15:00Z') });
    expect(decide('2026-12-02T01:10:00Z', latest)).toEqual({ kind: 'wait', reason: 'backoff', until: at('2026-12-02T01:15:00Z') });
  });

  it('retries the SAME slot once the retry time has passed', () => {
    const latest = run({ slotAt: at('2026-12-02T01:00:00Z'), outcome: 'stale_db', trigger: 'schedule', retryAt: at('2026-12-02T01:15:00Z') });
    expect(decide('2026-12-02T01:15:30Z', latest)).toEqual({ kind: 'run', trigger: 'schedule', slotAt: at('2026-12-02T01:00:00Z'), manual: false });
  });

  it('a new slot ends the backoff: the next slot runs on time', () => {
    const latest = run({ slotAt: at('2026-12-01T01:00:00Z'), outcome: 'failed', retryAt: at('2026-12-02T05:00:00Z') });
    expect(decide('2026-12-02T01:00:30Z', latest)).toMatchObject({ kind: 'run', trigger: 'schedule', slotAt: at('2026-12-02T01:00:00Z') });
  });

  it('backs off 5, 15, then 60 minutes, then hourly', () => {
    expect([1, 2, 3, 4, 9].map(backoffMs)).toEqual([300_000, 900_000, 3_600_000, 3_600_000, 3_600_000]);
  });
});

describe('decideRescan — Run now', () => {
  it('runs a manual pass even when nothing is due, for the latest slot', () => {
    expect(decide('2026-12-01T09:00:00Z', run(), { manualRequested: true }))
      .toEqual({ kind: 'run', trigger: 'manual', slotAt: at('2026-12-01T01:00:00Z'), manual: true });
  });

  it('runs a manual pass during a backoff, and on a fresh install', () => {
    const failed = run({ slotAt: at('2026-12-01T01:00:00Z'), outcome: 'failed', retryAt: at('2026-12-01T10:00:00Z') });
    expect(decide('2026-12-01T09:00:00Z', failed, { manualRequested: true })).toMatchObject({ kind: 'run', trigger: 'manual' });
    expect(decide('2026-11-30T13:00:00Z', null, { manualRequested: true })).toMatchObject({ kind: 'run', trigger: 'manual' });
  });
});

describe('decideRescan — zone', () => {
  it('reads the schedule in its zone', () => {
    // 01:00 in Chicago is 07:00 UTC; at 06:59 UTC the 12-02 slot hasn't come yet.
    const latest = run({ slotAt: at('2026-12-01T07:00:00Z') });
    expect(decide('2026-12-02T06:59:00Z', latest, { timeZone: 'America/Chicago' }).kind).toBe('wait');
    expect(decide('2026-12-02T07:00:10Z', latest, { timeZone: 'America/Chicago' })).toMatchObject({ kind: 'run', slotAt: at('2026-12-02T07:00:00Z') });
  });
});
