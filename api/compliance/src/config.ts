// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { DEFAULT_LEADER_LOCK_TTL_MS, envInt } from '@pipeline-builder/api-core';

/**
 * The compliance service's env-tunable settings, in one place.
 *
 * Every value is read through api-core's `envInt` so the docs-drift guard
 * (`packages/api-core/test/env-documented.test.ts`) sees it, and is resolved
 * once at import time.
 *
 * What stays FIXED in code, on purpose (contracts and protocol bounds, not
 * install sizing): the preview's sample count (a response contract the UI
 * renders), the exemption lookup chunk (Postgres's bind-parameter cap), and the
 * 1-hour fallback for an unparseable stored cron.
 */
interface AppConfig {
  rules: {
    /** Authoring-time cap on a rule's regex pattern length (NOT the ReDoS bound). */
    maxRegexLength: number;
    /** Hard wall-clock bound (ms) on one rule-authored regex match. */
    regexTimeoutMs: number;
  };
  validate: {
    /** Max top-level attribute keys accepted by the validate routes. */
    maxAttributeKeys: number;
    /** Max nesting depth of an attribute value accepted by the validate routes. */
    maxAttributeDepth: number;
  };
  scan: {
    /** Persist scan progress every N evaluated entities. */
    progressBatchSize: number;
    /** Entities evaluated concurrently per batch. */
    concurrency: number;
    /** A `running` scan older than this (ms) is presumed orphaned and failed. */
    staleTimeoutMs: number;
    /** Keyset page size when fetching a scan's entities. */
    entityPageSize: number;
    /** Safety bound on entities per target per scan; exceeding it fails the scan. */
    entityMaxTotal: number;
  };
  /** Background scan scheduler (pending scans + due schedules + stale recovery). */
  scanScheduler: {
    /** Sweep cadence (ms). */
    intervalMs: number;
    /** Cross-pod leader-lock TTL (ms) — a crash-recovery window; the holder heartbeats. */
    lockTtlMs: number;
    /** Pending scans executed, and due schedules claimed, per sweep (each, oldest first). */
    batchSize: number;
  };
  /** Notification digest flusher. */
  digest: {
    /** How often due digests are checked for (ms). */
    intervalMs: number;
    /** Cross-pod leader-lock TTL (ms). */
    lockTtlMs: number;
    /** Parked entries one digest message carries (also the `IN (...)` size of its mark-sent). */
    pageSize: number;
    /** Digest pages one org's flush may send per sweep; a larger backlog drains over later sweeps. */
    maxPagesPerFlush: number;
  };
  /** Rule impact preview (`POST /subscriptions/preview/impact`). */
  preview: {
    /** Most of an org's entities one preview evaluates; past it the response says `truncated`. */
    entityCap: number;
    /** Entities evaluated concurrently. */
    concurrency: number;
  };
  /** Days compliance audit / finished-scan / notification-log rows are kept. */
  auditRetentionDays: number;
  /** Retention prune of the compliance history tables. */
  auditPrune: {
    intervalMs: number;
    startupDelayMs: number;
  };
  /** Days ahead of an exemption's expiry that its org is warned. */
  exemptionExpiryWarnDays: number;
  /** Exemption expiry sweep (expire lapsed, warn upcoming). */
  exemptionExpiry: {
    intervalMs: number;
    startupDelayMs: number;
  };
  /** Per-channel notification delivery timeout (ms). */
  notifyTimeoutMs: number;
}

export const config: AppConfig = {
  rules: {
    maxRegexLength: envInt('COMPLIANCE_MAX_REGEX_LENGTH', 100, { min: 1 }),
    regexTimeoutMs: envInt('COMPLIANCE_REGEX_TIMEOUT_MS', 50, { min: 1 }),
  },
  validate: {
    maxAttributeKeys: envInt('COMPLIANCE_MAX_ATTRIBUTE_KEYS', 100, { min: 1 }),
    maxAttributeDepth: envInt('COMPLIANCE_MAX_ATTRIBUTE_DEPTH', 10, { min: 1 }),
  },
  scan: {
    progressBatchSize: envInt('COMPLIANCE_SCAN_PROGRESS_BATCH_SIZE', 10, { min: 1 }),
    concurrency: envInt('COMPLIANCE_SCAN_CONCURRENCY', 10, { min: 1 }),
    staleTimeoutMs: envInt('COMPLIANCE_SCAN_STALE_TIMEOUT_MS', 2 * 60 * 60 * 1000, { min: 60_000 }),
    entityPageSize: envInt('COMPLIANCE_SCAN_ENTITY_PAGE_SIZE', 1000, { min: 1 }),
    entityMaxTotal: envInt('COMPLIANCE_SCAN_ENTITY_MAX_TOTAL', 100_000, { min: 1 }),
  },
  scanScheduler: {
    intervalMs: envInt('SCAN_SCHEDULER_INTERVAL_MS', 60_000, { min: 1000 }),
    lockTtlMs: envInt('SCAN_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1000 }),
    batchSize: envInt('COMPLIANCE_SCAN_SWEEP_BATCH_SIZE', 10, { min: 1, max: 1000 }),
  },
  digest: {
    intervalMs: envInt('DIGEST_SCHEDULER_INTERVAL_MS', 3_600_000, { min: 1000 }),
    lockTtlMs: envInt('DIGEST_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1000 }),
    // Capped far under Postgres's 65535 bind parameters (markDigestsSent's IN list).
    pageSize: envInt('COMPLIANCE_DIGEST_PAGE_SIZE', 500, { min: 1, max: 10_000 }),
    maxPagesPerFlush: envInt('COMPLIANCE_DIGEST_MAX_PAGES_PER_FLUSH', 20, { min: 1 }),
  },
  preview: {
    entityCap: envInt('COMPLIANCE_PREVIEW_ENTITY_CAP', 1000, { min: 1, max: 100_000 }),
    concurrency: envInt('COMPLIANCE_PREVIEW_CONCURRENCY', 20, { min: 1, max: 200 }),
  },
  auditRetentionDays: envInt('COMPLIANCE_AUDIT_RETENTION_DAYS', 180, { min: 1 }),
  auditPrune: {
    intervalMs: envInt('COMPLIANCE_AUDIT_PRUNE_INTERVAL_MS', 24 * 60 * 60 * 1000, { min: 60_000 }),
    startupDelayMs: envInt('COMPLIANCE_AUDIT_PRUNE_STARTUP_DELAY_MS', 60_000, { min: 0 }),
  },
  exemptionExpiryWarnDays: envInt('COMPLIANCE_EXEMPTION_EXPIRY_WARN_DAYS', 7, { min: 1, max: 90 }),
  exemptionExpiry: {
    intervalMs: envInt('COMPLIANCE_EXEMPTION_EXPIRY_INTERVAL_MS', 24 * 60 * 60 * 1000, { min: 60_000 }),
    startupDelayMs: envInt('COMPLIANCE_EXEMPTION_EXPIRY_STARTUP_DELAY_MS', 90_000, { min: 0 }),
  },
  notifyTimeoutMs: envInt('COMPLIANCE_NOTIFY_TIMEOUT_MS', 5000, { min: 1 }),
};
