// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The review half of the two AI pipeline-create modes (from a Git URL, from a
 * prompt): the streaming progress banner, the project override (checked as it
 * is typed) beside the read-only organization (the org's pipeline identity —
 * the server refuses any other), the plugin review (swap any AI-selected
 * plugin, or remove a step or a whole stage with Undo) and the generated-JSON
 * preview. `useGeneratedProps` carries the matching logic — rewriting a plugin
 * reference, removing a step or stage, and applying the project and the
 * identity to what the modal submits.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, FileJson, Plug, Trash2, Wand2 } from 'lucide-react';
import { type BuilderProps, type GeneratedPluginRef, asGeneratedStages, asGeneratedSynth } from '@/types';
import { LoadingSpinner } from '@/components/ui/Loading';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import PluginNameCombobox from '@/components/pipeline/editors/PluginNameCombobox';
import { applyPluginPick, pickName, type PluginPick } from '@/lib/plugin-installs';
import { AI_MAX_PROMPT_LENGTH, formatJSON } from '@/lib/constants';
import { Button } from '@/components/ui/Button';
import { PipelineCheckPanel, SlotStatusLine, slotStatusOf } from '@/components/pipeline/PipelineCheckPanel';
import type { PipelineCheckState } from '@/hooks/usePipelineCheck';
import { applySourceOverrides, type SourceOverrides } from '@/lib/pipeline-source-draft';
import { projectFieldError } from '@/lib/pipeline-naming';
import { removeStage, removeStep, REMOVAL_UNDO_MS, stepName } from '@/lib/draft-stages';

type PluginChange = (path: string, pluginName: string, pick: PluginPick | null) => void;

/** The last removal, while it can still be undone (what the "Removed … · Undo" notice shows). */
interface PendingRemoval {
  message: string;
}

/** A removal with the draft before it (what Undo restores) and the draft it made. */
interface Removal extends PendingRemoval {
  previous: BuilderProps;
  after: BuilderProps;
}

interface GeneratedPropsState {
  generatedProps: BuilderProps | null;
  setGeneratedProps: (props: BuilderProps) => void;
  setPreviewJson: (json: string) => void;
  projectOverride: string;
  /** The org's pipeline identity (null until loaded: the generated value, which the server set to it, stays). */
  organization: string | null;
  /** The review's source edits (connection, branch, trigger), applied to what is submitted. */
  sourceOverrides?: SourceOverrides;
}

/**
 * `onPluginChange` rewrites the plugin at `synth` or `stages.<i>.steps.<j>`
 * (typing changes the name; a dropdown pick also rewrites publisher / filter)
 * and re-renders the preview; `withOverrides` is the config to submit, or null
 * before anything was generated; `projectError` is why the project cannot be
 * used (null when it can), which blocks Create.
 *
 * `onRemoveStep` / `onRemoveStage` drop a step (its stage too, when it was the
 * last) or a whole stage; `removal` is the last one while it can be undone and
 * `undoRemoval` puts the draft back exactly as it was. Undo is offered only
 * while the draft is still the one that removal made — any other change (a
 * plugin swap, Refine, a regeneration, a newer removal) retires it, so it can
 * never throw that change away — and for {@link REMOVAL_UNDO_MS} at most.
 */
