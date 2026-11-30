// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  SYSTEM_ACTOR_ID,
  getParam,
  ErrorCode,
  resolveVisibility,
  sendBadRequest,
  sendError,
  sendSuccess,
  sendPaginatedNested,
  sendEntityNotFound,
  parsePaginationParams,
  normalizeArrayFields,
  pickDefined,
  validateQuery,
  validateBody,
  requirePermission,
  requireVisibilityWriteAccess,
  requireStepUp,
  loadAndRestore,
  loadAndPurge,
  PipelineTemplateFilterSchema,
  PipelineTemplateCreateSchema,
  PipelineTemplateUpdateSchema,
  InstantiateTemplateSchema,
  type TemplateInput,
  audited,
  actorId,
  proposable,
  recordAudit,
  withProposalProvenance,
} from '@pipeline-builder/api-core';
import { createAuthenticatedWithOrgRoute, withRoute } from '@pipeline-builder/api-server';
import { pipelineTemplatableView, tokenize } from '@pipeline-builder/pipeline-core';
import { Router } from 'express';
import { z } from 'zod';
import { instantiateTemplateProps } from '../helpers/instantiate-template.js';
import { organizationMismatch, pipelineOrganizationOf } from '../helpers/pipeline-organization.js';
import { validatePipelineTemplates } from '../helpers/pipeline-template-validator.js';
import { pipelineSourceRefusal } from '../helpers/pipeline-write.js';
import { checkPipelinePlugins, type PluginWarning } from '../helpers/plugin-save-check.js';
import { withoutToolchainPin } from '../helpers/template-props.js';
import { pipelineTemplateService } from '../services/pipeline-template-service.js';

/**
 * The update body plus the optimistic-concurrency token (`expectedUpdatedAt`,
 * the `updatedAt` the editor loaded): stale → 412 PRECONDITION_FAILED, absent →
 * last write wins. Never a column write (updateData picks columns).
 */
