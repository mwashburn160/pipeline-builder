// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What a pipeline's SOURCE (`props.synth.source`) must be to deploy, as one
 * dependency-free module (its one import is the equally dependency-free
 * `pipeline-runners` catalog): the pipeline service refuses a write whose source
 * fails {@link pipelineSourceProblem} (400 PIPELINE_SOURCE_INVALID — create,
 * update, bulk, and `POST /pipelines/validate` reports it), and the browser
 * imports it (`@pipeline-builder/api-core/pipeline-source`) to check the
 * create review's "Source connection" field as it is typed.
 *
 * A `codestar` source is an AWS CodeConnections connection — the one source
 * that reads GitHub, GitLab, Bitbucket and their self-managed servers without a
 * token baked into the deploy account. Without a `connectionArn` the synth
 * fails in the deploy job, long after the create looked fine.
 *
 * Also the source-connection vocabulary both ends of the runner's
 * list_sources / check_source share: matching a connection to a repository
 * host, the GitHub token secret rule (the deploy job's and the runner's), the
 * runner's `sources` reply parser and the picker's {@link SourceOptionsDto}.
 *
 * And inspect_repository's: which GitHub reads a claim may ask for
 * ({@link repositoryReadProblem}) and what a runner's answer to each may hold
 * ({@link parseRunnerRepositoryReads}, {@link parseRepositoryReadBody}).
 *
 * And the connection inspection's (inspect_connection_start / _status): the
 * build files every analysis reads ({@link REPOSITORY_BUILD_FILES} — the
 * pipeline service's analyzer and the runner's inspect build share the list),
 * the snapshot the build leaves ({@link parseRepositorySnapshot}) and the
 * runner's replies.
 */

import {
  AWS_ACCOUNT_ID_PATTERN, AWS_REGION_PATTERN, INSPECT_BUILD_ID_PATTERN, isIsoDateTime, INSPECT_CONNECTION_FAILED_PHASES, INSPECT_CONNECTION_STATES, INSPECT_MAX_LISTING_ENTRIES, INSPECT_MAX_READS,
  type DefaultRunnerSkippedDto, type InspectConnectionFailedPhase, type InspectConnectionState, type RepositoryRead, type SourceOptionsUnavailableReason,
} from './pipeline-runners.js';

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

/** The provider a hostname names (case-insensitive, an optional `www.` ignored), else `unknown`. */
export function providerForHost(host: string): GitProvider {
  const name = host.trim().toLowerCase().replace(/^www\./, '');
  const hit = (Object.keys(GIT_PROVIDERS) as GitProvider[]).find((id) => GIT_PROVIDERS[id].host === name);
  return hit ?? 'unknown';
}

// -----------------------------------------------------------------------------
// Source connections: matching a CodeConnections connection to a repository
// -----------------------------------------------------------------------------

/** The CodeConnections provider types a pipeline source can read through. */
export const SOURCE_CONNECTION_PROVIDER_TYPES = ['GitHub', 'GitHubEnterpriseServer', 'GitLab', 'GitLabSelfManaged', 'Bitbucket'] as const;
export type SourceConnectionProviderType = (typeof SOURCE_CONNECTION_PROVIDER_TYPES)[number];

/** A CodeConnections connection's status: `PENDING` until its handshake is finished in the console. */
export const SOURCE_CONNECTION_STATUSES = ['PENDING', 'AVAILABLE', 'ERROR'] as const;
export type SourceConnectionStatus = (typeof SOURCE_CONNECTION_STATUSES)[number];

/**
 * THE CodeConnections provider-type catalog: how each type is shown, the
 * CodeBuild source type a clone through it uses, and the public host it serves
 * (`null` for a self-managed server, reached through a CodeConnections HOST).
 */
export const SOURCE_CONNECTION_PROVIDERS = {
  GitHub: { label: 'GitHub', codebuildSourceType: 'GITHUB', publicProvider: 'github' },
  GitHubEnterpriseServer: { label: 'GitHub Enterprise Server', codebuildSourceType: 'GITHUB_ENTERPRISE', publicProvider: null },
  GitLab: { label: 'GitLab', codebuildSourceType: 'GITLAB', publicProvider: 'gitlab' },
  GitLabSelfManaged: { label: 'GitLab self-managed', codebuildSourceType: 'GITLAB_SELF_MANAGED', publicProvider: null },
  Bitbucket: { label: 'Bitbucket', codebuildSourceType: 'BITBUCKET', publicProvider: 'bitbucket' },
} as const satisfies Record<SourceConnectionProviderType, {
  label: string;
  codebuildSourceType: string;
  publicProvider: Exclude<GitProvider, 'unknown'> | null;
}>;

