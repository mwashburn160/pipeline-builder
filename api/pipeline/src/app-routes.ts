// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { QuotaService } from '@pipeline-builder/api-core';
import { apiCallsQuota, createAuthenticatedWithOrgRoute } from '@pipeline-builder/api-server';
import type { Express } from 'express';

import { createBulkPipelineRoutes } from './routes/bulk-pipeline.js';
import { createCreatePipelineRoutes } from './routes/create-pipeline.js';
import { createDeletePipelineRoutes } from './routes/delete-pipeline.js';
import { createDeployRoutes } from './routes/deploy-routes.js';
import { createDeploySessionRoutes } from './routes/deploy-session-routes.js';
import { createExecutionRoutes } from './routes/executions.js';
import { createGeneratePipelineRoutes } from './routes/generate-pipeline.js';
import { createInternalOrgPurgeRoutes } from './routes/internal-org-purge.js';
import { createInternalRegistryRoutes } from './routes/internal-registry-routes.js';
import { createInternalRemediationRoutes } from './routes/internal-remediation-routes.js';
import { createPipelineIdentityRoutes } from './routes/pipeline-identity-routes.js';
import { createPipelineTemplateRoutes } from './routes/pipeline-template-routes.js';
import { createPluginUpgradeRoutes } from './routes/plugin-upgrade-routes.js';
import { createPurgePipelineRoutes } from './routes/purge-pipeline.js';
import { createReadPipelineRoutes } from './routes/read-pipelines.js';
import { createRegistryRoutes } from './routes/registry.js';
import { createRemediationUpgradeRoutes } from './routes/remediation-upgrade-routes.js';
import { createRestorePipelineRoutes } from './routes/restore-pipeline.js';
import { createRunnerLinkRoutes } from './routes/runner-link-routes.js';
import { createInternalRunnerKeyRoutes, createRunnerJwksRoutes, createRunnerRoutes } from './routes/runner-routes.js';
import { createScorecardRoutes } from './routes/scorecard-routes.js';
import { createSecurityReportRoutes } from './routes/security-report-routes.js';
import { createUpdatePipelineRoutes } from './routes/update-pipeline.js';
import { createValidatePipelineRoutes } from './routes/validate-pipeline.js';

/** Dependencies the route factories need. */
export interface PipelineRouteDeps {
  quotaService: QuotaService;
}

/**
 * Mount every pipeline-service route on `app`. Shared by `index.ts` (the running
 * service) and the route-coverage test, so the route table the test checks is
 * the one production serves.
 */
