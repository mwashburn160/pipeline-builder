// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  sendSuccess, sendBadRequest, sendPaginatedNested, ErrorCode,
  requirePermission, requireFeature, parsePaginationParams, validateBody,
  audited, recordAudit, SYSTEM_ACTOR_ID, type QuotaService,
} from '@pipeline-builder/api-core';
import { withRoute, requireOrgId, withTenantContext, checkQuota } from '@pipeline-builder/api-server';
import { reportingService, type IncidentWrite } from '@pipeline-builder/pipeline-data';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordIngestBatch } from '../helpers/ingest-audit.js';
import { requireIngestScope } from '../middleware/require-ingest-scope.js';

/** Default Alertmanager label read for the deploy environment (configurable via `?environmentLabel=`). */
const DEFAULT_ENV_LABEL = 'environment';

/**
 * Upper bound on alerts accepted in a single Alertmanager POST. A webhook can
 * batch an unbounded group; without a ceiling each alert is a serial upsert (and
 * an org-cache invalidation), so a pathological payload is a cost-amplification
 * vector. Over-cap is rejected (400) so the sender re-batches — never silently
 * truncated (which would drop incidents).
 */
const MAX_ALERTMANAGER_ALERTS = 1000;

/**
 * Production incident webhook + org-admin config surface.
 *
 * MACHINE writes (org from the token identity, gated by the `reporting:ingest`
 * scope — the same credential the event forwarder holds):
 *   - `POST /`             — generic incident upsert (PagerDuty/Datadog/any JSON).
 *   - `POST /alertmanager` — native Alertmanager webhook adapter: reshapes the
 *     batched `{alerts:[…]}` payload into one incident per alert and upserts each.
 *
 * ORG-ADMIN reads/tools (user JWT, org from the token, `reports:read` +
 * `advanced_reporting`; per-route middleware supplies orgId + RLS tenant context
 * since the mount is the bare machine `requireAuth`):
 *   - `GET  /`     — recent incidents + their deploy correlation + resolved state.
 *   - `POST /test` — a non-persisting wiring-test dry-run: would a synthetic
 *     incident opening now correlate to a recent deploy under the org's window?
 *
 * Each machine POST upserts by (org, incidentId); DORA correlates each incident
 * to the most recent successful deploy to its `environment`, producing automated
 * post-deploy CFR + real MTTR.
 */
const incidentSchema = z.object({
  incidentId: z.string().min(1).max(255),
  environment: z.string().min(1).max(255),
  // When the incident opened / resolved (ISO 8601, offset required). `resolvedAt`
  // is optional — an open incident omits it; a later resolve webhook sets it.
  openedAt: z.string().datetime({ offset: true }),
  resolvedAt: z.string().datetime({ offset: true }).optional(),
  severity: z.string().min(1).max(50),
}).refine((i) => i.resolvedAt === undefined || Date.parse(i.resolvedAt) >= Date.parse(i.openedAt), {
  // A resolve before the open is a negative time-to-restore in MTTR.
  message: 'resolvedAt must not be before openedAt',
  path: ['resolvedAt'],
});

/**
 * Standard Alertmanager webhook payload (the shape a `webhook_config` receiver
 * POSTs). We only read the per-alert fields we map; everything else is ignored.
 */
const alertmanagerSchema = z.object({
  status: z.string().optional(),
  groupKey: z.string().optional(),
  alerts: z.array(z.object({
    status: z.string().optional(),
    labels: z.record(z.string(), z.string()).optional(),
    annotations: z.record(z.string(), z.string()).optional(),
    startsAt: z.string().optional(),
    endsAt: z.string().optional(),
    fingerprint: z.string().optional(),
  })).default([]),
});

/** True for a usable ISO instant that isn't Alertmanager's "no end" zero value. */
function isRealInstant(v: string | undefined): v is string {
  return typeof v === 'string' && !v.startsWith('0001-01-01') && Number.isFinite(Date.parse(v));
}

/** The synthetic-incident wiring test only needs an optional environment (a bodyless POST is fine). */
const testSchema = z.object({
  environment: z.string().min(1).max(255).optional(),
}).default({});