/** Where a repository lives: its (lowercased) host, the owner (first path segment) and the `owner/…/repo` path. */
export interface RepositoryLocation {
  host: string;
  owner: string;
  path: string;
}

/**
 * The host, owner and path of a repository URL — https (browse paths such as
 * `/tree/…`, `/-/tree/…`, `/src/…` and a `.git` suffix removed) or scp-style
 * ssh (`git@host:owner/repo.git`). Null when it names no `owner/repo`, or
 * carries credentials ({@link gitUrlCredentialProblem}).
 */
export function repositoryLocation(gitUrl: string): RepositoryLocation | null {
  if (gitUrlCredentialProblem(gitUrl) !== null) return null;
  const trimmed = gitUrl.trim();
  let host: string;
  let rawPath: string;
  // scp-style `user@host:path` (any SSH user; no scheme, so no port).
  const scp = /^[^@\s/:]+@([^:/\s]+):(?!\/\/)(.+)$/.exec(trimmed);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    host = scp[1]!;
    rawPath = scp[2]!;
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    // ssh:// goes through URL too, so a port (`ssh://git@host:2222/…`) is never read as the owner.
    if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'ssh:') return null;
    host = url.hostname;
    rawPath = url.pathname;
  }
  host = host.toLowerCase();
  let path = rawPath.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '');
  const browse = providerForHost(host) === 'bitbucket'
    ? /^(.+?)\/src(?:\/.*)?$/.exec(path)
    : /^(.+?)(?:\/-)?\/(?:tree|blob)(?:\/.*)?$/.exec(path);
  if (browse) path = browse[1]!;
  const segments = path.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  return { host, owner: segments[0]!, path: segments.join('/') };
}

/** What to do instead of putting credentials in a repository URL. */
export const GIT_URL_CREDENTIALS_MESSAGE =
  'Remove the credentials from the URL — paste a token in the private-repository prompt or use the stored GitHub token instead.';

/**
 * Why `gitUrl` must not be used as given, or null: it carries credentials — a
 * user or password in an http(s) URL (`https://user:ghp_…@github.com/…`,
 * `https://ghp_…@…`), or a password in an ssh one (`ssh://user:pw@…`,
 * scp-style `user:pw@host:path`). A URL is logged, sent to the model and
 * stored with the draft, so a token in it would leak; inspection never uses
 * it anyway. An SSH user alone (`git@github.com:…`, `ssh://git@…`) is the SSH
 * login, not a credential, and is allowed. Never echoes the URL.
 */
export function gitUrlCredentialProblem(gitUrl: string): string | null {
  const trimmed = gitUrl.trim();
  const scp = /^([^@\s/]+)@[^:/\s]+:(?!\/\/)/.exec(trimmed);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return scp[1]!.includes(':') ? GIT_URL_CREDENTIALS_MESSAGE : null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') return url.username || url.password ? GIT_URL_CREDENTIALS_MESSAGE : null;
  return url.password ? GIT_URL_CREDENTIALS_MESSAGE : null;
}

/** The partition, region and account of a CodeConnections connection ARN, or null for anything else. */
export function connectionArnParts(arn: string): { partition: string; region: string; accountId: string } | null {
  const value = arn.trim();
  if (!CONNECTION_ARN_PATTERN.test(value)) return null;
  const [, partition, , region, accountId] = value.split(':');
  return { partition: partition!, region: region!, accountId: accountId! };
}

/**
 * Whether a connection can serve a repository on `repoHost`: a public host by
 * the provider type (github.com → GitHub, …); any other host only through a
 * self-managed connection whose host endpoint names that same host. It cannot
 * say whether the connection's installation covers the repository's OWNER —
 * AWS exposes no such lookup — so a match is a candidate, not a guarantee.
 */
