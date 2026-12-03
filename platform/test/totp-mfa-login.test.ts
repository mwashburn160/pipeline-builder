// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The two-leg password sign-in for an account with an authenticator app.
 *
 * The security property being pinned is that the PASSWORD ALONE PRODUCES
 * NOTHING: leg one returns a challenge handle and no token, no cookie and no
 * session slot, and leg two is what opens the session. Around that:
 *   - a wrong code does NOT burn the challenge (a mistyped digit must not cost
 *     the person their password entry), but a correct one spends it, so one
 *     handle can never yield two sessions;
 *   - every refusal is the same opaque 401, with the reason only in the audit;
 *   - the resulting session carries `amr: ['pwd', 'mfa']`;
 *   - a recovery code works here too, and leaves its own audit trail.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';

const mockAudit = jest.fn();
const mockIncCounter = jest.fn();
const mockIssueTokens = jest.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  accessToken: 'access.jwt', refreshToken: 'refresh.jwt', expiresIn: 900,
}));
const mockVerifyCode = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockHasActiveTotp = jest.fn<(...a: unknown[]) => Promise<boolean>>(async () => false);
const mockFindByCredentials = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockRejectIfSsoEnforced = jest.fn<(...a: unknown[]) => Promise<boolean>>(async () => false);
/** The account's live tokenVersion as the verify leg reads it. */
let currentTokenVersion = 3;
let mockUserMissing = false;
/** The version a challenge records at first-factor proof (matches by default). */
const TV = { tokenVersion: 3 };

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: (res: any, status: number, msg: string, code?: string) =>
    res.status(status).json({ success: false, message: msg, code }),
  sendSuccess: (res: any, status: number, data: unknown) =>
    res.status(status).json({ success: true, statusCode: status, data }),
}));

jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a), recordAuditEvent: jest.fn() }));
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter: (...a: unknown[]) => mockIncCounter(...a), setGauge: jest.fn() }));
jest.unstable_mockModule('../src/helpers/client-info.js', () => ({ clientInfoOf: () => ({ ip: '10.0.0.1' }) }));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/helpers/session-cookie.js', () => ({
  deliverSessionTokens: (_req: unknown, _res: unknown, tokens: { accessToken: string; expiresIn: number }) =>
    ({ accessToken: tokens.accessToken, expiresIn: tokens.expiresIn }),
  clearRefreshCookie: jest.fn(),
}));
jest.unstable_mockModule('../src/helpers/sso-enforcement.js', () => ({
  rejectIfSsoEnforced: (...a: unknown[]) => mockRejectIfSsoEnforced(...a),
}));
jest.unstable_mockModule('../src/services/index.js', () => ({
  authService: {
    findForTokenIssue: async (id: string) => (mockUserMissing
      ? null
      : { _id: { toString: () => id }, email: 'person@example.com', lastActiveOrgId: 'org-1', tokenVersion: currentTokenVersion }),
    findByCredentials: (...a: unknown[]) => mockFindByCredentials(...a),
    resolveIdentifier: async () => null,
  },
  auditService: { createEvent: jest.fn(async () => undefined) },
}));
const mockVerifyRecoveryCode = jest.fn<(...a: unknown[]) => Promise<number>>();
const mockHasUnspentRecoveryCodes = jest.fn<(...a: unknown[]) => Promise<boolean>>(async () => false);
jest.unstable_mockModule('../src/services/recovery-codes-service.js', () => ({
  verifyRecoveryCode: (...a: unknown[]) => mockVerifyRecoveryCode(...a),
  hasUnspentRecoveryCodes: (...a: unknown[]) => mockHasUnspentRecoveryCodes(...a),
}));
// The org password-policy check on the login leg says "fine" here — this suite
// is about the second factor.
// The durable password lockout (helpers/password-lockout.ts) has its own suite.
jest.unstable_mockModule('../src/helpers/password-lockout.js', () => ({
  PASSWORD_LOCKOUT_MESSAGE: 'locked',
  PasswordLockedOutError: class extends Error {},
  assertPasswordNotLocked: jest.fn(async () => undefined),
  recordPasswordFailure: jest.fn(async () => undefined),
  clearPasswordFailures: jest.fn(async () => undefined),
  reservePasswordAttempt: jest.fn(async (userId: string) => ({ userId, reservationId: 'r1' })),
  completePasswordAttempt: jest.fn(async () => undefined),
  releasePasswordAttempt: jest.fn(async () => undefined),
}));
jest.unstable_mockModule('../src/helpers/password-policy.js', () => ({
  passwordShortfall: async () => null,
  assertNewPasswordAcceptable: async () => undefined,
  invitationOrgForRegistration: async () => undefined,
}));
jest.unstable_mockModule('../src/services/mfa-enrolment.js', () => ({ clearResetGraceOnEnrolment: jest.fn(async () => false), clearMfaNudgeOnEnrolment: jest.fn(async () => undefined) }));
jest.unstable_mockModule('../src/services/totp-service.js', () => ({
  verifyCode: (...a: unknown[]) => mockVerifyCode(...a),
}));
jest.unstable_mockModule('../src/helpers/auth-factors.js', () => ({
  ACTIVE_TOTP: { activatedAt: { $ne: null } },
  hasActiveTotp: (...a: unknown[]) => mockHasActiveTotp(...a),
  hasAnyMfaFactor: async () => false,
}));
jest.unstable_mockModule('../src/services/session/access-tokens.js', () => ({
  enforceOrgAssurance: async (_u: unknown, _m: unknown, a: unknown) => a,
  issueStepUpToken: jest.fn(async () => ({ token: 'stepup.jwt', expiresAt: 1 })),
  // The REAL shape — `signInAuth('pwd', { mfa: true })` is what puts `mfa` in amr.
  signInAuth: (method: string, opts: { mfa?: boolean } = {}) =>
    ({ amr: opts.mfa ? [method, 'mfa'] : [method], aal: 1, authTime: new Date(0) }),
  authFromClaims: () => ({ amr: ['pwd'], aal: 1, authTime: new Date(0) }),
}));
jest.unstable_mockModule('../src/services/session/refresh-sessions.js', () => ({
  hashRefreshToken: (t: string) => `h:${t}`,
  issueTokens: (...a: unknown[]) => mockIssueTokens(...a),
  renewSessionTokens: jest.fn(async () => null),
  switchSessionOrg: jest.fn(),
}));

