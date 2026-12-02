// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Org-admin operations on runners: list (own + inherited), register (validate
 * the URL, then a signed ping that must answer `pong`), update (re-ping on a new
 * URL), test (ping; resumes delivery when it answers) and revoke (stop delivery,
 * clear pipeline links, expire pending requests).
 *
 * The Function URL is returned only to the OWNING org's admins and never
 * reaches a log or an audit row.
 */

import {
  DEPLOY_CAPABILITY, enableDeployLink, IN_PROGRESS_RUN_REQUEST_STATUSES, runnerJwksPath, type EnableDeployLinkDto, type RunnerCapability,
} from '@pipeline-builder/api-core/pipeline-runners';
import { isUniqueViolation } from '@pipeline-builder/pipeline-data';
import { deliverPush, verdictCode } from './delivery.js';
import type { RunnerDeps } from './deps.js';
import { finishRequest, recordRunnerFailure, recordRunnerSuccess } from './lifecycle.js';
import { eligibleRunners, RunnerRouteError, type EligibleRunner } from './routing.js';
import type { RunnerRow } from './store.js';
import { checkFunctionUrl } from './url-policy.js';
import { MAX_RUNNERS_PER_ORG, PENDING_STATUSES } from './vocabulary.js';

/** The runner as the API returns it. */
export interface RunnerDto {
  id: string;
  orgId: string;
  label: string;
  functionUrl: string | null;
  shareWithTeams: boolean;
  version: string | null;
  regions: string[];
  health: string;
  status: string;
  lastDeliveryAt: string | null;
  createdAt: string | null;
  /** This runner's own JWKS (absolute: PLATFORM_BASE_URL + its per-runner path). */
  jwksUrl: string;
  /** Pipelines linked to this runner (`pipeline_registry.runner_id`); 0 outside the list. */
  pipelineCount: number;
  /** What its bundle reported in its last pong (`deploy:1`: deploys enabled). */
  capabilities: RunnerCapability[];
  /** Teams this runner is shared with may also deploy through it. */
  shareDeploysWithTeams: boolean;
  /** The pipeline-name prefixes its stack allows, as its last pong reported them. */
  pipelinePrefixes: string[];
  /** Own active runner without `deploy:1`: the AWS console page that turns deploys on ({@link runnerEnableDeploy}). */
  enableDeploy: EnableDeployLinkDto | null;
  /** The AWS account the connector is pinned to (plain form), null until its first identity reply. */
  awsAccountId: string | null;
  /** Its home region, pinned with the account. */
  awsHomeRegion: string | null;
  /** A DIFFERENT account (or home region) a later reply came from: nothing is delivered until an admin confirms it. */
  accountMismatchId: string | null;
  homeRegionMismatch: string | null;
  /** EventBridge reporting health from its last events:1 pong; null when reporting is off (or unknown). */
  reporting: { failedEvents: number; lastEventAt: string | null } | null;
  /** The viewing org's default connector (explicitly, or as its only eligible one). */
  isDefault: boolean;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** A runner's public JWKS URL: PLATFORM_BASE_URL + `runnerJwksPath(id)`. */
export function runnerJwksUrl(runnerId: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = (env.PLATFORM_BASE_URL ?? '').trim().replace(/\/+$/, '');
  return `${base}${runnerJwksPath(runnerId)}`;
}

/**
 * How the OWNING org turns deploys on for `row` in its own AWS account (the
 * CloudFormation console's Update stack page, prefilled): only for an active
 * runner whose last pong did not list `deploy:1`. Null for every other org (an
 * inherited runner's stack is its owner's to change), and when the stack's
 * region can't be told from its endpoint.
 */
export function runnerEnableDeploy(row: RunnerRow, viewerOrgId: string, env: NodeJS.ProcessEnv = process.env): EnableDeployLinkDto | null {
  if (row.orgId !== viewerOrgId || row.status !== 'active' || (row.capabilities ?? []).includes(DEPLOY_CAPABILITY)) return null;
  return enableDeployLink({ runnerId: row.id, orgId: row.orgId, functionUrl: row.functionUrl, regions: row.regions ?? [], platformBaseUrl: env.PLATFORM_BASE_URL });
}

export function runnerDto(row: RunnerRow, viewerOrgId: string, pipelineCount = 0, isDefault = false): RunnerDto {
  return {
    id: row.id,
    orgId: row.orgId,
    label: row.label,
    // Own org's admins only — an inherited runner's URL is its owner's secret.
    functionUrl: row.orgId === viewerOrgId ? row.functionUrl : null,
    shareWithTeams: row.shareWithTeams,
    version: row.version ?? null,
    regions: row.regions ?? [],
    health: row.health,
    status: row.status,
    lastDeliveryAt: iso(row.lastDeliveryAt),
    createdAt: iso(row.createdAt),
    jwksUrl: runnerJwksUrl(row.id),
    pipelineCount,
    capabilities: row.capabilities ?? [],
    shareDeploysWithTeams: row.shareDeploysWithTeams,
    pipelinePrefixes: row.pipelinePrefixes ?? [],
    enableDeploy: runnerEnableDeploy(row, viewerOrgId),
    awsAccountId: row.awsAccountId ?? null,
    awsHomeRegion: row.awsHomeRegion ?? null,
    accountMismatchId: row.accountMismatchId ?? null,
    homeRegionMismatch: row.homeRegionMismatch ?? null,
    reporting: row.reportingFailedEvents == null ? null : { failedEvents: row.reportingFailedEvents, lastEventAt: iso(row.reportingLastEventAt) },
    isDefault,
  };
}

/**
 * The org's default connector: its explicit one, else — with exactly one
 * eligible connector — that one, implicitly (no row).
 */
export async function orgDefaultRunner(deps: RunnerDeps, orgId: string, eligible: readonly EligibleRunner[]): Promise<{ defaultRunnerId: string | null; defaultExplicit: boolean }> {
  const explicit = await deps.store.getRunnerDefault(orgId);
  if (explicit) return { defaultRunnerId: explicit.runnerId, defaultExplicit: true };
  return { defaultRunnerId: eligible.length === 1 ? eligible[0]!.runner.id : null, defaultExplicit: false };
}

export async function listRunners(deps: RunnerDeps, orgId: string, parentOrgId?: string) {
  const own = await deps.store.listRunners([orgId]);
  const eligible = await eligibleRunners(deps, orgId, parentOrgId);
  const inheritedRows = eligible.filter((e) => e.depth > 0);
  const names = inheritedRows.length > 0 ? await deps.hierarchy.names([...new Set(inheritedRows.map((e) => e.runner.orgId))]) : {};
  const counts = await deps.store.pipelineCounts([...own.map((r) => r.id), ...inheritedRows.map((e) => e.runner.id)]);
  const dflt = await orgDefaultRunner(deps, orgId, eligible);
  return {
    ...dflt,
    own: own.map((r) => runnerDto(r, orgId, counts.get(r.id) ?? 0, r.id === dflt.defaultRunnerId)),
    inherited: inheritedRows.map((e) => ({
      ...runnerDto(e.runner, orgId, counts.get(e.runner.id) ?? 0, e.runner.id === dflt.defaultRunnerId),
      fromOrgId: e.runner.orgId,
      fromOrgName: names[e.runner.orgId.toLowerCase()] ?? e.runner.orgId,
    })),
  };
}

const labelTaken = (label: string) => new RunnerRouteError('RUNNER_LABEL_TAKEN',
  `Another account connector of your organization is already named "${label}" (names are unique, ignoring case — setup-account --account finds a connector by its id or name). Pick another name, or revoke that connector first.`,
  { runnerLabel: label });

/** Refuse 409 RUNNER_LABEL_TAKEN when another non-revoked connector of the org has `label` (ignoring case). */
async function requireFreeLabel(deps: RunnerDeps, orgId: string, label: string, exceptId?: string): Promise<void> {
  const wanted = label.toLowerCase();
  const clash = (await deps.store.listRunners([orgId])).some((r) => r.id !== exceptId && r.status !== 'revoked' && r.label.toLowerCase() === wanted);
  if (clash) throw labelTaken(label);
}

/** A runner write, with the database's one-label-per-org index (a concurrent writer that won) answered as RUNNER_LABEL_TAKEN. */
async function labelSafe<T>(label: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isUniqueViolation(err)) throw labelTaken(label);
    throw err;
  }
}

