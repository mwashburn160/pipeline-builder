// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Source connection picker's listing, and the deploy pre-check of a
 * pipeline's source — both through the runner in the target account.
 *
 * Listing (`GET /pipelines[/:pipelineId]/source-options`): the runner is the
 * one named, else (an existing pipeline) the one it last deployed with, else
 * the only usable one, else the caller's last deploy runner (several usable and
 * none of those: `runner_choice_required`). USABLE = eligible
 * (own, or an ancestor's shared with teams) and — for an ancestor's — its owner
 * shared deploys with teams: listing an account's connections is the first
 * step of deploying into it. The runner must list `sources:1` (an older bundle
 * answers an unknown action 401 SIGNATURE_INVALID, which would page). One
 * signed list_sources per runner + region + repository is reused for
 * SOURCE_OPTIONS_CACHE_SECONDS; a fresh one counts against the org's
 * SOURCE_OPTIONS_REQUESTS_PER_MINUTE (fail closed). Anything that stops a
 * listing is answered `available: false` with its reason (counted in
 * {@link SOURCE_OPTIONS_UNAVAILABLE_METRIC}), so the picker falls back to
 * pasting an ARN — never an error, except a malformed URL (400) or a region the
 * runner doesn't allow (409 DEPLOY_REGION_NOT_ALLOWED).
 *
 * The answer names the runner's AWS account and its connection ARNs (which
 * carry it): choosing a connection in that account needs them, and only the
 * runner's owner, or orgs its owner shared deploys with, can ask.
 *
 * Pre-check ({@link checkDeploySource}): before a deploy is queued, a runner
 * with `sources:1` confirms a codestar connection exists, is AVAILABLE and is in
 * its account and the deploy region, or that a token-less GitHub source's token
 * secret exists. A refusal fails the deploy request up front; an unreachable
 * runner does not block (the deploy job would fail the same way, later).
 */

import { createCacheService, createLogger } from '@pipeline-builder/api-core';
import {
  DEPLOY_CAPABILITY, DEPLOY_SETUP_COMMAND, SOURCE_CHECK_REFUSALS, SOURCE_HOST_PATTERN, SOURCE_OWNER_PATTERN, SOURCES_SETUP_COMMAND,
  runnerSupportsAction, type RunSourceCheck, type RunSourcesClaim, type SourceCheckRefusal,
} from '@pipeline-builder/api-core/pipeline-runners';
import { repositoryLocation, type RunnerSourcesReply, type SourceOptionsDto } from '@pipeline-builder/api-core/pipeline-source';
import { deliverPush, SOURCE_OPTIONS_UNAVAILABLE_METRIC, verdictCode } from './delivery.js';
import type { RunnerDeps } from './deps.js';
import { recordRunnerFailure, recordRunnerSuccess, updateGraceExpired } from './lifecycle.js';
import { eligibleRunners, RunnerRouteError, type EligibleRunner } from './routing.js';
import type { RunnerRow } from './store.js';
import { tunable } from './vocabulary.js';

const logger = createLogger('runner-source-options');

/** The cached listings: successes only, keyed by org + runner + region + repository. */
const listings = createCacheService('pipeline:source-options:', Number(tunable('SOURCE_OPTIONS_CACHE_SECONDS')));

/** Drop every cached listing (tests). */
export async function clearSourceOptionsCache(): Promise<void> {
  await listings.clear();
}

/** What a listing is asked for. */
export interface SourceOptionsQuery {
  orgId: string;
  parentOrgId?: string;
  userId: string;
  gitUrl: string;
  runnerId?: string;
  region?: string;
  /** An existing pipeline: its last deploy's runner and region are the defaults. */
  pipelineId?: string;
}

type Unavailable = Extract<SourceOptionsDto, { available: false }>;

/** The update command for a runner: one that keeps deploys on when it has them. */
export function updateCommandFor(runner: RunnerRow): string {
  return (runner.capabilities ?? []).includes(DEPLOY_CAPABILITY) ? DEPLOY_SETUP_COMMAND : SOURCES_SETUP_COMMAND;
}

