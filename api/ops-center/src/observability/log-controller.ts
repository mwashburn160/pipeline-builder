// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Controllers for the Logs surface (Loki-backed application logs).
 *
 *   GET  /observability/logs          — search (entries)
 *   GET  /observability/logs/volume   — per-level histogram (matrix)
 *   GET  /observability/logs/context  — N lines either side of one entry
 *   GET  /observability/logs/raw      — one stream as text/plain
 *   GET  /observability/logs/export   — streamed download
 *
 * Distinct from `controller.ts`'s audit-store catalog queries, which serve the
 * MongoDB AUDIT trail. Both were once called "logs"; only this one reads logs.
 *
 * Tenancy is the Loki tenant header, resolved from the VERIFIED token by
 * `log-query.ts` — never from `x-org-id`, which nginx injects on every proxied
 * request. Masking is applied by the client on every line.
 */

import {
  isSystemAdmin,
  parsePage,
  parseQueryIntClamped,
  parseQueryString,
  sendError,
  sendSuccess,
} from '@pipeline-builder/api-core';
import type { Request, Response } from 'express';
import {
  buildLogQL,
  buildLogVolumeQL,
  INFRA_TENANT,
  LogQueryError,
  parseLogQuery,
  resolveTenants,
} from './log-query.js';
import * as loki from './loki-client.js';
import { sendUpstreamFailure } from './upstream.js';
import { config } from '../config/index.js';
import { REQUEST_LIMITS } from '../config/request-limits.js';
import { audit } from '../helpers/audit.js';
import { ensureAuthenticated, withController } from '../helpers/controller-helper.js';
import { listLiveOrgIds } from '../services/platform-client.js';

/**
 * How far back a log query may reach: Loki's own retention, read from the SAME
 * variable Loki is configured with. A wider ask is clamped, not rejected.
 *
 * ONE SOURCE, because this was two. The clamp was hard-coded at 7 days with a
 * comment pointing at `retention_period: 168h`, and the only thing keeping them
 * equal was that comment. A clamp narrower than retention makes data that
 * exists unqueryable; one wider returns an empty tail that reads as "nothing
 * happened" rather than "nothing is kept". `LOG_RETENTION_HOURS` now drives
 * both — `loki-config.yml` expands it (`-config.expand-env=true`), this reads
 * it, and a deploy contract asserts the two defaults match.
 *
 * Hours rather than days: `h` is the suffix already proven to parse in that
 * config, and a config Loki cannot read is a Loki that does not start.
 */
const LOG_RETENTION_HOURS = config.observability.logRetentionHours;
const MAX_WINDOW_MS = LOG_RETENTION_HOURS * 60 * 60 * 1000;
const { maxLimit: MAX_LIMIT, defaultLimit: DEFAULT_LIMIT } = REQUEST_LIMITS.logRead;

/** Export budget (see `config.observability.logExport`). Bytes and time, not
 *  entries: entry sizes vary far too much for a count to bound anything. */
const {
  maxBytes: EXPORT_MAX_BYTES,
  maxEntries: EXPORT_MAX_ENTRIES,
  deadlineMs: EXPORT_DEADLINE_MS,
  pageSize: EXPORT_PAGE_SIZE,
} = config.observability.logExport;

export interface ResolvedWindow {
  startMs: number;
  endMs: number;
  /** Set when the requested window was wider than retention. */
  clamped: boolean;
}

const PRESETS: Record<string, number> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
  // Added with the move to 30-day retention: without it the widest thing the UI
  // could ask for was a quarter of what is kept.
  '30d': 30 * 24 * 60 * 60_000,
};

/**
 * Resolve the query window from either a preset (`range=6h`) or an absolute pair
 * (`from`/`to`, unix ms). A window wider than retention is CLAMPED rather than
 * refused: someone asking for more than is kept should be shown what we have,
 * with a banner, not an error.
 */
