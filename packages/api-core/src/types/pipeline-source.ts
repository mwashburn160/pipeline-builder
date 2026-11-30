// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What a pipeline's SOURCE (`props.synth.source`) must be to deploy, as one
 * dependency-free module: the pipeline service refuses a write whose source
 * fails {@link pipelineSourceProblem} (400 PIPELINE_SOURCE_INVALID — create,
 * update, bulk, and `POST /pipelines/validate` reports it), and the browser
 * imports it (`@pipeline-builder/api-core/pipeline-source`) to check the
 * create review's "Source connection" field as it is typed.
 *
 * A `codestar` source is an AWS CodeConnections connection — the one source
 * that reads GitHub, GitLab, Bitbucket and their self-managed servers without a
 * token baked into the deploy account. Without a `connectionArn` the synth
 * fails in the deploy job, long after the create looked fine.
 */

/**
 * An AWS CodeConnections connection ARN: the current `codeconnections` service
 * prefix or the legacy `codestar-connections` one, any partition.
 */
export const CONNECTION_ARN_PATTERN = /^arn:aws(?:-[a-z]+)*:(?:codeconnections|codestar-connections):[a-z0-9-]+:\d{12}:connection\/[A-Za-z0-9-]+$/;

/** Where a connection is created (and its pending handshake finished). */
export const CONNECTIONS_CONSOLE_URL = 'https://console.aws.amazon.com/codesuite/settings/connections';

/**
 * GitHub's owner (user / organization) grammar: 1-39 letters, digits and
 * single hyphens, not starting or ending with one. Owners are case-insensitive.
 */
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Why `owner` is not a GitHub owner name, or null. */
export function githubOwnerProblem(owner: string): string | null {
  return GITHUB_OWNER_PATTERN.test(owner)
    ? null
    : 'A GitHub owner is 1-39 letters, digits or single hyphens, not starting or ending with a hyphen.';
}

/** The secrets path prefix the platform names org secrets under (CoreConstants.SECRETS_PATH_PREFIX's default). */
export const DEFAULT_SECRETS_PATH_PREFIX = 'pipeline-builder';

/**
 * The Secrets Manager secret a GitHub token is stored at:
 * `<prefix>/<orgId>/github-token` — the org default — or, for one GitHub
 * owner, `<prefix>/<orgId>/github-token/<owner>` (owner lowercased: GitHub owners
 * are case-insensitive). A token-less GitHub source and DORA lead time read the
 * owner's secret when it exists, else the default (a fine-grained token is
 * scoped to one owner). Throws for an owner outside GitHub's grammar.
 */
export function githubTokenSecretName(orgId: string, owner?: string, prefix: string = DEFAULT_SECRETS_PATH_PREFIX): string {
  const base = `${prefix}/${orgId}/github-token`;
  if (owner === undefined) return base;
  const problem = githubOwnerProblem(owner);
  if (problem) throw new Error(`Invalid GitHub owner "${owner}": ${problem}`);
  return `${base}/${owner.toLowerCase()}`;
}

/**
 * The command that stores a GitHub token as {@link githubTokenSecretName} — the
 * org default, or with `--owner` the per-owner secret. Named by the deploy job's
 * missing-secret message, `/pipelines/validate` and the console. `region`
 * replaces the `<region>` placeholder when the caller knows it.
 */
export function githubTokenStoreCommand(owner?: string, region = '<region>'): string {
  return `pipeline-manager infra store-github-token --region ${region}${owner ? ` --owner ${owner.toLowerCase()}` : ''}`;
}

/** {@link githubTokenStoreCommand} for the org default. */
export const GITHUB_TOKEN_STORE_COMMAND = githubTokenStoreCommand();

/** The source types a pipeline may use. */
export const PIPELINE_SOURCE_TYPES = ['codestar', 'github', 's3', 'codecommit'] as const;
export type PipelineSourceType = (typeof PIPELINE_SOURCE_TYPES)[number];

/** The source trigger values (pipeline-core `TriggerType`). */
export const PIPELINE_SOURCE_TRIGGERS = ['NONE', 'AUTO', 'SCHEDULE'] as const;
export type PipelineSourceTrigger = (typeof PIPELINE_SOURCE_TRIGGERS)[number];

/** Why a source cannot deploy: the offending field's path and what to do. */
export interface PipelineSourceProblem {
  field: string;
  message: string;
}

/** The option each non-codestar type cannot do without. */
const REQUIRED_OPTION: Readonly<Record<Exclude<PipelineSourceType, 'codestar'>, string>> = {
  github: 'repo',
  s3: 'bucketName',
  codecommit: 'repositoryName',
};

/** Said when a connection ARN is missing or malformed. */
export const CONNECTION_ARN_MESSAGE =
  'Choose a source connection: a codestar source needs connectionArn, the ARN of an AWS CodeConnections connection '
  + '(arn:aws:codeconnections:<region>:<account>:connection/<id>).';

