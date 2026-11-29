// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The shell overlays most visits never open load their code on first need
 * (`next/dynamic`), instead of riding in every route's first-load JS:
 *
 *  - the step-up dialog (`StepUpModal`, rendered by 60+ call sites);
 *  - the ⌘K command palette (`CommandPalette` keeps the shortcut and the open
 *    state; `CommandPaletteDialog` is the chunk);
 *  - the inactivity warning (`IdleSessionGuard` keeps the timers; the dialog is
 *    the chunk).
 *
 * Deferring the code must not change what a person (or a screen reader) gets:
 * each one still opens as a modal dialog with an accessible name, takes focus,
 * and keeps Tab inside itself.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const getProfile = jest.fn<AnyFn>();
let idle: { idleTimeoutMinutes: number; lastActiveAt: number; idleExpiresAt: number } | null = null;
// The shell's hooks read the session client — the same object as `api`.
jest.mock('@/lib/api/session-client', () => jest.requireMock('@/lib/api'));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getProfile: (...a: unknown[]) => getProfile(...a),
    stepUpVerify: jest.fn<AnyFn>(),
    stepUpWithTotp: jest.fn<AnyFn>(),
    listPlugins: () => Promise.reject(new Error('offline')),
    getSessionIdle: () => idle,
    onSessionIdleChange: () => () => undefined,
    reportActivity: jest.fn<AnyFn>(async () => true),
    isAuthenticated: () => idle !== null,
  },
}));
jest.mock('@/lib/step-up-reauth', () => ({ __esModule: true, runProviderReauth: jest.fn<AnyFn>() }));
jest.mock('@/lib/passkeys', () => ({ __esModule: true, stepUpWithPasskey: jest.fn<AnyFn>() }));
jest.mock('@/lib/api-cache', () => ({ __esModule: true, queries: { listPipelines: () => ({}) }, invalidate: {} }));
jest.mock('@/lib/query-cache', () => ({
  __esModule: true,
  runQuery: () => Promise.reject(new Error('offline')),
  clearQueryCache: () => {},
}));
const mockUser = { id: 'u1', username: 'ada', organizationId: 'org-1', isSuperAdmin: false, role: 'owner', permissions: [] };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: mockUser, isReadOnly: false, logout: jest.fn<AnyFn>(async () => undefined) })));
jest.mock('@/hooks/useBillingEnabled', () => ({ __esModule: true, useBillingEnabled: () => true }));
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ isEnabled: () => true, isLoaded: true, isSuperAdmin: false }),
}));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ push: jest.fn<AnyFn>(), query: {}, pathname: '/dashboard' })));

import { StepUpModal } from '../src/components/admin/StepUpModal';
import { CommandPalette } from '../src/components/ui/CommandPalette';
import { IdleSessionGuard, IDLE_WARNING_MS } from '../src/components/auth/IdleSessionGuard';
import { at } from './helpers/at';

/** Every element Tab can reach inside `root`, in order. */
function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('button, input, a[href], select, textarea, [tabindex]:not([tabindex="-1"])'))
    .filter((el) => !el.hasAttribute('disabled'));
}

beforeEach(() => {
  getProfile.mockReset();
  idle = null;
});

describe('lazily loaded step-up dialog', () => {
  it('opens as a named modal dialog, takes focus and traps Tab', async () => {
    getProfile.mockResolvedValue({ success: true, data: { user: { authFactors: { hasPassword: true, passkeyCount: 0, hasTotp: false, providers: [] } } } });
    render(<button type="button">outside</button>);
    render(<StepUpModal action="Delete the pipeline" onConfirmed={jest.fn<AnyFn>()} onClose={jest.fn<AnyFn>()} />);

    const dialog = await screen.findByRole('dialog', { name: "Confirm it's you" });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText('Password')));

    const inside = tabbables(dialog);
    const last = at(inside, -1);
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'outside' }));
  });
});

describe('lazily loaded command palette', () => {
  it('opens on ⌘K as a named modal dialog with the search box focused, and Escape hands focus back', async () => {
    render(<button type="button">before</button>);
    const before = screen.getByRole('button', { name: 'before' });
    before.focus();
    render(<CommandPalette isSuperAdmin={false} isAdmin isDark={false} onToggleDark={jest.fn<AnyFn>()} />);

    fireEvent.keyDown(document, { key: 'k', metaKey: true });
    const dialog = await screen.findByRole('dialog', { name: /command palette/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const input = screen.getByRole('combobox');
    await waitFor(() => expect(document.activeElement).toBe(input));

    // One focusable element: Tab stays on it.
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(before);
  });

  it('opens through the launcher ref (the top-bar search button)', async () => {
    const ref: { current: (() => void) | null } = { current: null };
    render(<CommandPalette isSuperAdmin={false} isAdmin isDark={false} onToggleDark={jest.fn<AnyFn>()} onOpenRef={ref} />);
    act(() => { ref.current?.(); });
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
  });
});

describe('lazily loaded inactivity warning', () => {
  it('announces itself as a named modal dialog with "Stay signed in" focused', async () => {
    const timeoutMinutes = 15;
    // Inside the warning window from the first tick.
    const lastActiveAt = Date.now() - (timeoutMinutes * 60_000 - IDLE_WARNING_MS + 5_000);
    idle = { idleTimeoutMinutes: timeoutMinutes, lastActiveAt, idleExpiresAt: lastActiveAt + timeoutMinutes * 60_000 };
    render(<IdleSessionGuard />);

    const dialog = await screen.findByRole('dialog', { name: 'Are you still there?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stay signed in' })));
    expect(screen.getByText(/you.ll be signed out in/i)).toHaveAttribute('aria-live', 'polite');
  });
});
