// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Unit tests for AuthService.register + resolveSwitchTarget.
 *
 * The transaction body is exercised via a `withMongoTransaction` stub that
 * simply invokes the callback with a fake session — the model layer is fully
 * mocked, so what we assert is the ORCHESTRATION: dup-check short-circuits,
 * the `system`-org privileged branch sets tier/quotas/id, and a mid-flight
 * model failure propagates out (nothing downstream of the failure runs — the
 * real tx would abort, leaving no partial user/org/membership).
 */

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockUserExists = jest.fn<AnyFn>();
const mockUserFindOne = jest.fn<AnyFn>();
const mockUserSave = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUserUpdateOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUserFindById = jest.fn<AnyFn>();
const mockOrgCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockOrgUpdateOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockOrgFind = jest.fn<AnyFn>();
const mockOrgFindById = jest.fn<AnyFn>();
const mockOrgExists = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockOrgCountDocuments = jest.fn<(...a: unknown[]) => Promise<number>>();
const mockOrgFindOne = jest.fn<AnyFn>();
const mockUserOrgCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUserOrgFindOne = jest.fn<AnyFn>();
const mockSeedDefaultGroups = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockResolveOrgAuthority = jest.fn<(...a: unknown[]) => Promise<unknown>>();

// A recording constructor for `new User(...)`. Captures the last-constructed
// instance so tests can inspect what register() built.
let lastUser: any;
class MockUser {
  _id = { toString: () => 'user-1' };
  save = mockUserSave;
  [k: string]: unknown;
  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
    lastUser = this;
  }
  static exists = (...a: unknown[]) => mockUserExists(...a);
  static findOne = (...a: unknown[]) => mockUserFindOne(...a);
  static updateOne = (...a: unknown[]) => mockUserUpdateOne(...a);
  static findById = (...a: unknown[]) => mockUserFindById(...a);
}

// Toggleable billing state — the factory closes over this, so a test can flip it
// to exercise the billing-OFF system-org path (tier → 'unlimited'). Defaults ON.
let billingEnabled = true;

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  SYSTEM_ORG_SLUG: 'system',
  SYSTEM_ORG_ID: '000000000000000000000001',
  isBillingEnabled: () => billingEnabled,
  PLAN_TIERS: {
    enterprise: { limits: { plugins: -1, pipelines: -1, apiCalls: -1, aiCalls: -1, seats: -1, storage: -1 } },
    unlimited: { limits: { plugins: -1, pipelines: -1, apiCalls: -1, aiCalls: -1, seats: -1, storage: -1 } },
  },
}));

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ auth: { verificationTokenTtlMs: 1000 } }));

jest.unstable_mockModule('../src/helpers/org-id.js', () => ({
  toOrgId: (v: unknown) => v,
}));

// Who may be "in" an org is resolved by the shared authority rule (membership OR
// admin authority inherited from an ancestor) — unit-tested in org-authority.test.ts.
jest.unstable_mockModule('../src/helpers/org-authority.js', () => ({
  resolveOrgAuthority: (...a: unknown[]) => mockResolveOrgAuthority(...a),
}));

jest.unstable_mockModule('../src/services/roles-service.js', () => ({
  seedDefaultRoles: (...a: unknown[]) => mockSeedDefaultGroups(...a),
}));

// Invoke the callback with a fake session — no real Mongo. This mirrors the
// real wrapper's contract closely enough for orchestration assertions: on
// throw, the error propagates (the real driver aborts the tx).
const fakeSession = { id: 'sess' };
const mockSignInMethods = jest.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ hasPassword: true, hasProvider: false, passkeyCount: 0, hasTotp: false }));
jest.unstable_mockModule('../src/helpers/sign-in-methods.js', () => ({
  loadSignInMethods: (...a: unknown[]) => mockSignInMethods(...a),
}));
jest.unstable_mockModule('../src/utils/mongo-tx.js', () => ({
  withMongoTransaction: (fn: (s: unknown) => Promise<unknown>) => fn(fakeSession),
}));

const mockAcceptForRegistration = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/services/invitation-service.js', () => ({
  invitationService: { acceptForRegistration: (...a: unknown[]) => mockAcceptForRegistration(...a) },
}));

