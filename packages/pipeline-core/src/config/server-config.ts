// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger, envBool, envInt, envStr, serviceEndpoint, type InternalService } from '@pipeline-builder/api-core';
import { CoreConstants } from './app-config.js';
import type { ServerConfig, RateLimitConfig } from './config-types.js';

const log = createLogger('server-config');

/** `{ <key>Host, <key>Port }` for one sibling service, from the shared registry. */
function endpoint<K extends string>(service: InternalService, key: K): Record<`${K}Host`, string> & Record<`${K}Port`, number> {
  const { host, port } = serviceEndpoint(service);
  return { [`${key}Host`]: host, [`${key}Port`]: port } as Record<`${K}Host`, string> & Record<`${K}Port`, number>;
}

/**
 * Load server configuration from environment variables.
 *
 * Environment variables:
 * - `PORT` — HTTP listen port (default: `3000`)
 * - `CORS_ORIGIN` — Comma-separated allowed origins (default: `PLATFORM_BASE_URL`)
 * - `CORS_CREDENTIALS` — Allow credentials; set to `'false'` to disable (default: `true`)
 * - `TRUST_PROXY` — Express trust proxy hops (default: `1`)
 * - `PLATFORM_BASE_URL` — Frontend URL used as CORS fallback (default: `'https://localhost:8443'`)
 *
 * @returns Server configuration with port, CORS, trust proxy, and platform URL
 */
export function loadServerConfig(): ServerConfig {
  const platformUrl = envStr('PLATFORM_BASE_URL', CoreConstants.DEFAULT_PLATFORM_URL).trim();
  return {
    port: envInt('PORT', 3_000),
    cors: {
      credentials: envBool('CORS_CREDENTIALS', true),
      origin: parseCorsOrigins(envStr('CORS_ORIGIN', ''), platformUrl),
    },
    trustProxy: envInt('TRUST_PROXY', 1),
    platformUrl,

    httpClient: {
      timeout: envInt('HTTP_CLIENT_TIMEOUT_MS', 5_000),
      maxRetries: envInt('HTTP_CLIENT_MAX_RETRIES', 2),
      retryDelayMs: envInt('HTTP_CLIENT_RETRY_DELAY_MS', 200),
    },

    sse: {
      maxClientsPerRequest: envInt('SSE_MAX_CLIENTS_PER_REQUEST', 10),
      clientTimeoutMs: envInt('SSE_CLIENT_TIMEOUT_MS', 1_800_000),
      cleanupIntervalMs: envInt('SSE_CLEANUP_INTERVAL_MS', 300_000),
    },

    services: {
      ...endpoint('plugin', 'plugin'),
      ...endpoint('pipeline', 'pipeline'),
      ...endpoint('message', 'message'),
      ...endpoint('platform', 'platform'),
      ...endpoint('compliance', 'compliance'),
      ...endpoint('billing', 'billing'),
      ...endpoint('image-registry', 'imageRegistry'),
      ...endpoint('quota', 'quota'),
      ...endpoint('reporting', 'reporting'),
      ...endpoint('ask-agent', 'askAgent'),
      billingTimeoutMs: envInt('BILLING_SERVICE_TIMEOUT_MS', 5000, { min: 1 }),
    },
  };
}

/**
 * The allowed CORS origins: `CORS_ORIGIN`'s comma-separated entries, else the
 * platform URL. An origin is compared VERBATIM with the browser's `Origin`
 * header, which never carries a path or a trailing slash — so each entry is
 * trimmed, a trailing `/` is dropped (`PLATFORM_BASE_URL=https://app.example.com/`
 * used to allow an origin no browser sends, failing every credentialed request),
 * and empty entries from a stray comma are skipped rather than allowed as `''`.
 */
function parseCorsOrigins(raw: string, platformUrl: string): string[] {
  const entries = (raw.trim() === '' ? [platformUrl] : raw.split(','))
    .map((o) => o.trim())
    .map((o) => (o === '*' ? o : o.replace(/\/+$/, '')))
    .filter(Boolean);
  if (entries.length === 0) {
    throw new Error(`CORS_ORIGIN must list at least one origin (got "${raw}")`);
  }
  return entries;
}

/**
 * Load rate limiting configuration from environment variables.
 *
 * Environment variables:
 * - `LIMITER_MAX` — Max requests per window (default: `100`)
 * - `LIMITER_WINDOW_MS` — Rate limit window in ms (default: `900000` = 15 minutes)
 *
 * @returns Rate limit configuration
 */
export function loadRateLimitConfig(): RateLimitConfig {
  return {
    max: envInt('LIMITER_MAX', 100),
    windowMs: envInt('LIMITER_WINDOW_MS', 900_000),
  };
}

/**
 * Validate server configuration and log warnings for insecure settings.
 *
 * @param config - Server configuration to validate
 */
export function validateServerConfig(config: ServerConfig): void {
  const warnings: string[] = [];

  // Check CORS configuration
  const origin = config.cors.origin;
  const isWildcard = origin === '*' || (Array.isArray(origin) && origin.includes('*'));
  if (isWildcard) {
    warnings.push('CORS origin set to wildcard (*) - consider restricting to specific domains');
  }
  if (isWildcard && config.cors.credentials) {
    // Browsers reject this combination, but it indicates a misconfiguration
    throw new Error(
      'SECURITY ERROR: CORS_ORIGIN=* with CORS_CREDENTIALS=true is an invalid and insecure configuration. ' +
      'Set CORS_ORIGIN to specific domains or disable CORS_CREDENTIALS.',
    );
  }

  // Check platform URL uses HTTPS
  if (config.platformUrl.startsWith('http://') &&
    !config.platformUrl.includes('localhost')) {
    warnings.push('Platform URL uses HTTP instead of HTTPS - insecure for production');
  }

  // Display warnings
  if (warnings.length > 0) {
    log.warn('Server configuration warnings:');
    warnings.forEach(warning => log.warn(`  - ${warning}`));
  }
}

