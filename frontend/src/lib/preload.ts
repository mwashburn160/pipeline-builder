// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** How long to wait for an idle period before preloading anyway. */
const IDLE_TIMEOUT_MS = 4_000;

/**
 * Fetch a lazily loaded module once the browser is idle, so an overlay split
 * out of the first-load JS (the ⌘K palette, the step-up dialog) still opens
 * without a network wait when someone reaches for it. The import is
 * best-effort: a failure here is retried by the real open, which surfaces it.
 *
 * Returns a cleanup that cancels a preload that has not started yet, for use as
 * an effect's return value.
 */
export function preloadWhenIdle(load: () => Promise<unknown>): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const run = () => { load().catch(() => undefined); };
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 1_500);
  return () => window.clearTimeout(id);
}
