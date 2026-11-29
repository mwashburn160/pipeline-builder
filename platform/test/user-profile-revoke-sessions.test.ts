// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Regression: `userProfileService.revokeAllSessions` ("sign out everywhere")
 * must behave EXACTLY like auth logout — it now routes through the real
 * `authService.invalidateAllSessions`, so it MUST:
 *   - bump `tokenVersion` (via `$inc`),
 *   - CLEAR every refresh-session slot, and
 *   - publish the revocation to the stateless services.
 *
 * Previously it called the model's `invalidateAllSessions()`, which only bumped
 * `tokenVersion` and left the refresh-token hash(es) valid — a divergence from the
 * logout path masked only because refresh also re-checks `tokenVersion`. This
 * test imports the REAL auth-service (not a mock) so the actual slot clear + publish
 * are asserted end-to-end, and confirms the returned doc carries the bumped
 * version for issuing a replacement token.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockUserFindById = jest.fn<(...a: unknown[]) => unknown>();
const mockUserUpdateOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockPublishUser = jest.fn<(...a: unknown[]) => Promise<void>>(async () => undefined);
const mockPublishSlot = jest.fn<(...a: unknown[]) => Promise<boolean>>(async () => true);
const mockUserFindOne = jest.fn<(...a: unknown[]) => unknown>();
const mockUserFindOneAndUpdate = jest.fn<(...a: unknown[]) => unknown>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
jest.unstable_mockModule('../src/services/cascade-outbox.js', () => ({
  // The GDPR erasure leg the user cascade enqueues IN its transaction. Mocked
  // here because the real module VALUE-imports the config and the metrics
  // registry, which drags the real `src/config/index.ts` into a suite that never
  // loaded it -- and that surfaces as "SECRET_ENCRYPTION_KEY is required in
  // production", naming something entirely unrelated to the actual cause. The
  // outbox has its own suite (`cascade-outbox.test.ts`).
  enqueueCascade: jest.fn(async () => []),
}));

jest.unstable_mockModule('mongoose', () => {
  const api = { Types: { ObjectId: class {} } };
  return { ...api, default: api };
});

// user-profile-service deps
jest.unstable_mockModule('../src/helpers/active-org-info.js', () => ({
  loadActiveOrgInfo: jest.fn(async () => ({ organizationName: null, activeOrgRole: null })),
}));

// Shared by BOTH user-profile-service and auth-service — the publisher under test.
jest.unstable_mockModule('../src/helpers/session-revocation.js', () => ({
  publishAccessKeyRevocation: async () => true,
  publishUserRevocation: (...a: unknown[]) => mockPublishUser(...a),
  publishUsersRevocation: jest.fn(async () => undefined),
  publishUserDeletionRevocation: jest.fn(async () => undefined),
  publishSessionSlotRevocation: (...a: unknown[]) => mockPublishSlot(...a),
}));

// auth-service deps (the real auth-service is imported below and must load).
jest.unstable_mockModule('../src/services/roles-service.js', () => ({
  seedDefaultRoles: jest.fn(async () => undefined),
}));
jest.unstable_mockModule('../src/services/role-crud.js', () => ({
  assertNotLastPrivilegedMember: jest.fn(),
}));
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ auth: {} }));
jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (v: unknown) => v }));
jest.unstable_mockModule('../src/utils/mongo-tx.js', () => ({
  withMongoTransaction: (fn: (s: unknown) => unknown) => fn({ id: 'sess' }),
}));
jest.unstable_mockModule('../src/services/session/membership-context.js', () => ({
  resolveOrgMembership: jest.fn(async () => undefined),
}));
jest.unstable_mockModule('../src/services/session/access-tokens.js', () => ({
  enforceOrgAssurance: async (_u: unknown, _m: unknown, a: unknown) => a,
  // Session-auth helpers the controllers now import (see utils/token.ts).
  signInAuth: () => ({ amr: ['pwd'], aal: 1, authTime: new Date(0) }),
  authFromClaims: () => ({ amr: ['pwd'], aal: 1, authTime: new Date(0) }),
  signApiKeyToken: jest.fn(),
  signServiceAccountToken: jest.fn(),
}));
jest.unstable_mockModule('../src/services/session/refresh-sessions.js', () => ({
  hashRefreshToken: (t: string) => `h:${t}`,
  findRefreshSession: jest.fn(async () => undefined),
}));

