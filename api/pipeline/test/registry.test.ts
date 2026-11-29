// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for POST /pipelines/registry endpoint.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { type AnyFn, drizzleMock, stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockInsert = jest.fn<AnyFn>();
const mockOnConflictDoUpdate = jest.fn<AnyFn>();
const mockReturning = jest.fn<AnyFn>();
const mockSelect = jest.fn<AnyFn>();
const mockDelete = jest.fn<AnyFn>();

const mockEmitPipelineAudit = jest.fn<AnyFn>();

/** The pipeline record the registry derives the expected names from: acme-webapp-pipeline / webapp-acme. */
const PIPELINE_ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  deletedAt: null,
  pipelineName: null,
  project: 'webapp',
  organization: 'acme',
  props: { project: 'webapp', organization: 'acme' },
};

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockEmitPipelineAudit,
  sendSuccess: jest.fn<AnyFn>(),
  sendBadRequest: jest.fn<AnyFn>(),
  sendError: jest.fn<AnyFn>(),
  sendPaginatedNested: jest.fn<AnyFn>(),
  getParam: (p: any, k: string) => p[k],
  isSystemAdmin: (req: any) => req.user?.isSuperAdmin === true,
  parsePaginationParams: (_q: unknown) => ({ limit: 50, offset: 0 }),
  validateBody: (req: any, schema: any) => {
    const result = schema.safeParse(req.body);
    return result.success ? { ok: true, value: result.data } : { ok: false, error: result.error.message };
  },
  // Capability-aware gate so the RBAC tests exercise the real `requirePermission`
  // wiring on the write routes (403 without the capability, next() with it).
  requirePermission: (perm: string) => (req: any, res: any, next: () => void) => {
    const caps: string[] = req.user?.capabilities ?? [];
    return caps.includes(perm)
      ? next()
      : res.status(403).json({ success: false, statusCode: 403, message: `Missing ${perm}` });
  },
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: () => undefined,
  withRoute: (handler: any) => async (req: any, res: any) => {
    const ctx = { log: jest.fn<AnyFn>(), identity: { orgId: 'acme', userId: 'user-1' }, requestId: 'req-1' };
    await handler({ req, res, ctx, orgId: 'acme', userId: 'user-1' });
  },
}));

const actualData = jest.requireActual('@pipeline-builder/pipeline-data') as Record<string, unknown>;
/** The listing data source the manifest's listed-version check reads. */
const mockListingSource = {
  liveListings: jest.fn(async (): Promise<unknown[]> => []),
  publishersByIds: jest.fn(async (): Promise<unknown[]> => []),
  installsForOrgs: jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
  policiesForOrgs: jest.fn(async (): Promise<unknown[]> => []),
};
const mockRunWithTenantContext = jest.fn((_ctx: unknown, fn: () => unknown) => fn());
const mockReconcileExposures = jest.fn(async (..._args: unknown[]) => ({ opened: 0, closed: 0 }));
const mockCloseExposures = jest.fn(async (..._args: unknown[]) => 0);
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  // pipeline-registry-service was migrated to withTenantTx — hand the tx the
  // same spies registry.test.ts already tracks so existing assertions hold.
  withTenantTx: (fn: (tx: unknown) => unknown) => fn({
    insert: mockInsert,
    select: mockSelect,
    delete: mockDelete,
  }),
  runWithTenantContext: mockRunWithTenantContext,
  reconcilePipelineExposures: mockReconcileExposures,
  closePipelineExposures: mockCloseExposures,
  drizzleListingSource: () => mockListingSource,
  loadOrgInstallContext: actualData.loadOrgInstallContext,
  installModeFor: actualData.installModeFor,
  listingBlock: actualData.listingBlock,
  schema: {
    pluginListingVersion: { id: 'id', listingId: 'listing_id', version: 'version', imageDigest: 'image_digest', imageRepository: 'image_repository', _table: 'plugin_listing_versions' },
    pipelineStepManifest: { pipelineId: 'pipeline_id', orgId: 'org_id', _table: 'pipeline_step_manifests' },
    plugin: { id: 'id', orgId: 'org_id', name: 'name', version: 'version', imageDigest: 'image_digest', buildType: 'build_type' },
    pipelineRegistry: {
      pipelineId: 'pipeline_id',
      orgId: 'org_id',
      region: 'region',
      project: 'project',
      organization: 'organization',
      stackName: 'stack_name',
    },
    pipeline: {
      id: 'id',
      orgId: 'org_id',
    },
    pipelineEvent: { pipelineId: 'pipeline_id', orgId: 'org_id' },
  },
}));

jest.unstable_mockModule('drizzle-orm', () => drizzleMock({
  and: (...args: unknown[]) => ({ _kind: 'and', args }),
  eq: (col: unknown, val: unknown) => ({ _kind: 'eq', col, val }),
  inArray: (col: unknown, vals: unknown[]) => ({ _kind: 'inArray', col, vals }),
  desc: (col: unknown) => ({ _kind: 'desc', col }),
  // Capture the tagged-template SQL so tests can assert on COALESCE-style
  // conditional updates (e.g. region is preserved, not nulled, on partial re-register).
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ _kind: 'sql', text: strings.join('?'), values }),
}));

const { sendSuccess, sendBadRequest, sendError, sendPaginatedNested } = await import('@pipeline-builder/api-core') as unknown as Record<string, jest.Mock<AnyFn>>;
const { createRegistryRoutes } = await import('../src/routes/registry.js');
const { pipelineRegistryService } = await import('../src/services/pipeline-registry-service.js');
const { setRunnerDepsForTesting } = await import('../src/runners/deps.js');
// The Deployment card's runner links: none linked (the runner store is not under test here).
setRunnerDepsForTesting({ store: { runnerLinks: async () => new Map() } as never });

