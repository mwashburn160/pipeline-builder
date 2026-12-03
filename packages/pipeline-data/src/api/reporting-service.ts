// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger, errorMessage, isManagedToolchainPlugin, isoOrNull, scrubAwsIdentifiersFromString } from '@pipeline-builder/api-core';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { drizzleRows } from './crud-service.js';
import { schema } from '../database/drizzle-schema.js';
import { resultRows } from '../database/pg-result.js';
import { withTenantTx, runWithTenantContext } from '../database/tenancy.js';

// Extracted for size — see ./reporting/. Everything public is re-exported below
// so `@pipeline-builder/pipeline-data`'s surface is unchanged by the split.
import {
  getAdoption,
  getFailureAnalysis,
  getOutdatedPlugins,
  getPipelineBreakdown,
  getPipelineConfigChanges,
  getPipelineStreaks,
  getPluginVulnerabilities,
  getPromotionView,
  getResourceConsumption,
  getStagePerformance,
  getUntrackedPipelines,
  getVulnerablePipelines,
  type AnalyticsScope,
} from './reporting/analytics-queries.js';
import { inventoryCache, invalidateOrgReports } from './reporting/caches.js';
import { DORA_INCIDENT_WINDOW_HOURS, resolveIncidentWindowHours } from './reporting/dora-scoring.js';
import {
  getDoraMetrics as doraMetrics,
  getDoraTrend as doraTrend,
  getBuildHealth as buildHealth,
} from './reporting/dora.js';
// Aliased: the module functions and the delegating methods below share names.
import { getFlakyStages as flakyStages, getFlakyStageTrend as flakyStageTrend } from './reporting/flaky-stages.js';
import { ingestEvents as ingest } from './reporting/ingest.js';
import { getLastDeployedCommit as lastDeployedCommit } from './reporting/last-deploy.js';
import type { LastDeployedCommit } from './reporting/last-deploy.js';
import { evaluateNeedsAttention, thresholdsFrom, type AttentionRuleId } from './reporting/needs-attention.js';
import {
  getPluginRuntime as pluginRuntime,
  getPluginRuntimeAggregate as pluginRuntimeAggregate,
  hasVerifiedPluginUse as verifiedPluginUse,
} from './reporting/plugin-runtime.js';
import { report } from './reporting/query-scope.js';
import { purgeExpiredReportingData as purgeReportingRetention } from './reporting/retention-sweep.js';
import { REPORTING_EVENT_RETENTION_DAYS, REPORTING_DORA_RETENTION_DAYS } from './reporting/retention.js';
import { assertReportInterval, bucketKey, nonOutcomeStatusList, notOvertaken, periodBucket, scrubOptional, optionalStartedAtRange, startedAtWindow, terminalStatusList } from './reporting/sql-helpers.js';
import type {
  ExecutionCount, TimeSeriesEntry, DurationStats, PipelineExecution, StageFailure, StageBottleneck,
  ActionFailure, ErrorEntry, ErrorCategoryEntry, FlakyStage, FlakyStageTrendPoint, PluginSummary, TypeComputeDistribution, VersionCount,
  BuildTimeSeriesEntry, BuildDuration, BuildFailure,
  PluginRuntimeAggregate, PluginRuntimeFilter, PluginRuntimeStats,
  ReportingRetentionOptions, ReportingRetentionCounts,
  DoraOptions, ReportingSettings, ReportingSettingsPatch, IncidentListItem, IncidentTestResult,
  DoraMetrics, DoraTrendPoint, BuildHealth, IncidentInput, IncidentWrite, DeploymentOutcomeWrite,
  IngestCaller, IngestEvent, IngestMetric, IngestResult, IngestHealthStatus,
  BucketOptions,
} from './reporting/types.js';

// The reporting types that are part of the package API. Enumerated rather than
// `export *` because the reporting modules also export internals (orgScope,
// runReport, the caches, the DORA row shapes) that must stay private.
export type { LastDeployedCommit } from './reporting/last-deploy.js';
export type {
  BucketOptions,
  BuildHealth, BuildHealthStage, DoraEnvMetrics, DoraLevel, DoraMetrics, DoraOptions, DoraTrendPoint,
  DeploymentOutcomeWrite, IncidentInput, IncidentListItem, IncidentState, IncidentWrite, ReportingSettings, IncidentTestResult,
  IngestCaller, IngestEvent, IngestHealthStatus, IngestMetric, IngestResult,
  PluginRuntimeAggregate, PluginRuntimeFilter, PluginRuntimeStats,
  ReportingRetentionCounts, ReportingRetentionOptions, ReportingRetentionSettings,
  ReportingSettingsPatch,
  ErrorCategoryEntry, FlakyStage, FlakyStageTrendPoint,
} from './reporting/types.js';


const logger = createLogger('reporting-service');

/**
 * The error-categorization SQL, shared by the org-scoped report and the
 * cross-org operator read so the two cannot drift. `orgClause` is the whole
 * tenancy condition (`p.org_id = …` / `IN (…)`, or `TRUE` for every org).
 */
function errorsQuery(orgClause: SQL, from: string, to: string, limit: number): SQL {
  return sql`
        SELECT
          ${errorPatternExpr} AS error_pattern,
          COUNT(*)::int AS occurrences,
          COUNT(DISTINCT e.pipeline_id)::int AS affected_pipelines,
          MAX(e.started_at)::text AS last_seen
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE ${failedWithErrorText(orgClause, from, to)}
        GROUP BY error_pattern ORDER BY occurrences DESC
        LIMIT ${limit}
      `;
}

/** The truncated error text both error reports group on. Assumes alias `e`. */
const errorPatternExpr = sql`SUBSTRING(e.error_message FROM 1 FOR 200)`;

/**
 * WHICH rows the error reports count — one definition, so the per-pattern and the
 * per-category views always add up to the same total: a FAILED event that carried
 * error text, inside the window, under `orgClause`.
 */
function failedWithErrorText(orgClause: SQL, from: string, to: string): SQL {
  return sql`${orgClause} AND e.status = 'FAILED' AND e.error_message IS NOT NULL
          AND ${startedAtWindow(from, to)}`;
}

/** How many of a category's most frequent error texts the category row carries. */
const PATTERNS_PER_CATEGORY = 3;

/**
 * The org-facing error report: the same failures as {@link errorsQuery}, grouped
 * by the category the ingest-time classifier gave them (`failure_category`;
 * `other` when it matched nothing), each with
 * its top few error texts. Tenant-only — there is deliberately no cross-org
 * variant of this query.
 */
function errorCategoriesQuery(orgClause: SQL, from: string, to: string, limit: number): SQL {
  return sql`
        WITH f AS (
          SELECT COALESCE(e.failure_category, 'other') AS category,
                 ${errorPatternExpr} AS error_pattern,
                 e.pipeline_id AS pipeline_id,
                 e.started_at AS started_at
          FROM ${schema.pipelineEvent} e
          JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
          WHERE ${failedWithErrorText(orgClause, from, to)}
        ),
        cats AS (
          SELECT category, COUNT(*)::int AS occurrences,
                 COUNT(DISTINCT pipeline_id)::int AS affected_pipelines,
                 MAX(started_at)::text AS last_seen
          FROM f GROUP BY category
        ),
        pats AS (
          SELECT category, error_pattern, COUNT(*)::int AS occurrences,
                 ROW_NUMBER() OVER (PARTITION BY category ORDER BY COUNT(*) DESC, error_pattern) AS rn
          FROM f GROUP BY category, error_pattern
        )
        SELECT c.category, c.occurrences, c.affected_pipelines, c.last_seen,
               COALESCE(
                 json_agg(json_build_object('error_pattern', pa.error_pattern, 'occurrences', pa.occurrences) ORDER BY pa.rn)
                   FILTER (WHERE pa.rn IS NOT NULL),
                 '[]'::json) AS patterns
        FROM cats c
        LEFT JOIN pats pa ON pa.category = c.category AND pa.rn <= ${PATTERNS_PER_CATEGORY}
        GROUP BY c.category, c.occurrences, c.affected_pipelines, c.last_seen
        ORDER BY c.occurrences DESC, c.category
        LIMIT ${limit}
      `;
}

