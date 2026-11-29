// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  audited,
  requireAuth,
  requirePermission,
  requireSystemOrgPermission,
  requireStepUp,
  sendSuccess,
  sendError,
  sendBadRequest,
  ErrorCode,
  createLogger,
  getParam,
  parseQueryString,
  validateBody,
  actorId,
  parsePage,
  recordAudit,
  SYSTEM_ORG_ID,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { isValidObjectId } from 'mongoose';
import { applyPlanTierChange, applyTierIncludedAddonPrune, syncProviderAddons } from '../helpers/addon-prune.js';
import { billingServiceAuth, createBillingEvent, isVersionConflict, recordReactivatePlanMissing, restartPeriod } from '../helpers/billing-helpers.js';
import { syncEntitlements } from '../helpers/entitlement-sync.js';
import { purgeOrgBilling } from '../helpers/org-purge.js';
import { buildSubscriptionResponse } from '../helpers/subscription-response.js';
import { MANAGEABLE_SUBSCRIPTION_STATUSES } from '../helpers/subscription-status.js';
import { supportFloorAgreementView } from '../helpers/support-floor-agreement.js';
import { BillingEvent } from '../models/billing-event.js';
import { Plan } from '../models/plan.js';
import { Subscription } from '../models/subscription.js';
import { getPaymentProvider } from '../providers/provider-factory.js';
import { AdminSubscriptionUpdateSchema } from '../validation/schemas.js';

const logger = createLogger('billing-admin-subscriptions');

const AUTH_OPTS = { allowOrgHeaderOverride: true } as const;

/**
 * Ceiling on a negotiated MONTHLY support floor: $10M. A fat-finger guard, not
 * a business rule — far above any real agreement, and low enough that the
 * figure times the annual interval's months stays a safe integer of cents.
 */
const MAX_NEGOTIATED_FLOOR_CENTS = 1_000_000_000;
/** Ceiling on the seat count a floor is agreed at — the same kind of guard. */
const MAX_NEGOTIATED_FLOOR_SEATS = 10_000_000;

/**
 * The un-subscribed BASELINE tier an account falls back to when its
 * subscription enters a terminal / non-entitled status — mirrors the normal
 * cancel/grace-expiry/webhook-delete downgrade paths, which all sync to
 * `developer` with add-ons cleared (see subscription-lifecycle + stripe-webhook).
 */
const BASELINE_TIER = 'developer' as const;

