// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The access-token lifetime is platform's alone (it is the only service that
 * signs user tokens), so its range check lives here: `JWT_EXPIRES_IN` and every
 * `JWT_EXPIRES_IN_<TIER>` override must be 60–86400 seconds. A value outside it
 * is recorded, so startServer's `assertEnvValid` refuses the boot naming it.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';

type ApiCore = typeof import('@pipeline-builder/api-core');
let config: typeof import('../src/config/index.js')['config'];
let envProblems: ApiCore['envProblems'];

const SET = { JWT_EXPIRES_IN: '86401', JWT_EXPIRES_IN_PRO: '30', JWT_EXPIRES_IN_TEAM: '1800' } as const;
const saved = Object.fromEntries(Object.keys(SET).map((k) => [k, process.env[k]]));
afterAll(() => {
  for (const k of Object.keys(SET)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

beforeAll(async () => {
  process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
  process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
  for (const [k, v] of Object.entries(SET)) process.env[k] = v;
  const apiCore = await import('@pipeline-builder/api-core');
  apiCore.resetEnvProblems();
  envProblems = apiCore.envProblems;
  ({ config } = await import('../src/config/index.js'));
});

describe('access-token lifetime range', () => {
  it('refuses a lifetime over 24 hours and a tier override under a minute', () => {
    void config.auth.jwt.expiresIn;
    void config.auth.jwt.tierExpiresIn;
    const problems = envProblems();
    expect(problems.has('JWT_EXPIRES_IN')).toBe(true);
    expect(problems.has('JWT_EXPIRES_IN_PRO')).toBe(true);
    expect(problems.has('JWT_EXPIRES_IN_TEAM')).toBe(false);
    expect(config.auth.jwt.tierExpiresIn.team).toBe(1800);
  });
});
