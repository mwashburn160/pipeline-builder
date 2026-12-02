// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Paid-signup billing provisioning + reconcile.
 *
 * Closes the fail-open gap where a customer who selected a paid plan at signup
 * would end up PERMANENTLY developer-tier with no subscription if billing was
 * unavailable at that moment — a fire-and-forget POST that only warns on failure
 * loses the intent for good.
 *
 * Flow:
 *   1. {@link provisionBillingSubscription} — called fire-and-forget from the
 *      register controller. POSTs the subscription with a couple of short-backoff
 *      retries; on persistent failure it persists a DURABLE marker on the org
 *      (`pendingBillingPlanId`) instead of losing the intent. Never throws —
 *      registration success is independent of billing latency.
 *   2. {@link reconcilePendingBillingSubscriptions} — a lightweight pass (boot
 *      drain + periodic interval, wired in index.ts)
 *      that re-attempts every marked org and clears the marker on success.
 *
 * The org's `tier` is NEVER granted locally here — it stays developer until
 * billing actually provisions the subscription (no free-paid-tier). The marker
 * only guarantees the provisioning eventually happens (or is operator-visible).
 *
 * Billing's answer is classified ({@link classifyAnswer}) so a request that can
 * never succeed is not retried forever:
 *  - 2xx → created;
 *  - 409 DUPLICATE_ENTRY ("already has a subscription") → already subscribed,
 *    the goal state — success;
 *  - 408, 429, 5xx, or no answer (unreachable, timeout) → transient: retry, and
 *    keep (or set) the marker;
 *  - any other 4xx (404 plan not found, 400 validation, 409 CONFLICT for a
 *    Marketplace-billed deployment, 401/403) → refused, permanently: no marker,
 *    one error log, audited and counted as `refused`.
 * The system org is never billed: it is skipped at signup, and a marker on it
 * is cleared without calling billing.
 */

import { createLogger, createSafeClient, getServiceAuthHeader, errorMessage, isSystemOrgId, sleep, SYSTEM_ACTOR_ID, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import { authService } from './auth-service.js';
import { config } from '../config/index.js';
import { recordAuditEvent } from '../helpers/audit.js';
import { incCounter } from '../observability/metrics.js';

const logger = createLogger('billing-provision');

/**
 * A provisioning result, as audited. `created` (a subscription now exists),
 * `already_subscribed` (billing already held one — the goal state), `deferred`
 * (marked for reconcile), `refused` (billing refused it permanently — no
 * retry; an operator must look), `lost` (not even the marker landed), or
 * `system_org` (a marker on the system org was cleared: it is never billed).
 */
type ProvisionResult = 'created' | 'already_subscribed' | 'deferred' | 'refused' | 'lost' | 'system_org';

/** The results that leave the org in a good state (audited `outcome: 'success'`). */
const SUCCESS_RESULTS: ReadonlySet<ProvisionResult> = new Set(['created', 'already_subscribed', 'system_org']);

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
  /** Markers cleared without calling billing (the system org). */
  cleared: number;
  /** Markers left for the next pass (billing unavailable). */
  stillPending: number;
}

/** Billing's answer to one create POST, classified. */
type BillingAnswer =
  | { kind: 'created' }
  | { kind: 'already_subscribed'; status: number; code: string | undefined }
  | { kind: 'refused'; status: number; code: string | undefined }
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
  if (isTransientStatus(status) || status < 400) return { kind: 'transient', status, code, error: `Billing service returned ${status}` };
  return { kind: 'refused', status, code };
}

/**
 * Single billing subscription POST (no retry), classified ({@link classifyAnswer}).
 * Never throws: `createSafeClient` resolves `null` on a transport failure
 * (timeout, refused, open circuit) and an HTTP error with its status.
 */
async function postSubscription(orgId: string, planId: string): Promise<BillingAnswer> {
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
      // claims — so without this it 403s every time and the paid-signup intent only
      // ever lands in the pending marker. Same least-priv capability-claim pattern
      // the plugin service uses for `plugins:write`; the route's admin-assurance
      // gate is `machines: 'allow'`, so a service principal clears it.
      'authorization': getServiceAuthHeader({ serviceName: 'platform', orgId, role: 'member', permissions: ['billing:manage'] }),
    },
  });
  return classifyAnswer(res);
}

/**
 * Attempt the billing POST, retrying only TRANSIENT answers with a short linear
 * backoff. Returns the last answer: created / already subscribed / refused stop
 * at once; a transient one is returned once the attempts are exhausted. Never throws.
 */
