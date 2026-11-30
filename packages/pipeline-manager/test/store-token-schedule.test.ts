// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `store-token --schedule` validates the rotation schedule BEFORE anything is
 * written: an invalid `--cron` / `TOKEN_RENEW_SCHEDULE` used to surface only
 * after the key was minted, stored and its predecessor retired, leaving a
 * stored credential with no rotation stack. A dry run therefore refuses it too.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { Command } from 'commander';

const { storeToken } = await import('../src/commands/store-token.js');

const saved = process.env.TOKEN_RENEW_SCHEDULE;

beforeEach(() => {
  delete process.env.TOKEN_RENEW_SCHEDULE;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (saved === undefined) delete process.env.TOKEN_RENEW_SCHEDULE; else process.env.TOKEN_RENEW_SCHEDULE = saved;
});

function run(args: string[]): Promise<unknown> {
  const program = new Command();
  program.exitOverride();
  storeToken(program);
  return program.parseAsync(['store-token', '--region', 'us-east-1', '--dry-run', ...args], { from: 'user' });
}

describe('store-token rotation schedule', () => {
  it('refuses an invalid --cron before any write (even on a dry run)', async () => {
    await expect(run(['--schedule', '--cron', '* * * * *'])).rejects.toThrow(/minimum is 15/);
  });

  it('refuses an invalid TOKEN_RENEW_SCHEDULE the same way', async () => {
    process.env.TOKEN_RENEW_SCHEDULE = 'not a cron';
    await expect(run(['--schedule'])).rejects.toThrow(/5-field cron/);
  });

  it('accepts the default schedule', async () => {
    await expect(run(['--schedule'])).resolves.toBeDefined();
  });

  it('ignores the schedule without --schedule', async () => {
    process.env.TOKEN_RENEW_SCHEDULE = 'not a cron';
    await expect(run([])).resolves.toBeDefined();
  });
});
