// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate from Git reading a private GitHub repository with the org's stored
 * token, through a pipeline runner (inspect_repository): which runner and
 * region, whether it can (the prompt's "Use the stored GitHub token" choice),
 * and a GitHubReader whose reads are batched into signed requests and whose
 * answers are checked before the analyzer sees them.
 */

import { beforeEach, describe, expect, it } from '@jest/globals';
import { SOURCES_SETUP_COMMAND } from '@pipeline-builder/api-core/pipeline-runners';
import { runnerGitHubReader, storedTokenRoute, StoredTokenUnavailableError } from '../../src/runners/repository-inspect.js';
import { claimsOf, ORG, reply, runnerRow, testDeps } from '../helpers/runner-fakes.js';

let deps: ReturnType<typeof testDeps>;
const add = (over: Parameters<typeof runnerRow>[0] = {}) => { const r = runnerRow({ capabilities: ['sources:1', 'inspect:1'], ...over }); deps.store.runners.set(r.id, r); return r; };
const q = (over: Record<string, unknown> = {}) => ({ orgId: ORG, userId: 'user-1', ...over });

beforeEach(() => { deps = testDeps(); });

describe('storedTokenRoute', () => {
  it('the only usable runner, in its only region', async () => {
    const r = add();
    expect(await storedTokenRoute(deps, q())).toEqual({ available: true, runner: r, region: 'us-east-1' });
  });

  it('a named runner and region; a runner with several regions reads from its first unless one is named', async () => {
    const r = add({ regions: ['eu-west-2', 'us-east-1'] });
    expect(await storedTokenRoute(deps, q({ runnerId: r.id }))).toMatchObject({ available: true, region: 'eu-west-2' });
    expect(await storedTokenRoute(deps, q({ runnerId: r.id, region: 'us-east-1' }))).toMatchObject({ available: true, region: 'us-east-1' });
  });

  it('says why it can\'t: no runner, an update (with the command), or unreachable', async () => {
    expect(await storedTokenRoute(deps, q())).toEqual({ available: false, reason: 'no_runner' });
    deps.store.runners.clear();
    add({ capabilities: ['sources:1'] });
    expect(await storedTokenRoute(deps, q())).toEqual({ available: false, reason: 'runner_update_required', updateCommand: SOURCES_SETUP_COMMAND });
    deps.store.runners.clear();
    add({ health: 'unreachable' });
    expect(await storedTokenRoute(deps, q())).toEqual({ available: false, reason: 'runner_unreachable' });
  });
});

describe('runnerGitHubReader', () => {
  const route = () => ({ runner: add(), region: 'us-east-1' });
  const ctx = { orgId: ORG, userId: 'user-1', owner: 'AcmeCorp', repo: 'api' };

  it('batches the reads one round makes into ONE signed inspect_repository, and checks each answer', async () => {
    deps.fetchMock.mockResolvedValue(reply(200, {
      outcome: 'repository_reads',
      runnerVersion: '9.9.9',
      results: [{ status: 200, body: { default_branch: 'main', private: true } }, { status: 200, body: { Python: 'lots' } }],
    }));
    const reader = runnerGitHubReader(deps, route(), ctx);
    expect(reader.authenticated).toBe(true);
    const [repo, langs] = await Promise.all([reader.repo(), reader.languages()]);
    expect(deps.fetchMock).toHaveBeenCalledTimes(1);
    const claims = claimsOf(String(deps.fetchMock.mock.calls[0]![1].body));
    expect(claims).toMatchObject({ action: 'inspect_repository', inspect: { orgId: ORG, region: 'us-east-1', repository: { owner: 'AcmeCorp', repo: 'api' }, reads: [{ kind: 'repo' }, { kind: 'languages' }] } });
    expect(claims).not.toHaveProperty('pipelineId');
    expect({ ok: repo.ok, status: repo.status, body: repo.json() }).toEqual({ ok: true, status: 200, body: { default_branch: 'main', private: true } });
    // A language map that isn't one is a failed read, never handed to the analyzer.
    expect({ ok: langs.ok, status: langs.status }).toEqual({ ok: false, status: 502 });
  });

  it('never sends a read the runner would refuse (it would page as SIGNATURE_INVALID): a bad path answers 400 locally', async () => {
    const reader = runnerGitHubReader(deps, route(), ctx);
    const res = await reader.contents('.github/workflows/a?b.yml', 'main');
    expect(res.status).toBe(400);
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it('a stored token the runner can\'t find is StoredTokenUnavailableError token_missing', async () => {
    deps.fetchMock.mockResolvedValue(reply(409, { errorCode: 'GITHUB_TOKEN_MISSING', runnerVersion: '9.9.9' }));
    const reader = runnerGitHubReader(deps, route(), ctx);
    await expect(reader.repo()).rejects.toEqual(expect.objectContaining({ name: 'StoredTokenUnavailableError', reason: 'token_missing' }));
  });

  it('a role without the read grant asks for an update; anything else is unreachable', async () => {
    deps.fetchMock.mockResolvedValue(reply(403, { errorCode: 'RUNNER_PERMISSION_DENIED', runnerVersion: '9.9.9' }));
    await expect(runnerGitHubReader(deps, route(), ctx).repo()).rejects.toEqual(expect.objectContaining({ reason: 'runner_update_required', updateCommand: SOURCES_SETUP_COMMAND }));
    deps.fetchMock.mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    const err = await runnerGitHubReader(deps, route(), ctx).repo().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoredTokenUnavailableError);
    expect((err as StoredTokenUnavailableError).reason).toBe('runner_unreachable');
  });
});

describe('runnerGitHubReader: replies that do not line up, and redirects', () => {
  const route = () => ({ runner: add(), region: 'us-east-1' });
  const ctx = { orgId: ORG, userId: 'user-1', owner: 'AcmeCorp', repo: 'api' };

  it('a reply with fewer (or more) results than reads is unusable: every read fails runner_unreachable — no result is assigned to the wrong read', async () => {
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'repository_reads', runnerVersion: '9.9.9', results: [{ status: 200, body: { default_branch: 'main' } }] }));
    const reader = runnerGitHubReader(deps, route(), ctx);
    const settled = await Promise.allSettled([reader.repo(), reader.languages()]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected']);
    for (const s of settled) expect((s as PromiseRejectedResult).reason).toEqual(expect.objectContaining({ name: 'StoredTokenUnavailableError', reason: 'runner_unreachable' }));
  });

  it('a 3xx answer (a renamed repository) reaches the analyzer as that status, not ok', async () => {
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'repository_reads', runnerVersion: '9.9.9', results: [{ status: 301, body: null }] }));
    const res = await runnerGitHubReader(deps, route(), ctx).repo();
    expect({ ok: res.ok, status: res.status }).toEqual({ ok: false, status: 301 });
  });
});

describe('storedTokenRoute with several runners', () => {
  it('several usable runners and none named or used before: runner_choice_required, with its own message', async () => {
    const { storedTokenMessage } = await import('../../src/runners/repository-inspect.js');
    add();
    add();
    expect(await storedTokenRoute(deps, q())).toEqual({ available: false, reason: 'runner_choice_required' });
    expect(storedTokenMessage('runner_choice_required')).toContain('choose');
    expect(storedTokenMessage('no_runner')).not.toContain('several');
  });
});
