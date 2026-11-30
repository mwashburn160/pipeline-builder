// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * BILLING the support size floor — once per billing period.
 *
 * `supportFloorLine` computes the floor's top-up and `priceBreakdown` / `GET
 * /charges` show it, but nothing ever CHARGED it: support contacts bill as
 * Stripe line items, volume and combo reductions are realized as usage credits,
 * and the floor — the one adjustment that ADDS money — had no realization at
 * all. An account the floor binds on saw a total it was never invoiced.
 *
 * WHEN. On the settled invoice that opens a billing period, keyed by that
 * period (`invoiceCreditPeriodKey`) — the same trigger and key the per-period
 * volume and combo credits use, so the floor and the reductions it mirrors move
 * together. The top-up for the period is added to the subscription's NEXT
 * invoice as a labelled line; the interval's months are already inside the
 * figure (`supportFloorLine` prices the interval: 1 month, or 10 for annual), so
 * it is billed exactly once per interval, never once per month of an annual one.
 *
 * ONCE. The period is CLAIMED on the subscription (`supportFloorCharges`) in a
 * guarded write before the provider is called, so a redelivered webhook or a
 * second invoice in the same period (a proration, a one-off) finds the claim and
 * charges nothing. The provider call is idempotency-keyed on (subscription,
 * period) too. A failed post releases the claim and throws, so the webhook
 * answers 500 and Stripe's redelivery retries it — every other effect of that
 * webhook is idempotent on its own key.
 *
 * A claim that never got its provider reference — the process died between the
 * claim and the post, or the post landed and the reference write failed — is
 * RE-POSTED under the same idempotency key by the redelivery, once it is old
 * enough that no live attempt can still be posting it and young enough that the
 * provider still remembers the key. Answering "already charged" for it left the
 * period claimed and never billed.
 *
 * NEVER FOR NOTHING. Only an entitled subscription that has not lapsed into the
 * grace downgrade is charged, and only when the floor binds — `supportFloorLine`
 * already returns null for an account holding no support.
 */

import { createLogger, emitCounter } from '@pipeline-builder/api-core';
import { createBillingEvent, getBundleCatalog } from './billing-helpers.js';
import { getComboDiscounts } from './combo-pricing.js';
import { isGraceDowngraded, isManageableStatus } from './subscription-status.js';
import { supportFloorLine } from './support-floor.js';
import { Plan } from '../models/plan.js';
import { Subscription, type SubscriptionDocument } from '../models/subscription.js';
import { getPaymentProvider } from '../providers/provider-factory.js';

const logger = createLogger('support-floor-charge');

/** How many billed support-floor periods a subscription keeps: two years of
 *  monthly periods, far beyond any webhook redelivery window. */
export const SUPPORT_FLOOR_CHARGE_HISTORY = 24;

export type SupportFloorChargeOutcome =
  | { status: 'charged'; cents: number }
  | { status: 'none' | 'already_charged' | 'unrealizable' };

/**
 * A claim with no provider reference younger than this may still have its post
 * in flight (one Stripe call is bounded at `BILLING_STRIPE_TIMEOUT_MS` ×
 * (`BILLING_STRIPE_MAX_NETWORK_RETRIES` + 1), whose ceilings in config/tunables.ts
 * keep that under this window), so it is left alone.
 */
export const SUPPORT_FLOOR_CLAIM_IN_FLIGHT_MS = 5 * 60 * 1000;

/**
 * Stripe keeps an idempotency key for 24 hours. A reference-less claim older
 * than this cannot be re-posted safely — the first post may have landed, and the
 * key would no longer dedupe it — so it is reported for an operator instead.
 */
export const SUPPORT_FLOOR_REPOST_WINDOW_MS = 23 * 60 * 60 * 1000;

/** The provider idempotency key for one subscription's floor in one period. */
export function supportFloorChargeKey(subscriptionId: string, periodKey: string): string {
  return `support-floor-${subscriptionId}-${periodKey}`;
}

/**
 * Charge the support size floor's top-up for `periodKey`, at most once. See the
 * module comment. Throws only when the provider refused the charge (the claim is
 * released first, so a retry can charge it).
 */
export async function chargeSupportFloorForPeriod(
  subscription: SubscriptionDocument,
  periodKey: string,
): Promise<SupportFloorChargeOutcome> {
  if (!isManageableStatus(subscription.status)) return { status: 'none' };
  // A lapsed account carries no paid entitlement (support included), so it owes no floor on it.
  if (isGraceDowngraded(subscription)) return { status: 'none' };
  const known = (subscription.supportFloorCharges ?? []).find((c) => c.periodKey === periodKey);
  if (known?.providerRef) return { status: 'already_charged' };

  const plan = await Plan.findById(subscription.planId).lean();
  if (!plan) return { status: 'none' };
  const line = supportFloorLine(
    plan.tier, subscription.addons ?? [], getBundleCatalog(), subscription.interval,
    undefined, subscription.supportFloorOverride, getComboDiscounts(),
  );
  if (!line || !(line.cents > 0)) return { status: 'none' };

  if (line.stale) {
    // The negotiated floor is honoured, but the account has outgrown the seat
    // count it was agreed at — counted so somebody renegotiates instead of
    // discovering it at renewal.
    emitCounter('billing_support_floor_override_stale_total');
    logger.warn('Negotiated support floor is stale — the account has outgrown the agreed seats', { orgId: subscription.orgId });
  }

  const provider = getPaymentProvider();
  if (!provider.addInvoiceCharge || !subscription.externalCustomerId || !subscription.externalId) {
    // No invoice of our own to add a line to (Marketplace bills through AWS
    // contracts). Reported, never silently waived.
    emitCounter('billing_support_floor_unrealizable_total');
    logger.warn('Support size floor binds but the provider cannot bill it', { orgId: subscription.orgId, periodKey });
    return { status: 'unrealizable' };
  }

  // CLAIM the period before charging: the guard is what makes a redelivered or
  // concurrent webhook for the same period charge nothing.
  const claimed = await Subscription.findOneAndUpdate(
    { '_id': subscription._id, 'supportFloorCharges.periodKey': { $ne: periodKey } },
    { $push: { supportFloorCharges: { $each: [{ periodKey, cents: line.cents, at: new Date() }], $slice: -SUPPORT_FLOOR_CHARGE_HISTORY } } },
  );
  // A fresh claim posts and, on failure, gives the period back. A claim already
  // standing posts only when it is a stranded one (see the module comment), and
  // keeps its claim on failure: the claim's `at` is what bounds the re-post window.
  const repost = !claimed;
  if (repost) {
    const stored = await Subscription.findById(subscription._id, { supportFloorCharges: 1 }).lean<Pick<SubscriptionDocument, 'supportFloorCharges'>>();
    const claim = stored?.supportFloorCharges?.find((c) => c.periodKey === periodKey);
    if (!claim || claim.providerRef) return { status: 'already_charged' };
    const age = Date.now() - new Date(claim.at).getTime();
    if (age < SUPPORT_FLOOR_CLAIM_IN_FLIGHT_MS) return { status: 'already_charged' };
    // Same key, same parameters, or the provider refuses the re-post: a changed
    // composition (or an expired key) can no longer be re-posted safely.
    if (age > SUPPORT_FLOOR_REPOST_WINDOW_MS || claim.cents !== line.cents) {
      emitCounter('billing_support_floor_charge_stranded_total');
      logger.error('Support floor claim has no provider charge and can no longer be re-posted — bill it by hand', {
        orgId: subscription.orgId, periodKey, claimedCents: claim.cents, cents: line.cents,
      });
      return { status: 'already_charged' };
    }
    logger.warn('Re-posting a support floor charge whose claim has no provider reference', { orgId: subscription.orgId, periodKey });
  }

  let ref: string;
  try {
    ({ ref } = await provider.addInvoiceCharge(
      subscription.externalCustomerId,
      subscription.externalId,
      line.cents,
      line.label,
      supportFloorChargeKey(subscription._id.toString(), periodKey),
    ));
  } catch (err) {
    // Give a fresh claim's period back so the redelivery can charge it.
    if (!repost) {
      await Subscription.updateOne({ _id: subscription._id }, { $pull: { supportFloorCharges: { periodKey, providerRef: { $exists: false } } } });
    }
    emitCounter('billing_support_floor_charge_failed_total');
    throw err;
  }
  await Subscription.updateOne(
    { '_id': subscription._id, 'supportFloorCharges.periodKey': periodKey },
    { $set: { 'supportFloorCharges.$.providerRef': ref } },
  );
  await createBillingEvent(subscription.orgId, 'subscription_updated', {
    reason: 'support_floor_charged',
    periodKey,
    cents: line.cents,
    billableSeats: line.billableSeats,
    negotiated: line.negotiated,
  }, subscription._id.toString());
  emitCounter('billing_support_floor_charged_total');
  logger.info('Support size floor charged for the period', { orgId: subscription.orgId, periodKey });
  return { status: 'charged', cents: line.cents };
}
