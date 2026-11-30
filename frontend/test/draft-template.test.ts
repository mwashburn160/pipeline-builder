// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Save as template from the create review (src/lib/draft-template.ts): the
 * draft's repository, branch and connection become `{{ vars.* }}` inputs in
 * the source — the fields instantiate bakes — so the template is reusable for
 * another repository; nothing else in the config is touched.
 */

import { describe, it, expect } from '@jest/globals';
import { draftTemplate } from '@/lib/draft-template';
import type { BuilderProps } from '@/types';

const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc-123';
const withSource = (source: unknown): BuilderProps => ({
  project: 'web',
  synth: { source, plugin: { name: 'cdk-synth', filter: { name: 'main-branch-synth' } } },
  stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'main' } }] }],
} as unknown as BuilderProps);

describe('draftTemplate', () => {
  it('turns a codestar source\'s repo, branch and connection into inputs whose defaults are the draft\'s values', () => {
    const { props, inputs } = draftTemplate(withSource({ type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO', connectionArn: ARN } }));
    expect((props.synth as { source: unknown }).source).toEqual({
      type: 'codestar',
      options: { repo: '{{ vars.repo }}', branch: '{{ vars.branch }}', trigger: 'AUTO', connectionArn: '{{ vars.connectionArn }}' },
    });
    expect(inputs).toEqual([
      { name: 'repo', label: 'Repository (owner/repo)', type: 'string', required: true, default: 'acme/web' },
      { name: 'branch', label: 'Branch', type: 'string', required: false, default: 'main' },
      { name: 'connectionArn', label: 'Source connection ARN', type: 'string', required: true, default: ARN },
    ]);
  });

  it('only touches the source: a stage plugin or filter that happens to say "main" stays as it was', () => {
    const { props } = draftTemplate(withSource({ type: 'codestar', options: { repo: 'acme/web', branch: 'main', connectionArn: ARN } }));
    expect((props.synth as { plugin: unknown }).plugin).toEqual({ name: 'cdk-synth', filter: { name: 'main-branch-synth' } });
    expect(props.stages).toEqual([{ stageName: 'Test', steps: [{ plugin: { name: 'main' } }] }]);
  });

  it('a GitHub-token source parameterizes the repository and branch only (the deploy picks the token)', () => {
    const { props, inputs } = draftTemplate(withSource({ type: 'github', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }));
    expect((props.synth as { source: unknown }).source).toEqual({ type: 'github', options: { repo: '{{ vars.repo }}', branch: '{{ vars.branch }}', trigger: 'AUTO' } });
    expect(inputs.map((i) => i.name)).toEqual(['repo', 'branch']);
  });

  it('a codestar draft with no connection yet makes the connection a required input with no default', () => {
    const { inputs } = draftTemplate(withSource({ type: 'codestar', options: { repo: 'acme/web' } }));
    expect(inputs).toEqual([
      { name: 'repo', label: 'Repository (owner/repo)', type: 'string', required: true, default: 'acme/web' },
      { name: 'connectionArn', label: 'Source connection ARN', type: 'string', required: true },
    ]);
  });

  it('leaves another source type, and a field already holding a placeholder, alone — never mutating the draft', () => {
    const s3 = withSource({ type: 's3', options: { bucketName: 'b' } });
    expect(draftTemplate(s3)).toEqual({ props: s3, inputs: [] });
    const draft = withSource({ type: 'codestar', options: { repo: '{{ vars.repo }}', branch: 'main', connectionArn: ARN } });
    const { props, inputs } = draftTemplate(draft);
    expect(inputs.map((i) => i.name)).toEqual(['branch', 'connectionArn']);
    expect(((draft.synth as { source: { options: Record<string, unknown> } }).source.options).branch).toBe('main');
    expect(((props.synth as { source: { options: Record<string, unknown> } }).source.options).repo).toBe('{{ vars.repo }}');
  });
});
