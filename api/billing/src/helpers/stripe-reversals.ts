// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Stripe REVERSAL handling — refunds, disputes (and their won outcome), and
 * voided/uncollectible invoices — plus the shared clawback tail they all run.
 *
 * Dispatched by routes/stripe-webhook.ts.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { incCounter } from '@pipeline-builder/api-server';
import type Stripe from 'stripe';
import { createBillingEvent } from './billing-helpers.js';
import { ingestStripeInvoice, restoreDisputedLedgerInvoice, reverseLedgerInvoice } from './billing-ledger.js';
import { clawbackRecentPromotions, regrantDisputeClawback } from './promotion-engine.js';
import { findReversalSubscription, findSubscriptionByStripeId, invoiceSubscriptionId } from './stripe-helpers.js';
import type { SubscriptionDocument } from '../models/subscription.js';
import { getPaymentProvider } from '../providers/provider-factory.js';
import { StripeProvider } from '../providers/stripe-provider.js';

const logger = createLogger('stripe-reversals');

function idOf(ref: unknown): string | undefined {
  if (typeof ref === 'string') return ref;
  if (ref && typeof ref === 'object' && typeof (ref as { id?: unknown }).id === 'string') {
    return (ref as { id: string }).id;
  }
  return undefined;
}

/** The Stripe client, when Stripe is the active provider and has one. */
function activeStripeClient(): Stripe | null {
  const active = getPaymentProvider();
  return active instanceof StripeProvider ? active.getStripeClient() : null;
}

/**
 * The invoice a charge paid, or undefined for a charge that paid none (a
 * one-off). Since Stripe API 2025-03-31 a Charge carries no `invoice`: the link
 * is the InvoicePayment recorded against the charge's PaymentIntent. Reading the
 * removed field returned undefined for every charge, so no refund or dispute
 * ever reversed its ledger row. A failed lookup throws, so the webhook 500s and
 * Stripe redelivers rather than the reversal being skipped for good.
 */
async function chargeInvoiceId(charge: Stripe.Charge, stripe: Stripe | null): Promise<string | undefined> {
  const paymentIntent = idOf(charge.payment_intent);
  if (!paymentIntent || !stripe) return undefined;
  const payments = await stripe.invoicePayments.list({
    payment: { type: 'payment_intent', payment_intent: paymentIntent },
    limit: 1,
  });
  return idOf(payments.data[0]?.invoice);
}

/**
 * The local subscription a charge-level reversal belongs to, and whether the
 * charge alone could not tell. The charge's INVOICE names its subscription, so
 * that decides first: resolving by customer only made every customer who had
 * cancelled and resubscribed (two rows, one customer) ambiguous, and the
 * clawback then never ran for them — cancel, resubscribe, take the signup
 * promotion, refund. The customer is the fallback for a charge that paid no
 * invoice, or an invoice whose subscription has no local row. A failed invoice
 * read throws so Stripe redelivers.
 */
async function reversalSubscription(
  charge: Stripe.Charge,
  invoiceId: string | undefined,
  stripe: Stripe | null,
): Promise<{ subscription: SubscriptionDocument | null; ambiguous: boolean }> {
  if (invoiceId && stripe) {
    const stripeSubscriptionId = invoiceSubscriptionId(await stripe.invoices.retrieve(invoiceId));
    const bySubscription = stripeSubscriptionId ? await findSubscriptionByStripeId(stripeSubscriptionId) : null;
    if (bySubscription) return { subscription: bySubscription, ambiguous: false };
  }
  const customerId = idOf(charge.customer);
  return customerId ? findReversalSubscription(customerId) : { subscription: null, ambiguous: false };
}

/**
 * Shared reversal tail: claw back promotion credits granted inside the clawback
 * window (the subscribe-grab-refund defense; charge reversals only when FULL —
 * see {@link isFullReversal}) and record a `subscription_updated`
 * row tagging the reversal reason. `clawbackRecentPromotions` reverses via atomic
 * updates (no `subscription.save()` — a save here would overwrite the
 * tombstoned rows with the stale in-memory ones), so this NEVER saves the
 * subscription. A clawback error THROWS: answering 200 told Stripe the reversal
 * was done and the fraud defense never ran. The redelivery is safe — the ledger
 * reversal converges (precedence + `$min`) and the clawback tombstones each row
 * under a guard, so nothing is reversed twice.
 */
