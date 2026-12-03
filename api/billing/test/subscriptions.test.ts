// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/subscriptions.
 *
 * Tests the subscription CRUD routes by extracting handlers from
 * the router. Mocks Mongoose models, payment provider, and helpers.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule, handlerGetter } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// Mocks — must be defined before imports

const mockSendSuccess = jest.fn<AnyFn>();
const mockSendError = jest.fn<AnyFn>();
const mockSendBadRequest = jest.fn<AnyFn>();
const mockValidateBody = jest.fn<AnyFn>();
const mockIsSystemAdmin = jest.fn<AnyFn>();
const mockRequireAuth = jest.fn((_opts?: any) => (_req: any, _res: any, next: () => void) => next());

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockAuditRecord,
  sendSuccess: mockSendSuccess,
  sendError: mockSendError,
  sendBadRequest: mockSendBadRequest,
  requireAuth: mockRequireAuth,
  requirePermission: () => (_req: any, _res: any, next: () => void) => next(),
  isSystemAdmin: mockIsSystemAdmin,
  requireSystemAdmin: (_req: any, _res: any, next: () => void) => next(),
  getParam: jest.fn((params: Record<string, string>, key: string) => params[key]),
  getServiceAuthHeader: jest.fn(() => 'Bearer service-token'),
  validateBody: mockValidateBody,
  createCacheService: () => ({ get: jest.fn<AnyFn>(), set: jest.fn<AnyFn>(), del: jest.fn<AnyFn>(), invalidate: jest.fn<AnyFn>() }),
}));

const mockIncCounter = jest.fn<AnyFn>();
/** The idempotency middleware, tagged with the options it was built with. */
const mockIdempotencyMiddleware = jest.fn((opts?: unknown) => Object.assign((_req: unknown, _res: unknown, next: () => void) => next(), { idempotencyOptions: opts }));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: (...a: unknown[]) => mockIncCounter(...a),
  idempotencyMiddleware: (opts?: unknown) => mockIdempotencyMiddleware(opts),
  withRoute: (handler: Function) => async (req: any, res: any) => {
    const orgId = req.user?.organizationId || '';
    const userId = req.user?.sub || '';
    const ctx = { log: jest.fn<AnyFn>(), identity: { orgId, userId }, requestId: 'req-1' };
    if (!orgId) {
      return mockSendError(res, 400, 'Organization ID is required', 'MISSING_REQUIRED_FIELD');
    }
    try {
      await handler({ req, res, ctx, orgId, userId });
    } catch {
      // withRoute catches unhandled errors and returns 500
      mockSendError(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  },
}));

const mockSubscriptionFindOne = jest.fn<(...args: unknown[]) => any>();
const mockSubscriptionCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSubscriptionDeleteOne = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({ deletedCount: 1 });
const mockSubscriptionFind = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue([]);
const mockSubscriptionDeleteMany = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({ deletedCount: 0 });
// The guarded cancelAtPeriodEnd flip (cancel / reactivate). Default: the claim wins.
const mockSubscriptionUpdateOne = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: {
    findOne: mockSubscriptionFindOne,
    create: mockSubscriptionCreate,
    deleteOne: mockSubscriptionDeleteOne,
    find: mockSubscriptionFind,
    deleteMany: mockSubscriptionDeleteMany,
    updateOne: mockSubscriptionUpdateOne,
  },
}));

// Central-trail audit client — the route emits billing.subscription.* here
// ALONGSIDE the local billing_events write. Spied via the api-core mock's `recordAudit`.
const mockAuditRecord = jest.fn<AnyFn>();

const mockPlanFindOne = jest.fn<(...args: unknown[]) => any>();
const mockPlanFindById = jest.fn<(...args: unknown[]) => any>();

jest.unstable_mockModule('../src/models/plan.js', () => ({
  Plan: {
    findOne: mockPlanFindOne,
    findById: mockPlanFindById,
  },
}));

const mockCreateCustomer = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreateSubscription = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreateCheckoutSession = jest.fn<(...args: unknown[]) => Promise<string>>();
const mockUpdateSubscription = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCancelSubscription = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockReactivateSubscription = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCancelSubscriptionNow = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule('../src/providers/provider-factory.js', () => ({
  getPaymentProvider: () => ({
    createCustomer: mockCreateCustomer,
    createSubscription: mockCreateSubscription,
    createCheckoutSession: mockCreateCheckoutSession,
    updateSubscription: mockUpdateSubscription,
    cancelSubscription: mockCancelSubscription,
    reactivateSubscription: mockReactivateSubscription,
    cancelSubscriptionNow: mockCancelSubscriptionNow,
  }),
}));