export function connectionMatchesRepository(
  connection: { providerType: SourceConnectionProviderType; hostEndpoint?: string | null },
  repoHost: string,
): boolean {
  const host = repoHost.trim().toLowerCase();
  const provider = providerForHost(host);
  const served = SOURCE_CONNECTION_PROVIDERS[connection.providerType]?.publicProvider;
  if (provider !== 'unknown') return served === provider;
  if (served !== null || !connection.hostEndpoint) return false;
  try {
    return new URL(connection.hostEndpoint).hostname.toLowerCase() === host;
  } catch {
    return false;
  }
}

// -----------------------------------------------------------------------------
// The GitHub token secret a token-less GitHub source uses
// -----------------------------------------------------------------------------

/** What a secret lookup found: null when there is no such secret. Never the value. */
export type SecretLookup = { lastChangedDate: string | null } | null;

/**
 * A DescribeSecret answer as a {@link SecretLookup}: found, with its
 * last-changed date — or null when the secret is scheduled for deletion, which
 * can't be read (a pipeline referencing it would fail to deploy). The one rule
 * for "does this secret exist", shared by the runner and the deploy job so the
 * secret they choose is the same.
 */
export function secretLookupFromDescribe(out: { LastChangedDate?: Date; DeletedDate?: Date }): SecretLookup {
  if (out.DeletedDate) return null;
  return { lastChangedDate: out.LastChangedDate instanceof Date ? out.LastChangedDate.toISOString() : null };
}

/** The GitHub token secret chosen for a source, and whether it exists. */
export interface GitHubTokenSecretChoice {
  /** The secret's name ({@link githubTokenSecretName}). */
  secret: string;
  /** The source owner (lowercased) when it is a valid GitHub owner. */
  owner?: string;
  /** `owner` — the owner's own secret; `org` — the org default. */
  scope: 'owner' | 'org';
  /** The chosen secret as found, or null when it does not exist. */
  found: SecretLookup;
}

/**
 * THE rule for which GitHub token secret a token-less GitHub source reads —
 * shared by the deploy job (which synthesizes with it) and the runner (which
 * offers it in the source picker and checks it before a deploy), so the two can
 * never disagree: the owner's `<prefix>/<orgId>/github-token/<owner>` when it
 * exists, else the org default `<prefix>/<orgId>/github-token` (whether or not
 * that exists: `found` says). An owner outside GitHub's grammar is skipped.
 * `describe` looks a name up; it may throw (access denied), which propagates.
 */
export async function chooseGitHubTokenSecret(
  a: { orgId: string; owner?: string; prefix?: string },
  describe: (name: string) => Promise<SecretLookup>,
): Promise<GitHubTokenSecretChoice> {
  const prefix = a.prefix ?? DEFAULT_SECRETS_PATH_PREFIX;
  const owner = a.owner && !githubOwnerProblem(a.owner) ? a.owner.toLowerCase() : undefined;
  if (owner) {
    const ownerSecret = githubTokenSecretName(a.orgId, owner, prefix);
    const found = await describe(ownerSecret);
    if (found) return { secret: ownerSecret, owner, scope: 'owner', found };
  }
  const orgDefault = githubTokenSecretName(a.orgId, undefined, prefix);
  return { secret: orgDefault, ...(owner ? { owner } : {}), scope: 'org', found: await describe(orgDefault) };
}

// -----------------------------------------------------------------------------
// The runner's `sources` reply and the picker's DTO
// -----------------------------------------------------------------------------

/** At most this many connections a `sources` reply carries (the rest are reported as `truncated`). */
export const MAX_SOURCE_CONNECTIONS = 100;
/** A connection name's length limit (CodeConnections allows 32; generous for safety). */
const MAX_CONNECTION_NAME = 200;

/** One CodeConnections connection, as the runner reports it (no secrets: names, ARNs and states). */
export interface SourceConnectionDto {
  arn: string;
  name: string;
  providerType: SourceConnectionProviderType;
  status: SourceConnectionStatus;
  /** A self-managed connection's host endpoint (`https://ghe.example.com`), from its CodeConnections host. */
  hostEndpoint?: string;
}

