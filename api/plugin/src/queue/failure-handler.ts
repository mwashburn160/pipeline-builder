// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The tier build workers' `failed` event handler: surface the failure to the
 * user, then — on a job's final attempt — either finish it for good (permanent
 * failure / exhausted budget: release quota, clean up, record the terminal
 * event) or hand it to the dead-letter queue for a delayed retry.
 */

import type { PluginScanFinding, QuotaService } from '@pipeline-builder/api-core';
import { SYSTEM_ACTOR_ID, createLogger, ErrorCode, errorMessage, extractDbError, recordAudit, logFields } from '@pipeline-builder/api-core';
import { incCounter } from '@pipeline-builder/api-server';
import type { SSEManager } from '@pipeline-builder/api-server';
import { runWithTenantContext } from '@pipeline-builder/pipeline-data';
import type { Job } from 'bullmq';

import { buildTrigger, chargeBuildCredits } from './build-credits.js';
import { classifyFailure, isFinalAttempt, recordBuildEvent, summarizeBuildFailure } from './build-failures.js';
import { releasePluginQuota } from './build-quota.js';
import { cleanupBuildArtifacts, markBuildContextCleaned } from './build-workspace.js';
import { dlqJobId, getBuildCfg, getDeadLetterQueue, totalAttemptBudget } from './connections.js';
import { emitTerminalBuildFailure, enforceDlqMaxSize } from './plugin-build-dlq.js';
import type { PluginBuildJobData } from '../helpers/plugin-helpers.js';
import { notifyVersionBlocked } from '../services/plugin-security-notifications.js';

/** The platform scan gates' terminal build failures (N30 to the org). */
const SCAN_GATE_CODES: readonly string[] = [ErrorCode.IMAGE_SCAN_UNAVAILABLE, ErrorCode.PLUGIN_VULN_GATE];

/**
 * The typed api-core code (and structured details) of a failure — an AppError,
 * or a scan gate's UnrecoverableError carrying one (both have an HTTP
 * `statusCode` beside the `code`) — for the build stream and the failure
 * record. A bare `code` (Node's `ECONNREFUSED` …) is not surfaced.
 */
function failureCode(error: Error): { code?: string; details?: Record<string, unknown> } {
  const { code, statusCode, details } = error as Error & { code?: unknown; statusCode?: unknown; details?: unknown };
  if (typeof code !== 'string' || typeof statusCode !== 'number') return {};
  return { code, ...(details && typeof details === 'object' ? { details: details as Record<string, unknown> } : {}) };
}

const logger = createLogger('plugin-build-queue');

/**
 * How long a build handed to the DLQ waits before it is re-queued: the base
 * (`PLUGIN_DLQ_BACKOFF_BASE_MS`) on the first main-queue exhaustion, then 3x
 * per later cycle (5m, 15m, 45m at the default). The cycle is counted from the
 * attempts already spent, `maxAttempts` per main-queue run.
 */
export function dlqCycleDelayMs(totalAttempts: number, maxAttempts: number, baseMs: number): number {
  const cycle = Math.max(0, Math.ceil(totalAttempts / Math.max(1, maxAttempts)) - 1);
  return baseMs * 3 ** cycle;
}