/** The plugin build-failure SQL, shared like {@link errorsQuery}. */
function buildFailuresQuery(orgClause: SQL, from: string, to: string, limit: number): SQL {
  return sql`
        SELECT
          e.detail->>'pluginName' AS plugin_name,
          e.error_message,
          COUNT(*)::int AS occurrences,
          MAX(e.started_at)::text AS last_seen
        FROM ${schema.pipelineEvent} e
        WHERE ${orgClause} AND e.event_source = 'plugin-build' AND e.status = 'failed'
          AND ${startedAtWindow(from, to)}
        -- Group by the EXPRESSION, never the bare alias: pipeline_events also has a
        -- plugin_name COLUMN (runtime telemetry), and Postgres resolves an unqualified
        -- GROUP BY name to the input column before the output alias.
        GROUP BY e.detail->>'pluginName', e.error_message
        ORDER BY occurrences DESC
        LIMIT ${limit}
      `;
}

export class ReportingService {

  /** Invalidate all cached reports for an org (call after event ingest). */
  async invalidateOrg(orgId: string): Promise<void> {
    await invalidateOrgReports(orgId);
  }

  /**
   * Resolve incoming events against the pipeline registry, batch-insert the
   * matched ones, and invalidate reporting caches for affected orgs.
   * See ./reporting/ingest.ts — the caller must already hold a sysadmin
   * tenant scope, because a batch spans whatever orgs the registry resolves to.
   */
  async ingestEvents(events: IngestEvent[], onMetric?: (m: IngestMetric) => void, caller?: IngestCaller): Promise<IngestResult> {
    return ingest(events, onMetric, caller);
  }

  /**
   * The commit sha of this pipeline's last successful deploy — to `environment`
   * when given, to anywhere otherwise. The exclusive lower bound for "commits
   * since the last deploy". Tenancy is enforced from `caller` exactly as
   * {@link ingestEvents} does it.
   */
  async getLastDeployedCommit(pipelineId: string, environment?: string, caller?: IngestCaller): Promise<LastDeployedCommit> {
    return lastDeployedCommit(pipelineId, environment, caller);
  }

  // ── Category 1: Pipeline Execution & Performance ──


  /** Execution count per pipeline with status breakdown. */
  async getExecutionCount(orgId: string, orgIds?: string[], range?: { from?: string; to?: string }): Promise<ExecutionCount[]> {
    // Optional [from,to] window on the execution's started_at, mirroring the
    // sibling timeseries reports so the dashboard date-range picker narrows the
    // count too (an empty range = all-time, preserving the prior behavior). The
    // range rides the JOIN so pipelines with no in-window events still list
    // (LEFT semantics preserved via the inner-join filter — a pipeline with zero
    // matching events drops from the count, same as before for its window).
    const rangeClause = optionalStartedAtRange(range);
    return report<ExecutionCount>(`exec-count:${range?.from ?? ''}:${range?.to ?? ''}`, orgId, orgIds, (pred) => sql`
        SELECT
          p.id, p.project, p.organization, p.pipeline_name,
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE e.status = 'SUCCEEDED')::int AS succeeded,
          COUNT(*) FILTER (WHERE e.status = 'FAILED')::int AS failed,
          COUNT(*) FILTER (WHERE e.status = 'CANCELED')::int AS canceled,
          MIN(e.started_at)::text AS first_execution,
          MAX(e.started_at)::text AS last_execution
        FROM ${schema.pipeline} p
        -- One row per execution OUTCOME: its terminal PIPELINE event, minus any a
        -- retry overtook (see notOvertaken). Counting every non-STARTED row made a
        -- retried run count twice (FAILED + SUCCEEDED) and counted RESUMED/STOPPING
        -- rows as runs of their own.
        JOIN ${schema.pipelineEvent} e ON e.pipeline_id = p.id
          AND e.event_type = 'PIPELINE' AND e.status IN (${terminalStatusList})
          AND ${notOvertaken}
          ${rangeClause}
        WHERE p.org_id ${pred} AND p.is_active = true
        GROUP BY p.id
        ORDER BY total DESC
      `);
  }

  /**
   * Per-pipeline execution history — DISTINCT executions for one pipeline,
   * newest first. Groups all events by `execution_id` in a single scan and
   * rolls each execution up to one row:
   *   - status: derived from the PIPELINE-type events a retry did not overtake
   *     (see `notOvertaken`), so a run whose failed stage was retried and passed
   *     is `succeeded`. Among those, FAILED wins, then SUCCEEDED, then CANCELED;
   *     an execution with no terminal PIPELINE event, or RESUMED after its last
   *     one, is still `in-progress`.
   *   - retried: a stage of the execution was retried.
   *   - startedAt/endedAt/durationMs: from the PIPELINE lifecycle events.
   *   - failingStage/failingAction: the first FAILED STAGE/ACTION event that a
   *     retry did not overtake (cheap — same scan, no extra query).
   *
   * ORG-SCOPING: identical to the sibling execution reports — joins the pipeline
   * registry table (`pipeline`) and gates on `p.org_id ${pred}`, where `pred` is
   * the single-org `= $org` or (with a rollup) an `IN (...)` over the org→team
   * subtree. A pipelineId belonging to another org yields zero rows.
   */
  async listPipelineExecutions(
    orgId: string,
    pipelineId: string,
    orgIds?: string[],
    range?: { from?: string; to?: string },
    limit: number = 50,
  ): Promise<PipelineExecution[]> {
    const rangeClause = optionalStartedAtRange(range);
    return report<PipelineExecution>(`pipeline-executions:${pipelineId}:${range?.from ?? ''}:${range?.to ?? ''}:${limit}`, orgId, orgIds, (pred) => sql`
        SELECT
          e.execution_id,
          CASE
            -- An execution resumed after its last outcome has no outcome that
            -- stands (notOvertaken), so it falls through to in-progress.
            WHEN bool_or(e.event_type = 'PIPELINE' AND e.status = 'FAILED' AND ${notOvertaken}) THEN 'failed'
            WHEN bool_or(e.event_type = 'PIPELINE' AND e.status = 'SUCCEEDED' AND ${notOvertaken}) THEN 'succeeded'
            WHEN bool_or(e.event_type = 'PIPELINE' AND e.status = 'CANCELED' AND ${notOvertaken}) THEN 'canceled'
            ELSE 'in-progress'
          END AS status,
          -- A stage was retried: AWS said RESUMED, or a later terminal event
          -- overtook an earlier one (the RESUMED row itself may be missing — the
          -- ingest refused it before RESUMED was accepted).
          (bool_or(e.status = 'RESUMED')
            OR bool_or(e.event_type = 'PIPELINE' AND e.status IN (${terminalStatusList}) AND NOT ${notOvertaken})) AS retried,
          MIN(e.started_at) FILTER (WHERE e.event_type = 'PIPELINE')::text AS started_at,
          MAX(e.completed_at) FILTER (WHERE e.event_type = 'PIPELINE')::text AS ended_at,
          -- The final outcome's duration: start of the execution → its last terminal
          -- event. An overtaken FAILED measured only up to the failure.
          MAX(e.duration_ms) FILTER (WHERE e.event_type = 'PIPELINE' AND ${notOvertaken})::int AS duration_ms,
          -- Only failures nothing overtook: a stage that failed and then passed on
          -- retry did not fail the execution.
          (ARRAY_AGG(e.stage_name) FILTER (WHERE e.event_type = 'STAGE' AND e.status = 'FAILED' AND ${notOvertaken}))[1] AS failing_stage,
          (ARRAY_AGG(e.action_name) FILTER (WHERE e.event_type = 'ACTION' AND e.status = 'FAILED' AND ${notOvertaken}))[1] AS failing_action,
          (ARRAY_AGG(e.detail->'failure') FILTER (WHERE e.detail ? 'failure' AND ${notOvertaken}))[1] AS failure
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.pipeline_id = ${pipelineId} AND e.execution_id IS NOT NULL
          ${rangeClause}
        GROUP BY e.execution_id
        ORDER BY MAX(e.created_at) DESC
        LIMIT ${limit}
      `);
  }

