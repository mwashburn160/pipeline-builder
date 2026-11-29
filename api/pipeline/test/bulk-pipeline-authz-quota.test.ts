// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The bulk pipeline routes' AUTHORIZATION and QUOTA paths, which the sibling
 * suite (bulk-pipeline-update.test.ts) never runs because it stubs every caller
 * as a superadmin and every reservation as granted:
 *
 *  - per-row visibility on bulk delete/update with the REAL ladder (api-core
 *    rejectForbiddenBulkRows): a private row of another author, and a public row
 *    without `pipelines:publish`, refuse the WHOLE batch and name the ids;
 *  - bulk create's quota messages (a real limit vs an unconfirmable reserve);
 *  - the slot refunds: an upsert that UPDATED a row, and a compliance-blocked or
 *    compliance-unavailable item, give their `pipelines` slot back;
 *  - per-row audit on bulk delete, regrouped by one batchId.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule, handlerGetter } from '@pipeline-builder/api-core/testing';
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
jest.unstable_mockModule('../src/services/pipeline-registry-service.js', () => ({
  pipelineRegistryService: { findByPipelineId: async () => null, deployInFlight: async () => false },
}));

const ID1 = '20000000-0000-4000-8000-000000000001';
const ID2 = '20000000-0000-4000-8000-000000000002';
const ID3 = '20000000-0000-4000-8000-000000000003';

const mockUpdate = jest.fn<(...a: any[]) => Promise<any>>();
const mockFindByIds = jest.fn<(...a: any[]) => Promise<any>>();
const mockBulkDelete = jest.fn<(...a: any[]) => Promise<any>>();
const mockCreateAsDefault = jest.fn<(...a: any[]) => Promise<any>>();
const mockValidatePipeline = jest.fn<(...a: any[]) => Promise<any>>();
const mockRecordAudit = jest.fn();
const mockReserveQuota = jest.fn<(...a: any[]) => Promise<any>>();
const mockDecrementQuota = jest.fn();

jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  checkPluginContracts: async () => ({ violations: [], vulnerabilities: [] }),
  formatContractViolations: () => '',
  recordPipelineResolution: async () => undefined,
}));

jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: {
    update: mockUpdate,
    findByIds: mockFindByIds,
    bulkDelete: mockBulkDelete,
    createAsDefaultReportInserted: (...a: unknown[]) => mockCreateAsDefault(...a),
    findOneBySlot: async () => null,
  },
}));

// The plugin security fixes election check (real SQL in create-remediation-election-pglite.test.ts).
const mockElectionRefusal = jest.fn<(...a: any[]) => Promise<string | null>>();
jest.unstable_mockModule('../src/helpers/remediation-settings.js', () => ({
  electionRefusal: (...a: unknown[]) => mockElectionRefusal(...a),
}));

jest.unstable_mockModule('../src/helpers/pipeline-template-validator.js', () => ({
  validatePipelineTemplates: jest.fn(),
}));

const actual = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;
const mockSendSuccess = jest.fn((res: any, statusCode: number, data?: any) => res.status(statusCode).json({ success: true, data }));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockRecordAudit,
  createComplianceClient: () => ({ validatePipeline: mockValidatePipeline }),
  validateBulkArray: (val: unknown) => ({ value: val }),
  PipelineCreateSchema: { safeParse: (d: any) => ({ success: true, data: d }) },
  PipelineUpdateSchema: { safeParse: (d: any) => ({ success: true, data: d }) },
  pickDefined: (obj: any) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)),
  resolveVisibility: (_req: any, v?: string) => v || 'org',
  // The REAL ladder and the REAL predicates it reads off req.user.
  isSystemAdmin: actual.isSystemAdmin,
  userHasPermission: actual.userHasPermission,
  checkVisibilityWriteAccess: actual.checkVisibilityWriteAccess,
  rejectForbiddenBulkRows: actual.rejectForbiddenBulkRows,
  reserveQuota: (...a: unknown[]) => mockReserveQuota(...a),
  decrementQuota: (...a: unknown[]) => mockDecrementQuota(...a),
  sendSuccess: mockSendSuccess,
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ success: false, message: msg })),
  sendError: jest.fn((res: any, status: number, msg: string, _code?: string, details?: unknown) =>
    res.status(status).json({ success: false, message: msg, details })),
}));

let realWithQuotaReservation: (...a: any[]) => unknown;
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withQuotaReservation: (...a: any[]) => realWithQuotaReservation(...a),
  incCounter: () => undefined,
  createAuthenticatedWithOrgRoute: () => [],
  withRoute: (handler: Function) => async (req: any, res: any) => {
    await handler({ req, res, ctx: { log: jest.fn(), requestId: 'r' }, orgId: 'test-org', userId: 'test-user' });
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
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
  CoreConstants: { MAX_BULK_ITEMS: 100 },
  replaceNonAlphanumeric: (s: string, r: string) => s.replace(/[^a-zA-Z0-9]/g, r),
}));

({ withQuotaReservation: realWithQuotaReservation } = await import('@pipeline-builder/api-server/lib/api/quota-reservation.js'));
const { createBulkPipelineRoutes } = await import('../src/routes/bulk-pipeline.js');
const getHandler = handlerGetter(createBulkPipelineRoutes({ increment: jest.fn() } as any));

