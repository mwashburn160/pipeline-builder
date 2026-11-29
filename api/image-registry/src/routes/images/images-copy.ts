// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  sendSuccess,
  sendBadRequest,
  sendError,
  sendEntityNotFound,
  ErrorCode,
  logAuditEvent,
  audited,
  requireAllPermissions,
  requireAssurance,
  requireSystemOrg,
  validateBody,
} from '@pipeline-builder/api-core';
import { withRoute, incCounter } from '@pipeline-builder/api-server';
import { type Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { canReadRepo, canWriteRepo } from './repo-access.js';
import { denyRepoNotOwned, logger, recordRegistryAudit, RegistryMetrics } from './shared.js';
import { copyManifestTree, InvalidManifestError, SourceIncompleteError } from '../../services/manifest-copy.js';
import { inSystemNamespace, isRepositoryName, repoOwnerOrgId, repoTenant } from '../../services/namespaces.js';
import {
  getManifest,
  headManifest,
  isNotFound,
} from '../../services/registry-client.js';

/** A Distribution tag (the `<ref>` of `<repo>:<ref>`). */
const TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/**
 * `<repo>:<ref>` where `<repo>` is a repository name Distribution could store
 * and `<ref>` a tag. Checked here, before the namespace gate: a `.` segment
 * (`./public/a/b`) reads as an unrecognized namespace to that prefix check,
 * then resolves into another one once the registry URL is normalized.
 */
const repoRef = (field: 'source' | 'target') => z.string().refine((s) => {
  const i = s.lastIndexOf(':');
  return i > 0 && isRepositoryName(s.slice(0, i)) && TAG_RE.test(s.slice(i + 1));
}, `Invalid ${field} — expected "<repo>:<tag>"`);

const CopyImageSchema = z.object({
  source: repoRef('source'),
  target: repoRef('target'),
  overwrite: z.boolean().optional().default(false),
  /** Required when source/target live in different `org-*` tenants. */
  allowCrossTenant: z.boolean().optional().default(false),
});

/**
 * Split a `<repo>:<ref>` string into its components, on the LAST colon (the
 * schema guarantees there is exactly one: neither grammar admits a `:`).
 */
function parseRepoRef(s: string): { repo: string; ref: string } {
  const i = s.lastIndexOf(':');
  return { repo: s.slice(0, i), ref: s.slice(i + 1) };
}

/**
 * Register the copy route:
 *  - POST /copy (cross-repo tag-copy; multi-arch aware)
 *
 * Copy inherently reads the source and writes the target, so it requires BOTH
 * `registry:read` AND `registry:write` (via `requireAllPermissions`).
 *
 * It does NOT require `registry:purge`: a copy is additive. It writes a new tag
 * and makes nothing stop resolving — unless `overwrite` repoints an existing
 * one, which the body has to ask for and which `canWriteRepo` still confines to
 * a namespace the caller owns.
 */
export function registerCopyRoutes(router: Router): void {
  // POST /api/images/copy — cross-repo tag-copy, multi-arch aware.
  // `requireAllPermissions`, not `requireSystemOrgPermission`: that helper
  // takes ONE permission and this route needs the pair. Both are now
  // system-org-only, so the two conditions the helper would have composed
  // (requireSystemOrg + aal2) are added explicitly here instead — which is what
  // keeps this route out of `findSystemOrgGuardViolations`.
  router.post('/copy', requireSystemOrg as RequestHandler, requireAllPermissions('registry:read', 'registry:write') as RequestHandler, requireAssurance({ minAssurance: 2 }) as RequestHandler, audited('registry.image.copy'), withRoute(async ({ req, res, ctx, userId }) => {
    const validation = validateBody(req, CopyImageSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const { source, target, overwrite, allowCrossTenant } = validation.value;

    if (source === target) {
      return sendError(
        res, 400,
        'Source and target are identical.',
        ErrorCode.VALIDATION_ERROR,
        { reason: 'source-equals-target' },
      );
    }

    const { repo: sourceRepo, ref: sourceRef } = parseRepoRef(source);
    const { repo: targetRepo, ref: targetRef } = parseRepoRef(target);

    // Per-repo org-ownership gate (independent of the registry:read/write perm).
    // Copy READS the source and WRITES the target, so the caller must own (or be
    // superadmin for) BOTH. This is the tenant boundary — it holds even if
    // registry:* is later wired to an org role, so a copy can't be used to read
    // or poison another tenant's repos.
    if (!canReadRepo(req.user, sourceRepo)) return denyRepoNotOwned(req, res, sourceRepo, 'read', 'source repo');
    if (!canWriteRepo(req.user, targetRepo)) return denyRepoNotOwned(req, res, targetRepo, 'write', 'target repo');

    // Cross-tenant guard: copying between two distinct `org-*` namespaces
    // moves data across customer boundaries. Require an explicit opt-in so
    // operators can't do it by accident. Promotions to `system/` or copies
    // within the same org continue to work without the flag.
    const sourceTenant = repoTenant(sourceRepo);
    const targetTenant = repoTenant(targetRepo);
    if (
      sourceTenant !== null &&
      targetTenant !== null &&
      sourceTenant !== targetTenant &&
      !allowCrossTenant
    ) {
      return sendError(
        res, 400,
        'Cross-tenant copy requires "allowCrossTenant: true" in the request body.',
        ErrorCode.VALIDATION_ERROR,
        { reason: 'cross-tenant-not-allowed', sourceTenant, targetTenant },
      );
    }

    // Resolve source manifest.
    let sourceManifest;
    try {
      sourceManifest = await getManifest(sourceRepo, sourceRef);
    } catch (err) {
      if (isNotFound(err)) return sendEntityNotFound(res, 'Source manifest');
      throw err;
    }

    // Overwrite guard.
    if (!overwrite) {
      const existing = await headManifest(targetRepo, targetRef);
      if (existing && existing.digest !== sourceManifest.digest) {
        return sendError(
          res, 409,
          'Target tag already exists with a different digest.',
          ErrorCode.CONFLICT,
          {
            reason: 'target-exists',
            existing: { ref: target, digest: existing.digest },
            requested: { digest: sourceManifest.digest },
          },
        );
      }
    }

    // Copy.
    let mountedBlobs: number;
    let mountedManifests: number;
    try {
      const counts = await copyManifestTree(sourceManifest, sourceRepo, targetRepo, targetRef);
      mountedBlobs = counts.blobs;
      mountedManifests = counts.manifests;
    } catch (err) {
      // A copy that throws mid-tree may have already mounted some blobs / PUT
      // some child manifests — those are now orphaned in the target repo (the
      // registry's own GC eventually reclaims unreferenced blobs). Emit a
      // partial-failure metric so operators can spot copies that need a rerun
      // (idempotent) or cleanup, regardless of which failure class it was.
      incCounter(RegistryMetrics.TAG_COPY_PARTIAL);
      // The target may now hold some of the tree, so the attempt goes on the
      // durable trail as a failure (the success row below never fires).
      recordRegistryAudit(req, userId, {
        action: 'registry.image.copy',
        ownerOrgId: repoOwnerOrgId(targetRepo),
        targetId: target,
        outcome: 'failure',
        details: {
          source,
          target,
          sourceDigest: sourceManifest.digest,
          crossTenant: sourceTenant !== null && targetTenant !== null && sourceTenant !== targetTenant,
          isPromotionToSystem: inSystemNamespace(targetRepo),
          partial: true,
          reason: err instanceof SourceIncompleteError ? 'source-incomplete' : err instanceof InvalidManifestError ? 'invalid-manifest' : 'copy-failed',
          ...(err instanceof SourceIncompleteError && { missingDigest: err.missingDigest }),
        },
      });
      if (err instanceof SourceIncompleteError) {
        return sendError(
          res, 409,
          err.message,
          ErrorCode.CONFLICT,
          { reason: 'source-incomplete', missingDigest: err.missingDigest },
        );
      }
      if (err instanceof InvalidManifestError) {
        return sendError(
          res, 400,
          err.message,
          ErrorCode.VALIDATION_ERROR,
          { reason: 'invalid-manifest' },
        );
      }
      throw err;
    }

    ctx.log('COMPLETED', 'Copied manifest', {
      source,
      target,
      sourceDigest: sourceManifest.digest,
      mountedManifests,
      mountedBlobs,
    });

    // The operator-facing Loki line; `recordRegistryAudit` below is its durable
    // twin (see that helper for why both exist). A cross-tenant copy moves data
    // across customer boundaries, so it MUST land in the durable trail too.
    logAuditEvent(logger, {
      event: 'registry.tag.copy',
      actor: req.user?.sub ?? 'unknown',
      source,
      target,
      sourceDigest: sourceManifest.digest,
      targetDigest: sourceManifest.digest,
      isPromotionToSystem: inSystemNamespace(targetRepo),
      mounted: { manifests: mountedManifests, blobs: mountedBlobs },
    });
    // `crossTenant` records the tenant boundary crossing, so cross-org promotions
    // stay auditable long after the request logs lapse. Details carry no secrets
    // / AWS account ids. The owning org here is the TARGET's (the namespace that
    // was written).
    recordRegistryAudit(req, userId, {
      action: 'registry.image.copy',
      ownerOrgId: repoOwnerOrgId(targetRepo),
      targetId: target,
      details: {
        source,
        target,
        sourceDigest: sourceManifest.digest,
        crossTenant: sourceTenant !== null && targetTenant !== null && sourceTenant !== targetTenant,
        isPromotionToSystem: inSystemNamespace(targetRepo),
        mountedManifests,
        mountedBlobs,
      },
    });
    // Two counters: total copies + a separate counter for system-promotions
    // so the dashboard can show promotion velocity without dividing series.
    incCounter(RegistryMetrics.TAG_COPY);
    if (inSystemNamespace(targetRepo)) {
      incCounter(RegistryMetrics.TAG_PROMOTE);
    }

    return sendSuccess(res, 200, {
      source,
      target,
      digest: sourceManifest.digest,
      mounted: { manifests: mountedManifests, blobs: mountedBlobs },
    });
  }));
}
