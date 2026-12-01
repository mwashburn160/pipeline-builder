// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline service's operator knobs: each is read from its env var, falls
 * back to its default, and is bounded so a typo cannot disable what it guards
 * (a 0 ms interval running the rollout back to back, a 0 lock TTL meaning no
 * leader lock, unlimited Git retries).
 */

import { afterEach, describe, expect, it } from '@jest/globals';
import { envProblems, resetEnvProblems } from '@pipeline-builder/api-core';
import { config } from '../src/config.js';

const KEYS = [
  'ORG_SCORECARD_CACHE_SECONDS',
  'PIPELINE_GIT_HTTP_TIMEOUT_MS', 'PIPELINE_GIT_HTTP_RETRIES',
  'PLUGIN_REMEDIATION_ROLLOUT_INTERVAL_MS', 'PLUGIN_REMEDIATION_ROLLOUT_STARTUP_DELAY_MS', 'PLUGIN_REMEDIATION_ROLLOUT_LOCK_TTL_MS',
  'PLUGIN_REMEDIATION_RUNNER_RETRY_MS', 'PLUGIN_REMEDIATION_RUNNER_RETRY_MAX_AGE_MS',
  'PLUGIN_REMEDIATION_REDEPLOY_RETRY_MS', 'PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS', 'PLUGIN_REMEDIATION_ENABLED',
  'PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS',
];
afterEach(() => { for (const k of KEYS) delete process.env[k]; });

describe('pipeline config knobs', () => {
  it('PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS: default 4096, read from env, bounded (garbage recorded; below 256 held at 256)', () => {
    resetEnvProblems();
    expect(config.generate.answerReserveTokens).toBe(4096);
    process.env.PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS = '8192';
    expect(config.generate.answerReserveTokens).toBe(8192);
    process.env.PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS = 'lots';
    expect(config.generate.answerReserveTokens).toBe(4096);
    expect(envProblems().has('PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS')).toBe(true);
    process.env.PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS = '100';
    expect(config.generate.answerReserveTokens).toBe(256);
    resetEnvProblems();
  });

  it('reads PLUGIN_REMEDIATION_ENABLED as the fleet boolean (same as the plugin service): default on, false/0/no/off disable, garbage recorded', () => {
    resetEnvProblems();
    expect(config.remediation.enabled).toBe(true);
    for (const off of ['false', '0', 'no', 'OFF']) {
      process.env.PLUGIN_REMEDIATION_ENABLED = off;
      expect(config.remediation.enabled).toBe(false);
    }
    process.env.PLUGIN_REMEDIATION_ENABLED = 'yes';
    expect(config.remediation.enabled).toBe(true);
    process.env.PLUGIN_REMEDIATION_ENABLED = 'maybe';
    expect(config.remediation.enabled).toBe(true);
    expect(envProblems().has('PLUGIN_REMEDIATION_ENABLED')).toBe(true);
    resetEnvProblems();
  });

  it('defaults every knob to the value the code used to hard-code', () => {
    expect(config.scorecard.cacheSeconds).toBe(300);
    expect(config.gitAnalysis).toMatchObject({ timeoutMs: 5000, retries: 2 });
    expect(config.remediation.rollout).toMatchObject({
      intervalMs: 60_000,
      startupDelayMs: 15_000,
      lockTtlMs: 300_000,
      runnerRetryMs: 3_600_000,
      runnerRetryMaxAgeMs: 7 * 86_400_000,
      redeployRetryMs: 600_000,
      redeployMaxAttempts: 6,
    });
  });

  it('reads each knob from its env var', () => {
    process.env.ORG_SCORECARD_CACHE_SECONDS = '60';
    process.env.PIPELINE_GIT_HTTP_TIMEOUT_MS = '12000';
    process.env.PIPELINE_GIT_HTTP_RETRIES = '0';
    process.env.PLUGIN_REMEDIATION_ROLLOUT_INTERVAL_MS = '120000';
    process.env.PLUGIN_REMEDIATION_ROLLOUT_STARTUP_DELAY_MS = '0';
    process.env.PLUGIN_REMEDIATION_ROLLOUT_LOCK_TTL_MS = '60000';
    process.env.PLUGIN_REMEDIATION_RUNNER_RETRY_MS = '1800000';
    process.env.PLUGIN_REMEDIATION_RUNNER_RETRY_MAX_AGE_MS = '86400000';
    process.env.PLUGIN_REMEDIATION_REDEPLOY_RETRY_MS = '300000';
    process.env.PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS = '3';
    expect(config.scorecard.cacheSeconds).toBe(60);
    expect(config.gitAnalysis).toMatchObject({ timeoutMs: 12_000, retries: 0 });
    expect(config.remediation.rollout).toMatchObject({
      intervalMs: 120_000,
      startupDelayMs: 0,
      lockTtlMs: 60_000,
      runnerRetryMs: 1_800_000,
      runnerRetryMaxAgeMs: 86_400_000,
      redeployRetryMs: 300_000,
      redeployMaxAttempts: 3,
    });
  });

  it('ignores garbage (the default) and clamps out-of-range values', () => {
    process.env.PIPELINE_GIT_HTTP_TIMEOUT_MS = 'fast';
    process.env.PIPELINE_GIT_HTTP_RETRIES = '99';
    process.env.ORG_SCORECARD_CACHE_SECONDS = '0';
    process.env.PLUGIN_REMEDIATION_ROLLOUT_INTERVAL_MS = '0';
    process.env.PLUGIN_REMEDIATION_ROLLOUT_STARTUP_DELAY_MS = '-5';
    process.env.PLUGIN_REMEDIATION_ROLLOUT_LOCK_TTL_MS = '0';
    process.env.PLUGIN_REMEDIATION_REDEPLOY_RETRY_MS = '1';
    process.env.PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS = '0';
    expect(config.gitAnalysis).toMatchObject({ timeoutMs: 5000, retries: 5 });
    expect(config.scorecard.cacheSeconds).toBe(1);
    expect(config.remediation.rollout).toMatchObject({
      intervalMs: 1_000,
      startupDelayMs: 0,
      lockTtlMs: 1_000,
      redeployRetryMs: 60_000,
      redeployMaxAttempts: 1,
    });
  });
});