/** The GitHub token secret a token-less GitHub source would use (api-core `chooseGitHubTokenSecret`), when it exists. */
export interface GitHubTokenSecretDto {
  secretName: string;
  /** `owner` — the source owner's own secret; `org` — the org default. */
  scope: 'owner' | 'org';
  /** When the secret was last changed (ISO), or null when AWS did not say. Never its value. */
  lastChangedDate: string | null;
}

/** A runner's `sources` answer (beside `outcome`), parsed. */
export interface RunnerSourcesReply {
  /** The runner's AWS account (every connection ARN is in it). */
  accountId: string;
  region: string;
  /** The connections that match the repository, at most {@link MAX_SOURCE_CONNECTIONS}. */
  connections: SourceConnectionDto[];
  githubToken: GitHubTokenSecretDto | null;
  /** The account had more matching connections than were sent. */
  truncated: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function parseHostEndpoint(raw: unknown): string | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || raw.length > 512) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? raw : null;
  } catch {
    return null;
  }
}

function parseConnection(raw: unknown, accountId: string, region: string): SourceConnectionDto | null {
  if (!isRecord(raw)) return null;
  const { arn, name, providerType, status } = raw;
  if (typeof arn !== 'string' || !CONNECTION_ARN_PATTERN.test(arn)) return null;
  const parts = connectionArnParts(arn);
  if (!parts || parts.accountId !== accountId || parts.region !== region) return null;
  if (typeof name !== 'string' || !name || name.length > MAX_CONNECTION_NAME) return null;
  if (!(SOURCE_CONNECTION_PROVIDER_TYPES as readonly unknown[]).includes(providerType)) return null;
  if (!(SOURCE_CONNECTION_STATUSES as readonly unknown[]).includes(status)) return null;
  const hostEndpoint = parseHostEndpoint(raw.hostEndpoint);
  if (hostEndpoint === null) return null;
  return {
    arn,
    name,
    providerType: providerType as SourceConnectionProviderType,
    status: status as SourceConnectionStatus,
    ...(hostEndpoint ? { hostEndpoint } : {}),
  };
}

/** A token secret's name: `<prefix>/<orgId>/github-token` or `…/github-token/<owner>`. */
const GITHUB_TOKEN_SECRET_PATTERN = /^[A-Za-z0-9/_+=.@-]{1,200}\/github-token(?:\/[a-z0-9-]{1,39})?$/;

function parseGitHubToken(raw: unknown): GitHubTokenSecretDto | null {
  if (!isRecord(raw)) return null;
  const { secretName, scope, lastChangedDate } = raw;
  if (typeof secretName !== 'string' || !GITHUB_TOKEN_SECRET_PATTERN.test(secretName)) return null;
  if (scope !== 'owner' && scope !== 'org') return null;
  return { secretName, scope, lastChangedDate: isIsoDateTime(lastChangedDate) ? lastChangedDate : null };
}

/**
 * A runner's `sources` reply, kept to what can be trusted: null unless it
 * carries a 12-digit account, a region and a connection list; connections that
 * are malformed or not in that account and region are dropped, and at most
 * {@link MAX_SOURCE_CONNECTIONS} are kept (`truncated` then says so).
 */
export function parseRunnerSourcesReply(raw: unknown): RunnerSourcesReply | null {
  if (!isRecord(raw)) return null;
  const { accountId, region, connections } = raw;
  if (typeof accountId !== 'string' || !AWS_ACCOUNT_ID_PATTERN.test(accountId)) return null;
  if (typeof region !== 'string' || !AWS_REGION_PATTERN.test(region)) return null;
  if (!Array.isArray(connections)) return null;
  const kept: SourceConnectionDto[] = [];
  const seen = new Set<string>();
  for (const c of connections) {
    const parsed = parseConnection(c, accountId, region);
    if (parsed && !seen.has(parsed.arn)) {
      seen.add(parsed.arn);
      kept.push(parsed);
    }
  }
  return {
    accountId,
    region,
    connections: kept.slice(0, MAX_SOURCE_CONNECTIONS),
    githubToken: parseGitHubToken(raw.githubToken),
    truncated: raw.truncated === true || kept.length > MAX_SOURCE_CONNECTIONS,
  };
}

