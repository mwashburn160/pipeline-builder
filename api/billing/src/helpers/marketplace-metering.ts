// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { SYSTEM_ACTOR_ID, createLogger, createScheduler, type Scheduler, recordAudit, leaderLockKey, DEFAULT_LEADER_LOCK_TTL_MS } from '@pipeline-builder/api-core';
import { incCounter } from '@pipeline-builder/api-server';
import { runWithTenantContext } from '@pipeline-builder/pipeline-data';
import { config } from '../config.js';
import { createBillingEvent } from './billing-helpers.js';
import { recordMarketplaceConsumption } from './billing-ledger.js';
import { billingPeriodKey } from './billing-period.js';
import { compactStoredCreditLedger, type LedgerCollection } from './credit-ledger-compaction.js';
import { grantPeriodicCredits } from './discount-helpers.js';
import { MICRO_CENTS_PER_CENT, planMeteredDrawdown, readDrawdownResidue } from './marketplace-credit.js';
import { grantRecurringPromotions } from './promotion-engine.js';
import { Subscription, type SubscriptionDocument } from '../models/subscription.js';
import { AWSMarketplaceProvider, type MeterUsageResult } from '../providers/aws-marketplace-provider.js';
import { getPaymentProvider } from '../providers/provider-factory.js';

const logger = createLogger('marketplace-metering');

/** ISO hour bucket — matches AWS BatchMeterUsage's (customer, dimension, hour) dedupe. */
function hourKeyFor(now: Date): string {
  return now.toISOString().slice(0, 13); // e.g. 2026-07-29T14
}

/** Why a metering report was skipped, or the result when it ran. */
export type MeteringOutcome =
  | { status: 'skipped'; reason: 'not-marketplace' | 'no-subscription' | 'no-license' | 'no-addons' | 'provider-mismatch' }
  | { status: 'metered'; result: MeterUsageResult }
  | { status: 'error'; error: string };

/** Where the sub-cent part of the drawdown value is carried between cycles (micro-cents). */
const RESIDUE_PATH = 'metadata.drawdownResidueMicroCents';

/**
 * The `$inc` for a change of `cents` on the balance and `residueMicroCents` on
 * the stored residue, leaving out a zero term (so a whole-cent price touches
 * only the balance, as before fractional prices).
 */
function creditInc(cents: number, residueMicroCents: number): Record<string, number> {
  return {
    ...(cents !== 0 ? { creditBalanceCents: cents } : {}),
    ...(residueMicroCents !== 0 ? { [RESIDUE_PATH]: residueMicroCents } : {}),
  };
}

/**
 * Put reserved-but-unused credit back: `cents` on the balance and
 * `residueMicroCents` on the residue — both `$inc`, so the restore commutes with
 * a concurrent grant. `releaseHour` also frees the per-hour drawdown claim (a
 * failed report: AWS discounted nothing this hour, so the next attempt may
 * reserve again). Never throws — a failed restore is logged loudly and metered,
 * since the customer is then short that credit until an operator re-grants it.
 * Returns whether the restore landed.
 */
async function restoreReservedCredit(
  subscriptionId: SubscriptionDocument['_id'],
  orgId: string,
  cents: number,
  residueMicroCents: number,
  hourKey: string,
  releaseHour: boolean,
): Promise<boolean> {
  const inc = creditInc(cents, residueMicroCents);
  if (Object.keys(inc).length === 0 && !releaseHour) return true;
  try {
    await Subscription.findOneAndUpdate(
      releaseHour ? { '_id': subscriptionId, 'metadata.lastDrawdownHour': hourKey } : { _id: subscriptionId },
      {
        ...(Object.keys(inc).length > 0 ? { $inc: inc } : {}),
        ...(releaseHour ? { $unset: { 'metadata.lastDrawdownHour': '' } } : {}),
      },
    );
    return true;
  } catch (err) {
    logger.error('FAILED to restore reserved Marketplace credit — customer balance is short; operator re-grant needed', {
      orgId, cents, residueMicroCents, hourKey, error: String(err),
    });
    incCounter('billing_marketplace_credit_restore_failed_total', {});
    return false;
  }
}