/** Whether a subscription status is entitlement-worthy (paid tier enforced). */
function isEntitledStatus(status: string): boolean {
  return (MANAGEABLE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/** Project a BillingEvent lean doc → API response. Shared by the admin
 *  `/admin/events` list and the caller-scoped `/events` list so the two can't
 *  drift (mirrors `toDiscountResponse` / `toPromotionResponse`). */
function toBillingEventResponse(event: {
  _id: { toString(): string };
  orgId: string;
  subscriptionId?: string | null;
  type: string;
  actorId?: string | null;
  details: unknown;
  createdAt: Date;
}) {
  return {
    id: event._id.toString(),
    orgId: event.orgId,
    subscriptionId: event.subscriptionId,
    type: event.type,
    // Who initiated it (undefined for system/webhook/cron rows).
    actorId: event.actorId,
    details: event.details,
    createdAt: event.createdAt.toISOString(),
  };
}

/**
 * Create the admin-only billing router (system admin required).
 *
 * Registers:
 * - GET /admin/subscriptions      -- list all subscriptions (paginated), each with its support-floor agreement
 * - PUT /admin/subscriptions/:id/support-floor -- negotiated support floor (set / clear)
 * - PUT /admin/subscriptions/:id  -- admin override on a subscription
 * - GET /subscriptions/by-org/:orgId/billable -- org-move guard (sysadmin / service token)
 * - DELETE /subscriptions/by-org/:orgId -- the admin "Purge" (sysadmin, step-up)
 * - GET /admin/events             -- list billing events (paginated)
 * - GET /events                   -- the caller's own org's billing events (paginated)
 * @returns Express Router
 */
export function createAdminSubscriptionRoutes(): Router {
  const router: Router = Router();

  // GET /billing/admin/subscriptions — list all subscriptions

  router.get(
    '/admin/subscriptions',
    requireAuth(AUTH_OPTS) as RequestHandler,
    ...requireSystemOrgPermission('subscriptions:read'),
    withRoute(async ({ req, res, ctx }) => {
      const { limit, offset } = parsePage(req.query as Record<string, unknown>, { def: 50, max: 200 });
      const status = parseQueryString(req.query.status);

      const filter: Record<string, unknown> = {};
      if (status) filter.status = status;

      const [subscriptions, total] = await Promise.all([
        Subscription.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
        Subscription.countDocuments(filter),
      ]);

      // One read for every plan on the page: the console shows and sorts by the
      // plan's NAME and tier, which the subscription row doesn't carry. An
      // unknown plan id falls back to the id itself, like the customer read.
      const planIds = [...new Set(subscriptions.map((sub) => sub.planId))];
      const plans = planIds.length ? await Plan.find({ _id: { $in: planIds } }, 'name tier').lean() : [];
      const byId = new Map(plans.map((p) => [String(p._id), p]));
      const result = subscriptions.map((sub) => {
        const p = byId.get(sub.planId);
        // Admin-only: the negotiated support floor on file, so the console can
        // show and prefill it (never on the customer's own read).
        return { ...buildSubscriptionResponse(sub, p?.name ?? sub.planId, p?.tier), supportFloorOverride: supportFloorAgreementView(sub) };
      });

      ctx.log('COMPLETED', 'Listed all subscriptions', { total, limit, offset });
      return sendSuccess(res, 200, { subscriptions: result, total, limit, offset });
    }, { requireOrgId: false }),
  );

  /**
   * PUT /billing/admin/subscriptions/:id/support-floor — a NEGOTIATED support
   * floor, replacing the computed ramp. `{ seats, floorCents, note? }`, or
   * `{ floorCents: null }` to drop back to the ramp.
   *
   * SYSTEM-ORG ONLY, and that is the point rather than a default: a negotiated
   * price is a vendor decision, and a control a customer's own admin could
   * reach would make the floor advisory. Step-up for the same reason the
   * sibling route has it — this sets what an account pays, cross-tenant.
   *
   * `seats` is REQUIRED alongside the price, and is the count the price was
   * agreed AT rather than a cap. A "2,500 seats at $8k" agreement that keeps
   * applying when the org grows to 10,000 reintroduces the under-billing the
   * floor exists to prevent, through its own exception. Recording the count is
   * what lets a grown account be reported stale instead of silently holding.
   */
  router.put(
    '/admin/subscriptions/:id/support-floor',
    requireAuth(AUTH_OPTS) as RequestHandler,
    ...requireSystemOrgPermission('subscriptions:manage'),
    requireStepUp as RequestHandler,
    audited('billing.support-floor.override'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const subscriptionId = getParam(req.params, 'id');
      if (!subscriptionId) return sendBadRequest(res, 'Subscription id is required', ErrorCode.MISSING_REQUIRED_FIELD);
      const body = (req.body ?? {}) as { seats?: unknown; floorCents?: unknown; note?: unknown };

      const subscription = isValidObjectId(subscriptionId) ? await Subscription.findById(subscriptionId) : null;
      if (!subscription) return sendError(res, 404, 'Subscription not found', ErrorCode.NOT_FOUND);

      // `floorCents: null` CLEARS the agreement and returns the account to the
      // ramp. Explicit null rather than a DELETE verb so the whole lifecycle of
      // one commercial fact lives on one route.
      if (body.floorCents === null) {
        const had = subscription.supportFloorOverride;
        subscription.supportFloorOverride = undefined;
        await subscription.save();
        recordAudit({
          action: 'billing.support-floor.override',
          actorId: actorId({ userId }),
          orgId: SYSTEM_ORG_ID,
          affectedOrgId: subscription.orgId,
          targetType: 'subscription',
          targetId: subscriptionId,
          details: { cleared: true, previousFloorCents: had?.floorCents ?? null },
        });
        ctx.log('COMPLETED', 'Support floor override cleared', { subscriptionId });
        return sendSuccess(res, 200, { supportFloorOverride: null });
      }

      // SAFE integers under a ceiling, not merely `Number.isInteger` (which is
      // true of 1e300): the stored figure is multiplied by the interval's months
      // and a volume factor before it is billed, and that arithmetic is only
      // exact in cents while every intermediate stays a safe integer.
      if (typeof body.floorCents !== 'number' || !Number.isSafeInteger(body.floorCents)
        || body.floorCents < 0 || body.floorCents > MAX_NEGOTIATED_FLOOR_CENTS) {
        return sendBadRequest(res, `floorCents must be an integer in 0..${MAX_NEGOTIATED_FLOOR_CENTS}, or null to clear`, ErrorCode.VALIDATION_ERROR);
      }
      if (typeof body.seats !== 'number' || !Number.isSafeInteger(body.seats) || body.seats < 0 || body.seats > MAX_NEGOTIATED_FLOOR_SEATS) {
        // Refused rather than defaulted to the account's current seats: a
        // negotiated price with an inferred seat count cannot be told apart
        // later from one that was actually agreed at that size, which is the
        // whole value of storing it.
        return sendBadRequest(res, 'seats is required — the seat count this price was agreed at', ErrorCode.VALIDATION_ERROR);
      }
      if (body.note !== undefined && typeof body.note !== 'string') {
        return sendBadRequest(res, 'note must be a string', ErrorCode.VALIDATION_ERROR);
      }

      const override = {
        seats: body.seats,
        floorCents: body.floorCents,
        agreedAt: new Date(),
        agreedBy: userId,
        ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note.trim().slice(0, 500) } : {}),
      };
      subscription.supportFloorOverride = override;
      await subscription.save();

      recordAudit({
        action: 'billing.support-floor.override',
        actorId: actorId({ userId }),
        orgId: SYSTEM_ORG_ID,
        affectedOrgId: subscription.orgId,
        targetType: 'subscription',
        targetId: subscriptionId,
        // The agreed PRICE and the agreed SIZE together — a later dispute about
        // what was signed for turns on exactly that pair, and the price alone
        // cannot answer "at what scale".
        details: { seats: override.seats, floorCents: override.floorCents },
      });
      // The agreed price stays in the audit record above, not in the service log:
      // a negotiated price is a commercial term, and logs are read far more widely.
      ctx.log('COMPLETED', 'Support floor override set', { subscriptionId });
      return sendSuccess(res, 200, { supportFloorOverride: override });
    }),
  );

  // PUT /billing/admin/subscriptions/:id — admin override subscription
  router.put(
    '/admin/subscriptions/:id',
    requireAuth(AUTH_OPTS) as RequestHandler,
    ...requireSystemOrgPermission('subscriptions:manage'),
    // Sysadmin override can force-cancel/downgrade any org's subscription — a
    // high-impact cross-tenant mutation. Step-up re-verifies the human; a
    // service principal (none call this today) would be exempt.
    requireStepUp as RequestHandler,
    // `billing.addon.prune` rides along: a tier change auto-drops any bundle the
    // destination tier now includes (applyTierIncludedAddonPrune).
    audited('billing.tier.override', 'billing.addon.prune'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const subscriptionId = getParam(req.params, 'id');
      const validation = validateBody(req, AdminSubscriptionUpdateSchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      }
      const { planId, status, interval, cancelAtPeriodEnd } = validation.value;

      // A malformed id names no subscription: 404, not the 500 Mongo's ObjectId
      // cast error surfaced as.
      const subscription = subscriptionId && isValidObjectId(subscriptionId) ? await Subscription.findById(subscriptionId) : null;
      if (!subscription) {
        return sendError(res, 404, 'Subscription not found', ErrorCode.NOT_FOUND);
      }

      const orgId = subscription.orgId;
      // Attribute every override row to the acting sysadmin — this is the
      // highest-value attribution surface (a privileged cross-org write).
      // Named distinctly from the shared `actorId()` helper (imported above) so
      // it doesn't shadow it: this one stays OPTIONAL, because a `billing_events`
      // row with no actor is a legitimate system/webhook row.
      const overrideActorId = req.user?.sub;
      // Capture the pre-change status so the status block can detect a crossing
      // of the entitled/non-entitled boundary (nothing below mutates status
      // before that block).
      const prevStatus = subscription.status;

      // Mutate the in-memory doc and validate up front, but DEFER every side
      // effect (quota sync + billing_events) until AFTER the subscription is
      // persisted. Firing them before save() risks billing<->quota drift if
      // save() throws: the quota service / event log would record a change the
      // subscription document never kept.
      const deferred: Array<() => Promise<void>> = [];

      // Validate the target plan FIRST (a 404 must not reach the provider).
      const plan = planId ? await Plan.findOne({ _id: planId, isActive: true }) : null;
      if (planId && !plan) {
        return sendError(res, 404, 'Plan not found', ErrorCode.NOT_FOUND);
      }
      const intervalChanged = !!(interval && interval !== subscription.interval);
      // An override that ALSO moves the sub into a terminal status ends on the
      // baseline tier, synced by the status block below. Every sync after the one
      // save carries the same occurredAt (the row's updatedAt), and consumers drop
      // a not-newer push — so a plan-block sync of the new tier would win and the
      // downgrade would be discarded. Let the status block's sync be the only one.
      const statusEntersTerminal = !!(status && status !== prevStatus
        && isEntitledStatus(prevStatus) && !isEntitledStatus(status));

      // Push the effective `{planId}_{interval}` price to the payment provider
      // BEFORE mutating / saving the doc — mirroring the user-facing
      // PUT /subscriptions/:id (provider-first) — whenever the plan OR the billing
      // interval changes. Without this the provider keeps invoicing the OLD price
      // (or the old cadence, for an interval-only override) while the local record
      // and entitlements move on: a silent finance drift. Unlike the
      // status→terminal branch — which INTENTIONALLY leaves the provider untouched
      // (see providerUntouched note) — a price change must keep billing and
      // entitlements consistent. Provider-first also gives the user path's failure
      // contract: if updateSubscription throws, the route aborts before
      // save()/sync, so the two stores never diverge. Marketplace-metered subs
      // no-op at the provider, and a not-yet-externally-bound row (no externalId)
      // has no provider price to push, so it's skipped cleanly.
      if ((planId || intervalChanged) && subscription.externalId) {
        await getPaymentProvider().updateSubscription(
          subscription.externalId,
          planId ?? subscription.planId,
          intervalChanged ? interval : subscription.interval,
        );
      }

      if (planId && plan) {
        const oldPlanId = subscription.planId;
        subscription.planId = planId;
        const newTier = plan.tier;

        // Prune any PURE-FEATURE add-on the new tier now bundles in so the org
        // isn't double-billed for a feature its tier includes (and can't
        // self-service-remove — the tier-filtered catalog hides it). Mutates the
        // doc's addons in memory (persisted by save() below) BEFORE the deferred
        // side effects; hybrid bundles (feature AND quota) are kept.
        const pruned = applyTierIncludedAddonPrune(subscription, newTier, {
          orgId, subscriptionId: subscription._id.toString(), source: 'admin_plan_change',
        });

        // Shared post-save runner: service-token entitlement sync (never the
        // admin's bearer), the plan_changed row, and the pruned bundles' provider
        // line-item removal + addon_pruned trail. `subscription.addons` already
        // reflects the prune, so the reduced set is what syncs.
        const runPlanSideEffects = applyPlanTierChange(subscription, plan, {
          oldPlanId,
          newPlanId: planId,
          pruned,
          actorId: overrideActorId,
          source: 'admin_plan_change',
          // A sysadmin deliberately granting a tier is the one caller allowed to
          // lift a lapsed sub back to paid entitlements without a payment; every
          // other path (self-service PUT, Stripe webhook, marketplace) must not.
          allowLapsedRestore: true,
          skipEntitlementSync: statusEntersTerminal,
        });

        deferred.push(async () => {
          await runPlanSideEffects();
          // Mirror this privileged CROSS-TENANT tier override to the CENTRAL audit
          // trail (alongside the local plan_changed row applyPlanTierChange wrote).
          // Fire-and-forget: the sysadmin acts on ANOTHER org, so actorId = the
          // sysadmin and affectedOrgId = the target org. Details are an explicit
          // tier/plan-id whitelist — no card/payment secret or AWS account id can leak.
          recordAudit({
            action: 'billing.tier.override',
            actorId: actorId({ userId }),
            orgId: SYSTEM_ORG_ID,
            affectedOrgId: orgId,
            targetId: subscriptionId,
            details: { toTier: newTier, fromPlanId: oldPlanId, toPlanId: planId },
          });
        });
      }

      if (status && status !== subscription.status) {
        subscription.status = status;

        // An admin status flip can change ENTITLEMENT ENFORCEMENT: the entitled
        // set (MANAGEABLE_SUBSCRIPTION_STATUSES: active/trialing/past_due-grace)
        // enforces the paid tier; terminal states (canceled/incomplete) do not.
        // Sync entitlements ONLY when the status crosses that boundary, REUSING
        // the same tier math as the normal cancel/reactivate paths — otherwise
        // the quota/platform stores keep enforcing the stale tier and the drift
        // reconciler silently re-syncs it back up, masking the admin's intent.
        const wasEntitled = isEntitledStatus(prevStatus);
        const nowEntitled = isEntitledStatus(status);

        // Crossing DOWN into a terminal status downgrades local + quota/platform
        // entitlements to baseline but INTENTIONALLY does NOT call
        // provider.cancelSubscription (unlike the provider-first POST /cancel) —
        // this is a manual admin override, so the provider subscription is left
        // untouched; use the normal cancel flow to also stop provider billing. The
        // `providerUntouched: true` note below makes that visible to finance.
        const enteringTerminal = wasEntitled && !nowEntitled;

        deferred.push(async () => {
          await createBillingEvent(
            orgId,
            'subscription_updated',
            // Tag the terminal-downgrade row so finance can see the provider sub was
            // deliberately left billing (admin override, not a provider cancel).
            { status, ...(enteringTerminal && { providerUntouched: true }) },
            subscriptionId,
            overrideActorId,
          );

          if (enteringTerminal) {
            // Into a terminal/non-entitled status: fall back to the un-subscribed
            // baseline tier with add-ons CLEARED — identical to the normal cancel
            // / grace-expiry / webhook-delete downgrade. Runs after any plan-block
            // sync above, so a contradictory plan+cancel override still lands on
            // the baseline. NOTE: provider billing is NOT stopped here (see the
            // trust-boundary comment above) — this only downgrades entitlements.
            logger.info('Admin status change downgraded entitlements to baseline tier', {
              subscriptionId, fromStatus: prevStatus, toStatus: status, tier: BASELINE_TIER,
            });
            await syncEntitlements(orgId, BASELINE_TIER, billingServiceAuth(orgId), subscriptionId, []);
          } else if (!wasEntitled && nowEntitled && !planId) {
            // Reactivation into an entitled status WITHOUT a concurrent plan change
            // — re-sync the subscription's CURRENT plan tier + purchased add-ons
            // (mirrors the webhook payment-recovery / reactivate re-upgrade). When
            // planId IS present, the plan block above already synced the new tier +
            // add-ons, so we don't double-sync here.
            const currentPlan = await Plan.findById(subscription.planId);
            if (currentPlan) {
              logger.info('Admin status change re-synced entitlements for current plan tier', {
                subscriptionId, fromStatus: prevStatus, toStatus: status, tier: currentPlan.tier,
              });
              await syncEntitlements(orgId, currentPlan.tier, billingServiceAuth(orgId), subscriptionId, subscription.addons ?? []);
            } else {
              // Plan row is missing/deleted: the org just crossed INTO an entitled
              // status but we can't resolve a tier to grant — without this branch it
              // would silently get no sync/event/log. Surface the gap (WARN + audit
              // row + metric) so support can repair the dangling planId; entitlements
              // stay at their current (un-upgraded) enforced state until then.
              logger.warn('Admin reactivation could not sync — subscription plan not found', {
                subscriptionId, planId: subscription.planId, fromStatus: prevStatus, toStatus: status,
              });
              await recordReactivatePlanMissing(orgId, subscriptionId, 'admin', {
                status, planId: subscription.planId,
              }, overrideActorId);
            }
          }
        });
      }

      if (intervalChanged) {
        const oldInterval = subscription.interval;
        subscription.interval = interval;
        // Same as the self-service PUT: a cadence change restarts the period.
        // Left on the old dates, an annual -> monthly override kept a period
        // ending up to a year out, and monthly -> annual one ending within a month.
        restartPeriod(subscription, interval);
        deferred.push(async () => {
          await createBillingEvent(orgId, 'interval_changed', { oldInterval, newInterval: interval }, subscriptionId, overrideActorId);
        });
      }

      if (cancelAtPeriodEnd !== undefined) subscription.cancelAtPeriodEnd = cancelAtPeriodEnd;

      // Persist first — only run side effects once the document is durably saved.
      // Guarded on `__v` like the self-service PUT, so a concurrent add-on commit
      // or plan change is refused here rather than overwritten by a stale read.
      subscription.increment();
      try {
        await subscription.save();
      } catch (err) {
        if (isVersionConflict(err)) {
          return sendError(res, 409, 'The subscription changed while the override was being applied — reload and try again', ErrorCode.CONFLICT);
        }
        throw err;
      }

      for (const run of deferred) {
        await run();
      }

      // Re-cadence add-on line items on an interval change — updateSubscription
      // swaps only the base item, so bundles would otherwise stay on the old
      // cadence's price (matches the user PUT path).
      if (intervalChanged && subscription.addons?.length) {
        await syncProviderAddons(
          subscription.externalId, subscription.addons, subscription.interval, orgId,
          subscriptionId, 'interval_change',
        );
      }

      ctx.log('COMPLETED', 'Admin updated subscription', { subscriptionId, planId, status });

      const current = plan ?? await Plan.findById(subscription.planId);
      return sendSuccess(res, 200, {
        subscription: buildSubscriptionResponse(subscription, current?.name ?? subscription.planId, current?.tier),
      });
    }, { requireOrgId: false }),
  );

  // GET /billing/subscriptions/by-org/:orgId/billable — org-move guard.
  // Sysadmin / service-token only. Answers whether the org still holds a
  // billable (manageable) subscription, so the platform refuses to nest a paying
  // root under another account — pooled billing would otherwise leave that
  // subscription charging for an org that no longer owns its plan. Read-only.
  router.get(
    '/subscriptions/by-org/:orgId/billable',
    requireAuth(AUTH_OPTS) as RequestHandler,
    ...requireSystemOrgPermission('subscriptions:read'),
    withRoute(async ({ req, res }) => {
      const targetOrgId = getParam(req.params, 'orgId');
      if (!targetOrgId) return sendError(res, 400, 'orgId is required', ErrorCode.MISSING_REQUIRED_FIELD);
      const billable = await Subscription.exists({
        orgId: targetOrgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] },
      });
      return sendSuccess(res, 200, { billable: !!billable });
    }, { requireOrgId: false }),
  );

  // DELETE /billing/subscriptions/by-org/:orgId — the billing admin page's
  // "Purge": cancels and removes every subscription + event for the org
  // (`purgeOrgBilling`, the same teardown as the org-purge cascade leg, which
  // is `BILLING_INTERNAL.purgeOrg` — not this route). Idempotent: an org with
  // nothing left answers 200 with `deleted: 0`. `retained` counts subscriptions
  // kept because their provider cancel failed; clicking Purge again retries
  // them. The most destructive action billing has, so the user must step up
  // here on the server, not only in the page's modal.
  router.delete(
    '/subscriptions/by-org/:orgId',
    requireAuth(AUTH_OPTS) as RequestHandler,
    ...requireSystemOrgPermission('subscriptions:manage'),
    requireStepUp as RequestHandler,
    audited('billing.subscription.delete'),
    withRoute(async ({ req, res, userId }) => {
      const targetOrgId = getParam(req.params, 'orgId');
      if (!targetOrgId) return sendError(res, 400, 'orgId is required', ErrorCode.MISSING_REQUIRED_FIELD);
      const result = await purgeOrgBilling(targetOrgId, userId);
      return sendSuccess(res, 200, { deleted: result.subscriptions, events: result.billingEvents, retained: result.retained });
    }, { requireOrgId: false }),
  );

  // GET /billing/admin/events — list billing events

  router.get(
    '/admin/events',
    requireAuth(AUTH_OPTS) as RequestHandler,
    ...requireSystemOrgPermission('subscriptions:read'),
    withRoute(async ({ req, res, ctx }) => {
      const { limit, offset } = parsePage(req.query as Record<string, unknown>, { def: 50, max: 200 });
      const orgId = parseQueryString(req.query.orgId);

      const filter: Record<string, unknown> = {};
      if (orgId) filter.orgId = orgId;

      const [events, total] = await Promise.all([
        BillingEvent.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
        BillingEvent.countDocuments(filter),
      ]);

      const result = events.map(toBillingEventResponse);

      ctx.log('COMPLETED', 'Listed billing events', { total, limit, offset });
      return sendSuccess(res, 200, { events: result, total, limit, offset });
    }, { requireOrgId: false }),
  );

  // GET /billing/events — the CALLER's own billing events (credit/discount/combo/
  // subscription activity), so a customer can see its usage-credit movement rather
  // than it being sysadmin-only. Scoped to the caller's org (never a `?orgId=`).
  router.get(
    '/events',
    requireAuth(AUTH_OPTS) as RequestHandler,
    requirePermission('billing:read') as RequestHandler,
    withRoute(async ({ req, res, orgId }) => {
      const { limit, offset } = parsePage(req.query as Record<string, unknown>, { def: 50, max: 200 });
      const [events, total] = await Promise.all([
        BillingEvent.find({ orgId }).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
        BillingEvent.countDocuments({ orgId }),
      ]);
      const result = events.map(toBillingEventResponse);
      return sendSuccess(res, 200, { events: result, total, limit, offset });
    }),
  );

  return router;
}
