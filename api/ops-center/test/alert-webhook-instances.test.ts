// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-Alertmanager-instance binding config. Unset → single-token mode. A
 * value that is malformed, not an array, or holds ANY invalid entry leaves the
 * relay unconfigured and is RECORDED, so the service refuses to boot naming the
 * variable and entry index — never the token.
 */

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import type { AlertWebhookInstance } from '../src/config/index.js';

const ORIGINAL_INSTANCES = process.env.ALERT_WEBHOOK_INSTANCES;

let problem: string | undefined;

async function loadConfig(): Promise<{ instances: AlertWebhookInstance[] }> {
  // Clear the ESM module registry so the freshly-imported config module
  // re-runs its top-level env read with whatever we set in this test.
  jest.resetModules();
  const env = await import('@pipeline-builder/api-core');
  env.resetEnvProblems();
  const mod = await import('../src/config/index.js');
  problem = env.envProblems().get('ALERT_WEBHOOK_INSTANCES');
  return mod.config.alertWebhook;
}

beforeEach(() => {
  // Reset env between tests so the config-module top-level read sees what we set.
  delete process.env.ALERT_WEBHOOK_INSTANCES;
  // Config module's `requireSecret()` checks NODE_ENV=development; jest sets
  // it to 'test' by default which makes the module throw at load time on
  // missing JWT_SECRET. Force dev mode for these config-loading tests.
  process.env.NODE_ENV = 'development';
  // Config module also throws at load if MONGODB_URI is unset (it's a hard
  // requirement for the platform process). Stub it so we can load the module.
  process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://stub:27017/test';
});

afterAll(() => {
  if (ORIGINAL_INSTANCES === undefined) delete process.env.ALERT_WEBHOOK_INSTANCES;
  else process.env.ALERT_WEBHOOK_INSTANCES = ORIGINAL_INSTANCES;
});

describe('parseAlertWebhookInstances', () => {
  it('returns [] when env is unset (single-token mode)', async () => {
    expect((await loadConfig()).instances).toEqual([]);
  });

  it('parses a well-formed JSON array of instances', async () => {
    process.env.ALERT_WEBHOOK_INSTANCES = JSON.stringify([
      { id: 'prod-am-0', token: 'tok-prod' },
      { id: 'staging-am-0', token: 'tok-staging', allowedOrgIds: ['org-a', 'org-b'] },
    ]);
    expect((await loadConfig()).instances).toEqual([
      { id: 'prod-am-0', token: 'tok-prod' },
      { id: 'staging-am-0', token: 'tok-staging', allowedOrgIds: ['org-a', 'org-b'] },
    ]);
  });

  it.each([
    [[{ id: 'good', token: 'good-tok' }, { id: '', token: 'no-id' }], '[1] is missing "id"'],
    [[{ id: 'no-tok', token: '' }], '[0] is missing "token"'],
    [[{ token: 'secret-tok' }], '[0] is missing "id"'],
    [['not-an-object'], '[0] is not an object'],
    [[null], '[0] is not an object'],
    [[{ id: 'mixed', token: 'secret-tok', allowedOrgIds: ['org-a', 42] }], '[0] has an "allowedOrgIds" that is not an array of strings'],
    [[{ id: 'object', token: 'secret-tok', allowedOrgIds: { not: 'an array' } }], '[0] has an "allowedOrgIds" that is not an array of strings'],
    [[{ id: 'wrong-type', token: 'secret-tok', previousToken: 42 }], '[0] has a non-string "previousToken"'],
  ])('refuses the whole value at boot when an entry is invalid (%j)', async (value, why) => {
    process.env.ALERT_WEBHOOK_INSTANCES = JSON.stringify(value);
    expect((await loadConfig()).instances).toEqual([]);
    expect(problem).toBe(`ALERT_WEBHOOK_INSTANCES ${why}`);
    expect(problem).not.toContain('secret-tok');
  });

  it('keeps a non-empty previousToken (rotation overlap) and drops an empty one', async () => {
    // The deploy manifests always render the key — `"previousToken":""` outside a
    // rotation — so an empty string must read as "not rotating", not as a token.
    process.env.ALERT_WEBHOOK_INSTANCES = JSON.stringify([
      { id: 'rotating', token: 'new-tok', previousToken: 'old-tok' },
      { id: 'settled', token: 'new-tok', previousToken: '' },
    ]);
    expect((await loadConfig()).instances).toEqual([
      { id: 'rotating', token: 'new-tok', previousToken: 'old-tok' },
      { id: 'settled', token: 'new-tok' },
    ]);
    expect(problem).toBeUndefined();
  });

  it('refuses malformed JSON at boot without echoing the value', async () => {
    process.env.ALERT_WEBHOOK_INSTANCES = '[{"id":"a","token":"secret-tok"';
    expect((await loadConfig()).instances).toEqual([]);
    expect(problem).toBe('ALERT_WEBHOOK_INSTANCES is not valid JSON');
  });

  it('refuses a JSON non-array (e.g. an object) at boot', async () => {
    process.env.ALERT_WEBHOOK_INSTANCES = JSON.stringify({ id: 'a', token: 'secret-tok' });
    expect((await loadConfig()).instances).toEqual([]);
    expect(problem).toBe('ALERT_WEBHOOK_INSTANCES must be a JSON array of {id, token} objects');
  });
});