const { _resetAllPendingStoresForTests } = await import('../src/helpers/pending-state-store.js');
const { verifyMfaLogin } = await import('../src/controllers/totp.js');
const { createMfaChallenge, claimMfaChallenge, restoreMfaChallenge } = await import('../src/services/mfa-challenge.js');
const { TOTP_INVALID_CODE, TOTP_LOCKED_OUT } = await import('../src/services/totp-errors.js');

/** Inspect a challenge without spending it (claim, then hand straight back). */
async function peekMfaChallenge(id: string) {
  const pending = await claimMfaChallenge(id);
  if (pending) await restoreMfaChallenge(id, pending);
  return pending;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function makeRes() {
  const res: any = { locals: {} };
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.cookie = jest.fn().mockReturnValue(res);
  return res;
}
const body = (b: Record<string, unknown>) => ({ body: b, headers: {}, ip: '10.0.0.1' }) as any;

const USER = '651111111111111111111111';

beforeEach(() => {
  _resetAllPendingStoresForTests();
  mockAudit.mockClear();
  mockIncCounter.mockClear();
  mockIssueTokens.mockClear();
  mockRejectIfSsoEnforced.mockResolvedValue(false);
  mockVerifyCode.mockReset();
  mockVerifyRecoveryCode.mockReset();
  currentTokenVersion = 3;
  mockUserMissing = false;
});

describe('POST /auth/mfa/verify', () => {
  it('opens the session, with `mfa` in amr, and spends the challenge', async () => {
    mockVerifyCode.mockResolvedValue({ method: 'totp', recoveryCodesRemaining: 10 });
    const { challengeId } = await createMfaChallenge(USER, 'org-7', TV);
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: '123456' }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ accessToken: 'access.jwt' });
    // The org resolved at leg one, not anything the second request supplied.
    expect(mockIssueTokens.mock.calls[0][1]).toBe('org-7');
    expect((mockIssueTokens.mock.calls[0][2] as { auth: { amr: string[] } }).auth.amr).toEqual(['pwd', 'mfa']);
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'user.login', expect.objectContaining({
      details: { amr: ['pwd', 'mfa'], method: 'pwd+totp', via: 'totp' },
    }));
    // Single-use: the handle is gone, so it can never yield a second session.
    expect(await peekMfaChallenge(challengeId)).toBeNull();
  });

  it('names an unknown or already-spent challenge, so the UI can send them back', async () => {
    const res = makeRes();
    await verifyMfaLogin(body({ challengeId: 'nope-nope-nope', code: '123456' }), res);

    expect(res.status).toHaveBeenCalledWith(401);
    // The ONE non-opaque refusal: the handle is 256 unguessable bits, so saying
    // "that one is gone" is no oracle — and retrying a code against a dead
    // challenge can only fail forever.
    expect(res.json.mock.calls[0][0].code).toBe('TOTP_INVALID_CHALLENGE');
    // The code was never even checked — nothing to check it against.
    expect(mockVerifyCode).not.toHaveBeenCalled();
    expect(mockIssueTokens).not.toHaveBeenCalled();
  });

  it('keeps the challenge alive after a WRONG code, so a typo is not a re-login', async () => {
    mockVerifyCode.mockRejectedValue(new Error(TOTP_INVALID_CODE));
    const { challengeId } = await createMfaChallenge(USER, undefined, TV);
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: '000000' }), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json.mock.calls[0][0].message).toBe('Invalid credentials');
    // Opaque, but marked as a credential refusal — never a token problem.
    expect(res.json.mock.calls[0][0].code).toBe('INVALID_CREDENTIALS');
    expect(await peekMfaChallenge(challengeId)).not.toBeNull();
    expect(mockIssueTokens).not.toHaveBeenCalled();
    // The reason lives only in the audit trail.
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'user.login.failed', expect.objectContaining({
      details: { method: 'totp', reason: TOTP_INVALID_CODE },
    }));
  });

  it('answers a lockout with the SAME opaque 401 as a wrong code', async () => {
    mockVerifyCode.mockRejectedValue(new Error(TOTP_LOCKED_OUT));
    const { challengeId } = await createMfaChallenge(USER, undefined, TV);
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: '000000' }), res);

    // Telling the caller "you are locked out" would confirm the password was right.
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
    expect(mockIncCounter).toHaveBeenCalledWith('platform_totp_verifications_total', { stage: 'login', outcome: 'locked' });
  });

  it('accepts a recovery code and records that one was spent', async () => {
    mockVerifyCode.mockResolvedValue({ method: 'recovery', recoveryCodesRemaining: 4 });
    const { challengeId } = await createMfaChallenge(USER, undefined, TV);
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: 'ABCDE-FGHIJ' }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.recoveryCodesRemaining).toBe(4);
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'user.mfa.recovery_used', expect.objectContaining({
      details: { context: 'login', remaining: 4 },
    }));
  });

  it('one challenge yields ONE session even when two attempts race (atomic claim)', async () => {
    mockVerifyCode.mockResolvedValue({ method: 'totp', recoveryCodesRemaining: 10 });
    const { challengeId } = await createMfaChallenge(USER, undefined, TV);
    const [r1, r2] = [makeRes(), makeRes()];

    await Promise.all([
      verifyMfaLogin(body({ challengeId, code: '123456' }), r1),
      verifyMfaLogin(body({ challengeId, code: '123456' }), r2),
    ]);

    expect(mockIssueTokens).toHaveBeenCalledTimes(1);
    expect([r1.status.mock.calls[0][0], r2.status.mock.calls[0][0]].sort()).toEqual([200, 401]);
  });

  it('refuses to complete for an address the org has started enforcing SSO on', async () => {
    mockVerifyCode.mockResolvedValue({ method: 'totp', recoveryCodesRemaining: 10 });
    // An org can turn SSO enforcement on BETWEEN the two legs; the second one
    // re-checks rather than trusting the first.
    mockRejectIfSsoEnforced.mockResolvedValue(true);
    const { challengeId } = await createMfaChallenge(USER, undefined, TV);
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: '123456' }), res);

    expect(mockIssueTokens).not.toHaveBeenCalled();
    expect(await peekMfaChallenge(challengeId)).not.toBeNull();
    // Refused BEFORE the code is checked: a recovery code is never spent (nor a
    // TOTP step consumed) on a sign-in that cannot complete.
    expect(mockVerifyCode).not.toHaveBeenCalled();
  });
});

