// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { SYSTEM_ACTOR_ID, audited, sendBadRequest, sendError, sendSuccess, ErrorCode, requireFeature, resolveVisibility, isManagedToolchainPlugin, isSystemAdmin, rejectForbiddenBulkRows, userHasPermission, VisibilitySchema, actorId, PLUGIN_CATALOG_FIELDS, PluginCatalogEditsSchema, type MetadataSources, type QuotaService, recordAudit } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router } from 'express';
import { z } from 'zod';
import { cancelRemediationsOfDeleted } from './delete-plugin.js';
import { catalogEditColumns } from './update-plugin.js';
import { refundPluginSlot } from '../helpers/quota-refund.js';
import { checkUpdateCompliance, needsComplianceRecheck } from '../helpers/update-compliance.js';
import { pluginService } from '../services/plugin-service.js';
import { onVersionWithdrawn } from '../services/version-withdrawal.js';

/**
 * Whitelist of plugin fields that may be set via bulk update.
 * Excludes `orgId`, `id`, `createdAt`, `createdBy`, `deletedAt`, `name`,
 * `version` — those are either tenancy boundaries, immutable, or part of
 * the registry repo path (changing them would orphan pushed images).
 * The catalog fields use the SAME per-field validators as `PUT /plugins/:id`
 * (its `PluginCatalogEditsSchema` shape: category from the catalog set, bounded
 * keywords, trimmed description), so a value the single update refuses can't
 * land on every row through bulk. Unwrapped from the edit schema's
 * `.nullable().optional()`: bulk sets values, it does not clear them.
 */
const catalog = PluginCatalogEditsSchema.shape;
const BulkPluginUpdateDataSchema = z.object({
  isActive: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  category: catalog.category.unwrap().unwrap().optional(),
  description: catalog.description.unwrap().unwrap().optional(),
  keywords: catalog.keywords.unwrap().unwrap().optional(),
  visibility: VisibilitySchema.optional(),
}).strict();


/**
 * Bulk `ids`: FULL UUIDs only. The id filter the CRUD layer builds treats a
 * partial id as a PREFIX (`id::text LIKE 'x%'` — a list-search affordance), so a
 * bulk write accepting free-form strings let `ids: ['']` (or `['a']`) match every
 * plugin in the org (or ~1/16 of it) — and the per-row visibility check, which
 * loads rows by EXACT id, never saw those rows at all.
 */
const BulkIdsSchema = z.array(z.string().uuid()).min(1).max(CoreConstants.MAX_BULK_ITEMS);

/** Parse `ids`, or send the 400 and return null. */
function parseBulkIds(res: Parameters<typeof sendBadRequest>[0], raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    sendBadRequest(res, 'Request body must include a non-empty "ids" array', ErrorCode.VALIDATION_ERROR);
    return null;
  }
  if (raw.length > CoreConstants.MAX_BULK_ITEMS) {
    sendBadRequest(res, `Maximum ${CoreConstants.MAX_BULK_ITEMS} items per bulk operation`, ErrorCode.VALIDATION_ERROR);
    return null;
  }
  const parsed = BulkIdsSchema.safeParse(raw);
  if (!parsed.success) {
    sendBadRequest(res, '"ids" must be full plugin UUIDs', ErrorCode.VALIDATION_ERROR);
    return null;
  }
  return parsed.data;
}

/**
 * Register bulk operation routes for plugins.
 *
 * Expects auth + orgId + `plugins:write` at the parent mount (app-routes.ts). The
 * `bulk_operations` feature gate is attached to each route HERE, not the mount:
 * the mount's gates are prefix layers that also run for every request falling
 * through to later routers (purge/restore), which must not require the feature.
 */
