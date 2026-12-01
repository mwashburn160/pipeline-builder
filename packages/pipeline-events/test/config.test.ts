// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, afterEach } from '@jest/globals';
import { EVENTS_CONFIG_DEFAULTS, loadEventsConfig as loadFromProcessEnv } from '../src/config.js';

const NAMES = [
  'PLATFORM_BASE_URL', 'PLATFORM_SECRET_NAME', 'DORA_ENABLED', 'EVENT_DLQ_ARN', 'REPORTING_FETCH_TIMEOUT_MS',
  'SCM_FETCH_TIMEOUT_MS', 'EVENT_HEALTH_INTERVAL_MS', 'EVENT_DLQ_REDRIVE_INTERVAL_MS', 'EVENT_DLQ_REDRIVE_MAX_AGE_SEC',
  'EVENT_TAG_CACHE_TTL_MS', 'EVENT_TAG_MISS_CACHE_TTL_MS', 'LAST_EVENT_PARAMETER', 'EVENT_LAST_STAMP_INTERVAL_MS', 'SCM_COOLDOWN_MS',
];
const saved = Object.fromEntries(NAMES.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of NAMES) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

/** Load with exactly `env` set (every other config variable unset). */
function loadEventsConfig(env: Record<string, string>): ReturnType<typeof loadFromProcessEnv> {
  for (const k of NAMES) delete process.env[k];
  Object.assign(process.env, env);
  return loadFromProcessEnv();
}

