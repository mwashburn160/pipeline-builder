// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Source connection picker's rules, free of React: which choice it makes
 * for the person, a pending connection's console page, the pasted-ARN warning,
 * the copy per unavailable reason, and the deploy summary above the create
 * buttons.
 */

import {
  CONNECTIONS_CONSOLE_URL, connectionArnParts,
  type RepoVisibility, type SourceConnectionDto, type SourceConnectionProviderType, type SourceOptionsDto,
} from '@pipeline-builder/api-core/pipeline-source';
import type { SourceOptionsUnavailableReason } from '@pipeline-builder/api-core/pipeline-runners';
import type { SourcePick } from '@/lib/pipeline-source-draft';

/** The picker's listing when the runner answered. */
export type AvailableSourceOptions = Extract<SourceOptionsDto, { available: true }>;

/** A connection a pipeline can read through now (its handshake finished, no error). */
export function usableConnections(options: AvailableSourceOptions): SourceConnectionDto[] {
  return options.connections.filter((c) => c.status === 'AVAILABLE');
}

/**
 * The choice made for the person, in order — or null (they choose):
 *  1. github.com and a token secret stored for THIS repository's owner → the
 *     token: someone stored it for exactly this owner, the strongest sign that
 *     no connection of theirs covers it (a repository you don't own);
 *  2. the connection the org last used for this provider, if it is listed and
 *     AVAILABLE;
 *  3. github.com, no usable connection and the org's token → the token;
 *  4. exactly one usable connection and no token to weigh it against → it.
 * With a connection AND an org token, nothing is chosen: AWS cannot say whether
 * the connection's GitHub App covers the owner, so guessing could pick one that
 * can't read the repository.
 *
 * A PRIVATE repository (`visibility`) changes step 4: the one usable connection
 * is chosen even beside an org token — an org-wide token is the likeliest to
 * lack access to a private repository, a connection someone set up for it the
 * likeliest to have it.
 */
export function defaultSourcePick(options: AvailableSourceOptions, repoHost: string, visibility: RepoVisibility = 'unknown'): SourcePick | null {
  const token = repoHost === 'github.com' ? options.githubToken : null;
  const usable = usableConnections(options);
  if (token?.scope === 'owner') return { type: 'github' };
  const lastUsed = usable.find((c) => c.arn === options.lastUsedConnectionArn);
  if (lastUsed) return { type: 'codestar', connectionArn: lastUsed.arn };
  if (token && usable.length === 0) return { type: 'github' };
  if ((!token || visibility === 'private') && usable.length === 1) return { type: 'codestar', connectionArn: usable[0]!.arn };
  return null;
}


/**
 * The repository URL as the connection lookup sends it: an http(s) URL without
 * its userinfo, query and fragment — none of them names the repository, and a
 * query string lands in access logs. (A URL with credentials never gets here:
 * `repositoryLocation` refuses it, so the picker sends no lookup at all.)
 * Anything else (an SSH `git@host:owner/repo` URL) is sent as typed, trimmed.
 */
export function lookupGitUrl(gitUrl: string): string {
  const trimmed = gitUrl.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return trimmed;
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/**
 * A connection's own page in the AWS console (where a PENDING handshake is
 * finished), in its account and region. The commercial partition only; any
 * other (or a malformed ARN) gets the connections list.
 */
export function connectionConsoleUrl(arn: string): string {
  const parts = connectionArnParts(arn);
  const id = arn.trim().split('/').pop();
  if (!parts || parts.partition !== 'aws' || !id) return CONNECTIONS_CONSOLE_URL;
  const { region, accountId } = parts;
  return `https://${region}.console.aws.amazon.com/codesuite/settings/${accountId}/${region}/codestar-connections/connections/${encodeURIComponent(id)}?region=${region}`;
}

/**
 * Why a pasted connection ARN can't serve the deploy — it is in another account
 * or region than the runner deploys to — or null (it matches, it doesn't parse,
 * or the runner's account is unknown).
 */
export function pastedArnMismatch(arn: string, runnerAccountId: string | null, region: string | null): string | null {
  const parts = connectionArnParts(arn);
  if (!parts || !runnerAccountId || !region) return null;
  if (parts.accountId !== runnerAccountId) {
    return `This connection is in account ${parts.accountId}, but the runner deploys to account ${runnerAccountId} — a pipeline can only use a connection in its own account.`;
  }
  if (parts.region !== region) {
    return `This connection is in ${parts.region}, but the pipeline deploys to ${region} — use a connection in ${region}.`;
  }
  return null;
}

/** Why the picker can't list connections, as the line above the paste field says it. */
export const SOURCE_OPTIONS_UNAVAILABLE_COPY: Readonly<Record<SourceOptionsUnavailableReason, string>> = {
  no_runner: 'No pipeline runner can list your connections yet — paste a connection ARN.',
  runner_choice_required: 'Several pipeline runners can list connections — choose one under "Deploy with", or paste a connection ARN.',
  runner_update_required: 'The pipeline runner needs an update before it can list your connections — paste a connection ARN meanwhile, or update it:',
  runner_unreachable: "The pipeline runner can't be reached right now, so your connections can't be listed — paste a connection ARN.",
  team_deploys_not_shared: "The runner's owner hasn't shared deploys with your team, so its connections can't be listed — paste a connection ARN.",
  rate_limited: 'Too many connection lookups just now — paste a connection ARN, or try again in a minute.',
};

/** How a provider type reads in a sentence. */
export const PROVIDER_LABEL: Readonly<Record<SourceConnectionProviderType, string>> = {
  GitHub: 'GitHub',
  GitHubEnterpriseServer: 'GitHub Enterprise Server',
  GitLab: 'GitLab',
  GitLabSelfManaged: 'GitLab self-managed',
  Bitbucket: 'Bitbucket',
};

/** What the picker reports for the deploy summary: the runner's account and how the source reads. */
export interface SourceSummary {
  accountId: string | null;
  via:
    | { kind: 'connection'; name: string; providerType: SourceConnectionProviderType }
    | { kind: 'github-token' }
    | { kind: 'pasted' }
    | null;
}

/**
 * The lines above Create and deploy. MAIN: where it deploys, through which
 * connector (by name), and how the source reads the repository — leaving out
 * what is not known. SECONDARY: the connector's "<account id> · <home region>".
 */
export function deploySummary({ runnerLabel, region, secondary, source }: {
  runnerLabel: string; region: string; secondary: string | null; source: SourceSummary | null;
}): { main: string; secondary: string | null } {
  let reading = '';
  const via = source?.via;
  if (via?.kind === 'connection') reading = `, reading ${PROVIDER_LABEL[via.providerType]} through connection ${via.name}`;
  else if (via?.kind === 'github-token') reading = ', reading GitHub with the stored GitHub token';
  else if (via?.kind === 'pasted') reading = ', reading the repository through the pasted connection';
  return { main: `Deploys to ${region} through ${runnerLabel}${reading}.`, secondary };
}
