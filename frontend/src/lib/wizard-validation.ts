// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { FormBuilderState } from '@/types/form-types';
import { validateFormState } from '@/types/props-validation';

export const WIZARD_STEPS = [
  { label: 'Pipeline configuration', shortLabel: 'Pipeline' },
  { label: 'Synth configuration', shortLabel: 'Synth' },
  { label: 'Stages', shortLabel: 'Stages' },
] as const;

const STEP_PREFIXES: string[][] = [
  ['project', 'organization', 'pipelineName', 'role'],
  ['synth'],
  ['stages'],
];

/**
 * Validate form state and return only errors for the specified wizard step.
 */
export function validateStep(
  state: FormBuilderState,
  stepIndex: number,
): Record<string, string> {
  const allErrors = validateFormState(state);
  const prefixes = STEP_PREFIXES[stepIndex];
  if (!prefixes) return {};

  return Object.fromEntries(
    Object.entries(allErrors).filter(([key]) =>
      prefixes.some((prefix) => key === prefix || key.startsWith(prefix + '.'))
    )
  );
}

/**
 * Returns status for each wizard step based on current form state and which steps have been visited.
 */
export function getStepStatuses(
  state: FormBuilderState,
  visitedSteps: Set<number>,
): Record<number, 'valid' | 'error' | 'untouched'> {
  const allErrors = validateFormState(state);
  const result: Record<number, 'valid' | 'error' | 'untouched'> = {};

  for (const [i, prefixes] of STEP_PREFIXES.entries()) {
    if (!visitedSteps.has(i)) {
      result[i] = 'untouched';
      continue;
    }
    const hasErrors = Object.keys(allErrors).some((key) =>
      prefixes.some((prefix) => key === prefix || key.startsWith(prefix + '.'))
    );
    result[i] = hasErrors ? 'error' : 'valid';
  }
  return result;
}
