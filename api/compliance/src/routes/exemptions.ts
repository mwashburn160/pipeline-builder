// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  sendSuccess,
  sendError,
  sendPaginatedNested,
  sendBadRequest,
  sendEntityNotFound,
  ErrorCode,
  parsePaginationParams,
  validateBody,
  validateQuery,
  audited,
  requirePermission,
  actorId,
  recordAudit,
  proposable,
  withProposalProvenance,
  RULE_TARGETS,
  COMPLIANCE_EXEMPTION_DECISIONS, COMPLIANCE_EXEMPTION_STATUSES,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { checkExemptionRules } from '../helpers/exemption-rule-check.js';
import { uuidParam } from '../helpers/uuid-param.js';
import {
  complianceExemptionService,
  exemptionRefusalOf,
  type ExemptionRefusal,
} from '../services/compliance-exemption-service.js';

/** Exemption CRUD routes. */

/**
 * The HTTP answer to each service refusal — exhaustive over
 * {@link ExemptionRefusal}, so a new refusal cannot reach a route as a 500.
 * A self-approval stays a 400 carrying INSUFFICIENT_PERMISSIONS (the contract
 * the UI and the Ask agent read), not a 403: the caller holds the permission;
 * it is the two-person rule that refuses.
 */
const REFUSAL_HTTP = {
  CE_NOT_FOUND: { status: 404, code: ErrorCode.NOT_FOUND },
  CE_SELF_APPROVE: { status: 400, code: ErrorCode.INSUFFICIENT_PERMISSIONS },
  CE_ALREADY_EXISTS: { status: 409, code: ErrorCode.CONFLICT },
  CE_NOT_EXTENDABLE: { status: 409, code: ErrorCode.CONFLICT },
  CE_EXPIRY_NOT_LATER: { status: 400, code: ErrorCode.VALIDATION_ERROR },
  CE_LAPSED: { status: 409, code: ErrorCode.CONFLICT },
} satisfies Record<ExemptionRefusal, { status: number; code: ErrorCode }>;

/** Per-action copy for the refusals that action can meet; any other refusal rethrows. */
const REFUSAL_COPY = {
  request: {
    CE_ALREADY_EXISTS: 'A pending or approved exemption already exists for this rule and entity.',
  },
  review: {
    CE_NOT_FOUND: 'Exemption not found.',
    CE_LAPSED: 'This request\'s expiry has already passed, so approving it would waive nothing. Reject it, or have the requester file a new request.',
    CE_SELF_APPROVE: 'Cannot approve an exemption you requested. Another reviewer must approve.',
  },
  extend: {
    CE_NOT_FOUND: 'Exemption not found.',
    CE_NOT_EXTENDABLE: 'Only an approved exemption that has not lapsed and has an expiry can be extended. Request a new exemption instead.',
    CE_EXPIRY_NOT_LATER: 'expiresAt must be in the future and later than the current expiry',
    CE_SELF_APPROVE: 'Cannot extend an exemption you requested. Another reviewer must extend it.',
  },
} satisfies Record<string, Partial<Record<ExemptionRefusal, string>>>;

/**
 * Answer `err` when it is a refusal `action` has copy for and return the
 * refusal; otherwise null (the caller rethrows).
 */
function sendRefusal(res: Response, err: unknown, action: keyof typeof REFUSAL_COPY): ExemptionRefusal | null {
  const refusal = exemptionRefusalOf(err);
  const copy: Partial<Record<ExemptionRefusal, string>> = REFUSAL_COPY[action];
  const message = refusal ? copy[refusal] : undefined;
  if (!refusal || message === undefined) return null;
  const { status, code } = REFUSAL_HTTP[refusal];
  sendError(res, status, message, code);
  return refusal;
}

const ExemptionCreateSchema = z.object({
  ruleId: z.string().uuid(),
  entityType: z.enum(RULE_TARGETS),
  entityId: z.string().uuid(),
  entityName: z.string().max(255).optional(),
  reason: z.string().min(1).max(2000),
  // A request that would lapse before anyone could approve it is a mistake,
  // not a waiver — refuse it rather than file a row the sweep closes at once.
  expiresAt: z.string().datetime()
    .refine((v) => Date.parse(v) > Date.now(), { message: 'expiresAt must be in the future' })
    .optional(),
});

const ExemptionExtendSchema = z.object({
  expiresAt: z.string().datetime(),
});

const ExemptionReviewSchema = z.object({
  status: z.enum(COMPLIANCE_EXEMPTION_DECISIONS),
  rejectionReason: z.string().max(2000).optional(),
});

// Validate the GET / filter query: `ruleId` and `entityId` are uuid columns, so
// a malformed value reached Postgres as a cast error → an unhandled 500.
const ExemptionListQuerySchema = z.object({
  ruleId: z.string().uuid().optional(),
  entityType: z.enum(RULE_TARGETS).optional(),
  entityId: z.string().uuid().optional(),
  status: z.enum(COMPLIANCE_EXEMPTION_STATUSES).optional(),
});

