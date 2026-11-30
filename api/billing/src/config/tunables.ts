// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CACHE_TTL_BILLING_PLANS_SECS, envBool, envInt, envStr } from '@pipeline-builder/api-core';
import { SUPPORT_LEVELS } from './support-levels.js';

/**
 * Billing tunables that used to be read inline where they were used. Exposed as
 * `config.tunables` by `../config.ts`.
 *
 * Kept in its own module, with no required variables, because `../config.ts`
 * throws without `MONGODB_URI` and is replaced by partial mocks in most suites;
 * the helpers that need only one of these import this module directly so a
 * suite's `config` mock does not silently turn them `undefined`.
 *
 * Every value is read through api-core's `envInt` / `envBool` so the docs-drift
 * guard (`packages/api-core/test/env-documented.test.ts`) sees it. Plain values
 * resolve once at import time; members declared as getters re-read the
 * environment on every access, exactly as their original call sites did.
 */
export interface BillingTunables {
  /** In-progress webhook dedupe lease (seconds); baked into the Mongo TTL index. */
  webhookInProgressTtlSeconds: number;
  /** TTL (seconds) of the cached plan catalog. */
  plansCacheTtlSeconds: number;
  /** Discount-code preview checks per org per minute. */
  discountProbeRatePerMin: number;
  /** Discount-code redemptions per org per minute. */
  discountRedeemRatePerMin: number;
  /** Whether purchasable add-on bundles are offered. Read per call. */
  readonly bundlesEnabled: boolean;
  /** Half-width (days) of the usage window shown to an org with no subscription period. Read per call. */
  readonly usageFallbackDays: number;
  /** Stripe SDK client settings (see providers/stripe-provider.ts). */
  stripe: {
    /** Per-attempt network timeout (ms) of one Stripe call. */
    timeoutMs: number;
    /** Automatic retries on connection errors / 409 / 429 / 5xx. */
    maxNetworkRetries: number;
  };
  /** Network timeout (ms) of the SNS signing-cert download and subscription-confirm GETs. */
  snsHttpTimeoutMs: number;
  /** Cadence (ms) of the Stripe webhook-endpoint event reconcile. */
  stripeWebhookReconcileIntervalMs: number;
  /** Base delay (ms) before a failed entitlement-drift check is retried; doubles per failure. */
  entitlementDriftRetryBaseMs: number;
  /**
   * Raw `BILLING_DISCOUNT_KEYS` (SECRET; `v<n>:<base64-32B>,…`; '' when unset).
   * Read per access; parsed and validated by `loadKeyRing` in helpers/discount-code.ts.
   */
  readonly discountKeys: string;
  /** Support seat floor (see helpers/support-floor.ts). Every member is read per call. */
  supportFloor: {
    readonly enabled: boolean;
    readonly perSeatCents: number;
    readonly freeSeats: number;
    readonly weightStandardPercent: number;
    readonly weightPriorityPercent: number;
    readonly weightPremiumPercent: number;
  };
}

/** Ceiling on `BILLING_STRIPE_TIMEOUT_MS` (see the `stripe` member below). */
export const STRIPE_TIMEOUT_MAX_MS = 60_000;
/** Ceiling on `BILLING_STRIPE_MAX_NETWORK_RETRIES` (see the `stripe` member below). */
export const STRIPE_MAX_NETWORK_RETRIES_CEILING = 3;

export const tunables: BillingTunables = {
  // Long enough to outlast the slowest handler, short enough that a crashed
  // handler's event is retried promptly.
  webhookInProgressTtlSeconds: envInt('BILLING_WEBHOOK_INPROGRESS_TTL_SECONDS', 15 * 60, { min: 1 }),
  plansCacheTtlSeconds: envInt('CACHE_TTL_BILLING_PLANS_SECONDS', CACHE_TTL_BILLING_PLANS_SECS, { min: 1 }),
  discountProbeRatePerMin: envInt('BILLING_DISCOUNT_PROBE_RATE_LIMIT_PER_MIN', 10, { min: 1 }),
  discountRedeemRatePerMin: envInt('BILLING_DISCOUNT_REDEEM_RATE_LIMIT_PER_MIN', 5, { min: 1 }),
  get bundlesEnabled() {
    return envBool('BILLING_BUNDLES_ENABLED', true);
  },
  get usageFallbackDays() {
    return envInt('BILLING_USAGE_FALLBACK_DAYS', 30, { min: 1 });
  },
  stripe: {
    // The SDK default is 80s, longer than the gateway waits for a billing route.
    // The ceilings are load-bearing: a reference-less support-floor claim is
    // treated as possibly in flight for SUPPORT_FLOOR_CLAIM_IN_FLIGHT_MS (5 min),
    // which must outlast one call's worst case, timeout × (retries + 1) — at the
    // maxima 60s × 4 = 4 min.
    timeoutMs: envInt('BILLING_STRIPE_TIMEOUT_MS', 12_000, { min: 1000, max: STRIPE_TIMEOUT_MAX_MS }),
    maxNetworkRetries: envInt('BILLING_STRIPE_MAX_NETWORK_RETRIES', 2, { min: 0, max: STRIPE_MAX_NETWORK_RETRIES_CEILING }),
  },
  snsHttpTimeoutMs: envInt('BILLING_SNS_HTTP_TIMEOUT_MS', 5000, { min: 100, max: 60_000 }),
  stripeWebhookReconcileIntervalMs: envInt('BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS', 24 * 60 * 60 * 1000, { min: 60_000 }),
  entitlementDriftRetryBaseMs: envInt('BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS', 15 * 60 * 1000, { min: 1000 }),
  get discountKeys() {
    return envStr('BILLING_DISCOUNT_KEYS', '');
  },
  supportFloor: {
    get enabled() {
      return envBool('BILLING_SUPPORT_FLOOR_ENABLED', true);
    },
    get perSeatCents() {
      return envInt('BILLING_SUPPORT_FLOOR_PER_SEAT_CENTS', 499, { min: 0 });
    },
    // Defaults to enterprise's own seat base — see helpers/support-floor.ts.
    get freeSeats() {
      return envInt('BILLING_SUPPORT_FLOOR_FREE_SEATS', 15, { min: 0 });
    },
    // Env names stay literal (api-core's env-documented scanner matches literal reader calls).
    get weightStandardPercent() {
      return envInt('BILLING_SUPPORT_FLOOR_WEIGHT_STANDARD', SUPPORT_LEVELS.support_standard.defaultFloorWeightPercent, { min: 0 });
    },
    get weightPriorityPercent() {
      return envInt('BILLING_SUPPORT_FLOOR_WEIGHT_PRIORITY', SUPPORT_LEVELS.support_priority.defaultFloorWeightPercent, { min: 0 });
    },
    get weightPremiumPercent() {
      return envInt('BILLING_SUPPORT_FLOOR_WEIGHT_PREMIUM', SUPPORT_LEVELS.support_premium.defaultFloorWeightPercent, { min: 0 });
    },
  },
};
