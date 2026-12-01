// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's connection inspection — Generate from Git reading a private
 * repository on ANY provider (GitHub, GitLab, Bitbucket and their self-managed
 * servers) through a CodeConnections connection. AWS offers no API that reads
 * files through a connection; CodeBuild can CLONE through one, so:
 *
 *  1. `inspect_connection_start` checks the connection like check_source does
 *     (this account, AVAILABLE, serving the repository's host — runner-sources
 *     `checkConnection`) and in the runner stack's OWN region, where the inspect
 *     project lives, then starts that project with the clone as a source
 *     override: the CodeBuild source type the connection's provider takes, the
 *     clone URL built here from the claim's validated host and path only, the
 *     branch as the source version, depth 1, and the connection as the source's
 *     auth. The build (runner-stack.json `InspectProject`, its buildspec from
 *     `utils/inspect-buildspec.ts`) collects exactly what an analysis reads and
 *     writes it to the stack's results bucket as `<build uuid>.json`.
 *  2. `inspect_connection_status` reads the build (one of THIS stack's inspect
 *     builds only) and, once it succeeded, that object — at most
 *     {@link INSPECT_MAX_REPLY_BYTES}, checked by api-core's
 *     `parseRepositorySnapshot`. It is NOT deleted on read: the platform rides out
 *     a dropped status reply by polling again, and a read-once delete turned a
 *     lost reply into a failed inspection. The bucket's one-day lifecycle (and
 *     its runner-only read access) bounds how long it stays.
 *
 * The snapshot is the repository owner's text; the platform fences it in the
 * prompt as untrusted data. Nothing here logs it.
 */

import { BatchGetBuildsCommand, StartBuildCommand, StopBuildCommand } from '@aws-sdk/client-codebuild';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { INSPECT_MAX_REPLY_BYTES, type RunInspectConnectionClaim } from '@pipeline-builder/api-core/pipeline-runners';
import { parseRepositorySnapshot, SOURCE_CONNECTION_PROVIDERS, type InspectionStatus } from '@pipeline-builder/api-core/pipeline-source';
import type { Sender } from './pipeline-tag.js';
import { checkConnection } from './runner-sources.js';

/** The stack's inspect project and results bucket, and the region they live in (the stack's). */
export interface InspectConnectionConfig {
  projectName: string;
  bucket: string;
  region: string;
}

/** The AWS clients the connection inspection uses. */
export interface InspectConnectionDeps {
  codeconnections(region: string): Sender;
  /** The stack region's CodeBuild. */
  codebuild(): Sender;
  /** The stack region's S3. */
  s3(): Sender;
}

type StartClaim = Extract<RunInspectConnectionClaim, { kind: 'start' }>;
type StatusClaim = Extract<RunInspectConnectionClaim, { kind: 'status' }>;
type StopClaim = Extract<RunInspectConnectionClaim, { kind: 'stop' }>;

const errName = (err: unknown): string => String((err as { name?: string })?.name ?? '');

/** A build's result object: its uuid (the build id after the project name), `.json`. */
function resultKey(buildId: string): string {
  return `${buildId.slice(buildId.indexOf(':') + 1)}.json`;
}

/** inspect_connection_start: the build it started, or the refusal. */
export async function startInspection(
  claim: StartClaim,
  accountId: string,
  config: InspectConnectionConfig,
  deps: InspectConnectionDeps,
): Promise<{ buildId: string } | 'INSPECT_REGION_UNSUPPORTED' | 'INSPECT_BUSY' | Exclude<Awaited<ReturnType<typeof checkConnection>>, object>> {
  // The inspect project is regional: a connection elsewhere can't be cloned from here.
  if (claim.region !== config.region) return 'INSPECT_REGION_UNSUPPORTED';
  const connection = await checkConnection(deps, { connectionArn: claim.connectionArn, region: claim.region, accountId, repoHost: claim.repository.host });
  if (typeof connection === 'string') return connection;

  const location = `https://${claim.repository.host}/${claim.repository.path.split('/').map(encodeURIComponent).join('/')}.git`;
  try {
    const out = await deps.codebuild().send(new StartBuildCommand({
      projectName: config.projectName,
      sourceTypeOverride: SOURCE_CONNECTION_PROVIDERS[connection.providerType].codebuildSourceType as never,
      sourceLocationOverride: location,
      ...(claim.branch ? { sourceVersion: claim.branch } : {}),
      gitCloneDepthOverride: 1,
      sourceAuthOverride: { type: 'CODECONNECTIONS', resource: claim.connectionArn },
      environmentVariablesOverride: [
        { name: 'INSPECT_BRANCH', value: claim.branch, type: 'PLAINTEXT' },
        { name: 'INSPECT_SUBDIRECTORY', value: claim.subdirectory, type: 'PLAINTEXT' },
      ],
    })) as { build?: { id?: string } };
    const buildId = out.build?.id;
    if (!buildId) throw new Error('StartBuild answered no build id');
    return { buildId };
  } catch (err) {
    if (errName(err) === 'AccountLimitExceededException') return 'INSPECT_BUSY';
    throw err;
  }
}

