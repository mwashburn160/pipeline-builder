// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Paid-signup billing provisioning + reconcile (billing-provision.ts).
 *
 * A paid-plan signup during a billing outage must NOT silently stay
 * developer-tier: on a retryable failure the new org gets a durable marker, and
 * the reconcile pass retries it. A request that can never succeed is not
 * retried forever — but a PLATFORM misconfiguration (401/403) is not the org's
 * fault and must never cost it its paid plan.
 *
 * The billing HTTP client, the marker persistence (authService), the admin
 * notice, the metrics and config are all mocked — what we assert is the
 * ORCHESTRATION.
 */

import { createHash } from 'node:crypto';
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockPost = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockCreateSafeClient = jest.fn(() => ({ post: mockPost }));

const mockSetPending = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockClearPending = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockRecordAttempt = jest.fn<(...a: unknown[]) => Promise<void>>();
type Pending = { orgId: string; planId: string; firstAttemptAt: Date; attempts: number; isTeam: boolean };
const mockListPending = jest.fn<(...a: unknown[]) => Promise<Pending[]>>();
const mockStats = jest.fn<() => Promise<{ count: number; oldestFirstAttemptAt: Date | null }>>();
const mockIsTeam = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockRecordRefused = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockClearRefused = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockNotify = jest.fn<(...a: unknown[]) => Promise<boolean>>();

const mockIncCounter = jest.fn<AnyFn>();
const mockSetGauge = jest.fn<AnyFn>();

const mockServiceAuthHeader = jest.fn<(...a: unknown[]) => string>(() => 'Bearer service-token');

// One captured logger: billing-provision creates it at module load.
const mockLogger = { info: jest.fn<AnyFn>(), warn: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), debug: jest.fn<AnyFn>() };
const SYSTEM_ORG = '000000000000000000000001';
const HOUR = 60 * 60 * 1000;

// Mutable billing config so a single suite can flip fields per-test.
const billingConfig = {
  enabled: true,
  provider: 'stub' as 'stub' | 'stripe' | 'aws-marketplace',
  serviceHost: 'billing',
  servicePort: 3000,
  serviceTimeoutMs: 5000,
  provisionRetryAttempts: 3,
  provisionRetryBaseMs: 0, // 0 → retries don't actually sleep in tests
  reconcileIntervalMs: 300000,
  reconcileBatchSize: 50,
  reconcileJitterMs: 0, // 0 → reconcile jitter doesn't actually sleep in tests
  planNotFoundRetryMs: 24 * HOUR,
};

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  createSafeClient: (...a: unknown[]) => mockCreateSafeClient(...(a as [])),
  getServiceAuthHeader: (...a: unknown[]) => mockServiceAuthHeader(...a),
  createLogger: () => mockLogger,
}));

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ billing: billingConfig, audit: { retentionDays: 90 } }));

const mockRecordAuditEvent = jest.fn();
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ recordAuditEvent: (...a: unknown[]) => mockRecordAuditEvent(...a) }));

jest.unstable_mockModule('../src/helpers/billing-setup-notice.js', () => ({
  notifyBillingSetupRefused: (...a: unknown[]) => mockNotify(...a),
}));

jest.unstable_mockModule('../src/observability/metrics.js', () => ({
  incCounter: (...a: unknown[]) => mockIncCounter(...a),
  setGauge: (...a: unknown[]) => mockSetGauge(...a),
}));

jest.unstable_mockModule('../src/services/auth-service.js', () => ({
  authService: {
    setPendingBillingPlan: (...a: unknown[]) => mockSetPending(...a),
    clearPendingBillingPlan: (...a: unknown[]) => mockClearPending(...a),
    recordPendingBillingAttempt: (...a: unknown[]) => mockRecordAttempt(...a),
    listPendingBillingOrgs: (...a: unknown[]) => mockListPending(...a),
    pendingBillingStats: () => mockStats(),
    isTeamOrg: (...a: unknown[]) => mockIsTeam(...a),
    recordBillingSetupRefused: (...a: unknown[]) => mockRecordRefused(...a),
    clearBillingSetupRefused: (...a: unknown[]) => mockClearRefused(...a),
  },
}));

