// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AuditActivityRange } from '@pipeline-builder/api-core';
import type { AlertChannel, AlertRuleSeverity } from '@pipeline-builder/api-core/wire-vocabulary';

/** Quick-pick window for observability panels: api-core's `AUDIT_ACTIVITY_RANGES`,
 *  the vocabulary ops-center's catalog accepts. `RangePicker` keys its buttons off
 *  this union, so adding a range is a compile error there rather than a window
 *  with no button. */
export type RangeKey = AuditActivityRange;

/** Time-value point in a Prometheus or audit-trail series. */
interface DataPoint {
  /** Unix seconds. */
  time: number;
  /** Value as string (Prometheus wire format — JS-parse downstream). */
  value: string;
}

/** One series in a range query result. */
export interface DataSeries {
  /** Label-set identifying this series (e.g. `{status:"success"}`). */
  labels: Record<string, string>;
  values: DataPoint[];
}

/** Single sample from an instant query. */
interface InstantSample {
  time: number;
  value: string;
  labels: Record<string, string>;
}

/** Shape of one query result (a slot of `POST /api/observability/query/batch`). `degraded` marks a metrics
 *  backend (Prometheus/Thanos) that was unreachable — e.g. a LEAN deploy. */
export type ObservabilityQueryResponse =
  | { samples: InstantSample[]; degraded?: boolean }
  | { series: DataSeries[]; range: string; step: string; degraded?: boolean };

/** A single audit event from `GET /api/observability/logs` (stream entries). */
export interface ObservabilityLogEntry {
  /** Unix milliseconds. */
  time: number;
  line: string;
  labels: Record<string, string>;
}

/** Response shape from `GET /api/observability/logs` — the MongoDB audit trail,
 *  which is always present, so (unlike Prometheus) it never reports `degraded`. */
export type ObservabilityLogsResponse =
  | { entries: ObservabilityLogEntry[]; range: string }
  | { series: DataSeries[]; range: string; step: string };

/** Optional templated params accepted by `GET /api/observability/logs`. */
export interface ObservabilityLogsParams {
  range?: string;
  limit?: number;
  /** Exact audit action (e.g. `pipeline.delete`). */
  event?: string;
  /** Actor id or email. */
  actor?: string;
  /** One HTTP request's id — pulls every audited action that request made. */
  requestId?: string;
}

/**
 * One panel query inside `POST /api/observability/query/batch`. `audit: true`
 * runs it as `GET /audit-query` would (audit-trail keys only, filters honoured);
 * otherwise as `GET /query`. `id` names its slot in the response.
 */
export interface ObservabilityBatchQuery {
  id: string;
  key: string;
  audit?: boolean;
  limit?: number;
  event?: string;
  actor?: string;
  requestId?: string;
}

/** One slot of a batch response: the single route's `data`, or its error. */
export type ObservabilityBatchSlot =
  | { ok: true; data: ObservabilityQueryResponse | ObservabilityLogsResponse }
  | { ok: false; status: number; message: string };

/** Response shape from `POST /api/observability/query/batch`, keyed by query id. */
export interface ObservabilityBatchResponse {
  results: Record<string, ObservabilityBatchSlot>;
}

/** A single Alertmanager-v2 alert. Mirrors the backend Alert type. */
export interface Alert {
  fingerprint: string;
  status: {
    state: 'active' | 'suppressed' | 'unprocessed';
    silencedBy?: string[];
    inhibitedBy?: string[];
  };
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  endsAt: string;
  updatedAt: string;
  generatorURL?: string;
}

/** Response shape from `GET /api/observability/alerts`. */
export interface AlertsResponse {
  alerts: Alert[];
  /** True when the alerting backend (Alertmanager) was unreachable — e.g. a LEAN
   *  deploy that omits it — and this is a degraded empty result, not a genuine "no alerts". */
  degraded?: boolean;
}

/** A single silence rule. */
export interface Silence {
  id: string;
  status: { state: 'active' | 'expired' | 'pending' };
  matchers: Array<{ name: string; value: string; isRegex: boolean; isEqual: boolean }>;
  startsAt: string;
  endsAt: string;
  createdBy: string;
  comment: string;
}

/** Response shape from `GET /api/observability/silences`. */
export interface SilencesResponse {
  silences: Silence[];
  /** True when Alertmanager was unreachable (e.g. a LEAN deploy) — degraded empty result. */
  degraded?: boolean;
}