const mockBuildSubscriptionResponse = jest.fn((sub: any, planName?: string) => ({
  id: sub._id?.toString() || sub.id,
  planId: sub.planId,
  ...(planName !== undefined && { planName }),
  status: sub.status,
}));
const mockCalculatePeriodEnd = jest.fn((..._args: unknown[]) => new Date('2026-04-01'));
const mockCreateBillingEvent = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
const mockSyncTierToQuotaService = jest.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
// Double-billing prune: default to a no-op passthrough (keeps existing plan-change
// tests unaffected). applyTierIncludedAddonPrune mutates subscription.addons in
// place and returns the pruned list; the dedicated prune test overrides it.
const mockApplyTierIncludedAddonPrune = jest.fn(
  (_sub: { addons?: Array<{ bundleId: string; quantity: number }> }) => [] as Array<{ bundleId: string; features: string[] }>,
);
// finalizePrunedAddons runs the post-save side effects (provider line-item removal
// + audit); the route just wires it, so we assert the call shape here and unit-test
// the actual provider removal in addon-prune.test.ts.
const mockFinalizePrunedAddons = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
// applyPlanTierChange is a FAITHFUL re-implementation of the real helper (the
// deferred sync → event → finalize sequence) so the route's downstream calls
// stay observable on the existing spies. The route just wires it + invokes the
// returned thunk after save.
const mockApplyPlanTierChange = jest.fn((subscription: any, plan: { tier: string }, opts: any) => async () => {
  const auth = opts.authHeader ?? 'Bearer service-token';
  await mockSyncTierToQuotaService(subscription.orgId, plan.tier, auth, subscription._id.toString(), subscription.addons ?? []);
  if (opts.event) {
    await mockCreateBillingEvent(subscription.orgId, opts.event.type, opts.event.details, subscription._id.toString(), opts.actorId);
  } else {
    await mockCreateBillingEvent(subscription.orgId, 'plan_changed', { oldPlanId: opts.oldPlanId, newPlanId: opts.newPlanId, ...opts.eventDetails }, subscription._id.toString(), opts.actorId);
  }
  await mockFinalizePrunedAddons(opts.pruned, subscription.addons ?? [], {
    orgId: subscription.orgId,
    subscriptionId: subscription._id.toString(),
    interval: subscription.interval,
    externalId: subscription.externalId,
    actorId: opts.actorId,
    source: opts.source,
  });
});

jest.unstable_mockModule('../src/helpers/billing-helpers.js', () => ({
  // `credit-floor` prices the composition from the catalog, so the promotion
  // and discount paths both read it now.
  getBundleCatalog: () => [],

  billingServiceAuth: (_orgId: string) => 'Bearer service-token',
  calculatePeriodEnd: mockCalculatePeriodEnd,
  createBillingEvent: mockCreateBillingEvent,
  isVersionConflict: (err: unknown) => (err as { name?: string } | null)?.name === 'VersionError',
  restartPeriod: (sub: any, interval: string, now: Date = new Date()) => {
    sub.currentPeriodStart = now;
    sub.billingAnchorDay = now.getUTCDate();
    sub.currentPeriodEnd = mockCalculatePeriodEnd(now, interval, sub.billingAnchorDay);
  },
}));
jest.unstable_mockModule('../src/helpers/entitlement-sync.js', () => ({
  syncTierToQuotaService: mockSyncTierToQuotaService,
  syncEntitlements: mockSyncTierToQuotaService,
  // Over-cap gate: default to "no overages" so plan-change tests proceed.
  checkEntitlementOvercap: async () => [],
}));
jest.unstable_mockModule('../src/helpers/subscription-response.js', () => ({
  buildSubscriptionResponse: mockBuildSubscriptionResponse,
}));

// The route imports the prune/plan-change helpers from addon-prune; mock them.
jest.unstable_mockModule('../src/helpers/addon-prune.js', () => ({
  applyPlanTierChange: mockApplyPlanTierChange,
  applyTierIncludedAddonPrune: mockApplyTierIncludedAddonPrune,
  finalizePrunedAddons: mockFinalizePrunedAddons,
  syncProviderAddons: jest.fn(async () => undefined),
}));

jest.unstable_mockModule('../src/validation/schemas.js', () => ({
  SubscriptionCreateSchema: {},
  SubscriptionUpdateSchema: {},
}));

// Route now reads config.billingProvider (stamped onto the subscription's
// metadata.provider). Mock config so importing it doesn't run the real
// env-validation (which throws without MONGODB_URI).
jest.unstable_mockModule('../src/config.js', () => ({
  config: { billingProvider: 'stripe', frontendUrl: 'https://app.example' },
}));

const { createSubscriptionRoutes } = await import('../src/routes/subscriptions.js');

const router = createSubscriptionRoutes();
/** The auth handlers the routes were built with — captured before any clearAllMocks wipes mock.results. */
const builtAuthHandlers = mockRequireAuth.mock.results.map((r) => r.value);

// Helpers

/**
 * Extract the last handler from a route stack (skips middleware like
 * requireAuth and requireSystemAdmin).
 */
const getHandler = handlerGetter(router);

function mockReq(overrides: Record<string, unknown> = {}): any {
  return {
    params: {},
    query: {},
    headers: { authorization: 'Bearer tok' },
    user: { organizationId: 'org-1', sub: 'user-1' },
    ...overrides,
  };
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn<AnyFn>().mockReturnValue(res);
  res.json = jest.fn<AnyFn>().mockReturnValue(res);
  return res;
}

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => '64b000000000000000000001' },
    orgId: 'org-1',
    planId: 'pro',
    status: 'active',
    interval: 'monthly',
    currentPeriodStart: new Date('2026-03-01'),
    currentPeriodEnd: new Date('2026-04-01'),
    cancelAtPeriodEnd: false,
    externalId: 'ext-sub-1',
    externalCustomerId: 'ext-cust-1',
    createdAt: new Date('2026-03-01'),
    updatedAt: new Date('2026-03-01'),
    save: jest.fn<AnyFn>().mockResolvedValue(undefined),
    increment: jest.fn<AnyFn>(),
    ...overrides,
  };
}

