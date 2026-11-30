// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Subscription } from '../models/subscription.js';
import type { SubscriptionDocument, SubscriptionStatus } from '../models/subscription.js';

/**
 * What each subscription status means to billing — ONE row per status, so the
 * status sets below are derived and a new status in api-core's
 * `SUBSCRIPTION_STATUSES` fails to compile here until it is classified.
 *
 * - `manageable`: the org can still MANAGE it (change plan, buy add-ons, redeem
 *   discounts). `past_due` is manageable — that is the dunning grace window.
 * - `entitled`: in good standing — the paid tier is granted, a coupon applies,
 *   a grace-lapse marker is cleared. `past_due` is NOT: it is still entitled for
 *   most of its life, but only by virtue of the grace window (see
 *   {@link isGraceDowngraded}), never by its status.
 * - `terminal`: OVER at the provider — nothing left to cancel. Everything else
 *   (the manageable set AND `incomplete`, whose first invoice is still open at
 *   Stripe) is still live there. The org purge cancels every non-terminal row
 *   and deletes only terminal or cancelled ones.
 *
 * This is a deliberately LEAF module (only the Subscription model) so the
 * heavy-import-averse consumers can pull it without dragging in billing-helpers.
 * The model's partial unique indexes spell the manageable set inline (a
 * model→helper import would be a cycle); test/subscription-status.test.ts pins
 * them to this catalog.
 */
export const SUBSCRIPTION_STATUS_CATALOG = {
  active: { manageable: true, entitled: true, terminal: false },
  trialing: { manageable: true, entitled: true, terminal: false },
  past_due: { manageable: true, entitled: false, terminal: false },
  incomplete: { manageable: false, entitled: false, terminal: false },
  canceled: { manageable: false, entitled: false, terminal: true },
} as const satisfies Record<SubscriptionStatus, { manageable: boolean; entitled: boolean; terminal: boolean }>;

type StatusTrait = keyof (typeof SUBSCRIPTION_STATUS_CATALOG)[SubscriptionStatus];

function statusesWith(trait: StatusTrait): readonly SubscriptionStatus[] {
  return (Object.keys(SUBSCRIPTION_STATUS_CATALOG) as SubscriptionStatus[]).filter((s) => SUBSCRIPTION_STATUS_CATALOG[s][trait]);
}

/** Statuses an org can still manage. Single source of truth for every route and helper. */
export const MANAGEABLE_SUBSCRIPTION_STATUSES = statusesWith('manageable');
/** Statuses in good standing (`active`, `trialing`). */
export const ENTITLED_SUBSCRIPTION_STATUSES = statusesWith('entitled');
/** Statuses in which a subscription is over at the provider. */
export const TERMINAL_SUBSCRIPTION_STATUSES = statusesWith('terminal');

function hasTrait(status: string, trait: StatusTrait): boolean {
  return Object.hasOwn(SUBSCRIPTION_STATUS_CATALOG, status)
    && SUBSCRIPTION_STATUS_CATALOG[status as SubscriptionStatus][trait];
}

/** Whether a status (possibly an unmapped provider string) is manageable. */
export function isManageableStatus(status: string): boolean {
  return hasTrait(status, 'manageable');
}

/** Whether a status (possibly an unmapped provider string) is in good standing. */
export function isEntitledStatus(status: string): boolean {
  return hasTrait(status, 'entitled');
}

/** The org's current manageable subscription, if any. */
export async function loadManageableSubscription(orgId: string): Promise<SubscriptionDocument | null> {
  return Subscription.findOne({ orgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] } });
}

/**
 * Has this subscription already LOST its entitlements because the dunning grace
 * period lapsed?
 *
 * `past_due` is manageable and, for most of its life, still entitled — that is
 * the whole point of a grace window. Once `expireGracePeriods` runs, though, the
 * org has been synced down to `developer` with no add-ons, and the row is
 * stamped `metadata.gracePeriodDowngradedAt`. The STATUS does not change (it
 * stays `past_due` until the customer pays or cancels), so status alone cannot
 * tell the two halves of `past_due` apart — this marker is the only signal.
 *
 * Anything that re-pushes entitlements must consult this, or it hands the paid
 * tier back to an account that stopped paying. `handlePaymentSucceeded` clears
 * the marker on recovery, so this reverts to false the moment they pay.
 */
export function isGraceDowngraded(subscription: { metadata?: Record<string, unknown> | null }): boolean {
  return !!subscription.metadata?.gracePeriodDowngradedAt;
}
