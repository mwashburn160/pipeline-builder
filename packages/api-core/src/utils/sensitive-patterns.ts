// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Single source of truth for "what counts as sensitive" across every masking
 * layer.
 *
 * Four layers consume this module (see `docs/observability-logs.md`):
 *
 *   L1  key-based, write-time   — winston `redactFormat` (every key, nested included)
 *   L2  value-based, write-time — winston `maskFormat` (the message and every string field)
 *   L3  value-based, ingest-time — Alloy `stage.replace` blocks  ← AUTHORITATIVE
 *   L4  value-based, read-time  — ops-center's Loki client, before serving/export
 *
 * **L3 is the guarantee, not L4.** Read-time masking only masks the DISPLAY: the
 * secret is still in Loki and still matchable, so a user can search a candidate
 * value and learn from the hit that it is present, even though the line renders
 * `[REDACTED]`. Repeat that and search becomes an oracle. Masking therefore has
 * to happen before storage for anything the search path can match; L4 exists as
 * defense in depth (a line Alloy did not ingest, a pattern added after a line
 * was stored).
 *
 * Because L3 runs inside Alloy (Go / RE2) and L1/L2/L4 run in Node, each
 * pattern carries BOTH forms and a generator emits the Alloy blocks from this
 * list — see `scripts/gen-alloy-masking.mjs`. Keeping ONE list is the point:
 * hand-synced copies drift.
 */

import { scrubAwsIdentifiersFromString } from './aws-scrub.js';

export const REDACTED = '[REDACTED]';

/**
 * Keys whose VALUE must be masked wholesale, regardless of the value's shape.
 * Case-insensitive.
 *
 * Two kinds of term:
 *  - ANYWHERE in the key: password, secret, bearer, authorization, cookie
 *    (`set-cookie` included), api key, private key, Stripe key/secret, Mongo URI;
 *  - as the WHOLE key or its SUFFIX: token, prompt, body, headers, credentials —
 *    so `refreshToken` / `access_token` / `systemPrompt` / `requestBody` are
 *    masked while `inputTokens` (a count), `tokenCount`, `promptLength` and
 *    `bodySize` stay readable.
 *
 * The stored log line is the service's whole JSON record, so this list is what
 * keeps secrets out of Loki; {@link SENSITIVE_JSON_KEY_SOURCE} is the same list
 * as an RE2 fragment for the ingest backstop.
 */
export const SENSITIVE_KEY_PATTERN = /password|passwd|secret|bearer|authorization|cookie|api[_-]?key|private[_-]?key|stripe[_-]?(key|secret)|mongo(db)?[_-]?uri|^auth(_header)?$|(token|prompt|body|headers|credentials?)$/i;

/**
 * {@link SENSITIVE_KEY_PATTERN} as a JSON-key matcher (no anchors, no capture
 * groups): the whole quoted key must be one of the denylisted shapes. Used by the
 * `json_sensitive_field` value pattern — the read-time and Alloy ingest
 * backstop for a record written by something other than this logger.
 */
export const SENSITIVE_JSON_KEY_SOURCE =
  '(?:[A-Za-z0-9_-]*(?:password|passwd|secret|bearer|authorization|cookie|api[_-]?key|private[_-]?key)[A-Za-z0-9_-]*'
  + '|[A-Za-z0-9_-]*(?:token|prompt|body|headers|credentials?)|auth|auth_header)';

/**
 * One secret-shaped value pattern.
 *
 * `js` is used by the Node-side layers. `re2` is the equivalent source for
 * Alloy's `stage.replace` — Go's RE2 has no lookaround, so a pattern that
 * needs it has `re2: null` and stays Node-only (L2/L4 still catch it; it just
 * isn't scrubbed before storage). `(?i)` is spelled inline for RE2 because
 * Alloy takes a bare source string, while the JS form uses the `i` flag.
 */
export interface SensitiveValuePattern {
  /** Stable identifier, used as the Alloy stage comment. */
  name: string;
  js: RegExp;
  /** RE2 source for Alloy, or null when the pattern is JS-only. */
  re2: string | null;
  /** Replacement text. `$1` keeps a leading capture (e.g. the `?token=` prefix). */
  replacement: string;
  /**
   * Alloy's `stage.replace` replaces each CAPTURE GROUP with `replace` (it does
   * not expand `$1`). A pattern whose RE2 form captures only the secret sets
   * this to what that group becomes; the generator uses it instead of
   * `replacement`.
   */
  re2Replacement?: string;
}

/**
 * Ordered — earlier patterns win, so the specific (a Stripe key) is masked
 * before the generic (a `secret=` assignment) can produce a messier result.
 */
