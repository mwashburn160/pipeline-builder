// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * helpers/stripe-reversals.ts — the edge branches stripe-reversals.test.ts
 * leaves out: expanded (object) Stripe references, charges without an invoice
 * or customer, missing amounts, a dispute when the Stripe client is not the
 * active provider, a failing reverse-ingest (fail-soft, clawback still runs),
 * and an out-of-band invoice reversal (uncollectible vs void; no id at all).
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { stubModule, type AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock, loggerMock } from './helpers/mock-api-core.js';

const logger = loggerMock();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ createLogger: () => logger }));
const incCounter = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter }));

const createBillingEvent = jest.fn<AnyFn>(async () => undefined);
jest.unstable_mockModule('../src/helpers/billing-helpers.js', () => ({ createBillingEvent }));
const ingestStripeInvoice = jest.fn<AnyFn>(async () => undefined);
const reverseLedgerInvoice = jest.fn<AnyFn>(async () => undefined);
const restoreDisputedLedgerInvoice = jest.fn<AnyFn>(async () => undefined);
jest.unstable_mockModule('../src/helpers/billing-ledger.js', () => ({ ingestStripeInvoice, reverseLedgerInvoice, restoreDisputedLedgerInvoice }));
const clawbackRecentPromotions = jest.fn<AnyFn>(async () => 1);
const regrantDisputeClawback = jest.fn<AnyFn>(async () => 0);
jest.unstable_mockModule('../src/helpers/promotion-engine.js', () => ({ clawbackRecentPromotions, regrantDisputeClawback }));
const findReversalSubscription = jest.fn<AnyFn>();
const findSubscriptionByStripeId = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/helpers/stripe-helpers.js', () => ({
  findReversalSubscription,
  findSubscriptionByStripeId,
  invoiceSubscriptionId: (inv: { subscription?: string }) => inv.subscription,
}));

class StripeProvider {
  constructor(readonly client: unknown) {}
  getStripeClient() { return this.client; }
}
let activeProvider: unknown;
jest.unstable_mockModule('../src/providers/stripe-provider.js', () => ({ StripeProvider }));
jest.unstable_mockModule('../src/providers/provider-factory.js', () => ({ getPaymentProvider: () => activeProvider }));

const { handleChargeRefunded, handleChargeDisputeCreated, handleChargeDisputeClosed, handleInvoiceReversal } = await import('../src/helpers/stripe-reversals.js');

const sub = { _id: { toString: () => 'sub_1' }, orgId: 'org_1' };

const invoicePayments = {
  list: async (params: { payment: { payment_intent: string } }) => ({
    data: [{ invoice: { id: params.payment.payment_intent.replace('pi_', 'in_') } }],
  }),
};

// The reversal reads the paid invoice to find its subscription; these carry none,
// so attribution falls back to the charge's customer.
const invoices = { retrieve: async (id: string) => ({ id }) };

beforeEach(() => {
  jest.clearAllMocks();
  activeProvider = new StripeProvider({ invoicePayments, invoices });
  findReversalSubscription.mockResolvedValue({ subscription: sub, ambiguous: false });
  findSubscriptionByStripeId.mockResolvedValue(sub);
});

describe('charge reversals', () => {
  it('reads EXPANDED payment-intent/invoice/customer objects, and treats missing amounts as 0', async () => {
    await handleChargeRefunded({ id: 'ch_1', payment_intent: { id: 'pi_1' }, customer: { id: 'cus_1' } } as any);
    expect(reverseLedgerInvoice).toHaveBeenCalledWith('in_1', 'refunded', 0);
    expect(findReversalSubscription).toHaveBeenCalledWith('cus_1');
    // No amounts → not a FULL refund → recorded, but nothing clawed back.
    expect(createBillingEvent).toHaveBeenCalledWith('org_1', 'subscription_updated', expect.objectContaining({ reason: 'invoice_refunded', refundedCents: 0, fullyRefunded: false, invoiceId: 'in_1', clawedPromotions: 0, clawbackSkipped: 'partial_reversal' }), 'sub_1');
    expect(clawbackRecentPromotions).not.toHaveBeenCalled();
  });

  it('a charge with no invoice skips the ledger, one with no customer skips the clawback', async () => {
    await handleChargeRefunded({ id: 'ch_2', amount: 100, amount_refunded: 100, refunded: true, customer: { notAnId: 1 } } as any);
    expect(reverseLedgerInvoice).not.toHaveBeenCalled();
    expect(findReversalSubscription).not.toHaveBeenCalled();
    expect(clawbackRecentPromotions).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('without a matching local subscription'), expect.objectContaining({ chargeId: 'ch_2' }));
  });

  it('a clawback failure re-throws (after the idempotent ledger reversal) so Stripe redelivers', async () => {
    clawbackRecentPromotions.mockRejectedValueOnce(new Error('mongo blip'));
    await expect(
      handleChargeRefunded({ id: 'ch_3', amount: 500, amount_refunded: 500, payment_intent: 'pi_3', customer: 'cus_3' } as any),
    ).rejects.toThrow('mongo blip');
    expect(reverseLedgerInvoice).toHaveBeenCalledWith('in_3', 'refunded', 0);
    expect(createBillingEvent).not.toHaveBeenCalled();
  });
});