/** A plain member: pipelines:write, no publish, not a superadmin. */
const member = { sub: 'test-user', permissions: ['pipelines:write'] };
const publisher = { sub: 'test-user', permissions: ['pipelines:write', 'pipelines:publish'] };

const req = (body: Record<string, unknown>, user: unknown = member, query: Record<string, string> = {}): any =>
  ({ body, params: {}, query, user, headers: {} });
function mkRes(): any {
  const r: any = {};
  r.status = jest.fn().mockReturnValue(r);
  r.json = jest.fn().mockReturnValue(r);
  return r;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFindByIds.mockResolvedValue([]);
  mockBulkDelete.mockImplementation(async (ids: string[]) => ids.map((id) => ({ id })));
  mockUpdate.mockImplementation(async (id: string) => ({ id }));
  mockValidatePipeline.mockResolvedValue({ blocked: false, violations: [] });
  mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { used: 1, limit: 10, resetAt: '2026-12-01T00:00:00Z' } });
  mockCreateAsDefault.mockImplementation(async (row: any) => ({ pipeline: { id: 'new', ...row }, inserted: true }));
  mockElectionRefusal.mockResolvedValue(null);
});

describe('bulk delete/update — per-row visibility (real ladder)', () => {
  const rows = {
    privateOther: { id: ID1, visibility: 'private', createdBy: 'someone-else' },
    privateMine: { id: ID2, visibility: 'private', createdBy: 'test-user' },
    publicRow: { id: ID3, visibility: 'public', createdBy: 'someone-else' },
    orgRow: { id: ID3, visibility: 'org', createdBy: 'someone-else' },
  };

  it('refuses the WHOLE delete when one row is another author\'s private draft, naming it', async () => {
    mockFindByIds.mockResolvedValue([rows.privateOther, rows.privateMine]);
    const r = mkRes();
    await getHandler('post', '/bulk/delete')(req({ ids: [ID1, ID2] }), r);
    expect(r.status).toHaveBeenCalledWith(403);
    expect(r.json.mock.calls[0][0]).toEqual(expect.objectContaining({ details: { ids: [ID1] } }));
    expect(mockBulkDelete).not.toHaveBeenCalled();
    expect(mockRecordAudit).not.toHaveBeenCalled();
  });

  it('refuses a public row without pipelines:publish, and admits it with publish', async () => {
    mockFindByIds.mockResolvedValue([rows.publicRow]);
    const denied = mkRes();
    await getHandler('put', '/bulk/update')(req({ ids: [ID3], data: { description: 'x' } }), denied);
    expect(denied.status).toHaveBeenCalledWith(403);
    expect(mockUpdate).not.toHaveBeenCalled();

    const allowed = mkRes();
    await getHandler('put', '/bulk/update')(req({ ids: [ID3], data: { description: 'x' } }, publisher), allowed);
    expect(allowed.status).toHaveBeenCalledWith(200);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('lets a plain member delete org rows and their own drafts, auditing each row under one batchId', async () => {
    mockFindByIds.mockResolvedValue([rows.privateMine, rows.orgRow]);
    const r = mkRes();
    await getHandler('post', '/bulk/delete')(req({ ids: [ID2, ID3, ID2] }), r);
    expect(r.status).toHaveBeenCalledWith(200);
    // The repeated id is one pipeline: deleted and audited once.
    expect(mockBulkDelete).toHaveBeenCalledWith([ID2, ID3], 'test-org', 'test-user', { isSystemAdmin: false, canPublish: false });
    expect(mockRecordAudit.mock.calls.map((c: any[]) => c[0].targetId)).toEqual([ID2, ID3]);
    expect(new Set(mockRecordAudit.mock.calls.map((c: any[]) => c[0].details.batchId)).size).toBe(1);
  });

  it('a superadmin skips the per-row lookup', async () => {
    await getHandler('post', '/bulk/delete')(req({ ids: [ID1] }, { sub: 'test-user', isSuperAdmin: true }), mkRes());
    expect(mockFindByIds).not.toHaveBeenCalled();
    expect(mockBulkDelete).toHaveBeenCalledWith([ID1], 'test-org', 'test-user', { isSystemAdmin: true, canPublish: true });
  });
});

describe('bulk create — quota', () => {
  const item = (n: number) => ({ project: `p${n}`, organization: 'o', props: { synth: { source: TEST_SOURCE } } });
  // The per-item body: `data` on a 201/207, the error envelope's `details` on
  // the all-failed 422.
  const payload = (r: any) => r.json.mock.calls[0][0].data ?? r.json.mock.calls[0][0].details;

  it('answers 201 when every item was saved', async () => {
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1), item(2)] }), r);
    expect(r.status).toHaveBeenCalledWith(201);
    expect(payload(r)).toEqual(expect.objectContaining({ created: 2, failed: 0 }));
  });

  it('answers 207 when some items failed, with the per-item outcomes', async () => {
    mockReserveQuota
      .mockResolvedValueOnce({ exceeded: false, quota: { used: 9, limit: 10 } })
      .mockResolvedValueOnce({ exceeded: true, quota: { used: 10, limit: 10 } });
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1), item(2)] }), r);
    expect(r.status).toHaveBeenCalledWith(207);
    expect(r.json.mock.calls[0][0].success).toBe(true);
    expect(payload(r)).toEqual(expect.objectContaining({ created: 1, failed: 1 }));
  });

  it('answers 422 when NOTHING was saved, keeping the per-item outcomes', async () => {
    mockReserveQuota.mockResolvedValue({ exceeded: true, quota: { used: 10, limit: 10 } });
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1), item(2)] }), r);
    expect(r.status).toHaveBeenCalledWith(422);
    expect(r.json.mock.calls[0][0]).toEqual(expect.objectContaining({
      success: false,
      message: 'No pipeline was saved: all 2 items failed',
    }));
    expect(payload(r)).toEqual(expect.objectContaining({
      created: 0,
      updated: 0,
      failed: 2,
      errors: [{ index: 0, error: 'Quota exceeded: 10/10' }, { index: 1, error: 'Quota exceeded: 10/10' }],
    }));
  });

  it('reports a real limit as "Quota exceeded: used/limit" and creates nothing for that item', async () => {
    mockReserveQuota
      .mockResolvedValueOnce({ exceeded: false, quota: { used: 9, limit: 10 } })
      .mockResolvedValueOnce({ exceeded: true, quota: { used: 10, limit: 10 } });
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1), item(2)] }), r);
    expect(payload(r)).toEqual(expect.objectContaining({
      created: 1, failed: 1, errors: [{ index: 1, error: 'Quota exceeded: 10/10' }],
    }));
    expect(mockCreateAsDefault).toHaveBeenCalledTimes(1);
  });

  it('reports an unconfirmable reserve as retryable, not as a limit', async () => {
    mockReserveQuota.mockResolvedValue({ exceeded: true, unavailable: true, quota: { used: 0, limit: 0 } });
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1)] }), r);
    expect(payload(r).errors).toEqual([{ index: 0, error: expect.stringMatching(/^Quota service unavailable/) }]);
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('refunds the slot of an upsert that UPDATED an existing default (not a net-new pipeline)', async () => {
    mockCreateAsDefault.mockResolvedValue({ pipeline: { id: 'existing' }, inserted: false });
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1)] }, member, { upsert: 'true' }), r);
    expect(payload(r)).toEqual(expect.objectContaining({ created: 0, updated: 1 }));
    expect(mockDecrementQuota).toHaveBeenCalledTimes(1);
    expect(mockDecrementQuota.mock.calls[0]).toEqual(expect.arrayContaining(['test-org', 'pipelines']));
  });

  it('keeps the slot of a net-new pipeline', async () => {
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1)] }), mkRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });

  it('refunds the slot of a compliance-BLOCKED item and reports the violations', async () => {
    mockValidatePipeline.mockResolvedValue({ blocked: true, violations: [{ message: 'needs a reviewer', ruleId: 'r1' }] });
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1)] }), r);
    expect(payload(r).errors).toEqual([{ index: 0, error: 'Compliance blocked: needs a reviewer' }]);
    expect(mockDecrementQuota).toHaveBeenCalledTimes(1);
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });

  it('refunds the slot when compliance is unavailable (fail-closed, nothing written)', async () => {
    mockValidatePipeline.mockRejectedValue(new Error('compliance down'));
    const r = mkRes();
    await getHandler('post', '/bulk/create')(req({ pipelines: [item(1)] }), r);
    expect(payload(r).failed).toBe(1);
    expect(mockDecrementQuota).toHaveBeenCalledTimes(1);
    expect(mockCreateAsDefault).not.toHaveBeenCalled();
  });
});

