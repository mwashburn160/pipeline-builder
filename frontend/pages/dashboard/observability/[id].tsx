// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useKeyedValue } from '@/hooks/useLatest';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Edit2, Copy, Trash2, LayoutDashboard } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useFetch } from '@/hooks/useFetch';
import { useDelete } from '@/hooks/useDelete';
import { useToast } from '@/components/ui/Toast';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { Button } from '@/components/ui/Button';
import { LinkButton } from '@/components/ui/LinkButton';
import { Input } from '@/components/ui/Input';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import { RetryError } from '@/components/ui/RetryError';
import { EmptyState } from '@/components/ui/EmptyState';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { DashboardQueryProvider } from '@/hooks/useDashboardQueries';
import { ObservabilityHealthProvider, useObservabilityHealth } from '@/hooks/useObservabilityHealth';
import { LinePanel } from '@/components/observability/LinePanel';
import { StackedBarPanel } from '@/components/observability/StackedBarPanel';
import { StatPanel } from '@/components/observability/StatPanel';
import { TablePanel } from '@/components/observability/TablePanel';
import { RangePicker } from '@/components/observability/RangePicker';
import { canEditDashboard } from '@/components/observability/dashboard-access';
import { PANEL_SPAN_CLASS } from '@/components/observability/Panel';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import type { RangeKey , DashboardWithPanels, DashboardPanel } from '@/types/observability';
import { api } from '@/lib/api';
import { formatError } from '@/lib/constants';
import { useElementWidth } from '@/hooks/useElementWidth';

// Read-side: lazy-load the grid driver so the ~120 KB bundle only ships
// when a dashboard is actually viewed. Dashboards without saved coords
// fall back to span-derived defaults inside DashboardLayoutGrid.buildLayout.
const DashboardLayoutGrid = dynamic(() => import('@/components/observability/DashboardLayoutGrid'), { ssr: false });

const FORMATTERS: Record<string, (v: number) => string> = {
  percent: (v) => `${(v * 100).toFixed(1)}%`,
  seconds: (v) => (v < 60 ? `${v.toFixed(1)}s` : `${(v / 60).toFixed(1)}m`),
};

function parseRange(raw: unknown): RangeKey {
  if (raw === '1h' || raw === '6h' || raw === '24h') return raw;
  return '1h';
}

/** Type-narrow the catalog `span` field — DB stores it as integer (1..12), but the panel components only accept the renderable subset. */
function asSpan(n: number): 3 | 4 | 6 | 8 | 9 | 12 {
  const valid = [3, 4, 6, 8, 9, 12] as const;
  return (valid.find(v => v === n) ?? 6);
}

/** URL-param filters that log-mode TablePanels forward to the audit-trail query.
 * These are read from the page's router query so a deep-link from
 * the registry-audit helper preserves its filter context across the
 * redirect from /audit-activity to /<dashboard-id>. `requestId` pulls every
 * audited action one HTTP request made (the catalog allows all three). */
interface LogUrlFilters { event?: string; actor?: string; requestId?: string }

const LOG_FILTER_KEYS = ['event', 'actor', 'requestId'] as const;

/** Log-mode table panels are the `*_recent_*` catalog keys (see PanelRenderer). */
function isLogsPanel(panel: DashboardPanel): boolean {
  return panel.vizKind === 'table' && /recent_/i.test(panel.queryKey);
}

/**
 * Filter form for dashboards with an audit recent-events panel. Writes the
 * values into the URL (shallow), which is what the panels read — so a filtered
 * view is shareable and survives reload, exactly like a deep link.
 */
