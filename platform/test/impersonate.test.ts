// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for `impersonateUser` controller. The controller's contract:
 * sysadmin gate, refuse self-impersonation, refuse chained impersonation,
 * refuse impersonating another sysadmin, audit the start event, and
 * return a token issued by `issueImpersonationToken`.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';
const mockUserFindById = jest.fn<AnyFn>();
const mockIssueImpersonation = jest.fn<AnyFn>();
const mockAudit = jest.fn<AnyFn>();
const mockCreateRequest = jest.fn<AnyFn>();
const mockResolveAuthority = jest.fn<AnyFn>();
const mockNotifyTeam = jest.fn<AnyFn>();
const mockRequestFindById = jest.fn<AnyFn>();
const mockCanAdministerOrg = jest.fn<AnyFn>();
const mockDecide = jest.fn<AnyFn>();
const mockRevoke = jest.fn<AnyFn>();
const mockConsume = jest.fn<AnyFn>();
const mockIsSystemAdmin = jest.fn<AnyFn>();
const mockIsTenantAdminOf = jest.fn<AnyFn>();
const mockNotifyBreakglass = jest.fn<AnyFn>();
const mockResolvePolicy = jest.fn<AnyFn>();
const mockCreateBreakglass = jest.fn<AnyFn>();
const mockExpandOrgScope = jest.fn<AnyFn>();
const mockListForCaller = jest.fn<AnyFn>();
const mockPublishSessionRevocation = jest.fn<AnyFn>();
const mockDecideInitialApproval = jest.fn<AnyFn>();
const mockResolveChallengeRoute = jest.fn<AnyFn>();
const mockSendChallenge = jest.fn<AnyFn>();
const mockMarkUndeliverable = jest.fn<AnyFn>();
const mockUOFindOne = jest.fn<AnyFn>();
const mockNotifyRequester = jest.fn<AnyFn>();
const mockOutsideAccount = jest.fn<AnyFn>();
/** The redeemed record's window, which caps the session token's exp. */
const RECORD_EXPIRES_AT = new Date('2030-01-01T00:00:00Z');

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  isSystemAdmin: (...a: unknown[]) => mockIsSystemAdmin(...a),
  sendError: (res: any, status: number, msg: string) => res.status(status).json({ success: false, message: msg }),
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, statusCode: status, data }),
}));

jest.unstable_mockModule('mongoose', () => {
  class Schema {
    constructor() { /* no-op */ }
    index() { /* no-op */ }
    method() { /* no-op */ }
    pre() { /* no-op */ }
    post() { /* no-op */ }
    virtual() { return this; }
    set() { /* no-op */ }
    static Types = { Mixed: class {}, ObjectId: class {} };
  }
  return { Types: { ObjectId: class {} }, Schema, models: {}, model: jest.fn<AnyFn>() };
});

// Whether the target belongs to orgs outside the caller's account (covered in
// account-membership.test.ts); driven per test here.
jest.unstable_mockModule('../src/helpers/account-membership.js', () => ({
  hasMembershipOutsideAccount: (...a: unknown[]) => mockOutsideAccount(...a),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a) }));
