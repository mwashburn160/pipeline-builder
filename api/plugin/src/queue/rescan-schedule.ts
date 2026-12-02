// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * WHEN the vulnerability rescan runs — the scheduling decision, pure.
 *
 * The scheduler ticks every minute (under its leader lock) and asks
 * {@link decideRescan}: given now, the `PLUGIN_RESCAN_SCHEDULE` cron read in its
 * zone, the newest run row and whether a Run now is pending, what happens?
 *
 *  - A pass is due when the latest slot (the most recent cron time at or before
 *    now) is LATER than the slot the newest row ran for. Slots, not completion
 *    times, so N replicas run one pass per slot, a pass that runs past the next
 *    slot covers it (a COMPLETED pass's row is stamped with the latest slot at
 *    its finish — {@link coveredSlot} — so the tick after it sees no newer
 *    slot), and a run of missed slots during downtime is ONE pass (`catch_up`
 *    when the slot is more than {@link CATCH_UP_AFTER_MS} old).
 *  - A fresh install (no rows) waits for the first slot AFTER the scheduler
 *    started — it never fires for the slot just before startup.
 *  - A failed pass (`failed` / `stale_db`) is retried for the SAME slot at its
 *    `retryAt` ({@link backoffMs}: 5, 15, 60 min, then hourly), until one
 *    succeeds or the next slot arrives (which then runs on time).
 *  - A running row with a fresh heartbeat means a pass is running: wait (a
 *    pending Run now stays queued behind it). A running row whose heartbeat is
 *    older than {@link HEARTBEAT_STALE_MS} belonged to a pod that died —
 *    `interrupted`: the caller finishes it as failed and asks again.
 *  - A pending Run now runs a `manual` pass for the latest slot whenever no
 *    pass is running.
 */

import { nextCronRun, previousCronRun, type ParsedCron } from '@pipeline-builder/api-core';
import type { VulnRescanOutcome, VulnRescanTrigger } from '@pipeline-builder/pipeline-data';

/** How often the scheduler asks (and so how late after its slot a pass starts). */
export const RESCAN_TICK_MS = 60_000;
/** How often a running pass refreshes its row's heartbeat. */
export const RESCAN_HEARTBEAT_MS = 60_000;
/** A running row's heartbeat older than this belonged to a dead pod. */
export const HEARTBEAT_STALE_MS = 10 * 60_000;
/** A slot older than this when its pass starts is a catch-up (pods were down at the slot). */
export const CATCH_UP_AFTER_MS = 5 * 60_000;
/** Backoff after the 1st, 2nd and 3rd failure of a slot; hourly after that. */
const BACKOFF_STEPS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;

/** The delay before retrying a slot after its `attempt`-th failed pass (1-based). */
export function backoffMs(attempt: number): number {
  return BACKOFF_STEPS_MS[Math.min(Math.max(attempt, 1), BACKOFF_STEPS_MS.length) - 1]!;
}

/** What the decision reads of a run row. */
export interface RescanRunView {
  id: string;
  slotAt: Date;
  trigger: VulnRescanTrigger;
  outcome: VulnRescanOutcome;
  startedAt: Date;
  heartbeatAt: Date;
  retryAt: Date | null;
}

export type RescanDecision =
  | { kind: 'run'; trigger: VulnRescanTrigger; slotAt: Date; manual: boolean }
  | { kind: 'wait'; reason: 'running' | 'not_due' | 'backoff' | 'fresh_install' | 'no_slot'; until: Date | null }
  | { kind: 'interrupted'; runId: string };

export interface RescanDecisionInput {
  now: Date;
  schedule: ParsedCron;
  timeZone: string;
  /** The newest run row (by start time), or null on a fresh install. */
  latest: RescanRunView | null;
  /** When this scheduler started — a fresh install's baseline. */
  startedAt: Date;
  /** A Run now is pending. */
  manualRequested: boolean;
}

/**
 * The slot a pass that COMPLETED at `finishedAt` covers: the later of the slot
 * it started for and the latest slot at its finish. A pass that ran past the
 * next slot already scanned everything that slot would have.
 */
export function coveredSlot(started: Date, finishedAt: Date, schedule: ParsedCron, timeZone: string): Date {
  const atFinish = previousCronRun(schedule, finishedAt, timeZone);
  return atFinish && atFinish.getTime() > started.getTime() ? atFinish : started;
}

export function decideRescan(input: RescanDecisionInput): RescanDecision {
  const { now, schedule, timeZone, latest } = input;
  if (latest?.outcome === 'running') {
    if (now.getTime() - latest.heartbeatAt.getTime() > HEARTBEAT_STALE_MS) return { kind: 'interrupted', runId: latest.id };
    return { kind: 'wait', reason: 'running', until: null };
  }
  const slot = previousCronRun(schedule, now, timeZone);
  const next = nextCronRun(schedule, now, timeZone);
  if (input.manualRequested) return { kind: 'run', trigger: 'manual', slotAt: slot ?? now, manual: true };
  if (!slot) return { kind: 'wait', reason: 'no_slot', until: next };

  const scheduled = (): RescanDecision => ({
    kind: 'run',
    trigger: now.getTime() - slot.getTime() > CATCH_UP_AFTER_MS ? 'catch_up' : 'schedule',
    slotAt: slot,
    manual: false,
  });

  if (!latest) {
    return slot.getTime() > input.startedAt.getTime() ? scheduled() : { kind: 'wait', reason: 'fresh_install', until: next };
  }
  if (slot.getTime() > latest.slotAt.getTime()) return scheduled();
  if (latest.outcome === 'completed') return { kind: 'wait', reason: 'not_due', until: next };
  // failed / stale_db for the latest slot: retry it at its backoff time.
  if (latest.retryAt && now.getTime() < latest.retryAt.getTime()) return { kind: 'wait', reason: 'backoff', until: latest.retryAt };
  return { kind: 'run', trigger: latest.trigger, slotAt: latest.slotAt, manual: false };
}