export function resolveWindow(query: Request['query']): ResolvedWindow | { error: string } {
  const fromRaw = parseQueryString(query.from);
  const toRaw = parseQueryString(query.to);

  if (fromRaw || toRaw) {
    const from = Number(fromRaw);
    const to = Number(toRaw);
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return { error: 'from/to must be unix millisecond timestamps' };
    }
    if (from >= to) return { error: 'from must be earlier than to' };
    // Allow a little clock skew but not an open-ended future window.
    if (to > Date.now() + 60_000) return { error: 'to cannot be in the future' };
    const clamped = to - from > MAX_WINDOW_MS;
    return { startMs: clamped ? to - MAX_WINDOW_MS : from, endMs: to, clamped };
  }

  const range = parseQueryString(query.range) ?? '1h';
  // Own keys only — `?range=constructor` must not resolve through the prototype.
  const span = Object.hasOwn(PRESETS, range) ? PRESETS[range] : undefined;
  if (span === undefined) {
    return { error: `Invalid range — must be one of ${Object.keys(PRESETS).join(', ')}, or from/to` };
  }
  // Clamped like an absolute window: a preset wider than retention (the 30d
  // preset on a deploy keeping 7 days) is the same ask for data nobody keeps.
  const endMs = Date.now();
  const clamped = span > MAX_WINDOW_MS;
  return { startMs: endMs - (clamped ? MAX_WINDOW_MS : span), endMs, clamped };
}

/** `?limit=` for a log read: `def` by default, at most {@link MAX_LIMIT}. */
function parseLimit(query: Request['query'], def: number = DEFAULT_LIMIT): number {
  return parsePage(query as Record<string, unknown>, { def, max: MAX_LIMIT }).limit;
}

/**
 * Which tenants this request reads.
 *
 * A member always gets their own org. A system admin may pass `orgs` — a
 * comma-separated list, or `all` to enumerate (Loki has no wildcard, so a
 * fleet-wide view is literally an enumeration, capped). Default for a sysadmin
 * is `_infra` alone: an implicit firehose is a surprising default for a shared
 * backend.
 *
 * `all` lists LIVE orgs in id order, and leaves room for `_infra` under the
 * cap — it used to read `REQUEST_LIMITS.logQuery.maxTenants` orgs PLUS `_infra`, which the
 * cap then refused outright once a fleet reached that size, in arbitrary order
 * and including soft-deleted orgs. `truncated` says the enumeration hit the cap.
 */
async function tenantsForRequest(req: Request, sysadmin: boolean): Promise<{ tenants: string; truncated: boolean }> {
  if (!sysadmin) return { tenants: resolveTenants({ isSuperAdmin: false, orgId: req.user?.organizationId }), truncated: false };

  const raw = parseQueryString(req.query.orgs);
  if (!raw) return { tenants: resolveTenants({ isSuperAdmin: true }, [INFRA_TENANT]), truncated: false };

  if (raw === 'all') {
    // The org directory is platform's (PLATFORM_INTERNAL.liveOrgIds).
    const room = REQUEST_LIMITS.logQuery.maxTenants - 1; // `_infra` takes one slot
    const orgs = await listLiveOrgIds(room + 1);
    const truncated = orgs.length > room;
    return {
      tenants: resolveTenants({ isSuperAdmin: true }, [INFRA_TENANT, ...orgs.slice(0, room)]),
      truncated,
    };
  }
  return { tenants: resolveTenants({ isSuperAdmin: true }, raw.split(',').map((s) => s.trim()).filter(Boolean)), truncated: false };
}

/** Record a sysadmin reading a tenant other than `_infra` — cross-org data access. */
function auditCrossOrgRead(req: Request, tenants: string, context: string): void {
  const others = tenants.split('|').filter((t) => t !== INFRA_TENANT);
  if (others.length === 0) return;
  audit(req, 'observability.logs.cross-org-read', {
    targetType: 'organization',
    targetId: others.length === 1 ? others[0] : undefined,
    details: { tenantCount: others.length, context },
  });
}

/** Map a LogQueryError to a 400 and anything else to the shared degraded path. */
function sendQueryFailure(res: Response, err: unknown, emptyBody: Record<string, unknown>): void {
  if (err instanceof LogQueryError) {
    sendError(res, 400, err.message);
    return;
  }
  // A LEAN deploy omits Loki: render an empty state, not a 502. No user text
  // reaches LogQL unquoted, so a rejection is our compiler's bug.
  sendUpstreamFailure(res, err, {
    rejected: 'Log backend rejected the compiled query',
    unreachable: 'Log backend unreachable',
  }, emptyBody);
}

