// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ONE order a connector is chosen in when the caller names none — the
 * create form's Deploy with, an existing pipeline's deploy panel, a deploy
 * through the API or CLI, the Source connection listing and the repository
 * reads all ask this:
 *
 *   1. the pipeline's last deploy runner (and its region);
 *   2. the org's default connector — its explicit one, else its only eligible
 *      connector — in its home region when allowed;
 *   3. the only usable runner;
 *   4. the caller's last-used runner;
 *   5. none: the caller chooses.
 *
 * Each step applies only to a runner that can do the job (`reason` null — the
 * caller judges that: deploy vs. listing differ). A default passed over at
 * step 2 is reported with its reason, so the picker can say why; a default
 * outranked at step 1 was not passed over and is not reported.
 */

import type { DefaultRunnerSkippedDto, DeployTargetReason, RunnerPickSource } from '@pipeline-builder/api-core/pipeline-runners';
import type { RunnerDeps } from './deps.js';
import type { EligibleRunner } from './routing.js';
import type { RunnerRow } from './store.js';

/** An eligible runner, judged for the job at hand (null reason: it can do it). */
export interface JudgedRunner {
  entry: EligibleRunner;
  reason: DeployTargetReason | null;
}

/** What the order needs besides the judged runners. */
export interface RunnerChoiceContext {
  /** The pipeline's most recent deploy request's runner and region (an existing pipeline only). */
  pipelineLast: { runnerId: string; region: string | null } | null;
  /** The org's default: its explicit one, else its only eligible connector; null when neither. */
  defaultId: string | null;
  defaultExplicit: boolean;
  /** The explicit default names a runner outside the eligible set (its owner stopped sharing it with teams). */
  defaultOutside: { runnerId: string; label: string } | null;
  /** The runner of the caller's most recent deploy request in the org. */
  lastUsedId: string | null;
}

/** The automatic pick (null: choose) and a default passed over on the way. */
export interface RunnerChoice {
  pick: { entry: EligibleRunner; region: string | null; via: Exclude<RunnerPickSource, 'explicit'> } | null;
  defaultSkipped: DefaultRunnerSkippedDto | null;
}

/** A connector's preselected region: its home region when it may deploy there, else its only region, else none (choose). */
export function preferredRegion(runner: Pick<RunnerRow, 'regions' | 'awsHomeRegion'>): string | null {
  const regions = runner.regions ?? [];
  if (runner.awsHomeRegion && regions.includes(runner.awsHomeRegion)) return runner.awsHomeRegion;
  return regions.length === 1 ? regions[0]! : null;
}

/** The only region, else none. */
const onlyRegion = (runner: Pick<RunnerRow, 'regions'>): string | null => ((runner.regions ?? []).length === 1 ? runner.regions[0]! : null);

/** Apply the order to `judged` (see the module doc). */
export function chooseByPrecedence(judged: readonly JudgedRunner[], ctx: RunnerChoiceContext): RunnerChoice {
  const find = (id: string | null) => (id ? judged.find((j) => j.entry.runner.id.toLowerCase() === id.toLowerCase()) : undefined);
  const usable = judged.filter((j) => j.reason === null);

  const last = ctx.pipelineLast ? find(ctx.pipelineLast.runnerId) : undefined;
  if (last && last.reason === null) {
    const region = ctx.pipelineLast!.region && (last.entry.runner.regions ?? []).includes(ctx.pipelineLast!.region)
      ? ctx.pipelineLast!.region
      : preferredRegion(last.entry.runner);
    return { pick: { entry: last.entry, region, via: 'pipeline_last_deploy' }, defaultSkipped: null };
  }

  let defaultSkipped: DefaultRunnerSkippedDto | null = null;
  const dflt = find(ctx.defaultId);
  if (dflt && dflt.reason === null) {
    return { pick: { entry: dflt.entry, region: preferredRegion(dflt.entry.runner), via: 'org_default' }, defaultSkipped: null };
  }
  if (dflt) defaultSkipped = { runnerId: dflt.entry.runner.id, label: dflt.entry.runner.label, reason: dflt.reason! };
  else if (ctx.defaultOutside) defaultSkipped = { ...ctx.defaultOutside, reason: 'team_deploys_not_shared' };

  if (usable.length === 1) return { pick: { entry: usable[0]!.entry, region: onlyRegion(usable[0]!.entry.runner), via: 'only_usable' }, defaultSkipped };
  const lastUsed = find(ctx.lastUsedId);
  if (lastUsed && lastUsed.reason === null) return { pick: { entry: lastUsed.entry, region: onlyRegion(lastUsed.entry.runner), via: 'last_used' }, defaultSkipped };
  return { pick: null, defaultSkipped };
}

/** Load the order's context for org `orgId` (and its pipeline `pipelineId`, when it exists), given its eligible runners. */
export async function loadChoiceContext(
  deps: RunnerDeps, q: { orgId: string; userId: string; pipelineId?: string }, eligible: readonly EligibleRunner[],
): Promise<RunnerChoiceContext> {
  const [explicit, lastUsedId, lastDeploy] = await Promise.all([
    deps.store.getRunnerDefault(q.orgId),
    deps.store.lastDeployRunnerOf(q.orgId, q.userId),
    q.pipelineId ? deps.store.latestDeploy(q.orgId, q.pipelineId) : Promise.resolve(null),
  ]);
  let pipelineLast: RunnerChoiceContext['pipelineLast'] = null;
  if (lastDeploy?.runnerId) {
    pipelineLast = { runnerId: lastDeploy.runnerId, region: (await deps.store.getDeploy(lastDeploy.id))?.region ?? null };
  }
  let defaultOutside: RunnerChoiceContext['defaultOutside'] = null;
  if (explicit && !eligible.some((e) => e.runner.id === explicit.runnerId)) {
    const row = await deps.store.getRunner(explicit.runnerId);
    if (row && row.status === 'active') defaultOutside = { runnerId: row.id, label: row.label };
  }
  const implicit = !explicit && eligible.length === 1 ? eligible[0]!.runner.id : null;
  return {
    pipelineLast,
    defaultId: explicit?.runnerId ?? implicit,
    defaultExplicit: !!explicit,
    defaultOutside,
    lastUsedId,
  };
}
