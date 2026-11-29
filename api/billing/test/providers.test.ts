// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for payment providers and provider factory.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
const mockIncCounter = jest.fn<AnyFn>();
const mockObserve = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter: mockIncCounter, observe: mockObserve }));

// Mock Mongoose Subscription model. findOne returns a promise that also has a
// chainable `.sort()` (the provider does `findOne(...).sort({createdAt:-1})`),
// so both `await findOne(...)` and `await findOne(...).sort(...)` resolve.
const mockFindOne = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: {
    findOne: (...args: unknown[]) => {
      const p = Promise.resolve(mockFindOne(...args));
      return Object.assign(p, { sort: () => p });
    },
  },
}));

// Mock AWS SDK clients
const mockMeteringSend = jest.fn<AnyFn>();
const mockEntitlementSend = jest.fn<AnyFn>();
jest.unstable_mockModule('@aws-sdk/client-marketplace-metering', () => ({
  MarketplaceMeteringClient: jest.fn<AnyFn>().mockImplementation(() => ({ send: mockMeteringSend })),
  ResolveCustomerCommand: jest.fn<AnyFn>(),
  // Echo the input so tests can assert on the UsageRecords (and absent ProductCode) sent.
  BatchMeterUsageCommand: jest.fn<AnyFn>().mockImplementation((input: unknown) => ({ input })),
}));
jest.unstable_mockModule('@aws-sdk/client-marketplace-entitlement-service', () => ({
  MarketplaceEntitlementServiceClient: jest.fn<AnyFn>().mockImplementation(() => ({ send: mockEntitlementSend })),
  GetEntitlementsCommand: jest.fn<AnyFn>(),
}));

// Mock Stripe SDK
const mockStripeCustomersCreate = jest.fn<AnyFn>();
const mockStripeCustomersRetrieve = jest.fn<AnyFn>();
const mockStripeSubscriptionsCreate = jest.fn<AnyFn>();
const mockStripeSubscriptionsUpdate = jest.fn<AnyFn>();
const mockStripeSubscriptionsRetrieve = jest.fn<AnyFn>();
const mockStripeSubscriptionsCancel = jest.fn<AnyFn>();
const mockStripePaymentMethodsList = jest.fn<AnyFn>();
const mockStripePortalCreate = jest.fn<AnyFn>();
const mockStripeCouponsCreate = jest.fn<AnyFn>();
const mockStripeBalanceTxnCreate = jest.fn<AnyFn>();
// `checkout.sessions.create` was unmocked, so the Checkout path had no coverage
// at all — adding it is what lets the automatic_tax assertion reach both paths.
const mockStripeCheckoutCreate = jest.fn<AnyFn>();
const mockStripeInvoicesList = jest.fn<AnyFn>();
const mockStripeInvoicePaymentsList = jest.fn<AnyFn>();
const mockStripeRefundsCreate = jest.fn<AnyFn>();
const mockStripeRefundsList = jest.fn<AnyFn>(async () => ({ data: [] }));
const mockStripeWebhookEndpointsList = jest.fn<AnyFn>();
const mockStripeWebhookEndpointsRetrieve = jest.fn<AnyFn>();
const mockStripeWebhookEndpointsUpdate = jest.fn<AnyFn>();
jest.unstable_mockModule('stripe', () => {
  const StripeMock = jest.fn<AnyFn>().mockImplementation(() => ({
    customers: { create: mockStripeCustomersCreate, retrieve: mockStripeCustomersRetrieve, createBalanceTransaction: mockStripeBalanceTxnCreate },
    subscriptions: {
      create: mockStripeSubscriptionsCreate,
      update: mockStripeSubscriptionsUpdate,
      retrieve: mockStripeSubscriptionsRetrieve,
      cancel: mockStripeSubscriptionsCancel,
    },
    coupons: { create: mockStripeCouponsCreate },
    paymentMethods: { list: mockStripePaymentMethodsList },
    billingPortal: { sessions: { create: mockStripePortalCreate } },
    checkout: { sessions: { create: mockStripeCheckoutCreate } },
    invoices: { list: mockStripeInvoicesList },
    invoicePayments: { list: mockStripeInvoicePaymentsList },
    refunds: { create: mockStripeRefundsCreate, list: mockStripeRefundsList },
    webhookEndpoints: { list: mockStripeWebhookEndpointsList, retrieve: mockStripeWebhookEndpointsRetrieve, update: mockStripeWebhookEndpointsUpdate },
  }));
  return { default: StripeMock };
});

const { AWSMarketplaceProvider } = await import('../src/providers/aws-marketplace-provider.js');
const { StripeProvider, STRIPE_API_VERSION, STRIPE_TIMEOUT_MS, STRIPE_MAX_NETWORK_RETRIES } = await import('../src/providers/stripe-provider.js');
const { default: StripeCtor } = await import('stripe') as unknown as { default: jest.Mock };
const { StubPaymentProvider } = await import('../src/providers/stub-provider.js');

type AWSMarketplaceProvider = InstanceType<typeof AWSMarketplaceProvider>;
type StripeProvider = InstanceType<typeof StripeProvider>;

// StubPaymentProvider

describe('StubPaymentProvider', () => {
  const provider = new StubPaymentProvider();

  it('createCustomer returns stub customer ID', async () => {
    const id = await provider.createCustomer('org-1', 'user@example.com');
    expect(id).toBe('stub_cus_org-1');
  });

  it('createSubscription returns stub external IDs and an active status', async () => {
    const result = await provider.createSubscription('cus-1', 'pro', 'monthly');
    expect(result.externalId).toMatch(/^stub_sub_/);
    expect(result.externalCustomerId).toBe('cus-1');
    // Stub has no real payment step — always entitlement-worthy.
    expect(result.status).toBe('active');
  });

  it('cancelSubscription resolves without error', async () => {
    await expect(provider.cancelSubscription('sub-1')).resolves.toBeUndefined();
  });

  it('updateSubscription resolves without error', async () => {
    await expect(provider.updateSubscription('sub-1', 'enterprise', 'annual')).resolves.toBeUndefined();
  });

  it('reactivateSubscription resolves without error', async () => {
    await expect(provider.reactivateSubscription('sub-1')).resolves.toBeUndefined();
  });

  it('getSubscription always reports active, with the period renewed locally (stub never lapses)', async () => {
    await expect(provider.getSubscription('sub-1')).resolves.toEqual({ status: 'active', renewsLocally: true });
  });

  it('realizes usage credits via balance and applyUsageCredit is a no-op', async () => {
    expect(provider.usageCreditSupport).toBe('balance');
    await expect(provider.applyUsageCredit('cus_1', 1000)).resolves.toEqual({});
    await expect(provider.debitUsageCredit('cus_1', 1000)).resolves.toEqual({});
  });
});