async function attemptWithRetry(orgId: string, planId: string): Promise<BillingAnswer> {
  const attempts = Math.max(1, config.billing.provisionRetryAttempts);
  const baseMs = Math.max(0, config.billing.provisionRetryBaseMs);

  let answer: BillingAnswer = { kind: 'transient', status: undefined, code: undefined, error: 'not attempted' };
  for (let i = 1; i <= attempts; i += 1) {
    answer = await postSubscription(orgId, planId);
    if (answer.kind !== 'transient') return answer;
    const isLast = i === attempts;
    logger.warn('Billing subscription attempt failed', {
      orgId,
      planId,
      attempt: i,
      of: attempts,
      willRetry: !isLast,
      status: answer.status,
      code: answer.code,
      error: answer.error,
    });
    if (isLast) break;
    // Linear backoff (base, 2×base, …) — short by design so a healthy billing
    // that briefly blipped is picked up on the next attempt without stalling
    // the caller (this runs fire-and-forget off the register path).
    await sleep(baseMs * i);
  }
  return answer;
}

/** Clear a pending marker, logging (not throwing) a failure. */
async function clearMarkerQuietly(orgId: string, why: string): Promise<void> {
  await authService.clearPendingBillingPlan(orgId).catch((err) => {
    logger.warn(`Failed to clear pending-billing marker after ${why} (non-fatal)`, { orgId, error: errorMessage(err) });
  });
}

/**
 * Provision a billing subscription for a NEWLY registered org (fire-and-forget).
 * On persistent failure, persist the durable pending marker so the reconcile
 * pass retries it. NEVER throws — registration must succeed regardless of
 * billing availability.
 *
 * Caller is responsible for the `config.billing.enabled` gate: when billing is
 * disabled there is nothing to reconcile to, so no marker is set (today's
 * behavior is preserved).
 */
export async function provisionBillingSubscription(orgId: string, planId: string): Promise<void> {
  // Defense in depth alongside the controller's gate: when billing is disabled
  // there is no service to provision or reconcile against, so we must NOT set a
  // marker (it would never clear). Preserves today's billing-off behavior.
  if (!config.billing.enabled) return;
  // The system org is the platform operator, never a billed customer (the
  // register controller skips it too — this is the defence in depth).
  if (isSystemOrgId(orgId)) {
    logger.info('Billing provisioning skipped: the system org is never billed', { orgId });
    return;
  }

  const answer = await attemptWithRetry(orgId, planId);

  if (answer.kind === 'created' || answer.kind === 'already_subscribed') {
    // Clear any pre-existing marker (defensive: a reconcile pass could have
    // raced the original signup, or an earlier attempt already marked it).
    await clearMarkerQuietly(orgId, 'success');
    if (answer.kind === 'created') {
      logger.info('Billing subscription created for new org', { orgId, planId });
      incCounter('platform_billing_provision_total', { outcome: 'success' });
      auditProvision(orgId, planId, 'signup', 'created');
    } else {
      logger.info('Billing subscription already exists for new org', { orgId, planId });
      incCounter('platform_billing_provision_total', { outcome: 'already_subscribed' });
      auditProvision(orgId, planId, 'signup', 'already_subscribed');
    }
    return;
  }

  if (answer.kind === 'refused') {
    // Billing refused for a reason a retry cannot change (plan not found, a
    // Marketplace-billed deployment, …). No marker: it would only be retried
    // forever. One error, audited, so an operator sees it once.
    logger.error('Billing refused the subscription for a new org; not retrying', {
      orgId, planId, status: answer.status, code: answer.code,
    });
    incCounter('platform_billing_provision_total', { outcome: 'refused' });
    auditProvision(orgId, planId, 'signup', 'refused');
    return;
  }

  // Fail-open on the registration response, but never silently lose the paid
  // intent: persist the durable marker for the reconcile pass to pick up.
  try {
    await authService.setPendingBillingPlan(orgId, planId);
    logger.warn('Billing bootstrap failed; persisted pending marker for reconcile', { orgId, planId });
    incCounter('platform_billing_provision_total', { outcome: 'deferred' });
    auditProvision(orgId, planId, 'signup', 'deferred');
  } catch (err) {
    // Even the marker write failed (Mongo blip) — surface loudly; the org is now
    // at risk of the silent-developer-tier gap. Still non-fatal to registration.
    logger.error('Billing bootstrap AND pending-marker persistence failed', {
      orgId, planId, error: errorMessage(err),
    });
    incCounter('platform_billing_provision_total', { outcome: 'lost' });
    auditProvision(orgId, planId, 'signup', 'lost');
  }
}