  /** Success rate over time for an org. */
  async getSuccessRate(
    orgId: string, interval: string, from: string, to: string, orgIds?: string[],
    bucket: BucketOptions = {},
  ): Promise<TimeSeriesEntry[]> {
    assertReportInterval(interval);
    const { tz = 'UTC', weekStart = 'monday' } = bucket;
    // The bucketing settings are part of the cache KEY: without them a Chicago
    // request and a UTC request share an entry and one of them gets the other's weeks.
    return report<TimeSeriesEntry>(`success-rate:${interval}:${from}:${to}:${bucketKey(tz, weekStart)}`, orgId, orgIds, (pred) => sql`
        SELECT
          ${periodBucket(interval, sql`e.started_at`, tz, weekStart)}::text AS period,
          COUNT(*) FILTER (WHERE e.status = 'SUCCEEDED')::int AS succeeded,
          COUNT(*) FILTER (WHERE e.status = 'FAILED')::int AS failed,
          COUNT(*) FILTER (WHERE e.status = 'CANCELED')::int AS canceled,
          ROUND(COUNT(*) FILTER (WHERE e.status = 'SUCCEEDED')::numeric
            / NULLIF(COUNT(*), 0) * 100, 1)::float AS success_pct
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.event_type = 'PIPELINE'
          AND e.status IN ('SUCCEEDED', 'FAILED', 'CANCELED')
          AND ${notOvertaken}
          AND ${startedAtWindow(from, to)}
        GROUP BY period ORDER BY period
      `);
  }

  /** Average duration per pipeline. */
  async getAverageDuration(orgId: string, from: string, to: string, orgIds?: string[]): Promise<DurationStats[]> {
    return report<DurationStats>(`avg-duration:${from}:${to}`, orgId, orgIds, (pred) => sql`
        SELECT
          p.id, p.project, p.pipeline_name,
          AVG(e.duration_ms)::int AS avg_ms,
          MIN(e.duration_ms)::int AS min_ms,
          MAX(e.duration_ms)::int AS max_ms,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY e.duration_ms)::int AS p95_ms,
          COUNT(*)::int AS executions
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.event_type = 'PIPELINE' AND e.duration_ms IS NOT NULL
          -- A finished run only: a lifecycle row (STARTED, IN_PROGRESS…) that
          -- happens to carry a duration is not a run and must not move the average.
          AND e.status IN (${terminalStatusList})
          AND ${notOvertaken}
          AND ${startedAtWindow(from, to)}
        GROUP BY p.id ORDER BY avg_ms DESC
      `);
  }

  /** Stage failure heatmap — which stages fail most. */
  async getStageFailures(orgId: string, from: string, to: string, orgIds?: string[]): Promise<StageFailure[]> {
    // Keyed per PIPELINE: two pipelines that both name a stage "Build" are two
    // rows. Grouping on the name alone merged them, so one pipeline's broken
    // build read as a shared one and the row could not say where to look. The
    // cache key is versioned with the row shape.
    return report<StageFailure>(`stage-failures-v2:${from}:${to}`, orgId, orgIds, (pred) => sql`
        SELECT
          p.id::text AS pipeline_id,
          p.pipeline_name,
          e.stage_name,
          COUNT(*) FILTER (WHERE e.status = 'FAILED')::int AS failures,
          COUNT(*)::int AS total,
          ROUND(COUNT(*) FILTER (WHERE e.status = 'FAILED')::numeric
            / NULLIF(COUNT(*), 0) * 100, 1)::float AS failure_pct
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.event_type = 'STAGE' AND e.stage_name IS NOT NULL
          -- OUTCOMES only, counted the way the daily rollup counts them
          -- (nonOutcomeStatusList): a STARTED / IN_PROGRESS / STOPPING row is a
          -- lifecycle step of an attempt that has its own terminal row, so
          -- counting it as an attempt understated the failure rate (one failed
          -- run read as 1 of 3). A RESUMED row re-opens a stage that already has
          -- a row, so it is not an attempt either. A retried stage's earlier
          -- FAILED stays: the stage did fail, which is what this heatmap shows —
          -- that, and only that, is where it differs from the rollup, which
          -- counts a run's final outcome (notOvertaken).
          AND e.status NOT IN (${nonOutcomeStatusList})
          AND ${startedAtWindow(from, to)}
        GROUP BY p.id, p.pipeline_name, e.stage_name
        ORDER BY failures DESC, failure_pct DESC, p.pipeline_name, e.stage_name
      `);
  }

  /**
   * Distinct deploy `environment` values observed in the window — powers the
   * DORA environment-scope datalist. Org-scoped + rollup-aware like the sibling
   * reports; only non-null environments (i.e. deploy-attributed executions).
   */
  async getReportEnvironments(orgId: string, from: string, to: string, orgIds?: string[]): Promise<string[]> {
    const rows = await report<{ environment: string }>(`report-envs:${from}:${to}`, orgId, orgIds, (pred) => sql`
        SELECT DISTINCT e.environment AS environment
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.environment IS NOT NULL
          AND ${startedAtWindow(from, to)}
        ORDER BY environment
      `);
    return rows.map((row) => row.environment);
  }

  /** Stage bottlenecks — slowest stages per pipeline. */
  async getStageBottlenecks(orgId: string, from: string, to: string, orgIds?: string[]): Promise<StageBottleneck[]> {
    return report<StageBottleneck>(`stage-bottlenecks:${from}:${to}`, orgId, orgIds, (pred) => sql`
        SELECT
          p.id, p.pipeline_name, e.stage_name,
          AVG(e.duration_ms)::int AS avg_ms,
          MAX(e.duration_ms)::int AS max_ms
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.event_type = 'STAGE' AND e.duration_ms IS NOT NULL
          -- Finished stage attempts only (see getAverageDuration).
          AND e.status IN (${terminalStatusList})
          AND ${startedAtWindow(from, to)}
        GROUP BY p.id, e.stage_name ORDER BY avg_ms DESC
      `);
  }

  /** Action failure rate — which plugin steps fail most. */
  async getActionFailures(orgId: string, from: string, to: string, orgIds?: string[]): Promise<ActionFailure[]> {
    // Per (pipeline, stage, action), like getStageFailures — see there.
    return report<ActionFailure>(`action-failures-v2:${from}:${to}`, orgId, orgIds, (pred) => sql`
        SELECT
          p.id::text AS pipeline_id,
          p.pipeline_name,
          e.stage_name,
          e.action_name,
          COUNT(*) FILTER (WHERE e.status = 'FAILED')::int AS failures,
          COUNT(*)::int AS total,
          ROUND(COUNT(*) FILTER (WHERE e.status = 'FAILED')::numeric
            / NULLIF(COUNT(*), 0) * 100, 1)::float AS failure_pct
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id ${pred} AND e.event_type = 'ACTION' AND e.action_name IS NOT NULL
          -- Outcomes only, exactly as getStageFailures counts them: without this
          -- every STARTED / IN_PROGRESS row was an "attempt" too.
          AND e.status NOT IN (${nonOutcomeStatusList})
          AND ${startedAtWindow(from, to)}
        GROUP BY p.id, p.pipeline_name, e.stage_name, e.action_name
        ORDER BY failures DESC, failure_pct DESC, p.pipeline_name, e.stage_name, e.action_name
      `);
  }