jest.unstable_mockModule('../src/models/index.js', () => ({
  // Linking stubs: user-profile/auth SUTs import these from the models barrel.
  PersonalAccessToken: {},
  UserPreferences: {},
  User: MockUser,
  Organization: {
    create: (...a: unknown[]) => mockOrgCreate(...a),
    updateOne: (...a: unknown[]) => mockOrgUpdateOne(...a),
    find: (...a: unknown[]) => mockOrgFind(...a),
    findById: (...a: unknown[]) => mockOrgFindById(...a),
    exists: (...a: unknown[]) => mockOrgExists(...a),
    countDocuments: (...a: unknown[]) => mockOrgCountDocuments(...a),
    findOne: (...a: unknown[]) => mockOrgFindOne(...a),
  },
  UserOrganization: {
    create: (...a: unknown[]) => mockUserOrgCreate(...a),
    findOne: (...a: unknown[]) => mockUserOrgFindOne(...a),
  },
}));

const { authService } = await import('../src/services/auth-service.js');
const { DUPLICATE_CREDENTIALS, RESERVED_ORG_NAME } = await import('../src/services/auth-errors.js');

const ORIGINAL_BOOTSTRAP_EMAILS = process.env.BOOTSTRAP_SUPERADMIN_EMAILS;

beforeEach(() => {
  jest.clearAllMocks();
  // Default: no operator-authorized emails, so 'system' is a reserved name that
  // no self-serve caller may claim.
  delete process.env.BOOTSTRAP_SUPERADMIN_EMAILS;
  lastUser = undefined;
  mockUserSave.mockResolvedValue(undefined);
  mockUserUpdateOne.mockResolvedValue(undefined);
  mockSeedDefaultGroups.mockResolvedValue(undefined);
  mockUserOrgCreate.mockResolvedValue(undefined);
  // Default: org.create echoes a doc with an _id/name derived from the input.
  mockOrgCreate.mockImplementation(async (arr: any) => {
    const data = arr[0];
    return [{ _id: data._id ?? { toString: () => 'org-1' }, name: data.name }];
  });
  mockOrgUpdateOne.mockResolvedValue(undefined);
});

afterAll(() => {
  if (ORIGINAL_BOOTSTRAP_EMAILS === undefined) delete process.env.BOOTSTRAP_SUPERADMIN_EMAILS;
  else process.env.BOOTSTRAP_SUPERADMIN_EMAILS = ORIGINAL_BOOTSTRAP_EMAILS;
});