/**
 * Report an account's current add-on quantities to AWS Marketplace as metered
 * usage (docs/billing-bundles.md; the Marketplace counterpart to Stripe's
 * line-item add-ons). Resolves the account's Marketplace customer + add-on set
 * and hands off to {@link AWSMarketplaceProvider.meterAddonUsage}.
 *
 * Best-effort and idempotent-ish: AWS BatchMeterUsage dedupes records by
 * (customer, dimension, hour), so re-reporting within the same hour is safe.
 * Driven on a CADENCE — NOT synchronously on an add-on mutation, since
 * Marketplace add-ons are not self-service in-app. The cadence driver is the
 * `marketplace-metering` scheduler (via {@link reportAllMarketplaceAddonUsage},
 * started by {@link startMarketplaceMetering} and gated on
 * `BILLING_METERING_ENABLED`); this helper is the per-account unit it calls.
 *
 * @param orgId The account (root) org whose add-on usage to report.
 */
export async function reportMarketplaceAddonUsage(orgId: string, now: Date = new Date()): Promise<MeteringOutcome> {
  if (config.billingProvider !== 'aws-marketplace') {
    return { status: 'skipped', reason: 'not-marketplace' };
  }

  let subscription = await Subscription.findOne({ orgId, status: 'active' });
  if (!subscription) return { status: 'skipped', reason: 'no-subscription' };

  const licenseArn = subscription.metadata?.awsLicenseArn as string | undefined;
  if (!licenseArn) return { status: 'skipped', reason: 'no-license' };

  if ((subscription.addons ?? []).length === 0) return { status: 'skipped', reason: 'no-addons' };

  const provider = getPaymentProvider();
  if (!(provider instanceof AWSMarketplaceProvider)) {
    // Provider config and billingProvider disagree — don't guess.
    return { status: 'skipped', reason: 'provider-mismatch' };
  }

  // Credits realize on Marketplace only when both switches are on (see the
  // provider's usageCreditSupport invariant). Multi-pod safety comes from the
  // atomic conditional claims below — NOT a leader lock — so only one pod ever
  // re-grants a given period or draws down a given hour.
  const creditsActive = config.marketplace.creditsEnabled && config.marketplace.meteringEnabled;
  const { bundleToDimensionMap, dimensionPriceMap, drawdownDryRun } = config.marketplace;

  // 1. Re-grant recurring + combo credits once per billing period (atomic claim).
  if (creditsActive) {
    const periodKey = billingPeriodKey(subscription.currentPeriodStart);
    const claimed = await Subscription.findOneAndUpdate(
      { '_id': subscription._id, 'metadata.lastCreditPeriod': { $ne: periodKey } },
      { $set: { 'metadata.lastCreditPeriod': periodKey } },
      { new: true },
    );
    if (claimed) {
      // Won the period — re-grant with ATOMIC writes (guarded `$push` + `$inc`,
      // idempotent per period key), never a full-doc save: a save wrote
      // `creditBalanceCents` as an absolute value, so another pod's concurrent
      // hourly drawdown (`$inc`) landing between our read and our save was
      // overwritten and the customer got that credit back. If a grant fails,
      // COMPENSATE the claim (unset the marker) so a later cycle retries; grants
      // that already landed dedupe on their period key.
      try {
        await grantPeriodicCredits(claimed, periodKey);
        // Recurring PROMOTIONS re-grant on the same period key (Marketplace parity
        // with the Stripe invoice path).
        await grantRecurringPromotions(claimed, periodKey);
      } catch (err) {
        await Subscription.findOneAndUpdate(
          { '_id': subscription._id, 'metadata.lastCreditPeriod': periodKey },
          { $unset: { 'metadata.lastCreditPeriod': '' } },
        ).catch(() => undefined);
        throw err;
      }
      // Bound the ledger the re-grants appended to (compare-and-set; fail-soft —
      // the next period's pass retries a fold that lost a race or failed).
      await compactStoredCreditLedger(Subscription.collection as unknown as LedgerCollection, claimed._id).catch((err) => {
        logger.warn('Credit-ledger compaction failed', { orgId: claimed.orgId, error: String(err) });
      });
    }
    // The atomic grants (or another pod's) did not touch any in-memory doc —
    // reload so the drawdown below plans from the current balance.
    subscription = (await Subscription.findById(subscription._id)) ?? subscription;
  }

  // 2. Plan the drawdown from the current balance → reduced quantities to report.
  const balance = subscription.creditBalanceCents ?? 0;
  const residue = readDrawdownResidue(subscription.metadata?.drawdownResidueMicroCents);
  const plan = (creditsActive && (balance > 0 || residue > 0))
    ? planMeteredDrawdown(subscription.addons ?? [], bundleToDimensionMap, dimensionPriceMap, balance, residue)
    : null;

  if (plan?.unrealizable) {
    logger.warn('Marketplace credit cannot be realized — no priced meterable dimension', { orgId, balanceCents: balance });
    incCounter('billing_marketplace_credit_unrealizable_total', {});
  }
  if (plan && drawdownDryRun && plan.consumedMicroCents > 0) {
    logger.info('Marketplace drawdown DRY-RUN — reporting full usage', {
      orgId,
      wouldConsumeCents: plan.consumedMicroCents / MICRO_CENTS_PER_CENT,
      wouldDebitCents: plan.debitCents,
      wouldRemainCents: plan.remainingCents,
      wouldCarryResidueMicroCents: plan.residueAfterMicroCents,
      lines: plan.perLine.map((l) => ({ dimension: l.dimension, withheldUnits: l.withheldUnits, reportedQuantity: l.reportedQuantity })),
    });
  }

  // 3. RESERVE the credit BEFORE reporting reduced quantities to AWS. Reporting
  //    first and decrementing after meant a decrement that matched nothing (the
  //    hour already drawn by another pod/cycle, or the balance moved) left the
  //    usage discounted at AWS AND the credit still on the balance — spendable
  //    again next hour. The reservation is the same atomic, once-per-dedupe-hour,
  //    balance-guarded decrement; only a WON reservation earns a reduced report.
  const hourKey = hourKeyFor(now);
  //    The residue moves by (residueAfter − residue), which can be negative, so
  //    the claim also requires the stored residue to still cover that: it never
  //    goes below zero, whatever ran between the read and this write.
  let reserved: SubscriptionDocument | null = null;
  const residueDelta = plan ? plan.residueAfterMicroCents - residue : 0;
  if (plan && !drawdownDryRun && plan.consumedMicroCents > 0) {
    const inc = creditInc(-plan.debitCents, residueDelta);
    reserved = await Subscription.findOneAndUpdate(
      {
        '_id': subscription._id,
        'metadata.lastDrawdownHour': { $ne: hourKey },
        'creditBalanceCents': { $gte: plan.debitCents },
        ...(residue > 0 ? { [RESIDUE_PATH]: { $gte: residue } } : {}),
      },
      {
        $set: { 'metadata.lastDrawdownHour': hourKey },
        ...(Object.keys(inc).length > 0 ? { $inc: inc } : {}),
      },
      { new: true },
    );
    if (!reserved) {
      logger.info('Marketplace credit reservation lost (hour already drawn or balance moved) — reporting full usage', { orgId, hourKey });
    }
  }

  // Withheld (reduced) quantities ONLY against a won reservation; full quantities
  // otherwise (dry-run, no credit, or a lost reservation).
  const reportAddons = (plan && reserved) ? plan.adjustedAddons : (subscription.addons ?? []);

  // 4. Report to AWS. On failure, give the reserved credit back (and free the hour
  //    so the retry can reserve again) — AWS applied no discount.
  let result: MeterUsageResult;
  try {
    result = await provider.meterAddonUsage(licenseArn, reportAddons, now);
  } catch (err) {
    // The exact inverse of the reservation: AWS applied no discount.
    if (plan && reserved) await restoreReservedCredit(subscription._id, orgId, plan.debitCents, -residueDelta, hourKey, true);
    logger.warn('AWS Marketplace metering failed (will be retried next cycle)', { orgId, error: String(err) });
    return { status: 'error', error: String(err) };
  }

  // 5. Settle the reservation against what AWS actually ACCEPTED. A partial
  //    BatchMeterUsage applied the reduced quantity for the accepted records
  //    (customer under-billed → credit truly spent) but NOT for the unprocessed
  //    ones, so their share of the reservation goes back on the balance. The hour
  //    stays claimed: the accepted dimensions are deduped by AWS for this hour, and
  //    a same-hour retry reports full usage for the rest (no double discount).
  if (plan && reserved) {
    const unprocessedDims = new Set(result.unprocessedDimensions ?? []);
    const acceptedLines = plan.perLine.filter((l) => !unprocessedDims.has(l.dimension));
    const acceptedMicroCents = acceptedLines.reduce((sum, l) => sum + l.creditConsumedMicroCents, 0);
    // Re-split as if only the accepted lines had been drawn (same rule as the
    // plan: residue first, then whole cents) and give back the difference in
    // both — so balance + residue end exactly where an accepted-only draw would.
    const acceptedDebitCents = Math.max(0, Math.ceil((acceptedMicroCents - residue) / MICRO_CENTS_PER_CENT));
    const acceptedResidueAfter = residue + acceptedDebitCents * MICRO_CENTS_PER_CENT - acceptedMicroCents;
    let remainingBalance = reserved.creditBalanceCents ?? 0;
    let acceptedConsumedCents = plan.debitCents;
    if (acceptedMicroCents < plan.consumedMicroCents) {
      const backCents = plan.debitCents - acceptedDebitCents;
      if (await restoreReservedCredit(subscription._id, orgId, backCents, acceptedResidueAfter - plan.residueAfterMicroCents, hourKey, false)) {
        remainingBalance += backCents;
        acceptedConsumedCents = acceptedDebitCents;
      }
    }
    // acceptedConsumedCents is what the balance actually lost for the accepted
    // lines, in whole cents — the figure the ledger and events carry, so they
    // reconcile with the balance.
    if (acceptedConsumedCents > 0) {
      // The subscription's own period, the same one the credit grant above keys on.
      await recordMarketplaceConsumption(
        orgId, billingPeriodKey(subscription.currentPeriodStart),
        subscription.currentPeriodStart, subscription.currentPeriodEnd, acceptedConsumedCents,
      );
      const subId = subscription._id.toString();
      await createBillingEvent(orgId, 'credit_consumed', { consumedCents: acceptedConsumedCents, dimensions: acceptedLines.length, partial: unprocessedDims.size > 0 }, subId);
      // Mirror to the central audit trail (system-initiated; no request actor).
      recordAudit({
        action: 'billing.credit.consumed',
        actorId: SYSTEM_ACTOR_ID,
        orgId,
        targetId: subId,
        details: { consumedCents: acceptedConsumedCents, dimensions: acceptedLines.length, subscriptionId: subId },
      });
      incCounter('billing_marketplace_credit_consumed_total', {});
      if (remainingBalance === 0) {
        await createBillingEvent(orgId, 'credit_exhausted', { previousCents: balance }, subId);
        recordAudit({
          action: 'billing.credit.exhausted',
          actorId: SYSTEM_ACTOR_ID,
          orgId,
          targetId: subId,
          details: { previousCents: balance, subscriptionId: subId },
        });
      }
    }
  }

  return { status: 'metered', result };
}

