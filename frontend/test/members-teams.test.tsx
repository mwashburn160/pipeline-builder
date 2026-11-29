// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Members → Teams: everything a parent admin does to a team from the parent —
 * open it, manage its settings in place, export it, delete it (confirm, then
 * step-up), and restore a recently deleted one — plus the Create Team gate.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';
import type { UserOrgMembership } from '@/types';
import MembersPage from '../src/components/members/MembersTab';
import { ApiError, StepUpRequiredError } from '../src/lib/api/errors';
import { key } from './helpers/at';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const mockRouter = { query: {}, pathname: '/dashboard/members', asPath: '/dashboard/members', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const refreshUser = jest.fn<AnyFn>().mockResolvedValue(undefined);
const switchOrganization = jest.fn<AnyFn>();
let mockOrganizations: UserOrgMembership[] = [];
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' }, organizations: mockOrganizations, refreshUser, switchOrganization })));

// Renders `title` + `details` too: a destructive step-up action is ONE dialog
// that states what is lost and takes the factor, so the cost copy has to be
// asserted HERE — there is no confirm dialog in front of it to carry it.
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ action, title, details, onConfirmed }: {
    action: string; title?: string; details?: React.ReactNode; onConfirmed: (t: string) => void;
  }) => (
    <div role="dialog" aria-label={title ?? 'step-up'}>
      <p>{action}</p>
      {details}
      <button type="button" onClick={() => onConfirmed('step-up-token')}>Verify</button>
    </div>
  ),
}));
jest.mock('@/components/teams/TeamSettingsDrawer', () => ({
  __esModule: true,
  TeamSettingsDrawer: ({ team }: { team: { orgId: string } }) => <div data-testid="team-drawer">{team.orgId}</div>,
}));
const triggerBlobDownload = jest.fn<AnyFn>();
jest.mock('@/lib/download', () => ({ __esModule: true, triggerBlobDownload: (...a: unknown[]) => triggerBlobDownload(...a) }));

/** Every api method resolves to an empty success unless a test overrides it. */
const mockApi: Record<string, jest.Mock<AnyFn>> = {};
jest.mock('@/lib/api', () => {
  const api = new Proxy({}, {
    get: (_t, name: string) => mockApi[name] ?? (() => Promise.resolve({ success: true, data: {} })),
  });
  return { __esModule: true, default: api, api, ApiError: class extends Error {} };
});

const root = (over: Partial<UserOrgMembership> = {}): UserOrgMembership => ({
  id: 'org-1', name: 'Acme', role: 'owner', tier: 'team', childOrgCount: 2, roleNames: [], ...over,
});

const ADMIN_PERMS = ['members:manage', 'org_settings:write', 'org_impersonation:write', 'org_idp:write'];

function asAdmin(perms: string[] = ADMIN_PERMS) {
  mockAuthGuard({
    isAdmin: true,
    user: { id: 'me', organizationId: 'org-1', permissions: perms },
    can: (p: string) => perms.includes(p),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(mockApi)) delete mockApi[k];
  mockOrganizations = [root()];
  asAdmin();
  mockApi.getOrganizationTeams = jest.fn<AnyFn>().mockResolvedValue({
    success: true, data: { teams: [{ orgId: 't1', orgName: 'Platform' }, { orgId: 't2', orgName: 'Data' }] },
  });
  mockApi.listDeletedTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [] } });
});

