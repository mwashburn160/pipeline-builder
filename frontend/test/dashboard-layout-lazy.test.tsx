// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The dashboard shell loads StepUpModal and AskPanel on demand, and gates Ask
 * through `useFeatureGate`.
 *
 *  - Both are ~400-line components that were statically imported by every
 *    dashboard route. They're `next/dynamic` chunks now, rendered only once
 *    opened.
 *  - Step-up is triggered imperatively (the api client fires
 *    `step-up-required`). The listener lives in the always-loaded shell and the
 *    request is held in state, so a refusal that arrives BEFORE the dialog's
 *    chunk has loaded still opens it — with its `retry` intact.
 *  - Without the `ai_generation` entitlement, Ask is a locked entry leading to
 *    billing instead of silently vanishing.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, act, fireEvent } from '@testing-library/react';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>() })));

let stepUpProps: { onConfirmed: (t: string) => void | Promise<void> } | null = null;
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: (props: { action: string; onConfirmed: (t: string) => void | Promise<void> }) => {
    stepUpProps = props;
    return <div data-testid="global-stepup">{props.action}</div>;
  },
}));
let askThrows = false;
jest.mock('@/components/ask/AskPanel', () => ({
  __esModule: true,
  AskPanel: ({ onClose }: { onClose: () => void }) => {
    if (askThrows) throw new Error('ask exploded');
    return <div data-testid="ask-panel"><button onClick={onClose}>close ask</button></div>;
  },
}));
const reportBoundaryError = jest.fn<AnyFn>();
jest.mock('@/lib/telemetry/web-vitals', () => ({ reportBoundaryError: (...a: unknown[]) => reportBoundaryError(...a) }));
jest.mock('@/lib/error-reporter', () => ({ reportClientError: () => undefined }));

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getUnreadCount: jest.fn<AnyFn>().mockResolvedValue({ data: { count: 0 } }) },
}));
const mockRouter = { pathname: '/dashboard', asPath: '/dashboard', push: jest.fn<AnyFn>(), events: { on: jest.fn<AnyFn>(), off: jest.fn<AnyFn>() } };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('next/head', () => require('./helpers/pageMocks').headModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule(() => ({ user: { id: 'u1', organizationId: 'org-1', username: 'ada' }, isReady: true, isSuperAdmin: false, isAdmin: false, logout: jest.fn<AnyFn>() })));
jest.mock('@/hooks/useDarkMode', () => ({ useDarkMode: () => ({ isDark: false, toggle: jest.fn<AnyFn>() }) }));
let aiEntitled = false;
jest.mock('@/hooks/useFeatures', () => ({
  // `canReachBilling` = this viewer can open /dashboard/billing (`billing:read`,
  // billing enabled). A lock only links there when they can; see feature-lock.test.tsx.
  useFeatures: () => ({ isLoaded: true, isSuperAdmin: false, canReachBilling: true, isEnabled: (f: string) => f === 'ai_generation' && aiEntitled }),
}));
jest.mock('../src/components/ui/Sidebar', () => ({ Sidebar: () => null }));
// A module that exports more than its namesake lists the extra names here — a
// missing one renders `undefined` inside DashboardLayout.
const EXTRA_EXPORTS: Record<string, string[]> = { QuotaBanner: ['QuotaExceededNotice'] };
for (const mod of ['OrgSwitcher', 'QuotaBanner', 'ImpersonationBanner', 'AuthErrorBanner', 'MfaEnrolmentNudge', 'MfaRequiredBanner', 'MfaRequiredDialog', 'CommandPalette']) {
  jest.doMock(`../src/components/ui/${mod}`, () => Object.fromEntries([mod, ...(EXTRA_EXPORTS[mod] ?? [])].map((name) => [name, () => null])));
}

import { DashboardLayout } from '../src/components/ui/DashboardLayout';

beforeEach(() => { stepUpProps = null; aiEntitled = false; askThrows = false; reportBoundaryError.mockClear(); });

describe('step-up loads on demand without dropping the request', () => {
  it('lets a wide actions bar wrap instead of crushing the title (Reports at tablet width)', () => {
    render(
      <DashboardLayout title="Reports" subtitle="Pipeline execution analytics" actions={<button type="button">act</button>}>
        <p>body</p>
      </DashboardLayout>,
    );
    const titleCol = screen.getByRole('heading', { level: 1, name: 'Reports' }).parentElement!.parentElement!;
    const actions = screen.getByRole('button', { name: 'act' }).parentElement!;
    // jsdom can't measure layout, so pin the classes that make it work: the
    // header row wraps, the title column keeps a minimum basis, and the actions
    // bar may shrink (a `shrink-0` actions bar is what squeezed the title away).
    expect(titleCol.parentElement!.className).toContain('sm:flex-wrap');
    expect(titleCol.className).toContain('sm:basis-72');
    expect(actions.className).not.toContain('shrink-0');
  });

  it('renders no step-up dialog (and loads none) until one is requested', () => {
    render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
    expect(screen.queryByTestId('global-stepup')).toBeNull();
    expect(stepUpProps).toBeNull();
  });

  it('opens the dialog for a refusal, with its retry', async () => {
    render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
    const retry = jest.fn<AnyFn>().mockResolvedValue({ ok: true });
    act(() => {
      window.dispatchEvent(new CustomEvent('step-up-required', { detail: { code: 'STEP_UP_REQUIRED', message: 'Confirm it', retry } }));
    });
    // `StepUpModal` loads its dialog on first render (mocked here); the request
    // lives in the layout's state, so it reaches the dialog with its retry.
    expect(await screen.findByTestId('global-stepup')).toHaveTextContent(/Confirm it/);
    await act(async () => { await stepUpProps!.onConfirmed('fresh'); });
    expect(retry).toHaveBeenCalledWith('fresh');
  });
});

