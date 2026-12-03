// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Paid-signup billing provisioning + reconcile.
 *
 * Closes the fail-open gap where a customer who selected a paid plan at signup
 * would end up PERMANENTLY developer-tier with no subscription if billing was
 * unavailable at that moment.
 *
 * Flow:
 *   1. {@link provisionBillingSubscription} — called fire-and-forget from the
 *      register controller. POSTs the subscription with a couple of short-backoff
 *      retries; on a retryable failure it persists a DURABLE marker on the org
 *      (`pendingBillingPlanId`, its first attempt time and attempt count) instead
 *      of losing the intent. Never throws.
 *   2. {@link reconcilePendingBillingSubscriptions} — the leader-locked
 *      `billing-reconcile` sweep (once at start, then every interval) re-attempts
 *      every marked org and resolves the marker.
 *
 * Every attempt sends the same `Idempotency-Key` ({@link billingIdempotencyKey},
 * from the org, the plan and the FIRST attempt time), so billing answers a retry
 * of a request it already handled with the same answer instead of acting twice.
 *
 * Billing's answer is classified ({@link classifyAnswer}):
 *  - 2xx → created; 409 DUPLICATE_ENTRY → already subscribed (the goal state);
 *  - 408, 429, 5xx, 409 IDEMPOTENCY_IN_PROGRESS, or no answer → transient: retry,
 *    keep (or set) the marker;
 *  - 401/403 → the PLATFORM's credential for billing is wrong (a rotated key, a
 *    missing claim) — it affects every org at once and is never the org's
 *    refusal: the marker is kept, an error logged, `auth_error` counted
 *    (BillingAuthMisconfigured pages on it);
 *  - 404 → plan not found: retried for `planNotFoundRetryMs` (24h) from the
 *    first attempt — a fresh install's plan catalog may still be seeding — then
 *    refused;
 *  - any other 4xx → refused, permanently: the marker is cleared, the refusal
 *    recorded on the org (`billingSetupRefusedAt`), its admins notified, one
 *    error logged, audited and counted.
 *
 * Never billed, never posted: the system org, a team org (billing lives at the
 * root), and every org on an AWS Marketplace deployment (entitlements come from
 * AWS). A marker on any of them is cleared without calling billing.
 */