/**
 * `GET /pipelines/source-options` — the create review's / edit page's Source
 * connection picker. Available: the matching connections, the GitHub token
 * secret (github.com only, when it exists), the runner's account (to warn about
 * a pasted ARN from another account) and the org's last-used connection for the
 * provider. Unavailable: the reason, and for an out-of-date runner the command
 * that updates it.
 */
export type SourceOptionsDto =
  | {
    available: true;
    runnerId: string;
    region: string;
    runnerAccountId: string;
    connections: SourceConnectionDto[];
    githubToken: GitHubTokenSecretDto | null;
    truncated: boolean;
    lastUsedConnectionArn: string | null;
    /** The org's default connector was passed over for this listing, and why (the picker says so). */
    defaultSkipped: DefaultRunnerSkippedDto | null;
  }
  | { available: false; reason: SourceOptionsUnavailableReason };


/**
 * Whether a repository is public, from its host's own flag (GitHub `private` /
 * `visibility`, GitLab `visibility`, Bitbucket `is_private`; GitHub's and
 * GitLab's `internal` count as private). `unknown` when the host said nothing
 * or the repository wasn't read. The from-URL analysis's `visibility`.
 */
export type RepoVisibility = 'public' | 'private' | 'unknown';

// -----------------------------------------------------------------------------
// inspect_repository: the reads a claim may carry, and what an answer may hold
// -----------------------------------------------------------------------------

/** Longest repository path one contents read names. */
const MAX_READ_PATH = 500;
/** A repository path segment: no control characters, `?`, `#` or `\`. */
const READ_SEGMENT_PATTERN = /^[^\u0000-\u001f\u007f?#\\]{1,255}$/;
/** A ref a contents read names: no whitespace, control characters, `?` or `#`. */
const READ_REF_PATTERN = /^[^\s\u0000-\u001f\u007f?#]{1,255}$/;

/**
 * Why `raw` is not a read an inspect_repository claim may carry, or null: the
 * repository's metadata, its languages, or one path's contents on one ref —
 * a path inside the repository ('' = its root), never `.`, `..` or an empty
 * segment, so it can't step outside `/repos/<owner>/<repo>/contents/`.
 */
export function repositoryReadProblem(raw: unknown): string | null {
  if (!isRecord(raw)) return 'not a read';
  if (raw.kind === 'repo' || raw.kind === 'languages') return Object.keys(raw).length === 1 ? null : 'unexpected fields';
  if (raw.kind !== 'contents') return 'unknown read';
  const { path, ref } = raw;
  if (typeof ref !== 'string' || !READ_REF_PATTERN.test(ref) || ref.includes('..')) return 'malformed ref';
  if (typeof path !== 'string' || path.length > MAX_READ_PATH) return 'malformed path';
  if (path === '') return null;
  const segments = path.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..' || !READ_SEGMENT_PATTERN.test(seg))) return 'malformed path';
  return null;
}

/** One read's answer: GitHub's status, and for a 2xx the projected body. */
export interface RepositoryReadResult {
  status: number;
  body?: unknown;
}

/**
 * A runner's `repository_reads` reply: one `{ status, body? }` per read, in
 * order — null unless every entry has an HTTP status. Bodies are checked per
 * read by {@link parseRepositoryReadBody} where the read is known.
 */
export function parseRunnerRepositoryReads(raw: unknown): RepositoryReadResult[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.results) || raw.results.length > INSPECT_MAX_READS) return null;
  const out: RepositoryReadResult[] = [];
  for (const r of raw.results) {
    if (!isRecord(r) || typeof r.status !== 'number' || !Number.isInteger(r.status) || r.status < 100 || r.status > 599) return null;
    out.push(r.body === undefined ? { status: r.status } : { status: r.status, body: r.body });
  }
  return out;
}

const MAX_TEXT = 2_000;
const MAX_TOPICS = 50;
const MAX_LANGUAGES = 100;
/** A base64 file body of {@link INSPECT_MAX_READ_BYTES}-sized response, with room for its line breaks. */
const MAX_BASE64_CHARS = 200_000;

const optionalString = (v: unknown, max: number): v is string | undefined | null => v === undefined || v === null || (typeof v === 'string' && v.length <= max);

/** One listing entry's name: a single path segment, never `.` or `..` (the read and snapshot parsers share it). */
const listingNameOk = (name: string): boolean => name !== '.' && name !== '..' && !name.includes('/') && READ_SEGMENT_PATTERN.test(name);