export const SENSITIVE_VALUE_PATTERNS: readonly SensitiveValuePattern[] = [
  {
    // A PEM block spans lines, so Alloy (which replaces per line) can't see
    // the whole thing — JS-only. The BEGIN line alone is still a strong signal.
    name: 'pem_private_key',
    js: /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----/g,
    re2: null,
    replacement: REDACTED,
  },
  {
    name: 'pem_private_key_header',
    js: /-----BEGIN[A-Z ]*PRIVATE KEY-----/g,
    re2: '(-----BEGIN[A-Z ]*PRIVATE KEY-----)',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'jwt',
    js: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
    re2: '(eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*)',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'bearer_token',
    js: /bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    re2: '(?i)bearer\\s+([A-Za-z0-9._~+/-]+=*)',
    replacement: `Bearer ${REDACTED}`,
    re2Replacement: REDACTED,
  },
  {
    name: 'aws_access_key_id',
    js: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g,
    re2: '\\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'stripe_key',
    js: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
    re2: '\\b((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'github_token',
    js: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    re2: '\\b(gh[pousr]_[A-Za-z0-9]{20,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // Fine-grained PAT: `github_pat_` + a 22-char id + `_` + a 59-char secret.
    // The classic `gh[pousr]_` rule above does NOT cover it (`i` is not in that
    // class), so without this one a fine-grained PAT reached Loki in the clear.
    name: 'github_fine_grained_pat',
    js: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    re2: '\\b(github_pat_[A-Za-z0-9_]{20,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // GitLab personal/project/group access tokens: `glpat-` + 20 chars.
    name: 'gitlab_token',
    js: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    re2: '\\b(glpat-[A-Za-z0-9_-]{20,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'slack_token',
    js: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    re2: '\\b(xox[abprs]-[A-Za-z0-9-]{10,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // `scheme://user:pass@host` — keep the scheme so the line stays readable.
    name: 'url_credentials',
    js: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^:@/\s]+:[^@/\s]+@/g,
    re2: '[a-zA-Z][a-zA-Z0-9+.-]*://([^:@/\\s]+:[^@/\\s]+)@',
    replacement: `$1${REDACTED}@`,
    re2Replacement: REDACTED,
  },
  {
    // `https://<token>@host` — a bare token as an http(s) URL's user (a pasted
    // repository URL). http(s) only: an SSH user (`ssh://git@…`) is a login, not
    // a credential, and stays readable. Runs after `url_credentials`.
    name: 'http_url_userinfo',
    js: /(https?:\/\/)[^:@/\s]+@/gi,
    re2: '(?i)https?://([^:@/\\s]+)@',
    replacement: `$1${REDACTED}@`,
    re2Replacement: REDACTED,
  },
  {
    // `"<denylisted key>":"…"` in a JSON record — the stored log line is the
    // service's whole record, so a record written by anything other than this
    // logger (or a key the logger's own denylist missed) is masked by KEY here.
    // Before `inline_secret_assignment`, which stops at the first space.
    name: 'json_sensitive_field',
    js: new RegExp(`("${SENSITIVE_JSON_KEY_SOURCE}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'),
    re2: `(?i)"${SENSITIVE_JSON_KEY_SOURCE}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`,
    replacement: `$1"${REDACTED}"`,
    re2Replacement: REDACTED,
  },
  {
    // `?token=…` / `&api_key=…` in a URL. Keeps the parameter name visible.
    name: 'url_secret_param',
    js: /([?&](?:access[_-]?token|api[_-]?key|apikey|auth|password|secret|sig|signature|token)=)[^&\s"'<>]+/gi,
    re2: '(?i)[?&](?:access[_-]?token|api[_-]?key|apikey|auth|password|secret|sig|signature|token)=([^&\\s"\'<>]+)',
    replacement: `$1${REDACTED}`,
    re2Replacement: REDACTED,
  },
  {
    // `secret=…` / `"password": "…"` style assignments in free text.
    // `&` is excluded from the value class so this can't run on after
    // `url_secret_param` and swallow the rest of a query string — the URL rule
    // has already masked those, and this one must not eat `&page=2`.
    name: 'inline_secret_assignment',
    js: /((?:aws_)?(?:secret_access_key|client_secret|api[_-]?key|apikey|password|passwd|secret|token)"?\s*[=:]\s*"?)[^\s"',;}&]+/gi,
    re2: '(?i)(?:aws_)?(?:secret_access_key|client_secret|api[_-]?key|apikey|password|passwd|secret|token)"?\\s*[=:]\\s*"?([^\\s"\',;}&]+)',
    replacement: `$1${REDACTED}`,
    re2Replacement: REDACTED,
  },
];

/**
 * Mask secret-shaped values in a single string.
 *
 * Also scrubs AWS account identifiers via {@link scrubAwsIdentifiersFromString}
 * — a hard repo rule (an AWS account id must never be persisted or surfaced),
 * composed here rather than duplicated so the two rules can't drift.
 *
 * Non-throwing and allocation-light on the common path: strings with no match
 * come back by identity.
 */
export function maskLine(input: string): string {
  if (!input) return input;
  let out = input;
  for (const { js, replacement } of SENSITIVE_VALUE_PATTERNS) {
    // `js` carries the /g flag, so reset lastIndex — a shared RegExp object is
    // stateful across calls and would otherwise skip matches intermittently.
    js.lastIndex = 0;
    out = out.replace(js, replacement);
  }
  return scrubAwsIdentifiersFromString(out);
}

/**
 * Does this string look like it CONTAINS a secret? Used to reject log-search
 * terms, closing the other end of the oracle described at the top of this file:
 * masking the result is pointless if the query itself can confirm a guess.
 */
export function looksSensitive(input: string): boolean {
  if (!input) return false;
  return maskLine(input) !== input;
}
