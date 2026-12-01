// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate from Git reading a repository through a CodeConnections connection
 * (inspect_connection_start / _status): which runner (the connection's region
 * must be one it allows), the start, the polling with its deadline, every
 * failure as a reason the person can act on, and the snapshot served to the
 * SAME analyzer as a GitHubReader.
 */

import { beforeEach, describe, expect, it } from '@jest/globals';
import {
  connectionReadMessage, connectionReadRoute, ConnectionReadError, inspectThroughConnection, snapshotGitHubReader,
} from '../../src/runners/connection-inspect.js';
import { claimsOf, ORG, reply, runnerRow, testDeps } from '../helpers/runner-fakes.js';

let deps: ReturnType<typeof testDeps>;
const add = (over: Parameters<typeof runnerRow>[0] = {}) => { const r = runnerRow({ regions: ['eu-west-2'], ...over }); deps.store.runners.set(r.id, r); return r; };
const ARN = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/0a1b2c3d-4e5f-6789-abcd-ef0123456789';
const BUILD = 'pipeline-builder-inspect-r1:0b9d8c1e-3a4f-4b5c-8d7e-1f2a3b4c5d6e';
const b64 = (s: string) => Buffer.from(s).toString('base64');
const snapshot = {
  branch: 'main',
  listings: { '': [{ name: 'package.json', type: 'file' }, { name: '.github', type: 'dir' }], '.github/workflows': [{ name: 'ci.yml', type: 'file' }] },
  files: { 'package.json': b64('{"scripts":{"test":"jest"}}') },
  languages: { TypeScript: 300 },
};

beforeEach(() => { deps = testDeps(); });

describe('connectionReadRoute', () => {
  it('the usable runner, in the connection\'s region', async () => {
    const r = add();
    expect(await connectionReadRoute(deps, { orgId: ORG, userId: 'u', connectionArn: ARN })).toEqual({ available: true, runner: r, region: 'eu-west-2' });
  });

  it('a connection in a region the runner doesn\'t allow is region_unsupported', async () => {
    add({ regions: ['us-east-1'] });
    expect(await connectionReadRoute(deps, { orgId: ORG, userId: 'u', connectionArn: ARN })).toEqual({ available: false, reason: 'region_unsupported' });
  });

  it('says why no runner can: none, or several to choose from', async () => {
    expect(await connectionReadRoute(deps, { orgId: ORG, userId: 'u', connectionArn: ARN })).toEqual({ available: false, reason: 'no_runner' });
    add();
    add();
    expect(await connectionReadRoute(deps, { orgId: ORG, userId: 'u', connectionArn: ARN })).toEqual({ available: false, reason: 'runner_choice_required' });
  });
});