describe('bulk create — the plugin security fixes election', () => {
  it('fails an item electing apply the org forbids, before its quota slot, and saves the rest', async () => {
    mockElectionRefusal.mockImplementation(async (election: string) => (election === 'apply' ? 'Your organization does not allow pipelines to choose Apply' : null));
    const r = mkRes();
    const pipelines = [
      { project: 'p1', organization: 'o', props: { synth: { source: TEST_SOURCE } }, remediationUpgrades: 'apply' },
      { project: 'p2', organization: 'o', props: { synth: { source: TEST_SOURCE } }, remediationUpgrades: 'off' },
    ];
    await getHandler('post', '/bulk/create')(req({ pipelines }), r);
    expect(r.status).toHaveBeenCalledWith(207);
    const data = r.json.mock.calls[0][0].data;
    expect(data).toEqual(expect.objectContaining({ created: 1, failed: 1 }));
    expect(data.errors).toEqual([{ index: 0, error: expect.stringMatching(/does not allow pipelines to choose Apply/) }]);
    expect(mockReserveQuota).toHaveBeenCalledTimes(1);
    expect(mockCreateAsDefault).toHaveBeenCalledTimes(1);
    expect(mockCreateAsDefault.mock.calls[0]![0]).toMatchObject({ project: 'p2', remediationUpgrades: 'off' });
  });
});
