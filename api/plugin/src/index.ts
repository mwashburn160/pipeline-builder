// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger, createQuotaService, createRedisTokenRevocationStore, initSecretEncryption, registerComplianceEventSubscriber, wireServiceSecurity } from '@pipeline-builder/api-core';
import { createApp, runServer, attachRequestContext, postgresHealthCheck, redisHealthCheck, combineHealthChecks } from '@pipeline-builder/api-server';
import { createSoftDeletePurgeScheduler } from '@pipeline-builder/pipeline-data';

import { mountRoutes } from './app-routes.js';
import { config, pluginServiceConfig } from './config.js';
import { reportVulnWaivers } from './helpers/waiver-report.js';
import { getHealthRedisConnection } from './queue/connections.js';
import { startWorker, waitForWorkerReady, shutdownQueue } from './queue/plugin-build-queue.js';
import { shutdownSubmissionQueue, startSubmissionWorker } from './queue/submission-build-queue.js';
import { createRescanUpkeepSchedulers, createVulnRescanScheduler } from './queue/vuln-rescan.js';
import { createEcosystemExecutionScheduler } from './services/ecosystem/execution.js';
import { createEcosystemMaintenanceScheduler } from './services/ecosystem/maintenance.js';
import { createEcosystemMetricsScheduler } from './services/ecosystem/metrics.js';
import { ensureOfficialPublisher } from './services/ecosystem/publishers.js';
import { createEcosystemStatsScheduler } from './services/ecosystem/stats.js';
import { createEcosystemNotificationScheduler } from './services/ecosystem-notifications.js';
import { pluginService } from './services/plugin-service.js';
import { createToolchainResumeScheduler } from './services/remediation/toolchain-resume.js';
import { retentionConfig } from './services/retention/config.js';
import { createRetentionScheduler } from './services/retention/retire.js';
import { createTidyScheduler } from './services/tidy/pass.js';

const logger = createLogger('plugin');

// Read (and validate) the cached remediation config now, before anything is
// served: a bad PLUGIN_REMEDIATION_SEVERITIES throws here and stops the boot.
pluginServiceConfig();

const quotaService = createQuotaService();
const { app, sseManager } = createApp({
  // Plugin is the one service that streams build logs over SSE (/logs/ticket,
  // /logs/:requestId). Every other service leaves this off.
  logStream: true,
  // Plugin depends on BOTH postgres and redis (the BullMQ build queue) — probe
  // each in parallel rather than reporting redis as always-connected.
  checkDependencies: combineHealthChecks(
    () => postgresHealthCheck(),
    redisHealthCheck(() => getHealthRedisConnection()),
  ),
});

// -- Shared boot security -----------------------------------------------------
// The SAME wiring every other service uses: the `authz.denied` audit sink, the
// token-revocation reader, and this process's name in the access-key exchange
// token. Going through the shared helper (rather than hand-rolling the three
// calls) is what stops a concern later added to `wireServiceSecurity` from
// silently skipping plugin. The one thing plugin needs differently — a
// revocation store on the pooled ioredis connection the BullMQ build queue and
// the readiness probe already share, rather than a second env-Redis connection
// — is an override.
wireServiceSecurity('plugin', {
  tokenRevocationStore: createRedisTokenRevocationStore(getHealthRedisConnection()),
});

// -- Attach request context to all requests -----------------------------------
app.use(attachRequestContext(sseManager));

mountRoutes(app, { quotaService, sseManager });

// -- Start BullMQ worker for async Docker builds ----------------------------
startWorker(sseManager, quotaService);
// Anonymous-submission gate runs: their own queue + single worker, never
// the tenant build processor. Idle unless ANONYMOUS_SUBMISSIONS_ENABLED.
startSubmissionWorker();

// -- Register compliance event subscriber for entity lifecycle events --------
// `'plugin'` is the service principal baked into the signed JWT the
// subscriber mints per event (the compliance route requires a service
// principal — the previous spoofable `x-internal-service` header is gone).
registerComplianceEventSubscriber(undefined, 'plugin');

logger.info('All /plugins routes registered');

// Retention purge: hard-delete plugin tombstones past their `purge_after`
// deadline. Leader-locked (one replica per window) and sysadmin-scoped inside
// the sweep so it spans all orgs. Opt out with SOFT_DELETE_PURGE_ENABLED=false.
// Created before runServer so teardown rides its coordinated onShutdown.
const purgeScheduler = createSoftDeletePurgeScheduler({
  service: 'plugin',
  entities: [
    { name: 'plugin', purgeExpired: (now, limit) => pluginService.purgeExpired(now, limit), auditAction: 'plugin.purge' },
  ],
});

// Scheduled vulnerability rescan: re-scans every image plugin's signed SBOM
// against a freshly refreshed grype DB, since new CVEs land against packages
// that were clean at build. Runs on each PLUGIN_RESCAN_SCHEDULE slot (default
// daily 01:00 in PLUGIN_RESCAN_TIMEZONE, UTC) — leader-locked on the shared
// Redis and tracked per slot in plugin_vuln_rescan_runs, so N replicas still
// rescan once per slot. Opt out with PLUGIN_RESCAN_ENABLED=false.
const rescanScheduler = createVulnRescanScheduler();
// Its hourly side jobs (DB-age + waiver-expiry gauges, the kept setup image
// sweep), each under its own lock and running whether or not the rescan is on.
const rescanUpkeepSchedulers = createRescanUpkeepSchedulers();

