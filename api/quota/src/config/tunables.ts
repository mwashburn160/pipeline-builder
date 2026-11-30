// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { envInt } from '@pipeline-builder/api-core';

/**
 * Quota's operational tunables (per-pod cache sizes and TTLs, an outbound
 * timeout, a retry budget). Exposed as `config.tunables` by `../config.ts`.
 *
 * Kept in its own module, with no required variables, because `../config.ts`
 * throws without `MONGODB_URI` and is replaced by partial mocks in most suites;
 * the services that need one of these import this module directly so a suite's
 * `config` mock does not silently turn them `undefined`.
 *
 * Every value is read through api-core's `envInt` so the docs-drift guard
 * (`packages/api-core/test/env-documented.test.ts`) sees it. Each resolves once,
 * at import time.
 */
export interface QuotaTunables {
  /**
   * Bound on EACH per-pod memo: the pooled-cap fallback, the registry
   * storage readings, the AI controls, and the threshold notifier's claimed
   * notices and notice settings. Past it the oldest entry is evicted.
   */
  cacheMaxEntries: number;
  /** How long (ms) one account's AI controls are reused before re-reading. */
  aiControlsCacheTtlMs: number;
  /** How long (ms) one account's threshold-notice settings are reused before re-reading. */
  noticeSettingsCacheTtlMs: number;
  /** Timeout (ms) on the registry storage-usage read (tighter than the shared HTTP client default). */
  storageUsageTimeoutMs: number;
  /** Conditional writes one metered increment may spend chasing a contended cap. */
  meteredAttempts: number;
}

export const tunables: QuotaTunables = {
  cacheMaxEntries: envInt('QUOTA_CACHE_MAX_ENTRIES', 10_000, { min: 100 }),
  aiControlsCacheTtlMs: envInt('QUOTA_AI_CONTROLS_CACHE_TTL_MS', 30_000, { min: 0 }),
  noticeSettingsCacheTtlMs: envInt('QUOTA_NOTICE_SETTINGS_CACHE_TTL_MS', 60_000, { min: 0 }),
  storageUsageTimeoutMs: envInt('QUOTA_STORAGE_USAGE_TIMEOUT_MS', 3000, { min: 1 }),
  meteredAttempts: envInt('QUOTA_METERED_ATTEMPTS', 4, { min: 1, max: 20 }),
};