describe('AuthService.register', () => {
  const base = { username: 'Alice', email: 'Alice@Example.com', password: 'Password1' };

  it('throws DUPLICATE_CREDENTIALS when email/username already exists (no org created)', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve({ _id: 'dupe' }) });

    await expect(authService.register(base)).rejects.toThrow(DUPLICATE_CREDENTIALS);
    expect(mockOrgCreate).not.toHaveBeenCalled();
    expect(mockUserOrgCreate).not.toHaveBeenCalled();
    expect(mockSeedDefaultGroups).not.toHaveBeenCalled();
  });

  it('creates a normal org (owner membership + default groups) for a non-system name', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });

    const result = await authService.register({ ...base, organizationName: 'Acme Corp', planId: 'pro' });

    expect(result).toMatchObject({
      email: 'Alice@Example.com',
      role: 'owner',
      organizationName: 'Acme Corp',
      planId: 'pro',
    });
    // Non-system org: no privileged fields set.
    const orgData = (mockOrgCreate.mock.calls[0] as any)[0][0];
    expect(orgData.name).toBe('Acme Corp');
    expect(orgData.isSystem).toBeUndefined();
    expect(orgData.tier).toBeUndefined();
    // Owner membership + groups seeded, tx used to build all three atomically.
    expect(mockUserOrgCreate).toHaveBeenCalledTimes(1);
    expect(mockSeedDefaultGroups).toHaveBeenCalledTimes(1);
    expect(mockUserSave).toHaveBeenCalledTimes(1);
  });

  it('falls back to the username when no (or too-short) org name is given', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });

    const result = await authService.register({ ...base, organizationName: 'x' });
    const orgData = (mockOrgCreate.mock.calls[0] as any)[0][0];
    expect(orgData.name).toBe('Alice');
    expect(result.organizationName).toBe('Alice');
  });

  it('REJECTS a self-serve "system" org registration (no privileged branch, no org created)', async () => {
    // SECURITY (privilege-escalation regression): a self-serve caller whose email
    // is NOT operator-authorized must NOT be able to claim the reserved 'system'
    // org — otherwise the first anonymous POST /auth/register with
    // organizationName:'system' would seed SYSTEM_ORG_ID + isSuperAdmin.
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });

    await expect(authService.register({ ...base, organizationName: 'System' }))
      .rejects.toThrow(RESERVED_ORG_NAME);

    // Nothing privileged happened: no org, no membership, no superadmin seeding.
    expect(mockOrgCreate).not.toHaveBeenCalled();
    expect(mockUserOrgCreate).not.toHaveBeenCalled();
    expect(mockSeedDefaultGroups).not.toHaveBeenCalled();
  });

  it('allows the privileged system-org path ONLY for an operator-authorized email (bootstrap preserved)', async () => {
    // The controlled superadmin bootstrap (BOOTSTRAP_SUPERADMIN_EMAILS) must still
    // be able to create the system org — that's the LEGITIMATE path to the first
    // platform superadmin. base.email is 'Alice@Example.com'.
    process.env.BOOTSTRAP_SUPERADMIN_EMAILS = 'alice@example.com';
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });

    const result = await authService.register({ ...base, organizationName: 'System' });

    const orgData = (mockOrgCreate.mock.calls[0] as any)[0][0];
    expect(orgData.isSystem).toBe(true);
    // `unlimited`, not `enterprise`, and not billing-dependent: the system org
    // is not a customer. `enterprise` is a SELLABLE tier with finite caps, so
    // the platform's own org was metered against limits an operator could lower
    // and counted as a subscriber wherever orgs are aggregated by tier.
    expect(orgData.tier).toBe('unlimited');
    expect(orgData._id).toBe('000000000000000000000001');
    expect(orgData.slug).toBe('system');
    expect(orgData.quotas).toMatchObject({ aiCalls: -1, seats: -1 });
    expect(result.planId).toBe('unlimited');
    // seedDefaultGroups is told this is the system org (bootstraps superadmin).
    expect((mockSeedDefaultGroups.mock.calls[0] as any)[2]).toEqual({ isSystemOrg: true });
  });

  it('seeds the system org as UNLIMITED with billing DISABLED too', async () => {
    // Paired with the test above, which covers billing ENABLED. The two used to
    // differ — billing on gave the system org the finite `enterprise` preset —
    // and now they must agree, because the tier no longer depends on billing at
    // all: the system org is not a customer either way. Keeping both is the
    // point. Asserting it once would not catch a reintroduced
    // `isBillingEnabled() ? … : …`, which is exactly the shape being removed.
    process.env.BOOTSTRAP_SUPERADMIN_EMAILS = 'alice@example.com';
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });
    billingEnabled = false;
    try {
      const result = await authService.register({ ...base, organizationName: 'System' });

      const orgData = (mockOrgCreate.mock.calls[0] as any)[0][0];
      expect(orgData.isSystem).toBe(true);
      expect(orgData.tier).toBe('unlimited');
      // Every seeded quota is uncapped.
      for (const v of Object.values(orgData.quotas as Record<string, number>)) {
        expect(v).toBe(-1);
      }
      expect(result.planId).toBe('unlimited');
    } finally {
      billingEnabled = true; // restore for the rest of the suite
    }
  });

  it('propagates a mid-transaction failure and does not run later steps (tx aborts)', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });
    mockUserOrgCreate.mockRejectedValue(new Error('duplicate owner index'));

    await expect(authService.register(base)).rejects.toThrow('duplicate owner index');
    // Membership insert failed → user.save() and group seeding never happened.
    expect(mockUserSave).not.toHaveBeenCalled();
    expect(mockSeedDefaultGroups).not.toHaveBeenCalled();
  });
});

describe('AuthService.register — signing up FROM an invitation', () => {
  const base = { username: 'Bob', email: 'bob@example.com', password: 'Password1' };
  const joined = {
    invitationId: 'inv-1',
    organizationId: 'acme-org',
    organizationName: 'Acme',
    email: 'bob@example.com',
    role: 'member',
    userId: 'user-1',
  };

  it('joins the inviting org and creates NO org of its own', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });
    mockAcceptForRegistration.mockResolvedValue(joined);

    const result = await authService.register({ ...base, invitationToken: 'tok' });

    // The defect: an invitee used to also become the OWNER of a new org named
    // after their username. Nothing here may create an org or an owner membership.
    expect(mockOrgCreate).not.toHaveBeenCalled();
    expect(mockUserOrgCreate).not.toHaveBeenCalled();
    expect(mockSeedDefaultGroups).not.toHaveBeenCalled();
    // The user is saved first, then the invitation is accepted for it, in the SAME transaction.
    expect(mockUserSave).toHaveBeenCalledWith({ session: fakeSession });
    expect(mockAcceptForRegistration).toHaveBeenCalledWith('tok', lastUser, fakeSession);
    expect(result).toEqual({
      sub: 'user-1',
      email: 'bob@example.com',
      role: 'member',
      organizationId: 'acme-org',
      organizationName: 'Acme',
      invitation: { invitationId: 'inv-1', role: 'member' },
    });
    expect(result).not.toHaveProperty('planId'); // no new org, so no plan to provision
  });

  it('reports the invited ADMIN role', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });
    mockAcceptForRegistration.mockResolvedValue({ ...joined, role: 'admin' });

    const result = await authService.register({ ...base, invitationToken: 'tok' });
    expect(result.role).toBe('admin');
  });

  it('ignores an organizationName sent with an invitation — joining is the whole point', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });
    mockAcceptForRegistration.mockResolvedValue(joined);

    await authService.register({ ...base, invitationToken: 'tok', organizationName: 'My Own Org' });
    expect(mockOrgCreate).not.toHaveBeenCalled();
  });

  it('a refused invitation fails the whole registration (the transaction rolls the user back)', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });
    mockAcceptForRegistration.mockRejectedValue(new Error('INV_EXPIRED'));

    await expect(authService.register({ ...base, invitationToken: 'tok' })).rejects.toThrow('INV_EXPIRED');
    expect(mockOrgCreate).not.toHaveBeenCalled();
  });

  it('still creates an owner org when there is NO invitation (unchanged)', async () => {
    mockUserExists.mockReturnValue({ session: () => Promise.resolve(null) });

    const result = await authService.register(base);
    expect(mockAcceptForRegistration).not.toHaveBeenCalled();
    expect(mockOrgCreate).toHaveBeenCalledTimes(1);
    expect(result.role).toBe('owner');
  });
});