export function useGeneratedProps({
  generatedProps, setGeneratedProps, setPreviewJson, projectOverride, organization, sourceOverrides,
}: GeneratedPropsState) {
  const onPluginChange = useCallback<PluginChange>((path, pluginName, pick) => {
    if (!generatedProps) return;
    const updated = structuredClone(generatedProps);

    let target: GeneratedPluginRef;
    if (path === 'synth') {
      if (!updated.synth) return;
      target = asGeneratedSynth(updated.synth).plugin;
    } else {
      const [, stageIdx, , stepIdx] = path.split('.');
      const stages = asGeneratedStages(updated.stages);
      const si = Number(stageIdx);
      const stepI = Number(stepIdx);
      if (!stages?.[si]?.steps?.[stepI]) return;
      target = stages[si].steps[stepI].plugin;
    }

    target.name = pluginName;
    if (pick) applyPluginPick(target, pick);

    setGeneratedProps(updated);
    setPreviewJson(formatJSON(updated));
  }, [generatedProps, setGeneratedProps, setPreviewJson]);

  const [lastRemoval, setLastRemoval] = useState<Removal | null>(null);
  const applyRemoval = useCallback((after: BuilderProps | null, message: string) => {
    if (!generatedProps || !after) return;
    setLastRemoval({ message, previous: generatedProps, after });
    setGeneratedProps(after);
    setPreviewJson(formatJSON(after));
  }, [generatedProps, setGeneratedProps, setPreviewJson]);
  const onRemoveStep = useCallback((si: number, stepIdx: number) => {
    const stage = asGeneratedStages(generatedProps?.stages)[si];
    const step = stage?.steps?.[stepIdx];
    if (!generatedProps || !stage || !step) return;
    applyRemoval(removeStep(generatedProps, si, stepIdx), `Removed step ${stepName(step, stepIdx)} from ${stage.stageName}`);
  }, [generatedProps, applyRemoval]);
  const onRemoveStage = useCallback((si: number) => {
    const stage = asGeneratedStages(generatedProps?.stages)[si];
    if (!generatedProps || !stage) return;
    applyRemoval(removeStage(generatedProps, si), `Removed stage ${stage.stageName}`);
  }, [generatedProps, applyRemoval]);

  // Undo only while the draft is still the one the removal made.
  const pending = lastRemoval && lastRemoval.after === generatedProps ? lastRemoval : null;
  useEffect(() => {
    if (!lastRemoval) return undefined;
    const timer = setTimeout(() => setLastRemoval(null), REMOVAL_UNDO_MS);
    return () => clearTimeout(timer);
  }, [lastRemoval]);
  const undoRemoval = useCallback(() => {
    if (!pending) return;
    setLastRemoval(null);
    setGeneratedProps(pending.previous);
    setPreviewJson(formatJSON(pending.previous));
  }, [pending, setGeneratedProps, setPreviewJson]);
  const removal: PendingRemoval | null = pending ? { message: pending.message } : null;

  const overridesKey = JSON.stringify(sourceOverrides ?? {});
  const withOverrides = useCallback((): BuilderProps | null => (generatedProps
    ? applySourceOverrides({
      ...generatedProps,
      project: projectOverride.trim() || generatedProps.project,
      organization: organization ?? generatedProps.organization,
    }, JSON.parse(overridesKey) as SourceOverrides)
    : null), [generatedProps, projectOverride, organization, overridesKey]);

  const project = projectOverride.trim() || generatedProps?.project || '';
  const projectError = generatedProps && project ? projectFieldError(project, organization) : null;

  return { onPluginChange, onRemoveStep, onRemoveStage, removal, undoRemoval, withOverrides, projectError };
}

/** A generated draft's name for "Deploy with": its project (when usable) and explicit pipeline name, else null. */
export function draftNameOf(props: BuilderProps | null, projectError: string | null): { project: string; pipelineName?: string } | null {
  const project = props?.project?.trim() ?? '';
  if (!props || !project || projectError) return null;
  const pipelineName = typeof props.pipelineName === 'string' ? props.pipelineName.trim() : '';
  return { project, ...(pipelineName ? { pipelineName } : {}) };
}

/** A small icon button that removes one step or stage (its accessible name says which). */
function RemoveButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="shrink-0 p-2 rounded-lg text-fg-subtle hover:text-danger-strong hover:bg-danger-bg disabled:opacity-50 disabled:pointer-events-none transition-colors"
    >
      <Trash2 className="w-4 h-4" aria-hidden="true" />
    </button>
  );
}

/**
 * Displays AI-selected plugins with combobox dropdowns for swapping, a Remove
 * button on every step and stage (never on the synth plugin — every pipeline
 * needs one), and the "Removed … · Undo" notice for the last removal.
 */
