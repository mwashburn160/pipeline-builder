// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * pipeline-data's config object: each setting moved out of a module constant or
 * an ad-hoc `process.env` read is read from its variable, defaulted, and validated.
 * Read-once fields are checked by re-importing the module under a fresh registry.
 */

import { jest, describe, it, expect, afterEach } from '@jest/globals';

const KEYS = ['DORA_INCIDENT_WINDOW_HOURS', 'MANAGED_TOOLCHAIN_PARENT_CACHE_TTL_MS', 'MANAGED_TOOLCHAIN_PARENT_CACHE_MAX',
  'MANAGED_TOOLCHAIN_PARENT_TIMEOUT_MS', 'AWS_LAMBDA_FUNCTION_NAME', 'DB_PASSWORD', 'NODE_ENV', 'DB_STATEMENT_TIMEOUT_MS', 'RLS_CONTEXT_MODE', 'DB_HOST', 'DB_PORT'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  jest.resetModules();
});

async function load() {
  jest.resetModules();
  return (await import('../src/config.js')).pipelineDataConfig;
}

describe('pipelineDataConfig', () => {
  it('dora.incidentWindowHours: defaults to 24, reads a fractional value, records garbage so the boot refuses it', async () => {
    delete process.env.DORA_INCIDENT_WINDOW_HOURS;
    expect((await load()).dora.incidentWindowHours).toBe(24);
    process.env.DORA_INCIDENT_WINDOW_HOURS = '1.5';
    expect((await load()).dora.incidentWindowHours).toBe(1.5);
    for (const [bad, value, why] of [['0', 0.1, 'outside the allowed range'], ['-4', 0.1, 'outside the allowed range'], ['a day', 24, 'is not a number']] as const) {
      process.env.DORA_INCIDENT_WINDOW_HOURS = bad;
      const cfg = await load();
      const { assertEnvValid, envProblems } = await import('@pipeline-builder/api-core');
      expect(cfg.dora.incidentWindowHours).toBe(value);
      expect(envProblems().get('DORA_INCIDENT_WINDOW_HOURS')).toContain(why);
      expect(() => assertEnvValid()).toThrow(/DORA_INCIDENT_WINDOW_HOURS=/);
    }
  });

  it('managedToolchain: defaults, overrides, and clamps', async () => {
    const cfg = await load();
    for (const k of KEYS.slice(1, 4)) delete process.env[k];
    expect(cfg.managedToolchain).toMatchObject({ parentCacheTtlMs: 30_000, parentCacheMax: 5_000, parentLookupTimeoutMs: 5_000 });
    Object.assign(process.env, { MANAGED_TOOLCHAIN_PARENT_CACHE_TTL_MS: '0', MANAGED_TOOLCHAIN_PARENT_CACHE_MAX: '0', MANAGED_TOOLCHAIN_PARENT_TIMEOUT_MS: '2500' });
    expect(cfg.managedToolchain).toMatchObject({ parentCacheTtlMs: 0, parentCacheMax: 1, parentLookupTimeoutMs: 2500 });
  });

  it('database: lambda detection, the production password rule, statement timeout, RLS mode default', async () => {
    const cfg = await load();
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    expect(cfg.database.isLambda).toBe(false);
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'fn';
    expect(cfg.database.isLambda).toBe(true);

    delete process.env.DB_PASSWORD;
    process.env.NODE_ENV = 'test';
    expect(cfg.database.password).toBe('');
    expect(cfg.database.rlsContextMode).toBe('warn');
    process.env.NODE_ENV = 'production';
    expect(() => cfg.database.password).toThrow(/DB_PASSWORD is required in production/);
    expect(cfg.database.rlsContextMode).toBe('strict');
    process.env.RLS_CONTEXT_MODE = 'SILENT';
    expect(cfg.database.rlsContextMode).toBe('silent');
    process.env.RLS_CONTEXT_MODE = 'stict';
    expect(() => cfg.database.rlsContextMode).toThrow('Invalid environment variable RLS_CONTEXT_MODE="stict" must be one of silent, warn, strict');

    delete process.env.DB_STATEMENT_TIMEOUT_MS;
    expect(cfg.database.statementTimeoutMs).toBe(30_000);
    process.env.DB_STATEMENT_TIMEOUT_MS = '0';
    expect(cfg.database.statementTimeoutMs).toBe(0);
    process.env.DB_STATEMENT_TIMEOUT_MS = '-1';
    expect(cfg.database.statementTimeoutMs).toBe(30_000);
  });

  it('database host/port: every client connects through pgbouncer, defaulting to pgbouncer:6432 like every shipped target', async () => {
    const cfg = await load();
    delete process.env.DB_HOST;
    delete process.env.DB_PORT;
    expect(cfg.database.host).toBe('pgbouncer');
    expect(cfg.database.port).toBe(6432);
    expect(cfg.publicReader.host).toBe('pgbouncer');
    expect(cfg.publicReader.port).toBe(6432);
    process.env.DB_HOST = 'db.internal';
    process.env.DB_PORT = '7000';
    expect(cfg.database.host).toBe('db.internal');
    expect(cfg.database.port).toBe(7000);
  });
});