const mockIncCounter = jest.fn();
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter: (...a: unknown[]) => mockIncCounter(...a) }));
/** Assert one `platform_impersonation_total` increment. */
const metered = (kind: string, outcome: string) =>
  expect(mockIncCounter).toHaveBeenCalledWith('platform_impersonation_total', { kind, outcome });
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
// Authority now depends on BOTH parties (is the caller an ancestor admin of the
// target's pinned org?), so it is resolved in the controller rather than by a
// route middleware. Stub it at that boundary; the rule itself is covered in
// impersonation-authority.test.ts.
jest.unstable_mockModule('../src/helpers/impersonation-authority.js', () => ({
  resolveImpersonationAuthority: (...a: unknown[]) => mockResolveAuthority(...a),
  isTenantAdminOf: (...a: unknown[]) => mockIsTenantAdminOf(...a),
}));
// The controller publishes an ended session so OTHER services reject it too.
jest.unstable_mockModule('../src/helpers/session-revocation.js', () => ({
  publishSessionSlotRevocation: async () => true,
  publishAccessKeyRevocation: async () => true,
  publishImpersonationSessionRevocation: (...a: unknown[]) => mockPublishSessionRevocation(...a),
}));
jest.unstable_mockModule('../src/helpers/impersonation-challenge.js', () => ({
  resolveChallengeRoute: (...a: unknown[]) => mockResolveChallengeRoute(...a),
  sendImpersonationChallenge: (...a: unknown[]) => mockSendChallenge(...a),
}));
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({
  isAncestorOrg: async () => false,
  expandOrgScope: (...a: unknown[]) => mockExpandOrgScope(...a),
}));
jest.unstable_mockModule('../src/helpers/impersonation-policy.js', () => ({
  resolveEffectiveImpersonationPolicy: (...a: unknown[]) => mockResolvePolicy(...a),
}));
jest.unstable_mockModule('../src/helpers/impersonation-notify.js', () => ({
  notifyTeamOfAncestorImpersonation: (...a: unknown[]) => mockNotifyTeam(...a),
  notifyOrgOfBreakglass: (...a: unknown[]) => mockNotifyBreakglass(...a),
  notifyRequesterOfDecision: (...a: unknown[]) => mockNotifyRequester(...a),
}));
jest.unstable_mockModule('../src/models/index.js', () => ({
  // Linking stubs: user-profile/auth SUTs import these from the models barrel.
  PersonalAccessToken: {},
  UserPreferences: {},
  User: { findById: (...a: unknown[]) => mockUserFindById(...a) },
  // The decide/revoke controllers load the request to authorize the decider.
  ImpersonationRequest: { findById: (...a: unknown[]) => mockRequestFindById(...a) },
  UserOrganization: { findOne: (...a: unknown[]) => mockUOFindOne(...a) },
}));
jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (v: unknown) => v }));
jest.unstable_mockModule('../src/services/session/membership-context.js', () => ({
  resolveOrgMembership: jest.fn(async () => undefined),
}));
jest.unstable_mockModule('../src/services/session/access-tokens.js', () => ({
  enforceOrgAssurance: async (_u: unknown, _m: unknown, a: unknown) => a,
  // Session-auth helpers the controllers now import (see utils/token.ts).
  signInAuth: () => ({ amr: ['pwd'], aal: 1, authTime: new Date(0) }),
  authFromClaims: () => ({ amr: ['pwd'], aal: 1, authTime: new Date(0) }),
  signApiKeyToken: jest.fn<AnyFn>(),
  signServiceAccountToken: jest.fn<AnyFn>(),
  issueImpersonationToken: (...a: unknown[]) => mockIssueImpersonation(...a),
}));
jest.unstable_mockModule('../src/services/session/refresh-sessions.js', () => ({
  hashRefreshToken: (t: string) => `h:${t}`,
  findRefreshSession: jest.fn(async () => undefined),
}));
// This is a CONTROLLER test: stub the request lifecycle at the service boundary
// the same way the token helper is stubbed. The service's own state machine is
// covered in impersonation-request.test.ts.
jest.unstable_mockModule('../src/services/impersonation-service.js', () => ({
  impersonationService: {
    createRequest: (...a: unknown[]) => mockCreateRequest(...a),
    consume: (...a: unknown[]) => mockConsume(...a),
    decide: (...a: unknown[]) => mockDecide(...a),
    revoke: (...a: unknown[]) => mockRevoke(...a),
    createBreakglassRequest: (...a: unknown[]) => mockCreateBreakglass(...a),
    listForCaller: (...a: unknown[]) => mockListForCaller(...a),
    markUndeliverable: (...a: unknown[]) => mockMarkUndeliverable(...a),
  },
  // The decision itself is covered exhaustively in impersonation-request.test.ts;
  // here it's stubbed so each controller branch can be driven directly.
  decideInitialApproval: (...a: unknown[]) => mockDecideInitialApproval(...a),
}));

const {
  impersonateUser, redeemImpersonationRequest, decideImpersonationRequest, breakglassImpersonation,
  listImpersonationRequests, revokeImpersonationSession,
} = await import('../src/controllers/impersonate.js');


function mockRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

beforeEach(() => {
  mockIncCounter.mockClear();
  mockUserFindById.mockReset();
  mockResolveAuthority.mockReset().mockResolvedValue({ kind: 'sysadmin' });
  mockNotifyTeam.mockReset().mockResolvedValue(undefined);
  mockRequestFindById.mockReset();
  mockCanAdministerOrg.mockReset().mockResolvedValue(false);
  mockDecide.mockReset();
  mockRevoke.mockReset();
  mockIsSystemAdmin.mockReset().mockReturnValue(false);
  mockIsTenantAdminOf.mockReset().mockResolvedValue(false);
  mockNotifyBreakglass.mockReset().mockResolvedValue({ attempted: 2, delivered: 2 });
  mockResolvePolicy.mockReset().mockResolvedValue({ policy: 'open', allowSelfApproval: true, resolved: true });
  mockCreateBreakglass.mockReset();
  mockExpandOrgScope.mockReset().mockResolvedValue([]);
  mockListForCaller.mockReset().mockResolvedValue({ requests: [], total: 0, limit: 20, offset: 0 });
  mockPublishSessionRevocation.mockReset().mockResolvedValue(true);
  // Default: an `open` org, so pre-existing happy-path tests still start a session.
  mockDecideInitialApproval.mockReset().mockReturnValue({ kind: 'approved', reason: 'policy_open' });
  mockResolveChallengeRoute.mockReset().mockImplementation((mode: string) => ({ ok: true, mode }));
  mockSendChallenge.mockReset().mockResolvedValue({ attempted: 1, delivered: 1 });
  mockMarkUndeliverable.mockReset().mockResolvedValue(undefined);
  mockNotifyRequester.mockReset().mockResolvedValue(undefined);
  mockUOFindOne.mockReset().mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ _id: 'm1' }) }) });
  mockIssueImpersonation.mockReset();
  mockAudit.mockReset();
  // Default: the request opens already-approved and redeems cleanly, which is
  // what happens while no org requires consent.
  mockCreateRequest.mockReset().mockResolvedValue({ id: 'req-1', status: 'approved', approvalReason: 'policy_open' });
  mockConsume.mockReset().mockResolvedValue({ ok: true, expiresAt: RECORD_EXPIRES_AT });
  mockOutsideAccount.mockReset().mockResolvedValue(false);
});