export function mountRoutes(app: Express, { quotaService }: PipelineRouteDeps): void {
  // -- apiCalls quota, ONCE per user prefix, ahead of every router under it ------
  // `apiCallsQuota` meters each 2xx and arms a check that api-core `requireAuth`
  // runs right after verifying the caller — so it covers the self-guarded routers
  // (per-route auth chains) and the shared chain alike, and no router under these
  // prefixes mounts its own apiCalls meter/check (that would bill twice). Service
  // principals and unauthenticated requests are skipped by both halves. Quotas of
  // OTHER types (create/bulk's 'pipelines' reservation, generate's 'aiCalls')
  // stay on their routes: an AI generation spends one apiCall AND one aiCall.
  // The per-runner JWKS (/pipelines/runner/runners/:runnerId/jwks.json) is
  // PUBLIC (unauthenticated runner Lambdas fetch it), so it is served ahead of
  // the apiCalls meter and every auth chain.
  app.use('/pipelines/runner', createRunnerJwksRoutes());
  // The runner deploy job's facade (/pipelines/runner/deploys/:requestId/…):
  // no user token either — its own single-use grant, then a session token for
  // that one request (dynamicAuthz), rate limited per request id and per IP.
  app.use('/pipelines/runner', createDeploySessionRoutes());

  app.use('/pipelines', ...apiCallsQuota(quotaService));
  app.use('/pipeline-templates', ...apiCallsQuota(quotaService));

  // -- /pipelines mount order ---------------------------------------------------
  // Express runs an `app.use('/pipelines', ...guards, router)` mount's guards for
  // EVERY request under the prefix that reaches it, whether or not that router
  // then matches. Two rules follow:
  //
  //   1. Self-guarded routers (each route owns its full chain) mount FIRST, so a
  //      request they serve never also runs a shared prefix chain.
  //   2. Everything else shares ONE auth chain, mounted ONCE. The api-server chain
  //      factories embed `idempotencyMiddleware`, which reserves the request's
  //      Idempotency-Key and 409s on seeing its own pending reservation — so a
  //      keyed POST/PUT/DELETE that fell through two stacked
  //      `createAuthenticatedWithOrgRoute()` / `createProtectedRoute()` mounts
  //      would be rejected by its own second pass. The
  //      remaining gates (pipelines:write, step-up) sit on the routes that
  //      need them, never on a prefix mount (see the write routers below).

  // -- Self-guarded routers (per-route auth chains) ----------------------------
  //    - create: its own 'pipelines' quota reserve (+ apiCalls via the prefix).
  //    - generate: auth + orgId + ai_generation feature gate per route.
  //    - bulk: auth + orgId + pipelines:write + bulk_operations per route.
  //    - executions: POST-only, auth + orgId + pipelines:write per route.
  //    None of their guards leak onto sibling reads, and their literal/two-segment
  //    paths (`/bulk/create`, `/:pipelineId/executions`) are claimed before the
  //    read router's `/:id`.
  //    - internal org purge: platform's cascade outbox (service token only —
  //      requireAuth + requireInternalService on the route), so no user chain.
  app.use('/pipelines/internal', createInternalOrgPurgeRoutes());
  //    - internal runner-key re-encrypt: platform's master-key rotation flow (service token only).
  app.use('/pipelines/internal', createInternalRunnerKeyRoutes());
  //    - internal remediation rollout: the plugin service starts / cancels Stage 3 of a CVE fix (service token only).
  app.use('/pipelines/internal', createInternalRemediationRoutes());
  //    - internal first-event registration: reporting's event ingest registers a deployed pipeline it has no registry row for (service token only).
  app.use('/pipelines/internal', createInternalRegistryRoutes());
  app.use('/pipelines', createCreatePipelineRoutes(quotaService));
  //    - validate: auth + orgId + pipelines:write per route. Writes nothing and
  //      reserves no 'pipelines' slot, so it is deliberately NOT behind the create mount's
  //      reservation; its literal `/validate` path is claimed before `/:id`.
  app.use('/pipelines', createValidatePipelineRoutes(quotaService));
  app.use('/pipelines', createGeneratePipelineRoutes(quotaService));
  app.use('/pipelines', createBulkPipelineRoutes(quotaService));
  app.use('/pipelines', createExecutionRoutes());
  //    - runners: auth + orgId + org_settings:write per route (writes add
  //      MFA-grade + step-up); `/:pipelineId/run-requests/:requestId` is a
  //      pipelines:read. Literal `/runners` is claimed before the read `/:id`.
  app.use('/pipelines', createRunnerRoutes());
  //    - runner link: `/:pipelineId/runner-link` (pipelines:read; refresh adds
  //      pipelines:write + MFA-grade + step-up) and `/runners/:id/pipelines`
  //      (org_settings:write), each self-guarded; claimed before the read `/:id`.
  app.use('/pipelines', createRunnerLinkRoutes());
  //    - deploys through a runner: `/deploy-targets` (a pipeline not created yet),
  //      `/:pipelineId/deploy-targets` and `/deploys…`
  //      (deploy: pipelines:write + MFA-grade + step-up; reads: pipelines:read),
  //      each self-guarded; claimed before the read `/:id`.
  app.use('/pipelines', createDeployRoutes());
  //    - plugin upgrades + security reports: auth + orgId + their own permission
  //      per route (`/:id/plugin-upgrades/preview` is a READ despite being a POST,
  //      so it must not fall into the shared pipelines:write chain below).
  app.use('/pipelines', createPluginUpgradeRoutes());
  app.use('/pipelines', createSecurityReportRoutes());
  //    - remediation upgrades: `/:id/remediation-upgrades` (pipelines:read) and its
  //      apply / dismiss (pipelines:write), each self-guarded; claimed before `/:id`.
  app.use('/pipelines', createRemediationUpgradeRoutes());

  // -- Shared chain: auth + orgId + idempotency + tenant scope, ONCE ------------
  app.use('/pipelines', ...createAuthenticatedWithOrgRoute());

  // -- Registry — apiCalls via the prefix mount; writes gate on pipeline_registry:write per route. Before the
  //    read router so `/registry` isn't swallowed by `/:id`.
  app.use('/pipelines', createRegistryRoutes());
  // -- The org's pipeline identity (`GET /identity`, pipelines:read) — before `/:id` too.
  app.use('/pipelines', createPipelineIdentityRoutes());

  // -- Reads + scorecards ------------------------------------------------------
  //    Scorecard routes mount BEFORE the read router: read's `GET /:id` would
  //    otherwise capture `GET /pipelines/scorecard` (the org roll-up) as a
  //    pipeline lookup and 404. Mounting them ahead of the write gate below also
  //    keeps `GET /:id/scorecard` (a read) from hitting requirePermission('pipelines:write').
  //    `advanced_reporting` is enforced per route inside the scorecard router.
  app.use('/pipelines', createScorecardRoutes(), createReadPipelineRoutes());

  // -- Writes — pipelines:write; purge + restore additionally need step-up -----
  // Every gate is PER ROUTE inside these routers, never a prefix chain: a gate
  // on an `app.use('/pipelines', …)` mount runs for every request that falls
  // this far, so an unknown `/pipelines/...` path answered "step-up required"
  // (or 403) instead of 404 — and confirmed the prefix. Per route, a request no
  // route matches meets no gate and falls through to the 404. The single-use
  // `requireStepUp` (it consumes the step-up token's `jti`) still runs exactly
  // once: only on the one route that serves the request.
  app.use(
    '/pipelines',
    createUpdatePipelineRoutes(),
    createDeletePipelineRoutes(),
    createPurgePipelineRoutes(),
    createRestorePipelineRoutes(),
  );

  // -- Golden-path pipeline templates (list/get/instantiate + author) ----------
  // Middleware is applied per-route inside the router (reads: auth+org; writes:
  // +templates:write), so it mounts bare like the create route.
  app.use('/pipeline-templates', createPipelineTemplateRoutes());
}
