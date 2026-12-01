// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline service's own configuration, in one place.
 *
 * Every field is a GETTER that reads the environment on access, so each caller
 * keeps the read timing it had: a module-level `const X = config.foo` still
 * reads at import, and a per-call read still reads per call (which is what lets
 * a suite set `process.env` between cases). Every read is a LITERAL envInt /
 * envBool call so the env-documented guard sees it.
 *
 * Not here: the runner settings (`runners/vocabulary.ts` `runnerSettings`),
 * which take an injectable env object so the runner suites can drive them
 * without touching `process.env`.
 */

import { envBool, envInt } from '@pipeline-builder/api-core';

/** Default for `PIPELINE_EXEC_IDEMPOTENCY_WINDOW_SECONDS`. */
const DEFAULT_EXEC_IDEMPOTENCY_WINDOW_SECONDS = 10;

export interface PipelineServiceConfig {
  scorecard: {
    /** Cap on pipelines scored per org-wide roll-up. */
    readonly maxPipelines: number;
    /** Max concurrent per-pipeline computes in a roll-up. */
    readonly concurrency: number;
    /** How long (seconds) an org-wide roll-up is served from cache. */
    readonly cacheSeconds: number;
  };
  generate: {
    /** Per-org AI generation / repository analysis requests per minute. */
    readonly rateLimitPerMin: number;
    /**
     * Tokens a declared context window keeps free for the generated answer (at
     * most a quarter of the window); the prompt is fitted to the rest.
     */
    readonly answerReserveTokens: number;
  };
  pluginService: {
    /** Timeout (ms) for this service's calls into the plugin service. */
    readonly timeoutMs: number;
  };
  gitAnalysis: {
    /** Per-attempt timeout (ms) of one Git provider API call. */
    readonly timeoutMs: number;
    /** Extra attempts after the first on a network error, timeout or 5xx. */
    readonly retries: number;
  };
  execution: {
    /** Server-side double-submit window (seconds) for the CodePipeline trigger. */
    readonly idempotencyWindowSeconds: number;
  };
  remediation: {
    /** The deployment's plugin-remediation knob (only the literal `false` turns it off). */
    readonly enabled: boolean;
    /** The leader-locked rollout worker. */
    rollout: {
      readonly intervalMs: number;
      readonly startupDelayMs: number;
      readonly lockTtlMs: number;
      /** Retry an unhealthy-runner skip at most this often. */
      readonly runnerRetryMs: number;
      /** Stop retrying unhealthy-runner skips after this long. */
      readonly runnerRetryMaxAgeMs: number;
      /** Retry a move's redeploy that did not start at most this often. */
      readonly redeployRetryMs: number;
      /** Redeploy attempts of one move (the move's own included) before it ends `failed`. */
      readonly redeployMaxAttempts: number;
    };
  };
}

export const config: PipelineServiceConfig = {
  scorecard: {
    get maxPipelines() { return envInt('ORG_SCORECARD_MAX_PIPELINES', 50, { min: 1 }); },
    get concurrency() { return envInt('ORG_SCORECARD_CONCURRENCY', 4, { min: 1 }); },
    get cacheSeconds() { return envInt('ORG_SCORECARD_CACHE_SECONDS', 300, { min: 1 }); },
  },
  generate: {
    get rateLimitPerMin() { return envInt('PIPELINE_GENERATE_RATE_LIMIT_PER_MIN', 20, { min: 1 }); },
    get answerReserveTokens() { return envInt('PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS', 4096, { min: 256 }); },
  },
  pluginService: {
    // 30s: these calls are sometimes slow because plugin upload responses
    // include build queue results.
    get timeoutMs() { return envInt('PIPELINE_PLUGIN_SERVICE_TIMEOUT_MS', 30000, { min: 1 }); },
  },
  gitAnalysis: {
    get timeoutMs() { return envInt('PIPELINE_GIT_HTTP_TIMEOUT_MS', 5000, { min: 500 }); },
    get retries() { return envInt('PIPELINE_GIT_HTTP_RETRIES', 2, { min: 0, max: 5 }); },
  },
  execution: {
    // Below 1 is the default rather than a clamp to 1: a window of 0 (or a
    // negative) is a typo, and the default is the safe double-submit guard.
    get idempotencyWindowSeconds() {
      const n = envInt('PIPELINE_EXEC_IDEMPOTENCY_WINDOW_SECONDS', DEFAULT_EXEC_IDEMPOTENCY_WINDOW_SECONDS);
      return n >= 1 ? n : DEFAULT_EXEC_IDEMPOTENCY_WINDOW_SECONDS;
    },
  },
  remediation: {
    get enabled() { return envBool('PLUGIN_REMEDIATION_ENABLED', true); },
    rollout: {
      get intervalMs() { return envInt('PLUGIN_REMEDIATION_ROLLOUT_INTERVAL_MS', 60_000, { min: 1_000 }); },
      get startupDelayMs() { return envInt('PLUGIN_REMEDIATION_ROLLOUT_STARTUP_DELAY_MS', 15_000, { min: 0 }); },
      // A CRASH-RECOVERY window: withLeaderLock heartbeats while a tick runs.
      get lockTtlMs() { return envInt('PLUGIN_REMEDIATION_ROLLOUT_LOCK_TTL_MS', 5 * 60_000, { min: 1_000 }); },
      get runnerRetryMs() { return envInt('PLUGIN_REMEDIATION_RUNNER_RETRY_MS', 3_600_000, { min: 60_000 }); },
      get runnerRetryMaxAgeMs() { return envInt('PLUGIN_REMEDIATION_RUNNER_RETRY_MAX_AGE_MS', 7 * 86_400_000, { min: 3_600_000 }); },
      // At least a minute: past the start path's duplicate window, so a retry is never deduplicated away.
      get redeployRetryMs() { return envInt('PLUGIN_REMEDIATION_REDEPLOY_RETRY_MS', 10 * 60_000, { min: 60_000 }); },
      get redeployMaxAttempts() { return envInt('PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS', 6, { min: 1, max: 50 }); },
    },
  },
};