function LogFilterForm({ value, onApply }: { value: LogUrlFilters; onApply: (next: LogUrlFilters) => void }) {
  const [draft, setDraft] = useState<LogUrlFilters>(value);
  // Follow the URL when it changes underneath (Clear, back/forward).
  // Keyed by content, so a re-rendered parent's fresh object doesn't re-seed.
  const urlValue = useKeyedValue(value, JSON.stringify(value));
  useEffect(() => { setDraft(urlValue); }, [urlValue]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next: LogUrlFilters = {};
    for (const k of LOG_FILTER_KEYS) {
      const v = draft[k]?.trim();
      if (v) next[k] = v;
    }
    onApply(next);
  };

  const field = (key: (typeof LOG_FILTER_KEYS)[number], label: string, placeholder: string) => (
    <Input
      aria-label={label}
      placeholder={placeholder}
      value={draft[key] ?? ''}
      onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
      className="font-mono text-xs w-48"
    />
  );

  return (
    <form onSubmit={submit} className="mb-4 flex flex-wrap items-center gap-2" aria-label="Filter audit events">
      {field('event', 'Event', 'event (e.g. pipeline.delete)')}
      {field('actor', 'Actor', 'actor id or email')}
      {field('requestId', 'Request ID', 'request id')}
      <Button type="submit" variant="secondary" size="xs">Apply filters</Button>
    </form>
  );
}

/** Render a single panel by its `vizKind`. Unknown kinds fall through to
 * LinePanel — keeps a misconfigured dashboard partially-functional instead
 * of blank. */
function PanelRenderer({ panel, urlFilters }: { panel: DashboardPanel; urlFilters: LogUrlFilters }) {
  // One panel's crash (a malformed series, an unexpected shape) costs that panel,
  // not the dashboard: the card keeps the panel's grid span and names it.
  return (
    <ErrorBoundary boundary="chart" compact label={panel.title} className={`${PANEL_SPAN_CLASS[asSpan(panel.span)]} h-full`}>
      <PanelViz panel={panel} urlFilters={urlFilters} />
    </ErrorBoundary>
  );
}

/** The viz component for a panel's `vizKind`. */
function PanelViz({ panel, urlFilters }: { panel: DashboardPanel; urlFilters: LogUrlFilters }) {
  const span = asSpan(panel.span);
  const format = panel.format ? FORMATTERS[panel.format]: undefined;
  const groupBy = panel.groupBy ?? undefined;

  switch (panel.vizKind) {
    case 'stat':
      return <StatPanel title={panel.title} queryKey={panel.queryKey} span={span} format={format} />;
    case 'table':
      // Heuristic to pick logs vs topk for the table panel without a
      // dedicated DB field: catalog keys ending in `_recent_*` are logs;
      // everything else is treated as a topk aggregate.
      {
        const isLogsMode = isLogsPanel(panel);
        return (
          <TablePanel
            title={panel.title}
            queryKey={panel.queryKey}
            span={span}
            mode={isLogsMode ? 'logs' : 'topk'}
            topkLabel={groupBy}
            // forward URL filters to log-mode panels only.
            // The audit-activity deep-link helper uses these to pre-filter
            // a recent-events log query to a single event / actor.
            logOpts={isLogsMode && (urlFilters.event || urlFilters.actor || urlFilters.requestId)
              ? { ...urlFilters, limit: 50 }
              : undefined}
          />
        );
      }
    case 'stacked-bar':
      return <StackedBarPanel title={panel.title} queryKey={panel.queryKey} span={span} groupBy={groupBy} />;
    case 'line':
    default:
      return <LinePanel title={panel.title} queryKey={panel.queryKey} span={span} groupBy={groupBy} format={format} />;
  }
}

/** Page-level "monitoring backend unavailable" banner, driven by the aggregate
 * degraded signal the panels report through ObservabilityHealthProvider. Must be
 * rendered inside that provider. Invisible unless at least one panel is degraded. */
function ObservabilityDegradedBanner() {
  const degraded = useObservabilityHealth();
  return (
    <WarningAlert
      className="mb-4"
      message={degraded
        ? 'Monitoring backend unavailable — Prometheus is not reachable (this deployment may be running in LEAN mode, which omits it). Metric panels below show no data.'
        : undefined}
    />
  );
}

/**
 * Dynamic dashboard page. Fetches a DB-stored dashboard by id, renders its
 * panels in `position` order, and exposes Edit / Clone / Delete affordances
 * (write paths gated server-side; the UI shows them all and surfaces 403s as
 * toasts rather than hiding the buttons — keeps the role gating in one place).
 *
 * The 5 default dashboards seeded under `org_id='system'` (Platform Overview,
 * Plugin Builds, Queue Health, Registry Activity, Audit Activity) render
 * through this page too; `/dashboard/observability/audit-activity` resolves
 * the seeded Audit activity dashboard's generated id and redirects here.
 */
