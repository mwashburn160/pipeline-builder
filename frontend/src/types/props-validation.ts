// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { FormBuilderState } from './form-types';
import { CONNECTION_ARN_MESSAGE, isConnectionArn } from '@pipeline-builder/api-core/pipeline-source';
import { pipelineNameFieldError, projectFieldError } from '@/lib/pipeline-naming';

/**
 * Validate form state and return a map of field-path -> error message.
 * Pure function — no side effects.
 */
export function validateFormState(state: FormBuilderState): Record<string, string> {
  const errors: Record<string, string> = {};

  // The organization is the org's pipeline identity, set by the server — never
  // required of the user. The project (and a typed pipeline name) must fit the
  // names the pipeline deploys as, the server's rule.
  const projectError = projectFieldError(state.project.trim(), state.organization.trim() || null);
  if (projectError) errors.project = projectError;
  const nameError = pipelineNameFieldError(state.pipelineName);
  if (nameError) errors.pipelineName = nameError;

  // Synth source
  switch (state.synth.sourceType) {
    case 's3':
      if (!state.synth.s3.bucketName.trim()) errors['synth.s3.bucketName'] = 'Bucket name is required';
      break;
    case 'github':
      if (!state.synth.github.repo.trim()) errors['synth.github.repo'] = 'Repository is required';
      // A `{{ vars.* }}` placeholder (a template body's parameterized repository,
      // baked at instantiate) has no owner/repo shape to check.
      else if (!state.synth.github.repo.includes('{{') && !state.synth.github.repo.includes('/')) errors['synth.github.repo'] = 'Format: owner/repo';
      break;
    case 'codestar':
      if (!state.synth.codestar.repo.trim()) errors['synth.codestar.repo'] = 'Repository is required';
      if (!state.synth.codestar.connectionArn.trim()) errors['synth.codestar.connectionArn'] = 'Connection ARN is required';
      // The service's rule (PIPELINE_SOURCE_INVALID); a template's `{{ vars.* }}` is baked at instantiate.
      else if (!state.synth.codestar.connectionArn.includes('{{') && !isConnectionArn(state.synth.codestar.connectionArn)) errors['synth.codestar.connectionArn'] = CONNECTION_ARN_MESSAGE;
      break;
    case 'codecommit':
      if (!state.synth.codecommit.repositoryName.trim()) errors['synth.codecommit.repositoryName'] = 'Repository name is required';
      break;
    // A SOURCE TYPE THAT REACHES HERE WAS NEVER VALIDATED — it would fall
    // straight through to assembly and submit whatever the form happened to
    // hold. `pipeline-core`'s own `source-builder.ts` already guards this exact
    // union; the two places that FEED it did not.
    //
    // The `never` is the real guard: adding a member to `sourceType` fails the
    // build here until it has a rule. What follows is deliberately an error
    // ENTRY and not a `throw`, because unlike the backend builder this reads
    // HYDRATED state — a pipeline saved by a newer backend can carry a type
    // this build has never heard of, and crashing the form over it is worse
    // than the gap. Refusing to submit is right; taking the page down is not.
    default: {
      const _exhaustive: never = state.synth.sourceType;
      errors['synth.sourceType'] = `Unsupported source type: ${String(_exhaustive)}`;
      break;
    }
  }

  if (!state.synth.plugin.name.trim()) errors['synth.plugin.name'] = 'Plugin name is required';

  // Role
  if (state.role.type === 'roleArn' && !state.role.roleArn.trim()) errors['role.roleArn'] = 'Role ARN is required';
  if (state.role.type === 'roleName' && !state.role.roleName.trim()) errors['role.roleName'] = 'Role name is required';
  if (state.role.type === 'oidc' && !state.role.oidcProviderArn.trim() && !state.role.oidcIssuer.trim()) {
    errors['role.oidcProviderArn'] = 'Either Provider ARN or Issuer URL is required';
  }
  // The builder refuses an OIDC role with no `<host>:sub` condition (it would
  // trust every token the provider issues — for GitHub, every repository), so
  // say so here rather than at synth.
  if (state.role.type === 'oidc') {
    const hasSub = state.role.oidcConditions.split('\n').some((line) => {
      const [key, ...rest] = line.split('=');
      const value = rest.join('=').trim();
      return !!key?.trim().endsWith(':sub') && !!value && !/^\*+$/.test(value);
    });
    if (!hasSub) {
      errors['role.oidcConditions'] = 'A subject condition is required, e.g. token.actions.githubusercontent.com:sub=repo:acme/app:ref:refs/heads/main';
    }
  }

  // Stages
  for (const [i, stage] of state.stages.entries()) {
    if (!stage.stageName.trim()) errors[`stages.${i}.stageName`] = 'Stage name is required';
    if (stage.steps.length === 0) errors[`stages.${i}.steps`] = 'Stage must have at least one step';
    for (const [j, step] of stage.steps.entries()) {
      if (!step.plugin.name.trim()) {
        errors[`stages.${i}.steps.${j}.plugin.name`] = 'Plugin name is required';
      }
    }
  }

  return errors;
}
