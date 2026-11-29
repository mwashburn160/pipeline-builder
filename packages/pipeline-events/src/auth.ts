// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Reporting-API authentication. The stored credential is an OPAQUE
 * service-account key (`pb_sa_…`), traded at platform for a short-lived JWT.
 * Nothing is verified here: an opaque key has no claims and no signature, and
 * the exchange re-reads the account, its org and the key's own state every time,
 * which is what makes a revocation take effect within one token lifetime.
 *
 * Contract: cache the token in the warm container, refresh EARLY (before
 * expiry) so a batch never presents a token that dies mid-flight, and fail the
 * batch on an exchange failure rather than shipping events unauthenticated.
 */

import { createPlatformCredential } from '@pipeline-builder/pipeline-core/runtime';
import { fetchWithTimeout, log } from './util.js';

/** Refresh at this fraction of the token's life — never at the last moment. */
const TOKEN_REFRESH_FRACTION = 0.8;
// No floor on the cached lifetime: a floor longer than the token's own life
// would serve a dead token. The cache always expires strictly inside it.
/** Per-request timeout for the exchange call. */
const EXCHANGE_TIMEOUT_MS = 5000;

/**
 * The service-account key: `PLATFORM_ACCESS_KEY` if set, otherwise the
 * `password` field of the Secrets Manager secret named by `PLATFORM_SECRET_NAME`.
 * A stored JWT is refused loudly, naming the fix, instead of failing later as an
 * opaque 401 from the reporting API.
 */
const credential = createPlatformCredential({
  secretName: () => process.env.PLATFORM_SECRET_NAME,
  envKeyVar: 'PLATFORM_ACCESS_KEY',
});

let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;

/**
 * Trade the stored key for a short-lived platform token, cached per warm
 * container until it is 80% through its life. Throws on any failure, which fails
 * the batch so SQS retries it — an unauthenticated ship is never an option.
 */
export async function getAuthToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedTokenExpiresAt) return cachedToken;

  const baseUrl = (process.env.PLATFORM_BASE_URL || '').replace(/\/+$/, '');
  if (!baseUrl) throw new Error('PLATFORM_BASE_URL environment variable is required');
  const key = await credential.getKey();

  // Same deadline as before, through the package's one bounded-fetch helper: a manual
  // controller plus a timer it has to remember to clear is a leak waiting for an early
  // `return`, and two spellings of "time this out" is how one of them ends up missing.
  const res = await fetchWithTimeout(`${baseUrl}/api/auth/token/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ key }),
  }, EXCHANGE_TIMEOUT_MS);

  if (!res.ok) {
    // A rejected key is the one failure an operator has to act on, and platform
    // deliberately answers every refusal the same way — so say what to check
    // rather than echoing an undifferentiated 401.
    if (res.status === 401 || res.status === 403) {
      // Forget the KEY too, not just the token: a rotation (store-token, the
      // token-renew Lambda) revokes the old key at once, and a warm container
      // that kept it would re-present the dead key on every batch until it
      // recycled. The next batch re-reads the secret and picks up the new one.
      credential.invalidate();
      throw new Error(
        `Access-key exchange refused (${res.status}) — the stored key is unknown, revoked, expired, `
        + 'its service account is disabled, or this address is outside the key’s IP allowlist',
      );
    }
    throw new Error(`Access-key exchange failed: ${res.status}`);
  }

  const body = await res.json().catch(() => ({})) as { data?: { accessToken?: string; expiresIn?: number } };
  const accessToken = body.data?.accessToken;
  if (!accessToken) throw new Error('Access-key exchange returned no access token');

  const ttlMs = (typeof body.data?.expiresIn === 'number' && body.data.expiresIn > 0 ? body.data.expiresIn : 300) * 1000;
  cachedToken = accessToken;
  cachedTokenExpiresAt = Date.now() + ttlMs * TOKEN_REFRESH_FRACTION;
  log.info('Exchanged the stored service-account key for a platform token');
  return accessToken;
}

/**
 * Drop everything the container holds about its credential after a 401/403 from
 * the API: the token, and the KEY — the token-renew Lambda rotates the secret
 * underneath us, so a warm container that only re-exchanged would keep
 * presenting the retired key forever. An env-provided key cannot change without
 * a new container, so it is kept.
 */
export function invalidateCredential(): void {
  cachedToken = null;
  cachedTokenExpiresAt = 0;
  credential.invalidate();
}

/** @internal Test-only: forget every cached credential. */
export function _resetAuthForTests(): void {
  cachedToken = null;
  cachedTokenExpiresAt = 0;
  credential.reset();
}