/**
 * Report add-on usage for EVERY Marketplace account with add-ons — one metering
 * cycle. Finds active Marketplace subscriptions carrying add-ons and reports each
 * to AWS. Per-account failures are isolated (logged, not thrown) so one bad
 * customer can't stall the cycle. AWS dedupes by (customer, dimension, hour), so
 * an hourly cadence re-reporting the same quantities is safe/idempotent.
 */
export async function reportAllMarketplaceAddonUsage(): Promise<{ accounts: number; metered: number; errors: number }> {
  // Only active subs that actually carry add-ons — skip the rest cheaply.
  // Streamed via a cursor: the account set grows with the Marketplace fleet and
  // the cycle walks it sequentially, so there is no reason to hold it in memory.
  const subs = Subscription.find({
    'status': 'active',
    'metadata.provider': 'aws-marketplace',
    'addons': { $exists: true, $ne: [] },
  }).select('orgId').lean().cursor();

  let accounts = 0;
  let metered = 0;
  let errors = 0;
  for await (const sub of subs) {
    accounts += 1;
    // Per-account isolation: a thrown DB error (atomic claim, grant, save, drawdown)
    // must not abort the cycle and strand every remaining account.
    try {
      const outcome = await reportMarketplaceAddonUsage(sub.orgId);
      if (outcome.status === 'metered') metered += 1;
      else if (outcome.status === 'error') errors += 1;
    } catch (err) {
      errors += 1;
      logger.warn('Marketplace metering: per-account cycle failed (isolated)', { orgId: sub.orgId, error: String(err) });
    }
  }

  if (accounts > 0) {
    logger.info('Marketplace metering cycle complete', { accounts, metered, errors });
  }
  return { accounts, metered, errors };
}