describe('disputes', () => {
  it('cannot resolve the charge when Stripe is not the active provider', async () => {
    activeProvider = { usageCreditSupport: 'none' };
    await handleChargeDisputeCreated({ id: 'dp_1', charge: { id: 'ch_1' } } as any);
    expect(logger.warn).toHaveBeenCalledWith('Stripe client unavailable — cannot resolve disputed charge', { disputeId: 'dp_1', chargeId: 'ch_1' });
    expect(reverseLedgerInvoice).not.toHaveBeenCalled();
  });

  it('cannot resolve it either when the Stripe provider has no client', async () => {
    activeProvider = new StripeProvider(null);
    await handleChargeDisputeCreated({ id: 'dp_2', charge: 'ch_2' } as any);
    expect(reverseLedgerInvoice).not.toHaveBeenCalled();
  });

  it('treats a missing charge or dispute amount as 0 (net never negative)', async () => {
    const retrieve = jest.fn<AnyFn>(async () => ({ id: 'ch_4', payment_intent: 'pi_4', customer: 'cus_4' }));
    activeProvider = new StripeProvider({ charges: { retrieve }, invoicePayments, invoices, disputes: { retrieve: async () => ({ status: 'needs_response' }) } });
    await handleChargeDisputeCreated({ id: 'dp_4', charge: 'ch_4', status: 'needs_response' } as any);
    expect(reverseLedgerInvoice).toHaveBeenCalledWith('in_4', 'disputed', 0);
    expect(createBillingEvent).toHaveBeenCalledWith('org_1', 'subscription_updated', expect.objectContaining({ disputedCents: 0, disputeStatus: 'needs_response' }), 'sub_1');
  });
});

describe('won disputes', () => {
  const won = (over: Record<string, unknown> = {}) => ({ id: 'dp_w', charge: 'ch_w', status: 'won', ...over }) as any;

  it.each([
    ['no charge id', () => undefined, won({ charge: null })],
    ['no Stripe client', () => { activeProvider = new StripeProvider(null); }, won()],
  ])('cannot restore with %s', async (_label, arrange, dispute) => {
    arrange();
    await handleChargeDisputeClosed(dispute);
    expect(logger.warn).toHaveBeenCalledWith('Won dispute without a resolvable charge — cannot restore', expect.objectContaining({ disputeId: 'dp_w' }));
    expect(restoreDisputedLedgerInvoice).not.toHaveBeenCalled();
  });

  it('a charge with no invoice and no customer restores nothing and re-grants nothing, missing amounts read as 0', async () => {
    activeProvider = new StripeProvider({ charges: { retrieve: async () => ({ id: 'ch_w' }) }, invoicePayments, invoices });
    await handleChargeDisputeClosed(won());
    expect(restoreDisputedLedgerInvoice).not.toHaveBeenCalled();
    expect(findReversalSubscription).not.toHaveBeenCalled();
    expect(regrantDisputeClawback).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Won dispute without a single matching local subscription'), expect.objectContaining({ ambiguous: false }));
  });

  it('a charge with missing amounts restores the row to paid at 0', async () => {
    activeProvider = new StripeProvider({ charges: { retrieve: async () => ({ id: 'ch_w', payment_intent: 'pi_w', customer: 'cus_w' }) }, invoicePayments, invoices });
    await handleChargeDisputeClosed(won());
    expect(restoreDisputedLedgerInvoice).toHaveBeenCalledWith('in_w', 'paid', 0);
    expect(regrantDisputeClawback).toHaveBeenCalledWith(sub, 'dp_w');
  });
});

describe('invoice-level reversals', () => {
  /** The handler re-reads the invoice; Stripe answers with `live` (the event itself by default). */
  const reversal = async (event: Record<string, unknown>, live: Record<string, unknown> = event) => {
    activeProvider = new StripeProvider({ invoicePayments, invoices: { retrieve: async () => live } });
    await handleInvoiceReversal(event as any, 'invoice_voided');
  };

  it('a failing reverse-ingest is fail-soft: the clawback still runs', async () => {
    ingestStripeInvoice.mockRejectedValueOnce(new Error('ledger down'));
    await reversal({ id: 'in_5', status: 'void', subscription: 'sub_stripe' });
    expect(logger.warn).toHaveBeenCalledWith('Ledger reverse-ingest failed', expect.objectContaining({ invoiceId: 'in_5', error: 'ledger down' }));
    expect(clawbackRecentPromotions).toHaveBeenCalled();
  });

  it.each([
    ['uncollectible', 'uncollectible'],
    ['void', 'void'],
  ])('an out-of-band %s invoice flips its ledger row to %s', async (status, expected) => {
    findSubscriptionByStripeId.mockResolvedValue(null);
    await reversal({ id: 'in_6', status, subscription: 'sub_gone' });
    expect(reverseLedgerInvoice).toHaveBeenCalledWith('in_6', expected, 0);
    expect(clawbackRecentPromotions).not.toHaveBeenCalled();
  });

  it.each(['open', 'paid'])('an out-of-band invoice Stripe now reports %s is not reversed (a stale event)', async (status) => {
    findSubscriptionByStripeId.mockResolvedValue(null);
    await reversal({ id: 'in_6', status: 'uncollectible', subscription: 'sub_gone' }, { id: 'in_6', status, subscription: 'sub_gone' });
    expect(reverseLedgerInvoice).not.toHaveBeenCalled();
    expect(clawbackRecentPromotions).not.toHaveBeenCalled();
  });

  it('an invoice with neither a subscription nor an id is only logged', async () => {
    await handleInvoiceReversal({ status: 'void' } as any, 'invoice_voided');
    expect(findSubscriptionByStripeId).not.toHaveBeenCalled();
    expect(reverseLedgerInvoice).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Invoice reversal without a matching local subscription', expect.objectContaining({ reason: 'invoice_voided' }));
  });
});
