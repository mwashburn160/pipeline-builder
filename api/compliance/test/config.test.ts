// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The compliance config reads every tunable from its env var, falls back to the
 * code default when unset or garbage, and clamps out-of-range values — through
 * api-core's REAL `envInt` (no api-core mock), so the parse is the production one.
 */

import { describe, it, expect, jest, afterEach } from '@jest/globals';

const VARS = {
  SCAN_SCHEDULER_INTERVAL_MS: 'scanScheduler.intervalMs',
  SCAN_LOCK_TTL_MS: 'scanScheduler.lockTtlMs',
  COMPLIANCE_SCAN_SWEEP_BATCH_SIZE: 'scanScheduler.batchSize',
  DIGEST_SCHEDULER_INTERVAL_MS: 'digest.intervalMs',
  DIGEST_LOCK_TTL_MS: 'digest.lockTtlMs',
  COMPLIANCE_DIGEST_PAGE_SIZE: 'digest.pageSize',
  COMPLIANCE_DIGEST_MAX_PAGES_PER_FLUSH: 'digest.maxPagesPerFlush',
  COMPLIANCE_PREVIEW_ENTITY_CAP: 'preview.entityCap',
  COMPLIANCE_PREVIEW_CONCURRENCY: 'preview.concurrency',
  COMPLIANCE_AUDIT_PRUNE_INTERVAL_MS: 'auditPrune.intervalMs',
  COMPLIANCE_AUDIT_PRUNE_STARTUP_DELAY_MS: 'auditPrune.startupDelayMs',
  COMPLIANCE_EXEMPTION_EXPIRY_INTERVAL_MS: 'exemptionExpiry.intervalMs',
  COMPLIANCE_EXEMPTION_EXPIRY_STARTUP_DELAY_MS: 'exemptionExpiry.startupDelayMs',
} as const;

const DEFAULTS: Record<keyof typeof VARS, number> = {
  SCAN_SCHEDULER_INTERVAL_MS: 60_000,
  SCAN_LOCK_TTL_MS: 120_000,
  COMPLIANCE_SCAN_SWEEP_BATCH_SIZE: 10,
  DIGEST_SCHEDULER_INTERVAL_MS: 3_600_000,
  DIGEST_LOCK_TTL_MS: 120_000,
  COMPLIANCE_DIGEST_PAGE_SIZE: 500,
  COMPLIANCE_DIGEST_MAX_PAGES_PER_FLUSH: 20,
  COMPLIANCE_PREVIEW_ENTITY_CAP: 1000,
  COMPLIANCE_PREVIEW_CONCURRENCY: 20,
  COMPLIANCE_AUDIT_PRUNE_INTERVAL_MS: 86_400_000,
  COMPLIANCE_AUDIT_PRUNE_STARTUP_DELAY_MS: 60_000,
  COMPLIANCE_EXEMPTION_EXPIRY_INTERVAL_MS: 86_400_000,
  COMPLIANCE_EXEMPTION_EXPIRY_STARTUP_DELAY_MS: 90_000,
};

type Config = typeof import('../src/config.js')['config'];

function read(config: Config, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], config);
}

async function loadWith(env: Record<string, string>): Promise<Config> {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    let loaded: Config | undefined;
    await jest.isolateModulesAsync(async () => {
      loaded = (await import('../src/config.js')).config;
    });
    return loaded!;
  } finally {
    process.env = saved;
  }
}

describe('compliance config', () => {
  afterEach(() => { jest.resetModules(); });

  it('defaults every tunable when its env var is unset', async () => {
    const config = await loadWith({});
    for (const [name, path] of Object.entries(VARS)) {
      expect([name, read(config, path)]).toEqual([name, DEFAULTS[name as keyof typeof VARS]]);
    }
  });

  it('reads every tunable from its env var', async () => {
    const env = Object.fromEntries(Object.keys(VARS).map((name) => [name, '123456']));
    const config = await loadWith(env);
    expect(config.scanScheduler.intervalMs).toBe(123_456);
    expect(config.scanScheduler.lockTtlMs).toBe(123_456);
    expect(config.digest.intervalMs).toBe(123_456);
    expect(config.digest.lockTtlMs).toBe(123_456);
    expect(config.digest.maxPagesPerFlush).toBe(123_456);
    expect(config.auditPrune.intervalMs).toBe(123_456);
    expect(config.auditPrune.startupDelayMs).toBe(123_456);
    expect(config.exemptionExpiry.intervalMs).toBe(123_456);
    expect(config.exemptionExpiry.startupDelayMs).toBe(123_456);
    // Capped ones land on their ceiling.
    expect(config.scanScheduler.batchSize).toBe(1000);
    expect(config.digest.pageSize).toBe(10_000);
    expect(config.preview.entityCap).toBe(100_000);
    expect(config.preview.concurrency).toBe(200);
  });

  it('falls back to the default on a non-integer value', async () => {
    const env = Object.fromEntries(Object.keys(VARS).map((name) => [name, '12abc']));
    const config = await loadWith(env);
    for (const [name, path] of Object.entries(VARS)) {
      expect([name, read(config, path)]).toEqual([name, DEFAULTS[name as keyof typeof VARS]]);
    }
  });

  it('clamps values below the floor', async () => {
    const env = Object.fromEntries(Object.keys(VARS).map((name) => [name, '0']));
    const config = await loadWith(env);
    expect(config.scanScheduler.intervalMs).toBe(1000);
    expect(config.digest.lockTtlMs).toBe(1000);
    expect(config.scanScheduler.batchSize).toBe(1);
    expect(config.digest.pageSize).toBe(1);
    expect(config.preview.entityCap).toBe(1);
    expect(config.auditPrune.intervalMs).toBe(60_000);
    expect(config.exemptionExpiry.intervalMs).toBe(60_000);
    // A zero startup delay is allowed (run at once).
    expect(config.auditPrune.startupDelayMs).toBe(0);
    expect(config.exemptionExpiry.startupDelayMs).toBe(0);
  });
});
