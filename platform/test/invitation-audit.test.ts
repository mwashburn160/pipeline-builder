// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Audit-emission tests for the invitation controller. The whole invitation
 * lifecycle is a membership / privilege surface, so send / accept / revoke /
 * resend each emit an audit event. Two hard invariants are asserted here:
 *   - the event carries the invited email + role and the invitation's org as
 *     `affectedOrgId` (accept joins a DIFFERENT org than the actor's current);
 *   - the invitation TOKEN/secret NEVER leaks into `details`.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockAudit = jest.fn();
const mockSend = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockAccept = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockRevoke = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockResend = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockValidateBody = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: (res: any, status: number, msg: string) => res.status(status).json({ success: false, message: msg }),
  sendSuccess: (res: any, status: number, data: unknown, message?: string) => res.status(status).json({ success: true, statusCode: status, data, message }),
}));

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ email: { enabled: false } }));

jest.unstable_mockModule('../src/services/oauth-providers.js', () => ({
  verifyOAuthCode: jest.fn(), OAUTH_ERROR_MAP: {}, enabledOAuthProviders: () => [],
}));

jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a) }));

jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());

jest.unstable_mockModule('../src/utils/validation.js', () => ({
  validateBody: (...a: unknown[]) => mockValidateBody(...a),
  sendInvitationSchema: {},
}));

// `resolveInviteTarget` asks this whether the target org is a descendant of the
// actor's — the whole team-invite guard turns on it, so the test drives it.
const mockIsAncestorOrg = jest.fn<(...a: unknown[]) => Promise<boolean>>(async () => false);
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({
  isAncestorOrg: (...a: unknown[]) => mockIsAncestorOrg(...a),
}));

// The send handler reads the ACCOUNT's tier (pooledSeatUsage) to word an
// out-of-seats refusal; the tests drive it.
const mockPooledSeatUsage = jest.fn<(...a: unknown[]) => Promise<{ limit: number; used: number; tier?: string }>>();
jest.unstable_mockModule('../src/helpers/seats.js', () => ({
  pooledSeatUsage: (...a: unknown[]) => mockPooledSeatUsage(...a),
}));

const INV = [
  'INV_ORG_NOT_FOUND', 'INV_UNAUTHORIZED', 'INV_ALREADY_MEMBER', 'INV_ALREADY_SENT', 'INV_MAX_REACHED',
  'INV_SEAT_LIMIT', 'INV_INVITER_NOT_FOUND', 'INV_NOT_FOUND', 'INV_ACCEPTED', 'INV_EXPIRED', 'INV_REVOKED',
  'INV_USER_NOT_FOUND', 'INV_EMAIL_MISMATCH', 'INV_OAUTH_NOT_ALLOWED', 'INV_EMAIL_NOT_ALLOWED', 'INV_NOT_PENDING',
];
jest.unstable_mockModule('../src/services/index.js', () => ({
  invitationService: {
    send: (...a: unknown[]) => mockSend(...a),
    accept: (...a: unknown[]) => mockAccept(...a),
    revoke: (...a: unknown[]) => mockRevoke(...a),
    resend: (...a: unknown[]) => mockResend(...a),
  },
  auditService: { createEvent: jest.fn() },
  ...Object.fromEntries(INV.map((k) => [k, k])),
}));

const { sendInvitation, acceptInvitation, acceptInvitationViaOAuth, revokeInvitation, resendInvitation } =
  await import('../src/controllers/invitation.js');