describe('Create Team gate', () => {
  it('shows Create Team to an org_settings:write holder', async () => {
    render(<MembersPage view="teams" />);
    expect((await screen.findAllByRole('button', { name: /create team/i }))[0]).toBeEnabled();
  });

  it('hides it from a members:manage-only admin — the route needs org_settings:write', async () => {
    asAdmin(['members:manage']);
    render(<MembersPage view="teams" />);
    await screen.findByRole('button', { name: 'Open Platform' });
    expect(screen.queryByRole('button', { name: /create team/i })).not.toBeInTheDocument();
  });

  it('keeps the tier-ineligible disabled state, with the reason VISIBLE', async () => {
    // Not only a `title=` (invisible on touch, unread by screen readers, with no
    // way to act on it): the reason is text next to the control, tied to it by aria-describedby, and it links to Billing.
    mockOrganizations = [root({ tier: 'pro', childOrgCount: 0 })];
    render(<MembersPage view="teams" />);
    const btn = await screen.findByRole('button', { name: /create team/i });
    expect(btn).toBeDisabled();
    const reasonId = btn.getAttribute('aria-describedby');
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId!);
    expect(reason).toHaveTextContent(/Teams need a Team or Enterprise plan/i);
    expect(within(reason!).getByRole('link', { name: /upgrade this organization/i }))
      .toHaveAttribute('href', '/dashboard/usage?tab=billing');
  });

  it('tells a viewer who cannot open Billing to ask an owner, with no dead link', async () => {
    // `billing:manage` + org admin is what the upgrade link needs; without it
    // the link would land on AccessDenied, so the copy names who can act.
    mockOrganizations = [root({ tier: 'pro', childOrgCount: 0 })];
    mockAuthGuard({
      isAdmin: false,
      user: { id: 'me', organizationId: 'org-1', permissions: ['members:manage', 'org_settings:write'] },
      can: (p: string) => ['members:manage', 'org_settings:write'].includes(p),
    });
    render(<MembersPage view="teams" />);
    const btn = await screen.findByRole('button', { name: /create team/i });
    const reason = document.getElementById(btn.getAttribute('aria-describedby')!);
    expect(reason).toHaveTextContent(/Ask an owner to upgrade this organization/i);
    expect(within(reason!).queryByRole('link')).not.toBeInTheDocument();
  });

  it('stays visible for a root org with no teams at all — that org needs it most', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.getOrganizationTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [] } });
    render(<MembersPage view="teams" />);
    expect((await screen.findAllByRole('button', { name: /create team/i }))[0]).toBeEnabled();
  });
});

describe('Teams tab with no teams', () => {
  it('says so, and offers Create Team where the org can parent one', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.getOrganizationTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [] } });
    render(<MembersPage view="teams" />);
    expect(await screen.findByText('No teams yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /create team/i }).length).toBeGreaterThan(0);
  });

  it('keeps the roster off the Teams tab and the teams off the Members tab', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.getOrganizationTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [] } });
    const { unmount } = render(<MembersPage view="teams" />);
    await screen.findByText('No teams yet');
    expect(screen.queryByRole('button', { name: /^add member$/i })).not.toBeInTheDocument();
    unmount();
    render(<MembersPage />);
    expect(await screen.findAllByRole('button', { name: /^add member$/i })).not.toHaveLength(0);
    expect(screen.queryByText('No teams yet')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create team/i })).not.toBeInTheDocument();
  });
});

describe('TeamsCard empty state', () => {
  it('offers the create control its copy promises', async () => {
    // Reached when every live team is deleted but still restorable: the card
    // renders, and its "create a new one" sentence must point at something.
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.getOrganizationTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [] } });
    mockApi.listDeletedTeams = jest.fn<AnyFn>().mockResolvedValue({
      success: true, data: { teams: [{ orgId: 't9', orgName: 'Gone', deletedAt: '2026-09-01T00:00:00Z', purgeAfter: '2026-10-01T00:00:00Z' }] },
    });
    render(<MembersPage view="teams" />);
    expect(await screen.findByText(/No live teams\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^create a team$/i })).toBeEnabled();
  });
});

