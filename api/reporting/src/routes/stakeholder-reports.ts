// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Stakeholder reports — the authoring and publishing API.
 *
 * Mounted under `/reports/stakeholder` behind auth + orgId + tenant context +
 * `requireFeature('stakeholder_reports')`. Three permissions divide the surface,
 * and the split is the point:
 *
 *  - `reports:read`   — look at definitions, runs and the distribution list.
 *  - `reports:write` — save, schedule, draft and annotate. Composing a report.
 *  - `reports:publish`  — PUBLISH, and mint the links that let someone without an
 *    account read it. Publishing is the moment internal delivery numbers leave
 *    the platform, which is a different decision from writing them down, so it is
 *    a different permission. A lead can be trusted to build reports without being
 *    trusted to mail them outside the company.
 *
 * The admin-owned policy (`GET/PUT /policy`) sits on `org_settings:write` instead: who
 * a report may be sent to is the organization's call, not the report author's,
 * or a lead could widen their own audience.
 *
 * DELIVERY IS DETACHED FROM THE REQUEST. Publishing marks the run and records the
 * audit event, then hands the run to `deliverAndRecord` (email, in-app,
 * Slack/Teams) WITHOUT awaiting it, so a publish cannot be held open by a mail
 * server; what the delivery did is recorded on the run when it settles, returned
 * as `delivery` by every run view, and a failure notifies the lead. The
 * scheduler's auto-send path delivers the same way, awaited, because it has no
 * caller to keep waiting. A delivery that left anyone out can be re-sent with
 * `POST /runs/:id/redeliver`, which skips everyone who already has it.
 */

import {
  ErrorCode,
  WEEK_STARTS,
  actorId,
  audited,
  clientAbortSignal,
  emitCounter,
  recordAudit,
  requirePermission,
  sendBadRequest,
  sendError,
  sendSuccess,
  getParam,
  validateBody,
  parseReportTimezone,
  parseWeekStart,
  userHasPermission,
} from '@pipeline-builder/api-core';
import { rateLimitByOrg, withRoute } from '@pipeline-builder/api-server';
import {
  stakeholderReportStore,
  getReportTemplate,
  getReportSection,
  REPORT_CADENCES,
  REPORT_SCOPE_KINDS,
  REPORT_TEMPLATES,
  MAX_SHARE_LINK_TTL_DAYS,
  DEFAULT_SHARE_LINK_TTL_DAYS,
  renderReportHtml,
  reportFileName,
  type ReportCadence,
  type ReportDefinition,
  type ReportRecipient,
  type ReportRun,
  type ReportShareLink,
  type ReportTemplate,
} from '@pipeline-builder/pipeline-data';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { resolveOrgSubtree, sendPdf, sendPdfRefusal, shareLinkUrl } from '../helpers/report-helpers.js';
import { retentionOrgIdFor } from '../helpers/retention-cap.js';
import { attachExecutiveSummary } from '../services/report-ai-summary.js';
import {
  deliverAndRecord,
  deliveryIncomplete,
  emailAvailable,
  recordedDelivery,
  sendRecipientConfirmation,
} from '../services/report-delivery.js';
import { reportIdentity } from '../services/report-identity.js';
import { pdfAvailable, renderPdf } from '../services/report-pdf.js';
import { composeRun } from '../services/report-runner.js';
import { nextRunFor } from '../services/report-schedule.js';


/** Section ids a definition may carry. Checked against the live registry. */
const sectionIdSchema = z.string().min(1).max(64).refine((id) => getReportSection(id) !== undefined, {
  message: 'Unknown report section',
});

