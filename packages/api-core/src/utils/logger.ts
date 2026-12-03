// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import winston from 'winston';
import { envOneOf, envStr } from './env.js';
import { safeCreateRequire } from './safe-require.js';
import { SENSITIVE_KEY_PATTERN, REDACTED, maskLine } from './sensitive-patterns.js';

const { combine, timestamp, printf, colorize, errors, json } = winston.format;

// ESM has no global `require`; safeCreateRequire enables the synchronous,
// OPTIONAL lazy-load of @opentelemetry/api in getCurrentTraceId() below — a
// winston format callback must stay synchronous, so a dynamic import() won't
// work there. (CJS-bundle safe — see safe-require.ts.)
const require = safeCreateRequire(import.meta.url);

/**
 * Custom log format for human-readable console output.
 */
const consoleFormat = printf(({ level, message, timestamp, service, ...meta }) => {
  const serviceName = service ? `[${service}]` : '';
  const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
  return `${timestamp} ${level} ${serviceName} ${message}${metaStr}`;
});

/**
 * Lazy lookup of OpenTelemetry trace ID. Returns undefined when tracing
 * isn't initialized or @opentelemetry/api isn't installed — never throws.
 * Cheap: a single property read after the first successful lookup.
 */
let _otelApi: { trace?: { getActiveSpan(): { spanContext(): { traceId: string } } | undefined } } | null | undefined;
function getCurrentTraceId(): string | undefined {
  if (_otelApi === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      _otelApi = require('@opentelemetry/api');
    } catch {
      _otelApi = null;
    }
  }
  if (!_otelApi) return undefined;
  try {
    return _otelApi.trace?.getActiveSpan()?.spanContext().traceId;
  } catch {
    return undefined;
  }
}

/** Winston format that stamps `trace_id` on every entry when an OTel span is active. */
const traceIdFormat = winston.format((info) => {
  const traceId = getCurrentTraceId();
  if (traceId) info.trace_id = traceId;
  return info;
})();

/**
 * Per-request identity stamped onto every log entry, so log lines can be
 * attributed to the org that caused them.
 *
 * The request's org, user and request id, stamped on every line written inside
 * the request scope. Alloy routes each line to its org's Loki tenant from the
 * `logTenant` field computed below (see `docs/observability-logs.md`). A line
 * written outside a request scope (startup, background worker, migration) with
 * no org lands in the sysadmin-only `_infra` tenant — fail-closed.
 */
export interface LogContext {
  orgId?: string;
  userId?: string;
  requestId?: string;
}

type LogContextProvider = () => LogContext | undefined;

let logContextProvider: LogContextProvider | undefined;

/**
 * Register the source of per-entry {@link LogContext}.
 *
 * A registration hook rather than a direct import because the request scope
 * lives in `pipeline-data`'s AsyncLocalStorage, and `pipeline-data` depends on
 * this package — importing it here would invert the dependency. `api-server`'s
 * tenant-context module owns the single call, which covers every service that
 * mounts `withTenantContext` (platform included).
 *
 * Pass `undefined` to unregister (tests).
 */
export function setLogContextProvider(fn: LogContextProvider | undefined): void {
  logContextProvider = fn;
}

/**
 * Keys that name an org OTHER than the one a line is about. A line carrying one
 * that differs from the line's own org is a cross-org line (a sysadmin acting on
 * an org, a parent on its team, a shared runner's owner).
 */
const OTHER_ORG_KEYS = [
  'targetOrgId', 'teamOrgId', 'ownerOrgId', 'childOrgId', 'sourceOrgId', 'otherOrgId',
  'organizationId', 'parentOrgId', 'parentOrganizationId', 'callerOrgId', 'requestedOrgId',
] as const;

/**
 * Winston format stamping the ambient {@link LogContext} and deciding the line's
 * Loki tenant. Never throws: a provider that blows up must not take down logging.
 *
 * Explicit fields win: an entry that already carries `orgId` / `userId` /
 * `requestId` keeps it. `logTenant` — what Alloy routes on — is:
 *  - the request's org, or with no request scope (a background job) the `orgId`
 *    the line names;
 *  - CLEARED (so the line goes to the sysadmin-only `_infra` tenant) when the line
 *    names an org other than that one: an explicit `orgId` that differs from the
 *    request's, or an {@link OTHER_ORG_KEYS} key naming another org. Such a line
 *    describes one org from another's request — routing it to either org would
 *    show that org the other's ids and the acting user. `orgId` itself is kept
 *    for the sysadmins who read `_infra`.
 */
