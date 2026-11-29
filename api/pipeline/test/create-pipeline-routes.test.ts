// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/create-pipeline.
 *
 * Extracts the POST / handler from the router and tests it directly
 * with mock req/res objects  no HTTP server needed.
 */

// Mocks  must be defined before imports

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

/** A deployable source (the write path refuses a pipeline without one). */
const TEST_SOURCE = { type: 'codestar', options: { repo: 'acme/app', branch: 'main', connectionArn: 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333' } };

// The org identity (its platform lookup and the mismatch rule are covered in
// pipeline-naming-pglite.test.ts): every create here is under `my-org`.
let mockIdentity = 'my-org';
jest.unstable_mockModule('../src/helpers/pipeline-organization.js', () => ({
  pipelineOrganizationOf: async () => mockIdentity,
  organizationMismatch: () => null,
}));
// Registered? (the freeze rule) — no pipeline here is.
jest.unstable_mockModule('../src/services/pipeline-registry-service.js', () => ({
  pipelineRegistryService: { findByPipelineId: async () => null, deployInFlight: async () => false },
}));

const mockCreateAsDefault = jest.fn<AnyFn>();
// The route calls createAsDefaultReportInserted, which returns {pipeline, inserted}.
// Existing tests set the resolved *pipeline* on mockCreateAsDefault, so the mock
// below wraps it; `insertedResult` controls the inserted flag (default: a fresh
// create) and the over-count test flips it to exercise the quota refund path.
let insertedResult = true;
const mockIncrement = jest.fn<AnyFn>().mockResolvedValue(undefined);
const mockReserveQuota = jest.fn<(...args: any[]) => any>().mockResolvedValue({ exceeded: false, quota: { type: 'pipelines', limit: 100, used: 1, remaining: 99 } });
const mockDecrementQuota = jest.fn<AnyFn>();
const mockSendQuotaReserveDenied = jest.fn((res: any, _t: string, r: any) => {
  if (r.unavailable) return res.status(503).json({ success: false, statusCode: 503 });
  res.status(429).json({ success: false, statusCode: 429, quota: r.quota });
});

// Plugin-contract check — resolves plugins through the DB; stubbed here
// and driven per test. The real formatter is exercised in plugin-contract-check.test.ts.
/** References that resolve to nothing (create allows them; /validate reports them). */
let mockUnresolved: unknown[] = [];
const mockFindContractViolations = jest.fn<(...args: any[]) => Promise<any[]>>().mockResolvedValue([]);
const mockRecordPipelineResolution = jest.fn(async (..._args: unknown[]) => undefined);
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  checkPluginContracts: async (...args: unknown[]) => ({ violations: await mockFindContractViolations(...args.slice(0, 3)), vulnerabilities: [], unresolved: mockUnresolved }),
  formatContractViolations: (v: unknown[]) => `Pipeline does not meet the contract of ${v.length} plugin step(s)`,
  recordPipelineResolution: (...args: unknown[]) => mockRecordPipelineResolution(...args),
}));

// The slot read behind the plugin security fixes election check (null = a free slot).
const mockFindOneBySlot = jest.fn<AnyFn>().mockResolvedValue(null);
jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: {
    createAsDefaultReportInserted: async (...args: unknown[]) => ({
      pipeline: await mockCreateAsDefault(...args),
      inserted: insertedResult,
    }),
    findOneBySlot: (...a: unknown[]) => mockFindOneBySlot(...a),
  },
}));

// The election check (its SQL is covered in create-remediation-election-pglite.test.ts).
const mockElectionRefusal = jest.fn<AnyFn>().mockResolvedValue(null);
jest.unstable_mockModule('../src/helpers/remediation-settings.js', () => ({
  electionRefusal: (...a: unknown[]) => mockElectionRefusal(...a),
}));

const mockEmitPipelineAudit = jest.fn<AnyFn>();

