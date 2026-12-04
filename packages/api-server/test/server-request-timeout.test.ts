// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `requestTimeoutMs` sets Node's whole-request limit on the listening server.
 * A per-route `req.setTimeout` does not raise it, so without this option a
 * long upload is answered 408 at Node's default five minutes (the plugin
 * toolchain upload was, on 2026-12-04).
 */


import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import express from 'express';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  installCrashHandlers: jest.fn(),
  resolveRedisConnection: () => null,
  retryForever: async (fn: () => Promise<void>) => fn(),
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  Config: { get: () => ({ port: 0, platformUrl: 'http://platform' }), getAny: () => ({ serviceName: 'test' }) },
  // Numeric tunables read at module load by transitively imported modules.
  CoreConstants: new Proxy({}, { get: () => 60_000 }),
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  getConnection: () => ({ testConnection: async () => true }),
  closeConnection: async () => undefined,
}));
jest.unstable_mockModule('../src/api/tracing.js', () => ({ shutdownTracing: async () => undefined }));

const { startServer } = await import('../src/api/server.js');

const savedEnv = { ...process.env };
beforeAll(() => {
  process.env.SERVICE_SIGNING_KEY_FILE = '/dev/null';
  process.env.SERVICE_KEY_BUNDLE_FILE = '/dev/null';
});
afterAll(() => { process.env = savedEnv; });


describe('startServer requestTimeoutMs', () => {
  it('sets server.requestTimeout when given', async () => {
    const result = await startServer(express(), { port: 0, testDatabase: false, closeDatabase: false, requestTimeoutMs: 900_000 });
    try {
      expect(result.server.requestTimeout).toBe(900_000);
    } finally {
      result.server.close();
    }
  });

  it('leaves Node\'s default when not given', async () => {
    const result = await startServer(express(), { port: 0, testDatabase: false, closeDatabase: false });
    try {
      expect(result.server.requestTimeout).toBe(300_000);
    } finally {
      result.server.close();
    }
  });
});
