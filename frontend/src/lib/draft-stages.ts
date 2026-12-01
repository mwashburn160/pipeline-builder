// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Removing a step or a whole stage from a generated draft (the create review's
 * Remove buttons). Each returns a copy — the draft it was given is what Undo
 * restores — or null when the index names nothing. A stage left with no steps
 * is removed with its last step: a stage with no steps can't deploy. Removing
 * the last stage leaves `stages: []` (the synth step alone is a pipeline).
 */

import { asGeneratedStages, type BuilderProps } from '@/types';

/** How long the "Removed … · Undo" notice stays, in ms. */
export const REMOVAL_UNDO_MS = 8000;

/** A step's name after "step" in the review: its plugin, or its 1-based position when it names none. */
export function stepName(step: { plugin?: { name?: string } }, stepIdx: number): string {
  return step.plugin?.name?.trim() || String(stepIdx + 1);
}

/** `props` without step `stepIdx` of stage `si` (and without that stage once it has no steps), or null. */
export function removeStep(props: BuilderProps, si: number, stepIdx: number): BuilderProps | null {
  const steps = asGeneratedStages(props.stages)[si]?.steps;
  if (!steps || stepIdx < 0 || stepIdx >= steps.length) return null;
  if (steps.length === 1) return removeStage(props, si);
  const updated = structuredClone(props);
  asGeneratedStages(updated.stages)[si]!.steps.splice(stepIdx, 1);
  return updated;
}

/** `props` without stage `si` and all its steps, or null. */
export function removeStage(props: BuilderProps, si: number): BuilderProps | null {
  const stages = props.stages;
  if (!Array.isArray(stages) || si < 0 || si >= stages.length) return null;
  const updated = structuredClone(props);
  updated.stages!.splice(si, 1);
  return updated;
}