function makeRes() {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const SECRET_TOKEN = 'super-secret-invite-token-abc123';

/**
 * Every write here starts with `requireOrgMembership`, which now runs FOR REAL
 * (see helpers/controller-helper-mock.ts) and reads `req.user.organizationId` —
 * it is also where the invitation's `affectedOrgId` comes from on send/resend.
 * So the actor's org is carried by the FIXTURE rather than by the deleted
 * `mockRequireOrgMembership` spy (which had stopped being wired to anything, so
 * the handlers were 400'ing before they ever ran).
 */
const ACTOR = { sub: 'u1', organizationId: 'org-actor', role: 'owner' };

beforeEach(() => {
  jest.clearAllMocks();
});

/**
 * The system org was refused outright: `sendInvitation` 400'd on
 * `System org does not support invitations` and `listInvitations` always
 * returned an empty page. It came from a 2026-04 commit titled "fix: sys org
 * invitation schema", not from a policy — and the schema reason is gone
 * (SYSTEM_ORG_ID is a valid ObjectId and `Invitation.organizationId` is an
 * ordinary ref). The effect was that the platform's own org could not add a
 * person who had no account yet, by any route: "Add member" takes an EXISTING
 * user only.
 *
 * Safe because system-org membership confers nothing on its own — `isSuperAdmin`
 * is a field on the User document, and the one security check that does read
 * system-org membership (`isBootstrapExceptionOpen`) additionally requires the
 * configured bootstrap superadmin email.
 */
/**
 * The three behaviours the invite rework introduced, none of which the existing
 * suites touched: the team-target guard (an authorization decision), the
 * delivery tri-state reaching the caller with its one-time link, and the bulk
 * endpoint's per-address partial failure.
 */
describe('invitation controller — team target, delivery and bulk', () => {
  const ACTOR2 = { sub: 'u1', organizationId: 'org-actor', role: 'owner' };

  it('REFUSES a target org that is not a descendant of the actor\'s', async () => {
    mockValidateBody.mockReturnValue({ emails: ['x@y.io'], role: 'member', targetOrgId: 'org-someone-else' });
    mockIsAncestorOrg.mockResolvedValueOnce(false);

    const res = makeRes();
    await (sendInvitation as any)({ user: ACTOR2, body: {} }, res);

    expect(res.status).toHaveBeenCalledWith(403);
    // Nothing was created: the refusal must precede the write, or a rejected
    // invite still consumes a seat and a pending slot.
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('invites into a DESCENDANT team, and audits the org being joined', async () => {
    mockValidateBody.mockReturnValue({ emails: ['x@y.io'], role: 'member', targetOrgId: 'org-team' });
    mockIsAncestorOrg.mockResolvedValueOnce(true);
    mockSend.mockResolvedValue({
      invitation: { _id: 'inv-t', email: 'x@y.io', role: 'member', status: 'pending' },
      token: SECRET_TOKEN,
      delivery: 'sent',
    });

    const res = makeRes();
    await (sendInvitation as any)({ user: ACTOR2, body: {} }, res);

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ orgId: 'org-team' }));
    // `affectedOrgId` is where the membership LANDS, not where the actor sits.
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'invitation.send',
      expect.objectContaining({ affectedOrgId: 'org-team' }));
  });

  it('hands back a one-time accept link when the email did NOT go out', async () => {
    mockValidateBody.mockReturnValue({ emails: ['x@y.io'], role: 'member' });
    mockSend.mockResolvedValue({
      invitation: { _id: 'inv-u', email: 'x@y.io', role: 'member', status: 'pending' },
      token: SECRET_TOKEN,
      delivery: 'not-configured',
    });

    const res = makeRes();
    await (sendInvitation as any)({ user: ACTOR2, body: {} }, res);

    const payload = (res.json as jest.Mock).mock.calls[0]?.[0] as any;
    expect(payload.data.sent).toHaveLength(1);
    expect(payload.data.sent[0].delivery).toBe('not-configured');
    // Without this the invitation is unreachable: no mail, and the token never
    // appears in a listing.
    expect(payload.data.sent[0].acceptUrl).toContain(SECRET_TOKEN);
    // The audit record still must not carry it.
    const auditEvent = mockAudit.mock.calls.find((c) => c[1] === 'invitation.send')?.[2];
    expect(JSON.stringify(auditEvent)).not.toContain(SECRET_TOKEN);
  });

  it('does NOT hand back a link when the email was delivered', async () => {
    mockValidateBody.mockReturnValue({ emails: ['x@y.io'], role: 'member' });
    mockSend.mockResolvedValue({
      invitation: { _id: 'inv-s', email: 'x@y.io', role: 'member', status: 'pending' },
      token: SECRET_TOKEN,
      delivery: 'sent',
    });

    const res = makeRes();
    await (sendInvitation as any)({ user: ACTOR2, body: {} }, res);

    const payload = (res.json as jest.Mock).mock.calls[0]?.[0] as any;
    // Read through `sent[0]`, not the envelope: asserting `data.acceptUrl` here
    // passes whatever the code does, because that key does not exist on this
    // shape at all — a test that cannot fail is worse than no test.
    expect(payload.data.sent).toHaveLength(1);
    expect(payload.data.sent[0].delivery).toBe('sent');
    expect(payload.data.sent[0].acceptUrl).toBeUndefined();
  });

  it('reports each address, and one failure does not sink the rest', async () => {
    mockValidateBody.mockReturnValue({ emails: ['a@x.io', 'b@x.io', 'A@x.io'], role: 'member' });
    mockSend
      .mockResolvedValueOnce({ invitation: { _id: 'i1', email: 'a@x.io', role: 'member' }, token: SECRET_TOKEN, delivery: 'sent' })
      .mockRejectedValueOnce(new Error('INV_ALREADY_MEMBER'));

    const res = makeRes();
    await (sendInvitation as any)({ user: ACTOR2, body: {} }, res);

    const payload = (res.json as jest.Mock).mock.calls[0]?.[0] as any;
    // 'A@x.io' is the same address as 'a@x.io' — de-duped, or the second would
    // come back ALREADY_SENT and read as a failure the caller caused.
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(payload.data.sent).toEqual([{ email: 'a@x.io', delivery: 'sent' }]);
    expect(payload.data.failed).toEqual([{ email: 'b@x.io', reason: 'Already a member of this organization' }]);
  });
});

