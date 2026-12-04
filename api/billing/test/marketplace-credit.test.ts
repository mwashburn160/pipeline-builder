// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Unit tests for the Marketplace metered usage-credit drawdown, opt-in.
 * Pure — no mocks.
 */

import { describe, it, expect } from '@jest/globals';
import { prng } from './helpers/prng.js';
import { MICRO_CENTS_PER_CENT, computeMeteredDrawdown, planMeteredDrawdown, priceMicroCents } from '../src/helpers/marketplace-credit.js';

const M = MICRO_CENTS_PER_CENT;

describe('computeMeteredDrawdown', () => {
  it('withholds whole units the credit can cover', () => {
    // $30 credit, $10/unit, 5 units reported → withhold 3, consume $30, none left.
    expect(computeMeteredDrawdown(3000 * M, 1000 * M, 5)).toEqual({ withheldUnits: 3, creditConsumedMicroCents: 3000 * M, remainingCreditMicroCents: 0 });
  });

  it('is bounded by the units actually reported (carries the rest forward)', () => {
    // $30 credit covers 3 units, but only 2 are being reported → withhold 2, carry $10.
    expect(computeMeteredDrawdown(3000 * M, 1000 * M, 2)).toEqual({ withheldUnits: 2, creditConsumedMicroCents: 2000 * M, remainingCreditMicroCents: 1000 * M });
  });

  it('withholds only whole units — a partial unit carries forward', () => {
    // $25 credit at $10/unit → 2 whole units, $5 carries.
    expect(computeMeteredDrawdown(2500 * M, 1000 * M, 10)).toEqual({ withheldUnits: 2, creditConsumedMicroCents: 2000 * M, remainingCreditMicroCents: 500 * M });
  });

  it('is a no-op for non-positive credit, price, or units', () => {
    expect(computeMeteredDrawdown(0, 1000 * M, 5)).toEqual({ withheldUnits: 0, creditConsumedMicroCents: 0, remainingCreditMicroCents: 0 });
    expect(computeMeteredDrawdown(3000 * M, 0, 5)).toMatchObject({ withheldUnits: 0, remainingCreditMicroCents: 3000 * M });
    expect(computeMeteredDrawdown(3000 * M, 1000 * M, 0)).toMatchObject({ withheldUnits: 0, remainingCreditMicroCents: 3000 * M });
  });
});

describe('planMeteredDrawdown', () => {
  const dimMap = { seat_pack: 'seats', pipeline_pack: 'pipelines', plugin_pack: 'plugins' };
  const priceMap = { seats: 1000, pipelines: 500 }; // plugins deliberately unpriced

  it('threads the shrinking balance across dimensions in deterministic (bundleId) order', () => {
    // $35 credit. Order: pipeline_pack(500×4), plugin_pack(unpriced), seat_pack(1000×3).
    // pipelines: withhold 4 → $20 consumed, $15 left. seats: $15 covers 1 unit → withhold 1, $5 left.
    const plan = planMeteredDrawdown(
      [{ bundleId: 'seat_pack', quantity: 3 }, { bundleId: 'plugin_pack', quantity: 9 }, { bundleId: 'pipeline_pack', quantity: 4 }],
      dimMap, priceMap, 3500,
    );
    expect(plan.debitCents).toBe(3000); // pipelines 4×$5=$20 + seats 1×$10=$10
    expect(plan.remainingCents).toBe(500);
    expect(plan.adjustedAddons).toEqual([
      { bundleId: 'pipeline_pack', quantity: 0 }, // 4 − 4 withheld
      { bundleId: 'plugin_pack', quantity: 9 }, // unpriced → full
      { bundleId: 'seat_pack', quantity: 2 }, // 3 − 1 withheld
    ]);
    expect(plan.unrealizable).toBe(false);
  });

  it('reports an unpriced / unmapped dimension in full and never draws against it', () => {
    const plan = planMeteredDrawdown([{ bundleId: 'plugin_pack', quantity: 5 }], dimMap, priceMap, 5000);
    expect(plan.debitCents).toBe(0);
    expect(plan.adjustedAddons).toEqual([{ bundleId: 'plugin_pack', quantity: 5 }]);
    expect(plan.unrealizable).toBe(true); // credit but nothing priced to draw against
  });

  it('flags a sub-unit balance as unrealizable (whole-unit withholding can never draw it)', () => {
    const plan = planMeteredDrawdown([{ bundleId: 'seat_pack', quantity: 2 }], dimMap, priceMap, 500); // $5 < $10/unit
    expect(plan).toMatchObject({ debitCents: 0, remainingCents: 500, unrealizable: true });
    expect(plan.adjustedAddons).toEqual([{ bundleId: 'seat_pack', quantity: 2 }]);
  });

  it('is a no-op with zero balance (not unrealizable)', () => {
    const plan = planMeteredDrawdown([{ bundleId: 'seat_pack', quantity: 2 }], dimMap, priceMap, 0);
    expect(plan).toMatchObject({ debitCents: 0, remainingCents: 0, unrealizable: false });
  });
});

