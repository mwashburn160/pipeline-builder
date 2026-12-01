// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import path from 'path';
import { DEFAULT_DB_HOST, DEFAULT_DB_PORT, DEFAULT_IMAGE_REGISTRY_HTTP, envBool, envInt, envIntStrict, envList, envStr, normalizeComputeType } from '@pipeline-builder/api-core';
import type { AWSConfig, BuildConfig, DatabaseConfig, ObservabilityConfig, PluginBuildConfig, RegistryConfig } from './config-types.js';
import type { NetworkConfig } from '../core/network-types.js';

/**
 * Load Docker registry configuration from environment variables.
 *
 * Environment variables:
 * - `IMAGE_REGISTRY_HOST` — Registry hostname (default: `'registry'`)
 * - `IMAGE_REGISTRY_PORT` — Registry port (default: `5000`)
 * - `IMAGE_REGISTRY_PULL_HOST` — Host an out-of-cluster client (CodeBuild)
 *   uses to pull plugin images. When unset, derived from `PLATFORM_BASE_URL`'s
 *   host (the public endpoint CodeBuild can resolve), then `IMAGE_REGISTRY_HOST`.
 * - `IMAGE_REGISTRY_PULL_PORT` — Port for the above. When unset, derived from
 *   `PLATFORM_BASE_URL`'s port, then `IMAGE_REGISTRY_PORT`.
 * - `DOCKER_NETWORK` — Docker network for build/push (default: `''`)
 * - `IMAGE_REGISTRY_HTTP` — Use plain HTTP instead of HTTPS (default: `true`,
 *   the in-cluster registry has no TLS).
 * - `ALLOW_INCLUSTER_PULL_HOST` — Let a synthesized CodeBuild image URI name an
 *   in-cluster/local registry host (default: `false`; for CodeBuild in a VPC
 *   whose private DNS resolves it).
 *
 * Both ports are validated: a value that is not a TCP port (1-65535) throws
 * instead of silently becoming the default — a typo'd pull port would bake an
 * image URI CodeBuild cannot pull from into every synthesized pipeline.
 *
 * @returns Registry configuration
 */
export function loadRegistryConfig(): RegistryConfig {
  const host = envStr('IMAGE_REGISTRY_HOST', 'registry');
  const port = envPort('IMAGE_REGISTRY_PORT', 5_000);
  // When no explicit pull host is set, derive it from PLATFORM_BASE_URL — the
  // public platform endpoint an out-of-cluster client (AWS CodeBuild) can
  // resolve, unlike the in-cluster `registry` ClusterIP. Only falls back to the
  // in-cluster host when PLATFORM_BASE_URL is unset/unparseable (e.g. local).
  const platform = parsePlatformBaseUrl(envStr('PLATFORM_BASE_URL', ''));
  return {
    host,
    port,
    pullHost: envStr('IMAGE_REGISTRY_PULL_HOST', platform?.host || host),
    pullPort: envPort('IMAGE_REGISTRY_PULL_PORT', platform?.port ?? port),
    network: envStr('DOCKER_NETWORK', ''),
    http: envBool('IMAGE_REGISTRY_HTTP', DEFAULT_IMAGE_REGISTRY_HTTP),
    allowInClusterPullHost: envBool('ALLOW_INCLUSTER_PULL_HOST', false),
  };
}

/**
 * A TCP port env var (1-65535), through api-core's strict reader: unset / blank
 * → `def`; anything else throws naming the variable — see {@link loadRegistryConfig}.
 */
function envPort(name: string, def: number): number {
  return envIntStrict(name, def, { min: 1, max: 65_535 });
}

/**
 * The deployment-wide VPC every synthesized pipeline's CodeBuild joins (the EC2
 * "internal" / inside-AWS-only mode), or undefined when it is not configured —
 * public/default deployments run CodeBuild in the AWS-managed network.
 *
 * Environment variables (set on the pipeline service in internal mode):
 * - `PIPELINE_VPC_ID` — VPC the CodeBuild projects join
 * - `PIPELINE_SUBNET_IDS` — comma-separated private subnet IDs
 * - `PIPELINE_SECURITY_GROUP_IDS` — comma-separated security group IDs (optional)
 *
 * The VPC and the subnets are required TOGETHER: one without the other throws.
 * Ignoring a half-set pair (as this once did) silently synthesized pipelines
 * whose CodeBuild ran OUTSIDE the VPC and could not reach the private gateway.
 * Security groups without a VPC throw for the same reason.
 */