/** Ping a (possibly not yet stored) runner; refuses unless it answers `pong`. */
async function requirePong(deps: RunnerDeps, runner: RunnerRow, requestedBy: string) {
  const verdict = await deliverPush(deps, runner, { runnerId: runner.id, requestId: deps.newId(), action: 'ping', requestedBy });
  if (verdict.kind !== 'success') {
    throw new RunnerRouteError('RUNNER_PING_FAILED', `The runner did not answer the signed ping (${verdictCode(verdict)}). Check that it is deployed and its RUNNER_ID is ${runner.id}.`, { runnerLabel: runner.label });
  }
  return verdict;
}

export interface RegisterInput { label: string; functionUrl?: string; regions?: string[] }

/**
 * Register a runner. Register-then-deploy: without a URL the runner is created
 * `pending` (its id goes into the stack as RUNNER_ID; the PATCH that sets the
 * URL pings it and activates it). With a URL it is pinged now (aud = its new
 * id) and created `active` only after a pong.
 */
export async function registerRunner(deps: RunnerDeps, orgId: string, userId: string, input: RegisterInput): Promise<RunnerRow> {
  const url = input.functionUrl === undefined ? null : checkFunctionUrl(input.functionUrl);
  if (url && !url.ok) throw new RunnerRouteError('VALIDATION_ERROR', url.error);
  if ((await deps.store.countRunners(orgId)) >= MAX_RUNNERS_PER_ORG) {
    throw new RunnerRouteError('RUNNER_LIMIT', `An organization can register at most ${MAX_RUNNERS_PER_ORG} pipeline runners.`);
  }
  await requireFreeLabel(deps, orgId, input.label);
  const now = new Date(deps.now());
  const draft: RunnerRow = {
    id: deps.newId(),
    orgId,
    label: input.label,
    functionUrl: url?.ok ? url.url : null,
    shareWithTeams: true,
    version: null,
    regions: input.regions ?? [],
    health: 'healthy',
    status: url ? 'active' : 'pending',
    consecutiveFailures: 0,
    createdBy: userId,
    createdAt: now,
    updatedAt: now,
    lastDeliveryAt: null,
    capabilities: [],
    pipelinePrefixes: [],
    shareDeploysWithTeams: false,
    awsAccountId: null,
    awsHomeRegion: null,
    accountMismatchId: null,
    homeRegionMismatch: null,
    reportingFailedEvents: null,
    reportingLastEventAt: null,
  };
  if (!url) return labelSafe(input.label, () => deps.store.insertRunner(draft));
  const pong = await requirePong(deps, draft, userId);
  const stored = await labelSafe(input.label, () => deps.store.insertRunner({
    ...draft,
    version: pong.runnerVersion ?? null,
    regions: input.regions ?? pong.regions ?? [],
    capabilities: pong.capabilities ?? [],
    pipelinePrefixes: pong.pipelinePrefixes ?? [],
    lastDeliveryAt: new Date(deps.now()),
  }));
  return stored;
}