describe('POST /auth/login — first leg', () => {
  it('returns a challenge and NO session for an account with an authenticator', async () => {
    mockHasActiveTotp.mockResolvedValue(true);
    mockFindByCredentials.mockResolvedValue({
      _id: { toString: () => USER }, email: 'person@example.com', lastActiveOrgId: { toString: () => 'org-1' }, tokenVersion: 9,
    });
    const { login } = await import('../src/controllers/auth.js');
    const res = makeRes();

    await login(body({ identifier: 'person@example.com', password: 'hunter2hunter2' }), res);

    const payload = res.json.mock.calls[0][0].data;
    expect(payload.mfaRequired).toBe(true);
    expect(typeof payload.challengeId).toBe('string');
    // The password alone produced nothing usable.
    expect(payload.accessToken).toBeUndefined();
    expect(mockIssueTokens).not.toHaveBeenCalled();
    expect(res.cookie).not.toHaveBeenCalled();
    // ...and the sign-in is not audited as having happened.
    expect(mockAudit).not.toHaveBeenCalledWith(expect.anything(), 'user.login', expect.anything());

    // The challenge names the account whose password was verified.
    // ...and the tokenVersion at PASSWORD PROOF, which the verify leg re-checks.
    expect(await peekMfaChallenge(payload.challengeId)).toMatchObject({ userId: USER, orgId: 'org-1', tokenVersion: 9 });
  });

  it('signs an account with no authenticator straight in, unchanged', async () => {
    mockHasActiveTotp.mockResolvedValue(false);
    mockFindByCredentials.mockResolvedValue({
      _id: { toString: () => USER }, email: 'person@example.com', lastActiveOrgId: { toString: () => 'org-1' },
    });
    const { login } = await import('../src/controllers/auth.js');
    const res = makeRes();

    await login(body({ identifier: 'person@example.com', password: 'hunter2hunter2' }), res);

    expect(mockIssueTokens).toHaveBeenCalled();
    expect((mockIssueTokens.mock.calls[0][2] as { auth: { amr: string[] } }).auth.amr).toEqual(['pwd']);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ accessToken: 'access.jwt' });
  });
});

