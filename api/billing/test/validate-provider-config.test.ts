// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * helpers/validate-provider-config.ts — the boot-time provider sanity check.
 * It WARNS (never throws) so a half-configured price map is loud at startup
 * instead of a 500 at the first customer; each warning names exactly what is
 * missing.
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock, loggerMock } from './helpers/mock-api-core.js';

const logger = loggerMock();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ createLogger: () => logger }));
const setGauge = jest.fn<(n: string, l: Record<string, string>, v: number) => void>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { setGauge }));

const billing = {
  plans: [
    { id: 'developer', tier: 'developer', prices: { monthly: 0, annual: 0 } },
    { id: 'pro', tier: 'pro', prices: { monthly: 4900, annual: 49000 } },
    { id: 'unlimited', tier: 'unlimited', prices: { monthly: 1, annual: 1 } },
  ],
  bundles: [{ id: 'seat_pack', isActive: true, prices: { monthly: 1000 } }] as Array<{ id: string; isActive: boolean; prices?: Record<string, number> }> | undefined,
};
jest.unstable_mockModule('../src/config/billing-config.js', () => ({ getBillingConfig: () => billing }));

const cfg: Record<string, any> = {};
jest.unstable_mockModule('../src/config.js', () => ({ config: cfg }));

const { validateProviderConfig, REASONS } = await import('../src/helpers/validate-provider-config.js');

const warnings = () => logger.warn.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(cfg)) delete cfg[k];
  billing.bundles = [{ id: 'seat_pack', isActive: true, prices: { monthly: 1000 } }];
});

