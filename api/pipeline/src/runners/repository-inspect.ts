// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate from Git reading a PRIVATE github.com repository with the org's
 * stored GitHub token — the person's "Use the stored GitHub token" choice
 * (`repoRead: 'stored_token'`). The token lives in the target AWS account's
 * Secrets Manager, so the reads run THERE, through a pipeline runner's
 * `inspect_repository`; this service never sees the token.
 *
 *  - {@link storedTokenRoute}: which runner and region (the runner named, else
 *    the usable one — stage 2's choice, `chooseListingRunner`, for the
 *    `inspect:1` capability), or why none can. A runner with several regions
 *    reads from its first unless the request names one. No runner call: the
 *    REPOSITORY_NOT_ACCESSIBLE answer uses it to say whether the choice exists.
 *  - {@link runnerGitHubReader}: the GitHub analyzer's {@link GitHubReader}
 *    over that runner. The reads one round of the analyzer makes together (it
 *    awaits them with `Promise.all`) go out as ONE signed request (at most
 *    {@link INSPECT_MAX_READS} each); each answer is checked against the read
 *    (`parseRepositoryReadBody`) before the analyzer sees it — the SAME
 *    analyzer as a direct read. A read the runner would refuse (a path GitHub
 *    listed with characters a claim may not carry) answers 400 here, never
 *    sent: the runner would answer 401 SIGNATURE_INVALID, which pages.
 *  - A runner that can't — no token stored, a role without the read grant, a
 *    runner that doesn't answer — is a {@link StoredTokenUnavailableError},
 *    answered as REPOSITORY_STORED_TOKEN_UNAVAILABLE with its reason.
 */

import { createLogger } from '@pipeline-builder/api-core';
import { INSPECT_MAX_READS, type RepositoryRead, type SourceOptionsUnavailableReason } from '@pipeline-builder/api-core/pipeline-runners';
import { parseRepositoryReadBody, repositoryReadProblem, type RepositoryReadResult } from '@pipeline-builder/api-core/pipeline-source';
import { deliverPush, verdictCode } from './delivery.js';
import type { RunnerDeps } from './deps.js';
import { recordRunnerFailure, recordRunnerSuccess } from './lifecycle.js';
import { RunnerRouteError } from './routing.js';
import { chooseListingRunner, listingBlocker, updateCommandFor, type RunnerChoiceQuery } from './source-options.js';
import type { RunnerRow } from './store.js';
import type { GitHubReader, GitHubResponse } from '../services/git-analysis/github-analyzer.js';

const logger = createLogger('runner-repository-inspect');

/** Why the stored token can't be used: a runner reason, or no token stored. */
export type StoredTokenUnavailableReason = Exclude<SourceOptionsUnavailableReason, 'rate_limited'> | 'token_missing';

/** The stored-token read can't run — answered as REPOSITORY_STORED_TOKEN_UNAVAILABLE with `reason`. */
export class StoredTokenUnavailableError extends Error {
  constructor(readonly reason: StoredTokenUnavailableReason, readonly updateCommand?: string) {
    super(storedTokenMessage(reason));
    this.name = 'StoredTokenUnavailableError';
  }
}

/** What each reason tells the person. */
const STORED_TOKEN_TEXT: Record<StoredTokenUnavailableReason, string> = {
  no_runner: 'Reading with the stored GitHub token needs a pipeline runner in the AWS account that holds it.',
  runner_choice_required: 'Several pipeline runners can read it — choose one under "Deploy with".',
  runner_update_required: 'The pipeline runner needs an update before it can read with the stored GitHub token.',
  runner_unreachable: 'The pipeline runner could not be reached to read the repository. Try again, or choose another way to read it.',
  team_deploys_not_shared: 'The pipeline runner\'s owner hasn\'t shared it with your team.',
  token_missing: 'No GitHub token is stored for this repository\'s owner or your organization in that region. Store one with `pipeline-manager infra store-github-token`, or choose another way to read it.',
};

/** What a stored-token reason tells the person. */
export function storedTokenMessage(reason: StoredTokenUnavailableReason): string {
  return STORED_TOKEN_TEXT[reason];
}

/** Where a stored-token read runs. */
export type StoredTokenRoute =
  | { available: true; runner: RunnerRow; region: string }
  | { available: false; reason: StoredTokenUnavailableReason; updateCommand?: string };

