// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-subscription DISCOUNT APPLY CLAIM — the marker a floored (`onetime` /
 * `recurring`) apply holds from its floor check to its commit (see
 * `claimForApply` in discount-helpers.ts).
 *
 * A leaf module (no imports) so the add-on commit can honour the claim without
 * pulling the whole discount surface into routes/addons.ts.
 */

/** Where the claim lives (`metadata` is Mixed, so no schema field). */
export const APPLY_CLAIM_PATH = 'metadata.discountApplyClaim';

/** A claim older than this is a crashed holder's and may be taken over.
 *  Comfortably longer than one apply, provider round-trip included. */
export const APPLY_CLAIM_TTL_MS = 5 * 60 * 1000;

/**
 * The filter clause "no LIVE apply claim is held on this subscription". The
 * floor a floored apply was judged by reads the add-on composition, so an add-on
 * change committed while an apply holds its claim (between the floor check and
 * the commit, across the provider round-trip) would move the list price out from
 * under it. `claimForApply` takes the claim under this clause, and
 * `commitAddonChange` adds it to its guard so such a change is refused (409,
 * retry) instead.
 */
export function noLiveApplyClaim(now: number = Date.now()): Record<string, unknown> {
  return {
    $or: [
      { [APPLY_CLAIM_PATH]: { $exists: false } },
      { [`${APPLY_CLAIM_PATH}.at`]: { $lt: new Date(now - APPLY_CLAIM_TTL_MS) } },
    ],
  };
}