/** The account-level reads a runner is chosen for: the source listing, or a repository inspection (the stored token, or a connection). */
export type AccountReadAction = 'list_sources' | 'inspect_repository' | 'inspect_connection_start';

/** Why a runner can't do `action` for the org (null: it can). */
export function listingBlocker(deps: RunnerDeps, entry: EligibleRunner, action: AccountReadAction = 'list_sources'): Unavailable | null {
  const { runner } = entry;
  if (entry.depth > 0 && !runner.shareDeploysWithTeams) return { available: false, reason: 'team_deploys_not_shared' };
  if (!runnerSupportsAction(runner.capabilities ?? [], action) || updateGraceExpired(runner, deps.now())) {
    return { available: false, reason: 'runner_update_required', updateCommand: updateCommandFor(runner) };
  }
  if (runner.health !== 'healthy' || !runner.functionUrl) return { available: false, reason: 'runner_unreachable' };
  return null;
}

/** Who asks, and which runner / region they named (an existing pipeline: its last deploy's are the defaults). */
export type RunnerChoiceQuery = Pick<SourceOptionsQuery, 'orgId' | 'parentOrgId' | 'userId' | 'runnerId' | 'pipelineId'>;

/** The runner (and its default region) an account-level read goes through, or why there is none. */
export async function chooseListingRunner(
  deps: RunnerDeps, q: RunnerChoiceQuery, action: AccountReadAction = 'list_sources',
): Promise<{ entry: EligibleRunner; region?: string } | Unavailable> {
  const eligible = await eligibleRunners(deps, q.orgId, q.parentOrgId);
  const byId = (id: string | null | undefined) => (id ? eligible.find((e) => e.runner.id.toLowerCase() === id.toLowerCase()) : undefined);
  if (q.runnerId) {
    const named = byId(q.runnerId);
    return named ? { entry: named } : { available: false, reason: 'no_runner' };
  }
  if (q.pipelineId) {
    const last = await deps.store.latestDeploy(q.orgId, q.pipelineId);
    const used = byId(last?.runnerId);
    if (last && used) return { entry: used, region: (await deps.store.getDeploy(last.id))?.region ?? undefined };
  }
  const usable = eligible.filter((e) => listingBlocker(deps, e, action) === null);
  if (usable.length === 1) return { entry: usable[0]! };
  if (usable.length > 1) {
    const lastUsed = byId(await deps.store.lastDeployRunnerOf(q.orgId, q.userId));
    if (lastUsed && usable.includes(lastUsed)) return { entry: lastUsed };
    // Several could, and none is the obvious one: the caller has to pick.
    return { available: false, reason: 'runner_choice_required' };
  }
  // None usable: name the first eligible runner's reason (an update, a share), else no runner at all.
  const first = eligible[0];
  return first ? (listingBlocker(deps, first, action) ?? { available: false, reason: 'no_runner' }) : { available: false, reason: 'no_runner' };
}

/** The listing's region: the one asked for, else the default, else the runner's only one. */
function listingRegion(runner: RunnerRow, asked: string | undefined, fallback: string | undefined): string {
  const regions = runner.regions ?? [];
  const region = asked ?? (fallback && regions.includes(fallback) ? fallback : undefined) ?? (regions.length === 1 ? regions[0] : undefined);
  if (!region) {
    throw new RunnerRouteError('VALIDATION_ERROR', `Pipeline runner "${runner.label}" allows several regions: choose one (${regions.join(', ')}).`, { runnerLabel: runner.label, regions });
  }
  if (!regions.includes(region)) {
    throw new RunnerRouteError('DEPLOY_REGION_NOT_ALLOWED', `Pipeline runner "${runner.label}" deploys only to ${regions.join(', ')}.`, { runnerLabel: runner.label, regions });
  }
  return region;
}

