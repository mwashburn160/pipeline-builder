// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  audited,
  requireAuth,
  requireOrgAdminAssurance,
  requirePermission,
  requireStepUp,
  sendSuccess,
  sendError,
  sendBadRequest,
  ErrorCode,
  createLogger,
  errorMessage,
  getParam,
  validateBody,
  actorId,
  recordAudit,
} from '@pipeline-builder/api-core';
import { idempotencyMiddleware, incCounter, withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { config } from '../config.js';
import { applyPlanTierChange, applyTierIncludedAddonPrune } from '../helpers/addon-prune.js';
import { syncProviderAddons, type PrunedAddon } from '../helpers/addon-prune.js';
import { billingServiceAuth, calculatePeriodEnd, createBillingEvent, isVersionConflict, restartPeriod } from '../helpers/billing-helpers.js';
import { checkEntitlementOvercap, syncEntitlements } from '../helpers/entitlement-sync.js';
import { attributeConversion } from '../helpers/offers-outcome.js';
import { evaluatePromotions, clawbackRecentPromotions } from '../helpers/promotion-engine.js';
import { clearProviderReconcilePending, markProviderReconcilePending } from '../helpers/provider-reconcile.js';
import { refuseTeamBilling } from '../helpers/root-org-guard.js';
import { runSignupPromotions } from '../helpers/signup-promotions.js';
import { mapStripeStatus } from '../helpers/stripe-helpers.js';
import { setMetadataKey } from '../helpers/subscription-metadata.js';
import { buildSubscriptionResponse } from '../helpers/subscription-response.js';
import { MANAGEABLE_SUBSCRIPTION_STATUSES, isEntitledStatus } from '../helpers/subscription-status.js';
import { Plan } from '../models/plan.js';
import { Subscription, type SubscriptionDocument } from '../models/subscription.js';
import { isProviderOutcomeUnknown } from '../providers/payment-provider.js';
import { getPaymentProvider } from '../providers/provider-factory.js';
import { SubscriptionCreateSchema, SubscriptionUpdateSchema } from '../validation/schemas.js';

const logger = createLogger('billing-subscriptions');

/** Attempts (including the first) to persist the provider bind on the reserved row. */
const BIND_SAVE_ATTEMPTS = 3;
const BIND_SAVE_BACKOFF_MS = 100;

/**
 * Persist the provider bind on the reserved row, retrying a transient failure.
 * Runs only AFTER the provider subscription exists, where giving up costs a
 * compensating cancel, so a couple of retries are worth it.
 */
async function saveWithRetry(subscription: { save: () => Promise<unknown> }): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await subscription.save();
      return;
    } catch (err) {
      if (attempt >= BIND_SAVE_ATTEMPTS) throw err;
      logger.warn('Saving the provider bind failed; retrying', { attempt, error: errorMessage(err) });
      await new Promise((r) => setTimeout(r, BIND_SAVE_BACKOFF_MS * attempt));
    }
  }
}

/**
 * The provider subscription was created but its bind could not be saved: cancel
 * it (immediately when the provider supports that) so the customer isn't billed
 * for a subscription we have no record of. A failed cancel is logged LOUDLY and
 * metered — that sub needs operator follow-up (cancel + refund).
 */
async function compensateUnboundProviderSubscription(
  provider: ReturnType<typeof getPaymentProvider>,
  externalId: string,
  orgId: string,
  subscriptionRef: string,
  cause: unknown,
): Promise<void> {
  logger.error('Provider subscription created but local bind failed to save — cancelling provider subscription', {
    orgId, externalId, subscriptionRef, error: errorMessage(cause),
  });
  incCounter('billing_unbound_provider_subscription_total', { reason: 'bind_save_failed' });
  try {
    if (provider.cancelSubscriptionNow) await provider.cancelSubscriptionNow(externalId);
    else await provider.cancelSubscription(externalId);
  } catch (cancelErr) {
    logger.error('FAILED to cancel unbound provider subscription — customer may be billed with no local record; operator must cancel/refund', {
      orgId, externalId, subscriptionRef, error: errorMessage(cancelErr),
    });
    incCounter('billing_unbound_provider_subscription_total', { reason: 'compensation_failed' });
  }
}

const AUTH_OPTS = { allowOrgHeaderOverride: true } as const;

/**
 * The org policy "administrative actions require MFA" (the `org_admin_aal`
 * claim). Changing what the org pays for is an administrative action; billing
 * automation (API keys, service accounts) is legitimate, so machines pass and a
 * person needs an `aal: 2` session while the policy is on.
 */