const PipelineTemplateUpdateRequestSchema = PipelineTemplateUpdateSchema.extend({
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

/**
 * Every `{{ vars.X }}` placeholder in a template's templatable fields must be
 * backed by a declared input (or a key already present in `props.vars`, or carry
 * a `| default:`) — otherwise instantiation omits it and it fails opaquely at
 * synth (or, in the source, at instantiate). Returns the undeclared var names.
 *
 * Only the fields the pipeline contract resolves are scanned — `project`, each
 * `vars.*` value, the metadata synth merges (`global` ← `defaults.metadata` ←
 * `synth.metadata`, read through pipeline-core's `pipelineTemplatableView`),
 * and the `synth.source` identity fields instantiate bakes (every string but
 * `options.token`, which resolves at synth against the `pipeline.*` scope).
 * Each is tokenized INDIVIDUALLY (every such field is under the tokenizer's
 * per-field size cap and was already shape-validated by `validatePipelineTemplates`,
 * so a throw here would signal a real bug, not a large/quoted body).
 */
function undeclaredVars(props: Record<string, unknown> | undefined, inputs: TemplateInput[]): string[] {
  const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  const view = pipelineTemplatableView(props ?? {});

  const declared = new Set<string>((inputs ?? []).map((i) => i.name));
  for (const k of Object.keys(view.vars)) declared.add(k);

  const fields: string[] = [];
  if (typeof view.project === 'string') fields.push(view.project);
  for (const v of Object.values(view.metadata)) if (typeof v === 'string') fields.push(v);
  for (const v of Object.values(view.vars)) if (typeof v === 'string') fields.push(v);
  const source = asRecord(asRecord(props?.synth).source);
  for (const v of Object.values(source)) if (typeof v === 'string') fields.push(v);
  for (const [k, v] of Object.entries(asRecord(source.options))) if (k !== 'token' && typeof v === 'string') fields.push(v);

  const missing = new Set<string>();
  for (const field of fields) {
    if (!field.includes('{{')) continue;
    let tokens;
    try { tokens = tokenize(field); } catch { continue; }
    for (const t of tokens) {
      if (t.kind !== 'expr' || t.defaultValue !== undefined) continue;
      if (t.path[0] === 'vars' && t.path[1] && !declared.has(t.path[1])) missing.add(t.path[1]);
    }
  }
  return [...missing];
}

/**
 * Read side of the `private` rung, for the paths that DON'T go through the SQL
 * visibility predicate — currently the tombstone listing, which is org-scoped by
 * the shared soft-delete code path. Fails closed on a missing viewer.
 */
function canSeeTemplate(
  template: { visibility?: string; createdBy?: string },
  userId: string,
  isSuperAdmin: boolean,
): boolean {
  if (isSuperAdmin || template.visibility !== 'private') return true;
  return !!userId && template.createdBy === userId;
}

/** Ownership reassignment (ownerId/ownerType) is admin-only. */
function canReassignOwner(req: { user?: { isAdmin?: boolean; isSuperAdmin?: boolean } }): boolean {
  return req.user?.isAdmin === true || req.user?.isSuperAdmin === true;
}

/**
 * Golden-path pipeline templates: list/get the catalog, author templates
 * (`templates:write`), and instantiate a template into a concrete pipeline
 * `props` a developer can then create through the normal pipeline-create path.
 */
export function createPipelineTemplateRoutes(): Router {
  const router: Router = Router();

  // GET /pipeline-templates — paginated catalog list
  router.get('/', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:read'), withRoute(async ({ req, res, ctx, orgId }) => {
    const filter = validateQuery(req, PipelineTemplateFilterSchema);
    if (!filter.ok) return sendBadRequest(res, filter.error);

    const { limit, offset, sortBy, sortOrder } = parsePaginationParams(req.query as Record<string, unknown>);
    const includeTotal = req.query.includeTotal === 'true';
    const parentOrgId = req.user?.parentOrganizationId;

    // The viewer (for the per-user `private` rung) is stamped by the service
    // from the request's tenant context — never from the query string.
    const result = await pipelineTemplateService.findPaginated(filter.value, orgId, { limit, offset, sortBy, sortOrder, includeTotal }, parentOrgId);

    ctx.log('COMPLETED', 'Listed pipeline templates', { count: result.data.length });
    return sendPaginatedNested(res, 'templates', result.data.map(r => normalizeArrayFields(r, ['keywords'])), {
      total: result.total, limit: result.limit, offset: result.offset, hasMore: result.hasMore, nextCursor: result.nextCursor,
    });
  }));

  // GET /pipeline-templates/deleted — org's soft-deleted template tombstones
  // (most-recently-deleted first), powering the "recently deleted" restore UI.
  // Registered BEFORE `/:id` so the literal path isn't swallowed by the id matcher.
  router.get('/deleted', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:read'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>);
    const deleted = await pipelineTemplateService.findDeleted(orgId, { limit, offset });

    // `findDeleted` applies the private rung itself (CrudService
    // `tombstoneVisibilityConditions`). This filter is defence in depth, and
    // `canSeeTemplate` is the authority on what a template viewer may see.
    const visible = deleted.filter((t) => canSeeTemplate(t, userId, req.user?.isSuperAdmin === true));

    ctx.log('COMPLETED', 'Listed deleted pipeline templates', { count: visible.length });
    return sendSuccess(res, 200, { templates: visible.map(r => normalizeArrayFields(r, ['keywords'])) });
  }));

  // GET /pipeline-templates/:id
  router.get('/:id', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:read'), withRoute(async ({ req, res, ctx, orgId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendBadRequest(res, 'Template ID is required.', ErrorCode.MISSING_REQUIRED_FIELD);

    const result = await pipelineTemplateService.findById(id, orgId, req.user?.parentOrganizationId);
    if (!result) return sendEntityNotFound(res, 'Template');

    ctx.log('COMPLETED', 'Retrieved pipeline template', { id: result.id });
    return sendSuccess(res, 200, { template: normalizeArrayFields(result, ['keywords']) });
  }));

  // POST /pipeline-templates/:id/instantiate — render a template into pipeline props.
  // Returns a BuilderProps (with vars baked in) the caller submits via the normal
  // create endpoint, so compliance + quota still apply at actual creation.
  router.post('/:id/instantiate', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:read'), withRoute(async ({ req, res, ctx, orgId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendBadRequest(res, 'Template ID is required.', ErrorCode.MISSING_REQUIRED_FIELD);

    const validation = validateBody(req, InstantiateTemplateSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);

    const template = await pipelineTemplateService.findById(id, orgId, req.user?.parentOrganizationId);
    if (!template) return sendEntityNotFound(res, 'Template');

    // The rendered pipeline belongs to the caller's org: its organization is the
    // org's identity, as the create will set it (a different one is a 400).
    const organization = await pipelineOrganizationOf(orgId);
    const mismatch = organizationMismatch([validation.value.organization], organization, 'create');
    if (mismatch) return sendError(res, mismatch.status, mismatch.message, mismatch.code, mismatch.details);

    let props: Record<string, unknown>;
    try {
      props = instantiateTemplateProps(template, { ...validation.value, organization });
    } catch (err) {
      return sendBadRequest(res, (err as Error).message, ErrorCode.VALIDATION_ERROR);
    }

    // A template that carries a source: the values filled into it must make one
    // that deploys (a create would refuse it later, after every input is typed).
    // A template without one is left for the form to add it.
    if ((props.synth as { source?: unknown } | undefined)?.source !== undefined) {
      const refusal = pipelineSourceRefusal(props);
      if (refusal) return sendError(res, refusal.status, refusal.message, refusal.code, refusal.details);
    }

    // The plugin versions the template references, as THIS org would resolve
    // them. Nothing here refuses: anything that would trouble the create — an
    // unresolvable reference, a vulnerable or unscanned version — comes back as a
    // graded warning, so the user learns it before filling in every input.
    const check = await checkPipelinePlugins(props, orgId, req.user?.parentOrganizationId);
    const pluginWarnings: PluginWarning[] = [
      ...check.refusals.filter((v) => v.refusal).map((v): PluginWarning => ({
        stepKey: v.step, plugin: v.plugin, code: v.refusal!.code, severity: 'error', message: v.refusal!.message,
      })),
      ...check.warnings,
    ];

    ctx.log('COMPLETED', 'Instantiated pipeline template', { id, pluginWarnings: pluginWarnings.length });
    return sendSuccess(res, 200, {
      props,
      description: template.description ?? undefined,
      keywords: template.keywords ?? [],
      ...(pluginWarnings.length > 0 ? { pluginWarnings } : {}),
    });
  }));

  // POST /pipeline-templates — author a template
  router.post('/', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:write'), audited('pipeline_template.create'), proposable, withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, PipelineTemplateCreateSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const body = validation.value;

    // Validate the `{{ }}` tokens in the template body (shape/roots/cycles).
    try {
      validatePipelineTemplates({ props: body.props }, { template: true });
    } catch (err) {
      return sendBadRequest(res, (err as Error).message, ErrorCode.TEMPLATE_VALIDATION_FAILED);
    }

    // Every `{{ vars.X }}` must be a declared input — caught here, not at synth.
    const missing = undeclaredVars(body.props, (body.inputs ?? []) as TemplateInput[]);
    if (missing.length > 0) {
      return sendBadRequest(res, `Template references undeclared vars: ${missing.join(', ')}. Add them to inputs[] or give the placeholder a default.`, ErrorCode.TEMPLATE_VALIDATION_FAILED);
    }

    // Reject a same-org name collision rather than silently upserting (which would
    // overwrite the existing body AND reassign its ownership to the re-creator).
    // Checked ORG-WIDE and visibility-blind, because the `(name, org_id)` unique
    // index is org-wide: a visibility-scoped lookup would miss a colliding
    // PRIVATE template owned by someone else and fall through to ON CONFLICT.
    // It leaks only that the name is taken, which the index enforces anyway.
    const sameName = await pipelineTemplateService.findByNameInOrg(body.name, orgId);
    if (sameName) return sendError(res, 409, `A template named "${body.name}" already exists in this organization.`, ErrorCode.CONFLICT);

    // Templates default to `private` — draft-first is the point of the personal
    // rung: you iterate on a starter before sharing it. (Pipelines and plugins
    // default to `org` instead; same ladder, different centre of gravity.)
    const visibility = resolveVisibility(req, body.visibility, 'templates:publish', 'private');

    const created = await pipelineTemplateService.create({
      orgId,
      name: body.name,
      description: body.description ?? null,
      keywords: body.keywords ?? [],
      category: body.category ?? 'general',
      props: withoutToolchainPin(body.props),
      inputs: body.inputs ?? [],
      visibility,
      // Owner is always the creator on create (client-supplied ownerId ignored).
      ownerId: userId ?? SYSTEM_ACTOR_ID,
      ownerType: 'user',
      ...(body.lifecycle !== undefined ? { lifecycle: body.lifecycle } : {}),
      ...(body.criticality !== undefined ? { criticality: body.criticality } : {}),
      ...(body.labels !== undefined ? { labels: body.labels } : {}),
      ...(body.links !== undefined ? { links: body.links } : {}),
    }, userId);
    // NOTE: losing the race against a concurrent same-name create throws
    // ConflictError from the service (→ 409), so nothing can slip past the
    // pre-check above and overwrite (or un-delete) the existing template.

    ctx.log('COMPLETED', 'Created pipeline template', { id: created.id });
    recordAudit({
      action: 'pipeline_template.create',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'pipeline_template',
      targetId: created.id,
      details: withProposalProvenance(req.headers, { name: created.name, category: created.category, visibility: created.visibility }),
    });
    return sendSuccess(res, 201, { template: normalizeArrayFields(created, ['keywords']) });
  }));

  // PUT /pipeline-templates/:id
  router.put('/:id', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:write'), audited('pipeline_template.update'), proposable, withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendBadRequest(res, 'Template ID is required.', ErrorCode.MISSING_REQUIRED_FIELD);

    const validation = validateBody(req, PipelineTemplateUpdateRequestSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const body = validation.value;

    // Load the current row: needed to gate the visibility rung and to check
    // declared-vars against the EXISTING inputs on a props-only update.
    const existing = await pipelineTemplateService.findById(id, orgId, req.user?.parentOrganizationId);
    if (!existing) return sendEntityNotFound(res, 'Template');
    // A plain templates:write member must not modify a PUBLIC (shared) template —
    // only a publisher/admin can (mirrors pipelines/plugins) — and a PRIVATE
    // template belongs to its author alone.
    if (!requireVisibilityWriteAccess(req, res, existing, userId, 'templates:publish')) return;

    // A rename onto a name the org already uses collides with the org-wide
    // `(name, org_id)` unique index — a 409 here, not a 500 from the UPDATE.
    // Checked visibility- and tombstone-blind for the same reason as create.
    if (body.name !== undefined && body.name !== existing.name) {
      const sameName = await pipelineTemplateService.findByNameInOrg(body.name, orgId);
      if (sameName && sameName.id !== id) return sendError(res, 409, `A template named "${body.name}" already exists in this organization.`, ErrorCode.CONFLICT);
    }

    if (body.props) {
      try {
        validatePipelineTemplates({ props: body.props }, { template: true });
      } catch (err) {
        return sendBadRequest(res, (err as Error).message, ErrorCode.TEMPLATE_VALIDATION_FAILED);
      }
    }
    // Declared-vars are checked on the template AS IT WILL BE whenever either
    // half changes: new props against the stored inputs (a props-only update
    // must not false-positive), and new inputs against the stored props — an
    // inputs-only update that drops a declared var would otherwise store a
    // template that only fails at instantiate/synth.
    if (body.props || body.inputs) {
      const props = (body.props ?? existing.props) as Record<string, unknown> | undefined;
      const inputs = (body.inputs ?? existing.inputs ?? []) as TemplateInput[];
      const missing = undeclaredVars(props, inputs);
      if (missing.length > 0) {
        return sendBadRequest(res, `Template references undeclared vars: ${missing.join(', ')}.`, ErrorCode.TEMPLATE_VALIDATION_FAILED);
      }
    }

    const updateData: Record<string, unknown> = {
      ...pickDefined({
        name: body.name,
        description: body.description,
        keywords: body.keywords,
        category: body.category,
        props: withoutToolchainPin(body.props),
        inputs: body.inputs,
        isActive: body.isActive,
        lifecycle: body.lifecycle,
        criticality: body.criticality,
        labels: body.labels,
        links: body.links,
      }),
      // Ownership reassignment is admin-only.
      ...(canReassignOwner(req) ? pickDefined({ ownerId: body.ownerId, ownerType: body.ownerType }) : {}),
      ...(body.visibility !== undefined ? { visibility: resolveVisibility(req, body.visibility, 'templates:publish') } : {}),
    };

    // A stale `expectedUpdatedAt` makes the service throw ConcurrencyConflictError → 412.
    const updated = await pipelineTemplateService.update(id, updateData, orgId, userId, { expectedUpdatedAt: body.expectedUpdatedAt });
    if (!updated) return sendEntityNotFound(res, 'Template');

    ctx.log('COMPLETED', 'Updated pipeline template', { id });
    recordAudit({
      action: 'pipeline_template.update',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'pipeline_template',
      targetId: id,
      details: withProposalProvenance(req.headers, { fields: Object.keys(updateData) }),
    });
    return sendSuccess(res, 200, { template: normalizeArrayFields(updated, ['keywords']) });
  }));

  // DELETE /pipeline-templates/:id
  router.delete('/:id', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:write'), audited('pipeline_template.delete'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendBadRequest(res, 'Template ID is required.', ErrorCode.MISSING_REQUIRED_FIELD);

    // Same ladder gate as PUT: templates:publish for a PUBLIC (shared) template,
    // authorship for a PRIVATE one.
    const existing = await pipelineTemplateService.findById(id, orgId, req.user?.parentOrganizationId);
    if (!existing) return sendEntityNotFound(res, 'Template');
    if (!requireVisibilityWriteAccess(req, res, existing, userId, 'templates:publish')) return;

    const deleted = await pipelineTemplateService.delete(id, orgId, userId);
    if (!deleted) return sendEntityNotFound(res, 'Template');

    ctx.log('COMPLETED', 'Deleted pipeline template', { id });
    recordAudit({
      action: 'pipeline_template.delete',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'pipeline_template',
      targetId: id,
      details: { name: deleted.name },
    });
    return sendSuccess(res, 200, { message: 'Template deleted' });
  }));

  // POST /pipeline-templates/:id/restore — undo a soft-delete within the
  // retention window. Step-up-gated (reverses a destructive action); mirrors the
  // DELETE authority (auth + orgId + templates:write, +templates:publish for
  // public templates, authorship for private ones).
  router.post('/:id/restore', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:write'), requireStepUp, audited('pipeline_template.restore'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const result = await loadAndRestore(req, res, pipelineTemplateService, { orgId, userId, label: 'Template', publishPermission: 'templates:publish' });
    if (!result) return;
    const { existing, restored } = result;

    ctx.log('COMPLETED', 'Restored pipeline template', { id: restored.id });
    recordAudit({
      action: 'pipeline_template.restore',
      actorId: actorId({ userId }),
      orgId,
      affectedOrgId: existing.orgId,
      targetType: 'pipeline_template',
      targetId: restored.id,
      details: { name: restored.name },
    });
    return sendSuccess(res, 200, { template: normalizeArrayFields(restored, ['keywords']) });
  }));

  // POST /pipeline-templates/:id/purge — permanently hard-delete a soft-deleted
  // tombstone on demand (the manual counterpart to the retention sweep).
  // Step-up-gated (a permanent destructive action), mirroring the restore route;
  // mirrors the DELETE authority (auth + orgId + templates:write, +templates:publish
  // for public templates, authorship for private ones) plus a step-up re-verify. As a distinct route path
  // (/:id/purge vs the restore route's /:id/restore) its `requireStepUp` runs
  // only for this path, so the single-use step-up jti is consumed exactly once.
  router.post('/:id/purge', ...createAuthenticatedWithOrgRoute(), requirePermission('templates:write'), requireStepUp, audited('pipeline_template.purge'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const result = await loadAndPurge(req, res, pipelineTemplateService, { orgId, userId, label: 'Template', publishPermission: 'templates:publish' });
    if (!result) return;
    const { existing, purgedId } = result;

    ctx.log('COMPLETED', 'Purged pipeline template', { id: purgedId });
    recordAudit({
      action: 'pipeline_template.purge',
      actorId: actorId({ userId }),
      orgId,
      affectedOrgId: existing.orgId,
      targetType: 'pipeline_template',
      targetId: purgedId,
      details: { name: existing.name },
    });
    return sendSuccess(res, 200, {}, 'Template permanently deleted.');
  }));

  return router;
}
