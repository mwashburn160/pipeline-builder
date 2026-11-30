// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * config/tunables.ts: each operational knob is read from its env var, defaulted
 * when unset or garbage, and clamped where a bad value would ship silently.
 */

import { jest, afterEach, describe, it, expect } from '@jest/globals';

const saved = { ...process.env };

afterEach(() => {
  process.env = { ...saved };
});

const VARS = [
  'BILLING_STRIPE_TIMEOUT_MS',
  'BILLING_STRIPE_MAX_NETWORK_RETRIES',
  'BILLING_SNS_HTTP_TIMEOUT_MS',
  'BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS',
  'BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS',
  'BILLING_DISCOUNT_KEYS',
];

async function load(env: Record<string, string | undefined>) {
  for (const k of VARS) delete process.env[k];
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  jest.resetModules();
  // The api-core instance the freshly imported tunables read through.
  const core = await import('@pipeline-builder/api-core');
  core.resetEnvProblems();
  return { ...(await import('../src/config/tunables.js')), envProblems: core.envProblems };
}

describe('billing tunables', () => {
  it('defaults every value when unset', async () => {
    const { tunables: t } = await load({});
    expect(t.stripe).toEqual({ timeoutMs: 12_000, maxNetworkRetries: 2 });
    expect(t.snsHttpTimeoutMs).toBe(5000);
    expect(t.stripeWebhookReconcileIntervalMs).toBe(24 * 60 * 60 * 1000);
    expect(t.entitlementDriftRetryBaseMs).toBe(15 * 60 * 1000);
    expect(t.discountKeys).toBe('');
  });

  it('reads each value from its env var', async () => {
    const { tunables: t } = await load({
      BILLING_STRIPE_TIMEOUT_MS: '20000',
      BILLING_STRIPE_MAX_NETWORK_RETRIES: '1',
      BILLING_SNS_HTTP_TIMEOUT_MS: '3000',
      BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS: '3600000',
      BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS: '60000',
      BILLING_DISCOUNT_KEYS: 'v1:abc',
    });
    expect(t.stripe).toEqual({ timeoutMs: 20_000, maxNetworkRetries: 1 });
    expect(t.snsHttpTimeoutMs).toBe(3000);
    expect(t.stripeWebhookReconcileIntervalMs).toBe(3_600_000);
    expect(t.entitlementDriftRetryBaseMs).toBe(60_000);
    expect(t.discountKeys).toBe('v1:abc');
  });

  it('falls back to the default on a value that is not a clean integer', async () => {
    const { tunables: t, envProblems } = await load({
      BILLING_STRIPE_TIMEOUT_MS: '12abc',
      BILLING_STRIPE_MAX_NETWORK_RETRIES: '1.5',
      BILLING_SNS_HTTP_TIMEOUT_MS: 'soon',
      BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS: '',
      BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS: 'NaN',
    });
    expect(t.stripe).toEqual({ timeoutMs: 12_000, maxNetworkRetries: 2 });
    expect(t.snsHttpTimeoutMs).toBe(5000);
    expect(t.stripeWebhookReconcileIntervalMs).toBe(24 * 60 * 60 * 1000);
    expect(t.entitlementDriftRetryBaseMs).toBe(15 * 60 * 1000);
    // Recorded, so startServer's assertEnvValid refuses the boot.
    for (const name of ['BILLING_STRIPE_TIMEOUT_MS', 'BILLING_STRIPE_MAX_NETWORK_RETRIES', 'BILLING_SNS_HTTP_TIMEOUT_MS', 'BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS']) {
      expect(envProblems().has(name)).toBe(true);
    }
  });

  it('clamps each value into its allowed range', async () => {
    const low = (await load({
      BILLING_STRIPE_TIMEOUT_MS: '1',
      BILLING_STRIPE_MAX_NETWORK_RETRIES: '-4',
      BILLING_SNS_HTTP_TIMEOUT_MS: '0',
      BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS: '5',
      BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS: '0',
    })).tunables;
    expect(low.stripe).toEqual({ timeoutMs: 1000, maxNetworkRetries: 0 });
    expect(low.snsHttpTimeoutMs).toBe(100);
    expect(low.stripeWebhookReconcileIntervalMs).toBe(60_000);
    expect(low.entitlementDriftRetryBaseMs).toBe(1000);

    const high = await load({
      BILLING_STRIPE_TIMEOUT_MS: '999999',
      BILLING_STRIPE_MAX_NETWORK_RETRIES: '50',
      BILLING_SNS_HTTP_TIMEOUT_MS: '999999',
    });
    expect(high.tunables.stripe).toEqual({ timeoutMs: high.STRIPE_TIMEOUT_MAX_MS, maxNetworkRetries: high.STRIPE_MAX_NETWORK_RETRIES_CEILING });
    expect(high.tunables.snsHttpTimeoutMs).toBe(60_000);
  });

  it('keeps one Stripe call at its ceilings inside the support-floor in-flight window', async () => {
    // A reference-less floor claim younger than the window is assumed to have
    // its post still in flight; a longer call would let a re-post race it.
    const { STRIPE_TIMEOUT_MAX_MS, STRIPE_MAX_NETWORK_RETRIES_CEILING } = await load({ MONGODB_URI: 'mongodb://unused' });
    const { SUPPORT_FLOOR_CLAIM_IN_FLIGHT_MS } = await import('../src/helpers/support-floor-charge.js');
    expect(STRIPE_TIMEOUT_MAX_MS * (STRIPE_MAX_NETWORK_RETRIES_CEILING + 1)).toBeLessThan(SUPPORT_FLOOR_CLAIM_IN_FLIGHT_MS);
  });
});
