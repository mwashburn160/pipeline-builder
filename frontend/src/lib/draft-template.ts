// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Save as template from the create review: the draft's source identity — its
 * repository, branch and CodeConnections connection — becomes template inputs.
 *
 * Each value is written as `{{ vars.<name> }}` straight into
 * `synth.source.options` (the fields the instantiate endpoint bakes against the
 * supplied inputs), with the draft's value as the input's default. Targeted, not
 * a search-and-replace over the whole config: a branch named `main` must not
 * rewrite a plugin or filter that happens to contain "main". This is the ONE
 * place that decides the template format of a generated source.
 */

import type { TemplateInput } from '@pipeline-builder/api-core';
import { draftSource } from '@/lib/pipeline-source-draft';
import type { BuilderProps } from '@/types';

/** One source option that becomes an input: the option key, the input it becomes, and whether the input is required. */
interface SourceField {
  option: string;
  input: string;
  label: string;
  required: boolean;
}

/** codestar: the repository, its branch and the connection; github (token-less): the repository and branch. */
const FIELDS: Readonly<Record<'codestar' | 'github', readonly SourceField[]>> = {
  codestar: [
    { option: 'repo', input: 'repo', label: 'Repository (owner/repo)', required: true },
    { option: 'branch', input: 'branch', label: 'Branch', required: false },
    { option: 'connectionArn', input: 'connectionArn', label: 'Source connection ARN', required: true },
  ],
  github: [
    { option: 'repo', input: 'repo', label: 'Repository (owner/repo)', required: true },
    { option: 'branch', input: 'branch', label: 'Branch', required: false },
  ],
};

/**
 * The draft as a template: its source's repository / branch / connection as
 * `{{ vars.* }}` inputs (defaults: the draft's values), the rest unchanged. A
 * field that already holds a placeholder is left as it is; a codestar draft
 * without a connection still gets a (required, default-less) connection input.
 * Other source types come back untouched with no inputs. Never mutates `props`.
 */
export function draftTemplate(props: BuilderProps): { props: BuilderProps; inputs: TemplateInput[] } {
  const source = draftSource(props);
  if (!source || (source.type !== 'codestar' && source.type !== 'github')) return { props, inputs: [] };
  const options: Record<string, unknown> = { ...source.options };
  const inputs: TemplateInput[] = [];
  for (const field of FIELDS[source.type]) {
    const value = options[field.option];
    const present = typeof value === 'string' && value.trim() !== '';
    if (present && value.includes('{{')) continue;
    if (!present && !field.required) continue;
    options[field.option] = `{{ vars.${field.input} }}`;
    inputs.push({ name: field.input, label: field.label, type: 'string', required: field.required, ...(present ? { default: value } : {}) });
  }
  return { props: { ...props, synth: { ...props.synth, source: { type: source.type, options } } }, inputs };
}