describe('AuthService.findOrCreateOAuthUser — reserved system org', () => {
  beforeEach(() => {
    // No existing OAuth/email match → the auto-create branch runs.
    mockUserFindOne.mockReturnValue({ select: () => Promise.resolve(null) });
    // Username-probe: the candidate is otherwise free.
    mockUserExists.mockResolvedValue(false);
  });

  it('folds a self-serve identity that normalizes to "system" into a NORMAL namespaced org', async () => {
    // SECURITY (privilege-escalation regression): an unauthorized federated
    // identity whose name normalizes to 'system' must NOT auto-create the
    // privileged system org. The org must be a plain namespaced org — no fixed
    // SYSTEM_ORG_ID, no isSystem, no isSystemOrg seeding (which flags superadmin).
    await authService.findOrCreateOAuthUser('google', {
      id: 'oauth-1', email: 'evil@example.com', name: 'System',
    });

    const orgData = (mockOrgCreate.mock.calls[0] as any)[0][0];
    expect(orgData.name).not.toBe('system');
    expect(orgData.isSystem).toBeUndefined();
    expect(orgData._id).toBeUndefined();
    // seedDefaultRoles told this is NOT the system org → no superadmin bootstrap.
    expect((mockSeedDefaultGroups.mock.calls[0] as any)[2]).toEqual({ isSystemOrg: false });
  });

  it('allows the system org for an operator-authorized OAuth email (bootstrap preserved)', async () => {
    process.env.BOOTSTRAP_SUPERADMIN_EMAILS = 'ops@example.com';

    await authService.findOrCreateOAuthUser('google', {
      id: 'oauth-2', email: 'ops@example.com', name: 'System',
    });

    const orgData = (mockOrgCreate.mock.calls[0] as any)[0][0];
    expect(orgData.isSystem).toBe(true);
    expect(orgData._id).toBe('000000000000000000000001');
    expect((mockSeedDefaultGroups.mock.calls[0] as any)[2]).toEqual({ isSystemOrg: true });
  });
});

