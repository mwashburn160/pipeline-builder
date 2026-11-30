// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The env-driven infrastructure loaders: defaults when unset, typed overrides
 * when set — plus the registry-addressed service client.
 */

import { jest, describe, it, expect, afterEach, beforeEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const {
  loadAWSConfig,
  loadDatabaseConfig,
  loadDockerConfig,
  loadObservabilityConfig,
  loadPluginBuildConfig,
  loadRegistryConfig,
} = await import('../src/config/infrastructure-config.js');
const { createServiceClient } = await import('../src/config/service-client.js');
const { InternalHttpClient } = await import('@pipeline-builder/api-core');

const touched = new Set<string>();
function setEnv(vars: Record<string, string>): void {
  for (const [k, v] of Object.entries(vars)) {
    touched.add(k);
    process.env[k] = v;
  }
}

afterEach(() => {
  for (const k of touched) delete process.env[k];
  touched.clear();
});

describe('infrastructure config loaders', () => {
  it('fall back to their defaults when nothing is set', () => {
    expect(loadPluginBuildConfig()).toEqual({
      // PER-CLASS baselines for the per-org in-flight build cap. 5 and 8 rather
      // than the ladder's lower rows (standard 1/2/3, flexible 3/4/6) because
      // three in flight is too tight for a real working set — and a build that
      // waits out PLUGIN_ORG_SLOT_MAX_WAIT_MS fails terminally, not merely late.
      // Flexible is HIGHER so the cheap class keeps headroom on every tier; one
      // shared figure made the two identical below it.
      orgBuildSlots: { standard: 5, flexible: 8 },
      maxAttempts: 2,
      backoffDelayMs: 5_000,
      workerTimeoutMs: 10_000,
      tempDirMaxAgeMs: 14_400_000,
      dlqMaxAttempts: 3,
      dlqBackoffBaseMs: 300_000,
      dlqMaxSize: 20,
    });
    expect(loadDatabaseConfig().postgres).toMatchObject({ host: 'postgres', port: 5_432, database: 'pipeline_builder' });
    expect(loadObservabilityConfig().tracing).toEqual({ enabled: false, endpoint: 'http://localhost:4318/v1/traces' });
    expect(loadDockerConfig()).toMatchObject({ timeoutMs: 900_000, buildkitAddr: 'unix:///run/buildkit/buildkitd.sock' });
    const aws = loadAWSConfig();
    expect(aws).not.toHaveProperty('lambda');
    expect(aws.codeBuild).toEqual({ computeType: 'SMALL' });
    expect(aws.network).toBeUndefined();
  });

  it('parse typed overrides from the environment', () => {
    setEnv({
      PLUGIN_ORG_BUILD_SLOTS_STANDARD: '4',
      DB_PORT: '6432',
      DATABASE: 'pb_test',
      OTEL_TRACING_ENABLED: 'true',
      DOCKER_BUILD_TIMEOUT_MS: '1000',
      CODEBUILD_COMPUTE_TYPE: 'large',
    });
    // `PLUGIN_BUILD_CONCURRENCY` used to be asserted here. It is GONE: it was
    // read and then discarded while the docs still called it the default for
    // every tier's worker, so an operator could set it to 1, believe the service
    // built one plugin at a time, and be running four. The per-tier figures live
    // in the build catalog now; this row carries the per-class ORG baselines.
    expect(loadPluginBuildConfig().orgBuildSlots.standard).toBe(4);
    expect(loadDatabaseConfig().postgres).toMatchObject({ port: 6432, database: 'pb_test' });
    expect(loadObservabilityConfig().tracing.enabled).toBe(true);
    expect(loadDockerConfig().timeoutMs).toBe(1000);
    const aws = loadAWSConfig();
    expect(aws.codeBuild.computeType).toBe('LARGE');
  });
});

describe('registry config', () => {
  const REGISTRY_ENV = ['IMAGE_REGISTRY_PORT', 'IMAGE_REGISTRY_PULL_PORT', 'IMAGE_REGISTRY_PULL_HOST', 'PLATFORM_BASE_URL', 'ALLOW_INCLUSTER_PULL_HOST'];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => { for (const k of REGISTRY_ENV) { saved[k] = process.env[k]; delete process.env[k]; } });
  afterEach(() => { for (const k of REGISTRY_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  it('defaults the in-cluster pull host guard to ON', () => {
    expect(loadRegistryConfig()).toMatchObject({ port: 5_000, pullPort: 5_000, allowInClusterPullHost: false });
  });

  it('reads ALLOW_INCLUSTER_PULL_HOST', () => {
    setEnv({ ALLOW_INCLUSTER_PULL_HOST: 'true' });
    expect(loadRegistryConfig().allowInClusterPullHost).toBe(true);
  });

  it('rejects a pull port that is not a TCP port instead of silently using the in-cluster port', () => {
    setEnv({ PLATFORM_BASE_URL: 'https://app.example.com', IMAGE_REGISTRY_PULL_PORT: '44x3' });
    expect(() => loadRegistryConfig()).toThrow('Invalid environment variable IMAGE_REGISTRY_PULL_PORT="44x3" is not an integer');
  });

  it('rejects an out-of-range registry port', () => {
    setEnv({ IMAGE_REGISTRY_PORT: '70000' });
    expect(() => loadRegistryConfig()).toThrow('Invalid environment variable IMAGE_REGISTRY_PORT="70000" is outside the allowed range 1..65535');
  });

  it('derives the pull port from PLATFORM_BASE_URL when unset', () => {
    setEnv({ PLATFORM_BASE_URL: 'https://app.example.com' });
    expect(loadRegistryConfig()).toMatchObject({ pullHost: 'app.example.com', pullPort: 443 });
  });
});

describe('AWS config', () => {
  const NET_ENV = ['PIPELINE_VPC_ID', 'PIPELINE_SUBNET_IDS', 'PIPELINE_SECURITY_GROUP_IDS', 'CODEBUILD_COMPUTE_TYPE'];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => { for (const k of NET_ENV) { saved[k] = process.env[k]; delete process.env[k]; } });
  afterEach(() => { for (const k of NET_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  it('has no deployment-wide network when nothing is set', () => {
    expect(loadAWSConfig().network).toBeUndefined();
  });

  it('builds the subnetIds network from the env', () => {
    setEnv({ PIPELINE_VPC_ID: 'vpc-abc', PIPELINE_SUBNET_IDS: 'subnet-1, subnet-2 ,', PIPELINE_SECURITY_GROUP_IDS: 'sg-1' });
    expect(loadAWSConfig().network).toEqual({
      type: 'subnetIds',
      options: { vpcId: 'vpc-abc', subnetIds: ['subnet-1', 'subnet-2'], securityGroupIds: ['sg-1'] },
    });
  });

  it('refuses a VPC without subnets (CodeBuild would silently run outside the VPC)', () => {
    setEnv({ PIPELINE_VPC_ID: 'vpc-abc' });
    expect(() => loadAWSConfig()).toThrow(/PIPELINE_SUBNET_IDS is missing/);
  });

  it('refuses subnets without a VPC', () => {
    setEnv({ PIPELINE_SUBNET_IDS: 'subnet-1' });
    expect(() => loadAWSConfig()).toThrow(/PIPELINE_VPC_ID is missing/);
  });

  it('refuses security groups without the VPC network', () => {
    setEnv({ PIPELINE_SECURITY_GROUP_IDS: 'sg-1' });
    expect(() => loadAWSConfig()).toThrow(/PIPELINE_SECURITY_GROUP_IDS is set/);
  });

  it('accepts AWS\'s BUILD_GENERAL1_* compute spelling and stores ours', () => {
    setEnv({ CODEBUILD_COMPUTE_TYPE: 'BUILD_GENERAL1_MEDIUM' });
    expect(loadAWSConfig().codeBuild.computeType).toBe('MEDIUM');
  });

  it('rejects an unknown compute type instead of building on SMALL', () => {
    setEnv({ CODEBUILD_COMPUTE_TYPE: 'HUGE' });
    expect(() => loadAWSConfig()).toThrow(/CODEBUILD_COMPUTE_TYPE must be/);
  });
});

describe('docker config', () => {
  it('reads DOCKER_BUILD_TEMP_ROOT, defaulting to <cwd>/tmp', () => {
    expect(loadDockerConfig().tempRoot).toBe(`${process.cwd()}/tmp`);
    setEnv({ DOCKER_BUILD_TEMP_ROOT: '/data/plugins' });
    expect(loadDockerConfig().tempRoot).toBe('/data/plugins');
  });
});

describe('createServiceClient', () => {
  it('builds an internal client for the named service', () => {
    setEnv({ MESSAGE_SERVICE_HOST: 'message.internal', MESSAGE_SERVICE_PORT: '8080' });
    expect(createServiceClient('message')).toBeInstanceOf(InternalHttpClient);
  });
});
