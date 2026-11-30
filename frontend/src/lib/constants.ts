// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * @module lib/constants
 * @description Shared frontend constants. Centralizes magic numbers
 * so they can be tuned in one place.
 */

import type { PluginSecurityDigestMode } from '@pipeline-builder/api-core/wire-vocabulary';

/** Refresh the auth token this many ms before it expires. */
export const REFRESH_BUFFER_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Backoff between attempts of one token refresh that hit a TRANSIENT failure
 * (network error, 5xx, 429). One entry per retry, so the refresh is tried
 * `length + 1` times. Only a 401/400 from `/auth/refresh` ends the session;
 * running out of retries surfaces the failure but keeps the tokens.
 */
export const REFRESH_RETRY_DELAYS_MS: readonly number[] = [500, 2000];

/** After a refresh gives up on transient failures, don't try again for this long. */
export const REFRESH_FAILURE_COOLDOWN_MS = 30 * 1000;

/**
 * One `/auth/refresh` attempt is abandoned (and counted as a transient failure)
 * after this long. The refresh runs INSIDE the cross-tab Web Lock, so a request
 * that never settles would hold that lock for good and every other tab's page
 * load would wait on it forever — the "Verifying…" spinner that never ends.
 */
export const REFRESH_REQUEST_TIMEOUT_MS = 10 * 1000;

/**
 * How long a tab waits for ANOTHER tab's refresh to release the cross-tab lock
 * before giving up and reporting "no session restored" (the page then shows
 * Sign in rather than spinning). Longer than the worst case a healthy holder
 * can take — every attempt timing out plus every backoff — so a working sibling
 * is never pre-empted; only a holder that is stuck (frozen, or from a build
 * without the request timeout) is.
 */
export const REFRESH_LOCK_WAIT_MS =
  REFRESH_REQUEST_TIMEOUT_MS * (REFRESH_RETRY_DELAYS_MS.length + 1)
  + REFRESH_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)
  + 5 * 1000;

/**
 * Quota usage percentage thresholds for the dashboard status badge
 * (`statusInfo()` in quota-helpers.ts):
 *  - >= 95% → Critical (red)
 *  - >= 80% → Warning (yellow)
 *  - else  → Healthy (green)
 *
 * The QuotaBanner uses a parallel 4-level scale in quota-pressure.ts
 * (none / info / warning / critical) because a global banner needs a
 * "low-key heads-up" tier the badge doesn't. Both surfaces share the
 * 80 / 95 boundaries — keep them in sync if you tune one.
 */
export const QUOTA_CRITICAL_THRESHOLD = 95;
export const QUOTA_WARNING_THRESHOLD = 80;

/** Maximum character length for AI prompts. */
export const AI_MAX_PROMPT_LENGTH = 5000;

/** Maximum stored build events in SSE hook before trimming. */
export const MAX_BUILD_EVENTS = 1000;

/** Maximum SSE reconnection retries for build status. */
export const BUILD_SSE_MAX_RETRIES = 3;

/** Base retry delay (ms) for message notification reconnection. */
export const MESSAGE_SSE_BASE_RETRY_DELAY_MS = 2000;

/** Threshold for distinguishing seconds vs milliseconds epoch timestamps. */
export const EPOCH_MS_THRESHOLD = 1e12;

/** Display names for the sign-in providers, for buttons and error copy. */
const PROVIDER_LABELS: Record<string, string> = {
  google: 'Google',
  github: 'GitHub',
  facebook: 'Facebook',
  microsoft: 'Microsoft',
  gitlab: 'GitLab',
  linkedin: 'LinkedIn',
  'generic-oidc': 'single sign-on',
  cognito: 'single sign-on',
};

/** Human label for a provider id, capitalizing an unknown one. */
export const providerLabel = (p: string) => PROVIDER_LABELS[p] ?? (p.charAt(0).toUpperCase() + p.slice(1));

/**
 * Extract a human-readable message from an unknown caught error.
 *
 * NOT for an unsuccessful API envelope (`{ success: false, message }`): an
 * envelope is not an `Error`, so this would always return the fallback and hide
 * the server's reason. Read the envelope's own field — `res.message || '…'` —
 * which is what the envelope sites in this codebase do.
 */
export function formatError(err: unknown, fallback = 'An error occurred'): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return fallback;
}

/**
 * Why one result of a `Promise.allSettled` batch of envelope calls failed: the
 * thrown error's message, or the envelope's own `message` for a call that
 * answered `success: false`. (Three batch writers each spelled this out.)
 */
export function settledFailureMessage(
  r: PromiseSettledResult<{ message?: string }>,
  fallback = 'failed',
): string {
  if (r.status === 'rejected') return r.reason instanceof Error ? r.reason.message : String(r.reason);
  return r.value.message || fallback;
}

/** Default toast notification display duration in ms (success / info). */
export const DEFAULT_TOAST_DURATION_MS = 4000;

/** Error and warning toasts stay longer — they usually need reading, and the
 *  close button still dismisses them sooner. */
export const ERROR_TOAST_DURATION_MS = 8000;

/** Most toasts shown at once; older ones collapse into a "+N more" row. */
export const MAX_VISIBLE_TOASTS = 3;

/** CSS custom property a bottom-anchored bar (e.g. BulkActionBar) sets to its
 *  height so the toast stack is raised above it instead of overlapping. */
export const TOAST_OFFSET_CSS_VAR = '--pb-toast-offset';

/** Delay before resetting copy button state in ms. */
export const COPY_FEEDBACK_RESET_MS = 2000;

/** localStorage key for dark mode theme preference. */
export const THEME_STORAGE_KEY = 'theme';

/** The system tenant's well-known org id (mirrors api-core SYSTEM_ORG_ID) — the
 *  support desk: its conversations + the compose "support" recipient resolve to it. */
export const SYSTEM_ORG_ID = '000000000000000000000001';

/** Fallback support alias until the server config loads (mirrors api-core
 *  DEFAULT_SUPPORT_ALIAS). */
export const DEFAULT_SUPPORT_ALIAS = 'support@pipeline-builder';

/** The CLI package the onboarding step installs, and its docs link. Mirrors
 *  platform's `config.cli` defaults (CLI_NPM_PACKAGE / CLI_NPM_URL) and is only
 *  the fallback for when /config has not answered yet or omits them — the
 *  served values win. A deployment that republishes the CLI under another name
 *  sets the env vars; these keep the step rendering something sane meanwhile. */
export const DEFAULT_CLI_NPM_PACKAGE = '@pipeline-builder/pipeline-manager';
export const DEFAULT_CLI_NPM_URL = `https://www.npmjs.com/package/${DEFAULT_CLI_NPM_PACKAGE}`;

/** Pretty-print an object as indented JSON. */
export function formatJSON(obj: unknown): string {
  return JSON.stringify(obj, null, 2);
}

/**
 * What each notification digest cadence is called in a picker — one table for
 * the compliance and plugin-security notification settings, which share the
 * cadence vocabulary.
 */
export const DIGEST_MODE_LABELS = {
  immediate: 'Immediately',
  daily: 'Daily digest',
  weekly: 'Weekly digest',
} as const satisfies Record<PluginSecurityDigestMode, string>;
