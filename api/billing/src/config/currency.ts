// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { envParsed } from '@pipeline-builder/api-core';

/**
 * The billing currency (`BILLING_CURRENCY`, default `usd`), lower-case ISO 4217.
 *
 * Every price this service authors — plans, add-ons, combos, discounts,
 * promotions — is in this one currency, and every response carrying such an
 * amount names it, so a client never assumes dollars. `config.currency` /
 * `config.stripe.currency` read this same constant, so what a customer is shown
 * and what Stripe is sent cannot drift.
 *
 * Its own module, read straight from the env, so route modules can import it
 * without pulling in `../config.js` (which validates the whole environment at
 * import and throws without `MONGODB_URI`).
 *
 * VALIDATED, because every amount is authored, converted (a `$10` coupon is
 * 1000) and formatted in HUNDREDTHS. A currency whose minor unit is not 1/100 —
 * JPY and KRW have none, KWD and BHD have thousandths — would bill 100× or a
 * tenth of the intended price, so it is refused at startup rather than
 * discovered on an invoice. So is anything that is not a 3-letter code. Like
 * every other reader, a bad value is RECORDED (api-core `envParsed`) and the
 * start-up `assertEnvValid` refuses the boot naming it, rather than this module
 * throwing at import.
 */
export const BILLING_CURRENCY: string = envParsed('BILLING_CURRENCY', 'usd', resolveBillingCurrency);

function resolveBillingCurrency(raw: string): string {
  const code = raw.toLowerCase();
  if (!/^[a-z]{3}$/.test(code)) throw new Error('must be a 3-letter ISO 4217 code');
  const minorDigits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
  if (minorDigits !== 2) {
    throw new Error(`has ${minorDigits} decimal places; billing amounts are in hundredths, so only a two-decimal currency is supported`);
  }
  return code;
}