// Tests

describe('GET /subscriptions', () => {
  const handler = getHandler('get', '/subscriptions');

  beforeEach(() => { jest.clearAllMocks(); });

  it('returns current org subscription', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockReturnValue({ lean: jest.fn<AnyFn>().mockResolvedValue(sub) });
    mockPlanFindById.mockReturnValue({ lean: jest.fn<AnyFn>().mockResolvedValue({ name: 'Pro' }) });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, {
      subscription: expect.objectContaining({ id: '64b000000000000000000001', planId: 'pro' }),
    });
  });

  it('returns null subscription when none exists', async () => {
    mockSubscriptionFindOne.mockReturnValue({ lean: jest.fn<AnyFn>().mockResolvedValue(null) });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, { subscription: null });
  });

  it('looks up the full non-terminal status set (active + trialing + past_due), not just active', async () => {
    mockSubscriptionFindOne.mockReturnValue({ lean: jest.fn<AnyFn>().mockResolvedValue(null) });

    await handler(mockReq(), mockRes());

    expect(mockSubscriptionFindOne).toHaveBeenCalledWith({
      orgId: 'org-1',
      status: { $in: expect.arrayContaining(['active', 'trialing', 'past_due']) },
    });
    // Terminal states must NOT be included.
    const [{ status }] = mockSubscriptionFindOne.mock.calls[0] as [{ status: { $in: string[] } }];
    expect(status.$in).not.toContain('canceled');
  });

  it('surfaces a trialing subscription (invisible before the fix)', async () => {
    const sub = makeSubscription({ status: 'trialing' });
    mockSubscriptionFindOne.mockReturnValue({ lean: jest.fn<AnyFn>().mockResolvedValue(sub) });
    mockPlanFindById.mockReturnValue({ lean: jest.fn<AnyFn>().mockResolvedValue({ name: 'Pro' }) });

    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, {
      subscription: expect.objectContaining({ id: '64b000000000000000000001', status: 'trialing' }),
    });
  });

  it('returns 400 when orgId is missing', async () => {
    const req = mockReq({ user: { sub: 'user-1' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 400, 'Organization ID is required', 'MISSING_REQUIRED_FIELD');
  });

  it('returns 500 on database error', async () => {
    mockSubscriptionFindOne.mockReturnValue({ lean: jest.fn<AnyFn>().mockRejectedValue(new Error('DB down')) });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
  });
});

describe('POST /subscriptions/checkout', () => {
  const handler = getHandler('post', '/subscriptions/checkout');

  beforeEach(() => {
    jest.clearAllMocks();
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', interval: 'monthly' } });
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true, prices: { monthly: 3900, annual: 39000 } });
    mockSubscriptionFindOne.mockResolvedValue(null);
    mockCreateCustomer.mockResolvedValue('cust-1');
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe/xyz');
  });

  it('returns a hosted Checkout URL and stamps orgId + success/cancel URLs', async () => {
    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, { url: 'https://checkout.stripe/xyz' });
    expect(mockCreateCheckoutSession).toHaveBeenCalledWith('cust-1', 'pro', 'monthly', {
      orgId: 'org-1',
      successUrl: 'https://app.example/dashboard/usage?tab=billing&checkout=success',
      cancelUrl: 'https://app.example/dashboard/usage?tab=billing&checkout=cancelled',
    });
    // No local subscription is created here — the webhook provisions it on completion.
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
  });

  it('409s when the org already has a manageable subscription', async () => {
    mockSubscriptionFindOne.mockResolvedValue(makeSubscription());
    const res = mockRes();
    await handler(mockReq(), res);
    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.any(String), expect.anything());
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('400s a free plan (use the direct create instead)', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'developer', name: 'Developer', tier: 'developer', isActive: true, prices: { monthly: 0, annual: 0 } });
    const res = mockRes();
    await handler(mockReq(), res);
    expect(mockSendError).toHaveBeenCalledWith(res, 400, expect.stringContaining('free'), expect.anything());
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });
});

