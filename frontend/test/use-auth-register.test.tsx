// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for useAuth.register — regression coverage for the signup bounce bug.
 *
 * `POST /auth/register` creates the user+org but does NOT issue tokens, so the
 * hook must authenticate immediately afterwards (delegating to `login`, which
 * establishes the session and routes to /dashboard) rather than dropping the
 * new user back on the login screen. The error path must NOT authenticate.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const mockPush = jest.fn<AnyFn>();
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ push: mockPush })));

const mockApi = {
  isAuthenticated: jest.fn<AnyFn>(() => true),
  // A page load has no access token in memory; the provider trades the
  // HttpOnly refresh cookie for one before deciding "signed out".
  restoreSession: jest.fn<AnyFn>(async () => true),
  isImpersonating: jest.fn<AnyFn>(() => false),
  getProfile: jest.fn<AnyFn>(async () => ({
    success: true,
    data: { user: { id: 'u1', username: 'neo', email: 'neo@example.com', role: 'owner', organizationId: 'o1' } },
  })),
  getUserOrganizations: jest.fn<AnyFn>(async () => ({ data: { organizations: [] } })),
  setOrganizationId: jest.fn<AnyFn>(),
  onAccessTokenChange: () => () => undefined,
  onOrganizationChange: () => () => undefined,
  onIdentityChange: () => () => undefined,
  onSessionExpired: jest.fn<AnyFn>(() => () => { /* unsubscribe */ }),
  register: jest.fn<AnyFn>(async () => ({ success: true, data: { user: { id: 'u1' } } })),
  login: jest.fn<AnyFn>(async () => ({ success: true })),
};
class ApiError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) { super(message); this.statusCode = statusCode; }
}
// The shell's hooks read the session client — the same object as `api`.
jest.mock('@/lib/api/session-client', () => jest.requireMock('@/lib/api'));
jest.mock('@/lib/api', () => ({ __esModule: true, default: mockApi, ApiError }));

// Imported after the mocks are registered.
import { AuthProvider, useAuth } from '../src/hooks/useAuth';

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

describe('useAuth.register', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockApi.register.mockClear();
    mockApi.login.mockClear();
    mockApi.register.mockResolvedValue({ success: true, data: { user: { id: 'u1' } } });
  });

  it('establishes the session via login and routes to /dashboard after a successful register', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isInitialized).toBe(true));
    mockPush.mockClear();

    await act(async () => {
      await result.current.register('neo', 'neo@example.com', 'password123', 'Neo Org');
    });

    expect(mockApi.register).toHaveBeenCalledWith('neo', 'neo@example.com', 'password123', 'Neo Org', undefined, undefined);
    // Session is established the same way the login path does — register
    // delegates to login with the same email/password.
    expect(mockApi.login).toHaveBeenCalledWith('neo@example.com', 'password123');
    // login() routes the newly-authenticated user to the dashboard.
    expect(mockPush).toHaveBeenCalledWith('/dashboard');
  });

  it('names the invitation it is accepting, so the inviting org\'s password policy applies', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    await act(async () => {
      await result.current.register('neo', 'neo@example.com', 'password123', undefined, undefined, { redirect: false, invitationToken: 'inv-1' });
    });

    expect(mockApi.register).toHaveBeenCalledWith('neo', 'neo@example.com', 'password123', undefined, undefined, 'inv-1');
  });

  it('surfaces the register error and does NOT authenticate when register fails', async () => {
    mockApi.register.mockResolvedValueOnce({ success: false, message: 'Email already registered' });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isInitialized).toBe(true));
    mockPush.mockClear();
    mockApi.login.mockClear();

    await expect(
      act(async () => {
        await result.current.register('neo', 'neo@example.com', 'password123');
      }),
    ).rejects.toThrow('Email already registered');

    expect(mockApi.login).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalledWith('/dashboard');
  });
});
