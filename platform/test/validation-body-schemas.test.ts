// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The request-body schemas that replaced hand-rolled `typeof` checks: the
 * lenient fields stay lenient (a non-boolean `enabled` is ignored, not
 * refused), and the key routes keep the error codes their clients branch on.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';

jest.unstable_mockModule('../src/config/index.js', () => mockConfig());

const v = await import('../src/utils/validation.js');
const { parseExpiresInSeconds } = await import('../src/utils/expires-in.js');

function res() {
  const r: any = {};
  r.status = jest.fn(() => r);
  r.json = jest.fn(() => r);
  return r;
}

describe('access-key bodies', () => {
  it('answer the field\'s own error code', () => {
    const r1 = res();
    expect(v.validateBody(v.keyRevokeSchema, { key: 'pb_sa_x' }, r1, v.ACCESS_KEY_BODY_CODES)).toBeNull();
    expect(r1.json.mock.calls[0][0]).toMatchObject({ code: 'INVALID_KEY_ID' });

    const r2 = res();
    expect(v.validateBody(v.keyRotateSchema, { key: 'pb_sa_x', expiresIn: 'soon' }, r2, v.ACCESS_KEY_BODY_CODES)).toBeNull();
    expect(r2.json.mock.calls[0][0]).toMatchObject({ code: 'INVALID_EXPIRES_IN' });
  });

  it('trims the key and name, and parses expiresIn from a string', () => {
    expect(v.keyRotateSchema.parse({ key: ' pb_sa_x ', name: '  ', expiresIn: '3600' }))
      .toEqual({ key: 'pb_sa_x', name: undefined, expiresIn: 3600 });
  });
});

describe('expiresIn — whole seconds, or nothing', () => {
  // `parseInt` read the leading digits of anything: `'3600abc'` became 3600,
  // `1.5` became 1 and `1e21` (String '1e+21') became 1 — a typo minted a
  // credential with a lifetime nobody asked for instead of being refused.
  it('accepts a positive integer, as a number or a digit string', () => {
    expect(parseExpiresInSeconds(3600)).toBe(3600);
    expect(parseExpiresInSeconds('3600')).toBe(3600);
    expect(parseExpiresInSeconds(' 60 ')).toBe(60);
  });

  it('refuses anything that is not a whole number of seconds', () => {
    for (const bad of ['3600abc', '1.5', 1.5, 1e21, '1e3', '', '-5', 0, -1, null, true, [60], {}]) {
      expect(parseExpiresInSeconds(bad)).toBeNull();
    }
  });

  it('keyRotateSchema refuses a trailing-garbage expiresIn', () => {
    const r = res();
    expect(v.validateBody(v.keyRotateSchema, { key: 'pb_sa_x', expiresIn: '3600abc' }, r, v.ACCESS_KEY_BODY_CODES)).toBeNull();
    expect(r.json.mock.calls[0][0]).toMatchObject({ code: 'INVALID_EXPIRES_IN' });
  });
});

describe('notify-email body', () => {
  it('drops non-string target users and treats an absent list as null', () => {
    expect(v.notifyEmailSchema.parse({ orgId: 'o', subject: 's', text: 't', targetUsers: ['a', 1] }).targetUsers).toEqual(['a']);
    expect(v.notifyEmailSchema.parse({ orgId: 'o', subject: 's', text: 't' }).targetUsers).toBeNull();
  });
});

describe('admin user-create schema', () => {
  const base = { username: 'ops2', email: 'ops2@example.com', password: 'Str0ng!Passw0rd', organizationId: 'org-1' };

  it('refuses role: owner — the org already has one, and ownership moves only by transfer', () => {
    expect(v.adminCreateUserSchema.safeParse({ ...base, role: 'owner' }).success).toBe(false);
  });

  it('accepts the grantable roles', () => {
    expect(v.adminCreateUserSchema.safeParse({ ...base, role: 'admin' }).success).toBe(true);
    expect(v.adminCreateUserSchema.safeParse({ ...base, role: 'member' }).success).toBe(true);
  });
});

describe('session-policy body (idle timeout in minutes)', () => {
  const parse = (b: unknown) => v.updateSessionPolicySchema.safeParse(b);

  it('accepts whole minutes from 5 up to the platform ceiling, and null to clear', () => {
    expect(parse({ idleTimeoutMinutes: 5 }).success).toBe(true);
    expect(parse({ idleTimeoutMinutes: 15 }).success).toBe(true);
    expect(parse({ idleTimeoutMinutes: null }).success).toBe(true);
  });

  it.each([
    ['below the 5-minute floor', 4],
    ['fractional', 7.5],
    ['above the platform ceiling (an org can only shorten it)', 16],
    ['not a number', '10'],
  ])('refuses a value %s', (_label, value) => {
    expect(parse({ idleTimeoutMinutes: value }).success).toBe(false);
  });

  it('no longer knows the days field', () => {
    expect(parse({ idleTimeoutDays: 1 }).success).toBe(false);
  });
});