/**
 * The per-route guards for the org-admin surfaces (mount is the bare machine
 * requireAuth). Ends with the apiCalls CHECK: the app-routes mount for this prefix
 * only METERS, because the machine webhooks on this router must never drop an
 * incident for quota, so the user surfaces gate themselves here — after the org,
 * permission and feature guards, so a refused request costs no quota read.
 */
function adminGuards(quotaService: QuotaService) {
  return [
    requireOrgId(),
    withTenantContext(),
    requirePermission('reports:read'),
    requireFeature('advanced_reporting'),
    checkQuota(quotaService, 'apiCalls'),
  ];
}

/**
 * Record `reporting.incident.record` for an incident that is NEW or actually
 * CHANGED (opened, re-opened, resolved, re-ranked). An incident moves the org's
 * post-deploy change-failure rate and MTTR exactly as a manual
 * `reporting.deployment.outcome` marker does, so it earns the same durable
 * trail — with before/after, because "resolved at 03:10, then re-posted as
 * still firing" is the dispute this answers. A sender's repeat-interval re-post
 * of an unchanged alert is NOT recorded: it changes nothing, and a webhook
 * re-firing every few hours would otherwise bury the rows that matter.
 */
function auditIncident(req: Request, orgId: string, write: IncidentWrite, source: 'incidents' | 'alertmanager'): void {
  if (!write.changed) return;
  recordAudit({
    action: 'reporting.incident.record',
    actorId: req.user?.sub || SYSTEM_ACTOR_ID,
    orgId,
    targetType: 'incident',
    targetId: write.incidentId,
    details: {
      source,
      created: write.created,
      before: write.before,
      after: write.after,
    },
  });
}