// AWSMarketplaceProvider

describe('AWSMarketplaceProvider', () => {
  const marketplaceConfig = {
    productCode: 'test-product',
    region: 'us-east-1',
    // The provider never reads the events topic (the webhook does); empty is
    // config.ts's default when AWS_MARKETPLACE_EVENTS_TOPIC_ARN is unset.
    eventsTopicArn: '',
    dimensionToPlanMap: { developer: 'developer', pro: 'pro', team: 'team', enterprise: 'enterprise' },
    bundleToDimensionMap: { seat_pack: 'seats', seat_pack_large: 'seats', pipeline_pack: 'pipelines' },
    dimensionPriceMap: {},
    creditsEnabled: false,
    meteringEnabled: false,
    drawdownDryRun: false,
  };

  let provider: AWSMarketplaceProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    provider = new AWSMarketplaceProvider(marketplaceConfig);
  });

  it('cannot realize a usage credit by default (disallowed) and omits applyUsageCredit', () => {
    expect(provider.usageCreditSupport).toBe('none');
    expect((provider as { applyUsageCredit?: unknown }).applyUsageCredit).toBeUndefined();
  });

  it('realizes credits (metered) ONLY when credits, metering, AND a price map are all present', () => {
    // The invariant: never accept a credit unless the drawdown cycle can actually
    // run, else it banks but never reduces the AWS bill (silent money loss).
    const priced = { ...marketplaceConfig, dimensionPriceMap: { seats: 1000 } };
    expect(new AWSMarketplaceProvider({ ...priced, creditsEnabled: true, meteringEnabled: false }).usageCreditSupport).toBe('none');
    expect(new AWSMarketplaceProvider({ ...priced, creditsEnabled: false, meteringEnabled: true }).usageCreditSupport).toBe('none');
    // Both switches on but NO priced dimension → still 'none' (can't draw down).
    expect(new AWSMarketplaceProvider({ ...marketplaceConfig, creditsEnabled: true, meteringEnabled: true, dimensionPriceMap: {} }).usageCreditSupport).toBe('none');
    const metered = new AWSMarketplaceProvider({ ...priced, creditsEnabled: true, meteringEnabled: true });
    expect(metered.usageCreditSupport).toBe('metered');
    // Still no synchronous push — realization is via the metering cycle.
    expect((metered as { applyUsageCredit?: unknown }).applyUsageCredit).toBeUndefined();
  });

  describe('createCustomer', () => {
    it('returns the stored license ARN when a marketplace subscription exists', async () => {
      mockFindOne.mockResolvedValue({
        metadata: { provider: 'aws-marketplace', awsLicenseArn: 'arn:aws:license-manager::111122223333:license:l-abc123' },
      });

      const result = await provider.createCustomer('org-1', 'user@test.com');
      expect(result).toBe('arn:aws:license-manager::111122223333:license:l-abc123');
      expect(mockFindOne).toHaveBeenCalledWith({
        'orgId': 'org-1',
        'metadata.provider': 'aws-marketplace',
      });
    });

    it('throws when no marketplace subscription found', async () => {
      mockFindOne.mockResolvedValue(null);

      await expect(provider.createCustomer('org-1', 'user@test.com'))
        .rejects.toThrow('AWS Marketplace customers must register through the Marketplace');
    });

    it('throws when subscription exists but has no customer identifier', async () => {
      mockFindOne.mockResolvedValue({ metadata: { provider: 'aws-marketplace' } });

      await expect(provider.createCustomer('org-1', 'user@test.com'))
        .rejects.toThrow('AWS Marketplace customers must register through the Marketplace');
    });
  });

  describe('createSubscription', () => {
    it('returns subscription references when customer has active entitlement', async () => {
      mockEntitlementSend.mockResolvedValue({
        Entitlements: [{
          Dimension: 'pro',
          Value: { BooleanValue: true },
        }],
      });

      const result = await provider.createSubscription('cust-abc-123', 'pro', 'monthly');
      expect(result.externalId).toBe('aws_sub_cust-abc-123');
      expect(result.externalCustomerId).toBe('cust-abc-123');
      // Reached only after confirming an active entitlement — entitlement-worthy.
      expect(result.status).toBe('active');
    });

    it('throws when no active entitlement found', async () => {
      mockEntitlementSend.mockResolvedValue({ Entitlements: [] });

      await expect(provider.createSubscription('cust-abc-123', 'pro', 'monthly'))
        .rejects.toThrow('No active AWS Marketplace entitlement found');
    });

    it('succeeds with warning when requested plan differs from entitlement', async () => {
      mockEntitlementSend.mockResolvedValue({
        Entitlements: [{
          Dimension: 'developer',
          Value: { BooleanValue: true },
        }],
      });

      const result = await provider.createSubscription('cust-abc-123', 'pro', 'monthly');
      // Should still succeed — marketplace is source of truth
      expect(result.externalId).toBe('aws_sub_cust-abc-123');
    });

    it('throws when entitlement has no enabled value', async () => {
      mockEntitlementSend.mockResolvedValue({
        Entitlements: [{
          Dimension: 'pro',
          Value: { IntegerValue: 0 },
        }],
      });

      await expect(provider.createSubscription('cust-abc-123', 'pro', 'monthly'))
        .rejects.toThrow('No active AWS Marketplace entitlement found');
    });
  });

  describe('license-event-driven operations (no-ops)', () => {
    it('cancelSubscription resolves without error', async () => {
      await expect(provider.cancelSubscription('aws_sub_123')).resolves.toBeUndefined();
    });

    it('updateSubscription resolves without error', async () => {
      await expect(provider.updateSubscription('aws_sub_123', 'pro', 'monthly')).resolves.toBeUndefined();
    });

    it('reactivateSubscription resolves without error', async () => {
      await expect(provider.reactivateSubscription('aws_sub_123')).resolves.toBeUndefined();
    });
  });

  // Customers are keyed and metered by LicenseArn (AWS Concurrent Agreements).
  describe('meterAddonUsage (BatchMeterUsage)', () => {
    const LICENSE = 'arn:aws:license-manager::111122223333:license:l-c650855e87734887b28b61decef25bef';
    beforeEach(() => {
      mockEntitlementSend.mockResolvedValue({ Entitlements: [{ LicenseArn: LICENSE, CustomerAWSAccountId: '444455556666' }] });
    });

    it('reports mapped add-ons by LicenseArn + the entitlement\'s account id, with NO ProductCode', async () => {
      mockMeteringSend.mockResolvedValue({ UnprocessedRecords: [] });
      const ts = new Date('2026-07-07T00:00:00Z');

      const result = await provider.meterAddonUsage(LICENSE, [
        { bundleId: 'seat_pack', quantity: 3 },
        { bundleId: 'pipeline_pack', quantity: 2 },
      ], ts);

      expect(result).toEqual({ metered: 2, skipped: [], unprocessed: 0, unprocessedDimensions: [] });
      expect(mockMeteringSend).toHaveBeenCalledTimes(1);
      const sent = (mockMeteringSend.mock.calls[0][0] as { input: Record<string, unknown> }).input;
      expect(sent).not.toHaveProperty('ProductCode');
      expect(sent.UsageRecords).toEqual([
        { LicenseArn: LICENSE, CustomerAWSAccountId: '444455556666', Dimension: 'seats', Quantity: 3, Timestamp: ts },
        { LicenseArn: LICENSE, CustomerAWSAccountId: '444455556666', Dimension: 'pipelines', Quantity: 2, Timestamp: ts },
      ]);
    });

    it('skips bundles with no dimension mapping (does not meter them)', async () => {
      mockMeteringSend.mockResolvedValue({ UnprocessedRecords: [] });

      const result = await provider.meterAddonUsage(LICENSE, [
        { bundleId: 'seat_pack', quantity: 1 },
        { bundleId: 'bulk_operations', quantity: 1 }, // unmapped
      ]);

      expect(result.skipped).toEqual(['bulk_operations']);
      expect(result.metered).toBe(1);
      const sent = (mockMeteringSend.mock.calls[0][0] as { input: { UsageRecords: unknown[] } }).input;
      expect(sent.UsageRecords).toHaveLength(1);
    });

    it('calls neither AWS API when there are no metered records', async () => {
      const result = await provider.meterAddonUsage(LICENSE, [
        { bundleId: 'seat_pack', quantity: 0 }, // zero quantity → no-op
        { bundleId: 'bulk_operations', quantity: 5 }, // unmapped
      ]);

      expect(result).toEqual({ metered: 0, skipped: ['bulk_operations'], unprocessed: 0, unprocessedDimensions: [] });
      expect(mockMeteringSend).not.toHaveBeenCalled();
      expect(mockEntitlementSend).not.toHaveBeenCalled();
    });

    it('counts AWS UnprocessedRecords against the metered total', async () => {
      mockMeteringSend.mockResolvedValue({
        UnprocessedRecords: [{ LicenseArn: LICENSE, Dimension: 'seats', Quantity: 3 }],
      });

      const result = await provider.meterAddonUsage(LICENSE, [{ bundleId: 'seat_pack', quantity: 3 }]);
      expect(result).toEqual({ metered: 0, skipped: [], unprocessed: 1, unprocessedDimensions: ['seats'] });
    });

    // AWS answers a record it did NOT honour in `Results`, not `UnprocessedRecords`:
    // `DuplicateRecord` means an earlier record for the same (customer, dimension,
    // hour) carried a different quantity and that one stands — so a withheld
    // (credit-reduced) report landing after a full one in the same hour changed
    // nothing at AWS. Counting it as accepted drew the credit down locally while
    // the customer was billed in full.
    it('counts Results that AWS did not honour (DuplicateRecord / CustomerNotSubscribed) as unprocessed', async () => {
      mockMeteringSend.mockResolvedValue({
        Results: [
          { UsageRecord: { Dimension: 'seats', Quantity: 1 }, Status: 'DuplicateRecord' },
          { UsageRecord: { Dimension: 'pipelines', Quantity: 2 }, Status: 'Success' },
        ],
        UnprocessedRecords: [],
      });
      const result = await provider.meterAddonUsage(LICENSE, [
        { bundleId: 'seat_pack', quantity: 1 },
        { bundleId: 'pipeline_pack', quantity: 2 },
      ]);
      expect(result).toEqual({ metered: 1, skipped: [], unprocessed: 1, unprocessedDimensions: ['seats'] });

      mockMeteringSend.mockResolvedValue({
        Results: [{ UsageRecord: { Dimension: 'pipelines', Quantity: 2 }, Status: 'CustomerNotSubscribed' }],
      });
      const second = await provider.meterAddonUsage(LICENSE, [{ bundleId: 'pipeline_pack', quantity: 2 }]);
      expect(second).toEqual({ metered: 0, skipped: [], unprocessed: 1, unprocessedDimensions: ['pipelines'] });
    });

    // AWS keeps ONE record per (customer, dimension, hour): two bundles metered
    // on the same dimension as two records had the second answered DuplicateRecord
    // — its usage was never billed, and the dimension then read as unprocessed.
    it('sums bundles that share a dimension into ONE record', async () => {
      mockMeteringSend.mockResolvedValue({ UnprocessedRecords: [] });
      const result = await provider.meterAddonUsage(LICENSE, [
        { bundleId: 'seat_pack', quantity: 3 },
        { bundleId: 'seat_pack_large', quantity: 5 },
      ]);
      const sent = (mockMeteringSend.mock.calls[0][0] as { input: { UsageRecords: Array<{ Dimension: string; Quantity: number }> } }).input;
      expect(sent.UsageRecords).toEqual([expect.objectContaining({ Dimension: 'seats', Quantity: 8 })]);
      expect(result.metered).toBe(1);
    });

    it('truncates fractional quantities to a non-negative integer', async () => {
      mockMeteringSend.mockResolvedValue({ UnprocessedRecords: [] });
      await provider.meterAddonUsage(LICENSE, [{ bundleId: 'seat_pack', quantity: 2.9 }]);
      const sent = (mockMeteringSend.mock.calls[0][0] as { input: { UsageRecords: Array<{ Quantity: number }> } }).input;
      expect(sent.UsageRecords[0].Quantity).toBe(2);
    });

    it('refuses to meter a license with no entitlement (AWS would reject the records)', async () => {
      mockEntitlementSend.mockResolvedValue({ Entitlements: [] });
      await expect(provider.meterAddonUsage(LICENSE, [{ bundleId: 'seat_pack', quantity: 1 }])).rejects.toThrow('No entitlement found');
      expect(mockMeteringSend).not.toHaveBeenCalled();
    });
  });

  describe('resolveRegistrationToken + getEntitlements', () => {
    const LICENSE = 'arn:aws:license-manager::111122223333:license:l-c650855e87734887b28b61decef25bef';

    it('resolves the customer to their LicenseArn and the product code', async () => {
      mockMeteringSend.mockResolvedValue({ ProductCode: 'test-product', LicenseArn: LICENSE, CustomerAWSAccountId: '444455556666' });
      await expect(provider.resolveRegistrationToken('tok')).resolves.toEqual({ licenseArn: LICENSE, productCode: 'test-product' });
    });

    it('fails, naming the gap, when AWS returns no LicenseArn or no ProductCode', async () => {
      mockMeteringSend.mockResolvedValue({ ProductCode: 'test-product' });
      await expect(provider.resolveRegistrationToken('tok')).rejects.toThrow('missing LicenseArn');
      mockMeteringSend.mockResolvedValue({ LicenseArn: LICENSE });
      await expect(provider.resolveRegistrationToken('tok')).rejects.toThrow('missing ProductCode');
    });

    it('reads entitlements by LICENSE_ARN', async () => {
      const { GetEntitlementsCommand } = await import('@aws-sdk/client-marketplace-entitlement-service');
      mockEntitlementSend.mockResolvedValue({ Entitlements: [] });
      await provider.getEntitlements(LICENSE);
      const filters = (GetEntitlementsCommand as unknown as jest.Mock).mock.calls.map((c) => (c[0] as { Filter: unknown }).Filter);
      expect(filters).toEqual([{ LICENSE_ARN: [LICENSE] }]);
    });
  });
});