describe('AuthService.findOrCreateOAuthUser — SSO identities', () => {
  it('matches an SSO subject only together with the issuer that signed it', async () => {
    mockUserFindOne.mockReturnValue({ select: () => Promise.resolve(null) });
    mockUserExists.mockResolvedValue(false);

    await authService.findOrCreateOAuthUser('generic-oidc', {
      id: 'victim-sub', email: 'someone@attacker.com',
    }, { markOnboarding: false, sso: { issuer: 'https://attacker-idp.test', assertTrusted: async () => undefined } });

    // Another org's IdP minting the victim's subject must not match the victim.
    expect(mockUserFindOne.mock.calls[0][0]).toEqual({
      'oauth.generic-oidc.id': 'victim-sub',
      'oauth.generic-oidc.issuer': 'https://attacker-idp.test',
    });
    expect((lastUser.oauth as any)['generic-oidc'].issuer).toBe('https://attacker-idp.test');
  });

  it('SECURITY: re-checks the org\'s authority over the EMAIL of the account a subject match lands on', async () => {
    // Org A copied org B's issuer and asserted the victim's subject with an email
    // at a domain A verified — the subject match lands on B's member.
    mockUserFindOne.mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'victim', email: 'victim@b.test' }) });
    const assertTrusted = jest.fn<(email: string) => Promise<void>>(async () => { throw new Error('OIDC_EMAIL_DOMAIN_NOT_VERIFIED'); });

    await expect(authService.findOrCreateOAuthUser('saml', { id: 'victim-sub', email: 'x@attacker.test' }, {
      sso: { issuer: 'https://idp.b.test', assertTrusted },
    })).rejects.toThrow('OIDC_EMAIL_DOMAIN_NOT_VERIFIED');
    expect(assertTrusted).toHaveBeenCalledWith('victim@b.test');
  });

  it('does not re-check when the matched account\'s email IS the asserted one (already checked by the caller)', async () => {
    mockUserFindOne.mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'u1', email: 'dev@acme.test' }) });
    const assertTrusted = jest.fn<(email: string) => Promise<void>>(async () => undefined);

    const user = await authService.findOrCreateOAuthUser('saml', { id: 'sub', email: 'Dev@Acme.test' }, {
      sso: { issuer: 'https://idp.acme.test', assertTrusted },
    });
    expect((user as { _id: string })._id).toBe('u1');
    expect(assertTrusted).not.toHaveBeenCalled();
  });

  it('social login still matches by provider id alone', async () => {
    mockUserFindOne.mockReturnValue({ select: () => Promise.resolve(null) });
    mockUserExists.mockResolvedValue(false);

    await authService.findOrCreateOAuthUser('google', { id: 'g-1', email: 'a@example.com' });

    expect(mockUserFindOne.mock.calls[0][0]).toEqual({ 'oauth.google.id': 'g-1' });
  });

  it('refuses to sign a platform administrator in through SSO — even when already linked', async () => {
    mockUserFindOne.mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'admin', isSuperAdmin: true }) });

    await expect(authService.findOrCreateOAuthUser('generic-oidc', { id: 's', email: 'root@corp.com' }, {
      sso: { issuer: 'https://idp.corp.com', assertTrusted: async () => undefined },
    })).rejects.toThrow('SSO_SUPERADMIN_REFUSED');
  });

  it('refuses to LINK an SSO identity onto a platform administrator by email', async () => {
    mockUserFindOne
      .mockReturnValueOnce({ select: () => Promise.resolve(null) })
      .mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'admin', isSuperAdmin: true, isEmailVerified: true }) });

    await expect(authService.findOrCreateOAuthUser('generic-oidc', { id: 's', email: 'root@corp.com' }, {
      sso: { issuer: 'https://idp.corp.com', assertTrusted: async () => undefined },
    })).rejects.toThrow('SSO_SUPERADMIN_REFUSED');
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
  });

  it('NEVER auto-links a social provider onto an account a second factor protects', async () => {
    mockUserFindOne
      .mockReturnValueOnce({ select: () => Promise.resolve(null) })
      .mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'u1', isEmailVerified: true }) });
    mockSignInMethods.mockResolvedValueOnce({ hasPassword: true, hasProvider: false, passkeyCount: 1, hasTotp: false });

    await expect(authService.findOrCreateOAuthUser('google', { id: 'g-new', email: 'a@example.com' }))
      .rejects.toThrow('OAUTH_LINK_REQUIRES_SIGN_IN');
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
  });

  it('links a social provider onto a verified account with NO second factor, as before', async () => {
    mockUserFindOne
      .mockReturnValueOnce({ select: () => Promise.resolve(null) })
      .mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'u1', isEmailVerified: true }) });

    await expect(authService.findOrCreateOAuthUser('google', { id: 'g-new', email: 'a@example.com' }))
      .resolves.toMatchObject({ _id: 'u1' });
    expect(mockUserUpdateOne).toHaveBeenCalled();
  });

  it('a platform administrator can still use social login', async () => {
    mockUserFindOne.mockReturnValueOnce({ select: () => Promise.resolve({ _id: 'admin', isSuperAdmin: true }) });

    await expect(authService.findOrCreateOAuthUser('google', { id: 'g', email: 'root@corp.com' }))
      .resolves.toMatchObject({ _id: 'admin' });
  });
});