/** GET /observability/logs — search. */
export const logSearch = withController('Log search', async (req, res) => {
  if (!ensureAuthenticated(req, res)) return;
  const sysadmin = isSystemAdmin(req);

  const window = resolveWindow(req.query);
  if ('error' in window) { sendError(res, 400, window.error); return; }

  try {
    const filter = parseLogQuery(parseQueryString(req.query.q));
    const { tenants, truncated } = await tenantsForRequest(req, sysadmin);
    if (sysadmin) auditCrossOrgRead(req, tenants, 'search');
    const entries = await loki.queryLogs(buildLogQL(filter), tenants, {
      startMs: window.startMs,
      endMs: window.endMs,
      limit: parseLimit(req.query),
    });
    sendSuccess(res, 200, {
      entries,
      window: { from: window.startMs, to: window.endMs, clamped: window.clamped },
      ...(truncated ? { tenantsTruncated: true } : {}),
    });
  } catch (err) {
    sendQueryFailure(res, err, { entries: [], window: { from: window.startMs, to: window.endMs, clamped: window.clamped } });
  }
});

/** GET /observability/logs/volume — per-level counts for the histogram. */
export const logVolume = withController('Log volume', async (req, res) => {
  if (!ensureAuthenticated(req, res)) return;
  const sysadmin = isSystemAdmin(req);

  const window = resolveWindow(req.query);
  if ('error' in window) { sendError(res, 400, window.error); return; }

  // ~60 buckets across the window, rounded to whole seconds (min 15s) so the
  // bars stay legible at every range without over-fetching.
  const stepSeconds = Math.max(15, Math.floor((window.endMs - window.startMs) / 1000 / 60));
  const step = `${stepSeconds}s`;

  try {
    const filter = parseLogQuery(parseQueryString(req.query.q));
    const { tenants, truncated } = await tenantsForRequest(req, sysadmin);
    // NOT audited as a cross-org read, deliberately: volume is per-level COUNTS
    // (no log line leaves), and the page that draws it issues the search that
    // IS audited for the same tenants. Auditing both would double every row.
    const series = await loki.queryLogVolume(
      buildLogVolumeQL(filter, step), tenants, window.startMs, window.endMs, step,
    );
    sendSuccess(res, 200, {
      series,
      step,
      window: { from: window.startMs, to: window.endMs, clamped: window.clamped },
      ...(truncated ? { tenantsTruncated: true } : {}),
    });
  } catch (err) {
    sendQueryFailure(res, err, { series: [], step, window: { from: window.startMs, to: window.endMs, clamped: window.clamped } });
  }
});

/** GET /observability/logs/context — lines either side of one entry. */
export const logContext = withController('Log context', async (req, res) => {
  if (!ensureAuthenticated(req, res)) return;
  const sysadmin = isSystemAdmin(req);

  const atMs = Number(parseQueryString(req.query.at));
  if (!Number.isFinite(atMs)) { sendError(res, 400, 'at must be a unix millisecond timestamp'); return; }
  const { contextDefaultSpanMs, contextMaxSpanMs, contextDefaultLimit } = REQUEST_LIMITS.logRead;
  const span = parseQueryIntClamped(req.query.spanMs, contextDefaultSpanMs, contextMaxSpanMs);
  const limit = parseLimit(req.query, contextDefaultLimit);

  try {
    const filter = parseLogQuery(parseQueryString(req.query.q));
    const { tenants } = await tenantsForRequest(req, sysadmin);
    if (sysadmin) auditCrossOrgRead(req, tenants, 'context');
    const logQL = buildLogQL(filter);
    // `after` deliberately STARTS AT `atMs` (inclusive): timestamps here are
    // milliseconds while Loki's are nanoseconds, so starting one ms later would
    // drop every other line that shares the anchor's millisecond. The anchor
    // itself therefore comes back in `after`; the client drops that one copy by
    // identity (time + line + labels), which only it can do.
    const [before, after] = await Promise.all([
      loki.queryLogs(logQL, tenants, { startMs: atMs - span, endMs: atMs, limit, direction: 'backward' }),
      loki.queryLogs(logQL, tenants, { startMs: atMs, endMs: atMs + span, limit, direction: 'forward' }),
    ]);
    sendSuccess(res, 200, { before: before.reverse(), after });
  } catch (err) {
    sendQueryFailure(res, err, { before: [], after: [] });
  }
});

