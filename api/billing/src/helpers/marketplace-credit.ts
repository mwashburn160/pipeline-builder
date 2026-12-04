// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Marketplace usage-credit realization (active when discounts are enabled —
 * BILLING_DISCOUNTS_ENABLED, the same switch as Stripe).
 *
 * AWS is the merchant of record on Marketplace — there is no customer-balance
 * primitive — so a usage credit is realized by WITHHOLDING reported metered
 * usage: report `units − withheld` for a dimension, where the withheld units'
 * value (at the local list price) is drawn from the account's credit balance.
 * Only whole units can be withheld and the remainder carries to the next cycle,
 * so realization is APPROXIMATE (whole-unit granularity, local price). It only
 * offsets metered charges — never a fixed contract line. See
 * docs/billing-discounts.md.
 *
 * FRACTIONAL PRICES. A Marketplace metered dimension is priced per unit per
 * HOUR, in dollars to 8 decimal places — a $49.99/month seat is listed at
 * $0.06847945/hour, i.e. 6.847945 cents. The price map therefore carries cents
 * to up to 6 decimal places, and the drawdown runs in integer MICRO-CENTS
 * (1 cent = 1,000,000) so no floating-point error reaches the balance. The
 * balance itself stays whole cents: each cycle debits the whole cents the
 * withheld units are worth and carries the sub-cent part of the value as a
 * per-account residue (`metadata.drawdownResidueMicroCents`), drawn first on
 * the next cycle. Over any run of cycles the cents debited plus the residue
 * equal exactly the value withheld — nothing is rounded away in either
 * direction.
 */

/** Micro-cents per cent: the drawdown's integer unit. */
export const MICRO_CENTS_PER_CENT = 1_000_000;

/**
 * A price-map entry in integer micro-cents, or `null` when it cannot value a
 * withheld unit. The map is hand-written JSON in the environment, so anything
 * but a positive, finite NUMBER of cents with at most 6 decimal places is
 * refused: `Infinity` made `0 × Infinity` a NaN balance, a numeric STRING
 * coerced its way through the arithmetic, and a 7th decimal would be a price
 * finer than the listing can hold (AWS prices to 8 decimal places of a dollar).
 */
export function priceMicroCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const scaled = value * MICRO_CENTS_PER_CENT;
  const micro = Math.round(scaled);
  // Float representation error is ~1e-9 here; a real 7th decimal is >= 0.1.
  if (!Number.isSafeInteger(micro) || micro <= 0 || Math.abs(scaled - micro) > 1e-3) return null;
  return micro;
}

/** Whether a price-map entry can value a withheld unit (see {@link priceMicroCents}). */
export function isUsablePrice(value: unknown): value is number {
  return priceMicroCents(value) !== null;
}