function PluginReviewSection({ props, onPluginChange, onRemoveStep, onRemoveStage, removal, onUndoRemoval, disabled }: {
  props: BuilderProps;
  onPluginChange: PluginChange;
  onRemoveStep: (si: number, stepIdx: number) => void;
  onRemoveStage: (si: number) => void;
  removal: PendingRemoval | null;
  onUndoRemoval: () => void;
  disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  // The Remove button just pressed is gone with its step: keyboard focus moves to
  // Undo rather than falling to the page (one move per removal, keyed by its message).
  const undoRef = useRef<HTMLButtonElement>(null);
  const removalMessage = removal?.message ?? null;
  useEffect(() => {
    if (removalMessage) undoRef.current?.focus();
  }, [removalMessage]);
  const synth = asGeneratedSynth(props.synth);
  const stages = asGeneratedStages(props.stages);

  return (
    <div className="rounded-xl bg-surface-muted border border-default">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium text-fg-muted hover:bg-surface-muted rounded-xl transition-colors"
      >
        <span className="flex items-center gap-2">
          <Plug className="w-4 h-4 text-fg-muted" />
          Review Plugins
        </span>
        <ChevronDown className={`w-5 h-5 text-fg-subtle transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>
      {/* Always mounted, so a removal is announced as it happens. */}
      <div role="status" className={removal ? 'px-4 pb-3' : undefined}>
        {removal && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-info-bg border border-info-border px-3 py-2">
            <span className="text-sm text-info-strong">{removal.message}</span>
            <Button ref={undoRef} variant="secondary" size="sm" onClick={onUndoRemoval} disabled={disabled}>Undo</Button>
          </div>
        )}
      </div>
      {expanded && (
        <div className="px-4 pb-4 border-t border-default space-y-4">
          <div className="pt-3">
            <PluginNameCombobox
              value={synth?.plugin?.name ?? ''}
              publisher={synth?.plugin?.publisher}
              onChange={(name) => onPluginChange('synth', name, null)}
              onSelectPlugin={(pick) => onPluginChange('synth', pickName(pick), pick)}
              disabled={disabled}
              label="Synth plugin"
            />
          </div>
          {stages.map((stage, si) => (
            <div key={si}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <p className="text-xs font-semibold text-fg-muted">
                  Stage: {stage.stageName}
                </p>
                <RemoveButton label={`Remove stage ${stage.stageName}`} onClick={() => onRemoveStage(si)} disabled={disabled} />
              </div>
              <div className="space-y-3 pl-3">
                {(stage.steps ?? []).map((step, stepIdx) => (
                  <div key={`${si}-${stepIdx}`} className="flex items-end gap-2">
                    <div className="flex-1 min-w-0">
                      <PluginNameCombobox
                        value={step.plugin?.name ?? ''}
                        publisher={step.plugin?.publisher}
                        onChange={(name) => onPluginChange(`stages.${si}.steps.${stepIdx}`, name, null)}
                        onSelectPlugin={(pick) => onPluginChange(`stages.${si}.steps.${stepIdx}`, pickName(pick), pick)}
                        disabled={disabled}
                        label={`Step ${stepIdx + 1} Plugin`}
                      />
                    </div>
                    <RemoveButton
                      label={`Remove step ${stepName(step, stepIdx)} from ${stage.stageName}`}
                      onClick={() => onRemoveStep(si, stepIdx)}
                      disabled={disabled}
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Progress while a generation streams. `role="status"` so a generation that
 * runs for a minute isn't silent to a screen reader; the JSON preview itself
 * stays un-announced (it would read out the whole config as it streams).
 */
export function GenerationProgress({ title, detail }: { title: string; detail: string }) {
  return (
    <div role="status" className="rounded-xl bg-info-bg border border-info-border p-4 flex items-center gap-3">
      <LoadingSpinner size="sm" label={null} />
      <div>
        <p className="text-sm font-medium text-info-strong">{title}</p>
        <p className="text-xs text-info mt-1">{detail}</p>
      </div>
    </div>
  );
}

/** "N stages generated so far", or the patience note before the first one. */
export function stageProgress(stageCount: number): string {
  return stageCount > 0
    ? `Building pipeline — ${stageCount} stage${stageCount > 1 ? 's' : ''} generated so far`
    : 'AI is building your pipeline — this may take a minute with local models';
}

interface GeneratedConfigReviewProps {
  generatedProps: BuilderProps | null;
  /** The draft as it will be submitted (overrides applied) — the settled preview and what Edit JSON moves. */
  draft: BuilderProps | null;
  previewJson: string | null;
  generating: boolean;
  disabled?: boolean;
  projectOverride: string;
  setProjectOverride: (v: string) => void;
  /** The org's pipeline identity, shown read-only (null while it loads). */
  organization: string | null;
  onPluginChange: PluginChange;
  /** Remove step `stepIdx` of stage `si` (the stage too, when it was its last step). */
  onRemoveStep: (si: number, stepIdx: number) => void;
  /** Remove stage `si` and all its steps. */
  onRemoveStage: (si: number) => void;
  /** The last removal while it can be undone (useGeneratedProps' `removal`). */
  removal: PendingRemoval | null;
  onUndoRemoval: () => void;
  /** The tab's Source connection control (the Git URL tab's picker, the prompt tab's ARN field for a codestar draft). */
  sourceConnection?: ReactNode;
  /** The tab's own source fields (the Git URL tab's Branch, Subdirectory and Run on push). */
  sourceFields?: ReactNode;
  /** The automatic Check of this draft (`usePipelineCheck`, run by the modal). */
  check: PipelineCheckState;
  /** The generator's own warnings (the `done` event's `validationWarnings`). */
  generatorWarnings?: readonly string[];
  /** Problems only the tab knows of (e.g. referenced plugins the org lacks); they block Create. */
  tabProblems?: readonly string[];
  /** The last run ended with neither a result nor an error: say so and offer a new run (a FAILED run's error, shown by the tab, offers it instead). */
  incomplete: boolean;
  onRegenerate: () => void;
  /** Move the draft into the Upload tab's JSON editor. */
  onEditJson: () => void;
  /** Refine the draft by an instruction (`previousConfig` = the draft). */
  onRefine: (instruction: string) => void;
  /** Rendered between the plugin review and the preview (e.g. plugin status). */
  children?: ReactNode;
  /** The closing hint under the preview, e.g. "…or regenerate with a different URL." */
  regenerateHint: string;
}

/** "Refine": an instruction that edits the current draft. */
function RefineBox({ onRefine, disabled }: { onRefine: (text: string) => void; disabled?: boolean }) {
  const id = useId();
  const [text, setText] = useState('');
  return (
    <div>
      <label className="label" htmlFor={id}>Refine</label>
      <div className="flex gap-2">
        <Input
          id={id}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { onRefine(text); setText(''); } }}
          placeholder='e.g. "add a lint stage before Test"'
          className="text-sm"
          disabled={disabled}
          maxLength={AI_MAX_PROMPT_LENGTH}
        />
        <Button variant="secondary" onClick={() => { onRefine(text); setText(''); }} disabled={disabled || !text.trim()}>
          <Wand2 className="w-4 h-4 mr-1" />
          Refine
        </Button>
      </div>
      <p className="text-xs text-fg-subtle mt-1">Changes this draft (uses one AI call). Your source connection, branch and trigger are kept.</p>
    </div>
  );
}

/** Overrides, the source, the plugin review, the Check and the generated-JSON preview. */
export function GeneratedConfigReview({
  generatedProps, draft, previewJson, generating, disabled,
  projectOverride, setProjectOverride, organization,
  onPluginChange, onRemoveStep, onRemoveStage, removal, onUndoRemoval, sourceConnection, sourceFields,
  check, generatorWarnings = [], tabProblems = [], incomplete, onRegenerate, onEditJson, onRefine,
  children, regenerateHint,
}: GeneratedConfigReviewProps) {
  const uid = useId();
  const projectRef = useRef<HTMLInputElement>(null);
  const locked = disabled || generating;
  const projectError = projectOverride.trim() ? projectFieldError(projectOverride.trim(), organization) ?? undefined : undefined;
  const slot = slotStatusOf(check.report);
  const project = projectOverride.trim() || draft?.project || '';
  const useDifferentName = () => { projectRef.current?.focus(); projectRef.current?.select(); };
  // Settled: the draft as it will be submitted; streaming: the partial as it arrives.
  const shownJson = generating ? previewJson : (previewJson && draft ? formatJSON(draft) : null);
  return (
    <>
      {incomplete && !generating && (
        <div role="alert" className="rounded-xl bg-warning-bg border border-warning-border p-3 flex items-center justify-between gap-3">
          <p className="text-sm text-warning-strong">Generation didn&apos;t finish, so nothing was kept from it.</p>
          <Button variant="secondary" onClick={onRegenerate} disabled={disabled}>Regenerate</Button>
        </div>
      )}

      {generatedProps && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <FormField label="Project" error={projectError}>
              <Input
                ref={projectRef}
                type="text"
                value={projectOverride}
                onChange={(e) => setProjectOverride(e.target.value)}
                placeholder="Project name"
                className="text-sm"
                disabled={locked}
              />
            </FormField>
            {!generating && slot && <SlotStatusLine slot={slot} project={project} onUseDifferentName={useDifferentName} />}
          </div>
          <FormField label="Organization" hint="Every pipeline in your organization is named after it; it can't be changed.">
            <Input
              type="text"
              value={organization ?? ''}
              readOnly
              placeholder="Loading…"
              className="text-sm"
            />
          </FormField>
        </div>
      )}

      {generatedProps && !generating && (sourceFields || sourceConnection) && (
        <div className="rounded-xl border border-default p-4 space-y-3" data-testid="review-source">
          <p className="text-sm font-medium text-fg-muted">Source</p>
          {sourceConnection}
          {sourceFields}
        </div>
      )}

      {/* Swap AI-selected plugins before submitting */}
      {generatedProps && !generating && (
        <PluginReviewSection
          props={generatedProps}
          onPluginChange={onPluginChange}
          onRemoveStep={onRemoveStep}
          onRemoveStage={onRemoveStage}
          removal={removal}
          onUndoRemoval={onUndoRemoval}
          disabled={locked}
        />
      )}

      {children}

      {generatedProps && !generating && (
        <PipelineCheckPanel
          check={check}
          generatorWarnings={generatorWarnings}
          tabProblems={tabProblems}
          project={project}
          showSlot={false}
        />
      )}

      {generatedProps && !generating && <RefineBox onRefine={onRefine} disabled={locked} />}

      {shownJson && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="label" id={`${uid}-generated-config`}>Generated configuration</span>
            {generating ? (
              <span className="text-xs text-info font-medium flex items-center gap-1">
                <LoadingSpinner size="sm" /> Streaming...
              </span>
            ) : (
              <Button variant="secondary" size="sm" onClick={onEditJson} disabled={disabled}>
                <FileJson className="w-4 h-4 mr-1" />
                Edit JSON
              </Button>
            )}
          </div>
          <pre aria-labelledby={`${uid}-generated-config`} className="input font-mono text-xs overflow-x-auto max-h-80 overflow-y-auto whitespace-pre">
            {shownJson}
          </pre>
          {!generating && (
            <p className="mt-2 text-xs text-fg-muted">
              Review the configuration above. Submit with &quot;Create only&quot; below, or pick &quot;Create and deploy&quot; from its menu, {regenerateHint}
            </p>
          )}
        </div>
      )}
    </>
  );
}