/**
 * GET /observability/logs/raw — one stream as text/plain, chronological.
 *
 * NOTE this is the caller's SLICE of the stream, not the container's file: a pod
 * is multi-tenant, so an org's "whole log" is its own lines from that stream.
 * The preamble says so, in the file itself.
 */
export const logRaw = withController('Log raw view', async (req, res) => {
  if (!ensureAuthenticated(req, res)) return;
  const sysadmin = isSystemAdmin(req);

  const window = resolveWindow(req.query);
  if ('error' in window) { sendError(res, 400, window.error); return; }

  try {
    const filter = parseLogQuery(parseQueryString(req.query.q));
    const { tenants } = await tenantsForRequest(req, sysadmin);
    if (sysadmin) auditCrossOrgRead(req, tenants, 'raw');
    const entries = await loki.queryLogs(buildLogQL(filter), tenants, {
      startMs: window.startMs,
      endMs: window.endMs,
      limit: MAX_LIMIT,
      direction: 'forward',
    });
    const truncated = entries.length >= MAX_LIMIT;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send([
      ...renderPreamble({ tenants, sysadmin, window, filterText: parseQueryString(req.query.q) ?? '', truncated }),
      ...entries.map((e) => `${new Date(e.time).toISOString()} ${e.line}`),
      ...(truncated ? [`# TRUNCATED at ${MAX_LIMIT} lines — narrow the range or use the download for the full extract.`] : []),
    ].join('\n'));
  } catch (err) {
    sendQueryFailure(res, err, { entries: [] });
  }
});

/** Provenance header written into every raw view and export. */
function renderPreamble(opts: {
  tenants: string;
  sysadmin: boolean;
  window: ResolvedWindow;
  filterText: string;
  truncated: boolean;
}): string[] {
  return [
    '# Pipeline Builder — log extract',
    `# generated:    ${new Date().toISOString()}`,
    `# scope:        ${opts.sysadmin ? `tenants=${opts.tenants}` : 'your organization only'}`,
    `# window:       ${new Date(opts.window.startMs).toISOString()} .. ${new Date(opts.window.endMs).toISOString()}`
      + (opts.window.clamped ? ` (clamped to the ${LOG_RETENTION_HOURS}-hour retention window)` : ''),
    `# filter:       ${opts.filterText || '(none)'}`,
    '# NOTE: this is a FILTERED, MASKED extract, not a raw container log. Lines',
    '#       belonging to other organizations are not included, and credential-',
    '#       shaped values are replaced with [REDACTED].',
    '#',
  ];
}

/** Sanitize a filename component before it reaches Content-Disposition. */
function safeName(name: string): string {
  return (name || 'logs').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}

/**
 * GET /observability/logs/export — stream the extract as a download.
 *
 * Streams rather than buffers: a busy stream over the retention window is far
 * larger than one `query_range` (capped at `max_entries_limit_per_query`) can
 * return, and buffering it would take the replica down. Budget is bytes + wall
 * clock, since entry sizes vary far too much for a count to bound anything.
 *
 * Failure has to be decided BEFORE the first byte — once the response is
 * streaming, the only way to signal trouble is a truncation footer.
 */