async function clawbackAndRecordReversal(
  subscription: SubscriptionDocument,
  reason: string,
  details: Record<string, unknown>,
  /** False for a PARTIAL charge reversal: record it, but claw back nothing. */
  clawback = true,
  /** Tags the clawback with its reversal (`dispute:<id>`) so a won dispute can undo it. */
  clawbackRef?: string,
): Promise<void> {
  const clawedPromotions = clawback
    ? await (clawbackRef ? clawbackRecentPromotions(subscription, undefined, clawbackRef) : clawbackRecentPromotions(subscription))
    : 0;
  await createBillingEvent(subscription.orgId, 'subscription_updated', {
    provider: 'stripe', reason, clawedPromotions, ...(clawback ? {} : { clawbackSkipped: 'partial_reversal' }), ...details,
  }, subscription._id.toString());
}

/**
 * Is a charge reversal of `reversedCents` a FULL one? Only a full refund/dispute
 * triggers the promotion clawback: promotion grants carry no link to the invoice
 * whose charge is reversed, so the clawback takes back EVERY recent grant — fair
 * for a subscribe-grab-refund (the whole payment comes back), but a partial
 * goodwill/proration refund used to strip a paying customer's signup credit too.
 * A partial refund topped up later arrives with the cumulative `amount_refunded`,
 * so the clawback still fires once the charge is fully reversed.
 */
function isFullReversal(chargeCents: number, reversedCents: number): boolean {
  return chargeCents > 0 && reversedCents >= chargeCents;
}

/**
 * Apply a charge-level reversal (refund or dispute): reverse the ledger row for the
 * charge's invoice and claw back recently-granted promotion credits. The
 * subscription is resolved by {@link reversalSubscription} (a Charge/Dispute has
 * no subscription field); the ledger row is reversed by the INVOICE the charge
 * paid. Both are independent — a charge with no invoice (non-subscription charge)
 * skips the ledger reversal; a charge with no matched local subscription skips
 * clawback.
 */
async function applyChargeReversal(
  charge: Stripe.Charge,
  ledgerStatus: 'refunded' | 'disputed',
  reason: string,
  netAmountPaidCents: number,
  details: Record<string, unknown>,
  stripe: Stripe | null,
  /** Whether the reversal is full — gates the promotion clawback. */
  fullReversal: boolean,
  clawbackRef?: string,
): Promise<void> {
  const invoiceId = await chargeInvoiceId(charge, stripe);
  const customerId = idOf(charge.customer);

  if (invoiceId) {
    await reverseLedgerInvoice(invoiceId, ledgerStatus, netAmountPaidCents);
  }

  const { subscription, ambiguous } = await reversalSubscription(charge, invoiceId, stripe);
  if (!subscription) {
    if (ambiguous) {
      // Multiple subs share this customer (cancel→resubscribe) and no invoice named
      // one of them: the charge can't be attributed. Ledger is already reversed (keyed
      // by invoice); skip the sub-scoped clawback so we don't claw the wrong sub's
      // promotions, and flag it for operator review.
      incCounter('billing_charge_reversal_ambiguous_sub_total', { reason });
      logger.warn('Charge reversal: multiple subscriptions for customer — ledger reversed, clawback skipped (ambiguous attribution)', {
        reason, chargeId: charge.id, invoiceId, customerId,
      });
    } else {
      logger.warn('Charge reversal without a matching local subscription — ledger reversed, no clawback', {
        reason, chargeId: charge.id, invoiceId, customerId,
      });
    }
    return;
  }
  await clawbackAndRecordReversal(subscription, reason, { ...details, invoiceId }, fullReversal, clawbackRef);
  logger.info('Stripe charge reversal processed', { orgId: subscription.orgId, reason, chargeId: charge.id, invoiceId, fullReversal });
}

/**
 * `charge.refunded` — a (possibly partial) refund settled. Stripe sends the
 * cumulative `amount_refunded` each time, so the net still-paid amount is
 * `amount − amount_refunded` (idempotent absolute).
 */
export async function handleChargeRefunded(charge: Stripe.Charge): Promise<void> {
  const netPaidCents = Math.max(0, (charge.amount ?? 0) - (charge.amount_refunded ?? 0));
  const fullyRefunded = charge.refunded === true || isFullReversal(charge.amount ?? 0, charge.amount_refunded ?? 0);
  await applyChargeReversal(charge, 'refunded', 'invoice_refunded', netPaidCents, {
    refundedCents: charge.amount_refunded ?? 0,
    fullyRefunded,
  }, activeStripeClient(), fullyRefunded);
}

/**
 * `charge.dispute.created` — a chargeback opened. The Dispute event carries only
 * the charge id, so we re-fetch the Charge (for its invoice + customer). The
 * disputed funds are withdrawn, so net still-paid = `charge.amount − amount_refunded − dispute.amount`.
 */
