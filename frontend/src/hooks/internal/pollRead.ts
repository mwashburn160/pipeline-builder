// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared pieces of the request followers ({@link useRunRequestTracker},
 * {@link useDeployRequestTracker}): each polls one queued request with backoff
 * until it settles, under a single AbortSignal that spans the whole follow.
 */

import { ApiError } from '@/lib/api/errors';

/** Wait `ms`, or until `signal` aborts. The abort listener is taken back off
 *  when the timer wins: one signal spans every sleep of an hour-long follow. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const onAbort = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** `baseMs · 2^attempt`, capped at `maxMs`: the retry delay every backoff in the hooks uses. */
export function cappedBackoffMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** attempt);
}

/** Network errors, 429 and 5xx are worth another read; any other refusal is final. */
export function isTransient(e: unknown): boolean {
  return !(e instanceof ApiError) || e.statusCode === 429 || e.statusCode >= 500 || e.statusCode === 0;
}