/**
 * Reconcile pass: retry the billing bootstrap for every org carrying a pending
 * marker, clearing the marker on success. Runs at boot + on a guarded interval
 * (index.ts). Idempotent + cheap on the common no-op (no marked orgs).
 *
 * BOUNDED + jittered so a pass can't overlap the next interval:
 *  - process at most `reconcileBatchSize` orgs (oldest marker first); leftovers
 *    roll to the next pass;
 *  - a SINGLE billing POST attempt per org per pass — the interval IS the retry
 *    loop, so no in-loop backoff sleep serializes the batch;
 *  - small random per-org jitter to avoid a synchronized retry thundering-herd
 *    against a billing service recovering from a fleet-wide outage.
 *
 * No-ops when billing is disabled (nothing to reconcile to).
 */
export async function reconcilePendingBillingSubscriptions(): Promise<BillingReconcileSummary> {
  const empty: BillingReconcileSummary = { scanned: 0, reconciled: 0, refused: 0, cleared: 0, stillPending: 0 };
  if (!config.billing.enabled) return empty;

  const pending = await authService.listPendingBillingOrgs(config.billing.reconcileBatchSize);
  if (pending.length === 0) return empty;

  const jitterMax = Math.max(0, config.billing.reconcileJitterMs);
  let reconciled = 0;
  let refused = 0;
  let cleared = 0;
  for (const { orgId, planId } of pending) {
    // The system org is never billed: a marker on it can only have come from
    // its own registration, and retrying it would fail forever. Clear it
    // without calling billing.
    if (isSystemOrgId(orgId)) {
      await authService.clearPendingBillingPlan(orgId);
      cleared += 1;
      incCounter('platform_billing_reconcile_total', { outcome: 'system_org' });
      logger.info('Cleared the pending-billing marker on the system org: it is never billed', { orgId, planId });
      auditProvision(orgId, planId, 'reconcile', 'system_org');
      continue;
    }

    // Single attempt per org per pass: the periodic interval is the retry loop,
    // so we do NOT sleep/backoff inside the pass (that serialized the batch and
    // let a pass overlap the next interval). A jittered pause de-synchronizes the
    // per-org POSTs so a recovering billing service isn't hit by a thundering herd.
    if (jitterMax > 0) await sleep(Math.floor(Math.random() * jitterMax));

    const answer = await postSubscription(orgId, planId);

    // Only resolutions are audited: a still-pending org is retried every
    // interval, and a row per retry would bury the one that matters.
    if (answer.kind === 'created') {
      await authService.clearPendingBillingPlan(orgId);
      reconciled += 1;
      incCounter('platform_billing_reconcile_total', { outcome: 'success' });
      logger.info('Reconciled pending billing subscription', { orgId, planId });
      auditProvision(orgId, planId, 'reconcile', 'created');
    } else if (answer.kind === 'already_subscribed') {
      await authService.clearPendingBillingPlan(orgId);
      reconciled += 1;
      incCounter('platform_billing_reconcile_total', { outcome: 'already_subscribed' });
      logger.info('Reconciled pending billing subscription (already subscribed)', { orgId, planId });
      auditProvision(orgId, planId, 'reconcile', 'already_subscribed');
    } else if (answer.kind === 'refused') {
      // A refusal no retry can change: stop retrying, once and loudly.
      await authService.clearPendingBillingPlan(orgId);
      refused += 1;
      incCounter('platform_billing_reconcile_total', { outcome: 'refused' });
      logger.error('Billing refused a pending subscription; marker cleared, not retrying', {
        orgId, planId, status: answer.status, code: answer.code,
      });
      auditProvision(orgId, planId, 'reconcile', 'refused');
    } else {
      logger.warn('Billing reconcile attempt failed', {
        orgId, planId, status: answer.status, code: answer.code, error: answer.error,
      });
      incCounter('platform_billing_reconcile_total', { outcome: 'still_pending' });
      logger.warn('Billing reconcile still pending (billing unavailable)', { orgId, planId });
    }
  }

  const summary: BillingReconcileSummary = {
    scanned: pending.length,
    reconciled,
    refused,
    cleared,
    stillPending: pending.length - reconciled - refused - cleared,
  };
  logger.info('Billing reconcile pass complete', summary);
  return summary;
}
