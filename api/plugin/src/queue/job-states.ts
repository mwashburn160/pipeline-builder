// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The BullMQ job states the build queues care about, named once.
 *
 * `prioritized` is the one that keeps getting left out: a job added with a
 * `priority` (every remediation job) waits in BullMQ's prioritized set, NOT in
 * `waiting`, so a list of "queued" states without it silently skips the whole
 * remediation backlog — its depth gauge, its context-dir protection, its slot
 * reconciliation.
 */

import type { JobType } from 'bullmq';

/** Queued and not yet running. */
export const QUEUED_JOB_STATES = ['waiting', 'prioritized', 'delayed', 'waiting-children'] as const satisfies readonly JobType[];

/** Running right now. */
export const RUNNING_JOB_STATES = ['active'] as const satisfies readonly JobType[];

/** Queued or running: a job in one of these will still do work. */
export const LIVE_JOB_STATES = [...QUEUED_JOB_STATES, ...RUNNING_JOB_STATES] as const;

/** Every state the queue-depth gauge reports (bounded label values). */
export const GAUGE_JOB_STATES = ['waiting', 'prioritized', 'active', 'completed', 'failed', 'delayed'] as const satisfies readonly JobType[];
