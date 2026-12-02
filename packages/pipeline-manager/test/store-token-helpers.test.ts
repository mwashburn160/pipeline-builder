// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra store-token` helpers: the stored secret's shape, the retire-after-store
 * rule for the replaced key, and the dry-run / result output.
 */

import { jest, describe, it, expect, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';

const revokeSiblingKey = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/utils/service-account.js', () => ({
  provisionServiceAccountKey: jest.fn<AnyFn>(),
  adoptServiceAccountKey: jest.fn<AnyFn>(),
  passwordStepUp: jest.fn<AnyFn>(),
  totpStepUp: jest.fn<AnyFn>(),
  browserStepUp: jest.fn<AnyFn>(),
  revokeSiblingKey,
}));

const { buildSecretValue, chooseStepUp, printDryRunPlan, printStoredKey, readKeyInput, retirePreviousKey } = await import('../src/commands/store-token.js');

const provisioned = {
  key: 'pb_sa_new',
  keyId: 'key-2',
  serviceAccountId: 'sa-1',
  serviceAccountName: 'automation',
  organizationId: 'org-1',
  expiresAt: '2026-10-22T00:00:00.000Z',
  scope: null,
};
const client = {} as Parameters<typeof retirePreviousKey>[0];

afterEach(() => {
  jest.restoreAllMocks();
  revokeSiblingKey.mockReset();
});

describe('buildSecretValue', () => {
  it('stores the key as the Basic-auth password with the org as username, plus rotation metadata', () => {
    const value = JSON.parse(buildSecretValue(provisioned, 'https://pb.example.com', 3600));
    expect(value).toMatchObject({
      username: 'org-1',
      password: 'pb_sa_new',
      platformUrl: 'https://pb.example.com',
      serviceAccountId: 'sa-1',
      keyId: 'key-2',
      expiresIn: 3600,
    });
    expect(typeof value.createdAt).toBe('string');
  });
});

describe('retirePreviousKey', () => {
  it('revokes the replaced key on the same account WITH THE NEW KEY — no password / step-up involved', async () => {
    // It used to take the operator's password for a step-up, so a run by an
    // account with no password could never retire what it replaced.
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await retirePreviousKey(client, provisioned, { keyId: 'key-1', serviceAccountId: 'sa-1' });
    expect(revokeSiblingKey).toHaveBeenCalledWith(client, 'pb_sa_new', 'key-1');
  });

  it('never revokes the key it just stored (a secret already naming it)', async () => {
    await retirePreviousKey(client, provisioned, { keyId: 'key-2', serviceAccountId: 'sa-1' });
    expect(revokeSiblingKey).not.toHaveBeenCalled();
  });

  it('leaves keys on another account (or none at all) alone', async () => {
    await retirePreviousKey(client, provisioned, { keyId: 'key-1', serviceAccountId: 'sa-other' });
    await retirePreviousKey(client, provisioned, {});
    expect(revokeSiblingKey).not.toHaveBeenCalled();
  });

  it('only warns when the revoke fails — the new key is already stored', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    revokeSiblingKey.mockRejectedValueOnce(new Error('boom'));
    await expect(retirePreviousKey(client, provisioned, { keyId: 'key-1', serviceAccountId: 'sa-1' })).resolves.toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain('could not revoke the previous one (key-1)');
  });

  // --from-key: the pasted key is retired only once its replacement is STORED.
  // It used to be revoked inside adoptServiceAccountKey, before the secret
  // write — a failed write then left the operator with no working key at all.
  it('retires an adopted (pasted) key with the new key, alongside the previous one', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await retirePreviousKey(client, provisioned, { keyId: 'key-1', serviceAccountId: 'sa-1' }, 'key-pasted');
    expect(revokeSiblingKey.mock.calls).toEqual([[client, 'pb_sa_new', 'key-1'], [client, 'pb_sa_new', 'key-pasted']]);
  });

  it('retires the adopted key even when the secret named another account\'s key, and only once when they are the same', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await retirePreviousKey(client, provisioned, { keyId: 'key-1', serviceAccountId: 'sa-other' }, 'key-pasted');
    expect(revokeSiblingKey.mock.calls).toEqual([[client, 'pb_sa_new', 'key-pasted']]);
    revokeSiblingKey.mockReset();
    await retirePreviousKey(client, provisioned, { keyId: 'key-pasted', serviceAccountId: 'sa-1' }, 'key-pasted');
    expect(revokeSiblingKey).toHaveBeenCalledTimes(1);
  });
});