const scopeSchema = z.object({
  kind: z.enum(REPORT_SCOPE_KINDS),
  projects: z.array(z.string().min(1).max(200)).max(50).optional(),
}).strict().superRefine((scope, ctx) => {
  if (scope.kind === 'projects' && (!scope.projects || scope.projects.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scope.kind "projects" needs at least one project' });
  }
});

const definitionBody = z.object({
  name: z.string().trim().min(1).max(200),
  template: z.enum(REPORT_TEMPLATES),
  /** Omitted ⇒ the template's own section list. */
  sections: z.array(sectionIdSchema).min(1).max(24).optional(),
  cadence: z.enum(REPORT_CADENCES),
  timezone: z.string().min(1).max(64).optional(),
  weekStart: z.enum(WEEK_STARTS).optional(),
  scope: scopeSchema,
  recipients: z.array(z.string().min(1).max(255)).max(50).optional(),
  autoSend: z.boolean().optional(),
}).strict();

const definitionPatch = definitionBody.partial().extend({
  isActive: z.boolean().optional(),
}).strict();

const transferBody = z.object({
  ownerId: z.string().min(1).max(64),
}).strict();

const notesBody = z.object({
  leadNotes: z.string().max(10_000).optional(),
}).strict();

const runBody = z.object({
  /** A specific period (`2026-W38`), or omitted for the last complete one. */
  period: z.string().min(4).max(20).optional(),
  /** Replace an existing run for this period with version N+1. */
  regenerate: z.boolean().optional(),
}).strict();

const linkBody = z.object({
  ttlDays: z.number().int().min(1).max(MAX_SHARE_LINK_TTL_DAYS).optional(),
  redactNames: z.boolean().optional(),
}).strict();

const recipientBody = z.object({
  email: z.string().trim().min(3).max(320).email(),
  displayName: z.string().trim().max(200).optional(),
}).strict();

const policyBody = z.object({
  externalSharing: z.boolean().optional(),
  recipientDomains: z.array(z.string().trim().min(1).max(253)).max(25).nullable().optional(),
  requireApproval: z.boolean().optional(),
  // The org's DEFAULTS for a new report. Validated through the same shared parsers the
  // definition routes use, so an admin cannot set a default that a report would refuse.
  defaultTimezone: z.string().trim().min(1).max(64).nullable().optional(),
  defaultWeekStart: z.string().trim().min(1).max(10).nullable().optional(),
}).strict();

/** The public half of a definition. No internal ids a manager cannot use. */
function definitionView(d: ReportDefinition) {
  return {
    id: d.id,
    name: d.name,
    template: d.template,
    sections: d.sections,
    cadence: d.cadence,
    timezone: d.timezone,
    weekStart: d.weekStart,
    scope: d.scope,
    recipients: d.recipients,
    autoSend: d.autoSend,
    isActive: d.isActive,
    pausedReason: d.pausedReason,
    ownerId: d.ownerId,
    nextRunAt: d.nextRunAt?.toISOString() ?? null,
    lastRunAt: d.lastRunAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
  };
}

function runView(r: ReportRun, opts: { snapshot?: boolean } = {}) {
  return {
    id: r.id,
    definitionId: r.definitionId,
    periodStart: r.periodStart.toISOString(),
    periodEnd: r.periodEnd.toISOString(),
    periodLabel: r.periodLabel,
    version: r.version,
    status: r.status,
    leadNotes: r.leadNotes,
    aiDraft: r.aiDraft,
    failureReason: r.failureReason,
    publishedAt: r.publishedAt?.toISOString() ?? null,
    publishedBy: r.publishedBy,
    supersededBy: r.supersededBy,
    // What delivery actually did — who has it, what failed, in words. Null until
    // the run is published (and on a run whose delivery never started).
    delivery: recordedDelivery(r),
    createdAt: r.createdAt.toISOString(),
    ...(opts.snapshot ? { snapshot: r.snapshot } : {}),
  };
}

/** A link, WITHOUT its token — the token existed once, in the mint response. */
function linkView(l: ReportShareLink) {
  return {
    id: l.id,
    runId: l.runId,
    expiresAt: l.expiresAt.toISOString(),
    revokedAt: l.revokedAt?.toISOString() ?? null,
    redactNames: l.redactNames,
    viewCount: l.viewCount,
    lastViewedAt: l.lastViewedAt?.toISOString() ?? null,
    createdAt: l.createdAt.toISOString(),
  };
}

/**
 * A recipient with its delivery state spelled out. `status` is what the lead
 * needs: a list that shows an address but not that it is unverified is how a
 * report silently reaches nobody.
 */
function recipientView(r: ReportRecipient) {
  const { deliverable, reason } = stakeholderReportStore.deliverability(r);
  return {
    id: r.id,
    email: r.email,
    displayName: r.displayName,
    verified: r.verifiedAt !== null,
    unsubscribed: r.unsubscribedAt !== null,
    bounceCount: r.bounceCount,
    approvedBy: r.approvedBy,
    deliverable,
    ...(reason ? { blockedReason: reason } : {}),
    createdAt: r.createdAt.toISOString(),
  };
}

export function createStakeholderReportRoutes(): Router {
  const router = Router();

  // ── Definitions ────────────────────────────────────────────────────────────

  router.get('/definitions', requirePermission('reports:read'), withRoute(async ({ res, ctx, orgId }) => {
    const definitions = await stakeholderReportStore.listDefinitions(orgId);
    ctx.log('COMPLETED', 'Listed report definitions', { count: definitions.length });
    return sendSuccess(res, 200, { definitions: definitions.map(definitionView) });
  }));

  router.post('/definitions', requirePermission('reports:write'), audited('reporting.report.definition.create'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, definitionBody);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const body = validation.value;

    // The ORG's defaults fill in what the caller did not name, so a report created from
    // the CLI — which has no browser timezone to offer — starts in the zone the org's
    // admin chose rather than in UTC. A report cut in the wrong zone puts Sunday
    // evening's deploys in the wrong week, and nobody notices for a week.
    const policy = await stakeholderReportStore.getReportPolicy(orgId);

    // The shared parsers take a query-shaped bag, so the body field is handed to
    // them under the name they look for — one validator for the report timezone,
    // wherever it arrives from.
    const tz = parseReportTimezone({ tz: body.timezone ?? policy.defaultTimezone ?? undefined });
    if (typeof tz !== 'string') return sendBadRequest(res, tz.error, ErrorCode.VALIDATION_ERROR);
    const weekStart = parseWeekStart({ weekStart: body.weekStart ?? policy.defaultWeekStart ?? undefined });
    if (typeof weekStart !== 'string') return sendBadRequest(res, weekStart.error, ErrorCode.VALIDATION_ERROR);

    const sections = body.sections ?? getReportTemplate(body.template)?.sections;
    if (!sections || sections.length === 0) {
      return sendBadRequest(res, `Unknown report template "${body.template}"`, ErrorCode.VALIDATION_ERROR);
    }
    const rollupRefused = refuseUnauthorizedRollup(req, body.scope.kind);
    if (rollupRefused) return sendError(res, 403, rollupRefused, ErrorCode.INSUFFICIENT_PERMISSIONS);
    const autoSendRefused = refuseUnauthorizedAutoSend(req, body.autoSend === true);
    if (autoSendRefused) return sendError(res, 403, autoSendRefused, ErrorCode.INSUFFICIENT_PERMISSIONS);
    const badRecipients = await unknownRecipients(orgId, body.recipients ?? []);
    if (badRecipients) return sendBadRequest(res, badRecipients, ErrorCode.VALIDATION_ERROR);

    const definition = await stakeholderReportStore.createDefinition({
      orgId,
      name: body.name,
      template: body.template as ReportTemplate,
      sections: [...sections],
      cadence: body.cadence as ReportCadence,
      timezone: tz,
      weekStart,
      scope: body.scope,
      recipients: body.recipients ?? [],
      autoSend: body.autoSend ?? false,
      // The CREATOR owns it. A scheduled run is authorized as the owner, so
      // accepting an ownerId here would let anyone with `reports:write` schedule
      // a report that runs with someone else's access.
      ownerId: userId,
      createdBy: userId,
    });
    // SCHEDULE IT. Without this the definition is saved and never becomes due — the
    // scheduler's scan is `next_run_at <= now`, and a null never matches. The value has
    // to be derived after the insert because the per-definition jitter is keyed on the
    // id, which is what keeps a report landing in roughly the same slot each period.
    await stakeholderReportStore.setNextRun(orgId, definition.id, nextRunFor(definition, new Date()));
    ctx.log('COMPLETED', 'Created report definition', { definitionId: definition.id, template: definition.template });
    recordAudit({
      action: 'reporting.report.definition.create',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-definition',
      targetId: definition.id,
      details: {
        name: definition.name,
        template: definition.template,
        cadence: definition.cadence,
        sections: definition.sections.length,
        autoSend: definition.autoSend,
        recipients: definition.recipients.length,
      },
    });
    return sendSuccess(res, 201, { definition: definitionView(definition) });
  }));

  router.get('/definitions/:id', requirePermission('reports:read'), withRoute(async ({ req, res, orgId }) => {
    const definition = await stakeholderReportStore.requireDefinition(orgId, getParam(req.params, 'id') ?? '');
    return sendSuccess(res, 200, { definition: definitionView(definition) });
  }));

  router.put('/definitions/:id', requirePermission('reports:write'), audited('reporting.report.definition.update'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const validation = validateBody(req, definitionPatch);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const body = validation.value;
    const prior = await stakeholderReportStore.requireDefinition(orgId, id);
    // Turning auto-send on, or choosing who an auto-sending report mails, is a
    // publish decision — the scheduler then publishes with no one clicking.
    const autoSendAfter = body.autoSend ?? prior.autoSend;
    const autoSendRefused = refuseUnauthorizedAutoSend(req, autoSendAfter && (body.autoSend === true || body.recipients !== undefined));
    if (autoSendRefused) return sendError(res, 403, autoSendRefused, ErrorCode.INSUFFICIENT_PERMISSIONS);

    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.cadence !== undefined) patch.cadence = body.cadence;
    if (body.autoSend !== undefined) patch.autoSend = body.autoSend;
    if (body.scope !== undefined) {
      const rollupRefused = refuseUnauthorizedRollup(req, body.scope.kind);
      if (rollupRefused) return sendError(res, 403, rollupRefused, ErrorCode.INSUFFICIENT_PERMISSIONS);
      patch.scope = body.scope;
    }
    if (body.recipients !== undefined) {
      const badRecipients = await unknownRecipients(orgId, body.recipients);
      if (badRecipients) return sendBadRequest(res, badRecipients, ErrorCode.VALIDATION_ERROR);
      patch.recipients = body.recipients;
    }
    if (body.timezone !== undefined) {
      const tz = parseReportTimezone({ tz: body.timezone });
      if (typeof tz !== 'string') return sendBadRequest(res, tz.error, ErrorCode.VALIDATION_ERROR);
      patch.timezone = tz;
    }
    if (body.weekStart !== undefined) {
      const weekStart = parseWeekStart({ weekStart: body.weekStart });
      if (typeof weekStart !== 'string') return sendBadRequest(res, weekStart.error, ErrorCode.VALIDATION_ERROR);
      patch.weekStart = weekStart;
    }
    if (body.template !== undefined) {
      patch.template = body.template;
      // Changing the template resets the section list unless the caller named one
      // — otherwise a "monthly health" report would keep the weekly sections and
      // the template name would be a lie.
      patch.sections = [...(body.sections ?? getReportTemplate(body.template)?.sections ?? [])];
    } else if (body.sections !== undefined) {
      patch.sections = [...body.sections];
    }
    if (body.isActive !== undefined) {
      patch.isActive = body.isActive;
      // Resuming clears the pause reason; the scheduler re-checks and re-pauses if
      // the cause is still there, so this cannot resurrect a lapsed entitlement.
      if (body.isActive) patch.pausedReason = null;
    }

    const definition = await stakeholderReportStore.updateDefinition(orgId, id, patch, userId);
    // The schedule is DERIVED from the cadence, the timezone and the week start, so a
    // change to any of them has to re-derive it — otherwise a report switched from
    // weekly to monthly would keep firing on the old boundary. Resuming re-derives it
    // too: pausing clears `next_run_at`, so a resumed definition with no new value
    // would be active and permanently not due.
    const reschedule = patch.cadence !== undefined
      || patch.timezone !== undefined
      || patch.weekStart !== undefined
      || patch.isActive === true;
    if (reschedule && definition.isActive) {
      await stakeholderReportStore.setNextRun(orgId, id, nextRunFor(definition, new Date()));
    }
    ctx.log('COMPLETED', 'Updated report definition', { definitionId: id, fields: Object.keys(patch) });
    recordAudit({
      action: 'reporting.report.definition.update',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-definition',
      targetId: id,
      details: {
        fields: Object.keys(patch).sort(),
        name: definition.name,
        // From → to for every field the patch set. Values, not the snapshot: who a
        // report reaches (recipients, scope) and whether it sends itself (autoSend)
        // are the changes a reviewer asks about.
        ...definitionChange(prior as unknown as Record<string, unknown>, definition as unknown as Record<string, unknown>, Object.keys(patch)),
      },
    });
    return sendSuccess(res, 200, { definition: definitionView(definition) });
  }));

  router.delete('/definitions/:id', requirePermission('reports:write'), audited('reporting.report.definition.delete'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const definition = await stakeholderReportStore.requireDefinition(orgId, id);
    await stakeholderReportStore.deleteDefinition(orgId, id, userId);
    ctx.log('COMPLETED', 'Deleted report definition', { definitionId: id });
    recordAudit({
      action: 'reporting.report.definition.delete',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-definition',
      targetId: id,
      // The live share links went with it: a deleted report whose public URL still
      // serves last month's numbers is the gap nobody notices until it matters.
      details: { name: definition.name, shareLinksRevoked: true },
    });
    return sendSuccess(res, 200, { deleted: true });
  }));

  /**
   * Hand a definition to a new owner.
   *
   * A privilege move, not a metadata edit: a scheduled run is authorized as the
   * OWNER, so this changes whose access the numbers are computed with. The new
   * owner must be an active member who holds `reports:write` (and `reports:rollup`
   * when the definition rolls up its teams, `reports:publish` when it auto-sends) — checked against platform, not
   * inferred — so a definition cannot be parked on an account that would never
   * pass the scheduler's own re-check.
   */
  router.post('/definitions/:id/transfer', requirePermission('reports:write'), audited('reporting.report.ownership.transfer'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const validation = validateBody(req, transferBody);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const newOwnerId = validation.value.ownerId;
    const previous = await stakeholderReportStore.requireDefinition(orgId, id);

    const authority = await reportIdentity().authority(orgId, newOwnerId);
    // Fail closed on a null: an unreachable platform must not be a way to park a
    // definition on an unverified owner.
    if (!authority?.active || !authority.permissions.includes('reports:write')) {
      return sendBadRequest(
        res,
        'That user cannot own a report in this organization — they need to be an active member with permission to author reports.',
        ErrorCode.VALIDATION_ERROR,
      );
    }
    // A ROLLUP definition's scheduled run also needs the owner to hold
    // `reports:rollup` — without this check the transfer succeeded and the very
    // next run paused the definition as `permission_lost`.
    if (previous.scope.kind === 'rollup' && !authority.permissions.includes('reports:rollup')) {
      return sendBadRequest(
        res,
        'That user cannot own a rollup report — they need the "Roll up team reports" permission.',
        ErrorCode.VALIDATION_ERROR,
      );
    }
    // An AUTO-SEND definition publishes as its owner, so the scheduler also requires
    // `reports:publish` of them — the same transfer-then-pause trap as above.
    if (previous.autoSend && !authority.permissions.includes('reports:publish')) {
      return sendBadRequest(
        res,
        'That user cannot own an auto-send report — they need the "Publish reports" permission.',
        ErrorCode.VALIDATION_ERROR,
      );
    }

    const definition = await stakeholderReportStore.transferOwner(orgId, id, newOwnerId, userId);
    ctx.log('COMPLETED', 'Transferred report ownership', { definitionId: id });
    recordAudit({
      action: 'reporting.report.ownership.transfer',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-definition',
      targetId: id,
      details: { name: definition.name, previousOwnerId: previous.ownerId, newOwnerId },
    });
    return sendSuccess(res, 200, { definition: definitionView(definition) });
  }));

  // ── Runs ───────────────────────────────────────────────────────────────────

  router.get('/definitions/:id/runs', requirePermission('reports:read'), withRoute(async ({ req, res, orgId }) => {
    const id = getParam(req.params, 'id') ?? '';
    await stakeholderReportStore.requireDefinition(orgId, id);
    const runs = await stakeholderReportStore.listRuns(orgId, id);
    return sendSuccess(res, 200, { runs: runs.map((r) => runView(r)) });
  }));

  /**
   * Compute a run now.
   *
   * Composing is the expensive path in this file — one query per section, twice
   * (this period and the one before) — so it is rate-limited per org: a lead
   * clicking "regenerate" repeatedly must not be able to saturate the reporting
   * database for everyone else in their organization.
   */
  router.post('/definitions/:id/runs',
    requirePermission('reports:write'),
    audited('reporting.report.run.compose'),
    rateLimitByOrg({ name: 'report-compose', max: 20, windowMs: 60_000, message: 'Too many report generations — wait a moment before generating another.' }),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const id = getParam(req.params, 'id') ?? '';
      const validation = validateBody(req, runBody);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const { period: label, regenerate } = validation.value;
      const definition = await stakeholderReportStore.requireDefinition(orgId, id);
      // The grant could have been withdrawn since the definition was saved. A
      // narrowed report is the WRONG answer — it would still be labelled as
      // covering the teams — so the run is refused with the reason instead.
      const rollupRefused = refuseUnauthorizedRollup(req, definition.scope.kind);
      if (rollupRefused) return sendError(res, 403, rollupRefused, ErrorCode.INSUFFICIENT_PERMISSIONS);

      // The SAME executor the scheduler uses. Period resolution, the retention
      // refusal, run creation, compose, freeze and supersede all live in
      // `composeRun`; a second copy here would be a second place for the retention
      // refusal or the supersede step to be forgotten.
      const result = await composeRun({
        definition,
        ...(label ? { periodLabel: label } : {}),
        ...(regenerate ? { regenerate } : {}),
        features: (req.user as { features?: string[] } | undefined)?.features ?? [],
        // The STRICT subtree read rather than the request-driven `rollupIds`: the
        // scope lives on the DEFINITION, not in a query parameter, and an
        // unreachable platform must fail this run rather than compose a rollup
        // that silently covers the parent org alone (see the refusal above). The
        // caller's permission was re-checked above.
        ...(definition.scope.kind === 'rollup' ? { orgIds: await resolveOrgSubtree(orgId) } : {}),
        retentionOrgId: retentionOrgIdFor(req, orgId),
      });
      if (!result.ok) {
        // A COMPOSE failure is ours, not the caller's: the database was unreachable or a
        // query broke, and nothing the caller changes will help. It is rethrown so the
        // shared handler answers 500 with the request id — a 400 here would tell both the
        // caller and the dashboards that the request was at fault. The cause is already
        // logged, and the run row is already marked failed, by the executor.
        if (result.refusal.kind === 'compose_failed') throw new Error(result.refusal.message);
        // The other two ARE the caller's, and each names what to do: a bad label is a typo,
        // and a period past the retention horizon is a plan decision.
        return sendBadRequest(res, result.refusal.message, ErrorCode.VALIDATION_ERROR);
      }
      if (result.reused) {
        return sendSuccess(res, 200, { run: runView(result.run, { snapshot: true }), reused: true });
      }
      ctx.log('COMPLETED', 'Composed report run', {
        runId: result.run.id, period: result.period.label, version: result.run.version,
      });
      // A compose freezes a snapshot of the org's numbers into a run that can then be
      // published; a REGENERATE supersedes one. Recorded so the run a publish row
      // names traces back to who computed it and when (a reuse computes nothing).
      recordAudit({
        action: 'reporting.report.run.compose',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'report-run',
        targetId: result.run.id,
        details: {
          definitionId: id,
          period: result.period.label,
          version: result.run.version,
          regenerate: regenerate === true,
        },
      });
      return sendSuccess(res, 201, { run: runView(result.run, { snapshot: true }) });
    }));

  router.get('/runs/:id', requirePermission('reports:read'), withRoute(async ({ req, res, orgId }) => {
    const run = await stakeholderReportStore.requireRun(orgId, getParam(req.params, 'id') ?? '');
    return sendSuccess(res, 200, { run: runView(run, { snapshot: true }) });
  }));

  /**
   * `GET /runs/:id/pdf` — the run as a file, for a member of the org.
   *
   * `reports:read`, the same permission as reading the run itself, because that is exactly
   * what this is: the same snapshot, rendered. Putting it behind `reports:publish` would say
   * that saving a copy for yourself is the same decision as sending it outside the company,
   * and it is not — the sharing boundary is the LINK, which has its own permission.
   *
   * THE INTERNAL COPY IS THE FULL ONE: real names, and the executive summary. A member
   * already sees both on the review page, so withholding them from the file would make the
   * download strictly less useful than the screen without protecting anything. The shared
   * copy, which is the one that leaves, is rendered separately and carries less.
   */
  router.get('/runs/:id/pdf',
    requirePermission('reports:read'),
    // A render is a Chromium launch from a process-wide pool of a few slots; without a
    // per-org bucket one member refreshing could hold every slot for every org.
    rateLimitByOrg({ name: 'report-pdf', max: 10, windowMs: 60_000, message: 'Too many PDF downloads — wait a minute and try again.' }),
    withRoute(async ({ req, res, ctx, orgId }) => {
      const run = await stakeholderReportStore.requireRun(orgId, getParam(req.params, 'id') ?? '');
      if (!await pdfAvailable()) {
        return sendError(res, 503, 'PDF download is not available on this instance.', ErrorCode.SERVICE_UNAVAILABLE);
      }
      const definition = await stakeholderReportStore.getDefinition(orgId, run.definitionId);
      const html = renderReportHtml({
        title: definition?.name ?? 'Delivery report',
        periodLabel: run.periodLabel,
        periodStart: run.periodStart.toISOString(),
        periodEnd: run.periodEnd.toISOString(),
        version: run.version,
        publishedAt: run.publishedAt?.toISOString() ?? null,
        leadNotes: run.leadNotes,
        executiveSummary: run.aiDraft,
        snapshot: run.snapshot as Parameters<typeof renderReportHtml>[0]['snapshot'],
        renderedAt: new Date().toISOString(),
      });
      const result = await renderPdf(html);
      if (!result.ok) return sendPdfRefusal(res, result);
      emitCounter('report_pdf_downloaded_total', { source: 'member' });
      ctx.log('COMPLETED', 'Served report PDF', { runId: run.id, ms: result.ms, bytes: result.pdf.length });
      sendPdf(res, result.pdf, reportFileName(definition?.name ?? 'delivery-report', run.periodLabel, run.version));
    }));

  /**
   * The lead's own words on a run that has not been published.
   *
   * Refused after publish (the store enforces it): the notes are part of what the
   * recipients read, and a narrative that can be edited after delivery makes the
   * delivered version unreconstructable. Regenerating produces version N+1, which
   * is the supported way to correct a published report.
   */
  router.put('/runs/:id/notes', requirePermission('reports:write'), audited('reporting.report.run.notes'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const validation = validateBody(req, notesBody);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const run = await stakeholderReportStore.setRunNotes(orgId, id, validation.value);
    ctx.log('COMPLETED', 'Updated report notes', { runId: id });
    // METADATA ONLY — the narrative itself is the lead's prose and is frozen into
    // the published snapshot; the trail records that it was edited, by whom, and
    // how long it now is.
    recordAudit({
      action: 'reporting.report.run.notes',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-run',
      targetId: id,
      details: { definitionId: run.definitionId, period: run.periodLabel, version: run.version, length: run.leadNotes?.length ?? 0 },
    });
    return sendSuccess(res, 200, { run: runView(run) });
  }));

  /**
   * `POST /runs/:id/summary` — (re)draft the executive summary for an unpublished run.
   *
   * `reports:write`, because writing the summary IS the authoring act and this is a
   * shortcut to a first version of it. Refused (409) after publish, before any AI call,
   * which is the right boundary: rewriting a published summary would change what a
   * recipient read.
   *
   * A REFUSAL IS A 200 WITH THE REASON, not an error. "You are over your AI quota" and
   * "the draft mentioned a number that isn't in this report" are both normal outcomes the
   * lead acts on by typing three sentences, and a 4xx would make the UI show them a
   * failure banner for a feature that behaved correctly.
   */
  router.post('/runs/:id/summary',
    requirePermission('reports:write'),
    rateLimitByOrg({ name: 'report-ai-summary', max: 10, windowMs: 60_000, message: 'Too many summary drafts — wait a moment.' }),
    audited('reporting.report.run.summary'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const run = await stakeholderReportStore.requireRun(orgId, getParam(req.params, 'id') ?? '');
      if (!run.snapshot) {
        return sendBadRequest(res, 'This run has no snapshot to summarize yet.', ErrorCode.VALIDATION_ERROR);
      }
      // Refused BEFORE drafting. The store refuses the write on a published run
      // too, but only after the provider call — which spent an aiCalls unit and
      // the tokens on a draft that could never be saved.
      if (run.status === 'published') {
        return sendError(
          res,
          409,
          'This report has already been published. Regenerate it to produce a new version, then draft its summary.',
          ErrorCode.CONFLICT,
        );
      }
      const result = await attachExecutiveSummary(run, {
        snapshot: run.snapshot as never,
        orgId,
        features: (req.user as { features?: string[] } | undefined)?.features ?? [],
        // A lead who navigates away stops the provider call (and its spend).
        signal: clientAbortSignal(res),
        // Route + verified principal attribute the aiCalls unit; an impersonation
        // session spends none.
        req,
      }, stakeholderReportStore);
      ctx.log('COMPLETED', 'Drafted the report summary', { runId: run.id, ok: result.ok });
      // The org's numbers were sent to an AI provider to draft this — recorded with
      // the outcome (a refusal is a normal 200, so `outcome` carries it), never the
      // drafted text.
      recordAudit({
        action: 'reporting.report.run.summary',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'report-run',
        targetId: run.id,
        outcome: result.ok ? 'success' : 'failure',
        details: {
          definitionId: run.definitionId,
          period: run.periodLabel,
          version: run.version,
          ...(result.ok ? {} : { reason: result.reason }),
          // Provider + model that answered, whose key paid, tokens in/out, how the
          // aiCalls slot settled and the prompt version — never the drafted text.
          ...(result.ai ? { ai: result.ai } : {}),
        },
      });
      return result.ok
        ? sendSuccess(res, 200, { drafted: true, aiDraft: result.draft })
        : sendSuccess(res, 200, { drafted: false, reason: result.reason, message: result.message });
    }));

  /**
   * Publish a run.
   *
   * A REAL publish (not a retried click on a run already out) starts delivery to
   * the definition's distribution list, detached from this request — see the file
   * header. Without it a reviewed report reached nobody: the scheduler delivers
   * only the runs it auto-publishes itself, so the review-then-publish path, which
   * is the default, told the lead "N recipients will receive it" and sent nothing.
   *
   * The response says plainly that a delivered copy cannot be recalled. Revoking a
   * link later pulls back the URL, not the email that already arrived, and a lead
   * who learns that after publishing learns it too late.
   */
  router.post('/runs/:id/publish', requirePermission('reports:publish'), audited('reporting.report.published', 'reporting.report.republished'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const { run, alreadyPublished } = await stakeholderReportStore.publishRun(orgId, id, userId);
    const definition = await stakeholderReportStore.getDefinition(orgId, run.definitionId);
    const recipients = await stakeholderReportStore.getRecipients(orgId, definition?.recipients ?? []);
    const deliverable = recipients.filter((r) => stakeholderReportStore.deliverability(r).deliverable);

    if (!alreadyPublished) {
      // LAUNCH METRIC: reports published per org. A counter, not a query over the runs
      // table — "is anyone actually using this?" is asked of the whole fleet, and a
      // per-org scan is the wrong shape for a dashboard. Counted only on a REAL publish,
      // so a retried click cannot inflate adoption.
      emitCounter('report_published_total', { version: run.version > 1 ? 'correction' : 'first' });
      recordAudit({
        // A second version of a period that was already published is a
        // CORRECTION, and it reads differently in an audit trail from a first
        // publish — someone reviewing the report's history needs to see that the
        // numbers a manager acted on were superseded.
        action: run.version > 1 ? 'reporting.report.republished' : 'reporting.report.published',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'report-run',
        targetId: run.id,
        details: {
          definitionId: run.definitionId,
          period: run.periodLabel,
          version: run.version,
          recipients: deliverable.length,
          pendingRecipients: recipients.length - deliverable.length,
        },
      });
      // Detached on purpose (see the file header): the publish has landed, and a
      // slow relay or webhook must not hold the lead's request open.
      // `deliverAndRecord` never throws: it records, counts and notifies the lead itself.
      if (definition) void deliverAndRecord(definition, run);
    }
    ctx.log('COMPLETED', 'Published report run', { runId: id, version: run.version, alreadyPublished });
    return sendSuccess(res, 200, {
      run: runView(run),
      recipients: { deliverable: deliverable.length, blocked: recipients.length - deliverable.length },
      alreadyPublished,
      notice: 'Delivered copies cannot be recalled. Revoking a share link stops new views of the link; '
        + 'it does not pull back an email that has already arrived.',
    });
  }));

  /**
   * Re-send a published run whose delivery left someone out — a relay outage, a
   * destination that was down, or a pod that died mid-fan-out.
   *
   * WITHOUT A CORRECTION. The only recovery used to be minting v2 of the period,
   * which reads in the audit trail as "the numbers a manager acted on were
   * superseded" when nothing about the numbers changed. This resends the SAME run
   * to the recipients and destinations that do not have it yet (the run's own
   * delivery record says who does), so nobody gets it twice.
   *
   * 409 when there is nothing to redeliver: an unpublished or superseded run, a
   * delivery that reached everyone, or one still in flight (a `delivering` record
   * younger than `config.delivery.staleMs` — past that, the attempt is presumed dead).
   * Detached like publish: 202, and the outcome lands on the run.
   */
  router.post('/runs/:id/redeliver', requirePermission('reports:publish'), audited('reporting.report.redelivered'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const run = await stakeholderReportStore.requireRun(orgId, id);
    if (!run.publishedAt || run.supersededBy) {
      return sendError(res, 409, 'Only the current published version of a report can be redelivered', ErrorCode.CONFLICT);
    }
    const previous = recordedDelivery(run);
    if (previous?.state === 'delivering' && Date.now() - Date.parse(previous.attemptedAt) < config.delivery.staleMs) {
      return sendError(res, 409, 'This report is still being delivered — check back in a few minutes', ErrorCode.CONFLICT);
    }
    if (previous && previous.state !== 'delivering' && !deliveryIncomplete(previous)) {
      return sendError(res, 409, 'This report already reached every recipient and destination', ErrorCode.CONFLICT);
    }
    const definition = await stakeholderReportStore.getDefinition(orgId, run.definitionId);
    if (!definition) return sendError(res, 404, 'Report definition not found', ErrorCode.NOT_FOUND);

    recordAudit({
      action: 'reporting.report.redelivered',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-run',
      targetId: run.id,
      details: {
        definitionId: run.definitionId,
        period: run.periodLabel,
        version: run.version,
        attempt: (previous?.attempts ?? 0) + 1,
        alreadyDelivered: previous?.delivered.recipientIds.length ?? 0,
      },
    });
    void deliverAndRecord(definition, run, previous);
    ctx.log('COMPLETED', 'Redelivering report run', { runId: id, attempt: (previous?.attempts ?? 0) + 1 });
    return sendSuccess(res, 202, { run: runView(run) });
  }));

  // ── Share links ────────────────────────────────────────────────────────────

  router.get('/runs/:id/links', requirePermission('reports:read'), withRoute(async ({ req, res, orgId }) => {
    const id = getParam(req.params, 'id') ?? '';
    await stakeholderReportStore.requireRun(orgId, id);
    const links = await stakeholderReportStore.listShareLinks(orgId, id);
    return sendSuccess(res, 200, { links: links.map(linkView) });
  }));

  /**
   * Mint a read-only public link.
   *
   * Gated TWICE, and both gates are load-bearing: `reports:publish` is the lead's
   * permission, and the org's `externalSharing` policy is the ADMIN's decision
   * that public links are allowed here at all. It defaults off, so an org that has
   * configured nothing cannot have a report URL minted by someone who assumed
   * their permission was the whole answer.
   *
   * The token is in this response and nowhere else. Only its hash is stored.
   */
  router.post('/runs/:id/links', requirePermission('reports:publish'), audited('reporting.report.link.created'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const validation = validateBody(req, linkBody);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);

    const policy = await stakeholderReportStore.getReportPolicy(orgId);
    if (!policy.externalSharing) {
      // The org's own policy forbids it: a permission refusal (403), like the
      // rollup and auto-send refusals, not a malformed request.
      return sendError(
        res, 403,
        'Public share links are turned off for this organization. An administrator can enable them in reporting settings.',
        ErrorCode.INSUFFICIENT_PERMISSIONS,
      );
    }

    const { link, token } = await stakeholderReportStore.createShareLink({
      orgId,
      runId: id,
      createdBy: userId,
      ...(validation.value.ttlDays !== undefined ? { ttlDays: validation.value.ttlDays } : {}),
      ...(validation.value.redactNames !== undefined ? { redactNames: validation.value.redactNames } : {}),
    });
    ctx.log('COMPLETED', 'Created report share link', { runId: id, linkId: link.id, ttlDays: validation.value.ttlDays ?? DEFAULT_SHARE_LINK_TTL_DAYS });
    recordAudit({
      action: 'reporting.report.link.created',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-share-link',
      targetId: link.id,
      // The token is NOT in the audit details. An audit row that carries a working
      // credential turns read access to the trail into read access to the report.
      details: { runId: id, expiresAt: link.expiresAt.toISOString(), redactNames: link.redactNames },
    });
    return sendSuccess(res, 201, {
      link: linkView(link),
      token,
      // The full URL, not just the token: the lead's next action is to paste this to a
      // manager, and making them assemble a URL from a token is how a link gets pasted
      // wrong once and reported as broken.
      url: shareLinkUrl(token),
      notice: 'This link is shown once — anyone who has it can read the report until it expires or is revoked. '
        + 'Revoking it does not pull back a copy someone already downloaded.',
    });
  }));

  router.delete('/links/:id', requirePermission('reports:publish'), audited('reporting.report.link.revoked'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const link = await stakeholderReportStore.revokeShareLink(orgId, id, userId);
    ctx.log('COMPLETED', 'Revoked report share link', { linkId: id, runId: link.runId });
    recordAudit({
      action: 'reporting.report.link.revoked',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-share-link',
      targetId: id,
      details: { runId: link.runId, viewCount: link.viewCount },
    });
    return sendSuccess(res, 200, { link: linkView(link) });
  }));

  // ── Recipients ─────────────────────────────────────────────────────────────

  router.get('/recipients', requirePermission('reports:read'), withRoute(async ({ res, orgId }) => {
    const recipients = await stakeholderReportStore.listRecipients(orgId);
    return sendSuccess(res, 200, { recipients: recipients.map(recipientView) });
  }));

  /**
   * Add a delivery address.
   *
   * Three checks, in this order, and each one exists because of a different way
   * this route could leak an org's delivery numbers:
   *
   *  1. IS IT A MEMBER? A member address is always admissible and skips
   *     verification — the org already established that person belongs to it.
   *  2. IS THE DOMAIN ALLOWED? Anything else is measured against the admin's
   *     allowed-domain list, and an empty list means "members only", not "anyone".
   *  3. DOES IT NEED APPROVAL? When the org requires it, an external address is
   *     stored UNAPPROVED and nothing is delivered to it until an admin approves.
   *
   * An external address also has to confirm by email before the first delivery
   * (the store mints the token here), so typing an address is never enough to make
   * a report arrive at it.
   */
  router.post('/recipients',
    requirePermission('reports:write'),
    rateLimitByOrg({ name: 'report-recipient-add', max: 30, windowMs: 60 * 60_000, message: 'Too many recipient additions — try again later.' }),
    audited('reporting.report.recipient.added'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, recipientBody);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const { email, displayName } = validation.value;

      const policy = await stakeholderReportStore.getReportPolicy(orgId);
      const check = await reportIdentity().recipientCheck(orgId, email);
      // A null (platform unreachable) is treated as "not a member", so the address
      // falls through to the domain policy rather than skipping verification.
      const memberEmails = new Set(check?.member ? [email.trim().toLowerCase()] : []);
      const admission = stakeholderReportStore.admitRecipient(email, policy, memberEmails);
      if (!admission.admitted) {
        return sendBadRequest(res, admission.reason, ErrorCode.VALIDATION_ERROR);
      }

      // An approver's own addition counts as the approval — requiring an admin to
      // approve the address they just typed is ceremony, not control.
      const selfApproved = admission.needsApproval && userHasPermission(req, 'org_settings:write');
      const { recipient, verificationToken } = await stakeholderReportStore.upsertRecipient({
        orgId,
        email,
        ...(displayName ? { displayName } : {}),
        createdBy: userId,
        preVerified: admission.member,
        approvedBy: admission.needsApproval ? (selfApproved ? userId : null) : userId,
      });

      const pendingApproval = admission.needsApproval && !selfApproved;
      ctx.log('COMPLETED', 'Added report recipient', {
        recipientId: recipient.id,
        member: admission.member,
        pendingApproval,
        pendingVerification: verificationToken !== undefined,
      });
      recordAudit({
        action: 'reporting.report.recipient.added',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'report-recipient',
        targetId: recipient.id,
        // The address IS the point of this event — who org data may be sent to is
        // exactly what a reviewer is looking for — but the verification token
        // never appears.
        details: {
          email: recipient.email,
          member: admission.member,
          pendingApproval,
          pendingVerification: verificationToken !== undefined,
        },
      });
      // The confirmation token goes to the ADDRESS, never back to the caller. A
      // token in this response let the lead who typed the address confirm it
      // themselves — the double opt-in reduced to one person's say-so, which is
      // exactly what "typing an address is never enough" rules out.
      const confirmationSent = verificationToken
        ? await sendRecipientConfirmation(orgId, recipient.email, verificationToken)
        : false;
      return sendSuccess(res, 201, {
        recipient: recipientView(recipient),
        pendingApproval,
        confirmationSent,
      });
    }));

  /**
   * Re-mint a pending recipient's confirmation token and mail it, so a lost email
   * is recoverable. The token goes to the address only — see the add route.
   */
  router.post('/recipients/:id/resend',
    requirePermission('reports:write'),
    rateLimitByOrg({ name: 'report-recipient-resend', max: 10, windowMs: 60 * 60_000, message: 'Too many verification resends — try again later.' }),
    audited('reporting.report.recipient.resend'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const id = getParam(req.params, 'id') ?? '';
      const { recipient, token } = await stakeholderReportStore.resendVerification(orgId, id);
      const confirmationSent = await sendRecipientConfirmation(orgId, recipient.email, token);
      ctx.log('COMPLETED', 'Resent recipient verification', { recipientId: id, confirmationSent });
      // A fresh confirmation credential was minted and handed out; the previous one
      // is dead. Recorded so "who re-sent the link that got confirmed" has an answer.
      recordAudit({
        action: 'reporting.report.recipient.resend',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'report-recipient',
        targetId: id,
      });
      return sendSuccess(res, 200, { recipient: recipientView(recipient), confirmationSent });
    }));

  router.delete('/recipients/:id', requirePermission('reports:write'), audited('reporting.report.recipient.removed'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id') ?? '';
    const recipients = await stakeholderReportStore.getRecipients(orgId, [id]);
    await stakeholderReportStore.deleteRecipient(orgId, id, userId);
    ctx.log('COMPLETED', 'Removed report recipient', { recipientId: id });
    recordAudit({
      action: 'reporting.report.recipient.removed',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-recipient',
      targetId: id,
      details: { email: recipients[0]?.email ?? null },
    });
    return sendSuccess(res, 200, { deleted: true });
  }));

  // ── Delivery + org policy ──────────────────────────────────────────────────

  /**
   * `GET /delivery-status` — can this instance email at all?
   *
   * The schedule form asks BEFORE the lead chooses email delivery, because a disabled
   * send reports success (platform's `utils/email.ts`), so without this the form would
   * happily accept a distribution list on an install that can never mail it and the lead
   * would find out from a manager. `reports:read` — it is one instance-wide boolean, with
   * no tenant, provider or address in it.
   */
  router.get('/delivery-status', requirePermission('reports:read'), withRoute(async ({ res }) => {
    return sendSuccess(res, 200, { emailAvailable: await emailAvailable() });
  }));

  router.get('/policy', requirePermission('reports:read'), withRoute(async ({ res, orgId }) => {
    return sendSuccess(res, 200, { policy: await stakeholderReportStore.getReportPolicy(orgId) });
  }));

  /**
   * The admin's decision about who reports may reach. `org_settings:write`, not
   * `reports:write`: a lead must not be able to widen their own audience.
   *
   * TURNING `externalSharing` OFF REVOKES EVERY LIVE LINK in the org, in this request.
   * The public route already refuses links while sharing is off (read-time check); the
   * revoke makes the decision stick, so switching sharing back on later allows NEW
   * links only and does not quietly re-open every URL handed out before. One
   * `reporting.report.link.revoked` row carries the count.
   */
  router.put('/policy', requirePermission('org_settings:write'), audited('reporting.report.policy.update', 'reporting.report.link.revoked'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, policyBody);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const patch = validation.value;
    const domains = patch.recipientDomains
      ? [...new Set(patch.recipientDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))]
      : patch.recipientDomains;
    // Validated with the SAME parsers a definition uses, so an admin cannot save a default
    // that every new report would then refuse — a setting that is accepted and then always
    // rejected downstream is worse than one that is refused where it is typed.
    if (patch.defaultTimezone) {
      const tz = parseReportTimezone({ tz: patch.defaultTimezone });
      if (typeof tz !== 'string') return sendBadRequest(res, tz.error, ErrorCode.VALIDATION_ERROR);
    }
    if (patch.defaultWeekStart) {
      const ws = parseWeekStart({ weekStart: patch.defaultWeekStart });
      if (typeof ws !== 'string') return sendBadRequest(res, ws.error, ErrorCode.VALIDATION_ERROR);
    }
    const priorPolicy = await stakeholderReportStore.getReportPolicy(orgId);
    await stakeholderReportStore.setReportPolicy(orgId, {
      ...(patch.externalSharing !== undefined ? { externalSharing: patch.externalSharing } : {}),
      ...(domains !== undefined ? { recipientDomains: domains } : {}),
      ...(patch.requireApproval !== undefined ? { requireApproval: patch.requireApproval } : {}),
      ...(patch.defaultTimezone !== undefined ? { defaultTimezone: patch.defaultTimezone } : {}),
      ...(patch.defaultWeekStart !== undefined ? { defaultWeekStart: patch.defaultWeekStart } : {}),
    });
    const policy = await stakeholderReportStore.getReportPolicy(orgId);
    // After the policy write, so a link minted concurrently against the old policy is
    // either caught here or refused at read time by the policy now stored.
    const sharingTurnedOff = priorPolicy.externalSharing && patch.externalSharing === false;
    const revokedLinks = sharingTurnedOff ? await stakeholderReportStore.revokeAllShareLinks(orgId, userId) : 0;
    ctx.log('COMPLETED', 'Updated report policy', { orgId, fields: Object.keys(patch), ...(sharingTurnedOff ? { revokedLinks } : {}) });
    recordAudit({
      action: 'reporting.report.policy.update',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'report-policy',
      targetId: orgId,
      // The whole resulting policy plus what it was: widening external sharing or the
      // recipient domains is the change this trail exists to catch.
      details: { ...policy, before: { ...priorPolicy } },
    });
    if (sharingTurnedOff) {
      recordAudit({
        action: 'reporting.report.link.revoked',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'report-policy',
        targetId: orgId,
        details: { reason: 'external_sharing_disabled', count: revokedLinks },
      });
    }
    return sendSuccess(res, 200, { policy, ...(sharingTurnedOff ? { revokedLinks } : {}) });
  }));

  return router;
}

