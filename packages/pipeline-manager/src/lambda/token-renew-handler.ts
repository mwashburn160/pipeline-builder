// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scheduled KEY ROTATOR for the service-account credential in Secrets Manager.
 * Deployed + scheduled (once a day) by `pipeline-manager infra store-token
 * --schedule`.
 *
 * The stored credential is an opaque `pb_sa_…` key, and platform rotates it
 * through two small pre-auth endpoints where the KEY ITSELF is the authorization
 * (an unattended machine has no password and cannot step up). So this handler is
 * three HTTP calls and a secret write, with no npm install, no CLI, no `/tmp`.
 *
 * THE ORDER IS THE WHOLE DESIGN. At no point may the secret name a credential
 * that does not work:
 *
 *   1. ROTATE — mint a sibling key on the same account. The current key stays
 *      LIVE. Fail here and the secret is untouched: the old key still works.
 *   2. STORE  — write the new key to the secret. Fail here and the secret still
 *      holds the old key, which is still live; the new key is an orphan that
 *      expires on its own (and the next run's rotate prunes it at the cap).
 *   3. REVOKE — retire the old key, authenticated with the NEW one. Fail here
 *      and BOTH keys work; the credential is healthy and the stale key expires
 *      on its own. Logged at ERROR so it is visible, but it does not fail the
 *      invocation: a retry would rotate again and churn keys for no gain.
 *
 * Revoke-then-create would invert every one of those: a failure after the revoke
 * leaves the deployment with no working credential at all.
 *
 * Env: PLATFORM_SECRET_NAMES (comma-separated: every credential secret the
 *      account connector renews, each rotated on its own), KEY_TTL_DAYS (each rotated key's lifetime; default 30),
 *      PLATFORM_TLS_VERIFY ("false" to disable TLS verification — refused in
 *      production).
 */
import { SecretsManagerClient, PutSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { envIntStrict } from '@pipeline-builder/api-core/env';
import { assertAccessKey, correlationHeaders, platformTlsVerify, readCredentialSecret } from '@pipeline-builder/pipeline-core/runtime';

/** Per-request timeout for the platform calls. */
const HTTP_TIMEOUT_MS = 10_000;


/** The rotator's settings, from the environment the rotation stack sets. */
export interface RenewConfig {
  /** Every credential secret to rotate (each on its own: one failing never stops the others). */
  secretNames: string[];
  /** Each rotated key's LIFETIME in days, not the rotation cadence (the schedule is). */
  keyTtlDays: number;
  region: string;
}

/** Bounds on KEY_TTL_DAYS: the platform issues keys for 1–365 days. */
const KEY_TTL_DAYS_RANGE = { min: 1, max: 365, default: 30 } as const;

/**
 * Read and validate the environment once per invocation, before any call:
 * `PLATFORM_SECRET_NAMES` (required, comma-separated), `KEY_TTL_DAYS` (whole days, 1–365,
 * default 30), `AWS_REGION` (set by the Lambda runtime).
 */
export function renewConfigFromEnv(): RenewConfig {
  const secretNames = (process.env.PLATFORM_SECRET_NAMES ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  if (secretNames.length === 0) throw new Error('PLATFORM_SECRET_NAMES environment variable is required');
  // api-core's strict reader (the fleet's one integer parser): a Lambda has no
  // start-up check to defer to, so a malformed or out-of-range value throws here.
  const keyTtlDays = envIntStrict('KEY_TTL_DAYS', KEY_TTL_DAYS_RANGE.default, { min: KEY_TTL_DAYS_RANGE.min, max: KEY_TTL_DAYS_RANGE.max });
  return { secretNames, keyTtlDays, region: process.env.AWS_REGION || 'us-east-1' };
}

function log(level: 'INFO' | 'WARN' | 'ERROR', msg: string, data?: Record<string, unknown>): void {
  const line = JSON.stringify({ level, msg, ...data });
  // eslint-disable-next-line no-console
  if (level === 'ERROR') console.error(line); else console.log(line);
}

/** The stored secret, as `store-token` writes it. */
interface StoredCredential {
  username?: string;
  /** The canonical credential field — an opaque `pb_sa_…` key after the cutover. */
  password?: string;
  /** The platform this credential belongs to — `store-token` always writes it. */
  platformUrl: string;
  organizationId?: string;
  serviceAccountId?: string;
  serviceAccountName?: string;
  /** Record id of the key in `password`; what step 3 retires. */
  keyId?: string;
  scope?: string | null;
  expiresIn?: number;
  expiresAt?: string;
  createdAt?: string;
  [key: string]: unknown;
}

/**
 * POST JSON to the platform, returning the parsed body plus the status.
 * `requestId` is this invocation's awsRequestId, sent as `X-Request-Id` so the
 * platform's key-rotation audit rows join back to this invocation's log.
 */
async function post(
  baseUrl: string,
  route: string,
  body: Record<string, unknown>,
  requestId?: string,
): Promise<{ status: number; body: { data?: Record<string, unknown>; message?: string } }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', ...correlationHeaders({ requestId }) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const parsed = await res.json().catch(() => ({})) as { data?: Record<string, unknown>; message?: string };
    return { status: res.status, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * SECURITY: these calls carry a live credential. Refuse to disable TLS
 * verification in production so a MITM can't harvest it. Production is this
 * Lambda's normal mode (the rotation stack sets NODE_ENV=production), so
 * `PLATFORM_TLS_VERIFY=false` (pipeline-core's platform-tls knob) is honored
 * ONLY outside production — the same `NODE_ENV==='production'` policy as
 * utils/tls.ts#assertSslDisableAllowed.
 */
function applyTlsPolicy(): void {
  if (platformTlsVerify()) return;
  if (process.env.NODE_ENV === 'production') {
    log('WARN', 'Refusing PLATFORM_TLS_VERIFY=false / NODE_TLS_REJECT_UNAUTHORIZED=0 in production (NODE_ENV=production) — TLS verification stays enabled');
    // platformTlsVerify() also reads an inherited NODE_TLS_REJECT_UNAUTHORIZED=0;
    // drop it so the refusal is real, not just logged.
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    return;
  }
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

export const handler = async (_event?: unknown, context?: { awsRequestId?: string }): Promise<void> => {
  const requestId = context?.awsRequestId;
  const { secretNames, keyTtlDays: days, region } = renewConfigFromEnv();

  applyTlsPolicy();

  const sm = new SecretsManagerClient({ region });
  const failed: string[] = [];
  for (const secretName of secretNames) {
    try {
      await rotateOne(sm, secretName, days, requestId);
    } catch (err) {
      failed.push(`${secretName} (${err instanceof Error ? err.message : String(err)})`);
      log('ERROR', 'Rotation failed — this secret keeps its current key', { secretName, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (failed.length > 0) throw new Error(`Rotation failed for ${failed.length} of ${secretNames.length} credential(s): ${failed.join('; ')}`);
};

/** Rotate one credential secret: rotate, store, then revoke the predecessor. */
async function rotateOne(sm: SecretsManagerClient, secretName: string, days: number, requestId: string | undefined): Promise<void> {
  const stored = await readCredentialSecret<StoredCredential>(secretName, sm);

  const oldKey = stored.password;
  if (!oldKey) throw new Error(`Secret "${secretName}" missing password (service-account key)`);
  assertAccessKey(oldKey, `secret "${secretName}"`);
  // The platform this credential belongs to is recorded IN the secret by
  // `store-token` — the single source of truth.
  if (!stored.platformUrl) throw new Error(`Secret "${secretName}" missing platformUrl`);
  const platformUrl = stored.platformUrl.replace(/\/+$/, '');

  // ── 1. ROTATE — mint the replacement. The old key stays live. ──────────────
  const rotate = await post(platformUrl, '/api/auth/key/rotate', {
    key: oldKey,
    name: `${stored.serviceAccountName || 'rotated'}-${new Date().toISOString().slice(0, 10)}`,
    expiresIn: days * 24 * 60 * 60,
  }, requestId);
  if (rotate.status < 200 || rotate.status >= 300) {
    throw new Error(
      `Key rotation refused (${rotate.status}): ${rotate.body.message || 'unknown reason'}. `
      + 'The stored key is unchanged and still live.',
    );
  }
  const newKey = rotate.body.data?.key as string | undefined;
  const newKeyId = rotate.body.data?.keyId as string | undefined;
  if (!newKey || !newKeyId) throw new Error('Key rotation returned no replacement key — the stored key is unchanged');
  const pruned = (rotate.body.data?.prunedKeyIds as string[] | undefined) ?? [];
  if (pruned.length > 0) {
    log('WARN', 'Platform retired stale sibling keys to stay under the active-key cap', { secretName, prunedKeyIds: pruned });
  }
  log('INFO', 'Minted the replacement key', { secretName, keyId: newKeyId });

  // ── 2. STORE — the secret now names a live credential. ─────────────────────
  const next: StoredCredential = {
    ...stored,
    password: newKey,
    keyId: newKeyId,
    platformUrl,
    expiresIn: days * 24 * 60 * 60,
    ...(rotate.body.data?.expiresAt ? { expiresAt: rotate.body.data.expiresAt as string } : {}),
    createdAt: new Date().toISOString(),
  };
  await sm.send(new PutSecretValueCommand({ SecretId: secretName, SecretString: JSON.stringify(next) }));
  log('INFO', 'Stored the rotated key', { secretName, keyId: newKeyId });

  // ── 3. REVOKE — retire the predecessor, using the key that replaced it. ────
  // Best-effort by design: the credential is already healthy, and failing the
  // invocation here would only make the next retry rotate again.
  const oldKeyId = stored.keyId;
  if (!oldKeyId) {
    log('WARN', 'Secret recorded no previous keyId — nothing to revoke (it expires on its own)', { secretName });
    return;
  }
  const revoke = await post(platformUrl, '/api/auth/key/revoke', { key: newKey, keyId: oldKeyId }, requestId)
    .catch((err: unknown) => ({ status: 0, body: { message: err instanceof Error ? err.message : String(err) } }));
  if (revoke.status < 200 || revoke.status >= 300) {
    log('ERROR', 'Rotated and stored the new key, but could NOT revoke its predecessor — it stays valid until it expires', {
      secretName, staleKeyId: oldKeyId, status: revoke.status, reason: revoke.body.message,
    });
    return;
  }
  log('INFO', 'Rotation complete', { secretName, keyId: newKeyId, revokedKeyId: oldKeyId });
};