describe('inspectThroughConnection', () => {
  const req = { userId: 'u', connectionArn: ARN, repository: { host: 'gitlab.example.com', path: 'group/sub/api' }, branch: 'main', subdirectory: '' };
  const fast = { pollMs: 1, deadlineMs: 2_000 };

  it('starts the build, polls until it succeeds, and reports each state', async () => {
    const r = add();
    deps.fetchMock
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' }))
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_status', state: 'queued', runnerVersion: '9.9.9' }))
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_status', state: 'running', runnerVersion: '9.9.9' }))
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_status', state: 'succeeded', snapshot, runnerVersion: '9.9.9' }));
    const states: string[] = [];
    const got = await inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, { ...fast, onProgress: (s) => states.push(s) });
    expect(got).toEqual(snapshot);
    expect(states).toEqual(['starting', 'queued', 'running', 'succeeded']);
    const start = claimsOf(String(deps.fetchMock.mock.calls[0]![1].body));
    expect(start).toMatchObject({
      action: 'inspect_connection_start',
      inspectConnection: { kind: 'start', region: 'eu-west-2', connectionArn: ARN, repository: { host: 'gitlab.example.com', path: 'group/sub/api' }, branch: 'main', subdirectory: '' },
    });
    expect(start).not.toHaveProperty('pipelineId');
    expect(claimsOf(String(deps.fetchMock.mock.calls[1]![1].body))).toMatchObject({
      action: 'inspect_connection_status', inspectConnection: { kind: 'status', region: 'eu-west-2', buildId: BUILD },
    });
  });

  it('never signs a repository the runner would refuse', async () => {
    const r = add();
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, { ...req, repository: { host: 'github.com', path: 'acme/..' } }, fast))
      .rejects.toEqual(expect.objectContaining({ reason: 'inspection_failed' }));
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['SOURCE_CONNECTION_NOT_AVAILABLE', 409, 'connection_unusable'],
    ['SOURCE_CONNECTION_WRONG_PROVIDER', 409, 'connection_unusable'],
    ['INSPECT_REGION_UNSUPPORTED', 409, 'region_unsupported'],
    ['INSPECT_BUSY', 409, 'busy'],
    ['RUNNER_PERMISSION_DENIED', 403, 'runner_unreachable'],
  ])('a start refused with %s is %s', async (code, status, reason) => {
    const r = add();
    deps.fetchMock.mockResolvedValueOnce(reply(status, { errorCode: code, runnerVersion: '9.9.9' }));
    const err = await inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, fast).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionReadError);
    expect((err as ConnectionReadError).reason).toBe(reason);
    if (reason === 'connection_unusable') expect((err as ConnectionReadError).refusal).toBe(code);
  });

  it.each([
    [{ state: 'failed', failedPhase: 'source' }, 'clone_failed'],
    [{ state: 'failed', failedPhase: 'build' }, 'inspection_failed'],
    [{ state: 'timed_out' }, 'timed_out'],
  ])('a build that ends %j is %s', async (status, reason) => {
    const r = add();
    deps.fetchMock
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' }))
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_status', ...status, runnerVersion: '9.9.9' }));
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, fast)).rejects.toEqual(expect.objectContaining({ reason }));
  });

  it('gives up at its deadline', async () => {
    const r = add();
    deps.fetchMock
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' }))
      .mockResolvedValue(reply(200, { outcome: 'inspection_status', state: 'running', runnerVersion: '9.9.9' }));
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, { pollMs: 5, deadlineMs: 30 })).rejects.toEqual(expect.objectContaining({ reason: 'timed_out' }));
  });

  it('rides out a dropped status read, and gives up as unreachable after several in a row', async () => {
    const r = add();
    const down = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    deps.fetchMock
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' }))
      .mockRejectedValueOnce(down)
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_status', state: 'succeeded', snapshot, runnerVersion: '9.9.9' }));
    expect(await inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, fast)).toEqual(snapshot);
    deps.fetchMock.mockReset();
    deps.fetchMock.mockResolvedValueOnce(reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' })).mockRejectedValue(down);
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, fast)).rejects.toEqual(expect.objectContaining({ reason: 'runner_unreachable' }));
  });

  it('stops polling when the caller leaves', async () => {
    const r = add();
    const ctl = new AbortController();
    deps.fetchMock
      .mockResolvedValueOnce(reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' }))
      .mockImplementation(async () => { ctl.abort(); return reply(200, { outcome: 'inspection_status', state: 'running', runnerVersion: '9.9.9' }); });
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, { ...fast, signal: ctl.signal })).rejects.toThrow(/aborted|cancel/i);
    expect(deps.fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('every reason has a message the person can act on', () => {
    expect(connectionReadMessage('clone_failed')).toMatch(/installed|branch/);
    expect(connectionReadMessage('connection_unusable', 'SOURCE_CONNECTION_NOT_AVAILABLE')).toMatch(/handshake/);
    expect(connectionReadMessage('region_unsupported')).toMatch(/region/);
  });
});