const ADMIN_MFA = requireOrgAdminAssurance({ machines: 'allow' }) as RequestHandler;

/** Billing is owned by the account ROOT — a team org can't mutate it (see refuseTeamBilling). */
const ROOT_ONLY = refuseTeamBilling as RequestHandler;

/**
 * `Idempotency-Key` support for subscription create. Platform's signup
 * provisioning retries the create for up to a day (its reconcile sweep), each
 * time with the same key: a retry of a create that already succeeded replays
 * the original 201 instead of reaching the handler. A duplicate arriving while
 * the original still runs gets 409 IDEMPOTENCY_IN_PROGRESS (retry shortly).
 * Mounted after auth — its replay cache is namespaced by the verified org.
 */
const IDEMPOTENT_CREATE = idempotencyMiddleware({ ttlMs: 24 * 60 * 60 * 1000 }) as RequestHandler;

/**
 * Shared preflight for BOTH subscription-create entry points (hosted Checkout and
 * the direct create): validate the body, refuse Marketplace-billed deployments
 * (entitlements come from AWS there — see /marketplace/register), resolve the
 * active plan, and reject an org that already holds a manageable OR still-settling
 * (`incomplete`) subscription — otherwise a second create/checkout mints another
 * provider subscription while the first is still live at the provider (~23h).
 *
 * Sends the error response itself and returns `null` on any rejection.
 */
async function preflightCreate(req: Request, res: Response, orgId: string) {
  const validation = validateBody(req, SubscriptionCreateSchema);
  if (!validation.ok) {
    sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    return null;
  }
  // AWS Marketplace entitlements are the source of truth — an org can't
  // self-serve a subscription here (createCustomer would otherwise throw and
  // surface as a 500). Point the caller at the Marketplace claim flow instead.
  if (config.billingProvider === 'aws-marketplace') {
    sendError(
      res, 409,
      'Subscriptions are provisioned through AWS Marketplace. Complete setup from your AWS Marketplace subscription (see /marketplace/register).',
      ErrorCode.CONFLICT,
    );
    return null;
  }
  const plan = await Plan.findOne({ _id: validation.value.planId, isActive: true });
  if (!plan) {
    sendError(res, 404, 'Plan not found', ErrorCode.NOT_FOUND);
    return null;
  }
  const existing = await Subscription.findOne({ orgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES, 'incomplete'] } });
  if (existing) {
    sendError(res, 409, 'Organization already has a subscription. Use PUT to change plans.', ErrorCode.DUPLICATE_ENTRY);
    return null;
  }
  // Pass the user's email to the provider so dunning/receipt emails reach a real
  // inbox (Stripe accepts undefined but then has no failed-payment contact).
  const rawEmail = req.user?.email;
  const customerEmail = typeof rawEmail === 'string' && rawEmail.length > 0 ? rawEmail : undefined;
  return { ...validation.value, plan, customerEmail };
}

/**
 * The org's manageable subscription named by a `:id` path param. A malformed id
 * names no subscription: resolved to null (a 404) rather than handed to Mongo,
 * whose ObjectId cast error surfaced as a 500.
 */
function findManageableSubscription(id: string | undefined, orgId: string, extra: Record<string, unknown> = {}) {
  if (!id || !isValidObjectId(id)) return Promise.resolve(null);
  return Subscription.findOne({ _id: id, orgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] }, ...extra });
}

/**
 * Flip `cancelAtPeriodEnd` to `value` with ONE write guarded on it currently
 * being the opposite, mirroring the result onto the in-memory doc. Returns false
 * when another request already moved it — the caller lost the race and must not
 * act on its read. The mirror is UNMARKED as modified: a later `save()` of the
 * same doc (the reconcile-pending marker) must not write this field back over a
 * flip a concurrent request made after ours.
 */
async function setCancelAtPeriodEnd(
  subscription: Pick<SubscriptionDocument, '_id' | 'cancelAtPeriodEnd'> & { unmarkModified?: (path: string) => void },
  value: boolean,
): Promise<boolean> {
  const res = await Subscription.updateOne(
    { _id: subscription._id, cancelAtPeriodEnd: !value },
    { $set: { cancelAtPeriodEnd: value } },
  );
  if (res.modifiedCount === 0) return false;
  subscription.cancelAtPeriodEnd = value;
  subscription.unmarkModified?.('cancelAtPeriodEnd');
  return true;
}