describe('AuthService pending-billing marker (paid-signup fail-open)', () => {
  const FIRST = new Date('2026-12-01T10:00:00.000Z');

  it('setPendingBillingPlan writes the planId, keeps the FIRST attempt time and adds the attempts', async () => {
    await authService.setPendingBillingPlan('org-42', 'pro', { firstAttemptAt: FIRST, attempts: 3 });

    expect(mockOrgUpdateOne).toHaveBeenCalledTimes(1);
    const [filter, update, options] = mockOrgUpdateOne.mock.calls[0] as any;
    expect(filter).toEqual({ _id: 'org-42' });
    // Aggregation-pipeline update: the first attempt time is kept once set (a
    // re-mark never resets the marker age) and attempts accumulate.
    expect(Array.isArray(update)).toBe(true);
    expect(update[0].$set.pendingBillingPlanId).toBe('pro');
    expect(update[0].$set.pendingBillingFirstAttemptAt).toEqual({ $ifNull: ['$pendingBillingFirstAttemptAt', FIRST] });
    expect(update[0].$set.pendingBillingAttempts).toEqual({ $add: [{ $ifNull: ['$pendingBillingAttempts', 0] }, 3] });
    // Mongoose 9 REJECTS an array update unless `updatePipeline` is set, so the
    // option is part of the contract, not a detail — without it every marker
    // write throws and the paid-signup intent is lost outright.
    expect(options).toEqual({ updatePipeline: true });
  });

  it('recordPendingBillingAttempt counts one more attempt on a marked org', async () => {
    await authService.recordPendingBillingAttempt('org-42');

    const [filter, update] = mockOrgUpdateOne.mock.calls[0] as any;
    expect(filter).toEqual({ _id: 'org-42', pendingBillingPlanId: { $exists: true, $ne: null } });
    expect(update).toEqual({ $inc: { pendingBillingAttempts: 1 } });
  });

  it('clearPendingBillingPlan unsets every marker field', async () => {
    await authService.clearPendingBillingPlan('org-42');

    const [filter, update] = mockOrgUpdateOne.mock.calls[0] as any;
    expect(filter).toEqual({ _id: 'org-42' });
    expect(update).toEqual({ $unset: { pendingBillingPlanId: '', pendingBillingFirstAttemptAt: '', pendingBillingAttempts: '' } });
  });

  it('listPendingBillingOrgs returns each marked org with its first attempt, attempts and team flag (oldest-first, unbounded)', async () => {
    const sortSpy = jest.fn<AnyFn>();
    const limitSpy = jest.fn<AnyFn>();
    const selectSpy = jest.fn<AnyFn>();
    const query: any = {
      select: (...a: unknown[]) => { selectSpy(...a); return query; },
      sort: (...a: unknown[]) => { sortSpy(...a); return query; },
      limit: (...a: unknown[]) => { limitSpy(...a); return query; },
      lean: () => Promise.resolve([
        { _id: { toString: () => 'org-a' }, pendingBillingPlanId: 'pro', pendingBillingFirstAttemptAt: FIRST, pendingBillingAttempts: 4 },
        { _id: { toString: () => 'org-b' }, pendingBillingPlanId: 'team', parentOrgId: 'org-root' },
      ]),
    };
    mockOrgFind.mockReturnValue(query);

    const result = await authService.listPendingBillingOrgs();

    // Scan targets only orgs that actually carry the marker.
    expect((mockOrgFind.mock.calls[0] as any)[0]).toEqual({
      pendingBillingPlanId: { $exists: true, $ne: null },
    });
    expect(String(selectSpy.mock.calls[0]![0])).toContain('parentOrgId');
    // Oldest marker first so leftovers roll deterministically to the next pass.
    expect(sortSpy).toHaveBeenCalledWith({ pendingBillingFirstAttemptAt: 1 });
    // No cap requested → no `.limit()` applied.
    expect(limitSpy).not.toHaveBeenCalled();
    expect(result).toEqual([
      { orgId: 'org-a', planId: 'pro', firstAttemptAt: FIRST, attempts: 4, isTeam: false },
      // A marker written without a first-attempt time reads as "now" — never as epoch.
      { orgId: 'org-b', planId: 'team', firstAttemptAt: expect.any(Date), attempts: 0, isTeam: true },
    ]);
  });

  it('listPendingBillingOrgs bounds the scan with `.limit(n)` when a batch size is given', async () => {
    const limitSpy = jest.fn<AnyFn>();
    const query: any = {
      select: () => query,
      sort: () => query,
      limit: (...a: unknown[]) => { limitSpy(...a); return query; },
      lean: () => Promise.resolve([]),
    };
    mockOrgFind.mockReturnValue(query);

    await authService.listPendingBillingOrgs(25);

    expect(limitSpy).toHaveBeenCalledWith(25);
  });

  it('pendingBillingStats reports the count and the oldest first attempt (null when none)', async () => {
    const q: any = { sort: () => q, select: () => q, lean: () => Promise.resolve({ pendingBillingFirstAttemptAt: FIRST }) };
    mockOrgCountDocuments.mockResolvedValueOnce(2);
    mockOrgFindOne.mockReturnValueOnce(q);
    await expect(authService.pendingBillingStats()).resolves.toEqual({ count: 2, oldestFirstAttemptAt: FIRST });

    mockOrgCountDocuments.mockResolvedValueOnce(0);
    await expect(authService.pendingBillingStats()).resolves.toEqual({ count: 0, oldestFirstAttemptAt: null });
  });

  it('isTeamOrg is true only for an org with a parent', async () => {
    mockOrgExists.mockResolvedValueOnce({ _id: 'org-t' });
    await expect(authService.isTeamOrg('org-t')).resolves.toBe(true);
    expect(mockOrgExists).toHaveBeenCalledWith({ _id: 'org-t', parentOrgId: { $nin: [null, ''] } });

    mockOrgExists.mockResolvedValueOnce(null);
    await expect(authService.isTeamOrg('org-root')).resolves.toBe(false);
  });

  it('recordBillingSetupRefused stamps the time and reason; clearBillingSetupRefused removes them', async () => {
    await authService.recordBillingSetupRefused('org-42', 'NOT_FOUND');
    const [filter, update] = mockOrgUpdateOne.mock.calls[0] as any;
    expect(filter).toEqual({ _id: 'org-42' });
    expect(update).toEqual({ $set: { billingSetupRefusedAt: expect.any(Date), billingSetupRefusedReason: 'NOT_FOUND' } });

    await authService.clearBillingSetupRefused('org-42');
    expect((mockOrgUpdateOne.mock.calls[1] as any)[1]).toEqual({ $unset: { billingSetupRefusedAt: '', billingSetupRefusedReason: '' } });
  });
});

