// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The REAL billing config must never yield NaN from a malformed env var — a NaN
 * lifecycle / metering interval makes `setInterval` fire continuously, a NaN
 * grace period never downgrades — and a typo'd provider must not silently run
 * billing on the stub provider without saying so.
 */

import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { assertEnvValid, envProblems, resetEnvProblems } from '@pipeline-builder/api-core';

const TOUCHED = [
  'MONGODB_URI', 'PORT', 'BILLING_PROVIDER', 'BILLING_LIFECYCLE_CHECK_INTERVAL_MS', 'PAYMENT_GRACE_PERIOD_DAYS',
  'BILLING_METERING_INTERVAL_MS', 'BILLING_DISCOUNT_MAX_PERCENT', 'BILLING_DISCOUNT_MAX_CENTS', 'QUOTA_SERVICE_PORT',
  'BILLING_METERING_ENABLED', 'BILLING_DISCOUNTS_ENABLED', 'BILLING_PROMOTIONS_ENABLED', 'BILLING_ENTITLEMENT_DRIFT_MAX_PER_TICK',
  'PLATFORM_BASE_URL', 'STRIPE_WEBHOOK_ENDPOINT_ID',
  'STRIPE_PRICE_MAP', 'AWS_MARKETPLACE_DIMENSION_MAP', 'AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP', 'AWS_MARKETPLACE_DIMENSION_PRICE_MAP',
] as const;
const original = Object.fromEntries(TOUCHED.map((k) => [k, process.env[k]]));

async function loadConfig(env: Record<string, string>) {
  for (const k of TOUCHED) delete process.env[k];
  resetEnvProblems();
  process.env.MONGODB_URI = 'mongodb://test:27017/billing';
  Object.assign(process.env, env);
  const mod = await import(`../src/config.js?env=${Math.random()}`);
  return mod.config as typeof import('../src/config.js').config;
}