export function loadPipelineNetworkConfig(): NetworkConfig | undefined {
  const vpcId = envStr('PIPELINE_VPC_ID', '').trim();
  const subnetIds = envList('PIPELINE_SUBNET_IDS');
  const securityGroupIds = envList('PIPELINE_SECURITY_GROUP_IDS');
  if (!vpcId && subnetIds.length === 0) {
    if (securityGroupIds.length > 0) {
      throw new Error('PIPELINE_SECURITY_GROUP_IDS is set but PIPELINE_VPC_ID and PIPELINE_SUBNET_IDS are not — set all of the VPC network or none of it');
    }
    return undefined;
  }
  if (!vpcId || subnetIds.length === 0) {
    throw new Error(
      `PIPELINE_VPC_ID and PIPELINE_SUBNET_IDS are required together (${vpcId ? 'PIPELINE_SUBNET_IDS' : 'PIPELINE_VPC_ID'} is missing) — `
      + 'with only one set, CodeBuild would run outside the VPC',
    );
  }
  return {
    type: 'subnetIds',
    options: {
      vpcId,
      subnetIds,
      ...(securityGroupIds.length > 0 && { securityGroupIds }),
    },
  };
}

/** Extract host + port from PLATFORM_BASE_URL (e.g. `https://pipeline-builder.com`
 *  → `{ host: 'pipeline-builder.com', port: 443 }`). Returns null when the value
 *  is unset or not a valid URL. Exported so the CLI (pipeline-manager) derives
 *  the registry pull target with the SAME parsing, instead of duplicating it. */
export function parsePlatformBaseUrl(raw?: string): { host: string; port: number } | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    // A scheme-less value like `host:8443` parses with a custom protocol and an
    // EMPTY hostname — reject it so callers fall back rather than derive a
    // host-less endpoint.
    if (!u.hostname) return null;
    const port = u.port ? parseInt(u.port, 10) : (u.protocol === 'https:' ? 443 : 80);
    return { host: u.hostname, port };
  } catch {
    return null;
  }
}

/**
 * Load plugin build queue configuration.
 *
 * Environment variables:
 * - `PLUGIN_BUILD_CONCURRENCY` — Max concurrent plugin builds (default: `1`)
 */
export function loadPluginBuildConfig(): PluginBuildConfig {
  return {
    // Baselines the tier ladder raises, never a ceiling (see PluginBuildConfig).
    // Flexible sits ABOVE standard so the cheap class keeps real headroom on
    // every tier; one shared figure made the two identical below it.
    orgBuildSlots: {
      standard: envInt('PLUGIN_ORG_BUILD_SLOTS_STANDARD', 5, { min: 1 }),
      flexible: envInt('PLUGIN_ORG_BUILD_SLOTS_FLEXIBLE', 8, { min: 1 }),
    },
    maxAttempts: envInt('PLUGIN_BUILD_MAX_ATTEMPTS', 2),
    backoffDelayMs: envInt('PLUGIN_BUILD_BACKOFF_DELAY_MS', 5_000),
    workerTimeoutMs: envInt('PLUGIN_BUILD_WORKER_TIMEOUT_MS', 10_000),
    tempDirMaxAgeMs: envInt('TEMP_DIR_MAX_AGE_MS', 14_400_000),
    dlqMaxAttempts: envInt('PLUGIN_DLQ_MAX_ATTEMPTS', 3),
    dlqBackoffBaseMs: envInt('PLUGIN_DLQ_BACKOFF_BASE_MS', 300_000),
    dlqMaxSize: envInt('PLUGIN_DLQ_MAX_SIZE', 20),
  };
}