describe('AuthService.resolveSwitchTarget', () => {
  const MEMBER = { role: 'member', via: 'membership', permissionOrgIds: ['org-9'] };

  it('returns user + authority for a LIVE org — and writes nothing (the controller still has gates to apply)', async () => {
    const userDoc = { _id: 'user-1', isSuperAdmin: true };
    mockResolveOrgAuthority.mockResolvedValue(MEMBER);
    mockOrgFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ deletedAt: null }) }) });
    mockUserFindById.mockReturnValue({ select: () => Promise.resolve(userDoc) });

    const result = await authService.resolveSwitchTarget('user-1', 'org-9');

    expect(result).toEqual({ user: userDoc, authority: MEMBER });
    expect(mockResolveOrgAuthority).toHaveBeenCalledWith('user-1', 'org-9');
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
  });

  it('setLastActiveOrg records where the next sign-in opens', async () => {
    await authService.setLastActiveOrg('user-1', 'org-9');
    expect(mockUserUpdateOne).toHaveBeenCalledWith(
      { _id: 'user-1' },
      { $set: { lastActiveOrgId: 'org-9' } },
    );
  });

  it('returns null and never mutates lastActiveOrgId when the caller holds no authority there', async () => {
    mockResolveOrgAuthority.mockResolvedValue(undefined);

    const result = await authService.resolveSwitchTarget('user-1', 'org-forbidden');

    expect(result).toBeNull();
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('returns null and never mutates lastActiveOrgId when the target org is SOFT-DELETED', async () => {
    // Authority resolves, but the org is tombstoned (deletedAt set) — mirrors the
    // token chokepoint (`resolveMembership`), which won't scope a token to a dying
    // org. Setting lastActiveOrgId to it would leave a dangling pointer.
    mockResolveOrgAuthority.mockResolvedValue(MEMBER);
    mockOrgFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ deletedAt: new Date() }) }) });

    const result = await authService.resolveSwitchTarget('user-1', 'org-dead');

    expect(result).toBeNull();
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    expect(mockUserFindById).not.toHaveBeenCalled();
  });
});

/**
 * DECIDED (2026-09-19, supersedes 2026-09-16): switching follows the user's OWN
 * memberships PLUS admin authority inherited from an ancestor — a parent admin
 * can open one of its teams without a membership row (and without one being
 * written). Separate accounts still require membership.
 */
describe('AuthService.resolveSwitchTarget — membership or inherited admin authority', () => {
  it('lets a member switch into a SEPARATE account they belong to', async () => {
    const userDoc = { _id: 'user-1' };
    mockResolveOrgAuthority.mockResolvedValue({ role: 'member', via: 'membership', permissionOrgIds: ['unrelated-org'] });
    mockOrgFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ deletedAt: null }) }) });
    mockUserFindById.mockReturnValue({ select: () => Promise.resolve(userDoc) });

    await expect(authService.resolveSwitchTarget('user-1', 'unrelated-org')).resolves.toMatchObject({ user: userDoc });
  });

  it('lets a parent admin switch into a child team they are not a member of — writing no membership', async () => {
    const userDoc = { _id: 'parent-admin' };
    const inherited = { role: 'admin', via: 'ancestor', inheritedFromOrgId: 'root', permissionOrgIds: ['root'] };
    mockResolveOrgAuthority.mockResolvedValue(inherited);
    mockOrgFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ deletedAt: null }) }) });
    mockUserFindById.mockReturnValue({ select: () => Promise.resolve(userDoc) });

    await expect(authService.resolveSwitchTarget('parent-admin', 'child-team')).resolves.toEqual({ user: userDoc, authority: inherited });
    expect(mockUserOrgCreate).not.toHaveBeenCalled();
  });
});