/** The caller's OWN runner (inherited and other orgs' runners are not found). */
export async function ownRunner(deps: RunnerDeps, orgId: string, id: string): Promise<RunnerRow> {
  const runner = /^[0-9a-f-]{36}$/i.test(id) ? await deps.store.getRunner(id) : null;
  if (!runner || runner.orgId !== orgId) throw new RunnerRouteError('NOT_FOUND', 'Pipeline runner not found.');
  return runner;
}

/** The caller's own runner, refused 409 RUNNER_REVOKED once revoked (only listing and revoke accept one). */
async function ownLiveRunner(deps: RunnerDeps, orgId: string, id: string): Promise<RunnerRow> {
  const runner = await ownRunner(deps, orgId, id);
  if (runner.status === 'revoked') throw new RunnerRouteError('RUNNER_REVOKED', 'This pipeline runner was revoked.', { runnerLabel: runner.label });
  return runner;
}

export interface UpdateInput { label?: string; shareWithTeams?: boolean; shareDeploysWithTeams?: boolean; functionUrl?: string }

export async function updateRunner(deps: RunnerDeps, orgId: string, userId: string, id: string, input: UpdateInput): Promise<{ runner: RunnerRow; changed: string[]; previousLabel: string }> {
  const runner = await ownLiveRunner(deps, orgId, id);
  const patch: Partial<RunnerRow> = {};
  const changed: string[] = [];
  if (input.label !== undefined && input.label !== runner.label) {
    await requireFreeLabel(deps, orgId, input.label, runner.id);
    patch.label = input.label;
    changed.push('label');
  }
  if (input.shareWithTeams !== undefined && input.shareWithTeams !== runner.shareWithTeams) { patch.shareWithTeams = input.shareWithTeams; changed.push('shareWithTeams'); }
  // Deploys by teams ride on the runner being shared with them at all: deploys
  // through an ancestor's runner need BOTH (eligibility already requires
  // shareWithTeams); un-sharing it turns team deploys off too.
  const sharedAfter = patch.shareWithTeams ?? runner.shareWithTeams;
  const deploysAfter = sharedAfter ? (input.shareDeploysWithTeams ?? runner.shareDeploysWithTeams) : false;
  if (deploysAfter !== runner.shareDeploysWithTeams) { patch.shareDeploysWithTeams = deploysAfter; changed.push('shareDeploysWithTeams'); }
  if (input.functionUrl !== undefined) {
    const url = checkFunctionUrl(input.functionUrl);
    if (!url.ok) throw new RunnerRouteError('VALIDATION_ERROR', url.error);
    if (url.url !== runner.functionUrl || runner.status === 'pending') {
      // The deployed stack's ping (aud = this runner's id): a pending runner becomes active.
      const pong = await requirePong(deps, { ...runner, functionUrl: url.url }, userId);
      Object.assign(patch, {
        functionUrl: url.url,
        health: 'healthy',
        consecutiveFailures: 0,
        lastDeliveryAt: new Date(deps.now()),
        ...(pong.runnerVersion ? { version: pong.runnerVersion } : {}),
        ...(pong.regions && runner.regions.length === 0 ? { regions: pong.regions } : {}),
        capabilities: pong.capabilities ?? [],
        pipelinePrefixes: pong.pipelinePrefixes ?? [],
        ...(runner.status === 'pending' ? { status: 'active' } : {}),
      });
      changed.push('functionUrl');
      if (runner.status === 'pending') changed.push('status');
    }
  }
  if (changed.length === 0) return { runner, changed, previousLabel: runner.label };
  // Un-sharing needs no link cleanup: a team's pipeline linked to this runner
  // no longer finds it eligible, so its next run goes through discovery.
  const updated = (await labelSafe(patch.label ?? runner.label, () => deps.store.updateRunner(runner.id, patch))) ?? runner;
  // A team may only default to a parent's connector shared with it for deploys:
  // un-sharing it (or its deploys) removes those teams' defaults on it.
  if (runner.shareDeploysWithTeams && !updated.shareDeploysWithTeams) await deps.store.clearRunnerDefaults(runner.id, { exceptOrgId: orgId });
  return { runner: updated, changed, previousLabel: runner.label };
}

