// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ops-center's FIXED request bounds: the caps that keep caller input from
 * reaching Loki, Prometheus, Alertmanager or the PromQL rewriter unbounded.
 *
 * Deliberately NOT environment-configurable, unlike `./index.ts`. These are
 * part of the input grammar and the tenancy boundary — how long a regex may
 * be before RE2 sees it, how many tenants one `X-Scope-OrgID` may name, how
 * many matchers one silence may carry — and tests pin them. An operator sizing
 * their install has nothing to tune here; widening one is a code change with a
 * review, not a deploy-time knob.
 *
 * One table so they are not scattered across the controllers that enforce them.
 */
export const REQUEST_LIMITS = {
  /** The Logs search box (`observability/log-query.ts`). */
  logQuery: {
    /** Longest raw query string. */
    maxQueryChars: 1000,
    /** Longest `/regex/` term. RE2 is linear-time (no ReDoS), but an enormous pattern is still work. */
    maxRegexChars: 200,
    /** Most search terms in one query. */
    maxTerms: 8,
    /**
     * Most tenants one multi-tenant Loki read may name. Loki has no "all
     * tenants" wildcard, so a fleet-wide view is an enumeration; past this many
     * the caller must narrow instead of us building an unbounded header.
     */
    maxTenants: 100,
  },
  /** Log reads (`observability/log-controller.ts`). */
  logRead: {
    /** Entries per search page when `?limit=` is absent. */
    defaultLimit: 100,
    /** Largest `?limit=`; also the raw view's line cap. */
    maxLimit: 1000,
    /** Context view: default and largest span (ms) either side of the anchor line. */
    contextDefaultSpanMs: 60_000,
    contextMaxSpanMs: 600_000,
    /** Context view: entries either side when `?limit=` is absent. */
    contextDefaultLimit: 50,
  },
  /** `POST /observability/query/batch`. */
  queryBatch: {
    /** Most queries one batch may carry — a dashboard's panel count, with headroom. */
    maxQueries: 50,
    /** Longest per-query `id`. */
    maxIdChars: 128,
  },
  /** Audit-trail panels (mirrors `PLATFORM_INTERNAL.auditActivity`). */
  auditPanel: {
    /** Page size: default and maximum. */
    defaultLimit: 50,
    maxLimit: 500,
    /** Longest `event` / `actor` / `requestId` filter (the contract's own cap). */
    maxVarChars: 256,
  },
  /** Alertmanager silences. */
  silence: {
    /** Most matchers one silence may carry (a real silence has a handful). */
    maxMatchers: 32,
    maxMatcherNameChars: 128,
    maxMatcherValueChars: 256,
    maxCommentChars: 1024,
    maxIdChars: 256,
    /** Longest silence: a week. Longer is a rule change, not a silence. */
    maxDurationMs: 7 * 24 * 60 * 60 * 1000,
  },
  /** Longest alert-rule expression. The PromQL rewriter splices once per
   *  selector, so the expression must be bounded before it is tokenized. */
  alertRuleExprMaxChars: 4096,
  /** Browser telemetry (`POST /observability/client-vitals`). */
  clientVitals: {
    /** Samples per POST (the client flushes well below it). */
    maxSamplesPerBatch: 50,
    /** Timing metrics arrive in milliseconds; two minutes is past any real page load. */
    maxTimingMs: 120_000,
    /** CLS is a unitless score; real pages sit well under 1, a broken one a few. */
    maxCls: 10,
  },
} as const;
