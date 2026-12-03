// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Data hooks for the Reports dashboard. Each top-level tab owns a cohesive hook
 * that reads exactly the slices it renders, keyed on the active filters.
 *
 * Every slice is one `useFetch` (or, for the reads other pages share —
 * execution counts and the pipeline list — one `useQuery` against the shared
 * cache), so cancellation, the superseded-request guard and loading/error state
 * live in those primitives rather than being hand-rolled per tab. A tab folds
 * its slices into ONE {@link TabDataStatus}: loading while any slice is, and the
 * first failed slice as an `error` string so a backend failure shows a banner
 * instead of masquerading as an empty ("No data yet") state.
 */

import { useCallback, useMemo } from 'react';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { useFetch } from '@/hooks/useFetch';
import { useStableDeps } from '@/hooks/useLatest';
import { useQuery } from '@/hooks/useQuery';
import { queries } from '@/lib/api-cache';
import type { ExecutionCountRow } from '@/types';
import type { DoraMetrics, DoraTrendPoint, DeploymentRow, BuildHealth, IngestHealthResponse, ReportRetention } from '@/lib/api/domains/reporting';
import type {
  TimelineEntry, DurationStat, StageBottleneck, StageFailure, ActionFailure, ErrorEntry,
  ErrorCategoryRow, FlakyStageRow, FlakyTrendPoint,
  PluginSummary, PluginDistribution, BuildSuccessEntry, BuildDurationStat, BuildFailure, PluginRuntimeRow, PluginVersion,
} from './types';

// ─── Retention / effective-max ──────────────────────────

/** Fallback caps applied until (or if) the org's effective retention can't be
 *  read (mirrors the backend env defaults). */
const DEFAULT_EVENT_RETENTION_DAYS = 30;
const DEFAULT_DORA_RETENTION_DAYS = 180;

/**
 * The per-tab effective date-range cap, read from `GET /reports/retention` —
 * `reports:read` only, so an org with a Retention Pack but no Advanced Reporting
 * still gets the horizon it bought (the incident settings carry the same numbers
 * but sit behind the DORA entitlement). Falls back to the env defaults (30 / 180)
 * when the read fails — the caller clamps the requested range to the max so the
 * frontend never issues an over-range request.
 */
export function useReportRetention(): ReportRetention {
  const { data } = useFetch(async (signal) => (await api.getReportRetention({ signal })) ?? null, []);
  return useMemo(() => ({
    eventRetentionDays: data?.eventRetentionDays ?? DEFAULT_EVENT_RETENTION_DAYS,
    doraRetentionDays: data?.doraRetentionDays ?? DEFAULT_DORA_RETENTION_DAYS,
    eventMaxRangeDays: data?.eventMaxRangeDays ?? DEFAULT_EVENT_RETENTION_DAYS,
    doraMaxRangeDays: data?.doraMaxRangeDays ?? DEFAULT_DORA_RETENTION_DAYS,
  }), [data]);
}

// ─── Ingestion freshness ────────────────────────────────