describe('invitation controller — out of seats names the remedy the ACCOUNT can use', () => {
  const SEAT_ACTOR = { sub: 'u1', organizationId: 'org-actor', role: 'owner' };

  /** Send two addresses that both hit the seat cap; return the failed[] reasons. */
  async function refusedFor(tier: string | undefined): Promise<string[]> {
    mockValidateBody.mockReturnValue({ emails: ['a@x.io', 'b@x.io'], role: 'member' });
    mockSend.mockRejectedValue(new Error('INV_SEAT_LIMIT'));
    mockPooledSeatUsage.mockResolvedValue({ limit: 1, used: 1, ...(tier ? { tier } : {}) });
    const res = makeRes();
    await (sendInvitation as any)({ user: SEAT_ACTOR, body: {} }, res);
    const payload = (res.json as jest.Mock).mock.calls[0]?.[0] as any;
    return payload.data.failed.map((f: { reason: string }) => f.reason);
  }

  it('tells a Developer account to UPGRADE — it cannot buy a seat pack', async () => {
    const reasons = await refusedFor('developer');
    expect(reasons).toHaveLength(2);
    for (const r of reasons) {
      expect(r).toMatch(/upgrade to Team/);
      expect(r).not.toMatch(/seat pack/);
    }
  });

  it('tells a Pro account to upgrade too (Pro is a single-seat tier)', async () => {
    expect((await refusedFor('pro'))[0]).toMatch(/upgrade to Team/);
  });

  it('offers a seat pack on Team and Enterprise, where billing sells one', async () => {
    expect((await refusedFor('team'))[0]).toMatch(/add a seat pack/);
    expect((await refusedFor('enterprise'))[0]).toMatch(/add a seat pack/);
  });

  it('reads the tier ONCE per request, however many addresses hit the cap', async () => {
    await refusedFor('developer');
    expect(mockPooledSeatUsage).toHaveBeenCalledTimes(1);
    expect(mockPooledSeatUsage).toHaveBeenCalledWith('org-actor');
  });

  it('still answers, without a remedy, when the tier cannot be read', async () => {
    mockValidateBody.mockReturnValue({ emails: ['a@x.io'], role: 'member' });
    mockSend.mockRejectedValue(new Error('INV_SEAT_LIMIT'));
    mockPooledSeatUsage.mockRejectedValue(new Error('db down'));
    const res = makeRes();
    await (sendInvitation as any)({ user: SEAT_ACTOR, body: {} }, res);
    const payload = (res.json as jest.Mock).mock.calls[0]?.[0] as any;
    expect(payload.data.failed).toEqual([{ email: 'a@x.io', reason: 'No seat available — free a seat to invite more' }]);
  });

  it('does not look the tier up when nothing hit the cap', async () => {
    mockValidateBody.mockReturnValue({ emails: ['a@x.io'], role: 'member' });
    mockSend.mockRejectedValue(new Error('INV_ALREADY_MEMBER'));
    await (sendInvitation as any)({ user: SEAT_ACTOR, body: {} }, makeRes());
    expect(mockPooledSeatUsage).not.toHaveBeenCalled();
  });
});

