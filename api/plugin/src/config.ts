// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin service's own configuration object. Read from the environment ONCE
 * per call to {@link loadPluginServiceConfig} (the module-level
 * {@link pluginServiceConfig} is that call at import); every env read is a
 * LITERAL envInt / envStr call so the env-documented guard sees the names.
 *
 * `remediation` — the nightly plugin CVE remediation
 * (docs/plugin-publishing.md "Scan gates"):
 *  - enabled: PLUGIN_REMEDIATION_ENABLED, a boolean (default on; envBool).
 *    Off → nothing is queued or run, nothing published or rolled out, no notice
 *    sent; the routes answer `enabled: false`. Org settings stay editable.
 *  - severities: PLUGIN_REMEDIATION_SEVERITIES, a comma list of critical / high
 *    (default critical; high is an explicit opt-in; anything else refuses the
 *    boot). KEV-listed findings are always targeted whatever this says.
 *  - concurrency / baseConcurrency: tenant remediations and the system-org
 *    shared-base pass running at once (fleet-wide, Redis semaphores).
 *  - maxPerOrgPerDay: remediations queued per org in any 24 h.
 *  - sourcesBucket: the RustFS bucket holding kept sources and remediation artifacts.
 *  - toolchains: PLUGIN_REMEDIATION_TOOLCHAINS, propose (default) | off. A flagged
 *    managed toolchain release gets a verified release candidate a system-org
 *    admin approves (propose), or only the owner request (off). Never published
 *    automatically. An invalid value is recorded (envOneOf) and refuses the boot.
 */

import {
  BUILD_LADDER_CONCURRENCY_SUM,
  buildConcurrencyEnvVar,
  buildWorkerConcurrencyFor,
  DEFAULT_LEADER_LOCK_TTL_MS,
  DEFAULT_REMEDIATION_SEVERITIES,
  DEFAULT_REMEDIATION_TOOLCHAINS,
  envBool,
  envInt,
  envOneOf,
  envParsed,
  envStr,
  isUsableTimeZone,
  minCronGapMs,
  parseCron,
  REMEDIATION_SEVERITIES,
  REMEDIATION_TOOLCHAIN_MODES,
  TOOLCHAIN_FIX_RESUME_INTERVAL,
  type PlanTier,
  type PluginRemediationConfig,
  type RemediationSeverity,
  type RemediationToolchainMode,
} from '@pipeline-builder/api-core';
import { retentionConfig, type RetentionConfig } from './services/retention/config.js';

/** The rescan's default schedule: daily at 01:00 (in PLUGIN_RESCAN_TIMEZONE, default UTC). */
export const DEFAULT_RESCAN_SCHEDULE = '0 1 * * *';
/** Each pass rescans the whole catalog, so passes may not come closer than this. */
export const MIN_RESCAN_GAP_MS = 3_600_000;

function parseRescanSchedule(raw: string): string {
  if (!parseCron(raw)) throw new Error('is not a five-field cron expression (e.g. "0 1 * * *", or @daily)');
  const gap = minCronGapMs(raw, new Date());
  if (gap === null) throw new Error('never fires (or fires only once)');
  if (gap < MIN_RESCAN_GAP_MS) throw new Error('fires more often than once an hour; each pass rescans the whole catalog');
  return raw;
}

function parseRescanTimeZone(raw: string): string {
  if (!isUsableTimeZone(raw)) throw new Error('is not a time zone this runtime knows (use an IANA name such as America/Chicago)');
  return raw;
}

export interface PluginRemediationServiceConfig extends PluginRemediationConfig {
  concurrency: number;
  baseConcurrency: number;
  maxPerOrgPerDay: number;
  sourcesBucket: string;
  toolchains: RemediationToolchainMode;
}

export interface PluginServiceConfig {
  remediation: PluginRemediationServiceConfig;
}