// Cross-pod single-runner lock. Correctness is already guaranteed by the per-hour /
// per-period atomic claims inside the cycle; the lock is an EFFICIENCY guard so N
// replicas don't all redundantly walk the account set. Absent Redis it's a no-op and
// the cycle runs on every pod (still safe). TTL comfortably exceeds one run and is
// well under the hourly cadence so the next cycle can re-acquire.
const LOCK_TTL_MS = DEFAULT_LEADER_LOCK_TTL_MS;

// Periodic metering cycle. Wrapped in a sysadmin tenant scope to match the other
// multi-org billing crons (subscription-lifecycle). Gated at start() time so the
// timer only exists on Marketplace deployments that opted in.
const scheduler: Scheduler = createScheduler({
  name: 'marketplace-metering',
  intervalMs: config.meteringIntervalMs,
  run: async () => { await runWithTenantContext({ isSuperAdmin: true }, reportAllMarketplaceAddonUsage); },
  lock: { key: leaderLockKey('billing', 'marketplace-metering'), ttlMs: LOCK_TTL_MS },
});

/**
 * Start the metering cycle — a no-op unless the provider is aws-marketplace AND
 * `BILLING_METERING_ENABLED=true` (so non-Marketplace deployments and un-opted
 * Marketplace ones never spin the timer). Safe to call multiple times.
 */