describe('stripe', () => {
  it('is silent when the webhook secret and every chargeable price are configured', () => {
    Object.assign(cfg, { billingProvider: 'stripe', stripe: { webhookSecret: 'whsec', priceToPlanMap: { pro_monthly: 'p1', pro_annual: 'p2', seat_pack_monthly: 'p3' } } });
    validateProviderConfig();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('names the missing webhook secret and every unpriced plan/bundle × interval (never the free or unlimited tiers)', () => {
    Object.assign(cfg, { billingProvider: 'stripe', stripe: { webhookSecret: '' } });
    validateProviderConfig();
    expect(warnings()[0]).toContain('STRIPE_WEBHOOK_SECRET is not set');
    expect(logger.warn).toHaveBeenLastCalledWith(expect.stringContaining('STRIPE_PRICE_MAP is missing entries'), { missing: ['pro_monthly', 'pro_annual', 'seat_pack_monthly'] });
  });

  it('never asks for a Price for a bundle a deployment switch has withdrawn (e.g. SUPPORT_ENABLED=false)', () => {
    billing.bundles = [
      { id: 'seat_pack', isActive: true, prices: { monthly: 1000 } },
      { id: 'support_standard', isActive: false, prices: { monthly: 1999, annual: 19999 } },
    ];
    Object.assign(cfg, { billingProvider: 'stripe', stripe: { webhookSecret: 'whsec', priceToPlanMap: { pro_monthly: 'p1', pro_annual: 'p2', seat_pack_monthly: 'p3' } } });
    validateProviderConfig();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('tolerates a config with no bundles and no plan prices', () => {
    billing.bundles = undefined;
    Object.assign(cfg, { billingProvider: 'stripe', stripe: { webhookSecret: 'whsec', priceToPlanMap: { pro_monthly: 'a', pro_annual: 'b' } } });
    validateProviderConfig();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('aws-marketplace', () => {
  const EVENTS = 'arn:aws:sns:us-east-1:1:pipeline-builder-marketplace-events';
  const mp = (over: Record<string, unknown> = {}) => ({
    eventsTopicArn: EVENTS,
    dimensionToPlanMap: { pro: 'pro' },
    dimensionPriceMap: { pro: 1 },
    ...over,
  });

  it('is silent when the license-events topic and the dimension maps are set', () => {
    Object.assign(cfg, { billingProvider: 'aws-marketplace', meteringEnabled: true, marketplace: mp() });
    validateProviderConfig();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns when the license-events topic is not configured', () => {
    Object.assign(cfg, { billingProvider: 'aws-marketplace', marketplace: mp({ eventsTopicArn: '' }) });
    validateProviderConfig();
    expect(warnings()).toEqual([expect.stringContaining('AWS_MARKETPLACE_EVENTS_TOPIC_ARN is not set')]);
  });

  it('warns on an empty dimension map, and on metering without prices', () => {
    Object.assign(cfg, { billingProvider: 'aws-marketplace', meteringEnabled: true, marketplace: mp({ dimensionToPlanMap: {}, dimensionPriceMap: {} }) });
    validateProviderConfig();
    expect(warnings()).toEqual([
      expect.stringContaining('AWS_MARKETPLACE_DIMENSION_MAP is empty'),
      expect.stringContaining('AWS_MARKETPLACE_DIMENSION_PRICE_MAP is empty'),
    ]);
  });

  it('treats a price map of only malformed prices as empty, and names them', () => {
    Object.assign(cfg, {
      billingProvider: 'aws-marketplace',
      meteringEnabled: true,
      marketplace: mp({ dimensionToPlanMap: { pro: 'pro' }, dimensionPriceMap: { seats: 2.5000001, pipelines: '500' } }),
    });
    validateProviderConfig();
    expect(warnings()).toEqual([
      expect.stringContaining('not a positive number of cents with at most 6 decimal places'),
      expect.stringContaining('AWS_MARKETPLACE_DIMENSION_PRICE_MAP is empty'),
    ]);
  });

  // The shape of a real listing: hourly rates to 8 decimal places of a dollar
  // ($0.06847945 = 6.847945¢), and a free dimension at 0. Before fractional
  // prices were accepted this map tripped dimension_price_map_empty.
  it('accepts fractional hourly cents (a listing\'s 8-decimal dollar rates) as priced', () => {
    Object.assign(cfg, {
      billingProvider: 'aws-marketplace',
      meteringEnabled: true,
      marketplace: mp({ dimensionToPlanMap: { pro: 'pro' }, dimensionPriceMap: { Seat: 6.847945, ComplianceAdvanced: 13.69726, ListingPack: 0 } }),
    });
    validateProviderConfig();
    expect(warnings()).not.toContainEqual(expect.stringContaining('AWS_MARKETPLACE_DIMENSION_PRICE_MAP is empty'));
    // The free (0) dimension is not reported as malformed.
    expect(warnings()).not.toContainEqual(expect.stringContaining('not a positive number of cents'));
  });
});

it('checks nothing for other providers', () => {
  Object.assign(cfg, { billingProvider: 'stub' });
  validateProviderConfig();
  expect(logger.warn).not.toHaveBeenCalled();
});

describe('the config gauge', () => {
  /** Reasons published for a provider, with the value each was written at. */
  const published = (): Record<string, number> => Object.fromEntries(
    setGauge.mock.calls
      .filter((c) => c[0] === 'billing_provider_config_incomplete')
      .map((c) => [c[1].reason, c[2]]),
  );

  // A reason declared in REASONS but never written is a gauge nobody publishes;
  // one written but not declared is a gauge nobody documented. Both are the kind
  // of drift that makes an alert quietly never fire.
  it('publishes exactly the reasons it declares, for stripe', () => {
    cfg.billingProvider = 'stripe';
    cfg.stripe = { webhookSecret: '', priceToPlanMap: {} };
    validateProviderConfig();
    expect(Object.keys(published()).sort()).toEqual([...REASONS.stripe].sort());
  });

  it('publishes exactly the reasons it declares, for aws-marketplace', () => {
    cfg.billingProvider = 'aws-marketplace';
    cfg.marketplace = { eventsTopicArn: '', dimensionToPlanMap: {}, dimensionPriceMap: {} };
    cfg.meteringEnabled = true;
    validateProviderConfig();
    expect(Object.keys(published()).sort()).toEqual([...REASONS['aws-marketplace']].sort());
  });

  // Writing only the 1s would make "absent" ambiguous — never evaluated, or fine?
  it('writes 0 for a healthy reason, not just 1 for a broken one', () => {
    cfg.billingProvider = 'stripe';
    cfg.stripe = { webhookSecret: 'whsec_set', priceToPlanMap: {} };
    validateProviderConfig();
    expect(published().webhook_secret_missing).toBe(0);
    expect(published().price_map_incomplete).toBe(1);
  });
});