const mockValidatePipeline = jest.fn<(...args: any[]) => any>().mockResolvedValue({ blocked: false, violations: [] });

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockEmitPipelineAudit,
  ValidationError: class ValidationError extends Error {},
  extractDbError: jest.fn(() => ({})),
  resolveVisibility: jest.fn((_req: any, am?: string) => am || 'private'),
  sendSuccess: jest.fn((res: any, statusCode: number, data?: any, message?: string) => {
    const response: any = { success: true, statusCode };
    if (data !== undefined) response.data = data;
    if (message) response.message = message;
    res.status(statusCode).json(response);
  }),
  sendBadRequest: jest.fn((res: any, msg: string, code?: string) => {
    res.status(400).json({ success: false, statusCode: 400, message: msg, code });
  }),
  sendError: jest.fn((res: any, statusCode: number, msg: string, code?: string, details?: any) => {
    res.status(statusCode).json({ success: false, statusCode, message: msg, code, ...details });
  }),
  sendInternalError: jest.fn((res: any, msg: string, details?: any) => {
    res.status(500).json({ success: false, statusCode: 500, message: msg, ...details });
  }),
  validateBody: jest.fn((req: any) => {
    if (!req.body || !req.body.project) {
      return { ok: false, error: 'project is required' };
    }
    return { ok: true, value: { props: { synth: { source: TEST_SOURCE } }, ...req.body } };
  }),
  PipelineCreateSchema: {},
  incrementQuota: jest.fn<AnyFn>(),
  // reserve+rollback pattern. Reserve returns "not exceeded" by
  // default; tests that exercise the over-quota path can override via
  // `mockReserveQuota.mockResolvedValueOnce({ exceeded: true, quota:... })`.
  reserveQuota: (...args: unknown[]) => mockReserveQuota(...args),
  decrementQuota: (...args: unknown[]) => mockDecrementQuota(...args),
  sendQuotaReserveDenied: (...args: unknown[]) => mockSendQuotaReserveDenied(...(args as [unknown, string, unknown])),
  createComplianceClient: jest.fn(() => ({
    validatePipeline: mockValidatePipeline,
  })),
}));

const mockSendBadRequestForRoute = jest.fn((res: any, msg: string) => {
  res.status(400).json({ success: false, statusCode: 400, message: msg });
});
const mockSendInternalErrorForRoute = jest.fn((res: any, msg: string) => {
  res.status(500).json({ success: false, statusCode: 500, message: msg });
});

// The REAL reservation helper (its api-core calls hit this file's api-core mock).
let realWithQuotaReservation: (...a: any[]) => unknown;
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withQuotaReservation: (...a: any[]) => realWithQuotaReservation(...a),
  incCounter: () => undefined,
  getContext: (req: any) => req.context,
  createProtectedRoute: () => [],
  createAuthenticatedWithOrgRoute: () => [],
  withRoute: (handler: Function, options?: any) => async (req: any, res: any) => {
    const ctx = req.context;
    const orgId = ctx.identity.orgId?.toLowerCase() || '';
    const userId = ctx.identity.userId || '';
    const requireOrgId = options?.requireOrgId !== false;
    if (requireOrgId && !orgId) {
      return mockSendBadRequestForRoute(res, 'Organization ID is required');
    }
    try {
      await handler({ req, res, ctx, orgId, userId });
    } catch (error: any) {
      // Mirrors the real withRoute: a typed AppError keeps its own status.
      if (typeof error?.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 600) {
        return res.status(error.statusCode).json({ success: false, statusCode: error.statusCode, message: error.message, code: error.code });
      }
      const msg = error instanceof Error ? error.message: String(error);
      return mockSendInternalErrorForRoute(res, msg);
    }
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  replaceNonAlphanumeric: jest.fn((str: string, replacement: string) =>
    str.replace(/[^a-zA-Z0-9]/g, replacement),
  ),
  // Template-validator dependency — a stub that accepts any input
  validatePipelineProps: () => [],
  tokenize: () => [],
  // CDK-free derivations the create + validate responses return. Stubbed to the
  // right SHAPE, not the real logic: the derivations have their own tests in
  // pipeline-core (deploy-attribution / structure-preview), and these route tests
  // are about status codes, quota and audit.
  describeDeployAttribution: () => ({ deploys: [], warnings: [] }),
  previewStructure: () => ({ stages: [], deploys: [], iam: { roleType: 'default', callerSupplied: false }, plugins: [] }),
  diffStructure: () => ({ stagesAdded: [], stagesRemoved: [], stagesChanged: [], pluginsAdded: [], pluginsRemoved: [], unchanged: true }),
  // The derivation's SHAPE (its rules have their own tests in api-core /
  // pipeline-core): the props' explicit name, else <org>-<project>-pipeline.
  resolvePipelineProps: (p: unknown) => p,
  deployedPipelineNames: (p: { pipelineName?: string | null; project: string; organization: string; props?: Record<string, unknown> | null }) => {
    const project = String(p.props?.project ?? p.project).toLowerCase();
    const organization = String(p.props?.organization ?? p.organization).toLowerCase();
    return {
      pipelineName: (p.props?.pipelineName as string | undefined) ?? p.pipelineName ?? `${organization}-${project.replace(/[^a-z0-9]/g, '_')}-pipeline`,
      stackName: `${project}-${organization}`,
    };
  },
}));

