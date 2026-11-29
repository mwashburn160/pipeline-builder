// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/admin-subscriptions.
 *
 * Tests admin billing routes by extracting handlers from the router.
 * Mocks Mongoose models, billing helpers, and api-core utilities.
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
// A step-up stand-in with the real gate's route-table tag (`gateWhen` refuses an
// untagged gate): passes a request carrying a step-up token, refuses one
// without — the real token verification is api-core's own suite.
const { tagRouteGate } = await import('@pipeline-builder/api-core/lib/middleware/route-table.js');
const stepUpStandIn = tagRouteGate(
  (req: any, res: any, next: () => void) => (req.headers?.['x-step-up-token'] === 'valid-step-up'
    ? next()
    : res.status(401).json({ code: 'STEP_UP_REQUIRED' })),
  { kind: 'stepUp' },
);

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockAuditRecord,
  sendSuccess: mockSendSuccess,
  sendError: mockSendError,
  sendBadRequest: mockSendBadRequest,
  requireAuth: mockRequireAuth,
  isSystemAdmin: mockIsSystemAdmin,
  requireStepUp: stepUpStandIn,
  requireSystemAdmin: (_req: any, _res: any, next: () => void) => next(),
  getParam: jest.fn((params: Record<string, string>, key: string) => params[key]),
  getServiceAuthHeader: jest.fn(() => 'Bearer service-token'),
  parseQueryInt: jest.fn((_val: unknown, defaultVal: number) => defaultVal),
  parseQueryIntClamped: jest.fn((val: unknown, def: number, max: number) => {
    const raw = val === undefined ? def : parseInt(String(val), 10);
    const n = Number.isFinite(raw) ? raw : def;
    return Math.max(1, Math.min(n, max));
  }),
  parseQueryString: jest.fn((_val: unknown) => undefined as string | undefined),
  validateBody: mockValidateBody,
}));

const mockSubscriptionFind = jest.fn<(...args: unknown[]) => any>();
const mockSubscriptionFindById = jest.fn<(...args: unknown[]) => any>();
const mockSubscriptionCountDocuments = jest.fn<(...args: unknown[]) => Promise<number>>();

const mockSubscriptionDeleteMany = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({ deletedCount: 0 });
const mockSubscriptionExists = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(null);
const mockSubscriptionDistinct = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue([]);

jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: {
    find: mockSubscriptionFind,
    findById: mockSubscriptionFindById,
    countDocuments: mockSubscriptionCountDocuments,
    deleteMany: mockSubscriptionDeleteMany,
    distinct: mockSubscriptionDistinct,
    exists: mockSubscriptionExists,
  },
}));

const mockPlanFindOne = jest.fn<(...args: unknown[]) => any>();
const mockPlanFindById = jest.fn<(...args: unknown[]) => any>();
const mockPlanFind = jest.fn<(...args: unknown[]) => any>(() => ({ lean: async () => [] }));

jest.unstable_mockModule('../src/models/plan.js', () => ({
  Plan: { find: mockPlanFind, findOne: mockPlanFindOne, findById: mockPlanFindById },
}));

const mockBillingEventFind = jest.fn<(...args: unknown[]) => any>();
const mockBillingEventCountDocuments = jest.fn<(...args: unknown[]) => Promise<number>>();

const mockBillingEventDeleteMany = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({ deletedCount: 0 });

jest.unstable_mockModule('../src/models/billing-event.js', () => ({
  BillingEvent: {
    find: mockBillingEventFind,
    countDocuments: mockBillingEventCountDocuments,
    deleteMany: mockBillingEventDeleteMany,
  },
}));

const mockBuildSubscriptionResponse = jest.fn((sub: any, _planName?: string, _tier?: string) => ({
  id: sub._id?.toString() || sub.id,
  orgId: sub.orgId,
  planId: sub.planId,
  status: sub.status,
}));
const mockSyncTierToQuotaService = jest.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
const mockCreateBillingEvent = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
const mockRecordReactivate = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
// Double-billing prune: default no-op (returns []). applyTierIncludedAddonPrune
// mutates subscription.addons in place; a dedicated test overrides it.
const mockApplyTierIncludedAddonPrune = jest.fn(
  (_sub: { addons?: Array<{ bundleId: string; quantity: number }> }) => [] as Array<{ bundleId: string; features: string[] }>,
);
// finalizePrunedAddons owns the post-save provider removal + audit; the route wires
// it. We assert the call shape here and unit-test the provider removal elsewhere.
const mockFinalizePrunedAddons = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
// Faithful re-implementation of the real applyPlanTierChange (deferred
// sync → plan_changed event → prune finalize) so the route's downstream calls
// stay observable on the existing spies. The admin route's own
// billing.tier.override central-audit record stays inline (asserted separately).
const mockApplyPlanTierChange = jest.fn((subscription: any, plan: { tier: string }, opts: any) => async () => {
  const auth = opts.authHeader ?? 'Bearer service-token';
  if (!opts.skipEntitlementSync) await mockSyncTierToQuotaService(subscription.orgId, plan.tier, auth, subscription._id.toString(), subscription.addons ?? []);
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
  recordReactivatePlanMissing: (...a: unknown[]) => mockRecordReactivate(...a),
  billingServiceAuth: (_orgId: string) => 'Bearer service-token',
  createBillingEvent: mockCreateBillingEvent,
  isVersionConflict: (err: unknown) => (err as { name?: string } | null)?.name === 'VersionError',
  restartPeriod: (sub: any, interval: string, now: Date = new Date()) => {
    sub.currentPeriodStart = now;
    sub.billingAnchorDay = now.getUTCDate();
    const end = new Date(now);
    end.setUTCMonth(end.getUTCMonth() + (interval === 'annual' ? 12 : 1));
    sub.currentPeriodEnd = end;
  },
}));
jest.unstable_mockModule('../src/helpers/entitlement-sync.js', () => ({
  syncTierToQuotaService: mockSyncTierToQuotaService,
  syncEntitlements: mockSyncTierToQuotaService,
}));
jest.unstable_mockModule('../src/helpers/subscription-response.js', () => ({
  buildSubscriptionResponse: mockBuildSubscriptionResponse,
}));