/** One language → bytes entry: a short name and a finite, non-negative count. */
const languageEntryOk = (name: string, bytes: unknown): boolean =>
  name.length <= 100 && typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0;

/**
 * What one read's answer may hold — exactly the fields the GitHub analyzer
 * reads — or null when it holds anything else (treated as a failed read):
 *  - repo: `default_branch`, `description`, `topics`, `private`, `visibility`;
 *  - languages: language → bytes;
 *  - contents: a listing as `{ name, type }` (files and directories only, at
 *    most {@link INSPECT_MAX_LISTING_ENTRIES}), or one base64 file.
 */
export function parseRepositoryReadBody(read: RepositoryRead, body: unknown): unknown {
  if (read.kind === 'repo') {
    if (!isRecord(body)) return null;
    const { default_branch: branch, description, topics, private: isPrivate, visibility } = body;
    if (!optionalString(branch, 255) || !optionalString(description, MAX_TEXT)) return null;
    if (isPrivate !== undefined && typeof isPrivate !== 'boolean') return null;
    if (visibility !== undefined && visibility !== 'public' && visibility !== 'private' && visibility !== 'internal') return null;
    if (topics !== undefined && (!Array.isArray(topics) || topics.length > MAX_TOPICS || topics.some((t) => typeof t !== 'string' || t.length > 100))) return null;
    return {
      ...(typeof branch === 'string' ? { default_branch: branch } : {}),
      ...(typeof description === 'string' ? { description } : {}),
      ...(Array.isArray(topics) ? { topics } : {}),
      ...(typeof isPrivate === 'boolean' ? { private: isPrivate } : {}),
      ...(typeof visibility === 'string' ? { visibility } : {}),
    };
  }
  if (read.kind === 'languages') {
    if (!isRecord(body)) return null;
    const entries = Object.entries(body);
    if (entries.length > MAX_LANGUAGES || entries.some(([k, v]) => !languageEntryOk(k, v))) return null;
    return Object.fromEntries(entries);
  }
  if (Array.isArray(body)) {
    if (body.length > INSPECT_MAX_LISTING_ENTRIES) return null;
    return body
      .filter((e): e is { name: string; type: 'file' | 'dir' } => isRecord(e) && typeof e.name === 'string' && listingNameOk(e.name) && (e.type === 'file' || e.type === 'dir'))
      .map((e) => ({ name: e.name, type: e.type }));
  }
  if (!isRecord(body)) return null;
  const { name, type, encoding, content } = body;
  if (typeof name !== 'string' || name.length > 255 || type !== 'file' || encoding !== 'base64' || typeof content !== 'string' || content.length > MAX_BASE64_CHARS) return null;
  return { name, type, encoding, content };
}

// -----------------------------------------------------------------------------
// The files every repository analysis reads (the analyzer's and the inspect build's)
// -----------------------------------------------------------------------------

/** The files that say how a directory builds, in the order they are read. */
export const REPOSITORY_BUILD_FILES = ['package.json', 'buildspec.yml', 'buildspec.yaml', 'Dockerfile', '.gitlab-ci.yml', 'bitbucket-pipelines.yml'] as const;
/** The workflows directory GitHub Actions reads. */
export const REPOSITORY_WORKFLOWS_DIR = '.github/workflows';
/** Most GitHub Actions workflows read. */
export const REPOSITORY_MAX_WORKFLOWS = 3;

// -----------------------------------------------------------------------------
// inspect_connection_*: the snapshot the inspect build leaves, and the replies
// -----------------------------------------------------------------------------

/**
 * What the runner's inspect build collects from a clone — exactly what a
 * repository analysis reads, nothing more: the root, analyzed-directory and
 * workflows listings (`''` = the root), the build/CI files among them (base64),
 * and bytes per language (by file extension). `branch` is the one cloned, null
 * when the build couldn't name it.
 */
export interface RepositorySnapshot {
  branch: string | null;
  listings: Record<string, Array<{ name: string; type: 'file' | 'dir' }>>;
  files: Record<string, string>;
  languages: Record<string, number>;
}