describe('impersonateUser', () => {
  it('returns 403 when the caller has no authority over the target', async () => {
    mockResolveAuthority.mockResolvedValue({ kind: 'none' });
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-target' }),
    });
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'u1' }, params: { userId: 'target' } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
    // Refused BEFORE a request record exists — a denied attempt must not leave
    // a spurious approved row behind.
    expect(mockCreateRequest).not.toHaveBeenCalled();
  });

  it('refuses impersonating yourself under a re-cased id', async () => {
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'aaaaaaaaaaaaaaaaaaaaaaaa' }, params: { userId: 'AAAAAAAAAAAAAAAAAAAAAAAA' } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('passes ancestor authority through and informs the team', async () => {
    mockResolveAuthority.mockResolvedValue({ kind: 'ancestor', viaOrgId: 'org-parent' });
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-team' }),
    });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'parent-admin', organizationId: 'org-parent' }, params: { userId: 'target' } }, res,
    );

    // The reason is what a reviewer reads to tell "nobody was asked" from
    // "someone said yes". An ancestor is decided as such, and the policy is skipped.
    expect(mockDecideInitialApproval).toHaveBeenCalledWith({ ancestorAuthority: true, policy: undefined });
    // Informed, not asked.
    expect(mockNotifyTeam).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 'org-team', requesterId: 'parent-admin', targetUserId: 'target' }),
    );
  });

  it('ancestor authority does NOT skip consent for a target who also belongs to orgs outside the account', async () => {
    mockResolveAuthority.mockResolvedValue({ kind: 'ancestor', viaOrgId: 'org-parent' });
    mockOutsideAccount.mockResolvedValue(true);
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-team' }),
    });
    mockCreateRequest.mockResolvedValue({ id: 'req-9', status: 'pending' });

    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'parent-admin', organizationId: 'org-parent' }, params: { userId: 'target' } }, res,
    );

    expect(mockOutsideAccount).toHaveBeenCalledWith('target', 'org-parent');
    // Not auto-approved: pending, routed to the PERSON, who alone may answer it.
    expect(mockDecideInitialApproval).not.toHaveBeenCalled();
    expect(mockCreateRequest).toHaveBeenCalledWith(expect.objectContaining({
      decision: { kind: 'pending' }, approverMode: 'user', approverUserId: 'target', subjectConsentRequired: true,
    }));
    expect(mockSendChallenge).toHaveBeenCalledWith(expect.objectContaining({ mode: 'user', targetUserId: 'target' }));
    expect(res.status).toHaveBeenCalledWith(202);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
    expect(mockNotifyTeam).not.toHaveBeenCalled();
  });

  it('refuses an explicit org_admin route when only the person may consent (never silently rerouted)', async () => {
    mockResolveAuthority.mockResolvedValue({ kind: 'ancestor', viaOrgId: 'org-parent' });
    mockOutsideAccount.mockResolvedValue(true);
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-team' }),
    });

    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'parent-admin', organizationId: 'org-parent' }, params: { userId: 'target' }, body: { approverMode: 'org_admin' } }, res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockCreateRequest).not.toHaveBeenCalled();
  });

  it('does not consult outside memberships on the platform path', async () => {
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-team' }),
    });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'sysadmin' }, params: { userId: 'target' } }, res,
    );
    // The vendor path is governed by the org's consent policy already.
    expect(mockOutsideAccount).not.toHaveBeenCalled();
  });

  it('does NOT send the team notice on the sysadmin path', async () => {
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-team' }),
    });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'sysadmin' }, params: { userId: 'target' } }, res,
    );

    // The notice explains PARENT-org access specifically; sending it for a
    // platform operator would misdescribe what happened.
    expect(mockNotifyTeam).not.toHaveBeenCalled();
  });

  it('refuses to impersonate from within an existing impersonation session', async () => {
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'u1', impersonatorId: 'orig' }, params: { userId: 'target' } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
  });

  it('refuses self-impersonation', async () => {
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'u1' }, params: { userId: 'u1' } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 404 when target does not exist', async () => {
    // Controller now does `User.findById(...).select('+isSuperAdmin')` to opt
    // into a `select: false` field — mock must return a thenable-on-.select().
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue(null) });
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'sysadmin' }, params: { userId: 'missing' } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('refuses to impersonate another sysadmin', async () => {
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'other-sysadmin', isSuperAdmin: true }),
    });
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'sysadmin' }, params: { userId: 'other-sysadmin' } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
  });

  it('issues a token and audits the start event on the happy path', async () => {
    mockUserFindById.mockReturnValue({
      select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-target' }),
    });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    const req: any = { user: { sub: 'sysadmin' }, params: { userId: 'target' } };
    const res = mockRes();
    await (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(req, res);

    // The session's org is passed EXPLICITLY (third arg) rather than derived
    // inside the token helper — the org is a property of the request, not of the
    // target's browsing history. Today it's the target's active org.
    expect(mockIssueImpersonation).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'target' }),
      'sysadmin',
      'org-target',
      expect.any(String), // the session jti
      // The OPERATOR's own sign-in context — the session inherits it, never raises it.
      expect.objectContaining({ amr: expect.any(Array), aal: 1 }),
      undefined,
      // The token's exp is capped at the redeemed record's window.
      RECORD_EXPIRES_AT,
    );
    // The impersonator at session start IS the actor (the sysadmin), already
    // captured as the event's actorId — so it's no longer duplicated into
    // `details`. Events performed LATER under the issued token carry the
    // sysadmin in the first-class `impersonatorId` field instead.
    // `affectedOrgId` is the IMPERSONATED user's org so it surfaces in that org's
    // audit view (not the sysadmin's system org).
    expect(mockAudit).toHaveBeenCalledWith(req, 'admin.impersonate.start', expect.objectContaining({
      targetType: 'user',
      targetId: 'target',
      affectedOrgId: 'org-target',
      details: expect.objectContaining({ expiresIn: 900 }),
    }));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ accessToken: 'imp.jwt', expiresIn: 900, targetUserId: 'target' }),
    }));
    metered('consented', 'started');
  });
});


