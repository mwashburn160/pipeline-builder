// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Regression tests for the low-severity review items (health race, the
 * pending-start race, admin-ping version bookkeeping, runners unavailable)
 * — each failed before its fix.
 */

import { jest, describe, expect, it, beforeEach, afterEach } from '@jest/globals';

const mockFindById = jest.fn<(id: string, orgId: string) => Promise<unknown>>();
jest.unstable_mockModule('../../src/services/pipeline-service.js', () => ({ pipelineService: { findById: mockFindById } }));

const { recordRunnerFailure } = await import('../../src/runners/lifecycle.js');
const { enqueueRun } = await import('../../src/runners/routing.js');
const { routeExecution } = await import('../../src/runners/execution-routing.js');
const { ORG, PIPE, runnerRow, testDeps } = await import('../helpers/runner-fakes.js');

type Deps = ReturnType<typeof testDeps>;
function add(deps: Deps, over: Parameters<typeof runnerRow>[0] = {}) {
  const r = runnerRow(over); deps.store.runners.set(r.id, r); return r;
}
const input = (over: Record<string, unknown> = {}) => ({ pipelineId: PIPE, orgId: ORG, requestedBy: 'user-1', action: 'start' as const, ...over });

const ENV = { ...process.env };
beforeEach(() => { mockFindById.mockReset(); mockFindById.mockResolvedValue({ id: PIPE }); });
afterEach(() => { process.env = { ...ENV }; });

describe('1. the unreachable transition is taken once', () => {
  it('two concurrent threshold-crossing failures → one notice, one health audit', async () => {
    const deps = testDeps();
    const r = add(deps, { consecutiveFailures: 2 });
    await Promise.all([recordRunnerFailure(deps, r), recordRunnerFailure(deps, r)]);
    expect(deps.store.runners.get(r.id)!.health).toBe('unreachable');
    expect(deps.notified).toHaveLength(1);
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.health')).toHaveLength(1);
  });
});

describe('2. one pending start per pipeline (the unique index)', () => {
  it('a 23505 on insert (a concurrent Re-run won) returns the winner\'s request as reused', async () => {
    const deps = testDeps();
    const r = add(deps);
    const winner = await deps.store.insertRequest({ orgId: ORG, pipelineId: PIPE, action: 'start', requestedBy: 'u2', requestedAt: new Date(deps.clock.t), expiresAt: new Date(deps.clock.t + 600_000), runnerId: r.id });
    // The race: our findPendingStart ran before the winner's row existed.
    const find = deps.store.findPendingStart;
    let calls = 0;
    deps.store.findPendingStart = async (o, p) => (calls++ === 0 ? null : find(o, p));
    deps.store.insertRequest = async () => { throw Object.assign(new Error('duplicate key'), { cause: { code: '23505' } }); };
    const out = await enqueueRun(deps, r, input());
    expect(out).toMatchObject({ requestId: winner.id, status: 'queued', runnerId: r.id, reused: true });
  });

  it('a fresh request is not marked reused; a found pending start is', async () => {
    const deps = testDeps();
    const r = add(deps);
    const first = await enqueueRun(deps, r, input());
    expect(first.reused).toBe(false);
    expect(await enqueueRun(deps, r, input())).toMatchObject({ requestId: first.requestId, reused: true });
  });
});

describe('7. runners unavailable', () => {
  it('execution routing answers 409 RUNNERS_UNAVAILABLE (no 500, no runner asked)', async () => {
    const deps = testDeps();
    add(deps);
    deps.availability.available = false;
    deps.availability.reason = 'encryption_not_configured';
    deps.store.getRegistryLink = async () => { throw new Error('must not be read'); };
    await expect(routeExecution(input(), deps)).rejects.toMatchObject({ status: 409, code: 'RUNNERS_UNAVAILABLE' });
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });
});
