// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The naming LIMITS a pipeline's identity must satisfy, as one dependency-free
 * module: the pipeline service enforces them at create, and the browser imports
 * them (`@pipeline-builder/api-core/pipeline-naming`) to validate the Project
 * field as it is typed. The derivations themselves (`defaultPipelineName`,
 * `pipelineStackName`, which hash with node's `crypto`) live in
 * `utils/pipeline-identity.ts` and read their rules from here, so the length a
 * check predicts is the length the derivation produces.
 *
 * A pipeline deploys as two AWS names, both derived from its (project,
 * organization) pair:
 *  - the CodePipeline `<org>-<project>-pipeline[-<hash>]`, at most
 *    {@link CODEPIPELINE_NAME_MAX_LENGTH} characters — the binding limit;
 *  - the CloudFormation stack `<project>-<org>[-<hash>]`, at most
 *    {@link STACK_NAME_MAX_LENGTH}, which the derivation truncates to fit.
 */

/** CodePipeline's pipeline-name length limit. */
export const CODEPIPELINE_NAME_MAX_LENGTH = 100;

/** CloudFormation's stack-name length limit. */
export const STACK_NAME_MAX_LENGTH = 128;

/** CodePipeline's pipeline-name character rule. */
export const CODEPIPELINE_NAME_PATTERN = /^[A-Za-z0-9.@_-]+$/;

/**
 * What a project may be called: a letter or digit, then letters, digits,
 * hyphens, underscores and dots. Anything else (spaces, slashes, `{{ }}` left
 * unresolved …) would be rewritten beyond recognition by the derivations.
 */
export const PROJECT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Said when a project breaks {@link PROJECT_NAME_PATTERN}. */
export const PROJECT_NAME_PATTERN_MESSAGE =
  'Project must start with a letter or digit and use only letters, digits, hyphens (-), underscores (_) and dots (.)';

/**
 * Characters a (project, organization) name may hold and still derive its
 * pipeline and stack names WITHOUT a disambiguating hash: letters, digits and
 * hyphens (see `pipelineIdentityHash`).
 */
export const CLEAN_NAME_PATTERN = /^[A-Za-z0-9-]*$/;

/** `-<8 hex>`: the disambiguating suffix a lossy derivation appends. */
export const IDENTITY_HASH_SUFFIX_LENGTH = 9;

/** The fixed tail of a derived CodePipeline name. */
const PIPELINE_SUFFIX = '-pipeline';

/**
 * The pipeline-name segment a PROJECT becomes: non-alphanumerics -> `_`,
 * lowercased. A project's hyphens become `_` too, so the name splits back into
 * one (organization, project) pair: everything before the last `-` ahead of
 * `-pipeline` is the organization.
 */
export function pipelineNameSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
}

/**
 * The pipeline-name segment an ORGANIZATION becomes: lowercased, with every
 * character but letters, digits and HYPHENS -> `_`. Hyphens are kept because
 * an organization identity is a slug, and a team's is `<root-slug>-<team-slug>`:
 * its pipelines must start with `<root-slug>-` so a runner its root org shares
 * (pipeline prefix `<root-slug>-`) admits them.
 */
export function organizationNameSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9-]/g, '_').toLowerCase();
}

/**
 * The longest org slug. A team's organization identity is two slugs joined
 * by `-` (at most 41 characters), which leaves a clean project at least 49
 * characters in the 100-character CodePipeline name
 * (`<identity>-<project>-pipeline`), and 40 for one that derives the hash.
 */
export const ORG_SLUG_MAX_LENGTH = 20;

/** The shortest org slug. */
export const ORG_SLUG_MIN_LENGTH = 2;

/**
 * An org slug (root or team): a lowercase letter, then lowercase letters and
 * digits — NO hyphen and no underscore. Runner prefixes match by `startsWith`
 * and `-` is the separator, so a slug holding `-` would let one org's prefix
 * match another's pipelines (`acme-` admitting `acme-corp`'s, a team `front`'s
 * `acme-front-` admitting team `front-end`'s). Without it every `-` in an
 * identity is a real level boundary.
 */
export const ORG_SLUG_PATTERN = /^[a-z][a-z0-9]{1,19}$/;

/** Said when a slug breaks {@link ORG_SLUG_PATTERN}. */
export const ORG_SLUG_PATTERN_MESSAGE =
  `Slug must be ${ORG_SLUG_MIN_LENGTH}-${ORG_SLUG_MAX_LENGTH} lowercase letters and digits, starting with a letter (no hyphens or underscores)`;