const { provisionBillingSubscription, reconcilePendingBillingSubscriptions, billingIdempotencyKey, seedBillingProvisionMetrics } =
  await import('../src/services/billing-provision.js');

beforeEach(() => {
  jest.clearAllMocks();
  billingConfig.enabled = true;
  billingConfig.provider = 'stub';
  billingConfig.provisionRetryAttempts = 3;
  billingConfig.provisionRetryBaseMs = 0;
  billingConfig.reconcileBatchSize = 50;
  billingConfig.reconcileJitterMs = 0;
  billingConfig.planNotFoundRetryMs = 24 * HOUR;
  mockSetPending.mockResolvedValue(undefined);
  mockClearPending.mockResolvedValue(undefined);
  mockRecordAttempt.mockResolvedValue(undefined);
  mockListPending.mockResolvedValue([]);
  mockStats.mockResolvedValue({ count: 0, oldestFirstAttemptAt: null });
  mockIsTeam.mockResolvedValue(false);
  mockRecordRefused.mockResolvedValue(undefined);
  mockClearRefused.mockResolvedValue(undefined);
  mockNotify.mockResolvedValue(true);
});

// createSafeClient never throws: a transport failure resolves null and an HTTP
// error resolves with its status — the mocks mirror that.
const CREATED = { statusCode: 201, body: {} };
/** A billing error answer, shaped like api-core's sendError body. */
const refusal = (statusCode: number, code: string, message = 'refused') => ({ statusCode, body: { success: false, statusCode, message, code } });
const ALREADY_SUBSCRIBED = refusal(409, 'DUPLICATE_ENTRY', 'Organization already has a subscription. Use PUT to change plans.');
const PLAN_NOT_FOUND = refusal(404, 'NOT_FOUND', 'Plan not found');
const auditResults = () => mockRecordAuditEvent.mock.calls.map((c) => ((c[0] as { details: { result: string } }).details.result));
const headersOf = (call: number) => ((mockPost.mock.calls[call] as unknown[])[2] as { headers: Record<string, string> }).headers;
const pending = (over: Partial<Pending> = {}): Pending => ({ orgId: 'org-p', planId: 'pro', firstAttemptAt: new Date(Date.now() - HOUR), attempts: 3, isTeam: false, ...over });