describe('POST /pipelines/registry', () => {
  let router: any;

  beforeEach(() => {
    jest.clearAllMocks();
    router = createRegistryRoutes();

    mockReturning.mockResolvedValue([{ id: 'reg-1', pipelineId: '11111111-1111-4111-8111-111111111111' }]);
    mockOnConflictDoUpdate.mockReturnValue({ returning: mockReturning });
    mockInsert.mockReturnValue({
      values: jest.fn<AnyFn>().mockReturnValue({
        onConflictDoUpdate: mockOnConflictDoUpdate,
      }),
    });

    // Default db.select chain: pipeline lookup returns a hit, registry lookup
    // returns no existing row (so the upsert proceeds to insert).
    let selectCallCount = 0;
    mockSelect.mockImplementation(() => ({
      from: jest.fn<AnyFn>().mockImplementation(() => ({
        where: jest.fn<AnyFn>().mockImplementation(() => {
          selectCallCount++;
          // Call 1 = pipeline tenancy lookup → return one row.
          // Call 2 = existing-registry lookup → return empty (new ARN).
          return Promise.resolve(selectCallCount === 1 ? [{ ...PIPELINE_ROW }] : []);
        }),
      })),
    }));

    // Default delete chain: delete().where().returning() → one removed row.
    mockDelete.mockReturnValue({
      where: jest.fn<AnyFn>().mockReturnValue({
        returning: jest.fn<AnyFn>().mockResolvedValue([{ id: 'reg-1', pipelineId: '11111111-1111-4111-8111-111111111111' }]),
      }),
    });
  });

  function getHandler(method: 'post' | 'get' = 'post') {
    // The router has both GET and POST mounted at /registry; match by method.
    // Return the LAST layer in the route stack — the actual withRoute handler —
    // so the write routes' leading `requirePermission` middleware is skipped
    // when a test drives the handler directly.
    const stack = router.stack.find(
      (l: any) => l.route?.path === '/registry' && l.route?.methods?.[method],
    )?.route?.stack;
    return stack?.[stack.length - 1]?.handle;
  }

  // Runs the FULL route stack (gate middleware + handler) for a path/method so
  // the RBAC gate is exercised end-to-end.
  async function runStack(path: string, method: 'post' | 'delete', req: any, res: any) {
    const stack = router.stack.find(
      (l: any) => l.route?.path === path && l.route?.methods?.[method],
    )?.route?.stack;
    let i = 0;
    const next = async () => { if (i < stack.length) await stack[i++].handle(req, res, next); };
    await next();
    // `withRoute` runs the handler without returning its promise, so awaiting the
    // chain only gets us as far as the first await inside it. Flush the pending
    // microtasks so the response call has happened before the assertions.
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('rejects a pipelineName that is not a CodePipeline name, before any DB work', async () => {
    const handler = getHandler();
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'not a name' } }, res);
    expect(sendBadRequest).toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  // A non-uuid id used to pass validation and fail the ownership lookup's uuid
  // cast in Postgres, answering 500 "Failed to register pipeline".
  it('rejects a pipelineId that is not a UUID with a 400, before any DB work', async () => {
    const handler = getHandler();
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler({ body: { pipelineId: 'p-1', pipelineName: 'acme-pipeline' } }, res);
    expect(sendBadRequest).toHaveBeenCalled();
    expect(mockEmitPipelineAudit).not.toHaveBeenCalled();
  });

  // Over-long display fields used to pass validation and fail the upsert with a
  // Postgres "value too long" error, answering 500 instead of 400.
  it.each([
    ['pipelineName', 'p'.repeat(101)],
    ['region', 'us-east-1-'.repeat(4)],
    ['stackName', 'x'.repeat(129)],
  ])('rejects an over-long %s with a 400, before any DB work', async (field, value) => {
    const handler = getHandler();
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', [field]: value } }, res);
    expect(sendBadRequest).toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('should upsert registry entry with valid data', async () => {
    const handler = getHandler();
    const req = {
      body: {
        pipelineId: '11111111-1111-4111-8111-111111111111',
        pipelineArn: 'arn:aws:codepipeline:us-east-1:123:acme-pipeline',
        pipelineName: 'acme-pipeline',
        accountId: '123',
        region: 'us-east-1',
        project: 'webapp',
        organization: 'acme',
        stackName: 'webapp-acme',
      },
    };
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };

    await handler(req, res);

    expect(mockInsert).toHaveBeenCalled();
    expect(sendSuccess).toHaveBeenCalled();
  });

  it('still registers a SOFT-DELETED pipeline (its stack keeps running), flagged on the result and the audit', async () => {
    let call = 0;
    mockSelect.mockImplementation(() => ({
      from: jest.fn<AnyFn>().mockImplementation(() => ({
        where: jest.fn<AnyFn>().mockImplementation(() => Promise.resolve(++call === 1 ? [{ ...PIPELINE_ROW, deletedAt: new Date() }] : [])),
      })),
    }));
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await getHandler()({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline' } }, res);

    expect(mockInsert).toHaveBeenCalled();
    expect(sendSuccess).toHaveBeenCalledWith(res, 200, { registry: expect.objectContaining({ pipelineDeleted: true }), identityMismatch: null, runnerLink: null });
    expect(mockEmitPipelineAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pipeline.registry.register',
      details: expect.objectContaining({ pipelineDeleted: true }),
    }));
  });

  // FIX 4 — a partial re-register that omits `region` (and other optionals) must
  // NOT null out the stored value: execution routing resolves the CodePipeline
  // region from this row. The upsert conflict-set uses COALESCE(excluded.col,
  // table.col) so an absent incoming value keeps the existing one.
  it('a re-register keeps a stored region it omits (COALESCE), and records the RECORD\'s identity and the derived names', async () => {
    const handler = getHandler('post');
    // No region / names: the dashboard's Register dialog. Body project /
    // organization are not accepted (typed input never names the deployment).
    const req = { body: { pipelineId: '11111111-1111-4111-8111-111111111111', project: 'typed', organization: 'typed', stackName: undefined } };
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };

    await handler(req, res);

    expect(mockOnConflictDoUpdate).toHaveBeenCalledTimes(1);
    const set = (mockOnConflictDoUpdate.mock.calls[0][0] as any).set;
    expect(set.region).toEqual(expect.objectContaining({ _kind: 'sql' }));
    expect(set.region.text).toContain('COALESCE(excluded.region');
    expect(set).toMatchObject({
      project: 'webapp', organization: 'acme', pipelineName: 'acme-webapp-pipeline', stackName: 'webapp-acme', identityMismatch: null,
    });
  });

  it('records the names ACTUALLY deployed and the mismatch with the derived ones', async () => {
    const handler = getHandler('post');
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'neubig-webapp-pipeline', stackName: 'webapp-neubig' } }, res);
    const set = (mockOnConflictDoUpdate.mock.calls[0][0] as any).set;
    const identityMismatch = {
      expected: { pipelineName: 'acme-webapp-pipeline', stackName: 'webapp-acme' },
      actual: { pipelineName: 'neubig-webapp-pipeline', stackName: 'webapp-neubig' },
    };
    expect(set).toMatchObject({ pipelineName: 'neubig-webapp-pipeline', stackName: 'webapp-neubig', identityMismatch });
  });

  // Tenancy guards added when the registry POST started accepting client
  // input. Without these, an org could claim another org's pipelineId by
  // guessing the UUID, OR overwrite the existing org-binding for an ARN.

  it('returns 404 when caller does not own the pipelineId', async () => {
    // Override default: pipeline lookup returns no rows (caller doesn't own it).
    mockSelect.mockImplementation(() => ({
      from: jest.fn<AnyFn>().mockImplementation(() => ({
        where: jest.fn<AnyFn>().mockResolvedValue([]),
      })),
    }));
    const handler = getHandler();
    const req = {
      body: {
        pipelineId: '22222222-2222-4222-8222-222222222222',
        pipelineArn: 'arn:aws:codepipeline:us-east-1:123:other-pipeline',
        pipelineName: 'other-pipeline',
      },
    };
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler(req, res);

    expect(sendError).toHaveBeenCalledWith(
      res, 404, expect.stringMatching(/Pipeline not found/), expect.any(String),
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('returns 409 when ARN is already registered to a DIFFERENT org', async () => {
    // pipeline lookup hits, but existing-registry lookup returns a row owned
    // by another org → ARN is taken, refuse to overwrite the binding.
    let call = 0;
    mockSelect.mockImplementation(() => ({
      from: jest.fn<AnyFn>().mockImplementation(() => ({
        where: jest.fn<AnyFn>().mockImplementation(() => {
          call++;
          if (call === 1) return Promise.resolve([{ ...PIPELINE_ROW }]);
          return Promise.resolve([{ orgId: 'OTHER-org' }]);
        }),
      })),
    }));

    const handler = getHandler();
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler({
      body: {
        pipelineId: '11111111-1111-4111-8111-111111111111',
        pipelineArn: 'arn:aws:codepipeline:us-east-1:123:pipe',
        pipelineName: 'pipe',
      },
    }, res);

    expect(sendError).toHaveBeenCalledWith(
      res, 409, expect.stringContaining('different organization'), expect.any(String),
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('GET /registry returns paginated list scoped to caller org', async () => {
    // db.select for the count query (returns [{count:1}]), then for the rows query
    let callCount = 0;
    mockSelect.mockImplementation(() => ({
      from: jest.fn<AnyFn>().mockImplementation(() => ({
        where: jest.fn<AnyFn>().mockImplementation(() => {
          callCount++;
          if (callCount === 1) return Promise.resolve([{ count: 1 }]);
          // The list query has additional .orderBy/.limit/.offset chained
          return {
            orderBy: jest.fn<AnyFn>().mockReturnValue({
              limit: jest.fn<AnyFn>().mockReturnValue({
                offset: jest.fn<AnyFn>().mockResolvedValue([
                  { id: 'reg-1', pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'demo', lastDeployed: new Date() },
                ]),
              }),
            }),
          };
        }),
      })),
    }));

    const handler = getHandler('get');
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
    await handler({ query: {} }, res);

    expect(sendPaginatedNested).toHaveBeenCalledWith(
      res, 'registry',
      expect.arrayContaining([expect.objectContaining({ id: 'reg-1' })]),
      expect.objectContaining({ total: 1 }),
    );
  });

  // The Register deployment dialog names the runner to link through. It must be
  // one the org can use; the background probe then asks only that runner.
  describe('runnerId (the runner picked in the Register deployment dialog)', () => {
    const waitFor = async (ok: () => boolean) => {
      for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    };
    const RUNNER = '55555555-5555-4555-8555-555555555555';
    const listRunners = jest.fn<AnyFn>();
    beforeEach(() => {
      listRunners.mockResolvedValue([{ id: RUNNER, orgId: 'acme', label: 'default', shareWithTeams: false }]);
      setRunnerDepsForTesting({
        store: { runnerLinks: async () => new Map(), listRunners, getRegistryLink: async () => null } as never,
        hierarchy: { ancestors: async () => [], names: async () => ({}) } as never,
        runnersAvailable: async () => ({ available: true }),
      });
    });

    it('registers with an eligible runner and audits its label', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler()({ orgId: 'acme', body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', runnerId: RUNNER } }, res);
      expect(mockInsert).toHaveBeenCalled();
      expect(sendSuccess).toHaveBeenCalled();
      expect(mockEmitPipelineAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'pipeline.registry.register',
        details: expect.objectContaining({ runnerId: RUNNER, runnerLabel: 'default' }),
      }));
    });

    it('answers runnerLink: checking once the row is marked, and audits the probe outcome', async () => {
      const writes: unknown[] = [];
      const link = { runnerId: null, linkStatus: 'unlinked', linkDetail: null };
      setRunnerDepsForTesting({
        store: {
          runnerLinks: async () => new Map(),
          listRunners,
          getRegistryLink: async () => link,
          writeRunnerLink: async (_p: string, _o: string, w: unknown) => { writes.push(w); return true; },
        } as never,
        hierarchy: { ancestors: async () => [], names: async () => ({}) } as never,
        runnersAvailable: async () => ({ available: true }),
      });
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler()({ orgId: 'acme', body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', runnerId: RUNNER } }, res);
      expect(sendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({ runnerLink: 'checking' }));
      expect(writes[0]).toMatchObject({ status: 'checking' });
      await waitFor(() => mockEmitPipelineAudit.mock.calls.some(([e]) => (e as { action: string }).action === 'pipeline.runner.link.refresh'));
      expect(mockEmitPipelineAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'pipeline.runner.link.refresh',
        outcome: 'failure',
        details: expect.objectContaining({ trigger: 'registration', runnerId: RUNNER, runnerLabel: 'default' }),
      }));
    });

    it('refuses a runner the org cannot use with a 400, before any DB work', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler()({ orgId: 'acme', body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', runnerId: '66666666-6666-4666-8666-666666666666' } }, res);
      expect(sendBadRequest).toHaveBeenCalled();
      expect(mockInsert).not.toHaveBeenCalled();
    });

    it('refuses a malformed runnerId with a 400', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler()({ orgId: 'acme', body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', runnerId: 'default' } }, res);
      expect(sendBadRequest).toHaveBeenCalled();
      expect(listRunners).not.toHaveBeenCalled();
      expect(mockInsert).not.toHaveBeenCalled();
    });
  });

  // RBAC gate: POST/DELETE on the pipeline registry sit behind their OWN
  // capability, `pipeline_registry:write`, so the CodeBuild synth can register
  // its step manifest with a key that cannot rewrite pipelines. People hold it
  // beside `pipelines:write` (the Member bundle) — granted by Role, not by an
  // OR'd gate, so `pipelines:write` ALONE no longer opens these routes.
  describe('pipeline_registry:write gate on registry writes', () => {
    const body = { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline' };

    it('POST /registry → 403 without pipeline_registry:write (no upsert)', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await runStack('/registry', 'post', { body, user: { capabilities: ['pipelines:read'] } }, res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockInsert).not.toHaveBeenCalled();
    });

    it('POST /registry → 403 with pipelines:write alone (the capability is its own)', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await runStack('/registry', 'post', { body, user: { capabilities: ['pipelines:write'] } }, res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockInsert).not.toHaveBeenCalled();
    });

    it('POST /registry → allowed with pipeline_registry:write alone (upserts)', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await runStack('/registry', 'post', { body, user: { capabilities: ['pipeline_registry:write'] } }, res);
      expect(mockInsert).toHaveBeenCalled();
      expect(sendSuccess).toHaveBeenCalled();
    });

    it('DELETE /registry/:id → 403 without pipeline_registry:write (no delete)', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await runStack('/registry/:id', 'delete', { params: { id: '44444444-4444-4444-8444-444444444444' }, user: { capabilities: ['pipelines:write'] } }, res);
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  // Attributed audit emissions on the registry write routes. `targetId` must be
  // the stable pipeline id, and — critically — `details` must never carry the
  // CodePipeline ARN (which embeds the AWS account id).
  describe('registry audit emissions', () => {
    /** Deep-scan any value for an ARN or a 12-digit AWS account id. */
    function containsArnOrAccountId(value: unknown): boolean {
      const hay = JSON.stringify(value ?? {});
      return /arn:aws/i.test(hay) || /\b\d{12}\b/.test(hay);
    }

    it('POST /registry emits pipeline.registry.register with targetId=pipelineId and NO ARN/account in details', async () => {
      const handler = getHandler('post');
      const req = {
        body: {
          pipelineId: '11111111-1111-4111-8111-111111111111',
          // These are NOT part of PipelineRegistrySchema and must never surface
          // in the audit details even when a client sends them.
          pipelineArn: 'arn:aws:codepipeline:us-east-1:123456789012:acme-pipeline',
          accountId: '123456789012',
          pipelineName: 'acme-pipeline',
          region: 'us-east-1',
          project: 'webapp',
          organization: 'acme',
          stackName: 'webapp-acme',
        },
      };
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await handler(req, res);

      expect(mockEmitPipelineAudit).toHaveBeenCalledTimes(1);
      const event: any = mockEmitPipelineAudit.mock.calls[0][0];
      expect(event).toEqual(
        expect.objectContaining({
          action: 'pipeline.registry.register',
          actorId: 'user-1',
          orgId: 'acme',
          targetType: 'pipeline',
          targetId: '11111111-1111-4111-8111-111111111111',
        }),
      );
      // Hard rule: no ARN and no AWS account id anywhere in details.
      expect(containsArnOrAccountId(event.details)).toBe(false);
      expect(event.details).not.toHaveProperty('pipelineArn');
      expect(event.details).not.toHaveProperty('accountId');
    });

    it('POST /registry does NOT emit when the upsert is rejected (pipeline not owned)', async () => {
      mockSelect.mockImplementation(() => ({
        from: jest.fn<AnyFn>().mockImplementation(() => ({
          where: jest.fn<AnyFn>().mockResolvedValue([]),
        })),
      }));
      const handler = getHandler('post');
      const req = { body: { pipelineId: '33333333-3333-4333-8333-333333333333', pipelineName: 'x' } };
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await handler(req, res);

      expect(mockEmitPipelineAudit).not.toHaveBeenCalled();
    });

    it('DELETE /registry/:id emits pipeline.registry.deregister with targetId=pipelineId and no ARN/account', async () => {
      const handler = router.stack.find(
        (l: any) => l.route?.path === '/registry/:id' && l.route?.methods?.delete,
      )?.route?.stack;
      const deleteHandler = handler[handler.length - 1].handle;

      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await deleteHandler({ params: { id: '44444444-4444-4444-8444-444444444444' } }, res);

      expect(mockEmitPipelineAudit).toHaveBeenCalledTimes(1);
      const event: any = mockEmitPipelineAudit.mock.calls[0][0];
      expect(event).toEqual(
        expect.objectContaining({
          action: 'pipeline.registry.deregister',
          actorId: 'user-1',
          orgId: 'acme',
          targetType: 'pipeline',
          targetId: '11111111-1111-4111-8111-111111111111',
        }),
      );
      expect(containsArnOrAccountId(event.details)).toBe(false);
    });

    it('DELETE /registry/:id does NOT emit when the row is absent (404)', async () => {
      mockDelete.mockReturnValue({
        where: jest.fn<AnyFn>().mockReturnValue({
          returning: jest.fn<AnyFn>().mockResolvedValue([]),
        }),
      });
      const handler = router.stack.find(
        (l: any) => l.route?.path === '/registry/:id' && l.route?.methods?.delete,
      )?.route?.stack;
      const deleteHandler = handler[handler.length - 1].handle;

      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await deleteHandler({ params: { id: '55555555-5555-4555-8555-555555555555' } }, res);

      expect(mockEmitPipelineAudit).not.toHaveBeenCalled();
    });

    it('DELETE /registry/:id 404s a malformed id without touching the DB', async () => {
      mockDelete.mockClear();
      const handler = router.stack.find(
        (l: any) => l.route?.path === '/registry/:id' && l.route?.methods?.delete,
      )?.route?.stack;
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await handler[handler.length - 1].handle({ params: { id: 'not-a-uuid' } }, res);

      expect(sendError).toHaveBeenCalledWith(res, 404, expect.any(String), 'NOT_FOUND');
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockEmitPipelineAudit).not.toHaveBeenCalled();
    });
  });

  // Step manifest: a post-deploy registration carries the synth's
  // (stage, action) → plugin map and REPLACES the stored one in the same tx.
  describe('step manifest', () => {
    const DIGEST = `sha256:${'a'.repeat(64)}`;
    const step = (over: Record<string, unknown> = {}) => ({
      stageName: 'test-wave',
      actionName: 'stage_abc_test-wave_jest_1',
      pluginId: '11111111-1111-4111-8111-111111111111',
      pluginName: 'jest',
      pluginVersion: '9.9.9',
      imageDigest: null,
      ...over,
    });

    /** listing versions (read first, elevated), then select #1 pipeline, #2 existing registry, #3 plugin rows. Captures manifest inserts. */
    function wireManifest(
      pluginRows: Array<Record<string, unknown>>,
      listingVersionRows: Array<Record<string, unknown>> = [],
      priorBuildImage: Array<Record<string, unknown>> = [],
    ) {
      let call = 0;
      mockSelect.mockImplementation(() => ({
        from: jest.fn<AnyFn>().mockImplementation((table: any) => ({
          where: jest.fn<AnyFn>().mockImplementation(() => {
            if (table?._table === 'plugin_listing_versions') return Promise.resolve(listingVersionRows);
            // The build-image row the new manifest replaces.
            if (table?._table === 'pipeline_step_manifests') return Promise.resolve(priorBuildImage);
            call++;
            if (call === 1) return Promise.resolve([{ ...PIPELINE_ROW }]);
            if (call === 2) return Promise.resolve([]);
            return Promise.resolve(pluginRows);
          }),
        })),
      }));
      const manifestValues = jest.fn<AnyFn>().mockResolvedValue(undefined);
      mockInsert.mockImplementation((table: any) => (table?._table === 'pipeline_step_manifests'
        ? { values: manifestValues }
        : { values: jest.fn<AnyFn>().mockReturnValue({ onConflictDoUpdate: mockOnConflictDoUpdate }) }));
      const manifestDeleteWhere = jest.fn<AnyFn>().mockResolvedValue(undefined);
      mockDelete.mockReturnValue({ where: manifestDeleteWhere });
      return { manifestValues, manifestDeleteWhere };
    }

    it('replaces the manifest with rows resolved from the plugin records (not the CLI claim)', async () => {
      // `jest` is a listed Official version the org reaches implicitly; `lint` its own row.
      mockListingSource.liveListings.mockResolvedValueOnce([{ id: 'l-jest', publisherId: 'pub-o', name: 'jest', state: 'listed' }]);
      mockListingSource.publishersByIds.mockResolvedValueOnce([{ id: 'pub-o', handle: 'pipeline-builder', tier: 'official', suspendedAt: null }]);
      const { manifestValues, manifestDeleteWhere } = wireManifest([
        { id: '22222222-2222-4222-8222-222222222222', orgId: 'acme', name: 'lint', version: '1.0.0', imageDigest: null, buildType: 'metadata_only' },
      ], [
        { id: '11111111-1111-4111-8111-111111111111', listingId: 'l-jest', version: '2.0.0', imageDigest: DIGEST, imageRepository: 'public/pipeline-builder/jest' },
      ]);
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler('post')({
        body: {
          pipelineId: '11111111-1111-4111-8111-111111111111',
          pipelineName: 'acme-pipeline',
          steps: [
            step(),
            step({ actionName: 'lint', pluginId: '22222222-2222-4222-8222-222222222222', pluginName: 'lint' }),
            // Names a plugin the caller can't see (RLS returned no row) → dropped.
            step({ actionName: 'foreign', pluginId: '33333333-3333-4333-8333-333333333333' }),
          ],
        },
      }, res);

      expect(manifestDeleteWhere).toHaveBeenCalledWith({ _kind: 'eq', col: 'pipeline_id', val: '11111111-1111-4111-8111-111111111111' });
      const rows = manifestValues.mock.calls[0][0] as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(expect.objectContaining({
        pipelineId: '11111111-1111-4111-8111-111111111111',
        orgId: 'acme',
        stageName: 'test-wave',
        actionName: 'stage_abc_test-wave_jest_1',
        // A listed version → its publisher and public/* copy; version from the RECORD, not the claimed 9.9.9.
        pluginPublisher: 'pipeline-builder',
        // …and its publisher ID, which the cross-org stats join on (a handle can change).
        pluginPublisherId: 'pub-o',
        pluginName: 'jest',
        pluginVersion: '2.0.0',
        imageDigest: DIGEST,
        imageRepository: 'public/pipeline-builder/jest',
      }));
      // Own-org plugin → no publisher; image-less → no repository.
      expect(rows[1]).toEqual(expect.objectContaining({ pluginPublisher: null, pluginPublisherId: null, pluginName: 'lint', imageDigest: null, imageRepository: null }));
      expect(mockRunWithTenantContext).toHaveBeenCalledWith({ isSuperAdmin: true }, expect.any(Function));
      expect(mockEmitPipelineAudit.mock.calls[0][0]).toEqual(expect.objectContaining({
        // The reconcile's counts ride on the audit event (the mock opened/closed none).
        details: expect.objectContaining({ manifestSteps: 2, exposuresOpened: 0, exposuresClosed: 0 }),
      }));
      // The deployed side of exposure tracking: the recorded steps, with their scan state.
      expect(mockReconcileExposures).toHaveBeenCalledWith(expect.objectContaining({
        orgId: 'acme',
        pipelineId: '11111111-1111-4111-8111-111111111111',
        source: 'deployed',
        steps: [
          expect.objectContaining({ pluginPublisher: 'pipeline-builder', pluginName: 'jest', pluginVersion: '2.0.0', imageDigest: DIGEST }),
          expect.objectContaining({ pluginPublisher: null, pluginName: 'lint', pluginVersion: '1.0.0', imageDigest: null }),
        ],
      }));
    });

    it('drops a listed version the org does not reach (not installed / blocked), and records an own row\'s own namespace', async () => {
      mockListingSource.liveListings.mockResolvedValueOnce([
        { id: 'l-acme', publisherId: 'pub-a', name: 'scan', state: 'listed' },
        { id: 'l-blocked', publisherId: 'pub-o', name: 'trivy', state: 'listed' },
      ]);
      mockListingSource.publishersByIds.mockResolvedValueOnce([
        { id: 'pub-a', handle: 'acme', tier: 'verified', suspendedAt: null },
        { id: 'pub-o', handle: 'pipeline-builder', tier: 'official', suspendedAt: null },
      ]);
      mockListingSource.policiesForOrgs.mockResolvedValueOnce([{ orgId: 'acme', blockedListings: [{ publisher: 'pipeline-builder', name: 'trivy' }] }]);
      const { manifestValues } = wireManifest([
        { id: '44444444-4444-4444-8444-444444444444', orgId: 'acme', name: 'own', version: '1.0.0', imageDigest: DIGEST, buildType: 'build_image' },
      ], [
        { id: '11111111-1111-4111-8111-111111111111', listingId: 'l-acme', version: '1.0.0', imageDigest: DIGEST, imageRepository: 'public/acme/scan' },
        { id: '22222222-2222-4222-8222-222222222222', listingId: 'l-blocked', version: '1.0.0', imageDigest: DIGEST, imageRepository: 'public/pipeline-builder/trivy' },
        { id: '33333333-3333-4333-8333-333333333333', listingId: 'l-gone', version: '1.0.0', imageDigest: DIGEST, imageRepository: 'public/x/y' },
      ]);
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler('post')({
        user: { parentOrganizationId: 'root-1' },
        body: {
          pipelineId: '11111111-1111-4111-8111-111111111111',
          pipelineName: 'acme-pipeline',
          steps: [
            step(),
            step({ actionName: 'b', pluginId: '22222222-2222-4222-8222-222222222222' }),
            step({ actionName: 'c', pluginId: '33333333-3333-4333-8333-333333333333' }),
            step({ actionName: 'd', pluginId: '44444444-4444-4444-8444-444444444444' }),
          ],
        },
      }, res);
      const rows = manifestValues.mock.calls[0][0] as Array<Record<string, unknown>>;
      expect(rows).toEqual([expect.objectContaining({ actionName: 'd', pluginPublisher: null, imageRepository: 'org-acme/own' })]);
      expect(mockListingSource.installsForOrgs).toHaveBeenCalledWith(['acme', 'root-1']);
    });

    describe('the build-image entry', () => {
      const SYSTEM = '000000000000000000000001';
      const BOOT_ID = '55555555-5555-4555-8555-555555555555';
      const BOOT = `sha256:${'b'.repeat(64)}`;
      const bootstrapRow = (over: Record<string, unknown> = {}) => ({ id: BOOT_ID, orgId: SYSTEM, name: 'pipeline-bootstrap', version: '1.4.2', imageDigest: BOOT, buildType: 'prebuilt', ...over });
      const entry = (over: Record<string, unknown> = {}) => ({
        kind: 'build-image',
        stageName: '(toolchain)',
        actionName: 'build-image',
        stepKey: 'build-image',
        pluginId: BOOT_ID,
        pluginName: 'pipeline-bootstrap',
        pluginVersion: '1.4.2',
        imageDigest: BOOT,
        releaseVersion: '1.4.2',
        imageRepository: 'system/pipeline-bootstrap',
        resolvedVia: 'org-default',
        ...over,
      });
      const post = async (steps: unknown[]) => {
        const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
        await getHandler('post')({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', steps } }, res);
        return res;
      };

      it('persists the system bootstrap as the build-image row: release = the row\'s version, resolvedVia from synth, no change on a first deploy', async () => {
        const { manifestValues } = wireManifest([bootstrapRow()]);
        await post([entry({ pluginVersion: '9.9.9' })]);
        const rows = manifestValues.mock.calls[0][0] as Array<Record<string, unknown>>;
        expect(rows).toEqual([expect.objectContaining({
          stageName: '(toolchain)',
          actionName: 'build-image',
          stepKey: 'build-image',
          pluginPublisher: null,
          pluginName: 'pipeline-bootstrap',
          pluginVersion: '1.4.2',
          imageDigest: BOOT,
          imageRepository: 'system/pipeline-bootstrap',
          resolvedVia: 'org-default',
          previousReleaseVersion: null,
          releaseChangedAt: null,
        })]);
        // The deployed exposure path sees the image too.
        expect(mockReconcileExposures).toHaveBeenCalledWith(expect.objectContaining({ steps: [expect.objectContaining({ pluginName: 'pipeline-bootstrap', imageDigest: BOOT })] }));
      });

      it('records a release change against the row it replaces, and carries the last change across a same-release redeploy', async () => {
        const changed = wireManifest([bootstrapRow()], [], [{ version: '1.4.1', previous: null, changedAt: null }]);
        await post([entry()]);
        const first = (changed.manifestValues.mock.calls[0][0] as Array<Record<string, unknown>>)[0]!;
        expect(first).toMatchObject({ pluginVersion: '1.4.2', previousReleaseVersion: '1.4.1', releaseChangedAt: expect.any(Date) });

        const at = new Date('2026-11-10T00:00:00.000Z');
        const same = wireManifest([bootstrapRow()], [], [{ version: '1.4.2', previous: '1.4.1', changedAt: at }]);
        await post([entry()]);
        expect((same.manifestValues.mock.calls[0][0] as Array<Record<string, unknown>>)[0]).toMatchObject({ previousReleaseVersion: '1.4.1', releaseChangedAt: at });
      });

      it('drops a build-image entry naming anything but the system org\'s pipeline-bootstrap, and keeps the key off step rows', async () => {
        const OWN = '66666666-6666-4666-8666-666666666666';
        const { manifestValues } = wireManifest([
          bootstrapRow({ id: OWN, orgId: 'acme', name: 'my-image' }),
        ]);
        await post([
          entry({ pluginId: OWN }),
          step({ actionName: 'x', pluginId: OWN, stepKey: 'build-image' }),
        ]);
        const rows = manifestValues.mock.calls[0][0] as Array<Record<string, unknown>>;
        expect(rows).toEqual([expect.objectContaining({ actionName: 'x', stepKey: null })]);
        expect(rows[0]).not.toHaveProperty('resolvedVia');
      });

      it('rejects an unknown resolvedVia', async () => {
        await post([entry({ resolvedVia: 'magic' })]);
        expect(sendBadRequest).toHaveBeenCalled();
      });
    });

    it('an empty steps array clears the manifest', async () => {
      const { manifestValues, manifestDeleteWhere } = wireManifest([]);
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler('post')({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline', steps: [] } }, res);
      expect(manifestDeleteWhere).toHaveBeenCalled();
      expect(manifestValues).not.toHaveBeenCalled();
    });

    it('a registration without steps leaves the stored manifest untouched', async () => {
      const { manifestDeleteWhere } = wireManifest([]);
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler('post')({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'acme-pipeline' } }, res);
      expect(manifestDeleteWhere).not.toHaveBeenCalled();
      expect(sendSuccess).toHaveBeenCalled();
      // No manifest, nothing to reconcile: exposures stay as the last deploy left them.
      expect(mockReconcileExposures).not.toHaveBeenCalled();
      expect(mockEmitPipelineAudit.mock.calls[0][0].details).not.toHaveProperty('exposuresClosed');
      // …and the response carries the registry row, never the audit-only counts.
      expect((sendSuccess as jest.Mock<AnyFn>).mock.calls[0][2].registry).not.toHaveProperty('exposures');
    });

    it('rejects a malformed manifest entry', async () => {
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await getHandler('post')({ body: { pipelineId: '11111111-1111-4111-8111-111111111111', pipelineName: 'x', steps: [step({ pluginId: 'not-a-uuid' })] } }, res);
      expect(sendBadRequest).toHaveBeenCalled();
      expect(mockInsert).not.toHaveBeenCalled();
    });

    it('deregistering a pipeline drops its manifest too', async () => {
      mockCloseExposures.mockResolvedValueOnce(2);
      const manifestWhere = jest.fn<AnyFn>().mockResolvedValue(undefined);
      mockDelete
        .mockReturnValueOnce({ where: jest.fn<AnyFn>().mockReturnValue({ returning: jest.fn<AnyFn>().mockResolvedValue([{ id: 'reg-1', pipelineId: '11111111-1111-4111-8111-111111111111' }]) }) })
        .mockReturnValueOnce({ where: manifestWhere });
      const stack = router.stack.find((l: any) => l.route?.path === '/registry/:id' && l.route?.methods?.delete)?.route?.stack;
      const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };
      await stack[stack.length - 1].handle({ params: { id: '44444444-4444-4444-8444-444444444444' } }, res);
      expect(manifestWhere).toHaveBeenCalledWith(expect.objectContaining({ _kind: 'and' }));
      // Nothing runs any more: its DEPLOYED exposures close as `removed`.
      expect(mockCloseExposures).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'removed', { source: 'deployed' });
      // …and the audit says how many it closed.
      expect(mockEmitPipelineAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'pipeline.registry.deregister', details: { registryId: 'reg-1', exposuresClosed: 2 },
      }));
    });
  });
});

/**
 * Whether a pipeline has a deploy REGISTRATION. Event ingest resolves every event
 * through the registry, so an unregistered pipeline produces no events at all and
 * its reports are legitimately blank — indistinguishable from a broken dashboard
 * unless the page says so.
 */
describe('findRegistrationStatus', () => {
  /** Call 1 = the registry row; call 2 = whether any event was ever ingested for the pipeline. */
  const rows = (registry: unknown[], events: unknown[] = []) => {
    let call = 0;
    mockSelect.mockImplementation(() => {
      call++;
      const result = call === 1 ? registry : events;
      return {
        from: jest.fn<AnyFn>().mockImplementation(() => ({
          where: jest.fn<AnyFn>().mockImplementation(() => Object.assign(Promise.resolve(result), {
            limit: jest.fn<AnyFn>().mockImplementation(() => Promise.resolve(result)),
          })),
        })),
      };
    });
  };

  it('reports registered, with the deploy metadata, when a row exists', async () => {
    const lastDeployed = new Date('2026-03-01T00:00:00Z');
    rows([{ lastDeployed, stackName: 'pb-web', region: 'us-east-1' }], [{ one: 1 }]);
    expect(await pipelineRegistryService.findRegistrationStatus('11111111-1111-4111-8111-111111111111', 'org-1')).toEqual({
      registered: true,
      lastDeployed: lastDeployed.toISOString(),
      stackName: 'pb-web',
      region: 'us-east-1',
      hasEvents: true,
      identityMismatch: null,
    });
  });

  it('reports a deployment under other names than the record derives (the pipeline page warns)', async () => {
    const identityMismatch = { expected: { pipelineName: 'acme-web-pipeline', stackName: 'web-acme' }, actual: { pipelineName: 'neubig-web-pipeline', stackName: 'web-acme' } };
    rows([{ lastDeployed: null, stackName: 'web-acme', region: 'us-east-1', identityMismatch }], []);
    expect(await pipelineRegistryService.findRegistrationStatus('11111111-1111-4111-8111-111111111111', 'org-1')).toMatchObject({ registered: true, identityMismatch });
  });

  it('reports NOT registered and never reported — a pipeline that was never deployed', async () => {
    rows([], []);
    expect(await pipelineRegistryService.findRegistrationStatus('11111111-1111-4111-8111-111111111111', 'org-1')).toEqual({
      registered: false, lastDeployed: null, stackName: null, region: null, hasEvents: false, identityMismatch: null,
    });
  });

  it('reports NOT registered but with past events — deployed, its registration since removed', async () => {
    rows([], [{ one: 1 }]);
    expect(await pipelineRegistryService.findRegistrationStatus('11111111-1111-4111-8111-111111111111', 'org-1')).toEqual({
      registered: false, lastDeployed: null, stackName: null, region: null, hasEvents: true, identityMismatch: null,
    });
  });

  it('nulls absent optional columns rather than reporting undefined', async () => {
    // A registered-but-never-deployed row is a real state: the page must render it
    // without treating `undefined` as "not registered".
    rows([{ lastDeployed: null, stackName: null, region: null }]);
    expect(await pipelineRegistryService.findRegistrationStatus('11111111-1111-4111-8111-111111111111', 'org-1')).toEqual({
      registered: true, lastDeployed: null, stackName: null, region: null, hasEvents: false, identityMismatch: null,
    });
  });
});

/**
 * GET /pipelines/registry — the `pipeline-manager audit stacks` contract. The CLI
 * pages with limit/offset until `pagination.hasMore` is false and may name an org
 * with `orgId`; another org is honoured only for a system admin.
 */
describe('GET /pipelines/registry', () => {
  let listSpy: jest.SpiedFunction<typeof pipelineRegistryService.list>;
  const handler = (): ((req: unknown, res: unknown) => Promise<void>) => {
    const stack: any[] = (createRegistryRoutes().stack.find(
      (l: any) => l.route?.path === '/registry' && l.route?.methods?.get,
    ) as any).route.stack;
    return stack[stack.length - 1].handle;
  };
  const res = () => ({ status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() });

  beforeEach(() => {
    jest.clearAllMocks();
    listSpy = jest.spyOn(pipelineRegistryService, 'list').mockResolvedValue({ rows: [{ id: 'r1' }] as never, total: 120 });
  });
  afterEach(() => listSpy.mockRestore());

  it('lists the caller\'s own org, paged, under data.registry', async () => {
    const r = res();
    await handler()({ query: {}, user: {} }, r);
    expect(listSpy).toHaveBeenCalledWith('acme', 50, 0);
    // Runners off: `runner` is null and no runner table is queried.
    expect(sendPaginatedNested).toHaveBeenCalledWith(r, 'registry', [{ id: 'r1', runner: null }], { total: 120, limit: 50, offset: 0 });
  });

  it('accepts the caller\'s own org named explicitly (case-insensitive)', async () => {
    await handler()({ query: { orgId: ' ACME ' }, user: {} }, res());
    expect(listSpy).toHaveBeenCalledWith('acme', 50, 0);
  });

  it('refuses another org for a non-admin with 403 and reads nothing', async () => {
    const r = res();
    await handler()({ query: { orgId: 'other' }, user: { isSuperAdmin: false } }, r);
    expect(sendError).toHaveBeenCalledWith(r, 403, expect.any(String), 'INSUFFICIENT_PERMISSIONS');
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('honours another org for a system admin', async () => {
    await handler()({ query: { orgId: 'other' }, user: { isSuperAdmin: true } }, res());
    expect(listSpy).toHaveBeenCalledWith('other', 50, 0);
  });
});