jest.unstable_mockModule('../src/helpers/addon-prune.js', () => ({
  applyPlanTierChange: mockApplyPlanTierChange,
  applyTierIncludedAddonPrune: mockApplyTierIncludedAddonPrune,
  finalizePrunedAddons: mockFinalizePrunedAddons,
  syncProviderAddons: jest.fn(async () => undefined),
}));

// Payment provider — an admin plan change must push the new price to the
// provider (provider-first), mirroring the user-facing PUT /subscriptions/:id.
const mockUpdateSubscription = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
// The admin Purge provider-cancels every live sub IMMEDIATELY before the local
// delete (`cancelSubscriptionNow`); the period-end cancel must not be used.
const mockCancelSubscription = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCancelAtPeriodEnd = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/providers/provider-factory.js', () => ({
  getPaymentProvider: () => ({
    updateSubscription: mockUpdateSubscription,
    cancelSubscription: mockCancelAtPeriodEnd,
    cancelSubscriptionNow: mockCancelSubscription,
  }),
}));

jest.unstable_mockModule('../src/validation/schemas.js', () => ({
  AdminSubscriptionUpdateSchema: {},
}));

// Central-trail audit client — the tier override emits billing.tier.override
// here ALONGSIDE the local billing_events write. Spied via the api-core mock's `recordAudit`.
const mockAuditRecord = jest.fn<AnyFn>();

const mockIncCounter = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: (...a: unknown[]) => mockIncCounter(...a),
  withRoute: (handler: any, _opts?: any) => async (req: any, res: any) => {
    const ctx = {
      identity: { orgId: req.user?.organizationId, userId: req.user?.sub },
      log: jest.fn<AnyFn>(),
    };
    const orgId = req.user?.organizationId || '';
    const userId = req.user?.sub || '';
    try {
      await handler({ req, res, ctx, orgId, userId });
    } catch (err: any) {
      mockSendError(res, 500, err.message || 'Internal server error');
    }
  },
}));

const { createAdminSubscriptionRoutes } = await import('../src/routes/admin-subscriptions.js');

const router = createAdminSubscriptionRoutes();

// Helpers

const getHandler = handlerGetter(router);

function mockReq(overrides: Record<string, unknown> = {}): any {
  return {
    params: {},
    query: {},
    headers: { authorization: 'Bearer tok' },
    user: { organizationId: 'org-1', sub: 'admin-1' },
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
    createdAt: new Date('2026-03-01'),
    updatedAt: new Date('2026-03-01'),
    save: jest.fn<AnyFn>().mockResolvedValue(undefined),
    increment: jest.fn<AnyFn>(),
    ...overrides,
  };
}

// Tests

describe('GET /admin/subscriptions', () => {
  const handler = getHandler('get', '/admin/subscriptions');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
  });

  it('lists all subscriptions', async () => {
    const subs = [makeSubscription()];
    mockSubscriptionFind.mockReturnValue({
      sort: jest.fn<AnyFn>().mockReturnValue({
        skip: jest.fn<AnyFn>().mockReturnValue({
          limit: jest.fn<AnyFn>().mockReturnValue({
            lean: jest.fn<AnyFn>().mockResolvedValue(subs),
          }),
        }),
      }),
    });
    mockSubscriptionCountDocuments.mockResolvedValue(1);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      subscriptions: expect.any(Array),
      total: 1,
    }));
  });

  it('names each subscription\'s plan and tier (one plan read per page); an unknown plan shows its id', async () => {
    const subs = [makeSubscription({ planId: 'team' }), makeSubscription({ planId: 'gone' })];
    mockSubscriptionFind.mockReturnValue({
      sort: jest.fn<AnyFn>().mockReturnValue({
        skip: jest.fn<AnyFn>().mockReturnValue({
          limit: jest.fn<AnyFn>().mockReturnValue({
            lean: jest.fn<AnyFn>().mockResolvedValue(subs),
          }),
        }),
      }),
    });
    mockSubscriptionCountDocuments.mockResolvedValue(2);
    mockPlanFind.mockReturnValueOnce({ lean: async () => [{ _id: 'team', name: 'Team', tier: 'team' }] });

    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockPlanFind).toHaveBeenCalledTimes(1);
    expect(mockPlanFind.mock.calls[0]![0]).toEqual({ _id: { $in: ['team', 'gone'] } });
    expect(mockBuildSubscriptionResponse).toHaveBeenNthCalledWith(1, subs[0], 'Team', 'team');
    expect(mockBuildSubscriptionResponse).toHaveBeenNthCalledWith(2, subs[1], 'gone', undefined);
  });

  it('carries each subscription\'s negotiated support-floor agreement (null when none is on file)', async () => {
    const agreed = makeSubscription({
      supportFloorOverride: { seats: 2500, floorCents: 800000, agreedAt: new Date('2026-11-27T00:00:00Z'), agreedBy: 'op-1', note: 'MSA 2026' },
    });
    const subs = [agreed, makeSubscription()];
    mockSubscriptionFind.mockReturnValue({
      sort: jest.fn<AnyFn>().mockReturnValue({
        skip: jest.fn<AnyFn>().mockReturnValue({
          limit: jest.fn<AnyFn>().mockReturnValue({
            lean: jest.fn<AnyFn>().mockResolvedValue(subs),
          }),
        }),
      }),
    });
    mockSubscriptionCountDocuments.mockResolvedValue(2);

    const res = mockRes();
    await handler(mockReq(), res);

    const body = mockSendSuccess.mock.calls[0]![2] as { subscriptions: Array<Record<string, unknown>> };
    expect(body.subscriptions[0]!.supportFloorOverride).toEqual({
      seats: 2500, floorCents: 800000, agreedAt: '2026-11-27T00:00:00.000Z', agreedBy: 'op-1', note: 'MSA 2026',
    });
    expect(body.subscriptions[1]!.supportFloorOverride).toBeNull();
  });

  it('returns 500 on database error', async () => {
    mockSubscriptionFind.mockReturnValue({
      sort: jest.fn<AnyFn>().mockReturnValue({
        skip: jest.fn<AnyFn>().mockReturnValue({
          limit: jest.fn<AnyFn>().mockReturnValue({
            lean: jest.fn<AnyFn>().mockRejectedValue(new Error('DB error')),
          }),
        }),
      }),
    });
    mockSubscriptionCountDocuments.mockResolvedValue(0);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'DB error');
  });
});