export default function DashboardPage() {
  const { accessDenied, isReady, isAuthenticated, user, can, isReadOnly } = useAuthGuard();
  const router = useRouter();
  const toast = useToast();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const range = parseRange(router.query.range);
  // URL-param filters forwarded to log-mode panels. Set by deep-link
  // helpers (e.g. `buildAuditLogLink` in registry-audit-link.ts) so a
  // click on an audit-event row lands on the dashboard pre-filtered.
  const urlFilters: LogUrlFilters = {
    event: typeof router.query.event === 'string' ? router.query.event : undefined,
    actor: typeof router.query.actor === 'string' ? router.query.actor : undefined,
    requestId: typeof router.query.requestId === 'string' ? router.query.requestId : undefined,
  };
  const hasFilter = !!(urlFilters.event || urlFilters.actor || urlFilters.requestId);

  /** Replace the log filters in the URL (shallow), keeping id + range. */
  const applyLogFilters = useCallback((next: LogUrlFilters) => {
    void router.replace({ pathname: router.pathname, query: { id: router.query.id, range, ...next } }, undefined, { shallow: true });
  }, [router, range]);

  const ready = isReady && isAuthenticated && !!id;
  // Measure container width for the grid driver (ResizeObserver via a callback
  // ref — see useElementWidth for why a mount-only effect stuck it at 960px).
  const [gridContainerRef, gridWidth] = useElementWidth(960);
  // Delete confirmation, shown as an in-app modal (see `del` below).

  const { data: dashboard, loading, error, refetch } = useFetch<DashboardWithPanels | null>(
    async (signal) => (ready ? (await api.getDashboard(id, { signal })).data?.dashboard ?? null : null),
    [ready, id],
  );

  const setRange = useCallback((next: RangeKey) => {
    void router.replace({ pathname: router.pathname, query: {...router.query, range: next } }, undefined, { shallow: true });
  }, [router]);

  // A clone is a create: a second click while the first is in flight would
  // make a second copy.
  const [cloning, setCloning] = useState(false);
  const onClone = async () => {
    if (!dashboard || cloning) return;
    setCloning(true);
    try {
      const res = await api.cloneDashboard(dashboard.id);
      const newId = res.data?.dashboard.id;
      if (newId) {
        toast.success(`Cloned to "${res.data?.dashboard.name}"`);
        void router.push(`/dashboard/observability/${newId}`);
      }
    } catch (err) {
      toast.error(formatError(err));
    } finally {
      setCloning(false);
    }
  };

  // `useDelete` owns the step-up replay: a delete refused pending re-auth
  // navigates away once the person confirms in the global dialog, instead of
  // toasting an error over a dashboard the server did delete.
  const del = useDelete<DashboardWithPanels>(
    (d) => api.deleteDashboard(d.id),
    () => {
      toast.success('Dashboard deleted');
      void router.push('/dashboard/observability');
    },
    (err) => toast.error(formatError(err)),
  );

  // `!id` keeps the "Dashboard not found" branch from flashing on first client
  // render, before `router.query.id` has hydrated (the fetcher no-ops to null
  // while `ready` is false, flipping `loading` false).
  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !isAuthenticated || !id) return <LoadingPage />;
  if (loading) return <LoadingPage />;
  if (error) {
    return (
      <DashboardLayout title="Dashboard" subtitle="">
        <RetryError message={formatError(error, 'Failed to load the dashboard')} onRetry={refetch} />
        <Link href="/dashboard/observability" className="mt-4 inline-block text-brand hover:underline text-sm">← Back to all dashboards</Link>
      </DashboardLayout>
    );
  }
  if (!dashboard) {
    return (
      <DashboardLayout title="Dashboard not found" subtitle="">
        <EmptyState icon={LayoutDashboard} title="Dashboard not found" description="It may have been deleted, or you no longer have access to it." />
        <Link href="/dashboard/observability" className="mt-4 inline-block text-brand hover:underline text-sm">← Back to all dashboards</Link>
      </DashboardLayout>
    );
  }

  // Edit / Delete only where ops-center would accept them (its per-dashboard rule).
  const mightEdit = canEditDashboard(dashboard, { user, can, isReadOnly });

  const canClone = can('dashboards:write');

  return (
    <DashboardLayout
      title={dashboard.name}
      subtitle={dashboard.description ?? ''}
      breadcrumbs={[
        { label: 'Observability', href: '/dashboard/observability' },
        { label: dashboard.name },
      ]}
      actions={
        <div className="flex items-center gap-2">
          <RangePicker value={range} onChange={setRange} />
          {mightEdit && (
            <LinkButton
              href={`/dashboard/observability/${dashboard.id}/edit`}
              variant="secondary"
              size="xs"
              className="gap-1"
            >
              <Edit2 className="w-3.5 h-3.5" /> Edit
            </LinkButton>
          )}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => void onClone()}
            // Clone is a create (POST, `dashboards:write` at the route); `can()`
            // also reports false under read-only impersonation.
            loading={cloning}
            disabledReason={canClone ? undefined : (isReadOnly ? READ_ONLY_REASON : 'Requires dashboards:write')}
            className="gap-1"
          >
            <Copy className="w-3.5 h-3.5" /> Clone
          </Button>
          {mightEdit && (
            <Button
              variant="danger-outline"
              size="xs"
              onClick={() => dashboard && del.open(dashboard)}
              className="gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </Button>
          )}
        </div>
      }
    >
      {/* deep-link filter banner. Lets the user see and clear the
          URL-param filters that arrived from registry-audit-link.ts (or any
          other deep-link helper) so they aren't confused by a partially-
          populated log panel. */}
      {hasFilter && (
        <div className="mb-4 flex items-center gap-2 px-3 py-2 rounded border border-info-border bg-info-bg text-xs">
          <span className="text-info-strong font-medium">Filtered by:</span>
          {urlFilters.event && <span className="font-mono text-info-strong">event={urlFilters.event}</span>}
          {urlFilters.actor && <span className="font-mono text-info-strong">actor={urlFilters.actor}</span>}
          {urlFilters.requestId && <span className="font-mono text-info-strong">requestId={urlFilters.requestId}</span>}
          <Button
            variant="link"
            onClick={() => applyLogFilters({})}
            className="ml-auto text-info-strong"
          >
            Clear
          </Button>
        </div>
      )}
      {dashboard.panels.some(isLogsPanel) && (
        <LogFilterForm value={urlFilters} onApply={applyLogFilters} />
      )}
      {dashboard.panels.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title="No panels yet"
          description="This dashboard has no panels."
          action={mightEdit ? <LinkButton href={`/dashboard/observability/${dashboard.id}/edit`} variant="secondary" size="sm">Add panels</LinkButton> : undefined}
        />
      ) : (
        // Read-side: panel positions come from saved layoutJson when
        // present; dashboards without saved coords fall back to
        // span-derived defaults inside DashboardLayoutGrid.buildLayout.
        // Drag/resize disabled here -- edits happen on /edit. Lazy-loaded grid lib.
        // Every panel reads through DashboardQueryProvider: ONE batched request
        // per refresh tick (one apiCalls), not one per panel.
        <ObservabilityHealthProvider>
          <DashboardQueryProvider range={range}>
            <ObservabilityDegradedBanner />
            <div ref={gridContainerRef}>
              <DashboardLayoutGrid
                panels={dashboard.panels.map((p) => ({ id: `p-${p.position}`, title: p.title, span: p.span }))}
                layoutJson={dashboard.layoutJson}
                renderPanel={(_panel, i) => {
                  const panel = dashboard.panels[i];
                  return panel ? <PanelRenderer panel={panel} urlFilters={urlFilters} /> : null;
                }}
                width={gridWidth}
                readOnly
              />
            </div>
          </DashboardQueryProvider>
        </ObservabilityHealthProvider>
      )}

      {del.target && (
        <DeleteConfirmModal
          title="Delete dashboard"
          itemName={del.target.name}
          loading={del.loading}
          onConfirm={() => void del.confirm()}
          onCancel={del.close}
        />
      )}
    </DashboardLayout>
  );
}