describe('Ask entry point', () => {
  it('opens the lazily loaded panel when entitled', async () => {
    aiEntitled = true;
    render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
    expect(screen.queryByTestId('ask-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByTestId('ask-panel')).toBeInTheDocument();
  });

  it('shows a locked entry leading to billing when the plan lacks ai_generation', () => {
    render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull();
    const locked = screen.getByTestId('feature-locked-ai_generation');
    // AI Generation comes with every plan (Developer's as a trial) and is not
    // sold as an add-on, so the lock — seen only by an org overridden off — opens
    // the Plans tab: `?highlight=ai_generation` would match no card on the add-on
    // grid and quietly highlight nothing.
    expect(locked).toHaveAttribute('href', '/dashboard/usage?tab=billing&section=plans');
    expect(locked).toHaveAccessibleName(/Ask — requires .*It comes with the Developer plan\. Open billing to compare plans/);
  });
});

describe('top bar', () => {
  it('carries the Help menu, the avatar menu, and a bell that opens the Inbox messages tab', () => {
    render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
    expect(screen.getByRole('link', { name: 'Messages' })).toHaveAttribute('href', '/dashboard/inbox?tab=messages');
    fireEvent.click(screen.getByRole('button', { name: 'Help and resources' }));
    expect(screen.getByRole('menuitem', { name: 'API catalog' })).toHaveAttribute('href', '/dashboard/api-catalog');
    fireEvent.click(screen.getByRole('button', { name: 'Account menu for ada, ad' }));
    expect(screen.getByRole('menu', { name: 'Account menu' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveAttribute('href', '/dashboard/settings?tab=profile');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });
});

describe('top bar labels contain their visible text (WCAG 2.5.3 Label in Name)', () => {
  it('the search pill is named by what it shows, and the avatar by the initials it shows', () => {
    render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
    const search = screen.getByRole('button', { name: 'Search… ⌘K' });
    expect(search).toHaveTextContent('Search…⌘K');
    expect(search).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
    const avatar = screen.getByRole('button', { name: /^Account menu for ada/ });
    expect(avatar.textContent).toBe('ad');
    expect(avatar).toHaveAccessibleName(expect.stringContaining(avatar.textContent!));
  });
});

describe('error containment', () => {
  function Bomb(): never { throw new Error('page exploded'); }

  it('contains a crashing page in an alert card under the page header, reported by route PATTERN', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockRouter.pathname = '/dashboard/pipelines/[id]';
    mockRouter.asPath = '/dashboard/pipelines/0f3c9a';
    try {
      render(<DashboardLayout title="Pipeline"><Bomb /></DashboardLayout>);
      expect(screen.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
      expect(reportBoundaryError).toHaveBeenCalledWith('page', '/dashboard/pipelines/[id]');
    } finally {
      mockRouter.pathname = '/dashboard';
      mockRouter.asPath = '/dashboard';
    }
  });

  it('contains a crashing Ask panel without taking the page down', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    aiEntitled = true;
    askThrows = true;
    render(<DashboardLayout title="Home"><p>home body</p></DashboardLayout>);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Ask/);
    expect(screen.getByText('home body')).toBeInTheDocument();
    expect(reportBoundaryError).toHaveBeenCalledWith('ask-panel', '/dashboard');
  });
});

describe('mobile navigation drawer', () => {
  it('closes (and releases the scroll lock) when the viewport widens to the desktop sidebar', () => {
    // A tablet rotated from portrait to landscape: the drawer is `lg:hidden`, so
    // left open it is invisible yet still traps Tab and locks page scroll.
    const listeners: Array<(e: { matches: boolean }) => void> = [];
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: (_: string, l: (e: { matches: boolean }) => void) => { listeners.push(l); },
        removeEventListener: (_: string, l: (e: { matches: boolean }) => void) => { listeners.splice(listeners.indexOf(l), 1); },
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      }),
    });
    try {
      render(<DashboardLayout title="Home"><p>home</p></DashboardLayout>);
      fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
      expect(screen.getByRole('dialog', { name: 'Navigation menu' })).toBeTruthy();
      expect(document.body.style.overflow).toBe('hidden');
      act(() => { for (const l of [...listeners]) l({ matches: true }); });
      expect(screen.queryByRole('dialog', { name: 'Navigation menu' })).toBeNull();
      expect(document.body.style.overflow).toBe('');
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});
