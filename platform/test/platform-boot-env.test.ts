// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * platform has its own entrypoint (not api-server's startServer), so it must
 * run the same start-up check: an environment variable api-core's readers
 * could not honour as written refuses the boot — the port never opens and the
 * process exits non-zero — instead of serving on the silent fallback.
 * Separate file because the entrypoint can only be booted once per registry.
 */

import { describe, it, expect, afterAll } from '@jest/globals';
import { envInt, resetEnvProblems } from '@pipeline-builder/api-core';
import { bootPlatform, waitFor, type PlatformBoot } from './helpers/platform-boot.js';

const NAME = 'PLATFORM_TEST_GARBAGE_TIMEOUT_MS';
let boot: PlatformBoot;

afterAll(() => {
  boot?.cleanup();
  delete process.env[NAME];
  resetEnvProblems();
});

describe('platform start-up refuses an invalid environment', () => {
  it('exits 1 without listening when a reader recorded a bad value', async () => {
    resetEnvProblems();
    process.env[NAME] = '5s';
    envInt(NAME, 1000); // what a config module does at import: falls back and records

    boot = await bootPlatform();
    await waitFor(() => boot.exit.mock.calls.length > 0);

    expect(boot.exit).toHaveBeenCalledWith(1);
    expect(boot.server()).toBeUndefined();
  });
});