describe('redeemImpersonationRequest', () => {
  const leanOf = (doc: unknown) => ({ lean: () => Promise.resolve(doc) });
  const call = (user: any, id = 'req-1') => {
    const res = mockRes();
    return (redeemImpersonationRequest as unknown as (req: any, res: any) => Promise<void>)(
      { user, params: { id } }, res,
    ).then(() => res);
  };

  it('lets the requester redeem an approved request for a token', async () => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin', targetUserId: 'target', organizationId: 'org-a', approvalReason: 'consent',
    }));
    mockUserFindById.mockImplementation((id: unknown) => ({
      select: jest.fn<AnyFn>().mockResolvedValue(id === 'sysadmin'
        ? { _id: 'sysadmin', isSuperAdmin: true, tokenVersion: 4, claimsVersion: 2 }
        : { _id: 'target', isSuperAdmin: false }),
    }));
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    const res = await call({ sub: 'sysadmin' });

    expect(res.status).toHaveBeenCalledWith(200);
    // Redeemed through the SAME single-use gate and token path as inline
    // sessions — stamping the OPERATOR's state so revoking them ends the session.
    expect(mockConsume).toHaveBeenCalledWith('req-1', expect.any(String), { tokenVersion: 4, claimsVersion: 2, isSuperAdmin: true });
    metered('consented', 'started');
    expect(mockIssueImpersonation).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'target' }), 'sysadmin', 'org-a', expect.any(String),
      expect.objectContaining({ amr: expect.any(Array), aal: 1 }), undefined, RECORD_EXPIRES_AT,
    );
  });

  it('refuses to redeem when the operator record is gone', async () => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin', targetUserId: 'target', organizationId: 'org-a', approvalReason: 'consent',
    }));
    mockUserFindById.mockImplementation((id: unknown) => ({
      select: jest.fn<AnyFn>().mockResolvedValue(id === 'sysadmin' ? null : { _id: 'target', isSuperAdmin: false }),
    }));

    const res = await call({ sub: 'sysadmin' });

    expect(res.status).toHaveBeenCalledWith(409);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
    metered('consented', 'not_redeemable');
  });

  it('refuses anyone other than the requester — an approval is not a bearer ticket', async () => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin', targetUserId: 'target' }));

    const res = await call({ sub: 'someone-who-learned-the-id' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
  });

  it('re-checks the target is not a sysadmin at redemption time', async () => {
    // The target may have been promoted during the up-to-an-hour approval window.
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin', targetUserId: 'target' }));
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: true }) });

    const res = await call({ sub: 'sysadmin' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it('re-resolves the requester\'s authority at redemption — lost authority gets no token', async () => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'parent-admin', targetUserId: 'target', organizationId: 'team-a' }));
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false }) });
    // Approved while they administered the parent org; demoted since.
    mockResolveAuthority.mockResolvedValue({ kind: 'none' });

    const res = await call({ sub: 'parent-admin' });

    expect(mockResolveAuthority).toHaveBeenCalledWith(expect.anything(), 'team-a');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
  });

  it('break-glass: refuses a requester who is no longer a sysadmin', async () => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'ex-sysadmin', targetUserId: 'target', organizationId: 'org-a', breakglass: true }));
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false }) });
    mockIsSystemAdmin.mockReturnValue(false);
    // Even if an ancestor-org path would admit them, break-glass is sysadmin-only.
    mockResolveAuthority.mockResolvedValue({ kind: 'ancestor', viaOrgId: 'root' });

    const res = await call({ sub: 'ex-sysadmin' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it('break-glass: a sysadmin requester still redeems', async () => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin', targetUserId: 'target', organizationId: 'org-a', breakglass: true }));
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false }) });
    mockIsSystemAdmin.mockReturnValue(true);
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    const res = await call({ sub: 'sysadmin' });

    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses redemption from inside an impersonation session', async () => {
    const res = await call({ sub: 'sysadmin', impersonatorId: 'orig' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockRequestFindById).not.toHaveBeenCalled();
  });

  it('reports a request that is no longer redeemable', async () => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin', targetUserId: 'target' }));
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ _id: 'target', isSuperAdmin: false }) });
    mockConsume.mockResolvedValue({ ok: false, code: 'IMP_EXPIRED' });

    const res = await call({ sub: 'sysadmin' });

    expect(res.status).toHaveBeenCalledWith(409);
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
  });
});


/** A pending request only the target may decide (ancestor → cross-account target). */
const SUBJECT_CONSENT_REQUEST = {
  requesterId: 'parent-admin',
  targetUserId: 't',
  organizationId: 'org-team',
  approverMode: 'user',
  approverUserId: 't',
  subjectConsentRequired: true,
};

