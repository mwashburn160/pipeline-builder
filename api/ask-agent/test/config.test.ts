// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's plain config values resolve once, at import: each case sets the env and
 * imports a fresh copy of the module.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

async function freshConfig() {
  jest.resetModules();
  return (await import('../src/config.js')).config;
}

afterEach(() => { delete process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS; });

describe('ASK_DRAFT_OUTCOME_TIMEOUT_MS', () => {
  it('defaults to 3 s', async () => {
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(3000);
  });

  it('is read from the env', async () => {
    process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS = '1500';
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(1500);
  });

  it('ignores garbage and never drops below 100 ms', async () => {
    process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS = 'soon';
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(3000);
    process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS = '0';
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(100);
  });
});