// StripeProvider

describe('StripeProvider', () => {
  const stripeConfig = {
    secretKey: 'sk_test_fake',
    webhookSecret: 'whsec_fake',
    priceToPlanMap: {
      developer_monthly: 'price_dev_mo',
      developer_annual: 'price_dev_yr',
      pro_monthly: 'price_pro_mo',
      pro_annual: 'price_pro_yr',
    },
    currency: 'usd',
    automaticTax: false,
    webhookEndpointId: '',
    webhookUrl: '',
  };

  let provider: StripeProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    provider = new StripeProvider(stripeConfig);
  });

  it('calls Stripe at the pinned API version, with a bounded timeout and idempotent retries', () => {
    // The SDK default timeout (80s) outlives the caller; retries are safe because
    // stripe-node keys every retried POST (ours, or a generated one).
    expect(StripeCtor).toHaveBeenCalledWith(stripeConfig.secretKey, {
      apiVersion: STRIPE_API_VERSION,
      timeout: STRIPE_TIMEOUT_MS,
      maxNetworkRetries: STRIPE_MAX_NETWORK_RETRIES,
    });
    expect(STRIPE_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
    expect(STRIPE_MAX_NETWORK_RETRIES).toBe(2);
  });

  describe('webhook endpoints', () => {
    const ep = (id: string, extra: Record<string, unknown> = {}) => ({
      id, object: 'webhook_endpoint', url: `https://pb.example.com/${id}`, enabled_events: ['invoice.paid'], livemode: false, ...extra,
    });

    it('lists EVERY endpoint, following pagination', async () => {
      mockStripeWebhookEndpointsList
        .mockResolvedValueOnce({ data: [ep('we_1'), ep('we_2')], has_more: true })
        .mockResolvedValueOnce({ data: [ep('we_3', { livemode: true, status: 'disabled' })], has_more: false });

      const out = await provider.listWebhookEndpoints();

      expect(out).toEqual([
        { id: 'we_1', url: 'https://pb.example.com/we_1', enabledEvents: ['invoice.paid'], livemode: false, enabled: true },
        { id: 'we_2', url: 'https://pb.example.com/we_2', enabledEvents: ['invoice.paid'], livemode: false, enabled: true },
        // A disabled endpoint delivers nothing: the reconcile reports it.
        { id: 'we_3', url: 'https://pb.example.com/we_3', enabledEvents: ['invoice.paid'], livemode: true, enabled: false },
      ]);
      expect(mockStripeWebhookEndpointsList).toHaveBeenNthCalledWith(1, { limit: 100 });
      expect(mockStripeWebhookEndpointsList).toHaveBeenNthCalledWith(2, { limit: 100, starting_after: 'we_2' });
    });

    it('retrieves one endpoint by id', async () => {
      mockStripeWebhookEndpointsRetrieve.mockResolvedValue(ep('we_9'));
      expect(await provider.retrieveWebhookEndpoint('we_9')).toMatchObject({ id: 'we_9', enabledEvents: ['invoice.paid'] });
      expect(mockStripeWebhookEndpointsRetrieve).toHaveBeenCalledWith('we_9');
    });

    it('replaces the endpoint\'s enabled_events with the given list', async () => {
      mockStripeWebhookEndpointsUpdate.mockResolvedValue(ep('we_1', { enabled_events: ['invoice.paid', 'charge.refunded'] }));
      const out = await provider.updateWebhookEndpointEvents('we_1', ['invoice.paid', 'charge.refunded']);
      expect(mockStripeWebhookEndpointsUpdate).toHaveBeenCalledWith('we_1', { enabled_events: ['invoice.paid', 'charge.refunded'] });
      expect(out.enabledEvents).toEqual(['invoice.paid', 'charge.refunded']);
    });
  });

  describe('call metering', () => {
    it('counts a successful call by op and observes its duration', async () => {
      mockStripeSubscriptionsUpdate.mockResolvedValue({});
      await provider.cancelSubscription('sub_1');
      expect(mockIncCounter).toHaveBeenCalledWith('billing_provider_calls_total', { op: 'subscriptions.cancel_at_period_end', outcome: 'success' });
      expect(mockObserve).toHaveBeenCalledWith('billing_provider_call_duration_seconds', { op: 'subscriptions.cancel_at_period_end' }, expect.any(Number));
    });

    it('counts a timeout / connection loss as an UNKNOWN outcome and rethrows it unchanged', async () => {
      const timeout = Object.assign(new Error('Request aborted due to timeout being reached (12000ms)'), { type: 'StripeConnectionError' });
      mockStripeSubscriptionsUpdate.mockRejectedValueOnce(timeout);
      await expect(provider.reactivateSubscription('sub_1')).rejects.toBe(timeout);
      expect(mockIncCounter).toHaveBeenCalledWith('billing_provider_calls_total', { op: 'subscriptions.reactivate', outcome: 'unknown' });
    });

    it('counts a definite 4xx as an error outcome', async () => {
      const declined = Object.assign(new Error('No such price'), { type: 'StripeInvalidRequestError', statusCode: 400 });
      mockStripeCustomersCreate.mockRejectedValueOnce(declined);
      await expect(provider.createCustomer('org-1')).rejects.toBe(declined);
      expect(mockIncCounter).toHaveBeenCalledWith('billing_provider_calls_total', { op: 'customers.create', outcome: 'error' });
    });
  });

  describe('currency and tax', () => {
    it('posts a usage credit in the CONFIGURED currency', async () => {
      // Stripe rejects a balance transaction whose currency differs from the
      // customer's, so the old hardcoded 'usd' broke every credit — combo
      // discounts, promotions, refunds — on a non-USD account.
      const eur = new StripeProvider({ ...stripeConfig, currency: 'eur' });
      mockStripeBalanceTxnCreate.mockResolvedValue({ id: 'cbtxn_1' });

      await eur.applyUsageCredit('cus_1', 2500);

      expect(mockStripeBalanceTxnCreate).toHaveBeenCalledWith(
        'cus_1',
        { amount: -2500, currency: 'eur' },
        undefined,
      );
    });

    it('omits automatic_tax when Stripe Tax is off (the default)', async () => {
      // Off by default on purpose: enabling it changes what customers are
      // charged and needs Stripe Tax configured in the account first.
      mockStripeSubscriptionsCreate.mockResolvedValue({ id: 'sub_1', status: 'active', items: { data: [] } });
      await provider.createSubscription('cus_1', 'pro', 'monthly');
      expect(mockStripeSubscriptionsCreate.mock.calls[0]![0]).not.toHaveProperty('automatic_tax');
    });

    it('sets automatic_tax on BOTH paths when enabled', async () => {
      // Per-call, not Dashboard: the toggle there reaches neither an
      // API-created Checkout Session nor subscriptions.create, so a deployment
      // that enabled Stripe Tax in the UI still collected nothing.
      const taxed = new StripeProvider({ ...stripeConfig, automaticTax: true });
      mockStripeSubscriptionsCreate.mockResolvedValue({ id: 'sub_1', status: 'active', items: { data: [] } });
      mockStripeCheckoutCreate.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.test/1' });

      await taxed.createSubscription('cus_1', 'pro', 'monthly');
      expect(mockStripeSubscriptionsCreate.mock.calls[0]![0]).toMatchObject({ automatic_tax: { enabled: true } });

      await taxed.createCheckoutSession('cus_1', 'pro', 'monthly', {
        orgId: 'org-1', successUrl: 'https://s.test', cancelUrl: 'https://c.test',
      });
      expect(mockStripeCheckoutCreate.mock.calls[0]![0]).toMatchObject({ automatic_tax: { enabled: true } });
    });
  });

  describe('syncAddons', () => {
    // items.data[0] is the base plan line created at subscribe time; bundle items
    // are rebuilt after it on every sync.
    const baseSub = { items: { data: [{ id: 'si_base' }] } };

    it('adds a line item for a mapped bundle and skips an unmapped one', async () => {
      const withSeat = new StripeProvider({
        ...stripeConfig,
        priceToPlanMap: { ...stripeConfig.priceToPlanMap, seat_monthly: 'price_seat_mo' },
      });
      mockStripeSubscriptionsRetrieve.mockResolvedValue(baseSub);

      await withSeat.syncAddons('sub_1', [
        { bundleId: 'seat', quantity: 2 },
        { bundleId: 'plugin_pack', quantity: 1 }, // no price configured
      ], 'monthly');

      const { items } = mockStripeSubscriptionsUpdate.mock.calls[0][1] as {
        items: { id?: string; price?: string; quantity?: number }[];
      };
      expect(items).toContainEqual({ price: 'price_seat_mo', quantity: 2 });
      // The unmapped bundle contributes no line item at all.
      expect(items.filter((i) => i.price).length).toBe(1);
    });

    // A missing STRIPE_PRICE_MAP entry means the customer keeps the entitlement and
    // is never charged for it. The warn only ever reached the logs, so the counter is
    // what makes that revenue leak alertable — mirroring
    // `billing_marketplace_unmapped_dimension_total` on the Marketplace side.
    it('counts the unmapped bundle so the skipped charge is alertable', async () => {
      mockStripeSubscriptionsRetrieve.mockResolvedValue(baseSub);

      await provider.syncAddons('sub_1', [{ bundleId: 'plugin_pack', quantity: 3 }], 'monthly');

      expect(mockIncCounter).toHaveBeenCalledWith(
        'billing_stripe_unmapped_bundle_total',
        { bundle_id: 'plugin_pack' },
      );
    });

    it('does NOT count a deliberately FREE bundle as a revenue leak', async () => {
      // `listing_pack` is $0 on purpose (ecosystem publishing is not monetized),
      // so it has no Stripe Price and never will. Counting it would increment the
      // revenue-leak metric on every sync for every org holding one, and
      // StripeUnmappedBundle is `for: 0m` — the alert would be pinned on forever
      // while nothing is actually wrong. Priced-but-unmapped still counts: see
      // the plugin_pack case above, which is the positive control for this.
      mockStripeSubscriptionsRetrieve.mockResolvedValue(baseSub);

      await provider.syncAddons('sub_1', [{ bundleId: 'listing_pack', quantity: 2 }], 'monthly');

      expect(mockIncCounter).not.toHaveBeenCalledWith(
        'billing_stripe_unmapped_bundle_total',
        expect.anything(),
      );
      // And it still contributes no line item — there is nothing to charge.
      const { items } = mockStripeSubscriptionsUpdate.mock.calls[0][1] as {
        items: { id?: string; price?: string }[];
      };
      expect(items.filter((i) => i.price).length).toBe(0);
    });

    it('does not count a bundle that has a price', async () => {
      const withSeat = new StripeProvider({
        ...stripeConfig,
        priceToPlanMap: { ...stripeConfig.priceToPlanMap, seat_monthly: 'price_seat_mo' },
      });
      mockStripeSubscriptionsRetrieve.mockResolvedValue(baseSub);

      await withSeat.syncAddons('sub_1', [{ bundleId: 'seat', quantity: 1 }], 'monthly');

      expect(mockIncCounter).not.toHaveBeenCalledWith(
        'billing_stripe_unmapped_bundle_total',
        expect.anything(),
      );
    });
  });

  describe('applyUsageCredit', () => {
    it('realizes usage credits via the customer balance', () => {
      expect(provider.usageCreditSupport).toBe('balance');
    });

    it('posts a NEGATIVE customer balance transaction and returns the ref', async () => {
      mockStripeBalanceTxnCreate.mockResolvedValue({ id: 'cbtxn_9' });
      const res = await provider.applyUsageCredit('cus_1', 3000, 'idem-2');
      expect(mockStripeBalanceTxnCreate).toHaveBeenCalledWith('cus_1', { amount: -3000, currency: 'usd' }, { idempotencyKey: 'idem-2-credit' });
      expect(res).toEqual({ ref: { kind: 'balance', ref: 'cbtxn_9' } });
    });
  });

  describe('debitUsageCredit', () => {
    it('posts a POSITIVE customer balance transaction under the debit idempotency key', async () => {
      mockStripeBalanceTxnCreate.mockResolvedValue({ id: 'cbtxn_d' });
      const res = await provider.debitUsageCredit('cus_1', 1200, 'promo-clawback-k-1');
      expect(mockStripeBalanceTxnCreate).toHaveBeenCalledWith('cus_1', { amount: 1200, currency: 'usd' }, { idempotencyKey: 'promo-clawback-k-1-debit' });
      expect(res).toEqual({ ref: { kind: 'balance', ref: 'cbtxn_d' } });
    });
  });

  // `Math.abs` turned a SIGN error into the opposite money movement: a negative
  // amount handed to the debit posted a CREDIT, and a negative credit was still
  // a credit. A non-integer or NaN reached Stripe as a 400 that the callers read
  // as a provider outage. Both are caller bugs, refused before any request.
  describe('balance transactions refuse a malformed amount', () => {
    it.each([-500, 0, 12.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60])('applyUsageCredit(%p) throws and posts nothing', async (cents) => {
      await expect(provider.applyUsageCredit('cus_1', cents, 'idem')).rejects.toThrow(/positive whole number of cents/);
      expect(mockStripeBalanceTxnCreate).not.toHaveBeenCalled();
    });

    it.each([-1200, 0, 0.5, Number.NaN])('debitUsageCredit(%p) throws and posts nothing', async (cents) => {
      await expect(provider.debitUsageCredit('cus_1', cents, 'k')).rejects.toThrow(/positive whole number of cents/);
      expect(mockStripeBalanceTxnCreate).not.toHaveBeenCalled();
    });
  });

  describe('createCustomer', () => {
    it('creates a Stripe customer and returns the ID', async () => {
      mockStripeCustomersCreate.mockResolvedValue({ id: 'cus_stripe_123' });

      const result = await provider.createCustomer('org-1', 'user@test.com');
      expect(result).toBe('cus_stripe_123');
      // Second arg is the Stripe request-options object; undefined when no
      // idempotency key is supplied.
      expect(mockStripeCustomersCreate).toHaveBeenCalledWith({
        email: 'user@test.com',
        metadata: { orgId: 'org-1' },
      }, undefined);
    });

    it('omits email when empty', async () => {
      mockStripeCustomersCreate.mockResolvedValue({ id: 'cus_stripe_456' });

      const result = await provider.createCustomer('org-1', '');
      expect(result).toBe('cus_stripe_456');
      expect(mockStripeCustomersCreate).toHaveBeenCalledWith({
        email: undefined,
        metadata: { orgId: 'org-1' },
      }, undefined);
    });

    it('forwards an idempotency key as Stripe request options when supplied', async () => {
      mockStripeCustomersCreate.mockResolvedValue({ id: 'cus_stripe_789' });

      await provider.createCustomer('org-1', 'user@test.com', 'cust_key_1');
      expect(mockStripeCustomersCreate).toHaveBeenCalledWith({
        email: 'user@test.com',
        metadata: { orgId: 'org-1' },
      }, { idempotencyKey: 'cust_key_1' });
    });
  });

  describe('createSubscription', () => {
    it('creates a Stripe subscription with the correct price', async () => {
      mockStripeSubscriptionsCreate.mockResolvedValue({
        id: 'sub_stripe_789',
        status: 'active',
      });

      const result = await provider.createSubscription('cus_123', 'pro', 'monthly');
      expect(result.externalId).toBe('sub_stripe_789');
      expect(result.externalCustomerId).toBe('cus_123');
      // Surfaces Stripe's real status for the entitlement-worthiness gate.
      expect(result.status).toBe('active');
      expect(mockStripeSubscriptionsCreate).toHaveBeenCalledWith({
        customer: 'cus_123',
        items: [{ price: 'price_pro_mo' }],
        metadata: { planId: 'pro', interval: 'monthly' },
      }, undefined);
    });

    it('surfaces an incomplete Stripe status (unsettled payment, no card)', async () => {
      mockStripeSubscriptionsCreate.mockResolvedValue({
        id: 'sub_stripe_791',
        status: 'incomplete',
      });

      const result = await provider.createSubscription('cus_123', 'pro', 'monthly');
      // The caller uses this to WITHHOLD paid entitlements until payment settles.
      expect(result.status).toBe('incomplete');
    });

    it('forwards an idempotency key as Stripe request options when supplied', async () => {
      mockStripeSubscriptionsCreate.mockResolvedValue({ id: 'sub_stripe_790', status: 'active' });

      await provider.createSubscription('cus_123', 'pro', 'monthly', 'sub_key_1');
      expect(mockStripeSubscriptionsCreate).toHaveBeenCalledWith({
        customer: 'cus_123',
        items: [{ price: 'price_pro_mo' }],
        metadata: { planId: 'pro', interval: 'monthly' },
      }, { idempotencyKey: 'sub_key_1' });
    });

    it('stamps the reserved local row id as subscriptionRef when supplied', async () => {
      mockStripeSubscriptionsCreate.mockResolvedValue({ id: 'sub_stripe_792', status: 'active' });

      await provider.createSubscription('cus_123', 'pro', 'monthly', 'sub_key_2', 'row-1');
      expect(mockStripeSubscriptionsCreate).toHaveBeenCalledWith({
        customer: 'cus_123',
        items: [{ price: 'price_pro_mo' }],
        metadata: { planId: 'pro', interval: 'monthly', subscriptionRef: 'row-1' },
      }, { idempotencyKey: 'sub_key_2' });
    });

    it('throws when no price ID configured for plan/interval', async () => {
      await expect(provider.createSubscription('cus_123', 'enterprise', 'monthly'))
        .rejects.toThrow('No Stripe Price ID configured for plan "enterprise"');
    });
  });

  describe('cancelSubscription', () => {
    it('sets cancel_at_period_end on the subscription', async () => {
      mockStripeSubscriptionsUpdate.mockResolvedValue({});

      await provider.cancelSubscription('sub_stripe_789');
      expect(mockStripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_stripe_789', {
        cancel_at_period_end: true,
      });
    });
  });

  describe('cancelSubscriptionNow', () => {
    it('cancels IMMEDIATELY with no proration credit and no final invoice (org purge, duplicate cleanup)', async () => {
      mockStripeSubscriptionsCancel.mockResolvedValue({});
      await provider.cancelSubscriptionNow('sub_stripe_789');
      expect(mockStripeSubscriptionsCancel).toHaveBeenCalledWith('sub_stripe_789', { prorate: false, invoice_now: false });
      expect(mockStripeSubscriptionsUpdate).not.toHaveBeenCalled();
    });

    it('treats an incomplete_expired subscription Stripe refuses to cancel as already ended (else a purge retains it forever)', async () => {
      // `mapStripeStatus` folds incomplete_expired into `incomplete`, so the
      // purge's provider-view fallback cannot tell it is over — the provider must.
      mockStripeSubscriptionsCancel.mockRejectedValue(Object.assign(new Error('cannot cancel'), { code: 'subscription_canceled' }));
      mockStripeSubscriptionsRetrieve.mockResolvedValue({ status: 'incomplete_expired' });
      await expect(provider.cancelSubscriptionNow('sub_exp')).resolves.toBeUndefined();
    });

    it('still throws when the cancel fails on a subscription that is live at Stripe', async () => {
      mockStripeSubscriptionsCancel.mockRejectedValue(new Error('stripe down'));
      mockStripeSubscriptionsRetrieve.mockResolvedValue({ status: 'incomplete' });
      await expect(provider.cancelSubscriptionNow('sub_live')).rejects.toThrow('stripe down');
    });
  });

  describe('refundFirstPaidInvoice', () => {
    it('refunds the subscription\'s FIRST paid invoice in full, idempotent on the invoice id', async () => {
      // Stripe lists newest first: the first paid invoice is the last one.
      mockStripeInvoicesList.mockResolvedValue({ data: [{ id: 'in_2', amount_paid: 4900 }, { id: 'in_1', amount_paid: 4900 }] });
      mockStripeInvoicePaymentsList.mockResolvedValue({ data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }] });
      mockStripeRefundsCreate.mockResolvedValue({ id: 're_1' });

      await expect(provider.refundFirstPaidInvoice('sub_dup')).resolves.toEqual({ invoiceId: 'in_1', refundId: 're_1' });

      expect(mockStripeInvoicesList).toHaveBeenCalledWith({ subscription: 'sub_dup', status: 'paid', limit: 100 });
      expect(mockStripeInvoicePaymentsList).toHaveBeenCalledWith({ invoice: 'in_1', status: 'paid', limit: 1 });
      expect(mockStripeRefundsCreate).toHaveBeenCalledWith(
        { payment_intent: 'pi_1', reason: 'duplicate', metadata: { invoiceId: 'in_1', subscriptionId: 'sub_dup' } },
        { idempotencyKey: 'duplicate-subscription-refund-in_1' },
      );
    });

    it('returns the refund already made for the invoice instead of refunding again (idempotency beyond Stripe\'s 24h key window)', async () => {
      mockStripeInvoicesList.mockResolvedValue({ data: [{ id: 'in_1', amount_paid: 4900 }] });
      mockStripeInvoicePaymentsList.mockResolvedValue({ data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }] });
      mockStripeRefundsList.mockResolvedValueOnce({
        data: [
          { id: 're_failed', status: 'failed', metadata: { invoiceId: 'in_1' } },
          { id: 're_other', status: 'succeeded', metadata: {} },
          { id: 're_1', status: 'succeeded', metadata: { invoiceId: 'in_1' } },
        ],
      });

      await expect(provider.refundFirstPaidInvoice('sub_dup')).resolves.toEqual({ invoiceId: 'in_1', refundId: 're_1' });
      expect(mockStripeRefundsList).toHaveBeenCalledWith({ payment_intent: 'pi_1', limit: 100 });
      expect(mockStripeRefundsCreate).not.toHaveBeenCalled();
    });

    it('refunds nothing when no invoice is paid yet (no charge to refund)', async () => {
      mockStripeInvoicesList.mockResolvedValue({ data: [] });
      await expect(provider.refundFirstPaidInvoice('sub_dup')).resolves.toBeNull();
      expect(mockStripeRefundsCreate).not.toHaveBeenCalled();
    });

    it('refunds nothing when the paid invoice carried no payment (settled by credit balance / $0)', async () => {
      mockStripeInvoicesList.mockResolvedValue({ data: [{ id: 'in_1', amount_paid: 0 }] });
      mockStripeInvoicePaymentsList.mockResolvedValue({ data: [] });
      await expect(provider.refundFirstPaidInvoice('sub_dup')).resolves.toBeNull();
      expect(mockStripeRefundsCreate).not.toHaveBeenCalled();
    });
  });

  describe('updateSubscription', () => {
    it('replaces the subscription item with the new price', async () => {
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        items: { data: [{ id: 'si_item_1' }] },
        metadata: { interval: 'monthly' },
      });
      mockStripeSubscriptionsUpdate.mockResolvedValue({});

      await provider.updateSubscription('sub_stripe_789', 'developer', 'monthly');
      expect(mockStripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_stripe_789', {
        items: [{ id: 'si_item_1', price: 'price_dev_mo' }],
        metadata: { planId: 'developer', interval: 'monthly' },
        proration_behavior: 'create_prorations',
      });
    });

    it('uses the CALLER-supplied interval (not the retrieved metadata) to pick the price', async () => {
      // Stripe still reports the OLD monthly cadence in its metadata, but the
      // caller is moving the sub to annual — the annual price must be selected
      // so billing actually re-cadences (the mischarge fix).
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        items: { data: [{ id: 'si_item_1' }] },
        metadata: { interval: 'monthly' },
      });
      mockStripeSubscriptionsUpdate.mockResolvedValue({});

      await provider.updateSubscription('sub_stripe_789', 'developer', 'annual');
      expect(mockStripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_stripe_789', {
        items: [{ id: 'si_item_1', price: 'price_dev_yr' }],
        metadata: { planId: 'developer', interval: 'annual' },
        proration_behavior: 'create_prorations',
      });
    });

    it('applies a combined plan+interval change at the NEW interval price', async () => {
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        items: { data: [{ id: 'si_item_1' }] },
        metadata: { interval: 'monthly' },
      });
      mockStripeSubscriptionsUpdate.mockResolvedValue({});

      await provider.updateSubscription('sub_stripe_789', 'pro', 'annual');
      expect(mockStripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_stripe_789', {
        items: [{ id: 'si_item_1', price: 'price_pro_yr' }],
        metadata: { planId: 'pro', interval: 'annual' },
        proration_behavior: 'create_prorations',
      });
    });

    it('throws when subscription has no items', async () => {
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        items: { data: [] },
        metadata: {},
      });

      await expect(provider.updateSubscription('sub_stripe_789', 'pro', 'monthly'))
        .rejects.toThrow('has no items');
    });

    it('throws when no price configured for the new plan/interval', async () => {
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        items: { data: [{ id: 'si_item_1' }] },
        metadata: { interval: 'monthly' },
      });

      await expect(provider.updateSubscription('sub_stripe_789', 'enterprise', 'monthly'))
        .rejects.toThrow('No Stripe Price ID configured');
    });
  });

  describe('reactivateSubscription', () => {
    it('clears cancel_at_period_end on the subscription', async () => {
      mockStripeSubscriptionsUpdate.mockResolvedValue({});

      await provider.reactivateSubscription('sub_stripe_789');
      expect(mockStripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_stripe_789', {
        cancel_at_period_end: false,
      });
    });
  });

  describe('hasPaymentMethod', () => {
    it('returns true when the customer has a default payment method', async () => {
      mockStripeCustomersRetrieve.mockResolvedValue({ invoice_settings: { default_payment_method: 'pm_1' } });
      expect(await provider.hasPaymentMethod('cus_1')).toBe(true);
      expect(mockStripePaymentMethodsList).not.toHaveBeenCalled(); // short-circuits
    });

    it('falls back to listing attached payment methods', async () => {
      mockStripeCustomersRetrieve.mockResolvedValue({ invoice_settings: {} });
      mockStripePaymentMethodsList.mockResolvedValue({ data: [{ id: 'pm_2' }] });
      expect(await provider.hasPaymentMethod('cus_1')).toBe(true);
    });

    it('returns false when there is no default and no attached method', async () => {
      mockStripeCustomersRetrieve.mockResolvedValue({ invoice_settings: {} });
      mockStripePaymentMethodsList.mockResolvedValue({ data: [] });
      expect(await provider.hasPaymentMethod('cus_1')).toBe(false);
    });

    it('returns false for a deleted customer', async () => {
      mockStripeCustomersRetrieve.mockResolvedValue({ deleted: true });
      expect(await provider.hasPaymentMethod('cus_1')).toBe(false);
    });

    it('fails CLOSED (false) when the lookup throws', async () => {
      mockStripeCustomersRetrieve.mockRejectedValue(new Error('network'));
      expect(await provider.hasPaymentMethod('cus_1')).toBe(false);
    });
  });

  describe('createBillingPortalSession', () => {
    it('creates a portal session for the customer and returns its URL', async () => {
      mockStripePortalCreate.mockResolvedValue({ url: 'https://billing.stripe.com/session/abc' });
      const url = await provider.createBillingPortalSession('cus_1', 'https://app/dashboard/usage?tab=billing');
      expect(mockStripePortalCreate).toHaveBeenCalledWith({
        customer: 'cus_1',
        return_url: 'https://app/dashboard/usage?tab=billing',
      });
      expect(url).toBe('https://billing.stripe.com/session/abc');
    });
  });

  describe('getSubscription', () => {
    it('maps status + the items\' period end + cancel_at_period_end from Stripe', async () => {
      const unix = Math.floor(new Date('2026-09-01T00:00:00.000Z').getTime() / 1000);
      // The period is on the subscription ITEMS since API 2025-03-31; a top-level
      // current_period_end is not read.
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        status: 'active',
        cancel_at_period_end: false,
        current_period_end: 1,
        items: {
          data: [
            { current_period_start: unix - 2_592_000, current_period_end: unix + 86_400 },
            { current_period_start: unix - 2_592_000, current_period_end: unix },
          ],
        },
      });
      const view = await provider.getSubscription('sub_stripe_live');
      expect(view).toEqual({
        status: 'active',
        currentPeriodStart: new Date((unix - 2_592_000) * 1000),
        currentPeriodEnd: new Date(unix * 1000),
        cancelAtPeriodEnd: false,
      });
    });

    it('maps a canceled Stripe status to canceled', async () => {
      mockStripeSubscriptionsRetrieve.mockResolvedValue({
        status: 'canceled', current_period_end: 1_700_000_000, cancel_at_period_end: false,
      });
      const view = await provider.getSubscription('sub_stripe_dead');
      expect(view?.status).toBe('canceled');
    });

    it('reports canceled when Stripe returns resource_missing (fully deleted)', async () => {
      const err = Object.assign(new Error('No such subscription'), { code: 'resource_missing' });
      mockStripeSubscriptionsRetrieve.mockRejectedValue(err);
      const view = await provider.getSubscription('sub_gone');
      expect(view).toEqual({ status: 'canceled' });
    });

    it('rethrows a transient error so the caller does NOT downgrade', async () => {
      mockStripeSubscriptionsRetrieve.mockRejectedValue(new Error('network blip'));
      await expect(provider.getSubscription('sub_x')).rejects.toThrow('network blip');
    });
  });
});