describe('provisionBillingSubscription (paid-signup)', () => {
  it('provisions on the first attempt — no marker, success counter, a stale refusal record cleared', async () => {
    mockPost.mockResolvedValueOnce(CREATED);

    await provisionBillingSubscription('org-1', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect((mockPost.mock.calls[0] as any)[0]).toBe('/billing/subscriptions');
    expect((mockPost.mock.calls[0] as any)[1]).toMatchObject({ planId: 'pro', interval: 'monthly' });
    // The service token MUST claim `billing:manage` (the route requires it).
    expect(mockServiceAuthHeader).toHaveBeenCalledWith(
      expect.objectContaining({ serviceName: 'platform', role: 'member', permissions: ['billing:manage'] }),
    );
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockClearRefused).toHaveBeenCalledWith('org-1');
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'success' });
  });

  it('sends one Idempotency-Key, the same on every retry, derived from org + plan + first attempt', async () => {
    mockPost.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(CREATED);

    await provisionBillingSubscription('org-k', 'pro');

    const keys = [0, 1, 2].map((i) => headersOf(i)['Idempotency-Key']);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^pbp-[0-9a-f]{40}$/);
  });

  it('retries transient failures, then marks the org with its first attempt time and the attempts made', async () => {
    mockPost.mockResolvedValue({ statusCode: 502, body: {} });
    const before = Date.now();

    await expect(provisionBillingSubscription('org-3', 'enterprise')).resolves.toBeUndefined();

    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(mockSetPending).toHaveBeenCalledWith('org-3', 'enterprise', { firstAttemptAt: expect.any(Date), attempts: 3 });
    const first = (mockSetPending.mock.calls[0]![2] as { firstAttemptAt: Date }).firstAttemptAt;
    expect(first.getTime()).toBeGreaterThanOrEqual(before);
    // The marker's first attempt is the one the key was derived from, so the
    // reconcile pass resends the SAME key.
    expect(headersOf(0)['Idempotency-Key']).toBe(billingIdempotencyKey('org-3', 'enterprise', first));
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'deferred' });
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
    expect(mockSetPending).toHaveBeenCalledWith('org-transient', 'pro', expect.objectContaining({ attempts: 3 }));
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
    ['401', refusal(401, 'UNAUTHORIZED')],
    ['403', refusal(403, 'FORBIDDEN')],
  ])('%s is a PLATFORM misconfiguration, never the org\'s refusal: marker kept, error logged, auth_error', async (_name, answer) => {
    mockPost.mockResolvedValue(answer);

    await provisionBillingSubscription('org-auth', 'pro');

    // Retrying in-process cannot fix a credential — one attempt, then the marker.
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockSetPending).toHaveBeenCalledWith('org-auth', 'pro', expect.objectContaining({ attempts: 1 }));
    expect(mockRecordRefused).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'auth_error' });
    expect(mockIncCounter).not.toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'refused' });
    expect(mockLogger.error.mock.calls[0]![1]).toMatchObject({ orgId: 'org-auth', status: answer.statusCode, code: answer.body.code });
  });

  it('404 plan-not-found at signup is not refused yet: the org is marked for the 24h retry window', async () => {
    mockPost.mockResolvedValue(PLAN_NOT_FOUND);

    await provisionBillingSubscription('org-404', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockSetPending).toHaveBeenCalledWith('org-404', 'pro', expect.objectContaining({ attempts: 1 }));
    expect(mockRecordRefused).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'deferred' });
  });

  it.each([
    ['validation', refusal(400, 'VALIDATION_ERROR')],
    ['Marketplace-billed', refusal(409, 'CONFLICT', 'Subscriptions are provisioned through AWS Marketplace.')],
  ])('a permanent refusal at signup (%s): no marker, recorded on the org, admins notified', async (_name, answer) => {
    mockPost.mockResolvedValue(answer);

    await provisionBillingSubscription('org-refused', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockRecordRefused).toHaveBeenCalledWith('org-refused', answer.body.code);
    expect(mockNotify).toHaveBeenCalledWith('org-refused', { planId: 'pro', reason: answer.body.code });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'refused' });
    expect(auditResults()).toEqual(['refused']);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error.mock.calls[0]![1]).toMatchObject({ orgId: 'org-refused', planId: 'pro', status: answer.statusCode, code: answer.body.code });
  });

  it('IDEMPOTENCY_IN_PROGRESS (409) is transient: the original request is still running', async () => {
    mockPost.mockResolvedValue(refusal(409, 'IDEMPOTENCY_IN_PROGRESS'));

    await provisionBillingSubscription('org-ip', 'pro');

    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(mockSetPending).toHaveBeenCalled();
    expect(mockRecordRefused).not.toHaveBeenCalled();
  });

  it('never bills the system org: no POST, no marker', async () => {
    await provisionBillingSubscription(SYSTEM_ORG, 'developer');

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockSetPending).not.toHaveBeenCalled();
  });

  it('never bills a team org: billing lives at the root', async () => {
    mockIsTeam.mockResolvedValueOnce(true);

    await provisionBillingSubscription('org-team', 'pro');

    expect(mockIsTeam).toHaveBeenCalledWith('org-team');
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'team_org' });
  });

  it('skips a Marketplace-billed deployment entirely: no POST, no marker, an info log', async () => {
    billingConfig.provider = 'aws-marketplace';

    await provisionBillingSubscription('org-mp', 'pro');

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_provision_total', { outcome: 'marketplace' });
  });

  it('does NOT provision or mark when billing is disabled', async () => {
    billingConfig.enabled = false;

    await provisionBillingSubscription('org-4', 'pro');

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockSetPending).not.toHaveBeenCalled();
    expect(mockClearPending).not.toHaveBeenCalled();
  });
});

describe('billingIdempotencyKey', () => {
  it('is a stable hash of org + plan + first attempt, never the raw values', () => {
    const at = new Date('2026-12-01T10:00:00.000Z');
    const key = billingIdempotencyKey('org-1', 'pro', at);
    expect(key).toBe(`pbp-${createHash('sha256').update('org-1|pro|2026-12-01T10:00:00.000Z').digest('hex').slice(0, 40)}`);
    expect(key).not.toContain('org-1');
    expect(billingIdempotencyKey('org-1', 'team', at)).not.toBe(key);
  });
});

