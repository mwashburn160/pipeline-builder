// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Security page — one home for everything that can sign in as you.
 *
 * What is pinned here is the information architecture, because that is what was
 * broken: personal factors, sessions and machine credentials were spread across
 * four pages that pointed at each other, the enrolment deep links named a tab
 * and a section that never landed together, and the nav called the whole area
 * "Profile" — a word that denies passkeys, TOTP and recovery codes exist.
 *
 *   - the four sub-tabs each render their own surface, and the org's service
 *     accounts only exist for someone who may manage them;
 *   - `?tab=…#section` lands on the right tab, and a bare `#section` opens the
 *     tab that owns it;
 *   - the nav names it honestly;
 *   - impersonation is disclosed on every tab.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';
import {
  PASSKEY_ENROLMENT_HREF,
  SECURITY_HASH_TABS,
  SECURITY_TAB_IDS,
  SESSIONS_HREF,
  ACCESS_KEYS_HREF,
} from '../src/lib/security-links';
import { NAV_SECTIONS } from '../src/lib/nav';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

// The panels have their own suites; here only their presence matters.
jest.mock('@/components/settings/PasskeySection', () => ({ PasskeySection: () => <div>passkey-section</div> }));
jest.mock('@/components/settings/TotpSection', () => ({ TotpSection: () => <div>totp-section</div> }));
jest.mock('@/components/settings/SessionsSection', () => ({ SessionsSection: () => <div>sessions-section</div> }));
jest.mock('@/components/settings/AccessKeysSection', () => ({ AccessKeysSection: () => <div>access-keys-section</div> }));
jest.mock('@/components/settings/ServiceAccountsSection', () => ({ ServiceAccountsSection: () => <div>service-accounts-section</div> }));
// A confirm button standing in for the factor prompt, so a test can drive the
// step-up-gated password change through to its result.
jest.mock('@/components/admin/StepUpModal', () => ({
  StepUpModal: ({ onConfirmed, details }: { onConfirmed: (t: string) => void; details?: unknown }) => (
    <div>{details as never}<button onClick={() => onConfirmed('tok')}>confirm-step-up</button></div>
  ),
}));

const generateNewToken = jest.fn<AnyFn>();
const listTokenHistory = jest.fn<AnyFn>();
const getOwnPasswordPolicy = jest.fn<AnyFn>();
const changePassword = jest.fn<AnyFn>();
// The posture strip at the top of every tab reads sessions on mount. Stubbed so
// it SETTLES within each test rather than throwing on a missing method and
// landing its error state after the test body has finished.
const listSessions = jest.fn<AnyFn>();
let mockAccessToken: string | null = null;
let tokenListener: ((t: string | null) => void) | null = null;
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAccessToken: () => mockAccessToken,
    onAccessTokenChange: (cb: (t: string | null) => void) => { tokenListener = cb; return () => { tokenListener = null; }; },
    generateNewToken: (...a: unknown[]) => generateNewToken(...a),
    listTokenHistory: (...a: unknown[]) => listTokenHistory(...a),
    getOwnPasswordPolicy: (...a: unknown[]) => getOwnPasswordPolicy(...a),
    changePassword: (...a: unknown[]) => changePassword(...a),
    listSessions: (...a: unknown[]) => listSessions(...a),
  },
}));

// Whether the signed-in session is the bootstrap admin's enrolment-only one
// (decoded from the access token in production).
let mockEnrolmentPending = false;
jest.mock('@/lib/enrolment-session', () => ({
  ...(jest.requireActual('@/lib/enrolment-session') as object),
  isEnrolmentPendingSession: () => mockEnrolmentPending,
}));

const replace = jest.fn<AnyFn>();
let query: Record<string, string> = {};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query, pathname: '/dashboard/security', replace, push: jest.fn<AnyFn>() })));

import SecurityPage from '../pages/dashboard/security';

/** The posture strip's session read lands after the first paint. Waiting for
 *  the item it produces keeps that update inside the test. */
const postureSettled = () => screen.findByTestId('posture-sessions');

beforeEach(() => {
  jest.clearAllMocks();
  mockAccessToken = null;
  tokenListener = null;
  mockEnrolmentPending = false;
  query = {};
  window.location.hash = '';
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' } });
  listTokenHistory.mockResolvedValue({ success: true, data: { tokens: [] } });
  listSessions.mockResolvedValue({ success: true, data: { sessions: [], machineSessions: [] } });
  getOwnPasswordPolicy.mockResolvedValue({ success: true, data: { minLength: 8, maxLength: 128 } });
});

afterEach(() => { window.location.hash = ''; });