describe('recovery codes for a passkey account (no authenticator app)', () => {
  it('login offers a RECOVERY-ONLY challenge when the org policy refuses the password alone', async () => {
    mockHasActiveTotp.mockResolvedValue(false);
    mockHasUnspentRecoveryCodes.mockResolvedValue(true);
    mockIssueTokens.mockRejectedValueOnce(new Error('MFA_REQUIRED_FOR_ORG'));
    mockFindByCredentials.mockResolvedValue({
      _id: { toString: () => USER }, email: 'person@example.com', lastActiveOrgId: { toString: () => 'org-1' }, tokenVersion: 4,
    });
    const { login } = await import('../src/controllers/auth.js');
    const res = makeRes();

    await login(body({ identifier: 'person@example.com', password: 'hunter2hunter2' }), res);

    const payload = res.json.mock.calls[0][0].data;
    expect(payload).toMatchObject({ mfaRequired: true, methods: ['recovery'] });
    expect(payload.accessToken).toBeUndefined();
    expect(await peekMfaChallenge(payload.challengeId)).toMatchObject({ userId: USER, recoveryOnly: true, tokenVersion: 4 });
  });

  it('login still refuses (401 MFA_REQUIRED) when there are no recovery codes to offer', async () => {
    mockHasActiveTotp.mockResolvedValue(false);
    mockHasUnspentRecoveryCodes.mockResolvedValue(false);
    mockIssueTokens.mockRejectedValueOnce(new Error('MFA_REQUIRED_FOR_ORG'));
    mockFindByCredentials.mockResolvedValue({
      _id: { toString: () => USER }, email: 'person@example.com', lastActiveOrgId: { toString: () => 'org-1' },
    });
    const { login } = await import('../src/controllers/auth.js');
    const res = makeRes();

    await login(body({ identifier: 'person@example.com', password: 'hunter2hunter2' }), res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('a recovery-only challenge is finished by a recovery code, at aal 2, and never asks the authenticator', async () => {
    mockVerifyRecoveryCode.mockResolvedValue(7);
    const { challengeId } = await createMfaChallenge(USER, 'org-1', { recoveryOnly: true, ...TV });
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: 'ABCDE-FGHIJ' }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockVerifyCode).not.toHaveBeenCalledWith(USER, 'ABCDE-FGHIJ');
    expect(mockVerifyRecoveryCode).toHaveBeenCalledWith(USER, 'ABCDE-FGHIJ');
    expect((mockIssueTokens.mock.calls[0][2] as { auth: { amr: string[] } }).auth.amr).toEqual(['pwd', 'mfa']);
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'user.mfa.recovery_used', expect.objectContaining({
      details: { context: 'login', remaining: 7 },
    }));
    expect(await peekMfaChallenge(challengeId)).toBeNull();
  });

  it('does NOT spend a recovery code on a sign-in the SSO gate refuses (gate runs before the code)', async () => {
    // Regression: the recovery code was verified — and so burned — before the
    // SSO-enforcement re-check refused the sign-in, leaving the user one code
    // short for a login that could never have completed.
    mockVerifyRecoveryCode.mockResolvedValue(6);
    mockRejectIfSsoEnforced.mockResolvedValue(true);
    const { challengeId } = await createMfaChallenge(USER, 'org-1', { recoveryOnly: true, ...TV });
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: 'ABCDE-FGHIJ' }), res);

    expect(mockVerifyRecoveryCode).not.toHaveBeenCalled();
    expect(mockIssueTokens).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalledWith(expect.anything(), 'user.mfa.recovery_used', expect.anything());
    expect(await peekMfaChallenge(challengeId)).not.toBeNull();
  });

  it('a wrong recovery code is the same opaque 401 and does not spend the challenge', async () => {
    mockVerifyRecoveryCode.mockRejectedValue(new Error(TOTP_INVALID_CODE));
    const { challengeId } = await createMfaChallenge(USER, 'org-1', { recoveryOnly: true, ...TV });
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: 'ZZZZZ-ZZZZZ' }), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockIssueTokens).not.toHaveBeenCalled();
    expect(await peekMfaChallenge(challengeId)).not.toBeNull();
  });
});