// A price that is not a positive, finite number of cents with at most 6 decimal
// places cannot value a withheld unit: a NaN or string entry from a hand-edited
// env map coerced its way into the arithmetic, and a 7th decimal is finer than a
// Marketplace listing (8 decimal places of a dollar) can price.
describe('planMeteredDrawdown — malformed dimension prices', () => {
  const dimMap = { seat_pack: 'seats' };

  it.each([
    ['7-decimal', 2.5000001],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['numeric string', '250' as unknown as number],
    ['negative', -100],
  ])('treats a %s price as unpriced (reported in full, nothing drawn)', (_label, price) => {
    const plan = planMeteredDrawdown([{ bundleId: 'seat_pack', quantity: 4 }], dimMap, { seats: price }, 1001);
    expect(plan.debitCents).toBe(0);
    expect(plan.remainingCents).toBe(1001);
    expect(plan.adjustedAddons).toEqual([{ bundleId: 'seat_pack', quantity: 4 }]);
  });
});

// INVARIANTS, over seeded random compositions: the drawdown never spends credit
// the balance does not hold, every amount stays an integer number of cents, the
// credit consumed is exactly what the withheld units are worth, and consumed +
// remaining reconciles to the starting balance.
describe('planMeteredDrawdown — money invariants (seeded property test)', () => {
  const dims = ['a', 'b', 'c', 'd'];
  const dimMap = Object.fromEntries(dims.map((d) => [`${d}_pack`, d]));

  it('never overdraws, stays in whole cents, and reconciles consumed + remaining = balance', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const r = prng(seed);
      const priceMap = Object.fromEntries(dims.map((d) => [d, r.int(0, 3) === 0 ? 0 : r.int(1, 5000)]));
      const addons = dims.filter(() => r.int(0, 1) === 1).map((d) => ({ bundleId: `${d}_pack`, quantity: r.int(0, 50) }));
      const balance = r.int(-500, 200_000);
      const plan = planMeteredDrawdown(addons, dimMap, priceMap, balance);
      const ctx = `seed=${seed}`;
      expect({ ctx, ok: plan.debitCents >= 0 && plan.remainingCents >= 0 }).toEqual({ ctx, ok: true });
      expect({ ctx, sum: plan.debitCents + plan.remainingCents }).toEqual({ ctx, sum: Math.max(0, balance) });
      expect({ ctx, int: Number.isSafeInteger(plan.debitCents) && Number.isSafeInteger(plan.remainingCents) }).toEqual({ ctx, int: true });
      const worth = plan.perLine.reduce((n, l) => n + l.withheldUnits * (priceMap[l.dimension] ?? 0) * M, 0);
      expect({ ctx, worth }).toEqual({ ctx, worth: plan.consumedMicroCents });
      expect({ ctx, residue: plan.residueAfterMicroCents }).toEqual({ ctx, residue: plan.debitCents * M - plan.consumedMicroCents });
      for (const line of plan.perLine) {
        expect({ ctx, ok: line.reportedQuantity >= 0 && line.withheldUnits >= 0 }).toEqual({ ctx, ok: true });
      }
    }
  });
});