describe('inspectThroughConnection stops an abandoned build (inspect_connection_stop, best-effort)', () => {
  const req = { userId: 'u', connectionArn: ARN, repository: { host: 'gitlab.example.com', path: 'group/sub/api' }, branch: 'main', subdirectory: '' };
  const fast = { pollMs: 1, deadlineMs: 2_000 };
  const stops = () => deps.fetchMock.mock.calls.map((c) => claimsOf(String(c[1].body))).filter((c) => c.action === 'inspect_connection_stop');
  const settle = async () => { for (let i = 0; i < 20 && stops().length === 0; i++) await new Promise((r) => setTimeout(r, 5)); };
  const started = () => reply(200, { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' });

  it('at its deadline', async () => {
    const r = add();
    deps.fetchMock.mockResolvedValueOnce(started()).mockResolvedValue(reply(200, { outcome: 'inspection_status', state: 'running', runnerVersion: '9.9.9' }));
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, { pollMs: 5, deadlineMs: 30 })).rejects.toEqual(expect.objectContaining({ reason: 'timed_out' }));
    await settle();
    expect(stops()).toEqual([expect.objectContaining({ inspectConnection: { kind: 'stop', region: 'eu-west-2', buildId: BUILD } })]);
  });

  it('when the caller leaves', async () => {
    const r = add();
    const ctl = new AbortController();
    deps.fetchMock.mockResolvedValueOnce(started())
      .mockImplementation(async () => { ctl.abort(); return reply(200, { outcome: 'inspection_status', state: 'running', runnerVersion: '9.9.9' }); });
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, { ...fast, signal: ctl.signal })).rejects.toThrow(/aborted/i);
    await settle();
    expect(stops()).toHaveLength(1);
  });

  it('when the status reads fail after the start', async () => {
    const r = add();
    deps.fetchMock.mockResolvedValueOnce(started()).mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, fast)).rejects.toEqual(expect.objectContaining({ reason: 'runner_unreachable' }));
    await settle();
    expect(stops()).toHaveLength(1);
  });

  it.each([[{ state: 'failed', failedPhase: 'source' }], [{ state: 'timed_out' }], [{ state: 'succeeded', snapshot }]])('never for a build that already ended (%j)', async (status) => {
    const r = add();
    deps.fetchMock.mockResolvedValueOnce(started()).mockResolvedValueOnce(reply(200, { outcome: 'inspection_status', ...status, runnerVersion: '9.9.9' }));
    await inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, fast).catch(() => undefined);
    await new Promise((res) => setTimeout(res, 30));
    expect(stops()).toHaveLength(0);
  });

  it('a stop that fails changes nothing about the answer', async () => {
    const r = add();
    deps.fetchMock.mockResolvedValueOnce(started())
      .mockImplementation(async (_u, init) => (claimsOf(String(init?.body)).action === 'inspect_connection_stop'
        ? reply(500, { errorCode: 'RUNNER_ERROR' })
        : reply(200, { outcome: 'inspection_status', state: 'running', runnerVersion: '9.9.9' })));
    await expect(inspectThroughConnection(deps, { runner: r, region: 'eu-west-2' }, req, { pollMs: 5, deadlineMs: 30 })).rejects.toEqual(expect.objectContaining({ reason: 'timed_out' }));
    await settle();
    expect(stops()).toHaveLength(1);
  });
});

describe('snapshotGitHubReader', () => {
  it('serves the snapshot as the GitHub analyzer reads it, and 404 for anything it holds not', async () => {
    const reader = snapshotGitHubReader(snapshot as never);
    expect(reader.authenticated).toBe(true);
    expect((await reader.repo()).json()).toEqual({ default_branch: 'main' });
    expect((await reader.languages()).json()).toEqual({ TypeScript: 300 });
    expect((await reader.contents('', 'main')).json()).toEqual(snapshot.listings['']);
    expect((await reader.contents('package.json', 'main', { file: true })).json()).toEqual({ name: 'package.json', type: 'file', encoding: 'base64', content: snapshot.files['package.json'] });
    expect((await reader.contents('nope', 'main')).status).toBe(404);
  });
});