describe('billing config env parsing', () => {
  afterEach(() => {
    for (const k of TOUCHED) {
      if (original[k] === undefined) delete process.env[k];
      else process.env[k] = original[k];
    }
    jest.restoreAllMocks();
    resetEnvProblems();
  });

  it('derives the public Stripe webhook URL from PLATFORM_BASE_URL and reads the endpoint id', async () => {
    const config = await loadConfig({ PLATFORM_BASE_URL: 'https://pb.example.com/', STRIPE_WEBHOOK_ENDPOINT_ID: ' we_123 ' });
    // Public path: nginx serves billing under /api/billing/*, which is what Stripe calls.
    expect(config.stripe.webhookUrl).toBe('https://pb.example.com/api/billing/stripe/webhook');
    expect(config.stripe.webhookEndpointId).toBe('we_123');
    const bare = await loadConfig({});
    expect(bare.stripe.webhookUrl).toBe('');
    expect(bare.stripe.webhookEndpointId).toBe('');
  });

  it('falls back to the default and refuses the boot when a JSON map is valid JSON but not an object', async () => {
    // `null`, an array or a scalar parsed fine and then crashed the first
    // lookup (`priceToPlanMap[key]` on null) inside a checkout or a license event.
    const config = await loadConfig({
      STRIPE_PRICE_MAP: 'null',
      AWS_MARKETPLACE_DIMENSION_MAP: '["pro"]',
      AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP: '42',
      AWS_MARKETPLACE_DIMENSION_PRICE_MAP: '"cheap"',
    });
    expect(config.stripe.priceToPlanMap).toEqual({});
    expect(config.marketplace.dimensionToPlanMap).toMatchObject({ pro: 'pro' });
    expect(Array.isArray(config.marketplace.dimensionToPlanMap)).toBe(false);
    expect(typeof config.marketplace.bundleToDimensionMap).toBe('object');
    expect(config.marketplace.bundleToDimensionMap).not.toBeNull();
    expect(config.marketplace.dimensionPriceMap).toEqual({});
    expect(envProblems().get('STRIPE_PRICE_MAP')).toBe('STRIPE_PRICE_MAP must be a JSON object of string values');
    expect(envProblems().get('AWS_MARKETPLACE_DIMENSION_PRICE_MAP')).toBe('AWS_MARKETPLACE_DIMENSION_PRICE_MAP must be a JSON object of number values');
    expect(envProblems().has('AWS_MARKETPLACE_DIMENSION_MAP')).toBe(true);
    expect(envProblems().has('AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP')).toBe(true);
    expect(() => assertEnvValid()).toThrow(/STRIPE_PRICE_MAP must be a JSON object/);
  });

  it('refuses malformed JSON and maps with the wrong value type, without echoing the value', async () => {
    const config = await loadConfig({
      STRIPE_PRICE_MAP: '{"pro_monthly": "price_1"',
      AWS_MARKETPLACE_DIMENSION_PRICE_MAP: '{"seats": "ten"}',
    });
    expect(config.stripe.priceToPlanMap).toEqual({});
    expect(config.marketplace.dimensionPriceMap).toEqual({});
    expect(envProblems().get('STRIPE_PRICE_MAP')).toBe('STRIPE_PRICE_MAP is not valid JSON');
    expect(envProblems().has('AWS_MARKETPLACE_DIMENSION_PRICE_MAP')).toBe(true);
    const ok = await loadConfig({ STRIPE_PRICE_MAP: '{"pro_monthly":"price_1"}', AWS_MARKETPLACE_DIMENSION_PRICE_MAP: '{"seats":1000}' });
    expect(ok.stripe.priceToPlanMap).toEqual({ pro_monthly: 'price_1' });
    expect(ok.marketplace.dimensionPriceMap).toEqual({ seats: 1000 });
    expect(envProblems().size).toBe(0);
  });

  it('falls back to the default instead of NaN for malformed integers, and refuses the boot', async () => {
    const config = await loadConfig({
      PORT: 'eighty',
      BILLING_LIFECYCLE_CHECK_INTERVAL_MS: '1h',
      PAYMENT_GRACE_PERIOD_DAYS: 'seven',
      BILLING_METERING_INTERVAL_MS: '12abc',
      QUOTA_SERVICE_PORT: '30.5',
    });
    expect(config.port).toBe(3000);
    expect(config.lifecycleCheckIntervalMs).toBe(3_600_000);
    expect(config.paymentGracePeriodDays).toBe(7);
    expect(config.meteringIntervalMs).toBe(3_600_000);
    expect(config.quotaService.port).toBe(3000);
    expect(envProblems().has('BILLING_LIFECYCLE_CHECK_INTERVAL_MS')).toBe(true);
    expect(envProblems().has('PAYMENT_GRACE_PERIOD_DAYS')).toBe(true);
    expect(() => assertEnvValid()).toThrow(/BILLING_METERING_INTERVAL_MS/);
  });

  it('produces no NaN anywhere in the numeric config', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = await loadConfig({ BILLING_DISCOUNT_MAX_CENTS: 'lots', BILLING_ENTITLEMENT_DRIFT_MAX_PER_TICK: 'x' });
    const numbers = [
      config.port, config.paymentGracePeriodDays, config.renewalReminderDays, config.lifecycleCheckIntervalMs,
      config.entitlementDriftMaxPerTick, config.entitlementDriftIntervalMs, config.meteringIntervalMs,
      config.discounts.maxPercent, config.discounts.maxCents, config.promotions.backfillIntervalMs,
      config.promotions.clawbackWindowMs, config.quotaService.port, config.platformService.port,
    ];
    expect(numbers.every(Number.isFinite)).toBe(true);
    // Malformed ('lots') falls back to the code default, not to NaN or 0.
    expect(config.discounts.maxCents).toBe(2_000_000);
  });

  it('honors valid overrides and clamps the percent ceiling to 100', async () => {
    const config = await loadConfig({ BILLING_DISCOUNT_MAX_PERCENT: '250', PAYMENT_GRACE_PERIOD_DAYS: '3' });
    expect(config.discounts.maxPercent).toBe(100);
    expect(config.paymentGracePeriodDays).toBe(3);
  });

  it('refuses the boot (reporting the stub provider) for an unknown BILLING_PROVIDER', async () => {
    const config = await loadConfig({ BILLING_PROVIDER: 'strpe' });
    expect(config.billingProvider).toBe('stub');
    expect(() => assertEnvValid()).toThrow(/BILLING_PROVIDER="strpe" must be one of stub, aws-marketplace, stripe/);
  });

  it('keeps a valid provider', async () => {
    expect((await loadConfig({ BILLING_PROVIDER: 'stripe' })).billingProvider).toBe('stripe');
  });

  it('parses the boolean switches with envBool semantics', async () => {
    let config = await loadConfig({});
    expect(config.meteringEnabled).toBe(false);
    expect(config.discounts.enabled).toBe(true);
    expect(config.promotions.enabled).toBe(true);

    config = await loadConfig({ BILLING_METERING_ENABLED: 'TRUE', BILLING_DISCOUNTS_ENABLED: 'false' });
    expect(config.meteringEnabled).toBe(true);
    expect(config.marketplace.meteringEnabled).toBe(true);
    expect(config.discounts.enabled).toBe(false);
    // Promotions ride the discount machinery — discounts off ⇒ promotions off.
    expect(config.promotions.enabled).toBe(false);
  });
});