describe('readKeyInput (--from-key)', () => {
  it('reads stdin for "-" and a file otherwise, trimmed', () => {
    const read = jest.fn((p: string | number) => (p === 0 ? 'pb_sa_fromstdin\n' : '  pb_sa_fromfile  '));
    expect(readKeyInput('-', read)).toBe('pb_sa_fromstdin');
    expect(read).toHaveBeenCalledWith(0);
    expect(readKeyInput('/tmp/k', read)).toBe('pb_sa_fromfile');
  });
  it('refuses empty input and anything that is not exactly one token', () => {
    expect(() => readKeyInput('-', () => '  \n')).toThrow(/empty/);
    expect(() => readKeyInput('-', () => 'pb_sa_a pb_sa_b')).toThrow(/exactly one key/);
  });
});

describe('store-token output', () => {
  const plan = {
    serviceAccount: 'automation',
    roles: 'Pipeline Automation',
    scope: '(none — the account\'s Role is its authority)',
    secretName: 'pipeline-builder/<orgId>/platform',
    region: 'us-east-1',
    expiresInDays: 30,
  };

  it('prints the dry-run plan as JSON', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    printDryRunPlan(plan, true);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({ success: true, dryRun: true, ...plan });
  });

  it('prints the dry-run plan for a person', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    printDryRunPlan(plan, false);
    expect(log.mock.calls.flat().join('\n')).toContain('automation');
  });

  it('prints the stored key as JSON (its rotation is the account connector\'s, no schedule)', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    printStoredKey({
      json: true,
      secretName: 's',
      arn: 'arn:secret:s',
      region: 'us-east-1',
      accountName: 'automation',
      provisioned,
      days: 30,
    });
    const out = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(out).toMatchObject({ success: true, keyId: 'key-2' });
    expect(out).not.toHaveProperty('schedule');
  });

  it('prints the stored key for a person: rotated by the account connector, else by hand', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    printStoredKey({
      json: false,
      secretName: 's',
      arn: undefined,
      region: 'us-east-1',
      accountName: 'automation',
      provisioned,
      days: 30,
    });
    const text = log.mock.calls.flat().join('\n');
    expect(text).toContain('setup-account --region us-east-1');
    expect(text).toContain('store-token --expires-days 30');
  });
});

describe('chooseStepUp', () => {
  it('auto: the password when given (CI / provision keep working unchanged)', () => {
    expect(chooseStepUp({ password: 'pw', interactive: false })).toBe('password');
  });
  it('auto: no password in a terminal → browser approval, which works for passwordless accounts', () => {
    expect(chooseStepUp({ interactive: true })).toBe('browser');
  });
  it('no password and no terminal: fails up front, naming PLATFORM_PASSWORD and --from-key', () => {
    expect(() => chooseStepUp({ interactive: false })).toThrow(/PLATFORM_PASSWORD.*--from-key/s);
  });
  it('no password and no terminal for another command: names what that command gates, not a service-account key', () => {
    const run = () => chooseStepUp({ interactive: false, gated: 'Registering this account\'s connector is', noPasswordHint: 'or run it in a terminal.' });
    expect(run).toThrow(/^Registering this account's connector is step-up gated.*PLATFORM_PASSWORD.*or run it in a terminal\.$/s);
    expect(run).not.toThrow(/service account|--from-key/);
  });
  it('honours an explicit totp / browser choice, even with a password set', () => {
    expect(chooseStepUp({ requested: 'totp', password: 'pw', interactive: true })).toBe('totp');
    expect(chooseStepUp({ requested: 'browser', password: 'pw', interactive: true })).toBe('browser');
  });
  it('explicit password without one, and unknown methods, are refused', () => {
    expect(() => chooseStepUp({ requested: 'password', interactive: true })).toThrow(/needs the password/);
    expect(() => chooseStepUp({ requested: 'sms', interactive: true })).toThrow(/Unknown --step-up/);
  });
});