interface AwsBuild {
  id?: string;
  buildStatus?: string;
  currentPhase?: string;
  phases?: Array<{ phaseType?: string; phaseStatus?: string }>;
}

/** The phases a build waits in before it runs anything. */
const WAITING_PHASES = new Set(['SUBMITTED', 'QUEUED', 'PROVISIONING']);
/** The phases that fetch the source: a failure there is the clone's. */
const SOURCE_PHASES = new Set(['DOWNLOAD_SOURCE']);

/** Where a failed build failed. */
function failedPhase(build: AwsBuild): 'source' | 'build' | 'other' {
  if (build.buildStatus !== 'FAILED') return 'other';
  const failed = (build.phases ?? []).find((p) => p.phaseStatus === 'FAILED' || p.phaseStatus === 'FAULT');
  if (!failed?.phaseType) return 'other';
  return SOURCE_PHASES.has(failed.phaseType) ? 'source' : 'build';
}

/** The build's snapshot (re-readable until its expiry); null when it is missing, too large or malformed. */
async function readSnapshot(buildId: string, config: InspectConnectionConfig, deps: InspectConnectionDeps): Promise<InspectionStatus | null> {
  const key = resultKey(buildId);
  let text: string | null = null;
  try {
    const out = await deps.s3().send(new GetObjectCommand({ Bucket: config.bucket, Key: key })) as {
      ContentLength?: number; Body?: { transformToByteArray(): Promise<Uint8Array> };
    };
    if (out.Body && typeof out.ContentLength === 'number' && out.ContentLength <= INSPECT_MAX_REPLY_BYTES) {
      const bytes = await out.Body.transformToByteArray();
      if (bytes.byteLength <= INSPECT_MAX_REPLY_BYTES) text = Buffer.from(bytes).toString('utf8');
    }
  } catch (err) {
    if (errName(err) === 'NoSuchKey' || errName(err) === 'NotFound') return null;
    throw err;
  }
  if (text === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const snapshot = parseRepositorySnapshot(json);
  return snapshot ? { state: 'succeeded', snapshot } : null;
}

/** inspect_connection_status: the build's state (with the snapshot once it succeeded), or INSPECT_BUILD_NOT_FOUND. */
export async function inspectionStatus(
  claim: StatusClaim,
  config: InspectConnectionConfig,
  deps: InspectConnectionDeps,
): Promise<InspectionStatus | 'INSPECT_BUILD_NOT_FOUND'> {
  // Only this stack's own inspect builds — never another project's.
  if (!claim.buildId.startsWith(`${config.projectName}:`)) return 'INSPECT_BUILD_NOT_FOUND';
  const out = await deps.codebuild().send(new BatchGetBuildsCommand({ ids: [claim.buildId] })) as { builds?: AwsBuild[] };
  const build = (out.builds ?? []).find((b) => b.id === claim.buildId);
  if (!build) return 'INSPECT_BUILD_NOT_FOUND';
  switch (build.buildStatus) {
    case 'IN_PROGRESS':
      return { state: build.currentPhase && WAITING_PHASES.has(build.currentPhase) ? 'queued' : 'running' };
    case 'SUCCEEDED':
      return (await readSnapshot(claim.buildId, config, deps)) ?? { state: 'failed', failedPhase: 'build' };
    case 'TIMED_OUT':
      return { state: 'timed_out' };
    default:
      return { state: 'failed', failedPhase: failedPhase(build) };
  }
}

/**
 * inspect_connection_stop: end one of this stack's own inspect builds early —
 * the platform gave up on it (its deadline, a cancelled request, a failure after
 * the start). `stopped: false` when the build had already finished (CodeBuild
 * answers InvalidInputException); INSPECT_BUILD_NOT_FOUND for another project's
 * build or an unknown one. The snapshot, if any, still expires with the bucket.
 */
export async function stopInspection(
  claim: StopClaim,
  config: InspectConnectionConfig,
  deps: InspectConnectionDeps,
): Promise<{ stopped: boolean } | 'INSPECT_BUILD_NOT_FOUND'> {
  if (!claim.buildId.startsWith(`${config.projectName}:`)) return 'INSPECT_BUILD_NOT_FOUND';
  try {
    await deps.codebuild().send(new StopBuildCommand({ id: claim.buildId }));
    return { stopped: true };
  } catch (err) {
    if (errName(err) === 'InvalidInputException') return { stopped: false };
    if (errName(err) === 'ResourceNotFoundException') return 'INSPECT_BUILD_NOT_FOUND';
    throw err;
  }
}
