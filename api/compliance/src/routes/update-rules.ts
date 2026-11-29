// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendSuccess, sendBadRequest, sendEntityNotFound, ErrorCode, audited, getParam, requirePermission, validateBody, actorId, recordAudit } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { ComplianceRuleUpdateSchema, INVERTED_WINDOW_MESSAGE, isWindowInverted } from './rule-schemas.js';
import { auditedChanges } from '../helpers/audit-changes.js';
import { rejectIfInheritedRule } from '../helpers/inherited-rule-guard.js';
import { complianceRuleService } from '../services/compliance-rule-service.js';

/** The enforcement-bearing rule fields whose old and new values the update audit records. */
const RULE_AUDITED_FIELDS = [
  'field', 'operator', 'value', 'conditions', 'conditionMode', 'severity', 'target', 'priority', 'policyId',
  'isActive', 'isDefault', 'tags', 'effectiveFrom', 'effectiveUntil', 'scope', 'suppressNotification', 'propagateToChildren',
] as const;

export function createUpdateRuleRoutes(): Router {
  const router = Router();

  router.put('/:id', requirePermission('compliance:write'), audited('compliance.rule.update'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendBadRequest(res, 'Rule ID is required', ErrorCode.MISSING_REQUIRED_FIELD);

    const validation = validateBody(req, ComplianceRuleUpdateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    const { expectedUpdatedAt, ...body } = validation.value;

    // The prior row: the audit's before → after, and the stored bound a
    // one-sided window edit is checked against.
    const before = await complianceRuleService.findById(id, orgId);
    if (before) {
      const from = body.effectiveFrom !== undefined ? body.effectiveFrom : before.effectiveFrom;
      const until = body.effectiveUntil !== undefined ? body.effectiveUntil : before.effectiveUntil;
      if (isWindowInverted(from, until)) {
        return sendBadRequest(res, `effectiveUntil: ${INVERTED_WINDOW_MESSAGE}`, ErrorCode.VALIDATION_ERROR);
      }
    }
    const updateData: Record<string, unknown> = { ...body };

    if (body.effectiveFrom !== undefined) {
      updateData.effectiveFrom = body.effectiveFrom ? new Date(body.effectiveFrom) : null;
    }
    if (body.effectiveUntil !== undefined) {
      updateData.effectiveUntil = body.effectiveUntil ? new Date(body.effectiveUntil) : null;
    }

    // A bad regex operator or an unknown `set:` tag raises a ValidationError,
    // which `withRoute` answers as a 400 — no try/catch here. A stale
    // `expectedUpdatedAt` raises ConcurrencyConflictError → 412.
    const updated = await complianceRuleService.update(id, updateData, orgId, userId, { expectedUpdatedAt });
    if (!updated) {
      // Not in the caller's org — a team editing its parent's propagated rule gets a clear 403.
      if (await rejectIfInheritedRule(req, res, id)) return;
      return sendEntityNotFound(res, 'Rule');
    }

    ctx.log('COMPLETED', 'Updated compliance rule', { id: updated.id, name: updated.name });

    // Best-effort attributed audit — the rule update succeeded. Safe scalar
    // metadata only; never the full rule definition.
    recordAudit({
      action: 'compliance.rule.update',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'rule',
      targetId: updated.id,
      details: { name: updated.name, target: updated.target, scope: updated.scope, changes: auditedChanges(before, updated, RULE_AUDITED_FIELDS) },
    });

    return sendSuccess(res, 200, { rule: updated });
  }));

  return router;
}
