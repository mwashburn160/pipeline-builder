// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `apiServerConfig`: each knob is read from its env var, defaulted when unset,
 * and a malformed / out-of-range value is recorded for `assertEnvValid` (the
 * start-up refusal) instead of silently shipping.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const KEYS = ['READINESS_RETRY_BASE_MS', 'READINESS_RETRY_MAX_MS', 'SHUTDOWN_TIMEOUT_MS', 'REQUEST_TIMEOUT_MS', 'SSE_SUBSCRIBE_RETRY_MIN_MS', 'SSE_SUBSCRIBE_RETRY_MAX_MS',
  'SSE_STREAM_OWNER_TTL_MS', 'HEALTH_POSTGRES_TIMEOUT_MS', 'HEALTH_REDIS_TIMEOUT_MS', 'HTTP_METRICS_ORG_SAMPLE_RATE', 'METRICS_SCRAPE_TOKEN', 'SERVICE_NAME'];

/** A fresh config (and the api-core instance it read through, for its recorded problems). */
async function loadFresh() {
  jest.resetModules();
  const cfg = (await import('../src/config.js')).apiServerConfig;
  const { envProblems } = await import('@pipeline-builder/api-core');
  return { cfg, problems: envProblems() };
}
const load = async () => (await loadFresh()).cfg;

afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

describe('apiServerConfig', () => {
  it('defaults when unset', async () => {
    const cfg = await load();
    expect(cfg.readiness.retryBaseMs).toBe(1000);
    expect(cfg.readiness.retryMaxMs).toBe(10_000);
    expect(cfg.server.shutdownTimeoutMs).toBe(15_000);
    expect(cfg.server.requestTimeoutMs).toBe(25_000);
    expect(cfg.sse.subscribeRetryMinMs).toBe(500);
    expect(cfg.sse.subscribeRetryMaxMs).toBe(30_000);
    expect(cfg.sse.streamOwnerTtlMs).toBe(24 * 3_600_000);
    expect(cfg.health.postgresTimeoutMs).toBe(3000);
    expect(cfg.health.redisTimeoutMs).toBe(2000);
    expect(cfg.metrics.orgSampleRate).toBe(0);
    expect(cfg.metrics.scrapeToken).toBe('');
    expect(cfg.server.serviceName).toBe('api');
  });

  it('reads each env var', async () => {
    process.env.READINESS_RETRY_BASE_MS = '250';
    process.env.READINESS_RETRY_MAX_MS = '4000';
    process.env.SHUTDOWN_TIMEOUT_MS = '30000';
    process.env.REQUEST_TIMEOUT_MS = '60000';
    process.env.SSE_SUBSCRIBE_RETRY_MIN_MS = '100';
    process.env.SSE_SUBSCRIBE_RETRY_MAX_MS = '5000';
    process.env.SSE_STREAM_OWNER_TTL_MS = '7200000';
    process.env.HEALTH_POSTGRES_TIMEOUT_MS = '1500';
    process.env.HEALTH_REDIS_TIMEOUT_MS = '750';
    process.env.HTTP_METRICS_ORG_SAMPLE_RATE = '0.25';
    process.env.METRICS_SCRAPE_TOKEN = 'scrape-secret';
    process.env.SERVICE_NAME = 'billing';
    const cfg = await load();
    expect(cfg.readiness.retryBaseMs).toBe(250);
    expect(cfg.readiness.retryMaxMs).toBe(4000);
    expect(cfg.server.shutdownTimeoutMs).toBe(30_000);
    expect(cfg.server.requestTimeoutMs).toBe(60_000);
    expect(cfg.sse.subscribeRetryMinMs).toBe(100);
    expect(cfg.sse.subscribeRetryMaxMs).toBe(5000);
    expect(cfg.sse.streamOwnerTtlMs).toBe(7_200_000);
    expect(cfg.health.postgresTimeoutMs).toBe(1500);
    expect(cfg.health.redisTimeoutMs).toBe(750);
    expect(cfg.metrics.orgSampleRate).toBe(0.25);
    expect(cfg.metrics.scrapeToken).toBe('scrape-secret');
    expect(cfg.server.serviceName).toBe('billing');
  });

  it('records a malformed or out-of-range value for the start-up check', async () => {
    process.env.SHUTDOWN_TIMEOUT_MS = '15s';
    process.env.REQUEST_TIMEOUT_MS = '0';
    process.env.HTTP_METRICS_ORG_SAMPLE_RATE = '0.5abc';
    const { cfg, problems } = await loadFresh();
    expect(cfg.metrics.orgSampleRate).toBe(0);
    expect(problems.get('HTTP_METRICS_ORG_SAMPLE_RATE')).toMatch(/not a number/);
    expect(cfg.server.shutdownTimeoutMs).toBe(15_000);
    expect(cfg.server.requestTimeoutMs).toBe(1);
    expect(problems.get('SHUTDOWN_TIMEOUT_MS')).toMatch(/not an integer/);
    expect(problems.get('REQUEST_TIMEOUT_MS')).toMatch(/outside the allowed range/);
  });
});