/**
 * Accept the AWS account a flagged connector now answers from: it becomes the
 * pinned account, the flag clears and delivery resumes. Refused when the
 * connector has no pending account change.
 */
export async function confirmRunnerAccount(deps: RunnerDeps, orgId: string, id: string): Promise<{
  runner: RunnerRow; previousAccountId: string | null; accountId: string; previousHomeRegion: string | null; homeRegion: string | null;
}> {
  const runner = await ownRunner(deps, orgId, id);
  if (runner.status === 'revoked') throw new RunnerRouteError('RUNNER_REVOKED', 'This account connector was revoked.', { runnerLabel: runner.label });
  const accountId = runner.accountMismatchId;
  if (!accountId) throw new RunnerRouteError('VALIDATION_ERROR', 'This account connector has no AWS account change to confirm.');
  const updated = (await deps.store.updateRunner(runner.id, {
    awsAccountId: accountId,
    awsHomeRegion: runner.homeRegionMismatch ?? runner.awsHomeRegion,
    accountMismatchId: null,
    homeRegionMismatch: null,
    health: 'healthy',
    consecutiveFailures: 0,
  })) ?? runner;
  return {
    runner: updated,
    previousAccountId: runner.awsAccountId ?? null,
    accountId,
    previousHomeRegion: runner.awsHomeRegion ?? null,
    homeRegion: updated.awsHomeRegion ?? null,
  };
}

