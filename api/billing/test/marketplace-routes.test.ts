// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the AWS Marketplace registration flow:
 *  - POST /billing/marketplace/resolve — banks a short-lived pending registration
 *    (does NOT create a subscription; there's no org to bind to yet).
 *  - POST /billing/marketplace/claim — binds a pending registration to the
 *    caller's authenticated org, creating the subscription.
 *
 * Security/policy regression lock-in: nothing here may persist or return the
 * customer's AWS **account id** (repo policy). The subscription is keyed on the
 * caller's real orgId; the license ARN lives only in metadata.
 *
 * Extracts the route handler from the router and drives it directly with mock
 * req/res — no HTTP server.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule, handlerGetter } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockSendSuccess = jest.fn((res: any, status: number, data: unknown) => {
  res.status(status).json({ success: true, statusCode: status, data });
});
const mockSendError = jest.fn((res: any, status: number, msg: string, ..._rest: unknown[]) => {
  res.status(status).json({ success: false, statusCode: status, message: msg });
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendSuccess: mockSendSuccess,
  sendError: mockSendError,
  requireAuth: () => (_req: any, _res: any, next: () => void) => next(),
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: jest.fn<AnyFn>(),
  withRoute: (handler: Function) => async (req: any, res: any) =>
    handler({ req, res, ctx: { log: jest.fn<AnyFn>() }, orgId: req.orgId, userId: req.userId }),
}));

jest.unstable_mockModule('../src/config.js', () => ({
  config: { marketplace: { eventsTopicArn: '', productCode: 'prod-1' } },
}));

const mockCalculatePeriodEnd = jest.fn((..._args: unknown[]) => new Date('2026-08-01T00:00:00.000Z'));
const mockCreateBillingEvent = jest.fn(async (..._args: unknown[]) => undefined);
const mockSyncEntitlements = jest.fn(async (..._args: unknown[]) => undefined);
jest.unstable_mockModule('../src/helpers/billing-helpers.js', () => ({
  recordReactivatePlanMissing: async () => undefined,
  calculatePeriodEnd: (...a: unknown[]) => mockCalculatePeriodEnd(...a),
  createBillingEvent: (...a: unknown[]) => mockCreateBillingEvent(...a),
}));
jest.unstable_mockModule('../src/helpers/entitlement-sync.js', () => ({
  syncEntitlements: (...a: unknown[]) => mockSyncEntitlements(...a),
}));

jest.unstable_mockModule('../src/helpers/addon-prune.js', () => ({
  applyTierIncludedAddonPrune: () => [],
  applyPlanTierChange: () => async () => undefined,
  finalizePrunedAddons: async () => undefined,
}));

jest.unstable_mockModule('../src/helpers/marketplace-helpers.js', () => ({
  verifySNSSignature: jest.fn<AnyFn>(),
  confirmSNSSubscription: jest.fn<AnyFn>(),
}));

const mockPlanFindOne = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/models/plan.js', () => ({
  Plan: { findOne: (...a: unknown[]) => mockPlanFindOne(...a) },
}));

const mockSubscriptionFindOne = jest.fn<AnyFn>();
const mockSubscriptionCreate = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: {
    findOne: (...a: unknown[]) => mockSubscriptionFindOne(...a),
    create: (...a: unknown[]) => mockSubscriptionCreate(...a),
  },
}));

const mockPendingCreate = jest.fn<AnyFn>();
const mockPendingFindOne = jest.fn<AnyFn>();
const mockPendingFindOneAndDelete = jest.fn<AnyFn>();
const mockPendingDeleteMany = jest.fn(async (..._args: unknown[]) => ({ deletedCount: 0 }));
jest.unstable_mockModule('../src/models/marketplace-pending-registration.js', () => ({
  MarketplacePendingRegistration: {
    create: (...a: unknown[]) => mockPendingCreate(...a),
    // resolve supersedes prior unclaimed rows; claim reads, then atomically consumes.
    deleteMany: (...a: unknown[]) => mockPendingDeleteMany(...a),
    findOne: (...a: unknown[]) => mockPendingFindOne(...a),
    findOneAndDelete: (...a: unknown[]) => mockPendingFindOneAndDelete(...a),
  },
  PENDING_REGISTRATION_TTL_MS: 1_800_000,
}));

jest.unstable_mockModule('../src/models/webhook-dedupe.js', () => ({
  claimWebhookEvent: jest.fn<AnyFn>(),
  markWebhookEventDone: jest.fn<AnyFn>(),
  releaseWebhookEvent: jest.fn<AnyFn>(),
  webhookEventStatus: jest.fn<AnyFn>(),
}));

