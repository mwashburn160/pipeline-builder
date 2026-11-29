// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import {
  audited,
  requireAuth,
  requireOrgAdminAssurance,
  requirePermission,
  sendSuccess,
  sendError,
  ErrorCode,
  createLogger,
  errorMessage,
  actorId,
  recordAudit,
} from '@pipeline-builder/api-core';
import { incCounter, withRoute } from '@pipeline-builder/api-server';
import { Router, type Request, type Response, type RequestHandler } from 'express';
import { config } from '../config.js';
import { createBillingEvent } from '../helpers/billing-helpers.js';
import { syncEntitlements } from '../helpers/entitlement-sync.js';
import {
  verifySNSSignature,
  confirmSNSSubscription,
  type SNSMessage,
} from '../helpers/marketplace-helpers.js';
import { isMarketplaceEvent, licenseIdOf } from '../helpers/marketplace-license.js';
import {
  deriveMarketplaceInterval,
  getMarketplaceProvider,
  marketplacePeriodEnd,
  processMarketplaceEvent,
} from '../helpers/marketplace-notifications.js';
import { refuseTeamBilling } from '../helpers/root-org-guard.js';
import { snsTimestampProblem } from '../helpers/sns-freshness.js';
import { MANAGEABLE_SUBSCRIPTION_STATUSES } from '../helpers/subscription-status.js';
import {
  MarketplacePendingRegistration,
  PENDING_REGISTRATION_TTL_MS,
  type MarketplacePendingRegistrationDocument,
} from '../models/marketplace-pending-registration.js';
import { Plan } from '../models/plan.js';
import { Subscription } from '../models/subscription.js';
import { claimWebhookEvent, markWebhookEventDone, releaseWebhookEvent, webhookEventStatus } from '../models/webhook-dedupe.js';

const logger = createLogger('billing-marketplace');

const AUTH_OPTS = { allowOrgHeaderOverride: true } as const;

const LICENSE_BOUND_MESSAGE = 'This AWS Marketplace subscription is already linked to an organization';
const ORG_SUBSCRIBED_MESSAGE = 'This organization already has an active subscription';

/** A JSON string parsed (an already-parsed body as is), or undefined when it is not JSON. */
function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Put a consumed registration back after its claim failed to bind. Best
 * effort: a failure here is logged, never allowed to mask the claim's own error.
 */
async function restorePendingRegistration(pending: MarketplacePendingRegistrationDocument): Promise<void> {
  try {
    await MarketplacePendingRegistration.create({
      _id: pending._id,
      awsLicenseArn: pending.awsLicenseArn,
      awsProductCode: pending.awsProductCode,
      planId: pending.planId,
      dimension: pending.dimension,
      interval: pending.interval,
      ...(pending.entitlementExpiresAt ? { entitlementExpiresAt: pending.entitlementExpiresAt } : {}),
      expiresAt: pending.expiresAt,
    });
  } catch (error) {
    logger.warn('Failed to restore a marketplace registration after a refused claim', {
      registrationRef: pending._id,
      error: errorMessage(error),
    });
  }
}

/**
 * Create the AWS Marketplace integration router.
 *
 * Registers:
 * - POST /marketplace/resolve      -- exchange a registration token for a pending registration (unauthenticated, AWS redirect)
 * - POST /marketplace/claim        -- bind a pending registration to the caller's org (authenticated)
 * - POST /marketplace/sns          -- receive AWS Marketplace license events (EventBridge, via SNS)
 * - GET  /marketplace/entitlements -- check current entitlements (authenticated)
 * @returns Express Router
 */
