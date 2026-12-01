// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's SOURCE actions — what lets the platform offer a "Source
 * connection" picker and check a pipeline's source before deploying it,
 * without ever holding AWS access to the account:
 *
 *  - `list_sources`: the account's CodeConnections connections in the claim's
 *    region that can serve the repository (a public host by provider type, a
 *    self-managed server by its CodeConnections host's endpoint), sorted by
 *    name, at most {@link MAX_SOURCE_CONNECTIONS}; and for a github.com
 *    repository the GitHub token secret a token-less GitHub source would use,
 *    by the deploy job's own rule (api-core `chooseGitHubTokenSecret`), when it
 *    exists.
 *  - `check_source`: one connection exists, is AVAILABLE, is in this account
 *    and the deploy region, and serves the repository's host; or, for a
 *    token-less GitHub source, the chosen token secret exists.
 *
 * Read-only: ListConnections / GetConnection / ListHosts / GetHost and
 * DescribeSecret, nothing else. A secret's VALUE is never read. The org whose
 * secrets are described is the one the signed claim names — the stack does not
 * know its org (a runner may serve sub-organizations), and its role may
 * describe only `pipeline-builder/<any org>/github-token[/<owner>]`.
 *
 * Connection ARNs and the account id ARE returned here (and only here): the
 * picker shows them, and a codestar source stores its connection ARN anyway.
 * They are still never logged.
 */

import { GetConnectionCommand, GetHostCommand, ListConnectionsCommand, ListHostsCommand } from '@aws-sdk/client-codeconnections';
import { DescribeSecretCommand } from '@aws-sdk/client-secrets-manager';
import type { RunSourcesClaim, SourceCheckRefusal } from '@pipeline-builder/api-core/pipeline-runners';
import {
  chooseGitHubTokenSecret, connectionArnParts, connectionMatchesRepository, DEFAULT_SECRETS_PATH_PREFIX, MAX_SOURCE_CONNECTIONS,
  providerForHost, secretLookupFromDescribe, SOURCE_CONNECTION_PROVIDER_TYPES, SOURCE_CONNECTION_STATUSES,
  type GitHubTokenSecretDto, type SecretLookup, type SourceConnectionDto, type SourceConnectionProviderType, type SourceConnectionStatus,
} from '@pipeline-builder/api-core/pipeline-source';
import type { Sender } from './pipeline-tag.js';

/** The AWS clients the source actions use, per region. */
export interface SourcesDeps {
  codeconnections(region: string): Sender;
  secrets(region: string): Sender;
}

/** A `sources` reply's details (beside `outcome`). */
export interface SourcesDetails {
  accountId: string;
  region: string;
  connections: SourceConnectionDto[];
  githubToken: GitHubTokenSecretDto | null;
  truncated: boolean;
}

/** ListConnections pages read at most (100 each): an account with more is reported as truncated. */
const MAX_PAGES = 10;

interface AwsConnection {
  ConnectionName?: string;
  ConnectionArn?: string;
  ProviderType?: string;
  ConnectionStatus?: string;
  HostArn?: string;
}
interface AwsHost { HostArn?: string; ProviderEndpoint?: string }

const errName = (err: unknown): string => String((err as { name?: string })?.name ?? '');
const isNotFound = (err: unknown): boolean => errName(err) === 'ResourceNotFoundException';

const isProviderType = (v: unknown): v is SourceConnectionProviderType => (SOURCE_CONNECTION_PROVIDER_TYPES as readonly unknown[]).includes(v);
const isStatus = (v: unknown): v is SourceConnectionStatus => (SOURCE_CONNECTION_STATUSES as readonly unknown[]).includes(v);

/** A token secret looked up by name (DescribeSecret: metadata only); null when absent or scheduled for deletion. */
export function describeSecretLookup(deps: Pick<SourcesDeps, 'secrets'>, region: string): (name: string) => Promise<SecretLookup> {
  return async (name) => {
    try {
      return secretLookupFromDescribe(await deps.secrets(region).send(new DescribeSecretCommand({ SecretId: name })) as { LastChangedDate?: Date; DeletedDate?: Date });
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  };
}

/** The GitHub token secret for a github.com repository, when it exists. */
async function githubTokenFor(claim: RunSourcesClaim, deps: SourcesDeps): Promise<GitHubTokenSecretDto | null> {
  const repository = claim.repository;
  if (!repository || providerForHost(repository.host) !== 'github') return null;
  const choice = await chooseGitHubTokenSecret(
    { orgId: claim.orgId, owner: repository.owner, prefix: DEFAULT_SECRETS_PATH_PREFIX },
    describeSecretLookup(deps, claim.region),
  );
  return choice.found ? { secretName: choice.secret, scope: choice.scope, lastChangedDate: choice.found.lastChangedDate } : null;
}

/** The region's CodeConnections hosts: ARN → endpoint (every page). */
async function hostEndpoints(deps: SourcesDeps, region: string): Promise<Map<string, string>> {
  const endpoints = new Map<string, string>();
  let token: string | undefined;
  let pages = 0;
  do {
    const out = await deps.codeconnections(region).send(new ListHostsCommand({ MaxResults: 100, ...(token ? { NextToken: token } : {}) })) as { Hosts?: AwsHost[]; NextToken?: string };
    for (const h of out.Hosts ?? []) if (h.HostArn && h.ProviderEndpoint) endpoints.set(h.HostArn, h.ProviderEndpoint);
    token = out.NextToken || undefined;
  } while (token && ++pages < MAX_PAGES);
  return endpoints;
}

function toDto(c: AwsConnection, hostEndpoint: string | undefined): SourceConnectionDto | null {
  if (!c.ConnectionArn || !c.ConnectionName || !isProviderType(c.ProviderType) || !isStatus(c.ConnectionStatus)) return null;
  return {
    arn: c.ConnectionArn,
    name: c.ConnectionName,
    providerType: c.ProviderType,
    status: c.ConnectionStatus,
    ...(hostEndpoint ? { hostEndpoint } : {}),
  };
}

/** list_sources: the connections that can serve the repository, and its GitHub token secret. */
export async function listSources(claim: RunSourcesClaim, accountId: string, deps: SourcesDeps): Promise<SourcesDetails> {
  // The verifier refuses a list_sources without a repository.
  const repoHost = claim.repository!.host;
  const raw: AwsConnection[] = [];
  let token: string | undefined;
  let pages = 0;
  let more = false;
  do {
    const out = await deps.codeconnections(claim.region).send(new ListConnectionsCommand({ MaxResults: 100, ...(token ? { NextToken: token } : {}) })) as {
      Connections?: AwsConnection[]; NextToken?: string;
    };
    raw.push(...(out.Connections ?? []));
    token = out.NextToken || undefined;
    more = !!token && ++pages >= MAX_PAGES;
  } while (token && !more);

  // A self-managed connection names its server only through its host.
  const hosts = raw.some((c) => c.HostArn) && providerForHost(repoHost) === 'unknown'
    ? await hostEndpoints(deps, claim.region)
    : new Map<string, string>();
  const matching = raw
    .map((c) => toDto(c, c.HostArn ? hosts.get(c.HostArn) : undefined))
    .filter((c): c is SourceConnectionDto => !!c && connectionMatchesRepository(c, repoHost))
    .sort((a, b) => a.name.localeCompare(b.name) || a.arn.localeCompare(b.arn));

  return {
    accountId,
    region: claim.region,
    connections: matching.slice(0, MAX_SOURCE_CONNECTIONS),
    githubToken: await githubTokenFor(claim, deps),
    truncated: more || matching.length > MAX_SOURCE_CONNECTIONS,
  };
}

/**
 * One connection checked for use: in this account and `region` (from the ARN
 * alone — no AWS call for another account's connection), existing, AVAILABLE,
 * and serving `repoHost` when one is named. The connection when it can be
 * used, else the refusal. check_source and the connection inspection share it.
 */
export async function checkConnection(
  deps: Pick<SourcesDeps, 'codeconnections'>,
  q: { connectionArn: string; region: string; accountId: string; repoHost?: string },
): Promise<SourceConnectionDto | Exclude<SourceCheckRefusal, 'GITHUB_TOKEN_MISSING' | 'SOURCE_REGION_NOT_ALLOWED'>> {
  const parts = connectionArnParts(q.connectionArn);
  if (!parts || parts.accountId !== q.accountId) return 'SOURCE_CONNECTION_WRONG_ACCOUNT';
  if (parts.region !== q.region) return 'SOURCE_CONNECTION_WRONG_REGION';
  let connection: AwsConnection | undefined;
  try {
    const out = await deps.codeconnections(q.region).send(new GetConnectionCommand({ ConnectionArn: q.connectionArn })) as { Connection?: AwsConnection };
    connection = out.Connection;
  } catch (err) {
    if (isNotFound(err)) return 'SOURCE_CONNECTION_NOT_FOUND';
    throw err;
  }
  if (!connection) return 'SOURCE_CONNECTION_NOT_FOUND';
  if (connection.ConnectionStatus !== 'AVAILABLE') return 'SOURCE_CONNECTION_NOT_AVAILABLE';
  let hostEndpoint: string | undefined;
  if (connection.HostArn) {
    try {
      const host = await deps.codeconnections(q.region).send(new GetHostCommand({ HostArn: connection.HostArn })) as AwsHost;
      hostEndpoint = host.ProviderEndpoint;
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }
  const dto = toDto(connection, hostEndpoint);
  if (!dto) return 'SOURCE_CONNECTION_WRONG_PROVIDER';
  // No repository named (the deploy pre-check of a saved pipeline): the provider can't be matched.
  return !q.repoHost || connectionMatchesRepository(dto, q.repoHost) ? dto : 'SOURCE_CONNECTION_WRONG_PROVIDER';
}

/** check_source: null when the source can be used, else the refusal. */
export async function checkSource(claim: RunSourcesClaim, accountId: string, deps: SourcesDeps): Promise<SourceCheckRefusal | null> {
  const source = claim.source!;
  if (source.type === 'github') {
    if (!claim.repository || providerForHost(claim.repository.host) !== 'github') return 'SOURCE_CONNECTION_WRONG_PROVIDER';
    return (await githubTokenFor(claim, deps)) ? null : 'GITHUB_TOKEN_MISSING';
  }
  const checked = await checkConnection(deps, { connectionArn: source.connectionArn, region: claim.region, accountId, repoHost: claim.repository?.host });
  return typeof checked === 'string' ? checked : null;
}
