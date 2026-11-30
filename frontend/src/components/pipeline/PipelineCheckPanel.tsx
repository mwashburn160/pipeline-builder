// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create modal's automatic Check (`POST /pipelines/validate`, see
 * `usePipelineCheck`): the problems that would refuse the create, the
 * warnings, what the config builds, and whether its project's slot is free —
 * plus the generator's own validation warnings and the problems the tab itself
 * knows of (plugins a from-URL draft references that the org lacks).
 */

import Link from 'next/link';
import { AlertTriangle, CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import type { PipelineCheckState } from '@/hooks/usePipelineCheck';
import type { PipelineCheckFinding } from '@pipeline-builder/api-core/pipeline-naming';
import type { PipelineValidationReport } from '@/types/pipeline-validation';

/** The slot finding the review shows next to the Project field. */
export type SlotStatus =
  | { kind: 'taken'; pipelineId: string; pipelineName?: string }
  | { kind: 'deleted'; pipelineId?: string }
  | { kind: 'collision'; pipelineId?: string; existingProject?: string };

const SLOT_CODES = new Set(['PIPELINE_ALREADY_EXISTS', 'PIPELINE_PROJECT_COLLISION']);

function codeOf(f: PipelineCheckFinding): string | undefined {
  const code = f.details?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Whether the project's slot is already held, from a report. */
export function slotStatusOf(report: PipelineValidationReport | null): SlotStatus | null {
  if (!report) return null;
  const collision = report.problems.find((p) => codeOf(p) === 'PIPELINE_PROJECT_COLLISION');
  if (collision) {
    const { pipelineId, existingProject } = collision.details ?? {};
    return {
      kind: 'collision',
      ...(typeof pipelineId === 'string' ? { pipelineId } : {}),
      ...(typeof existingProject === 'string' ? { existingProject } : {}),
    };
  }
  const slot = report.slot;
  if (!slot?.taken || !slot.pipelineId) return null;
  if (slot.deleted) return { kind: 'deleted', pipelineId: slot.pipelineId };
  return { kind: 'taken', pipelineId: slot.pipelineId, ...(slot.pipelineName ? { pipelineName: slot.pipelineName } : {}) };
}

/**
 * Whether Create (and Create and deploy) must wait: the report says the create
 * would be refused, the slot is held (a create there is refused too), or the
 * tab knows of a problem. A check that is still running or could not run does
 * not block — the create itself re-runs every check.
 */
export function checkBlocksCreate(check: PipelineCheckState, tabProblems: readonly string[] = []): boolean {
  if (tabProblems.length > 0) return true;
  if (!check.report) return false;
  return !check.report.valid || slotStatusOf(check.report) !== null;
}

/** "A pipeline for <project> already exists — Open it / Use a different project name". */
export function SlotStatusLine({ slot, project, onUseDifferentName }: {
  slot: SlotStatus;
  project: string;
  onUseDifferentName?: () => void;
}) {
  const other = onUseDifferentName && (
    <button type="button" onClick={onUseDifferentName} className="underline hover:no-underline">Use a different project name</button>
  );
  const open = (id: string | undefined) => (id
    ? <Link href={`/dashboard/pipelines/${encodeURIComponent(id)}`} className="underline hover:no-underline">Open it</Link>
    : null);
  return (
    <p role="alert" data-testid="slot-status" className="text-xs text-danger mt-1">
      {slot.kind === 'taken' && <>A pipeline for <strong>{project}</strong> already exists — {open(slot.pipelineId)}{other ? <> / {other}</> : null}</>}
      {slot.kind === 'deleted' && <>A deleted pipeline still holds <strong>{project}</strong> — restore or purge it under Pipelines → Recently deleted{other ? <> / {other}</> : null}</>}
      {slot.kind === 'collision' && <>
        <strong>{project}</strong> maps to the same pipeline as {slot.existingProject ? <>the existing project <strong>{slot.existingProject}</strong></> : 'an existing project'} — {open(slot.pipelineId)}{other ? <> / {other}</> : null}
      </>}
    </p>
  );
}

function FindingRow({ finding, tone }: { finding: { message: string }; tone: 'problem' | 'warning' }) {
  const Icon = tone === 'problem' ? XCircle : AlertTriangle;
  return (
    <li className="flex items-start gap-2">
      <Icon aria-hidden className={`w-4 h-4 mt-0.5 shrink-0 ${tone === 'problem' ? 'text-danger' : 'text-warning'}`} />
      <span className="text-sm text-fg-muted">{finding.message}</span>
    </li>
  );
}

/** What the config builds: stages in order with their plugins. */
function PreviewSummary({ report }: { report: PipelineValidationReport }) {
  const preview = report.preview;
  if (!preview) return null;
  return (
    <div className="mt-3 text-xs text-fg-muted space-y-1" data-testid="check-preview">
      <p>
        <span className="font-medium">Stages:</span>{' '}
        {preview.stages.length > 0
          ? preview.stages.map((s) => `${s.stageName} (${s.steps.length} step${s.steps.length === 1 ? '' : 's'})`).join(' → ')
          : 'none — the pipeline only synthesizes itself'}
      </p>
      {preview.plugins.length > 0 && <p><span className="font-medium">Plugins:</span> {preview.plugins.join(', ')}</p>}
      {preview.iam.callerSupplied && <p><span className="font-medium">IAM role:</span> {preview.iam.roleRef ?? preview.iam.roleType}</p>}
    </div>
  );
}

/** The Check, for a draft. `showSlot` false when the review shows the slot beside its Project field. */
export function PipelineCheckPanel({ check, generatorWarnings = [], tabProblems = [], project, showSlot = true, onUseDifferentName }: {
  check: PipelineCheckState;
  generatorWarnings?: readonly string[];
  tabProblems?: readonly string[];
  project: string;
  showSlot?: boolean;
  onUseDifferentName?: () => void;
}) {
  const { report, checking, unavailable } = check;
  // The slot finding is shown as the slot line, not repeated as a warning.
  const problems = (report?.problems ?? []).filter((p) => !SLOT_CODES.has(codeOf(p) ?? ''));
  const warnings = (report?.warnings ?? []).filter((w) => !SLOT_CODES.has(codeOf(w) ?? ''));
  const slot = slotStatusOf(report);
  const blocking = problems.length + tabProblems.length + (slot ? 1 : 0);

  let headline: React.ReactNode;
  if (checking) headline = <><LoadingSpinner size="sm" label={null} /> Checking the configuration…</>;
  else if (unavailable) headline = <><AlertTriangle aria-hidden className="w-4 h-4 text-warning" /> The check could not run ({unavailable}). Creating still runs every check.</>;
  else if (!report) headline = null;
  else if (blocking > 0) headline = <><XCircle aria-hidden className="w-4 h-4 text-danger" /> {blocking} problem{blocking === 1 ? '' : 's'} to fix before creating</>;
  else headline = <><CheckCircle2 aria-hidden className="w-4 h-4 text-success" /> Ready to create</>;

  return (
    <section aria-label="Check" data-testid="pipeline-check" className="rounded-xl border border-default bg-surface-muted p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <ShieldCheck aria-hidden className="w-4 h-4" />
        <span>Check</span>
      </div>
      {headline && <p role="status" className="mt-2 flex items-center gap-2 text-sm text-fg-muted">{headline}</p>}
      {showSlot && slot && <SlotStatusLine slot={slot} project={project} onUseDifferentName={onUseDifferentName} />}
      {(problems.length > 0 || tabProblems.length > 0) && (
        <ul className="mt-2 space-y-1" aria-label="Problems">
          {tabProblems.map((m) => <FindingRow key={`t-${m}`} finding={{ message: m }} tone="problem" />)}
          {problems.map((p, i) => <FindingRow key={`p-${i}`} finding={p} tone="problem" />)}
        </ul>
      )}
      {(warnings.length > 0 || generatorWarnings.length > 0) && (
        <ul className="mt-2 space-y-1" aria-label="Warnings">
          {warnings.map((w, i) => <FindingRow key={`w-${i}`} finding={w} tone="warning" />)}
          {generatorWarnings.map((w) => <FindingRow key={`g-${w}`} finding={{ message: `Generator: ${w}` }} tone="warning" />)}
        </ul>
      )}
      {report && <PreviewSummary report={report} />}
    </section>
  );
}