/** State of the ingest-health read backing the freshness strip. */
export interface IngestHealthState {
  data: IngestHealthResponse | null | undefined;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Read this org's ingestion health once on mount (and on demand). Kept separate
 * from the per-tab hooks because it is range-independent: it answers "is the
 * pipeline that feeds these reports alive?", not "what happened in this window?".
 *
 * `data === undefined` means "not read yet / failed"; `data.health === null`
 * means the org has genuinely never had ingestion reported. The strip renders
 * nothing for the former and says so plainly for the latter.
 */
export function useIngestHealth(): IngestHealthState {
  // Optional-chain so a test that doesn't mock the method yields undefined
  // rather than throwing.
  const { data, loading, error, refetch } = useFetch(
    async (signal) => (await api.getIngestHealth?.({ signal })) ?? null,
    [],
  );
  return {
    data: data ?? undefined,
    loading,
    error: error ? formatError(error, 'Failed to read ingestion health') : null,
    reload: refetch,
  };
}

// ─── Bucketing timezone ─────────────────────────────────

/** The timezone + week start a time-bucketed report is grouped in. */
export interface ReportBucketing {
  tz: string;
  /** Sent only when the org set one; absent ⇒ the backend's Monday default. */
  weekStart?: 'monday' | 'sunday';
}

/** The viewer's own IANA zone, or UTC when the runtime cannot name one. */
function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Resolve the bucketing from the org's stakeholder-report policy: its default
 * timezone/week start when set, else the browser's zone.
 */
function resolveBucketing(
  policy: { defaultTimezone?: string | null; defaultWeekStart?: string | null } | null | undefined,
  browserTz: string = browserTimeZone(),
): ReportBucketing {
  const tz = policy?.defaultTimezone?.trim() || browserTz;
  const ws = policy?.defaultWeekStart;
  return ws === 'monday' || ws === 'sunday' ? { tz, weekStart: ws } : { tz };
}

/**
 * The bucketing every time-bucketed dashboard read sends, so a dashboard groups
 * its days the way the stakeholder report does (the report runs in the org's
 * reporting timezone; a UTC dashboard put a Chicago team's Sunday evening in the
 * next week and the two never agreed).
 *
 * `ready` is false only while the policy read is in flight, so the bucketed
 * slices fire once with the right zone instead of twice. A FAILED read (no
 * `reports:read`, network) resolves to the browser zone — never blocks a panel.
 */
export function useReportBucketing(): ReportBucketing & { ready: boolean } {
  const { data, loading } = useFetch(async (signal) => {
    try {
      return (await api.getReportPolicy?.({ signal }))?.data?.policy ?? null;
    } catch {
      return null;
    }
  }, []);
  const bucketing = useMemo(() => resolveBucketing(data), [data]);
  return { ...bucketing, ready: !loading };
}

// ─── Shared filter shape ────────────────────────────────

/** Filters shared by every tab's fetch (already clamped to the tab's cap). */
export interface SharedFilters {
  /** Clamped `YYYY-MM-DD` window start, or '' (omitted ⇒ backend default). */
  dateFrom: string;
  dateTo: string;
  interval: 'day' | 'week' | 'month';
  /** Org → team rollup. Sent to EVERY rollup-aware report, so all panels share one scope. */
  includeDescendants: boolean;
  /** The viewer is a system admin: the error-pattern / build-failure reports are
   *  sysadmin-only on the backend, so nobody else requests them (a 403 there
   *  would otherwise raise the tab's error banner for every org admin). */
  systemAdmin?: boolean;
}

/** The `{from,to,includeDescendants}` query bag, omitting empty/false values. */
interface RangeParams { from?: string; to?: string; includeDescendants?: boolean }

function rangeParamsOf({ dateFrom, dateTo, includeDescendants }: SharedFilters): RangeParams {
  const p: RangeParams = {};
  if (dateFrom) p.from = dateFrom;
  if (dateTo) p.to = dateTo;
  if (includeDescendants) p.includeDescendants = true;
  return p;
}

export interface TabDataStatus {
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

/** The status half of a `useFetch` / `useQuery` result. */
interface SliceStatus {
  loading: boolean;
  error: Error | null;
  refetch: () => void;
}

/**
 * One report read. While `active` is false it resolves `null` without touching
 * the network (the sub-tab isn't showing it); `key` is the dependency that
 * re-issues it — the fetcher itself may be rebuilt every render.
 */
function useSlice<T>(active: boolean, key: string, run: (signal: AbortSignal) => Promise<T>) {
  return useFetch<T | null>((signal) => (active ? run(signal) : Promise.resolve(null)), [active, key]);
}

/**
 * Fold a tab's slices — keyed by the report each one shows — into its one
 * loading / first-error / refetch-all status. The error names its report
 * ("Build duration: Internal server error"): a bare server message cannot say
 * which panel of the tab failed.
 */
function useTabStatus(named: Readonly<Record<string, SliceStatus>>): TabDataStatus {
  const entries = Object.entries(named);
  const slices = entries.map(([, s]) => s);
  const loading = slices.some((s) => s.loading);
  const failedEntry = entries.find(([, s]) => s.error);
  // The individual refetches are stable, so this list — and so `refetch` — is
  // too, which matters: tabs report it up through an effect keyed on its identity.
  const refetchers = useStableDeps(slices.map((s) => s.refetch)) as ReadonlyArray<() => void>;
  const refetch = useCallback(() => { refetchers.forEach((r) => r()); }, [refetchers]);
  const error = failedEntry ? `${failedEntry[0]}: ${formatError(failedEntry[1].error, 'Failed to load report data')}` : null;
  return { loading, error, refetch };
}

/** A best-effort slice: its failure never trips the shared error banner. */
function quiet(slice: SliceStatus): SliceStatus {
  return { ...slice, error: null };
}

// ─── Pipelines tab ──────────────────────────────────────

export type PipelineSubTab = 'overview' | 'performance' | 'failures';

export interface PipelinesData extends TabDataStatus {
  executions: ExecutionCountRow[];
  timeline: TimelineEntry[];
  durations: DurationStat[];
  bottlenecks: StageBottleneck[];
  stageFailures: StageFailure[];
  actionFailures: ActionFailure[];
  errors: ErrorEntry[];
  /** The org's own error patterns by failure category (every `reports:read` holder). */
  errorCategories: ErrorCategoryRow[];
  /** Stages that failed then passed on retry, per (pipeline, stage). */
  flakyStages: FlakyStageRow[];
  /** The flake rate per bucket — only read when `advancedReporting` is entitled. */
  flakyTrend: FlakyTrendPoint[];
}

export interface PipelinesDataOptions {
  /** `advanced_reporting` is entitled: the flake-rate trend is read (no pointless 403 otherwise). */
  advancedReporting?: boolean;
}

export function usePipelinesData(subTab: PipelineSubTab, filters: SharedFilters, options: PipelinesDataOptions = {}): PipelinesData {
  const range = rangeParamsOf(filters);
  const key = JSON.stringify(range);
  const { interval } = filters;
  const overview = subTab === 'overview';
  const performance = subTab === 'performance';
  const failures = subTab === 'failures';
  const { ready: bucketReady, ...bucket } = useReportBucketing();

  // Execution counts are shared with the executions page / DORA tab via the cache.
  const exec = useQuery(!failures ? queries.executionCount(range) : null);
  const timeline = useSlice(overview && bucketReady, `${key}|${interval}|${JSON.stringify(bucket)}`, async (signal) =>
    (await api.getSuccessRate({ interval, ...range, ...bucket }, { signal })).data?.timeline ?? []);
  const durations = useSlice(performance, key, async (signal) =>
    (await api.getPipelineDuration(range, { signal })).data?.pipelines ?? []);
  const bottlenecks = useSlice(performance, key, async (signal) =>
    (await api.getStageBottlenecks(range, { signal })).data?.stages ?? []);
  const stageFailures = useSlice(failures, key, async (signal) =>
    (await api.getStageFailures(range, { signal })).data?.stages ?? []);
  const actionFailures = useSlice(failures, key, async (signal) =>
    (await api.getActionFailures(range, { signal })).data?.actions ?? []);
  const errors = useSlice(failures && !!filters.systemAdmin, key, async (signal) =>
    (await api.getExecutionErrors({ limit: 10, ...range }, { signal })).data?.errors ?? []);

  const errorCategories = useSlice(failures, key, async (signal) =>
    (await api.getExecutionErrorPatterns({ limit: 10, ...range }, { signal })).data?.categories ?? []);
  const flakyStages = useSlice(failures, key, async (signal) =>
    (await api.getFlakyStages({ limit: 25, ...range }, { signal })).data?.stages ?? []);
  // Bucketed like the other trends: wait for the org's reporting timezone.
  const flakyTrend = useSlice(failures && !!options.advancedReporting && bucketReady, `${key}|${interval}|${JSON.stringify(bucket)}`, (signal) =>
    api.getFlakyStageTrend({ interval, ...range, ...bucket }, { signal }));

  const status = useTabStatus({
    Executions: exec,
    'Success rate': timeline,
    'Pipeline duration': durations,
    'Stage bottlenecks': bottlenecks,
    'Stage failures': stageFailures,
    'Action failures': actionFailures,
    'Top errors': errors,
    'Error categories': errorCategories,
    'Flaky stages': flakyStages,
    'Flaky stage trend': quiet(flakyTrend),
  });

  return {
    executions: exec.data?.data?.pipelines ?? [],
    timeline: timeline.data ?? [],
    durations: durations.data ?? [],
    bottlenecks: bottlenecks.data ?? [],
    stageFailures: stageFailures.data ?? [],
    actionFailures: actionFailures.data ?? [],
    errors: errors.data ?? [],
    errorCategories: errorCategories.data ?? [],
    flakyStages: flakyStages.data ?? [],
    flakyTrend: flakyTrend.error ? [] : flakyTrend.data ?? [],
    ...status,
  };
}

// ─── Plugins tab ────────────────────────────────────────

export type PluginSubTab = 'overview' | 'builds' | 'runs' | 'versions';

export interface PluginsData extends TabDataStatus {
  pluginSummary: PluginSummary | null;
  distribution: PluginDistribution[];
  buildTimeline: BuildSuccessEntry[];
  buildDurations: BuildDurationStat[];
  buildFailures: BuildFailure[];
  pluginRuntime: PluginRuntimeRow[];
  pluginVersions: PluginVersion[];
}

/** Join the two runtime routes (each projects half of one aggregate) on publisher/name/version. */
export function joinPluginRuntime(
  rates: Array<Omit<PluginRuntimeRow, 'p50Ms' | 'p95Ms'>>,
  durations: Array<Pick<PluginRuntimeRow, 'pluginPublisher' | 'pluginName' | 'pluginVersion' | 'p50Ms' | 'p95Ms'>>,
): PluginRuntimeRow[] {
  const key = (r: { pluginPublisher: string | null; pluginName: string; pluginVersion: string }) =>
    `${r.pluginPublisher ?? ''}/${r.pluginName}@${r.pluginVersion}`;
  const byKey = new Map(durations.map((d) => [key(d), d]));
  return rates
    .map((r) => {
      const d = byKey.get(key(r));
      return { ...r, p50Ms: d?.p50Ms ?? null, p95Ms: d?.p95Ms ?? null };
    })
    .sort((a, b) => b.runs - a.runs);
}

export function usePluginsData(subTab: PluginSubTab, filters: SharedFilters): PluginsData {
  // Build reports are rollup-aware; the inventory reports (summary /
  // distribution / versions) are single-org by design and take no range.
  const range = rangeParamsOf(filters);
  const key = JSON.stringify(range);
  const { interval } = filters;
  const overview = subTab === 'overview';
  const builds = subTab === 'builds';
  const { ready: bucketReady, ...bucket } = useReportBucketing();

  const summary = useSlice(overview, '', async (signal) =>
    (await api.getPluginSummary({ signal })).data?.summary ?? null);
  const distribution = useSlice(overview, '', async (signal) =>
    (await api.getPluginDistribution({ signal })).data?.distribution ?? []);
  const buildTimeline = useSlice(builds && bucketReady, `${key}|${interval}|${JSON.stringify(bucket)}`, async (signal) =>
    (await api.getBuildSuccessRate({ interval, ...range, ...bucket }, { signal })).data?.timeline ?? []);
  const buildDurations = useSlice(builds, key, async (signal) =>
    (await api.getBuildDuration(range, { signal })).data?.plugins ?? []);
  const buildFailures = useSlice(builds && !!filters.systemAdmin, key, async (signal) =>
    (await api.getBuildFailures({ limit: 10, ...range }, { signal })).data?.failures ?? []);
  const runtime = useSlice(subTab === 'runs', key, async (signal) => {
    const [rates, durations] = await Promise.all([
      api.getPluginRuntimeSuccessRate(range, { signal }),
      api.getPluginRuntimeDuration(range, { signal }),
    ]);
    return joinPluginRuntime(rates.data?.plugins ?? [], durations.data?.plugins ?? []);
  });
  const versions = useSlice(subTab === 'versions', '', async (signal) =>
    (await api.getPluginVersions({ signal })).data?.plugins ?? []);

  const status = useTabStatus({
    'Plugin summary': summary,
    'Plugin distribution': distribution,
    'Build success rate': buildTimeline,
    'Build duration': buildDurations,
    'Build failures': buildFailures,
    'Plugin runs': runtime,
    'Plugin versions': versions,
  });

  return {
    pluginSummary: summary.data ?? null,
    distribution: distribution.data ?? [],
    buildTimeline: buildTimeline.data ?? [],
    buildDurations: buildDurations.data ?? [],
    buildFailures: buildFailures.data ?? [],
    pluginRuntime: runtime.data ?? [],
    pluginVersions: versions.data ?? [],
    ...status,
  };
}

// ─── DORA tab ───────────────────────────────────────────

export interface DoraFilters extends SharedFilters {
  /** Whether `advanced_reporting` is entitled — gates the fetch (no pointless 403). */
  enabled: boolean;
  /** Scoped pipeline id (''=org-wide). */
  pipelineId: string;
  /** Committed environment filter (''=all). */
  environmentApplied: string;
}

export interface DoraData extends TabDataStatus {
  dora: DoraMetrics | null;
  doraTrend: DoraTrendPoint[];
  executions: ExecutionCountRow[];
  pipelineOptions: { id: string; name: string }[];
  environmentOptions: string[];
  deployments: DeploymentRow[];
  buildHealth: BuildHealth | null;
}

export function useDoraData(filters: DoraFilters): DoraData {
  const { interval, enabled, pipelineId, environmentApplied } = filters;
  const range = rangeParamsOf(filters);
  const key = JSON.stringify(range);
  const scope: { pipelineId?: string; environment?: string } = {};
  if (pipelineId) scope.pipelineId = pipelineId;
  if (environmentApplied.trim()) scope.environment = environmentApplied.trim();
  const scopeKey = `${key}|${JSON.stringify(scope)}`;
  // Per-pipeline aux reads (deploy list + build health) key on a pipelineId, so
  // they only fire once a single pipeline is scoped.
  const scoped = enabled && !!pipelineId;
  const { ready: bucketReady, ...bucket } = useReportBucketing();

  // Non-entitled: the tab renders the upsell teaser — no read fires (avoids a
  // pointless 403), and there is nothing to load.
  const dora = useSlice(enabled, scopeKey, async (signal) =>
    (await api.getDora({ ...range, ...scope }, { signal })) ?? null);
  const doraTrend = useSlice(enabled && bucketReady, `${scopeKey}|${interval}|${JSON.stringify(bucket)}`, (signal) =>
    api.getDoraTrend({ interval, ...range, ...scope, ...bucket }, { signal }));
  const exec = useQuery(enabled ? queries.executionCount(range) : null);
  // The rest are best-effort pickers / aux panels: a failure leaves them empty
  // rather than raising the shared banner.
  const pipelines = useQuery(enabled ? queries.listPipelines({ limit: '200' }) : null);
  const environments = useSlice(enabled, key, async (signal) =>
    (await api.getReportEnvironments(range, { signal })).data?.environments ?? []);
  const deployments = useSlice(scoped, `${key}|${pipelineId}`, async (signal) =>
    (await api.listPipelineExecutions(pipelineId, { ...range, limit: 25 }, { signal })).data?.executions ?? []);
  const buildHealth = useSlice(scoped, `${key}|${pipelineId}`, async (signal) =>
    (await api.getBuildHealth(pipelineId, range, { signal })) ?? null);

  const status = useTabStatus({
    'DORA metrics': dora,
    'DORA trend': doraTrend,
    Executions: exec,
    Pipelines: quiet(pipelines),
    Environments: quiet(environments),
    Deployments: quiet(deployments),
    'Build health': quiet(buildHealth),
  });

  const pipelineRows = pipelines.data?.data?.pipelines;
  const pipelineOptions = useMemo(
    () => (pipelineRows ?? []).map((p) => ({ id: p.id, name: p.pipelineName || p.project })),
    [pipelineRows],
  );

  return {
    dora: dora.data ?? null,
    doraTrend: doraTrend.data ?? [],
    executions: exec.data?.data?.pipelines ?? [],
    pipelineOptions,
    environmentOptions: environments.error ? [] : environments.data ?? [],
    deployments: deployments.error ? [] : deployments.data ?? [],
    buildHealth: buildHealth.error ? null : buildHealth.data ?? null,
    ...status,
  };
}