/** Single catalog entry as exposed by `GET /api/observability/catalog`. The
 *  raw PromQL/LogQL is intentionally omitted from this surface. */
export interface CatalogEntry {
  key: string;
  source: 'prometheus-instant' | 'prometheus-range' | 'audit-store';
  allowedVars: ReadonlyArray<'event' | 'actor' | 'requestId'>;
  orgScoped: boolean;
}

export interface CatalogResponse {
  entries: CatalogEntry[];
}


/** Per-org alert destination as returned by the API. Note `target` is
 *  masked on reads — only the last 12 chars + a leading mask are exposed
 *  even to the owner org. */
export interface AlertDestination {
  id: string;
  orgId: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  channel: AlertChannel;
  /** Masked URL/address: origin only for a URL (`https://hooks.slack.com/••••`), else the last few characters (`••••1234`). Use `hasTarget` to know whether it's set. */
  target: string;
  hasTarget: boolean;
  label: string;
  minSeverity: AlertRuleSeverity;
  enabled: boolean;
  /** Set only on rows from the deleted listing (soft-delete tombstones). */
  deletedAt?: string | null;
  deletedBy?: string | null;
  /**
   * The relay's last delivery outcome (org listing only; null = never attempted).
   * Absent on the cross-tenant and deleted listings.
   */
  delivery?: AlertDestinationDelivery | null;
}

/** Error CLASS of a failed delivery — never the downstream status or host. */
export type AlertDeliveryErrorKind = 'timeout' | 'rejected' | 'unreachable' | 'unknown-channel';

/** `delivery` on a GET /observability/alert-destinations row. */
export interface AlertDestinationDelivery {
  lastAttemptAt: string;
  lastOk: boolean;
  lastErrorKind: AlertDeliveryErrorKind | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  /** Failed attempts since the last success. */
  consecutiveFailures: number;
}

export interface AlertDestinationsResponse {
  destinations: AlertDestination[];
}

export interface AlertDestinationResponse {
  destination: AlertDestination;
}

/** Body for POST/PUT on alert destinations. `target` is the raw secret URL
 *  on writes; empty string on update means "leave existing value". */
export interface AlertDestinationWrite {
  channel?: AlertChannel;
  target?: string;
  label?: string;
  minSeverity?: AlertRuleSeverity;
  enabled?: boolean;
}

/** Per-org operator-authored alert rule as returned by the API. The stored
 *  `expr` already carries the auto-injected `org_id="<orgId>"` matcher — the
 *  service scopes the rule to the caller's org before persisting. */
export interface AlertRule {
  id: string;
  orgId: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  /** Operator-supplied rule name (letters, digits, space, _, -; <= 100 chars). */
  name: string;
  /** PromQL expression. The service injects/validates the `org_id` matcher. */
  expr: string;
  /** Prometheus `for:` duration (e.g. `5m`). */
  forDuration: string;
  severity: AlertRuleSeverity;
  /** Alertmanager `summary` annotation (required, <= 500 chars). */
  summary: string;
  /** Alertmanager `description` annotation. `''` when unset. */
  description: string;
  /** Disabled rules don't materialize into Prometheus. */
  enabled: boolean;
  /** Set only on rows from the deleted listing (soft-delete tombstones). */
  deletedAt?: string | null;
  deletedBy?: string | null;
}

export interface AlertRulesResponse {
  rules: AlertRule[];
}

/** `GET /observability/alert-rules` — one page of the live list. */
export interface AlertRulesPageResponse extends AlertRulesResponse {
  pagination: { total: number; offset: number; limit: number; hasMore: boolean };
}

export interface AlertRuleResponse {
  rule: AlertRule;
}

/** Body for POST/PUT on alert rules. `name`, `expr`, and `summary` are
 *  required on create; PUT is a partial patch of the same fields. The backend
 *  auto-injects the `org_id` matcher into `expr` and returns 400s on malformed
 *  PromQL / cross-tenant matchers / invalid durations. */
export interface AlertRuleWrite {
  name?: string;
  expr?: string;
  forDuration?: string;
  severity?: AlertRuleSeverity;
  summary?: string;
  description?: string;
  enabled?: boolean;
}

/** A single panel inside a DB-stored dashboard. */
export interface DashboardPanel {
  id: string;
  dashboardId: string;
  queryKey: string;
  vizKind: string;
  title: string;
  span: number;
  groupBy: string | null;
  format: string | null;
  position: number;
}

