// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** `aiCoreConfig`'s per-access knobs: read from env, defaulted, validated. */

import { afterEach, describe, expect, it } from '@jest/globals';
import { envProblems, resetEnvProblems } from '@pipeline-builder/api-core';
import { aiCoreConfig } from '../src/config.js';

const KEYS = ['AI_FAILOVER_PROVIDERS', 'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_API_KEY', 'BEDROCK_ENABLED'];
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
  resetEnvProblems();
});

describe('aiCoreConfig', () => {
  it('defaults when unset', () => {
    expect(aiCoreConfig.failoverProviders).toEqual([]);
    expect(aiCoreConfig.openAiCompatibleBaseUrl).toBe('');
    expect(aiCoreConfig.openAiCompatibleApiKey).toBe('');
    expect(aiCoreConfig.bedrockEnabled).toBe(false);
  });

  it('reads each env var', () => {
    process.env.AI_FAILOVER_PROVIDERS = ' xai, ,openai ';
    process.env.OPENAI_COMPATIBLE_BASE_URL = ' http://model:8080/v1 ';
    process.env.OPENAI_COMPATIBLE_API_KEY = 'k';
    process.env.BEDROCK_ENABLED = 'true';
    expect(aiCoreConfig.failoverProviders).toEqual(['xai', 'openai']);
    expect(aiCoreConfig.openAiCompatibleBaseUrl).toBe('http://model:8080/v1');
    expect(aiCoreConfig.openAiCompatibleApiKey).toBe('k');
    expect(aiCoreConfig.bedrockEnabled).toBe(true);
  });

  it('records an unrecognised BEDROCK_ENABLED for the start-up check', () => {
    process.env.BEDROCK_ENABLED = 'yes please';
    expect(aiCoreConfig.bedrockEnabled).toBe(false);
    expect(envProblems().get('BEDROCK_ENABLED')).toMatch(/not a boolean/);
  });

  it('REGRESSION: a blank-entries chain means "every configured provider", not "none"', () => {
    process.env.AI_FAILOVER_PROVIDERS = ' , ';
    expect(aiCoreConfig.failoverProviders).toEqual([]);
  });
});
