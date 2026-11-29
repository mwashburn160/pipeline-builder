// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Event ingest: the WRITE half of reporting. Resolves incoming pipeline events
 * against the pipeline registry, scrubs every free-form string, batch-inserts
 * the matched rows idempotently, and invalidates the affected orgs' report
 * caches. Separate from the report queries because this is reporting's only
 * durable persistence boundary — everything else in the service only reads.
 */

import { computeCreditsFor, createLogger, errorMessage, normalizeComputeType, scrubAwsIdentifiers } from '@pipeline-builder/api-core';
import { inArray } from 'drizzle-orm';
import { invalidateOrgReports } from './caches.js';
import { upsertDeployments } from './deploy-rollup.js';
import { classifyFailure } from './failure-classifier.js';
import { scrubOptional, TERMINAL_EVENT_STATUSES } from './sql-helpers.js';
import {
  deployedToolchainOf, readPlatformDefaultRelease, SELF_MUTATION_ACTION, SELF_MUTATION_STAGE, toolchainActionOf,
  toolchainOutcomeOf, type DeployedToolchain,
} from './toolchain-runs.js';
import type { IngestCaller, IngestEvent, IngestMetric, IngestResult } from './types.js';
import { schema } from '../../database/drizzle-schema.js';
import { withTenantTx } from '../../database/tenancy.js';
import type { CrudTx } from '../crud-service.js';

const logger = createLogger('reporting-ingest');

type PipelineEventInsert = typeof schema.pipelineEvent.$inferInsert;


/** The plugin a pipeline step runs, from the step manifest its last deploy registered. */
interface StepPlugin {
  orgId: string;
  pluginPublisher: string | null;
  pluginPublisherId: string | null;
  pluginName: string | null;
  pluginVersion: string | null;
}

/** An action/build event that can be attributed to a plugin step. */
function isAttributable(e: IngestEvent): boolean {
  return (e.eventType === 'ACTION' || e.eventType === 'BUILD')
    && (e.eventSource === 'codepipeline' || e.eventSource === 'codebuild')
    && !!e.stageName && !!e.actionName;
}

function stepKey(pipelineId: string, stageName: string, actionName: string): string {
  return `${pipelineId}\u0000${stageName}\u0000${actionName}`;
}

/**
 * Plugin attribution AND the deployed toolchain release: the step manifests of
 * every pipeline with an attributable event, in ONE read per batch, keyed for
 * an in-memory join. Names are compared post-scrub on both sides (the manifest
 * stores them scrubbed the same way).
 *
 * The toolchain map is the PLATFORM's record of what was deployed (the
 * manifest's `build-image` entry) — the only source the toolchain run stamp may use.
 */
async function loadStepPlugins(tx: CrudTx, attributable: IngestEvent[]): Promise<{ steps: Map<string, StepPlugin>; toolchain: Map<string, DeployedToolchain> }> {
  const pipelineIds = [...new Set(attributable.map((e) => e.pipelineId))];
  if (pipelineIds.length === 0) return { steps: new Map(), toolchain: new Map() };
  const rows = await tx
    .select({
      pipelineId: schema.pipelineStepManifest.pipelineId,
      orgId: schema.pipelineStepManifest.orgId,
      stageName: schema.pipelineStepManifest.stageName,
      actionName: schema.pipelineStepManifest.actionName,
      pluginPublisher: schema.pipelineStepManifest.pluginPublisher,
      pluginPublisherId: schema.pipelineStepManifest.pluginPublisherId,
      pluginName: schema.pipelineStepManifest.pluginName,
      pluginVersion: schema.pipelineStepManifest.pluginVersion,
      stepKey: schema.pipelineStepManifest.stepKey,
    })
    .from(schema.pipelineStepManifest)
    .where(inArray(schema.pipelineStepManifest.pipelineId, pipelineIds));
  return {
    steps: new Map(rows.map((m) => [stepKey(m.pipelineId, m.stageName, m.actionName), m])),
    toolchain: deployedToolchainOf(rows),
  };
}