/** Read the configuration from the environment now. */
export function loadPluginServiceConfig(): PluginServiceConfig {
  return {
    remediation: {
      enabled: envBool('PLUGIN_REMEDIATION_ENABLED', true),
      severities: remediationSeverities(),
      concurrency: envInt('PLUGIN_REMEDIATION_CONCURRENCY', 2, { min: 1 }),
      baseConcurrency: envInt('PLUGIN_REMEDIATION_BASE_CONCURRENCY', 4, { min: 1 }),
      maxPerOrgPerDay: envInt('PLUGIN_REMEDIATION_MAX_PER_ORG_PER_DAY', 20, { min: 0 }),
      sourcesBucket: envStr('PLUGIN_SOURCES_BUCKET', 'plugin-sources'),
      toolchains: envOneOf('PLUGIN_REMEDIATION_TOOLCHAINS', REMEDIATION_TOOLCHAIN_MODES, DEFAULT_REMEDIATION_TOOLCHAINS),
    },
  };
}

let current: PluginServiceConfig | null = null;

/** The configuration (read once, lazily). */
export function pluginServiceConfig(): PluginServiceConfig {
  current ??= loadPluginServiceConfig();
  return current;
}

/** Shorthand for `pluginServiceConfig().remediation`. */
export function remediationConfig(): PluginRemediationServiceConfig {
  return pluginServiceConfig().remediation;
}

/** Test hook: replace (or, with nothing, re-read) the configuration. */
export function setPluginServiceConfigForTests(cfg?: Partial<PluginRemediationServiceConfig>): void {
  current = cfg ? { remediation: { ...loadPluginServiceConfig().remediation, ...cfg } } : null;
}

// ---------------------------------------------------------------------------
// The service's operational knobs
// ---------------------------------------------------------------------------

/**
 * PLUGIN_REMEDIATION_SEVERITIES: a comma list of `critical` / `high` (any case),
 * default `critical`. A value naming anything else THROWS, naming the variable:
 * read at boot (index.ts), so the service refuses to start on it.
 */
function remediationSeverities(): RemediationSeverity[] {
  // Recorded, not thrown (api-core `envParsed`): an invalid list falls back to the
  // default and the start-up `assertEnvValid` refuses the boot naming it.
  return envParsed('PLUGIN_REMEDIATION_SEVERITIES', [...DEFAULT_REMEDIATION_SEVERITIES], (raw) => {
    const parts = raw.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 0 || !parts.every((p) => (REMEDIATION_SEVERITIES as readonly string[]).includes(p))) {
      throw new Error(`is not a comma list of ${REMEDIATION_SEVERITIES.join(', ')}`);
    }
    return REMEDIATION_SEVERITIES.filter((s) => parts.includes(s));
  });
}

/** Org-slot TTL, shared by `orgSlots.ttlSeconds` and the derived heartbeat / scrub defaults. */
function orgSlotTtlSeconds(): number {
  return envInt('PLUGIN_ORG_SLOT_TTL_SECONDS', 900, { min: 1 });
}

/** A third of the slot TTL (at least 1 s): how often a running build refreshes its slot. */
function orgSlotHeartbeatMs(): number {
  return Math.max(1_000, Math.floor((orgSlotTtlSeconds() * 1000) / 3));
}

/**
 * The plugin service's operational configuration.
 *
 * Every field is a GETTER that reads the environment on access, so each caller
 * keeps the read timing it had before this object existed: a module-level
 * `const X = config.foo.bar` still reads once at import, and a per-call read
 * (a scheduler factory, a per-request limit) still reads per call — which is
 * what lets a suite set `process.env` between cases. Every read is a LITERAL
 * envInt / envBool / envStr call so the env-documented guard sees the names.
 *
 * Not here, on purpose:
 *  - names BUILT from a key (`PLUGIN_MAX_BUILDS_<TIER>_<CLASS>`, `REDIS_DB_<TIER>`,
 *    the sized buildkit pools, `PLUGIN_BUILDKIT_ADDR_<TIER>`) — read where the
 *    key is known (`build.tierConcurrency` is the one exception);
 *  - the anonymous-submission path's own object (`submissionConfig`).
 */