export const logExport = withController('Log export', async (req, res) => {
  if (!ensureAuthenticated(req, res)) return;

  // Read-only impersonation must not be able to exfiltrate the viewed org's
  // logs. The platform-wide gate keys off the HTTP METHOD (it rejects non-GET),
  // and this is a GET, so it would sail straight through — the check has to be
  // here. Downloading a tenant's logs while "viewing as" one of its users is
  // precisely the egress that mode exists to prevent.
  if (req.user?.impersonationReadOnly === true) {
    sendError(res, 403, 'Log export is not available during a read-only impersonation session');
    return;
  }

  const sysadmin = isSystemAdmin(req);

  const window = resolveWindow(req.query);
  if ('error' in window) { sendError(res, 400, window.error); return; }
  const format = parseQueryString(req.query.format) === 'jsonl' ? 'jsonl' : 'log';

  let logQL: string;
  let tenants: string;
  const filterText = parseQueryString(req.query.q) ?? '';
  try {
    const filter = parseLogQuery(filterText);
    ({ tenants } = await tenantsForRequest(req, sysadmin));
    logQL = buildLogQL(filter);
  } catch (err) {
    sendQueryFailure(res, err, { entries: [] });
    return;
  }

  const filename = `${safeName(parseQueryString(req.query.name) ?? 'pipeline-builder-logs')}`
    + `-${new Date().toISOString().slice(0, 10)}.${format}`;
  res.setHeader('Content-Type', format === 'jsonl' ? 'application/x-ndjson; charset=utf-8' : 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  // Defensive: nginx must not buffer this (see the /api/observability/logs
  // location), and no intermediary should cache an org's log extract.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');

  if (format === 'log') {
    res.write(renderPreamble({ tenants, sysadmin, window, filterText, truncated: false }).join('\n') + '\n');
  }

  let bytes = 0;
  let lines = 0;
  let truncated = false;
  // The client went away mid-download: stop reading Loki and write nothing more.
  let clientGone = false;
  const startedAt = Date.now();
  try {
    for await (const page of loki.iterateLogs(logQL, tenants, {
      startMs: window.startMs,
      endMs: window.endMs,
      pageSize: EXPORT_PAGE_SIZE,
      maxEntries: EXPORT_MAX_ENTRIES,
      deadlineMs: EXPORT_DEADLINE_MS,
    })) {
      const chunk = page.map((e) => (format === 'jsonl'
        ? JSON.stringify({ time: e.time, line: e.line, labels: e.labels })
        : `${new Date(e.time).toISOString()} ${e.line}`)).join('\n') + '\n';
      const chunkBytes = Buffer.byteLength(chunk);
      // Checked BEFORE counting: the page that would cross the cap is never
      // written, so it must not be audited as exported either.
      if (bytes + chunkBytes > EXPORT_MAX_BYTES) { truncated = true; break; }
      bytes += chunkBytes;
      lines += page.length;
      if (!res.write(chunk)) {
        // Respect backpressure: a slow client must not let us buffer unboundedly.
        // Wait for `close` too — a client that disconnects with the buffer full
        // never emits `drain`, and waiting on it alone parks this handler (and
        // the Loki iteration) forever.
        await new Promise<void>((resolve) => {
          const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
          res.once('drain', done);
          res.once('close', done);
        });
        if (res.destroyed) { clientGone = true; truncated = true; break; }
      }
    }
  } catch {
    truncated = true;
  }
  // The walk ENDS (it does not throw) at its deadline and its entry cap, so a
  // cut-short export has to be recognised here or it reads as complete.
  if (!truncated && (Date.now() - startedAt > EXPORT_DEADLINE_MS || lines >= EXPORT_MAX_ENTRIES)) truncated = true;

  if (!clientGone) {
    if (truncated) {
      const note = `hit the export cap (${EXPORT_MAX_BYTES} bytes / ${EXPORT_MAX_ENTRIES} lines / ${EXPORT_DEADLINE_MS}ms). Narrow the range or filter.`;
      // JSONL stays JSON on every line, so the marker is an object there.
      res.write(format === 'jsonl' ? `${JSON.stringify({ truncated: true, note })}\n` : `# TRUNCATED — ${note}\n`);
    }
    res.end();
  }

  audit(req, 'observability.logs.export', {
    targetType: 'logs',
    details: {
      format,
      lines,
      bytes,
      truncated,
      from: new Date(window.startMs).toISOString(),
      to: new Date(window.endMs).toISOString(),
      filter: filterText || undefined,
      tenantCount: tenants.split('|').length,
    },
  });
});