export function createBulkPluginRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();
  const bulkFeature = requireFeature('bulk_operations');

  /** POST /plugins/bulk/delete — Soft-delete multiple plugins by ID */
  router.post('/bulk/delete', bulkFeature, audited('plugin.bulk.delete'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const ids = parseBulkIds(res, req.body?.ids);
    if (!ids) return;

    ctx.log('INFO', 'Bulk delete plugins', { count: ids.length });

    // Delete safety, per row: a version under a pending publish request,
    // published to a listing, or used by the org's pipelines is SKIPPED (bulk
    // has no `force`; delete it on its own with force + step-up) rather than
    // failing the batch.
    const skipped: Array<{ id: string; reason: 'frozen' | 'listed' | 'in_use' | 'managed_toolchain' }> = [];
    for (const row of await pluginService.findByIds(ids, orgId)) {
      if (row.orgId !== orgId) continue; // not the caller's row — bulkDelete skips it
      // A managed toolchain release is deleted only in the Toolchain console.
      if (isManagedToolchainPlugin(row.name)) {
        skipped.push({ id: row.id, reason: 'managed_toolchain' });
        continue;
      }
      const blockers = await pluginService.deleteBlockers(row, orgId);
      const reason = blockers.frozen ? 'frozen' : blockers.listed ? 'listed' : blockers.inUse > 0 ? 'in_use' : null;
      if (reason) skipped.push({ id: row.id, reason });
    }
    const skippedIds = new Set(skipped.map((s) => s.id));
    const toDelete = ids.filter((id) => !skippedIds.has(id.toLowerCase()) && !skippedIds.has(id));

    // Same visibility rule as single-row delete, applied per row inside the
    // query: author-only for `private`, any member for `org`, and
    // `plugins:publish` for `public`. Rows the caller may not delete are
    // skipped rather than failing the batch.
    const deleted = toDelete.length === 0 ? [] : await pluginService.bulkDelete(toDelete, orgId, userId, {
      isSystemAdmin: isSystemAdmin(req),
      canPublish: userHasPermission(req, 'plugins:publish'),
    });

    // Same after-effects as a single delete: refund each slot (period-
    // conditional, then forget the snapshot), promote a new default for every
    // deleted default, and send the withdrawal notice.
    for (const row of deleted) {
      if (refundPluginSlot(quotaService, row, ctx.log.bind(null, 'WARN'))) await pluginService.clearQuotaSnapshot(row.id);
      if (row.isDefault) await pluginService.promoteNextDefault(orgId, row, userId || SYSTEM_ACTOR_ID);
      // As a single delete: the orgs using the version (installers, pipelines)
      // hear it is gone. Fire-and-forget (it never throws).
      void onVersionWithdrawn(row, 'deleted');
    }

    // A deleted version's remediations stop with it.
    await cancelRemediationsOfDeleted(orgId, deleted.map((d) => d.id), ctx.log.bind(null, 'WARN'));

    ctx.log('COMPLETED', 'Bulk delete complete', { requested: ids.length, deleted: deleted.length, skipped: skipped.length });

    // Best-effort attributed audit — ONE event per bulk op, emitted only when
    // rows actually landed. Ids are bounded by MAX_BULK_ITEMS so they're safe to
    // record; plugin ids carry no secrets / AWS account ids.
    if (deleted.length > 0) {
      const deletedIds = deleted.map(d => d.id);
      recordAudit({
        action: 'plugin.bulk.delete',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'plugin',
        // Per item (bounded by MAX_BULK_ITEMS): the id alone is opaque once the
        // row is purged, so each entry also names what it was.
        details: { count: deletedIds.length, ids: deletedIds, items: deleted.map((d) => ({ id: d.id, name: d.name, version: d.version, visibility: d.visibility })) },
      });
    }

    return sendSuccess(res, 200, { deleted: deleted.length, ids: deleted.map(d => d.id), skipped });
  }));

  /** PUT /plugins/bulk/update — Update multiple plugins with the same data */
  router.put('/bulk/update', bulkFeature, audited('plugin.bulk.update'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const ids = parseBulkIds(res, req.body?.ids);
    if (!ids) return;
    const data = req.body?.data;

    if (!data || typeof data !== 'object') {
      return sendBadRequest(res, 'Request body must include a "data" object with fields to update', ErrorCode.VALIDATION_ERROR);
    }

    // Validate the update payload against a strict whitelist — without this,
    // a caller could write internal fields (orgId, deletedAt) or rename
    // (name, version) every plugin in the org with one call.
    const dataValidation = BulkPluginUpdateDataSchema.safeParse(data);
    if (!dataValidation.success) {
      return sendBadRequest(res, `Invalid update data: ${dataValidation.error.message}`, ErrorCode.VALIDATION_ERROR);
    }

    // Same escalation guard the single-update path applies: only holders of
    // `plugins:publish` may set `visibility: 'public'` (resolveVisibility clamps
    // it to `org` otherwise). Without this, any member with the bulk-ops
    // feature could flip every plugin in the org to public.
    const updateData = { ...dataValidation.data };
    if (updateData.visibility !== undefined) {
      updateData.visibility = resolveVisibility(req, updateData.visibility, 'plugins:publish');
    }

    // A default is singular per (name, org). Bulk-setting `isDefault: true` fans
    // out a plain UPDATE, bypassing deployVersion/setDefault's clear-others
    // transaction and leaving several defaults. Promote one via PUT /plugins/:id.
    // (Bulk-clearing `false` is fine.) Mirrors bulk pipeline update.
    if (updateData.isDefault === true) {
      return sendBadRequest(res, 'Cannot set isDefault=true in bulk; promote a default via PUT /plugins/:id', ErrorCode.VALIDATION_ERROR);
    }

    // Same per-row visibility rule as single-row update (requireVisibilityWriteAccess):
    // `public` needs plugins:publish, `private` is author-only, `org` any member.
    // updateMany's read predicate already hides other authors' private rows, but
    // it happily matches PUBLIC rows — so without this a member could bulk-edit
    // (deactivate, re-describe, or downgrade to `org`) a published plugin.
    // Loaded once for both per-row gates below (visibility for non-admins, and
    // the compliance re-check for everyone).
    const recheck = needsComplianceRecheck(updateData);
    // Catalog fields and visibility are frozen on a frozen/listed version.
    const catalogEdited = PLUGIN_CATALOG_FIELDS.some((f) => Object.prototype.hasOwnProperty.call(updateData, f))
      || updateData.visibility !== undefined;
    // Always loaded: the managed-toolchain skip below reads every row's name.
    const matched = await pluginService.findByIds(ids, orgId);
    if (!isSystemAdmin(req) && rejectForbiddenBulkRows(
      req, res, matched, userId, 'plugins:publish',
      'Bulk update rejected: you cannot modify one or more of these plugins',
    )) return;

    // Same rule as single-row update: a version referenced by a
    // publish request, or published to a listing, has its catalog metadata
    // frozen with it. Per row, such a version is SKIPPED with its 409 rather
    // than failing the batch (mirrors bulk delete's skip list).
    const skipped: Array<{ id: string; reason: 'frozen' | 'listed' | 'managed_toolchain'; statusCode: 400 | 409; code: string }> = [];
    // A managed toolchain release is edited only in the Toolchain console.
    for (const row of matched) {
      if (isManagedToolchainPlugin(row.name)) skipped.push({ id: row.id, reason: 'managed_toolchain', statusCode: 400, code: ErrorCode.TOOLCHAIN_USE_CONSOLE });
    }
    if (catalogEdited) {
      for (const row of matched) {
        if (row.orgId !== orgId) continue; // not the caller's row — updateMany won't touch it
        if (isManagedToolchainPlugin(row.name)) continue; // already skipped above
        const onlyVisibility = !PLUGIN_CATALOG_FIELDS.some((f) => Object.prototype.hasOwnProperty.call(updateData, f));
        if (onlyVisibility && row.visibility === updateData.visibility) continue; // no change to a frozen field
        const reason = await pluginService.versionImmutability(row);
        if (reason) skipped.push({ id: row.id, reason, statusCode: 409, code: ErrorCode.PLUGIN_VERSION_FROZEN });
      }
    }
    const skippedIds = new Set(skipped.map((s) => s.id));
    const toUpdate = ids.filter((id) => !skippedIds.has(id.toLowerCase()) && !skippedIds.has(id));

    // Same fail-closed compliance re-check as single-row update, per row: a bulk
    // edit (e.g. flipping visibility) must not turn a compliant plugin
    // non-compliant. Any block rejects the whole batch (mirrors the visibility
    // gate above); an unreachable compliance service rejects it with 503.
    // Judged over exactly the rows the update will APPLY to: another org's row
    // (updateMany pins the org), a managed toolchain release or a frozen /
    // listed version is skipped, so its verdict must not block (or 503) the
    // rows that do change.
    if (recheck) {
      const toUpdateIds = new Set(toUpdate.map((id) => id.toLowerCase()));
      const applied = matched.filter((row) => row.orgId === orgId && toUpdateIds.has(row.id.toLowerCase()));
      const blocked: Array<{ id: string; violations: unknown[] }> = [];
      for (const plugin of applied) {
        const verdict = await checkUpdateCompliance(orgId, plugin, updateData);
        if (verdict.outcome === 'unavailable') {
          ctx.log('ERROR', 'Compliance service unavailable — bulk plugin update rejected', { error: verdict.error });
          return sendError(res, 503, 'Compliance service unavailable — plugin update rejected', ErrorCode.COMPLIANCE_SERVICE_UNAVAILABLE);
        }
        if (verdict.outcome === 'blocked') blocked.push({ id: plugin.id, violations: verdict.violations });
      }
      if (blocked.length > 0) {
        ctx.log('WARN', 'Bulk plugin update blocked by compliance', { blocked: blocked.length });
        return sendError(res, 403, 'Bulk update blocked by compliance rules', ErrorCode.COMPLIANCE_VIOLATION, { blocked });
      }
    }

    ctx.log('INFO', 'Bulk update plugins', { count: toUpdate.length, skipped: skipped.length });

    // pluginService.updateMany runs the per-row post-update lifecycle (cache
    // invalidation + compliance entity event), same as a single-row update.
    // Catalog edits go through the single update's `catalogEditColumns`, so
    // every edited field's provenance becomes `user` — merged into each row's
    // own `metadataSources` (a later catalog re-derive must not overwrite it).
    const { metadataSources: sourcesPatch, ...catalogColumns } = catalogEditColumns(updateData, {});
    const updated = toUpdate.length === 0 ? [] : await pluginService.updateMany(
      { id: toUpdate },
      { ...updateData, ...catalogColumns },
      orgId,
      userId,
      ...(sourcesPatch ? [{ mergeMetadataSources: sourcesPatch as MetadataSources }] as const : []),
    );

    ctx.log('COMPLETED', 'Bulk update complete', { requested: ids.length, updated: updated.length, skipped: skipped.length });

    // Same after-effect as a single-row deactivation: the orgs whose pipelines
    // use a version this batch deactivated hear it. Fire-and-forget per row
    // (it never throws), so a large batch doesn't wait on the reference reads.
    if (updateData.isActive === false) {
      for (const row of updated) {
        const prior = matched.find((m) => m.id === row.id);
        if (prior?.isActive !== false) void onVersionWithdrawn(row, 'deactivated');
      }
    }

    // Best-effort attributed audit — ONE event per bulk op, emitted only when
    // rows actually changed. Ids are bounded by MAX_BULK_ITEMS so they're safe
    // to record; plugin ids carry no secrets / AWS account ids.
    if (updated.length > 0) {
      const updatedIds = updated.map(u => u.id);
      recordAudit({
        action: 'plugin.bulk.update',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'plugin',
        // Per item: the new values (one `after` for the batch) and, where the
        // row was loaded for a gate above, its prior values for those fields.
        details: {
          count: updatedIds.length,
          ids: updatedIds,
          fields: Object.keys(updateData),
          after: updateData,
          items: updated.map((u) => {
            const prior = matched.find((m) => m.id === u.id) as Record<string, unknown> | undefined;
            return {
              id: u.id,
              name: u.name,
              version: u.version,
              ...(prior && { before: Object.fromEntries(Object.keys(updateData).map((k) => [k, prior[k] ?? null])) }),
            };
          }),
        },
      });
    }

    return sendSuccess(res, 200, { updated: updated.length, skipped });
  }));

  return router;
}