/** A stored drawdown residue as a non-negative integer of micro-cents (anything else reads as 0). */
export function readDrawdownResidue(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export interface MeteredDrawdown {
  /** Metered units to WITHHOLD from this cycle's BatchMeterUsage report. */
  withheldUnits: number;
  /** Credit (micro-cents) consumed by the withheld units. */
  creditConsumedMicroCents: number;
  /** Credit (micro-cents) carried forward to the next dimension / cycle. */
  remainingCreditMicroCents: number;
}

/**
 * Compute how many metered units to withhold this cycle to draw a usage credit
 * down against a dimension, all in integer micro-cents. Withholds whole units
 * the credit can fully cover, bounded by the units actually about to be
 * reported; the unaffordable remainder carries forward. A non-positive credit /
 * price / unit count is a no-op.
 */
export function computeMeteredDrawdown(creditMicroCents: number, unitPriceMicroCents: number, availableUnits: number): MeteredDrawdown {
  if (creditMicroCents <= 0 || unitPriceMicroCents <= 0 || availableUnits <= 0) {
    return { withheldUnits: 0, creditConsumedMicroCents: 0, remainingCreditMicroCents: Math.max(0, creditMicroCents) };
  }
  const affordableUnits = Math.floor(creditMicroCents / unitPriceMicroCents);
  const withheldUnits = Math.min(affordableUnits, availableUnits);
  const creditConsumedMicroCents = withheldUnits * unitPriceMicroCents;
  return {
    withheldUnits,
    creditConsumedMicroCents,
    remainingCreditMicroCents: creditMicroCents - creditConsumedMicroCents,
  };
}

/** An add-on's reported quantity after withholding, plus what was withheld. */
export interface DrawdownLine {
  bundleId: string;
  dimension: string;
  /** Quantity to actually report to BatchMeterUsage (original − withheld). */
  reportedQuantity: number;
  withheldUnits: number;
  /** Value of the withheld units, in micro-cents. */
  creditConsumedMicroCents: number;
}

/** The whole-cycle drawdown plan: adjusted add-ons to report + credit consumed. */
export interface MeteredDrawdownPlan {
  /** Add-on set with reported quantities reduced by the withholding. */
  adjustedAddons: Array<{ bundleId: string; quantity: number }>;
  perLine: DrawdownLine[];
  /** Value of every withheld unit, in micro-cents. */
  consumedMicroCents: number;
  /** Whole cents to take off `creditBalanceCents` (0 when the residue covers it). */
  debitCents: number;
  /** `creditBalanceCents` after the debit. */
  remainingCents: number;
  /** The residue to store after the debit (micro-cents, >= 0). */
  residueAfterMicroCents: number;
  /** True when a positive credit balance found no priced/meterable dimension to
   *  draw against — the balance can't be realized this cycle (surface it). */
  unrealizable: boolean;
}

/**
 * Plan one metering cycle's usage-credit drawdown across an account's add-ons.
 * Iterates add-ons in a DETERMINISTIC order (by bundleId), maps each to its
 * metered dimension, and withholds whole units the remaining credit can cover at
 * that dimension's configured per-unit price — threading the shrinking balance to
 * the next dimension. An unmapped or unpriced dimension is reported in FULL (never
 * drawn against). The credit available is the whole-cent balance plus the stored
 * sub-cent residue; the residue is spent first, then whole cents are debited and
 * the unspent part of the last cent becomes the new residue. Pure +
 * side-effect-free: the caller reserves `debitCents` / `residueAfterMicroCents`
 * atomically, then reports `adjustedAddons`. `unrealizable` flags a nonzero
 * balance that nothing could absorb.
 */
export function planMeteredDrawdown(
  addons: ReadonlyArray<{ bundleId: string; quantity: number }>,
  bundleToDimensionMap: Record<string, string>,
  dimensionPriceMap: Record<string, number>,
  creditBalanceCents: number,
  residueMicroCents = 0,
): MeteredDrawdownPlan {
  const balance = Math.max(0, creditBalanceCents);
  const residue = readDrawdownResidue(residueMicroCents);
  const available = balance * MICRO_CENTS_PER_CENT + residue;
  let remaining = available;
  const perLine: DrawdownLine[] = [];
  const adjustedAddons: Array<{ bundleId: string; quantity: number }> = [];
  const ordered = [...addons].sort((a, b) => (a.bundleId < b.bundleId ? -1 : a.bundleId > b.bundleId ? 1 : 0));
  for (const addon of ordered) {
    const quantity = Math.max(0, Math.trunc(addon.quantity));
    const dimension = bundleToDimensionMap[addon.bundleId];
    const unitPrice = dimension ? priceMicroCents(dimensionPriceMap[dimension]) : null;
    // An unusable price (see priceMicroCents) is treated as unpriced — reported
    // in full, never drawn against.
    if (!dimension || unitPrice === null || quantity === 0) {
      adjustedAddons.push({ bundleId: addon.bundleId, quantity });
      continue;
    }
    const draw = computeMeteredDrawdown(remaining, unitPrice, quantity);
    remaining = draw.remainingCreditMicroCents;
    perLine.push({
      bundleId: addon.bundleId,
      dimension,
      reportedQuantity: quantity - draw.withheldUnits,
      withheldUnits: draw.withheldUnits,
      creditConsumedMicroCents: draw.creditConsumedMicroCents,
    });
    adjustedAddons.push({ bundleId: addon.bundleId, quantity: quantity - draw.withheldUnits });
  }

  const consumedMicroCents = available - remaining;
  // Spend the residue first, then whole cents; the unspent part of the last
  // cent debited becomes the new residue. consumed <= balance·1e6 + residue, so
  // debitCents <= balance.
  const debitCents = Math.max(0, Math.ceil((consumedMicroCents - residue) / MICRO_CENTS_PER_CENT));
  return {
    adjustedAddons,
    perLine,
    consumedMicroCents,
    debitCents,
    remainingCents: balance - debitCents,
    residueAfterMicroCents: residue + debitCents * MICRO_CENTS_PER_CENT - consumedMicroCents,
    // A positive balance that drew NOTHING this cycle is stranded: either no priced
    // meterable dimension is held, or the whole balance is smaller than the cheapest
    // held unit price (a sub-unit remainder whole-unit withholding can't consume).
    // A partial draw (consumed > 0) leaves only the expected approximation residual,
    // which is NOT flagged.
    unrealizable: creditBalanceCents > 0 && consumedMicroCents === 0,
  };
}
