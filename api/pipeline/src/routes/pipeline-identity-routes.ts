// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { requirePermission, sendSuccess } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { pipelineOrganizationOf } from '../helpers/pipeline-organization.js';

/**
 * GET /pipelines/identity — the organization IDENTITY the caller's pipelines
 * are created under: `{ organization }`, the org's slug (a team's
 * `<root-slug>-<team-slug>`). Every create path sets it (a different submitted
 * one is a 400 PIPELINE_ORGANIZATION_MISMATCH); the create forms show it
 * read-only and validate the project's length against it. 503 when platform
 * cannot answer. Literal path: mounted before the read router's `/:id`.
 */
export function createPipelineIdentityRoutes(): Router {
  const router = Router();
  router.get('/identity', requirePermission('pipelines:read'), withRoute(async ({ res, ctx, orgId }) => {
    const organization = await pipelineOrganizationOf(orgId);
    ctx.log('COMPLETED', 'Read pipeline organization identity', { organization });
    return sendSuccess(res, 200, { organization });
  }));
  return router;
}