const logContextFormat = winston.format((info) => {
  let ctx: LogContext | undefined;
  try {
    ctx = logContextProvider?.();
  } catch {
    ctx = undefined;
  }
  const ambientOrg = ctx?.orgId || undefined;
  if (ctx) {
    if (ambientOrg && info.orgId === undefined) info.orgId = ambientOrg;
    if (ctx.userId && info.userId === undefined) info.userId = ctx.userId;
    if (ctx.requestId && info.requestId === undefined) info.requestId = ctx.requestId;
  }
  const base = ambientOrg ?? (typeof info.orgId === 'string' && info.orgId ? info.orgId : undefined);
  const crossOrg = base !== undefined && (
    (typeof info.orgId === 'string' && info.orgId !== base)
    || OTHER_ORG_KEYS.some((k) => typeof info[k] === 'string' && info[k] !== '' && info[k] !== base)
  );
  if (base && !crossOrg) info.logTenant = base;
  else delete info.logTenant;
  return info;
})();

// `SENSITIVE_KEY_PATTERN` (keys) and `maskLine` (secret-shaped values) both come
// from `sensitive-patterns.ts`, so the logger, platform's log-read path and the
// generated Alloy `stage.replace` blocks mask the same things. See that module's
// header for why ingest-time masking is the authoritative layer.

function redactDeep(value: unknown, depth = 0): unknown {
  // Cap depth so a malicious / pathological circular object can't lock the logger.
  // Degrade to a placeholder rather than the raw subtree: returning `value` here
  // would log a secret-keyed field nested deeper than the cap in cleartext.
  if (depth > 6) return '[TRUNCATED]';
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
  // Non-plain values whose `Object.entries` says nothing useful: a Date and an
  // Error have no enumerable own keys (they would log as `{}`), and a Buffer
  // has one per byte. Render them as what a reader needs; strings still go
  // through `maskFormat` afterwards.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (value instanceof Error) {
    return redactDeep({ ...value, name: value.name, message: value.message, ...(value.stack ? { stack: value.stack } : {}) }, depth + 1);
  }
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = REDACTED;
    } else {
      out[k] = redactDeep(v, depth + 1);
    }
  }
  return out;
}

/**
 * Redact sensitive values from an ARBITRARY payload using the same key-pattern
 * rules the Winston `redactFormat` applies to log metadata. Use this for
 * payloads that reach an output channel OUTSIDE the logger — e.g. an SSE frame
 * pushed straight to a client — so a `password`/`token`/`secret` field is
 * masked there too. A top-level sensitive key is masked; nested objects/arrays
 * are walked (depth-capped) exactly as in the logger. Returns a redacted COPY;
 * primitives pass through unchanged.
 */
export function redactSensitive(value: unknown): unknown {
  if (value == null || typeof value !== 'object') return value;
  return redactDeep(value);
}

/** Winston format that masks values for sensitive-looking keys (PII / secrets).
 * Mutates `info` in place so winston's internal Symbol-keyed properties
 * (`Symbol.for('level')`, `Symbol.for('message')`, `Symbol.for('splat')`) survive
 * — rebuilding a fresh object via `Object.entries`/spread silently strips them,
 * which makes the Console transport drop every entry without warning. */
/** Keys the redactor must leave alone. `logTenant`/`orgId`/`userId` are
 *  load-bearing: Alloy routes a line to its Loki tenant by `logTenant`, so
 *  redacting it would misfile the line into the sysadmin-only `_infra` tenant. Listed here
 *  (not merely "doesn't match the pattern today") so a future pattern edit can't
 *  silently break log tenancy. */
const PRESERVED_KEYS = new Set(['level', 'message', 'timestamp', 'service', 'trace_id', 'orgId', 'userId', 'requestId', 'logTenant']);
const redactFormat = winston.format((info) => {
  for (const key of Object.keys(info)) {
    if (PRESERVED_KEYS.has(key)) continue;
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      info[key] = REDACTED;
    } else {
      info[key] = redactDeep(info[key]);
    }
  }
  return info;
})();