describe('POST /subscriptions', () => {
  const handler = getHandler('post', '/subscriptions');

  it('honours an Idempotency-Key: the idempotency middleware runs after auth and replays for 24h', () => {
    const layer = (router as any).stack.find((l: any) => l.route?.path === '/subscriptions' && l.route.methods.post);
    const fns = layer.route.stack.map((s: any) => s.handle);
    const idx = fns.findIndex((f: any) => f.idempotencyOptions !== undefined);
    expect(idx).toBeGreaterThan(-1);
    expect(fns[idx].idempotencyOptions).toEqual({ ttlMs: 24 * 60 * 60 * 1000 });
    // Its replay cache is namespaced by the VERIFIED org: auth must have run first.
    const authIdx = fns.findIndex((f: unknown) => builtAuthHandlers.includes(f));
    expect(authIdx).toBeGreaterThan(-1);
    expect(authIdx).toBeLessThan(idx);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', interval: 'monthly' } });
    mockCreateCustomer.mockResolvedValue('ext-cust-1');
    // Providers now return the real provider status; `active` is the settled,
    // entitlement-worthy case used by the happy-path tests.
    mockCreateSubscription.mockResolvedValue({ externalId: 'ext-sub-1', externalCustomerId: 'ext-cust-1', status: 'active' });
  });

  it('creates a subscription successfully', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(null);
    const createdSub = makeSubscription();
    mockSubscriptionCreate.mockResolvedValue(createdSub);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 201, {
      subscription: expect.objectContaining({ id: '64b000000000000000000001' }),
    });
    // Service token, not the user's bearer — see subscriptions.ts comment.
    // 4th arg is subscriptionId so the quota service can audit the trigger.
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'pro', 'Bearer service-token', '64b000000000000000000001');
    // 5th arg = actorId, the acting user (req.user.sub).
    expect(mockCreateBillingEvent).toHaveBeenCalledWith('org-1', 'subscription_created', expect.any(Object), expect.any(String), 'user-1');
    // The reserved row's id rides on the provider sub, so a `.created` webhook
    // that beats the bind is recognised as mid-bind rather than unbound.
    expect(mockCreateSubscription).toHaveBeenCalledWith('ext-cust-1', 'pro', 'monthly', 'sub_64b000000000000000000001', '64b000000000000000000001');
  });

  it('grants entitlements when the provider reports a trialing subscription', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(null);
    const createdSub = makeSubscription();
    mockSubscriptionCreate.mockResolvedValue(createdSub);
    mockCreateSubscription.mockResolvedValue({ externalId: 'ext-sub-1', externalCustomerId: 'ext-cust-1', status: 'trialing' });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    // trialing is entitlement-worthy — paid caps are granted and the local
    // status reflects the provider's real state.
    expect(createdSub.status).toBe('trialing');
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'pro', 'Bearer service-token', '64b000000000000000000001');
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 201, expect.any(Object));
  });

  it('persists an incomplete subscription WITHOUT granting paid entitlements', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(null);
    const createdSub = makeSubscription();
    mockSubscriptionCreate.mockResolvedValue(createdSub);
    // No card on file → Stripe returns `incomplete`; we must NOT grant paid caps.
    mockCreateSubscription.mockResolvedValue({ externalId: 'ext-sub-1', externalCustomerId: 'ext-cust-1', status: 'incomplete' });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    // Row is persisted (saved + billing event) but the org stays unprovisioned:
    // syncEntitlements is skipped until the later updated→active webhook.
    expect(createdSub.status).toBe('incomplete');
    expect(createdSub.save).toHaveBeenCalled();
    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).toHaveBeenCalledWith('org-1', 'subscription_created', expect.any(Object), expect.any(String), 'user-1');
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 201, expect.any(Object));
  });

  it('stashes the referral code on an incomplete sub so the settle webhook can credit it', async () => {
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', interval: 'monthly', referralCode: 'org-referrer' } });
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(null);
    const createdSub = makeSubscription({ metadata: { provider: 'stripe' } });
    mockSubscriptionCreate.mockResolvedValue(createdSub);
    mockCreateSubscription.mockResolvedValue({ externalId: 'ext-sub-1', externalCustomerId: 'ext-cust-1', status: 'incomplete' });

    await handler(mockReq(), mockRes());

    expect((createdSub as { metadata?: unknown }).metadata).toEqual({ provider: 'stripe', pendingReferralCode: 'org-referrer' });
    expect(createdSub.save).toHaveBeenCalled();
  });

  it('rejects a create while an incomplete (still-settling) subscription exists', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(makeSubscription({ status: 'incomplete' }));
    const res = mockRes();

    await handler(mockReq(), res);

    expect(mockSubscriptionFindOne).toHaveBeenCalledWith({ orgId: 'org-1', status: { $in: ['active', 'trialing', 'past_due', 'incomplete'] } });
    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.any(String), 'DUPLICATE_ENTRY');
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
  });

  it('returns 400 when orgId is missing', async () => {
    const req = mockReq({ user: { sub: 'user-1' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 400, 'Organization ID is required', 'MISSING_REQUIRED_FIELD');
  });

  it('stashes the referral code on an incomplete sub so the settle webhook can credit it', async () => {
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', interval: 'monthly', referralCode: 'org-referrer' } });
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(null);
    const createdSub = makeSubscription({ metadata: { provider: 'stripe' } });
    mockSubscriptionCreate.mockResolvedValue(createdSub);
    mockCreateSubscription.mockResolvedValue({ externalId: 'ext-sub-1', externalCustomerId: 'ext-cust-1', status: 'incomplete' });

    await handler(mockReq(), mockRes());

    expect((createdSub as { metadata?: unknown }).metadata).toEqual({ provider: 'stripe', pendingReferralCode: 'org-referrer' });
    expect(createdSub.save).toHaveBeenCalled();
  });

  it('rejects a create while an incomplete (still-settling) subscription exists', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockSubscriptionFindOne.mockResolvedValue(makeSubscription({ status: 'incomplete' }));
    const res = mockRes();

    await handler(mockReq(), res);

    expect(mockSubscriptionFindOne).toHaveBeenCalledWith({ orgId: 'org-1', status: { $in: ['active', 'trialing', 'past_due', 'incomplete'] } });
    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.any(String), 'DUPLICATE_ENTRY');
    expect(mockSubscriptionCreate).not.toHaveBeenCalled();
  });

  it('returns validation error on bad body', async () => {
    mockValidateBody.mockReturnValue({ ok: false, error: 'planId is required' });

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendBadRequest).toHaveBeenCalledWith(res, 'planId is required', 'VALIDATION_ERROR');
  });

  it('returns 404 when plan not found', async () => {
    mockPlanFindOne.mockResolvedValue(null);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Plan not found', 'NOT_FOUND');
  });

  it('returns 409 when active subscription already exists', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro' });
    mockSubscriptionFindOne.mockResolvedValue(makeSubscription());

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.stringContaining('already has a subscription'), 'DUPLICATE_ENTRY');
  });

  it('returns 500 on payment provider error', async () => {
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro' });
    mockSubscriptionFindOne.mockResolvedValue(null);
    mockCreateCustomer.mockRejectedValue(new Error('Payment API down'));

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    // Nothing billable was created → plain rollback, no compensation.
    expect(mockSubscriptionDeleteOne).toHaveBeenCalledWith({ _id: expect.anything() });
    expect(mockCancelSubscriptionNow).not.toHaveBeenCalled();
    expect(mockCancelSubscription).not.toHaveBeenCalled();
  });

  describe('bind save after the provider subscription exists', () => {
    beforeEach(() => {
      mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
      mockSubscriptionFindOne.mockResolvedValue(null);
    });

    it('retries a transient save failure and keeps the row (no cancel, no delete)', async () => {
      const save = jest.fn<AnyFn>()
        .mockRejectedValueOnce(new Error('write conflict'))
        .mockResolvedValue(undefined);
      mockSubscriptionCreate.mockResolvedValue(makeSubscription({ save }));

      const res = mockRes();
      await handler(mockReq(), res);

      expect(save).toHaveBeenCalledTimes(2);
      expect(mockSendSuccess).toHaveBeenCalledWith(res, 201, expect.anything());
      expect(mockCancelSubscriptionNow).not.toHaveBeenCalled();
      expect(mockSubscriptionDeleteOne).not.toHaveBeenCalled();
    });

    it('cancels the provider subscription BEFORE deleting the row when every save fails', async () => {
      const save = jest.fn<AnyFn>().mockRejectedValue(new Error('mongo down'));
      mockSubscriptionCreate.mockResolvedValue(makeSubscription({ save }));

      const res = mockRes();
      await handler(mockReq(), res);

      expect(save).toHaveBeenCalledTimes(3);
      expect(mockCancelSubscriptionNow).toHaveBeenCalledWith('ext-sub-1');
      expect(mockSubscriptionDeleteOne).toHaveBeenCalled();
      expect(mockCancelSubscriptionNow.mock.invocationCallOrder[0])
        .toBeLessThan(mockSubscriptionDeleteOne.mock.invocationCallOrder[0]);
      expect(mockIncCounter).toHaveBeenCalledWith('billing_unbound_provider_subscription_total', { reason: 'bind_save_failed' });
      expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    });

    it('meters a failed compensation and still rolls the row back', async () => {
      const save = jest.fn<AnyFn>().mockRejectedValue(new Error('mongo down'));
      mockSubscriptionCreate.mockResolvedValue(makeSubscription({ save }));
      mockCancelSubscriptionNow.mockRejectedValueOnce(new Error('stripe down'));

      await handler(mockReq(), mockRes());

      expect(mockIncCounter).toHaveBeenCalledWith('billing_unbound_provider_subscription_total', { reason: 'compensation_failed' });
      expect(mockSubscriptionDeleteOne).toHaveBeenCalled();
    });
  });
});

