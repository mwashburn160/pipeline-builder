// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The shared review of the AI pipeline-create modes: swapping a plugin rewrites
 * the config and its preview, the project override wins over the generated one,
 * the organization is ALWAYS the org's pipeline identity (read-only — the
 * server refuses any other), the project is checked as it is typed against the
 * shared naming limits, and nothing is submitted before a generation.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { useState } from 'react';
import { renderHook, act, render, screen, within, fireEvent } from '@testing-library/react';
import { useGeneratedProps, GeneratedConfigReview, stageProgress } from '@/components/pipeline/GeneratedConfigReview';
import { REMOVAL_UNDO_MS } from '@/lib/draft-stages';
import type { BuilderProps } from '@/types';
import type { AnyFn } from './helpers/mock-fn';
import { IDLE_PIPELINE_CHECK } from '@/hooks/usePipelineCheck';

jest.mock('@/components/pipeline/editors/PluginNameCombobox', () => ({
  __esModule: true,
  default: ({ label, value }: { label: string; value: string }) => <div>{label}: {value}</div>,
}));

// jsdom has no structuredClone; the config is plain JSON.
globalThis.structuredClone ??= (<T,>(v: T): T => JSON.parse(JSON.stringify(v))) as typeof structuredClone;

const generated = {
  project: 'gen-project',
  organization: 'gen-org',
  synth: { source: { type: 'github', options: {} }, plugin: { name: 'cdk-synth' } },
  stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'jest' } }] }],
} as unknown as BuilderProps;

