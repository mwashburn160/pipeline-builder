// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ops-center configuration. Every section here moved out of platform's
 * config with the code that reads it (the observability proxy, alerting,
 * on-call and the storage / Postgres auto-scaling webhooks); the env var names
 * are unchanged, so a deployment only had to MOVE them to this service.
 */

import { envBool, envInt, envJson, envStr } from '@pipeline-builder/api-core';

const DEFAULT_PLATFORM_URL = 'https://localhost:8443';

/** Per-Alertmanager-instance binding for the relay webhook. */
export interface AlertWebhookInstance {
  /** Stable identifier sent by Alertmanager as `X-Alertmanager-Instance`. */
  id: string;
  /** Bearer token this instance must present. */
  token: string;
  /** Rotation only: the outgoing token, still accepted while set. An empty
   *  string (the deploy manifests' default) means "not rotating". */
  previousToken?: string;
  /** When set, every alert in the payload must have its `labels.org_id`
   *  within this list. Missing → no org-scope restriction. */
  allowedOrgIds?: string[];
}

/**
 * `ALERT_WEBHOOK_INSTANCES`: a JSON array of `{ id, token, previousToken?,
 * allowedOrgIds? }`. Unset → [] (single-token mode). Through api-core's
 * `envJson`: malformed JSON, a non-array, or ANY invalid entry (missing `id` /
 * `token`, a non-string `previousToken`, an `allowedOrgIds` that is not a
 * string array) leaves the relay unconfigured AND is recorded, so the service
 * refuses to boot naming the variable and the entry index — never the entry
 * itself, which carries a bearer token. Dropping one bad entry and serving the
 * rest used to lock one Alertmanager out of paging with only a stderr line.
 * An empty `previousToken` (the manifests' default outside a rotation) means
 * "not rotating".
 */
function parseAlertWebhookInstances(value: unknown): AlertWebhookInstance[] {
  if (!Array.isArray(value)) throw new Error('must be a JSON array of {id, token} objects');
  return value.map((entry: unknown, index: number) => {
    const bad = (why: string): never => { throw new Error(`[${index}] ${why}`); };
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) bad('is not an object');
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.id) bad('is missing "id"');
    if (typeof e.token !== 'string' || !e.token) bad('is missing "token"');
    if (e.previousToken !== undefined && typeof e.previousToken !== 'string') bad('has a non-string "previousToken"');
    if (e.allowedOrgIds !== undefined && !(Array.isArray(e.allowedOrgIds) && e.allowedOrgIds.every((x) => typeof x === 'string'))) {
      bad('has an "allowedOrgIds" that is not an array of strings');
    }
    const inst: AlertWebhookInstance = { id: e.id as string, token: e.token as string };
    if (e.previousToken) inst.previousToken = e.previousToken as string;
    if (e.allowedOrgIds) inst.allowedOrgIds = e.allowedOrgIds as string[];
    return inst;
  });
}