export function startMarketplaceMetering(): void {
  if (config.billingProvider !== 'aws-marketplace' || !config.meteringEnabled) {
    logger.debug('Marketplace metering disabled — scheduler not started', {
      provider: config.billingProvider,
      meteringEnabled: config.meteringEnabled,
    });
    return;
  }
  // Sub-hour cadence + credit drawdown is unsafe: AWS dedupes BatchMeterUsage by
  // (customer, dimension, hour), so a second reduced report in the same hour is
  // ignored by AWS while the local balance would still be drawn down (over-consume).
  // The per-hour drawdown claim already bounds it to once/hour, but warn loudly if an
  // operator sets a cadence finer than the dedupe window while credits are active.
  if (config.marketplace.creditsEnabled && config.meteringIntervalMs < 3600000) {
    logger.warn('Metering cadence is finer than AWS\'s 1-hour dedupe window while credits are active — credit drawdown may over-consume; use ≥ 1h', { intervalMs: config.meteringIntervalMs });
  }
  logger.info('Starting Marketplace add-on metering cycle', { intervalMs: config.meteringIntervalMs });
  scheduler.start();
}

/** Stop the metering cycle (graceful shutdown). Safe to call when never started. */
export function stopMarketplaceMetering(): void { scheduler.stop(); }
