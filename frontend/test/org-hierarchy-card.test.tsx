// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Sysadmin org detail → Hierarchy: the parent (or "Top-level organization"),
 * the live teams, and the step-up gated move to an eligible root / to top-level.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { mockAuthGuard } from './helpers/pageMocks';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { OrgHierarchyCard } from '../src/components/admin/org-detail/OrgHierarchyCard';
import { OrgIdentityCard } from '../src/components/admin/org-detail/OrgIdentityCard';
import { OrgSeatsCard } from '../src/components/admin/org-detail/OrgSeatsCard';
import { OrgOperationsCard } from '../src/components/admin/org-detail/OrgOperationsCard';
import type { OrganizationDetail } from '../src/lib/api/domains/organizations-lifecycle';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));
// These cards now gate their LIFECYCLE controls on `orgs:manage` — the page is
// reached on `orgs:read`, which four of the five job Roles hold without it.
// The suite's subject is the tier/teams logic, so the default holder keeps it;
// the gate itself is pinned by `org-row-actions-permissions.test.tsx` and the
// `orgs:manage` case below.
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { organizations: jest.fn<AnyFn>() } }));
jest.mock('@/hooks/useDebounce', () => ({ __esModule: true, useDebounce: (v: unknown) => v }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ push: jest.fn<AnyFn>(), asPath: '/dashboard' })));
jest.mock('@/lib/download', () => ({ __esModule: true, triggerBlobDownload: jest.fn<AnyFn>() }));
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ action, onConfirmed }: { action: string; onConfirmed: (t: string) => void }) => (
    <div role="dialog" aria-label="step-up">
      <p>{action}</p>
      <button type="button" onClick={() => onConfirmed('step-up-token')}>Verify</button>
    </div>
  ),
}));

const listOrganizations = jest.fn<AnyFn>();
const moveOrganization = jest.fn<AnyFn>();
const exportOrganization = jest.fn<AnyFn>();
const getOrgNamespaceYaml = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listOrganizations: (...a: unknown[]) => listOrganizations(...a),
    moveOrganization: (...a: unknown[]) => moveOrganization(...a),
    exportOrganization: (...a: unknown[]) => exportOrganization(...a),
    getOrgNamespaceYaml: (...a: unknown[]) => getOrgNamespaceYaml(...a),
  },
}));

const base = (over: Partial<OrganizationDetail> = {}): OrganizationDetail => ({
  id: 'org-9', name: 'Platform', ownerId: 'u', memberCount: 3, createdAt: '', updatedAt: '', members: [], ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ can: () => true, user: { id: 'me', organizationId: 'system' }, isSuperAdmin: true });
  listOrganizations.mockImplementation(async (p: { tier: string }) => ({
    success: true,
    data: {
      organizations: p.tier === 'enterprise'
        ? [{ id: 'root-2', name: 'Globex', parentOrgId: null }, { id: 'org-9', name: 'Platform', parentOrgId: null }]
        : [],
      pagination: { total: 1, offset: 0, limit: 20, hasMore: false },
    },
  }));
  moveOrganization.mockResolvedValue({ success: true, data: { organization: {} } });
});

