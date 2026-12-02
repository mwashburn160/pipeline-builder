// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET /pipelines/source-options` (a pipeline not created yet) and
 * `GET /pipelines/:pipelineId/source-options` — the Source connection picker's
 * listing: a signed list_sources through the chosen runner (never a run-request
 * row), the same eligibility and team-sharing rule as deploy targets, a reason
 * instead of an error when it can't list, a short per-repository cache, a
 * per-org rate limit, and the org's last-used connection among those listed.
 */

import { jest, describe, expect, it, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from '../helpers/mock-api-core.js';

const ORG_ID = '0123456789abcdef01234567';
const mockFindById = jest.fn<(id: string, orgId: string) => Promise<unknown>>();
jest.unstable_mockModule('../../src/services/pipeline-service.js', () => ({ pipelineService: { findById: mockFindById } }));
jest.unstable_mockModule('../../src/services/pipeline-registry-service.js', () => ({ pipelineRegistryService: { deploymentOf: async () => null } }));
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (p: Record<string, string>, k: string) => p[k],
  requireStepUp: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAssurance: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  // An in-memory cache (the shared mock's has no get/set/clear).
  createCacheService: () => {
    const m = new Map<string, unknown>();
    return {
      get: async (k: string) => (m.has(k) ? structuredClone(m.get(k)) : null),
      set: async (k: string, v: unknown) => { m.set(k, structuredClone(v)); },
      clear: async () => { m.clear(); },
    };
  },
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  createAuthenticatedWithOrgRoute: () => [],
  rateLimitByOrg: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  withRoute: (handler: AnyFn) => async (req: unknown, response: unknown) => {
    await handler({ req, res: response, ctx: { log: jest.fn() }, orgId: ORG_ID, userId: 'user-1' });
  },
}));

const { createDeployRoutes } = await import('../../src/routes/deploy-routes.js');
const { setRunnerDepsForTesting } = await import('../../src/runners/deps.js');
const { clearSourceOptionsCache } = await import('../../src/runners/source-options.js');
const { SOURCE_OPTIONS_UNAVAILABLE_METRIC } = await import('../../src/runners/delivery.js');
const { ORG, PARENT, PIPE, claimsOf, reply, runnerRow, testDeps, uuid } = await import('../helpers/runner-fakes.js');

const router = createDeployRoutes() as any;
const handler = (method: string, path: string) =>
  router.stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]).route.stack.map((s: any) => s.handle).at(-1);

function res() {
  const r: any = { statusCode: 0, body: undefined as any, headers: {} as Record<string, string> };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  r.setHeader = jest.fn((k: string, v: string) => { r.headers[k] = v; });
  return r;
}
const get = async (path: string, req: Record<string, unknown>) => { const r = res(); await handler('get', path)({ params: {}, query: {}, user: {}, ...req }, r); return r; };
const listNew = (query: Record<string, string>, user: Record<string, unknown> = {}) => get('/source-options', { query, user });

const ACCOUNT = '123456789012';
const conn = (id: string, over: Record<string, unknown> = {}) => ({
  arn: `arn:aws:codeconnections:us-east-1:${ACCOUNT}:connection/0a1b2c3d-1111-2222-3333-${id.padStart(12, '0')}`,
  name: `conn-${id}`,
  providerType: 'GitHub',
  status: 'AVAILABLE',
  ...over,
});
const listing = (connections: unknown[], over: Record<string, unknown> = {}) => ({
  outcome: 'sources', runnerVersion: '9.9.9', accountId: ACCOUNT, region: 'us-east-1', truncated: false, connections, githubToken: null, ...over,
});
const GIT = 'https://github.com/AcmeCorp/app';

let deps: ReturnType<typeof testDeps>;
const add = (over: Parameters<typeof runnerRow>[0] = {}) => { const r = runnerRow({ ...over }); deps.store.runners.set(r.id, r); return r; };
const unavailableCounts = () => deps.counters.filter(([n]) => n === SOURCE_OPTIONS_UNAVAILABLE_METRIC).map(([, l]) => l.reason);

beforeEach(async () => {
  deps = testDeps();
  setRunnerDepsForTesting(deps);
  await clearSourceOptionsCache();
  mockFindById.mockReset();
  delete process.env.SOURCE_OPTIONS_REQUESTS_PER_MINUTE;
});
afterEach(() => { setRunnerDepsForTesting(null); });

