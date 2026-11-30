// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

// buildTemplateVars throws api-core's ValidationError — the shared mock provides it.
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const { buildTemplateVars, instantiateTemplateProps } = await import('../src/helpers/instantiate-template.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const input = (over: Record<string, unknown>) => ({ name: 'x', type: 'string', ...over }) as any;

describe('buildTemplateVars', () => {
  it('applies a declared default when no value is supplied', () => {
    expect(buildTemplateVars([input({ name: 'region', default: 'us-east-1' })], {}).region).toBe('us-east-1');
  });
  it('throws when a required input is missing', () => {
    expect(() => buildTemplateVars([input({ name: 'r', required: true })], {})).toThrow();
  });
  it('coerces a numeric string to a number', () => {
    expect(buildTemplateVars([input({ name: 'n', type: 'number' })], { n: '5' }).n).toBe(5);
  });
  it('rejects a non-finite number', () => {
    expect(() => buildTemplateVars([input({ name: 'n', type: 'number' })], { n: 'abc' })).toThrow();
  });
  it('coerces boolean strings', () => {
    expect(buildTemplateVars([input({ name: 'b', type: 'boolean' })], { b: 'true' }).b).toBe(true);
    expect(buildTemplateVars([input({ name: 'b', type: 'boolean' })], { b: 'false' }).b).toBe(false);
  });
  it('rejects an unrecognized boolean string', () => {
    expect(() => buildTemplateVars([input({ name: 'b', type: 'boolean' })], { b: 'yes' })).toThrow();
  });
  it('enforces the options set', () => {
    expect(() => buildTemplateVars([input({ name: 'e', options: ['a', 'b'] })], { e: 'c' })).toThrow();
    expect(buildTemplateVars([input({ name: 'e', options: ['a', 'b'] })], { e: 'a' }).e).toBe('a');
  });
  it('only populates declared inputs (ignores extra provided keys)', () => {
    const vars = buildTemplateVars([input({ name: 'a' })], { a: '1', b: 'ignored' } as any);
    expect(vars.a).toBe('1');
    expect('b' in vars).toBe(false);
  });
});

describe('instantiateTemplateProps', () => {
  it('bakes identity + merged vars into the props', () => {
    const props = instantiateTemplateProps(
      { props: { synth: {}, vars: { existing: 1 } }, inputs: [input({ name: 'region' })] },
      { project: 'p', organization: 'o', pipelineName: 'pn', inputs: { region: 'us' } },
    );
    expect(props.project).toBe('p');
    expect(props.organization).toBe('o');
    expect(props.pipelineName).toBe('pn');
    expect((props.vars as any).region).toBe('us');
    expect((props.vars as any).existing).toBe(1);
  });
  it('does not mutate the source template props', () => {
    const template = { props: { synth: {}, vars: {} as Record<string, unknown> }, inputs: [input({ name: 'r' })] };
    instantiateTemplateProps(template, { project: 'p', organization: 'o', inputs: { r: 'v' } });
    expect(template.props.vars).toEqual({});
  });
});

describe('instantiateTemplateProps — a stored toolchain pin is stripped', () => {
  it('ignores a stored toolchain pin', () => {
    const props = instantiateTemplateProps({ props: { synth: { plugin: { name: 'cdk-synth' } }, toolchain: { release: '1.2.0' } }, inputs: [] }, { project: 'p', organization: 'o' });
    expect(props).not.toHaveProperty('toolchain');
    expect(props).toMatchObject({ project: 'p', organization: 'o', synth: { plugin: { name: 'cdk-synth' } } });
  });
});

describe('instantiateTemplateProps — a parameterized repository is baked into synth.source', () => {
  const template = {
    props: { synth: { source: { type: 'github', options: { repo: '{{ vars.repo }}', branch: 'main', token: 'secretsmanager:pb/{{ pipeline.vars.orgId }}/t' } } } },
    inputs: [input({ name: 'repo', required: true })],
  };

  it('the instantiated props name the supplied repository (and keep the synth-time token template)', () => {
    const props = instantiateTemplateProps(template, { project: 'p', organization: 'o', inputs: { repo: 'acme/shop' } });
    expect((props.synth as any).source.options).toEqual({ repo: 'acme/shop', branch: 'main', token: 'secretsmanager:pb/{{ pipeline.vars.orgId }}/t' });
    expect((template.props.synth.source.options as any).repo).toBe('{{ vars.repo }}');
  });

  it('refuses (400) when the source references a var with no value', () => {
    const optional = { ...template, inputs: [input({ name: 'repo' })] };
    expect(() => instantiateTemplateProps(optional, { project: 'p', organization: 'o' })).toThrow(/synth\.source\.options\.repo/);
  });
});

describe('a source saved as template inputs (the create review\'s "Save as template")', () => {
  const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-1111-2222-3333-444455556666';
  const template = {
    props: { synth: { source: { type: 'codestar', options: { repo: '{{ vars.repo }}', branch: '{{ vars.branch }}', trigger: 'AUTO', connectionArn: '{{ vars.connectionArn }}' } } } },
    inputs: [
      { name: 'repo', type: 'string' as const, required: true },
      { name: 'branch', type: 'string' as const, default: 'main' },
      { name: 'connectionArn', type: 'string' as const, required: true },
    ],
  };

  it('bakes repo, branch and connectionArn into the source at instantiate', () => {
    const props = instantiateTemplateProps(template, { project: 'p', organization: 'o', inputs: { repo: 'acme/other', connectionArn: ARN } });
    expect((props.synth as any).source).toEqual({ type: 'codestar', options: { repo: 'acme/other', branch: 'main', trigger: 'AUTO', connectionArn: ARN } });
  });

  it('a token-less GitHub source takes the same repo and branch inputs', () => {
    const github = { props: { synth: { source: { type: 'github', options: { repo: '{{ vars.repo }}', branch: '{{ vars.branch }}', trigger: 'AUTO' } } } }, inputs: template.inputs.slice(0, 2) };
    const props = instantiateTemplateProps(github, { project: 'p', organization: 'o', inputs: { repo: 'acme/other', branch: 'dev' } });
    expect((props.synth as any).source).toEqual({ type: 'github', options: { repo: 'acme/other', branch: 'dev', trigger: 'AUTO' } });
  });
});
