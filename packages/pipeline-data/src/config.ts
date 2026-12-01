// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * pipeline-data's configuration, in one typed object.
 *
 * Two read timings, kept as they were before this object existed:
 *  - plain fields are read ONCE, when this module is first evaluated (the
 *    soft-delete retention and the report-cache TTLs were module constants);
 *  - getters are read on EVERY access, because their callers deliberately read
 *    per call (each scheduler build, each rollup pass, each lag sample) and
 *    tests set `process.env` in between.
 *
 * The pool SIZING settings (host, port, database, user, pool size, idle and
 * connection timeouts) stay in `database/postgres-connection.ts` and
 * `database/read-connection.ts`, whose loaders build the options per pool and
 * whose wiring a source-level contract test pins. Everything else the database
 * layer reads — the password, TLS, the RLS context mode, the statement timeout,
 * the public-directory reader — is here.
 *
 * Every value goes through api-core's env readers, the fleet's one parser set.
 * Read-once fields use the recorded readers (a bad value falls back and the
 * service's start-up `assertEnvValid` refuses the boot). The TLS and RLS
 * settings are read per pool / per access, possibly after start-up, so they use
 * the *Strict readers and throw naming the variable — a `DB_SSL=maybe` must not
 * quietly mean "plaintext", nor an `RLS_CONTEXT_MODE=stict` quietly "warn".
 */

import { DEFAULT_DB_HOST, DEFAULT_DB_PORT, DEFAULT_LEADER_LOCK_TTL_MS, envBool, envBoolStrict, envFloat, envInt, envOneOfStrict, envStr } from '@pipeline-builder/api-core';

/** Smallest global incident→deploy window, hours (six minutes): `0` or a negative is a typo, not "off". */
const MIN_INCIDENT_WINDOW_HOURS = 0.1;

/** How `withTenantTx` treats a call outside any tenant scope (`RLS_CONTEXT_MODE`). */
const RLS_CONTEXT_MODES = ['silent', 'warn', 'strict'] as const;
export type RlsContextMode = (typeof RLS_CONTEXT_MODES)[number];

/** Postgres' standard `PGSSLMODE` values, and what each means for the pg driver. */
const PG_SSL_MODES = {
  'disable': { enabled: false, verify: false },
  'allow': { enabled: true, verify: false },
  'prefer': { enabled: true, verify: false },
  'require': { enabled: true, verify: false },
  'verify-ca': { enabled: true, verify: true },
  'verify-full': { enabled: true, verify: true },
} as const satisfies Record<string, { enabled: boolean; verify: boolean }>;

/** The pg TLS option: off, or on with certificate verification on or off. */
export type PgSslConfig = false | { rejectUnauthorized: boolean };

const isProduction = (): boolean => process.env.NODE_ENV === 'production';

export interface PipelineDataConfig {
  /** Soft delete (CrudService tombstones and their purge sweep). */
  readonly softDelete: {
    /** Days before a tombstone is purge-eligible; `0` disables stamping (`SOFT_DELETE_RETENTION_DAYS`). */
    readonly retentionDays: number;
    /** Kill switch for every hard purge (`SOFT_DELETE_PURGE_ENABLED`). Read per call. */
    readonly purgeEnabled: boolean;
    /** Hours between purge sweeps (`SOFT_DELETE_PURGE_INTERVAL_HOURS`). Read per call. */
    readonly purgeIntervalHours: number;
    /** Delay before the first sweep after boot, ms (`SOFT_DELETE_PURGE_STARTUP_DELAY_MS`). Read per call. */
    readonly purgeStartupDelayMs: number;
    /** Cross-pod leader-lock TTL of a sweep, ms (`SOFT_DELETE_PURGE_LOCK_TTL_MS`). Read per call. */
    readonly purgeLockTtlMs: number;
  };
  /** Reporting caches and the daily rollup. */
  readonly reporting: {
    /** Inventory report cache TTL, s (`CACHE_TTL_REPORT_INVENTORY_SECONDS`). */
    readonly inventoryCacheTtlSeconds: number;
    /** Timeseries report cache TTL, s (`CACHE_TTL_REPORT_TIMESERIES_SECONDS`). */
    readonly timeseriesCacheTtlSeconds: number;
    /** Hours after a day closes before it is rolled up (`REPORTING_ROLLUP_SETTLE_HOURS`). Read per call. */
    readonly rollupSettleHours: number;
    /** Days rebuilt per rollup pass (`REPORTING_ROLLUP_BATCH_DAYS`). Read per call. */
    readonly rollupBatchDays: number;
  };
  /** Read-replica lag circuit. Read per sample. */
  readonly readLag: {
    /** Most lag a standby may have and still serve reads, s (`DB_READ_MAX_LAG_SECONDS`). */
    readonly maxLagSeconds: number;
    /** Interval between lag samples, ms (`DB_READ_LAG_SAMPLE_MS`). */
    readonly sampleIntervalMs: number;
    /** Bound on one lag sample, ms (`DB_READ_LAG_SAMPLE_TIMEOUT_MS`). */
    readonly sampleTimeoutMs: number;
  };
  /** Settings every database connection shares. Read per access. */
  readonly database: {
    /** Running inside AWS Lambda (`AWS_LAMBDA_FUNCTION_NAME` set): small pools, short idle. */
    readonly isLambda: boolean;
    /** The application role's password (`DB_PASSWORD`); required in production. Secret. */
    readonly password: string;
    /** Postgres host every client connects to (`DB_HOST`, default `pgbouncer`: clients always go through the pooler). */
    readonly host: string;
    /** Its port (`DB_PORT`, default 6432 — pgbouncer's). */
    readonly port: number;
    /**
     * TLS for every pool: `DB_SSL` (boolean) wins, else `PGSSLMODE` (`disable` off,
     * `verify-ca`/`verify-full` on WITH verification, any other mode on), else ON in
     * production and OFF elsewhere. Verification otherwise follows
     * `DB_SSL_REJECT_UNAUTHORIZED` (default false: the RDS CA is not in Node's store).
     */
    readonly ssl: PgSslConfig;
    /** `withTenantTx` outside a tenant scope (`RLS_CONTEXT_MODE`): strict in production, warn elsewhere. */
    readonly rlsContextMode: RlsContextMode;
    /** Per-statement timeout inside every tenant transaction, ms; `0` disables (`DB_STATEMENT_TIMEOUT_MS`). */
    readonly statementTimeoutMs: number;
  };
  /** The anonymous public plugin directory's view-only pool. Read per access. */
  readonly publicReader: {
    /** `ecosystem_public_reader`'s password (`ECOSYSTEM_PUBLIC_READER_PASSWORD`); empty → directory off. Secret. */
    readonly password: string;
    /** pgbouncer host — the same `DB_HOST` as `database.host` (the public pool exists only in pgbouncer). */
    readonly host: string;
    /** pgbouncer port — the same `DB_PORT` as `database.port`. */
    readonly port: number;
    /** The pgbouncer database for the public pool (`PUBLIC_DIRECTORY_DB_NAME`). */
    readonly database: string;
    /** Pool size, below pgbouncer's per-user cap of 5 (`PUBLIC_DIRECTORY_POOL_SIZE`). */
    readonly poolSize: number;
    /** Idle-client timeout, ms (`PUBLIC_DIRECTORY_IDLE_TIMEOUT_MS`). */
    readonly idleTimeoutMs: number;
    /** Connect timeout, ms (`DRIZZLE_CONNECTION_TIMEOUT_MS`, shared with the other pools). */
    readonly connectionTimeoutMs: number;
    /** Client-side bound on one directory query, ms (`PUBLIC_DIRECTORY_QUERY_TIMEOUT_MS`). */
    readonly queryTimeoutMs: number;
  };
  /** DORA scoring. */
  readonly dora: {
    /** Global incident→deploy correlation window, hours; at least 0.1 (`DORA_INCIDENT_WINDOW_HOURS`). Read once. */
    readonly incidentWindowHours: number;
  };
  /** Managed-toolchain resolution's org-hierarchy lookups. Read per access. */
  readonly managedToolchain: {
    /** How long a parent-org lookup is reused, ms (`MANAGED_TOOLCHAIN_PARENT_CACHE_TTL_MS`). */
    readonly parentCacheTtlMs: number;
    /** Entries the parent-org cache holds before it is cleared (`MANAGED_TOOLCHAIN_PARENT_CACHE_MAX`). */
    readonly parentCacheMax: number;
    /** Deadline for one parent-org lookup against platform, ms (`MANAGED_TOOLCHAIN_PARENT_TIMEOUT_MS`). */
    readonly parentLookupTimeoutMs: number;
  };
}

export const pipelineDataConfig: PipelineDataConfig = {
  softDelete: {
    retentionDays: envInt('SOFT_DELETE_RETENTION_DAYS', 30, { min: 0 }),
    get purgeEnabled() { return envBool('SOFT_DELETE_PURGE_ENABLED', true); },
    get purgeIntervalHours() { return envInt('SOFT_DELETE_PURGE_INTERVAL_HOURS', 6, { min: 1 }); },
    get purgeStartupDelayMs() { return envInt('SOFT_DELETE_PURGE_STARTUP_DELAY_MS', 120_000, { min: 0 }); },
    get purgeLockTtlMs() { return envInt('SOFT_DELETE_PURGE_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1000 }); },
  },
  reporting: {
    inventoryCacheTtlSeconds: envInt('CACHE_TTL_REPORT_INVENTORY_SECONDS', 300, { min: 1 }),
    timeseriesCacheTtlSeconds: envInt('CACHE_TTL_REPORT_TIMESERIES_SECONDS', 120, { min: 1 }),
    get rollupSettleHours() { return envInt('REPORTING_ROLLUP_SETTLE_HOURS', 6, { min: 0 }); },
    get rollupBatchDays() { return envInt('REPORTING_ROLLUP_BATCH_DAYS', 7, { min: 1 }); },
  },
  readLag: {
    get maxLagSeconds() { return envInt('DB_READ_MAX_LAG_SECONDS', 5); },
    get sampleIntervalMs() { return envInt('DB_READ_LAG_SAMPLE_MS', 5000); },
    get sampleTimeoutMs() { return envInt('DB_READ_LAG_SAMPLE_TIMEOUT_MS', 5000); },
  },
  database: {
    get isLambda() { return (process.env.AWS_LAMBDA_FUNCTION_NAME ?? '') !== ''; },
    get host() { return envStr('DB_HOST', DEFAULT_DB_HOST); },
    get port() { return envInt('DB_PORT', DEFAULT_DB_PORT, { min: 1 }); },
    get password() {
      const password = process.env.DB_PASSWORD ?? '';
      if (password === '' && isProduction()) throw new Error('DB_PASSWORD is required in production');
      return password;
    },
    get ssl(): PgSslConfig {
      const modes = Object.keys(PG_SSL_MODES) as (keyof typeof PG_SSL_MODES)[];
      const mode = envStr('PGSSLMODE', '').trim() === '' ? undefined : envOneOfStrict('PGSSLMODE', modes, 'disable');
      const enabled = envBoolStrict('DB_SSL', mode ? PG_SSL_MODES[mode].enabled : isProduction());
      if (!enabled) return false;
      return { rejectUnauthorized: envBoolStrict('DB_SSL_REJECT_UNAUTHORIZED', mode ? PG_SSL_MODES[mode].verify : false) };
    },
    get rlsContextMode() { return envOneOfStrict('RLS_CONTEXT_MODE', RLS_CONTEXT_MODES, isProduction() ? 'strict' : 'warn'); },
    get statementTimeoutMs() {
      // A negative value is a typo, not "disable" (that is `0`): keep the default.
      const ms = envInt('DB_STATEMENT_TIMEOUT_MS', 30_000);
      return ms >= 0 ? ms : 30_000;
    },
  },
  publicReader: {
    get password() { return process.env.ECOSYSTEM_PUBLIC_READER_PASSWORD ?? ''; },
    get host() { return pipelineDataConfig.database.host; },
    get port() { return pipelineDataConfig.database.port; },
    get database() { return envStr('PUBLIC_DIRECTORY_DB_NAME', 'pipeline_builder_public'); },
    get poolSize() { return envInt('PUBLIC_DIRECTORY_POOL_SIZE', 4, { min: 1 }); },
    get idleTimeoutMs() { return envInt('PUBLIC_DIRECTORY_IDLE_TIMEOUT_MS', 30_000, { min: 1 }); },
    get connectionTimeoutMs() { return envInt('DRIZZLE_CONNECTION_TIMEOUT_MS', 10_000, { min: 1 }); },
    get queryTimeoutMs() { return envInt('PUBLIC_DIRECTORY_QUERY_TIMEOUT_MS', 5000, { min: 1 }); },
  },
  dora: {
    incidentWindowHours: envFloat('DORA_INCIDENT_WINDOW_HOURS', 24, { min: MIN_INCIDENT_WINDOW_HOURS }),
  },
  managedToolchain: {
    get parentCacheTtlMs() { return envInt('MANAGED_TOOLCHAIN_PARENT_CACHE_TTL_MS', 30_000, { min: 0 }); },
    get parentCacheMax() { return envInt('MANAGED_TOOLCHAIN_PARENT_CACHE_MAX', 5_000, { min: 1 }); },
    get parentLookupTimeoutMs() { return envInt('MANAGED_TOOLCHAIN_PARENT_TIMEOUT_MS', 5_000, { min: 1 }); },
  },
};