export const config = {
  app: {
    /** Links in the emails this service asks platform to send. */
    frontendUrl: envStr('PLATFORM_FRONTEND_URL', DEFAULT_PLATFORM_URL),
  },

  rateLimit: {
    /** Per-org general bucket for the tenant surfaces (`/dashboards`, `/observability`). */
    max: envInt('LIMITER_MAX', 100, { min: 1 }),
    windowMs: envInt('LIMITER_WINDOW_MS', 900000, { min: 1000 }), // 15 min
    // Observability endpoints (catalog query, range query, log query) hit
    // Prometheus / Loki directly. A noisy operator clicking through panels
    // can saturate upstream — keep a tighter per-org budget than the
    // general limiter. A single dashboard view fans out to one query per
    // panel (Queue Health = 9, Registry Activity = 6, …) and the client may
    // refetch on mount, so the budget must cover a couple of full page
    // loads in a window or legitimate views 429. 120 req / min default.
    observability: {
      max: envInt('OBSERVABILITY_LIMITER_MAX', 120, { min: 1 }),
      windowMs: envInt('OBSERVABILITY_LIMITER_WINDOW_MS', 60000, { min: 1000 }), // 1 min
    },
    /**
     * Dedicated bucket for the Alertmanager relay webhook.
     *
     * This endpoint is machine-to-machine and unauthenticated at middleware
     * time (it authenticates itself inside the handler with a per-instance
     * bearer + `X-Alertmanager-Instance` allowlist), so the general limiter
     * would put it in the ANONYMOUS bucket — fleet-wide, shared with every
     * other unauthenticated caller. A multi-group alert storm would exhaust
     * that and get 429s, which Alertmanager treats as a failed notification:
     * alerts silently delayed to the next `group_interval`.
     *
     * Sized for a fleet of Alertmanagers fanning out many groups at once,
     * which is exactly when throttling is most harmful.
     */
    alertWebhook: {
      max: envInt('ALERT_WEBHOOK_LIMITER_MAX', 3000, { min: 1 }),
      windowMs: envInt('ALERT_WEBHOOK_LIMITER_WINDOW_MS', 60000, { min: 1000 }), // 1 min
    },
  },
  alertWebhook: {
    instances: envJson('ALERT_WEBHOOK_INSTANCES', [], parseAlertWebhookInstances),
  },
  pvcAutoExpand: {
    enabled: envBool('PVC_AUTOEXPAND_ENABLED', false),
    // Expressed as whole numbers because the only env helper here is envInt,
    // and "grow by 50%, never past 4x" reads better than two float factors.
    // Floors of 1: a step of 0% (or below) would "grow" a full volume to its
    // own size or smaller, and a ceiling under 1x would refuse every grow.
    stepFactor: 1 + envInt('PVC_AUTOEXPAND_STEP_PERCENT', 50, { min: 1 }) / 100,
    ceilingFactor: envInt('PVC_AUTOEXPAND_CEILING_MULTIPLE', 4, { min: 1 }),
    maxGi: envInt('PVC_AUTOEXPAND_MAX_GI', 500, { min: 1 }),
    cooldownSeconds: envInt('PVC_AUTOEXPAND_COOLDOWN_SECONDS', 6 * 60 * 60, { min: 0 }),
    // Where the StatefulSets whose claims it grows live, for the drift sweep.
    namespace: envStr('PVC_AUTOEXPAND_NAMESPACE', 'pipeline-builder'),
    // How often pvc_autoexpand_template_drift is recomputed from the cluster.
    driftSweepIntervalMs: envInt('PVC_AUTOEXPAND_DRIFT_INTERVAL_MS', 10 * 60 * 1000, { min: 60_000 }),
  },
  postgresRung: {
    enabled: envBool('POSTGRES_RUNG_ENABLED', false),
    namespace: envStr('POSTGRES_RUNG_NAMESPACE', 'pipeline-builder'),
    // Long by default: the change restarts a database, and Alertmanager
    // re-sends on its repeat_interval. Without a cooldown a saturated primary
    // would be restarted on every re-send.
    cooldownSeconds: envInt('POSTGRES_RUNG_COOLDOWN_SECONDS', 30 * 60, { min: 0 }),
    // Top rung index (0-based) this deployment may reach. 2 = the ceiling,
    // which is EXACTLY the namespace LimitRange's container max of 4 CPU —
    // raising it past that means raising the LimitRange first or the pod cannot
    // be created at all. Lower it to pin a deployment below the ceiling.
    maxRung: envInt('POSTGRES_RUNG_MAX', 2, { min: 0 }),
    // Standby ceiling, deliberately BELOW the primary's: rung 1 = 2000m/4Gi, so
    // 2 CPU per read replica. The replica count multiplies it, so at
    // PG_READ_REPLICA_MAX=2 the read tier tops out at 4 CPU instead of the 8 the
    // primary's ceiling would permit. The primary is held to this on the way up
    // too, so a standby can always match it and stay promotable.
    maxRungReplica: envInt('POSTGRES_RUNG_MAX_REPLICA', 1, { min: 0 }),
    // The standby replica ceiling, so a standby only scales UP once KEDA has
    // run out of room: out before up. Mirrors PG_READ_REPLICA_MAX.
    replicaMax: envInt('PG_READ_REPLICA_MAX', 1, { min: 0 }),
  },
  nodeDiskAutoExpand: {
    enabled: envBool('NODE_DISK_AUTOEXPAND_ENABLED', false),
    resizeDocument: envStr('NODE_DISK_AUTOEXPAND_SSM_DOCUMENT', 'pipeline-builder-resize-data-fs'),
    // AWS_DEFAULT_REGION is the SDK chain's runtime-set fallback, not a knob.
    region: envStr('AWS_REGION', envStr('AWS_DEFAULT_REGION', 'us-east-1')),
    stepFactor: 1 + envInt('NODE_DISK_AUTOEXPAND_STEP_PERCENT', 50, { min: 1 }) / 100,
    ceilingFactor: envInt('NODE_DISK_AUTOEXPAND_CEILING_MULTIPLE', 4, { min: 1 }),
    maxGi: envInt('NODE_DISK_AUTOEXPAND_MAX_GI', 2000, { min: 1 }),
    cooldownSeconds: envInt('NODE_DISK_AUTOEXPAND_COOLDOWN_SECONDS', 6 * 60 * 60, { min: 0 }),
  },
  observability: {
    /** Backend base URLs, read on access (not at load) so a test can point one
     *  backend at a stub per case. Defaults are the in-cluster service names. */
    get prometheusUrl(): string { return envStr('PROMETHEUS_URL', 'http://prometheus:9090'); },
    get lokiUrl(): string { return envStr('LOKI_URL', 'http://loki:3100'); },
    get alertmanagerUrl(): string { return envStr('ALERTMANAGER_URL', 'http://alertmanager:9093'); },
    /**
     * The always-present anchor matcher for every LogQL selector. A selector
     * needs at least one non-empty matcher, and which labels exist varies by
     * deploy target; `service_name` is set by the shared JSON stage on every
     * target, so it is the portable default. Override for a deploy that ships
     * non-JSON producers people need to browse.
     */
    get lokiBaseSelector(): string { return envStr('LOKI_BASE_SELECTOR', 'service_name=~".+"'); },
    /** Default timeout for any single Alertmanager call. */
    alertmanagerTimeoutMs: envInt('ALERTMANAGER_TIMEOUT_MS', 5000, { min: 1 }),
    /** Timeout (ms) of one Prometheus query (catalog panels). */
    prometheusQueryTimeoutMs: envInt('PROMETHEUS_QUERY_TIMEOUT_MS', 15_000, { min: 1 }),
    /** Timeout (ms) of one Loki query. Keep it under `logExport.deadlineMs`. */
    lokiQueryTimeoutMs: envInt('LOKI_QUERY_TIMEOUT_MS', 30_000, { min: 1 }),
    /** Budget of one streamed log export (`GET /observability/logs/export`). */
    logExport: {
      /** Bytes written before the export is cut short with a truncation footer. */
      maxBytes: envInt('LOG_EXPORT_MAX_BYTES', 100 * 1024 * 1024, { min: 1024 }),
      /** Lines written before the export is cut short. */
      maxEntries: envInt('LOG_EXPORT_MAX_ENTRIES', 1_000_000, { min: 1 }),
      /** Wall-clock (ms) one export may spend reading Loki. */
      deadlineMs: envInt('LOG_EXPORT_DEADLINE_MS', 60_000, { min: 1000 }),
      /** Entries per underlying Loki query — keep at or below Loki's `max_entries_limit_per_query`. */
      pageSize: envInt('LOG_EXPORT_PAGE_SIZE', 5000, { min: 1 }),
    },
    /** Per-destination delivery timeout for the alert relay and test sends — a
     *  slow Slack tenant shouldn't hold up the relay (Alertmanager retries). */
    alertDeliveryTimeoutMs: envInt('ALERT_DELIVERY_TIMEOUT_MS', 5000, { min: 1 }),
    /** At-least-once dedupe window for alert email: an identical (alert,
     *  recipient) email inside it is suppressed. */
    alertEmailDedupeTtlMs: envInt('ALERT_EMAIL_DEDUPE_TTL_MS', 10 * 60 * 1000, { min: 0 }),
    /** How long (ms) platform's answer to "can this deployment send email" is cached. */
    alertEmailStatusTtlMs: envInt('ALERT_EMAIL_STATUS_TTL_MS', 5 * 60 * 1000, { min: 1000 }),
    /** Per-destination delivery health (`alert_destination_status`). */
    alertDelivery: {
      /** Consecutive failures before the org's owners/admins are emailed (once per streak). */
      failureNotifyThreshold: envInt('ALERT_DELIVERY_FAILURE_NOTIFY_THRESHOLD', 3, { min: 1 }),
      /** Window (ms) the per-channel health gauges count orgs over. */
      healthWindowMs: envInt('ALERT_DELIVERY_HEALTH_WINDOW_MS', 60 * 60 * 1000, { min: 60_000 }),
      /** How often (ms) the health gauges are recomputed (every replica). */
      healthIntervalMs: envInt('ALERT_DELIVERY_HEALTH_INTERVAL_MS', 5 * 60 * 1000, { min: 10_000 }),
      /** A destination nothing has tried to reach for this long (ms) drops out of the status table. */
      statusTtlMs: envInt('ALERT_DELIVERY_STATUS_TTL_MS', 30 * 86_400_000, { min: 3_600_000 }),
      /** How often (ms) the status-table retention sweep runs (leader-locked). */
      statusRetentionIntervalMs: envInt('ALERT_DELIVERY_STATUS_RETENTION_INTERVAL_MS', 6 * 60 * 60 * 1000, { min: 60_000 }),
    },
    /** Alert destination field caps. Slack hooks are ~85 chars, but enterprise
     *  webhooks with long signed query params can be much longer. */
    alertDestinationMaxLabel: envInt('ALERT_DESTINATION_MAX_LABEL', 100, { min: 1 }),
    alertDestinationMaxTarget: envInt('ALERT_DESTINATION_MAX_TARGET', 2048, { min: 1 }),
    /** Custom dashboard size caps (defend against pathological payloads). */
    dashboardMaxName: envInt('DASHBOARD_MAX_NAME', 150, { min: 1 }),
    dashboardMaxDescription: envInt('DASHBOARD_MAX_DESCRIPTION', 1000, { min: 1 }),
    dashboardMaxPanelTitle: envInt('DASHBOARD_MAX_PANEL_TITLE', 200, { min: 1 }),
    dashboardMaxPanels: envInt('DASHBOARD_MAX_PANELS', 50, { min: 1 }),
    /**
     * How far back a log query may reach, in hours: Loki's own retention, read
     * from the SAME variable `loki-config.yml` expands into `retention_period`.
     * A deploy contract asserts the two defaults match, so the name and the
     * 720 h default must not change here alone.
     */
    logRetentionHours: envInt('LOG_RETENTION_HOURS', 720, { min: 1 }),
  },
  oncall: {
    // How often the rota-coverage gauge is refreshed. 15 minutes: the question
    // is "is anyone scheduled over the next two days", which cannot change
    // faster than a human edits a schedule, and the API it reads is
    // rate-limited and billed per-seat rather than per-call.
    rotaIntervalMs: envInt('ONCALL_ROTA_INTERVAL_MS', 900_000, { min: 60_000 }),
  },
  /** The in-cluster API server the autoscaling controllers patch (utils/k8s-client.ts). */
  kubernetes: {
    /**
     * Injected by the kubelet into every pod, never set by an operator, so read
     * raw (api-core's env-documented guard lists both as runtime-set). Getters:
     * read per request, so "not in a pod" is decided at call time and a test
     * can point the client at a stub per case.
     */
    get serviceHost(): string | undefined { return envStr('KUBERNETES_SERVICE_HOST', '') || undefined; },
    get servicePort(): string { return envStr('KUBERNETES_SERVICE_PORT', '443'); },
    /** Per-request bound (headers AND body); a stalled API server must fail the call. */
    requestTimeoutMs: envInt('K8S_REQUEST_TIMEOUT_MS', 10_000, { min: 1 }),
  },
};

export type Config = typeof config;