describe('priceMicroCents', () => {
  it.each([
    [6.847945, 6_847_945],
    [13.69726, 13_697_260],
    [1.642466, 1_642_466],
    [4999, 4_999_000_000],
    [0.000001, 1],
  ])('accepts %p cents as %p micro-cents', (cents, micro) => {
    expect(priceMicroCents(cents)).toBe(micro);
  });

  it.each([0, -1, 2.5000001, Number.NaN, Number.POSITIVE_INFINITY, '6.847945'])('refuses %p', (value) => {
    expect(priceMicroCents(value)).toBeNull();
  });
});

// The live Marketplace listing prices every metered dimension per HOUR to 8
// decimal places of a dollar (a $49.99/month seat is $0.06847945/hour), so the
// map carries fractional cents and the drawdown must neither refuse them nor
// round them: the whole cents debited plus the residue carried must equal the
// value withheld, cycle after cycle.
describe('planMeteredDrawdown — fractional hourly prices', () => {
  const dimMap = { seat: 'Seat', plugin_pack: 'PluginPack' };
  const priceMap = { Seat: 6.847945, PluginPack: 1.642466 };

  it('draws against a fractional price and carries the sub-cent rest as residue', () => {
    // 3 seats at 6.847945¢ = 20.543835¢ withheld → debit 21¢, residue 0.456165¢.
    const plan = planMeteredDrawdown([{ bundleId: 'seat', quantity: 3 }], dimMap, priceMap, 100);
    expect(plan).toMatchObject({
      consumedMicroCents: 20_543_835,
      debitCents: 21,
      remainingCents: 79,
      residueAfterMicroCents: 456_165,
      unrealizable: false,
    });
    expect(plan.adjustedAddons).toEqual([{ bundleId: 'seat', quantity: 0 }]);
  });

  it('spends the residue before debiting whole cents', () => {
    // 1 plugin pack = 1.642466¢; a 0.9¢ residue covers part → debit 1¢, residue 0.257534¢.
    const plan = planMeteredDrawdown([{ bundleId: 'plugin_pack', quantity: 1 }], dimMap, priceMap, 10, 900_000);
    expect(plan).toMatchObject({ consumedMicroCents: 1_642_466, debitCents: 1, remainingCents: 9, residueAfterMicroCents: 257_534 });
  });

  it('can draw from the residue alone (no whole cent debited)', () => {
    // Residue 2¢ (left by a partial restore) covers one 1.642466¢ pack outright.
    const plan = planMeteredDrawdown([{ bundleId: 'plugin_pack', quantity: 1 }], dimMap, priceMap, 0, 2_000_000);
    expect(plan).toMatchObject({ consumedMicroCents: 1_642_466, debitCents: 0, remainingCents: 0, residueAfterMicroCents: 357_534 });
  });

  it('never rounds value away over many hourly cycles', () => {
    let balance = 10_000; // $100 credit
    let residue = 0;
    let withheldValue = 0;
    for (let hour = 0; hour < 730; hour++) {
      const plan = planMeteredDrawdown([{ bundleId: 'seat', quantity: 2 }, { bundleId: 'plugin_pack', quantity: 3 }], dimMap, priceMap, balance, residue);
      withheldValue += plan.consumedMicroCents;
      balance = plan.remainingCents;
      residue = plan.residueAfterMicroCents;
      expect(residue >= 0 && residue < M).toBe(true);
    }
    // Every micro-cent is accounted for: spent + left = the original credit.
    expect(withheldValue + balance * M + residue).toBe(10_000 * M);
  });
});