describe('AuthService.completeOnboarding', () => {
  const makeUser = (over: Record<string, unknown> = {}) => ({
    _id: { toString: () => 'user-1' },
    email: 'u@x.com',
    lastActiveOrgId: 'org-1',
    needsOnboarding: true,
    save: mockUserSave,
    ...over,
  });
  const ownerMembership = { select: () => ({ lean: () => Promise.resolve({ role: 'owner' }) }) };

  it('renames the org and clears needsOnboarding for an owner mid-onboarding', async () => {
    const user = makeUser();
    const orgSave = jest.fn<() => Promise<unknown>>().mockResolvedValue(undefined);
    mockUserFindById.mockReturnValue(user);
    mockOrgFindById.mockReturnValue({ name: 'u', save: orgSave });
    mockUserOrgFindOne.mockReturnValue(ownerMembership);

    const result = await authService.completeOnboarding('user-1', { organizationName: 'Acme' });

    expect(result).toEqual({ organizationId: 'org-1', organizationName: 'Acme' });
    expect(orgSave).toHaveBeenCalled();
    expect(user.needsOnboarding).toBe(false);
    expect(mockUserSave).toHaveBeenCalled();
  });

  it('is a no-op once already onboarded (never renames — not an alternate rename route)', async () => {
    const user = makeUser({ needsOnboarding: false });
    const orgSave = jest.fn<AnyFn>();
    mockUserFindById.mockReturnValue(user);
    mockOrgFindById.mockReturnValue({ name: 'existing', save: orgSave });

    const result = await authService.completeOnboarding('user-1', { organizationName: 'Acme' });

    expect(result).toEqual({ organizationId: 'org-1', organizationName: 'existing' });
    expect(orgSave).not.toHaveBeenCalled();
    expect(mockUserSave).not.toHaveBeenCalled();
  });

  it('refuses to rename to the reserved `system` name for a non-operator email', async () => {
    mockUserFindById.mockReturnValue(makeUser());
    mockOrgFindById.mockReturnValue({ name: 'u', save: jest.fn<AnyFn>() });

    await expect(authService.completeOnboarding('user-1', { organizationName: 'System' }))
      .rejects.toThrow(RESERVED_ORG_NAME);
  });

  it('skips the rename for a non-owner member but still clears the flag', async () => {
    const user = makeUser();
    const orgSave = jest.fn<AnyFn>();
    mockUserFindById.mockReturnValue(user);
    mockOrgFindById.mockReturnValue({ name: 'u', save: orgSave });
    mockUserOrgFindOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ role: 'member' }) }) });

    const result = await authService.completeOnboarding('user-1', { organizationName: 'Acme' });

    expect(orgSave).not.toHaveBeenCalled();
    expect(user.needsOnboarding).toBe(false);
    expect(result.organizationName).toBe('u');
  });
});

describe('AuthService.markEmailVerifiedById', () => {
  function userDoc(overrides: Record<string, unknown> = {}) {
    return {
      _id: { toString: () => 'u1' },
      email: 'admin@internal',
      isEmailVerified: false,
      emailVerificationToken: 'x',
      emailVerificationExpires: new Date(),
      save: mockUserSave,
      ...overrides,
    };
  }

  it('marks an unverified user verified, clears the token, and saves', async () => {
    const doc = userDoc();
    mockUserFindById.mockReturnValue({ select: () => Promise.resolve(doc) });

    const result = await authService.markEmailVerifiedById('u1');

    expect(result).toBe(doc);
    expect(doc.isEmailVerified).toBe(true);
    expect(doc.emailVerificationToken).toBeUndefined();
    expect(doc.emailVerificationExpires).toBeUndefined();
    expect(mockUserSave).toHaveBeenCalledTimes(1);
  });

  it('is idempotent — an already-verified user is not re-saved', async () => {
    const doc = userDoc({ isEmailVerified: true });
    mockUserFindById.mockReturnValue({ select: () => Promise.resolve(doc) });

    const result = await authService.markEmailVerifiedById('u1');

    expect(result).toBe(doc);
    expect(mockUserSave).not.toHaveBeenCalled();
  });

  it('returns null when the user id does not resolve', async () => {
    mockUserFindById.mockReturnValue({ select: () => Promise.resolve(null) });
    expect(await authService.markEmailVerifiedById('missing')).toBeNull();
    expect(mockUserSave).not.toHaveBeenCalled();
  });
});
