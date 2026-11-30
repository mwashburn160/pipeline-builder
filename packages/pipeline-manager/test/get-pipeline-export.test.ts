// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pipeline get --output pipeline.json` is THE export a `deploy --local-spec`
 * deploys from, so it carries the pipeline's identity block (id + the names it
 * deploys as at export time) that the local-spec deploy checks against.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Option } from 'commander';

const mockCreateAuthenticatedClient = jest.fn();
const mockOutputData = jest.fn();

jest.unstable_mockModule('../src/utils/output-utils.js', () => ({
  __esModule: true,
  printSuccess: jest.fn(),
  printWarning: jest.fn(),
  printInfo: jest.fn(),
  printError: jest.fn(),
  printKeyValue: jest.fn(),
  printSection: jest.fn(),
  printDebug: jest.fn(),
  outputData: mockOutputData,
}));
jest.unstable_mockModule('../src/utils/command-utils.js', () => ({
  __esModule: true,
  printCommandHeader: () => 'EXEC-TEST',
  printExecutionSummary: jest.fn(),
  printSslWarning: jest.fn(),
  validateEntityId: (id: string) => id,
  createAuthenticatedClient: mockCreateAuthenticatedClient,
  withSslOptions: (cmd: unknown) => cmd,
  formatOption: (formats: string[], d: string) => new Option('-f, --format <format>').choices(formats).default(d),
}));

const { Command } = await import('commander');
const { getPipeline } = await import('../src/commands/get-pipeline.js');
const { defaultPipelineName, pipelineStackName } = await import('../src/config/cli.constants.js');

const PIPELINE = { id: 'pipe-1', project: 'web', organization: 'acme', props: { project: 'web', organization: 'acme' } };

beforeEach(() => {
  jest.clearAllMocks();
  mockCreateAuthenticatedClient.mockReturnValue({
    getConfig: () => ({ api: { pipelineUrl: '/api/pipelines' } }),
    get: jest.fn<() => Promise<unknown>>().mockResolvedValue({ success: true, data: { pipeline: PIPELINE } }),
  });
});

describe('pipeline get', () => {
  it('writes the pipeline with its identity block', async () => {
    const program = new Command();
    program.exitOverride();
    getPipeline(program.command('pipeline'));
    await program.parseAsync(['node', 'pm', 'pipeline', 'get', '--id', 'pipe-1', '--output', 'pipeline.json']);
    expect(mockOutputData).toHaveBeenCalledWith(
      {
        ...PIPELINE,
        identity: { pipelineId: 'pipe-1', pipelineName: defaultPipelineName('acme', 'web'), stackName: pipelineStackName('web', 'acme') },
      },
      expect.objectContaining({ file: 'pipeline.json' }),
    );
  });
});
