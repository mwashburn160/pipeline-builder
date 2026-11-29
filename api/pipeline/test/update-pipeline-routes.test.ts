// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/update-pipeline.
 *
 * Extracts the PUT /:id handler from the router and tests it directly
 * with mock req/res objects — no HTTP server needed.
 */

// Mocks — must be defined before imports

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { ASK_AGENT_PROPOSER, ASK_PROPOSED_BY_HEADER } from '@pipeline-builder/api-core/ask-proposals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// The org identity (its platform lookup and the mismatch rule are covered in
// pipeline-naming-pglite.test.ts): the identity here is `o`.
const mockIdentity = 'o';
/** A deployable source (the write path refuses a pipeline without one). */
const TEST_SOURCE = { type: 'codestar', options: { repo: 'acme/app', branch: 'main', connectionArn: 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333' } };

jest.unstable_mockModule('../src/helpers/pipeline-organization.js', () => ({
  pipelineOrganizationOf: async () => mockIdentity,
  organizationMismatch: () => null,
}));
// Registered? (the freeze rule) — no pipeline here is.
const mockFindRegistration = jest.fn(async (..._a: unknown[]): Promise<unknown> => null);
jest.unstable_mockModule('../src/services/pipeline-registry-service.js', () => ({
  pipelineRegistryService: { findByPipelineId: (...a: unknown[]) => mockFindRegistration(...a), deployInFlight: async () => false },
}));

const mockFindById = jest.fn<AnyFn>();
const mockUpdate = jest.fn<AnyFn>();

// Plugin-contract check — resolves plugins through the DB; stubbed here
// and driven per test. The real formatter is exercised in plugin-contract-check.test.ts.
const mockFindContractViolations = jest.fn<(...args: any[]) => Promise<any[]>>().mockResolvedValue([]);
const mockRecordPipelineResolution = jest.fn(async (..._args: unknown[]) => undefined);
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  checkPluginContracts: async (...args: unknown[]) => ({ violations: await mockFindContractViolations(...args.slice(0, 3)), vulnerabilities: [] }),
  formatContractViolations: (v: unknown[]) => `Pipeline does not meet the contract of ${v.length} plugin step(s)`,
  recordPipelineResolution: (...args: unknown[]) => mockRecordPipelineResolution(...args),
}));

// The save check's warnings half (the refusals still come from the contract check above).
const mockPluginWarnings = jest.fn<(...args: any[]) => any[]>(() => []);
jest.unstable_mockModule('../src/helpers/plugin-save-check.js', () => ({
  checkPipelinePlugins: async (...args: unknown[]) => ({
    refusals: await mockFindContractViolations(...args),
    warnings: mockPluginWarnings(...args),
  }),
}));

// The plugin security fixes election check (its SQL is covered in remediation-rollout-pglite.test.ts).
const mockElectionRefusal = jest.fn<AnyFn>(async () => null);
jest.unstable_mockModule('../src/helpers/remediation-settings.js', () => ({
  electionRefusal: (...a: unknown[]) => mockElectionRefusal(...a),
}));

jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: {
    findById: mockFindById,
    update: mockUpdate,
  },
}));

// The compliance re-check, driven per test (the relevance rule is the real one's).
const mockComplianceCheck = jest.fn<AnyFn>(async () => ({ status: 'ok' }));
const { RULE_FIELDS } = await import('@pipeline-builder/api-core/wire-vocabulary');
const PIPELINE_RULE_ROOTS = RULE_FIELDS.pipeline.filter((f) => !f.derived).map((f) => f.path.split('.')[0]!);
jest.unstable_mockModule('../src/helpers/pipeline-update-compliance.js', () => ({
  isComplianceRelevantUpdate: (u: Record<string, unknown>) => PIPELINE_RULE_ROOTS.some((k) => u[k] !== undefined),
  checkPipelineUpdateCompliance: (...a: unknown[]) => mockComplianceCheck(...a),
}));

