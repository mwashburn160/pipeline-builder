// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { BuildsTabs } from '@/components/ui/BuildsTabs';
import { LoadingPage, LoadingSpinner } from '@/components/ui/Loading';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { RetryError } from '@/components/ui/RetryError';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useFetch } from '@/hooks/useFetch';
import { AccessDenied } from '@/components/ui/AccessDenied';
import api from '@/lib/api';
import { downloadCsv, datedFilename } from '@/lib/csv-export';
import { CheckCircle2, Download } from 'lucide-react';
import { formatError } from '@/lib/constants';
import type { BuildTriageCategory } from '@pipeline-builder/api-core/build-catalog';

interface TriageSample {
  id: string | number;
  pluginName: string | null;
  version: string | null;
  error: string | null;
  failedAt: string | null;
  source: 'queue' | 'dlq';
}
interface TriageGroup {
  category: BuildTriageCategory;
  count: number;
  pluginNames: string[];
  samples: TriageSample[];
}

/**
 * The nine failure categories, each with its own tint.
 *
 * This is a CATEGORICAL palette — nine values that have to stay distinguishable
 * from one another — not a severity scale, so it stays on the raw Tailwind
 * palette for the same reason chart series colours do (see globals.css). The
 * token set is brand plus success/warning/danger/info: four hues cannot carry
 * nine categories, and mapping only the four that happen to fit would leave the
 * legend half-tokenised and visually inconsistent.
 */
interface CategoryMeta { label: string; hint: string; color: string }

const OTHER_CATEGORY: CategoryMeta = { label: 'Other', hint: 'Uncategorized failure — open a sample for the raw error', color: 'bg-gray-50 border-default text-fg dark:bg-gray-800/40' };

const CATEGORY_LABELS = {
  'docker-build': { label: 'Docker build', hint: 'Dockerfile or image build failed — check Dockerfile syntax / base-image pulls', color: 'bg-danger-bg border-danger-border text-danger-strong' },
  'template': { label: 'Template resolution', hint: 'Plugin templates reference missing metadata/vars — run `pipeline-manager template validate`', color: 'bg-warning-bg border-warning-border text-warning-strong' },
  'quota': { label: 'Quota exceeded', hint: 'Org hit plugin / build quota — raise limit or reduce concurrency', color: 'bg-purple-50 border-purple-200 text-purple-800 dark:bg-purple-900/20 dark:border-purple-800 dark:text-purple-200' },
  'timeout': { label: 'Timeout', hint: 'Build exceeded configured timeout — bump timeout in plugin-spec or investigate hangs', color: 'bg-info-bg border-info-border text-info-strong' },
  'auth-secrets': { label: 'Auth / Secrets', hint: 'Missing or invalid secret — check secrets yaml in plugin-spec and Secrets Manager path', color: 'bg-danger-bg border-danger-border text-danger-strong' },
  'network': { label: 'Network', hint: 'DNS / connect failure — check platform URL, DNS, outbound egress', color: 'bg-indigo-50 border-indigo-200 text-indigo-800 dark:bg-indigo-900/20 dark:border-indigo-800 dark:text-indigo-200' },
  'validation': { label: 'Validation', hint: 'Plugin spec failed validation — missing required fields or bad schema', color: 'bg-warning-bg border-warning-border text-warning-strong' },
  'other': OTHER_CATEGORY,
  'unknown': { label: 'Unknown', hint: 'No error message captured on the job', color: 'bg-gray-50 border-default text-fg dark:bg-gray-800/40' },
} satisfies Record<BuildTriageCategory, CategoryMeta>;