describe('Security — one page, four answers', () => {
  it('opens on the factors a person signs in with', async () => {
    render(<SecurityPage />);
    expect(screen.getByText('passkey-section')).toBeInTheDocument();
    expect(screen.getByText('totp-section')).toBeInTheDocument();
    // The password form is here too — it is a sign-in credential, not a profile
    // field. Awaited, because the form's policy read settles after first paint
    // and the button must still be there once it has.
    expect(await screen.findByRole('button', { name: /change password/i })).toBeInTheDocument();
    await waitFor(() => expect(getOwnPasswordPolicy).toHaveBeenCalled());
    await postureSettled();
  });

  it('shows exactly one sessions view, on the sessions tab', async () => {
    query = { tab: 'sessions' };
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getAllByText('sessions-section')).toHaveLength(1));
    await postureSettled();
  });

  it('puts access keys and the machine-token mint on the keys tab', async () => {
    query = { tab: 'keys' };
    render(<SecurityPage />);
    expect(screen.getByText('access-keys-section')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /generate token/i })).toBeInTheDocument();
    // The tab's token-history read settles after first paint.
    expect(await screen.findByText('No tokens issued yet')).toBeInTheDocument();
    await postureSettled();
  });

  it('mints a machine token with the chosen lifetime and capability scope', async () => {
    generateNewToken.mockResolvedValue({ success: true, data: { accessToken: 'tok.en.value', refreshToken: 'refresh.value', expiresIn: 900 } });
    query = { tab: 'keys' };
    render(<SecurityPage />);

    fireEvent.change(screen.getByLabelText('Expires after'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Capability'), { target: { value: 'reporting:ingest' } });
    fireEvent.click(screen.getByRole('button', { name: /generate token/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'confirm-step-up' }));

    await waitFor(() => expect(generateNewToken).toHaveBeenCalledWith({ expiresIn: 7 * 86400, scope: 'reporting:ingest' }, 'tok'));
    expect(await screen.findByText(/Valid for 7 days/)).toBeInTheDocument();
    // The history re-reads so the new issuance shows up.
    await waitFor(() => expect(listTokenHistory).toHaveBeenCalledTimes(2));
    await postureSettled();
  });

  it('mints nothing until the step-up is confirmed (opening a machine credential is step-up gated)', async () => {
    query = { tab: 'keys' };
    render(<SecurityPage />);
    fireEvent.click(screen.getByRole('button', { name: /full access/i }));
    fireEvent.click(screen.getByRole('button', { name: /generate token/i }));
    expect(await screen.findByRole('button', { name: 'confirm-step-up' })).toBeInTheDocument();
    expect(generateNewToken).not.toHaveBeenCalled();
    await postureSettled();
  });

  it('sends no scope and no subset for a FULL-access token, only the lifetime', async () => {
    generateNewToken.mockResolvedValue({ success: true, data: { accessToken: 't', refreshToken: 'r', expiresIn: 900 } });
    query = { tab: 'keys' };
    render(<SecurityPage />);
    fireEvent.click(screen.getByRole('button', { name: /full access/i }));
    fireEvent.click(screen.getByRole('button', { name: /generate token/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'confirm-step-up' }));
    await waitFor(() => expect(generateNewToken).toHaveBeenCalledWith({ expiresIn: 30 * 86400 }, 'tok'));
    await postureSettled();
  });

  it('defaults to SELECTED permissions, seeded with the read-only permissions the person holds', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1', permissions: ['pipelines:read', 'pipelines:write', 'plugins:read'] } });
    generateNewToken.mockResolvedValue({ success: true, data: { accessToken: 't', refreshToken: 'r', expiresIn: 900 } });
    query = { tab: 'keys' };
    render(<SecurityPage />);
    fireEvent.click(screen.getByRole('button', { name: /generate token/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'confirm-step-up' }));
    await waitFor(() => expect(generateNewToken).toHaveBeenCalledWith({
      expiresIn: 30 * 86400, permissions: ['pipelines:read', 'plugins:read'],
    }, 'tok'));
    expect(await screen.findByText(/2 selected permissions/)).toBeInTheDocument();
    await postureSettled();
  });

  it('offers only lifetimes the API accepts (1–365 days)', async () => {
    query = { tab: 'keys' };
    render(<SecurityPage />);
    const values = Array.from((screen.getByLabelText('Expires after') as HTMLSelectElement).options).map((o) => Number(o.value));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...values)).toBeLessThanOrEqual(365);
    expect(await screen.findByText('No tokens issued yet')).toBeInTheDocument();
    await postureSettled();
  });

  it('lists the token history with each token\'s status', async () => {
    listTokenHistory.mockResolvedValue({
      success: true,
      data: { tokens: [
        { id: 't1', createdAt: '2026-09-01T00:00:00Z', expiresAt: '2026-10-01T00:00:00Z', status: 'active' },
        { id: 't2', createdAt: '2026-08-01T00:00:00Z', expiresAt: '2026-08-02T00:00:00Z', status: 'revoked' },
      ] },
    });
    query = { tab: 'keys' };
    render(<SecurityPage />);
    expect(await screen.findByText('active')).toBeInTheDocument();
    expect(screen.getByText('revoked')).toBeInTheDocument();
    await postureSettled();
  });

  it('says so when no token has been issued, and offers a retry on failure', async () => {
    query = { tab: 'keys' };
    const { unmount } = render(<SecurityPage />);
    expect(await screen.findByText('No tokens issued yet')).toBeInTheDocument();
    await postureSettled();
    unmount();

    listTokenHistory.mockRejectedValue(new Error('boom'));
    render(<SecurityPage />);
    expect(await screen.findByRole('button', { name: /retry/i })).toBeInTheDocument();
    await postureSettled();
  });

  it('hides the org service accounts from someone who cannot manage them', async () => {
    query = { tab: 'service-accounts' };
    render(<SecurityPage />);
    expect(screen.queryByText('service-accounts-section')).not.toBeInTheDocument();
    expect(await screen.findByText(/managed by an administrator/i)).toBeInTheDocument();
    // …and the tab isn't advertised either — still not, once the posture
    // strip's reads have landed.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Service accounts' })).not.toBeInTheDocument());
    await postureSettled();
  });

  it('shows them to someone who holds service_accounts:manage', async () => {
    mockAuthGuard({
      user: { id: 'u1', organizationId: 'org-1', permissions: ['service_accounts:manage'] },
      can: (p: string) => p === 'service_accounts:manage',
    });
    query = { tab: 'service-accounts' };
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByText('service-accounts-section')).toBeInTheDocument());
    await postureSettled();
  });

  it('keeps them visible (disabled by the section) in a read-only session — the list is a read', async () => {
    // `can()` is false for every mutation under read-only impersonation, so
    // gating on it swapped the org's service accounts for "managed by an
    // administrator" — wrong, and the section's `readOnly` could never apply.
    mockAuthGuard({
      user: { id: 'u1', organizationId: 'org-1', permissions: ['service_accounts:manage'] },
      isReadOnly: true,
      can: () => false,
    });
    query = { tab: 'service-accounts' };
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByText('service-accounts-section')).toBeInTheDocument());
    expect(screen.queryByText(/managed by an administrator/i)).not.toBeInTheDocument();
    await postureSettled();
  });

  it('discloses a read-only impersonation on every tab (service accounts included)', async () => {
    mockAuthGuard({
      user: { id: 'u1', organizationId: 'org-1', permissions: ['service_accounts:manage'] },
      isReadOnly: true,
      can: (p: string) => p === 'service_accounts:manage',
    });
    query = { tab: 'service-accounts' };
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByText(/read-only session/i)).toBeInTheDocument());
    await postureSettled();
  });
});

