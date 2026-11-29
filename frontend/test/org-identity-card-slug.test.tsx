// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The sysadmin drill-down's Identity card: the org slug is fixed once the org
 * exists (the platform refuses a change with 400 ORG_SLUG_IMMUTABLE — it names
 * the org's pipelines, its stacks and its runners' pipeline-name prefixes), so
 * the edit dialog shows it read-only and a save never sends it.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
// Step-up confirms straight away: these tests are about what is sent.
jest.mock('@/components/admin/StepUpModal', () => ({
  StepUpModal: ({ onConfirmed }: { onConfirmed: (t: string) => void }) => <button type="button" onClick={() => onConfirmed('tok')}>confirm-step-up</button>,
}));
const updateOrganization = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { updateOrganization: (...a: unknown[]) => updateOrganization(...a) },
}));

import { OrgIdentityCard } from '@/components/admin/org-detail/OrgIdentityCard';

const ORG = { id: 'org-1', name: 'Acme', slug: 'acme', description: '', tier: 'pro', memberCount: 3, createdAt: '2026-01-01T00:00:00Z' } as never;

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ can: () => true });
  updateOrganization.mockResolvedValue({ success: true, data: {} });
});

describe('OrgIdentityCard: the slug is read-only', () => {
  it('shows the slug read-only in the edit dialog, saying why, and never sends it', async () => {
    render(<OrgIdentityCard org={ORG} onChanged={jest.fn<AnyFn>()} onShowMembers={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    const slug = within(dialog).getByLabelText('Slug');
    expect(slug).toHaveValue('acme');
    expect(slug).toHaveAttribute('readonly');
    const hint = within(dialog).getByText(/can't be changed after the organization is created/);
    // The slug rule and how a team's pipelines are named.
    expect(hint).toHaveTextContent(/lowercase letters and digits, no hyphens/);
    expect(hint).toHaveTextContent(/a team's pipelines are named <root slug>-<team slug>/);
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Acme Corp' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'confirm-step-up' }));
    await waitFor(() => expect(updateOrganization).toHaveBeenCalledWith('org-1', { name: 'Acme Corp' }, 'tok'));
  });
});
