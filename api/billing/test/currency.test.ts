// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `BILLING_CURRENCY` is read, defaulted, normalized and VALIDATED: every amount
 * billing authors, converts (`$10` coupon → 1000) and formats is in hundredths,
 * so a currency whose minor unit is not 1/100 (JPY, KWD) would bill 100× or
 * 1/10 of the intended price. A bad value falls back to usd AND is recorded,
 * so the start-up `assertEnvValid` refuses the boot naming it.
 */

import { afterEach, describe, it, expect, jest } from '@jest/globals';

const prior = process.env.BILLING_CURRENCY;
afterEach(() => {
  if (prior === undefined) delete process.env.BILLING_CURRENCY; else process.env.BILLING_CURRENCY = prior;
});

async function load(value: string | undefined) {
  if (value === undefined) delete process.env.BILLING_CURRENCY; else process.env.BILLING_CURRENCY = value;
  jest.resetModules();
  const env = await import('@pipeline-builder/api-core');
  env.resetEnvProblems();
  const { BILLING_CURRENCY } = await import('../src/config/currency.js');
  return { code: BILLING_CURRENCY, problem: env.envProblems().get('BILLING_CURRENCY'), assertEnvValid: env.assertEnvValid };
}

describe('BILLING_CURRENCY', () => {
  it('defaults to usd when unset or blank', async () => {
    expect((await load(undefined)).code).toBe('usd');
    expect((await load('  ')).code).toBe('usd');
  });

  it('reads and lower-cases a two-decimal ISO 4217 code', async () => {
    expect((await load(' EUR ')).code).toBe('eur');
    const gbp = await load('gbp');
    expect(gbp.code).toBe('gbp');
    expect(gbp.problem).toBeUndefined();
  });

  it.each(['JPY', 'krw', 'KWD', 'BHD'])('refuses %s at boot, whose minor unit is not hundredths', async (code) => {
    const r = await load(code);
    expect(r.code).toBe('usd');
    expect(r.problem).toMatch(new RegExp(`^BILLING_CURRENCY="${code}" has \\d decimal places`));
    expect(() => r.assertEnvValid()).toThrow(/BILLING_CURRENCY/);
  });

  it.each(['dollars', 'us', 'U$D', '12x'])('refuses %s at boot, which is not a currency code', async (code) => {
    const r = await load(code);
    expect(r.code).toBe('usd');
    expect(r.problem).toBe(`BILLING_CURRENCY="${code}" must be a 3-letter ISO 4217 code`);
    expect(() => r.assertEnvValid()).toThrow(/BILLING_CURRENCY/);
  });
});
