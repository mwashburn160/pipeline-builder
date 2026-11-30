// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * @module lib/config
 * @description The frontend's ONE configuration module. Every environment
 * variable the app reads is read here, parsed and validated; nothing else in
 * `src/`, `pages/` or `proxy.ts` touches `process.env`.
 *
 * Two kinds of setting, two objects:
 *
 * - {@link config} — BUILD-TIME, client-safe (`NEXT_PUBLIC_*`, plus the build's
 *   `NODE_ENV`). Inlined into the bundle at `next build`, so:
 *    - each read must stay a literal `process.env.NEXT_PUBLIC_X` expression
 *      (Next.js does not inline a dynamic `process.env[name]` lookup);
 *    - changing a value needs a rebuild, not a restart — the shipped image is
 *      shared across deployments, so these are effectively build defaults;
 *    - a malformed value throws while the module loads, which `next build`
 *      does when it collects page data, so a bad value fails the build instead
 *      of shipping (blank counts as unset);
 *    - nothing secret belongs here.
 *
 * - {@link serverConfig} — RUNTIME, server-only: plain variables each
 *   deployment sets on the frontend container, so one image serves every
 *   environment. Each member is a getter read at access time (tests rely on
 *   that). In the browser they are absent from the bundle, so a getter there
 *   reads its default — read them only from server code (`getServerSideProps`,
 *   API routes, `_document`, SSR-only module paths). `instrumentation.ts`
 *   calls {@link validateServerConfig} at server start, so a malformed value
 *   stops the server with a message naming it rather than failing a request.
 */

/**
 * A positive integer from `raw`, `fallback` when unset or blank; anything else
 * (non-numeric, fractional, zero, negative) throws naming `name`. A silent
 * fallback would hide the typo, and a `NaN` timer is an instant abort.
 */
function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') return fallback;
  const n = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return n;
}

/**
 * An absolute http(s) URL from `raw` with trailing slashes stripped (so a
 * `${base}/path` concat never doubles them), `undefined` when unset or blank;
 * anything else throws naming `name`.
 */
function optionalUrl(name: string, raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL, got "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must be an absolute http(s) URL, got "${raw}"`);
  }
  return trimmed.replace(/\/+$/, '');
}

/** The local-docker gateway origin: the default for both runtime URLs below. */
export const DEFAULT_SITE_URL = 'https://localhost:8443';

export const config = {
  /** Built with `NODE_ENV=development` (`next dev`). */
  isDevelopment: process.env.NODE_ENV === 'development',
  /** Built with `NODE_ENV=production` (`next build`). */
  isProduction: process.env.NODE_ENV === 'production',

  /**
   * `NEXT_PUBLIC_PLUGIN_BUILD_TIMEOUT_MS` (default 5 minutes): client-side abort
   * for a plugin upload request, which builds the image before it answers.
   */
  pluginBuildTimeoutMs: positiveInt('NEXT_PUBLIC_PLUGIN_BUILD_TIMEOUT_MS', process.env.NEXT_PUBLIC_PLUGIN_BUILD_TIMEOUT_MS, 300_000),

  /**
   * `NEXT_PUBLIC_API_REQUEST_TIMEOUT_MS` (default 30 s): abort for an ordinary
   * API request (a caller may pass its own `timeoutMs`, or `null` for none).
   */
  apiRequestTimeoutMs: positiveInt('NEXT_PUBLIC_API_REQUEST_TIMEOUT_MS', process.env.NEXT_PUBLIC_API_REQUEST_TIMEOUT_MS, 30_000),

  /**
   * `NEXT_PUBLIC_QUERY_CACHE_STALE_MS` (default 30 s): how long a read cached in
   * the tab (`lib/query-cache.ts`) is served before the next use re-reads it.
   */
  queryCacheStaleMs: positiveInt('NEXT_PUBLIC_QUERY_CACHE_STALE_MS', process.env.NEXT_PUBLIC_QUERY_CACHE_STALE_MS, 30_000),

  /**
   * `NEXT_PUBLIC_QUERY_CACHE_LONG_STALE_MS` (default 5 minutes): the longer
   * window for reads that barely change within a session (the plan catalog,
   * the org's pipeline identity, the plugin picker and catalog).
   */
  queryCacheLongStaleMs: positiveInt('NEXT_PUBLIC_QUERY_CACHE_LONG_STALE_MS', process.env.NEXT_PUBLIC_QUERY_CACHE_LONG_STALE_MS, 300_000),

  /*
   * Polling cadences. Every request spends one of the org's `apiCalls`, so each
   * of these is a per-open-tab cost an operator may want to trade for freshness.
   */

  /** `NEXT_PUBLIC_DASHBOARD_REFRESH_MS` (default 60 s): dashboard panels' background refresh. */
  dashboardRefreshMs: positiveInt('NEXT_PUBLIC_DASHBOARD_REFRESH_MS', process.env.NEXT_PUBLIC_DASHBOARD_REFRESH_MS, 60_000),

  /**
   * `NEXT_PUBLIC_MESSAGES_POLL_MS` (default 30 s): the unread count and inbox
   * re-read while the live message stream is not connected.
   */
  messagesPollMs: positiveInt('NEXT_PUBLIC_MESSAGES_POLL_MS', process.env.NEXT_PUBLIC_MESSAGES_POLL_MS, 30_000),

  /** `NEXT_PUBLIC_BUILD_QUEUE_POLL_MS` (default 10 s): the build-queue page's auto-refresh. */
  buildQueuePollMs: positiveInt('NEXT_PUBLIC_BUILD_QUEUE_POLL_MS', process.env.NEXT_PUBLIC_BUILD_QUEUE_POLL_MS, 10_000),

  /**
   * `NEXT_PUBLIC_OBSERVABILITY_REFRESH_MS` (default 60 s): the observability
   * pages (logs search and histogram, alerts and silences) and the registry
   * page's health ping.
   */
  observabilityRefreshMs: positiveInt('NEXT_PUBLIC_OBSERVABILITY_REFRESH_MS', process.env.NEXT_PUBLIC_OBSERVABILITY_REFRESH_MS, 60_000),

  /** `NEXT_PUBLIC_SUBMISSION_STATUS_POLL_MS` (default 15 s): a pending plugin submission's status page. */
  submissionStatusPollMs: positiveInt('NEXT_PUBLIC_SUBMISSION_STATUS_POLL_MS', process.env.NEXT_PUBLIC_SUBMISSION_STATUS_POLL_MS, 15_000),
} as const;

