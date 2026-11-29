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
import { renderHook, act, render, screen, within } from '@testing-library/react';
import { useGeneratedProps, GeneratedConfigReview, stageProgress } from '@/components/pipeline/GeneratedConfigReview';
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
});

describe('GeneratedConfigReview', () => {
  const props = {
    generatedProps: generated, draft: generated, previewJson: '{}', disabled: false,
    projectOverride: 'p', setProjectOverride: () => {}, organization: 'acme',
    onPluginChange: () => {}, regenerateHint: 'or regenerate.',
    connectionArn: '', onConnectionArnChange: () => {}, check: IDLE_PIPELINE_CHECK,
    incomplete: false, onRegenerate: () => {}, onEditJson: () => {}, onRefine: () => {},
  };

  it('shows the plugin review, the Check and the settled draft once generated', () => {
    render(<GeneratedConfigReview {...props} generating={false}><p>extra</p></GeneratedConfigReview>);
    expect(screen.getByText('Synth plugin: cdk-synth')).toBeInTheDocument();
    expect(screen.getByTestId('pipeline-check')).toBeInTheDocument();
    expect(screen.getByText('extra')).toBeInTheDocument();
    // The modal's submit buttons are "Create only" / "Create and deploy" (below the review) — the hint names them.
    expect(screen.getByText(/Create only/)).toHaveTextContent('Click "Create only" or "Create and deploy" below to submit, or regenerate.');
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

  it('describes progress by stage count', () => {
    expect(stageProgress(0)).toMatch(/may take a minute/);
    expect(stageProgress(2)).toMatch(/2 stages generated/);
  });
});