/**
 * Who can see a dashboard, with its picker copy. `public` (every authenticated
 * user, across orgs) is a sysadmin-only choice: the service refuses it from
 * anyone else, so the pickers offer it only to a sysadmin.
 */
export const DASHBOARD_VISIBILITIES = {
  private: { label: 'Private (only me)', sysadminOnly: false },
  org: { label: 'Org (anyone in my organization)', sysadminOnly: false },
  public: { label: 'Public (every authenticated user)', sysadminOnly: true },
} as const satisfies Record<string, { label: string; sysadminOnly: boolean }>;

export type DashboardVisibility = keyof typeof DASHBOARD_VISIBILITIES;

/**
 * The visibilities a viewer may pick: every non-sysadmin one, the sysadmin-only
 * ones for a sysadmin, and always the `current` value (so an existing public
 * dashboard still shows what it is).
 */
export function pickableDashboardVisibilities(isSuperAdmin: boolean, current: DashboardVisibility): DashboardVisibility[] {
  return (Object.keys(DASHBOARD_VISIBILITIES) as DashboardVisibility[])
    .filter((v) => isSuperAdmin || !DASHBOARD_VISIBILITIES[v].sysadminOnly || v === current);
}

/** How a dashboard panel renders its query (the panel renderer switches on it). */
export const PANEL_VIZ_KINDS = ['stat', 'line', 'table', 'stacked-bar'] as const;

/** A DB-stored, user-editable dashboard. */
export interface Dashboard {
  id: string;
  orgId: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  name: string;
  description: string | null;
  layoutJson: Record<string, { x: number; y: number; w: number; h: number; minW?: number; minH?: number }>;
  visibility: DashboardVisibility;
  /** Set only on rows from the deleted listing (soft-delete tombstones). */
  deletedAt?: string | null;
  deletedBy?: string | null;
}

/** Dashboard + its panels in render order — the shape `GET /:id` returns. */
export interface DashboardWithPanels extends Dashboard {
  panels: DashboardPanel[];
}

/** Response shape from `GET /api/dashboards`. */
export interface DashboardsResponse {
  dashboards: Dashboard[];
}

/** Response shape from `GET /api/dashboards/:id`. */
export interface DashboardResponse {
  dashboard: DashboardWithPanels;
}

/** Body shape for `POST /api/dashboards` and `PUT /api/dashboards/:id`. */
export interface DashboardWrite {
  name?: string;
  description?: string | null;
  visibility?: DashboardVisibility;
  layoutJson?: Record<string, { x: number; y: number; w: number; h: number; minW?: number; minH?: number }>;
  panels?: Array<{
    queryKey: string;
    vizKind?: string;
    title: string;
    span?: number;
    groupBy?: string | null;
    format?: string | null;
    position?: number;
  }>;
}

/**
 * `GET /api/observability/oncall-status` — the paging posture.
 *
 * BOOLEANS, NEVER VALUES. A routing key and a webhook secret are bearer
 * credentials, so the endpoint reports only whether each one is present: an API
 * that read them back would turn a read permission into a credential grant.
 * Mirror that here and resist adding a field for the key itself.
 */
export interface OnCallStatus {
  /** Whether paging is DECLARED on (ONCALL_ENABLED, and SUPPORT_ENABLED). */
  enabled: boolean;
  provider: 'pagerduty' | 'custom';
  routingKeyConfigured: boolean;
  endpointConfigured: boolean;
  /** Whether the INBOUND leg can be verified — no secret means acks are refused. */
  ackWebhookConfigured: boolean;
  /** False when the rota could not be read at all; `rotaEntries` is then meaningless. */
  rotaReadable: boolean;
  rotaEntries: number;
  lookaheadHours: number;
  /**
   * The only field worth acting on: everything else can be true while this is
   * false. Computed server-side so the UI cannot drift from the real predicate.
   */
  wouldPage: boolean;
}

/** `POST /api/observability/oncall-test` — always a 200; `skipped` means the knob is off. */
export interface OnCallTestResult {
  sent: boolean;
  /** Paging is disabled, so nothing was sent. A 200, and NOT a success. */
  skipped: boolean;
  /** The provider's HTTP status, when it answered. */
  status?: number;
  /** Why the provider refused (or could not be reached) when `sent` is false. */
  error?: string;
}