// Plugin-ecosystem notification digests: flushes
// ecosystem_notification_queue once a minute, leader-locked on the shared Redis.
const ecosystemNotificationScheduler = createEcosystemNotificationScheduler(getHealthRedisConnection);

// Plugin-ecosystem upkeep: Verified grace periods and
// listings-limit notices after a plan change, and the re-sign job queue.
// Leader-locked on the shared Redis.
const ecosystemMaintenanceScheduler = createEcosystemMaintenanceScheduler(getHealthRedisConnection);

// Approved publish requests whose execution is due a retry (a slow or failed
// publish, or one a pod died running). Leader-locked; each request also holds
// its own lock, so a run in progress on another replica is skipped.
const ecosystemExecutionScheduler = createEcosystemExecutionScheduler(getHealthRedisConnection);

// Plugin-ecosystem gauges (queue depth, oldest pending, SLA breaches,
// re-sign jobs, approvers). Every replica samples (no lock), so the scraped pod
// is never a stale former leader.
const ecosystemMetricsScheduler = createEcosystemMetricsScheduler();

// Plugin-ecosystem directory stats: ratings, install counts and
// k-anonymous adoption in plugin_stats, which the public directory sorts by.
// Leader-locked on the shared Redis; review writes also refresh their listing.
const ecosystemStatsScheduler = createEcosystemStatsScheduler(getHealthRedisConnection);

// Superseded system plugin version retention: daily, leader-locked on the
// shared Redis, ONLY when PLUGIN_RETENTION_ENABLED (default off — turning it on
// is an operator decision taken after reading GET /plugins/retention/plan).
const retentionScheduler = retentionConfig().enabled ? createRetentionScheduler(getHealthRedisConnection) : null;

// Automatic plugin version tidying: daily, leader-locked on the shared Redis.
// Per org (pluginRetention.autoTidy, default notify = warn only); the job does
// no work when PLUGIN_AUTO_TIDY_ENABLED=false (the operator switch).
const tidyScheduler = createTidyScheduler(getHealthRedisConnection, quotaService);

// Nightly toolchain fixes: an approved release candidate whose publish crashed
// part-way resumes within ~2 minutes (TOOLCHAIN_FIX_RESUME_INTERVAL_MS),
// leader-locked on the shared Redis; null while PLUGIN_REMEDIATION_ENABLED is
// false or PLUGIN_REMEDIATION_TOOLCHAINS is off. The nightly pass is the backstop.
const toolchainResumeScheduler = createToolchainResumeScheduler({ redis: getHealthRedisConnection });

void runServer(app, {
  name: 'Plugin Service',
  sseManager,
  // Node's whole-request limit (default 5 min) would otherwise cut an upload
  // that the upload route's own PLUGIN_UPLOAD_TIMEOUT_MS still allows: a
  // ~1.4 GB prebuilt toolchain image streams for longer than five minutes.
  requestTimeoutMs: config.upload.timeoutMs,
  onBeforeStart: async () => {
    // Select + warm the secret-encryption provider BEFORE serving. This service
    // encrypts org-scoped secrets of its own (the security-notification
    // external address and webhook secret, plus submitter emails under the
    // system org), so it needs the same base provider platform installs — a
    // configured KmsKeyProvider whose deriveKey refuses to work cold would
    // otherwise throw on the first secret read. Per-org CMKs are NOT layered
    // here: the resolver reads Organization docs from platform's Mongo, which
    // this service has no access to (see the note in per-org-kms-bootstrap.ts).
    const { mode } = await initSecretEncryption();
    logger.info('Secret encryption initialized', { mode });
    await waitForWorkerReady();
    // The Official catalog publisher must belong to THIS instance's system org
    // (postgres-init seeds the default id). Best-effort: a failure is logged
    // and the next boot retries.
    await ensureOfficialPublisher().catch((err: Error) => logger.warn('Could not assert the Official publisher', { error: err.message }));
    reportVulnWaivers();
  },
  onShutdown: async () => {
    await shutdownQueue(); await shutdownSubmissionQueue(); purgeScheduler?.stop(); rescanScheduler?.stop(); for (const s of rescanUpkeepSchedulers) s.stop(); ecosystemNotificationScheduler.stop(); ecosystemMaintenanceScheduler.stop(); ecosystemExecutionScheduler.stop(); ecosystemMetricsScheduler.stop(); ecosystemStatsScheduler.stop(); retentionScheduler?.stop(); toolchainResumeScheduler?.stop();
    tidyScheduler.stop();
  },
});
purgeScheduler?.start();
rescanScheduler?.start();
for (const s of rescanUpkeepSchedulers) s.start();
ecosystemNotificationScheduler.start();
ecosystemMaintenanceScheduler.start();
ecosystemExecutionScheduler.start();
ecosystemMetricsScheduler.start();
ecosystemStatsScheduler.start();
retentionScheduler?.start();
toolchainResumeScheduler?.start();
tidyScheduler.start();