describe('decideImpersonationRequest — authorization', () => {
  const leanOf = (doc: unknown) => ({ lean: () => Promise.resolve(doc) });
  const decide = (user: any, approve = true) => {
    const res = mockRes();
    return (decideImpersonationRequest as unknown as (req: any, res: any) => Promise<void>)(
      { user, params: { id: 'req-1' }, body: { approve } }, res,
    ).then(() => res);
  };

  it('REFUSES a requester deciding their OWN request — the consent bypass', async () => {
    // Without this, a sysadmin opens a consent request and approves it themselves.
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin', targetUserId: 't', organizationId: 'org-a' }));
    mockIsSystemAdmin.mockReturnValue(true);
    // Grant EVERY other form of authority, as reality would for a sysadmin who
    // also administers the org. canAdministerOrg really does return true for any
    // sysadmin. With these defaulted to false the test passed on the old, buggy
    // code too — so it proved nothing. Now the ONLY thing that can refuse this is
    // the requester-cannot-decide-their-own guard.
    mockCanAdministerOrg.mockResolvedValue(true);
    mockIsTenantAdminOf.mockResolvedValue(true);

    const res = await decide({ sub: 'sysadmin' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockDecide).not.toHaveBeenCalled();
  });

  it('REFUSES a different sysadmin approving a tenant CONSENT request', async () => {
    // Consent belongs to the tenant. Sysadmin status must not confer it —
    // canAdministerOrg would have returned true here.
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin-a', targetUserId: 't', organizationId: 'org-a' }));
    mockIsSystemAdmin.mockReturnValue(true);
    mockCanAdministerOrg.mockResolvedValue(true);
    mockIsTenantAdminOf.mockResolvedValue(false);

    const res = await decide({ sub: 'sysadmin-b' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockDecide).not.toHaveBeenCalled();
  });

  it('REFUSES a tenant admin deciding a request that needs the PERSON\'s consent', async () => {
    // An ancestor reaching a target who belongs to other accounts: an admin of
    // the pinned org is the requester's colleague, not the person consenting.
    mockRequestFindById.mockReturnValue(leanOf(SUBJECT_CONSENT_REQUEST));
    mockIsTenantAdminOf.mockResolvedValue(true);

    const res = await decide({ sub: 'other-parent-admin', organizationId: 'org-parent' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockDecide).not.toHaveBeenCalled();
  });

  it('lets the person themselves decide a subject-consent request', async () => {
    mockRequestFindById.mockReturnValue(leanOf(SUBJECT_CONSENT_REQUEST));
    mockDecide.mockResolvedValue({ ok: true, request: { status: 'approved' } });

    const res = await decide({ sub: 't' });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockDecide).toHaveBeenCalledWith('req-1', 't', true, false);
  });

  it('lets a genuine tenant admin decide a consent request', async () => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'sysadmin', targetUserId: 't', organizationId: 'org-a' }));
    mockIsTenantAdminOf.mockResolvedValue(true);
    mockDecide.mockResolvedValue({ ok: true, request: { status: 'approved' } });

    const res = await decide({ sub: 'org-admin', organizationId: 'org-a' });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockDecide).toHaveBeenCalledWith('req-1', 'org-admin', true, false);
  });

  it('REFUSES the SUBJECT deciding an org_admin-routed request, even when they are an admin of the org', async () => {
    // An org that forbids self-approval routes every challenge to its admins;
    // a target who is one of them must not answer for their own account.
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin', targetUserId: 'admin-target', organizationId: 'org-a', approverMode: 'org_admin',
    }));
    mockIsTenantAdminOf.mockResolvedValue(true);

    const res = await decide({ sub: 'admin-target', organizationId: 'org-a' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockDecide).not.toHaveBeenCalled();
  });

  it('lets the named approver decide', async () => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin', targetUserId: 't', organizationId: 'org-a', approverUserId: 'the-user',
    }));
    mockDecide.mockResolvedValue({ ok: true, request: { status: 'approved' } });

    const res = await decide({ sub: 'the-user' });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('FOUR-EYES: a second sysadmin may approve break-glass', async () => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin-a', targetUserId: 't', organizationId: 'org-a', breakglass: true,
    }));
    mockIsSystemAdmin.mockReturnValue(true);
    mockDecide.mockResolvedValue({ ok: true, request: { status: 'approved' } });

    const res = await decide({ sub: 'sysadmin-b' });

    expect(res.status).toHaveBeenCalledWith(200);
    // Recorded as breakglass, not consent — nobody in the tenant said yes.
    expect(mockDecide).toHaveBeenCalledWith('req-1', 'sysadmin-b', true, true);
    metered('breakglass', 'approved');
  });

  it('FOUR-EYES: a tenant admin may NOT approve break-glass', async () => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin-a', targetUserId: 't', organizationId: 'org-a', breakglass: true,
    }));
    mockIsTenantAdminOf.mockResolvedValue(true);

    const res = await decide({ sub: 'org-admin', organizationId: 'org-a' });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockDecide).not.toHaveBeenCalled();
  });

  it('FOUR-EYES: the requesting sysadmin cannot be their own second pair of eyes', async () => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'sysadmin-a', targetUserId: 't', organizationId: 'org-a', breakglass: true,
    }));
    mockIsSystemAdmin.mockReturnValue(true);

    const res = await decide({ sub: 'sysadmin-a' });
    expect(res.status).toHaveBeenCalledWith(403);
  });
});