const BulkExemptionsSchema = z.object({
  exemptions: z.array(ExemptionCreateSchema).min(1).max(500),
});

/**
 * Requesting an exemption is member self-service: it files a PENDING row that
 * changes no enforcement posture until an admin reviews it (PUT /:id/review,
 * `compliance:write`). So the request routes gate on `compliance:read` — a
 * principal with no compliance capability at all cannot file requests — while
 * the governance decisions keep the write gate.
 */
const requireComplianceRead = requirePermission('compliance:read');

export function createExemptionRoutes(): Router {
  const router = Router();

  // GET / — list exemptions (paginated, filterable)
  router.get('/', requireComplianceRead, withRoute(async ({ req, res, ctx, orgId }) => {
    const { limit, offset } = parsePaginationParams(req.query);
    const r = validateQuery(req, ExemptionListQuerySchema);
    if (!r.ok) return sendBadRequest(res, r.error, ErrorCode.VALIDATION_ERROR);
    const filter = r.value;

    const { exemptions, total } = await complianceExemptionService.list(filter, orgId, limit, offset);
    ctx.log('COMPLETED', 'Listed exemptions', { count: exemptions.length });
    return sendPaginatedNested(res, 'exemptions', exemptions, {
      total, limit, offset,
    });
  }));

  // POST /bulk — bulk-create exemptions in one request (up to 500).
  // Deduped on the (org_id, rule_id, entity_id) unique index in the service: a
  // double-submit (or a batch repeating an entity) skips the rows colliding with
  // a live request instead of erroring, while a rejected/expired/lapsed request for the
  // same entity is reopened as pending. `skipped = requested - created` reports
  // the difference.
  router.post('/bulk', requireComplianceRead, audited('compliance.exemption.request'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, BulkExemptionsSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    const refused = await checkExemptionRules(validation.value.exemptions, orgId, req.user?.parentOrganizationId);
    if (refused) return sendError(res, refused.status, refused.message, refused.status === 403 ? ErrorCode.INSUFFICIENT_PERMISSIONS : ErrorCode.VALIDATION_ERROR);

    const ids = await complianceExemptionService.bulkCreate(validation.value.exemptions, orgId, userId);

    const requested = validation.value.exemptions.length;
    const created = ids.length;
    ctx.log('COMPLETED', 'Bulk exemption insert', { requested, created });
    // A filed request changes no posture, but it is the first half of a
    // two-person decision (requester ≠ approver) — the approval row is only
    // meaningful next to WHO asked. One row for the batch, ids listed.
    if (created > 0) {
      recordAudit({
        action: 'compliance.exemption.request',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'exemption',
        details: { bulk: true, requested, created, ids, ruleIds: [...new Set(validation.value.exemptions.map((e) => e.ruleId))] },
      });
    }
    return sendSuccess(res, 201, {
      created,
      skipped: requested - created,
      ids,
    });
  }));

  // POST / — request a new exemption. Deduped on (org, rule, entity) at the DB
  // level (same unique index as POST /bulk): a triple with a live (pending or
  // approved) request returns a clean 409 instead of the raw unique-violation
  // 500; a rejected, expired or lapsed one is reopened as this new request.
  // `proposable`: this row is decided by someone ELSE holding `compliance:write`
  // (PUT /:id/review below), and that approver is the one reader who cannot
  // otherwise tell the request was drafted by the Ask agent.
  router.post('/', requireComplianceRead, audited('compliance.exemption.request'), proposable, withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, ExemptionCreateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }
    const refused = await checkExemptionRules([validation.value], orgId, req.user?.parentOrganizationId);
    if (refused) return sendError(res, refused.status, refused.message, refused.status === 403 ? ErrorCode.INSUFFICIENT_PERMISSIONS : ErrorCode.VALIDATION_ERROR);

    try {
      const exemption = await complianceExemptionService.create(validation.value, orgId, userId);
      ctx.log('COMPLETED', 'Requested exemption', { id: exemption.id, ruleId: validation.value.ruleId });
      // Metadata only — never the free-text reason.
      recordAudit({
        action: 'compliance.exemption.request',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'exemption',
        targetId: exemption.id,
        details: withProposalProvenance(req.headers, {
          ruleId: exemption.ruleId,
          entityType: exemption.entityType,
          entityId: exemption.entityId,
          expiresAt: exemption.expiresAt ? exemption.expiresAt.toISOString() : null,
        }),
      });
      return sendSuccess(res, 201, { exemption });
    } catch (err) {
      if (sendRefusal(res, err, 'request')) return;
      throw err;
    }
  }));

  // PUT /:id/review — approve or reject an exemption. Approval is a governance
  // decision, so it requires an org admin/owner (any member may *request* an
  // exemption via POST /, but only an admin reviews it). The service still
  // blocks self-approval (CE_SELF_APPROVE) so an admin can't approve their own.
  router.put('/:id/review', requirePermission('compliance:write'), audited('compliance.exemption.approve', 'compliance.exemption.reject'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = uuidParam(req, res, 'id');
    if (!id) return;

    const validation = validateBody(req, ExemptionReviewSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    try {
      const updated = await complianceExemptionService.review(
        id, orgId, userId,
        validation.value.status,
        validation.value.rejectionReason,
      );
      ctx.log('COMPLETED', `Exemption ${validation.value.status}`, { id, status: validation.value.status });

      // Best-effort attributed audit — both decisions. An approval weakens
      // posture; a rejection closes the request (and is what a requester
      // disputes). Metadata only: what is exempted, for whom, who asked, until
      // when — never the request's reason or the rejection text.
      recordAudit({
        action: validation.value.status === 'approved' ? 'compliance.exemption.approve' : 'compliance.exemption.reject',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'exemption',
        targetId: id,
        details: {
          ruleId: updated.ruleId,
          entityType: updated.entityType,
          entityId: updated.entityId,
          requester: updated.createdBy,
          expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
          ...(validation.value.status === 'rejected' && { hasRejectionReason: Boolean(validation.value.rejectionReason) }),
        },
      });

      return sendSuccess(res, 200, { exemption: updated });
    } catch (err) {
      const refusal = sendRefusal(res, err, 'review');
      // A self-approval attempt is the exact thing the two-person rule exists
      // to stop — recorded as a FAILED approval, not just an error response.
      if (refusal === 'CE_SELF_APPROVE') {
        recordAudit({
          action: 'compliance.exemption.approve',
          actorId: actorId({ userId }),
          orgId,
          targetType: 'exemption',
          targetId: id,
          outcome: 'failure',
          details: { refusal },
        });
      }
      if (refusal) return;
      throw err;
    }
  }));

  // PUT /:id/expiry — extend an approved exemption before it lapses. The
  // (org, rule, entity) unique index holds the approved row, so a renewal
  // cannot be filed as a new request; this is the renewal. It approves a longer
  // waiver, so it carries approval's gate, its two-person rule (the requester
  // cannot extend their own) and its audit action, marked `extension`.
  router.put('/:id/expiry', requirePermission('compliance:write'), audited('compliance.exemption.approve'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = uuidParam(req, res, 'id');
    if (!id) return;

    const validation = validateBody(req, ExemptionExtendSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    try {
      const { exemption, previousExpiresAt } = await complianceExemptionService.extendExpiry(
        id, orgId, userId, new Date(validation.value.expiresAt),
      );
      ctx.log('COMPLETED', 'Extended exemption expiry', { id });
      recordAudit({
        action: 'compliance.exemption.approve',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'exemption',
        targetId: id,
        details: {
          extension: true,
          ruleId: exemption.ruleId,
          entityType: exemption.entityType,
          entityId: exemption.entityId,
          requester: exemption.createdBy,
          previousExpiresAt: previousExpiresAt.toISOString(),
          expiresAt: exemption.expiresAt ? exemption.expiresAt.toISOString() : null,
        },
      });
      return sendSuccess(res, 200, { exemption });
    } catch (err) {
      const refusal = sendRefusal(res, err, 'extend');
      if (refusal === 'CE_SELF_APPROVE') {
        recordAudit({
          action: 'compliance.exemption.approve',
          actorId: actorId({ userId }),
          orgId,
          targetType: 'exemption',
          targetId: id,
          outcome: 'failure',
          details: { extension: true, refusal },
        });
      }
      if (refusal) return;
      throw err;
    }
  }));

  // DELETE /:id — revoke an exemption. Admin-gated like PUT /:id/review: revoking
  // re-imposes a rule (can block a previously-compliant entity), so it's an
  // admin action, not something any member should do.
  router.delete('/:id', requirePermission('compliance:write'), audited('compliance.exemption.revoke'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = uuidParam(req, res, 'id');
    if (!id) return;

    const deleted = await complianceExemptionService.delete(id, orgId);
    if (!deleted) return sendEntityNotFound(res, 'Exemption');

    ctx.log('COMPLETED', 'Deleted exemption', { id });

    // Best-effort attributed audit — revoking an exemption re-imposes its rule
    // and can block a previously-compliant entity, so it's a posture change
    // worth recording. Safe scalar metadata only (the re-imposed rule + the
    // entity it covered), never the exemption reason text.
    recordAudit({
      action: 'compliance.exemption.revoke',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'exemption',
      targetId: id,
      details: { ruleId: deleted.ruleId, entityType: deleted.entityType },
    });

    return sendSuccess(res, 200, undefined, 'Exemption deleted');
  }));

  return router;
}