/** Whether `value` is a usable CodeConnections connection ARN. */
export function isConnectionArn(value: unknown): value is string {
  return typeof value === 'string' && CONNECTION_ARN_PATTERN.test(value.trim());
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Why `source` (a pipeline's `synth.source`) cannot deploy, or null. Checks the
 * shape the synth reads: a known type, its options object, the option it needs
 * (codestar: `repo` as owner/repo and a {@link CONNECTION_ARN_PATTERN} ARN), and
 * a known trigger when one is given.
 */
export function pipelineSourceProblem(source: unknown): PipelineSourceProblem | null {
  if (source === undefined || source === null || typeof source !== 'object' || Array.isArray(source)) {
    return {
      field: 'synth.source',
      message: 'The pipeline needs a source: synth.source with a type (codestar, github, s3 or codecommit) and its options.',
    };
  }
  const { type, options } = source as { type?: unknown; options?: unknown };
  if (typeof type !== 'string' || !(PIPELINE_SOURCE_TYPES as readonly string[]).includes(type)) {
    return {
      field: 'synth.source.type',
      message: `synth.source.type must be one of ${PIPELINE_SOURCE_TYPES.join(', ')}${typeof type === 'string' && type ? ` (got "${type}")` : ''}.`,
    };
  }
  if (options === undefined || options === null || typeof options !== 'object' || Array.isArray(options)) {
    return { field: 'synth.source.options', message: `A ${type} source needs its options (synth.source.options).` };
  }
  const opts = options as Record<string, unknown>;
  if (type === 'codestar') {
    if (!nonEmpty(opts.repo) || !opts.repo.includes('/')) {
      return { field: 'synth.source.options.repo', message: 'A codestar source needs repo as "owner/repository".' };
    }
    if (!isConnectionArn(opts.connectionArn)) {
      return { field: 'synth.source.options.connectionArn', message: CONNECTION_ARN_MESSAGE };
    }
  } else {
    const required = REQUIRED_OPTION[type as Exclude<PipelineSourceType, 'codestar'>];
    if (!nonEmpty(opts[required])) {
      return { field: `synth.source.options.${required}`, message: `A ${type} source needs ${required}.` };
    }
  }
  if (opts.trigger !== undefined && !(PIPELINE_SOURCE_TRIGGERS as readonly unknown[]).includes(opts.trigger)) {
    return {
      field: 'synth.source.options.trigger',
      message: `synth.source.options.trigger must be one of ${PIPELINE_SOURCE_TRIGGERS.join(', ')}.`,
    };
  }
  return null;
}

/** Longest branch / subdirectory a from-URL generation accepts. */
export const GIT_REF_MAX_LENGTH = 200;

/**
 * Why `branch` is not a branch name a generation may read and a source may
 * track, or null: git's ref-name rules, narrowed to characters that are safe in
 * a provider API query.
 */
export function gitBranchProblem(branch: string): string | null {
  if (!branch) return 'Enter a branch name.';
  if (branch.length > GIT_REF_MAX_LENGTH) return `A branch name is at most ${GIT_REF_MAX_LENGTH} characters.`;
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) return 'A branch name uses only letters, digits, ".", "_", "-" and "/".';
  if (branch.startsWith('/') || branch.endsWith('/') || branch.includes('//')) return 'A branch name cannot start or end with "/" or contain "//".';
  if (branch.startsWith('-') || branch.includes('..') || branch.endsWith('.lock') || branch.endsWith('.')) return 'That is not a valid branch name.';
  return null;
}

/**
 * Why `subdirectory` is not a repository-relative directory, or null. Empty is
 * the repository root.
 */
export function subdirectoryProblem(subdirectory: string): string | null {
  if (subdirectory === '') return null;
  if (subdirectory.length > GIT_REF_MAX_LENGTH) return `A subdirectory is at most ${GIT_REF_MAX_LENGTH} characters.`;
  const segments = subdirectory.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || !/^[A-Za-z0-9._-]+$/.test(s))) {
    return 'A subdirectory is a path inside the repository, like "services/api" (letters, digits, ".", "_", "-"; no "..").';
  }
  return null;
}

/**
 * The Git hosting providers, keyed by id: the one public host each is
 * recognized by (`null` for `unknown`, which any other host resolves to) and
 * the path marker its browse URLs put before the ref (`/tree/<ref>/<dir>`,
 * GitLab `/-/tree/…`, Bitbucket `/src/…`). The pipeline service picks the
 * repository analyzer from this host match alone; the create review builds the
 * browse URL that carries a branch and directory with the marker.
 */
export const GIT_PROVIDERS = {
  github: { host: 'github.com', browse: 'tree' },
  gitlab: { host: 'gitlab.com', browse: '-/tree' },
  bitbucket: { host: 'bitbucket.org', browse: 'src' },
  unknown: { host: null, browse: 'tree' },
} as const satisfies Record<string, { host: string | null; browse: string }>;

/** Supported Git hosting providers. */
export type GitProvider = keyof typeof GIT_PROVIDERS;

/** The provider a hostname names (exact match), else `unknown`. */
export function providerForHost(host: string): GitProvider {
  const hit = (Object.keys(GIT_PROVIDERS) as GitProvider[]).find((id) => GIT_PROVIDERS[id].host === host);
  return hit ?? 'unknown';
}