export const serverConfig = {
  /**
   * `APP_SITE_URL` (default {@link DEFAULT_SITE_URL}): this deployment's public
   * origin, for the absolute URLs social cards, the sitemap and robots.txt need.
   */
  get siteUrl(): string {
    return optionalUrl('APP_SITE_URL', process.env.APP_SITE_URL) ?? DEFAULT_SITE_URL;
  },

  /**
   * `PLATFORM_BASE_URL` (default {@link DEFAULT_SITE_URL}): the gateway origin
   * server-side rendering calls the API through (the browser uses relative URLs).
   */
  get platformBaseUrl(): string {
    return optionalUrl('PLATFORM_BASE_URL', process.env.PLATFORM_BASE_URL) ?? DEFAULT_SITE_URL;
  },

  /**
   * `BILLING_INTERNAL_URL`: in-cluster base URL of the billing service, used to
   * exchange an AWS Marketplace registration token without going through the
   * public gateway. Unset ⇒ the exchange reports a deployment fault.
   */
  get billingInternalUrl(): string | undefined {
    return optionalUrl('BILLING_INTERNAL_URL', process.env.BILLING_INTERNAL_URL);
  },

  /**
   * `MARKETPLACE_RESOLVE_TIMEOUT_MS` (default 10 s): upper bound on that
   * exchange. The route makes two AWS calls, so the default is well above the
   * happy path and well below a page load a buyer would abandon.
   */
  get marketplaceResolveTimeoutMs(): number {
    return positiveInt('MARKETPLACE_RESOLVE_TIMEOUT_MS', process.env.MARKETPLACE_RESOLVE_TIMEOUT_MS, 10_000);
  },

  /**
   * `PUBLIC_DIRECTORY_TIMEOUT_MS` (default 8 s): upper bound on one public
   * plugin-directory request made while rendering a directory page, so a slow
   * API can't hang the render.
   */
  get publicDirectoryTimeoutMs(): number {
    return positiveInt('PUBLIC_DIRECTORY_TIMEOUT_MS', process.env.PUBLIC_DIRECTORY_TIMEOUT_MS, 8_000);
  },

  /**
   * `ERROR_REPORT_URL`: collector the `/client-errors` relay forwards browser
   * error reports to. Unset ⇒ reports are dropped and the relay tells the
   * browser reporting is off.
   */
  get errorReportUrl(): string | undefined {
    return optionalUrl('ERROR_REPORT_URL', process.env.ERROR_REPORT_URL);
  },

  /** `ERROR_REPORT_TIMEOUT_MS` (default 3 s): upper bound on one forward to that collector. */
  get errorReportTimeoutMs(): number {
    return positiveInt('ERROR_REPORT_TIMEOUT_MS', process.env.ERROR_REPORT_TIMEOUT_MS, 3_000);
  },

  /**
   * `GOOGLE_SITE_VERIFICATION`: Search Console ownership token rendered as a
   * `<meta>` tag in every page. Not a secret. Unset ⇒ no tag.
   */
  get googleSiteVerification(): string | undefined {
    return process.env.GOOGLE_SITE_VERIFICATION?.trim() || undefined;
  },
};

/**
 * Read every {@link serverConfig} value once and throw ONE error naming every
 * malformed variable. Run at server start (`instrumentation.ts`).
 */
export function validateServerConfig(): void {
  const problems: string[] = [];
  for (const key of Object.keys(serverConfig) as (keyof typeof serverConfig)[]) {
    try {
      void serverConfig[key];
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (problems.length) throw new Error(`Invalid frontend configuration:\n  - ${problems.join('\n  - ')}`);
}