describe('reconcilePendingBillingSubscriptions', () => {
  it('retries a marked org with the marker\'s key and clears the marker and any refusal record on success', async () => {
    const p = pending({ orgId: 'org-5' });
    mockListPending.mockResolvedValue([p]);
    mockPost.mockResolvedValueOnce(CREATED);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(headersOf(0)['Idempotency-Key']).toBe(billingIdempotencyKey('org-5', 'pro', p.firstAttemptAt));
    expect(mockClearPending).toHaveBeenCalledWith('org-5');
    expect(mockClearRefused).toHaveBeenCalledWith('org-5');
    expect(summary).toEqual({ scanned: 1, reconciled: 1, refused: 0, cleared: 0, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'success' });
  });

  it('a still-unavailable billing keeps the marker and counts the attempt', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-6' })]);
    mockPost.mockResolvedValue({ statusCode: 503, body: {} });

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).not.toHaveBeenCalled();
    expect(mockRecordAttempt).toHaveBeenCalledWith('org-6');
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 0, stillPending: 1 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'still_pending' });
  });

  it('publishes the pending count and the oldest marker age after every pass', async () => {
    const oldest = new Date(Date.now() - 30 * HOUR);
    mockStats.mockResolvedValue({ count: 2, oldestFirstAttemptAt: oldest });

    await reconcilePendingBillingSubscriptions();

    expect(mockSetGauge).toHaveBeenCalledWith('platform_billing_pending_count', {}, 2);
    const age = mockSetGauge.mock.calls.find((c) => c[0] === 'platform_billing_pending_oldest_age_seconds')![2] as number;
    expect(age).toBeGreaterThanOrEqual(30 * 3600 - 5);
    expect(age).toBeLessThan(30 * 3600 + 60);
  });

  it('publishes a zero age when nothing is pending', async () => {
    await reconcilePendingBillingSubscriptions();
    expect(mockSetGauge).toHaveBeenCalledWith('platform_billing_pending_count', {}, 0);
    expect(mockSetGauge).toHaveBeenCalledWith('platform_billing_pending_oldest_age_seconds', {}, 0);
  });

  it.each([
    ['401', refusal(401, 'UNAUTHORIZED')],
    ['403', refusal(403, 'FORBIDDEN')],
  ])('%s keeps the marker (a platform misconfiguration), logs an error and counts auth_error', async (_name, answer) => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-auth' })]);
    mockPost.mockResolvedValue(answer);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).not.toHaveBeenCalled();
    expect(mockRecordAttempt).toHaveBeenCalledWith('org-auth');
    expect(mockRecordRefused).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 0, stillPending: 1 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'auth_error' });
    expect(mockLogger.error.mock.calls[0]![1]).toMatchObject({ orgId: 'org-auth', status: answer.statusCode, code: answer.body.code });
  });

  it('404 plan-not-found inside the 24h window keeps the marker', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-404', firstAttemptAt: new Date(Date.now() - 23 * HOUR) })]);
    mockPost.mockResolvedValue(PLAN_NOT_FOUND);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).not.toHaveBeenCalled();
    expect(mockRecordRefused).not.toHaveBeenCalled();
    expect(summary.stillPending).toBe(1);
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'still_pending' });
  });

  it('404 plan-not-found past the 24h window is refused: cleared, recorded, admins notified', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-404', firstAttemptAt: new Date(Date.now() - 25 * HOUR) })]);
    mockPost.mockResolvedValue(PLAN_NOT_FOUND);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).toHaveBeenCalledWith('org-404');
    expect(mockRecordRefused).toHaveBeenCalledWith('org-404', 'NOT_FOUND');
    expect(mockNotify).toHaveBeenCalledWith('org-404', { planId: 'pro', reason: 'NOT_FOUND' });
    expect(summary.refused).toBe(1);
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'refused' });
  });

  it.each([
    ['validation', refusal(400, 'VALIDATION_ERROR')],
    ['Marketplace-billed', refusal(409, 'CONFLICT', 'Subscriptions are provisioned through AWS Marketplace.')],
  ])('a permanent refusal (%s) clears the marker as refused — recorded, notified, one error, audited, counted', async (_name, answer) => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-refused' })]);
    mockPost.mockResolvedValue(answer);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).toHaveBeenCalledWith('org-refused');
    expect(mockRecordRefused).toHaveBeenCalledWith('org-refused', answer.body.code);
    expect(mockNotify).toHaveBeenCalledWith('org-refused', { planId: 'pro', reason: answer.body.code });
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 1, cleared: 0, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'refused' });
    expect(auditResults()).toEqual(['refused']);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('a refusal without a code is recorded as HTTP_<status>', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-nc' })]);
    mockPost.mockResolvedValue({ statusCode: 400, body: {} });

    await reconcilePendingBillingSubscriptions();

    expect(mockRecordRefused).toHaveBeenCalledWith('org-nc', 'HTTP_400');
  });

  it('an existing subscription (409 DUPLICATE_ENTRY) clears the marker as reconciled', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-dup' })]);
    mockPost.mockResolvedValue(ALREADY_SUBSCRIBED);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockClearPending).toHaveBeenCalledWith('org-dup');
    expect(summary).toEqual({ scanned: 1, reconciled: 1, refused: 0, cleared: 0, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'already_subscribed' });
    expect(auditResults()).toEqual(['already_subscribed']);
  });

  it('clears a pending marker on the system org without calling billing (it is never billed)', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: SYSTEM_ORG, planId: 'developer' })]);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockClearPending).toHaveBeenCalledWith(SYSTEM_ORG);
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 1, stillPending: 0 });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'system_org' });
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('clears a pending marker on a team org without calling billing (moved under a parent since signup)', async () => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-team', isTeam: true })]);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockClearPending).toHaveBeenCalledWith('org-team');
    expect(summary.cleared).toBe(1);
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'team_org' });
  });

  it('clears markers without calling billing on a Marketplace-billed deployment', async () => {
    billingConfig.provider = 'aws-marketplace';
    mockListPending.mockResolvedValue([pending({ orgId: 'org-mp' })]);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockClearPending).toHaveBeenCalledWith('org-mp');
    expect(summary.cleared).toBe(1);
    expect(mockIncCounter).toHaveBeenCalledWith('platform_billing_reconcile_total', { outcome: 'marketplace' });
  });

  it.each([
    ['429', { statusCode: 429, body: {} }, 429],
    ['5xx', refusal(503, 'SERVICE_UNAVAILABLE'), 503],
    ['unreachable', null, undefined],
  ])('a transient failure (%s) keeps the marker, and the warning carries status and code', async (_name, answer, status) => {
    mockListPending.mockResolvedValue([pending({ orgId: 'org-t' })]);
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
    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 0, reconciled: 0, refused: 0, cleared: 0, stillPending: 0 });
  });

  it('bounds the pass by requesting only reconcileBatchSize orgs (oldest-first)', async () => {
    billingConfig.reconcileBatchSize = 25;

    await reconcilePendingBillingSubscriptions();

    expect(mockListPending).toHaveBeenCalledWith(25);
  });

  it('makes a SINGLE billing attempt per org per pass (the interval is the retry loop)', async () => {
    billingConfig.provisionRetryAttempts = 3;
    mockListPending.mockResolvedValue([pending({ orgId: 'org-7' })]);
    mockPost.mockResolvedValue(null);

    const summary = await reconcilePendingBillingSubscriptions();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockClearPending).not.toHaveBeenCalled();
    expect(summary).toEqual({ scanned: 1, reconciled: 0, refused: 0, cleared: 0, stillPending: 1 });
  });
});

describe('seedBillingProvisionMetrics', () => {
  it('creates every alerted outcome series at 0, so the FIRST refusal or auth error on a replica is an increase', () => {
    seedBillingProvisionMetrics();
    const seeded = mockIncCounter.mock.calls.map((c) => `${c[0] as string}:${(c[1] as { outcome: string }).outcome}:${c[2] as number}`);
    expect(seeded).toEqual(expect.arrayContaining([
      'platform_billing_provision_total:refused:0',
      'platform_billing_provision_total:auth_error:0',
      'platform_billing_reconcile_total:refused:0',
      'platform_billing_reconcile_total:auth_error:0',
    ]));
    expect(mockIncCounter.mock.calls.every((c) => c[2] === 0)).toBe(true);
  });
});