/** Whether `gitUrl` carries credentials (`https://user:token@host/…`); SSH's own `git@` user doesn't count. */
function carriesCredentials(gitUrl: string): boolean {
  const s = gitUrl.trim();
  if (/^git@[^:/]+:/.test(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'ssh:' ? (u.username !== 'git' || u.password !== '') : (u.username !== '' || u.password !== '');
  } catch {
    return false;
  }
}

/** The repository's host and owner as a claim carries them, or a 400 (the URL is never echoed). */
function repositoryOf(gitUrl: string): { host: string; owner: string } {
  if (carriesCredentials(gitUrl)) {
    throw new RunnerRouteError('VALIDATION_ERROR', 'gitUrl must not carry credentials: use the repository URL without a user or token.');
  }
  const loc = repositoryLocation(gitUrl);
  if (!loc || !SOURCE_HOST_PATTERN.test(loc.host) || !SOURCE_OWNER_PATTERN.test(loc.owner)) {
    throw new RunnerRouteError('VALIDATION_ERROR', 'gitUrl must be a repository URL (https://host/owner/repo or git@host:owner/repo).');
  }
  return { host: loc.host, owner: loc.owner };
}

/** The listing, as the picker reads it. Throws {@link RunnerRouteError} only for a malformed URL or a region the runner doesn't allow. */
export async function listSourceOptions(deps: RunnerDeps, q: SourceOptionsQuery): Promise<SourceOptionsDto> {
  const repository = repositoryOf(q.gitUrl);
  const unavailable = (u: Unavailable): Unavailable => {
    deps.metrics.inc(SOURCE_OPTIONS_UNAVAILABLE_METRIC, { reason: u.reason });
    return u;
  };
  const avail = await deps.runnersAvailable();
  if (!avail.available) return unavailable({ available: false, reason: 'runner_unreachable' });

  const chosen = await chooseListingRunner(deps, q);
  if ('available' in chosen) return unavailable(chosen);
  const { runner } = chosen.entry;
  const blocker = listingBlocker(deps, chosen.entry);
  if (blocker) return unavailable(blocker);
  const region = listingRegion(runner, q.region, chosen.region);

  const key = [q.orgId, runner.id, region, repository.host, repository.owner].map((s) => s.toLowerCase()).join(':');
  let reply = await listings.get<RunnerSourcesReply>(key);
  if (!reply) {
    const max = tunable('SOURCE_OPTIONS_REQUESTS_PER_MINUTE');
    if (!(await deps.limiter.hit(`source-options:${q.orgId.toLowerCase()}`, max, 60_000, { failClosed: true }))) {
      return unavailable({ available: false, reason: 'rate_limited' });
    }
    const sources: RunSourcesClaim = { orgId: q.orgId, region, repository };
    const verdict = await deliverPush(deps, runner, { runnerId: runner.id, requestId: deps.newId(), action: 'list_sources', requestedBy: q.userId, sources });
    if (verdict.kind !== 'success' || !verdict.sources) {
      if (verdict.kind === 'retry' && verdict.transport) await recordRunnerFailure(deps, runner, verdict.immediate);
      const code = verdictCode(verdict);
      // A role without the new read-only grants: the stack predates them.
      if (code === 'RUNNER_PERMISSION_DENIED') return unavailable({ available: false, reason: 'runner_update_required', updateCommand: updateCommandFor(runner) });
      logger.warn('Source listing failed', { runnerId: runner.id, code: code ?? 'NO_LISTING' });
      return unavailable({ available: false, reason: 'runner_unreachable' });
    }
    await recordRunnerSuccess(deps, runner, verdict);
    reply = verdict.sources;
    await listings.set(key, reply);
  }
  const selectable = reply.connections.filter((c) => c.status === 'AVAILABLE').map((c) => c.arn);
  return {
    available: true,
    runnerId: runner.id,
    region,
    runnerAccountId: reply.accountId,
    connections: reply.connections,
    githubToken: reply.githubToken,
    truncated: reply.truncated,
    lastUsedConnectionArn: await deps.store.lastUsedConnectionOf(q.orgId, selectable),
  };
}

/** The source a deploy pre-check asks about, from a pipeline's `synth.source` (null: nothing to check). */
export function sourceToCheck(source: unknown): { check: RunSourceCheck; repository?: { host: string; owner: string } } | null {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const { type, options } = source as { type?: unknown; options?: Record<string, unknown> };
  const opts = options && typeof options === 'object' ? options : {};
  if (type === 'codestar' && typeof opts.connectionArn === 'string') {
    return { check: { type: 'codestar', connectionArn: opts.connectionArn } };
  }
  // A GitHub source WITH a token names its own secret: only a token-less one depends on the stored one.
  if (type === 'github' && opts.token === undefined && typeof opts.repo === 'string') {
    const owner = opts.repo.split('/')[0] ?? '';
    return SOURCE_OWNER_PATTERN.test(owner) ? { check: { type: 'github' }, repository: { host: 'github.com', owner } } : null;
  }
  return null;
}

/** What each pre-check refusal tells the person, and how to fix it. */
const REFUSAL_TEXT: Record<SourceCheckRefusal, (runner: string, region: string) => string> = {
  SOURCE_REGION_NOT_ALLOWED: (r, region) => `Pipeline runner "${r}" does not allow ${region}.`,
  SOURCE_CONNECTION_NOT_FOUND: (r, region) => `The pipeline's source connection does not exist in pipeline runner "${r}"'s account in ${region}. Choose a connection from that account, or create one (AWS console → Developer Tools → Settings → Connections).`,
  SOURCE_CONNECTION_NOT_AVAILABLE: () => 'The pipeline\'s source connection has not finished its handshake (it is PENDING or in ERROR). Open it in the AWS console (Developer Tools → Settings → Connections) and finish it, then deploy again.',
  SOURCE_CONNECTION_WRONG_ACCOUNT: (r) => `The pipeline's source connection is in another AWS account than pipeline runner "${r}". Choose a connection from the runner's account.`,
  SOURCE_CONNECTION_WRONG_REGION: (_r, region) => `The pipeline's source connection is not in ${region}, the region it deploys to. Choose a connection in ${region}.`,
  SOURCE_CONNECTION_WRONG_PROVIDER: () => 'The pipeline\'s source connection is for a different Git provider than its repository. Choose a connection for the repository\'s provider.',
  GITHUB_TOKEN_MISSING: (_r, region) => `The pipeline reads GitHub with a stored token, and none is stored in ${region}. Store one with \`pipeline-manager infra store-github-token --region ${region}\` (add --owner for one GitHub owner), then deploy again.`,
};

/**
 * The deploy pre-check: throws a {@link RunnerRouteError} with the runner's
 * refusal code when the source can't be read in that account and region. Skipped
 * for a runner without `sources:1` or a source with nothing to check; a runner
 * that can't be reached does not block (logged).
 */
export async function checkDeploySource(deps: RunnerDeps, runner: RunnerRow, orgId: string, region: string, requestedBy: string, source: unknown): Promise<void> {
  if (!runnerSupportsAction(runner.capabilities ?? [], 'check_source')) return;
  const target = sourceToCheck(source);
  if (!target) return;
  const sources: RunSourcesClaim = { orgId, region, ...(target.repository ? { repository: target.repository } : {}), source: target.check };
  const verdict = await deliverPush(deps, runner, { runnerId: runner.id, requestId: deps.newId(), action: 'check_source', requestedBy, sources });
  if (verdict.kind === 'success') return;
  const code = verdictCode(verdict);
  if (code && (SOURCE_CHECK_REFUSALS as readonly string[]).includes(code)) {
    const refusal = code as SourceCheckRefusal;
    throw new RunnerRouteError(refusal, REFUSAL_TEXT[refusal](runner.label, region), { runnerLabel: runner.label });
  }
  logger.warn('Deploy source pre-check could not run; deploying without it', { runnerId: runner.id, code: code ?? 'unknown' });
}
