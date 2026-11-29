// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for PUT /compliance/exemptions/:id/review.
 *
 * The reviewer cannot be the same user that requested the exemption — that
 * would defeat the approval workflow. Rejecting your own request is allowed
 * (a user backing out of their own ask); only `status === 'approved'` by the
 * requester is blocked. System admins reviewing other-org exemptions are
 * unaffected (the route's outer where-clause already scopes by orgId).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { type AnyFn, drizzleMock, stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const selectChainStub = {
  fromRows: [] as Array<{ createdBy: string; expiresAt?: Date | null }>,
  updateRows: [] as Array<{ id: string; status: string }>,
};

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (p: any, k: string) => p[k],
  parsePaginationParams: () => ({ limit: 25, offset: 0 }),
  validateBody: (req: any, schema: any) => {
    try {
      return { ok: true, value: schema.parse(req.body) };
    } catch (err: any) {
      return { ok: false, error: err.message ?? 'invalid' };
    }
  },
  sendBadRequest: jest.fn((res: any, msg: string, code?: string) =>
    res.status(400).json({ message: msg, code })),
  sendSuccess: jest.fn((res: any, status: number, data: any) =>
    res.status(status).json({ success: true, statusCode: status, data })),
  sendPaginatedNested: jest.fn<AnyFn>(),
  sendError: jest.fn((res: any, status: number, msg: string, code?: string) =>
    res.status(status).json({ message: msg, code })),
  sendEntityNotFound: jest.fn((res: any) => res.status(404).json({ message: 'not found' })),
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: () => undefined,
  withRoute: (h: Function) => async (req: any, res: any) => {
    await h({ req, res, ctx: { log: jest.fn<AnyFn>() }, orgId: req.__orgId, userId: req.__userId });
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => {
  const insertChain = { values: () => insertChain, returning: () => Promise.resolve([]) };
  const tx = {
    select: () => ({ from: () => ({ where: () => Promise.resolve(selectChainStub.fromRows) }) }),
    insert: () => insertChain,
    update: () => ({
      set: () => ({
        where: () => ({ returning: () => Promise.resolve(selectChainStub.updateRows) }),
      }),
    }),
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  };
  return stubModule('@pipeline-builder/pipeline-data', {
    schema: {
      complianceExemption: {
        id: 'col_id', orgId: 'col_org', status: 'col_status', createdBy: 'col_createdBy',
      },
    },
    db: tx,
    withTenantTx: (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    runWithTenantContext: (_ctx: unknown, fn: () => unknown) => fn(),
    buildComplianceExemptionConditions: () => [],
    drizzleCount: (r: unknown) => r,
  });
});

jest.unstable_mockModule('drizzle-orm', () => drizzleMock({
  and: (...a: unknown[]) => ({ __op: 'and', a }),
  or: (...a: unknown[]) => ({ __op: 'or', a }),
  eq: (c: unknown, v: unknown) => ({ __op: 'eq', c, v }),
  gt: (c: unknown, v: unknown) => ({ __op: 'gt', c, v }),
  inArray: (c: unknown, v: unknown) => ({ __op: 'inArray', c, v }),
  isNull: (c: unknown) => ({ __op: 'isNull', c }),
  desc: (c: unknown) => ({ __op: 'desc', c }),
  sql: jest.fn<AnyFn>(),
}));

// The create routes' rule check; not exercised here.
jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: { findManyByIds: async () => [] },
}));

const { createExemptionRoutes } = await import('../src/routes/exemptions.js');

function getReviewHandler() {
  const router = createExemptionRoutes();
  const layer = (router.stack as any[]).find(
    (l) => l.route?.path === '/:id/review' && l.route?.methods?.put,
  );
  if (!layer) throw new Error('PUT /:id/review not registered');
  // The route may carry guard middleware (e.g. requirePermission) before the
  // business handler; the handler under test is always the LAST in the stack.
  const stack = layer.route.stack as any[];
  return stack[stack.length - 1].handle;
}

const EXEMPTION_ID = '22222222-2222-4222-8222-222222222222';

