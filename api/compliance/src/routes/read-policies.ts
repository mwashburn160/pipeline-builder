// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  ErrorCode, sendSuccess, sendPaginatedNested, sendEntityNotFound, sendBadRequest, getParam, parsePaginationParams, requirePermission, validateQuery,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { z } from 'zod';
import { compliancePolicyService } from '../services/policy-service.js';

/**
 * Policy reads require `compliance:read` (in the member bundle). Gated PER ROUTE
 * — the composite `/compliance/policies` router mounts these reads ahead of its
 * `compliance:write` gate, so a `router.use(...)` here would leak onto the
 * mutation routers mounted after it.
 */
const requireComplianceRead = requirePermission('compliance:read');

/** The list filters (see read-rules): a repeated `name` or an unknown `isTemplate` 400s. */
const PolicyListQuerySchema = z.object({
  name: z.string().max(255).optional(),
  isTemplate: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

export function createReadPolicyRoutes(): Router {
  const router = Router();

  // GET / — list policies with pagination and filters
  router.get('/', requireComplianceRead, withRoute(async ({ req, res, ctx, orgId }) => {
    const { limit, offset, sortBy, sortOrder } = parsePaginationParams(req.query);
    const r = validateQuery(req, PolicyListQuerySchema);
    if (!r.ok) return sendBadRequest(res, r.error, ErrorCode.VALIDATION_ERROR);
    const filter = r.value;

    const result = await compliancePolicyService.findPaginated(
      filter, orgId, { limit, offset, sortBy: sortBy || 'name', sortOrder: sortOrder || 'asc', includeTotal: true },
    );

    ctx.log('COMPLETED', 'Listed compliance policies', { count: result.data.length });
    return sendPaginatedNested(res, 'policies', result.data, {
      total: result.total, limit: result.limit, offset: result.offset, hasMore: result.hasMore,
    });
  }));

  // GET /deleted — org's soft-deleted policy tombstones (most recent first),
  // powering the "recently deleted" restore UI. Registered BEFORE `/:id` so the
  // literal path isn't swallowed by the id matcher.
  router.get('/deleted', requireComplianceRead, withRoute(async ({ req, res, ctx, orgId }) => {
    const { limit, offset } = parsePaginationParams(req.query);
    const deleted = await compliancePolicyService.findDeleted(orgId, { limit, offset });

    ctx.log('COMPLETED', 'Listed deleted compliance policies', { count: deleted.length });
    return sendSuccess(res, 200, { policies: deleted });
  }));

  // GET /:id — single policy by ID
  router.get('/:id', requireComplianceRead, withRoute(async ({ req, res, orgId }) => {
    const id = getParam(req.params, 'id');
    if (!id) return sendEntityNotFound(res, 'Policy');

    const policy = await compliancePolicyService.findById(id, orgId);
    if (!policy) return sendEntityNotFound(res, 'Policy');

    return sendSuccess(res, 200, { policy });
  }));

  return router;
}