const mockSendBadRequestForRoute = jest.fn((res: any, msg: string) => {
  res.status(400).json({ success: false, statusCode: 400, message: msg });
});
const mockSendInternalErrorForRoute = jest.fn((res: any, msg: string) => {
  res.status(500).json({ success: false, statusCode: 500, message: msg });
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  ValidationError: class ValidationError extends Error {},
  extractDbError: jest.fn(() => ({})),
  getParam: jest.fn((params: Record<string, string>, key: string) => params[key]),
  resolveVisibility: jest.fn((_req: any, am?: string) => am || 'private'),
  requireVisibilityWriteAccess: jest.fn((_req: any, _res: any, _resource: any) => true),
  pickDefined: jest.fn((obj: any) => {
    const result: any = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) result[k] = v;
    }
    return result;
  }),
  sendSuccess: jest.fn((res: any, statusCode: number, data?: any, message?: string) => {
    const response: any = { success: true, statusCode };
    if (data !== undefined) response.data = data;
    if (message) response.message = message;
    res.status(statusCode).json(response);
  }),
  sendBadRequest: jest.fn((res: any, msg: string, code?: string) => {
    res.status(400).json({ success: false, statusCode: 400, message: msg, code });
  }),
  sendInternalError: jest.fn((res: any, msg: string, details?: any) => {
    res.status(500).json({ success: false, statusCode: 500, message: msg, ...details });
  }),
  sendError: jest.fn((res: any, status: number, msg: string, code?: string) => {
    res.status(status).json({ success: false, statusCode: status, message: msg, code });
  }),
  validateBody: jest.fn((req: any) => {
    return { ok: true, value: req.body };
  }),
  normalizeArrayFields: jest.fn((p: any) => p),
  sendEntityNotFound: jest.fn((res: any, entity: string) => {
    res.status(404).json({ success: false, statusCode: 404, message: `${entity} not found.` });
  }),
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: () => undefined,
  getContext: (req: any) => req.context,
  createProtectedRoute: () => [],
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
      const msg = error instanceof Error ? error.message : String(error);
      return mockSendInternalErrorForRoute(res, msg);
    }
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  validatePipelineProps: () => [],
  tokenize: () => [],
  // The derivation's SHAPE (its rules have their own tests): the identity
  // check only compares names; no pipeline here is registered.
  resolvePipelineProps: (p: unknown) => p,
  deployedPipelineNames: (p: { pipelineName?: string | null; project: string; organization: string; props?: Record<string, unknown> | null }) => ({
    pipelineName: (p.props?.pipelineName as string | undefined) ?? p.pipelineName ?? `${p.organization}-${p.project}-pipeline`,
    stackName: `${p.project}-${p.organization}`,
  }),
}));

const { sendBadRequest, validateBody, requireVisibilityWriteAccess, sendEntityNotFound, recordAudit } = await import('@pipeline-builder/api-core');
const { createUpdatePipelineRoutes } = await import('../src/routes/update-pipeline.js');

// Helpers

const router = createUpdatePipelineRoutes();