/** Most listings a snapshot holds (root, analyzed directory, workflows — and room for one more). */
const MAX_SNAPSHOT_LISTINGS = 4;
/** Most files a snapshot holds (root + directory build files + workflows). */
const MAX_SNAPSHOT_FILES = 20;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/** A repository path a snapshot names ('' = the root): never `.`, `..` or an empty segment. */
function snapshotPathOk(path: string): boolean {
  if (path === '') return true;
  if (path.length > MAX_READ_PATH) return false;
  return path.split('/').every((seg) => seg !== '.' && seg !== '..' && READ_SEGMENT_PATTERN.test(seg));
}

/** The inspect build's snapshot, every part checked and bounded; null for anything else. */
export function parseRepositorySnapshot(raw: unknown): RepositorySnapshot | null {
  if (!isRecord(raw)) return null;
  if (Object.keys(raw).some((k) => !['branch', 'listings', 'files', 'languages'].includes(k))) return null;
  const { branch, listings, files, languages } = raw;
  if (branch !== null && (typeof branch !== 'string' || !READ_REF_PATTERN.test(branch))) return null;
  if (!isRecord(listings) || !isRecord(files) || !isRecord(languages)) return null;

  const listingEntries = Object.entries(listings);
  if (listingEntries.length > MAX_SNAPSHOT_LISTINGS) return null;
  const outListings: RepositorySnapshot['listings'] = {};
  for (const [path, entries] of listingEntries) {
    if (!snapshotPathOk(path) || !Array.isArray(entries) || entries.length > INSPECT_MAX_LISTING_ENTRIES) return null;
    const kept: Array<{ name: string; type: 'file' | 'dir' }> = [];
    for (const e of entries) {
      if (!isRecord(e) || typeof e.name !== 'string' || !listingNameOk(e.name) || (e.type !== 'file' && e.type !== 'dir')) return null;
      kept.push({ name: e.name, type: e.type });
    }
    outListings[path] = kept;
  }

  const fileEntries = Object.entries(files);
  if (fileEntries.length > MAX_SNAPSHOT_FILES) return null;
  for (const [path, content] of fileEntries) {
    if (path === '' || !snapshotPathOk(path) || typeof content !== 'string' || content.length > MAX_BASE64_CHARS || !BASE64_PATTERN.test(content)) return null;
  }

  const langEntries = Object.entries(languages);
  if (langEntries.length > MAX_LANGUAGES || langEntries.some(([k, v]) => !languageEntryOk(k, v))) return null;

  return { branch, listings: outListings, files: Object.fromEntries(fileEntries) as Record<string, string>, languages: Object.fromEntries(langEntries) as Record<string, number> };
}

/** The runner's `inspection_started` details: the build it started (one of its inspect builds). */
export function parseInspectionStartedReply(raw: unknown): { buildId: string } | null {
  if (!isRecord(raw) || typeof raw.buildId !== 'string' || !INSPECT_BUILD_ID_PATTERN.test(raw.buildId)) return null;
  return { buildId: raw.buildId };
}

/** The runner's `inspection_status` details. */
export type InspectionStatus =
  | { state: Exclude<InspectConnectionState, 'succeeded' | 'failed'> }
  | { state: 'succeeded'; snapshot: RepositorySnapshot }
  | { state: 'failed'; failedPhase: InspectConnectionFailedPhase };

/** An `inspection_status` reply: a snapshot exactly when succeeded, a failed phase exactly when failed; null otherwise. */
export function parseInspectionStatusReply(raw: unknown): InspectionStatus | null {
  if (!isRecord(raw) || !(INSPECT_CONNECTION_STATES as readonly unknown[]).includes(raw.state)) return null;
  const state = raw.state as InspectConnectionState;
  if (state === 'succeeded') {
    if (raw.failedPhase !== undefined) return null;
    const snapshot = parseRepositorySnapshot(raw.snapshot);
    return snapshot ? { state, snapshot } : null;
  }
  if (raw.snapshot !== undefined) return null;
  if (state === 'failed') {
    return (INSPECT_CONNECTION_FAILED_PHASES as readonly unknown[]).includes(raw.failedPhase) ? { state, failedPhase: raw.failedPhase as InspectConnectionFailedPhase } : null;
  }
  return raw.failedPhase === undefined ? { state } : null;
}