  /**
   * Error categorization — group failure messages. Execution report, so
   * rollup-aware exactly like the sibling execution reports: with `orgIds`
   * (the org→team subtree) the org gate becomes an `IN (...)` and the read runs
   * fresh under sysadmin via `runReport`; single-org reads keep the per-org cache.
   */
  async getErrors(orgId: string, from: string, to: string, limit: number = 20, orgIds?: string[]): Promise<ErrorEntry[]> {
    return report<ErrorEntry>(`errors:${from}:${to}:${limit}`, orgId, orgIds, (pred) =>
      errorsQuery(sql`p.org_id ${pred}`, from, to, limit));
  }

  /**
   * The org's failures grouped by failure CATEGORY (the ingest-time classifier's
   * `failure_category`), each with its most frequent error texts — the
   * tenant-facing error report. Counts exactly the rows {@link getErrors} counts
   * (one category per failure), org-scoped and rollup-aware like the sibling
   * execution reports. There is no cross-org variant: the operator's view is
   * {@link getPlatformErrors}.
   */
  async getErrorCategories(orgId: string, from: string, to: string, limit: number = 20, orgIds?: string[]): Promise<ErrorCategoryEntry[]> {
    return report<ErrorCategoryEntry>(`error-categories:${from}:${to}:${limit}`, orgId, orgIds, (pred) =>
      errorCategoriesQuery(sql`p.org_id ${pred}`, from, to, limit));
  }

  /**
   * Stages that FAILED and then PASSED on retry inside the same execution, per
   * (pipeline, stage), with the flake rate. See ./reporting/flaky-stages.ts.
   */
  getFlakyStages(orgId: string, from: string, to: string, orgIds?: string[], limit: number = 50): Promise<FlakyStage[]> {
    return flakyStages(orgId, from, to, orgIds, limit);
  }

  /** {@link getFlakyStages} bucketed over time (all flaky stages of the scope, or one). */
  getFlakyStageTrend(
    orgId: string, interval: string, from: string, to: string, orgIds?: string[],
    opts: BucketOptions & { pipelineId?: string; stageName?: string } = {},
  ): Promise<FlakyStageTrendPoint[]> {
    return flakyStageTrend(orgId, interval, from, to, orgIds, opts);
  }

