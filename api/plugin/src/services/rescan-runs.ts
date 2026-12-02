// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The vulnerability rescan's run history (`plugin_vuln_rescan_runs`): one row
 * per pass, read and written as superadmin (the table is system-org only — a
 * pass covers every org). The scheduler (queue/vuln-rescan.ts) decides from the
 * newest row; the console reads the recent ones. Durable in Postgres rather than
 * Redis so a Redis restart or eviction never loses the history the schedule,
 * catch-up and the staleness alert depend on.
 */

import {
  isUniqueViolation, runWithTenantContext, schema, withTenantTx,
  type PluginVulnRescanRun, type VulnRescanTrigger,
} from '@pipeline-builder/pipeline-data';
import { and, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';

const T = schema.pluginVulnRescanRun;

/** A pass's counts, as RescanPassResult carries them. */
export interface RescanRunCounts {
  total: number;
  rescanned: number;
  failed: number;
  listed: number;
  newCriticalOrHigh: number;
  flagged: number;
}

export type RescanRunRow = PluginVulnRescanRun;

const elevated = <R>(fn: (tx: any) => Promise<R>): Promise<R> =>
  runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx(fn));

export interface RescanRunStore {
  /** The newest run (by start time), or null on a fresh install. */
  latest(): Promise<RescanRunRow | null>;
  /** Failed / stale_db passes for one slot (its backoff attempt count). */
  failuresForSlot(slotAt: Date): Promise<number>;
  /** Record a starting pass; null when another pass is already running. */
  start(input: { slotAt: Date; trigger: VulnRescanTrigger; requestedBy: string | null }): Promise<string | null>;
  heartbeat(id: string): Promise<void>;
  /** Finish a pass as completed, stamped with the slot it covered. */
  complete(id: string, input: { slotAt: Date; counts: RescanRunCounts }): Promise<void>;
  /** Finish a pass as failed / stale_db, with when to retry its slot. */
  fail(id: string, input: { outcome: 'failed' | 'stale_db'; error: string; retryAt: Date }): Promise<void>;
  /** When the last completed pass finished. */
  lastCompletedAt(): Promise<Date | null>;
  /** The most recent runs, newest first. */
  recent(limit: number): Promise<RescanRunRow[]>;
  /** Delete finished runs that started before `before`; returns how many. */
  prune(before: Date): Promise<number>;
}

export const rescanRunStore: RescanRunStore = {
  latest: () => elevated(async (tx) => (await tx.select().from(T).orderBy(desc(T.startedAt), desc(T.id)).limit(1))[0] ?? null),

  failuresForSlot: (slotAt) => elevated(async (tx) => {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(T)
      .where(and(eq(T.slotAt, slotAt), inArray(T.outcome, ['failed', 'stale_db'])));
    return r?.n ?? 0;
  }),

  start: async ({ slotAt, trigger, requestedBy }) => {
    try {
      return await elevated(async (tx) => (await tx.insert(T).values({ slotAt, trigger, requestedBy }).returning({ id: T.id }))[0]!.id);
    } catch (err) {
      // plugin_vuln_rescan_runs_one_running_idx: another pass is running.
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  },

  heartbeat: (id) => elevated(async (tx) => {
    await tx.update(T).set({ heartbeatAt: sql`now()` }).where(and(eq(T.id, id), eq(T.outcome, 'running')));
  }),

  complete: (id, { slotAt, counts }) => elevated(async (tx) => {
    await tx.update(T).set({
      outcome: 'completed',
      finishedAt: sql`now()`,
      slotAt,
      total: counts.total,
      rescanned: counts.rescanned,
      failedImages: counts.failed,
      listed: counts.listed,
      newCriticalOrHigh: counts.newCriticalOrHigh,
      flagged: counts.flagged,
    }).where(eq(T.id, id));
  }),

  fail: (id, { outcome, error, retryAt }) => elevated(async (tx) => {
    await tx.update(T).set({ outcome, finishedAt: sql`now()`, error: error.slice(0, 2000), retryAt }).where(eq(T.id, id));
  }),

  lastCompletedAt: () => elevated(async (tx) => (await tx.select({ finishedAt: T.finishedAt }).from(T)
    .where(and(eq(T.outcome, 'completed'), isNotNull(T.finishedAt))).orderBy(desc(T.finishedAt)).limit(1))[0]?.finishedAt ?? null),

  recent: (limit) => elevated(async (tx) => tx.select().from(T).orderBy(desc(T.startedAt), desc(T.id)).limit(limit)),

  prune: (before) => elevated(async (tx) => (await tx.delete(T)
    .where(and(lt(T.startedAt, before), isNotNull(T.finishedAt))).returning({ id: T.id })).length),
};
