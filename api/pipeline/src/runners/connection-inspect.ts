// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate from Git reading a repository through a CodeConnections connection
 * — the person's "Read through a CodeConnections connection" choice
 * (`repoRead: 'connection'`), for ANY provider: GitHub, GitLab, Bitbucket and
 * their self-managed servers. AWS offers no API that reads files through a
 * connection, so a pipeline runner in the connection's account clones the
 * repository in a short CodeBuild job (inspect_connection_start) and hands back
 * a bounded snapshot once it's done (inspect_connection_status) — about a
 * minute, polled every {@link INSPECT_CONNECTION_POLL_MS} up to
 * {@link INSPECT_CONNECTION_DEADLINE_MS}.
 *
 *  - {@link connectionReadRoute}: which runner (the one named, else the usable
 *    one — stage 2's choice for the `inspect_connection:1` capability) and the
 *    region: the connection's own, which the runner must allow. No runner call.
 *  - {@link inspectThroughConnection}: start, poll, the snapshot — or a
 *    {@link ConnectionReadError} whose reason the person can act on.
 *  - {@link snapshotGitHubReader}: the snapshot as the GitHub analyzer's
 *    reader, so the analysis is the SAME analyzer's as a direct read.
 */

import { createLogger } from '@pipeline-builder/api-core';
import {
  INSPECT_CONNECTION_DEADLINE_MS, INSPECT_CONNECTION_POLL_MS, inspectConnectionRepositoryProblem,
  type InspectConnectionRepository, type InspectConnectionState, type SourceOptionsUnavailableReason,
} from '@pipeline-builder/api-core/pipeline-runners';
import { connectionArnParts, type RepositorySnapshot } from '@pipeline-builder/api-core/pipeline-source';
import { deliverPush, verdictCode, type ReplyVerdict } from './delivery.js';
import type { RunnerDeps } from './deps.js';
import { recordRunnerFailure, recordRunnerSuccess } from './lifecycle.js';
import { chooseListingRunner, listingBlocker, updateCommandFor, type RunnerChoiceQuery } from './source-options.js';
import type { RunnerRow } from './store.js';
import type { GitHubReader, GitHubResponse } from '../services/git-analysis/github-analyzer.js';

const logger = createLogger('runner-connection-inspect');

/** Why a read through a connection didn't happen. */
export type ConnectionReadReason =
  | Exclude<SourceOptionsUnavailableReason, 'rate_limited'>
  /** The runner refused the connection (`refusal`: its SOURCE_* code). */
  | 'connection_unusable'
  /** The connection's region isn't one the runner inspects in (its own stack's). */
  | 'region_unsupported'
  /** The runner's inspect project is at its build limit. */
  | 'busy'
  /** The clone failed: the connection can't read the repository, or the branch isn't there. */
  | 'clone_failed'
  /** The build failed collecting the snapshot, or answered something unusable. */
  | 'inspection_failed'
  /** Past the deadline (or CodeBuild's own timeout). */
  | 'timed_out';

const CONNECTION_REFUSAL_TEXT: Record<string, string> = {
  SOURCE_CONNECTION_NOT_FOUND: 'That connection doesn\'t exist in the pipeline runner\'s AWS account.',
  SOURCE_CONNECTION_NOT_AVAILABLE: 'That connection isn\'t available yet — finish its handshake in the AWS console, then Generate again.',
  SOURCE_CONNECTION_WRONG_ACCOUNT: 'That connection is in another AWS account than the pipeline runner\'s.',
  SOURCE_CONNECTION_WRONG_REGION: 'That connection is in another region than the one it was read in.',
  SOURCE_CONNECTION_WRONG_PROVIDER: 'That connection is for another Git provider or server than this repository\'s.',
};

const CONNECTION_READ_TEXT: Record<ConnectionReadReason, string> = {
  no_runner: 'Reading through a connection needs a pipeline runner in the connection\'s AWS account.',
  runner_choice_required: 'Several pipeline runners can read it — choose one under "Deploy with".',
  runner_update_required: 'The pipeline runner needs an update before it can read through a connection.',
  runner_unreachable: 'The pipeline runner could not be reached to read the repository. Try again, or choose another way to read it.',
  team_deploys_not_shared: 'The pipeline runner\'s owner hasn\'t shared it with your team.',
  connection_unusable: 'That connection can\'t be used to read this repository.',
  region_unsupported: 'Reading through a connection runs in the pipeline runner\'s own region — choose a connection in that region.',
  busy: 'The pipeline runner is already reading other repositories. Try again in a minute.',
  clone_failed: 'The connection couldn\'t clone the repository — check that its app is installed on the repository\'s owner and that the branch exists.',
  inspection_failed: 'Reading the repository through the connection failed. Try again, or choose another way to read it.',
  timed_out: 'Reading the repository through the connection took too long. Try again, or choose another way to read it.',
};

/** What a reason tells the person (a connection refusal names which). */
export function connectionReadMessage(reason: ConnectionReadReason, refusal?: string): string {
  return (reason === 'connection_unusable' && refusal && CONNECTION_REFUSAL_TEXT[refusal]) || CONNECTION_READ_TEXT[reason];
}

/** The read through a connection didn't happen — answered as REPOSITORY_CONNECTION_READ_FAILED with `reason`. */
export class ConnectionReadError extends Error {
  constructor(readonly reason: ConnectionReadReason, readonly extra: { refusal?: string; updateCommand?: string } = {}) {
    super(connectionReadMessage(reason, extra.refusal));
    this.name = 'ConnectionReadError';
  }

  get refusal(): string | undefined { return this.extra.refusal; }
  get updateCommand(): string | undefined { return this.extra.updateCommand; }
}

/** Where a read through a connection runs. */
export type ConnectionReadRoute =
  | { available: true; runner: RunnerRow; region: string }
  | { available: false; reason: ConnectionReadReason; updateCommand?: string };

/** The runner and region a read through `connectionArn` runs on, or why none can (no runner call). */
export async function connectionReadRoute(deps: RunnerDeps, q: RunnerChoiceQuery & { connectionArn: string }): Promise<ConnectionReadRoute> {
  const parts = connectionArnParts(q.connectionArn);
  if (!parts) return { available: false, reason: 'connection_unusable' };
  const avail = await deps.runnersAvailable();
  if (!avail.available) return { available: false, reason: 'runner_unreachable' };
  const chosen = await chooseListingRunner(deps, q, 'inspect_connection_start');
  if ('available' in chosen) return chosen.reason === 'rate_limited' ? { available: false, reason: 'runner_unreachable' } : chosen as ConnectionReadRoute;
  const blocker = listingBlocker(deps, chosen.entry, 'inspect_connection_start');
  if (blocker) return blocker.reason === 'rate_limited' ? { available: false, reason: 'runner_unreachable' } : blocker as ConnectionReadRoute;
  const { runner } = chosen.entry;
  // The connection is regional: it is read where it lives, which the runner must allow.
  if (!(runner.regions ?? []).includes(parts.region)) return { available: false, reason: 'region_unsupported' };
  return { available: true, runner, region: parts.region };
}

/** What to clone: the connection, the repository (host + `owner/…/repo`), the branch ('' = default) and directory ('' = root). */
export interface ConnectionReadRequest {
  userId: string;
  connectionArn: string;
  repository: InspectConnectionRepository;
  branch: string;
  subdirectory: string;
}

/** How long to wait, and who listens. */
export interface ConnectionReadOptions {
  signal?: AbortSignal;
  /** Each state as it happens: `starting`, then the build's. */
  onProgress?: (state: 'starting' | InspectConnectionState) => void;
  pollMs?: number;
  deadlineMs?: number;
}

/** Status reads that may drop in a row before the runner counts as unreachable. */
const MAX_DROPPED_POLLS = 3;

/** A start refusal (or failure) as the reason to report. */
function startFailure(runner: RunnerRow, verdict: ReplyVerdict): ConnectionReadError {
  const code = verdictCode(verdict);
  if (code && code in CONNECTION_REFUSAL_TEXT) return new ConnectionReadError('connection_unusable', { refusal: code });
  if (code === 'INSPECT_REGION_UNSUPPORTED' || code === 'SOURCE_REGION_NOT_ALLOWED') return new ConnectionReadError('region_unsupported');
  if (code === 'INSPECT_BUSY') return new ConnectionReadError('busy');
  if (code === 'RUNNER_PERMISSION_DENIED') return new ConnectionReadError('runner_update_required', { updateCommand: updateCommandFor(runner) });
  logger.warn('Starting a repository inspection through a connection failed', { runnerId: runner.id, code: code ?? 'NO_BUILD' });
  return new ConnectionReadError('runner_unreachable');
}

/** Wait `ms`, or reject at once when the caller leaves. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Repository inspection aborted'));
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new Error('Repository inspection aborted')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Start the runner's inspect build on the repository and wait for its snapshot. */
export async function inspectThroughConnection(
  deps: RunnerDeps,
  route: { runner: RunnerRow; region: string },
  req: ConnectionReadRequest,
  opts: ConnectionReadOptions = {},
): Promise<RepositorySnapshot> {
  // Never sign what the runner's verifier refuses (it would page as SIGNATURE_INVALID).
  if (inspectConnectionRepositoryProblem(req.repository)) throw new ConnectionReadError('inspection_failed');
  const { runner, region } = route;
  const pollMs = opts.pollMs ?? INSPECT_CONNECTION_POLL_MS;
  const deadline = Date.now() + (opts.deadlineMs ?? INSPECT_CONNECTION_DEADLINE_MS);

  opts.onProgress?.('starting');
  const started = await deliverPush(deps, runner, {
    runnerId: runner.id,
    requestId: deps.newId(),
    action: 'inspect_connection_start',
    requestedBy: req.userId,
    inspectConnection: {
      kind: 'start', region, connectionArn: req.connectionArn, repository: req.repository, branch: req.branch, subdirectory: req.subdirectory,
    },
  });
  if (started.kind !== 'success' || !started.inspectionBuildId) {
    if (started.kind === 'retry' && started.transport) await recordRunnerFailure(deps, runner, started.immediate);
    throw startFailure(runner, started);
  }
  await recordRunnerSuccess(deps, runner, started);
  const buildId = started.inspectionBuildId;

  let dropped = 0;
  let last: InspectConnectionState | undefined;
  for (;;) {
    if (Date.now() >= deadline) throw new ConnectionReadError('timed_out');
    await pause(pollMs, opts.signal);
    const verdict = await deliverPush(deps, runner, {
      runnerId: runner.id,
      requestId: deps.newId(),
      action: 'inspect_connection_status',
      requestedBy: req.userId,
      inspectConnection: { kind: 'status', region, buildId },
    });
    if (opts.signal?.aborted) throw new Error('Repository inspection aborted');
    if (verdict.kind !== 'success' || !verdict.inspection) {
      // A dropped read is ridden out; a refusal (no such build) ends it.
      if (verdict.kind === 'retry' && ++dropped <= MAX_DROPPED_POLLS) continue;
      if (verdict.kind === 'retry' && verdict.transport) await recordRunnerFailure(deps, runner, verdict.immediate);
      logger.warn('Reading a repository inspection\'s status failed', { runnerId: runner.id, code: verdictCode(verdict) ?? 'NO_STATUS' });
      throw new ConnectionReadError(verdict.kind === 'retry' ? 'runner_unreachable' : 'inspection_failed');
    }
    dropped = 0;
    const status = verdict.inspection;
    if (status.state !== last) opts.onProgress?.(status.state);
    last = status.state;
    if (status.state === 'succeeded') return status.snapshot;
    if (status.state === 'failed') throw new ConnectionReadError(status.failedPhase === 'source' ? 'clone_failed' : 'inspection_failed');
    if (status.state === 'timed_out') throw new ConnectionReadError('timed_out');
  }
}

const ok = (body: unknown): GitHubResponse => ({ ok: true, status: 200, statusText: 'OK', json: <T>() => body as T });
const missing: GitHubResponse = { ok: false, status: 404, statusText: 'Not Found', json: <T>() => ({}) as T };

/**
 * A snapshot as the GitHub analyzer's reader: the repository's metadata (its
 * branch), its languages (bytes), each collected listing and file — 404 for
 * anything it doesn't hold, exactly as the host answers a path that isn't there.
 */
export function snapshotGitHubReader(snapshot: RepositorySnapshot): GitHubReader {
  return {
    authenticated: true,
    repo: async () => ok(snapshot.branch ? { default_branch: snapshot.branch } : {}),
    languages: async () => ok(snapshot.languages),
    contents: async (path) => {
      const listing = snapshot.listings[path];
      if (listing) return ok(listing);
      const content = snapshot.files[path];
      if (content === undefined) return missing;
      return ok({ name: path.slice(path.lastIndexOf('/') + 1), type: 'file', encoding: 'base64', content });
    },
  };
}