export function loadDatabaseConfig(): DatabaseConfig {
  return {
    postgres: {
      host: envStr('DB_HOST', DEFAULT_DB_HOST),
      port: envInt('DB_PORT', DEFAULT_DB_PORT),
      database: envStr('DATABASE', 'pipeline_builder'),
      user: envStr('DB_USER', 'postgres'),
      password: envStr('DB_PASSWORD', ''),
    },
    drizzle: {
      maxPoolSize: envInt('DRIZZLE_MAX_POOL_SIZE', 20),
      idleTimeoutMillis: envInt('DRIZZLE_IDLE_TIMEOUT_MS', 30_000),
      connectionTimeoutMillis: envInt('DRIZZLE_CONNECTION_TIMEOUT_MS', 10_000),
    },
  };
}

export function loadObservabilityConfig(): ObservabilityConfig {
  return {
    logLevel: envStr('LOG_LEVEL', 'info'),
    logFormat: envStr('LOG_FORMAT', 'json'),
    serviceName: envStr('SERVICE_NAME', 'api'),
    tracing: {
      enabled: envBool('OTEL_TRACING_ENABLED', false),
      endpoint: envStr('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://localhost:4318/v1/traces'),
    },
  };
}

/**
 * Load plugin build configuration. Builds run against a rootless `moby/buildkit`
 * sidecar — see `BUILDKIT_HOST`.
 *
 * Environment variables:
 * - `DOCKER_BUILD_TEMP_ROOT` — Temp directory for build contexts (default: `<cwd>/tmp`)
 * - `DOCKER_BUILD_TIMEOUT_MS` — Build timeout in milliseconds (default: `900000` / 15 min)
 * - `DOCKER_PUSH_TIMEOUT_MS` — Push timeout in milliseconds (default: `300000` / 5 min)
 * - `BUILDKIT_HOST` — buildctl `--addr` value for the buildkitd sidecar
 *   (default: `unix:///run/buildkit/buildkitd.sock`)
 * - `PLUGIN_SIGNING_PUBLIC_KEY_FILE` — PEM public key plugin images are verified
 *   against (default: `/etc/pipeline-builder/plugin-signing/plugin-signing.pub`)
 */
export function loadDockerConfig(): BuildConfig {
  return {
    tempRoot: envStr('DOCKER_BUILD_TEMP_ROOT', path.join(process.cwd(), 'tmp')),
    timeoutMs: envInt('DOCKER_BUILD_TIMEOUT_MS', 900_000),
    pushTimeoutMs: envInt('DOCKER_PUSH_TIMEOUT_MS', 300_000),
    buildkitAddr: envStr('BUILDKIT_HOST', 'unix:///run/buildkit/buildkitd.sock'),
    signingPublicKeyFile: envStr('PLUGIN_SIGNING_PUBLIC_KEY_FILE', '/etc/pipeline-builder/plugin-signing/plugin-signing.pub'),
  };
}

/**
 * Load AWS infrastructure configuration from environment variables.
 *
 * Environment variables:
 * - `LOG_GROUP_NAME` — CloudWatch log group (default: `'/pipeline-builder/logs'`)
 * - `CODEBUILD_COMPUTE_TYPE` — CodeBuild compute type (default: `'SMALL'`):
 *   `SMALL`/`MEDIUM`/`LARGE`/`X2_LARGE` or AWS's `BUILD_GENERAL1_*` spelling,
 *   stored as ours. Anything else throws (it used to warn and build on SMALL).
 * - `PIPELINE_VPC_ID` / `PIPELINE_SUBNET_IDS` / `PIPELINE_SECURITY_GROUP_IDS` —
 *   see {@link loadPipelineNetworkConfig}.
 *
 * @returns AWS infrastructure configuration
 */
export function loadAWSConfig(): AWSConfig {
  const rawComputeType = envStr('CODEBUILD_COMPUTE_TYPE', 'SMALL').trim();
  const computeType = normalizeComputeType(rawComputeType);
  if (!computeType) {
    throw new Error(`CODEBUILD_COMPUTE_TYPE must be SMALL, MEDIUM, LARGE or X2_LARGE (got "${rawComputeType}")`);
  }
  return {
    logging: {
      groupName: envStr('LOG_GROUP_NAME', '/pipeline-builder/logs'),
    },

    codeBuild: {
      computeType,
    },

    network: loadPipelineNetworkConfig(),
  };
}
