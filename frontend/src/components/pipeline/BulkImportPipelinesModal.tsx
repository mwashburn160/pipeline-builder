// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { Modal } from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/Textarea';
import { useToast } from '@/components/ui/Toast';
import { useMutation } from '@/hooks/useMutation';
import { VulnWarningList } from '@/components/plugin/VulnSeverity';
import api from '@/lib/api';
import { ApiError } from '@/lib/api/errors';
import { invalidate } from '@/lib/api-cache';
import type { BulkCreateResult, BulkPipelineSpec } from '@/lib/api/domains/pipelines';

/**
 * Parse the pasted import text: a bare JSON array of pipeline specs, or a
 * `{ "pipelines": [...] }` envelope (whichever shape the user exported).
 * Returns the specs, or the message to show.
 */
export function parseBulkPipelineSpecs(text: string): { specs: BulkPipelineSpec[] } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: 'Invalid JSON. Paste a valid JSON array of pipeline specs.' };
  }
  const arr = Array.isArray(parsed) ? parsed : ((parsed as { pipelines?: unknown } | null)?.pipelines ?? null);
  if (!Array.isArray(arr) || arr.length === 0) {
    return { error: 'Provide a non-empty JSON array of pipeline specs (or a { "pipelines": [...] } object).' };
  }
  return { specs: arr as BulkPipelineSpec[] };
}

/**
 * The per-item outcomes carried by a bulk create that saved NOTHING. The server
 * answers that case 422 (201 = all saved, 207 = some failed), with the same
 * per-item body in the error envelope's `details` — so the request throws, and
 * the outcomes are read back here instead of being lost behind a generic error.
 */
export function bulkResultFromError(err: unknown): BulkCreateResult | null {
  if (!(err instanceof ApiError) || err.statusCode !== 422) return null;
  const details = err.details as Partial<BulkCreateResult> | undefined;
  return details && Array.isArray(details.errors) && Array.isArray(details.items)
    ? details as BulkCreateResult
    : null;
}

/**
 * Bulk-create pipelines from pasted JSON (`POST /pipelines/bulk/create`,
 * `bulk_operations` feature). Reports per-item outcomes so a partial success is
 * surfaced, not masked; drops the shared pipeline cache and tells the caller
 * whenever anything was written.
 */
export default function BulkImportPipelinesModal({ onClose, onImported }: {
  onClose: () => void;
  /** Called after a request that created or updated at least one pipeline. */
  onImported: () => void;
}) {
  const uid = useId();
  const toast = useToast();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkCreateResult | null>(null);

  const importMutation = useMutation({
    fn: async (specs: BulkPipelineSpec[]) => {
      try {
        return await api.bulkCreatePipelines(specs);
      } catch (err) {
        // Every spec refused is a RESULT (per-item reasons), not a banner error.
        const allFailed = bulkResultFromError(err);
        if (!allFailed) throw err;
        setResult(allFailed);
        toast.error(`0 created, ${allFailed.failed} failed`);
        return null;
      }
    },
    errorFallback: 'Bulk create failed',
    onSuccess: (res) => {
      if (!res) return;
      if (res.success && res.data) {
        setResult(res.data);
        invalidate.pipelines();
        onImported();
        const { created, updated, failed } = res.data;
        const warned = res.data.items.filter((i) => (i.pluginWarnings?.length ?? 0) > 0).length;
        if (failed === 0) {
          toast.success(`${created} created${updated > 0 ? `, ${updated} updated` : ''}${warned > 0 ? ` — ${warned} with plugin warnings` : ''}`);
        } else {
          toast.error(`${created} created, ${failed} failed`);
        }
      } else {
        setError(res.message || 'Bulk create failed');
      }
    },
    onError: (_err, message) => setError(message),
  });
  const creating = importMutation.pending;

  const handleImport = async () => {
    setError(null);
    setResult(null);
    const parsed = parseBulkPipelineSpecs(text);
    if ('error' in parsed) {
      setError(parsed.error);
      return;
    }

    await importMutation.run(parsed.specs);
  };

  return (
    <Modal
      title="Bulk import pipelines"
      onClose={() => creating ? undefined : onClose()}
      maxWidth="max-w-2xl"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={creating}>
            Close
          </Button>
          <Button onClick={handleImport} disabled={creating || !text.trim()}>
            {creating ? 'Importing…' : 'Import'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">
          Paste a JSON array of pipeline specs (each with <code className="font-mono">project</code> and <code className="font-mono">props</code>; optional <code className="font-mono">pipelineName</code>, <code className="font-mono">description</code>, <code className="font-mono">keywords</code>, <code className="font-mono">visibility</code>). The organization is set for you (your organization&apos;s pipeline name); a spec naming a different one fails. A <code className="font-mono">{'{ "pipelines": [...] }'}</code> wrapper is also accepted.
        </p>
        <label className="label" htmlFor={`${uid}-specs`}>Pipeline specs (JSON)</label>
        <Textarea
          id={`${uid}-specs`}
          value={text}
          onChange={(e) => { setText(e.target.value); setError(null); }}
          placeholder={'[\n  { "project": "web", "props": { /* BuilderProps */ } }\n]'}
          rows={12}
          className="font-mono text-xs w-full"
          disabled={creating}
          spellCheck={false}
        />
        {error && (
          <ErrorAlert message={error} />
        )}
        {result && (
          <div className="rounded-lg bg-surface-muted border border-default p-3 space-y-2">
            <div className="flex flex-wrap gap-2">
              <Badge color="green">{result.created} created</Badge>
              {result.updated > 0 && <Badge color="blue">{result.updated} updated</Badge>}
              {result.failed > 0 && <Badge color="red">{result.failed} failed</Badge>}
            </div>
            {result.errors.length > 0 && (
              <ul className="text-xs text-danger space-y-1 max-h-40 overflow-y-auto">
                {result.errors.map((e) => (
                  <li key={e.index}>
                    <span className="font-mono">#{e.index}</span>: {e.error}
                  </li>
                ))}
              </ul>
            )}
            {/* Severity-graded plugin warnings per created pipeline — never a refusal. */}
            {result.items.some((i) => (i.pluginWarnings?.length ?? 0) > 0) && (
              <div className="space-y-2 max-h-56 overflow-y-auto" data-testid="bulk-plugin-warnings">
                <p className="text-xs font-medium text-fg">Plugin warnings (the pipelines were saved; vulnerabilities never block one):</p>
                {result.items.filter((i) => (i.pluginWarnings?.length ?? 0) > 0).map((i) => (
                  <div key={i.index}>
                    <p className="font-mono text-xs text-fg-muted">#{i.index}{i.id ? ` · ${i.id}` : ''}</p>
                    <VulnWarningList warnings={i.pluginWarnings ?? []} showStep label={`Plugin warnings for item ${i.index}`} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