export async function testRunner(deps: RunnerDeps, orgId: string, userId: string, id: string): Promise<{ ok: boolean; outcome?: string; errorCode?: string }> {
  const runner = await ownLiveRunner(deps, orgId, id);
  if (runner.status === 'pending' || !runner.functionUrl) {
    throw new RunnerRouteError('RUNNER_PENDING', 'This pipeline runner has no URL yet: deploy its stack, then set its Function URL.', { runnerLabel: runner.label });
  }
  const verdict = await deliverPush(deps, runner, { runnerId: runner.id, requestId: deps.newId(), action: 'ping', requestedBy: userId });
  if (verdict.kind === 'success') {
    // Healthy again: paused requests resume.
    await recordRunnerSuccess(deps, runner, verdict);
    return { ok: true, outcome: verdict.outcome };
  }
  if (verdict.kind === 'retry' && verdict.transport) await recordRunnerFailure(deps, runner, verdict.immediate);
  return { ok: false, errorCode: verdictCode(verdict) };
}

export async function revokeRunner(deps: RunnerDeps, orgId: string, id: string): Promise<{ runner: RunnerRow; linksCleared: number; requestsExpired: number }> {
  const runner = await ownRunner(deps, orgId, id);
  const revoked = runner.status === 'revoked' ? runner : ((await deps.store.updateRunner(runner.id, { status: 'revoked' })) ?? runner);
  const linksCleared = await deps.store.clearRunnerLinks(runner.id);
  // It can no longer be anyone's default — its own org's or a team's.
  await deps.store.clearRunnerDefaults(runner.id);
  let requestsExpired = 0;
  // Running deploys / undeploys too: their build can no longer be watched through this runner.
  for (const r of await deps.store.listRunnerRequests(runner.id, [...PENDING_STATUSES, ...IN_PROGRESS_RUN_REQUEST_STATUSES])) {
    if (await finishRequest(deps, r, 'expired', { errorCode: 'RUNNER_REVOKED' })) requestsExpired++;
  }
  return { runner: revoked, linksCleared, requestsExpired };
}

/**
 * Make `runnerId` the org's default connector: one of its own active
 * connectors, or a parent's shared with it for deploys. Refused 404 for
 * anything else the org can't see, 409 RUNNER_NOT_DEPLOYABLE (reason
 * `team_deploys_not_shared`) for a parent's not shared for deploys.
 */
export async function setOrgDefaultRunner(
  deps: RunnerDeps, orgId: string, parentOrgId: string | undefined, userId: string, runnerId: string,
): Promise<{ runner: RunnerRow; previousRunnerId: string | null }> {
  const hit = (await eligibleRunners(deps, orgId, parentOrgId)).find((e) => e.runner.id.toLowerCase() === runnerId.toLowerCase());
  if (!hit) throw new RunnerRouteError('NOT_FOUND', 'Pipeline runner not found.');
  if (hit.depth > 0 && !hit.runner.shareDeploysWithTeams) {
    throw new RunnerRouteError('RUNNER_NOT_DEPLOYABLE',
      `Pipeline runner "${hit.runner.label}" can't be your default: its owner hasn't shared deploys with teams.`,
      { runnerLabel: hit.runner.label, reason: 'team_deploys_not_shared' });
  }
  const previousRunnerId = await deps.store.setRunnerDefault(orgId, hit.runner.id, userId);
  return { runner: hit.runner, previousRunnerId };
}

/** Clear the org's default connector; returns the runner it named (null: there was none). */
export async function clearOrgDefaultRunner(deps: RunnerDeps, orgId: string): Promise<string | null> {
  return deps.store.clearRunnerDefault(orgId);
}
