// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Paid-signup billing provisioning + reconcile (billing-provision.ts).
 *
 * Closes the fail-open gap: a paid-plan signup during a billing outage must NOT
 * silently stay developer-tier with no subscription. On persistent failure the
 * new org gets a durable `pendingBillingPlanId` marker; a reconcile pass retries
 * marked orgs and clears the marker on success.
 *
 * The billing HTTP client (createSafeClient), the marker persistence
 * (authService), the metrics counters, and config are all mocked — what we
 * assert is the ORCHESTRATION: retry-then-mark, mark-clears-on-success,
 * reconcile-retries-and-clears, and the billing-disabled no-op.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockPost = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockCreateSafeClient = jest.fn(() => ({ post: mockPost }));

const mockSetPending = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockClearPending = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockListPending = jest.fn<(...a: unknown[]) => Promise<Array<{ orgId: string; planId: string }>>>();

const mockIncCounter = jest.fn<AnyFn>();

const mockServiceAuthHeader = jest.fn<(...a: unknown[]) => string>(() => 'Bearer service-token');

// One captured logger: billing-provision creates it at module load.
const mockLogger = { info: jest.fn<AnyFn>(), warn: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), debug: jest.fn<AnyFn>() };
const SYSTEM_ORG = '000000000000000000000001';

// Mutable billing config so a single suite can flip `enabled` per-test.
const billingConfig = {
  enabled: true,
  serviceHost: 'billing',
  servicePort: 3000,
  serviceTimeoutMs: 5000,
  provisionRetryAttempts: 3,
  provisionRetryBaseMs: 0, // 0 → retries don't actually sleep in tests
  reconcileIntervalMs: 300000,
  reconcileBatchSize: 50,
  reconcileJitterMs: 0, // 0 → reconcile jitter doesn't actually sleep in tests
};

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  createSafeClient: (...a: unknown[]) => mockCreateSafeClient(...(a as [])),
  getServiceAuthHeader: (...a: unknown[]) => mockServiceAuthHeader(...a),
  createLogger: () => mockLogger,
}));

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ billing: billingConfig, audit: { retentionDays: 90 } }));

const mockRecordAuditEvent = jest.fn();
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ recordAuditEvent: (...a: unknown[]) => mockRecordAuditEvent(...a) }));

jest.unstable_mockModule('../src/observability/metrics.js', () => ({
  incCounter: (...a: unknown[]) => mockIncCounter(...a),
}));

jest.unstable_mockModule('../src/services/auth-service.js', () => ({
  authService: {
    setPendingBillingPlan: (...a: unknown[]) => mockSetPending(...a),
    clearPendingBillingPlan: (...a: unknown[]) => mockClearPending(...a),
    listPendingBillingOrgs: (...a: unknown[]) => mockListPending(...a),
  },
}));

jest.unstable_mockModule('../src/utils/leader-lock.js', () => ({ runWithLeaderLock: (_key: string, _ttlMs: number, fn: () => Promise<unknown>) => fn().then(() => true) }));

const { provisionBillingSubscription, reconcilePendingBillingSubscriptions } =
  await import('../src/services/billing-provision.js');

beforeEach(() => {
  jest.clearAllMocks();
  billingConfig.enabled = true;
  billingConfig.provisionRetryAttempts = 3;
  billingConfig.provisionRetryBaseMs = 0;
  billingConfig.reconcileBatchSize = 50;
  billingConfig.reconcileJitterMs = 0;
  mockSetPending.mockResolvedValue(undefined);
  mockClearPending.mockResolvedValue(undefined);
  mockListPending.mockResolvedValue([]);
});

// createSafeClient never throws: a transport failure resolves null and an HTTP
// error resolves with its status — the mocks mirror that.
const CREATED = { statusCode: 201, body: {} };
/** A billing error answer, shaped like api-core's sendError body. */
const refusal = (statusCode: number, code: string, message = 'refused') => ({ statusCode, body: { success: false, statusCode, message, code } });
const ALREADY_SUBSCRIBED = refusal(409, 'DUPLICATE_ENTRY', 'Organization already has a subscription. Use PUT to change plans.');
const auditResults = () => mockRecordAuditEvent.mock.calls.map((c) => ((c[0] as { details: { result: string } }).details.result));

