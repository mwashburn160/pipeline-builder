// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import type { Permission } from '@pipeline-builder/api-core/permissions';
import { ScanSearch } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { LoadingSpinner } from '@/components/ui/Loading';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { SectionCard } from '@/components/ui/SectionCard';
import { useToast } from '@/components/ui/Toast';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import type { VulnRescanOutcome, VulnRescanStatus, VulnRescanTrigger } from '@/lib/api/plugin-vulnerability-types';
import { formatError } from '@/lib/constants';
import { EcosystemActionDialog } from './EcosystemActionDialog';

const TRIGGER_LABELS: Record<VulnRescanTrigger, string> = { schedule: 'Scheduled', catch_up: 'Catch-up', manual: 'Run now' };
const OUTCOME: Record<VulnRescanOutcome, { label: string; color: 'green' | 'red' | 'yellow' | 'blue' }> = {
  completed: { label: 'Completed', color: 'green' },
  failed: { label: 'Failed', color: 'red' },
  stale_db: { label: 'DB too old', color: 'yellow' },
  running: { label: 'Running', color: 'blue' },
};

/** An instant in the viewer's own time zone, with its exact value in `dateTime`. */
function LocalTime({ value, testId }: { value: string; testId?: string }) {
  return <time dateTime={value} data-testid={testId}>{new Date(value).toLocaleString()}</time>;
}

/**
 * The scheduled vulnerability rescan (system org + `plugins:moderate` + aal2):
 * its schedule and zone, the next run in the viewer's time zone, the pass in
 * progress, a queued Run now and the last 10 passes — and Run now itself,
 * behind a step-up (the step-up dialog is the confirmation). The server takes
 * at most one Run now per 15 minutes; a refusal says when the next is allowed.
 */
export function VulnRescanPanel({ can }: { can: (permission: Permission) => boolean }) {
  const toast = useToast();
  const mayModerate = can('plugins:moderate');
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const read = useFetch<VulnRescanStatus>(async (signal) => {
    const res = await api.getVulnRescanStatus({ signal });
    if (!res.success || !res.data) throw new Error(res.message || 'Failed to load the rescan status');
    return res.data;
  }, []);
  const s = read.data;

  const runNow = async (_reason: string, token?: string) => {
    setRefusal(null);
    try {
      const res = await api.requestVulnRescan(token);
      toast.success(res.data?.runningNow ? 'Rescan queued — it starts when the pass in progress ends' : 'Rescan queued — it starts within a minute');
    } catch (err) {
      // A 429 says when the next Run now is allowed; keep that on the card too.
      setRefusal(formatError(err, 'The rescan could not be queued'));
      void read.refetch();
      throw err;
    }
    void read.refetch();
  };

  const runDisabledReason = !mayModerate ? 'Requires plugins:moderate'
    : s && !s.enabled ? 'The rescan is switched off (PLUGIN_RESCAN_ENABLED=false)'
      : s?.pending ? 'A Run now is already queued'
        : s?.nextRequestAllowedAt ? `The next Run now is allowed at ${new Date(s.nextRequestAllowedAt).toLocaleTimeString()}`
          : null;

  return (
    <SectionCard
      title="Scheduled rescan"
      icon={ScanSearch}
      description="Every image plugin is rescanned against the latest vulnerability data on this schedule. Run now starts a pass straight away."
    >
      {read.loading && !s && <LoadingSpinner />}
      {read.error && <RetryError message={formatError(read.error, 'Failed to load the rescan status')} onRetry={read.refetch} />}
      {s && (
        <div className="space-y-3 text-sm">
          {!s.enabled && <Callout variant="warning">The rescan is switched off (PLUGIN_RESCAN_ENABLED=false): stored versions are not being rescanned.</Callout>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-fg-muted">Schedule</dt>
            <dd><code className="font-mono">{s.schedule}</code> <span className="text-fg-muted">({s.timeZone})</span></dd>
            {s.nextRunAt && (
              <>
                <dt className="text-fg-muted">Next run</dt>
                <dd><LocalTime value={s.nextRunAt} testId="rescan-next-run" /> <span className="text-fg-muted">(<RelativeTime value={s.nextRunAt} live />)</span></dd>
              </>
            )}
          </dl>
          {s.running && (
            <p data-testid="rescan-running" className="flex items-center gap-2">
              <LoadingSpinner size="sm" />
              {TRIGGER_LABELS[s.running.trigger]} pass running since <LocalTime value={s.running.startedAt} /> (<RelativeTime value={s.running.startedAt} live />)
            </p>
          )}
          {s.pending && (
            <p data-testid="rescan-pending" className="text-fg-muted">
              A Run now is queued (<RelativeTime value={s.pending.requestedAt} />){s.running ? ' — it starts when the pass in progress ends.' : ' — it starts within a minute.'}
            </p>
          )}
          <div>
            <Button
              variant="secondary"
              className="text-xs"
              onClick={() => setConfirming(true)}
              disabled={!!runDisabledReason}
              title={runDisabledReason ?? 'Start a rescan pass now'}
            >
              Run now
            </Button>
          </div>
          {refusal && <Callout variant="danger">Not queued: {refusal}</Callout>}
          {s.runs.length === 0 ? (
            <p className="text-fg-subtle">No passes yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs" aria-label="Recent rescan passes">
                <thead className="text-left text-fg-muted">
                  <tr><th className="py-1 pr-3">Started</th><th className="pr-3">Trigger</th><th className="pr-3">Outcome</th><th className="pr-3">Rescanned</th><th className="pr-3">New Critical/High</th><th>Flagged</th></tr>
                </thead>
                <tbody className="divide-y divide-default">
                  {s.runs.map((r) => (
                    <tr key={r.id} className="align-top">
                      <td className="py-1 pr-3"><LocalTime value={r.startedAt} /></td>
                      <td className="pr-3">{TRIGGER_LABELS[r.trigger]}</td>
                      <td className="pr-3">
                        <Badge color={OUTCOME[r.outcome].color}>{OUTCOME[r.outcome].label}</Badge>
                        {r.error && <p className="mt-1 text-fg-muted">{r.error}</p>}
                        {r.retryAt && r.outcome !== 'completed' && <p className="text-fg-subtle">retry <RelativeTime value={r.retryAt} /></p>}
                      </td>
                      <td className="pr-3">{r.rescanned !== null && r.total !== null ? `${r.rescanned} / ${r.total}` : '—'}</td>
                      <td className="pr-3">{r.newCriticalOrHigh ?? '—'}</td>
                      <td>{r.flagged ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {confirming && (
        <EcosystemActionDialog
          title="Run a vulnerability rescan now"
          action="Rescan every image plugin now"
          details={<p className="text-sm text-fg-muted">The next tick (within a minute) starts a full pass — or, when one is running, the pass after it. At most one Run now per 15 minutes.</p>}
          stepUp
          onSubmit={runNow}
          onClose={() => setConfirming(false)}
        />
      )}
    </SectionCard>
  );
}
