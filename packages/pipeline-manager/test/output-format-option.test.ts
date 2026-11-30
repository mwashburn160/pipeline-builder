// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `--format` accepts only the formats the command can render (the
 * OUTPUT_FORMATS catalog). An unknown one (`--format xml`) used to fall
 * through outputData's `default:` and print JSON as if it had been asked for.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { Command } from 'commander';

const { getPlugin } = await import('../src/commands/get-plugin.js');
const { getPipeline } = await import('../src/commands/get-pipeline.js');
const { listPlugins } = await import('../src/commands/list-plugins.js');
const { listPipelines } = await import('../src/commands/list-pipelines.js');
const { OUTPUT_FORMATS } = await import('../src/config/cli.constants.js');

function program(register: (p: Command) => void): Command {
  const p = new Command();
  p.exitOverride();
  p.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  register(p);
  for (const c of p.commands) { c.exitOverride(); c.configureOutput({ writeErr: () => {}, writeOut: () => {} }); }
  return p;
}

describe('--format', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each([
    ['get', getPlugin],
    ['get', getPipeline],
    ['list', listPlugins],
    ['list', listPipelines],
  ] as const)('%s refuses an unknown format before running', async (verb, register) => {
    const args = verb === 'get' ? ['get', '--id', 'x', '--format', 'xml'] : ['list', '--format', 'xml'];
    await expect(program(register).parseAsync(args, { from: 'user' })).rejects.toMatchObject({ code: 'commander.invalidArgument' });
  });

  it('is the one catalog the output renderer knows', () => {
    expect([...OUTPUT_FORMATS]).toEqual(['table', 'json', 'yaml', 'csv']);
  });
});