describe('provisionBillingSubscription (paid-signup)', () => {
  it('treats an HTTP error response as a failure — retries, then marks the org', async () => {
    mockPost.mockResolvedValue({ statusCode: 500, body: {} });

    await provisionBillingSubscription('org-http', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(mockSetPending).toHaveBeenCalledWith('org-http', 'pro');
    expect(mockIncCounter).not.toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'success' });
  });

  it('provisions on the first attempt — no marker set, success counter', async () => {
    mockPost.mockResolvedValueOnce(CREATED);

    await provisionBillingSubscription('org-1', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(1);
    // POST carries the requested plan + a monthly interval.
    expect((mockPost.mock.calls[0] as any)[0]).toBe('/billing/subscriptions');
    expect((mockPost.mock.calls[0] as any)[1]).toMatchObject({ planId: 'pro', interval: 'monthly' });
    // The service token MUST claim `billing:manage`. The target route is behind
    // `requirePermission('billing:manage')` and a bare service token is
    // least-privilege `role: 'member'` with no permission claims — drop this and
    // every provisioning POST 403s.
    expect(mockServiceAuthHeader).toHaveBeenCalledWith(
      expect.objectContaining({ serviceName: 'platform', role: 'member', permissions: ['billing:manage'] }),
    );
    // No pending marker on success; success counter emitted.
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'success' });
  });

  it('retries transient failures then succeeds without marking', async () => {
    mockPost.mockResolvedValueOnce(null).mockResolvedValueOnce(CREATED);

    await provisionBillingSubscription('org-2', 'team');

    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'success' });
  });

  it('persists the durable marker after ALL attempts fail (registration still succeeds)', async () => {
    mockPost.mockResolvedValue(null);

    // Never throws — registration must not fail because billing is down.
    await expect(provisionBillingSubscription('org-3', 'enterprise')).resolves.toBeUndefined();

    // Exhausted the configured attempts, then marked the org for reconcile.
    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(mockSetPending).toHaveBeenCalledWith('org-3', 'enterprise');
    expect(mockClearPending).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'deferred' });
  });

  it('never bills the system org: no POST, no marker', async () => {
    await provisionBillingSubscription(SYSTEM_ORG, 'developer');

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockSetPending).not.toHaveBeenCalled();
  });

  it('an existing subscription (409 DUPLICATE_ENTRY) is success: no retry, no marker', async () => {
    mockPost.mockResolvedValue(ALREADY_SUBSCRIBED);

    await provisionBillingSubscription('org-dup', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'already_subscribed' });
    expect(auditResults()).toEqual(['already_subscribed']);
  });

  it.each([
    ['plan not found', refusal(404, 'NOT_FOUND', 'Plan not found')],
    ['validation', refusal(400, 'VALIDATION_ERROR')],
    ['Marketplace-billed', refusal(409, 'CONFLICT', 'Subscriptions are provisioned through AWS Marketplace.')],
    ['forbidden', refusal(403, 'FORBIDDEN')],
  ])('a permanent refusal at signup (%s) is not retried and sets no marker', async (_name, answer) => {
    mockPost.mockResolvedValue(answer);

    await provisionBillingSubscription('org-refused', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'refused' });
    expect(auditResults()).toEqual(['refused']);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error.mock.calls[0]![1]).toMatchObject({ orgId: 'org-refused', planId: 'pro', status: answer.statusCode, code: answer.body.code });
  });

  it.each([
    ['429', { statusCode: 429, body: {} }],
    ['408', { statusCode: 408, body: {} }],
    ['5xx', { statusCode: 502, body: {} }],
    ['unreachable', null],
  ])('a transient failure at signup (%s) retries, then marks the org', async (_name, answer) => {
    mockPost.mockResolvedValue(answer);

    await provisionBillingSubscription('org-transient', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(mockSetPending).toHaveBeenCalledWith('org-transient', 'pro');
  });

  it('does NOT provision or mark when billing is disabled', async () => {
    billingConfig.enabled = false;

    await provisionBillingSubscription('org-4', 'pro');

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockClearPending).not.toHaveBeenCalled();
  });
});