describe('PUT /subscriptions/:id', () => {
  const handler = getHandler('put', '/subscriptions/:id');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise' } });
  });

  it('updates subscription plan', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise' });
    mockUpdateSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, {
      subscription: expect.any(Object),
    });
    expect(sub.save).toHaveBeenCalled();
  });

  it('guards the plan-change save on __v (optimistic concurrency)', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise' });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(sub.increment).toHaveBeenCalled();
    expect(sub.increment.mock.invocationCallOrder[0]).toBeLessThan(sub.save.mock.invocationCallOrder[0]);
  });

  it('answers 409 — and runs no plan side effects — when a concurrent add-on/plan write moved __v', async () => {
    const sub = makeSubscription({
      save: jest.fn<AnyFn>().mockRejectedValue(Object.assign(new Error('No matching document found'), { name: 'VersionError' })),
    });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise' });

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.stringContaining('changed while the plan change'), 'CONFLICT');
    // The stale add-on set must not be pushed to quota.
    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
  });

  it('returns 400 when neither planId nor interval provided', async () => {
    mockValidateBody.mockReturnValue({ ok: true, value: {} });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 400, 'At least planId or interval is required', 'VALIDATION_ERROR');
  });

  it('returns 404 when subscription not found', async () => {
    mockSubscriptionFindOne.mockResolvedValue(null);

    const req = mockReq({ params: { id: '64b0000000000000000000ff' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Active subscription not found', 'NOT_FOUND');
  });

  it('answers 404 for a malformed subscription id without querying (a cast error was a 500)', async () => {
    const res = mockRes();
    await handler(mockReq({ params: { id: 'not-an-object-id' } }), res);

    expect(mockSubscriptionFindOne).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Active subscription not found', 'NOT_FOUND');
  });

  it('returns 404 when new plan not found', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue(null);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Plan not found', 'NOT_FOUND');
  });

  it('captures correct old planId in billing event', async () => {
    const sub = makeSubscription({ planId: 'developer' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockUpdateSubscription.mockResolvedValue(undefined);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'plan_changed',
      { oldPlanId: 'developer', newPlanId: 'enterprise' },
      '64b000000000000000000001', 'user-1',
    );
  });

  it('prunes a tier-included pure-feature add-on on plan change, syncs the reduced list, and removes the provider line item (double-billing fix)', async () => {
    const sub = makeSubscription({
      planId: 'pro',
      addons: [
        { bundleId: 'advanced_reporting', quantity: 1 },
        { bundleId: 'seat_pack', quantity: 2 },
      ],
    });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockUpdateSubscription.mockResolvedValue(undefined);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise' } });

    // enterprise bundles in advanced_reporting, so the pure-feature add-on is
    // dropped; the quota pack (seat_pack) is retained. Mirror the real helper:
    // mutate subscription.addons in place and return the pruned bundle.
    const reduced = [{ bundleId: 'seat_pack', quantity: 2 }];
    const pruned = [{ bundleId: 'advanced_reporting', features: ['advanced_reporting'] }];
    mockApplyTierIncludedAddonPrune.mockImplementationOnce((s: any) => { s.addons = reduced; return pruned; });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // Persisted subscription no longer carries the now-bundled add-on...
    expect((sub as { addons?: unknown }).addons).toEqual(reduced);
    expect(sub.save).toHaveBeenCalled();
    // ...the REDUCED set (not the original) is what gets synced downstream...
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith(
      'org-1', 'enterprise', 'Bearer service-token', '64b000000000000000000001', reduced,
    );
    // ...and the provider line-item removal fires (post-save) with the pruned
    // bundle + the reduced list + the sub's external id / cadence.
    expect(mockFinalizePrunedAddons).toHaveBeenCalledWith(
      pruned,
      reduced,
      expect.objectContaining({
        orgId: 'org-1',
        subscriptionId: '64b000000000000000000001',
        interval: 'monthly',
        externalId: 'ext-sub-1',
        actorId: 'user-1',
      }),
    );
  });

  it('does NOT invoke the provider add-on removal when a plan change prunes nothing', async () => {
    const sub = makeSubscription({ planId: 'pro', addons: [{ bundleId: 'seat_pack', quantity: 2 }] });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockUpdateSubscription.mockResolvedValue(undefined);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise' } });

    // Default applyTierIncludedAddonPrune returns [] (no prune). finalize is still
    // called by the route, but with an empty pruned list (a no-op in the real impl).
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockFinalizePrunedAddons).toHaveBeenCalledWith([], [{ bundleId: 'seat_pack', quantity: 2 }], expect.any(Object));
  });

  it('captures correct old interval in billing event', async () => {
    const sub = makeSubscription({ interval: 'monthly' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'annual' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'interval_changed',
      { oldInterval: 'monthly', newInterval: 'annual' },
      '64b000000000000000000001', 'user-1',
    );
  });

  it('re-anchors the period at the change instead of leaving its end in the past', async () => {
    // Annual -> monthly. `currentPeriodStart` is a year old, so recomputing the
    // end from it (`start + 1 month`) produced a date that had ALREADY passed:
    // the subscription read as expired the instant the customer downgraded
    // cadence, and every consumer of `currentPeriodEnd` -- renewal, the dunning
    // clock, "next invoice" in the portal -- read a date in the past.
    const sub = makeSubscription({
      interval: 'annual',
      currentPeriodStart: new Date('2026-01-01'),
      currentPeriodEnd: new Date('2027-01-01'),
    });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'monthly' } });

    const before = Date.now();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // The period restarts at the change...
    expect(sub.currentPeriodStart.getTime()).toBeGreaterThanOrEqual(before);
    // ...and the new end is computed from THAT, not from the year-old start.
    const [startUsed, intervalUsed, anchorUsed] = mockCalculatePeriodEnd.mock.calls.at(-1) as unknown as [Date, string, number];
    expect(startUsed.getTime()).toBeGreaterThanOrEqual(before);
    expect(intervalUsed).toBe('monthly');
    // ...and the anchor moves to the restart day, stored on the row.
    expect(anchorUsed).toBe(startUsed.getUTCDate());
    expect((sub as { billingAnchorDay?: number }).billingAnchorDay).toBe(startUsed.getUTCDate());
  });

  it('interval-only change pushes the NEW interval to the provider (mischarge fix)', async () => {
    const sub = makeSubscription({ planId: 'pro', interval: 'monthly' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'annual' } });
    mockUpdateSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    // Old code skipped the provider entirely on an interval-only change; now the
    // current plan is re-pushed AT the new interval so billing re-cadences.
    expect(mockUpdateSubscription).toHaveBeenCalledWith('ext-sub-1', 'pro', 'annual');
    expect(sub.save).toHaveBeenCalled();
  });

  it('combined plan+interval change applies the new plan AT the new interval', async () => {
    const sub = makeSubscription({ planId: 'pro', interval: 'monthly' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise', interval: 'annual' } });
    mockUpdateSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockUpdateSubscription).toHaveBeenCalledWith('ext-sub-1', 'enterprise', 'annual');
  });

  it('plan-only change preserves the current interval on the provider call', async () => {
    const sub = makeSubscription({ planId: 'pro', interval: 'monthly' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise' } });
    mockUpdateSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockUpdateSubscription).toHaveBeenCalledWith('ext-sub-1', 'enterprise', 'monthly');
  });

  it('skips the provider for a row not yet bound to a provider subscription (like the admin override)', async () => {
    // Inside an in-app create's bind window the row has no externalId; handing
    // '' to the provider failed the change with a 500.
    const sub = makeSubscription({ externalId: undefined });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockUpdateSubscription.mockRejectedValue(new Error('No such subscription: \'\''));

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(mockUpdateSubscription).not.toHaveBeenCalled();
    expect(sub.save).toHaveBeenCalled();
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.anything());
  });

  it('answers 503 on an UNKNOWN provider outcome (timeout) and changes nothing locally', async () => {
    // The provider may have applied the change; its customer.subscription.updated
    // webhook adopts the plan when it did. Retrying is safe (same target price).
    const sub = makeSubscription({ planId: 'pro' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockUpdateSubscription.mockRejectedValue(Object.assign(new Error('Request aborted due to timeout'), { type: 'StripeConnectionError' }));

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(mockSendError).toHaveBeenCalledWith(res, 503, expect.stringContaining('may still have been applied'),
      'SERVICE_UNAVAILABLE', { outcome: 'unknown', reconcilePending: true });
    expect(mockIncCounter).toHaveBeenCalledWith('billing_provider_outcome_unknown_total', { op: 'plan_change' });
    expect(sub.save).not.toHaveBeenCalled();
    expect(sub.planId).toBe('pro');
  });
});

describe('POST /subscriptions/:id/cancel', () => {
  const handler = getHandler('post', '/subscriptions/:id/cancel');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
    mockSubscriptionUpdateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
  });

  it('cancels subscription at period end', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(sub.cancelAtPeriodEnd).toBe(true);
    // ONE guarded write, never a read-then-save of the whole doc.
    expect(mockSubscriptionUpdateOne).toHaveBeenCalledWith(
      { _id: sub._id, cancelAtPeriodEnd: false },
      { $set: { cancelAtPeriodEnd: true } },
    );
    expect(sub.save).not.toHaveBeenCalled();
    expect(mockCancelSubscription).toHaveBeenCalledWith('ext-sub-1');
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      message: expect.stringContaining('canceled'),
    }));
  });

  it('returns 404 when active subscription not found', async () => {
    mockSubscriptionFindOne.mockResolvedValue(null);

    const req = mockReq({ params: { id: '64b0000000000000000000ff' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Active subscription not found', 'NOT_FOUND');
  });

  it('answers 404 for a malformed subscription id without querying (a cast error was a 500)', async () => {
    const res = mockRes();
    await handler(mockReq({ params: { id: 'not-an-object-id' } }), res);

    expect(mockSubscriptionFindOne).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Active subscription not found', 'NOT_FOUND');
  });

  it('looks up the sub across the non-terminal status set (trialing/past_due cancelable)', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockSubscriptionFindOne).toHaveBeenCalledWith({
      _id: '64b000000000000000000001',
      orgId: 'org-1',
      status: { $in: expect.arrayContaining(['active', 'trialing', 'past_due']) },
    });
  });

  it('cancels a trialing subscription (trial customer can cancel before conversion)', async () => {
    const sub = makeSubscription({ status: 'trialing' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(sub.cancelAtPeriodEnd).toBe(true);
    expect(mockCancelSubscription).toHaveBeenCalledWith('ext-sub-1');
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      message: expect.stringContaining('canceled'),
    }));
  });

  it('cancels a past_due subscription (grace customer can stop dunning)', async () => {
    const sub = makeSubscription({ status: 'past_due' });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(sub.cancelAtPeriodEnd).toBe(true);
    expect(mockCancelSubscription).toHaveBeenCalledWith('ext-sub-1');
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      message: expect.stringContaining('canceled'),
    }));
  });

  it('returns 500 on provider error', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockRejectedValue(new Error('Provider timeout'));

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
  });

  it('mirrors the cancel to the CENTRAL audit trail with plan/subscription ids', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    await handler(req, mockRes());

    expect(mockAuditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'billing.subscription.cancel',
        actorId: 'user-1',
        orgId: 'org-1',
        targetId: '64b000000000000000000001',
        details: expect.objectContaining({ planId: 'pro', orgId: 'org-1' }),
      }),
    );
  });

  it('never emits card/payment secrets or an account id in the cancel details', async () => {
    // A subscription doc carrying provider/card fields must NOT leak into the trail.
    const sub = makeSubscription({
      externalCustomerId: 'cus_LEAKED',
      stripeCustomerId: 'cus_LEAKED',
      cardLast4: '4242',
      awsAccountId: '123456789012',
    });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    const [event] = mockAuditRecord.mock.calls[0];
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain('cus_LEAKED');
    expect(serialized).not.toContain('4242');
    expect(serialized).not.toContain('123456789012');
  });

  it('does NOT revert on an UNKNOWN provider outcome (timeout): keeps the intent, marks for reconcile, answers 503', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockRejectedValue(Object.assign(new Error('Request aborted due to timeout'), { type: 'StripeConnectionError' }));

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    // The provider may have applied the cancel — the local row keeps it.
    expect(sub.cancelAtPeriodEnd).toBe(true);
    expect((sub as any).metadata.providerReconcilePending).toEqual(expect.objectContaining({
      op: 'cancel', intendedCancelAtPeriodEnd: true, at: expect.any(String),
    }));
    expect(mockSendError).toHaveBeenCalledWith(res, 503, expect.stringContaining('may still have been applied'),
      'SERVICE_UNAVAILABLE', { outcome: 'unknown', reconcilePending: true });
    expect(mockIncCounter).toHaveBeenCalledWith('billing_provider_outcome_unknown_total', { op: 'cancel' });
    // The success-only side effects wait for the reconcile to confirm.
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('still reverts on a DEFINITE provider failure (a 4xx changed nothing)', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockRejectedValue(Object.assign(new Error('No such subscription'), { type: 'StripeInvalidRequestError', statusCode: 404 }));

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(sub.cancelAtPeriodEnd).toBe(false);
    expect((sub as any).metadata).toBeUndefined();
  });

  it('a confirmed cancel clears an earlier unknown-outcome marker', async () => {
    const sub = makeSubscription({ metadata: { providerReconcilePending: { op: 'cancel', intendedCancelAtPeriodEnd: true, at: 'x' }, keep: 1 } });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockResolvedValue(undefined);

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect((sub as any).metadata).toEqual({ keep: 1 });
  });

  it('refuses a cancel whose guarded flip lost (already scheduled / a concurrent cancel won): no provider call, no event', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockSubscriptionUpdateOne.mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.stringContaining('already scheduled to cancel'), 'CONFLICT');
    expect(mockCancelSubscription).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
  });

  it('reverts a definite provider failure with a write guarded on its own flip', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockRejectedValue(new Error('Provider timeout'));

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockSubscriptionUpdateOne).toHaveBeenLastCalledWith(
      { _id: sub._id, cancelAtPeriodEnd: true },
      { $set: { cancelAtPeriodEnd: false } },
    );
  });

  it('does not emit to the central trail when the provider cancel fails', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockCancelSubscription.mockRejectedValue(new Error('Provider timeout'));

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockAuditRecord).not.toHaveBeenCalled();
  });
});