describe('loadEventsConfig', () => {
  it('defaults every tunable when nothing is set', () => {
    expect(loadEventsConfig({})).toEqual({
      platformBaseUrl: undefined,
      platformSecretName: undefined,
      doraEnabled: false,
      dlqArn: undefined,
      lastEventParameter: undefined,
      ...EVENTS_CONFIG_DEFAULTS,
    });
    expect(EVENTS_CONFIG_DEFAULTS).toEqual({
      reportingFetchTimeoutMs: 5000,
      scmFetchTimeoutMs: 3000,
      healthIntervalMs: 60_000,
      redriveIntervalMs: 300_000,
      redriveMaxAgeSec: 21_600,
      tagCacheTtlMs: 900_000,
      tagMissCacheTtlMs: 300_000,
      lastStampIntervalMs: 60_000,
      scmCooldownMs: 120_000,
    });
  });

  it('reads every variable', () => {
    expect(loadEventsConfig({
      PLATFORM_BASE_URL: 'https://platform.example.com//',
      PLATFORM_SECRET_NAME: 'pipeline-builder/org-1/platform',
      DORA_ENABLED: 'true',
      EVENT_DLQ_ARN: 'arn:aws-us-gov:sqs:us-gov-west-1:123456789012:my-dlq',
      REPORTING_FETCH_TIMEOUT_MS: '8000',
      SCM_FETCH_TIMEOUT_MS: '2500',
      EVENT_HEALTH_INTERVAL_MS: '30000',
      EVENT_DLQ_REDRIVE_INTERVAL_MS: '120000',
      EVENT_DLQ_REDRIVE_MAX_AGE_SEC: '3600',
      EVENT_TAG_CACHE_TTL_MS: '60000',
      EVENT_TAG_MISS_CACHE_TTL_MS: '10000',
      LAST_EVENT_PARAMETER: '/pipeline-builder/events-x/last-event',
      EVENT_LAST_STAMP_INTERVAL_MS: '90000',
      SCM_COOLDOWN_MS: '300000',
    })).toEqual({
      platformBaseUrl: 'https://platform.example.com',
      platformSecretName: 'pipeline-builder/org-1/platform',
      doraEnabled: true,
      dlqArn: 'arn:aws-us-gov:sqs:us-gov-west-1:123456789012:my-dlq',
      reportingFetchTimeoutMs: 8000,
      scmFetchTimeoutMs: 2500,
      healthIntervalMs: 30000,
      redriveIntervalMs: 120000,
      redriveMaxAgeSec: 3600,
      tagCacheTtlMs: 60000,
      tagMissCacheTtlMs: 10000,
      lastEventParameter: '/pipeline-builder/events-x/last-event',
      lastStampIntervalMs: 90000,
      scmCooldownMs: 300000,
    });
  });

  it('treats blank values as unset', () => {
    expect(loadEventsConfig({ PLATFORM_BASE_URL: '  ', DORA_ENABLED: '', REPORTING_FETCH_TIMEOUT_MS: ' ' }))
      .toMatchObject({ platformBaseUrl: undefined, doraEnabled: false, reportingFetchTimeoutMs: 5000 });
  });

  it.each([
    'REPORTING_FETCH_TIMEOUT_MS', 'SCM_FETCH_TIMEOUT_MS', 'EVENT_HEALTH_INTERVAL_MS', 'EVENT_DLQ_REDRIVE_INTERVAL_MS',
    'EVENT_DLQ_REDRIVE_MAX_AGE_SEC', 'EVENT_TAG_CACHE_TTL_MS', 'EVENT_TAG_MISS_CACHE_TTL_MS',
  ])('refuses a non-positive or non-integer %s', (name) => {
    for (const bad of ['1.5', 'abc', '12ms', 'Infinity']) {
      expect(() => loadEventsConfig({ [name]: bad })).toThrow(`Invalid environment variable ${name}="${bad}" is not an integer`);
    }
    for (const bad of ['-1', '0']) {
      expect(() => loadEventsConfig({ [name]: bad })).toThrow(`Invalid environment variable ${name}="${bad}" is outside the allowed range 1..∞`);
    }
  });

  it('reads DORA_ENABLED as the fleet boolean and refuses anything else', () => {
    expect(loadEventsConfig({ DORA_ENABLED: 'TRUE' }).doraEnabled).toBe(true);
    expect(loadEventsConfig({ DORA_ENABLED: 'off' }).doraEnabled).toBe(false);
    expect(() => loadEventsConfig({ DORA_ENABLED: 'maybe' })).toThrow('Invalid environment variable DORA_ENABLED="maybe" is not a boolean');
  });

  it('refuses a PLATFORM_BASE_URL that is not an absolute http(s) URL', () => {
    for (const bad of ['platform.example.com', 'ftp://platform.example.com', '/api']) {
      expect(() => loadEventsConfig({ PLATFORM_BASE_URL: bad })).toThrow(`PLATFORM_BASE_URL must be an absolute http(s) URL (got "${bad}")`);
    }
  });

  it('refuses an EVENT_DLQ_ARN that is not an SQS queue ARN', () => {
    for (const bad of ['my-dlq', 'arn:aws:sns:us-east-1:123456789012:topic', 'arn:aws:sqs:us-east-1:123:q']) {
      expect(() => loadEventsConfig({ EVENT_DLQ_ARN: bad })).toThrow(/^EVENT_DLQ_ARN must be an SQS queue ARN/);
    }
  });
  it('reads LAST_EVENT_PARAMETER and EVENT_LAST_STAMP_INTERVAL_MS, refusing a name that is not an SSM parameter path', () => {
    expect(loadEventsConfig({ LAST_EVENT_PARAMETER: '/pipeline-builder/events-x/last-event', EVENT_LAST_STAMP_INTERVAL_MS: '30000' }))
      .toMatchObject({ lastEventParameter: '/pipeline-builder/events-x/last-event', lastStampIntervalMs: 30_000 });
    for (const bad of ['no-leading-slash', '/has space', '/x'.repeat(600)]) {
      expect(() => loadEventsConfig({ LAST_EVENT_PARAMETER: bad })).toThrow(/^LAST_EVENT_PARAMETER must be an SSM parameter path/);
    }
    expect(() => loadEventsConfig({ EVENT_LAST_STAMP_INTERVAL_MS: '0' })).toThrow(/EVENT_LAST_STAMP_INTERVAL_MS/);
  });
});
