// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET /pipelines/deploy-targets` — the deploy targets of a pipeline NOT
 * CREATED YET (the create form's "Deploy with"): the runners judged against the
 * CodePipeline name the project gets under the caller's organization identity,
 * the caller's last-used runner, and the per-pipeline listing's userId plumbing.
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
const { setPipelineOrganizationFetch } = await import('../../src/helpers/pipeline-organization.js');
const { ORG, PIPE, runnerRow, testDeps } = await import('../helpers/runner-fakes.js');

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

let deps: ReturnType<typeof testDeps>;
const add = (over: Parameters<typeof runnerRow>[0] = {}) => { const r = runnerRow(over); deps.store.runners.set(r.id, r); return r; };

beforeEach(() => {
  expect(ORG).toBe(ORG_ID);
  deps = testDeps();
  setRunnerDepsForTesting(deps);
  setPipelineOrganizationFetch(async () => ({ organization: 'acme' }));
});
afterEach(() => { setRunnerDepsForTesting(null); setPipelineOrganizationFetch(null); });

describe('GET /deploy-targets (a pipeline not created yet)', () => {
  it('is a literal path registered ahead of /:pipelineId/deploy-targets', () => {
    const paths = router.stack.filter((l: any) => l.route?.methods?.get).map((l: any) => l.route.path);
    expect(paths.indexOf('/deploy-targets')).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf('/deploy-targets')).toBeLessThan(paths.indexOf('/:pipelineId/deploy-targets'));
  });

  it('judges the runners against the name the project will get (<organization>-<project>-pipeline), not cacheable', async () => {
    const shop = add({ label: 'shop', capabilities: ['deploy:1'], pipelinePrefixes: ['acme-shop'], regions: ['us-east-1'] });
    add({ label: 'other', capabilities: ['deploy:1'], pipelinePrefixes: ['acme-other'], regions: ['us-east-1'] });
    const r = await get('/deploy-targets', { query: { project: 'shop' } });
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({ pipelineName: 'acme-shop-pipeline', preferred: { runnerId: shop.id, via: 'only_usable' }, defaultSkipped: null });
    expect(Object.fromEntries(r.body.data.runners.map((x: any) => [x.label, x.reason]))).toEqual({ shop: null, other: 'prefix_mismatch' });
    expect(r.headers['Cache-Control']).toBe('no-store');
    // An explicit pipeline name is what the allowlist sees.
    const named = await get('/deploy-targets', { query: { project: 'shop', pipelineName: 'acme-other-x' } });
    expect(named.body.data.pipelineName).toBe('acme-other-x');
    expect(named.body.data.runners.find((x: any) => x.label === 'other').reason).toBeNull();
  });

  it('a missing or invalid project → 400 (the create form\'s own naming rule)', async () => {
    expect((await get('/deploy-targets', { query: {} })).statusCode).toBe(400);
    const bad = await get('/deploy-targets', { query: { project: 'has space' } });
    expect([bad.statusCode, bad.body.code]).toEqual([400, 'PIPELINE_NAME_INVALID']);
    const badName = await get('/deploy-targets', { query: { project: 'shop', pipelineName: 'no spaces allowed' } });
    expect([badName.statusCode, badName.body.code]).toEqual([400, 'PIPELINE_NAME_INVALID']);
  });

  it('the per-pipeline listing names the caller\'s last-used runner too', async () => {
    const a = add({ label: 'a', capabilities: ['deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    add({ label: 'b', capabilities: ['deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    await deps.store.insertRequest({ orgId: ORG, pipelineId: '11111111-1111-4111-8111-111111111111', action: 'deploy', requestedBy: 'user-1', expiresAt: new Date(), runnerId: a.id, status: 'deployed' });
    mockFindById.mockResolvedValue({ id: PIPE, orgId: ORG, project: 'shop', organization: 'acme', pipelineName: 'acme-shop-pipeline', props: {} });
    const r = await get('/:pipelineId/deploy-targets', { params: { pipelineId: PIPE } });
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({ pipelineId: PIPE, preferred: { runnerId: a.id, via: 'last_used' } });
    const fresh = await get('/deploy-targets', { query: { project: 'shop' } });
    expect(fresh.body.data.preferred).toMatchObject({ runnerId: a.id, via: 'last_used' });
  });
});
