// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * CORS_ORIGIN entries must be http(s) ORIGINS. One with a path, another scheme or
 * garbage can never match a browser's Origin header, so it used to fail silently
 * as blocked requests; now the list falls back to the frontend URL AND is
 * recorded, so startServer's `assertEnvValid` refuses the boot naming it.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';

const saved = process.env.CORS_ORIGIN;
afterAll(() => { if (saved === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = saved; });

let origin: unknown;
let problems: ReadonlyMap<string, string>;
beforeAll(async () => {
  process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
  process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
  process.env.CORS_ORIGIN = 'https://ok.example.test, https://app.example.test/console, ftp://files.example.test';
  const apiCore = await import('@pipeline-builder/api-core');
  apiCore.resetEnvProblems();
  const { config } = await import('../src/config/index.js');
  origin = config.cors.origin;
  problems = apiCore.envProblems();
});

describe('CORS_ORIGIN', () => {
  it('refuses a list holding an entry with a path or a non-http(s) scheme', () => {
    expect(problems.has('CORS_ORIGIN')).toBe(true);
    expect(origin).toEqual([expect.stringMatching(/^https?:\/\/[^/]+$/)]);
  });
});
