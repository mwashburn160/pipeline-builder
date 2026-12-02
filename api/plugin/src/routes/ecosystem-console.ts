// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * SYSTEM-ORG ecosystem governance routes — the Ecosystem console's API
 * (docs/plugin-publishing.md).
 * Mounted at `/plugins/ecosystem`. EVERY route runs `requireSystemOrgPermission`
 * (active org = the system org + the permission + an aal2 session); the
 * route-coverage governance check fails any that doesn't.
 *
 * Step-up: suspensions, yanks, rule changes, a vulnerability rescan Run now and every
 * `publishers:verify` action. Deciding a request needs step-up only for the
 * sensitive kinds (yank, transfer, claim, profile change, Verified,
 * moderation) — `stepUpForSensitiveRequest` looks the kind up first.
 */

import { actorId, attachmentDisposition, audited, ErrorCode, requireSystemOrgPermission, requireStepUp, sendSuccess, STEP_UP_REQUEST_KINDS } from '@pipeline-builder/api-core';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';

import { bodyFrom, ecosystemRoute, param } from './ecosystem-route.js';
import {
  AdvisoryCreateBody, AdvisoryPatchBody, DecisionNoteBody, ListingStateBody, OptionalReasonBody, PublisherTierBody, ReasonBody, RejectBody,
  ReservedNameBody, ReviewNoteBody, ReviewReasonBody, RuleApproveBody, RuleCreateBody, RulePatchBody, SetDeprecationBody,
} from './ecosystem-schemas.js';
import { RescanRequestRefused, requestRescan, rescanStatus } from '../queue/vuln-rescan.js';
import {
  consoleAdvisories, createModeratorDraft, editDraft, withdrawAdvisory,
} from '../services/ecosystem/advisories.js';
import { ecosystemAudit } from '../services/ecosystem/audit.js';
import {
  approveRuleChange, asQueueItem, createRule, deleteReserved, deleteRule, listListings, listPublishers, listReserved, listRules, overview, putReserved,
  queue, requestDetail, resignAll, setListingState, setPublisherTier, suspendPublisher, unsuspendPublisher, unyankVersion, updateRule, yankVersion,
} from '../services/ecosystem/console.js';
import { EcosystemError } from '../services/ecosystem/context.js';
import { approve, reject, secondApprove, type DecisionResult } from '../services/ecosystem/decisions.js';
import { recordDecision } from '../services/ecosystem/metrics.js';
import { holdReview, releaseReview, removeReply, removeReview, reviewQueue, reviewQueueCounts } from '../services/ecosystem/review-moderation.js';
import { requests } from '../services/ecosystem/store.js';
import { submissionSbom, submissionScan } from '../services/ecosystem/submission-moderation.js';
import { setListedVersionDeprecation } from '../services/ecosystem/version-deprecation.js';
import { listedVersionsNeedingAttention } from '../services/plugin-vuln-posture.js';

/**
 * Require a step-up when the request being decided is of a sensitive kind —
 * and when its kind can't be read (a failed lookup fails closed: it steps up
 * rather than let a sensitive decision through without one). An unknown id
 * needs none; the decision itself 404s.
 */
async function stepUpForSensitiveRequest(req: Request, res: Response, next: NextFunction): Promise<void> {
  let unreadable = false;
  const r = await requests.byId(String(req.params.id ?? '')).catch(() => { unreadable = true; return null; });
  if (unreadable || (r && STEP_UP_REQUEST_KINDS.includes(r.kind))) {
    await (requireStepUp as (q: Request, s: Response, n: NextFunction) => Promise<void>)(req, res, next);
    return;
  }
  next();
}

/**
 * What a decision answers besides the request: whether its execution finished,
 * and if not why (`executing`: still publishing, or retrying after `error`) —
 * so the console can say "retrying" instead of "carried out".
 */
function decisionBody(out: DecisionResult): Omit<DecisionResult, 'request'> {
  return {
    executed: out.executed,
    ...(out.executing ? { executing: out.executing } : {}),
    ...(out.error ? { error: out.error } : {}),
  };
}

/** The decision's optional note (trimmed, capped; null when blank). */
const noteOf = (req: Request): string | null => bodyFrom(req, DecisionNoteBody).note;

