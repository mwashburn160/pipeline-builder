// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for reportMarketplaceAddonUsage — resolves an account's Marketplace
 * customer + add-on set and hands off to the provider's BatchMeterUsage. The
 * provider and its AWS clients are mocked; this covers the skip/dispatch/error
 * branches of the report helper, not the AWS call itself (see providers.test.ts).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// createScheduler is constructed at module load; start() invokes run() so the
// cadence tests can assert the cycle's effects (the interval itself is api-core's
// concern). Capture the scheduler so tests can drive start/stop.
const schedulerStart = jest.fn<AnyFn>();
const schedulerStop = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockAuditRecord,
  createScheduler: (opts: { run: () => Promise<void> }) => ({
    start: () => { schedulerStart(); void opts.run(); },
    stop: () => { schedulerStop(); },
  }),
}));

// incCounter (metrics) comes from api-server — stub so no real registry loads.
const mockIncCounter = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter: (...a: unknown[]) => mockIncCounter(...a) }));

// Pass-through tenant-context wrapper (real one is AsyncLocalStorage-backed).
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  runWithTenantContext: <T>(_ctx: unknown, fn: () => T): T => fn(),
}));

// Credit realization collaborators — stub so this suite covers the cycle's own
// orchestration (planning is unit-tested in marketplace-credit.test).
const mockCreateBillingEvent = jest.fn<(...a: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/helpers/billing-helpers.js', () => ({ createBillingEvent: (...a: unknown[]) => mockCreateBillingEvent(...a) }));
const mockGrantPeriodicCredits = jest.fn<(...a: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/helpers/discount-helpers.js', () => ({ grantPeriodicCredits: (...a: unknown[]) => mockGrantPeriodicCredits(...a) }));
const mockGrantRecurringPromotions = jest.fn<(...a: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/helpers/promotion-engine.js', () => ({ grantRecurringPromotions: (...a: unknown[]) => mockGrantRecurringPromotions(...a) }));
const mockCompactStoredCreditLedger = jest.fn<(...a: unknown[]) => Promise<boolean>>().mockResolvedValue(false);
jest.unstable_mockModule('../src/helpers/credit-ledger-compaction.js', () => ({ compactStoredCreditLedger: (...a: unknown[]) => mockCompactStoredCreditLedger(...a) }));
const mockRecordMarketplaceConsumption = jest.fn<(...a: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/helpers/billing-ledger.js', () => ({ recordMarketplaceConsumption: (...a: unknown[]) => mockRecordMarketplaceConsumption(...a) }));
const mockAuditRecord = jest.fn<AnyFn>();

const mockSubscriptionFindOne = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSubscriptionFind = jest.fn<(...args: unknown[]) => unknown>();
const mockSubscriptionFindOneAndUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSubscriptionFindById = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: {
    findOne: (...args: unknown[]) => mockSubscriptionFindOne(...args),
    find: (...args: unknown[]) => mockSubscriptionFind(...args),
    findOneAndUpdate: (...args: unknown[]) => mockSubscriptionFindOneAndUpdate(...args),
    findById: (...args: unknown[]) => mockSubscriptionFindById(...args),
  },
}));

// The provider must be a real AWSMarketplaceProvider *instance* for the helper's
// `instanceof` guard, but with meterAddonUsage stubbed. Mock the module's class
// with one whose prototype method we control.
const mockMeterAddonUsage = jest.fn<(...args: unknown[]) => Promise<unknown>>();
class FakeAWSMarketplaceProvider {
  meterAddonUsage(...args: unknown[]) { return mockMeterAddonUsage(...args); }
}
jest.unstable_mockModule('../src/providers/aws-marketplace-provider.js', () => ({
  AWSMarketplaceProvider: FakeAWSMarketplaceProvider,
}));

const mockGetPaymentProvider = jest.fn<() => unknown>();
jest.unstable_mockModule('../src/providers/provider-factory.js', () => ({
  getPaymentProvider: () => mockGetPaymentProvider(),
}));

// Config gates — mutate per test.
const mockConfig = {
  billingProvider: 'aws-marketplace' as string,
  meteringEnabled: true,
  meteringIntervalMs: 3600000,
  marketplace: {
    creditsEnabled: false,
    meteringEnabled: true,
    bundleToDimensionMap: { seat_pack: 'seats' } as Record<string, string>,
    dimensionPriceMap: { seats: 1000 } as Record<string, number>,
    drawdownDryRun: false,
  },
};
jest.unstable_mockModule('../src/config.js', () => ({ config: mockConfig }));

const { reportMarketplaceAddonUsage, reportAllMarketplaceAddonUsage, startMarketplaceMetering, stopMarketplaceMetering } =
  await import('../src/helpers/marketplace-metering.js');

/** Wire Subscription.find(...).select(...).lean().cursor() to stream the given rows. */
function findResolves(rows: unknown[]) {
  mockSubscriptionFind.mockReturnValue({
    select: () => ({
      lean: () => ({
        cursor: () => ({
          async* [Symbol.asyncIterator]() { yield* rows; },
        }),
      }),
    }),
  });
}

const LICENSE = 'arn:aws:license-manager::111122223333:license:l-c650855e87734887b28b61decef25bef';

const activeSub = (over: Record<string, unknown> = {}) => ({
  orgId: 'org-1',
  status: 'active',
  externalCustomerId: LICENSE,
  metadata: { awsLicenseArn: LICENSE },
  addons: [{ bundleId: 'seat_pack', quantity: 2 }],
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.billingProvider = 'aws-marketplace';
  mockConfig.meteringEnabled = true;
  mockConfig.marketplace.creditsEnabled = false; // credit realization off unless a test opts in
  mockConfig.marketplace.drawdownDryRun = false;
  mockConfig.marketplace.bundleToDimensionMap = { seat_pack: 'seats' };
  mockConfig.marketplace.dimensionPriceMap = { seats: 1000 };
  mockGetPaymentProvider.mockReturnValue(new FakeAWSMarketplaceProvider());
  mockMeterAddonUsage.mockResolvedValue({ metered: 1, skipped: [], unprocessed: 0 });
});

describe('reportMarketplaceAddonUsage', () => {
  it('skips when the billing provider is not aws-marketplace', async () => {
    mockConfig.billingProvider = 'stripe';
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(out).toEqual({ status: 'skipped', reason: 'not-marketplace' });
    expect(mockSubscriptionFindOne).not.toHaveBeenCalled();
  });

  it('skips when there is no active subscription', async () => {
    mockSubscriptionFindOne.mockResolvedValue(null);
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(out).toEqual({ status: 'skipped', reason: 'no-subscription' });
  });

  it('skips when the subscription carries no Marketplace license', async () => {
    mockSubscriptionFindOne.mockResolvedValue(activeSub({ metadata: {} }));
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(out).toEqual({ status: 'skipped', reason: 'no-license' });
  });

  it('skips when the account has no add-ons', async () => {
    mockSubscriptionFindOne.mockResolvedValue(activeSub({ addons: [] }));
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(out).toEqual({ status: 'skipped', reason: 'no-addons' });
  });

  it('skips when the resolved provider is not the Marketplace provider', async () => {
    mockSubscriptionFindOne.mockResolvedValue(activeSub());
    mockGetPaymentProvider.mockReturnValue({ notAProvider: true });
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(out).toEqual({ status: 'skipped', reason: 'provider-mismatch' });
  });

  it('meters using the awsLicenseArn and the current add-on set', async () => {
    mockSubscriptionFindOne.mockResolvedValue(activeSub());
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(mockMeterAddonUsage).toHaveBeenCalledWith(LICENSE, [{ bundleId: 'seat_pack', quantity: 2 }], expect.any(Date));
    expect(out).toEqual({ status: 'metered', result: { metered: 1, skipped: [], unprocessed: 0 } });
  });

  it('returns an error outcome (does not throw) when metering fails', async () => {
    mockSubscriptionFindOne.mockResolvedValue(activeSub());
    mockMeterAddonUsage.mockRejectedValue(new Error('throttled'));
    const out = await reportMarketplaceAddonUsage('org-1');
    expect(out).toEqual({ status: 'error', error: 'Error: throttled' });
  });
});

describe('reportMarketplaceAddonUsage — usage-credit realization', () => {
  const creditSub = (over: Record<string, unknown> = {}) => activeSub({
    _id: { toString: () => 'sub-1' },
    interval: 'monthly',
    // Anchored on the 15th: the credit and consumption period is the
    // subscription's own, not the calendar month the cycle ran in.
    currentPeriodStart: new Date('2026-07-15T00:00:00Z'),
    currentPeriodEnd: new Date('2026-08-15T00:00:00Z'),
    creditBalanceCents: 3000,
    addons: [{ bundleId: 'seat_pack', quantity: 3 }],
    ...over,
  });

  // Route the two atomic claims by their query shape.
  function claims({ period, hour }: { period?: unknown; hour?: unknown }) {
    mockSubscriptionFindOneAndUpdate.mockImplementation((query: any) => {
      if (query['metadata.lastCreditPeriod']) return Promise.resolve(period ?? null);
      if (query['metadata.lastDrawdownHour']) return Promise.resolve(hour ?? null);
      return Promise.resolve(null);
    });
  }

  beforeEach(() => { mockConfig.marketplace.creditsEnabled = true; });

  it('withholds units, draws the credit down once, records consumption, emits credit_consumed', async () => {
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub()); // period already granted → reload
    claims({ period: null, hour: { creditBalanceCents: 0 } });

    await reportMarketplaceAddonUsage('org-1', new Date('2026-07-29T14:00:00Z'));

    // $30 credit @ $10/seat withholds all 3 → report quantity 0.
    expect(mockMeterAddonUsage).toHaveBeenCalledWith(LICENSE, [{ bundleId: 'seat_pack', quantity: 0 }], expect.any(Date));
    // B1: consumption recorded on a per-period BillingInvoice row (dashboard visibility).
    expect(mockRecordMarketplaceConsumption).toHaveBeenCalledWith('org-1', '2026-07-15', new Date('2026-07-15T00:00:00Z'), new Date('2026-08-15T00:00:00Z'), 3000);
    // B2: the drawdown update decrements the balance but does NOT $push a per-hour creditLedger entry.
    const hourUpdate = mockSubscriptionFindOneAndUpdate.mock.calls.find((c: any) => c[0]['metadata.lastDrawdownHour'])?.[1] as any;
    expect(hourUpdate.$push).toBeUndefined();
    expect(hourUpdate.$inc).toEqual({ creditBalanceCents: -3000 });
    expect(mockCreateBillingEvent).toHaveBeenCalledWith('org-1', 'credit_consumed', { consumedCents: 3000, dimensions: 1, partial: false }, 'sub-1');
    expect(mockCreateBillingEvent).toHaveBeenCalledWith('org-1', 'credit_exhausted', { previousCents: 3000 }, 'sub-1');
    expect(mockIncCounter).toHaveBeenCalledWith('billing_marketplace_credit_consumed_total', {});
  });

  it('does NOT draw down twice in the same hour (reservation lost → FULL usage reported, no event)', async () => {
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    claims({ period: null, hour: null }); // hour already claimed by another cycle/pod

    await reportMarketplaceAddonUsage('org-1');
    // No reservation → no discount at AWS: the credit stays on the balance, so the
    // usage must not be withheld (it was discounted AND kept before).
    expect(mockMeterAddonUsage).toHaveBeenCalledWith(LICENSE, [{ bundleId: 'seat_pack', quantity: 3 }], expect.any(Date));
    expect(mockCreateBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_consumed', expect.anything(), expect.anything());
  });

  it('reserves the credit BEFORE reporting the reduced quantities', async () => {
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    claims({ period: null, hour: { creditBalanceCents: 0 } });

    await reportMarketplaceAddonUsage('org-1');
    const reserveIdx = mockSubscriptionFindOneAndUpdate.mock.calls.findIndex((c: any) => c[0]['metadata.lastDrawdownHour']?.$ne);
    expect(reserveIdx).toBeGreaterThanOrEqual(0);
    expect(mockSubscriptionFindOneAndUpdate.mock.invocationCallOrder[reserveIdx])
      .toBeLessThan(mockMeterAddonUsage.mock.invocationCallOrder[0]);
  });

  it('restores the reserved credit AND frees the hour when the AWS report fails', async () => {
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    claims({ period: null, hour: { creditBalanceCents: 0 } });
    mockMeterAddonUsage.mockRejectedValue(new Error('throttled'));

    const out = await reportMarketplaceAddonUsage('org-1', new Date('2026-07-29T14:00:00Z'));
    expect(out.status).toBe('error');
    expect(mockSubscriptionFindOneAndUpdate).toHaveBeenCalledWith(
      { '_id': expect.anything(), 'metadata.lastDrawdownHour': '2026-07-29T14' },
      { $inc: { creditBalanceCents: 3000 }, $unset: { 'metadata.lastDrawdownHour': '' } },
    );
    expect(mockCreateBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_consumed', expect.anything(), expect.anything());
  });

  it('meters a failed restore loudly instead of throwing', async () => {
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    mockSubscriptionFindOneAndUpdate.mockImplementation((query: any) => {
      if (query['metadata.lastDrawdownHour']?.$ne) return Promise.resolve({ creditBalanceCents: 0 });
      if (query['metadata.lastDrawdownHour']) return Promise.reject(new Error('mongo down'));
      return Promise.resolve(null);
    });
    mockMeterAddonUsage.mockRejectedValue(new Error('throttled'));

    await expect(reportMarketplaceAddonUsage('org-1')).resolves.toMatchObject({ status: 'error' });
    expect(mockIncCounter).toHaveBeenCalledWith('billing_marketplace_credit_restore_failed_total', {});
  });

  it('gives back the reserved credit for a dimension AWS did not accept (proportional, not all-or-nothing)', async () => {
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    claims({ period: null, hour: { creditBalanceCents: 0 } });
    // AWS returned the ONLY withheld dimension ('seats') as unprocessed → the
    // reduced quantity was never applied, so no credit may be consumed for it
    // (otherwise it would be discounted again next cycle).
    mockMeterAddonUsage.mockResolvedValue({ metered: 0, skipped: [], unprocessed: 1, unprocessedDimensions: ['seats'] });

    await reportMarketplaceAddonUsage('org-1');
    // Restored WITHOUT freeing the hour (a same-hour retry reports full usage).
    expect(mockSubscriptionFindOneAndUpdate).toHaveBeenCalledWith({ _id: expect.anything() }, { $inc: { creditBalanceCents: 3000 } });
    expect(mockCreateBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_consumed', expect.anything(), expect.anything());
  });

  // A Marketplace listing prices dimensions per HOUR in fractional cents
  // ($0.06847945 = 6.847945¢). The balance stays whole cents; the sub-cent part
  // of the withheld value rides on metadata.drawdownResidueMicroCents.
  describe('fractional hourly prices', () => {
    beforeEach(() => { mockConfig.marketplace.dimensionPriceMap = { seats: 6.847945 }; });

    it('debits whole cents, stores the sub-cent residue, and records the cents debited', async () => {
      // 3 seats = 20.543835¢ → debit 21¢, residue 0.456165¢ (456165 micro-cents).
      mockSubscriptionFindOne.mockResolvedValue(creditSub({ creditBalanceCents: 100 }));
      mockSubscriptionFindById.mockResolvedValue(creditSub({ creditBalanceCents: 100 }));
      claims({ period: null, hour: { creditBalanceCents: 79 } });

      await reportMarketplaceAddonUsage('org-1', new Date('2026-07-29T14:00:00Z'));
      expect(mockMeterAddonUsage).toHaveBeenCalledWith(LICENSE, [{ bundleId: 'seat_pack', quantity: 0 }], expect.any(Date));
      const reserve = mockSubscriptionFindOneAndUpdate.mock.calls.find((c: any) => c[0]['metadata.lastDrawdownHour']?.$ne) as any;
      expect(reserve[0].creditBalanceCents).toEqual({ $gte: 21 });
      expect(reserve[0]['metadata.drawdownResidueMicroCents']).toBeUndefined(); // no residue yet → no guard
      expect(reserve[1].$inc).toEqual({ 'creditBalanceCents': -21, 'metadata.drawdownResidueMicroCents': 456_165 });
      expect(mockRecordMarketplaceConsumption).toHaveBeenCalledWith('org-1', '2026-07-15', expect.any(Date), expect.any(Date), 21);
      expect(mockCreateBillingEvent).toHaveBeenCalledWith('org-1', 'credit_consumed', { consumedCents: 21, dimensions: 1, partial: false }, 'sub-1');
    });

    it('spends a stored residue first, and guards it so it can never go negative', async () => {
      // Residue 0.9¢ + 3 seats (20.543835¢) → debit 20¢, residue 0.356165¢.
      const sub = creditSub({ creditBalanceCents: 100, metadata: { awsLicenseArn: LICENSE, drawdownResidueMicroCents: 900_000 } });
      mockSubscriptionFindOne.mockResolvedValue(sub);
      mockSubscriptionFindById.mockResolvedValue(sub);
      claims({ period: null, hour: { creditBalanceCents: 80 } });

      await reportMarketplaceAddonUsage('org-1', new Date('2026-07-29T14:00:00Z'));
      const reserve = mockSubscriptionFindOneAndUpdate.mock.calls.find((c: any) => c[0]['metadata.lastDrawdownHour']?.$ne) as any;
      expect(reserve[0]['metadata.drawdownResidueMicroCents']).toEqual({ $gte: 900_000 });
      expect(reserve[1].$inc).toEqual({ 'creditBalanceCents': -20, 'metadata.drawdownResidueMicroCents': -543_835 });
    });

    it('restores exactly what it reserved (balance AND residue) when the AWS report fails', async () => {
      mockSubscriptionFindOne.mockResolvedValue(creditSub({ creditBalanceCents: 100 }));
      mockSubscriptionFindById.mockResolvedValue(creditSub({ creditBalanceCents: 100 }));
      claims({ period: null, hour: { creditBalanceCents: 79 } });
      mockMeterAddonUsage.mockRejectedValue(new Error('throttled'));

      await reportMarketplaceAddonUsage('org-1', new Date('2026-07-29T14:00:00Z'));
      expect(mockSubscriptionFindOneAndUpdate).toHaveBeenCalledWith(
        { '_id': expect.anything(), 'metadata.lastDrawdownHour': '2026-07-29T14' },
        { $inc: { 'creditBalanceCents': 21, 'metadata.drawdownResidueMicroCents': -456_165 }, $unset: { 'metadata.lastDrawdownHour': '' } },
      );
    });

    it('gives an unaccepted line back as whole cents plus residue', async () => {
      mockSubscriptionFindOne.mockResolvedValue(creditSub({ creditBalanceCents: 100 }));
      mockSubscriptionFindById.mockResolvedValue(creditSub({ creditBalanceCents: 100 }));
      claims({ period: null, hour: { creditBalanceCents: 79 } });
      mockMeterAddonUsage.mockResolvedValue({ metered: 0, skipped: [], unprocessed: 1, unprocessedDimensions: ['seats'] });

      await reportMarketplaceAddonUsage('org-1');
      // Nothing accepted → the exact inverse of the reservation: 21¢ and the
      // 0.456165¢ residue it added both come back.
      expect(mockSubscriptionFindOneAndUpdate).toHaveBeenCalledWith(
        { _id: expect.anything() },
        { $inc: { 'creditBalanceCents': 21, 'metadata.drawdownResidueMicroCents': -456_165 } },
      );
      expect(mockCreateBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_consumed', expect.anything(), expect.anything());
      expect(mockRecordMarketplaceConsumption).not.toHaveBeenCalled();
    });

    it('when only some lines are accepted, keeps exactly their value and records their whole-cent debit', async () => {
      mockConfig.marketplace.bundleToDimensionMap = { seat_pack: 'seats', plugin_pack: 'plugins' };
      mockConfig.marketplace.dimensionPriceMap = { seats: 6.847945, plugins: 1.642466 };
      const sub = creditSub({ creditBalanceCents: 100, addons: [{ bundleId: 'seat_pack', quantity: 3 }, { bundleId: 'plugin_pack', quantity: 2 }] });
      mockSubscriptionFindOne.mockResolvedValue(sub);
      mockSubscriptionFindById.mockResolvedValue(sub);
      claims({ period: null, hour: { creditBalanceCents: 76 } });
      // plugins (2 × 1.642466¢ = 3.284932¢) refused; seats (20.543835¢) accepted.
      mockMeterAddonUsage.mockResolvedValue({ metered: 1, skipped: [], unprocessed: 1, unprocessedDimensions: ['plugins'] });

      await reportMarketplaceAddonUsage('org-1');
      // Reserved: 23.828767¢ → debit 24¢, residue 0.171233¢. Accepted-only would be
      // 21¢ debit, residue 0.456165¢ → give back 3¢ and +0.284932¢.
      const reserve = mockSubscriptionFindOneAndUpdate.mock.calls.find((c: any) => c[0]['metadata.lastDrawdownHour']?.$ne) as any;
      expect(reserve[1].$inc).toEqual({ 'creditBalanceCents': -24, 'metadata.drawdownResidueMicroCents': 171_233 });
      expect(mockSubscriptionFindOneAndUpdate).toHaveBeenCalledWith(
        { _id: expect.anything() },
        { $inc: { 'creditBalanceCents': 3, 'metadata.drawdownResidueMicroCents': 284_932 } },
      );
      expect(mockRecordMarketplaceConsumption).toHaveBeenCalledWith('org-1', '2026-07-15', expect.any(Date), expect.any(Date), 21);
      expect(mockCreateBillingEvent).toHaveBeenCalledWith('org-1', 'credit_consumed', { consumedCents: 21, dimensions: 1, partial: true }, 'sub-1');
    });
  });

  it('dry-run reports FULL quantities and touches nothing', async () => {
    mockConfig.marketplace.drawdownDryRun = true;
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    claims({ period: null });

    await reportMarketplaceAddonUsage('org-1');
    expect(mockMeterAddonUsage).toHaveBeenCalledWith(LICENSE, [{ bundleId: 'seat_pack', quantity: 3 }], expect.any(Date));
    expect(mockCreateBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_consumed', expect.anything(), expect.anything());
  });

  it('re-grants recurring/combo credits once per period, with ATOMIC writes (no full-doc save)', async () => {
    // A full-doc save wrote creditBalanceCents as an absolute value, so another
    // pod's concurrent hourly drawdown ($inc) landing between this pod's read and
    // its save was overwritten — the customer got that credit back for free.
    const granted = creditSub({ save: jest.fn<() => Promise<unknown>>().mockResolvedValue(undefined) });
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub({ creditBalanceCents: 4000 }));
    claims({ period: granted, hour: { creditBalanceCents: 0 } });

    await reportMarketplaceAddonUsage('org-1', new Date('2026-07-29T14:00:00Z'));
    expect(mockGrantPeriodicCredits).toHaveBeenCalledWith(granted, '2026-07-15'); // the period's start date
    expect(mockGrantRecurringPromotions).toHaveBeenCalledWith(granted, '2026-07-15');
    expect(mockCompactStoredCreditLedger).toHaveBeenCalledTimes(1);
    expect((granted as unknown as { save: unknown }).save).not.toHaveBeenCalled();
    // The drawdown plans from the RE-READ balance (the atomic grants did not touch the in-memory doc).
    expect(mockSubscriptionFindById).toHaveBeenCalled();
  });

  it('warns + counts an unrealizable balance (credit but no priced meterable dimension)', async () => {
    mockConfig.marketplace.dimensionPriceMap = {}; // seats now unpriced
    mockSubscriptionFindOne.mockResolvedValue(creditSub());
    mockSubscriptionFindById.mockResolvedValue(creditSub());
    claims({ period: null });

    await reportMarketplaceAddonUsage('org-1');
    expect(mockIncCounter).toHaveBeenCalledWith('billing_marketplace_credit_unrealizable_total', {});
    expect(mockMeterAddonUsage).toHaveBeenCalledWith(LICENSE, [{ bundleId: 'seat_pack', quantity: 3 }], expect.any(Date));
    expect(mockCreateBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_consumed', expect.anything(), expect.anything());
  });
});

describe('reportAllMarketplaceAddonUsage (metering cycle)', () => {
  it('queries only active Marketplace subs that carry add-ons', async () => {
    findResolves([]);
    await reportAllMarketplaceAddonUsage();
    expect(mockSubscriptionFind).toHaveBeenCalledWith({
      'status': 'active',
      'metadata.provider': 'aws-marketplace',
      'addons': { $exists: true, $ne: [] },
    });
  });

  it('reports each account and tallies metered/errors, isolating per-account failure', async () => {
    findResolves([{ orgId: 'org-1' }, { orgId: 'org-2' }, { orgId: 'org-3' }]);
    // org-1 meters ok, org-2 throws (→ error outcome), org-3 meters ok.
    mockSubscriptionFindOne
      .mockResolvedValueOnce(activeSub({ orgId: 'org-1' }))
      .mockResolvedValueOnce(activeSub({ orgId: 'org-2' }))
      .mockResolvedValueOnce(activeSub({ orgId: 'org-3' }));
    mockMeterAddonUsage
      .mockResolvedValueOnce({ metered: 1, skipped: [], unprocessed: 0 })
      .mockRejectedValueOnce(new Error('throttled'))
      .mockResolvedValueOnce({ metered: 1, skipped: [], unprocessed: 0 });

    const summary = await reportAllMarketplaceAddonUsage();
    expect(summary).toEqual({ accounts: 3, metered: 2, errors: 1 });
    expect(mockMeterAddonUsage).toHaveBeenCalledTimes(3);
  });

  it('is a no-op summary when no Marketplace accounts have add-ons', async () => {
    findResolves([]);
    const summary = await reportAllMarketplaceAddonUsage();
    expect(summary).toEqual({ accounts: 0, metered: 0, errors: 0 });
  });
});

describe('startMarketplaceMetering (scheduler gating)', () => {
  it('starts and runs a cycle when provider=aws-marketplace and metering enabled', async () => {
    findResolves([]);
    startMarketplaceMetering();
    expect(schedulerStart).toHaveBeenCalledTimes(1);
    expect(mockSubscriptionFind).toHaveBeenCalled(); // run() fired on start
  });

  it('does NOT start when metering is disabled', () => {
    mockConfig.meteringEnabled = false;
    startMarketplaceMetering();
    expect(schedulerStart).not.toHaveBeenCalled();
  });

  it('does NOT start for a non-Marketplace provider', () => {
    mockConfig.billingProvider = 'stripe';
    startMarketplaceMetering();
    expect(schedulerStart).not.toHaveBeenCalled();
  });

  it('stop() is safe to call', () => {
    stopMarketplaceMetering();
    expect(schedulerStop).toHaveBeenCalled();
  });
});