describe('the challenge is bound to the tokenVersion at first-factor proof', () => {
  it('refuses to finish once the account\'s tokenVersion moved (password reset / sign-out-everywhere)', async () => {
    mockVerifyCode.mockResolvedValue({ method: 'totp', recoveryCodesRemaining: 10 });
    const { challengeId } = await createMfaChallenge(USER, 'org-1', TV);
    currentTokenVersion = 4; // bumped during the TTL
    const res = makeRes();

    await verifyMfaLogin(body({ challengeId, code: '123456' }), res);

    expect(res.status).toHaveBeenCalledWith(401);
    // The dead-challenge answer: the UI sends them back to the first factor.
    expect(res.json.mock.calls[0][0].code).toBe('TOTP_INVALID_CHALLENGE');
    expect(mockIssueTokens).not.toHaveBeenCalled();
    // Checked before the code: nothing spent, nothing counted against a lockout.
    expect(mockVerifyCode).not.toHaveBeenCalled();
    // And the handle stays spent — a retry can never succeed.
    expect(await peekMfaChallenge(challengeId)).toBeNull();
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'user.login.failed', expect.objectContaining({
      targetId: USER,
      details: { method: 'totp', reason: 'session-revoked' },
    }));
  });

  it('refuses a recovery-only challenge the same way, without spending a recovery code', async () => {
    const { challengeId } = await createMfaChallenge(USER, 'org-1', { recoveryOnly: true, ...TV });
    currentTokenVersion = 5;
    const res = makeRes();
    await verifyMfaLogin(body({ challengeId, code: 'ABCDE-FGHIJ' }), res);
    expect(res.json.mock.calls[0][0].code).toBe('TOTP_INVALID_CHALLENGE');
    expect(mockVerifyRecoveryCode).not.toHaveBeenCalled();
  });

  it('refuses a malformed challenge recorded without a tokenVersion (fail closed)', async () => {
    const { challengeId } = await createMfaChallenge(USER, 'org-1', TV);
    const pending = await claimMfaChallenge(challengeId);
    const { tokenVersion: _drop, ...unbound } = pending!;
    void _drop;
    await restoreMfaChallenge(challengeId, unbound as typeof pending & object);
    const res = makeRes();
    await verifyMfaLogin(body({ challengeId, code: '123456' }), res);
    expect(res.json.mock.calls[0][0].code).toBe('TOTP_INVALID_CHALLENGE');
    expect(mockIssueTokens).not.toHaveBeenCalled();
  });

  it('answers the opaque 401 when the account is gone, without checking the code', async () => {
    const { challengeId } = await createMfaChallenge(USER, 'org-1', TV);
    mockUserMissing = true;
    const res = makeRes();
    await verifyMfaLogin(body({ challengeId, code: '123456' }), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json.mock.calls[0][0].message).toBe('Invalid credentials');
    expect(mockVerifyCode).not.toHaveBeenCalled();
  });
});