function getHandler(method: string, path: string) {
  const layer = (router as any).stack.find(
    (l: any) => l.route?.path === path && l.route?.methods[method],
  );
  if (!layer) throw new Error(`No handler for ${method.toUpperCase()} ${path}`);
  // The route handler is LAST in the stack: gate middleware (permission, audit,
  // quota) sits ahead of it now that gates are declared per route.
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

const existingPipeline = {
  id: 'pipeline-uuid-1',
  project: 'p',
  organization: 'o',
  props: { project: 'p', organization: 'o' },
  pipelineName: 'test',
  orgId: 'org-1',
  visibility: 'private',
  isActive: true,
  isDefault: false,
};

function mockReq(overrides: Record<string, unknown> = {}): any {
  return {
    params: { id: 'pipeline-uuid-1' },
    query: {},
    body: {
      pipelineName: 'updated-name',
      description: 'updated description',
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

describe('PUT /pipelines/:id (update)', () => {
  const handler = getHandler('put', '/:id');

  beforeEach(() => { jest.clearAllMocks(); });

  it('returns 200 on successful update', async () => {
    const updatedPipeline = {
      ...existingPipeline,
      pipelineName: 'updated-name',
      description: 'updated description',
    };
    mockFindById.mockResolvedValue(existingPipeline);
    mockUpdate.mockResolvedValue(updatedPipeline);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockFindById).toHaveBeenCalledWith('pipeline-uuid-1', 'org-1');
    expect(mockUpdate).toHaveBeenCalledWith(
      'pipeline-uuid-1',
      expect.objectContaining({ pipelineName: 'updated-name' }),
      'org-1',
      'user-1',
      { expectedUpdatedAt: undefined },
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        statusCode: 200,
        data: expect.objectContaining({
          pipeline: expect.objectContaining({ pipelineName: 'updated-name' }),
        }),
      }),
    );
  });

  it('returns 400 when ID is missing', async () => {
    const req = mockReq({ params: {} });
    const res = mockRes();
    await handler(req, res);

    expect(sendBadRequest).toHaveBeenCalledWith(
      res,
      'Pipeline ID is required.',
      'MISSING_REQUIRED_FIELD',
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when body validation fails', async () => {
    (validateBody as jest.Mock<AnyFn>).mockReturnValueOnce({
      ok: false,
      error: 'pipelineName must be a string',
    });

    const req = mockReq({ body: { pipelineName: 123 } });
    const res = mockRes();
    await handler(req, res);

    expect(sendBadRequest).toHaveBeenCalledWith(
      res,
      'pipelineName must be a string',
      'VALIDATION_ERROR',
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('refuses a managed cdk-synth pinning its own version: 400 TOOLCHAIN_PIN_VIA_RELEASE, before the contract check', async () => {
    const res = mockRes();
    await handler(mockReq({ body: { props: { synth: { plugin: { name: 'cdk-synth', filter: { version: '1.1.0' } } } } } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'TOOLCHAIN_PIN_VIA_RELEASE' }));
    expect(mockFindContractViolations).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('an unchanged toolchain.release pin is not re-checked for eligibility (the stored row is compared)', async () => {
    const props = { synth: { source: TEST_SOURCE, plugin: { name: 'cdk-synth' } }, toolchain: { release: '1.2.0' } };
    mockFindById.mockResolvedValue({ id: 'pipeline-uuid-1', orgId: 'org-1', props });
    mockFindContractViolations.mockResolvedValueOnce([
      { path: 'stages[0].steps[0]', step: 'deploy/helm', plugin: 'helm', version: '1.0.0', missing: ['metadata.namespace'], invalid: [] },
    ]);
    const res = mockRes();
    await handler(mockReq({ body: { props } }), res);
    // Reached the contract check: the pin check passed without an eligibility read.
    expect(mockFindById).toHaveBeenCalledWith('pipeline-uuid-1', 'org-1');
    expect(mockFindContractViolations).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'TEMPLATE_CONTRACT_VIOLATION' }));
    mockFindById.mockReset();
  });

  it('returns 400 TEMPLATE_CONTRACT_VIOLATION when new props break a plugin contract', async () => {
    mockFindContractViolations.mockResolvedValueOnce([
      { path: 'stages[0].steps[0]', step: 'deploy/helm', plugin: 'helm', version: '1.0.0', missing: ['metadata.namespace'], invalid: [] },
    ]);
    const props = { synth: { source: TEST_SOURCE, plugin: { name: 'cdk-synth' } } };
    const res = mockRes();
    await handler(mockReq({ body: { props } }), res);

    expect(mockFindContractViolations).toHaveBeenCalledWith(props, 'org-1', undefined, 'pipeline-uuid-1');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'TEMPLATE_CONTRACT_VIOLATION' }));
    expect(mockFindById).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('carries the save check\'s plugin warnings on the 200 (and omits the field when there are none)', async () => {
    const warning = { stepKey: 'Build/trivy', plugin: 'trivy', code: 'UNSCANNED', severity: 'warning', message: 'trivy@1.0.0 has never been scanned' };
    mockPluginWarnings.mockReturnValueOnce([warning]);
    mockFindById.mockResolvedValue(existingPipeline);
    mockUpdate.mockResolvedValue(existingPipeline);
    const res = mockRes();
    await handler(mockReq({ body: { props: { synth: { source: TEST_SOURCE, plugin: { name: 'cdk-synth' } } } } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toEqual(expect.objectContaining({ pluginWarnings: [warning] }));
    // The pipeline's id goes to the save check, so its active risk acceptances apply.
    expect(mockPluginWarnings.mock.calls[0]![3]).toBe(mockReq().params.id);

    const quiet = mockRes();
    await handler(mockReq({ body: { props: { synth: { source: TEST_SOURCE, plugin: { name: 'cdk-synth' } } } } }), quiet);
    expect(quiet.json.mock.calls[0][0].data).not.toHaveProperty('pluginWarnings');
  });

  it('skips the plugin-contract check when props are not being updated', async () => {
    mockFindById.mockResolvedValue(existingPipeline);
    mockUpdate.mockResolvedValue(existingPipeline);
    await handler(mockReq(), mockRes());
    expect(mockFindContractViolations).not.toHaveBeenCalled();
  });

  it('returns 404 when pipeline not found', async () => {
    mockFindById.mockResolvedValue(null);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockFindById).toHaveBeenCalledWith('pipeline-uuid-1', 'org-1');
    expect(sendEntityNotFound).toHaveBeenCalledWith(res, 'Pipeline');
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('refuses a rename of a REGISTERED pipeline with 409 PIPELINE_IDENTITY_FROZEN, writing nothing', async () => {
    mockFindById.mockResolvedValue(existingPipeline);
    mockFindRegistration.mockResolvedValueOnce({ pipelineName: 'test', region: 'us-east-1' });
    const res = mockRes();
    await handler(mockReq({ body: { pipelineName: 'renamed' } }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PIPELINE_IDENTITY_FROZEN' }));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('refuses props naming another project with 400 PIPELINE_PROJECT_IMMUTABLE', async () => {
    mockFindById.mockResolvedValue(existingPipeline);
    const res = mockRes();
    await handler(mockReq({ body: { props: { project: 'other', synth: { source: TEST_SOURCE, plugin: { name: 'cdk-synth' } } } } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PIPELINE_PROJECT_IMMUTABLE' }));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('returns 404 when update returns null', async () => {
    mockFindById.mockResolvedValue(existingPipeline);
    mockUpdate.mockResolvedValue(null);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockUpdate).toHaveBeenCalled();
    expect(sendEntityNotFound).toHaveBeenCalledWith(res, 'Pipeline');
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 403 when requireVisibilityWriteAccess returns false', async () => {
    mockFindById.mockResolvedValue(existingPipeline);
    (requireVisibilityWriteAccess as jest.Mock<AnyFn>).mockReturnValueOnce(false);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(requireVisibilityWriteAccess).toHaveBeenCalledWith(req, res, existingPipeline, 'user-1', 'pipelines:publish');
    // The route returns early when requireVisibilityWriteAccess is false
    // (requireVisibilityWriteAccess itself sends the 403 response)
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('returns 500 on service error', async () => {
    mockFindById.mockRejectedValue(new Error('DB failure'));

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });

  // ---------------------------------------------------------------------------
  // Agent provenance (design rule 6). The Ask panel's "Apply" commits a drafted
  describe('audit', () => {
    const audit = recordAudit as jest.Mock<AnyFn>;

    it('records before/after values of the scalar fields the update changed — and only those', async () => {
      mockFindById.mockResolvedValue(existingPipeline);
      mockUpdate.mockResolvedValue({ ...existingPipeline, pipelineName: 'updated-name', visibility: 'org', description: 'updated description' });
      await handler(mockReq({ body: { pipelineName: 'updated-name', visibility: 'org', description: 'updated description', isActive: true } }), mockRes());

      expect(audit).toHaveBeenCalledTimes(1);
      const details = (audit.mock.calls[0][0] as any).details;
      // `isActive` was assigned its existing value, and `description` is a
      // free-form blob — neither gets a value diff (description is in `fields`).
      expect(details.changes).toEqual({
        pipelineName: { from: 'test', to: 'updated-name' },
        visibility: { from: 'private', to: 'org' },
      });
      expect(details.fields).toEqual(expect.arrayContaining(['description']));
    });

    it('audits a compliance-blocked update as a failure naming the violated rule ids, and writes nothing', async () => {
      mockFindById.mockResolvedValue(existingPipeline);
      mockComplianceCheck.mockResolvedValueOnce({ status: 'blocked', violations: [{ ruleId: 'rule-1', message: 'no public' }] });
      const res = mockRes();
      await handler(mockReq({ body: { visibility: 'public' } }), res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(audit).toHaveBeenCalledTimes(1);
      expect(audit.mock.calls[0][0]).toMatchObject({
        action: 'pipeline.update',
        targetType: 'pipeline',
        targetId: 'pipeline-uuid-1',
        outcome: 'failure',
        details: { blockedBy: 'compliance', ruleIds: ['rule-1'], violationCount: 1, fields: ['visibility'] },
      });
    });
  });

  // edit through THIS route, with the user's own session and permissions, so the
  // audit event must be able to say an AI drafted it. The header is the ONLY
  // thing a client may add to `details`, and only one value counts.
  // ---------------------------------------------------------------------------
  describe('ask-agent provenance', () => {
    const audit = recordAudit as jest.Mock<AnyFn>;
    const details = () => (audit.mock.calls[0][0] as any).details;

    const applyWith = async (headers: Record<string, unknown>) => {
      mockFindById.mockResolvedValue(existingPipeline);
      mockUpdate.mockResolvedValue({ ...existingPipeline, pipelineName: 'updated-name' });
      await handler(mockReq({ headers: { authorization: 'Bearer tok', ...headers } }), mockRes());
    };

    it('is gated by `proposable`, ahead of the handler', () => {
      const layer = (router as any).stack.find((l: any) => l.route?.path === '/:id' && l.route?.methods.put);
      const names = layer.route.stack.map((l: any) => l.handle.name);
      expect(names).toContain('proposable');
      expect(names.indexOf('proposable')).toBeLessThan(names.length - 1);
    });

    it('records proposedBy when the request carries the marker', async () => {
      await applyWith({ [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER });
      expect(details().proposedBy).toBe(ASK_AGENT_PROPOSER);
    });

    it('records NO proposer for an ordinary edit', async () => {
      await applyWith({});
      expect(details()).not.toHaveProperty('proposedBy');
    });

    it('does NOT store a forged proposer', async () => {
      await applyWith({ [ASK_PROPOSED_BY_HEADER]: 'the-admin' });
      expect(details()).not.toHaveProperty('proposedBy');
    });

    it('leaves every key the handler built untouched', async () => {
      await applyWith({ [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER });
      // `pipelineName`/`fields`/`setDefault` are the handler's, and stay the
      // handler's — provenance adds one key and overwrites none.
      expect(details()).toMatchObject({
        pipelineName: 'updated-name',
        fields: expect.arrayContaining(['pipelineName', 'description']),
        setDefault: false,
        proposedBy: ASK_AGENT_PROPOSER,
      });
    });
  });
});

describe('PUT /pipelines/:id — plugin security fixes election', () => {
  const handler = getHandler('put', '/:id');

  beforeEach(() => { jest.clearAllMocks(); mockElectionRefusal.mockResolvedValue(null); });

  it('403s PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED when the org forbids apply, writing nothing', async () => {
    mockFindById.mockResolvedValue({ ...existingPipeline, remediationUpgrades: 'inherit' });
    mockElectionRefusal.mockResolvedValueOnce('Your organization does not allow pipelines to choose Apply');
    const res = mockRes();
    await handler(mockReq({ body: { remediationUpgrades: 'apply' }, user: { parentOrganizationId: 'root-1' } }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED' });
    expect(mockElectionRefusal).toHaveBeenCalledWith('apply', 'org-1', 'root-1');
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('stores an allowed election and audits pipeline.remediation-upgrades.update with before / after', async () => {
    mockFindById.mockResolvedValue({ ...existingPipeline, remediationUpgrades: 'inherit' });
    mockUpdate.mockResolvedValue({ ...existingPipeline, remediationUpgrades: 'off' });
    const res = mockRes();
    await handler(mockReq({ body: { remediationUpgrades: 'off' } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({ remediationUpgrades: 'off' });
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pipeline.remediation-upgrades.update', targetId: 'pipeline-uuid-1', details: expect.objectContaining({ before: 'inherit', after: 'off' }),
    }));
  });

  it('an unchanged election is not re-checked or audited', async () => {
    mockFindById.mockResolvedValue({ ...existingPipeline, remediationUpgrades: 'apply' });
    mockUpdate.mockResolvedValue({ ...existingPipeline, remediationUpgrades: 'apply' });
    await handler(mockReq({ body: { remediationUpgrades: 'apply' } }), mockRes());
    expect(mockElectionRefusal).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'pipeline.remediation-upgrades.update' }));
  });
});