/**
 * Allowance for clock skew between an AWS event's source clock and ours. A real
 * CodePipeline event can carry a timestamp a little ahead of our `now`; without
 * some tolerance the validation below would drop healthy events during normal
 * NTP drift, which is far worse than admitting a few seconds of skew.
 */
const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Why this event's timestamps are impossible, or null when they are usable.
 *
 * Checked at INGEST — the durable boundary — rather than clamped when the metrics
 * are computed. A negative duration or a future deploy used to be clamped to 0
 * downstream, which reported a broken clock as an instant deploy and quietly
 * moved deployment frequency, change-failure rate and lead time for the org.
 *
 * NOT checked here: commit time vs deploy completion. `commit_timestamp` rides the
 * PIPELINE/source event while the deploy's `completed_at` is on a separate STAGE
 * row, joined by `execution_id` only when DORA is queried — so no single event
 * carries both, and that ordering can only be guarded where the two meet.
 */
function invalidEventTimes(event: IngestEvent, nowMs: number): string | null {
  const ceiling = nowMs + CLOCK_SKEW_TOLERANCE_MS;
  const parsed: Array<[string, number]> = [];
  for (const field of ['startedAt', 'completedAt', 'commitTimestamp'] as const) {
    const raw = event[field];
    if (raw === undefined || raw === null) continue;
    const ms = Date.parse(String(raw));
    if (!Number.isFinite(ms)) return `${field} is not a parseable timestamp`;
    if (ms > ceiling) return `${field} is in the future`;
    parsed.push([field, ms]);
  }
  const started = parsed.find(([f]) => f === 'startedAt')?.[1];
  const completed = parsed.find(([f]) => f === 'completedAt')?.[1];
  if (started !== undefined && completed !== undefined && completed < started) {
    return 'completedAt is before startedAt';
  }
  if (event.durationMs !== undefined && event.durationMs !== null && event.durationMs < 0) {
    return 'durationMs is negative';
  }
  return null;
}

/**
 * The persisted row for one ingested event. This is the DURABLE persistence
 * boundary: every user/AWS-derived free-form string is scrubbed here, and
 * tenancy comes from the pipeline registry, never the caller's claimed org.
 */