export function createIncidentRoutes(quotaService: QuotaService): Router {
  const router = Router();
  const guards = adminGuards(quotaService);

  // ── Machine write: generic incident upsert ──────────────────────────────
  // Machine endpoint — only a `reporting:ingest`-scoped token (the org-scoped
  // credential the user's incident tool holds) may write an incident. The org is
  // taken from the token identity below, never from the body, so a token can't
  // file an incident against a foreign org.
  router.post('/', requireIngestScope, audited('reporting.incident.record', 'reporting.ingest.batch'), withRoute(async ({ req, res, orgId }) => {
    if (!orgId) {
      return sendBadRequest(res, 'incident ingest requires an org-scoped token', ErrorCode.VALIDATION_ERROR);
    }

    const parsed = validateBody(req, incidentSchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error, ErrorCode.VALIDATION_ERROR);

    const write = await reportingService.recordIncident(orgId, parsed.value);
    auditIncident(req, orgId, write, 'incidents');
    recordIngestBatch(req, {
      source: 'incidents',
      affectedOrgId: orgId,
      outcome: 'success',
      counts: { received: 1, changed: write.changed ? 1 : 0 },
      incidentIds: [write.incidentId],
    });
    sendSuccess(res, 200, { incidentId: parsed.value.incidentId, ok: true });
  }, { requireOrgId: false }));

  // ── Machine write: native Alertmanager adapter ──────────────────────────
  // Maps each alert in the batched payload → one incident: incidentId =
  // fingerprint (or the group key), environment = the configurable label
  // (`?environmentLabel=`, default `environment`), severity = the `severity`
  // label, openedAt = startsAt, resolvedAt = endsAt when the alert is resolved.
  // Same `reporting:ingest` auth + idempotent (org, incidentId) upsert as `/`.
  router.post('/alertmanager', requireIngestScope, audited('reporting.incident.record', 'reporting.ingest.batch'), withRoute(async ({ req, res, orgId }) => {
    if (!orgId) {
      return sendBadRequest(res, 'incident ingest requires an org-scoped token', ErrorCode.VALIDATION_ERROR);
    }

    const parsed = validateBody(req, alertmanagerSchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error, ErrorCode.VALIDATION_ERROR);

    const envLabel = typeof req.query.environmentLabel === 'string' && req.query.environmentLabel.length > 0
      ? req.query.environmentLabel
      : DEFAULT_ENV_LABEL;

    const { alerts, groupKey, status: groupStatus } = parsed.value;
    // Cap the batch: an unbounded alert array is a per-alert-upsert amplification
    // vector. Reject (don't truncate) so the sender re-batches without losing any.
    if (alerts.length > MAX_ALERTMANAGER_ALERTS) {
      return sendBadRequest(
        res,
        `alerts batch exceeds the maximum of ${MAX_ALERTMANAGER_ALERTS} — split into smaller POSTs`,
        ErrorCode.VALIDATION_ERROR,
      );
    }

    // BATCH the upserts: map every alert, then collapse by incidentId (last write
    // wins — a resolve later in the same payload supersedes its firing). One
    // upsert per DISTINCT incident, so a duplicate fingerprint doesn't drive a
    // redundant write + org-cache invalidation.
    const byIncident = new Map<string, z.infer<typeof incidentSchema>>();
    let skipped = 0;
    for (const alert of alerts) {
      const labels = alert.labels ?? {};
      const environment = labels[envLabel];
      const incidentId = alert.fingerprint || groupKey;
      // An alert with no stable id, no environment label, or no valid start can't
      // be mapped to a correlatable incident — count it as skipped, don't guess.
      if (!incidentId || !environment || !isRealInstant(alert.startsAt)) { skipped++; continue; }

      const resolved = (alert.status ?? groupStatus) === 'resolved';
      const resolvedAt = resolved && isRealInstant(alert.endsAt) ? alert.endsAt : undefined;
      // A resolve before the alert started cannot be a time-to-restore: skipped, not guessed.
      if (resolvedAt && Date.parse(resolvedAt) < Date.parse(alert.startsAt)) { skipped++; continue; }
      // Key on fingerprint + startsAt: Alertmanager REUSES a fingerprint when the
      // same alert fires again after resolving, so fingerprint alone collapsed
      // every recurrence into ONE incident (overwriting its openedAt and erasing
      // the earlier outage from CFR/MTTR). Each firing episode is its own incident.
      const id = `${incidentId}@${new Date(alert.startsAt).toISOString()}`.slice(0, 255);
      const prior = byIncident.get(id);
      byIncident.set(id, {
        incidentId: id,
        environment: environment.slice(0, 255),
        openedAt: alert.startsAt,
        // A firing copy later in the same batch must not drop a resolve we saw.
        resolvedAt: resolvedAt ?? prior?.resolvedAt,
        severity: (labels.severity || 'unknown').slice(0, 50),
      });
    }

    const changedIds: string[] = [];
    for (const incident of byIncident.values()) {
      const write = await reportingService.recordIncident(orgId, incident);
      auditIncident(req, orgId, write, 'alertmanager');
      if (write.changed) changedIds.push(write.incidentId);
    }
    recordIngestBatch(req, {
      source: 'alertmanager',
      affectedOrgId: orgId,
      outcome: 'success',
      counts: { received: alerts.length, ingested: byIncident.size, changed: changedIds.length, skipped },
      incidentIds: changedIds,
    });

    sendSuccess(res, 200, { received: alerts.length, ingested: byIncident.size, skipped, ok: true });
  }, { requireOrgId: false }));

  // ── Org-admin: recent incidents + deploy correlation + resolved state ────
  router.get('/', ...guards, withRoute(async ({ req, res, orgId }) => {
    const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>);
    const items = await reportingService.listIncidents(orgId, { limit, offset });
    return sendPaginatedNested(res, 'incidents', items, {
      limit, offset, hasMore: items.length === limit,
    });
  }));

  // ── Org-admin: wiring-test dry-run (non-persisting correlation check) ────
  router.post('/test', ...guards, withRoute(async ({ req, res, orgId }) => {
    const parsed = validateBody(req, testSchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error, ErrorCode.VALIDATION_ERROR);
    const environment = parsed.value.environment || 'production';
    const result = await reportingService.testIncidentCorrelation(orgId, environment);
    return sendSuccess(res, 200, { test: result });
  }));

  return router;
}
