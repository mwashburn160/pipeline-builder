// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * One per-request platform timeout: config.yml's `api.timeout` (default 30000),
 * read through `httpTimeoutMs()` by every client that does not go through
 * `ApiClient` — here the deploy-session client; create-pat.test.ts drives a
 * whole command and checks every POST carries it.
 */

import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, jest } from '@jest/globals';
import { useTempHome } from './helpers/temp-home.js';

const HOME = useTempHome('pm-http-timeout-');
const CONFIG = join(HOME, 'config.yml');

const { default: axios } = await import('axios');
const { DEFAULT_HTTP_TIMEOUT_MS, httpTimeoutMs } = await import('../src/utils/config-loader.js');
const { DeploySessionClient, defaultSessionHttp } = await import('../src/utils/deploy-session-client.js');

const SESSION = {
  sessionToken: `pb_ds_${'S'.repeat(43)}`,
  expiresAt: '2026-11-25T14:00:00.000Z',
  requestId: 'req-1',
  pipelineId: 'pipe-1',
} as unknown as ConstructorParameters<typeof DeploySessionClient>[0]['session'];

function withConfig(yml: string | undefined): void {
  if (yml === undefined) {
    process.env.CLI_CONFIG_PATH = join(HOME, 'missing.yml');
  } else {
    writeFileSync(CONFIG, yml);
    process.env.CLI_CONFIG_PATH = CONFIG;
  }
}

afterEach(() => { delete process.env.CLI_CONFIG_PATH; jest.restoreAllMocks(); });
afterAll(() => rmSync(HOME, { recursive: true, force: true }));

describe('httpTimeoutMs', () => {
  it('defaults to 30000 when config.yml sets no api.timeout', () => {
    withConfig(undefined);
    expect(DEFAULT_HTTP_TIMEOUT_MS).toBe(30_000);
    expect(httpTimeoutMs()).toBe(30_000);
  });

  it('reads api.timeout from config.yml', () => {
    withConfig('api:\n  timeout: 7000\n');
    expect(httpTimeoutMs()).toBe(7000);
  });

  it.each(['"30s"', '-1', '0', '1.5'])('refuses api.timeout: %s', (bad) => {
    withConfig(`api:\n  timeout: ${bad}\n`);
    expect(() => httpTimeoutMs()).toThrow(/^api\.timeout in config\.yml must be a positive whole number of milliseconds/);
  });
});

describe('deploy-session client', () => {
  it('builds its axios client and reports its config with the configured timeout', () => {
    withConfig('api:\n  timeout: 4321\n');
    const create = jest.spyOn(axios, 'create');
    defaultSessionHttp('https://platform.example.com');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ timeout: 4321 }));
    const client = new DeploySessionClient({ baseUrl: 'https://platform.example.com', session: SESSION, http: { request: async () => ({}) } });
    expect(client.getConfig().api.timeout).toBe(4321);
  });
});