describe('PUT /admin/subscriptions/:id', () => {
  const handler = getHandler('put', '/admin/subscriptions/:id');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
  });

  it('updates subscription plan and logs billing event', async () => {
    const sub = makeSubscription({ planId: 'developer' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      subscription: expect.any(Object),
    }));
    // The acting sysadmin (req.user.sub) is attributed as the actorId (5th arg).
    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'plan_changed',
      { oldPlanId: 'developer', newPlanId: 'pro' },
      '64b000000000000000000001', 'admin-1',
    );
    expect(mockSyncTierToQuotaService).toHaveBeenCalled();
  });

  it('pushes the new plan price to the provider on a Stripe-backed sub (no finance drift)', async () => {
    // A Stripe-backed sub (has externalId) must have its price re-pushed so the
    // provider stops invoicing the OLD plan while the org receives the NEW tier's
    // entitlements — mirroring the user-facing PUT /subscriptions/:id.
    const sub = makeSubscription({ planId: 'developer', interval: 'monthly', externalId: 'ext-stripe-1' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // New plan pushed with the current (unchanged) cadence.
    expect(mockUpdateSubscription).toHaveBeenCalledWith('ext-stripe-1', 'pro', 'monthly');
    // Entitlements still sync (billing + entitlements stay consistent).
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'pro', 'Bearer service-token', '64b000000000000000000001', []);
  });

  it('pushes the effective interval when an admin changes plan AND interval together', async () => {
    // A combined plan+interval override must land on `{newPlan}_{newInterval}`, so
    // the provider re-cadences AND re-prices in one push (matches the user path's
    // effective-cadence behavior).
    const sub = makeSubscription({ planId: 'developer', interval: 'monthly', externalId: 'ext-stripe-2' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', interval: 'annual' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockUpdateSubscription).toHaveBeenCalledWith('ext-stripe-2', 'pro', 'annual');
  });

  it('skips the provider push for a marketplace / no-externalId sub (nothing to push)', async () => {
    // A not-yet-externally-bound row (no externalId) has no provider price to
    // push; the route skips the provider call cleanly and only syncs entitlements.
    const sub = makeSubscription({ planId: 'developer' }); // no externalId
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockUpdateSubscription).not.toHaveBeenCalled();
    // Entitlement sync still happens — only the provider push is skipped.
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'pro', 'Bearer service-token', '64b000000000000000000001', []);
  });

  it('aborts before save/sync when the provider price push fails (provider-first drift guard)', async () => {
    // Mirror the user path's failure contract: provider-first means a provider
    // failure throws BEFORE the doc is saved and entitlements sync, so billing and
    // entitlements never diverge (nothing persisted to revert).
    const sub = makeSubscription({ planId: 'developer', externalId: 'ext-stripe-3' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });
    mockUpdateSubscription.mockRejectedValueOnce(new Error('stripe price push failed'));

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    // Provider threw → nothing persisted or synced, and the error surfaces.
    expect(sub.save).not.toHaveBeenCalled();
    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
    expect(mockAuditRecord).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'stripe price push failed');
  });

  it('updates status and logs subscription_updated event with the providerUntouched note (admin override trust boundary)', async () => {
    const sub = makeSubscription({ status: 'active' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'canceled' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    // active→canceled crosses INTO a terminal status: the row is tagged
    // providerUntouched:true so finance can see provider billing was deliberately
    // left running (admin override does NOT call provider.cancelSubscription).
    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'subscription_updated',
      { status: 'canceled', providerUntouched: true },
      '64b000000000000000000001', 'admin-1',
    );
  });

  it('does NOT tag providerUntouched on an entitled→entitled status change', async () => {
    // active→trialing stays entitled (no terminal crossing) → no providerUntouched note.
    const sub = makeSubscription({ status: 'active', planId: 'pro' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'trialing' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'subscription_updated', { status: 'trialing' }, '64b000000000000000000001', 'admin-1',
    );
  });

  it('reactivation with a missing plan writes a WARN billing_events row + metric and does NOT sync (Fix 2)', async () => {
    // canceled→active crosses into an entitled status, but the subscription's
    // planId points at a deleted/missing plan: without the else-branch the org
    // would silently get no sync/event. Assert the observable gap instead.
    const sub = makeSubscription({ status: 'canceled', planId: 'ghost-plan', addons: [] });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindById.mockResolvedValue(null);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'active' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // No entitlement sync fired (no tier to grant).
    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
    // The shared reactivate-plan-missing recorder captures the gap (event + metric
    // live in that helper now) with the admin source + context.
    expect(mockRecordReactivate).toHaveBeenCalledWith(
      'org-1', '64b000000000000000000001', 'admin',
      { status: 'active', planId: 'ghost-plan' },
      'admin-1',
    );
  });

  it('downgrades entitlements to the baseline tier when admin cancels (status → canceled)', async () => {
    // active (entitled) → canceled (terminal) crosses the entitlement boundary,
    // so the account must fall back to the developer baseline with add-ons cleared
    // — mirroring the normal cancel / grace-expiry downgrade. Without this the
    // quota/platform stores keep enforcing the paid tier (and the drift reconciler
    // silently re-syncs it back up).
    const sub = makeSubscription({ status: 'active', planId: 'pro', addons: [{ bundleId: 'seat_pack', quantity: 2 }] });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'canceled' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // Baseline tier + EMPTY add-ons, via a service token (never the admin bearer).
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'developer', 'Bearer service-token', '64b000000000000000000001', []);
  });

  it('downgrades to baseline when admin sets a terminal incomplete status', async () => {
    const sub = makeSubscription({ status: 'active', planId: 'team' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'incomplete' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'developer', 'Bearer service-token', '64b000000000000000000001', []);
  });

  it('re-syncs the current plan tier + add-ons when admin reactivates (status → active)', async () => {
    // canceled (terminal) → active (entitled) crosses the boundary the other way:
    // re-enforce the subscription's CURRENT plan tier + purchased add-ons, mirroring
    // the webhook payment-recovery / reactivate re-upgrade.
    const addons = [{ bundleId: 'seat_pack', quantity: 3 }];
    const sub = makeSubscription({ status: 'canceled', planId: 'team', addons });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindById.mockResolvedValue({ _id: 'team', name: 'Team', tier: 'team', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'active' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockPlanFindById).toHaveBeenCalledWith('team');
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'team', 'Bearer service-token', '64b000000000000000000001', addons);
  });

  it('does NOT sync entitlements for an entitled→entitled status change (guard against over-syncing)', async () => {
    // active → trialing: both are entitlement-worthy, so enforcement is unchanged
    // and no re-sync should fire (avoids churning the quota/platform stores).
    const sub = makeSubscription({ status: 'active', planId: 'pro' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'trialing' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
    // The billing_events row is still written (status did change).
    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'subscription_updated', { status: 'trialing' }, '64b000000000000000000001', 'admin-1',
    );
  });

  it('does NOT sync entitlements when a plan change already handles a reactivation (no double-sync)', async () => {
    // Admin flips canceled→active AND changes the plan: the plan block owns the
    // entitled sync (new tier + add-ons); the status block must NOT re-sync.
    const sub = makeSubscription({ status: 'canceled', planId: 'developer' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', status: 'active' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // Exactly one sync — from the plan block (new tier), not a second from status.
    expect(mockSyncTierToQuotaService).toHaveBeenCalledTimes(1);
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'pro', 'Bearer service-token', '64b000000000000000000001', []);
    // The status-block reactivation branch never looks up the current plan.
    expect(mockPlanFindById).not.toHaveBeenCalled();
  });

  it('updates interval and logs interval_changed event', async () => {
    const sub = makeSubscription({ interval: 'monthly' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'annual' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'interval_changed',
      { oldInterval: 'monthly', newInterval: 'annual' },
      '64b000000000000000000001', 'admin-1',
    );
  });

  it('restarts the period on an interval override, like the self-service PUT (annual -> monthly kept a year-out end)', async () => {
    const sub = makeSubscription({
      interval: 'annual',
      currentPeriodStart: new Date('2026-01-01'),
      currentPeriodEnd: new Date('2027-01-01'),
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'monthly' } });

    const before = Date.now();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(sub.currentPeriodStart.getTime()).toBeGreaterThanOrEqual(before);
    expect((sub as { billingAnchorDay?: number }).billingAnchorDay).toBe(sub.currentPeriodStart.getUTCDate());
    // One month from the restart, not the stale annual end.
    expect(sub.currentPeriodEnd.getTime()).toBeLessThan(before + 32 * 24 * 60 * 60 * 1000);
  });

  it('guards the override save on __v and answers 409 with no side effects when it lost', async () => {
    const sub = makeSubscription({
      planId: 'developer',
      save: jest.fn<AnyFn>().mockRejectedValue(Object.assign(new Error('No matching document found'), { name: 'VersionError' })),
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    const res = mockRes();
    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), res);

    expect(sub.increment).toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 409, expect.stringContaining('changed while the override'), 'CONFLICT');
    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
  });

  it('pushes the new cadence to the provider on an INTERVAL-ONLY override (current plan, new interval)', async () => {
    // No planId: the provider must still be re-priced to `{currentPlan}_{newInterval}`,
    // otherwise it keeps invoicing the old cadence while the record says annual.
    const sub = makeSubscription({ planId: 'team', interval: 'monthly', externalId: 'ext-stripe-4' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'annual' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockUpdateSubscription).toHaveBeenCalledWith('ext-stripe-4', 'team', 'annual');
    expect(sub.interval).toBe('annual');
    expect(sub.save).toHaveBeenCalled();
  });

  it('aborts an interval-only override before save when the provider push fails', async () => {
    const sub = makeSubscription({ planId: 'team', interval: 'monthly', externalId: 'ext-stripe-5' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'annual' } });
    mockUpdateSubscription.mockRejectedValueOnce(new Error('stripe cadence push failed'));

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(sub.save).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
  });

  it('does NOT push to the provider for an unchanged interval with no plan change', async () => {
    const sub = makeSubscription({ planId: 'team', interval: 'monthly', externalId: 'ext-stripe-6' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { interval: 'monthly', cancelAtPeriodEnd: true } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockUpdateSubscription).not.toHaveBeenCalled();
  });

  it('attributes the override to the acting sysadmin (actorId = caller sub)', async () => {
    const sub = makeSubscription({ planId: 'developer' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    // A DIFFERENT admin than the default — proves the actorId is threaded from
    // the request, not hardcoded.
    const req = mockReq({ params: { id: '64b000000000000000000001' }, user: { organizationId: 'org-1', sub: 'sysadmin-42' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockCreateBillingEvent).toHaveBeenCalledWith(
      'org-1', 'plan_changed',
      { oldPlanId: 'developer', newPlanId: 'pro' },
      '64b000000000000000000001', 'sysadmin-42',
    );
  });

  it('prunes a tier-included add-on and removes the provider line item post-save (double-billing fix)', async () => {
    const sub = makeSubscription({
      planId: 'pro',
      interval: 'monthly',
      externalId: 'ext-admin-1',
      addons: [{ bundleId: 'bulk_operations', quantity: 1 }, { bundleId: 'seat_pack', quantity: 2 }],
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'team', name: 'Team', tier: 'team', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'team' } });

    // team bundles in bulk_operations → dropped; the quota pack (seat_pack) is retained.
    const reduced = [{ bundleId: 'seat_pack', quantity: 2 }];
    const pruned = [{ bundleId: 'bulk_operations', features: ['bulk_operations'] }];
    mockApplyTierIncludedAddonPrune.mockImplementationOnce((s: any) => { s.addons = reduced; return pruned; });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect((sub as { addons?: unknown }).addons).toEqual(reduced);
    expect(sub.save).toHaveBeenCalled();
    // Deferred (post-save): the reduced set syncs + the provider removal fires
    // with the pruned bundle, reduced list, and the sub's external id / cadence.
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith('org-1', 'team', 'Bearer service-token', '64b000000000000000000001', reduced);
    expect(mockFinalizePrunedAddons).toHaveBeenCalledWith(
      pruned,
      reduced,
      expect.objectContaining({
        orgId: 'org-1',
        subscriptionId: '64b000000000000000000001',
        interval: 'monthly',
        externalId: 'ext-admin-1',
        actorId: 'admin-1',
      }),
    );
  });

  it('does NOT finalize a prune when subscription.save() rejects (drift guard)', async () => {
    const sub = makeSubscription({
      planId: 'developer',
      addons: [{ bundleId: 'bulk_operations', quantity: 1 }],
      save: jest.fn<() => Promise<void>>().mockRejectedValue(new Error('write conflict')),
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'team', name: 'Team', tier: 'team', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'team' } });
    mockApplyTierIncludedAddonPrune.mockImplementationOnce((s: any) => { s.addons = []; return [{ bundleId: 'bulk_operations', features: ['bulk_operations'] }]; });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    // save() threw → the deferred queue never ran, so no provider removal / trail.
    expect(mockFinalizePrunedAddons).not.toHaveBeenCalled();
  });

  it('fires NO side effects when subscription.save() rejects (drift guard)', async () => {
    const sub = makeSubscription({
      planId: 'developer',
      save: jest.fn<() => Promise<void>>().mockRejectedValue(new Error('write conflict')),
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro', status: 'canceled', interval: 'annual' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    // save() threw -> the error surfaces and NOTHING was pushed to the quota
    // service or the billing_events log (no billing<->quota drift).
    expect(sub.save).toHaveBeenCalled();
    expect(mockSyncTierToQuotaService).not.toHaveBeenCalled();
    expect(mockCreateBillingEvent).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'write conflict');
  });

  it('plan change + terminal status in ONE override syncs ONCE, to the baseline (no same-occurredAt pair)', async () => {
    // Both syncs would carry the row's single updatedAt as occurredAt; consumers
    // drop the not-newer second push, so the plan-tier sync would win and the
    // downgrade would be lost. Only the final (baseline) state may be pushed.
    const sub = makeSubscription({ status: 'active', planId: 'developer', addons: [{ bundleId: 'bulk_operations', quantity: 1 }] });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'enterprise', name: 'Enterprise', tier: 'enterprise', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'enterprise', status: 'canceled' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockApplyPlanTierChange).toHaveBeenCalledWith(sub, expect.anything(), expect.objectContaining({ skipEntitlementSync: true }));
    expect(mockSyncTierToQuotaService).toHaveBeenCalledTimes(1);
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith(expect.any(String), 'developer', 'Bearer service-token', expect.any(String), []);
    expect(mockCreateBillingEvent).toHaveBeenCalledWith(expect.any(String), 'plan_changed', expect.anything(), expect.any(String), expect.anything());
  });

  it('a plan-only override still syncs the new tier from the plan block', async () => {
    const sub = makeSubscription({ status: 'active', planId: 'developer' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockApplyPlanTierChange).toHaveBeenCalledWith(sub, expect.anything(), expect.objectContaining({ skipEntitlementSync: false }));
    expect(mockSyncTierToQuotaService).toHaveBeenCalledWith(expect.any(String), 'pro', expect.any(String), expect.any(String), expect.anything());
  });

  it('mirrors the tier override to the CENTRAL trail with affectedOrgId = target org', async () => {
    // The subscription belongs to ANOTHER org; the sysadmin acts across tenants.
    const sub = makeSubscription({ planId: 'developer', orgId: 'org-target' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' }, user: { organizationId: 'sys-org', sub: 'sysadmin-7' } });
    await handler(req, mockRes());

    expect(mockAuditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'billing.tier.override',
        actorId: 'sysadmin-7',
        affectedOrgId: 'org-target',
        targetId: '64b000000000000000000001',
        details: expect.objectContaining({ toTier: 'pro', fromPlanId: 'developer', toPlanId: 'pro' }),
      }),
    );
  });

  it('never emits card/payment secrets or an account id in the override details', async () => {
    const sub = makeSubscription({
      planId: 'developer',
      orgId: 'org-target',
      externalCustomerId: 'cus_LEAKED',
      stripeCustomerId: 'cus_LEAKED',
      awsAccountId: '123456789012',
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    const [event] = mockAuditRecord.mock.calls[0];
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain('cus_LEAKED');
    expect(serialized).not.toContain('123456789012');
  });

  it('does NOT emit billing.tier.override for a status-only admin change', async () => {
    const sub = makeSubscription({ status: 'active' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'canceled' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockAuditRecord).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'billing.tier.override' }),
    );
  });

  it('does NOT emit the tier override when subscription.save() rejects (drift guard)', async () => {
    const sub = makeSubscription({
      planId: 'developer',
      save: jest.fn<() => Promise<void>>().mockRejectedValue(new Error('write conflict')),
    });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('returns 404 when subscription not found', async () => {
    mockSubscriptionFindById.mockResolvedValue(null);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    const req = mockReq({ params: { id: '64b0000000000000000000ff' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Subscription not found', 'NOT_FOUND');
  });

  it('answers 404 for a malformed subscription id without querying (a cast error was a 500)', async () => {
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });
    const res = mockRes();
    await handler(mockReq({ params: { id: 'not-an-object-id' } }), res);

    expect(mockSubscriptionFindById).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Subscription not found', 'NOT_FOUND');
  });

  it('returns 404 when new plan not found', async () => {
    const sub = makeSubscription();
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue(null);
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'nonexistent' } });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 404, 'Plan not found', 'NOT_FOUND');
  });

  it('returns validation error on bad body', async () => {
    mockValidateBody.mockReturnValue({ ok: false, error: 'Invalid field' });

    const req = mockReq({ params: { id: '64b000000000000000000001' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSendBadRequest).toHaveBeenCalledWith(res, 'Invalid field', 'VALIDATION_ERROR');
  });

  it('REGRESSION: the update response names the NEW plan and tier after a plan change', async () => {
    const sub = makeSubscription({ planId: 'developer' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindOne.mockResolvedValue({ _id: 'pro', name: 'Pro', tier: 'pro', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { planId: 'pro' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockBuildSubscriptionResponse).toHaveBeenLastCalledWith(sub, 'Pro', 'pro');
  });

  it('REGRESSION: a status-only update response reads the CURRENT plan for its name and tier', async () => {
    const sub = makeSubscription({ status: 'active', planId: 'team' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindById.mockResolvedValue({ _id: 'team', name: 'Team', tier: 'team', isActive: true });
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'trialing' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockPlanFindById).toHaveBeenCalledWith('team');
    expect(mockBuildSubscriptionResponse).toHaveBeenLastCalledWith(sub, 'Team', 'team');
  });

  it('REGRESSION: an update response for a subscription whose plan is gone shows the plan id', async () => {
    const sub = makeSubscription({ status: 'active', planId: 'ghost-plan' });
    mockSubscriptionFindById.mockResolvedValue(sub);
    mockPlanFindById.mockResolvedValue(null);
    mockValidateBody.mockReturnValue({ ok: true, value: { status: 'trialing' } });

    await handler(mockReq({ params: { id: '64b000000000000000000001' } }), mockRes());

    expect(mockBuildSubscriptionResponse).toHaveBeenLastCalledWith(sub, 'ghost-plan', undefined);
  });
});

describe('GET /subscriptions/by-org/:orgId/billable (org-move guard)', () => {
  const handler = getHandler('get', '/subscriptions/by-org/:orgId/billable');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
  });

  it('reports a billable subscription across every manageable status', async () => {
    mockSubscriptionExists.mockResolvedValue({ _id: '64b000000000000000000001' });
    const res = mockRes();
    await handler(mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'svc' } }), res);
    expect(mockSubscriptionExists).toHaveBeenCalledWith({ orgId: 'org-9', status: { $in: ['active', 'trialing', 'past_due'] } });
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, { billable: true });
  });

  it('reports none when the org has no manageable subscription', async () => {
    mockSubscriptionExists.mockResolvedValue(null);
    const res = mockRes();
    await handler(mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'svc' } }), res);
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, { billable: false });
  });
});

describe('DELETE /subscriptions/by-org/:orgId (admin Purge)', () => {
  const handler = getHandler('delete', '/subscriptions/by-org/:orgId');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
    mockSubscriptionDeleteMany.mockResolvedValue({ deletedCount: 1 });
    mockSubscriptionDistinct.mockResolvedValue([]);
    mockBillingEventDeleteMany.mockResolvedValue({ deletedCount: 2 });
  });

  it('mirrors each removed subscription to the CENTRAL audit trail (no secrets)', async () => {
    const sub = makeSubscription({
      _id: { toString: () => 'sub-9' },
      orgId: 'org-9',
      externalCustomerId: 'cus_LEAKED',
      stripeCustomerId: 'cus_LEAKED',
    });
    mockSubscriptionFind.mockReturnValue({ limit: jest.fn<AnyFn>().mockResolvedValue([sub]) });
    mockCancelSubscription.mockResolvedValue(undefined);

    // The handler uses the :orgId param + req.user.sub (a sysadmin / service caller).
    const req = mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } });
    await handler(req, mockRes());

    expect(mockAuditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'billing.subscription.delete',
        actorId: 'sysadmin-1',
        orgId: 'org-9',
        targetId: 'sub-9',
        details: expect.objectContaining({ planId: 'pro', orgId: 'org-9' }),
      }),
    );
    const [event] = mockAuditRecord.mock.calls[0];
    expect(JSON.stringify(event)).not.toContain('cus_LEAKED');
  });

  it('looks up every NON-TERMINAL subscription (incomplete included), not just active, for the provider-cancel sweep', async () => {
    mockSubscriptionFind.mockReturnValue({ limit: jest.fn<AnyFn>().mockResolvedValue([]) });
    const req = mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } });
    await handler(req, mockRes());

    expect(mockSubscriptionFind).toHaveBeenCalledWith({ orgId: 'org-9', status: { $nin: ['canceled'] } });
  });

  it('cancels an INCOMPLETE sub IMMEDIATELY at the provider on Purge (not at period end, not dropped uncancelled)', async () => {
    const incomplete = makeSubscription({
      _id: { toString: () => 'sub-inc' }, orgId: 'org-9', status: 'incomplete', externalId: 'ext-inc-1',
    });
    mockSubscriptionFind.mockReturnValue({ limit: jest.fn<AnyFn>().mockResolvedValue([incomplete]) });
    mockCancelSubscription.mockResolvedValue(undefined);
    const req = mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } });
    await handler(req, mockRes());

    expect(mockCancelSubscription).toHaveBeenCalledWith('ext-inc-1');
    expect(mockCancelAtPeriodEnd).not.toHaveBeenCalled();
    expect(mockSubscriptionDeleteMany).toHaveBeenCalledWith({
      orgId: 'org-9',
      $or: [{ status: { $in: ['canceled'] } }, { _id: { $in: [incomplete._id] } }],
    });
  });

  it('provider-cancels a trialing sub before the local cascade (live externalId would keep billing otherwise)', async () => {
    // A trialing row carries a live externalId at the provider. Before the fix
    // the sweep matched only status:'active', so deleteMany wiped the local row
    // while the provider kept billing with nothing left to reconcile.
    const trialing = makeSubscription({
      _id: { toString: () => 'sub-trial' },
      orgId: 'org-9',
      status: 'trialing',
      externalId: 'ext-trial-1',
    });
    mockSubscriptionFind.mockReturnValue({ limit: jest.fn<AnyFn>().mockResolvedValue([trialing]) });
    mockCancelSubscription.mockResolvedValue(undefined);

    const req = mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } });
    await handler(req, mockRes());

    expect(mockCancelSubscription).toHaveBeenCalledWith('ext-trial-1');
    expect(mockSubscriptionDeleteMany).toHaveBeenCalledWith({
      orgId: 'org-9',
      $or: [{ status: { $in: ['canceled'] } }, { _id: { $in: [trialing._id] } }],
    });
  });

  it('KEEPS a subscription whose provider cancel failed, and reports it as retained', async () => {
    // Dropping it anyway would wipe the only record of the provider's
    // externalId while the provider kept billing. Kept, the next Purge (or the
    // next delivery of the cascade leg) cancels it again.
    const trialing = makeSubscription({
      _id: { toString: () => 'sub-trial' },
      orgId: 'org-9',
      status: 'trialing',
      externalId: 'ext-trial-1',
    });
    mockSubscriptionFind.mockReturnValue({ limit: jest.fn<AnyFn>().mockResolvedValue([trialing]) });
    mockCancelSubscription.mockRejectedValue(new Error('provider down'));
    mockSubscriptionDeleteMany.mockResolvedValue({ deletedCount: 0 });
    mockSubscriptionDistinct.mockResolvedValue(['sub-trial']);

    const req = mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } });
    const res = mockRes();
    await handler(req, res);

    expect(mockSubscriptionDeleteMany).toHaveBeenCalledWith({
      orgId: 'org-9',
      $or: [{ status: { $in: ['canceled'] } }, { _id: { $in: [] } }],
    });
    // Its own events stay with it.
    expect(mockBillingEventDeleteMany).toHaveBeenCalledWith({ orgId: 'org-9', subscriptionId: { $nin: ['sub-trial'] } });
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, { deleted: 0, events: 2, retained: 1 });
    // Nothing was removed, so no removal is mirrored to the audit trail.
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('answers the counts it removed (nothing retained)', async () => {
    mockSubscriptionFind.mockReturnValue({ limit: jest.fn<AnyFn>().mockResolvedValue([]) });
    const req = mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } });
    const res = mockRes();
    await handler(req, res);
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, { deleted: 1, events: 2, retained: 0 });
  });

  it('400s without an org id', async () => {
    const res = mockRes();
    await handler(mockReq({ params: {}, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } }), res);
    expect(mockSendError).toHaveBeenCalledWith(res, 400, 'orgId is required', expect.anything());
    expect(mockSubscriptionDeleteMany).not.toHaveBeenCalled();
  });
});