// The provider must be a real AWSMarketplaceProvider *instance* for the route's
// `instanceof` guard, with the two methods the resolve flow calls stubbed.
const mockResolveRegistrationToken = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockGetEntitlements = jest.fn<(...a: unknown[]) => Promise<unknown>>();
class FakeAWSMarketplaceProvider {
  resolveRegistrationToken(...a: unknown[]) { return mockResolveRegistrationToken(...a); }
  getEntitlements(...a: unknown[]) { return mockGetEntitlements(...a); }
}
jest.unstable_mockModule('../src/providers/aws-marketplace-provider.js', () => ({
  AWSMarketplaceProvider: FakeAWSMarketplaceProvider,
}));

const mockGetPaymentProvider = jest.fn<() => unknown>();
jest.unstable_mockModule('../src/providers/provider-factory.js', () => ({
  getPaymentProvider: () => mockGetPaymentProvider(),
}));

const { createMarketplaceRoutes } = await import('../src/routes/marketplace.js');

const LICENSE = 'arn:aws:license-manager::111122223333:license:l-c650855e87734887b28b61decef25bef';
const AWS_ACCOUNT_ID = '111122223333'; // must NEVER appear anywhere we persist/return

const router = createMarketplaceRoutes();

const getHandler = handlerGetter(router);

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn<AnyFn>().mockReturnValue(res);
  res.json = jest.fn<AnyFn>().mockReturnValue(res);
  return res;
}

/** Deep scan for the string 'awsAccountId' as an object key. */
function hasAwsAccountIdKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasAwsAccountIdKey);
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'awsAccountId') return true;
      if (hasAwsAccountIdKey(v)) return true;
    }
  }
  return false;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetPaymentProvider.mockReturnValue(new FakeAWSMarketplaceProvider());
  // Resolve returns ONLY the opaque identifier + product code (no account id).
  mockResolveRegistrationToken.mockResolvedValue({ licenseArn: LICENSE, productCode: 'prod-1' });
  mockGetEntitlements.mockResolvedValue([{ isEntitled: true, planId: 'team', dimension: 'team-dim' }]);
  mockPlanFindOne.mockResolvedValue({ _id: 'team', tier: 'team', name: 'Team', isActive: true });
  mockSubscriptionFindOne.mockResolvedValue(null); // no existing active subscription
  mockPendingCreate.mockImplementation(async (doc: any) => doc);
  mockSubscriptionCreate.mockImplementation(async (doc: any) => ({
    ...doc,
    _id: { toString: () => 'sub-created-1' },
    addons: [],
  }));
});

/** A Subscription.findOne that answers with `row` only when the query's status filter admits it. */
function licenseRowMatchingStatus(row: { status: string } & Record<string, unknown>) {
  return async (query: any) => {
    if (!query?.['metadata.awsLicenseArn']) return null;
    const st = query.status;
    const admits = typeof st === 'string' ? st === row.status : Array.isArray(st?.$in) ? st.$in.includes(row.status) : true;
    return admits ? row : null;
  };
}