export async function handleChargeDisputeCreated(dispute: Stripe.Dispute): Promise<void> {
  const chargeId = idOf(dispute.charge);
  if (!chargeId) {
    logger.warn('Stripe dispute without a charge id — cannot reverse', { disputeId: dispute.id });
    return;
  }
  const stripe = activeStripeClient();
  if (!stripe) {
    logger.warn('Stripe client unavailable — cannot resolve disputed charge', { disputeId: dispute.id, chargeId });
    return;
  }
  // Re-fetch the charge (the Dispute event carries only the charge id). If the
  // retrieve fails we RE-THROW: the ledger reversal + promotion clawback (the
  // subscribe-grab-refund fraud defense) are all-or-nothing on this fetch, so
  // swallowing the error and returning 200 would tell Stripe "done" and it would
  // NOT redeliver — permanently skipping the reversal on any transient blip.
  // Throwing lets the dispatcher release the dedupe lease + 500 so Stripe retries
  // over its ~3-day window (disputes are rare; a few retries are fine). The metric
  // surfaces a persistently-failing dispute for operator follow-up.
  // Stripe delivers unordered and redelivers a failed event for days, so this
  // event can be processed after the dispute was already WON — re-read it, and
  // leave a won dispute alone (its `charge.dispute.closed` restored the row).
  let current: Stripe.Dispute;
  try {
    current = await stripe.disputes.retrieve(dispute.id);
  } catch (err) {
    incCounter('billing_dispute_retrieve_failed_total', { reason: 'dispute_retrieve_error' });
    logger.error('Stripe dispute re-read failed — rethrowing so Stripe redelivers', { disputeId: dispute.id, error: errorMessage(err) });
    throw err;
  }
  if (current.status === 'won') {
    logger.info('Stripe dispute already won — the created event reverses nothing', { disputeId: dispute.id });
    return;
  }
  const charge = await retrieveDisputedCharge(stripe, dispute, chargeId);
  // A dispute covers what is LEFT on the charge, so a refund made before it is
  // part of the reversal too: refund 19 then dispute the remaining 30 of a 49
  // charge leaves nothing collected, and is a FULL reversal for the clawback.
  // Counting the dispute alone recorded 19 as still paid and skipped the
  // clawback, so splitting a reversal into refund + dispute bypassed it.
  const reversedCents = (charge.amount_refunded ?? 0) + (dispute.amount ?? 0);
  const netPaidCents = Math.max(0, (charge.amount ?? 0) - reversedCents);
  await applyChargeReversal(charge, 'disputed', 'invoice_disputed', netPaidCents, {
    disputedCents: dispute.amount ?? 0,
    disputeStatus: dispute.status,
  }, stripe, isFullReversal(charge.amount ?? 0, reversedCents), `dispute:${dispute.id}`);
}

/** Re-fetch a dispute's charge; a failure re-throws so Stripe redelivers. */
async function retrieveDisputedCharge(stripe: Stripe, dispute: Stripe.Dispute, chargeId: string): Promise<Stripe.Charge> {
  try {
    return await stripe.charges.retrieve(chargeId);
  } catch (err) {
    incCounter('billing_dispute_retrieve_failed_total', { reason: 'charge_retrieve_error' });
    logger.error('Stripe dispute charge retrieve failed — rethrowing so Stripe redelivers', {
      disputeId: dispute.id, chargeId, error: errorMessage(err),
    });
    throw err;
  }
}

/**
 * `charge.dispute.closed` — a chargeback was decided. Only a WON dispute changes
 * anything: the disputed funds came back, so the ledger row leaves `disputed` for
 * the state the charge's refund history allows (`paid`, or `refunded` with the
 * refund still counted — see {@link restoreDisputedLedgerInvoice}), and the
 * promotion credit this dispute clawed back is re-granted, idempotently per
 * dispute id ({@link regrantDisputeClawback}). `lost` (and an inquiry's
 * `warning_closed`) leave the reversal standing. Dedupe is the dispatcher's
 * per-event claim; both writes are idempotent, so a failure re-throws for a
 * redelivery rather than half-applying.
 */
export async function handleChargeDisputeClosed(dispute: Stripe.Dispute): Promise<void> {
  if (dispute.status !== 'won') {
    logger.info('Stripe dispute closed without a win — reversal stands', { disputeId: dispute.id, status: dispute.status });
    return;
  }
  const chargeId = idOf(dispute.charge);
  const stripe = activeStripeClient();
  if (!chargeId || !stripe) {
    logger.warn('Won dispute without a resolvable charge — cannot restore', { disputeId: dispute.id, chargeId });
    return;
  }
  const charge = await retrieveDisputedCharge(stripe, dispute, chargeId);
  const refundedCents = charge.amount_refunded ?? 0;
  const invoiceId = await chargeInvoiceId(charge, stripe);
  if (invoiceId) {
    await restoreDisputedLedgerInvoice(invoiceId, refundedCents > 0 ? 'refunded' : 'paid', (charge.amount ?? 0) - refundedCents);
  }

  const customerId = idOf(charge.customer);
  const { subscription, ambiguous } = await reversalSubscription(charge, invoiceId, stripe);
  if (!subscription) {
    logger.warn('Won dispute without a single matching local subscription — ledger restored, nothing re-granted', {
      disputeId: dispute.id, chargeId, invoiceId, customerId, ambiguous,
    });
    return;
  }
  const regrantedPromotions = await regrantDisputeClawback(subscription, dispute.id);
  await createBillingEvent(subscription.orgId, 'subscription_updated', {
    provider: 'stripe', reason: 'invoice_dispute_won', disputeId: dispute.id, invoiceId, regrantedPromotions,
  }, subscription._id.toString());
  logger.info('Stripe won dispute processed', { orgId: subscription.orgId, disputeId: dispute.id, invoiceId, regrantedPromotions });
}