describe('DELETE /subscriptions/by-org/:orgId — server-side step-up', () => {
  // The cascade no longer calls this route (it has its own internal contract),
  // so the step-up is unconditional: only a person reaches it.
  const stepUpLayer = (): ((req: any, res: any, next: (err?: unknown) => void) => void) => {
    const layer = (router as any).stack.find((l: any) => l.route?.path === '/subscriptions/by-org/:orgId' && l.route?.methods?.delete);
    const gate = layer.route.stack.find((l: any) => l.handle === stepUpStandIn);
    if (!gate) throw new Error('DELETE /subscriptions/by-org/:orgId carries no step-up');
    return gate.handle;
  };
  const run = async (req: any) => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    stepUpLayer()(req, res, next);
    await new Promise((r) => setImmediate(r));
    return { res, next };
  };

  it('refuses a USER without a step-up token', async () => {
    const { res, next } = await run(mockReq({ params: { orgId: 'org-9' }, user: { organizationId: 'sys-org', sub: 'sysadmin-1' } }));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('admits a USER who stepped up', async () => {
    const { res, next } = await run(mockReq({
      params: { orgId: 'org-9' },
      headers: { 'authorization': 'Bearer tok', 'x-step-up-token': 'valid-step-up' },
      user: { organizationId: 'sys-org', sub: 'sysadmin-1' },
    }));
    expect(next).toHaveBeenCalledWith();
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('GET /admin/events', () => {
  const handler = getHandler('get', '/admin/events');

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSystemAdmin.mockReturnValue(true);
  });

  it('lists billing events', async () => {
    const events = [{
      _id: { toString: () => 'evt-1' },
      orgId: 'org-1',
      subscriptionId: '64b000000000000000000001',
      type: 'plan_changed',
      details: {},
      createdAt: new Date('2026-03-01'),
    }];
    mockBillingEventFind.mockReturnValue({
      sort: jest.fn<AnyFn>().mockReturnValue({
        skip: jest.fn<AnyFn>().mockReturnValue({
          limit: jest.fn<AnyFn>().mockReturnValue({
            lean: jest.fn<AnyFn>().mockResolvedValue(events),
          }),
        }),
      }),
    });
    mockBillingEventCountDocuments.mockResolvedValue(1);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      events: expect.any(Array),
      total: 1,
    }));
  });

  it('returns 500 on database error', async () => {
    mockBillingEventFind.mockReturnValue({
      sort: jest.fn<AnyFn>().mockReturnValue({
        skip: jest.fn<AnyFn>().mockReturnValue({
          limit: jest.fn<AnyFn>().mockReturnValue({
            lean: jest.fn<AnyFn>().mockRejectedValue(new Error('DB error')),
          }),
        }),
      }),
    });
    mockBillingEventCountDocuments.mockResolvedValue(0);

    const req = mockReq();
    const res = mockRes();
    await handler(req, res);

    expect(mockSendError).toHaveBeenCalledWith(res, 500, 'DB error');
  });
});