describe('POST /marketplace/resolve', () => {
  const handler = getHandler('post', '/marketplace/resolve');

  it('banks a pending registration keyed on the license ARN — no subscription, no AWS account id', async () => {
    const req: any = { body: { 'x-amzn-marketplace-token': 'tok', 'awsAccountId': AWS_ACCOUNT_ID }, query: {} };
    const res = mockRes();
    await handler(req, res);

    // resolve must NOT create a subscription (there's no org to bind to yet).
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
    expect(mockPendingCreate).toHaveBeenCalledTimes(1);

    const pending = mockPendingCreate.mock.calls[0][0] as any;
    expect(pending.awsLicenseArn).toBe(LICENSE);
    expect(pending.planId).toBe('team');
    expect(hasAwsAccountIdKey(pending)).toBe(false);
  });

  it('returns a registrationRef + planName and leaks neither the AWS account id nor the license ARN', async () => {
    const req: any = { body: { 'x-amzn-marketplace-token': 'tok' }, query: {} };
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalled();
    const [, status, data] = mockSendSuccess.mock.calls[0];
    expect(status).toBe(201);
    const pending = mockPendingCreate.mock.calls[0][0] as any;
    expect((data as any).alreadyRegistered).toBe(false);
    expect((data as any).registrationRef).toBe(pending._id);
    expect((data as any).planName).toBe('Team');
    // The opaque handle is the ONLY thing the browser gets — no AWS identity.
    expect((data as any).licenseArn).toBeUndefined();
    expect(hasAwsAccountIdKey(data)).toBe(false);
  });

  it('short-circuits to alreadyRegistered when the customer is already bound', async () => {
    mockSubscriptionFindOne.mockResolvedValueOnce({
      _id: { toString: () => 'sub-x' }, orgId: 'org-existing', planId: 'team', status: 'active',
    });
    const req: any = { body: { 'x-amzn-marketplace-token': 'tok' }, query: {} };
    const res = mockRes();
    await handler(req, res);

    const [, status, data] = mockSendSuccess.mock.calls[0];
    expect(status).toBe(200);
    expect((data as any).alreadyRegistered).toBe(true);
    expect(mockPendingCreate).not.toHaveBeenCalled();
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
  });

  it.each(['trialing', 'past_due'])('treats a %s license row as already bound, like an active one', async (status) => {
    mockSubscriptionFindOne.mockImplementationOnce(licenseRowMatchingStatus({
      _id: { toString: () => 'sub-x' }, orgId: 'org-existing', planId: 'team', status,
    }));
    const req: any = { body: { 'x-amzn-marketplace-token': 'tok' }, query: {} };
    await handler(req, mockRes());

    const [, , data] = mockSendSuccess.mock.calls[0];
    expect((data as any).alreadyRegistered).toBe(true);
    expect(mockPendingCreate).not.toHaveBeenCalled();
  });

  it('rejects a body-supplied orgId (no pre-binding on the unauthenticated route)', async () => {
    const req: any = { body: { 'x-amzn-marketplace-token': 'tok', 'orgId': 'attacker-org' }, query: {} };
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 400, expect.stringContaining('orgId'), expect.anything());
    expect(mockPendingCreate).not.toHaveBeenCalled();
    // Refused before the (single-use) token is spent at AWS.
    expect(mockResolveRegistrationToken).not.toHaveBeenCalled();
  });

  // ResolveCustomer is scoped by AWS to the caller's own products, so this only
  // bites a seller account listing several — but there the token resolves, finds no
  // entitlement under the CONFIGURED product code, and the customer would silently
  // land on the free tier bound to a foreign customer identifier.
  it('rejects a token issued for a different product', async () => {
    mockResolveRegistrationToken.mockResolvedValue({ licenseArn: LICENSE, productCode: 'some-other-product' });
    const req: any = { body: { 'x-amzn-marketplace-token': 'tok' }, query: {} };
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 400, expect.stringContaining('not for this product'), expect.anything());
    expect(mockPendingCreate).not.toHaveBeenCalled();
  });

  it('derives interval=annual from a long-term entitlement into the pending record', async () => {
    mockGetEntitlements.mockResolvedValue([
      { isEntitled: true, planId: 'team', dimension: 'team-dim', expirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) },
    ]);
    await handler({ body: { 'x-amzn-marketplace-token': 'tok' }, query: {} }, mockRes());
    expect((mockPendingCreate.mock.calls[0][0] as any).interval).toBe('annual');
  });

  it('defaults interval=monthly when the entitlement carries no term', async () => {
    await handler({ body: { 'x-amzn-marketplace-token': 'tok' }, query: {} }, mockRes());
    expect((mockPendingCreate.mock.calls[0][0] as any).interval).toBe('monthly');
  });
});