describe('Teams row actions', () => {
  it('Open switches into the team', async () => {
    switchOrganization.mockResolvedValue(undefined);
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Platform' }));
    await waitFor(() => expect(switchOrganization).toHaveBeenCalledWith('t1'));
    expect(pageToast.success).toHaveBeenCalledWith('Switched to Platform');
  });

  it('Open failure is a toast naming the team, never silent', async () => {
    switchOrganization.mockRejectedValue(new Error('Forbidden'));
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Platform' }));
    await waitFor(() => expect(pageToast.error).toHaveBeenCalledWith(expect.stringMatching(/Couldn't open Platform: Forbidden/)));
  });

  it('Manage opens the settings drawer for THAT team', async () => {
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Data' }));
    expect(screen.getByTestId('team-drawer')).toHaveTextContent('t2');
  });

  it('Export downloads the team\'s JSON', async () => {
    mockApi.exportOrganization = jest.fn<AnyFn>().mockResolvedValue('{"org":1}');
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Platform' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /export data/i }));
    // Step-up gated server-side: the export waits for the factor, then carries its token.
    expect(mockApi.exportOrganization).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: /export platform/i })).getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(mockApi.exportOrganization).toHaveBeenCalledWith('t1', 'step-up-token'));
    expect(triggerBlobDownload).toHaveBeenCalledWith(expect.any(Blob), 'team-Platform-export.json');
  });

  it('Export: a step-up replay that fails is reported; a dismissed one is not', async () => {
    const refusal = (resume: (self: StepUpRequiredError) => Promise<unknown>) => {
      const err = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
      const p = resume(err);
      p.catch(() => undefined);
      err.attachResume(p);
      return err;
    };
    mockApi.exportOrganization = jest.fn<AnyFn>()
      .mockRejectedValueOnce(refusal((self) => Promise.reject(self)))
      .mockRejectedValueOnce(refusal(() => Promise.reject(new Error('export store unavailable'))));
    render(<MembersPage view="teams" />);
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(await screen.findByRole('button', { name: 'More actions for Platform' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /export data/i }));
      fireEvent.click(within(screen.getByRole('dialog', { name: /export platform/i })).getByRole('button', { name: 'Verify' }));
      await waitFor(() => expect(mockApi.exportOrganization).toHaveBeenCalledTimes(i + 1));
      await new Promise((r) => setTimeout(r, 0));
      if (i === 0) expect(pageToast.error).not.toHaveBeenCalled();
    }
    await waitFor(() => expect(pageToast.error).toHaveBeenCalledWith(expect.stringMatching(/export store unavailable/)));
    expect(pageToast.error).toHaveBeenCalledTimes(1);
    expect(triggerBlobDownload).not.toHaveBeenCalled();
  });

  it('Delete opens ONE dialog that states the retention window and takes the factor', async () => {
    mockApi.deleteTeam = jest.fn<AnyFn>().mockResolvedValue({ success: true });
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Platform' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete team/i }));

    // The house rule (see StepUpModal's doc comment and the "Delete your
    // account" flow on Settings): a destructive step-up action does NOT confirm
    // and then re-prompt with a second, separate step-up dialog.
    const dialogs = await screen.findAllByRole('dialog');
    expect(dialogs).toHaveLength(1);
    const confirm = screen.getByRole('dialog', { name: /delete team platform\?/i });
    expect(confirm).toHaveTextContent(/restorable from Recently deleted teams until its retention window ends/i);
    expect(mockApi.deleteTeam).not.toHaveBeenCalled();

    fireEvent.click(within(confirm).getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(mockApi.deleteTeam).toHaveBeenCalledWith('org-1', 't1', 'step-up-token'));
    await waitFor(() => expect(refreshUser).toHaveBeenCalled());
  });

  it('a read-only session can still open Manage to VIEW team settings (the drawer locks its writes)', async () => {
    mockAuthGuard({
      isAdmin: true,
      isReadOnly: true,
      user: { id: 'me', organizationId: 'org-1', permissions: ADMIN_PERMS },
      can: () => false,
    });
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Data' }));
    expect(screen.getByTestId('team-drawer')).toHaveTextContent('t2');
  });

  it('member-only admins get no lifecycle menu', async () => {
    asAdmin(['members:manage']);
    render(<MembersPage view="teams" />);
    await screen.findByRole('button', { name: 'Open Platform' });
    expect(screen.queryByRole('button', { name: 'More actions for Platform' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage Platform' })).not.toBeInTheDocument();
    expect(mockApi.listDeletedTeams).not.toHaveBeenCalled();
  });
});

describe('Recently deleted teams', () => {
  const deleted = { orgId: 't9', orgName: 'Legacy', deletedAt: '2026-09-10T00:00:00.000Z', purgeAfter: '2026-10-10T00:00:00.000Z', deletedByPlatform: false, restorable: true };

  it('shows even when no live team remains, with the purge date, and restores after step-up', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.listDeletedTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [deleted] } });
    mockApi.restoreOrganization = jest.fn<AnyFn>().mockResolvedValue({ success: true });
    render(<MembersPage view="teams" />);

    expect(await screen.findByText('Recently deleted teams')).toBeInTheDocument();
    expect(mockApi.listDeletedTeams).toHaveBeenCalledWith('org-1', expect.anything());
    expect(screen.getByText(/purged permanently on/i)).toHaveTextContent('2026');
    expect(mockApi.getOrganizationTeams).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Restore Legacy' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(mockApi.restoreOrganization).toHaveBeenCalledWith('t9', 'step-up-token'));
    await waitFor(() => expect(refreshUser).toHaveBeenCalled());
  });
});