describe('useGeneratedProps', () => {
  it('rewrites a step plugin and re-renders the preview', () => {
    const setGeneratedProps = jest.fn<AnyFn>();
    const setPreviewJson = jest.fn<AnyFn>();
    const { result } = renderHook(() => useGeneratedProps({
      generatedProps: generated, setGeneratedProps, setPreviewJson, projectOverride: '', organization: 'acme',
    }));
    act(() => result.current.onPluginChange('stages.0.steps.0', 'vitest', null));
    const updated = setGeneratedProps.mock.calls[0]![0] as { stages: Array<{ steps: Array<{ plugin: { name: string } }> }> };
    expect(updated.stages[0]!.steps[0]!.plugin.name).toBe('vitest');
    expect(setPreviewJson.mock.calls[0]![0]).toContain('"vitest"');
    act(() => result.current.onPluginChange('synth', 'cdk-synth-2', null));
    expect((setGeneratedProps.mock.calls[1]![0] as { synth: { plugin: { name: string } } }).synth.plugin.name).toBe('cdk-synth-2');
    act(() => result.current.onPluginChange('stages.9.steps.0', 'x', null));
    expect(setGeneratedProps).toHaveBeenCalledTimes(2);
  });

  it('applies the project override and the org identity (never the generated organization), and is null before a generation', () => {
    const base = { setGeneratedProps: jest.fn<AnyFn>(), setPreviewJson: jest.fn<AnyFn>() };
    const { result } = renderHook(() => useGeneratedProps({ ...base, generatedProps: generated, projectOverride: ' mine ', organization: 'acme-frontend' }));
    expect(result.current.withOverrides()).toMatchObject({ project: 'mine', organization: 'acme-frontend' });
    // Identity not loaded yet: the generated value stays (the server set it to the identity).
    const unloaded = renderHook(() => useGeneratedProps({ ...base, generatedProps: generated, projectOverride: '', organization: null }));
    expect(unloaded.result.current.withOverrides()).toMatchObject({ project: 'gen-project', organization: 'gen-org' });
    const empty = renderHook(() => useGeneratedProps({ ...base, generatedProps: null, projectOverride: '', organization: 'acme' }));
    expect(empty.result.current.withOverrides()).toBeNull();
    act(() => empty.result.current.onPluginChange('synth', 'x', null));
    expect(base.setGeneratedProps).not.toHaveBeenCalled();
  });
  describe('removing a step or a stage', () => {
    const twoStages = {
      ...generated,
      stages: [
        { stageName: 'Test', steps: [{ plugin: { name: 'jest' } }] },
        { stageName: 'Quality', steps: [{ plugin: { name: 'ruff' } }, { plugin: { name: 'mypy' } }] },
      ],
    } as unknown as BuilderProps;
    /** The hook over real draft state, as the tabs hold it. */
    const live = () => renderHook(() => {
      const [g, setG] = useState<BuilderProps | null>(twoStages);
      const [json, setJson] = useState('');
      return { ...useGeneratedProps({ generatedProps: g, setGeneratedProps: setG, setPreviewJson: setJson, projectOverride: '', organization: 'acme' }), json, setG };
    });
    const stageNames = (p: BuilderProps | null) => (p?.stages as Array<{ stageName: string; steps: Array<{ plugin: { name: string } }> }>)
      .map((s) => `${s.stageName}:${s.steps.map((x) => x.plugin.name).join(',')}`);

    it('removes a step from what is submitted and from the preview, and offers Undo', () => {
      const { result } = live();
      act(() => result.current.onRemoveStep(1, 0));
      expect(stageNames(result.current.withOverrides())).toEqual(['Test:jest', 'Quality:mypy']);
      expect(result.current.json).not.toContain('"ruff"');
      expect(result.current.removal?.message).toBe('Removed step ruff from Quality');
      act(() => result.current.undoRemoval());
      expect(stageNames(result.current.withOverrides())).toEqual(['Test:jest', 'Quality:ruff,mypy']);
      expect(result.current.json).toContain('"ruff"');
      expect(result.current.removal).toBeNull();
    });

    it('removes a whole stage, and its last step takes the stage with it', () => {
      const { result } = live();
      act(() => result.current.onRemoveStage(1));
      expect(stageNames(result.current.withOverrides())).toEqual(['Test:jest']);
      expect(result.current.removal?.message).toBe('Removed stage Quality');
      act(() => result.current.onRemoveStep(0, 0));
      expect(stageNames(result.current.withOverrides())).toEqual([]);
      expect(result.current.removal?.message).toBe('Removed step jest from Test');
    });

    it('a new removal replaces the pending Undo, which then restores only the last one', () => {
      const { result } = live();
      act(() => result.current.onRemoveStep(1, 0));
      act(() => result.current.onRemoveStage(0));
      expect(result.current.removal?.message).toBe('Removed stage Test');
      act(() => result.current.undoRemoval());
      expect(stageNames(result.current.withOverrides())).toEqual(['Test:jest', 'Quality:mypy']);
    });

    it('drops the Undo once the draft changes another way (a plugin swap, a regeneration) or after a while', () => {
      jest.useFakeTimers();
      try {
        const { result } = live();
        act(() => result.current.onRemoveStep(1, 0));
        act(() => result.current.onPluginChange('stages.0.steps.0', 'vitest', null));
        expect(result.current.removal).toBeNull();
        act(() => result.current.undoRemoval());
        expect(stageNames(result.current.withOverrides())).toEqual(['Test:vitest', 'Quality:mypy']);

        act(() => result.current.onRemoveStep(1, 0));
        act(() => result.current.setG(twoStages));
        expect(result.current.removal).toBeNull();

        act(() => result.current.onRemoveStage(1));
        act(() => { jest.advanceTimersByTime(REMOVAL_UNDO_MS - 1); });
        expect(result.current.removal).not.toBeNull();
        act(() => { jest.advanceTimersByTime(1); });
        expect(result.current.removal).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it('ignores an index that names nothing', () => {
      const { result } = live();
      act(() => result.current.onRemoveStep(7, 0));
      act(() => result.current.onRemoveStage(7));
      expect(stageNames(result.current.withOverrides())).toEqual(['Test:jest', 'Quality:ruff,mypy']);
      expect(result.current.removal).toBeNull();
    });
  });
});

describe('GeneratedConfigReview', () => {
  const props = {
    generatedProps: generated, draft: generated, previewJson: '{}', disabled: false,
    projectOverride: 'p', setProjectOverride: () => {}, organization: 'acme',
    onPluginChange: () => {}, regenerateHint: 'or regenerate.',
    connectionArn: '', onConnectionArnChange: () => {}, check: IDLE_PIPELINE_CHECK,
    incomplete: false, onRegenerate: () => {}, onEditJson: () => {}, onRefine: () => {},
    onRemoveStep: () => {}, onRemoveStage: () => {}, removal: null, onUndoRemoval: () => {},
  };

  it('shows the plugin review, the Check and the settled draft once generated', () => {
    render(<GeneratedConfigReview {...props} generating={false}><p>extra</p></GeneratedConfigReview>);
    expect(screen.getByText('Synth plugin: cdk-synth')).toBeInTheDocument();
    expect(screen.getByTestId('pipeline-check')).toBeInTheDocument();
    expect(screen.getByText('extra')).toBeInTheDocument();
    // The modal's submit buttons are "Create only" / "Create and deploy" (below the review) — the hint names them.
    expect(screen.getByText(/Create only/)).toHaveTextContent('Submit with "Create only" below, or pick "Create and deploy" from its menu, or regenerate.');
  });

  it('stacks the project and organization fields on a phone', () => {
    render(<GeneratedConfigReview {...props} generating={false} />);
    const grid = screen.getByLabelText('Project').closest('.grid') as HTMLElement;
    expect(grid).toHaveClass('grid-cols-1', 'sm:grid-cols-2');
  });

  it('shows the organization read-only: it is the org identity, not a choice', () => {
    render(<GeneratedConfigReview {...props} generating={false} />);
    const org = screen.getByLabelText('Organization');
    expect(org).toHaveValue('acme');
    expect(org).toHaveAttribute('readonly');
    expect(screen.getByText(/Every pipeline in your organization is named after it/)).toBeInTheDocument();
  });

  it('checks the project as it is typed, naming the limit', () => {
    const { rerender } = render(<GeneratedConfigReview {...props} projectOverride="my app" generating={false} />);
    const field = screen.getByLabelText('Project').closest('.form-field') as HTMLElement;
    expect(within(field).getByRole('alert')).toHaveTextContent(/letters, digits, hyphens/);
    rerender(<GeneratedConfigReview {...props} projectOverride={'a'.repeat(87)} generating={false} />);
    expect(within(screen.getByLabelText('Project').closest('.form-field') as HTMLElement).getByRole('alert'))
      .toHaveTextContent(/at most 86 characters/);
    rerender(<GeneratedConfigReview {...props} projectOverride="web" generating={false} />);
    expect(within(screen.getByLabelText('Project').closest('.form-field') as HTMLElement).queryByRole('alert')).toBeNull();
  });

  it('hides the plugin review while streaming', () => {
    render(<GeneratedConfigReview {...props} generating />);
    expect(screen.queryByText('Synth plugin: cdk-synth')).toBeNull();
    expect(screen.getByText(/Streaming/)).toBeInTheDocument();
  });

  it('offers Remove on every step and stage, never on the synth plugin', () => {
    const onRemoveStep = jest.fn<AnyFn>();
    const onRemoveStage = jest.fn<AnyFn>();
    render(<GeneratedConfigReview {...props} generating={false} onRemoveStep={onRemoveStep} onRemoveStage={onRemoveStage} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove step jest from Test' }));
    expect(onRemoveStep).toHaveBeenCalledWith(0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Remove stage Test' }));
    expect(onRemoveStage).toHaveBeenCalledWith(0);
    expect(screen.queryByRole('button', { name: /synth/i })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(2);
  });

  it('names every Remove button and hides its icon from screen readers', () => {
    render(<GeneratedConfigReview {...props} generating={false} />);
    for (const button of screen.getAllByRole('button', { name: /^Remove / })) {
      expect(button).toHaveAccessibleName();
      expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('names an unnamed step by its position', () => {
    const unnamed = { ...generated, stages: [{ stageName: 'Test', steps: [{ plugin: { name: '' } }] }] } as unknown as BuilderProps;
    render(<GeneratedConfigReview {...props} generatedProps={unnamed} generating={false} />);
    expect(screen.getByRole('button', { name: 'Remove step 1 from Test' })).toBeInTheDocument();
  });

  it('disables Remove while the review is locked', () => {
    render(<GeneratedConfigReview {...props} disabled generating={false} />);
    for (const button of screen.getAllByRole('button', { name: /^Remove / })) expect(button).toBeDisabled();
  });

  it('announces a removal with Undo', () => {
    const onUndoRemoval = jest.fn<AnyFn>();
    render(<GeneratedConfigReview {...props} generating={false} removal={{ message: 'Removed step ruff from Quality' }} onUndoRemoval={onUndoRemoval} />);
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Removed step ruff from Quality');
    fireEvent.click(within(notice).getByRole('button', { name: 'Undo' }));
    expect(onUndoRemoval).toHaveBeenCalled();
  });

  it('moves focus to Undo when a removal takes the focused Remove button away', () => {
    const { rerender } = render(<GeneratedConfigReview {...props} generating={false} />);
    screen.getAllByRole('button', { name: /^Remove step/ })[0]!.focus();
    rerender(<GeneratedConfigReview {...props} generating={false} removal={{ message: 'Removed step ruff from Quality' }} />);
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveFocus();
  });

  it('describes progress by stage count', () => {
    expect(stageProgress(0)).toMatch(/may take a minute/);
    expect(stageProgress(2)).toMatch(/2 stages generated/);
  });
});
