// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin service's operational knobs that live in `config`: each one is
 * read from its environment variable, falls back to its default when unset,
 * and records a start-up problem (falling back / clamping) for a malformed or
 * out-of-range value — `assertEnvValid` then refuses to boot.
 */

import { describe, it, expect, afterEach } from '@jest/globals';

const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
const { config } = await import('../src/config.js');

type Knob = { env: string; read: () => number; def: number; set: string; want: number; low: string; min: number };

const KNOBS: Knob[] = [
  { env: 'PLUGIN_RESCAN_PAGE_SIZE', read: () => config.rescan.pageSize, def: 100, set: '250', want: 250, low: '0', min: 1 },
  { env: 'PLUGIN_GRYPE_DB_STATUS_TIMEOUT_MS', read: () => config.vulnScan.dbStatusTimeoutMs, def: 30_000, set: '45000', want: 45_000, low: '10', min: 1_000 },
  { env: 'PLUGIN_CRANE_TIMEOUT_MS', read: () => config.build.craneTimeoutMs, def: 30_000, set: '90000', want: 90_000, low: '1', min: 1_000 },
  { env: 'PLUGIN_STORAGE_RECLAIM_TIMEOUT_MS', read: () => config.storage.reclaimTimeoutMs, def: 60_000, set: '120000', want: 120_000, low: '5', min: 1_000 },
  { env: 'ECOSYSTEM_NOTIFY_INTERVAL_MS', read: () => config.ecosystem.notifyIntervalMs, def: 60_000, set: '5000', want: 5_000, low: '1', min: 1_000 },
  { env: 'ECOSYSTEM_NOTIFY_BATCH', read: () => config.ecosystem.notifyBatch, def: 200, set: '500', want: 500, low: '0', min: 1 },
  { env: 'ECOSYSTEM_NOTIFY_MAX_ATTEMPTS', read: () => config.ecosystem.notifyMaxAttempts, def: 8, set: '12', want: 12, low: '0', min: 1 },
  { env: 'ECOSYSTEM_STATS_INTERVAL_MS', read: () => config.ecosystem.statsIntervalMs, def: 900_000, set: '300000', want: 300_000, low: '1000', min: 60_000 },
  { env: 'ECOSYSTEM_MAINTENANCE_INTERVAL_MS', read: () => config.ecosystem.maintenanceIntervalMs, def: 900_000, set: '120000', want: 120_000, low: '1000', min: 60_000 },
  { env: 'ECOSYSTEM_EXECUTION_INTERVAL_MS', read: () => config.ecosystem.executionIntervalMs, def: 30_000, set: '60000', want: 60_000, low: '100', min: 5_000 },
  { env: 'ECOSYSTEM_METRICS_INTERVAL_MS', read: () => config.ecosystem.metricsIntervalMs, def: 60_000, set: '30000', want: 30_000, low: '100', min: 5_000 },
  { env: 'PLUGIN_SECURITY_WEBHOOK_TIMEOUT_MS', read: () => config.ecosystem.securityWebhookTimeoutMs, def: 10_000, set: '20000', want: 20_000, low: '1', min: 1_000 },
];

afterEach(() => {
  for (const k of KNOBS) delete process.env[k.env];
  resetEnvProblems();
});

describe.each(KNOBS)('$env', (k) => {
  it('defaults when unset', () => {
    expect(k.read()).toBe(k.def);
    expect(envProblems().has(k.env)).toBe(false);
  });

  it('reads the variable', () => {
    process.env[k.env] = k.set;
    expect(k.read()).toBe(k.want);
  });

  it('a malformed value falls back to the default and is reported', () => {
    process.env[k.env] = '12abc';
    expect(k.read()).toBe(k.def);
    expect(envProblems().get(k.env)).toMatch(/is not an integer/);
  });

  it('a value below the floor is clamped and reported', () => {
    process.env[k.env] = k.low;
    expect(k.read()).toBe(k.min);
    expect(envProblems().get(k.env)).toMatch(/outside the allowed range/);
  });
});

describe('PLUGIN_RISK_ACCEPTANCE_MAX_DAYS', () => {
  afterEach(() => { delete process.env.PLUGIN_RISK_ACCEPTANCE_MAX_DAYS; resetEnvProblems(); });

  it('defaults to 90 and reads an in-range value', () => {
    expect(config.vulnScan.riskAcceptanceMaxDays).toBe(90);
    process.env.PLUGIN_RISK_ACCEPTANCE_MAX_DAYS = '30';
    expect(config.vulnScan.riskAcceptanceMaxDays).toBe(30);
  });

  it('REGRESSION: an out-of-range value is clamped to 1..365 and REPORTED, not silently swapped for 90', () => {
    process.env.PLUGIN_RISK_ACCEPTANCE_MAX_DAYS = '400';
    expect(config.vulnScan.riskAcceptanceMaxDays).toBe(365);
    expect(envProblems().get('PLUGIN_RISK_ACCEPTANCE_MAX_DAYS')).toMatch(/outside the allowed range/);
  });
});

describe('the on/off switches are envBool: garbage is recorded, not read as "on"', () => {
  const SWITCHES: Array<{ env: string; read: () => boolean }> = [
    { env: 'PLUGIN_RESCAN_ENABLED', read: () => config.rescan.enabled },
    { env: 'PLUGIN_GRYPE_DB_AUTO_UPDATE', read: () => config.vulnScan.dbAutoUpdate },
    { env: 'PLUGIN_AUTO_TIDY_ENABLED', read: () => config.operator.autoTidyEnabled },
    { env: 'PLUGIN_REMEDIATION_ENABLED', read: () => config.operator.remediationEnabled },
  ];
  afterEach(() => { for (const s of SWITCHES) delete process.env[s.env]; resetEnvProblems(); });

  it.each(SWITCHES)('$env', (s) => {
    expect(s.read()).toBe(true);
    process.env[s.env] = 'off';
    expect(s.read()).toBe(false);
    process.env[s.env] = 'flase';
    expect(s.read()).toBe(true);
    expect(envProblems().get(s.env)).toMatch(/is not a boolean/);
  });
});