describe('invitation controller — the system org is an org like any other', () => {
  const SYSTEM_ACTOR = { sub: 'u1', organizationId: '000000000000000000000001', role: 'owner' };

  it('sends an invitation from the system org instead of refusing it', async () => {
    mockValidateBody.mockReturnValue({ emails: ['new@x.io'], role: 'admin' });
    mockSend.mockResolvedValue({
      invitation: { _id: 'inv-sys', email: 'new@x.io', role: 'admin', status: 'pending' },
      token: SECRET_TOKEN,
      emailSent: true,
    });

    const res = makeRes();
    await (sendInvitation as any)({ user: SYSTEM_ACTOR, body: {} }, res);

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ orgId: '000000000000000000000001', email: 'new@x.io' }));
    expect(res.status).not.toHaveBeenCalledWith(400);
  });
});

describe('invitation controller — audit emissions', () => {
  it('send → invitation.send with email + role, org as affectedOrgId, no token', async () => {
    mockValidateBody.mockReturnValue({ emails: ['new@x.io'], role: 'member' });
    mockSend.mockResolvedValue({
      invitation: { _id: 'inv-1', email: 'new@x.io', role: 'member', status: 'pending' },
      token: SECRET_TOKEN,
      emailSent: true,
    });

    const res = makeRes();
    await (sendInvitation as any)({ user: ACTOR, body: {} }, res);

    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'invitation.send', expect.objectContaining({
      targetType: 'invitation',
      targetId: 'inv-1',
      affectedOrgId: 'org-actor',
      details: { email: 'new@x.io', role: 'member' },
    }));
    // The audit EVENT is the options arg (index 2) — `audit()` persists that
    // plus req.user, never req.body — so scope the leak check to what's emitted.
    expect(JSON.stringify(mockAudit.mock.calls.map((c: any) => c[2]))).not.toContain(SECRET_TOKEN);
  });

  it('accept → invitation.accept files under the JOINED org (not the actor org), actor is req.user', async () => {
    mockAccept.mockResolvedValue({ invitationId: 'inv-9', organizationId: 'org-joined', email: 'joiner@x.io', role: 'admin', userId: 'u1' });

    const req: any = { user: { sub: 'u1', organizationId: 'org-actor' }, headers: {}, body: { token: SECRET_TOKEN } };
    const res = makeRes();
    await (acceptInvitation as any)(req, res);

    // Actor is the accepting user (req passed through); affectedOrgId is the
    // invitation's org — the org being JOINED, which differs from org-actor.
    expect(mockAudit).toHaveBeenCalledWith(req, 'invitation.accept', expect.objectContaining({
      targetType: 'invitation',
      targetId: 'inv-9',
      affectedOrgId: 'org-joined',
      details: { email: 'joiner@x.io', role: 'admin' },
    }));
    // The audit EVENT is the options arg (index 2) — `audit()` persists that
    // plus req.user, never req.body — so scope the leak check to what's emitted.
    expect(JSON.stringify(mockAudit.mock.calls.map((c: any) => c[2]))).not.toContain(SECRET_TOKEN);
  });

  it('revoke → invitation.revoke with the invitation facts', async () => {
    mockRevoke.mockResolvedValue({ invitationId: 'inv-2', organizationId: 'org-actor', email: 'gone@x.io', role: 'member' });

    const res = makeRes();
    await (revokeInvitation as any)({ user: { ...ACTOR, role: 'admin' }, params: { invitationId: 'inv-2' } }, res);

    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'invitation.revoke', expect.objectContaining({
      targetType: 'invitation',
      targetId: 'inv-2',
      affectedOrgId: 'org-actor',
      details: { email: 'gone@x.io', role: 'member' },
    }));
  });

  it('resend → invitation.resend with email + role', async () => {
    // A team invitation: the org it joins, not the actor's, is the affected one.
    mockResend.mockResolvedValue({ expiresAt: new Date(), delivery: 'sent', email: 're@x.io', role: 'member', organizationId: 'team-1' });

    const res = makeRes();
    await (resendInvitation as any)({ user: ACTOR, params: { invitationId: 'inv-3' } }, res);

    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'invitation.resend', expect.objectContaining({
      targetType: 'invitation',
      targetId: 'inv-3',
      affectedOrgId: 'team-1',
      details: { email: 're@x.io', role: 'member' },
    }));
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(SECRET_TOKEN);
  });

  // A resend mints a new token (only its hash is stored), which kills the old
  // link — so when no mail carried the new one, the response hands it over once,
  // as send does. Never when the email went.
  it('resend with no mail transport returns the new accept link; a sent resend does not', async () => {
    mockResend.mockResolvedValue({ expiresAt: new Date(), delivery: 'not-configured', token: SECRET_TOKEN, email: 're@x.io', role: 'member', organizationId: 'team-1' });
    const res = makeRes();
    await (resendInvitation as any)({ user: ACTOR, params: { invitationId: 'inv-3' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.acceptUrl).toMatch(new RegExp(`/invite/accept\\?token=${SECRET_TOKEN}$`));
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(SECRET_TOKEN);

    mockResend.mockResolvedValue({ expiresAt: new Date(), delivery: 'sent', token: SECRET_TOKEN, email: 're@x.io', role: 'member', organizationId: 'team-1' });
    const sentRes = makeRes();
    await (resendInvitation as any)({ user: ACTOR, params: { invitationId: 'inv-3' } }, sentRes);
    expect(JSON.stringify(sentRes.json.mock.calls)).not.toContain(SECRET_TOKEN);
  });

  // The resend has ALREADY re-armed the invitation under a new token when the
  // transport refuses: the old link is dead. A bare 500 lost the only copy of
  // the new one, and recorded nothing of a state change that did happen.
  it('resend whose email the transport refused still hands over the new link, and is audited', async () => {
    mockResend.mockResolvedValue({ expiresAt: new Date(), delivery: 'failed', token: SECRET_TOKEN, email: 're@x.io', role: 'member', organizationId: 'team-1' });
    const res = makeRes();
    await (resendInvitation as any)({ user: ACTOR, params: { invitationId: 'inv-3' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ delivery: 'failed' });
    expect(res.json.mock.calls[0][0].data.acceptUrl).toMatch(new RegExp(`/invite/accept\\?token=${SECRET_TOKEN}$`));
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'invitation.resend', expect.objectContaining({ targetId: 'inv-3' }));
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(SECRET_TOKEN);
  });
});

