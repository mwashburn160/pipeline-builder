// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  audited,
  requireAuth,
  requireOrgAdminAssurance,
  requirePermission,
  requireSystemOrgPermission,
  sendPaginatedNested,
  sendSuccess,
  sendError,
  sendBadRequest,
  ErrorCode,
  createLogger,
  getParam,
  validateBody,
  parseQueryString,
  actorId,
  parsePage,
  recordAudit,
} from '@pipeline-builder/api-core';
import { rateLimitByOrg, withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { BILLING_CURRENCY } from '../config/currency.js';
import { tunables } from '../config/tunables.js';
import { createBillingEvent, getBundleCatalog } from '../helpers/billing-helpers.js';
import { normalizeCampaignId } from '../helpers/campaign.js';
import { parseAuthoringForm, encodeDiscountCode } from '../helpers/discount-code.js';
import {
  discountsEnabled,
  withinCeiling,
  generateDiscountId,
  resolveRedeemable,
  applyDiscountToOrg,
  previewDiscountForOrg,
  loadManageableSubscription,
  subscriptionIdMatches,
} from '../helpers/discount-helpers.js';
import { refuseTeamBilling } from '../helpers/root-org-guard.js';
import { Campaign } from '../models/campaign.js';
import { Discount } from '../models/discount.js';
import type { DiscountDocument } from '../models/discount.js';
import { Subscription } from '../models/subscription.js';
import { DiscountMintSchema, DiscountUpdateSchema, DiscountApplySchema, DiscountRedeemSchema } from '../validation/schemas.js';

const logger = createLogger('billing-discounts');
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

/** Public shape of a discount record (nothing sensitive — tokens are separate). */
function toDiscountResponse(d: DiscountDocument): Record<string, unknown> {
  return {
    id: d._id,
    value: d.value,
    unit: d.unit,
    /** The currency of a dollar `value` (lower-case ISO 4217). */
    currency: BILLING_CURRENCY,
    kind: d.kind,
    campaign: d.campaign,
    alias: d.alias,
    targetOrgId: d.targetOrgId,
    maxRedemptions: d.maxRedemptions,
    timesRedeemed: d.timesRedeemed,
    redeemBy: d.redeemBy?.toISOString(),
    appliesToTiers: d.appliesToTiers,
    appliesToBundles: d.appliesToBundles,
    isActive: d.isActive,
    // DERIVED, so the console never reads a spent or lapsed code as live.
    // `isActive` alone does not say it: nothing sweeps `redeemBy` (redemption
    // checks it instead), so an expired discount keeps `isActive: true` for
    // ever, and an exhausted one does too. `redeemable` is the single answer to
    // "would a redemption succeed right now?" — the same three conditions the
    // record is the authority for.
    expired: d.redeemBy ? d.redeemBy.getTime() < Date.now() : false,
    exhausted: d.maxRedemptions != null && d.timesRedeemed >= d.maxRedemptions,
    redeemable: d.isActive
      && !(d.redeemBy && d.redeemBy.getTime() < Date.now())
      && !(d.maxRedemptions != null && d.timesRedeemed >= d.maxRedemptions),
    createdAt: d.createdAt?.toISOString(),
    updatedAt: d.updatedAt?.toISOString(),
  };
}

/**
 * Discount management + redemption routes (behind BILLING_DISCOUNTS_ENABLED).
 * See docs/billing-discounts.md.
 *
 * Admin (system-admin): mint, issue token (Mode B), direct grant (Mode A),
 * list/inspect, edit/revoke. Self-service (billing:manage): redeem, remove.
 */
export function createDiscountRoutes(): Router {
  const router: Router = Router();

  // Every discount route 404s when the feature is off — gated once here so a new
  // route can't forget it. SCOPED to the discount path prefixes: this router is
  // mounted at `/billing` ahead of the summary/usage/admin/marketplace/Stripe
  // routers, so a path-less `router.use` would 404 every later billing route too.
  router.use(['/admin/discounts', '/subscriptions/:id/discounts'], (_req, res, next) => {
    if (!discountsEnabled()) return sendError(res, 404, 'Discounts are not enabled', ErrorCode.NOT_FOUND);
    next();
  });

  // ── Generation ───────────────────────────────────────────────────

  // POST /billing/admin/discounts — mint a discount record.
  router.post('/admin/discounts', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), audited('billing.discount.generate'), withRoute(async ({ req, res, orgId, userId }) => {
    const validation = validateBody(req, DiscountMintSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const body = validation.value;

    const spec = parseAuthoringForm(body.code);
    if ('error' in spec) return sendError(res, 400, spec.error, ErrorCode.VALIDATION_ERROR);
    if (!withinCeiling(spec)) return sendBadRequest(res, 'Discount value exceeds the configured ceiling', ErrorCode.DISCOUNT_CEILING_EXCEEDED);
    // A campaign is a REFERENCE, so the reference has to resolve. An unknown
    // campaign is the same fail-silent shape as the unknown bundle scope below:
    // the code would mint fine and then sit outside the budget, the window and
    // the one-per-account rule its author believed applied to it. It is also how
    // a typo used to create a whole second campaign in silence.
    const campaignId = (body.campaign ?? spec.campaign) ? normalizeCampaignId((body.campaign ?? spec.campaign)!) : undefined;
    if (campaignId && !(await Campaign.exists({ _id: campaignId }))) {
      return sendBadRequest(res, `Unknown campaign '${campaignId}' — create the campaign first`, ErrorCode.VALIDATION_ERROR);
    }

    // A scope naming a bundle the catalog does not have is a FAIL-SILENT: the
    // percent base resolves to 0, the credit is 0, and nothing reports it. Reject
    // the typo at mint instead of discovering it as a discount that did nothing.
    const unknownScope = (body.appliesToBundles ?? []).filter(
      (id) => !getBundleCatalog().some((b) => b.id === id),
    );
    if (unknownScope.length) {
      return sendBadRequest(res, `Unknown bundle id(s) in appliesToBundles: ${unknownScope.join(', ')}`, ErrorCode.VALIDATION_ERROR);
    }

    const _id = generateDiscountId();
    let discount: DiscountDocument;
    try {
      discount = await Discount.create({
        _id,
        value: spec.value,
        unit: spec.unit,
        kind: spec.kind,
        campaign: campaignId,
        alias: body.alias?.toUpperCase(),
        targetOrgId: body.targetOrgId,
        maxRedemptions: body.maxRedemptions,
        redeemBy: body.redeemBy ? new Date(body.redeemBy) : undefined,
        appliesToTiers: body.appliesToTiers,
        appliesToBundles: body.appliesToBundles,
        createdBy: req.user?.sub,
        isActive: true,
      });
    } catch (err) {
      // The alias is the public redemption handle and is UNIQUE (sparse index).
      // A reused alias tripped it as an unhandled 11000 — a 500 that told the
      // admin nothing about which field was wrong.
      if ((err as { code?: number }).code === 11000) {
        return sendError(res, 409, `The alias '${body.alias?.toUpperCase()}' is already in use`, ErrorCode.DUPLICATE_ENTRY);
      }
      throw err;
    }

    await createBillingEvent(body.targetOrgId ?? orgId, 'discount_generated', { discountId: _id, kind: spec.kind, unit: spec.unit, value: spec.value }, undefined, req.user?.sub);
    recordAudit({
      action: 'billing.discount.generate',
      actorId: actorId({ userId }),
      orgId,
      targetId: _id,
      details: { discountId: _id, kind: spec.kind, unit: spec.unit, value: spec.value, targetOrgId: body.targetOrgId },
    });

    logger.info('Discount minted', { discountId: _id, kind: spec.kind });
    return sendSuccess(res, 201, { discount: toDiscountResponse(discount) });
  }));

  // ── Issuance ─────────────────────────────────────────────────────

  // POST /billing/admin/discounts/:id/token — Mode B: mint/re-issue an opaque token.
  router.post('/admin/discounts/:id/token', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), audited('billing.discount.issue'), withRoute(async ({ req, res, orgId, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendError(res, 400, 'id is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const discount = await Discount.findById(id);
    if (!discount) return sendError(res, 404, 'Discount not found', ErrorCode.NOT_FOUND);
    if (!discount.isActive) return sendError(res, 409, 'Cannot issue a token for an inactive discount', ErrorCode.DISCOUNT_INACTIVE);

    let token: string;
    try {
      token = encodeDiscountCode({
        id: discount._id,
        value: discount.value,
        unit: discount.unit,
        kind: discount.kind,
        ...(discount.targetOrgId ? { targetOrgId: discount.targetOrgId } : {}),
      });
    } catch (error) {
      logger.error('Token issuance failed — discount signing key unavailable', { discountId: id, error });
      return sendError(res, 501, 'Discount code signing is not configured', ErrorCode.NOT_IMPLEMENTED);
    }

    await createBillingEvent(discount.targetOrgId ?? orgId, 'discount_issued', { discountId: id }, undefined, req.user?.sub);
    recordAudit({
      action: 'billing.discount.issue',
      actorId: actorId({ userId }),
      orgId,
      targetId: id,
      details: { discountId: id },
    });
    // The token itself is a bearer credential — never logged or audited.
    return sendSuccess(res, 200, { token });
  }));

  // POST /billing/admin/discounts/:id/apply — Mode A: direct grant to a target org.
  router.post('/admin/discounts/:id/apply', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), audited('billing.discount.apply'), withRoute(async ({ req, res, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendError(res, 400, 'id is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const validation = validateBody(req, DiscountApplySchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const { targetOrgId } = validation.value;

    const discount = await Discount.findById(id);
    if (!discount) return sendError(res, 404, 'Discount not found', ErrorCode.NOT_FOUND);

    const result = await applyDiscountToOrg(targetOrgId, discount, req.user?.sub);
    if (!result.ok) return sendError(res, result.status, result.error, result.code);

    recordAudit({
      action: 'billing.discount.apply',
      actorId: actorId({ userId }),
      orgId: targetOrgId,
      targetId: id,
      details: { discountId: id, kind: discount.kind, affectedOrgId: targetOrgId, via: 'system' },
    });
    logger.info('Discount granted (system)', { discountId: id, targetOrgId });
    return sendSuccess(res, 200, { discount: toDiscountResponse(discount), applied: result.kind, priceBreakdown: result.breakdown });
  }));

  // POST /billing/admin/discounts/:id/preview — system dry-run on a target org.
  router.post('/admin/discounts/:id/preview', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), withRoute(async ({ req, res }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendError(res, 400, 'id is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const validation = validateBody(req, DiscountApplySchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const discount = await Discount.findById(id);
    if (!discount) return sendError(res, 404, 'Discount not found', ErrorCode.NOT_FOUND);
    const preview = await previewDiscountForOrg(validation.value.targetOrgId, discount);
    if (!preview.ok) return sendError(res, preview.status, preview.error, preview.code);
    return sendSuccess(res, 200, { applied: preview.kind, priceBreakdown: preview.breakdown });
  }));

  // ── Management ───────────────────────────────────────────────────

  // GET /billing/admin/discounts — list (filtered + paginated). Never a token.
  router.get('/admin/discounts', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), withRoute(async ({ req, res }) => {
    const { limit, offset } = parsePage(req.query as Record<string, unknown>, { def: 50, max: 200 });
    const filter: Record<string, unknown> = {};
    const campaign = parseQueryString(req.query.campaign);
    const targetOrgId = parseQueryString(req.query.targetOrgId);
    const active = parseQueryString(req.query.active);
    // Normalized on the way in, as at mint — otherwise `?campaign=Summer26`
    // silently matches nothing.
    if (campaign) filter.campaign = normalizeCampaignId(campaign);
    if (targetOrgId) filter.targetOrgId = targetOrgId;
    if (active === 'true') filter.isActive = true;
    if (active === 'false') filter.isActive = false;

    const [discounts, total] = await Promise.all([
      Discount.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit),
      Discount.countDocuments(filter),
    ]);
    return sendPaginatedNested(res, 'discounts', discounts.map(toDiscountResponse), { total, limit, offset });
  }));

  // GET /billing/admin/discounts/:id — inspect one.
  router.get('/admin/discounts/:id', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), withRoute(async ({ req, res }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendError(res, 400, 'id is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const discount = await Discount.findById(id);
    if (!discount) return sendError(res, 404, 'Discount not found', ErrorCode.NOT_FOUND);
    return sendSuccess(res, 200, { discount: toDiscountResponse(discount) });
  }));

  // PUT /billing/admin/discounts/:id — edit / revoke (isActive:false).
  router.put('/admin/discounts/:id', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), audited('billing.discount.revoke'), withRoute(async ({ req, res, orgId, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendError(res, 400, 'id is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const validation = validateBody(req, DiscountUpdateSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const body = validation.value;

    const update: Record<string, unknown> = {};
    if (body.isActive !== undefined) update.isActive = body.isActive;
    if (body.maxRedemptions !== undefined) update.maxRedemptions = body.maxRedemptions;
    if (body.redeemBy !== undefined) update.redeemBy = new Date(body.redeemBy);
    if (body.appliesToTiers !== undefined) update.appliesToTiers = body.appliesToTiers;
    if (body.appliesToBundles !== undefined) {
      const unknown = body.appliesToBundles.filter((bid) => !getBundleCatalog().some((b) => b.id === bid));
      if (unknown.length) {
        return sendBadRequest(res, `Unknown bundle id(s) in appliesToBundles: ${unknown.join(', ')}`, ErrorCode.VALIDATION_ERROR);
      }
      update.appliesToBundles = body.appliesToBundles;
    }
    if (Object.keys(update).length === 0) return sendError(res, 400, 'No updatable fields provided', ErrorCode.VALIDATION_ERROR);

    const discount = await Discount.findByIdAndUpdate(id, { $set: update }, { new: true });
    if (!discount) return sendError(res, 404, 'Discount not found', ErrorCode.NOT_FOUND);

    // A revoke (isActive:false) is the notable, auditable transition.
    if (body.isActive === false) {
      await createBillingEvent(discount.targetOrgId ?? orgId, 'discount_revoked', { discountId: id }, undefined, req.user?.sub);
      recordAudit({
        action: 'billing.discount.revoke',
        actorId: actorId({ userId }),
        orgId,
        targetId: id,
        details: { discountId: id },
      });
    }
    return sendSuccess(res, 200, { discount: toDiscountResponse(discount) });
  }));

  // DELETE /billing/admin/discounts/:id — hard revoke.
  router.delete('/admin/discounts/:id', requireAuth(AUTH_OPTS) as RequestHandler, ...requireSystemOrgPermission('billing:operate'), audited('billing.discount.revoke'), withRoute(async ({ req, res, orgId, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendError(res, 400, 'id is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const discount = await Discount.findByIdAndUpdate(id, { $set: { isActive: false } }, { new: true });
    if (!discount) return sendError(res, 404, 'Discount not found', ErrorCode.NOT_FOUND);
    await createBillingEvent(discount.targetOrgId ?? orgId, 'discount_revoked', { discountId: id }, undefined, req.user?.sub);
    recordAudit({
      action: 'billing.discount.revoke',
      actorId: actorId({ userId }),
      orgId,
      targetId: id,
      details: { discountId: id },
    });
    return sendSuccess(res, 200, { discount: toDiscountResponse(discount) });
  }));

  // ── Self-service redemption ──────────────────────────────────────

  // POST /billing/subscriptions/:id/discounts/preview — self-service dry-run.
  // Gated (billing:read) so a read-only member can't enumerate discount codes.
  // CODE GUESSING. A redemption code is a bearer secret, and `preview` answers
  // "does this code exist?" with a 404 vs a 200/409 — a clean oracle, reachable
  // with only `billing:read`, against public aliases that are deliberately short
  // and human (`[A-Za-z0-9_-]{3,40}`, case-insensitive). Unlimited attempts let
  // any account — including a free one made for the purpose — enumerate the whole
  // promo catalog, so both the probe and the redeem are bucketed per verified
  // identity. Deliberately tight: a human types one code they were given, and the
  // frontend does not probe speculatively.
  const probeLimit = rateLimitByOrg({
    name: 'discount-preview',
    max: tunables.discountProbeRatePerMin,
    windowMs: 60_000,
    message: 'Too many discount-code checks, please slow down.',
  }) as RequestHandler;
  const redeemLimit = rateLimitByOrg({
    name: 'discount-redeem',
    max: tunables.discountRedeemRatePerMin,
    windowMs: 60_000,
    message: 'Too many discount redemption attempts, please slow down.',
  }) as RequestHandler;

  router.post('/subscriptions/:id/discounts/preview', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:read') as RequestHandler, probeLimit, withRoute(async ({ req, res, orgId }) => {
    const validation = validateBody(req, DiscountRedeemSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const discount = await resolveRedeemable(validation.value.code);
    if (!discount) return sendError(res, 404, 'Invalid or unknown discount code', ErrorCode.DISCOUNT_NOT_FOUND);
    // The `:id` must be the org's own subscription (404 otherwise), checked
    // against the sub the helper loads — not decorative.
    const preview = await previewDiscountForOrg(orgId, discount, getParam(req.params, 'id'));
    if (!preview.ok) return sendError(res, preview.status, preview.error, preview.code);
    return sendSuccess(res, 200, { applied: preview.kind, priceBreakdown: preview.breakdown });
  }));

  // POST /billing/subscriptions/:id/discounts — redeem a token or public alias.
  router.post('/subscriptions/:id/discounts', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, redeemLimit, audited('billing.discount.apply'), withRoute(async ({ req, res, orgId, userId }) => {
    const validation = validateBody(req, DiscountRedeemSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);

    const discount = await resolveRedeemable(validation.value.code);
    if (!discount) return sendError(res, 404, 'Invalid or unknown discount code', ErrorCode.DISCOUNT_NOT_FOUND);

    const result = await applyDiscountToOrg(orgId, discount, req.user?.sub, getParam(req.params, 'id'));
    if (!result.ok) return sendError(res, result.status, result.error, result.code);

    recordAudit({
      action: 'billing.discount.apply',
      actorId: actorId({ userId }),
      orgId,
      targetId: discount._id,
      details: { discountId: discount._id, kind: discount.kind, affectedOrgId: orgId, via: 'self-service' },
    });
    logger.info('Discount redeemed (self-service)', { discountId: discount._id, orgId });
    return sendSuccess(res, 200, { discount: toDiscountResponse(discount), applied: result.kind, priceBreakdown: result.breakdown });
  }));

  // DELETE /billing/subscriptions/:id/discounts/:discountId — stop a standing
  // recurring discount (no more per-period credits). Credits already granted
  // persist on the balance until consumed — there is nothing to detach at the
  // provider (discounts are usage credits, not coupons).
  router.delete('/subscriptions/:id/discounts/:discountId', requireAuth(AUTH_OPTS) as RequestHandler, requirePermission('billing:manage') as RequestHandler, ADMIN_MFA, ROOT_ONLY, audited('billing.discount.remove'), withRoute(async ({ req, res, orgId, userId }) => {
    const discountId = getParam(req.params, 'discountId');
    if (!discountId) return sendError(res, 400, 'discountId is required', ErrorCode.MISSING_REQUIRED_FIELD);

    const subscription = await loadManageableSubscription(orgId);
    if (!subscription) return sendError(res, 404, 'No active subscription', ErrorCode.NOT_FOUND);
    if (!subscriptionIdMatches(getParam(req.params, 'id'), subscription)) {
      return sendError(res, 404, 'Subscription not found', ErrorCode.NOT_FOUND);
    }
    if (subscription.recurringDiscount?.discountId !== discountId) {
      return sendError(res, 404, 'No active recurring discount with that id', ErrorCode.NOT_FOUND);
    }

    // ONE atomic write guarded on the rule being removed — never a read-then-save,
    // which cleared whatever rule the row held at save time and so erased a
    // different recurring discount applied in between.
    const cleared = await Subscription.updateOne(
      { '_id': subscription._id, 'recurringDiscount.discountId': discountId },
      { $set: { recurringDiscount: null } },
    );
    if (cleared.matchedCount === 0) {
      return sendError(res, 409, 'The recurring discount changed while it was being removed — reload and try again', ErrorCode.CONFLICT);
    }
    await createBillingEvent(orgId, 'discount_removed', { discountId }, subscription._id.toString(), req.user?.sub);
    recordAudit({
      action: 'billing.discount.remove',
      actorId: actorId({ userId }),
      orgId,
      targetId: discountId,
      details: { discountId, subscriptionId: subscription._id.toString() },
    });
    return sendSuccess(res, 200, { removed: discountId });
  }));

  return router;
}
