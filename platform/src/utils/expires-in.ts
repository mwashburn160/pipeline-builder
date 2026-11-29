// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A credential lifetime in whole SECONDS: a positive safe integer, sent as a
 * JSON number or a digit-only string. Anything else — `'3600abc'`, `1.5`,
 * `1e21`, `'-5'` — is `null`, so the caller refuses it rather than minting a
 * lifetime the leading digits happened to spell.
 */
export function parseExpiresInSeconds(value: unknown): number | null {
  const n = typeof value === 'number' ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim())
      : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