/**
 * Create the subscription management router (authenticated).
 *
 * Registers:
 * - GET /subscriptions -- get current org subscription
 * - POST /subscriptions -- create a new subscription (admin)
 * - PUT /subscriptions/:id -- change plan or interval (admin)
 * - POST /subscriptions/:id/cancel -- cancel at period end (admin)
 * - POST /subscriptions/:id/reactivate -- undo pending cancellation (admin)
 *
 * The admin Purge (DELETE /subscriptions/by-org/:orgId) lives in the admin router;
 * the org-purge cascade leg in routes/internal-org-purge.ts.
 * @returns Express Router
 */
export function createSubscriptionRoutes(): Router {
  const router: Router = Router();

  // GET /billing/subscriptions  get current org subscription

  router.get('/subscriptions', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:read') as RequestHandler, withRoute(async ({ res, orgId }) => {
    // Include trialing / past_due, not just active — a trial sub grants
    // entitlements and a past_due sub is in dunning grace; both must be visible
    // (and manageable) or the customer can't see/cancel/fix them.
    const subscription = await Subscription.findOne({ orgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] } }).lean();

    if (!subscription) {
      return sendSuccess(res, 200, { subscription: null });
    }

    const plan = await Plan.findById(subscription.planId).lean();

    return sendSuccess(res, 200, {
      subscription: buildSubscriptionResponse(subscription, plan?.name ?? subscription.planId, plan?.tier),
    });
  }));

  // POST /billing/subscriptions/checkout  start a hosted Checkout to collect a
  // card + create a PAID subscription (Stripe self-serve). Returns { url } to
  // redirect to; the local subscription + entitlements are provisioned by the
  // `customer.subscription.created` webhook on completion (no cardless
  // `incomplete` orphan). Providers without Checkout (stub) fall back to the
  // direct create; Marketplace bills externally.
  router.post('/subscriptions/checkout', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, withRoute(async ({ req, res, orgId }) => {
    const pre = await preflightCreate(req, res, orgId);
    if (!pre) return;
    const { planId, interval, plan, customerEmail } = pre;

    const provider = getPaymentProvider();
    if (!provider.createCheckoutSession) {
      // stub (no card needed) — the client should use the direct create instead.
      return sendError(res, 501, 'The configured billing provider has no hosted checkout; use POST /subscriptions.', ErrorCode.NOT_IMPLEMENTED);
    }
    // A free plan needs no checkout — create it directly via POST /subscriptions.
    if (plan.prices.monthly === 0 && plan.prices.annual === 0) {
      return sendError(res, 400, 'This plan is free — use POST /subscriptions.', ErrorCode.VALIDATION_ERROR);
    }

    // Reuse the org's existing Stripe customer (from a prior/cancelled sub) so its
    // balance / usage-credit mirror carries over and we don't strand orphan
    // customers on abandoned checkouts; else mint one (idempotent per org).
    const prior = await Subscription.findOne({ orgId, externalCustomerId: { $ne: null } });
    const customerId = prior?.externalCustomerId
      || await provider.createCustomer(orgId, customerEmail, `checkout_cust_${orgId}`);

    const origin = (req.headers.origin as string | undefined) || config.frontendUrl;
    if (!origin) return sendError(res, 400, 'Cannot determine a return URL for checkout (no Origin header or configured frontend URL)', ErrorCode.VALIDATION_ERROR);
    // The Billing tab of Usage & billing; it already carries a query, so the
    // Checkout outcome is appended with `&` (the tab reads and clears `checkout`).
    const base = `${origin.replace(/\/$/, '')}/dashboard/usage?tab=billing`;
    const url = await provider.createCheckoutSession(customerId, planId, interval, {
      orgId,
      successUrl: `${base}&checkout=success`,
      cancelUrl: `${base}&checkout=cancelled`,
      ...(pre.referralCode ? { referralCode: pre.referralCode } : {}),
    });
    logger.info('Created checkout session', { orgId, planId, interval });
    return sendSuccess(res, 200, { url });
  }));

  // POST /billing/subscriptions  create a new subscription

  router.post('/subscriptions', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, IDEMPOTENT_CREATE, audited('billing.subscription.create'), withRoute(async ({ req, res, orgId, userId }) => {
    const pre = await preflightCreate(req, res, orgId);
    if (!pre) return;
    const { planId, interval, plan, customerEmail, referralCode } = pre;

    // Reserve the local uniqueness slot BEFORE any external provider work.
    // Previously the provider's createCustomer/createSubscription ran first, so a
    // concurrent/retried POST minted real Stripe objects and then 500'd on the
    // unique-index collision, leaking orphaned Stripe state. Inserting the local
    // row first means the loser trips the per-org manageable-subscription unique index
    // (11000) and gets a clean 409 without ever touching the provider. The row is
    // created externally-unbound (externalId/externalCustomerId null) and rolled
    // back if the provider calls fail, so a failure can't wedge the org behind a
    // phantom active subscription.
    const now = new Date();
    let subscription;
    try {
      subscription = await Subscription.create({
        orgId,
        planId,
        status: 'active',
        interval,
        currentPeriodStart: now,
        currentPeriodEnd: calculatePeriodEnd(now, interval, now.getUTCDate()),
        billingAnchorDay: now.getUTCDate(),
        cancelAtPeriodEnd: false,
        // Stamp the configured provider so lifecycle webhooks can find this row.
        // The Stripe webhook lookup filters on `metadata.provider: 'stripe'`;
        // without this, every Stripe subscription.updated/deleted + invoice.*
        // webhook resolved null and silently no-op'd (missed past_due/cancel).
        metadata: { provider: config.billingProvider },
      });
    } catch (err) {
      // Concurrent create lost the unique-index race — the org already has (or
      // is mid-creating) an active subscription. Return the same 409 the
      // pre-check returns rather than a 500.
      if ((err as { code?: number }).code === 11000) {
        return sendError(res, 409,
          'Organization already has an active subscription. Use PUT to change plans.',
          ErrorCode.DUPLICATE_ENTRY,
        );
      }
      throw err;
    }

    // Now mint the external objects, keyed by the reserved row's id so a retry
    // reuses the same idempotency key (providers that support it dedupe rather
    // than double-create). On any provider failure, roll the reservation back.
    const idempotencyKey = subscription._id.toString();
    const provider = getPaymentProvider();
    // Set once the provider has minted a REAL (billable) subscription. After that
    // point a failure must not just drop the local row: the customer would be
    // billed with no record on our side. See the catch below.
    let createdExternalId: string | undefined;
    try {
      const customerId = await provider.createCustomer(orgId, customerEmail, `cust_${idempotencyKey}`);
      const externalResult = await provider.createSubscription(customerId, planId, interval, `sub_${idempotencyKey}`, idempotencyKey);
      createdExternalId = externalResult.externalId;
      subscription.externalId = externalResult.externalId;
      subscription.externalCustomerId = externalResult.externalCustomerId;
      // Reconcile the local status to the provider's REAL state. The row was
      // reserved as `active` purely to take the per-org manageable-subscription
      // uniqueness slot BEFORE any provider call; that reservation must not be
      // mistaken for a settled subscription. A Stripe sub created with no card
      // lands `incomplete`, so blindly persisting `active` would hand the org
      // full paid caps ~23h before Stripe deletes the sub. mapStripeStatus
      // normalizes the provider's status string (stub/marketplace return
      // `active`).
      subscription.status = mapStripeStatus(externalResult.status);
      // A still-settling sub gets its signup credit on the later
      // `customer.subscription.updated`→active webhook; stash the referral code so
      // that path can honor it (Checkout carries it in Stripe metadata instead).
      if (referralCode && !isEntitledStatus(subscription.status)) {
        setMetadataKey(subscription, 'pendingReferralCode', referralCode);
      }
      await saveWithRetry(subscription);
    } catch (err) {
      if (createdExternalId) {
        // The provider sub exists (and bills) but the bind never persisted. The
        // save was already retried; compensate by cancelling the provider sub
        // BEFORE dropping the row, so we never leave a billing sub with no record.
        await compensateUnboundProviderSubscription(provider, createdExternalId, orgId, idempotencyKey, err);
      }
      // No external subscription (or it was just compensated): roll back the
      // reservation so the org isn't wedged behind a phantom subscription.
      await Subscription.deleteOne({ _id: subscription._id }).catch(() => { /* best-effort rollback */ });
      throw err;
    }

    // Grant the paid tier ONLY when the provider's status is entitlement-worthy
    // (active or trialing). For incomplete/past_due/etc. we keep the persisted
    // subscription row but leave the org on its unprovisioned/developer tier —
    // the later `customer.subscription.updated`→active webhook (plus the
    // lifecycle reconciler) grants entitlements once payment settles. Gating on PROVIDER
    // STATUS (not a blanket card-required check) keeps trials working.
    //
    // Sync via a freshly-minted service token rather than forwarding the user's
    // bearer: the quota service trusts billing as a peer service; forwarding the
    // user token would leak their full session credential to a compromised quota
    // service.
    const entitlementWorthy = isEntitledStatus(subscription.status);
    if (entitlementWorthy) {
      await syncEntitlements(orgId, plan.tier, billingServiceAuth(orgId), subscription._id.toString());
    }

    // Log billing event
    await createBillingEvent(orgId, 'subscription_created', {
      planId, interval, tier: plan.tier,
    }, subscription._id.toString(), req.user?.sub);

    // Mirror the new subscription to the CENTRAL audit trail (alongside the local
    // billing_events row above) — it's the financially-binding start of a paid
    // relationship. Fire-and-forget; details are an explicit plan/tier whitelist,
    // so no card/payment secret or AWS account id can reach the trail.
    recordAudit({
      action: 'billing.subscription.create',
      actorId: actorId({ userId }),
      orgId,
      targetId: subscription._id.toString(),
      details: { planId, interval, tier: plan.tier, status: subscription.status },
    });

    // Promotions + referrals: only credit an ENTITLEMENT-WORTHY signup (active/
    // trialing). An `incomplete`/`past_due` sub hasn't paid and may be deleted by
    // Stripe without a clawback path, so banking a credit / reserving campaign
    // budget for it is a leak (the settle webhook grants it later). Post-save +
    // fail-soft (atomic writes only, so no clobber of the just-saved subscription).
    if (entitlementWorthy) {
      await runSignupPromotions(subscription, plan, { source: 'subscription_create', referralCode, actorId: req.user?.sub });
    }

    logger.info('Subscription created', { orgId, planId, interval });

    return sendSuccess(res, 201, {
      subscription: buildSubscriptionResponse(subscription, plan.name, plan.tier),
    });
  }));

  // PUT /billing/subscriptions/:id  change plan or interval

  // `billing.addon.prune` rides along: a tier upgrade auto-drops any bundle the
  // destination tier now includes (applyTierIncludedAddonPrune → finalizePrunedAddons).
  router.put('/subscriptions/:id', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, audited('billing.subscription.update', 'billing.addon.prune'), withRoute(async ({ req, res, orgId, userId }) => {
    const subscriptionId = getParam(req.params, 'id');
    const validation = validateBody(req, SubscriptionUpdateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }
    const { planId, interval } = validation.value;

    if (!planId && !interval) {
      return sendError(res, 400, 'At least planId or interval is required', ErrorCode.VALIDATION_ERROR);
    }

    const subscription = await findManageableSubscription(subscriptionId, orgId);

    if (!subscription) {
      return sendError(res, 404, 'Active subscription not found', ErrorCode.NOT_FOUND);
    }

    const planChanged = Boolean(planId && planId !== subscription.planId);
    const intervalChanged = Boolean(interval && interval !== subscription.interval);

    // Bundles dropped because the destination tier now includes their feature.
    // Captured during the (pre-save) prune; their provider line-item removal +
    // audit run AFTER save (see finalizePrunedAddons below).
    let prunedAddons: PrunedAddon[] = [];

    // If changing plan, verify the new plan exists and gate the downgrade.
    let plan;
    if (planChanged && planId) {
      plan = await Plan.findOne({ _id: planId, isActive: true });
      if (!plan) {
        return sendError(res, 404, 'Plan not found', ErrorCode.NOT_FOUND);
      }
      // Downgrade gate (docs/billing-bundles.md): a lower tier (with the
      // account's existing add-ons) must not drop a count-quota cap below
      // current pooled usage. Structured overages drive the UI's "remove N".
      const overages = await checkEntitlementOvercap(orgId, plan.tier, subscription.addons ?? [], '');
      if (overages.length > 0) {
        return sendError(res, 409, 'This plan change would put the account over its limit — remove members, support contacts or resources first', ErrorCode.PLAN_OVER_CAP, { overages });
      }
    }

    // Effective post-change plan + interval. Push BOTH to the provider in a
    // single call whenever EITHER changes: the provider selects the price via
    // `{planId}_{interval}`, so an interval-only change actually re-cadences
    // billing and a combined change applies the new plan AT the new interval's
    // price (separate plan / interval calls would leave the provider on the
    // stale cadence).
    const effectivePlanId = planChanged && planId ? planId : subscription.planId;
    const effectiveInterval = intervalChanged && interval ? interval : subscription.interval;

    // A row not yet bound to a provider subscription (an in-app create's bind
    // window) has no provider price to move — skipped, as the admin override
    // does, rather than handing the provider an empty id (a 500).
    if ((planChanged || intervalChanged) && subscription.externalId) {
      try {
        await getPaymentProvider().updateSubscription(subscription.externalId, effectivePlanId, effectiveInterval);
      } catch (err) {
        // UNKNOWN outcome (timeout / connection loss / 5xx): the provider may
        // have applied the change. Nothing local has moved yet, and if it did
        // land its `customer.subscription.updated` webhook adopts the plan (the
        // handler re-reads the live sub and reverses the price map). A retry
        // targets the same price, so it is safe — say so instead of a bare 500.
        if (isProviderOutcomeUnknown(err)) {
          incCounter('billing_provider_outcome_unknown_total', { op: 'plan_change' });
          logger.error('Provider plan change outcome unknown — left to the provider webhook to settle', {
            orgId, subscriptionId, error: errorMessage(err),
          });
          return sendError(res, 503,
            'The payment provider did not confirm the plan change in time. It may still have been applied; '
            + 'it will be reconciled automatically from the provider, and retrying is safe.',
            ErrorCode.SERVICE_UNAVAILABLE, { outcome: 'unknown', reconcilePending: true });
        }
        throw err;
      }
    }

    // Deferred post-save side effects for a plan change (sync + plan_changed
    // event + prune finalize), built pre-save but INVOKED after save so a failed
    // save can't leave the quota service / event log / provider ahead.
    let runPlanSideEffects: (() => Promise<void>) | undefined;

    if (planChanged) {
      const oldPlanId = subscription.planId;
      subscription.planId = effectivePlanId;

      // Prune any PURE-FEATURE add-on the new tier now bundles in (e.g. an
      // `advanced_reporting` bundle absorbed by an Enterprise upgrade). Without
      // this the customer keeps paying for a bundle their tier includes AND the
      // tier-filtered catalog hides it, so they can't self-service-remove it.
      // This mutates subscription.addons in memory (persisted by the save below);
      // the provider line-item removal + audit run post-save via
      // applyPlanTierChange → finalizePrunedAddons. Hybrid bundles (e.g.
      // feature AND a quota) are kept. `plan` is always set when planChanged
      // (fetched above); guard for TS.
      if (plan) {
        prunedAddons = applyTierIncludedAddonPrune(subscription, plan.tier, {
          orgId, subscriptionId: subscription._id.toString(), source: 'plan_change',
        });
        runPlanSideEffects = applyPlanTierChange(subscription, plan, {
          oldPlanId,
          newPlanId: effectivePlanId,
          pruned: prunedAddons,
          actorId: req.user?.sub,
          source: 'plan_change',
        });
      }
    }

    let oldIntervalForEvent: string | undefined;
    if (intervalChanged) {
      oldIntervalForEvent = subscription.interval;
      subscription.interval = effectiveInterval;
      // The cadence changed, so the period restarts now (see restartPeriod).
      restartPeriod(subscription, effectiveInterval);
    }

    // OPTIMISTIC CONCURRENCY. Everything above was judged against the row as
    // read — the over-cap gate and the prune against its add-ons, the deferred
    // entitlement sync against `subscription.addons` — but a plan change that
    // prunes nothing saves only `planId`, which does not bump `__v`. So an add-on
    // committed in between (commitAddonChange guards on `__v` and bumps it)
    // survived the save while the plan-change sync pushed the STALE add-on set to
    // quota, and two concurrent plan changes both "won". `increment()` makes this
    // save guarded on, and a bump of, `__v`: the loser is refused instead. The
    // provider was already moved; its `customer.subscription.updated` webhook
    // adopts the plan, and a retry targets the same price, so it is safe.
    subscription.increment();
    try {
      await subscription.save();
    } catch (err) {
      if (isVersionConflict(err)) {
        return sendError(res, 409,
          'The subscription changed while the plan change was being applied — reload and try again',
          ErrorCode.CONFLICT);
      }
      throw err;
    }

    // Recorded post-save, like the plan_changed row, so a failed save can't leave
    // an interval_changed row for a change the document never kept.
    if (oldIntervalForEvent) {
      await createBillingEvent(orgId, 'interval_changed', {
        oldInterval: oldIntervalForEvent, newInterval: effectiveInterval,
      }, subscriptionId, req.user?.sub);
    }

    // Post-save side effects for a plan change: sync effective entitlements
    // (service token — never the caller's bearer; see create-subscription
    // rationale), write the plan_changed row, and remove any pruned bundles'
    // provider line items + audit trail. Runs AFTER save so a failed save can't
    // drift the quota service / event log / provider ahead of the document.
    if (runPlanSideEffects) await runPlanSideEffects();

    // An interval change must ALSO re-cadence add-on line items: the provider's
    // updateSubscription only swaps the BASE item, so without this every bundle
    // line item stays on the OLD interval's price (silent mis-billing). Rebuild
    // them at the new cadence from the current (post-prune) add-on set. Skipped
    // when there are no add-ons (nothing to re-price).
    if (intervalChanged && subscription.addons?.length) {
      await syncProviderAddons(
        subscription.externalId, subscription.addons, effectiveInterval, orgId,
        subscription._id.toString(), 'interval_change',
      );
    }

    // Credit an open expansion offer, when the account moved TIER (Phase 6).
    // Only on a plan change: an interval switch is not what any offer asked for,
    // and crediting it would let the feature claim a conversion it never
    // argued for. Best effort — a measurement row must never fail a completed
    // plan change.
    if (planChanged && plan) {
      void attributeConversion(orgId, { kind: 'tier', sku: plan.tier });
    }

    // Promotions: auto-grant plan-change-triggered campaigns (e.g. upgrade credit).
    // Only on an actual plan change; post-side-effects + fail-soft.
    if (planChanged && plan) {
      try {
        await evaluatePromotions(orgId, subscription, 'plan_change', {
          tier: plan.tier,
          interval: subscription.interval,
          planPriceCents: plan.prices[subscription.interval],
          actorId: req.user?.sub,
        });
      } catch (promoErr) {
        logger.error('Promotion evaluation failed (plan_change)', {
          orgId, error: errorMessage(promoErr),
        });
      }
    }

    // Mirror the plan/cadence change to the CENTRAL audit trail (the local
    // plan_changed / interval_changed rows are written above). Customer-driven
    // counterpart to the sysadmin `billing.tier.override`. Fire-and-forget;
    // details are an explicit plan/interval whitelist — no payment secrets.
    recordAudit({
      action: 'billing.subscription.update',
      actorId: actorId({ userId }),
      orgId,
      targetId: subscriptionId,
      details: {
        planId: subscription.planId,
        interval: subscription.interval,
        ...(plan ? { tier: plan.tier } : {}),
        planChanged,
        intervalChanged,
      },
    });

    logger.info('Subscription updated', { orgId, subscriptionId, planId, interval });

    return sendSuccess(res, 200, {
      subscription: buildSubscriptionResponse(subscription, plan?.name, plan?.tier),
    });
  }));

  // POST /billing/subscriptions/:id/cancel  cancel at period end

  router.post('/subscriptions/:id/cancel', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, requireStepUp as RequestHandler, audited('billing.subscription.cancel'), withRoute(async ({ req, res, orgId, userId }) => {
    const subscriptionId = getParam(req.params, 'id');

    const subscription = await findManageableSubscription(subscriptionId, orgId);

    if (!subscription) {
      return sendError(res, 404, 'Active subscription not found', ErrorCode.NOT_FOUND);
    }

    // Local flip, then the provider, rolled back on provider failure: left
    // persisted, cancelAtPeriodEnd=true would tell the customer "canceled" while
    // Stripe/etc. keeps billing them.
    //
    // EXCEPT on an UNKNOWN outcome (timeout / connection loss / provider 5xx):
    // the provider may well have applied the cancel, so reverting would tell the
    // customer "still renewing" while the provider ends it. Keep the intent, mark
    // the row, and let the lifecycle reconcile adopt the provider's real state.
    //
    // The flip is ONE conditional write guarded on the row not already being
    // scheduled to cancel — a read-then-save let two concurrent cancels (a
    // double-click, a retried request) both pass, both run the clawback and both
    // write a `subscription_canceled` row, and let a cancel racing a reactivate
    // persist whichever saved last regardless of what the provider applied.
    if (!(await setCancelAtPeriodEnd(subscription, true))) {
      return sendError(res, 409, 'This subscription is already scheduled to cancel', ErrorCode.CONFLICT);
    }
    try {
      await getPaymentProvider().cancelSubscription(subscription.externalId || '');
    } catch (err) {
      if (isProviderOutcomeUnknown(err)) {
        await markProviderReconcilePending(subscription, 'cancel', true, err, req.user?.sub);
        return sendError(res, 503,
          'The payment provider did not confirm the cancellation in time. It may still have been applied; '
          + 'it will be reconciled automatically on the next billing reconcile pass, and retrying is safe.',
          ErrorCode.SERVICE_UNAVAILABLE, { outcome: 'unknown', reconcilePending: true });
      }
      await setCancelAtPeriodEnd(subscription, false);
      logger.error('Provider cancel failed; reverted local cancelAtPeriodEnd', {
        orgId, subscriptionId, error: errorMessage(err),
      });
      throw err;
    }

    // A confirmed write supersedes any earlier unknown-outcome marker.
    await clearProviderReconcilePending(subscription);

    await createBillingEvent(orgId, 'subscription_canceled', {
      planId: subscription.planId,
      cancelAtPeriodEnd: true,
      periodEnd: subscription.currentPeriodEnd.toISOString(),
    }, subscriptionId, req.user?.sub);

    // Mirror this financially-sensitive mutation to the CENTRAL audit trail
    // (in addition to the local billing_events row above). Fire-and-forget; the
    // details are an explicit whitelist of plan/subscription ids — the raw
    // subscription doc (externalCustomerId / provider tokens) is never spread in,
    // so no card/payment secret or AWS account id can reach the trail.
    recordAudit({
      action: 'billing.subscription.cancel',
      actorId: actorId({ userId }),
      orgId,
      targetId: subscriptionId,
      details: { planId: subscription.planId, orgId },
    });

    // Promotions: claw back any grants made inside the clawback window — defuses
    // signup-grab-churn. Post-event + fail-soft; never blocks the cancellation.
    try {
      await clawbackRecentPromotions(subscription, req.user?.sub);
    } catch (promoErr) {
      logger.error('Promotion clawback failed on cancel', {
        orgId, error: errorMessage(promoErr),
      });
    }

    logger.info('Subscription marked for cancellation', { orgId, subscriptionId });

    return sendSuccess(res, 200, {
      message: 'Subscription will be canceled at the end of the current billing period.',
      subscription: {
        id: subscription._id.toString(),
        status: subscription.status,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
      },
    });
  }));

  // POST /billing/subscriptions/:id/reactivate  undo cancellation

  router.post('/subscriptions/:id/reactivate', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, audited('billing.subscription.reactivate'), withRoute(async ({ req, res, orgId, userId }) => {
    const subscriptionId = getParam(req.params, 'id');

    const subscription = await findManageableSubscription(subscriptionId, orgId, { cancelAtPeriodEnd: true });

    if (!subscription) {
      return sendError( res, 404,
        'No canceled subscription found to reactivate',
        ErrorCode.NOT_FOUND,
      );
    }

    // Mirror cancel: keep local + provider state in sync by reverting the
    // local flip if the upstream reactivate fails (otherwise the user thinks
    // they're active but the provider will still terminate at period end).
    // An UNKNOWN provider outcome is not reverted (see cancel above).
    // Claimed with the same guarded write as cancel, so a concurrent cancel or a
    // second reactivate cannot both act on one read.
    if (!(await setCancelAtPeriodEnd(subscription, false))) {
      return sendError(res, 409, 'This subscription is no longer scheduled to cancel', ErrorCode.CONFLICT);
    }
    try {
      await getPaymentProvider().reactivateSubscription(subscription.externalId || '');
    } catch (err) {
      if (isProviderOutcomeUnknown(err)) {
        await markProviderReconcilePending(subscription, 'reactivate', false, err, req.user?.sub);
        return sendError(res, 503,
          'The payment provider did not confirm the reactivation in time. It may still have been applied; '
          + 'it will be reconciled automatically on the next billing reconcile pass.',
          ErrorCode.SERVICE_UNAVAILABLE, { outcome: 'unknown', reconcilePending: true });
      }
      await setCancelAtPeriodEnd(subscription, true);
      logger.error('Provider reactivate failed; reverted local cancelAtPeriodEnd', {
        orgId, subscriptionId, error: errorMessage(err),
      });
      throw err;
    }

    await clearProviderReconcilePending(subscription);

    await createBillingEvent(orgId, 'subscription_reactivated', {
      planId: subscription.planId,
    }, subscriptionId, req.user?.sub);

    // Mirror the undo-cancel to the CENTRAL audit trail — the inverse of
    // `billing.subscription.cancel`, so the trail shows both sides of a churn
    // decision. Fire-and-forget; plan id only, no payment secrets.
    recordAudit({
      action: 'billing.subscription.reactivate',
      actorId: actorId({ userId }),
      orgId,
      targetId: subscriptionId,
      details: { planId: subscription.planId, orgId },
    });

    logger.info('Subscription reactivated', { orgId, subscriptionId });

    return sendSuccess(res, 200, {
      message: 'Subscription has been reactivated.',
      subscription: {
        id: subscription._id.toString(),
        status: subscription.status,
        cancelAtPeriodEnd: false,
        currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
      },
    });
  }));

  return router;
}