describe('reconcilePendingBillingSubscriptions', () => {
  it('retries a marked org and clears the marker on success', async () => {
    mockListPending.mockResolvedValue([{ orgId: 'org-5', planId: 'pro' }]);
    mockPost.mockResolvedValueOnce(CREATED);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockClearPending).toHaveBeenCalledWith('org-5');
    expect(summary).toEqual({ scanned: 1, reconciled: 1, refused: 0, cleared: 0, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'success' });
  });

  it('leaves the marker in place when billing is still unavailable', async () => {
    mockListPending.mockResolvedValue([{ orgId: 'org-6', planId: 'team' }]);
    mockPost.mockResolvedValue({ statusCode: 503, body: {} });

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 0, stillPending: 1 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'still_pending' });
  });

  it('clears a pending marker on the system org without calling billing (it is never billed)', async () => {
    mockListPending.mockResolvedValue([{ orgId: SYSTEM_ORG, planId: 'developer' }]);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockClearPending).toHaveBeenCalledWith(SYSTEM_ORG);
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 1, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'system_org' });
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('an existing subscription (409 DUPLICATE_ENTRY) clears the marker as reconciled', async () => {
    mockListPending.mockResolvedValue([{ orgId: 'org-dup', planId: 'pro' }]);
    mockPost.mockResolvedValue(ALREADY_SUBSCRIBED);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).toHaveBeenCalledWith('org-dup');
    expect(summary).toEqual({ scanned: 1, reconciled: 1, refused: 0, cleared: 0, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'already_subscribed' });
    expect(auditResults()).toEqual(['already_subscribed']);
  });

  it.each([
    ['plan not found', refusal(404, 'NOT_FOUND', 'Plan not found')],
    ['validation', refusal(400, 'VALIDATION_ERROR')],
    ['Marketplace-billed', refusal(409, 'CONFLICT', 'Subscriptions are provisioned through AWS Marketplace.')],
  ])('a permanent refusal (%s) clears the marker as refused — one error, audited, counted', async (_name, answer) => {
    mockListPending.mockResolvedValue([{ orgId: 'org-refused', planId: 'pro' }]);
    mockPost.mockResolvedValue(answer);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).toHaveBeenCalledWith('org-refused');
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 1, cleared: 0, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'refused' });
    expect(auditResults()).toEqual(['refused']);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error.mock.calls[0]![1]).toMatchObject({ orgId: 'org-refused', planId: 'pro', status: answer.statusCode, code: answer.body.code });
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['429', { statusCode: 429, body: {} }, 429],
    ['5xx', refusal(503, 'SERVICE_UNAVAILABLE'), 503],
    ['unreachable', null, undefined],
  ])('a transient failure (%s) keeps the marker, and the warning carries status and code', async (_name, answer, status) => {
    mockListPending.mockResolvedValue([{ orgId: 'org-t', planId: 'pro' }]);
    mockPost.mockResolvedValue(answer);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 0, stillPending: 1 });
    const warn = mockLogger.warn.mock.calls.find((c) => c[0] === 'Billing reconcile attempt failed');
    expect(warn?.[1]).toMatchObject({ orgId: 'org-t', planId: 'pro', status, error: expect.any(String) });
    expect(warn?.[1]).toHaveProperty('code');
  });

  it('no-ops (no scan) when billing is disabled', async () => {
    billingConfig.enabled = false;

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockListPending).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 0, reconciled: 0, refused: 0, cleared: 0, stillPending: 0 });
  });

  it('is a cheap no-op when no orgs carry a marker', async () => {
    mockListPending.mockResolvedValue([]);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 0, reconciled: 0, refused: 0, cleared: 0, stillPending: 0 });
  });

  it('bounds the pass by requesting only reconcileBatchSize orgs (oldest-first)', async () => {
    billingConfig.reconcileBatchSize = 25;
    mockListPending.mockResolvedValue([]);

    await reconcilePendingBillingSubscriptions();

    // The batch cap is threaded into the (ordered, limited) marker query so a
    // single pass can't walk an unbounded backlog and overlap the next interval.
    expect(mockListPending).toHaveBeenCalledWith(25);
  });

  it('makes a SINGLE billing attempt per org per pass (the interval is the retry loop)', async () => {
    // Even with 3 provision retries configured, a FAILED reconcile attempt must
    // not retry/backoff inside the pass — that serialized the batch and let a
    // pass overlap the next interval. One POST, then leave the marker.
    billingConfig.provisionRetryAttempts = 3;
    mockListPending.mockResolvedValue([{ orgId: 'org-7', planId: 'pro' }]);
    mockPost.mockResolvedValue(null);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockClearPending).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 0, stillPending: 1 });
  });
});
