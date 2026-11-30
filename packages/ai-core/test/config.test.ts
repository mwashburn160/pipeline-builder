// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** `aiCoreConfig`'s per-access knobs: read from env, defaulted, validated. */

import { afterEach, describe, expect, it } from '@jest/globals';
import { envProblems, resetEnvProblems } from '@pipeline-builder/api-core';
import { aiCoreConfig } from '../src/config.js';
import { modelContextWindow } from '../src/provider-registry.js';

const KEYS = ['AI_FAILOVER_PROVIDERS', 'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_API_KEY', 'BEDROCK_ENABLED', 'OPENAI_COMPATIBLE_CONTEXT_TOKENS'];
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

describe('modelContextWindow', () => {
  it('is unknown until the deployment declares the self-hosted window', () => {
    expect(aiCoreConfig.openAiCompatibleContextTokens).toBe(0);
    expect(modelContextWindow('openai-compatible')).toBeUndefined();
  });

  it('reads OPENAI_COMPATIBLE_CONTEXT_TOKENS for the self-hosted provider only', () => {
    process.env.OPENAI_COMPATIBLE_CONTEXT_TOKENS = '8192';
    expect(modelContextWindow('openai-compatible')).toBe(8192);
    // A hosted provider's window is far beyond any prompt this platform builds.
    expect(modelContextWindow('anthropic')).toBeUndefined();
  });
});
