// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The frontend's one config module, `lib/config`: build-time `config` keeps its
 * documented defaults, takes a valid override and refuses garbage at load (so
 * `next build` fails on it); runtime `serverConfig` reads the env at ACCESS
 * time, validates each value, and `validateServerConfig` names every bad one.
 */

import { describe, it, expect, jest, afterEach } from '@jest/globals';
import { serverConfig, validateServerConfig, DEFAULT_SITE_URL } from '../src/lib/config';

type BuildConfig = typeof import('../src/lib/config').config;

const BUILD_VARS: Record<string, [keyof BuildConfig, number]> = {
  NEXT_PUBLIC_PLUGIN_BUILD_TIMEOUT_MS: ['pluginBuildTimeoutMs', 300_000],
  NEXT_PUBLIC_API_REQUEST_TIMEOUT_MS: ['apiRequestTimeoutMs', 30_000],
  NEXT_PUBLIC_QUERY_CACHE_STALE_MS: ['queryCacheStaleMs', 30_000],
  NEXT_PUBLIC_QUERY_CACHE_LONG_STALE_MS: ['queryCacheLongStaleMs', 300_000],
  NEXT_PUBLIC_DASHBOARD_REFRESH_MS: ['dashboardRefreshMs', 60_000],
  NEXT_PUBLIC_MESSAGES_POLL_MS: ['messagesPollMs', 30_000],
  NEXT_PUBLIC_BUILD_QUEUE_POLL_MS: ['buildQueuePollMs', 10_000],
  NEXT_PUBLIC_OBSERVABILITY_REFRESH_MS: ['observabilityRefreshMs', 60_000],
  NEXT_PUBLIC_SUBMISSION_STATUS_POLL_MS: ['submissionStatusPollMs', 15_000],
};

const RUNTIME_INT_VARS: Record<string, ['marketplaceResolveTimeoutMs' | 'publicDirectoryTimeoutMs' | 'errorReportTimeoutMs', number]> = {
  MARKETPLACE_RESOLVE_TIMEOUT_MS: ['marketplaceResolveTimeoutMs', 10_000],
  PUBLIC_DIRECTORY_TIMEOUT_MS: ['publicDirectoryTimeoutMs', 8_000],
  ERROR_REPORT_TIMEOUT_MS: ['errorReportTimeoutMs', 3_000],
};

const OPTIONAL_URL_VARS = { BILLING_INTERNAL_URL: 'billingInternalUrl', ERROR_REPORT_URL: 'errorReportUrl' } as const;
const DEFAULTED_URL_VARS = { APP_SITE_URL: 'siteUrl', PLATFORM_BASE_URL: 'platformBaseUrl' } as const;

const KEYS = [
  ...Object.keys(BUILD_VARS), ...Object.keys(RUNTIME_INT_VARS),
  ...Object.keys(OPTIONAL_URL_VARS), ...Object.keys(DEFAULTED_URL_VARS), 'GOOGLE_SITE_VERIFICATION',
];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function loadConfig(): BuildConfig {
  let loaded!: BuildConfig;
  jest.isolateModules(() => { loaded = (require('../src/lib/config') as typeof import('../src/lib/config')).config; });
  return loaded;
}

describe.each(Object.entries(BUILD_VARS))('config from %s', (name, [key, fallback]) => {
  it('defaults when unset or blank', () => {
    delete process.env[name];
    expect(loadConfig()[key]).toBe(fallback);
    process.env[name] = '  ';
    expect(loadConfig()[key]).toBe(fallback);
  });

  it('uses a positive integer override', () => {
    process.env[name] = '12345';
    expect(loadConfig()[key]).toBe(12_345);
  });

  it.each(['abc', '0', '-5', '1.5', '10s'])('refuses %p at load, naming the variable', (raw) => {
    process.env[name] = raw;
    expect(() => loadConfig()).toThrow(`${name} must be a positive integer, got "${raw}"`);
  });
});

describe.each(Object.entries(RUNTIME_INT_VARS))('serverConfig from %s', (name, [key, fallback]) => {
  it('defaults, takes an override at access time, and refuses garbage', () => {
    delete process.env[name];
    expect(serverConfig[key]).toBe(fallback);
    process.env[name] = '2500';
    expect(serverConfig[key]).toBe(2_500);
    process.env[name] = 'soon';
    expect(() => serverConfig[key]).toThrow(`${name} must be a positive integer, got "soon"`);
  });
});

describe.each(Object.entries(OPTIONAL_URL_VARS))('serverConfig from %s', (name, key) => {
  it('is undefined when unset or blank, strips trailing slashes, and refuses a non-http URL', () => {
    delete process.env[name];
    expect(serverConfig[key]).toBeUndefined();
    process.env[name] = '';
    expect(serverConfig[key]).toBeUndefined();
    process.env[name] = 'http://svc:3000//';
    expect(serverConfig[key]).toBe('http://svc:3000');
    process.env[name] = 'svc:3000';
    expect(() => serverConfig[key]).toThrow(`${name} must be an absolute http(s) URL`);
    process.env[name] = 'not a url';
    expect(() => serverConfig[key]).toThrow(`${name} must be an absolute http(s) URL`);
  });
});

describe.each(Object.entries(DEFAULTED_URL_VARS))('serverConfig from %s', (name, key) => {
  it('defaults to the local gateway, strips trailing slashes, and refuses garbage', () => {
    delete process.env[name];
    expect(serverConfig[key]).toBe(DEFAULT_SITE_URL);
    process.env[name] = 'https://app.example.com/';
    expect(serverConfig[key]).toBe('https://app.example.com');
    process.env[name] = 'ftp://app.example.com';
    expect(() => serverConfig[key]).toThrow(`${name} must be an absolute http(s) URL`);
  });
});

describe('serverConfig.googleSiteVerification', () => {
  it('is read at access time and treats blank as unset', () => {
    process.env.GOOGLE_SITE_VERIFICATION = ' ';
    expect(serverConfig.googleSiteVerification).toBeUndefined();
    process.env.GOOGLE_SITE_VERIFICATION = 'token-1';
    expect(serverConfig.googleSiteVerification).toBe('token-1');
  });
});

describe('validateServerConfig', () => {
  it('passes on the defaults', () => {
    for (const k of KEYS) delete process.env[k];
    expect(() => validateServerConfig()).not.toThrow();
  });

  it('throws once, naming every malformed variable', () => {
    for (const k of KEYS) delete process.env[k];
    process.env.APP_SITE_URL = 'nope';
    process.env.ERROR_REPORT_TIMEOUT_MS = '0';
    let message = '';
    try { validateServerConfig(); } catch (err) { message = (err as Error).message; }
    expect(message).toContain('Invalid frontend configuration');
    expect(message).toContain('APP_SITE_URL');
    expect(message).toContain('ERROR_REPORT_TIMEOUT_MS');
    expect(message).not.toContain('BILLING_INTERNAL_URL');
  });
});