/** The runner and region a stored-token read runs through, or why none can (no runner call). */
export async function storedTokenRoute(deps: RunnerDeps, q: RunnerChoiceQuery & { region?: string }): Promise<StoredTokenRoute> {
  const avail = await deps.runnersAvailable();
  if (!avail.available) return { available: false, reason: 'runner_unreachable' };
  const chosen = await chooseListingRunner(deps, q, 'inspect_repository');
  if ('available' in chosen) return chosen.reason === 'rate_limited' ? { available: false, reason: 'runner_unreachable' } : chosen as StoredTokenRoute;
  const blocker = listingBlocker(deps, chosen.entry, 'inspect_repository');
  if (blocker) return blocker.reason === 'rate_limited' ? { available: false, reason: 'runner_unreachable' } : blocker as StoredTokenRoute;
  const { runner } = chosen.entry;
  const regions = runner.regions ?? [];
  if (q.region && !regions.includes(q.region)) {
    throw new RunnerRouteError('DEPLOY_REGION_NOT_ALLOWED', `Pipeline runner "${runner.label}" allows only ${regions.join(', ')}.`, { runnerLabel: runner.label, regions });
  }
  const region = q.region ?? (chosen.region && regions.includes(chosen.region) ? chosen.region : regions[0]);
  if (!region) return { available: false, reason: 'no_runner' };
  return { available: true, runner, region };
}

/** One answer as the analyzer reads it: checked against its read; a body of the wrong shape is a failed read (502). */
function toResponse(read: RepositoryRead, result: RepositoryReadResult): GitHubResponse {
  const ok = result.status >= 200 && result.status < 300;
  if (!ok) return { ok: false, status: result.status, statusText: '', json: <T>() => ({}) as T };
  const body = parseRepositoryReadBody(read, result.body);
  if (body === null) return { ok: false, status: 502, statusText: 'Unusable answer', json: <T>() => ({}) as T };
  return { ok: true, status: result.status, statusText: 'OK', json: <T>() => body as T };
}

/** A read the analyzer asked for, waiting for its batch. */
interface Pending { read: RepositoryRead; resolve: (r: GitHubResponse) => void; reject: (e: unknown) => void }

/**
 * The GitHub analyzer's reader over a runner's inspect_repository: the reads
 * made in one tick are sent together.
 */
export function runnerGitHubReader(
  deps: RunnerDeps,
  route: { runner: RunnerRow; region: string },
  ctx: { orgId: string; userId: string; owner: string; repo: string },
): GitHubReader {
  let pending: Pending[] = [];

  const send = async (batch: Pending[]): Promise<void> => {
    const { runner, region } = route;
    const verdict = await deliverPush(deps, runner, {
      runnerId: runner.id,
      requestId: deps.newId(),
      action: 'inspect_repository',
      requestedBy: ctx.userId,
      inspect: { orgId: ctx.orgId, region, repository: { owner: ctx.owner, repo: ctx.repo }, reads: batch.map((p) => p.read) },
    });
    if (verdict.kind === 'success' && verdict.reads && verdict.reads.length === batch.length) {
      await recordRunnerSuccess(deps, runner, verdict);
      batch.forEach((p, i) => p.resolve(toResponse(p.read, verdict.reads![i]!)));
      return;
    }
    if (verdict.kind === 'retry' && verdict.transport) await recordRunnerFailure(deps, runner, verdict.immediate);
    const code = verdictCode(verdict);
    const err = code === 'GITHUB_TOKEN_MISSING'
      ? new StoredTokenUnavailableError('token_missing')
      : code === 'RUNNER_PERMISSION_DENIED'
        ? new StoredTokenUnavailableError('runner_update_required', updateCommandFor(runner))
        : new StoredTokenUnavailableError('runner_unreachable');
    if (err.reason === 'runner_unreachable') logger.warn('Repository inspection through the runner failed', { runnerId: runner.id, code: code ?? 'NO_READS' });
    for (const p of batch) p.reject(err);
  };

  const flush = (): void => {
    const all = pending;
    pending = [];
    for (let i = 0; i < all.length; i += INSPECT_MAX_READS) {
      const batch = all.slice(i, i + INSPECT_MAX_READS);
      send(batch).catch((err: unknown) => { for (const p of batch) p.reject(err); });
    }
  };

  const enqueue = (read: RepositoryRead): Promise<GitHubResponse> => {
    // Never sign a read the runner's verifier refuses: answer it here as a bad request.
    if (repositoryReadProblem(read)) return Promise.resolve({ ok: false, status: 400, statusText: 'Refused path', json: <T>() => ({}) as T });
    return new Promise((resolve, reject) => {
      pending.push({ read, resolve, reject });
      if (pending.length === 1) setImmediate(flush);
    });
  };

  return {
    authenticated: true,
    repo: () => enqueue({ kind: 'repo' }),
    languages: () => enqueue({ kind: 'languages' }),
    contents: (path, ref) => enqueue({ kind: 'contents', path, ref }),
  };
}
