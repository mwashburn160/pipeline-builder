// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { propsToFormState } from '../src/types/props-parsing';
import { assembleBuilderProps } from '../src/types/props-assembly';
import { at } from './helpers/at';

/**
 * Regression coverage for pipeline `vars` editing in the form builder.
 *
 * Before this was wired, editing a pipeline through the dashboard rebuilt props
 * from form state that had no `vars` field — silently DROPPING any `vars` on
 * save (which breaks synth-time templates like a per-org secret path
 * `secretsmanager:pipeline-builder/{{ pipeline.vars.orgId }}/github-token`).
 */
describe('pipeline vars round-trip (form builder)', () => {
  const rawProps = {
    project: 'spring-boot',
    organization: 'AcmeCorp',
    vars: { orgId: 'org-abc-123', replicas: 3, canary: true },
    synth: {
      source: {
        type: 'github',
        options: {
          repo: 'dstar55/docker-hello-world-spring-boot',
          branch: 'master',
          token: 'secretsmanager:pipeline-builder/{{ pipeline.vars.orgId }}/github-token',
        },
      },
      plugin: { name: 'cdk-synth' },
    },
  };

  it('parses props.vars into editable form entries', () => {
    const state = propsToFormState(rawProps);
    expect(state.vars).toEqual(
      expect.arrayContaining([
        { key: 'orgId', value: 'org-abc-123', type: 'string' },
        { key: 'replicas', value: '3', type: 'number' },
        { key: 'canary', value: 'true', type: 'boolean' },
      ]),
    );
  });

  it('reassembles vars back into props (no data loss on save)', () => {
    const state = propsToFormState(rawProps);
    const { props, errors } = assembleBuilderProps(state, { skipValidation: true });
    expect(errors).toEqual({});
    expect(props?.vars).toEqual({ orgId: 'org-abc-123', replicas: 3, canary: true });
  });

  it('preserves the templated GitHub token alongside vars', () => {
    const state = propsToFormState(rawProps);
    const { props } = assembleBuilderProps(state, { skipValidation: true });
    const source = (props?.synth as { source: { options: { token: string } } }).source;
    expect(source.options.token).toBe('secretsmanager:pipeline-builder/{{ pipeline.vars.orgId }}/github-token');
  });

  // Mirrors the "Edit JSON" escape hatch (loadFromProps): a hand-edited props
  // object flows through propsToFormState → assemble and the edits round-trip.
  it('round-trips hand-edited JSON (added var + changed value)', () => {
    const edited = {
      ...rawProps,
      vars: { orgId: 'org-real-123', region: 'us-west-2' }, // changed orgId + new var
    };
    const state = propsToFormState(edited as Record<string, unknown>);
    const { props } = assembleBuilderProps(state, { skipValidation: true });
    expect(props?.vars).toEqual({ orgId: 'org-real-123', region: 'us-west-2' });
  });
});

describe('plugin publisher round-trip', () => {
  const rawProps = {
    project: 'p',
    organization: 'o',
    synth: {
      source: { type: 'github', options: { repo: 'a/b', branch: 'main' } },
      plugin: { publisher: 'acme', name: 'terraform-plan', filter: { version: '^1' } },
    },
    stages: [{ stageName: 'scan', steps: [{ plugin: { name: 'trivy' } }] }],
  };

  it('parses and reassembles `publisher` (and omits it for unqualified references)', () => {
    const state = propsToFormState(rawProps);
    expect(state.synth.plugin.publisher).toBe('acme');
    expect(at(at(state.stages, 0).steps, 0).plugin.publisher).toBe('');
    const { props } = assembleBuilderProps(state, { skipValidation: true });
    expect((props?.synth as { plugin: unknown }).plugin).toEqual({ publisher: 'acme', name: 'terraform-plan', filter: { version: '^1' } });
    const step = at(at(props?.stages as Array<{ steps: Array<{ plugin: Record<string, unknown> }> }>, 0).steps, 0);
    expect(step.plugin).toEqual({ name: 'trivy' });
    expect(step.plugin).not.toHaveProperty('publisher');
  });
});