// Slots live in their own collection behind session-store.ts.
const { sessionStoreFake } = await import('./helpers/session-store-fake.js');
const store = sessionStoreFake();
jest.unstable_mockModule('../src/services/session/session-store.js', () => store);
jest.unstable_mockModule('../src/models/index.js', () => ({
  // Linking stub: the shared user cascade removes forgot-password tokens.
  PasswordResetToken: {},
  JoinRequest: {},
  // The user-delete cascade also removes the account's passkeys.
  WebAuthnCredential: { deleteMany: jest.fn(async () => ({ deletedCount: 0 })) },
  UserTotp: { deleteMany: jest.fn(async () => ({ deletedCount: 0 })), exists: jest.fn(async () => null) },
  PasswordLoginLockout: { deleteMany: jest.fn(async () => ({ deletedCount: 0 })) },
  MfaRecoveryCodes: { deleteMany: jest.fn(async () => ({ deletedCount: 0 })) },
  MfaResetRequest: { deleteMany: jest.fn(async () => ({ deletedCount: 0 })) },
  // Linking stubs: user-profile/auth SUTs import these from the models barrel.
  PersonalAccessToken: {
    updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
    find: () => ({ select: () => ({ lean: async () => [] }) }),
  },
  UserPreferences: {},
  User: {
    findById: (...a: unknown[]) => mockUserFindById(...a),
    findOne: (...a: unknown[]) => mockUserFindOne(...a),
    findOneAndUpdate: (...a: unknown[]) => mockUserFindOneAndUpdate(...a),
    updateOne: (...a: unknown[]) => mockUserUpdateOne(...a),
  },
  Organization: {},
  UserOrganization: {},
  // user-profile-service imports these at module load (used by deleteAccount's
  // transactional cleanup); the revoke-sessions path doesn't exercise them, so
  // empty stubs satisfy the import binding.
  Role: {},
  RoleAssignment: {},
}));

// The password-policy helper reads platform config at import; these suites
// don't exercise password rules, so it is stubbed like the other services.
jest.unstable_mockModule('../src/helpers/password-policy.js', () => ({
  assertNewPasswordAcceptable: jest.fn(async () => undefined),
}));

// A user's SAML SLO sessions go with the user (user-cascade imports the model directly).
jest.unstable_mockModule('../src/models/saml-session.js', () => ({ default: { deleteMany: async () => ({ deletedCount: 0 }) } }));

const { userProfileService } = await import('../src/services/user-profile-service.js');
const { PROFILE_USER_NOT_FOUND } = await import('../src/services/user-errors.js');

const selectResolving = (doc: unknown) => ({ select: () => Promise.resolve(doc) });

beforeEach(() => {
  jest.clearAllMocks();
  mockUserUpdateOne.mockResolvedValue(undefined);
});

describe('UserProfileService.revokeAllSessions — matches logout', () => {
  it('bumps tokenVersion, CLEARS every refresh-session slot, and publishes revocation', async () => {
    // A STALE read (another revocation landed since): the returned doc must carry
    // the version the `$inc` produced, not `read + 1`.
    const userDoc = { _id: 'user-1', tokenVersion: 1, claimsVersion: 0, lastActiveOrgId: 'org-1', issuedTokens: [] };
    const select = jest.fn((_fields: string) => Promise.resolve(userDoc));
    mockUserFindById.mockReturnValue({ select });
    // The $inc's own result: tokenVersion 4, plus 2 claims bumps.
    mockUserFindOneAndUpdate.mockReturnValue({ lean: async () => ({ tokenVersion: 4, claimsVersion: 2 }) });

    const returned = await userProfileService.revokeAllSessions('user-1');

    // The authoritative write clears the refresh-token hash AND bumps the version — exactly what auth logout does.
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'user-1' },
      { $inc: { tokenVersion: 1 } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
    // ...and every slot row goes with it.
    expect(store.deleteAllSlots).toHaveBeenCalledWith('user-1');
    // Revocation is published with the version the $inc RETURNED (4 + 2), never
    // a re-read that a stale replica could answer with an older value.
    expect(mockPublishUser).toHaveBeenCalledTimes(1);
    expect(mockPublishUser).toHaveBeenCalledWith('user-1', 6);
    // Returned doc carries the bumped version for minting the replacement token.
    expect(returned).toBe(userDoc);
    expect(returned.tokenVersion).toBe(4);
    expect(returned.claimsVersion).toBe(2);
    // The WHOLE account is loaded (the caller mints the surviving session from
    // it). Regression: `'+tokenVersion issuedTokens'` projected ONLY
    // `issuedTokens` (tokenVersion is not `select: false`, so the `+` made it a
    // literal field name) and the replacement session failed to mint.
    expect(select).toHaveBeenCalledWith('+isSuperAdmin');
  });

  it('throws PROFILE_USER_NOT_FOUND without touching state when the user is gone', async () => {
    mockUserFindById.mockReturnValue(selectResolving(null));

    await expect(userProfileService.revokeAllSessions('ghost')).rejects.toThrow(PROFILE_USER_NOT_FOUND);
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockPublishUser).not.toHaveBeenCalled();
  });
});

describe('UserProfileService.revokeSession — one slot', () => {
  it('drops the slot AND publishes revoke:sid so its live access token dies everywhere', async () => {
    store.reset();
    store.rows.push({ userId: 'user-1', id: 'm1', kind: 'machine', tokenVersion: 0 });

    await expect(userProfileService.revokeSession('user-1', 'm1')).resolves.toEqual({ kind: 'machine' });

    expect(store.deleteSlot).toHaveBeenCalledWith('user-1', 'm1');
    expect(store.rows).toHaveLength(0);
    expect(mockPublishSlot).toHaveBeenCalledWith('m1');
  });

  it('publishes nothing for a slot the user does not have', async () => {
    store.reset();
    await expect(userProfileService.revokeSession('user-1', 'nope')).resolves.toBeNull();
    expect(mockPublishSlot).not.toHaveBeenCalled();
  });
});