export const config = {
  /** The nightly CVE remediation (read once, cached — see {@link remediationConfig}). */
  get remediation(): PluginRemediationServiceConfig { return remediationConfig(); },
  /** The superseded-version retention pass (read per call). */
  get retention(): RetentionConfig { return retentionConfig(); },

  /** Operator switches and cadences read per call (unlike the cached `remediation` section). */
  operator: {
    /** PLUGIN_REMEDIATION_ENABLED, read live: gates remediation notices. */
    get remediationEnabled(): boolean { return envBool('PLUGIN_REMEDIATION_ENABLED', true); },
    /** PLUGIN_AUTO_TIDY_ENABLED: whether the daily tidy job may run. */
    get autoTidyEnabled(): boolean { return envBool('PLUGIN_AUTO_TIDY_ENABLED', true); },
    /** How often (ms) stuck managed-toolchain fix publishes are resumed (at least 30 s). */
    get toolchainFixResumeIntervalMs(): number {
      return envInt('TOOLCHAIN_FIX_RESUME_INTERVAL_MS', TOOLCHAIN_FIX_RESUME_INTERVAL.default, { min: TOOLCHAIN_FIX_RESUME_INTERVAL.min });
    },
  },

  build: {
    /** Builds one replica may run at once across every tier (defaults to the ladder sum). */
    get maxPerReplica(): number { return envInt('PLUGIN_MAX_BUILDS_PER_REPLICA', BUILD_LADDER_CONCURRENCY_SUM, { min: 1 }); },
    /** Builds that may run ABOVE their tier's floor at once on a replica (0 = no borrowing). */
    get borrowMax(): number { return envInt('PLUGIN_BUILD_BORROW_MAX', 0, { min: 0 }); },
    /** The buildkit sidecar's CPU limit in milli-vCPU; the credit ladder is derived from it. */
    get buildkitMilliVcpu(): number { return envInt('PLUGIN_BUILDKIT_MILLI_VCPU', 1500, { min: 1 }); },
    /** The platform the plugin image is published for. */
    get publishPlatform(): string { return envStr('PUBLISH_PLATFORM', 'linux/amd64'); },
    /** Persist a version whose build-time scan could not run. */
    get allowUnscanned(): boolean { return envBool('PLUGIN_ALLOW_UNSCANNED', false); },
    /** One `crane` call (base-image digest / config reads against a registry). */
    get craneTimeoutMs(): number { return envInt('PLUGIN_CRANE_TIMEOUT_MS', 30_000, { min: 1_000 }); },
    /**
     * A tier's build-worker concurrency: `PLUGIN_BUILD_CONCURRENCY_<TIER>` over
     * the catalog's ladder row. A key-built name, so a function rather than a
     * field; one definition for the worker and the status route that reports it.
     */
    tierConcurrency(tier: PlanTier): number {
      return envInt(buildConcurrencyEnvVar(tier), buildWorkerConcurrencyFor(tier), { min: 1 });
    },
  },

  orgSlots: {
    /** Concurrent builds the system org may hold (it waits rather than fails past it). */
    get systemOrgMaxBuilds(): number { return envInt('PLUGIN_SYSTEM_ORG_MAX_BUILDS', 12, { min: 1 }); },
    /** First wait (ms) before a denied build retries; doubles up to `maxDelayMs`. */
    get delayMs(): number { return envInt('PLUGIN_ORG_SLOT_DELAY_MS', 10000, { min: 1 }); },
    /** Slot counter TTL (s): a crash-recovery window, not a build-duration cap. */
    get ttlSeconds(): number { return orgSlotTtlSeconds(); },
    /** Derived from `ttlSeconds` (a third, at least 1 s) so the two cannot drift. Not an env var. */
    get heartbeatMs(): number { return orgSlotHeartbeatMs(); },
    /** Longest wait (ms) between slot retries. */
    get maxDelayMs(): number { return envInt('PLUGIN_ORG_SLOT_MAX_DELAY_MS', 60_000, { min: 1 }); },
    /** Elapsed time (ms) a tenant build may wait for a slot before failing terminally. */
    get maxWaitMs(): number { return envInt('PLUGIN_ORG_SLOT_MAX_WAIT_MS', 1_800_000, { min: 1 }); },
    /** Reconciliation interval (ms) for the slot scrub; defaults to the heartbeat. */
    get scrubMs(): number { return envInt('PLUGIN_ORG_SLOT_SCRUB_MS', orgSlotHeartbeatMs(), { min: 1_000 }); },
  },

  queue: {
    /** Minimum gap (ms) between DLQ max-size enforcement scans. */
    get dlqScanIntervalMs(): number { return envInt('PLUGIN_DLQ_SCAN_INTERVAL_MS', 5000, { min: 1 }); },
    /** Queue-depth gauge scrape interval (ms). */
    get metricsIntervalMs(): number { return envInt('PLUGIN_QUEUE_METRICS_INTERVAL_MS', 15000, { min: 1 }); },
    /** How long (ms) an org's resolved tier is cached for queue routing. */
    get tierCacheTtlMs(): number { return envInt('PLUGIN_TIER_CACHE_TTL_MS', 300000, { min: 1 }); },
    /** TTL (ms) of the `/triage` summary memo. */
    get triageCacheTtlMs(): number { return envInt('PLUGIN_TRIAGE_CACHE_TTL_MS', 5000, { min: 1 }); },
    /** Distinct `/triage` memo keys kept before the oldest is evicted. */
    get triageCacheMaxEntries(): number { return envInt('PLUGIN_TRIAGE_CACHE_MAX_ENTRIES', 500, { min: 1 }); },
    /** Deepest row a caller may page to on GET /failed and GET /dlq. */
    get maxPageDepth(): number { return envInt('PLUGIN_QUEUE_MAX_PAGE_DEPTH', 5000, { min: 1 }); },
    /** Deepest row a tenant-scoped queue read scans per source. */
    get tenantScanMaxRows(): number { return envInt('PLUGIN_QUEUE_TENANT_SCAN_MAX_ROWS', 10000, { min: 1 }); },
  },

  rescan: {
    /** The nightly vulnerability rescan (default on). */
    get enabled(): boolean { return envBool('PLUGIN_RESCAN_ENABLED', true); },
    /**
     * When passes run: a five-field cron (api-core's grammar, incl. @daily and
     * @weekly) read in `timeZone`. Refuses the boot when it doesn't parse, never
     * fires, or fires less than an hour apart (each pass rescans the catalog).
     */
    get schedule(): string { return envParsed('PLUGIN_RESCAN_SCHEDULE', DEFAULT_RESCAN_SCHEDULE, parseRescanSchedule); },
    /** The IANA zone the schedule is read in (default UTC); unknown → refuses the boot. */
    get timeZone(): string { return envParsed('PLUGIN_RESCAN_TIMEZONE', 'UTC', parseRescanTimeZone); },
    get lockTtlMs(): number { return envInt('PLUGIN_RESCAN_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1 }); },
    /** Versions read per page of the pass (each one's SBOM is then rescanned). */
    get pageSize(): number { return envInt('PLUGIN_RESCAN_PAGE_SIZE', 100, { min: 1, max: 1000 }); },
  },

  vulnScan: {
    get scanTimeoutMs(): number { return envInt('PLUGIN_VULN_SCAN_TIMEOUT_MS', 300_000, { min: 1 }); },
    get dbUpdateTimeoutMs(): number { return envInt('PLUGIN_GRYPE_DB_UPDATE_TIMEOUT_MS', 600_000, { min: 1 }); },
    get dbUpdateIntervalMs(): number { return envInt('PLUGIN_GRYPE_DB_UPDATE_INTERVAL_MS', 3_600_000, { min: 1 }); },
    /** `grype db status` (reads the local DB's build time; no network). */
    get dbStatusTimeoutMs(): number { return envInt('PLUGIN_GRYPE_DB_STATUS_TIMEOUT_MS', 30_000, { min: 1_000 }); },
    /** In-process `grype db update` (default on). */
    get dbAutoUpdate(): boolean { return envBool('PLUGIN_GRYPE_DB_AUTO_UPDATE', true); },
    /** Oldest grype DB a scan result is trusted from, in ms (env is hours). */
    get dbMaxAgeMs(): number { return envInt('PLUGIN_VULN_DB_MAX_AGE_HOURS', 36, { min: 1 }) * 3_600_000; },
    /** Where grype keeps its DB; empty = a temp dir chosen by the caller. */
    get dbCacheDir(): string { return envStr('GRYPE_DB_CACHE_DIR', ''); },
    /** The grype-DB volume's declared size limit in bytes (0 = not declared; no gauge). */
    get dbCacheLimitBytes(): number { return envInt('PLUGIN_GRYPE_DB_CACHE_LIMIT_BYTES', 0); },
    /** Directory of operator OpenVEX documents; empty = none. */
    get vexDir(): string { return envStr('PLUGIN_VULN_VEX_DIR', ''); },
    /** Longest a risk acceptance may run, in days (1..365; outside it is clamped and reported). */
    get riskAcceptanceMaxDays(): number { return envInt('PLUGIN_RISK_ACCEPTANCE_MAX_DAYS', 90, { min: 1, max: 365 }); },
  },

  upload: {
    /** Multer's staging directory for the incoming ZIP. */
    get dir(): string { return envStr('PLUGIN_UPLOAD_DIR', '/opt/pipeline/pipeline-data/plugins-data'); },
    /** Socket timeout (ms) on the upload and inspect routes. */
    get timeoutMs(): number { return envInt('PLUGIN_UPLOAD_TIMEOUT_MS', 900_000, { min: 1 }); },
    get maxUploadMb(): number { return envInt('PLUGIN_MAX_UPLOAD_MB', 4096, { min: 1 }); },
    get maxExtractRatio(): number { return envInt('PLUGIN_MAX_EXTRACT_RATIO', 50, { min: 1 }); },
    /** Defaults to `maxUploadMb` MiB × `maxExtractRatio`. */
    get maxExtractBytes(): number {
      return envInt('PLUGIN_MAX_EXTRACT_BYTES', this.maxUploadMb * 1024 * 1024 * this.maxExtractRatio, { min: 1 });
    },
    get maxExtractEntries(): number { return envInt('PLUGIN_MAX_EXTRACT_ENTRIES', 10000, { min: 1 }); },
    /** Max bytes of config.yaml / plugin-spec.yaml accepted before parsing. */
    get maxYamlBytes(): number { return envInt('PLUGIN_MAX_YAML_BYTES', 1_048_576, { min: 1 }); },
  },

  storage: {
    /** The bucket every plugin build context lives in. */
    get artifactBucket(): string { return envStr('S3_BUCKET', 'plugins'); },
    /** The separate bucket anonymous submissions are staged in. */
    get quarantineBucket(): string { return envStr('PLUGIN_QUARANTINE_BUCKET', 'plugin-quarantine'); },
    /** How long (days) a kept setup image waits for promotion. */
    get keptSetupImageTtlDays(): number { return envInt('PLUGIN_KEPT_SETUP_IMAGE_TTL_DAYS', 30, { min: 1 }); },
    /** image-registry's storage-breakdown / reclaim-plan calls. */
    get reclaimTimeoutMs(): number { return envInt('PLUGIN_STORAGE_RECLAIM_TIMEOUT_MS', 60_000, { min: 1_000 }); },
  },

  registry: {
    /** image-registry's token TTL (s); where a blob-GC push freeze begins. */
    get tokenExpiresInSeconds(): number { return envInt('REGISTRY_TOKEN_EXPIRES_IN', 300, { min: 1 }); },
    /** The registry's advertised token realm, else PLATFORM_BASE_URL's; undefined when neither is set. */
    get tokenRealmUrl(): string | undefined {
      const realm = envStr('IMAGE_REGISTRY_TOKEN_REALM', '');
      if (realm) return realm;
      const base = envStr('PLATFORM_BASE_URL', '');
      return base ? `${base}/image-registry/token` : undefined;
    },
  },

  rateLimits: {
    get generatePerMin(): number { return envInt('PLUGIN_GENERATE_RATE_LIMIT_PER_MIN', 20, { min: 1 }); },
    get publicDirectoryPerMin(): number { return envInt('PUBLIC_DIRECTORY_RATE_LIMIT_PER_MIN', 120, { min: 1 }); },
    get reviewWritePerUserPerMin(): number { return envInt('REVIEW_WRITE_RATE_LIMIT_PER_MIN', 30, { min: 1 }); },
    get reviewWritePerOrgPerMin(): number { return envInt('REVIEW_ORG_WRITE_RATE_LIMIT_PER_MIN', 120, { min: 1 }); },
    get reviewCreatePerIpPerDay(): number { return envInt('REVIEW_IP_DAILY_LIMIT', 20, { min: 1 }); },
  },

  ecosystem: {
    /** The public directory flag (it also needs the reader login configured to serve). */
    get publicDirectoryEnabled(): boolean { return envBool('PUBLIC_DIRECTORY_ENABLED', true); },
    /** Fixable findings at/above the fail-on floor a version may carry to be requested. */
    get vulnGateMaxFindings(): number { return envInt('ECOSYSTEM_VULN_GATE_MAX_FINDINGS', 0, { min: 0 }); },
    /** How long (ms) the Official-request bootstrap window stays open (env is hours). */
    get bootstrapWindowMs(): number { return envInt('ECOSYSTEM_BOOTSTRAP_WINDOW_HOURS', 24, { min: 1 }) * 3_600_000; },
    /** Pipelines re-resolved per declared-resolution refresh trigger. */
    get resolutionRefreshMax(): number { return envInt('PLUGIN_RESOLUTION_REFRESH_MAX', 500, { min: 1 }); },
    /** Per-org cap on NEW reviews in a rolling day. */
    get reviewOrgDailyLimit(): number { return envInt('REVIEW_ORG_DAILY_LIMIT', 20, { min: 1 }); },
    /** Distinct open reports (from outside the listing owner's org) that auto-hold a review. */
    get reviewAutoHoldReports(): number { return envInt('REVIEW_AUTO_HOLD_REPORTS', 3, { min: 1 }); },
    /** How often (ms) the notification dispatcher flushes due rows to the relay. */
    get notifyIntervalMs(): number { return envInt('ECOSYSTEM_NOTIFY_INTERVAL_MS', 60_000, { min: 1_000 }); },
    /** Rows the dispatcher claims per tick (a larger digest flushes over several). */
    get notifyBatch(): number { return envInt('ECOSYSTEM_NOTIFY_BATCH', 200, { min: 1, max: 5_000 }); },
    /** Send attempts before a queued notice is given up on. */
    get notifyMaxAttempts(): number { return envInt('ECOSYSTEM_NOTIFY_MAX_ATTEMPTS', 8, { min: 1, max: 50 }); },
    /** How often (ms) directory stats (ratings, installs, adoption) are recomputed. */
    get statsIntervalMs(): number { return envInt('ECOSYSTEM_STATS_INTERVAL_MS', 15 * 60_000, { min: 60_000 }); },
    /** How often (ms) the upkeep pass (Verified grace periods, re-sign jobs) runs. */
    get maintenanceIntervalMs(): number { return envInt('ECOSYSTEM_MAINTENANCE_INTERVAL_MS', 15 * 60_000, { min: 60_000 }); },
    /** How often (ms) approved publish requests due a retry are swept. */
    get executionIntervalMs(): number { return envInt('ECOSYSTEM_EXECUTION_INTERVAL_MS', 30_000, { min: 5_000 }); },
    /** How often (ms) the ecosystem gauges are sampled. */
    get metricsIntervalMs(): number { return envInt('ECOSYSTEM_METRICS_INTERVAL_MS', 60_000, { min: 5_000 }); },
    /** Delivery timeout (ms) of an org's plugin security webhook. */
    get securityWebhookTimeoutMs(): number { return envInt('PLUGIN_SECURITY_WEBHOOK_TIMEOUT_MS', 10_000, { min: 1_000, max: 60_000 }); },
  },
};

export type PluginConfig = typeof config;