/** Build the console router. */
export function createEcosystemConsoleRoutes(): Router {
  const router = Router();
  const any = requireSystemOrgPermission('plugins:moderate', 'publishers:verify');
  const moderate = requireSystemOrgPermission('plugins:moderate');
  const verify = requireSystemOrgPermission('publishers:verify');
  const stepUp = requireStepUp as RequestHandler;
  const a = (...actions: string[]) => audited(...actions) as RequestHandler;

  // -- Overview + queue ------------------------------------------------------
  router.get('/overview', ...any, ecosystemRoute(async ({ res }) => {
    sendSuccess(res, 200, { ...(await overview()), reviews: await reviewQueueCounts() });
  }));

  router.get('/requests', ...any, ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await queue(caller, req.query as Record<string, unknown>));
  }));

  router.get('/requests/:id', ...any, ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await requestDetail(caller, param(req, 'id')));
  }));

  // An anonymous submission's quarantined build: its signed SBOM, and a
  // grype report run now over it — the evidence behind the gate report.
  // Both are file downloads (the console's download buttons).
  router.get('/requests/:id/submission-sbom', ...moderate, ecosystemRoute(async ({ req, res }) => {
    const id = param(req, 'id');
    const sbom = await submissionSbom(id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', attachmentDisposition(`submission-${id}.spdx.json`));
    res.status(200).type('application/spdx+json').send(JSON.stringify(sbom));
  }));

  router.get('/requests/:id/submission-scan', ...moderate, ecosystemRoute(async ({ req, res }) => {
    const id = param(req, 'id');
    const scan = await submissionScan(id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', attachmentDisposition(`submission-${id}-scan.json`));
    res.status(200).type('application/json').send(JSON.stringify(scan));
  }));

  router.post('/requests/:id/approve', ...any, stepUpForSensitiveRequest as RequestHandler,
    a('plugin.request.approve', 'plugin.listing.publish', 'plugin.listing.update', 'plugin.listing.unpause', 'plugin.version.yank',
      'publisher.verify.approve', 'publisher.tier.change', 'publisher.transfer.approve', 'publisher.profile-change.approve', 'plugin.advisory.publish',
      'plugin.submission.claim'),
    ecosystemRoute(async ({ req, res, caller }) => {
      const out = await approve(caller, param(req, 'id'), noteOf(req));
      // Parked for a second approver, or approved (whether or not its execution
      // has finished — a publish still running or retrying is still an approval).
      recordDecision(out.request, out.request.status === 'pending_second_approval' ? 'first_approval' : 'approved');
      sendSuccess(res, 200, { request: await asQueueItem(caller, out.request), ...decisionBody(out) });
    }));

  router.post('/requests/:id/second-approve', ...any, stepUpForSensitiveRequest as RequestHandler,
    a('plugin.request.second-approve', 'plugin.listing.publish', 'plugin.version.unyank', 'publisher.unsuspend', 'publisher.tier.change', 'plugin.listing.state.change',
      'plugin.submission.approve'),
    ecosystemRoute(async ({ req, res, caller }) => {
      const out = await secondApprove(caller, param(req, 'id'), noteOf(req));
      recordDecision(out.request, 'second_approval');
      sendSuccess(res, 200, { request: await asQueueItem(caller, out.request), ...decisionBody(out) });
    }));

  router.post('/requests/:id/reject', ...any, a('plugin.request.reject', 'publisher.verify.reject', 'publisher.transfer.reject', 'publisher.profile-change.reject',
    'plugin.submission.reject'),
  ecosystemRoute(async ({ req, res, caller }) => {
    const { reason } = bodyFrom(req, RejectBody);
    const rejected = await reject(caller, param(req, 'id'), reason);
    recordDecision(rejected, 'rejected');
    sendSuccess(res, 200, { request: await asQueueItem(caller, rejected) });
  }));

  // -- Publishers ------------------------------------------------------------
  router.get('/publishers', ...any, ecosystemRoute(async ({ req, res }) => {
    sendSuccess(res, 200, { publishers: await listPublishers(req.query as Record<string, unknown>) });
  }));

  router.post('/publishers/:id/suspend', ...verify, stepUp, a('publisher.suspend'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await suspendPublisher(caller, param(req, 'id'), bodyFrom(req, ReasonBody)));
  }));

  router.post('/publishers/:id/unsuspend', ...verify, stepUp, a('plugin.request.submit', 'plugin.request.approve'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, { request: await unsuspendPublisher(caller, param(req, 'id'), bodyFrom(req, OptionalReasonBody)) });
  }));

  router.post('/publishers/:id/tier', ...verify, stepUp, a('publisher.tier.change', 'plugin.request.submit', 'plugin.request.approve'),
    ecosystemRoute(async ({ req, res, caller }) => {
      sendSuccess(res, 200, await setPublisherTier(caller, param(req, 'id'), bodyFrom(req, PublisherTierBody)));
    }));

  // -- Listings --------------------------------------------------------------
  router.get('/listings', ...moderate, ecosystemRoute(async ({ req, res }) => {
    sendSuccess(res, 200, { listings: await listListings(req.query as Record<string, unknown>) });
  }));

  router.post('/listings/:id/state', ...moderate, stepUp, a('plugin.listing.state.change', 'plugin.request.submit', 'plugin.request.approve'),
    ecosystemRoute(async ({ req, res, caller }) => {
      sendSuccess(res, 200, await setListingState(caller, param(req, 'id'), bodyFrom(req, ListingStateBody)));
    }));

  router.post('/listings/:id/versions/:version/yank', ...moderate, stepUp, a('plugin.version.yank'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, { listing: await yankVersion(caller, param(req, 'id'), param(req, 'version'), bodyFrom(req, ReasonBody)) });
  }));

  router.post('/listings/:id/versions/:version/unyank', ...moderate, stepUp, a('plugin.request.submit', 'plugin.request.approve'),
    ecosystemRoute(async ({ req, res, caller }) => {
      sendSuccess(res, 200, { request: await unyankVersion(caller, param(req, 'id'), param(req, 'version'), bodyFrom(req, ReasonBody)) });
    }));

  router.post('/listings/:id/versions/:version/deprecate', ...moderate, stepUp, a('plugin.version.deprecate'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, { listing: await setListedVersionDeprecation(caller, param(req, 'id'), param(req, 'version'), bodyFrom(req, SetDeprecationBody)) });
  }));

  // -- Security advisories — publishing a draft = approving its `advisory` request.
  router.get('/advisories', ...moderate, ecosystemRoute(async ({ req, res }) => {
    sendSuccess(res, 200, { advisories: await consoleAdvisories(req.query as Record<string, unknown>) });
  }));

  router.post('/advisories', ...moderate, stepUp, a('plugin.advisory.create'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 201, await createModeratorDraft(caller, bodyFrom(req, AdvisoryCreateBody)));
  }));

  router.patch('/advisories/:id', ...moderate, stepUp, a('plugin.advisory.update'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, { advisory: await editDraft(caller, param(req, 'id'), bodyFrom(req, AdvisoryPatchBody)) });
  }));

  router.post('/advisories/:id/withdraw', ...moderate, stepUp, a('plugin.advisory.withdraw'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, { advisory: await withdrawAdvisory(caller, param(req, 'id'), bodyFrom(req, ReasonBody)) });
  }));

  // Re-sign every public/* image (after a plugin-signing key rotation).
  // -- The scheduled vulnerability rescan --------------------------------------
  // Its schedule, the run in progress, a pending Run now and the last 10 runs.
  router.get('/vuln-rescan', ...moderate, ecosystemRoute(async ({ res }) => {
    sendSuccess(res, 200, await rescanStatus());
  }));
  // Run now: the next minutely tick starts a manual pass (queued once behind a
  // running one). At most one per 15 minutes fleet-wide → 429 with when the
  // next is allowed; 409 while PLUGIN_RESCAN_ENABLED=false.
  router.post('/vuln-rescan/run', ...moderate, stepUp, a('plugin.vuln.rescan.requested'), ecosystemRoute(async ({ res, caller }) => {
    let out: Awaited<ReturnType<typeof requestRescan>>;
    try {
      out = await requestRescan(caller.userId);
    } catch (err) {
      if (err instanceof RescanRequestRefused) {
        throw new EcosystemError(err.code === 'throttled' ? ErrorCode.RATE_LIMIT_EXCEEDED : ErrorCode.CONFLICT, err.message,
          err.nextAllowedAt ? { nextAllowedAt: err.nextAllowedAt.toISOString() } : undefined);
      }
      throw err;
    }
    ecosystemAudit({ action: 'plugin.vuln.rescan.requested', actor: actorId({ userId: caller.userId }), targetType: 'vuln-rescan', targetId: 'fleet', details: { runningNow: out.runningNow } });
    sendSuccess(res, 202, out);
  }));

  router.post('/resign', ...moderate, stepUp, a('registry.image.resign'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await resignAll(caller, bodyFrom(req, ReasonBody)));
  }));

  // -- Auto-approval rules ---------------------------------------------------
  router.get('/rules', ...moderate, ecosystemRoute(async ({ res }) => { sendSuccess(res, 200, { rules: await listRules() }); }));

  router.post('/rules', ...moderate, stepUp, a('ecosystem.auto-approval-rule.create'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 201, { rule: await createRule(caller, bodyFrom(req, RuleCreateBody)) });
  }));

  router.patch('/rules/:id', ...moderate, stepUp, a('ecosystem.auto-approval-rule.update'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, { rule: await updateRule(caller, param(req, 'id'), bodyFrom(req, RulePatchBody)) });
  }));

  router.post('/rules/:id/approve-change', ...moderate, stepUp, a('ecosystem.auto-approval-rule.update'), ecosystemRoute(async ({ req, res, caller }) => {
    // `{ requestedAt }`: the pending change the approver reviewed (409 if it was replaced since).
    sendSuccess(res, 200, { rule: await approveRuleChange(caller, param(req, 'id'), bodyFrom(req, RuleApproveBody).requestedAt) });
  }));

  router.delete('/rules/:id', ...moderate, stepUp, a('ecosystem.auto-approval-rule.delete'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await deleteRule(caller, param(req, 'id')));
  }));

  // -- Review moderation ---------------------------------------------
  router.get('/reviews', ...moderate, ecosystemRoute(async ({ req, res }) => {
    sendSuccess(res, 200, await reviewQueue(req.query as Record<string, unknown>));
  }));

  // hold/release carry NO step-up on purpose: a hold is undone by a release in
  // the same panel, so this pair is reversible triage, and it is the highest
  // volume work on the console. The three writes below DO carry one — none of
  // them has an undo (`removeReview` refuses a review that is already removed,
  // and there is no un-remove route).
  router.post('/reviews/:id/hold', ...moderate, a('plugin.review.hold'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await holdReview(caller, param(req, 'id'), bodyFrom(req, ReviewReasonBody)));
  }));

  router.post('/reviews/:id/release', ...moderate, a('plugin.review.release'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await releaseReview(caller, param(req, 'id'), bodyFrom(req, ReviewNoteBody)));
  }));

  router.post('/reviews/:id/remove', ...moderate, stepUp, a('plugin.review.remove'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await removeReview(caller, param(req, 'id'), bodyFrom(req, ReviewReasonBody)));
  }));

  router.post('/reviews/:id/remove-reply', ...moderate, stepUp, a('plugin.review.reply.delete'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await removeReply(caller, param(req, 'id'), bodyFrom(req, ReviewReasonBody)));
  }));

  // Listed versions a rescan flagged AFTER they were published (oldest flag
  // first), and those whose scan is stale or missing: the listing gate checked
  // them once, at request time, and nothing else puts them back in front of a
  // moderator.
  router.get('/flagged-versions', ...moderate, ecosystemRoute(async ({ res }) => { sendSuccess(res, 200, await listedVersionsNeedingAttention()); }));

  // -- Reserved names --------------------------------------------------------
  // Both writes are step-up gated. DELETE is the one that matters: a reserved
  // name is this deployment's typosquat defence, and freeing one lets the next
  // caller register it.
  router.get('/reserved-names', ...moderate, ecosystemRoute(async ({ res }) => { sendSuccess(res, 200, { names: await listReserved() }); }));

  router.put('/reserved-names/:name', ...moderate, stepUp, a('ecosystem.reserved-name.update'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await putReserved(caller, param(req, 'name'), bodyFrom(req, ReservedNameBody)));
  }));

  router.delete('/reserved-names/:name', ...moderate, stepUp, a('ecosystem.reserved-name.update'), ecosystemRoute(async ({ req, res, caller }) => {
    sendSuccess(res, 200, await deleteReserved(caller, param(req, 'name')));
  }));

  return router;
}