export function createMarketplaceRoutes(): Router {
  const router: Router = Router();

  // POST /billing/marketplace/resolve — Registration redirect endpoint
  // No auth — this is called by AWS Marketplace redirect flow
  //
  // Every exit increments billing_marketplace_resolve_total{result}, success
  // included. A counter that only fires on failure cannot answer "is anyone
  // getting through?", which is the question when a listing's fulfillment URL
  // or product code is wrong: the symptom is silence, and silence from a
  // failure-only counter looks exactly like nobody having bought anything.

  router.post(
    '/marketplace/resolve',
    async (req: Request, res: Response) => {
      // Body only. A `?token=` here would be logged verbatim by the gateway
      // (`log_format` carries "$request", the full request line) — a live,
      // single-use registration token written to disk on every hop.
      const token = req.body?.['x-amzn-marketplace-token']
        || req.body?.token;

      if (!token) {
        incCounter('billing_marketplace_resolve_total', { result: 'no-token' });
        return sendError(
          res, 400,
          'Marketplace registration token is required',
          ErrorCode.MISSING_REQUIRED_FIELD,
        );
      }

      // A body-supplied orgId is never honored here: this route is
      // unauthenticated (AWS-redirected) and binding happens later in `claim`
      // under the caller's authenticated org — accepting an orgId would let
      // anyone pre-bind a marketplace subscription to an arbitrary org. Refused
      // before the token is spent at AWS.
      if (req.body?.orgId) {
        incCounter('billing_marketplace_resolve_total', { result: 'org-id-rejected' });
        return sendError(
          res, 400,
          'orgId is not accepted on this endpoint',
          ErrorCode.VALIDATION_ERROR,
        );
      }

      try {
        const provider = getMarketplaceProvider();
        if (!provider) {
          incCounter('billing_marketplace_resolve_total', { result: 'not-configured' });
          return sendError(
            res, 400,
            'AWS Marketplace provider is not configured',
            ErrorCode.VALIDATION_ERROR,
          );
        }

        // Step 1: Resolve the token
        const resolved = await provider.resolveRegistrationToken(token);
        logger.info('Resolved marketplace customer', {
          licenseId: licenseIdOf(resolved.licenseArn),
        });

        // Step 1b: the token must belong to THIS product. ResolveCustomer is already
        // scoped by AWS to the caller's own products, so this is defence in depth —
        // but a seller account listing more than one product can resolve a token from
        // a SIBLING product here. GetEntitlements then queries the CONFIGURED product
        // code, finds nothing, and the customer silently lands on the free tier bound
        // to a foreign license. Cheap to rule out: we already hold both
        // values, so compare them instead of trusting the shape of the account.
        if (resolved.productCode !== config.marketplace.productCode) {
          incCounter('billing_marketplace_product_code_mismatch_total', { source: 'resolve' });
          incCounter('billing_marketplace_resolve_total', { result: 'product-mismatch' });
          logger.warn('Marketplace registration token is for a different product', {
            licenseId: licenseIdOf(resolved.licenseArn),
            resolvedProductCode: resolved.productCode,
          });
          return sendError(
            res, 400,
            'This registration token is not for this product',
            ErrorCode.VALIDATION_ERROR,
          );
        }

        // Step 2: Already bound? If a real org has already claimed this AWS
        // customer, there's nothing to register — tell the caller to sign in.
        // Bound = a MANAGEABLE row holds the license (the set the partial unique
        // index on the license covers), not only an `active` one.
        const existing = await Subscription.findOne({
          'metadata.awsLicenseArn': resolved.licenseArn,
          'status': { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] },
        });

        if (existing) {
          incCounter('billing_marketplace_resolve_total', { result: 'already-registered' });
          return sendSuccess(res, 200, {
            alreadyRegistered: true,
            planId: existing.planId,
            message: 'This AWS Marketplace subscription is already linked to an organization. Sign in to manage it.',
          });
        }

        // Step 3: Get entitlements to determine tier
        const entitlements = await provider.getEntitlements(resolved.licenseArn);
        const activeEntitlement = entitlements.find((e) => e.isEntitled);
        const planId = activeEntitlement?.planId || 'developer';

        // Step 4: Verify the plan exists
        const plan = await Plan.findOne({ _id: planId, isActive: true });
        if (!plan) {
          incCounter('billing_marketplace_resolve_total', { result: 'unknown-plan' });
          logger.error('Marketplace entitlement maps to unknown plan', { planId, entitlements });
          return sendError(
            res, 500,
            'Unable to map marketplace entitlement to a valid plan',
            ErrorCode.INTERNAL_ERROR,
          );
        }

        // Step 5: Bank a short-lived, single-use pending registration instead of
        // creating a subscription now — there is no platform org to bind it to
        // until the purchaser signs in and calls `claim`. Cadence is derived from
        // the entitlement term (see deriveMarketplaceInterval).
        const interval = deriveMarketplaceInterval(activeEntitlement, new Date());
        // Bound row growth + supersede any prior unclaimed resolve for this
        // customer: a repeated resolve (e.g. the purchaser re-clicks "Set up your
        // account") invalidates the older ref rather than accumulating rows. TTL
        // still cleans truly-abandoned ones.
        await MarketplacePendingRegistration.deleteMany({ awsLicenseArn: resolved.licenseArn });
        const registrationRef = randomUUID();
        await MarketplacePendingRegistration.create({
          _id: registrationRef,
          awsLicenseArn: resolved.licenseArn,
          awsProductCode: resolved.productCode,
          planId,
          dimension: activeEntitlement?.dimension,
          interval,
          ...(activeEntitlement?.expirationDate ? { entitlementExpiresAt: activeEntitlement.expirationDate } : {}),
          expiresAt: new Date(Date.now() + PENDING_REGISTRATION_TTL_MS),
        });

        incCounter('billing_marketplace_resolve_total', { result: 'resolved' });
        logger.info('Marketplace registration resolved (pending claim)', {
          registrationRef,
          planId,
          licenseId: licenseIdOf(resolved.licenseArn),
        });

        // NOTE: the license ARN is deliberately NOT returned — the opaque
        // registrationRef is the only handle the client needs, and it keeps the
        // AWS identity off the browser. Bind with POST /billing/marketplace/claim.
        return sendSuccess(res, 201, {
          alreadyRegistered: false,
          registrationRef,
          planId,
          planName: plan.name,
          interval,
          expiresInMs: PENDING_REGISTRATION_TTL_MS,
        });
      } catch (error) {
        incCounter('billing_marketplace_resolve_total', { result: 'error' });
        logger.error('Failed to resolve marketplace token', { error: errorMessage(error) });
        return sendError(
          res, 500,
          'Failed to process marketplace registration',
          ErrorCode.INTERNAL_ERROR,
        );
      }
    },
  );

  // POST /billing/marketplace/claim — bind a resolved registration to the
  // caller's organization. Authenticated: the AWS purchaser signs in / signs up
  // first, THEN links the marketplace subscription to their real org.

  router.post(
    '/marketplace/claim',
    requireAuth(AUTH_OPTS) as RequestHandler,
    requirePermission('billing:manage') as RequestHandler,
    // Binding a subscription to the org is an administrative action under the
    // org's "administrative actions require MFA" policy (machines pass).
    requireOrgAdminAssurance({ machines: 'allow' }) as RequestHandler,
    // Billing belongs to the account root — a team can't bind a subscription.
    refuseTeamBilling as RequestHandler,
    audited('billing.subscription.create'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const registrationRef = (req.body as { registrationRef?: unknown })?.registrationRef;
      if (typeof registrationRef !== 'string' || !registrationRef) {
        return sendError(res, 400, 'registrationRef is required', ErrorCode.MISSING_REQUIRED_FIELD);
      }

      // Every refusal is decided BEFORE the registration is consumed: a refused
      // claim (wrong org, org already subscribed, missing plan) must leave the
      // ref claimable, or the buyer has to start over from AWS. Read it here;
      // consume it only once the claim is going to succeed. The TTL reaper runs
      // about once a minute, so an expired row can still be present — the
      // `expiresAt` bound is what enforces the window.
      const live = { _id: registrationRef, expiresAt: { $gt: new Date() } };
      const pending = await MarketplacePendingRegistration.findOne(live);
      if (!pending) {
        return sendError(res, 410, 'Registration link expired or already used — re-launch from AWS Marketplace', ErrorCode.NOT_FOUND);
      }

      // Guard: this AWS customer must not already be bound (e.g. a prior claim on
      // a different ref). The partial unique index on the license is the atomic
      // backstop for a concurrent claim that passes this check.
      const alreadyBound = await Subscription.findOne({
        'metadata.awsLicenseArn': pending.awsLicenseArn,
        'status': { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] },
      });
      if (alreadyBound) {
        return sendError(res, 409, LICENSE_BOUND_MESSAGE, ErrorCode.CONFLICT);
      }

      // Guard: the caller's org must not already hold a manageable subscription
      // (the same set the per-org unique index enforces atomically below).
      const orgActive = await Subscription.findOne({ orgId, status: { $in: [...MANAGEABLE_SUBSCRIPTION_STATUSES] } });
      if (orgActive) {
        return sendError(res, 409, ORG_SUBSCRIBED_MESSAGE, ErrorCode.CONFLICT);
      }

      const plan = await Plan.findOne({ _id: pending.planId, isActive: true });
      if (!plan) {
        return sendError(res, 500, 'Unable to map marketplace entitlement to a valid plan', ErrorCode.INTERNAL_ERROR);
      }

      // Atomically CONSUME the registration: findOneAndDelete is single-use under
      // concurrent/duplicate claims of the same ref — exactly one racer receives
      // the doc, the rest see null → 410.
      const consumed = await MarketplacePendingRegistration.findOneAndDelete(live);
      if (!consumed) {
        return sendError(res, 410, 'Registration link expired or already used — re-launch from AWS Marketplace', ErrorCode.NOT_FOUND);
      }

      const now = new Date();
      let subscription;
      try {
        subscription = await Subscription.create({
          orgId,
          planId: consumed.planId,
          status: 'active',
          interval: consumed.interval,
          currentPeriodStart: now,
          billingAnchorDay: now.getUTCDate(),
          // AWS's own term end when the resolve captured it; else cadence-derived.
          currentPeriodEnd: marketplacePeriodEnd(consumed.entitlementExpiresAt, now, consumed.interval),
          cancelAtPeriodEnd: false,
          externalId: `aws_sub_${consumed.awsLicenseArn}`,
          externalCustomerId: consumed.awsLicenseArn,
          metadata: {
            provider: 'aws-marketplace',
            awsLicenseArn: consumed.awsLicenseArn,
            awsProductCode: consumed.awsProductCode,
            dimension: consumed.dimension,
          },
        });
      } catch (e) {
        // The claim did not happen, so the registration goes back: a concurrent
        // claim that slipped past the guards (different refs for one org or one
        // license) loses on a unique index here, and the loser's ref must stay
        // claimable like any other refusal.
        await restorePendingRegistration(consumed);
        if ((e as { code?: number })?.code === 11000) {
          const onLicense = Object.keys((e as { keyPattern?: Record<string, unknown> }).keyPattern ?? {})
            .includes('metadata.awsLicenseArn');
          return sendError(res, 409, onLicense ? LICENSE_BOUND_MESSAGE : ORG_SUBSCRIBED_MESSAGE, ErrorCode.CONFLICT);
        }
        throw e;
      }

      // Sync tier to quota (no add-ons yet on a fresh bind) + record the event.
      // `''` auth ⇒ syncEntitlements mints a billing SERVICE token for the org —
      // never forward (or mis-pass a user id as) a caller credential.
      await syncEntitlements(orgId, plan.tier, '', subscription._id.toString(), subscription.addons ?? []);
      await createBillingEvent(orgId, 'subscription_created', {
        planId: consumed.planId,
        tier: plan.tier,
        provider: 'aws-marketplace',
        licenseId: licenseIdOf(consumed.awsLicenseArn),
      }, subscription._id.toString());

      // Mirror the bind to the CENTRAL audit trail like the self-serve create —
      // this is where an AWS Marketplace purchase becomes THIS org's paid
      // subscription. Fire-and-forget; plan/tier ids only: the AWS customer
      // identifier (and any AWS account id) is deliberately NOT recorded.
      recordAudit({
        action: 'billing.subscription.create',
        actorId: actorId({ userId }),
        orgId,
        targetId: subscription._id.toString(),
        details: { planId: consumed.planId, interval: consumed.interval, tier: plan.tier, provider: 'aws-marketplace' },
      });

      ctx.log('COMPLETED', 'Marketplace subscription claimed', { orgId, planId: consumed.planId });
      return sendSuccess(res, 201, {
        subscription: {
          id: subscription._id.toString(),
          orgId,
          planId: consumed.planId,
          planName: plan.name,
          status: 'active',
        },
      });
    }),
  );

  // POST /billing/marketplace/sns — license-events webhook (EventBridge → SNS)
  // No auth — SNS uses signature verification instead

  router.post(
    '/marketplace/sns',
    async (req: Request, res: Response) => {
      // Set once we hold the dedup claim; released in catch so a transient
      // processing failure doesn't permanently short-circuit SNS's retries.
      let claim: { messageId: string; token: string } | undefined;
      try {
        // SNS may send text/plain — parse if needed. An unparseable body is the
        // sender's error (400), not ours (500).
        const parsed = parseJson(req.body) as Partial<SNSMessage> | null | undefined;

        // Validate required fields
        if (!parsed || typeof parsed !== 'object' || !parsed.Type || !parsed.MessageId || !parsed.Signature) {
          return sendError(res, 400, 'Invalid SNS message format', ErrorCode.VALIDATION_ERROR);
        }
        const snsMessage = parsed as SNSMessage;

        // Verify SNS signature
        const isValid = await verifySNSSignature(snsMessage);
        if (!isValid) {
          logger.warn('SNS signature verification failed', { messageId: snsMessage.MessageId });
          return sendError(res, 403, 'Invalid SNS signature', ErrorCode.INSUFFICIENT_PERMISSIONS);
        }

        // Verify the topic is the license-events topic — FAIL CLOSED. If it is
        // unset, a valid signature from ANY attacker-owned SNS topic would
        // otherwise be accepted (they could publish a License Deprovisioned event
        // and downgrade that org). Exact match only; unset rejects everything.
        const eventsTopic = config.marketplace.eventsTopicArn;
        if (!eventsTopic || snsMessage.TopicArn !== eventsTopic) {
          logger.warn('marketplace SNS topic not configured / mismatch — rejecting', {
            expected: eventsTopic,
            received: snsMessage.TopicArn,
          });
          return sendError(res, 403, 'Unexpected SNS topic', ErrorCode.INSUFFICIENT_PERMISSIONS);
        }

        // Replay window: the MessageId dedupe below only remembers a message for
        // the done-marker TTL, so a captured signed message replayed after that
        // would be processed again. `Timestamp` is signed (verified above), so
        // bound it to the dedupe window — and reject a forward-dated one.
        const timestampProblem = snsTimestampProblem(snsMessage.Timestamp);
        if (timestampProblem) {
          logger.warn('SNS message outside the accepted Timestamp window — rejecting (possible replay)', {
            messageId: snsMessage.MessageId, timestamp: snsMessage.Timestamp, problem: timestampProblem,
          });
          incCounter('billing_marketplace_sns_rejected_total', { reason: `timestamp_${timestampProblem}` });
          return sendError(res, 403, 'SNS message timestamp outside the accepted window', ErrorCode.INSUFFICIENT_PERMISSIONS);
        }

        // Two-phase idempotency guard (crash-durable): SNS retries the same
        // MessageId on transient failures. Take a SHORT-LIVED in-progress claim
        // before processing — a delivery of an already-DONE message short-circuits
        // with 200 (so SNS stops retrying) and a concurrent one gets 503 (so SNS
        // retries), both skipping side-effects. The durable
        // done-marker is written only AFTER processing succeeds (below), so a
        // mid-process crash lets the claim expire and SNS's retry re-runs the
        // event instead of it being stranded as "processed" for 30d.
        const claimToken = await claimWebhookEvent('sns', snsMessage.MessageId);
        if (!claimToken) {
          // 200 ONLY for a completed message. A live in-progress claim (a
          // concurrent delivery) answers 503 so SNS retries — the first attempt
          // may still fail and release its claim, and acking here would lose it.
          if (await webhookEventStatus('sns', snsMessage.MessageId) === 'done') {
            logger.info('Skipping duplicate SNS delivery', { messageId: snsMessage.MessageId, type: snsMessage.Type });
            return sendSuccess(res, 200, { message: 'Duplicate message acknowledged' });
          }
          logger.info('SNS delivery raced an in-progress attempt — asking SNS to retry', { messageId: snsMessage.MessageId, type: snsMessage.Type });
          res.setHeader('Retry-After', '30');
          return sendError(res, 503, 'Message is already being processed; retry later', ErrorCode.SERVICE_UNAVAILABLE);
        }
        claim = { messageId: snsMessage.MessageId, token: claimToken };

        // Do the work, capturing the success message — the done-marker is written
        // after the switch so EVERY successful branch promotes the claim exactly
        // once (and a throw skips it → the catch releases / the lease expires).
        let responseMessage: string;
        switch (snsMessage.Type) {
          case 'SubscriptionConfirmation': {
            if (snsMessage.SubscribeURL) {
              await confirmSNSSubscription(snsMessage.SubscribeURL);
              logger.info('SNS subscription confirmed', { topicArn: snsMessage.TopicArn });
            }
            responseMessage = 'Subscription confirmed';
            break;
          }

          case 'UnsubscribeConfirmation': {
            logger.info('SNS unsubscribe confirmation received', { topicArn: snsMessage.TopicArn });
            responseMessage = 'Unsubscribe acknowledged';
            break;
          }

          case 'Notification': {
            // The license-events topic carries the EventBridge event as the Message.
            // A Message that is not JSON can never succeed, so it is acked like any
            // other non-Marketplace body instead of 500ing into SNS's retries.
            const body = parseJson(snsMessage.Message);
            if (isMarketplaceEvent(body)) await processMarketplaceEvent(body);
            else logger.warn('SNS notification is not an AWS Marketplace event — ignoring', { messageId: snsMessage.MessageId });
            responseMessage = 'Notification processed';
            break;
          }

          default:
            logger.warn('Unknown SNS message type', { type: snsMessage.Type });
            responseMessage = 'Unknown type acknowledged';
        }

        // Processing succeeded — promote the in-progress claim to the durable
        // done-marker so a redelivery is deduped (a crash before this re-runs).
        // Conditional on OUR claim token: a handler that outlived its lease
        // must not stamp `done` over a redelivery's newer claim.
        if (!await markWebhookEventDone('sns', snsMessage.MessageId, claimToken)) {
          logger.warn('SNS notification completed after its claim lease was taken over; completion not recorded', {
            messageId: snsMessage.MessageId,
          });
        }
        return sendSuccess(res, 200, { message: responseMessage });
      } catch (error) {
        logger.error('Failed to process SNS notification', { error: errorMessage(error) });
        // Release the idempotency claim so SNS's retry of this MessageId
        // re-processes instead of being short-circuited as a duplicate (which
        // would silently drop the event on a transient failure).
        if (claim) await releaseWebhookEvent('sns', claim.messageId, claim.token).catch(() => {});
        return sendError(
          res, 500,
          'Failed to process notification',
          ErrorCode.INTERNAL_ERROR,
        );
      }
    },
  );

  // GET /billing/marketplace/entitlements — Check current entitlements

  router.get(
    '/marketplace/entitlements',
    requireAuth(AUTH_OPTS) as RequestHandler,
    requirePermission('billing:read') as RequestHandler,
    withRoute(async ({ res, ctx, orgId }) => {
      const provider = getMarketplaceProvider();
      if (!provider) {
        return sendError(
          res, 400,
          'AWS Marketplace provider is not configured',
          ErrorCode.VALIDATION_ERROR,
        );
      }

      // NEWEST row: an org that canceled and re-claimed keeps the old canceled
      // row, and an unordered findOne could answer with that stale license.
      const subscription = await Subscription.findOne({
        orgId,
        'metadata.provider': 'aws-marketplace',
      }).sort({ createdAt: -1 });

      if (!subscription || !subscription.metadata?.awsLicenseArn) {
        return sendError(
          res, 404,
          'No marketplace subscription found for this organization',
          ErrorCode.NOT_FOUND,
        );
      }

      const licenseArn = subscription.metadata.awsLicenseArn as string;
      const entitlements = await provider.getEntitlements(licenseArn);

      ctx.log('COMPLETED', 'Retrieved marketplace entitlements', { orgId, licenseId: licenseIdOf(licenseArn) });
      // The license ARN is a server-side lookup key only: it embeds an AWS
      // account id, and no AWS account id ever reaches the browser.
      return sendSuccess(res, 200, {
        entitlements,
        currentPlanId: subscription.planId,
      });
    }),
  );

  return router;
}