describe('this session\'s access token', () => {
  const jwt = (sub: string) => `${btoa(JSON.stringify({ alg: 'HS256' }))}.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 900 }))}.sig`;

  it('follows a silent refresh: the token shown (and copied) is the current one, not the one at mount', async () => {
    mockAccessToken = jwt('first');
    query = { tab: 'sessions' };
    render(<SecurityPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
    expect(screen.getByText(mockAccessToken)).toBeInTheDocument();
    const refreshed = jwt('second');
    act(() => { mockAccessToken = refreshed; tokenListener?.(refreshed); });
    expect(await screen.findByText(refreshed)).toBeInTheDocument();
    await postureSettled();
  });
});

describe('enrolment deep links land', () => {
  it('every named link points at a tab the page actually renders', () => {
    for (const href of [PASSKEY_ENROLMENT_HREF, SESSIONS_HREF, ACCESS_KEYS_HREF]) {
      const tab = new URL(href, 'https://x').searchParams.get('tab');
      expect(SECURITY_TAB_IDS).toContain(tab);
    }
  });

  it('every anchor is owned by the tab that renders it', () => {
    // `#passkeys` on the sessions tab would scroll to nothing, which is exactly
    // how the old links failed.
    for (const tab of Object.values(SECURITY_HASH_TABS)) expect(SECURITY_TAB_IDS).toContain(tab);
    expect(SECURITY_HASH_TABS.passkeys).toBe('factors');
    expect(SECURITY_HASH_TABS.totp).toBe('factors');
  });

  it('renders the section a deep-linked fragment names, with an anchor to scroll to', async () => {
    query = { tab: 'factors' };
    window.location.hash = '#passkeys';
    const { container } = render(<SecurityPage />);
    const anchor = container.querySelector('#passkeys');
    expect(anchor).not.toBeNull();
    expect(anchor).toHaveTextContent('passkey-section');
    // Focusable, so a keyboard user lands on the section and not just the viewport.
    expect(anchor).toHaveAttribute('tabindex', '-1');
    await waitFor(() => expect(getOwnPasswordPolicy).toHaveBeenCalled());
    await postureSettled();
  });

  it('opens the Factors tab for a bare #passkeys, with no ?tab= at all', async () => {
    window.location.hash = '#passkeys';
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByText('passkey-section')).toBeInTheDocument());
    await postureSettled();
  });
});