describe('POST /subscriptions/:id/reactivate', () => {
  const handler = getHandler('post', '/subscriptions/:id/reactivate');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
    mockSubscriptionUpdateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
  });

  it('reactivates a canceled subscription', async () => {
    const sub = makeSubscription({ cancelAtPeriodEnd: true });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockReactivateSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(sub.cancelAtPeriodEnd).toBe(false);
    expect(mockSubscriptionUpdateOne).toHaveBeenCalledWith(
      { _id: sub._id, cancelAtPeriodEnd: true },
      { $set: { cancelAtPeriodEnd: false } },
    );
    expect(sub.save).not.toHaveBeenCalled();
    expect(mockReactivateSubscription).toHaveBeenCalledWith('ext-sub-1');
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      message: expect.stringContaining('reactivated'),
    }));
  });

  it('answers 404 for a malformed subscription id without querying (a cast error was a 500)', async () => {
    const res = mockRes();
    await handler(mockReq({ params: { id: 'not-an-object-id' } }), res);

    expect(mockSubscriptionFindOne).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 404, expect.stringContaining('No canceled subscription'), 'NOT_FOUND');
  });

  it('refuses a reactivate whose guarded flip lost (a concurrent cancel/reactivate moved it): no provider call', async () => {
    const sub = makeSubscription({ cancelAtPeriodEnd: true });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockSubscriptionUpdateOne.mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.stringContaining('no longer scheduled to cancel'), 'CONFLICT');
    expect(mockReactivateSubscription).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
  });

  it('returns 404 when no canceled subscription found', async () => {
    mockSubscriptionFindOne.mockResolvedValue(null);

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, expect.stringContaining('No canceled subscription'), 'NOT_FOUND');
  });

  it('does NOT revert a reactivate whose provider outcome is UNKNOWN (5xx)', async () => {
    const sub = makeSubscription({ cancelAtPeriodEnd: true });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockReactivateSubscription.mockRejectedValue(Object.assign(new Error('upstream'), { type: 'StripeAPIError', statusCode: 502 }));

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(sub.cancelAtPeriodEnd).toBe(false);
    expect((sub as any).metadata.providerReconcilePending).toEqual(expect.objectContaining({ op: 'reactivate', intendedCancelAtPeriodEnd: false }));
    expect(mockSendError).toHaveBeenCalledWith(res, 503, expect.any(String), 'SERVICE_UNAVAILABLE', expect.objectContaining({ outcome: 'unknown' }));
  });

  it('returns 500 on provider error', async () => {
    const sub = makeSubscription({ cancelAtPeriodEnd: true });
    mockSubscriptionFindOne.mockResolvedValue(sub);
    mockReactivateSubscription.mockRejectedValue(new Error('Network error'));

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
  });
});