/**
 * Routing ids `maskFormat` must leave alone. A random 24-hex org/user id (or a
 * 32-hex trace id) holds a run of 12 decimal digits about 1% of the time, which
 * the AWS-account-id pattern would mask: Alloy would then file that org's
 * lines under the `_infra` tenant and trace correlation would break. These are
 * ids the service stamps, never free text, so value masking has nothing to find.
 */
const MASK_EXEMPT_KEYS = new Set(['orgId', 'userId', 'trace_id', 'requestId', 'logTenant']);

/**
 * Winston format that masks secret-shaped VALUES in the rendered message and in
 * any string metadata.
 *
 * `redactFormat` above only masks values whose KEY looks sensitive. That misses
 * a secret embedded in free text — `logger.info('POST /x?token=abc')` — and the
 * stored line is the whole JSON record, so an unmasked field is an unmasked log. Mutates in place to preserve winston's Symbol-keyed internals,
 * exactly as `redactFormat` does.
 */
const maskFormat = winston.format((info) => {
  for (const key of Object.keys(info)) {
    if (MASK_EXEMPT_KEYS.has(key)) continue;
    info[key] = maskDeep(info[key]);
  }
  return info;
})();

/**
 * `maskLine` every string leaf. Nested metadata (`{ request: { url } }`, an
 * array of attempts) reaches the JSON line exactly like a top-level field, so
 * masking only top-level strings let a nested `?token=` or JWT through. By the
 * time this runs `redactFormat` has already replaced every object with a plain
 * copy, so rewriting in place never touches a caller's object. Depth-capped like
 * `redactDeep` (which already truncated anything deeper).
 */
function maskDeep(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return maskLine(value);
  if (value == null || typeof value !== 'object' || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, depth + 1));
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) obj[k] = maskDeep(obj[k], depth + 1);
  return obj;
}

/**
 * Create a logger instance for a service.
 *
 * When LOG_FORMAT=json (default), outputs structured JSON for Loki ingestion:
 *   {"level":"info","message":"Server started","service":"pipeline","timestamp":"..."}
 *
 * When LOG_FORMAT=text, outputs colorized human-readable format:
 *   2026-02-13T10:30:00.000Z info [pipeline] Server started
 *
 * @param serviceName - Name of the service for log identification
 * @returns Configured Winston logger instance
 *
 * @example
 * ```typescript
 * import { createLogger } from '@pipeline-builder/api-core';
 *
 * const logger = createLogger('get-plugin');
 * logger.info('Server started', { port: 3000 });
 * logger.error('Database error', { error: err.message });
 * ```
 */
/** The logger `createLogger` returns. Exported so consumers can annotate exported
 *  loggers without depending on winston themselves. */
export type Logger = winston.Logger;

/** Winston's npm levels, most to least severe (`LOG_LEVEL`). */
const LOG_LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'] as const;
/** `LOG_FORMAT`: structured JSON lines, or colourised human-readable text. */
const LOG_FORMATS = ['json', 'text'] as const;

export function createLogger(serviceName: string): Logger {
  const logLevel = envOneOf('LOG_LEVEL', LOG_LEVELS, 'info');
  const useJson = envOneOf('LOG_FORMAT', LOG_FORMATS, 'json') === 'json';

  // Order matters: redact BEFORE serialization so masked keys never reach
  // the output. trace_id and the org/user/request context are stamped first so
  // they survive redaction (all in PRESERVED_KEYS), then `maskFormat` scrubs
  // secret-shaped VALUES out of the message and every string field — the stored
  // line is the whole JSON record, so every field reaches Loki.
  const baseFormats = [
    errors({ stack: true }),
    timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZ' }),
    traceIdFormat,
    logContextFormat,
    redactFormat,
    maskFormat,
  ];

  if (useJson) {
    return winston.createLogger({
      level: logLevel,
      defaultMeta: { service: serviceName },
      format: combine(...baseFormats, json()),
      transports: [new winston.transports.Console()],
    });
  }

  return winston.createLogger({
    level: logLevel,
    defaultMeta: { service: serviceName },
    format: combine(...baseFormats),
    transports: [
      new winston.transports.Console({
        format: combine(colorize(), consoleFormat),
      }),
    ],
  });
}

/**
 * Default logger instance (service name from SERVICE_NAME env var or 'api').
 */
export const logger = createLogger(envStr('SERVICE_NAME', 'api'));

export default logger;