describe('breakglassImpersonation', () => {
  const justification = 'Production incident INC-123: customer pipelines failing';
  const target = { _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-a' };
  const call = (user: any, body: any) => {
    const res = mockRes();
    return (breakglassImpersonation as unknown as (req: any, res: any) => Promise<void>)(
      { user, params: { userId: 'target' }, body }, res,
    ).then(() => res);
  };

  beforeEach(() => {
    mockIsSystemAdmin.mockReturnValue(true);
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue(target) });
  });

  it('is sysadmin only', async () => {
    mockIsSystemAdmin.mockReturnValue(false);
    const res = await call({ sub: 'org-admin' }, { justification });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockCreateBreakglass).not.toHaveBeenCalled();
  });

  it('refuses break-glass into your own account under a re-cased id', async () => {
    const res = mockRes();
    await (breakglassImpersonation as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'aaaaaaaaaaaaaaaaaaaaaaaa' }, params: { userId: 'AAAAAAAAAAAAAAAAAAAAAAAA' }, body: { justification } }, res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockCreateBreakglass).not.toHaveBeenCalled();
  });

  it('requires a real written justification', async () => {
    const res = await call({ sub: 'sysadmin' }, { justification: 'urgent' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockCreateBreakglass).not.toHaveBeenCalled();
  });

  it('refuses a user with no organization — there is nobody to notify', async () => {
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ ...target, lastActiveOrgId: undefined }) });
    const res = await call({ sub: 'sysadmin' }, { justification });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockCreateBreakglass).not.toHaveBeenCalled();
  });

  it('issues a token immediately when no second sysadmin is required, and notifies loudly', async () => {
    mockCreateBreakglass.mockResolvedValue({ request: { id: 'req-9' }, fourEyes: null, recentCount: 0 });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    const res = await call({ sub: 'sysadmin' }, { justification });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockNotifyBreakglass).toHaveBeenCalledWith(expect.objectContaining({
      orgId: 'org-a', justification, awaitingSecondSysadmin: false,
    }));
    // Audited as break-glass, never as an ordinary start.
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'admin.impersonate.breakglass', expect.anything());
    metered('breakglass', 'started');
  });

  it('issues NOTHING when a second sysadmin is required', async () => {
    mockCreateBreakglass.mockResolvedValue({ request: { id: 'req-9' }, fourEyes: 'policy_denied', recentCount: 0 });

    const res = await call({ sub: 'sysadmin' }, { justification });

    expect(res.status).toHaveBeenCalledWith(202);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
    expect(mockNotifyBreakglass).toHaveBeenCalledWith(expect.objectContaining({ awaitingSecondSysadmin: true }));
    metered('breakglass', 'pending');
  });

  it('records how many admins were actually reached, so a silent notice failure is visible', async () => {
    mockCreateBreakglass.mockResolvedValue({ request: { id: 'req-9' }, fourEyes: null, recentCount: 0 });
    mockNotifyBreakglass.mockResolvedValue({ attempted: 3, delivered: 0 });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });

    await call({ sub: 'sysadmin' }, { justification });

    const breakglassAudit = mockAudit.mock.calls.find((c) => c[1] === 'admin.impersonate.breakglass')!;
    expect((breakglassAudit[2] as any).details.notified).toEqual({ attempted: 3, delivered: 0 });
  });
});


describe('listImpersonationRequests', () => {
  const list = (user: any, view?: string, extra: Record<string, string> = {}) => {
    const res = mockRes();
    return (listImpersonationRequests as unknown as (req: any, res: any) => Promise<void>)(
      { user, query: view === undefined ? extra : { view, ...extra } }, res,
    ).then(() => res);
  };

  it('rejects an unknown view', async () => {
    const res = await list({ sub: 'me' }, 'everything');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockListForCaller).not.toHaveBeenCalled();
  });

  it('gives an ordinary user NO admin org scope and no approver authority', async () => {
    await list({ sub: 'me', organizationId: 'org-a' }, 'to-decide');

    expect(mockExpandOrgScope).not.toHaveBeenCalled();
    expect(mockListForCaller).toHaveBeenCalledWith({ userId: 'me', isSysadmin: false, adminOrgIds: [], canApprove: false }, 'to-decide', { limit: undefined, offset: undefined });
  });

  it('forwards the raw limit/offset (the service clamps them) and returns a pagination envelope', async () => {
    mockListForCaller.mockResolvedValue({ requests: [{ id: 'r1' }], total: 45, limit: 20, offset: 20 });

    const res = await list({ sub: 'me' }, 'mine', { limit: '20', offset: '20' });

    expect(mockListForCaller).toHaveBeenCalledWith(expect.anything(), 'mine', { limit: '20', offset: '20' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: { requests: [{ id: 'r1' }], pagination: { total: 45, offset: 20, limit: 20, hasMore: true } },
    }));
  });

  it('scopes a tenant admin to their active org subtree', async () => {
    mockExpandOrgScope.mockResolvedValue(['org-a', 'team-1']);

    // `isOrgAdmin` runs for real (see helpers/controller-helper-mock.ts) and
    // reads `req.user.role`, so tenant-admin authority is expressed by the
    // FIXTURE rather than by stubbing the predicate.
    // `impersonation:approve` likewise comes from the FIXTURE — it is in the
    // admin bundle, so a real admin holds it; the controller forwards it as
    // `canApprove` so the to-decide view cannot list rows whose Approve would
    // 403.
    await list({ sub: 'admin', organizationId: 'org-a', role: 'admin', permissions: ['impersonation:approve'] }, 'to-decide');

    expect(mockExpandOrgScope).toHaveBeenCalledWith('org-a');
    expect(mockListForCaller).toHaveBeenCalledWith(
      { userId: 'admin', isSysadmin: false, adminOrgIds: ['org-a', 'team-1'], canApprove: true }, 'to-decide', { limit: undefined, offset: undefined },
    );
  });

  // The delegation case: an admin whose Role withholds `impersonation:approve`
  // still has the subtree (it widens the revocable-sessions view) but must not
  // be offered a consent queue they cannot act on.
  it('forwards canApprove: false for an admin whose Role withholds impersonation:approve', async () => {
    mockExpandOrgScope.mockResolvedValue(['org-a']);

    await list({ sub: 'admin', organizationId: 'org-a', role: 'admin', permissions: ['members:manage'] }, 'to-decide');

    expect(mockListForCaller).toHaveBeenCalledWith(
      { userId: 'admin', isSysadmin: false, adminOrgIds: ['org-a'], canApprove: false }, 'to-decide', { limit: undefined, offset: undefined },
    );
  });

  it('does NOT widen a sysadmin\'s org scope — sysadmin reach is applied per view', async () => {
    mockIsSystemAdmin.mockReturnValue(true);

    await list({ sub: 'sys', organizationId: 'system', isSuperAdmin: true }, 'to-decide');

    // `canApprove` is true for the flag (implicit-all), and it buys nothing
    // here: with an empty subtree the to-decide branch only adds the
    // break-glass queue, which is what `isSysadmin` is for.
    expect(mockListForCaller).toHaveBeenCalledWith({ userId: 'sys', isSysadmin: true, adminOrgIds: [], canApprove: true }, 'to-decide', { limit: undefined, offset: undefined });
  });
});