describe('POST /marketplace/claim', () => {
  const handler = getHandler('post', '/marketplace/claim');
  const PENDING = {
    _id: 'ref-1',
    awsLicenseArn: LICENSE,
    awsProductCode: 'prod-1',
    planId: 'team',
    dimension: 'team-dim',
    interval: 'monthly',
    expiresAt: new Date('2099-01-01T00:00:00.000Z'),
  };

  /** The registration is live: the read finds it and the consume wins it. */
  function livePending(): void {
    mockPendingFindOne.mockResolvedValue(PENDING);
    mockPendingFindOneAndDelete.mockResolvedValue(PENDING);
  }

  /** A refused claim must never touch the registration: the buyer retries it. */
  function expectRegistrationUntouched(): void {
    expect(mockPendingFindOneAndDelete).not.toHaveBeenCalled();
    expect(mockPendingCreate).not.toHaveBeenCalled();
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
  }

  it('binds the pending registration to the CALLER\'s org and consumes it', async () => {
    livePending();
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    const res = mockRes();
    await handler(req, res);

    expect(mockSubscriptionCreate).toHaveBeenCalledTimes(1);
    const created = mockSubscriptionCreate.mock.calls[0][0] as any;
    expect(created.orgId).toBe('org-real'); // the real org, NOT the customer id
    expect(created.metadata.awsLicenseArn).toBe(LICENSE);
    expect(hasAwsAccountIdKey(created)).toBe(false);

    // Tier synced against the real org with EMPTY auth (→ service-token fallback),
    // never the caller's user id passed as an Authorization header; the ref is
    // consumed atomically by the findOneAndDelete (single-use even under a race).
    expect(mockSyncEntitlements).toHaveBeenCalledWith('org-real', 'team', '', 'sub-created-1', expect.anything());
    expect(mockPendingFindOneAndDelete).toHaveBeenCalledWith({ _id: 'ref-1', expiresAt: { $gt: expect.any(Date) } });
    expect(mockPendingCreate).not.toHaveBeenCalled();

    const [, status] = mockSendSuccess.mock.calls[0];
    expect(status).toBe(201);
  });

  it('410s when the registration is missing or expired', async () => {
    mockPendingFindOne.mockResolvedValue(null);
    const req: any = { body: { registrationRef: 'gone' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 410, expect.any(String), expect.anything());
    // An expired row the TTL reaper hasn't swept yet is still refused.
    expect(mockPendingFindOne).toHaveBeenCalledWith({ _id: 'gone', expiresAt: { $gt: expect.any(Date) } });
    expectRegistrationUntouched();
  });

  it('410s without binding when a concurrent claim consumed the ref after the checks', async () => {
    mockPendingFindOne.mockResolvedValue(PENDING);
    mockPendingFindOneAndDelete.mockResolvedValue(null); // the other racer won
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 410, expect.any(String), expect.anything());
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
    expect(mockSyncEntitlements).not.toHaveBeenCalled();
  });

  it('409s when the AWS customer is already bound to another org — and leaves the ref claimable', async () => {
    livePending();
    mockSubscriptionFindOne.mockResolvedValueOnce({ _id: { toString: () => 'x' }, orgId: 'other', status: 'active' });
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 409, expect.stringContaining('already linked'), expect.anything());
    expectRegistrationUntouched();
  });

  it.each(['trialing', 'past_due'])('409s when the AWS customer is bound through a %s row, like an active one', async (status) => {
    livePending();
    mockSubscriptionFindOne.mockImplementationOnce(licenseRowMatchingStatus({ _id: { toString: () => 'x' }, orgId: 'other', status }));
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 409, expect.stringContaining('already linked'), expect.anything());
    expectRegistrationUntouched();
  });

  it('409s when the caller org already has a manageable subscription — and leaves the ref claimable', async () => {
    livePending();
    mockSubscriptionFindOne
      .mockResolvedValueOnce(null) // not bound elsewhere
      .mockResolvedValueOnce({ _id: { toString: () => 'y' }, orgId: 'org-real', status: 'active' }); // org already active
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 409, expect.stringContaining('already has an active'), expect.anything());
    // The per-org check covers the whole manageable set, matching the unique index.
    expect(mockSubscriptionFindOne).toHaveBeenLastCalledWith({ orgId: 'org-real', status: { $in: ['active', 'trialing', 'past_due'] } });
    expectRegistrationUntouched();
  });

  it('500s on an unmappable plan — and leaves the ref claimable', async () => {
    livePending();
    mockPlanFindOne.mockResolvedValue(null);
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 500, expect.any(String), expect.anything());
    expectRegistrationUntouched();
  });

  it('restores the registration when a concurrent claim for the same org wins the unique index', async () => {
    livePending();
    mockSubscriptionCreate.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000, keyPattern: { orgId: 1 } }));
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());

    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 409, expect.stringContaining('already has an active'), expect.anything());
    expect(mockPendingCreate).toHaveBeenCalledTimes(1);
    expect(mockPendingCreate.mock.calls[0][0]).toEqual(expect.objectContaining({
      _id: 'ref-1', awsLicenseArn: LICENSE, planId: 'team', interval: 'monthly', expiresAt: PENDING.expiresAt,
    }));
    expect(mockSyncEntitlements).not.toHaveBeenCalled();
  });

  it('restores the registration and names the license when another org bound it concurrently', async () => {
    livePending();
    mockSubscriptionCreate.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000, keyPattern: { 'metadata.awsLicenseArn': 1 } }));
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());

    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 409, expect.stringContaining('already linked'), expect.anything());
    expect(mockPendingCreate).toHaveBeenCalledTimes(1);
  });

  it('restores the registration and rethrows on a non-duplicate create failure', async () => {
    livePending();
    mockSubscriptionCreate.mockRejectedValue(new Error('mongo down'));
    const req: any = { body: { registrationRef: 'ref-1' }, orgId: 'org-real', userId: 'user-1' };
    await expect(handler(req, mockRes())).rejects.toThrow('mongo down');
    expect(mockPendingCreate).toHaveBeenCalledTimes(1);
  });

  it('400s when registrationRef is missing', async () => {
    const req: any = { body: {}, orgId: 'org-real', userId: 'user-1' };
    await handler(req, mockRes());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 400, expect.any(String), expect.anything());
  });
});
