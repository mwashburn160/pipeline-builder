// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The service config: env vars are read, defaulted when unset or garbage, and
 * clamped / rejected where a bad value would ship silently.
 */

import { jest, afterEach, describe, it, expect } from '@jest/globals';

const saved = { ...process.env };

afterEach(() => {
  process.env = { ...saved };
});

async function loadTunables(env: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  jest.resetModules();
  return (await import('../src/config/tunables.js')).tunables;
}

async function loadConfig(env: Record<string, string | undefined>) {
  process.env.IMAGE_REGISTRY_HOST = 'registry';
  process.env.REGISTRY_TOKEN_PRIVATE_KEY = 'key';
  process.env.REGISTRY_TOKEN_CERTIFICATE = 'cert';
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  jest.resetModules();
  (await import('@pipeline-builder/api-core')).resetEnvProblems();
  return (await import('../src/config/index.js')).config;
}

const NEW_VARS = [
  'REGISTRY_PUBLICATION_LOCK_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES',
  'REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS',
];

describe('tunables', () => {
  it('defaults every value when unset', async () => {
    const t = await loadTunables(Object.fromEntries(NEW_VARS.map((k) => [k, undefined])));
    expect(t.publicationLockTtlMs).toBe(60_000);
    expect(t.parentPublicPlugins).toEqual({ cacheTtlMs: 60_000, failureTtlMs: 10_000, maxEntries: 1000 });
    expect(t.storageSnapshot.mergeAttempts).toBe(5);
  });

  it('reads each value from its env var', async () => {
    const t = await loadTunables({
      REGISTRY_PUBLICATION_LOCK_TTL_MS: '30000',
      REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS: '5000',
      REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS: '2000',
      REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES: '50',
      REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS: '9',
    });
    expect(t.publicationLockTtlMs).toBe(30_000);
    expect(t.parentPublicPlugins).toEqual({ cacheTtlMs: 5000, failureTtlMs: 2000, maxEntries: 50 });
    expect(t.storageSnapshot.mergeAttempts).toBe(9);
  });

  it('ignores garbage and clamps out-of-range values', async () => {
    const t = await loadTunables({
      REGISTRY_PUBLICATION_LOCK_TTL_MS: '10', // below the 1s floor
      REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS: '1m', // not an integer → default
      REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS: '-5',
      REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES: '0',
      REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS: '1000',
    });
    expect(t.publicationLockTtlMs).toBe(1000);
    expect(t.parentPublicPlugins).toEqual({ cacheTtlMs: 60_000, failureTtlMs: 1, maxEntries: 1 });
    expect(t.storageSnapshot.mergeAttempts).toBe(50);
  });
});

describe('plugin signing mode', () => {
  it('defaults to local', async () => {
    expect((await loadConfig({ PLUGIN_SIGNING_MODE: undefined })).pluginSigning.mode).toBe('local');
  });

  it('accepts kms with a key alias', async () => {
    const c = await loadConfig({ PLUGIN_SIGNING_MODE: 'kms', PLUGIN_SIGNING_KMS_KEY_ID: 'alias/plugin-signing' });
    expect(c.pluginSigning).toMatchObject({ mode: 'kms', kmsKeyId: 'alias/plugin-signing' });
  });

  it('matches the mode case-insensitively', async () => {
    const c = await loadConfig({ PLUGIN_SIGNING_MODE: 'KMS', PLUGIN_SIGNING_KMS_KEY_ID: 'alias/plugin-signing' });
    expect(c.pluginSigning.mode).toBe('kms');
  });

  // A typo ('aws-kms') used to fall back to `local` silently and sign with
  // whatever key file happened to be mounted; it now refuses the boot.
  it.each(['aws-kms', 'locla'])('refuses PLUGIN_SIGNING_MODE=%s at startup', async (mode) => {
    await loadConfig({ PLUGIN_SIGNING_MODE: mode });
    const core = await import('@pipeline-builder/api-core');
    expect(() => core.assertEnvValid()).toThrow(/PLUGIN_SIGNING_MODE="[^"]+" must be one of local, kms/);
  });

  it.each([
    ['unset', undefined],
    ['a key ARN', 'arn:aws:kms:us-east-1:123456789012:key/abc'],
  ])('refuses kms mode with the key id %s at startup', async (_label, id) => {
    await expect(loadConfig({ PLUGIN_SIGNING_MODE: 'kms', PLUGIN_SIGNING_KMS_KEY_ID: id })).rejects.toThrow(/PLUGIN_SIGNING_KMS_KEY_ID/);
  });
});

describe('boolean and list switches', () => {
  it('reads the registry transport and fail-open switches as booleans: plain HTTP on by default (the in-cluster registry, like every target), the rest off', async () => {
    const off = await loadConfig({ IMAGE_REGISTRY_HTTP: undefined, IMAGE_REGISTRY_INSECURE: undefined, QUOTA_STORAGE_FAIL_OPEN: undefined });
    expect(off.registry).toMatchObject({ http: true, insecure: false });
    const tls = await loadConfig({ IMAGE_REGISTRY_HTTP: 'false' });
    expect(tls.registry).toMatchObject({ http: false });
    expect(off.tunables.storageFailOpen).toBe(false);
    const on = await loadConfig({ IMAGE_REGISTRY_HTTP: 'true', IMAGE_REGISTRY_INSECURE: 'TRUE', QUOTA_STORAGE_FAIL_OPEN: 'true' });
    expect(on.registry).toMatchObject({ http: true, insecure: true });
    expect(on.tunables.storageFailOpen).toBe(true);
  });

  it('refuses the boot on a value that is not a boolean', async () => {
    const c = await loadConfig({ IMAGE_REGISTRY_INSECURE: 'sure', QUOTA_STORAGE_FAIL_OPEN: 'maybe' });
    expect(c.registry.insecure).toBe(false);
    expect(c.tunables.storageFailOpen).toBe(false);
    const core = await import('@pipeline-builder/api-core');
    expect(() => core.assertEnvValid()).toThrow(/IMAGE_REGISTRY_INSECURE="sure"[\s\S]*QUOTA_STORAGE_FAIL_OPEN="maybe"|QUOTA_STORAGE_FAIL_OPEN="maybe"[\s\S]*IMAGE_REGISTRY_INSECURE="sure"/);
  });

  it('reads REGISTRY_GC_PROTECTED_TAGS as a trimmed list', async () => {
    const t = await loadTunables({ REGISTRY_GC_PROTECTED_TAGS: ' stable, ,prod ' });
    expect(t.gc.protectedTags).toEqual(['stable', 'prod']);
    expect((await loadTunables({ REGISTRY_GC_PROTECTED_TAGS: undefined })).gc.protectedTags).toEqual([]);
  });
});