export function createBuildFailedHandler(sseManager: SSEManager, quotaService: QuotaService) {
  return (job: Job<PluginBuildJobData> | undefined, error: Error) => {
    if (!job) return;

    // The 'failed' event fires OUTSIDE the processor's runWithTenantContext, so
    // recordBuildEvent's withTenantTx insert would run with an empty
    // `app.org_id` and RLS silently drops the failed BUILD row (the insert's
    // catch just logs a warn). Re-establish the job's tenant scope for the
    // whole handler so the failure is recorded (and any other tenant-scoped
    // read/write here is attributable).
    return runWithTenantContext({ orgId: job.data.orgId, isSuperAdmin: false }, async () => {
      const { requestId, orgId, pluginRecord, buildRequest } = job.data;
      const maxAttempts = job.opts.attempts ?? 1;
      const final = isFinalAttempt(job, error);
      // ATTEMPTS, not cycles. `totalAttemptBudget()` is denominated in attempts
      // (`maxAttempts + dlqMaxAttempts * maxAttempts`), so accumulate the real
      // number of builds this job has run — counting one per main-queue
      // exhaustion cycle made the effective budget maxAttempts× the documented one.
      const totalAttempts = (job.data.totalAttempts ?? 0) + job.attemptsMade;

      // Prometheus counter. `plugin_name` is intentionally omitted to keep the
      // label set bounded -- per-plugin drill-down is served via Loki.
      const isTimeout = /timed out|timeout/i.test(error.message);
      incCounter('plugin_builds_total', {
        status: isTimeout ? 'timeout' : 'failed',
        org_id: orgId ?? 'unknown',
        // Bounded to user|automation: the one label that makes "should
        // automated builds have their own budget?" answerable from data.
        trigger: buildTrigger(job.data),
      });

      logger.error('Plugin build failed', {
        jobId: job.id,
        requestId,
        error: error.message,
        attemptsMade: job.attemptsMade,
        totalAttempts,
        isFinalAttempt: final,
        ...extractDbError(error),
      });

      // Surface a bounded failure summary (exit reason + last N masked build
      // lines) on the SSE stream instead of a generic "Build failed". A
      // BuildProcessError carries the captured tail; other failures (deploy,
      // compliance) fall back to the masked error message.
      const failureSummary = summarizeBuildFailure(error, isTimeout);
      const typed = failureCode(error);
      sseManager.send(requestId, 'ERROR', failureSummary.message, {
        jobId: job.id,
        attemptsMade: job.attemptsMade,
        maxAttempts,
        // Explicit terminal flag: a permanent (unrecoverable) failure ends the
        // build before the attempt budget, so attempts alone can't tell the UI.
        final,
        reason: failureSummary.reason,
        tail: failureSummary.tail,
        // IMAGE_SCAN_UNAVAILABLE / PLUGIN_VULN_GATE / COMPLIANCE_VIOLATION …: the
        // dashboard maps the code to a clear message (details carry the CVEs).
        ...typed,
      });

      const action = isTimeout ? 'plugin.build.timeout' : 'plugin.build.failed';
      logger.info('Plugin build event', {
        eventCategory: 'plugin-build',
        action,
        event: isTimeout ? 'timeout' : 'failed',
        actorId: job.data.userId ?? SYSTEM_ACTOR_ID,
        orgId,
        targetType: 'plugin',
        pluginName: pluginRecord.name,
        pluginVersion: pluginRecord.version,
        jobId: job.id,
        ...logFields.failure(error),
      });

      // The TERMINAL audit event is emitted only at TRUE exhaustion, NOT on
      // every final tier attempt: a retryable final-attempt failure is handed
      // to the DLQ below, which may still succeed. Emitting
      // `plugin.build.failed` here would drop a "failed" into the trail ahead of
      // a later `plugin.build.completed` — a misleading signal. So the terminal
      // event fires only in the permanent/budget-exhausted branch below (the
      // tier give-up) or, for DLQ-bound jobs, in the DLQ on its own exhaustion.
      if (!final) return;

      const category = classifyFailure(error);
      const cfg = getBuildCfg();

      // Charge the compute a FAILED build occupied — but only a permanent one,
      // and only on its final attempt. A failed build held the pool exactly as a
      // success would, so it is charged too; a RETRYABLE failure is the
      // platform's (a Redis blip, a registry timeout) and billing a tenant for
      // our own retry is indefensible. Charged HERE, after classification,
      // because the category is decided here and nowhere upstream records it on
      // the job — and on the final attempt only because BullMQ sets
      // processedOn/finishedOn on EVERY attempt, so a per-attempt charge bills
      // a job retried to exhaustion once per attempt.
      void chargeBuildCredits(quotaService, job, 'failed', category);
      const budget = totalAttemptBudget();

      // Permanent failure: terminal. Decrement here because the job will not
      // reach the DLQ. When the failure IS retryable (DLQ-bound branch below),
      // we deliberately skip decrement -- the dlqWorker's `failed` handler
      // owns the decrement on DLQ exhaustion, otherwise a single retryable
      // failure would double-count.
      if (category === 'permanent' || totalAttempts >= budget) {
        cleanupBuildArtifacts(buildRequest);
        // The job stays in the failed set, so tell the queue UI its context is
        // gone — Retry on this row can only ever fail.
        await markBuildContextCleaned(job);
        releasePluginQuota(job, quotaService);

        // Record the terminal `failed` build event HERE (not on every attempt): a
        // retryable failure handed to the DLQ may still succeed, and the dedup index
        // keys on status, so a per-attempt `failed` row would survive alongside a
        // later `completed` — miscounting a succeeded-after-retry build as failed.
        recordBuildEvent(orgId, 'failed', job, {
          pluginName: pluginRecord.name,
          pluginVersion: pluginRecord.version,
          errorMessage: error.message,
          ...(typed.code ? { errorCode: typed.code } : {}),
        });

        // TRUE terminal at the tier level: a permanent failure never reaches
        // the DLQ, and a retryable one that has burned the whole main+DLQ
        // budget is done. This is the single terminal audit event for these
        // jobs (DLQ-bound jobs get theirs from the DLQ on its own exhaustion).
        const refusalFindings = Array.isArray(typed.details?.findings) ? typed.details.findings as Array<{ id?: unknown }> : [];
        recordAudit({
          action,
          actorId: job.data.userId ?? SYSTEM_ACTOR_ID,
          orgId,
          targetType: 'plugin',
          // No version row exists for a failed build; the plugin NAME is the
          // stable handle a reviewer filters on.
          targetId: pluginRecord.name,
          details: {
            pluginName: pluginRecord.name,
            pluginVersion: pluginRecord.version,
            jobId: job.id,
            // The upload's request id — the same one on its `plugin.upload` row.
            requestId: job.data.requestId,
            errorMessage: error.message,
            isTimeout,
            ...(typed.code ? { errorCode: typed.code } : {}),
            // A gate refusal says what became of the pushed image: discarded,
            // kept_in_use, kept_setup_load (a setup catalog load, kept for
            // promotion) or failed (still in the registry, signed).
            ...(typeof typed.details?.refusedImage === 'string' ? { refusedImage: typed.details.refusedImage } : {}),
            ...(typeof typed.details?.imageDigest === 'string' ? { imageDigest: typed.details.imageDigest } : {}),
            ...(typeof typed.details?.keptSetupImageId === 'string' ? { keptSetupImageId: typed.details.keptSetupImageId } : {}),
            // Which advisories refused it (ids only — the findings themselves
            // stay on the build output and the notice).
            ...(refusalFindings.length > 0 ? { advisoryIds: [...new Set(refusalFindings.map((f) => f.id).filter((x): x is string => typeof x === 'string'))].slice(0, 100) } : {}),
          },
        });

        // A platform scan gate blocked the version: tell the org (N30), per its
        // plugin security notification settings. Never fails the handler.
        if (typed.code && SCAN_GATE_CODES.includes(typed.code)) {
          const d = (typed.details ?? {}) as { gated?: number; failOn?: string; high?: number; findings?: PluginScanFinding[] };
          await notifyVersionBlocked({
            orgId,
            uploaderId: job.data.userId ?? null,
            plugin: pluginRecord.name,
            version: pluginRecord.version,
            code: typed.code,
            message: error.message,
            ...(typeof d.gated === 'number' ? { gated: d.gated } : {}),
            ...(d.failOn === 'high' ? { failOn: 'high' as const } : {}),
            ...(typeof d.high === 'number' ? { high: d.high } : {}),
            ...(Array.isArray(d.findings) ? { findings: d.findings } : {}),
          });
        }

        logger.warn('Permanent failure, cleaned up', {
          jobId: job.id,
          pluginName: pluginRecord.name,
          category,
          totalAttempts,
        });
        return;
      }

      // Retryable: move to DLQ for retry (keep dir alive; do NOT decrement
      // quota -- the DLQ exhaustion path owns that decrement).
      const dlqData: PluginBuildJobData = {
        ...job.data,
        failureCategory: category,
        lastError: error.message,
        totalAttempts,
      };

      enforceDlqMaxSize(quotaService)
        .then(() => getDeadLetterQueue().add(dlqJobId(job.queueName, String(job.id)), dlqData, {
          jobId: dlqJobId(job.queueName, String(job.id)),
          attempts: cfg.dlqMaxAttempts,
          // The cool-down between cycles. `backoff` alone never applied: it
          // only spaces retries of the DLQ PROCESSOR itself, and the processor
          // re-queues at once, so an outage burned the whole budget in minutes.
          delay: dlqCycleDelayMs(totalAttempts, maxAttempts, cfg.dlqBackoffBaseMs),
          backoff: { type: 'exponential', delay: cfg.dlqBackoffBaseMs },
        }))
        .then(async () => {
          logger.info('Moved to DLQ for retry', {
            jobId: job.id,
            pluginName: pluginRecord.name,
            totalAttempts,
            dlqAttempts: cfg.dlqMaxAttempts,
          });
          // The DLQ entry is now the ONE retry vehicle for this build, so drop
          // the tier `failed` copy. Left behind, it outlived the DLQ entry (the
          // DLQ re-queues, completes, gets evicted / purged) and a manual
          // `POST /failed/:id/retry` then re-ran the build a second time — a
          // second quota slot and a duplicate image push. Best-effort: the
          // retry path's DLQ-twin guard still refuses it while the DLQ entry
          // exists.
          try {
            await job.remove();
          } catch (removeErr) {
            logger.warn('Moved to DLQ but could not remove the tier failed entry', { jobId: job.id, error: errorMessage(removeErr) });
          }
        })
        .catch((dlqErr) => {
          // The hand-off failed, so this job will never run again — that is
          // TERMINAL, and it has to be finished properly rather than merely
          // swept up. Cleaning the artifacts alone left the org's build slot
          // reserved (the comment above defers that decrement to "the DLQ
          // exhaustion path", which this job never reaches, so nothing released
          // it until the quota period reset) and emitted no terminal event, so
          // the build simply disappeared from the user's point of view. Do what
          // the DLQ's own give-up path does.
          logger.warn('Failed to move job to DLQ — abandoning the build', { jobId: job.id, error: errorMessage(dlqErr) });
          cleanupBuildArtifacts(buildRequest);
          // Not awaited: this is a non-async .catch, and the marker is
          // best-effort like the deletes it accompanies.
          void markBuildContextCleaned(job);
          releasePluginQuota(job, quotaService);
          emitTerminalBuildFailure(job, error.message);
        });
    });
  };
}