/**
 * The membership gate itself: an invitation is a privilege grant into an org,
 * so a caller with no active org must not reach the service — and nothing may
 * be audited on a refusal.
 */
describe('invitation controller — the requireOrgMembership gate', () => {
  it('401s an anonymous caller; no service call, no audit', async () => {
    for (const handler of [sendInvitation, revokeInvitation, resendInvitation]) {
      const res = makeRes();
      await (handler as any)({ user: undefined, body: {}, params: { invitationId: 'inv-1' } }, res);
      expect(res.status).toHaveBeenCalledWith(401);
    }
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRevoke).not.toHaveBeenCalled();
    expect(mockResend).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('400s a signed-in caller with no active organization', async () => {
    const res = makeRes();
    await (sendInvitation as any)({ user: { sub: 'u1', role: 'owner' }, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('invitation controller — a token that is not a string', () => {
  // The token is hashed with createHash().update(), which throws a TypeError for
  // an object or array: that surfaced as a 500 instead of a refused request.
  it.each([
    ['an object', { $ne: null }],
    ['an array', ['a', 'b']],
    ['a number', 42],
  ])('accept: %s is a 400 that never reaches the service', async (_label, token) => {
    const res = makeRes();
    await (acceptInvitation as any)({ user: ACTOR, headers: {}, body: { token } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it('accept-oauth: an object token is a 400', async () => {
    const res = makeRes();
    await (acceptInvitationViaOAuth as any)({ headers: {}, body: { token: { $gt: '' }, oauthProvider: 'google', code: 'c', state: 's' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