/**
 * The invoice's CURRENT state from Stripe, or the event's own snapshot when no
 * Stripe client is active (or the snapshot carries no id). A retrieve failure
 * re-throws so the webhook 500s and Stripe redelivers.
 */
async function currentInvoice(invoice: Stripe.Invoice, stripe: Stripe | null): Promise<Stripe.Invoice> {
  if (!stripe || !invoice.id) return invoice;
  try {
    return await stripe.invoices.retrieve(invoice.id);
  } catch (err) {
    incCounter('billing_invoice_retrieve_failed_total', { reason: 'invoice_reversal' });
    logger.error('Stripe invoice re-read failed — rethrowing so Stripe redelivers', { invoiceId: invoice.id, error: errorMessage(err) });
    throw err;
  }
}

/**
 * `invoice.voided` / `invoice.marked_uncollectible` — an invoice reversed at the
 * invoice level. Re-ingest so the ledger row flips to `void`/`uncollectible` via
 * `mapInvoiceStatus` (making those branches live) with the invoice's current
 * amounts, then claw back recently-granted promotion credits.
 */
export async function handleInvoiceReversal(event: Stripe.Invoice, reason: string): Promise<void> {
  // Act on the invoice as it is NOW, not as the event snapshot had it. Stripe
  // delivers unordered and redelivers for days, and an uncollectible invoice
  // can still be paid: delivered paid-first, the stale `marked_uncollectible`
  // clawed back the promotions of an account that had just paid, and — with no
  // local subscription — flipped the paid ledger row to uncollectible with
  // nothing collected. A failed re-read throws so Stripe redelivers, rather than
  // the reversal being decided blind.
  const invoice = await currentInvoice(event, activeStripeClient());
  const stripeSubscriptionId = invoiceSubscriptionId(invoice);
  const subscription = stripeSubscriptionId ? await findSubscriptionByStripeId(stripeSubscriptionId) : null;

  if (invoice.status !== 'void' && invoice.status !== 'uncollectible') {
    incCounter('billing_invoice_reversal_stale_total', { reason });
    logger.info('Invoice reversal event is stale — the invoice is no longer reversed; nothing clawed back', {
      reason, invoiceId: invoice.id, status: invoice.status,
    });
    // The ledger still takes the CURRENT invoice (its own state machine keeps a
    // stale status from moving the row backwards).
    if (subscription) {
      await ingestStripeInvoice(subscription.orgId, invoice as unknown as Parameters<typeof ingestStripeInvoice>[1]).catch((err) => {
        logger.warn('Ledger re-ingest failed', { orgId: subscription.orgId, invoiceId: invoice.id, reason, error: errorMessage(err) });
      });
    }
    return;
  }

  if (subscription) {
    // Re-ingest reflects Stripe's current (void/uncollectible) invoice state onto
    // the row — mapInvoiceStatus maps the status. Best-effort (a ledger hiccup must
    // not fail the webhook / block the clawback).
    await ingestStripeInvoice(subscription.orgId, invoice as unknown as Parameters<typeof ingestStripeInvoice>[1]).catch((err) => {
      logger.warn('Ledger reverse-ingest failed', { orgId: subscription.orgId, invoiceId: invoice.id, reason, error: errorMessage(err) });
    });
    await clawbackAndRecordReversal(subscription, reason, { invoiceId: invoice.id, status: invoice.status });
    logger.info('Stripe invoice reversal processed', { orgId: subscription.orgId, reason, invoiceId: invoice.id });
    return;
  }

  // No local subscription (e.g. an out-of-band invoice): still flip an existing
  // ledger row's status so the dashboard reflects the reversal.
  if (invoice.id) {
    await reverseLedgerInvoice(invoice.id, invoice.status === 'uncollectible' ? 'uncollectible' : 'void', 0);
  }
  logger.warn('Invoice reversal without a matching local subscription', { reason, invoiceId: invoice.id, stripeSubscriptionId });
}
