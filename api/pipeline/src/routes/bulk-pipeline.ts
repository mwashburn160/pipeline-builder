// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import {
  sendBadRequest,
  sendError,
  sendSuccess,
  ErrorCode,
  errorMessage,
  requireFeature,
  requirePermission,
  validateBulkArray,
  PipelineCreateSchema,
  PipelineUpdateSchema,
  isSystemAdmin,
  rejectForbiddenBulkRows,
  userHasPermission,
  audited,
  actorId,
  proposable,
  recordAudit,
} from '@pipeline-builder/api-core';
import type { QuotaService } from '@pipeline-builder/api-core';
import { createAuthenticatedWithOrgRoute, withQuotaReservation, withRoute } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router } from 'express';
import { z } from 'zod';
import { checkPipelineUpdateCompliance, isComplianceRelevantUpdate } from '../helpers/pipeline-update-compliance.js';
import { alignPipelineUpdateIdentity, auditedChanges, buildPipelineUpdateData, complianceBlockedDetails, createElectionRefusal, createOnePipeline, pipelineUpdateIdentityRefusal, pluginWarningsField, preparePipelineCreate, validatePipelineWrite } from '../helpers/pipeline-write.js';
import { recordPipelineResolution } from '../helpers/plugin-contract-check.js';
import type { PluginWarning } from '../helpers/plugin-save-check.js';
import { electionRefusal } from '../helpers/remediation-settings.js';
import { pipelineService, type PipelineUpdate } from '../services/pipeline-service.js';

/**
 * Bulk update/delete `ids` must be FULL UUIDs. `pipelineService.update(id)` goes
 * through the CRUD layer's id filter, which treats a partial id as a PREFIX
 * (`id::text LIKE 'x%'`): a free-form `ids: ['']` would update EVERY pipeline in
 * the org, while the per-row visibility check below (exact `inArray`) matched
 * nothing and so forbade nothing.
 */
const FullUuid = z.string().uuid();
const nonUuidIds = (ids: unknown[]): boolean => ids.some((id) => !FullUuid.safeParse(id).success);

/**
 * Validated UUIDs, lower-cased and de-duplicated. A UUID matches the column in
 * any case, but rows come back lower-case — so a mixed-case id would miss its
 * own row in every per-id lookup (the compliance re-check, the audit `before`).
 */
const canonicalIds = (ids: string[]): string[] => [...new Set(ids.map((id) => id.toLowerCase()))];

/**
 * Register bulk operation routes for pipelines.
 *
 * Each route owns its full guard chain (auth + orgId, then
 * `requirePermission('pipelines:write')` + `requireFeature('bulk_operations')`)
 * so the parent can mount this router plainly on the shared '/pipelines' prefix
 * without the write-permission / feature guards leaking onto sibling reads.
 */