/**
 * A rollup scope reads DESCENDANT teams' data, which is a separate grant
 * (`reports:rollup`) from reading your own org's. Refused at save time rather than
 * at run time so a lead cannot store a definition whose every run would be
 * silently narrowed — a report that quietly stopped including the teams it says it
 * covers is a wrong report, not a degraded one.
 */
function refuseUnauthorizedRollup(req: Request, kind: string): string | null {
  if (kind !== 'rollup') return null;
  if (userHasPermission(req, 'reports:rollup')) return null;
  return 'A rollup report includes your descendant teams, which needs the "Roll up team reports" permission.';
}

/**
 * Auto-send PUBLISHES every period without anyone clicking Publish, so arming it
 * (or picking an auto-sending report's recipients) needs the same
 * `reports:publish` a manual publish does — `reports:write` alone would mail
 * internal numbers out through the scheduler.
 */
function refuseUnauthorizedAutoSend(req: Request, armsAutoSend: boolean): string | null {
  if (!armsAutoSend) return null;
  if (userHasPermission(req, 'reports:publish')) return null;
  return 'An auto-send report publishes itself every period, which needs the "Publish reports" permission.';
}

/**
 * From → to for the definition fields a patch set, for the update audit row. Only
 * plain values are compared (arrays/objects by JSON), and unchanged fields are left
 * out so the row says what MOVED.
 */
function definitionChange(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): { before?: Record<string, unknown>; after?: Record<string, unknown> } {
  const from: Record<string, unknown> = {};
  const to: Record<string, unknown> = {};
  for (const field of fields) {
    if (JSON.stringify(before[field] ?? null) === JSON.stringify(after[field] ?? null)) continue;
    from[field] = before[field] ?? null;
    to[field] = after[field] ?? null;
  }
  return Object.keys(to).length > 0 ? { before: from, after: to } : {};
}

/** Recipient ids that are not live rows in this org, as a ready error message. */
async function unknownRecipients(orgId: string, ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const found = await stakeholderReportStore.getRecipients(orgId, ids);
  const known = new Set(found.map((r) => r.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length === 0) return null;
  return `Unknown recipient${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}. Add the address first.`;
}

