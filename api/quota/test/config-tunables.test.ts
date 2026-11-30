// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The REAL config module: the operational tunables are read from their env
 * vars, defaulted, and clamped; and a `DEFAULT_PLAN_TIER` that names no
 * standard tier refuses to start instead of silently falling back.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

const TUNABLE_VARS = [
  'QUOTA_CACHE_MAX_ENTRIES',
  'QUOTA_AI_CONTROLS_CACHE_TTL_MS',
  'QUOTA_NOTICE_SETTINGS_CACHE_TTL_MS',
  'QUOTA_STORAGE_USAGE_TIMEOUT_MS',
  'QUOTA_METERED_ATTEMPTS',
  'DEFAULT_PLAN_TIER',
  'BILLING_ENABLED',
];

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  jest.resetModules();
  for (const k of TUNABLE_VARS) saved[k] = process.env[k];
  for (const k of TUNABLE_VARS) delete process.env[k];
  process.env.MONGODB_URI = 'mongodb://localhost:27017/test';
});

afterEach(() => {
  for (const k of TUNABLE_VARS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('quota tunables', () => {
  it('ship the documented defaults', async () => {
    const { tunables } = await import('../src/config/tunables.js');
    expect(tunables).toEqual({
      cacheMaxEntries: 10_000,
      aiControlsCacheTtlMs: 30_000,
      noticeSettingsCacheTtlMs: 60_000,
      storageUsageTimeoutMs: 3000,
      meteredAttempts: 4,
    });
  });

  it('read each env var, and expose them on config.tunables', async () => {
    process.env.QUOTA_CACHE_MAX_ENTRIES = '500';
    process.env.QUOTA_AI_CONTROLS_CACHE_TTL_MS = '0';
    process.env.QUOTA_NOTICE_SETTINGS_CACHE_TTL_MS = '5000';
    process.env.QUOTA_STORAGE_USAGE_TIMEOUT_MS = '1500';
    process.env.QUOTA_METERED_ATTEMPTS = '6';
    const { config } = await import('../src/config.js');
    expect(config.tunables).toEqual({
      cacheMaxEntries: 500,
      aiControlsCacheTtlMs: 0,
      noticeSettingsCacheTtlMs: 5000,
      storageUsageTimeoutMs: 1500,
      meteredAttempts: 6,
    });
  });

  it('reject garbage to the default and clamp out-of-range values', async () => {
    process.env.QUOTA_CACHE_MAX_ENTRIES = '3';
    process.env.QUOTA_AI_CONTROLS_CACHE_TTL_MS = 'soon';
    process.env.QUOTA_STORAGE_USAGE_TIMEOUT_MS = '0';
    process.env.QUOTA_METERED_ATTEMPTS = '999';
    const { tunables } = await import('../src/config/tunables.js');
    expect(tunables.cacheMaxEntries).toBe(100);
    expect(tunables.aiControlsCacheTtlMs).toBe(30_000);
    expect(tunables.storageUsageTimeoutMs).toBe(1);
    expect(tunables.meteredAttempts).toBe(20);
  });
});

describe('DEFAULT_PLAN_TIER', () => {
  it('accepts a standard tier, and an unset value', async () => {
    process.env.DEFAULT_PLAN_TIER = 'pro';
    await expect(import('../src/config.js')).resolves.toBeDefined();
    jest.resetModules();
    delete process.env.DEFAULT_PLAN_TIER;
    await expect(import('../src/config.js')).resolves.toBeDefined();
  });

  it('refuses to start on a typo, and on `unlimited` (not assignable as a default)', async () => {
    for (const bad of ['enterprize', 'unlimited']) {
      jest.resetModules();
      process.env.DEFAULT_PLAN_TIER = bad;
      await expect(import('../src/config.js')).rejects.toThrow(/DEFAULT_PLAN_TIER/);
    }
  });

  it('is not checked with billing off, where it is ignored', async () => {
    process.env.BILLING_ENABLED = 'false';
    process.env.DEFAULT_PLAN_TIER = 'unlimited';
    await expect(import('../src/config.js')).resolves.toBeDefined();
  });
});