describe('the nav says what is there', () => {
  const items = NAV_SECTIONS.flatMap((s) => s.items);

  it('names Security, instead of hiding factors behind "Profile"', () => {
    const security = items.find((i) => i.href === '/dashboard/security');
    expect(security?.title).toBe('Security');
    // The settings page's two tabs are named for what they hold: Profile in the
    // avatar menu, Org settings in the sidebar.
    expect(items.find((i) => i.href === '/dashboard/settings?tab=profile')?.title).toBe('Profile');
    expect(items.find((i) => i.href === '/dashboard/settings?tab=organization')?.title).toBe('Org settings');
  });

  it('is visible to an ordinary member — everyone has credentials', () => {
    const security = items.find((i) => i.href === '/dashboard/security');
    expect(security?.requiredPermission).toBeUndefined();
    expect(security?.adminOnly).toBeUndefined();
  });
});

describe('Security — the password form', () => {
  it('states and enforces the minimum the person\'s orgs actually require', async () => {
    getOwnPasswordPolicy.mockResolvedValue({ success: true, data: { minLength: 14, maxLength: 128 } });
    render(<SecurityPage />);
    expect(await screen.findByText('At least 14 characters.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'tenletters' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'tenletters' } });
    fireEvent.click(screen.getByRole('button', { name: /change password/i }));
    expect(await screen.findByText('New password must be at least 14 characters')).toBeInTheDocument();
    await postureSettled();
  });

  it('signs out after a change — the server ends every session, this one included, and revokes access keys', async () => {
    getOwnPasswordPolicy.mockResolvedValue({ success: true, data: { minLength: 8, maxLength: 128 } });
    changePassword.mockResolvedValue({ success: true, data: { accessKeysRevoked: 2 } });
    const authGuard = mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' } });
    render(<SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Current password'), { target: { value: 'old-password' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-password' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'new-password' } });
    fireEvent.click(screen.getByRole('button', { name: /change password/i }));
    expect(await screen.findByText(/Every session, this one included, is signed out/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'confirm-step-up' }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledWith('old-password', 'new-password', 'tok'));
    await waitFor(() => expect(authGuard.logout).toHaveBeenCalled());
    expect(pageToast.success).toHaveBeenCalledWith(expect.stringContaining('2 access keys revoked'));
    await postureSettled();
  });

  it('is not offered to an account with no password (OAuth / SSO only)', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1', authFactors: { hasPassword: false, passkeyCount: 0, hasTotp: false, providers: ['google'] } } });
    render(<SecurityPage />);
    expect(screen.queryByRole('button', { name: /change password/i })).not.toBeInTheDocument();
    expect(screen.getByText('passkey-section')).toBeInTheDocument();
    await postureSettled();
  });
});

describe('Security — an enrolment-only session (bootstrap admin, no factor yet)', () => {
  // Platform refuses such a session everything but factor enrolment (403
  // MFA_ENROLLMENT_REQUIRED). The page it is sent to must not fire reads it will
  // be refused: a page of failed panels reads as "sign-in didn't work", and the
  // person signs in again — spending the sign-in budget every time.
  beforeEach(() => { mockEnrolmentPending = true; });

  it('shows only factor enrolment, whatever tab the link named', async () => {
    query = { tab: 'sessions' };
    render(<SecurityPage />);
    expect(screen.getByText('Add a passkey or an authenticator app to continue')).toBeInTheDocument();
    expect(screen.getByText('passkey-section')).toBeInTheDocument();
    expect(screen.getByText('totp-section')).toBeInTheDocument();
    expect(screen.queryByText('sessions-section')).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('asks for nothing the session would be refused', async () => {
    render(<SecurityPage />);
    await screen.findByText('passkey-section');
    // Give any mount-time read a chance to fire before asserting it didn't.
    await new Promise((r) => setTimeout(r, 0));
    expect(listSessions).not.toHaveBeenCalled();
    expect(getOwnPasswordPolicy).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /change password/i })).not.toBeInTheDocument();
  });
});
