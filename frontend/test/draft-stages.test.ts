// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Removing a step or a stage from a generated draft: a copy (the input is never
 * touched), a stage left with no steps goes too, and an index that names
 * nothing is refused (null) rather than silently changing something else.
 */

import { describe, it, expect } from '@jest/globals';
import { removeStage, removeStep, stepName } from '@/lib/draft-stages';
import type { BuilderProps } from '@/types';

globalThis.structuredClone ??= (<T,>(v: T): T => JSON.parse(JSON.stringify(v))) as typeof structuredClone;

const draft = () => ({
  project: 'p',
  organization: 'o',
  synth: { source: { type: 'github', options: { repo: 'a/b' } }, plugin: { name: 'cdk-synth' } },
  stages: [
    { stageName: 'Build', steps: [{ plugin: { name: 'python' } }] },
    { stageName: 'Quality', steps: [{ plugin: { name: 'ruff' } }, { plugin: { name: 'mypy' } }, { plugin: { name: '' } }] },
  ],
}) as unknown as BuilderProps;

const names = (p: BuilderProps | null) => (p?.stages as Array<{ stageName: string; steps: Array<{ plugin: { name: string } }> }>)
  .map((s) => `${s.stageName}:${s.steps.map((x) => x.plugin.name).join(',')}`);

describe('removeStep', () => {
  it('removes one step and leaves the rest, as a copy', () => {
    const input = draft();
    const out = removeStep(input, 1, 1);
    expect(names(out)).toEqual(['Build:python', 'Quality:ruff,']);
    expect(names(input)).toEqual(['Build:python', 'Quality:ruff,mypy,']);
    expect(out?.synth).toEqual(input.synth);
  });

  it("removes the stage with its last step (a stage with no steps can't deploy)", () => {
    expect(names(removeStep(draft(), 0, 0))).toEqual(['Quality:ruff,mypy,']);
  });

  it('refuses an index that names no step', () => {
    expect(removeStep(draft(), 5, 0)).toBeNull();
    expect(removeStep(draft(), 1, 3)).toBeNull();
    expect(removeStep({ ...draft(), stages: undefined } as BuilderProps, 0, 0)).toBeNull();
  });
});

describe('removeStage', () => {
  it('removes the stage and all its steps, as a copy', () => {
    const input = draft();
    expect(names(removeStage(input, 1))).toEqual(['Build:python']);
    expect(names(input)).toHaveLength(2);
  });

  it('leaves an empty stage list when the last stage goes (synth alone is a pipeline)', () => {
    const one = removeStage(draft(), 1)!;
    expect(removeStage(one, 0)?.stages).toEqual([]);
  });

  it('refuses an index that names no stage', () => {
    expect(removeStage(draft(), 2)).toBeNull();
    expect(removeStage(draft(), -1)).toBeNull();
  });
});

describe('stepName', () => {
  it("is the step's plugin, or its 1-based position when it has none", () => {
    expect(stepName({ plugin: { name: 'ruff' } }, 0)).toBe('ruff');
    expect(stepName({ plugin: { name: '  ' } }, 2)).toBe('3');
    expect(stepName({}, 0)).toBe('1');
  });
});