/**
 * The organization IDENTITY a pipeline of an org carries — what names its
 * CodePipeline (`<identity>-<project>-pipeline`) and its stack. A top-level
 * org's is its slug; a team's (an org with a parent) is
 * `<root-slug>-<team-slug>` — exactly one hyphen per level, since slugs hold
 * none and a project segment holds none either. So a root runner's default
 * prefix `<root-slug>-` matches every pipeline of the account (its teams'
 * included) and nobody else's, and a team runner's `<root-slug>-<team-slug>-`
 * matches only that team's.
 * Slugs are immutable, so the identity never changes under a deployed stack.
 */
export function pipelineOrganizationIdentity(slug: string, rootSlug?: string | null): string {
  return rootSlug ? `${rootSlug}-${slug}` : slug;
}

/** Whether the (project, organization) pair derives its names with the disambiguating hash. */
export function pipelineIdentityIsLossy(project: string, organization: string): boolean {
  return !(CLEAN_NAME_PATTERN.test(project) && CLEAN_NAME_PATTERN.test(organization));
}

/** The length of the CodePipeline name `defaultPipelineName(organization, project)` derives. */
export function derivedPipelineNameLength(organization: string, project: string): number {
  return organization.length + 1 + project.length + PIPELINE_SUFFIX.length
    + (pipelineIdentityIsLossy(project, organization) ? IDENTITY_HASH_SUFFIX_LENGTH : 0);
}

/**
 * The longest project `organization` admits, for a project of `project`'s
 * kind (a clean one derives without the hash, so it may be 9 characters longer).
 * Pass no project for the conservative bound (assumes the hash).
 */
export function maxProjectLength(organization: string, project?: string): number {
  const lossy = project === undefined || pipelineIdentityIsLossy(project, organization);
  return CODEPIPELINE_NAME_MAX_LENGTH - organization.length - 1 - PIPELINE_SUFFIX.length
    - (lossy ? IDENTITY_HASH_SUFFIX_LENGTH : 0);
}

/**
 * Why `project` cannot name a pipeline of `organization`, or null when it can.
 * Checks the characters ({@link PROJECT_NAME_PATTERN}) and that the derived
 * CodePipeline name fits {@link CODEPIPELINE_NAME_MAX_LENGTH} (the stack name
 * always fits: its derivation truncates). The message names the limit.
 */
export function projectNameError(project: string, organization: string): string | null {
  const value = project.trim();
  if (!value) return 'Project is required';
  if (!PROJECT_NAME_PATTERN.test(value)) return PROJECT_NAME_PATTERN_MESSAGE;
  const max = maxProjectLength(organization, value);
  if (max < 1) {
    return `Organization "${organization}" is too long to derive a pipeline name: CodePipeline names are at most `
      + `${CODEPIPELINE_NAME_MAX_LENGTH} characters.`;
  }
  if (value.length > max) {
    return `Project is too long: at most ${max} characters in organization "${organization}" (it is ${value.length}), `
      + 'because the pipeline name "<organization>-<project>-pipeline" must fit CodePipeline\'s '
      + `${CODEPIPELINE_NAME_MAX_LENGTH}-character limit.`;
  }
  return null;
}

/** Why `name` cannot be a CodePipeline name, or null when it can. */
export function pipelineNameError(name: string): string | null {
  if (!name) return 'Pipeline name must not be empty';
  if (name.length > CODEPIPELINE_NAME_MAX_LENGTH) {
    return `Pipeline name is too long: at most ${CODEPIPELINE_NAME_MAX_LENGTH} characters (it is ${name.length}).`;
  }
  if (!CODEPIPELINE_NAME_PATTERN.test(name)) {
    return 'Pipeline name may use only letters, digits and . @ _ -';
  }
  return null;
}

/**
 * The create-time checks `POST /pipelines/validate` runs, in the order it runs
 * them — the `stage` each problem or warning in its report names. The pipeline
 * service tags its findings with these and the create modal's Check reads them.
 */
export const PIPELINE_CHECK_STAGES = ['schema', 'name', 'source', 'template', 'contract', 'plugin', 'compliance', 'quota'] as const;
export type PipelineCheckStage = (typeof PIPELINE_CHECK_STAGES)[number];

/** One reason a create would be refused (a problem) or might misbehave (a warning), tagged with the check that found it. */
export interface PipelineCheckFinding {
  stage: PipelineCheckStage;
  message: string;
  details?: Record<string, unknown>;
}