/** The synth refusal code the events Lambda attached (`detail.pbFailure.code`), if any. */
function pbFailureCode(detail: Record<string, unknown> | undefined): string | null {
  const failure = detail?.pbFailure;
  const code = failure && typeof failure === 'object' ? (failure as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null;
}

function toEventRow(
  event: IngestEvent,
  registry: { pipelineId: string; orgId: string },
  plugin: StepPlugin | undefined,
  keyId: string | undefined,
  toolchainRelease: string | null,
): PipelineEventInsert {
  const detail = event.sourceMessageId !== undefined
    ? { ...(event.detail ?? {}), sourceMessageId: event.sourceMessageId }
    : event.detail;
  return {
    // registry.pipelineId === event.pipelineId; the registry's is always a row
    // that exists (FK) and its orgId is the trusted tenant.
    pipelineId: registry.pipelineId,
    orgId: registry.orgId,
    eventSource: event.eventSource,
    eventType: event.eventType,
    status: event.status,
    // An AWS-ASSIGNED UUID, not free-form text: it can't carry an account id,
    // and scrubbing a 12-digit run inside it would corrupt the correlation key.
    executionId: event.executionId,
    // USER-AUTHORED pipeline-structure names — same untrusted origin as
    // errorMessage, so scrubbed (a stage named with an ARN must not persist).
    stageName: scrubOptional(event.stageName),
    actionName: scrubOptional(event.actionName),
    // HARD CONSTRAINT: an AWS account id must NEVER be persisted. Failure detail
    // and messages routinely carry ARNs and bare 12-digit account ids.
    errorMessage: scrubOptional(event.errorMessage),
    startedAt: event.startedAt ? new Date(event.startedAt) : undefined,
    completedAt: event.completedAt ? new Date(event.completedAt) : undefined,
    durationMs: event.durationMs,
    // Deploy attribution — scrubbed like the other free-form strings.
    commitSha: scrubOptional(event.commitSha),
    commitRef: scrubOptional(event.commitRef),
    environment: scrubOptional(event.environment),
    // Measured lead time: the oldest unshipped commit's time + the count. An
    // SCM-derived instant and a plain integer — nothing to scrub.
    commitTimestamp: event.commitTimestamp ? new Date(event.commitTimestamp) : undefined,
    commitCount: event.commitCount,
    // NULL for non-plugin actions and for pipelines deployed without a manifest.
    pluginPublisher: plugin?.pluginPublisher ?? null,
    pluginPublisherId: plugin?.pluginPublisherId ?? null,
    pluginName: plugin?.pluginName ?? null,
    pluginVersion: plugin?.pluginVersion ?? null,
    // The managed toolchain release a synth / self-mutation action ran on, from
    // the platform's deployed manifest (never the payload). NULL otherwise.
    toolchainRelease,
    // WHAT KIND of thing broke, classified here rather than at read time: the
    // error text is scrubbed above and eventually swept by retention, so a
    // category derived later would have nothing left to read. NULL for anything
    // that is not a failure, so its presence always means "this broke".
    failureCategory: classifyFailure({
      status: event.status,
      errorMessage: scrubOptional(event.errorMessage),
      actionName: scrubOptional(event.actionName),
      stageName: scrubOptional(event.stageName),
      failureCode: pbFailureCode(event.detail),
    }),
    // Provenance. Both are opaque ids — an AWS-assigned event UUID and our own
    // key id — so neither can carry an account id and neither is scrubbed
    // (scrubbing a digit run inside one would corrupt the correlation key).
    sourceEventId: event.sourceEventId,
    ingestKeyId: keyId,
    detail: detail !== undefined ? scrubAwsIdentifiers(detail) : undefined,
  };
}

/**
 * Fan terminal STAGE outcomes and per-ACTION compute consumption into the
 * route's metric hook (pipeline-data can't import api-server's registry) after
 * the insert commits.
 *
 * Driven off the INSERTED rows, so a re-delivered event the dedup index
 * swallowed is never counted twice. That property is load-bearing for the
 * compute series in a way it was not for the stage one: a duplicated stage
 * outcome distorts a rate, whereas a duplicated vCPU-minute figure is a
 * double-charge waiting for the day the charge is switched on.
 *
 * A non-null environment marks a deploy.
 */
function emitIngestMetrics(
  rows: ReadonlyArray<{
    orgId: string;
    pipelineId: string | null;
    eventType: string;
    status: string;
    stageName: string | null;
    actionName?: string | null;
    environment: string | null;
    durationMs?: number | null;
    detail?: Record<string, unknown> | null;
    toolchainRelease?: string | null;
  }>,
  onMetric: (m: IngestMetric) => void,
  platformDefaultRelease: string | null,
): void {
  for (const r of rows) {
    if (!r.pipelineId) continue;

    // Toolchain runs (alerting only): a terminal outcome on a stamped row.
    // Not exclusive — the same action is also a compute measurement below.
    const outcome = r.toolchainRelease ? toolchainOutcomeOf(r.status) : null;
    if (r.toolchainRelease && outcome) {
      onMetric({
        kind: 'toolchain',
        toolchainRelease: r.toolchainRelease,
        // Stamped rows are only ever synth or self-mutation.
        action: r.stageName === SELF_MUTATION_STAGE && r.actionName === SELF_MUTATION_ACTION ? 'self-mutation' : 'synth',
        outcome,
        platformDefaultRelease,
      });
    }

    // Compute consumption: every TERMINAL action, measurable or not. The
    // unmeasurable ones are the point — they are what the coverage ratio counts.
    if (r.eventType === 'ACTION' && TERMINAL_ACTION_STATES.has(r.status)) {
      const computeType = normalizeComputeType(
        typeof r.detail?.computeType === 'string' ? r.detail.computeType : null,
      );
      const durationMs = r.durationMs ?? null;
      onMetric({
        kind: 'compute',
        pipelineId: r.pipelineId,
        orgId: r.orgId,
        computeType,
        durationMs,
        credits: computeCreditsFor(durationMs, computeType),
      });
      continue;
    }

    if (r.eventType !== 'STAGE' || (r.status !== 'SUCCEEDED' && r.status !== 'FAILED')) continue;
    onMetric({
      kind: 'stage',
      pipelineId: r.pipelineId,
      orgId: r.orgId,
      stage: r.stageName ?? '',
      environment: r.environment ?? null,
      result: r.status === 'SUCCEEDED' ? 'succeeded' : 'failed',
    });
  }
}

/**
 * Action states that mean the action is over and its consumption is final: the
 * one terminal list the forwarder and the report SQL share. A CANCELED or
 * ABANDONED action ran before it ended, so it consumed compute too.
 */
const TERMINAL_ACTION_STATES: ReadonlySet<string> = new Set(TERMINAL_EVENT_STATUSES);

/**
 * Resolve incoming events against the pipeline registry, batch-insert the
 * matched ones, and invalidate reporting caches for affected orgs.
 * Events for unregistered pipeline ids are dropped (and logged at WARN
 * with sample ids so an operator can see when EventBridge is delivering
 * events for pipelines that haven't called POST /pipelines/registry yet).
 *
 * Returns counts + a sample of unregistered pipeline ids for observability.
 */
export async function ingestEvents(
  events: IngestEvent[],
  onMetric?: (m: IngestMetric) => void,
  caller?: IngestCaller,
): Promise<IngestResult> {
  // TENANCY. An event's org comes from the pipeline REGISTRY, not the token, so
  // the scope check alone let any `reporting:ingest` holder post events for
  // another org's pipeline id and have them attributed there. `caller` carries
  // the org ids this token may write for; anything else is dropped below.
  //
  // `caller` is optional only so in-process callers that already run
  // cross-tenant (tests, backfills) keep working — an ABSENT caller means "no
  // restriction", and the route always supplies one. A caller with an EMPTY
  // allow-list and no crossTenant flag therefore drops everything, which is the
  // right answer when the route could not establish who is writing.
  const unrestricted = caller === undefined || caller.crossTenant === true;
  const allowed = new Set(caller?.allowedOrgIds ?? []);
  // Multi-org batch insert: the caller resolves to multiple orgs via the
  // pipeline-registry lookup below, so the route layer MUST establish a
  // `runWithTenantContext({ isSuperAdmin: true }, ...)` scope before calling
  // this function. Under FORCE'd RLS, a single tx with `app.org_id = <one
  // org>` could only write events for that org; bypass via sysadmin is
  // the right gate for this server-internal cross-tenant endpoint. See
  // api/reporting/src/routes/event-ingest.ts for the wrapper.
  // Caches are invalidated AFTER the tx resolves: doing it inside held the pg
  // locks open across unrelated cache round-trips. The TTL is 2-5 min, so a
  // fire-and-forget post-commit invalidation is an acceptable trade.
  const { inserted, skipped, unregisteredPipelineIds, affectedOrgs, droppedForeignOrg, droppedInvalidTime, foreignPipelineIds, insertedRows, platformDefaultRelease } = await withTenantTx(async (tx) => {
    // Batch-resolve all unique pipeline ids in one query
    const uniqueIds = [...new Set(events.map(e => e.pipelineId))];
    const registryRows = await tx
      .select({
        pipelineId: schema.pipelineRegistry.pipelineId,
        orgId: schema.pipelineRegistry.orgId,
      })
      .from(schema.pipelineRegistry)
      .where(inArray(schema.pipelineRegistry.pipelineId, uniqueIds));

    const idMap = new Map(registryRows.map(r => [r.pipelineId, r]));
    const { steps: stepPlugins, toolchain } = await loadStepPlugins(tx, events.filter((e) => isAttributable(e) && idMap.has(e.pipelineId)));

    // Build insert batch (skip events whose pipeline isn't registered)
    const rows: PipelineEventInsert[] = [];
    let skippedLocal = 0;
    let foreignLocal = 0;
    let invalidTimeLocal = 0;
    const invalidTimeReasons = new Set<string>();
    const foreignOrgIds = new Set<string>();
    const foreignPipelineIdsLocal = new Set<string>();
    const unregisteredLocal: string[] = [];
    // One `now` for the whole batch: per-event clocks would let an event pass or
    // fail depending on where it sat in the loop.
    const nowMs = Date.now();

    for (const event of events) {
      const registry = idMap.get(event.pipelineId);
      if (!registry) {
        skippedLocal++;
        unregisteredLocal.push(event.pipelineId);
        continue;
      }
      // The pipeline resolves to an org this caller may not write for. Counted
      // separately from `skipped` (an unregistered id is a producer running
      // ahead of registration; this is a tenancy refusal) and never inserted.
      if (!unrestricted && !allowed.has(registry.orgId)) {
        foreignLocal++;
        foreignOrgIds.add(registry.orgId);
        foreignPipelineIdsLocal.add(event.pipelineId);
        continue;
      }
      // Impossible timestamps are refused at the boundary, so no downstream
      // metric has to clamp a negative gap and call it zero.
      const badTime = invalidEventTimes(event, nowMs);
      if (badTime) {
        invalidTimeLocal++;
        invalidTimeReasons.add(badTime);
        continue;
      }
      const stageName = scrubOptional(event.stageName);
      const actionName = scrubOptional(event.actionName);
      const step = isAttributable(event) && stageName && actionName
        ? stepPlugins.get(stepKey(registry.pipelineId, stageName, actionName))
        : undefined;
      // The toolchain stamp: is this the pipeline's synth / self-mutation
      // action, and which release did the platform deploy it with?
      const deployed = toolchain.get(registry.pipelineId);
      const sameOrgDeployed = deployed && deployed.orgId === registry.orgId ? deployed : undefined;
      const toolchainRelease = toolchainActionOf({ eventType: event.eventType, stageName, actionName }, sameOrgDeployed)
        ? sameOrgDeployed!.releaseVersion
        : null;
      // Same-org guard: a manifest row is only ever written by the org that
      // owns the pipeline, but the ingest runs cross-tenant, so don't lean on it.
      rows.push(toEventRow(event, registry, step && step.orgId === registry.orgId ? step : undefined, caller?.keyId, toolchainRelease));
    }

    // SQS is at-least-once, so EventBridge can deliver the same state-change
    // twice. `onConflictDoNothing` + the partial unique indexes make
    // re-delivery idempotent: an event WITH a source_event_id (the EventBridge
    // id) dedups on that id alone — so a genuinely retried stage/action, which
    // repeats the composite key under a new id, still lands — and one without
    // dedups on (pipeline_id, execution_id, event_type, status, stage_name,
    // action_name). `returning` gives the REAL inserted set so
    // counts, metrics and cache invalidation all ignore duplicates.
    const landed = rows.length > 0
      ? await tx.insert(schema.pipelineEvent).values(rows)
        .onConflictDoNothing()
        .returning({
          orgId: schema.pipelineEvent.orgId,
          pipelineId: schema.pipelineEvent.pipelineId,
          eventType: schema.pipelineEvent.eventType,
          status: schema.pipelineEvent.status,
          stageName: schema.pipelineEvent.stageName,
          actionName: schema.pipelineEvent.actionName,
          environment: schema.pipelineEvent.environment,
          toolchainRelease: schema.pipelineEvent.toolchainRelease,
          // The compute fan-out multiplies this by the compute size; without it
          // every terminal action reads as unmeasured (credits: null).
          durationMs: schema.pipelineEvent.durationMs,
          // For the per-deploy rollup below: everything `dora_deployments` needs,
          // taken from the rows that ACTUALLY landed so a re-delivery cannot
          // produce a second deploy.
          executionId: schema.pipelineEvent.executionId,
          commitSha: schema.pipelineEvent.commitSha,
          commitTimestamp: schema.pipelineEvent.commitTimestamp,
          commitCount: schema.pipelineEvent.commitCount,
          completedAt: schema.pipelineEvent.completedAt,
          startedAt: schema.pipelineEvent.startedAt,
          createdAt: schema.pipelineEvent.createdAt,
          detail: schema.pipelineEvent.detail,
          sourceEventId: schema.pipelineEvent.sourceEventId,
        })
      : [];

    // Log inside the tx scope while the org set is in hand. WARN, not error:
    // a misrouted producer is the common cause, but the same line is the only
    // signal of an injection attempt, so it names the orgs it refused.
    if (foreignLocal > 0) {
      logger.warn('Dropped ingest events for orgs the caller may not write for', {
        dropped: foreignLocal,
        foreignOrgIds: [...foreignOrgIds],
        allowedOrgIds: [...allowed],
      });
    }

    if (invalidTimeLocal > 0) {
      logger.warn('Dropped ingest events with impossible timestamps', {
        dropped: invalidTimeLocal,
        reasons: [...invalidTimeReasons],
      });
    }

    // The platform default, for the alert's baseline gauge — read only when a
    // toolchain run landed, so ordinary batches pay nothing.
    const defaultRelease = landed.some((r) => r.toolchainRelease)
      ? await readPlatformDefaultRelease(tx)
      : null;

    return {
      platformDefaultRelease: defaultRelease,
      inserted: landed.length,
      skipped: skippedLocal,
      unregisteredPipelineIds: unregisteredLocal,
      affectedOrgs: [...new Set(landed.map(r => r.orgId))],
      droppedForeignOrg: foreignLocal,
      droppedInvalidTime: invalidTimeLocal,
      foreignPipelineIds: [...foreignPipelineIdsLocal],
      insertedRows: landed,
    };
  });

  if (onMetric) emitIngestMetrics(insertedRows, onMetric, platformDefaultRelease);

  // Per-deploy rollup. AFTER the events commit and outside their transaction: the
  // events are the durable record and `dora_deployments` is derived from them, so
  // a rollup failure must not roll back an ingest that succeeded. Rebuildable
  // either way. `upsertDeployments` never throws for that reason.
  await upsertDeployments(insertedRows);

  // Surface the silent skip: an unregistered pipeline id usually means the
  // pipeline hasn't called POST /pipelines/registry yet (or its
  // pb.pipeline-id tag is missing/unreadable by the Lambda). Logging it
  // makes a broken join visible instead of looking like "no activity".
  if (unregisteredPipelineIds.length > 0) {
    logger.warn('Pipeline events skipped: pipeline id not found in registry', {
      count: unregisteredPipelineIds.length,
      sample: unregisteredPipelineIds.slice(0, 3),
    });
  }

  // Post-commit cache invalidation. Fire-and-forget with logging — TTL is
  // short enough that a missed invalidation self-heals.
  if (affectedOrgs.length > 0) {
    void Promise.all(affectedOrgs.map((org) =>
      invalidateOrgReports(org).catch((err) => {
        logger.warn('Reporting cache invalidation failed', { orgId: org, error: errorMessage(err) });
      }),
    ));
  }

  return {
    inserted,
    skipped,
    unregisteredPipelineIds,
    affectedOrgs,
    droppedForeignOrg,
    droppedInvalidTime,
    foreignPipelineIds,
    insertedExecutionIds: [...new Set(insertedRows.map((r) => r.executionId).filter((id): id is string => !!id))],
    insertedPipelineIds: [...new Set(insertedRows.map((r) => r.pipelineId).filter((id): id is string => !!id))],
  };
}
