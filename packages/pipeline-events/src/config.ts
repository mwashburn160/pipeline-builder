// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ingestion Lambda's configuration — the ONLY module that reads `process.env`.
 *
 * `packages/pipeline-manager/src/templates/account-stack.json` sets these on the
 * events function (keep the two in sync). Each value is read on every call rather than
 * once at module load: a warm container's env never changes, the parse is cheap,
 * and tests set `process.env` between cases.
 *
 * Garbage is REFUSED with a message naming the variable, never silently replaced by
 * the default: `loadEventsConfig()` runs at the top of the handler, so a typo fails
 * the batch (SQS retries it, CloudWatch shows the message) instead of quietly
 * running with a value nobody chose.
 */

import { envBoolStrict, envIntStrict, envStr } from '@pipeline-builder/api-core/env';

export interface EventsConfig {
  /** `PLATFORM_BASE_URL` with trailing slashes removed; undefined when unset. */
  platformBaseUrl: string | undefined;
  /** `PLATFORM_SECRET_NAME` — the Secrets Manager secret holding `{ password: <pb_sa_ key> }`. */
  platformSecretName: string | undefined;
  /** `DORA_ENABLED` — resolve commit ranges in-account for DORA lead time (`setup-account --dora`). */
  doraEnabled: boolean;
  /** `EVENT_DLQ_ARN` — the dead-letter queue the health probe reads and redrives; undefined → `<main-queue>-dlq`. */
  dlqArn: string | undefined;
  /** `REPORTING_FETCH_TIMEOUT_MS` — deadline for one call to our own reporting service. */
  reportingFetchTimeoutMs: number;
  /** `SCM_FETCH_TIMEOUT_MS` — deadline for one call to a third-party forge (GitHub, Bitbucket). */
  scmFetchTimeoutMs: number;
  /** `EVENT_HEALTH_INTERVAL_MS` — minimum gap between ingest-health posts from one container. */
  healthIntervalMs: number;
  /** `EVENT_DLQ_REDRIVE_INTERVAL_MS` — minimum gap between DLQ→main redrive attempts. */
  redriveIntervalMs: number;
  /** `EVENT_DLQ_REDRIVE_MAX_AGE_SEC` — a DLQ whose oldest message is older is left for manual attention (poison ceiling). */
  redriveMaxAgeSec: number;
  /** `EVENT_TAG_CACHE_TTL_MS` — how long a resolved pipeline tag lookup is reused. */
  tagCacheTtlMs: number;
  /** `EVENT_TAG_MISS_CACHE_TTL_MS` — how long an untagged / unreadable pipeline is remembered as such. */
  tagMissCacheTtlMs: number;
  /** `LAST_EVENT_PARAMETER` — the SSM parameter stamped with the last delivered event's time (the runner's events:1 health); undefined → no stamp. */
  lastEventParameter: string | undefined;
  /** `EVENT_LAST_STAMP_INTERVAL_MS` — minimum gap between last-event stamps from one container. */
  lastStampIntervalMs: number;
  /** `SCM_COOLDOWN_MS` — after a forge answers 403/429 (rate-limited), how long this container stops calling it. */
  scmCooldownMs: number;
}

/** Name of the env var that hands the Lambda the `pb_sa_…` key directly (skips Secrets Manager). */
export const PLATFORM_ACCESS_KEY_ENV = 'PLATFORM_ACCESS_KEY';

/** Defaults, one row per tunable. */
export const EVENTS_CONFIG_DEFAULTS = {
  reportingFetchTimeoutMs: 5000,
  scmFetchTimeoutMs: 3000,
  healthIntervalMs: 60 * 1000,
  redriveIntervalMs: 5 * 60 * 1000,
  redriveMaxAgeSec: 6 * 60 * 60,
  tagCacheTtlMs: 15 * 60 * 1000,
  tagMissCacheTtlMs: 5 * 60 * 1000,
  lastStampIntervalMs: 60 * 1000,
  scmCooldownMs: 2 * 60 * 1000,
} as const;

/** A set, non-blank value (trimmed), or undefined. */
function str(name: string): string | undefined {
  return envStr(name, '').trim() || undefined;
}

function baseUrl(): string | undefined {
  const raw = str('PLATFORM_BASE_URL');
  if (raw === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`PLATFORM_BASE_URL must be an absolute http(s) URL (got "${raw}")`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`PLATFORM_BASE_URL must be an absolute http(s) URL (got "${raw}")`);
  }
  return raw.replace(/\/+$/, '');
}

const SQS_ARN_RE = /^arn:[a-z-]+:sqs:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,80}$/;

function dlqArn(): string | undefined {
  const raw = str('EVENT_DLQ_ARN');
  if (raw !== undefined && !SQS_ARN_RE.test(raw)) {
    throw new Error('EVENT_DLQ_ARN must be an SQS queue ARN (arn:<partition>:sqs:<region>:<account>:<name>)');
  }
  return raw;
}

/** An SSM parameter path: `/`-rooted, SSM's name characters, at most 1011 characters. */
const SSM_PARAMETER_PATH_RE = /^\/[A-Za-z0-9_.\-/]{1,1010}$/;

function lastEventParameter(): string | undefined {
  const raw = str('LAST_EVENT_PARAMETER');
  if (raw !== undefined && !SSM_PARAMETER_PATH_RE.test(raw)) {
    throw new Error('LAST_EVENT_PARAMETER must be an SSM parameter path (/name, letters, digits, _.-/ only)');
  }
  return raw;
}

/**
 * Read and validate the Lambda's configuration from `process.env`. Throws on any
 * malformed value: the numbers and the flag go through api-core's strict readers
 * (the fleet's one parser set), whose message names the variable.
 */
export function loadEventsConfig(): EventsConfig {
  const d = EVENTS_CONFIG_DEFAULTS;
  const positive = (name: string, def: number): number => envIntStrict(name, def, { min: 1 });
  return {
    platformBaseUrl: baseUrl(),
    platformSecretName: str('PLATFORM_SECRET_NAME'),
    doraEnabled: envBoolStrict('DORA_ENABLED', false),
    dlqArn: dlqArn(),
    reportingFetchTimeoutMs: positive('REPORTING_FETCH_TIMEOUT_MS', d.reportingFetchTimeoutMs),
    scmFetchTimeoutMs: positive('SCM_FETCH_TIMEOUT_MS', d.scmFetchTimeoutMs),
    healthIntervalMs: positive('EVENT_HEALTH_INTERVAL_MS', d.healthIntervalMs),
    redriveIntervalMs: positive('EVENT_DLQ_REDRIVE_INTERVAL_MS', d.redriveIntervalMs),
    redriveMaxAgeSec: positive('EVENT_DLQ_REDRIVE_MAX_AGE_SEC', d.redriveMaxAgeSec),
    tagCacheTtlMs: positive('EVENT_TAG_CACHE_TTL_MS', d.tagCacheTtlMs),
    tagMissCacheTtlMs: positive('EVENT_TAG_MISS_CACHE_TTL_MS', d.tagMissCacheTtlMs),
    lastEventParameter: lastEventParameter(),
    lastStampIntervalMs: positive('EVENT_LAST_STAMP_INTERVAL_MS', d.lastStampIntervalMs),
    scmCooldownMs: positive('SCM_COOLDOWN_MS', d.scmCooldownMs),
  };
}
