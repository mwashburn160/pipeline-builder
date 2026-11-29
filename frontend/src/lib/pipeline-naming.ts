// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create forms' live checks of a pipeline's names, on the shared limits in
 * `@pipeline-builder/api-core/pipeline-naming` — the same rules the pipeline
 * service enforces at create (400 PIPELINE_NAME_INVALID), so a name the field
 * accepts is one the server accepts.
 */

import {
  organizationNameSegment,
  pipelineIdentityIsLossy,
  pipelineNameError,
  pipelineNameSegment,
  projectNameError,
} from '@pipeline-builder/api-core/pipeline-naming';

/** A `{{ … }}` template: the server checks the value it resolves to, not the template. */
const isTemplated = (value: string) => value.includes('{{');

/**
 * Why `project` cannot name a pipeline of `organization` (the org's pipeline
 * identity), or null. `organization` null (not loaded yet) checks the
 * characters only and the length against an empty organization — the server
 * still has the last word.
 */
export function projectFieldError(project: string, organization: string | null): string | null {
  if (isTemplated(project)) return null;
  return projectNameError(project, organization ?? '');
}

/** Why a typed pipeline name cannot be used, or null (empty = derived by the server). */
export function pipelineNameFieldError(name: string): string | null {
  const value = name.trim();
  if (!value || isTemplated(value)) return null;
  return pipelineNameError(value);
}

/**
 * What the server will name the CodePipeline when no name is typed, for the
 * field's placeholder — `defaultPipelineName`'s segments, from the shared
 * module: `<organization>-<project>-pipeline`, the organization keeping its
 * hyphens (`acme-frontend`), the project's non-alphanumerics (`-` included)
 * becoming `_`. A pair outside letters, digits and `-` also gets a
 * disambiguating hash the browser does not compute, shown as `-…`.
 */
export function derivedPipelineNamePreview(organization: string, project: string): string {
  const org = organization.trim();
  const proj = project.trim();
  if (!org || !proj) return 'Derived from organization + project';
  const hash = pipelineIdentityIsLossy(proj, org) ? '-…' : '';
  return `${organizationNameSegment(org)}-${pipelineNameSegment(proj)}-pipeline${hash}`;
}