describe('OrgHierarchyCard', () => {
  it('links a team\'s parent', () => {
    render(<OrgHierarchyCard org={base({ parentOrgId: 'root-1', parentOrgName: 'Acme' })} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/dashboard/admin/orgs/root-1');
  });

  it('marks a root top-level and links its live teams', () => {
    render(<OrgHierarchyCard org={base({ teams: [{ orgId: 't1', orgName: 'Data' }] })} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByText('Top-level organization')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Data' })).toHaveAttribute('href', '/dashboard/admin/orgs/t1');
  });

  it('moves a team under an eligible root after step-up', async () => {
    const onChanged = jest.fn<AnyFn>();
    render(<OrgHierarchyCard org={base({ parentOrgId: 'root-1', parentOrgName: 'Acme' })} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move organization' }));

    fireEvent.focus(screen.getByRole('combobox', { name: 'Destination organization' }));
    // The org being moved is never offered as its own parent.
    expect(screen.queryByRole('option', { name: /platform/i })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('option', { name: /globex/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));

    expect(await screen.findByText('Move Platform under Globex')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(moveOrganization).toHaveBeenCalledWith('org-9', 'root-2', 'step-up-token'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('locks the dialog while the move is in flight, so a second step-up cannot start another', async () => {
    let resolve!: (v: unknown) => void;
    moveOrganization.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<OrgHierarchyCard org={base({ parentOrgId: 'root-1', parentOrgName: 'Acme' })} onChanged={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move organization' }));
    fireEvent.click(screen.getByRole('radio', { name: /make top-level/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(moveOrganization).toHaveBeenCalledTimes(1));
    expect(within(screen.getByRole('dialog', { name: /Move Platform/ })).getByRole('button', { name: /^(Move|Moving)/ })).toBeDisabled();
    resolve({ success: true, data: { organization: {} } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Move organization' })).toBeInTheDocument());
  });

  it('makes a team top-level with a null parent', async () => {
    render(<OrgHierarchyCard org={base({ parentOrgId: 'root-1' })} onChanged={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move organization' }));
    fireEvent.click(screen.getByRole('radio', { name: /make top-level/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(moveOrganization).toHaveBeenCalledWith('org-9', null, 'step-up-token'));
  });

  it('surfaces the backend\'s 400 message', async () => {
    moveOrganization.mockRejectedValue(new Error('Target organization is not on a Team or Enterprise plan'));
    render(<OrgHierarchyCard org={base({ parentOrgId: 'root-1' })} onChanged={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move organization' }));
    fireEvent.click(screen.getByRole('radio', { name: /make top-level/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Target organization is not on a Team or Enterprise plan')).toBeInTheDocument();
  });

  it('refuses to nest a root that still has teams, and offers no top-level move for a root', () => {
    render(<OrgHierarchyCard org={base({ teams: [{ orgId: 't1', orgName: 'Data' }] })} onChanged={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move organization' }));
    expect(screen.getByText(/has teams, so it can.t be nested/i)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /make top-level/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
  });
});

describe('OrgIdentityCard — team tier', () => {
  it('offers a root a tier change', () => {
    render(<OrgIdentityCard org={base({ tier: 'team' })} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('combobox', { name: 'Change pricing tier' })).toBeInTheDocument();
  });

  it('never offers a team one — its tier is its root\'s', () => {
    render(<OrgIdentityCard org={base({ tier: 'team', parentOrgId: 'root-1' })} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    expect(screen.queryByRole('combobox', { name: 'Change pricing tier' })).not.toBeInTheDocument();
    expect(screen.getByText('Tier inherited from parent')).toBeInTheDocument();
  });

  it('shows an org on the billing-off `unlimited` tier as unlimited, not as Developer', () => {
    // `unlimited` is never purchasable, so it isn't in the offered list — but
    // it IS what every org is on when billing is disabled, and a <select> with
    // no matching option silently displays (and would submit) the first one.
    render(<OrgIdentityCard org={base({ tier: 'unlimited' })} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    const select = screen.getByRole('combobox', { name: 'Change pricing tier' });
    expect(select).toHaveValue('unlimited');
    expect(screen.getByRole('option', { name: 'Unlimited' })).toBeInTheDocument();
  });

  it('does not offer `unlimited` to an org that is not on it', () => {
    render(<OrgIdentityCard org={base({ tier: 'pro' })} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    expect(screen.queryByRole('option', { name: 'Unlimited' })).not.toBeInTheDocument();
  });
});

describe('OrgIdentityCard — cache invalidation', () => {
  it('locks the tier picker while a change is in flight', async () => {
    let resolve!: (v: unknown) => void;
    const updateOrganizationTier = jest.fn<AnyFn>().mockReturnValue(new Promise((r) => { resolve = r; }));
    (jest.requireMock<Record<string, unknown>>('@/lib/api').default as Record<string, unknown>).updateOrganizationTier = updateOrganizationTier;

    render(<OrgIdentityCard org={base({ tier: 'pro' })} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Change pricing tier' }), { target: { value: 'team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(updateOrganizationTier).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('combobox', { name: 'Change pricing tier' })).toBeDisabled();
    resolve({ success: true, data: {} });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Change pricing tier' })).toBeEnabled());
  });

  it('drops the cached org lists after a tier change, so the switcher and lists agree', async () => {
    const { invalidate } = jest.requireMock<Record<string, unknown>>('@/lib/api-cache') as { invalidate: { organizations: jest.Mock<AnyFn> } };
    const updateOrganizationTier = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: {} });
    (jest.requireMock<Record<string, unknown>>('@/lib/api').default as Record<string, unknown>).updateOrganizationTier = updateOrganizationTier;

    render(<OrgIdentityCard org={base({ tier: 'pro' })} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Change pricing tier' }), { target: { value: 'team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(updateOrganizationTier).toHaveBeenCalledWith('org-9', 'team', 'step-up-token'));
    expect(invalidate.organizations).toHaveBeenCalled();
  });
});

describe('OrgSeatsCard — pooled at the root', () => {
  it('shows the pooled usage and the limit editor on an account root', () => {
    render(<OrgSeatsCard org={base()} seatUsage={{ limit: 25, used: 7 }} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByText('7 / 25')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set limit' })).toBeInTheDocument();
  });

  it('sends a TEAM to its parent instead of an editor that silently retargets the root', () => {
    render(
      <OrgSeatsCard
        org={base({ parentOrgId: 'root-1', parentOrgName: 'Acme' })}
        seatUsage={{ limit: 25, used: 7 }}
        onChanged={jest.fn<AnyFn>()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Set limit' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/dashboard/admin/orgs/root-1');
  });

  it('blames the seat read, not the hierarchy, when the read fails on a root', () => {
    render(<OrgSeatsCard org={base()} seatUsage={null} onChanged={jest.fn<AnyFn>()} />);
    expect(screen.getByText(/seat service didn.t respond/i)).toBeInTheDocument();
    expect(screen.queryByText(/may not be an account root/i)).not.toBeInTheDocument();
  });
});

describe('OrgOperationsCard — delete vs. live teams', () => {
  it('offers the delete on an org with no teams', () => {
    render(<OrgOperationsCard org={base()} />);
    expect(screen.getByRole('button', { name: /delete organization/i })).toBeEnabled();
  });

  it('shows it INERT to orgs:read alone, naming the permission', () => {
    // A Platform Observer reaches this page (orgs:read) and holds no
    // orgs:manage. The card used to offer them a live Delete.
    mockAuthGuard({ can: (p: string) => p !== 'orgs:manage', user: { id: 'me', organizationId: 'system' }, isSuperAdmin: false });
    render(<OrgOperationsCard org={base()} />);
    const del = screen.getByRole('button', { name: /delete organization/i });
    expect(del).toBeDisabled();
    expect(del).toHaveAttribute('title', expect.stringContaining('orgs:manage'));
  });

  it('Export data goes through the step-up dialog and sends its token', async () => {
    exportOrganization.mockResolvedValue('{"org":1}');
    render(<OrgOperationsCard org={base()} />);
    fireEvent.click(screen.getByRole('button', { name: /export data/i }));
    expect(exportOrganization).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent(/export .*platform/i);
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(exportOrganization).toHaveBeenCalledWith('org-9', 'step-up-token'));
  });

  it('saves the export the global step-up dialog replays after a refused token', async () => {
    const { StepUpRequiredError } = jest.requireActual<typeof import('../src/lib/api/errors')>('../src/lib/api/errors');
    const { triggerBlobDownload } = jest.requireMock<{ triggerBlobDownload: jest.Mock }>('@/lib/download');
    const refusal = new StepUpRequiredError('Step-up expired', 'STEP_UP_EXPIRED');
    refusal.attachResume(Promise.resolve('{"org":"replayed"}'));
    exportOrganization.mockRejectedValueOnce(refusal);
    render(<OrgOperationsCard org={base()} />);
    fireEvent.click(screen.getByRole('button', { name: /export data/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledWith(expect.any(Blob), 'org-org-9-export.json'));
    expect(screen.queryByText(/step-up expired/i)).not.toBeInTheDocument();
  });

  it('saves the namespace YAML the global step-up dialog replays, without an error banner', async () => {
    const { StepUpRequiredError } = jest.requireActual<typeof import('../src/lib/api/errors')>('../src/lib/api/errors');
    const { triggerBlobDownload } = jest.requireMock<{ triggerBlobDownload: jest.Mock }>('@/lib/download');
    const refusal = new StepUpRequiredError('Step-up expired', 'STEP_UP_EXPIRED');
    refusal.attachResume(Promise.resolve('kind: Namespace'));
    getOrgNamespaceYaml.mockRejectedValueOnce(refusal);
    render(<OrgOperationsCard org={base()} />);
    fireEvent.click(screen.getByRole('button', { name: /namespace yaml/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledWith(expect.any(Blob), 'pb-org-org-9.yaml'));
    expect(screen.queryByText(/step-up expired/i)).not.toBeInTheDocument();
  });

  it('refuses up front on a root with live teams, and says what to do', () => {
    render(<OrgOperationsCard org={base({ teams: [{ orgId: 't1', orgName: 'Data' }, { orgId: 't2', orgName: 'Payments' }] })} />);
    expect(screen.getByRole('button', { name: /delete organization/i })).toBeDisabled();
    expect(screen.getByText(/has 2 teams and can.t be deleted/i)).toBeInTheDocument();
  });
});
