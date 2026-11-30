// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `apiCoreConfig`'s knobs moved out of module constants: each is read from its
 * env var, defaulted when unset, and a malformed / out-of-range value is
 * recorded for `assertEnvValid`. Every leaf is read once, on first access, so
 * each case loads a fresh module graph.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const KNOBS: Array<[string, (c: any) => number, number, string, number]> = [
  ['EVENT_BUS_STREAM_MAXLEN', (c) => c.eventBus.streamMaxLen, 100_000, '5000', 5000],
  ['EVENT_BUS_BATCH_SIZE', (c) => c.eventBus.batchSize, 16, '32', 32],
  ['EVENT_BUS_BLOCK_MS', (c) => c.eventBus.blockMs, 5000, '1000', 1000],
  ['EVENT_BUS_MIN_IDLE_MS', (c) => c.eventBus.minIdleMs, 60_000, '30000', 30_000],
  ['EVENT_BUS_MAX_DELIVERIES', (c) => c.eventBus.maxDeliveries, 10, '3', 3],
  ['EVENT_BUS_LAG_CHECK_INTERVAL_MS', (c) => c.eventBus.lagCheckIntervalMs, 60_000, '15000', 15_000],
  ['AUDIT_SPOOL_MAX_DEPTH', (c) => c.auditSpool.maxDepth, 10_000, '50000', 50_000],
  ['AUDIT_SPOOL_STALE_OWNER_MS', (c) => c.auditSpool.staleOwnerMs, 600_000, '120000', 120_000],
  ['AUDIT_SPOOL_DRAIN_INTERVAL_MS', (c) => c.auditSpool.drainIntervalMs, 30_000, '5000', 5000],
  ['LEADER_LOCK_DEFAULT_TTL_MS', (c) => c.leaderLock.defaultTtlMs, 120_000, '300000', 300_000],
  ['LEADER_LOCK_READY_TIMEOUT_MS', (c) => c.leaderLock.readyTimeoutMs, 10_000, '2000', 2000],
  ['REDIS_REQUEST_READY_TIMEOUT_MS', (c) => c.redis.requestReadyTimeoutMs, 2000, '500', 500],
  ['API_KEY_EXCHANGE_CACHE_MAX', (c) => c.apiKeyExchange.cacheMax, 1000, '200', 200],
  ['API_KEY_EXCHANGE_NEGATIVE_TTL_MS', (c) => c.apiKeyExchange.negativeTtlMs, 30_000, '0', 0],
  ['QUOTA_INCREMENT_FLUSH_CONCURRENCY', (c) => c.quota.incrementFlushConcurrency, 8, '2', 2],
  ['HTTP_CLIENT_MAX_RATE_LIMIT_RETRIES', (c) => c.httpClient.maxRateLimitRetries, 4, '1', 1],
  ['HTTP_CLIENT_MAX_RETRY_AFTER_MS', (c) => c.httpClient.maxRetryAfterMs, 60_000, '10000', 10_000],
];

async function fresh() {
  jest.resetModules();
  const { apiCoreConfig } = await import('../src/config.js');
  const { envProblems } = await import('../src/utils/env.js');
  return { cfg: apiCoreConfig, problems: envProblems };
}

afterEach(() => {
  for (const [name] of KNOBS) delete process.env[name];
});

describe('apiCoreConfig', () => {
  it.each(KNOBS)('%s defaults when unset', async (_name, get, def) => {
    const { cfg } = await fresh();
    expect(get(cfg)).toBe(def);
  });

  it.each(KNOBS)('%s is read from the environment', async (name, get, _def, raw, want) => {
    process.env[name] = raw;
    const { cfg } = await fresh();
    expect(get(cfg)).toBe(want);
  });

  it.each(KNOBS)('%s rejects garbage (recorded for the start-up check)', async (name, get, def) => {
    process.env[name] = 'garbage';
    const { cfg, problems } = await fresh();
    expect(get(cfg)).toBe(def);
    expect(problems().get(name)).toMatch(/not an integer/);
  });

  it('records a leader-lock TTL below its 1 s floor', async () => {
    process.env.LEADER_LOCK_DEFAULT_TTL_MS = '10';
    const { cfg, problems } = await fresh();
    expect(cfg.leaderLock.defaultTtlMs).toBe(1000);
    expect(problems().get('LEADER_LOCK_DEFAULT_TTL_MS')).toMatch(/outside the allowed range/);
  });
});