  /**
   * {@link getErrors} across EVERY org — the platform operator's view.
   *
   * No org predicate at all, so it runs under sysadmin context (RLS off) and
   * never through the per-org cache: no single org's ingest could invalidate an
   * entry that aggregates all of them. The route gate (system-org-only
   * permission) is the tenancy boundary; this method must never be reached from
   * a tenant-facing path.
   */
  async getPlatformErrors(from: string, to: string, limit: number = 20): Promise<ErrorEntry[]> {
    return runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx((tx) =>
      tx.execute(errorsQuery(sql`TRUE`, from, to, limit))).then((r) => resultRows<ErrorEntry>(r)));
  }

  /**
   * The four DORA measures plus their per-environment breakdown.
   * Implementation in ./reporting/dora.ts — see that file's header for why.
   */
  getDoraMetrics(
    orgId: string, from: string, to: string, orgIds?: string[], opts: DoraOptions = {},
  ): Promise<DoraMetrics> {
    return doraMetrics(orgId, from, to, orgIds, opts);
  }

  /** DORA measures bucketed over time. */
  getDoraTrend(
    orgId: string, interval: string, from: string, to: string, orgIds?: string[], opts: DoraOptions = {},
  ): Promise<DoraTrendPoint[]> {
    return doraTrend(orgId, interval, from, to, orgIds, opts);
  }

  /** Per-pipeline build health (stage pass rates over a window). */
  getBuildHealth(
    orgId: string, pipelineId: string, from: string, to: string, orgIds?: string[],
  ): Promise<BuildHealth> {
    return buildHealth(orgId, pipelineId, from, to, orgIds);
  }

  async getPluginSummary(orgId: string): Promise<PluginSummary> {
    return inventoryCache.getOrSet(`${orgId}:plugin-summary`, async () => {
      const rows = await withTenantTx((tx) => tx.execute(sql`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE ${schema.plugin.isActive})::int AS active,
          COUNT(*) FILTER (WHERE NOT ${schema.plugin.isActive})::int AS inactive,
          COUNT(*) FILTER (WHERE ${schema.plugin.visibility} = 'public')::int AS public,
          COUNT(*) FILTER (WHERE ${schema.plugin.visibility} = 'org')::int AS org,
          COUNT(*) FILTER (WHERE ${schema.plugin.visibility} = 'private')::int AS private,
          COUNT(DISTINCT ${schema.plugin.name})::int AS unique_names
        FROM ${schema.plugin}
        WHERE ${schema.plugin.orgId} = ${orgId}
      `));
      return (drizzleRows<PluginSummary>(rows.rows)[0] || { total: 0, active: 0, inactive: 0, public: 0, org: 0, private: 0, unique_names: 0 });
    });
  }

  /** Type & compute distribution.
   *  INTENTIONALLY SINGLE-ORG (no rollup): plugin inventory is per-org (see
   *  getPluginSummary). Single `= $org` scope. */
  async getPluginDistribution(orgId: string): Promise<TypeComputeDistribution[]> {
    return inventoryCache.getOrSet(`${orgId}:plugin-distribution`, () =>
      withTenantTx((tx) => tx.execute(sql`
        SELECT
          ${schema.plugin.pluginType} AS plugin_type,
          ${schema.plugin.computeType} AS compute_type,
          COUNT(*)::int AS count
        FROM ${schema.plugin}
        WHERE ${schema.plugin.orgId} = ${orgId} AND ${schema.plugin.isActive} = true
        GROUP BY ${schema.plugin.pluginType}, ${schema.plugin.computeType}
        ORDER BY count DESC
      `).then(r => drizzleRows<TypeComputeDistribution>(r.rows))),
    );
  }

  /** Version counts per plugin name.
   *  INTENTIONALLY SINGLE-ORG (no rollup): plugin inventory is per-org (see
   *  getPluginSummary). Single `= $org` scope. */
  async getPluginVersions(orgId: string): Promise<VersionCount[]> {
    return inventoryCache.getOrSet(`${orgId}:plugin-versions`, () =>
      withTenantTx((tx) => tx.execute(sql`
        SELECT
          ${schema.plugin.name},
          COUNT(*)::int AS version_count,
          -- Highest version by NUMERIC semver core (not lexical: '10.0.0' > '9.0.0').
          -- Strip any -prerelease/+build suffix before the int[] cast so it can't
          -- error on valid semver; keep the original string for display.
          -- GUARD: a non-numeric-dotted version ('latest', '', 'v1') would make the
          -- ::int[] cast throw and blow up the WHOLE org summary. Only cast rows
          -- whose stripped core matches a numeric-dotted shape; sort everything
          -- else to the bottom via a sentinel ARRAY[-1] so the row still counts.
          (array_agg(${schema.plugin.version}
             ORDER BY CASE
               WHEN regexp_replace(${schema.plugin.version}, '[-+].*$', '') ~ '^[0-9]+([.][0-9]+)*$'
                 THEN string_to_array(regexp_replace(${schema.plugin.version}, '[-+].*$', ''), '.')::int[]
               ELSE ARRAY[-1]
             END DESC
          ))[1] AS latest_version,
          bool_or(${schema.plugin.isDefault}) AS has_default
        FROM ${schema.plugin}
        WHERE ${schema.plugin.orgId} = ${orgId} AND ${schema.plugin.isActive} = true
        GROUP BY ${schema.plugin.name}
        ORDER BY version_count DESC
      `).then(r => drizzleRows<Omit<VersionCount, 'managed'>>(r.rows).map((row) => ({
        ...row,
        // The managed toolchain halves (pipeline-bootstrap, cdk-synth) never carry
        // a default by design — they resolve through toolchain_release — so the
        // report must not flag them as "without a default version".
        managed: isManagedToolchainPlugin(row.name),
      })))),
    );
  }

  /**
   * Build success rate over time.
   *
   * STATUS CASING NOTE: This query filters by `event_source = 'plugin-build'`
   * and uses lowercase status values (`'completed'`, `'failed'`), while
   * `getSuccessRate` filters by `event_type = 'PIPELINE'` with
   * uppercase AWS-style statuses (`'SUCCEEDED'`, `'FAILED'`, `'CANCELED'`).
   * The casing drift is intentional and tracks the producer:
   *   - `plugin-build` events come from our own build pipeline (lowercase)
   *   - `PIPELINE` events come from AWS CodePipeline (uppercase)
   * The reporting ingest enforces each source's status enum, so a drifted
   * status is refused at ingest rather than silently producing zero rows here.
   */
  async getBuildSuccessRate(
    orgId: string, interval: string, from: string, to: string, orgIds?: string[],
    bucket: BucketOptions = {},
  ): Promise<BuildTimeSeriesEntry[]> {
    assertReportInterval(interval);
    const { tz = 'UTC', weekStart = 'monday' } = bucket;
    // Build activity report — rollup-aware like the execution reports. These
    // rows are gated on the pipeline_event `org_id` directly (no pipeline join),
    // so `pred` applies to `e.org_id`.
    return report<BuildTimeSeriesEntry>(`build-success:${interval}:${from}:${to}:${bucketKey(tz, weekStart)}`, orgId, orgIds, (pred) => sql`
        SELECT
          ${periodBucket(interval, sql`e.started_at`, tz, weekStart)}::text AS period,
          COUNT(*) FILTER (WHERE e.status = 'completed')::int AS succeeded,
          COUNT(*) FILTER (WHERE e.status = 'failed')::int AS failed,
          ROUND(COUNT(*) FILTER (WHERE e.status = 'completed')::numeric
            / NULLIF(COUNT(*), 0) * 100, 1)::float AS success_pct
        FROM ${schema.pipelineEvent} e
        WHERE e.org_id ${pred} AND e.event_source = 'plugin-build'
          AND e.status IN ('completed', 'failed')
          AND ${startedAtWindow(from, to)}
        GROUP BY period ORDER BY period
      `);
  }

  /** Build duration per plugin. Build activity report — rollup-aware. */
  async getBuildDuration(orgId: string, from: string, to: string, orgIds?: string[]): Promise<BuildDuration[]> {
    return report<BuildDuration>(`build-duration:${from}:${to}`, orgId, orgIds, (pred) => sql`
        SELECT
          e.detail->>'pluginName' AS plugin_name,
          AVG(e.duration_ms)::int AS avg_ms,
          MAX(e.duration_ms)::int AS max_ms,
          COUNT(*)::int AS builds
        FROM ${schema.pipelineEvent} e
        WHERE e.org_id ${pred} AND e.event_source = 'plugin-build' AND e.duration_ms IS NOT NULL
          -- Finished builds only: a 'started' row is a build still running.
          AND e.status <> 'started'
          AND ${startedAtWindow(from, to)}
        -- The expression, not the alias plugin_name (also a column; see buildFailuresQuery).
        GROUP BY e.detail->>'pluginName' ORDER BY avg_ms DESC
      `);
  }

  /** Build failures — top error messages. Build activity report — rollup-aware. */
  async getBuildFailures(orgId: string, from: string, to: string, limit: number = 20, orgIds?: string[]): Promise<BuildFailure[]> {
    return report<BuildFailure>(`build-failures:${from}:${to}:${limit}`, orgId, orgIds, (pred) =>
      buildFailuresQuery(sql`e.org_id ${pred}`, from, to, limit));
  }

  /**
   * {@link getBuildFailures} across EVERY org — the platform operator's view.
   * Sysadmin context and uncached, for the reasons on {@link getPlatformErrors}.
   */
  async getPlatformBuildFailures(from: string, to: string, limit: number = 20): Promise<BuildFailure[]> {
    return runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx((tx) =>
      tx.execute(buildFailuresQuery(sql`TRUE`, from, to, limit))).then((r) => resultRows<BuildFailure>(r)));
  }

  // ── Plugin runtime telemetry — see ./reporting/plugin-runtime.ts ──

  /**
   * Plugin runtime: per plugin version runs, success rate and p50/p95
   * duration over `[from, to]`, from the manifest-attributed ACTION events.
   * Rollup-aware.
   */
  async getPluginRuntime(orgId: string, from: string, to: string, filter?: PluginRuntimeFilter, orgIds?: string[]): Promise<PluginRuntimeStats[]> {
    return pluginRuntime(orgId, from, to, filter, orgIds);
  }

  /** Cross-org 30-day runtime aggregate for a `(publisher, name)` listing (plugin_stats input). Service callers only. */
  async getPluginRuntimeAggregate(publisher: string, name: string): Promise<PluginRuntimeAggregate> {
    return pluginRuntimeAggregate(publisher, name);
  }

  /** Review "verified use": `orgId` ran `(publisher, name)` successfully within 90 days. Service callers only. */
  async hasVerifiedPluginUse(orgId: string, publisher: string, name: string): Promise<boolean> {
    return verifiedPluginUse(orgId, publisher, name);
  }

  // ── Category 3: DORA write paths (post-deploy outcomes + ingest health) ──

  /**
   * Whether `executionId` is a pipeline execution of `orgId`: an ingested event
   * for it, or a DORA deploy row (which outlives the swept events). Read on the
   * primary — an outcome is often marked moments after the deploy landed, and a
   * lagging replica would refuse a real execution. Explicitly org-filtered as
   * well as RLS-scoped, so the answer never depends on the GUC alone.
   */
  async hasExecution(orgId: string, executionId: string): Promise<boolean> {
    const result = await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx((tx) => tx.execute(sql`
        SELECT (
          EXISTS (SELECT 1 FROM pipeline_events WHERE org_id = ${orgId} AND execution_id = ${executionId})
          OR EXISTS (SELECT 1 FROM dora_deployments WHERE org_id = ${orgId} AND execution_id = ${executionId})
        ) AS found`)),
    );
    const [row] = resultRows<{ found: boolean }>(result);
    return row?.found === true;
  }

  /**
   * Record a manual post-deploy outcome marker: a user marks a
   * deployment `failed` (a production incident linked to the deploy) or
   * `restored` (recovered). Idempotent — keyed on (org_id, execution_id, outcome) so a
   * duplicate POST refreshes `at` rather than double-counting, while a
   * failed→restored pair stays two rows. Feeds the post-deploy CFR component and
   * the real MTTR. Runs under the caller's org context (RLS WITH CHECK).
   */
  async recordDeploymentOutcome(
    orgId: string,
    executionId: string,
    input: { outcome: 'failed' | 'restored'; at: string; environment?: string },
  ): Promise<DeploymentOutcomeWrite> {
    // The prior marker (if any) is read in the SAME tx as the upsert so the
    // caller's audit row can carry before/after: a re-POST that moves `at`
    // rewrites when the org's CFR/MTTR clock started, and "from what" is the
    // half a reviewer cannot reconstruct afterwards.
    const previous = await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx(async (tx) => {
        const [prior] = await tx
          .select({ at: schema.deploymentOutcome.at, environment: schema.deploymentOutcome.environment })
          .from(schema.deploymentOutcome)
          .where(and(
            eq(schema.deploymentOutcome.orgId, orgId),
            eq(schema.deploymentOutcome.executionId, executionId),
            eq(schema.deploymentOutcome.outcome, input.outcome),
          ))
          .limit(1);
        await tx.insert(schema.deploymentOutcome).values({
          executionId,
          orgId,
          environment: scrubOptional(input.environment),
          outcome: input.outcome,
          at: new Date(input.at),
        }).onConflictDoUpdate({
          target: [schema.deploymentOutcome.orgId, schema.deploymentOutcome.executionId, schema.deploymentOutcome.outcome],
          set: {
            at: new Date(input.at),
            environment: scrubOptional(input.environment) ?? null,
          },
        });
        return prior ? { at: isoOrNull(prior.at), environment: prior.environment ?? null } : null;
      }),
    );
    // Outcome changes the DORA aggregate — drop the org's cached reports.
    await this.invalidateOrg(orgId).catch((err) => {
      logger.warn('Reporting cache invalidation failed', { orgId, error: errorMessage(err) });
    });
    return { previous };
  }

  /**
   * Ingest a production incident from the org's incident tooling
   * (PagerDuty / Datadog / Alertmanager webhook). Idempotent — keyed on
   * (org_id, incident_id) so a later resolve re-post upserts `resolved_at`
   * (and refreshes the other mutable fields) instead of inserting a duplicate.
   * DORA correlates each incident to the most recent successful deploy to its
   * `environment`, producing an automated post-deploy failure + a real MTTR.
   * Runs under the caller's org context (RLS WITH CHECK); free-form fields are
   * AWS-id scrubbed at this persistence boundary like the other ingest paths.
   */
  async recordIncident(orgId: string, input: IncidentInput): Promise<IncidentWrite> {
    const incidentId = scrubAwsIdentifiersFromString(input.incidentId);
    const environment = scrubAwsIdentifiersFromString(input.environment);
    const severity = scrubAwsIdentifiersFromString(input.severity);
    const openedAt = new Date(input.openedAt);
    const resolvedAt = input.resolvedAt ? new Date(input.resolvedAt) : null;
    const { previous, stored } = await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx(async (tx) => {
        // Read the prior row in the same tx so the caller can tell a NEW or
        // CHANGED incident from a sender's repeat-interval re-post of the same
        // firing alert (which changes nothing and is not worth an audit row).
        const [prior] = await tx
          .select({
            environment: schema.incident.environment,
            openedAt: schema.incident.openedAt,
            resolvedAt: schema.incident.resolvedAt,
            severity: schema.incident.severity,
          })
          .from(schema.incident)
          .where(and(eq(schema.incident.orgId, orgId), eq(schema.incident.incidentId, incidentId)))
          .limit(1);
        const [row] = await tx.insert(schema.incident).values({
          incidentId,
          orgId,
          environment,
          openedAt,
          resolvedAt,
          severity,
        }).onConflictDoUpdate({
          target: [schema.incident.orgId, schema.incident.incidentId],
          // A redelivered FIRING post (no resolvedAt) must not wipe a recorded
          // resolve — senders re-post firing alerts on every repeat interval, and
          // delivery order isn't guaranteed. Keep the stored resolve unless the
          // post carries its own, or the incident was RE-OPENED (a different
          // openedAt means a new occurrence, whose resolve state is the post's).
          set: {
            environment,
            openedAt,
            resolvedAt: sql`CASE WHEN ${schema.incident.openedAt} = excluded.opened_at
              THEN COALESCE(excluded.resolved_at, ${schema.incident.resolvedAt})
              ELSE excluded.resolved_at END`,
            severity,
          },
        }).returning({ resolvedAt: schema.incident.resolvedAt });
        return { previous: prior ?? null, stored: row };
      }),
    );
    // A new/updated incident changes the DORA aggregate — drop cached reports.
    await this.invalidateOrg(orgId).catch((err) => {
      logger.warn('Reporting cache invalidation failed', { orgId, error: errorMessage(err) });
    });
    const after = {
      environment,
      openedAt: openedAt.toISOString(),
      resolvedAt: isoOrNull(stored?.resolvedAt ?? null),
      severity,
    };
    const before = previous
      ? {
        environment: previous.environment,
        openedAt: isoOrNull(previous.openedAt),
        resolvedAt: isoOrNull(previous.resolvedAt),
        severity: previous.severity,
      }
      : null;
    const changed = before === null
      || before.environment !== after.environment
      || before.openedAt !== after.openedAt
      || before.resolvedAt !== after.resolvedAt
      || before.severity !== after.severity;
    return { incidentId, created: before === null, changed, before, after };
  }

  /**
   * Read the per-org DORA settings. Returns the stored
   * `incidentWindowHours` override (or `null` when unset) plus the global env
   * default, so the settings UI can show both. Runs under the caller's tenant
   * context (RLS-scoped); a single-org read.
   */
  async getReportingSettings(orgId: string, retentionOrgId: string = orgId): Promise<ReportingSettings> {
    const rows = drizzleRows<{
      incident_window_hours: number | null;
      event_retention_days: number | null;
      dora_retention_days: number | null;
    }>((await withTenantTx((tx) => tx.execute(sql`
        SELECT ${schema.doraSettings.incidentWindowHours} AS incident_window_hours,
               ${schema.doraSettings.eventRetentionDays} AS event_retention_days,
               ${schema.doraSettings.doraRetentionDays} AS dora_retention_days
        FROM ${schema.doraSettings}
        WHERE ${schema.doraSettings.orgId} = ${orgId}
        LIMIT 1
      `))).rows);
    const row = rows[0];
    // Retention is a billing entitlement synced onto the account ROOT only; a
    // team reads its root's window (the incident window stays the team's own).
    const retention = retentionOrgId === orgId
      ? row
      : await this.#readRetentionOverride(retentionOrgId);
    return {
      incidentWindowHours: row?.incident_window_hours != null ? Number(row.incident_window_hours) : null,
      defaultWindowHours: DORA_INCIDENT_WINDOW_HOURS,
      eventRetentionDays: retention?.event_retention_days != null ? Number(retention.event_retention_days) : null,
      doraRetentionDays: retention?.dora_retention_days != null ? Number(retention.dora_retention_days) : null,
      defaultEventRetentionDays: REPORTING_EVENT_RETENTION_DAYS,
      defaultDoraRetentionDays: REPORTING_DORA_RETENTION_DAYS,
    };
  }

  /**
   * The ROOT org's stored retention override. The caller (a team) can't see the
   * root's `dora_settings` row under its own RLS scope, so this narrow read of
   * two integer columns — keyed by the explicit, JWT-derived root id — runs in a
   * sysadmin scope.
   */
  async #readRetentionOverride(orgId: string): Promise<{ event_retention_days: number | null; dora_retention_days: number | null } | undefined> {
    const rows = await runWithTenantContext({ isSuperAdmin: true }, async () => drizzleRows<{
      event_retention_days: number | null;
      dora_retention_days: number | null;
    }>((await withTenantTx((tx) => tx.execute(sql`
        SELECT ${schema.doraSettings.eventRetentionDays} AS event_retention_days,
               ${schema.doraSettings.doraRetentionDays} AS dora_retention_days
        FROM ${schema.doraSettings}
        WHERE ${schema.doraSettings.orgId} = ${orgId}
        LIMIT 1
      `))).rows));
    return rows[0];
  }

  /**
   * Upsert per-org reporting settings (incident window +
   * retention overrides), idempotent on `org_id`. A partial write — only the
   * fields present in `patch` are set (so updating retention never clears the
   * incident window, and vice-versa). Set self-serve by an org admin via
   * `PUT /api/reports/settings/incidents`. Runs under the caller's org context
   * (RLS WITH CHECK); a changed value affects DORA aggregates so the org's
   * cached reports are dropped.
   */
  async setReportingSettings(orgId: string, patch: ReportingSettingsPatch): Promise<void> {
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.incidentWindowHours !== undefined) set.incidentWindowHours = patch.incidentWindowHours;
    if (patch.eventRetentionDays !== undefined) set.eventRetentionDays = patch.eventRetentionDays;
    if (patch.doraRetentionDays !== undefined) set.doraRetentionDays = patch.doraRetentionDays;
    await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx((tx) => tx.insert(schema.doraSettings).values({
        orgId,
        incidentWindowHours: patch.incidentWindowHours,
        eventRetentionDays: patch.eventRetentionDays,
        doraRetentionDays: patch.doraRetentionDays,
        updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: schema.doraSettings.orgId,
        set,
      })),
    );
    await this.invalidateOrg(orgId).catch((err) => {
      logger.warn('Reporting cache invalidation failed', { orgId, error: errorMessage(err) });
    });
  }

  /**
   * List recent incidents for an org (org-admin surface), newest first,
   * paginated. Each row carries its resolved state and its deploy correlation —
   * the most recent SUCCESSFUL deploy to the incident's `environment` whose
   * `completed_at` falls within the effective per-org correlation window before
   * `opened_at` (the same rule DORA's CFR/MTTR correlation applies). Single-org
   * (no rollup) — an org admin views their own org's incidents. RLS-scoped via
   * the `p.org_id`/`i.org_id` predicates + the tenant context.
   */
  async listIncidents(orgId: string, opts: { limit: number; offset: number }): Promise<IncidentListItem[]> {
    const { incidentWindowHours } = await this.getReportingSettings(orgId);
    const windowHours = resolveIncidentWindowHours(incidentWindowHours);
    const limit = Math.max(1, Math.min(opts.limit, 200));
    const offset = Math.max(0, opts.offset);
    // The correlation window is expressed in SECONDS as a double, not as
    // `make_interval(hours => N::int)`. The window is validated as any positive
    // number (0.5h is legal) and the in-memory DORA correlation uses it exactly;
    // the int cast made Postgres reject a fractional value, so a 0.5h window
    // returned 500 from this endpoint and from the correlation lookup below.
    return withTenantTx((tx) => tx.execute(sql`
        SELECT
          i.incident_id AS "incidentId",
          i.environment AS environment,
          i.severity AS severity,
          i.opened_at::text AS "openedAt",
          i.resolved_at::text AS "resolvedAt",
          i.created_at::text AS "createdAt",
          (i.resolved_at IS NOT NULL) AS resolved,
          corr.execution_id AS "correlatedExecutionId",
          corr.completed_at::text AS "deployCompletedAt"
        FROM ${schema.incident} i
        LEFT JOIN LATERAL (
          SELECT e.execution_id, e.completed_at
          FROM ${schema.pipelineEvent} e
          JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
          WHERE p.org_id = ${orgId} AND e.event_type = 'STAGE'
            AND e.environment = i.environment AND e.status = 'SUCCEEDED'
            AND e.completed_at <= i.opened_at
            AND e.completed_at >= i.opened_at - make_interval(secs => ${windowHours * 3600}::double precision)
          ORDER BY e.completed_at DESC
          LIMIT 1
        ) corr ON true
        WHERE i.org_id = ${orgId}
        ORDER BY i.opened_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `).then((r) => drizzleRows<IncidentListItem>(r.rows).map((row) => ({
      ...row,
      resolved: row.resolved === true || (row.resolved as unknown) === 't',
      correlatedExecutionId: row.correlatedExecutionId ?? null,
      deployCompletedAt: row.deployCompletedAt ?? null,
    }))));
  }

  /**
   * Wiring-test dry-run: would a synthetic incident opening NOW for
   * `environment` correlate to a recent successful deploy under the org's
   * effective window? This is a NON-persisting correlation check — it verifies
   * the admin's environment naming + window line up with real deploy events
   * WITHOUT writing an incident (so a "test" never pollutes CFR/MTTR). RLS-scoped.
   */
  async testIncidentCorrelation(orgId: string, environment: string): Promise<IncidentTestResult> {
    const env = scrubAwsIdentifiersFromString(environment);
    const openedAt = new Date().toISOString();
    const { incidentWindowHours } = await this.getReportingSettings(orgId);
    const windowHours = resolveIncidentWindowHours(incidentWindowHours);
    const rows = drizzleRows<{ execution_id: string | null; completed_at: string | null }>((await withTenantTx((tx) => tx.execute(sql`
        SELECT e.execution_id AS execution_id, e.completed_at::text AS completed_at
        FROM ${schema.pipelineEvent} e
        JOIN ${schema.pipeline} p ON p.id = e.pipeline_id
        WHERE p.org_id = ${orgId} AND e.event_type = 'STAGE'
          AND e.environment = ${env} AND e.status = 'SUCCEEDED'
          AND e.completed_at <= ${openedAt}::timestamptz
          AND e.completed_at >= ${openedAt}::timestamptz - make_interval(secs => ${windowHours * 3600}::double precision)
        ORDER BY e.completed_at DESC
        LIMIT 1
      `))).rows);
    const hit = rows[0];
    return {
      environment: env,
      openedAt,
      windowHours,
      correlated: hit?.execution_id != null,
      executionId: hit?.execution_id ?? null,
      deployCompletedAt: hit?.completed_at ?? null,
    };
  }

  /**
   * Upsert per-org ingestion health: the AWS events Lambda periodically
   * reports forwarded/dropped counters + the last event timestamp so the Reports
   * UI can show flowing / stale / dropping. One row per org (upsert on org_id).
   */
  async recordIngestHealth(
    orgId: string,
    input: { forwarded?: number; dropped?: number; lastEventAt?: string },
  ): Promise<void> {
    const lastEventAt = input.lastEventAt ? new Date(input.lastEventAt) : undefined;
    await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx((tx) => tx.insert(schema.ingestHealth).values({
        orgId,
        forwarded: input.forwarded,
        dropped: input.dropped,
        lastEventAt,
        updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: schema.ingestHealth.orgId,
        set: {
          forwarded: input.forwarded,
          dropped: input.dropped,
          lastEventAt,
          updatedAt: new Date(),
        },
      })),
    );
  }

  /**
   * Read back one org's ingestion health for the Reports UI freshness
   * indicator. Returns `null` when the org has NO row — i.e. the deployment has
   * never ingested anything — which the UI must render as "no ingest reported
   * yet", never as "stale". RLS-scoped to the org like every other read.
   */
  async getIngestHealth(orgId: string): Promise<IngestHealthStatus | null> {
    const rows = await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx((tx) => tx
        .select()
        .from(schema.ingestHealth)
        .where(eq(schema.ingestHealth.orgId, orgId))
        .limit(1)),
    );
    const row = rows[0];
    if (!row) return null;
    return {
      updatedAt: row.updatedAt.toISOString(),
      lastEventAt: isoOrNull(row.lastEventAt),
      forwarded: row.forwarded ?? null,
      dropped: row.dropped ?? null,
    };
  }

  /**
   * Reporting retention sweep: hard-deletes rows past their per-org retention
   * window (split standard-event vs DORA-source). Cross-tenant housekeeping —
   * it establishes its own sysadmin scope. See ./reporting/retention-sweep.ts.
   */
  async purgeExpiredReportingData(opts: ReportingRetentionOptions = {}): Promise<ReportingRetentionCounts> {
    return purgeReportingRetention(opts);
  }

  // ── Category 5: the ANALYTICS reads ──────────────────────────────────────
  //
  // Thin delegations to ./reporting/analytics-queries.ts, so `reportingService`
  // satisfies the report engine's `SectionDataSource` in full and a section never
  // reaches past the service for its data. Every one of these reads a
  // pre-aggregated table (`execution_daily_rollups`, `dora_deployments`,
  // `pipeline_plugin_resolution`, `plugin_vuln_exposure`) rather than raw events —
  // which is what makes a quarterly report affordable AND what makes it still
  // answerable after retention has swept the events it came from.

  /** Per-pipeline delivery, worst first. */
  async getPipelineBreakdown(scope: AnalyticsScope, limit = 10) {
    return getPipelineBreakdown(scope, limit);
  }

  /** Failures by category, with the previous period's counts for the trend. */
  async getFailureAnalysis(scope: AnalyticsScope, previous?: { from: string; to: string }) {
    return getFailureAnalysis(scope, previous);
  }

  /** Per-stage timings for one pipeline, slowest first. */
  async getStagePerformance(scope: AnalyticsScope, pipelineId: string, previous?: { from: string; to: string }) {
    return getStagePerformance(scope, pipelineId, previous);
  }

  /** Build time by project and pipeline. Seconds, never money. */
  async getResourceConsumption(scope: AnalyticsScope, limit = 20) {
    return getResourceConsumption(scope, limit);
  }

  /** Each commit's path across environments, and which ones stopped short. */
  async getPromotionView(scope: AnalyticsScope, productionEnv = 'production', limit = 25) {
    return getPromotionView(scope, productionEnv, limit);
  }

  /** Pipelines behind on a plugin, worst gap first (the DECLARED side). */
  async getOutdatedPlugins(scope: AnalyticsScope, limit = 50) {
    return getOutdatedPlugins(scope, limit);
  }

  /** Open plugin vulnerabilities per pipeline (says declared vs deployed). */
  async getPluginVulnerabilities(scope: AnalyticsScope, limit = 50) {
    return getPluginVulnerabilities(scope, limit);
  }

  /** Adoption, creation source, and the deploy-tracking coverage denominator. */
  async getAdoption(scope: AnalyticsScope, timeSavedMinutes?: number | null) {
    return getAdoption(scope, timeSavedMinutes ?? (await this.timeSavedAssumption(scope.orgId)));
  }

  /**
   * The needs-attention findings for the period.
   *
   * Assembled HERE rather than in the section, because the rules need six reads that
   * must all describe the same window: this period's breakdown, the previous one's,
   * failure streaks, config-change times, pipelines with an open Critical, and
   * pipelines DORA cannot see. A section that fetched them itself would be the only
   * place in the report where the window could drift between panels.
   *
   * Every input except the current breakdown is OPTIONAL to the evaluator, and each
   * one's failure is absorbed: a rule with no data to run on is skipped, which is
   * why one unavailable read costs one finding rather than the whole section. The
   * alternative — a section that fails because the streak query timed out — replaces
   * six findings with none.
   *
   * A skipped rule is SAID, in `unavailableRules`. Absorbed silently, a failed
   * vulnerable-pipelines read became an empty set — indistinguishable from "no
   * pipeline runs a vulnerable plugin", which is the one false negative a security
   * reader must never be handed. The composer turns it into a data-quality note.
   */
  async getNeedsAttention(scope: AnalyticsScope, previous?: { from: string; to: string }) {
    const current = await getPipelineBreakdown(scope, ATTENTION_PIPELINE_LIMIT);
    const unavailable = new Set<AttentionRuleId>();
    const track = <T>(rules: AttentionRuleId[], p: Promise<T>, fallback: T) =>
      soften(p, fallback, () => { for (const r of rules) unavailable.add(r); });
    const prior = previous
      ? await track(['slower_p95'], getPipelineBreakdown({ ...scope, ...previous }, ATTENTION_PIPELINE_LIMIT), [])
      : [];
    const [streakRows, configChanges, vulnerable, untracked, thresholds] = await Promise.all([
      track(['consecutive_failures', 'no_recent_success'], getPipelineStreaks(scope), []),
      track(['failed_after_config_change'], getPipelineConfigChanges(scope), new Map<string, Date>()),
      track(['vulnerable_plugin'], getVulnerablePipelines(scope), []),
      track(['no_deploy_tracking'], getUntrackedPipelines(scope), []),
      soften(this.attentionThresholds(scope.orgId), {}),
    ]);
    const items = evaluateNeedsAttention({
      current,
      previous: prior,
      streaks: new Map(streakRows.map((r) => [r.pipelineId, {
        consecutiveFailures: r.consecutiveFailures,
        lastSuccessAt: r.lastSuccessAt,
      }])),
      configChanges,
      // An unavailable input is passed as ABSENT, so the evaluator skips its rule
      // rather than evaluating it against an empty set.
      ...(unavailable.has('vulnerable_plugin') ? {} : { vulnerablePipelines: new Set(vulnerable) }),
      ...(unavailable.has('no_deploy_tracking') ? {} : { untrackedPipelines: new Set(untracked) }),
      thresholds: thresholdsFrom(thresholds),
      now: new Date(scope.to),
    });
    return {
      items,
      thresholds: thresholdsFrom(thresholds),
      // What the rules were evaluated over, so a reader can tell an empty list
      // ("nothing tripped") from an empty input ("nothing ran").
      pipelinesEvaluated: current.length,
      // Rules that could NOT run this period because their input failed to load.
      unavailableRules: [...unavailable],
    };
  }

  /**
   * The org's stored needs-attention thresholds, or `{}`.
   *
   * Returned as a partial on purpose: `thresholdsFrom` fills the rest per field, so
   * an org that configured one number keeps the defaults for the others instead of
   * silently disabling four rules by setting one.
   */
  private async attentionThresholds(orgId: string): Promise<Record<string, number>> {
    const rows = await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx((tx) => tx.select({ t: schema.doraSettings.reportAttentionThresholds })
        .from(schema.doraSettings)
        .where(eq(schema.doraSettings.orgId, orgId))
        .limit(1)));
    const stored = (rows as Array<{ t: Record<string, number> | null }>)[0]?.t;
    return stored && typeof stored === 'object' ? stored : {};
  }

  /**
   * The org's own minutes-saved-per-pipeline assumption, or null.
   *
   * Read here so the adoption section cannot accidentally be handed a
   * platform-chosen default: the number only means something when the customer
   * picked it, and `null` renders as "not estimated" rather than as zero.
   */
  private async timeSavedAssumption(orgId: string): Promise<number | null> {
    const rows = await runWithTenantContext({ orgId, isSuperAdmin: false }, () =>
      withTenantTx((tx) => tx.select({ minutes: schema.doraSettings.timeSavedMinutesPerPipeline })
        .from(schema.doraSettings)
        .where(eq(schema.doraSettings.orgId, orgId))
        .limit(1)));
    return (rows as Array<{ minutes: number | null }>)[0]?.minutes ?? null;
  }
}

/**
 * How many pipelines the needs-attention rules consider.
 *
 * The section is a short list of things to do, not a table of everything, so the
 * evaluator sees the same worst-first slice the breakdown section shows. A pipeline
 * outside the worst 25 by the breakdown's own ordering is not the one a lead should
 * be told about first.
 */
const ATTENTION_PIPELINE_LIMIT = 25;

/**
 * Run a read, or fall back.
 *
 * Only for the needs-attention inputs, where an absent input SKIPS a rule and the
 * evaluator says so. Never used for a number the report presents: a query that fails
 * and silently reads as zero is how a report states something false.
 */
async function soften<T>(p: Promise<T>, fallback: T, onFail?: () => void): Promise<T> {
  try {
    return await p;
  } catch (err) {
    logger.warn('Needs-attention input unavailable; its rule is skipped', { error: errorMessage(err) });
    onFail?.();
    return fallback;
  }
}

export const reportingService = new ReportingService();