import { createHash } from 'node:crypto';
import { createLogger, createSafeClient, getServiceAuthHeader, errorMessage, isSystemOrgId, sleep, SYSTEM_ACTOR_ID, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import { authService } from './auth-service.js';
import { config } from '../config/index.js';
import { recordAuditEvent } from '../helpers/audit.js';
import { notifyBillingSetupRefused } from '../helpers/billing-setup-notice.js';
import { incCounter, setGauge } from '../observability/metrics.js';

const logger = createLogger('billing-provision');

/**
 * A provisioning result, as audited. `created`, `already_subscribed` (billing
 * already held one — the goal state), `deferred` (marked for reconcile),
 * `refused` (billing refused it permanently; the org and its admins were told),
 * `lost` (not even the marker landed), or a marker cleared because the org is
 * never billed here: `system_org`, `team_org`, `marketplace`.
 */
type ProvisionResult = 'created' | 'already_subscribed' | 'deferred' | 'refused' | 'lost' | NeverBilled;

/** Why an org is never billed by signup provisioning. */
type NeverBilled = 'system_org' | 'team_org' | 'marketplace';

/** The results that leave the org in a good state (audited `outcome: 'success'`). */
const SUCCESS_RESULTS: ReadonlySet<ProvisionResult> = new Set(['created', 'already_subscribed', 'system_org', 'team_org', 'marketplace']);

/** Record a provisioning outcome against the org (system actor — the signup request has long since answered). */
function auditProvision(orgId: string, planId: string, stage: 'signup' | 'reconcile', result: ProvisionResult): void {
  recordAuditEvent({
    action: 'org.billing.provision',
    actorId: SYSTEM_ACTOR_ID,
    orgId: SYSTEM_ORG_ID,
    affectedOrgId: orgId,
    targetType: 'organization',
    targetId: orgId,
    outcome: SUCCESS_RESULTS.has(result) ? 'success' : 'failure',
    details: { planId, stage, result },
  });
}

/** Summary of a reconcile pass (for logging + tests). */
export interface BillingReconcileSummary {
  scanned: number;
  /** Markers cleared because a subscription now exists (created or already held). */
  reconciled: number;
  /** Markers cleared because billing refused permanently. */
  refused: number;
  /** Markers cleared without calling billing (system org, team org, Marketplace deployment). */
  cleared: number;
  /** Markers left for the next pass (billing unavailable, misconfigured, or a plan not yet found). */
  stillPending: number;
}

/** Billing's answer to one create POST, classified. */
type BillingAnswer =
  | { kind: 'created' }
  | { kind: 'already_subscribed'; status: number; code: string | undefined }
  | { kind: 'refused'; status: number; code: string | undefined }
  | { kind: 'plan_not_found'; status: number; code: string | undefined }
  | { kind: 'auth_error'; status: number; code: string | undefined }
  | { kind: 'transient'; status: number | undefined; code: string | undefined; error: string };

/** The error `code` from a billing error body (api-core's sendError shape), or undefined. Never the body itself. */
function errorCodeOf(body: unknown): string | undefined {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
}

/** Statuses worth retrying: a timeout, rate limiting, or a server error. */
const isTransientStatus = (status: number): boolean => status === 408 || status === 429 || status >= 500;

/** Classify one answer ({@link BillingAnswer}). `null` is no answer at all (createSafeClient's transport failure). */
function classifyAnswer(res: { statusCode: number; body?: unknown } | null): BillingAnswer {
  if (!res) return { kind: 'transient', status: undefined, code: undefined, error: 'Billing service unreachable' };
  const status = res.statusCode;
  if (status >= 200 && status < 300) return { kind: 'created' };
  const code = errorCodeOf(res.body);
  if (status === 409 && code === 'DUPLICATE_ENTRY') return { kind: 'already_subscribed', status, code };
  // The original request with this Idempotency-Key is still running on billing.
  if (status === 409 && code === 'IDEMPOTENCY_IN_PROGRESS') return { kind: 'transient', status, code, error: 'Billing is still handling this request' };
  if (isTransientStatus(status) || status < 400) return { kind: 'transient', status, code, error: `Billing service returned ${status}` };
  if (status === 401 || status === 403) return { kind: 'auth_error', status, code };
  if (status === 404) return { kind: 'plan_not_found', status, code };
  return { kind: 'refused', status, code };
}

/** The reason recorded and shown for a refusal: billing's error code, else the status. */
const refusalReason = (a: { status: number; code: string | undefined }): string => a.code ?? `HTTP_${a.status}`;

/**
 * The Idempotency-Key for provisioning `planId` on `orgId`: a hash of the org,
 * the plan and the FIRST attempt time — stable across every retry of the same
 * intent (signup retries and every reconcile pass), different for a new one.
 * Never carries the raw ids.
 */
export function billingIdempotencyKey(orgId: string, planId: string, firstAttemptAt: Date): string {
  return `pbp-${createHash('sha256').update(`${orgId}|${planId}|${firstAttemptAt.toISOString()}`).digest('hex').slice(0, 40)}`;
}

/**
 * Single billing subscription POST (no retry), classified ({@link classifyAnswer}).
 * Never throws: `createSafeClient` resolves `null` on a transport failure
 * (timeout, refused, open circuit) and an HTTP error with its status.
 */
async function postSubscription(orgId: string, planId: string, idempotencyKey: string): Promise<BillingAnswer> {
  const client = createSafeClient({
    host: config.billing.serviceHost,
    port: config.billing.servicePort,
    timeout: config.billing.serviceTimeoutMs,
  });

  const res = await client.post('/billing/subscriptions', { planId, interval: 'monthly' }, {
    headers: {
      'x-org-id': orgId,
      // `billing:manage` is claimed EXPLICITLY: `POST /billing/subscriptions` is a
      // user-facing route behind `requirePermission('billing:manage')`, and a bare
      // service token is least-privilege `role: 'member'` carrying NO permission
      // claims — so without this it 403s every time. The route's admin-assurance
      // gate is `machines: 'allow'`, so a service principal clears it.
      'authorization': getServiceAuthHeader({ serviceName: 'platform', orgId, role: 'member', permissions: ['billing:manage'] }),
      'Idempotency-Key': idempotencyKey,
    },
  });
  return classifyAnswer(res);
}

/**
 * Attempt the billing POST, retrying only TRANSIENT answers with a short linear
 * backoff. Returns the last answer and how many attempts were made. Anything
 * else stops at once: a retry seconds later cannot fix a credential or a plan.
 */
async function attemptWithRetry(orgId: string, planId: string, idempotencyKey: string): Promise<{ answer: BillingAnswer; attempts: number }> {
  const max = Math.max(1, config.billing.provisionRetryAttempts);
  const baseMs = Math.max(0, config.billing.provisionRetryBaseMs);

  let answer: BillingAnswer = { kind: 'transient', status: undefined, code: undefined, error: 'not attempted' };
  let attempts = 0;
  for (let i = 1; i <= max; i += 1) {
    attempts = i;
    answer = await postSubscription(orgId, planId, idempotencyKey);
    if (answer.kind !== 'transient') break;
    const isLast = i === max;
    logger.warn('Billing subscription attempt failed', {
      orgId, planId, attempt: i, of: max, willRetry: !isLast, status: answer.status, code: answer.code, error: answer.error,
    });
    if (isLast) break;
    // Linear backoff (base, 2×base, …) — short by design: this runs off the
    // register path, and the reconcile sweep is the long retry loop.
    await sleep(baseMs * i);
  }
  return { answer, attempts };
}

/** Clear a pending marker, logging (not throwing) a failure. */
async function clearMarkerQuietly(orgId: string, why: string): Promise<void> {
  await authService.clearPendingBillingPlan(orgId).catch((err) => {
    logger.warn(`Failed to clear pending-billing marker after ${why} (non-fatal)`, { orgId, error: errorMessage(err) });
  });
}

/** A subscription now exists: drop any refusal record left from an earlier signup attempt. */
async function clearRefusalQuietly(orgId: string): Promise<void> {
  await authService.clearBillingSetupRefused(orgId).catch((err) => {
    logger.warn('Failed to clear the billing-setup refusal record (non-fatal)', { orgId, error: errorMessage(err) });
  });
}

/**
 * A permanent refusal: record it on the org (Usage & billing's "choose a plan"
 * prompt) and tell its admins. Best-effort — the refusal is already logged,
 * audited and counted.
 */
async function recordRefusal(orgId: string, planId: string, reason: string): Promise<void> {
  await authService.recordBillingSetupRefused(orgId, reason).catch((err) => {
    logger.warn('Failed to record the billing-setup refusal on the org (non-fatal)', { orgId, error: errorMessage(err) });
  });
  await notifyBillingSetupRefused(orgId, { planId, reason });
}

/**
 * Why `orgId` is never billed by signup provisioning, or null when it is.
 * `isTeam` is passed when the caller already knows it (the reconcile listing).
 */
async function neverBilled(orgId: string, isTeam?: boolean): Promise<NeverBilled | null> {
  if (isSystemOrgId(orgId)) return 'system_org';
  if (config.billing.provider === 'aws-marketplace') return 'marketplace';
  if (isTeam ?? await authService.isTeamOrg(orgId)) return 'team_org';
  return null;
}

const NEVER_BILLED_REASON: Record<NeverBilled, string> = {
  system_org: 'the system org is never billed',
  team_org: 'a team is billed through its parent org',
  marketplace: 'entitlements come from AWS Marketplace on this deployment',
};

/**
 * Provision a billing subscription for a NEWLY registered org (fire-and-forget).
 * On a retryable failure, persist the durable pending marker so the reconcile
 * pass retries it. NEVER throws — registration must succeed regardless of
 * billing availability.
 */
export async function provisionBillingSubscription(orgId: string, planId: string): Promise<void> {
  // Defense in depth alongside the controller's gate: with billing disabled
  // there is nothing to provision or reconcile against, so no marker either.
  if (!config.billing.enabled) return;
  const skip = await neverBilled(orgId).catch(() => null);
  if (skip) {
    logger.info(`Billing provisioning skipped: ${NEVER_BILLED_REASON[skip]}`, { orgId, planId });
    if (skip !== 'system_org') incCounter('platform_billing_provision_total', { outcome: skip });
    return;
  }

  const firstAttemptAt = new Date();
  const { answer, attempts } = await attemptWithRetry(orgId, planId, billingIdempotencyKey(orgId, planId, firstAttemptAt));

  if (answer.kind === 'created' || answer.kind === 'already_subscribed') {
    // Clear any pre-existing marker (a reconcile pass could have raced the
    // original signup) and any stale refusal record.
    await clearMarkerQuietly(orgId, 'success');
    await clearRefusalQuietly(orgId);
    const result = answer.kind === 'created' ? 'created' : 'already_subscribed';
    logger.info(result === 'created' ? 'Billing subscription created for new org' : 'Billing subscription already exists for new org', { orgId, planId });
    incCounter('platform_billing_provision_total', { outcome: result === 'created' ? 'success' : 'already_subscribed' });
    auditProvision(orgId, planId, 'signup', result);
    return;
  }

  if (answer.kind === 'refused') {
    // Billing refused for a reason a retry cannot change. No marker: it would
    // only be retried forever. One error, audited; the org and its admins told.
    const reason = refusalReason(answer);
    logger.error('Billing refused the subscription for a new org; not retrying', { orgId, planId, status: answer.status, code: answer.code });
    incCounter('platform_billing_provision_total', { outcome: 'refused' });
    auditProvision(orgId, planId, 'signup', 'refused');
    await recordRefusal(orgId, planId, reason);
    return;
  }

  if (answer.kind === 'auth_error') {
    // The platform's own credential for billing is wrong — never the org's
    // refusal. Keep the intent; the reconcile pass retries once it is fixed.
    logger.error('Billing rejected the platform\'s service credential; the org is marked for reconcile', {
      orgId, planId, status: answer.status, code: answer.code,
    });
    incCounter('platform_billing_provision_total', { outcome: 'auth_error' });
  } else if (answer.kind === 'plan_not_found') {
    logger.warn('Billing has no such plan yet; the org is marked for reconcile', { orgId, planId, status: answer.status, code: answer.code });
  }

  // Fail-open on the registration response, but never silently lose the paid
  // intent: persist the durable marker for the reconcile pass to pick up.
  try {
    await authService.setPendingBillingPlan(orgId, planId, { firstAttemptAt, attempts });
    logger.warn('Billing bootstrap deferred; persisted pending marker for reconcile', { orgId, planId, attempts });
    if (answer.kind !== 'auth_error') incCounter('platform_billing_provision_total', { outcome: 'deferred' });
    auditProvision(orgId, planId, 'signup', 'deferred');
  } catch (err) {
    // Even the marker write failed (Mongo blip) — surface loudly; the org is now
    // at risk of the silent-developer-tier gap. Still non-fatal to registration.
    logger.error('Billing bootstrap AND pending-marker persistence failed', { orgId, planId, error: errorMessage(err) });
    incCounter('platform_billing_provision_total', { outcome: 'lost' });
    auditProvision(orgId, planId, 'signup', 'lost');
  }
}

/**
 * Create the alerted outcome series at 0. The counters are otherwise created
 * on first use, and `increase()` cannot see a series' FIRST sample as an
 * increase — so a replica's first refusal or credential error (usually its only
 * one: both are rare) would never fire BillingProvisionRefused or
 * BillingAuthMisconfigured. Called once at boot.
 */
export function seedBillingProvisionMetrics(): void {
  for (const name of ['platform_billing_provision_total', 'platform_billing_reconcile_total']) {
    for (const outcome of ['refused', 'auth_error']) incCounter(name, { outcome }, 0);
  }
}

/** Publish the pending-marker count and the oldest marker's age (0 when none). */
async function publishPendingGauges(): Promise<void> {
  const { count, oldestFirstAttemptAt } = await authService.pendingBillingStats();
  setGauge('platform_billing_pending_count', {}, count);
  const age = oldestFirstAttemptAt ? Math.max(0, Math.floor((Date.now() - oldestFirstAttemptAt.getTime()) / 1000)) : 0;
  setGauge('platform_billing_pending_oldest_age_seconds', {}, age);
}

/**
 * Reconcile pass: retry the billing bootstrap for every org carrying a pending
 * marker and resolve it. Runs as the leader-locked `billing-reconcile` sweep —
 * once at start, then every interval. Idempotent + cheap on the common no-op.
 *
 * BOUNDED + jittered so a pass can't overlap the next interval:
 *  - process at most `reconcileBatchSize` orgs (oldest first attempt first);
 *    leftovers roll to the next pass;
 *  - a SINGLE billing POST per org per pass — the interval IS the retry loop;
 *  - small random per-org jitter against a synchronized retry thundering-herd.
 *
 * Publishes the pending gauges after every pass (BillingReconcileStuck).
 */
export async function reconcilePendingBillingSubscriptions(): Promise<BillingReconcileSummary> {
  const summary: BillingReconcileSummary = { scanned: 0, reconciled: 0, refused: 0, cleared: 0, stillPending: 0 };
  if (!config.billing.enabled) return summary;

  const pending = await authService.listPendingBillingOrgs(config.billing.reconcileBatchSize);
  summary.scanned = pending.length;

  const jitterMax = Math.max(0, config.billing.reconcileJitterMs);
  for (const { orgId, planId, firstAttemptAt, isTeam } of pending) {
    const skip = await neverBilled(orgId, isTeam);
    if (skip) {
      await authService.clearPendingBillingPlan(orgId);
      summary.cleared += 1;
      incCounter('platform_billing_reconcile_total', { outcome: skip });
      logger.info(`Cleared a pending-billing marker: ${NEVER_BILLED_REASON[skip]}`, { orgId, planId });
      auditProvision(orgId, planId, 'reconcile', skip);
      continue;
    }

    if (jitterMax > 0) await sleep(Math.floor(Math.random() * jitterMax));

    let answer = await postSubscription(orgId, planId, billingIdempotencyKey(orgId, planId, firstAttemptAt));
    // A plan billing doesn't know is retried for a window from the FIRST
    // attempt (a catalog still seeding, a plan being renamed), then refused.
    if (answer.kind === 'plan_not_found' && Date.now() - firstAttemptAt.getTime() >= config.billing.planNotFoundRetryMs) {
      answer = { kind: 'refused', status: answer.status, code: answer.code };
    }

    // Only resolutions are audited: a still-pending org is retried every
    // interval, and a row per retry would bury the one that matters.
    if (answer.kind === 'created' || answer.kind === 'already_subscribed') {
      await authService.clearPendingBillingPlan(orgId);
      await clearRefusalQuietly(orgId);
      summary.reconciled += 1;
      const created = answer.kind === 'created';
      incCounter('platform_billing_reconcile_total', { outcome: created ? 'success' : 'already_subscribed' });
      logger.info(created ? 'Reconciled pending billing subscription' : 'Reconciled pending billing subscription (already subscribed)', { orgId, planId });
      auditProvision(orgId, planId, 'reconcile', created ? 'created' : 'already_subscribed');
      continue;
    }

    if (answer.kind === 'refused') {
      // A refusal no retry can change: stop retrying, once and loudly.
      await authService.clearPendingBillingPlan(orgId);
      summary.refused += 1;
      incCounter('platform_billing_reconcile_total', { outcome: 'refused' });
      logger.error('Billing refused a pending subscription; marker cleared, not retrying', {
        orgId, planId, status: answer.status, code: answer.code,
      });
      auditProvision(orgId, planId, 'reconcile', 'refused');
      await recordRefusal(orgId, planId, refusalReason(answer));
      continue;
    }

    // Still pending: billing unavailable, misconfigured, or a plan not found yet.
    summary.stillPending += 1;
    await authService.recordPendingBillingAttempt(orgId).catch((err) => {
      logger.warn('Failed to count a pending-billing attempt (non-fatal)', { orgId, error: errorMessage(err) });
    });
    if (answer.kind === 'auth_error') {
      incCounter('platform_billing_reconcile_total', { outcome: 'auth_error' });
      logger.error('Billing rejected the platform\'s service credential; marker kept', {
        orgId, planId, status: answer.status, code: answer.code,
      });
      continue;
    }
    incCounter('platform_billing_reconcile_total', { outcome: 'still_pending' });
    logger.warn('Billing reconcile attempt failed', {
      orgId,
      planId,
      status: answer.status,
      code: answer.code,
      error: answer.kind === 'transient' ? answer.error : 'Billing has no such plan yet',
    });
  }

  await publishPendingGauges().catch((err) => {
    logger.warn('Failed to publish the pending-billing gauges (non-fatal)', { error: errorMessage(err) });
  });
  if (summary.scanned > 0) logger.info('Billing reconcile pass complete', summary);
  return summary;
}