describe('revokeImpersonationSession — cross-service', () => {
  const leanOf = (doc: unknown) => ({ lean: () => Promise.resolve(doc) });
  const revoke = (user: any) => {
    const res = mockRes();
    return (revokeImpersonationSession as unknown as (req: any, res: any) => Promise<void>)(
      { user, params: { id: 'req-1' } }, res,
    ).then(() => res);
  };
  const consumedAt = new Date();

  beforeEach(() => {
    mockRequestFindById.mockReturnValue(leanOf({ requesterId: 'op', targetUserId: 'me', organizationId: 'org-a' }));
    mockRevoke.mockResolvedValue({ ok: true, request: { jti: 'sess-1', consumedAt } });
  });

  it('publishes the ended session so every other service rejects it', async () => {
    await revoke({ sub: 'me' });
    expect(mockPublishSessionRevocation).toHaveBeenCalledWith('sess-1', consumedAt);
  });

  it('tells the caller when it ended everywhere', async () => {
    const res = await revoke({ sub: 'me' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'revoked', revokedEverywhere: true }),
    }));
  });

  it('tells the caller when it did NOT — never reports success while the token still works elsewhere', async () => {
    mockPublishSessionRevocation.mockResolvedValue(false);
    const res = await revoke({ sub: 'me' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ revokedEverywhere: false }),
    }));
  });
});


describe('impersonateUser — consent enforcement', () => {
  const target = { _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-a' };
  const start = (body: any = {}) => {
    const res = mockRes();
    return (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'sysadmin' }, params: { userId: 'target' }, body }, res,
    ).then(() => res);
  };

  beforeEach(() => {
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue(target) });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });
  });

  it('consults the org\'s EFFECTIVE policy', async () => {
    await start();
    expect(mockResolvePolicy).toHaveBeenCalledWith('org-a');
    expect(mockDecideInitialApproval).toHaveBeenCalledWith(expect.objectContaining({ ancestorAuthority: false }));
  });

  it('under CONSENT: issues NO token, sends the challenge, answers 202 pending', async () => {
    mockResolvePolicy.mockResolvedValue({ policy: 'consent', allowSelfApproval: true, resolved: true });
    mockDecideInitialApproval.mockReturnValue({ kind: 'pending' });

    const res = await start({ reason: 'ticket #9' });

    expect(res.status).toHaveBeenCalledWith(202);
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockSendChallenge).toHaveBeenCalledWith(expect.objectContaining({ mode: 'user', orgId: 'org-a', reason: 'ticket #9' }));
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'admin.impersonate.request', expect.anything());
  });

  it('under CONSENT with self-approval forbidden: the DEFAULT route is the org admins', async () => {
    mockResolvePolicy.mockResolvedValue({ policy: 'consent', allowSelfApproval: false, resolved: true });
    mockDecideInitialApproval.mockReturnValue({ kind: 'pending' });

    await start();

    // No choice was made, so this is a default — not a silent reroute.
    expect(mockResolveChallengeRoute).toHaveBeenCalledWith('org_admin', false);
    expect(mockCreateRequest).toHaveBeenCalledWith(expect.objectContaining({ approverMode: 'org_admin', approverUserId: undefined }));
  });

  it('an EXPLICIT user route the org forbids is REFUSED, not rerouted', async () => {
    mockResolvePolicy.mockResolvedValue({ policy: 'consent', allowSelfApproval: false, resolved: true });
    mockDecideInitialApproval.mockReturnValue({ kind: 'pending' });
    mockResolveChallengeRoute.mockReturnValue({ ok: false, code: 'IMPERSONATION_SELF_APPROVAL_FORBIDDEN' });

    const res = await start({ approverMode: 'user' });

    expect(mockResolveChallengeRoute).toHaveBeenCalledWith('user', false);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockCreateRequest).not.toHaveBeenCalled();
  });

  it('under DENIED: refused before any record exists', async () => {
    mockResolvePolicy.mockResolvedValue({ policy: 'denied', allowSelfApproval: true, resolved: true });
    mockDecideInitialApproval.mockReturnValue({ kind: 'refused' });

    const res = await start();

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockCreateRequest).not.toHaveBeenCalled();
    expect(mockIssueImpersonation).not.toHaveBeenCalled();
  });

  it('when the challenge reaches NOBODY: marks it undeliverable and says so, not pending', async () => {
    mockResolvePolicy.mockResolvedValue({ policy: 'consent', allowSelfApproval: true, resolved: true });
    mockDecideInitialApproval.mockReturnValue({ kind: 'pending' });
    mockSendChallenge.mockResolvedValue({ attempted: 1, delivered: 0 });

    const res = await start();

    expect(mockMarkUndeliverable).toHaveBeenCalledWith('req-1');
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('refuses a target with no organization', async () => {
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue({ ...target, lastActiveOrgId: undefined }) });

    const res = await start();

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockCreateRequest).not.toHaveBeenCalled();
  });

  it('under OPEN: starts the session immediately', async () => {
    const res = await start();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockIssueImpersonation).toHaveBeenCalled();
    expect(mockSendChallenge).not.toHaveBeenCalled();
  });

  it('an ancestor admin skips the policy entirely', async () => {
    mockResolveAuthority.mockResolvedValue({ kind: 'ancestor', viaOrgId: 'org-parent' });
    mockDecideInitialApproval.mockReturnValue({ kind: 'approved', reason: 'ancestor_authority' });

    await start();

    expect(mockResolvePolicy).not.toHaveBeenCalled();
    expect(mockDecideInitialApproval).toHaveBeenCalledWith({ ancestorAuthority: true, policy: undefined });
  });
});


