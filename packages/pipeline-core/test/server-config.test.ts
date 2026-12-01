// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, afterEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const {
  loadServerConfig,
  loadRateLimitConfig,
  validateServerConfig,
} = await import('../src/config/server-config.js');

describe('loadServerConfig', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('returns correct defaults', () => {
    delete process.env.PORT;
    delete process.env.CORS_ORIGIN;
    delete process.env.CORS_CREDENTIALS;
    delete process.env.TRUST_PROXY;
    delete process.env.PLATFORM_BASE_URL;
    delete process.env.PLUGIN_SERVICE_HOST;
    delete process.env.PLUGIN_SERVICE_PORT;

    const config = loadServerConfig();

    expect(config.port).toBe(3000);
    expect(config.cors.credentials).toBe(true);
    expect(config.trustProxy).toBe(1);
    expect(config.platformUrl).toBe('https://localhost:8443');
    expect(config.services.pluginHost).toBe('plugin');
    expect(config.services.pluginPort).toBe(3000);
  });

  it('parses CORS_ORIGIN as comma-separated list', () => {
    process.env.CORS_ORIGIN = 'https://a.com, https://b.com, https://c.com';

    const config = loadServerConfig();

    expect(config.cors.origin).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
  });

  it('drops trailing slashes and empty entries from CORS_ORIGIN', () => {
    process.env.CORS_ORIGIN = 'https://a.com/, ,https://b.com,';

    expect(loadServerConfig().cors.origin).toEqual(['https://a.com', 'https://b.com']);
  });

  it('falls back to PLATFORM_BASE_URL without its trailing slash (browsers never send one)', () => {
    delete process.env.CORS_ORIGIN;
    process.env.PLATFORM_BASE_URL = 'https://app.example.com/';

    expect(loadServerConfig().cors.origin).toEqual(['https://app.example.com']);
  });

  it('rejects a CORS_ORIGIN that lists no origin at all', () => {
    process.env.CORS_ORIGIN = ' , ';

    expect(() => loadServerConfig()).toThrow(/CORS_ORIGIN must list at least one origin/);
  });

  it('disables credentials when CORS_CREDENTIALS=false', () => {
    process.env.CORS_CREDENTIALS = 'false';

    const config = loadServerConfig();

    expect(config.cors.credentials).toBe(false);
  });

  it('overrides port and trust proxy from env', () => {
    process.env.PORT = '8080';
    process.env.TRUST_PROXY = '2';

    const config = loadServerConfig();

    expect(config.port).toBe(8080);
    expect(config.trustProxy).toBe(2);
  });
});

describe('loadRateLimitConfig', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('returns correct defaults', () => {
    delete process.env.LIMITER_MAX;
    delete process.env.LIMITER_WINDOW_MS;

    const config = loadRateLimitConfig();

    expect(config.max).toBe(100);
    expect(config.windowMs).toBe(900000);
  });

  it('overrides from env', () => {
    process.env.LIMITER_MAX = '50';
    process.env.LIMITER_WINDOW_MS = '60000';

    const config = loadRateLimitConfig();

    expect(config.max).toBe(50);
    expect(config.windowMs).toBe(60000);
  });
});

describe('validateServerConfig', () => {
  const defaultHttpClient = { timeout: 5000, maxRetries: 2, retryDelayMs: 200 };
  const defaultSse = { maxClientsPerRequest: 10, clientTimeoutMs: 1800000, cleanupIntervalMs: 300000 };
  const defaultServices = {
    pluginHost: 'plugin',
    pluginPort: 3000,
    pipelineHost: 'pipeline',
    pipelinePort: 3000,
    messageHost: 'message',
    messagePort: 3000,
    complianceHost: 'compliance',
    compliancePort: 3000,
    billingHost: 'billing',
    billingPort: 3000,
    billingTimeoutMs: 5000,
    platformHost: 'platform',
    platformPort: 3000,
    imageRegistryHost: 'image-registry',
    imageRegistryPort: 3000,
    quotaHost: 'quota',
    quotaPort: 3000,
    reportingHost: 'reporting',
    reportingPort: 3000,
    askAgentHost: 'ask-agent',
    askAgentPort: 3000,
  };

  it('does not throw for valid config', () => {
    expect(() =>
      validateServerConfig({
        port: 3000,
        cors: { credentials: true, origin: ['https://example.com'] },
        trustProxy: 1,
        platformUrl: 'https://example.com',
        httpClient: defaultHttpClient,
        sse: defaultSse,
        services: defaultServices,
      }),
    ).not.toThrow();
  });

  it('throws on wildcard CORS with credentials enabled', () => {
    expect(() =>
      validateServerConfig({
        port: 3000,
        cors: { credentials: true, origin: '*' },
        trustProxy: 1,
        platformUrl: 'https://example.com',
        httpClient: defaultHttpClient,
        sse: defaultSse,
        services: defaultServices,
      }),
    ).toThrow('SECURITY ERROR');
  });

  it('does not throw on wildcard CORS without credentials (only warns)', () => {
    expect(() =>
      validateServerConfig({
        port: 3000,
        cors: { credentials: false, origin: '*' },
        trustProxy: 1,
        platformUrl: 'https://example.com',
        httpClient: defaultHttpClient,
        sse: defaultSse,
        services: defaultServices,
      }),
    ).not.toThrow();
  });

  it('does not throw on non-HTTPS platform URL (only warns)', () => {
    expect(() =>
      validateServerConfig({
        port: 3000,
        cors: { credentials: true, origin: ['https://example.com'] },
        trustProxy: 1,
        platformUrl: 'http://example.com',
        httpClient: defaultHttpClient,
        sse: defaultSse,
        services: defaultServices,
      }),
    ).not.toThrow();
  });

  it('allows http://localhost without warning', () => {
    expect(() =>
      validateServerConfig({
        port: 3000,
        cors: { credentials: true, origin: ['http://localhost:3000'] },
        trustProxy: 1,
        platformUrl: 'http://localhost:8443',
        httpClient: defaultHttpClient,
        sse: defaultSse,
        services: defaultServices,
      }),
    ).not.toThrow();
  });
});

