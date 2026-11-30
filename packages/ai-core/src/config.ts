// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ai-core's configuration, in one typed object.
 *
 * The limits are read ONCE when this module is first evaluated (the same timing
 * as the module-level constants they replace; `AI_REQUEST_TIMEOUT_MS`,
 * `AI_MAX_OUTPUT_TOKENS` and `AI_MAX_RETRIES` remain exported as aliases).
 * The getters are read on every access: the failover chain and the provider
 * settings are consulted per call / per registry build, and tests change them
 * between cases.
 */

import { envBool, envInt, envList, envStr } from '@pipeline-builder/api-core';

export interface AiCoreConfig {
  /** Wall-clock bound on one AI call, retries included, ms (`AI_REQUEST_TIMEOUT_MS`). */
  readonly requestTimeoutMs: number;
  /** Platform-wide output-token ceiling per model call (`AI_MAX_OUTPUT_TOKENS`). */
  readonly maxOutputTokens: number;
  /** SDK-level retries on the same provider (`AI_MAX_RETRIES`). */
  readonly maxRetries: number;
  /** Provider failover chain, in order; empty = every configured provider (`AI_FAILOVER_PROVIDERS`, comma-separated). */
  readonly failoverProviders: readonly string[];
  /** Base URL of the self-hosted OpenAI-compatible endpoint; `''` = not configured (`OPENAI_COMPATIBLE_BASE_URL`). */
  readonly openAiCompatibleBaseUrl: string;
  /** Key sent to that endpoint; `''` sends a placeholder (`OPENAI_COMPATIBLE_API_KEY`). Secret. */
  readonly openAiCompatibleApiKey: string;
  /** The self-hosted model's context window in tokens; 0 = not declared (`OPENAI_COMPATIBLE_CONTEXT_TOKENS`).
   *  Must match the server's own window (Ollama `num_ctx`). With it, generation
   *  fits its prompt to the window and names an overflow for what it is. */
  readonly openAiCompatibleContextTokens: number;
  /** Advertise Bedrock on an EC2 instance profile, which has no env marker (`BEDROCK_ENABLED`). */
  readonly bedrockEnabled: boolean;
}

export const aiCoreConfig: AiCoreConfig = {
  requestTimeoutMs: envInt('AI_REQUEST_TIMEOUT_MS', 120_000, { min: 1_000 }),
  maxOutputTokens: envInt('AI_MAX_OUTPUT_TOKENS', 8192, { min: 64 }),
  maxRetries: envInt('AI_MAX_RETRIES', 2, { min: 0, max: 5 }),
  get failoverProviders() { return envList('AI_FAILOVER_PROVIDERS'); },
  get openAiCompatibleBaseUrl() { return envStr('OPENAI_COMPATIBLE_BASE_URL', '').trim(); },
  get openAiCompatibleApiKey() { return envStr('OPENAI_COMPATIBLE_API_KEY', ''); },
  get openAiCompatibleContextTokens() { return envInt('OPENAI_COMPATIBLE_CONTEXT_TOKENS', 0, { min: 0 }); },
  get bedrockEnabled() { return envBool('BEDROCK_ENABLED', false); },
};