function makeRes() {
  const json = jest.fn<AnyFn>();
  const status = jest.fn<AnyFn>().mockReturnValue({ json });
  return { res: { status, json } as any, json, status };
}

describe('PUT /exemptions/:id/review — self-approval guard', () => {
  beforeEach(() => {
    selectChainStub.fromRows = [];
    selectChainStub.updateRows = [];
    jest.clearAllMocks();
  });

  it('400s a malformed id before any query runs, instead of a uuid-cast 500', async () => {
    const handler = getReviewHandler();
    const { res, status, json } = makeRes();

    await handler({
      __orgId: 'org-1',
      __userId: 'user-Y',
      params: { id: 'exemp-1' },
      body: { status: 'approved' },
    } as any, res);

    expect(status).toHaveBeenCalledWith(400);
    expect(json.mock.calls[0][0].code).toBe('VALIDATION_ERROR');
  });

  it('rejects approval when the reviewer is the requester', async () => {
    selectChainStub.fromRows = [{ createdBy: 'user-X' }];
    const handler = getReviewHandler();
    const { res, status, json } = makeRes();

    await handler({
      __orgId: 'org-1',
      __userId: 'user-X', // same as createdBy
      params: { id: EXEMPTION_ID },
      body: { status: 'approved' },
    } as any, res);

    expect(status).toHaveBeenCalledWith(400);
    const payload = json.mock.calls[0][0];
    expect(payload.message).toMatch(/Cannot approve an exemption you requested/);
    expect(payload.code).toBe('INSUFFICIENT_PERMISSIONS');
  });

  it('allows the requester to REJECT their own pending request', async () => {
    // Self-rejection is a valid "I withdraw" flow — only approval is blocked.
    selectChainStub.fromRows = [{ createdBy: 'user-X' }];
    selectChainStub.updateRows = [{ id: EXEMPTION_ID, status: 'rejected' }];
    const handler = getReviewHandler();
    const { res, json } = makeRes();

    await handler({
      __orgId: 'org-1',
      __userId: 'user-X',
      params: { id: EXEMPTION_ID },
      body: { status: 'rejected' },
    } as any, res);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      success: true, statusCode: 200,
    }));
  });

  it('allows a different reviewer to approve', async () => {
    selectChainStub.fromRows = [{ createdBy: 'user-REQUESTER' }];
    selectChainStub.updateRows = [{ id: EXEMPTION_ID, status: 'approved' }];
    const handler = getReviewHandler();
    const { res, json } = makeRes();

    await handler({
      __orgId: 'org-1',
      __userId: 'user-REVIEWER',
      params: { id: EXEMPTION_ID },
      body: { status: 'approved' },
    } as any, res);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      success: true, statusCode: 200,
    }));
  });

  // A request whose expiry passed before review: approving it would record a
  // waiver that waives nothing, so it is refused with a clear 409.
  it('409s approving a request whose expiry already passed', async () => {
    selectChainStub.fromRows = [{ createdBy: 'user-REQUESTER', expiresAt: new Date(Date.now() - 60_000) }];
    selectChainStub.updateRows = [{ id: EXEMPTION_ID, status: 'approved' }];
    const handler = getReviewHandler();
    const { res, status, json } = makeRes();

    await handler({
      __orgId: 'org-1',
      __userId: 'user-REVIEWER',
      params: { id: EXEMPTION_ID },
      body: { status: 'approved' },
    } as any, res);

    expect(status).toHaveBeenCalledWith(409);
    expect(json.mock.calls[0][0].message).toMatch(/expiry has already passed/);
  });

  it('returns 404 when no pending exemption exists for the caller orgId', async () => {
    selectChainStub.fromRows = []; // pre-check finds nothing
    const handler = getReviewHandler();
    const { res } = makeRes();

    await handler({
      __orgId: 'org-1',
      __userId: 'user-Y',
      params: { id: '99999999-9999-4999-8999-999999999999' },
      body: { status: 'approved' },
    } as any, res);

    // sendEntityNotFound returns 404
    const calls = (res.status as jest.Mock<AnyFn>).mock.calls;
    expect(calls.some((c) => c[0] === 404)).toBe(true);
  });
});