export function createBulkPipelineRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();

  // Guard chain shared by every bulk write route: authenticate + resolve orgId,
  // then require the write permission and the bulk_operations feature.
  const bulkGuards = [
    ...createAuthenticatedWithOrgRoute(),
    requirePermission('pipelines:write'),
    requireFeature('bulk_operations'),
  ];

  /** POST /pipelines/bulk/create — Create multiple pipelines in one request */
  router.post('/bulk/create', ...bulkGuards, audited('pipeline.create', 'pipeline.update', 'pipeline.remediation-upgrades.update'), proposable, withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const bulk = validateBulkArray<unknown>(req.body?.pipelines, 'pipelines', CoreConstants.MAX_BULK_ITEMS);
    if ('error' in bulk) return sendBadRequest(res, bulk.error, ErrorCode.VALIDATION_ERROR);
    const pipelines = bulk.value;

    // Same opt-in as single create: without `?upsert=true` an item whose slot is
    // taken fails with the service's 409 message instead of overwriting the row.
    const upsert = req.query.upsert === 'true';

    ctx.log('INFO', 'Bulk create pipelines', { count: pipelines.length, upsert });

    // One id shared by every per-item audit event, so a reviewer can regroup
    // the request's rows (each event still names its own pipeline).
    const batchId = randomUUID();

    const results: {
      created: number;
      updated: number;
      failed: number;
      items: Array<{ index: number; visibility?: string; id?: string; pluginWarnings?: PluginWarning[] }>;
      errors: Array<{ index: number; error: string }>;
    } = { created: 0, updated: 0, failed: 0, items: [], errors: [] };

    for (let i = 0; i < pipelines.length; i++) {
      const raw = pipelines[i];

      // Per-item schema validation (matches single-create semantics).
      const parsed = PipelineCreateSchema.safeParse(raw);
      if (!parsed.success) {
        results.failed++;
        results.errors.push({ index: i, error: parsed.error.message });
        continue;
      }
      const body = parsed.data;

      // Per-item templates + plugin contracts, before any quota is reserved.
      const check = await validatePipelineWrite(body, orgId, req.user?.parentOrganizationId);
      if (check.rejection) {
        results.failed++;
        results.errors.push({ index: i, error: check.rejection.message });
        continue;
      }

      let prepared: Awaited<ReturnType<typeof preparePipelineCreate>>;
      try {
        prepared = await preparePipelineCreate(req, body, orgId, { upsert });
      } catch (err) {
        results.failed++;
        results.errors.push({ index: i, error: errorMessage(err) });
        continue;
      }
      if ('rejection' in prepared) {
        results.failed++;
        results.errors.push({ index: i, error: prepared.rejection.message });
        continue;
      }

      // The item's plugin security fixes election — single-create's rule.
      const electionRejection = await createElectionRefusal(body, prepared, orgId, req.user?.parentOrganizationId);
      if (electionRejection) {
        results.failed++;
        results.errors.push({ index: i, error: electionRejection.message });
        continue;
      }

      // Reserve quota per item — fail-closed under contention, matching
      // single-create. The reservation's minted service token (never the end-user
      // bearer) also authenticates the downstream compliance call.
      const reserved = await withQuotaReservation({
        quotaService, orgId, type: 'pipelines', serviceName: 'pipeline', logWarn: ctx.log.bind(null, 'WARN'),
      }, async (slot) => {
        const outcome = await createOnePipeline(req, body, prepared, {
          orgId, userId, serviceAuth: slot.serviceAuth, upsert, auditDetails: { bulk: true, batchId },
        });

        if (outcome.status !== 'saved') {
          slot.refund();
          results.failed++;
          results.errors.push({
            index: i,
            error: outcome.status === 'blocked'
              ? `Compliance blocked: ${outcome.violations.map(v => v.message).join('; ')}`
              : outcome.error,
          });
          return;
        }

        if (outcome.inserted) {
          results.created++;
        } else {
          // `?upsert=true` UPDATED an existing default (not a net-new pipeline), so
          // the `pipelines` create-quota slot wasn't consumed — give it back, or
          // re-running a bulk create for the same org/project silently burns
          // per-period create quota.
          results.updated++;
          slot.refund();
        }
        results.items.push({ index: i, visibility: prepared.visibility, id: outcome.pipeline.id, ...pluginWarningsField(check.pluginWarnings) });
      }, (err) => {
        results.failed++;
        results.errors.push({ index: i, error: errorMessage(err) });
      });
      if (reserved.status === 'denied') {
        const { reservation } = reserved;
        results.failed++;
        // Distinguish "couldn't confirm" (quota service down — retryable) from a real limit.
        results.errors.push({
          index: i,
          error: reservation.unavailable
            ? 'Quota service unavailable — could not confirm the pipelines quota; retry shortly'
            : `Quota exceeded: ${reservation.quota.used}/${reservation.quota.limit}`,
        });
      }
    }

    ctx.log('COMPLETED', 'Bulk create complete', {
      created: results.created,
      updated: results.updated,
      failed: results.failed,
    });

    // The status says what happened, not just that the request was read: 201
    // when every item was saved, 207 (Multi-Status) when some failed, and 422
    // when NOTHING was saved — a 2xx there let a client that only checks the
    // status report a bulk import that created nothing as a success. The
    // per-item body is the same in every case (the error envelope's `details`).
    if (results.failed === 0) return sendSuccess(res, 201, results);
    if (results.failed < pipelines.length) return sendSuccess(res, 207, results);
    return sendError(res, 422, `No pipeline was saved: all ${results.failed} items failed`, undefined, results);
  }));

  /** POST /pipelines/bulk/delete — Soft-delete multiple pipelines by ID */
  router.post('/bulk/delete', ...bulkGuards, audited('pipeline.delete'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const bulk = validateBulkArray<string>(req.body?.ids, 'ids', CoreConstants.MAX_BULK_ITEMS);
    if ('error' in bulk) return sendBadRequest(res, bulk.error, ErrorCode.VALIDATION_ERROR);
    if (nonUuidIds(bulk.value)) return sendBadRequest(res, '"ids" must be full pipeline UUIDs', ErrorCode.VALIDATION_ERROR);
    // A repeated id is one pipeline: write and audit it once (see canonicalIds).
    const ids = canonicalIds(bulk.value);

    ctx.log('INFO', 'Bulk delete pipelines', { count: ids.length });

    // Apply the SAME visibility rule as single-row delete, per row: author-only
    // for `private`, any member for `org`, `pipelines:publish` for `public`.
    if (!isSystemAdmin(req)) {
      const matched = await pipelineService.findByIds(ids, orgId);
      if (rejectForbiddenBulkRows(req, res, matched, userId, 'pipelines:publish', 'Bulk delete rejected: you cannot delete one or more of these pipelines')) return;
    }

    const deleted = await pipelineService.bulkDelete(ids, orgId, userId, {
      isSystemAdmin: isSystemAdmin(req),
      canPublish: userHasPermission(req, 'pipelines:publish'),
    });

    ctx.log('COMPLETED', 'Bulk delete complete', { requested: ids.length, deleted: deleted.length });

    // Best-effort attributed audit per row actually deleted, regrouped by batchId.
    const batchId = randomUUID();
    for (const d of deleted) {
      recordAudit({
        action: 'pipeline.delete',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline',
        targetId: d.id,
        details: { bulk: true, batchId },
      });
    }

    sendSuccess(res, 200, { deleted: deleted.length, ids: deleted.map(d => d.id) });
  }));

  /** PUT /pipelines/bulk/update — Update multiple pipelines with the same data */
  router.put('/bulk/update', ...bulkGuards, audited('pipeline.update', 'pipeline.remediation-upgrades.update'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const bulk = validateBulkArray<string>(req.body?.ids, 'ids', CoreConstants.MAX_BULK_ITEMS);
    if ('error' in bulk) return sendBadRequest(res, bulk.error, ErrorCode.VALIDATION_ERROR);
    if (nonUuidIds(bulk.value)) return sendBadRequest(res, '"ids" must be full pipeline UUIDs', ErrorCode.VALIDATION_ERROR);
    // A repeated id is one pipeline: write and audit it once (see canonicalIds).
    const ids = canonicalIds(bulk.value);

    if (!req.body?.data || typeof req.body.data !== 'object') {
      return sendBadRequest(res, 'Request body must include a "data" object with fields to update', ErrorCode.VALIDATION_ERROR);
    }

    // Schema-validate the shared update payload.
    const parsed = PipelineUpdateSchema.safeParse(req.body.data);
    if (!parsed.success) {
      return sendBadRequest(res, parsed.error.message, ErrorCode.VALIDATION_ERROR);
    }
    const validData = parsed.data;

    // Templates + plugin contracts of the shared payload — one verdict for every row.
    const check = await validatePipelineWrite(validData, orgId, req.user?.parentOrganizationId);
    if (check.rejection) return sendError(res, check.rejection.status, check.rejection.message, check.rejection.code, check.rejection.details);

    // The shared payload can change the compliance posture of every row (same
    // rule as single update) — then each row must be re-checked against its own
    // existing state. The rows are loaded once for that, the visibility gate, and
    // the audit's per-row before values.
    const complianceRelevant = isComplianceRelevantUpdate(validData);
    const matched = await pipelineService.findByIds(ids, orgId);

    // Same per-row visibility rule as single-row update (see bulk delete above).
    if (!isSystemAdmin(req) && rejectForbiddenBulkRows(req, res, matched, userId, 'pipelines:publish', 'Bulk update rejected: you cannot modify one or more of these pipelines')) return;

    // A default is singular per (project, org). Bulk-setting `isDefault: true`
    // would fan out plain per-row updates, bypassing setDefault()'s clear-others
    // transaction and leaving multiple defaults. Promote a default via the
    // single-pipeline PUT instead. (Bulk-clearing `false` is fine.)
    if (validData.isDefault === true) {
      return sendBadRequest(res, 'Cannot set isDefault=true in bulk; promote a default via PUT /pipelines/:id', ErrorCode.VALIDATION_ERROR);
    }

    // Same column writes as single update (incl. catalog metadata + admin-only
    // ownership); only an explicit `isDefault: false` demotion rides along.
    const updateData: Record<string, unknown> = {
      ...buildPipelineUpdateData(req, validData),
      ...(validData.isDefault === false ? { isDefault: false } : {}),
    };

    // The plugin security fixes election: one check for the shared payload
    // (every row is the caller's org), 403 when the org forbids pipeline apply.
    if (validData.remediationUpgrades !== undefined) {
      const refusal = await electionRefusal(validData.remediationUpgrades, orgId, req.user?.parentOrganizationId);
      if (refusal) return sendError(res, 403, refusal, ErrorCode.PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED);
      updateData.remediationUpgrades = validData.remediationUpgrades;
    }

    ctx.log('INFO', 'Bulk update pipelines', { count: ids.length });

    // updateMany flattens array `id` filters to a single value, so fan out
    // per-ID updates instead. CrudService.update handles its own per-row
    // transaction + lifecycle hook.
    //
    // Use allSettled — NOT Promise.all — so one rejected update() can't discard
    // the isolation of the rest: earlier rows may already have committed, and a
    // single throw under Promise.all would surface a blanket 500 that hides
    // them. Instead accumulate per-index errors like bulk/create does.
    //
    // Compliance (fail-closed, per row — mirrors bulk create): a row the payload
    // would make non-compliant, or that can't be checked because compliance is
    // down, is reported in errors[] and NOT updated. A row absent from `matched`
    // isn't visible to the caller, so the update couldn't touch it either — it is
    // skipped rather than written unchecked.
    const matchedById = new Map(matched.map((p) => [p.id, p]));
    const renames = updateData.pipelineName !== undefined || updateData.props !== undefined;
    const batchId = randomUUID();
    const settled = await Promise.allSettled(
      ids.map(async (id) => {
        // Each row's name and props agree (see alignPipelineUpdateIdentity): a
        // rename alone rewrites that row's STORED props, guarded on the row read
        // above so a concurrent props edit fails that row instead of being lost.
        const existing = matchedById.get(id);
        if (!existing && renames) return null;
        const aligned = existing && renames
          ? alignPipelineUpdateIdentity({ ...updateData, ...(updateData.props ? { props: structuredClone(updateData.props) } : {}) }, existing)
          : { data: updateData, fromStored: false };
        const rowData = aligned.data;
        // Each row's identity, as single update checks it (the shared payload
        // may suit one row and rename another's deployed stack).
        if (existing && renames) {
          const identityRefusal = await pipelineUpdateIdentityRefusal(existing, rowData, orgId);
          if (identityRefusal) throw new Error(identityRefusal.message);
        }
        if (complianceRelevant) {
          if (!existing) return null;
          const verdict = await checkPipelineUpdateCompliance(orgId, existing, rowData);
          if (verdict.status === 'blocked') {
            recordAudit({
              action: 'pipeline.update',
              actorId: actorId({ userId }),
              orgId,
              targetType: 'pipeline',
              targetId: id,
              outcome: 'failure',
              details: { fields: Object.keys(updateData), bulk: true, batchId, ...complianceBlockedDetails(verdict.violations) },
            });
            throw new Error(`Compliance blocked: ${verdict.violations.map((v) => v.message).join('; ')}`);
          }
          if (verdict.status === 'unavailable') {
            throw new Error('Compliance service unavailable — pipeline update rejected');
          }
        }
        return pipelineService.update(id, rowData as PipelineUpdate, orgId, userId, aligned.fromStored && existing?.updatedAt ? { expectedUpdatedAt: existing.updatedAt } : {});
      }),
    );

    const updatedRows: Array<NonNullable<Awaited<ReturnType<typeof pipelineService.update>>>> = [];
    const errors: Array<{ index: number; error: string }> = [];
    settled.forEach((outcome, i) => {
      if (outcome.status === 'fulfilled') {
        // A null result means the row didn't match (already deleted / wrong
        // org) — not an error, just nothing updated.
        if (outcome.value) updatedRows.push(outcome.value);
      } else {
        errors.push({ index: i, error: errorMessage(outcome.reason) });
      }
    });
    const updatedCount = updatedRows.length;

    ctx.log('COMPLETED', 'Bulk update complete', {
      requested: ids.length,
      updated: updatedCount,
      failed: errors.length,
    });

    // What each updated config now resolves to (the report's declared side, and
    // the reference set a plugin version's removal guard reads). AWAITED before
    // the response, so a plugin delete issued after it sees the dropped
    // references; never throws.
    if (validData.props !== undefined) {
      for (const u of updatedRows) await recordPipelineResolution(u.id, orgId, req.user?.parentOrganizationId, u.props);
    }

    // Best-effort attributed audit per row actually updated: one event per
    // pipeline sharing the request's batchId, each with that row's own
    // before/after values (rows differ, so one aggregate diff would be wrong).
    for (const u of updatedRows) {
      const before = matchedById.get(u.id);
      recordAudit({
        action: 'pipeline.update',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline',
        targetId: u.id,
        details: {
          fields: Object.keys(updateData),
          bulk: true,
          batchId,
          ...(before ? { changes: auditedChanges(before, u) } : {}),
        },
      });
      const electionBefore = before?.remediationUpgrades ?? 'inherit';
      if (updateData.remediationUpgrades !== undefined && electionBefore !== u.remediationUpgrades) {
        recordAudit({
          action: 'pipeline.remediation-upgrades.update',
          actorId: actorId({ userId }),
          orgId,
          targetType: 'pipeline',
          targetId: u.id,
          details: { pipelineName: u.pipelineName, bulk: true, batchId, before: electionBefore, after: u.remediationUpgrades },
        });
      }
    }

    // One shared payload, so one set of plugin warnings for every updated row.
    sendSuccess(res, 200, { updated: updatedCount, failed: errors.length, errors, ...pluginWarningsField(check.pluginWarnings) });
  }));

  return router;
}