const { sendBadRequest, validateBody, ConflictError, ForbiddenError } = await import('@pipeline-builder/api-core') as any;
({ withQuotaReservation: realWithQuotaReservation } = await import('@pipeline-builder/api-server/lib/api/quota-reservation.js'));
const { createCreatePipelineRoutes } = await import('../src/routes/create-pipeline.js');

// Helpers

const mockQuotaService = {
  increment: mockIncrement,
  check: jest.fn<AnyFn>(),
  getUsage: jest.fn<AnyFn>(),
} as any;

const router = createCreatePipelineRoutes(mockQuotaService);

function getHandler(method: string, path: string) {
  const layer = (router as any).stack.find( (l: any) => l.route?.path === path && l.route?.methods[method],
  );
  if (!layer) throw new Error(`No handler for ${method.toUpperCase()} ${path}`);
  // The final layer is the withRoute business handler; any preceding layers are
  // guard middleware (e.g. requirePermission). Grab the last so the test drives
  // the handler directly without an Express `next`.
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

function mockReq(overrides: Record<string, unknown> = {}): any {
  return {
    params: {},
    query: {},
    body: {
      project: 'my-project',
      organization: 'my-org',
      description: 'test pipeline',
    },
    headers: { authorization: 'Bearer tok' },
    context: {
      identity: { orgId: 'ORG-1', userId: 'user-1' },
      log: jest.fn<AnyFn>(),
      requestId: 'req-1',
    },
    ...overrides,
  };
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn<AnyFn>().mockReturnValue(res);
  res.json = jest.fn<AnyFn>().mockReturnValue(res);
  return res;
}

// Tests

describe('POST /pipelines (create)', () => {
  const handler = getHandler('post', '/');

  beforeEach(() => { jest.clearAllMocks(); insertedResult = true; });

  it('creates a pipeline and returns 201', async () => {
    const createdPipeline = {
      id: 'uuid-1',
      project: 'my_project',
      organization: 'my_org',
      pipelineName: 'my_org-my_project-pipeline',
      visibility: 'private',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    };
    mockCreateAsDefault.mockResolvedValue(createdPipeline);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith( expect.objectContaining({
      success: true,
      statusCode: 201,
      data: expect.objectContaining({
        pipeline: expect.objectContaining({ id: 'uuid-1' }),
      }),
    }),
    );
  });

  it('returns 400 TEMPLATE_CONTRACT_VIOLATION listing each step, before reserving quota', async () => {
    const steps = [
      { path: 'synth', step: 'synth', plugin: 'cdk-synth', version: '1.0.0', missing: ['vars.branch'], invalid: [] },
      {
        path: 'stages[0].steps[0]',
        step: 'deploy/helm',
        plugin: 'helm',
        version: '2.0.0',
        missing: [],
        invalid: [{ key: 'metadata.replicas', expected: 'number', message: 'pipeline metadata.replicas must be a number, got "two"' }],
      },
    ];
    mockFindContractViolations.mockResolvedValueOnce(steps);
    const props = { synth: { plugin: { name: 'cdk-synth' } } };
    const res = mockRes();
    await handler(mockReq({ body: { project: 'my-project', organization: 'my-org', props } }), res);

    expect(mockFindContractViolations).toHaveBeenCalledWith(props, expect.any(String), undefined);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'TEMPLATE_CONTRACT_VIOLATION', steps }));
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('passes a team caller\'s parent org to the contract resolution', async () => {
    mockCreateAsDefault.mockResolvedValue({ id: 'uuid-1', visibility: 'org' });
    const props = { synth: { plugin: { name: 'cdk-synth' } } };
    await handler(mockReq({ user: { parentOrganizationId: 'parent-org' }, body: { project: 'p', organization: 'o', props } }), mockRes());
    expect(mockFindContractViolations).toHaveBeenCalledWith(props, expect.any(String), 'parent-org');
  });

  it('emits an attributed pipeline.create audit event after a successful create', async () => {
    mockCreateAsDefault.mockResolvedValue({
      id: 'uuid-1',
      project: 'my_project',
      organization: 'my_org',
      pipelineName: 'my_org-my_project-pipeline',
      visibility: 'private',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    await handler(mockReq(), mockRes());

    expect(mockEmitPipelineAudit).toHaveBeenCalledTimes(1);
    expect(mockEmitPipelineAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'pipeline.create',
        actorId: 'user-1',
        orgId: 'org-1',
        targetType: 'pipeline',
        targetId: 'uuid-1',
      }),
    );
  });

  it('audits a compliance-blocked create as a failure naming the violated rule ids', async () => {
    mockValidatePipeline.mockResolvedValueOnce({
      blocked: true,
      violations: [{ ruleId: 'rule-a', message: 'nope' }, { ruleId: 'rule-a', message: 'again' }, { ruleId: 'rule-b', message: 'no' }],
    });

    await handler(mockReq(), mockRes());

    expect(mockEmitPipelineAudit).toHaveBeenCalledTimes(1);
    const event = mockEmitPipelineAudit.mock.calls[0][0] as { action: string; outcome: string; targetId?: string; details: Record<string, unknown> };
    expect(event).toMatchObject({ action: 'pipeline.create', outcome: 'failure', targetType: 'pipeline' });
    // No pipeline was created, so there is no target id — the slot rides in details.
    expect(event.targetId).toBeUndefined();
    expect(event.details).toMatchObject({ blockedBy: 'compliance', ruleIds: ['rule-a', 'rule-b'], violationCount: 3, project: 'my_project' });
  });

  it('returns 400 when body validation fails', async () => {
    (validateBody as jest.Mock<AnyFn>).mockReturnValueOnce({
      ok: false,
      error: 'project is required',
    });

    const req = mockReq({ body: {} });
    const res = mockRes();
    await handler(req, res);

    expect(sendBadRequest).toHaveBeenCalledWith(res, 'project is required', 'VALIDATION_ERROR');
  });

  it('returns 400 PIPELINE_NAME_INVALID for a project the derived names cannot carry, before reserving quota', async () => {
    const res = mockRes();
    await handler(mockReq({ body: { project: '!!!', props: { synth: { source: TEST_SOURCE } } } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PIPELINE_NAME_INVALID', field: 'project' }));
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('stores the caller\'s org identity as the organization, whatever the body omits', async () => {
    mockCreateAsDefault.mockResolvedValue({ id: 'uuid-1', visibility: 'org' });
    await handler(mockReq({ body: { project: 'my-project', props: { synth: { source: TEST_SOURCE } } } }), mockRes());
    expect(mockCreateAsDefault.mock.calls[0]![0]).toMatchObject({ organization: 'my-org', props: { organization: 'my-org' } });
  });

  it('returns 400 when orgId is missing', async () => {
    mockCreateAsDefault.mockResolvedValue({});
    const req = mockReq({
      context: {
        identity: { orgId: '', userId: 'user-1' },
        log: jest.fn<AnyFn>(),
        requestId: 'req-1',
      },
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Organization ID is required' }));
  });

  it('increments quota after successful creation', async () => {
    mockCreateAsDefault.mockResolvedValue({
      id: 'uuid-2',
      project: 'p',
      organization: 'o',
      pipelineName: 'pipe',
      visibility: 'private',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    // reserve replaces post-hoc increment. The reserved slot is
    // implicit success  the test asserts reserve was called with the
    // right args.
    expect(mockReserveQuota).toHaveBeenCalledWith( mockQuotaService, 'org-1', 'pipelines', expect.any(String), 1, undefined,
    );
  });

  it('refunds the reserved slot AND returns 200 when ?upsert=true overwrote an existing pipeline', async () => {
    insertedResult = false;
    mockCreateAsDefault.mockResolvedValue({
      id: 'uuid-upsert',
      project: 'p',
      organization: 'o',
      pipelineName: 'pipe',
      visibility: 'private',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    // The upsert UPDATED an existing default (not a net-new pipeline), so the
    // reserved `pipelines` create-quota slot is given back rather than consumed.
    expect(mockDecrementQuota).toHaveBeenCalledWith(
      mockQuotaService, 'org-1', 'pipelines', expect.any(String), expect.any(Function), 1, undefined, undefined,
    );
    // 200, not 201: nothing was CREATED. A 201 here told the caller it had made a
    // new pipeline when it had replaced an existing one's configuration.
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ inserted: false }),
    }));
  });

  it('passes ?upsert=true through to the service, and omits it otherwise', async () => {
    // Without it the service refuses a taken slot with 409 — the route must not
    // decide to overwrite on the caller's behalf.
    await handler(mockReq({ query: { upsert: 'true' } }), mockRes());
    expect(mockCreateAsDefault).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      { upsert: true },
    );

    await handler(mockReq(), mockRes());
    expect(mockCreateAsDefault).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      { upsert: false },
    );
  });

  it('reports the deploy attribution and structure the config produces', async () => {
    // These used to reach a synth log only, so "your deploy was attributed to a
    // stage you never named" surfaced after the reports were already wrong.
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ preview: expect.objectContaining({ stages: expect.any(Array) }) }),
    }));
  });

  it('returns 500 on service error', async () => {
    mockCreateAsDefault.mockRejectedValue(new Error('DB failure'));

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('never echoes the DB error or constraint names in the 500 body', async () => {
    // The failure detail told an API caller the schema's constraint names and, for
    // a driver error, the SQL that failed. It belongs in the log, correlated by
    // requestId — which is all the client gets.
    const err = Object.assign(new Error('duplicate key value violates unique constraint "pipeline_project_org_unique"'), {
      code: '23505', constraint: 'pipeline_project_org_unique', table: 'pipelines',
    });
    mockCreateAsDefault.mockRejectedValue(err);

    const res = mockRes();
    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    const body = JSON.stringify((res.json as jest.Mock<AnyFn>).mock.calls.at(-1)?.[0] ?? {});
    expect(body).not.toContain('pipeline_project_org_unique');
    expect(body).not.toContain('23505');
    expect(body).not.toContain('duplicate key');
  });

  // The upsert's ON CONFLICT branch is a WRITE to an existing row: the service
  // refuses (typed 403/409) a row the caller couldn't PUT, or a tombstone.
  it('passes the caller\'s visibility authority to the service overwrite gate', async () => {
    mockCreateAsDefault.mockResolvedValue({ id: 'uuid-1', visibility: 'org' });
    await handler(mockReq(), mockRes());
    expect(mockCreateAsDefault).toHaveBeenCalledWith(
      expect.anything(), 'user-1', 'my_project', 'my-org',
      { isSystemAdmin: false, canPublish: false },
      { upsert: false },
    );
  });

  it.each([
    ['409 for a tombstone / another author\'s private pipeline', () => new ConflictError('exists'), 409],
    ['403 for a public pipeline without pipelines:publish', () => new ForbiddenError('nope'), 403],
  ])('maps a service overwrite refusal to %s, refunds quota, emits no audit', async (_label, makeErr, status) => {
    mockCreateAsDefault.mockRejectedValue((makeErr as () => Error)());
    const res = mockRes();
    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(status);
    expect(mockSendInternalErrorForRoute).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledTimes(1);
    expect(mockEmitPipelineAudit).not.toHaveBeenCalled();
  });

  it('answers 503 (not 429) when the quota service could not confirm the reservation, and never creates', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, unavailable: true, quota: { type: 'pipelines', limit: 0, used: 0, remaining: 0 } });
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('answers 429 when the org is genuinely over its pipelines quota', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, quota: { type: 'pipelines', limit: 1, used: 1, remaining: 0 } });
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('generates pipelineName from project and org when not provided', async () => {
    mockCreateAsDefault.mockResolvedValue({
      id: 'uuid-3',
      project: 'my_project',
      organization: 'my_org',
      pipelineName: 'my_org-my_project-pipeline',
      visibility: 'private',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    // Verify the service was called with a generated pipelineName
    expect(mockCreateAsDefault).toHaveBeenCalledWith( expect.objectContaining({
      pipelineName: expect.stringContaining('pipeline'),
    }),
    expect.any(String),
    expect.any(String),
    expect.any(String),
    expect.any(Object),
    { upsert: false },
    );
  });

  it('uses provided pipelineName when specified', async () => {
    mockCreateAsDefault.mockResolvedValue({
      id: 'uuid-4',
      project: 'p',
      organization: 'o',
      pipelineName: 'custom-name',
      visibility: 'private',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    const req = mockReq({
      body: { project: 'p', organization: 'o', pipelineName: 'custom-name' },
    });
    const res = mockRes();
    await handler(req, res);

    expect(mockCreateAsDefault).toHaveBeenCalledWith( expect.objectContaining({ pipelineName: 'custom-name' }),
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(Object),
      { upsert: false },
    );
  });

  // The success message is derived from the rung the pipeline actually landed
  // on — the default `org` rung is visible to the whole org, not "Private".
  it.each([
    ['org', /accessible to organization org-1/],
    ['private', /Private pipeline created successfully \(accessible to its author only\)/],
    ['public', /Public pipeline created successfully/],
  ])('describes a %s pipeline accurately in the success message', async (visibility, expected) => {
    mockCreateAsDefault.mockResolvedValue({ id: 'uuid-v', project: 'p', organization: 'o', pipelineName: 'n', visibility });
    const res = mockRes();
    await handler(mockReq(), res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.message).toMatch(expected);
    if (visibility === 'org') expect(payload.message).not.toMatch(/Private/);
  });
});

describe('POST /pipelines — the plugin security fixes election (remediationUpgrades)', () => {
  const handler = getHandler('post', '/');
  const props = { synth: { source: TEST_SOURCE, plugin: { name: 'cdk-synth' } } };

  beforeEach(() => { jest.clearAllMocks(); insertedResult = true; mockFindOneBySlot.mockResolvedValue(null); mockElectionRefusal.mockResolvedValue(null); });

  it('refuses apply with 403 PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED when the org forbids it — before any quota or write', async () => {
    mockElectionRefusal.mockResolvedValueOnce('Your organization does not allow pipelines to choose Apply for plugin security fixes (its default is propose).');
    const res = mockRes();
    await handler(mockReq({ body: { project: 'my-project', organization: 'my-org', props, remediationUpgrades: 'apply' }, user: { parentOrganizationId: 'root-1' } }), res);

    expect(mockElectionRefusal).toHaveBeenCalledWith('apply', 'org-1', 'root-1');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED',
      message: expect.stringMatching(/does not allow pipelines to choose Apply/),
    }));
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('checks against the stored election on an upsert: re-sending the same value is not a change, so it is not re-checked', async () => {
    // The same slot row answers the create's collision check and the election check.
    mockFindOneBySlot.mockResolvedValue({
      id: 'p-1',
      project: 'my_project',
      organization: 'my-org',
      props: { project: 'my-project', organization: 'my-org' },
      pipelineName: 'x',
      visibility: 'org',
      deletedAt: null,
      remediationUpgrades: 'apply',
    });
    mockCreateAsDefault.mockResolvedValue({ id: 'p-1', project: 'my_project', organization: 'my_org', visibility: 'org', remediationUpgrades: 'apply' });
    insertedResult = false;
    const res = mockRes();
    await handler(mockReq({ query: { upsert: 'true' }, body: { project: 'my-project', organization: 'my-org', props, remediationUpgrades: 'apply' } }), res);

    expect(mockFindOneBySlot).toHaveBeenCalledWith('my_project', 'my-org', 'org-1');
    expect(mockElectionRefusal).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('passes the election to the write only when it is sent', async () => {
    mockCreateAsDefault.mockResolvedValue({ id: 'p-2', project: 'my_project', organization: 'my_org', visibility: 'org', remediationUpgrades: 'off' });
    await handler(mockReq({ body: { project: 'my-project', organization: 'my-org', props, remediationUpgrades: 'off' } }), mockRes());
    expect(mockCreateAsDefault.mock.calls[0]![0]).toMatchObject({ remediationUpgrades: 'off' });

    mockCreateAsDefault.mockClear();
    mockFindOneBySlot.mockClear();
    mockElectionRefusal.mockClear();
    mockCreateAsDefault.mockResolvedValue({ id: 'p-2', project: 'my_project', organization: 'my_org', visibility: 'org' });
    await handler(mockReq({ body: { project: 'my-project', organization: 'my-org', props } }), mockRes());
    expect('remediationUpgrades' in (mockCreateAsDefault.mock.calls[0]![0] as object)).toBe(false);
    // No election sent → no settings read (the slot is read once, by the
    // create's collision check, never again for an election).
    expect(mockFindOneBySlot).toHaveBeenCalledTimes(1);
    expect(mockElectionRefusal).not.toHaveBeenCalled();
  });
});

describe('POST /pipelines (create) — the source must be deployable', () => {
  const handler = getHandler('post', '/');
  beforeEach(() => { jest.clearAllMocks(); insertedResult = true; });

  it('refuses a create with no synth.source (400 PIPELINE_SOURCE_INVALID), before reserving quota', async () => {
    const res = mockRes();
    await handler(mockReq({ body: { project: 'my-project', props: { synth: { plugin: { name: 'cdk-synth' } } } } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PIPELINE_SOURCE_INVALID', field: 'synth.source' }));
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('refuses a codestar source without a CodeConnections connectionArn, naming the field', async () => {
    const props = { synth: { source: { type: 'codestar', options: { repo: 'acme/app', branch: 'main' } }, plugin: { name: 'cdk-synth' } } };
    const res = mockRes();
    await handler(mockReq({ body: { project: 'my-project', props } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'PIPELINE_SOURCE_INVALID',
      field: 'synth.source.options.connectionArn',
      message: expect.stringContaining('source connection'),
    }));
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });
});

describe('POST /pipelines (create) — an unresolvable plugin reference', () => {
  const handler = getHandler('post', '/');
  beforeEach(() => { jest.clearAllMocks(); insertedResult = true; });
  afterEach(() => { mockUnresolved = []; });

  it('is still created (behaviour unchanged): only /pipelines/validate reports it', async () => {
    mockUnresolved = [{ path: 'stages[0].steps[0]', step: 'build/ghost', plugin: 'ghost', version: '' }];
    mockCreateAsDefault.mockResolvedValue({ id: 'uuid-1', visibility: 'org' });
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.status).toHaveBeenCalledWith(201);
  });
});