export default function TriagePage() {
  /**
   * A TENANT surface, not a sysadmin one — which the page used to get wrong in
   * the way that matters most.
   *
   * `GET /plugins/queue/triage` is gated on `plugins:write` and ORG-SCOPED: a
   * non-superadmin sees only failures whose job belongs to their own org, with
   * the server's cache key scoped by visibility so the cross-org view cannot
   * leak into it. The nav entry says `plugins:write` accordingly — and
   * `plugins:write` is in the MEMBER bundle, so every org member can reach this
   * page from the command palette.
   *
   * The body, meanwhile, returned `<LoadingPage />` forever to anyone without
   * the superadmin flag: a spinner that never resolves, for the entire audience
   * the route was written for. It gates on the permission now. The one genuinely
   * flag-shaped thing here is the BREADTH of the data, and the server decides
   * that on its own.
   */
  const { accessDenied, isReady, can } = useAuthGuard();
  const canTriage = can('plugins:write');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [replaying, setReplaying] = useState<Set<string | number>>(new Set());
  // Per-job replay outcome, keyed by job id — a single shared message would be
  // overwritten when a second job is replayed, hiding the first's result during a
  // bulk triage session.
  const [replayMsgs, setReplayMsgs] = useState<Map<string | number, { text: string; isError: boolean }>>(new Map());
  // DLQ jobs already re-enqueued. The server memoizes the triage read for a few
  // seconds, so the refresh after a replay can still list the sample — and its
  // source job is gone, so a second Replay would only answer "not found".
  const [replayed, setReplayed] = useState<Set<string | number>>(new Set());

  const enabled = isReady && canTriage;
  const { data, loading, error, refetch: load } = useFetch<{ groups: TriageGroup[]; totalFailed: number } | null>(
    async () => {
      if (!enabled) return null;
      const res = await api.getQueueTriage({ samples: '5' });
      const payload = res.success ? res.data : null;
      if (!payload) throw new Error('Unexpected response shape');
      return { groups: payload.groups, totalFailed: payload.totalFailed };
    },
    [enabled],
  );
  const groups = data?.groups ?? [];
  const totalFailed = data?.totalFailed ?? 0;

  function toggle(category: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  function setReplayMsg(jobId: string | number, entry: { text: string; isError: boolean } | null): void {
    setReplayMsgs(prev => {
      const next = new Map(prev);
      if (entry) next.set(jobId, entry); else next.delete(jobId);
      return next;
    });
  }

  async function handleReplay(jobId: string | number): Promise<void> {
    setReplaying(prev => new Set(prev).add(jobId));
    setReplayMsg(jobId, null);
    try {
      const res = await api.replayDlqJob(String(jobId));
      const newJobId = res.data?.newJobId ?? '?';
      setReplayMsg(jobId, { text: `Re-enqueued as job ${newJobId}`, isError: false });
      setReplayed(prev => new Set(prev).add(jobId));
      // Refresh so the replayed sample disappears.
      void load();
    } catch (err) {
      setReplayMsg(jobId, { text: formatError(err), isError: true });
    } finally {
      setReplaying(prev => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    }
  }

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady) return <LoadingPage />;

  return (
    <DashboardLayout
      title="Builds"
      subtitle={`${totalFailed} failed build${totalFailed === 1 ? '' : 's'} grouped by category`}
      actions={
        <div className="flex items-center gap-2">
          {/* Flatten the grouped samples into a single CSV — one row per
              failure sample. Operators correlating triage with external
              tickets want the raw rows, not the category roll-up. */}
          <Button
            variant="secondary"
            onClick={() => downloadCsv(
              groups.flatMap((g) =>
                g.samples.map((s) => ({
                  category: g.category,
                  pluginName: s.pluginName ?? '',
                  version: s.version ?? '',
                  error: s.error ?? '',
                  failedAt: s.failedAt ?? '',
                  source: s.source,
                  jobId: String(s.id),
                })),
              ),
              ['category', 'pluginName', 'version', 'error', 'failedAt', 'source', 'jobId'],
              datedFilename('triage'),
            )}
            className="inline-flex items-center gap-1"
            disabled={groups.length === 0}
            title="Export failure samples as CSV"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </Button>
          <Button
            variant="secondary"
            onClick={load}
            disabled={loading}
          >
            {loading ? 'Loading…' : 'Refresh'}
          </Button>
        </div>
      }
    >
      <div className="max-w-6xl mx-auto px-4 py-6">
        <BuildsTabs active="failed" />
        {error && <RetryError message={`Failed to load triage data: ${formatError(error)}`} onRetry={load} className="mb-4" />}

        {loading && groups.length === 0 && !error && (
          <div className="flex justify-center py-12">
            <LoadingSpinner />
          </div>
        )}

        {!loading && data && groups.length === 0 && !error && (
          <EmptyState icon={CheckCircle2} title="No failed builds" description="Everything's green — no failures in the build queue or the dead-letter queue." />
        )}

        <div className="space-y-3">
          {groups.map(g => {
            const meta = CATEGORY_LABELS[g.category] ?? OTHER_CATEGORY;
            const isOpen = expanded.has(g.category);
            return (
              <div key={g.category} className={`border rounded-lg ${meta.color}`}>
                <button
                  onClick={() => toggle(g.category)}
                  className="w-full px-4 py-3 text-left flex items-center justify-between"
                >
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold">{meta.label}</span>
                    <span className="text-xs opacity-70">{g.count} failure{g.count === 1 ? '' : 's'}</span>
                    <span className="text-xs opacity-60">
                      • {g.pluginNames.length} plugin{g.pluginNames.length === 1 ? '' : 's'} affected
                    </span>
                  </div>
                  <span className="text-xs">{isOpen ? '▼' : '▶'}</span>
                </button>
                {isOpen && (
                  <div className="px-4 pb-4">
                    <p className="text-xs opacity-80 mb-3">💡 {meta.hint}</p>
                    {g.pluginNames.length > 0 && (
                      <div className="mb-3 flex flex-wrap gap-1">
                        {g.pluginNames.map(n => (
                          <span key={n} className="inline-block px-2 py-0.5 text-xs rounded bg-surface/60 border border-current/20">
                            {n}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="space-y-2">
                      {g.samples.map(s => {
                        const isReplaying = replaying.has(s.id);
                        const msg = replayMsgs.get(s.id) ?? null;
                        return (
                          <div key={`${s.source}-${s.id}`} className="p-2 bg-surface/50 rounded border border-current/20 text-xs font-mono">
                            <div className="flex items-center justify-between mb-1 text-2xs uppercase tracking-wider opacity-60">
                              <span>
                                {s.pluginName ?? 'unknown plugin'} • {s.source}
                              </span>
                              <div className="flex items-center gap-2">
                                {s.failedAt && <RelativeTime value={s.failedAt} />}
                                {s.source === 'dlq' && !replayed.has(s.id) && (
                                  <button
                                    type="button"
                                    onClick={() => void handleReplay(s.id)}
                                    disabled={isReplaying}
                                    className="px-2 py-0.5 text-2xs uppercase tracking-wider rounded bg-brand-solid text-white hover:bg-brand-solid-strong disabled:opacity-50 disabled:cursor-not-allowed"
                                    title="Re-enqueue this DLQ job onto the main build queue"
                                  >
                                    {isReplaying ? 'Replaying…' : 'Replay'}
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="whitespace-pre-wrap break-words">
                              {s.error ?? '(no error message captured)'}
                            </div>
                            {msg && (
                              <div className={`mt-1 text-2xs ${msg.isError ? 'text-danger' : 'text-success'}`}>
                                {msg.text}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </DashboardLayout>
  );
}