describe('Recently deleted teams: platform takedowns', () => {
  const base = { orgId: 't9', orgName: 'Legacy', deletedAt: '2026-09-10T00:00:00.000Z', purgeAfter: '2026-10-10T00:00:00.000Z' };

  it('a team a platform operator deleted cannot be restored here, and says why', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.listDeletedTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [{ ...base, deletedByPlatform: true, restorable: false }] } });
    render(<MembersPage view="teams" />);
    const restore = await screen.findByRole('button', { name: 'Restore Legacy' });
    expect(restore).toBeDisabled();
    expect(screen.getByText('Deleted by a platform operator — contact support to restore')).toBeInTheDocument();
  });

  it('a restorable team keeps Restore enabled', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.listDeletedTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [{ ...base, deletedByPlatform: false, restorable: true }] } });
    render(<MembersPage view="teams" />);
    expect(await screen.findByRole('button', { name: 'Restore Legacy' })).toBeEnabled();
    expect(screen.queryByText(/Deleted by a platform operator/)).not.toBeInTheDocument();
  });

  it('a restore refused as a platform takedown says so and re-reads the list', async () => {
    mockOrganizations = [root({ childOrgCount: 0 })];
    mockApi.listDeletedTeams = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { teams: [{ ...base, deletedByPlatform: false, restorable: true }] } });
    mockApi.restoreOrganization = jest.fn<AnyFn>().mockRejectedValue(new ApiError('Forbidden', 403, 'ORG_RESTORE_PLATFORM_DELETED'));
    render(<MembersPage view="teams" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Legacy' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(pageToast.error).toHaveBeenCalledWith('Legacy was deleted by a platform operator — contact support to restore it'));
    await waitFor(() => expect(key(mockApi, 'listDeletedTeams').mock.calls.length).toBeGreaterThan(1));
  });
});

describe('Manage team memberships (row action)', () => {
  const BEE = {
    id: 'u2', username: 'bee', email: 'bee@acme.test', role: 'member',
    isOwner: false, isActive: true, isEmailVerified: true, joinedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
  };
  beforeEach(() => {
    mockApi.getOrganizationMembers = jest.fn<AnyFn>().mockResolvedValue({
      success: true, data: { members: [BEE], pagination: { total: 1, limit: 25, offset: 0, hasMore: false } },
    });
  });

  it('is offered to a members:manage holder in an org with teams', async () => {
    render(<MembersPage />);
    expect(await screen.findByRole('button', { name: /manage team memberships for bee/i })).toBeInTheDocument();
  });

  it('is not offered in a read-only session — saving is the members:manage bulk-add route', async () => {
    mockAuthGuard({
      isAdmin: true,
      isReadOnly: true,
      user: { id: 'me', organizationId: 'org-1', permissions: ADMIN_PERMS },
      can: () => false,
    });
    render(<MembersPage />);
    await screen.findByText('bee');
    expect(screen.queryByRole('button', { name: /manage team memberships/i })).not.toBeInTheDocument();
  });
});

describe('Pending two-factor resets panel', () => {
  const PENDING = {
    id: 'r1', orgId: 'org-1', targetUserId: 'u9', targetEmail: 'nine@acme.test', requestedBy: 'u8', requestedByEmail: 'eight@acme.test',
    reason: 'Lost phone', status: 'pending', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z',
  };
  beforeEach(() => {
    mockApi.listMfaResets = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { requests: [PENDING] } });
  });

  it('stays visible in a read-only session, with its decisions disabled — the list is a read', async () => {
    // `can()` is false for every mutation under read-only impersonation; gating
    // the panel on it hid the requests from the investigator AND left the
    // panel's own `readOnly` prop unreachable.
    mockAuthGuard({
      isAdmin: true,
      isReadOnly: true,
      user: { id: 'me', organizationId: 'org-1', permissions: ADMIN_PERMS },
      can: () => false,
    });
    render(<MembersPage />);
    expect(await screen.findByText('nine@acme.test')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveAttribute('aria-disabled', 'true');
  });
});