describe('GET /pipelines/source-options (new pipeline)', () => {
  it('lists through the only usable runner and its only region: a signed list_sources, no run-request row', async () => {
    const runner = add();
    deps.fetchMock.mockResolvedValue(reply(200, listing([conn('1')], { githubToken: { secretName: `pipeline-builder/${ORG}/github-token`, scope: 'org', lastChangedDate: null } })));
    const r = await listNew({ gitUrl: `${GIT}.git` });
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toEqual({
      available: true,
      runnerId: runner.id,
      region: 'us-east-1',
      runnerAccountId: ACCOUNT,
      truncated: false,
      lastUsedConnectionArn: null,
      defaultSkipped: null,
      connections: [{ arn: conn('1').arn, name: 'conn-1', providerType: 'GitHub', status: 'AVAILABLE' }],
      githubToken: { secretName: `pipeline-builder/${ORG}/github-token`, scope: 'org', lastChangedDate: null },
    });
    expect(r.headers['Cache-Control']).toBe('no-store');
    const claims = claimsOf(deps.fetchMock.mock.calls[0]![1]!.body as string);
    expect(claims).toMatchObject({ action: 'list_sources', sources: { orgId: ORG, region: 'us-east-1', repository: { host: 'github.com', owner: 'AcmeCorp' } } });
    expect(claims).not.toHaveProperty('pipelineId');
    expect(deps.store.requests.size).toBe(0);
  });

  it('refuses a URL that names no repository (400)', async () => {
    add();
    const r = await listNew({ gitUrl: 'not a url' });
    expect(r.statusCode).toBe(400);
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a URL carrying credentials (400) — it would sit in the query string — and never echoes it', async () => {
    add();
    for (const gitUrl of ['https://user:ghp_secret@github.com/acme/web', 'https://ghp_secret@github.com/acme/web']) {
      const r = await listNew({ gitUrl });
      expect(r.statusCode).toBe(400);
      expect(JSON.stringify(r.body)).not.toContain('ghp_secret');
    }
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it('follows the shared credential rule: an ssh:// user without a password is not a credential', async () => {
    add();
    deps.fetchMock.mockResolvedValue(reply(200, listing([])));
    const r = await listNew({ gitUrl: 'ssh://deploy@github.com/acme/web.git' });
    expect(r.statusCode).toBe(200);
    expect(r.body.data.available).toBe(true);
  });

  it('no usable runner: available false, no_runner (counted)', async () => {
    const r = await listNew({ gitUrl: GIT });
    expect(r.body.data).toEqual({ available: false, reason: 'no_runner' });
    expect(unavailableCounts()).toEqual(['no_runner']);
  });

  it('an ancestor\'s runner whose owner has not shared deploys with teams is not listed through', async () => {
    deps.ancestors.push(PARENT);
    const inherited = add({ orgId: PARENT, shareWithTeams: true, shareDeploysWithTeams: false });
    expect((await listNew({ gitUrl: GIT, runnerId: inherited.id }, { parentOrganizationId: PARENT })).body.data).toEqual({ available: false, reason: 'team_deploys_not_shared' });
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it('an unreachable, refusing or garbled runner is runner_unreachable', async () => {
    const runner = add();
    deps.fetchMock.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    expect((await listNew({ gitUrl: GIT })).body.data).toEqual({ available: false, reason: 'runner_unreachable' });
    deps.fetchMock.mockResolvedValueOnce(reply(200, listing([], { accountId: 'nope' })));
    expect((await listNew({ gitUrl: `${GIT}2` })).body.data).toEqual({ available: false, reason: 'runner_unreachable' });
    deps.fetchMock.mockResolvedValueOnce(reply(403, { errorCode: 'RUNNER_PERMISSION_DENIED' }));
    expect((await listNew({ gitUrl: `${GIT}3` })).body.data).toEqual({ available: false, reason: 'runner_unreachable' });
    expect(unavailableCounts()).toEqual(['runner_unreachable', 'runner_unreachable', 'runner_unreachable']);
    expect(runner.id).toBeTruthy();
  });

  it('reuses a listing for the same runner, region and repository; a new repository asks again', async () => {
    add();
    deps.fetchMock.mockResolvedValue(reply(200, listing([conn('1')])));
    await listNew({ gitUrl: GIT });
    await listNew({ gitUrl: `${GIT}.git` });
    expect(deps.fetchMock).toHaveBeenCalledTimes(1);
    await listNew({ gitUrl: 'https://github.com/OtherOwner/app' });
    expect(deps.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('above SOURCE_OPTIONS_REQUESTS_PER_MINUTE per org: rate_limited (a cached listing is not counted)', async () => {
    process.env.SOURCE_OPTIONS_REQUESTS_PER_MINUTE = '1';
    add();
    deps.fetchMock.mockResolvedValue(reply(200, listing([conn('1')])));
    expect((await listNew({ gitUrl: GIT })).body.data.available).toBe(true);
    expect((await listNew({ gitUrl: GIT })).body.data.available).toBe(true);
    expect((await listNew({ gitUrl: 'https://github.com/OtherOwner/app' })).body.data).toEqual({ available: false, reason: 'rate_limited' });
    expect(deps.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('names the org\'s last-used connection, only when it is listed and AVAILABLE', async () => {
    add();
    deps.store.connectionUses.push({ orgId: ORG, arn: conn('2').arn }, { orgId: ORG, arn: conn('9').arn });
    deps.fetchMock.mockResolvedValue(reply(200, listing([conn('1'), conn('2'), conn('3', { status: 'PENDING' })])));
    expect((await listNew({ gitUrl: GIT })).body.data.lastUsedConnectionArn).toBe(conn('2').arn);
    deps.store.connectionUses.push({ orgId: ORG, arn: conn('3').arn });
    await clearSourceOptionsCache();
    expect((await listNew({ gitUrl: GIT })).body.data.lastUsedConnectionArn).toBe(conn('2').arn);
  });

  it('several usable runners and none named: the caller\'s last deploy runner, else runner_choice_required (not no_runner)', async () => {
    add();
    const b = add();
    expect((await listNew({ gitUrl: GIT })).body.data).toEqual({ available: false, reason: 'runner_choice_required' });
    const id = uuid();
    deps.store.requests.set(id, { id, orgId: ORG, pipelineId: PIPE, action: 'deploy', requestedBy: 'user-1', requestedAt: new Date(), status: 'succeeded', runnerId: b.id } as any);
    deps.fetchMock.mockResolvedValue(reply(200, listing([])));
    expect((await listNew({ gitUrl: GIT })).body.data).toMatchObject({ available: true, runnerId: b.id });
  });

  it('several usable runners and an org default: listed through the default, in its home region', async () => {
    add();
    const b = add({ regions: ['us-east-1', 'eu-west-1'], awsHomeRegion: 'eu-west-1' });
    await deps.store.setRunnerDefault(ORG, b.id, 'admin');
    deps.fetchMock.mockResolvedValue(reply(200, listing([])));
    expect((await listNew({ gitUrl: GIT })).body.data).toMatchObject({ available: true, runnerId: b.id, region: 'eu-west-1', defaultSkipped: null });
  });

  it('a default that can\'t list (unreachable) is passed over, and the listing says why', async () => {
    const a = add();
    const b = add({ health: 'unreachable' });
    await deps.store.setRunnerDefault(ORG, b.id, 'admin');
    deps.fetchMock.mockResolvedValue(reply(200, listing([])));
    expect((await listNew({ gitUrl: GIT })).body.data).toMatchObject({
      available: true, runnerId: a.id, defaultSkipped: { runnerId: b.id, label: b.label, reason: 'unhealthy' },
    });
  });

  it('a runner with several regions needs one named (400); a region it does not allow is refused (409)', async () => {
    const runner = add({ regions: ['us-east-1', 'eu-west-2'] });
    expect((await listNew({ gitUrl: GIT, runnerId: runner.id })).statusCode).toBe(400);
    const r = await listNew({ gitUrl: GIT, runnerId: runner.id, region: 'ap-south-1' });
    expect(r.statusCode).toBe(409);
    expect(r.body.code ?? r.body.errorCode ?? JSON.stringify(r.body)).toContain('DEPLOY_REGION_NOT_ALLOWED');
  });

  it('a runner id that is not one of the org\'s eligible runners: no_runner', async () => {
    add();
    expect((await listNew({ gitUrl: GIT, runnerId: uuid() })).body.data).toEqual({ available: false, reason: 'no_runner' });
  });
});

describe('GET /pipelines/:pipelineId/source-options (existing pipeline)', () => {
  it('defaults to the runner and region the pipeline last deployed with', async () => {
    mockFindById.mockResolvedValue({ id: PIPE, orgId: ORG, props: {} });
    add();
    const used = add({ regions: ['us-east-1', 'eu-west-2'] });
    const id = uuid();
    deps.store.requests.set(id, { id, orgId: ORG, pipelineId: PIPE, action: 'deploy', requestedBy: 'someone', requestedAt: new Date(), status: 'succeeded', runnerId: used.id } as any);
    deps.store.deploys.set(id, { requestId: id, region: 'eu-west-2' } as any);
    deps.fetchMock.mockResolvedValue(reply(200, listing([], { region: 'eu-west-2' })));
    const r = await get('/:pipelineId/source-options', { params: { pipelineId: PIPE }, query: { gitUrl: GIT } });
    expect(r.body.data).toMatchObject({ available: true, runnerId: used.id, region: 'eu-west-2' });
  });

  it('404 for a pipeline that is not the caller\'s', async () => {
    mockFindById.mockResolvedValue(null);
    expect((await get('/:pipelineId/source-options', { params: { pipelineId: PIPE }, query: { gitUrl: GIT } })).statusCode).toBe(404);
  });
});