describe('impersonateUser — explicit organization', () => {
  const target = { _id: 'target', isSuperAdmin: false, lastActiveOrgId: 'org-parent' };
  const start = (body: any) => {
    const res = mockRes();
    return (impersonateUser as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'parent-admin', organizationId: 'org-parent' }, params: { userId: 'target' }, body }, res,
    ).then(() => res);
  };

  beforeEach(() => {
    mockUserFindById.mockReturnValue({ select: jest.fn<AnyFn>().mockResolvedValue(target) });
    mockIssueImpersonation.mockResolvedValue({ accessToken: 'imp.jwt', expiresIn: 900 });
  });

  it('pins the session to the NAMED team, not the target\'s last active org', async () => {
    // Last active in the parent — pinning there would make this the parent
    // admin's OWN org, and the request would be refused.
    mockResolveAuthority.mockResolvedValue({ kind: 'ancestor', viaOrgId: 'org-parent' });

    await start({ orgId: 'team-1' });

    expect(mockResolveAuthority).toHaveBeenCalledWith(expect.anything(), 'team-1');
    expect(mockCreateRequest).toHaveBeenCalledWith(expect.objectContaining({ orgId: 'team-1' }));
  });

  it('refuses a named org the target is not an active member of', async () => {
    mockUOFindOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(null) }) });

    const res = await start({ orgId: 'some-other-org' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockResolveAuthority).not.toHaveBeenCalled();
    expect(mockCreateRequest).not.toHaveBeenCalled();
  });

  it('falls back to the target\'s active org when none is named', async () => {
    await start({});
    expect(mockResolveAuthority).toHaveBeenCalledWith(expect.anything(), 'org-parent');
    expect(mockUOFindOne).not.toHaveBeenCalled();
  });
});


describe('decideImpersonationRequest — requester is told', () => {
  const leanOf = (doc: unknown) => ({ lean: () => Promise.resolve(doc) });
  const decide = (approve: boolean) => {
    const res = mockRes();
    return (decideImpersonationRequest as unknown as (req: any, res: any) => Promise<void>)(
      { user: { sub: 'the-user' }, params: { id: 'req-1' }, body: { approve } }, res,
    ).then(() => res);
  };

  beforeEach(() => {
    mockRequestFindById.mockReturnValue(leanOf({
      requesterId: 'op', targetUserId: 'the-user', organizationId: 'org-a', approverUserId: 'the-user',
    }));
    mockDecide.mockResolvedValue({ ok: true, request: { status: 'approved' } });
  });

  it('notifies the requester when their request is APPROVED', async () => {
    await decide(true);
    expect(mockNotifyRequester).toHaveBeenCalledWith({
      requesterId: 'op', targetUserId: 'the-user', deciderId: 'the-user', approved: true, breakglass: false,
    });
  });

  it('notifies the requester when their request is DENIED', async () => {
    mockDecide.mockResolvedValue({ ok: true, request: { status: 'denied' } });
    await decide(false);
    expect(mockNotifyRequester).toHaveBeenCalledWith(expect.objectContaining({ approved: false }));
  });

  it('does not notify when the decision did not land (already answered)', async () => {
    mockDecide.mockResolvedValue({ ok: false, code: 'IMP_ALREADY_DECIDED' });
    await decide(true);
    expect(mockNotifyRequester).not.toHaveBeenCalled();
  });
});