describe('GET /events (customer-scoped, billing:read)', () => {
  const handler = getHandler('get', '/events');

  it('lists ONLY the caller\'s own org events (never a cross-org ?orgId)', async () => {
    const leanFn = jest.fn<AnyFn>().mockResolvedValue([{
      _id: { toString: () => 'evt-9' },
      orgId: 'org-1',
      subscriptionId: '64b000000000000000000001',
      type: 'credit_consumed',
      actorId: 'system',
      details: { consumedCents: 2000 },
      createdAt: new Date('2026-07-29'),
    }]);
    mockBillingEventFind.mockReturnValue({ sort: () => ({ skip: () => ({ limit: () => ({ lean: leanFn }) }) }) });
    mockBillingEventCountDocuments.mockResolvedValue(1);

    // A caller trying to widen scope via ?orgId must be ignored — always own org.
    await handler(mockReq({ query: { orgId: 'org-victim' } }), mockRes());

    expect(mockBillingEventFind).toHaveBeenCalledWith({ orgId: 'org-1' });
    expect(mockBillingEventCountDocuments).toHaveBeenCalledWith({ orgId: 'org-1' });
    expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, expect.objectContaining({ total: 1 }));
  });
});

// A negotiated floor is multiplied by the interval's months (10 for annual) and
// by a volume factor before it is billed, so the stored figure has to be one
// that arithmetic stays exact on. `Number.isInteger(1e300)` is TRUE, so the
// only bound the route had let a fat-fingered or hostile value through to an
// invoice line that is no longer a whole number of cents.
describe('PUT /admin/subscriptions/:id/support-floor — amount bounds', () => {
  const handler = getHandler('put', '/admin/subscriptions/:id/support-floor');
  const ID = '64b000000000000000000001';

  beforeEach(() => {
    jest.clearAllMocks();
    mockSubscriptionFindById.mockResolvedValue(makeSubscription());
  });

  it.each([
    ['an unsafe integer floor', { seats: 100, floorCents: 1e300 }],
    ['a floor above the agreement ceiling', { seats: 100, floorCents: 1_000_000_001 }],
    ['an unsafe integer seat count', { seats: 2 ** 60, floorCents: 50_000 }],
    ['a NaN floor', { seats: 100, floorCents: Number.NaN }],
    ['a negative floor', { seats: 100, floorCents: -1 }],
  ])('refuses %s with 400 and writes nothing', async (_label, body) => {
    const res = mockRes();
    await handler(mockReq({ params: { id: ID }, body }), res);
    expect(mockSendBadRequest).toHaveBeenCalled();
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('accepts a whole-cent floor at the ceiling and records it', async () => {
    const res = mockRes();
    await handler(mockReq({ params: { id: ID }, body: { seats: 100, floorCents: 1_000_000_000 } }), res);
    expect(mockSendBadRequest).not.toHaveBeenCalled();
    expect(mockSendSuccess).toHaveBeenCalledWith(res, 200, expect.objectContaining({
      supportFloorOverride: expect.objectContaining({ floorCents: 1_000_000_000, seats: 100 }),
    }));
  });
});
