// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /pipelines/validate` — what the console's automatic Check and the CLI's
 * `--dry-run` read: the source reported next to the other problems, the taken
 * slot said in words a person can act on, and the hidden `github-token` secret
 * a token-less GitHub source relies on.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333';

jest.unstable_mockModule('../src/helpers/pipeline-organization.js', () => ({
  pipelineOrganizationOf: async () => 'acme',
  organizationMismatch: () => null,
}));
jest.unstable_mockModule('../src/services/pipeline-registry-service.js', () => ({
  pipelineRegistryService: { findByPipelineId: async () => null, deployInFlight: async () => false },
}));
const mockCheckPlugins = jest.fn<AnyFn>().mockResolvedValue({ refusals: [], warnings: [], unresolved: [] });
jest.unstable_mockModule('../src/helpers/plugin-save-check.js', () => ({
  checkPipelinePlugins: (...a: unknown[]) => mockCheckPlugins(...a),
}));
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  formatContractViolations: (v: unknown[]) => `Pipeline does not meet the contract of ${v.length} plugin step(s)`,
  recordPipelineResolution: async () => undefined,
}));
jest.unstable_mockModule('../src/helpers/toolchain-pin-check.js', () => ({ checkToolchainPin: async () => null }));
jest.unstable_mockModule('../src/helpers/remediation-settings.js', () => ({ electionRefusal: async () => null }));
const mockFindOneBySlot = jest.fn<AnyFn>().mockResolvedValue(null);
jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: { findOneBySlot: (...a: unknown[]) => mockFindOneBySlot(...a), findById: async () => null },
}));

const mockDryRun = jest.fn<AnyFn>().mockResolvedValue({ violations: [] });
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  createComplianceClient: () => ({ dryRunPipeline: mockDryRun, validatePipeline: jest.fn() }),
  getQuotaServiceAuthHeader: () => 'Bearer svc',
  resolveVisibility: () => 'org',
  sendSuccess: (res: any, statusCode: number, data?: unknown) => res.status(statusCode).json({ success: true, data }),
  sendBadRequest: (res: any, message: string, code?: string) => res.status(400).json({ success: false, message, code }),
  validateBody: (req: any) => ({ ok: true, value: req.body }),
  PipelineCreateSchema: {},
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  createAuthenticatedWithOrgRoute: () => [],
  withRoute: (handler: Function) => async (req: any, res: any) => handler({ req, res, ctx: { log: () => undefined, requestId: 'r' }, orgId: 'org-1', userId: 'u-1' }),
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  CoreConstants: { SECRETS_PATH_PREFIX: 'pipeline-builder', secretPath: (orgId: string, name: string) => `pipeline-builder/${orgId}/${name}` },
  replaceNonAlphanumeric: (s: string, r: string) => s.replace(/[^a-zA-Z0-9]/g, r),
  validatePipelineProps: () => [],
  tokenize: () => [],
  describeDeployAttribution: () => ({ deploys: [], warnings: [] }),
  previewStructure: () => ({ stages: [], deploys: [], iam: { roleType: 'default', callerSupplied: false }, plugins: [] }),
  diffStructure: () => ({ unchanged: true }),
  resolvePipelineProps: (p: unknown) => p,
  deployedPipelineNames: (p: { project: string; organization: string }) => ({ pipelineName: `${p.organization}-${p.project}-pipeline`, stackName: `${p.project}-${p.organization}` }),
}));

const { createValidatePipelineRoutes } = await import('../src/routes/validate-pipeline.js');

const quotaService = { check: jest.fn<AnyFn>().mockResolvedValue({ allowed: true, used: 1, limit: 10, remaining: 9, unlimited: false, resetAt: 'x' }) } as any;
const router = createValidatePipelineRoutes(quotaService);
const handler = (router as any).stack.find((l: any) => l.route?.path === '/validate').route.stack.at(-1).handle;

async function validate(props: Record<string, unknown>, query: Record<string, string> = {}) {
  const res: any = { status: jest.fn(() => res), json: jest.fn() };
  await handler({ body: { project: 'app', props }, query, headers: {}, user: {} }, res);
  return (res.json.mock.calls[0][0] as { data: any }).data;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFindOneBySlot.mockResolvedValue(null);
  mockCheckPlugins.mockResolvedValue({ refusals: [], warnings: [], unresolved: [] });
});

describe('POST /pipelines/validate', () => {
  it('reports a codestar source without a connection as a `source` problem, NEXT to the contract problems', async () => {
    mockCheckPlugins.mockResolvedValue({ refusals: [{ path: 'stages[0].steps[0]', step: 's', plugin: 'p', version: '1', missing: ['x'], invalid: [] }], warnings: [] });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app' } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'source', details: expect.objectContaining({ code: 'PIPELINE_SOURCE_INVALID', field: 'synth.source.options.connectionArn' }) }),
      expect.objectContaining({ stage: 'contract' }),
    ]));
  });

  it('reports a plugin reference that resolves to nothing as a `plugin` problem (the deploy would fail on it)', async () => {
    mockCheckPlugins.mockResolvedValue({ refusals: [], warnings: [], unresolved: [{ path: 'stages[0].steps[0]', step: 'build/ghost', plugin: 'ghost', version: '' }] });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual([expect.objectContaining({
      stage: 'plugin',
      message: expect.stringContaining('build/ghost'),
      details: expect.objectContaining({ code: 'PLUGIN_RESOLUTION_FAILED', step: 'build/ghost', plugin: 'ghost' }),
    })]);
  });

  it('a complete codestar source passes', async () => {
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(true);
    expect(data.problems).toEqual([]);
  });

  it('warns that a token-less GitHub source reads the org\'s pipeline-builder/<orgId>/github-token, which the deploy checks, and how to store it', async () => {
    const data = await validate({ synth: { source: { type: 'github', options: { repo: 'acme/app' } }, plugin: { name: 'cdk-synth' } } });
    const warning = data.warnings.find((w: any) => w.stage === 'source');
    expect(warning.message).toContain('pipeline-builder/org-1/github-token');
    expect(warning.message).toContain('pipeline-manager infra store-github-token --region <region>');
    expect(warning.message).toMatch(/deploy checks/);
    // The per-owner option, for the source's owner (lowercased).
    const owned = await validate({ synth: { source: { type: 'github', options: { repo: 'AcmeCorp/app' } }, plugin: { name: 'cdk-synth' } } });
    const ownerWarning = owned.warnings.find((w: any) => w.stage === 'source');
    expect(ownerWarning.message).toContain('pipeline-builder/org-1/github-token/acmecorp');
    expect(ownerWarning.message).toContain('pipeline-manager infra store-github-token --region <region> --owner acmecorp');
  });

  it('says a taken slot in words a person can act on — no ?upsert / CLI flags — with the pipeline to open', async () => {
    mockFindOneBySlot.mockResolvedValue({ id: 'p-9', pipelineName: 'acme-app-pipeline', deletedAt: null, props: { project: 'app' }, project: 'app' });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.slot).toEqual(expect.objectContaining({ taken: true, pipelineId: 'p-9' }));
    const slotWarning = data.warnings.find((w: any) => w.stage === 'name');
    expect(slotWarning).toEqual(expect.objectContaining({ details: expect.objectContaining({ code: 'PIPELINE_ALREADY_EXISTS', pipelineId: 'p-9' }) }));
    expect(slotWarning.message).toContain('already exists');
    expect(slotWarning.message).not.toMatch(/upsert|--/);
  });
});
