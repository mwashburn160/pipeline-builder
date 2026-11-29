// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The service-accounts panel (Dashboard → Security → Service accounts).
 *
 * What the page has to get right is what people get wrong about machine
 * identities, so that is what is pinned here:
 *   - an account's key is shown exactly ONCE, at creation;
 *   - creating an account, issuing a key and changing roles all go through
 *     step-up — nothing is sent until the person re-confirms;
 *   - the billing rule is STATED (no seat, own token budget), not implied;
 *   - an optional IP allowlist reaches the API as a list, not a raw string;
 *   - ONE dialog per decision: the step-up dialog is also the confirmation, and
 *     role edits are a BATCH saved once rather than a step-up per checkbox;
 *   - every field the API takes is settable: the token budget at create and,
 *     with the description, through Edit (only changed fields are sent);
 *   - Details reads the one account fresh (GET …/service-accounts/:accountId).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ServiceAccountsSection } from '../src/components/settings/ServiceAccountsSection';

const listServiceAccounts = jest.fn<AnyFn>();
const getOrganizationRoles = jest.fn<AnyFn>();
const createServiceAccount = jest.fn<AnyFn>();
const updateServiceAccount = jest.fn<AnyFn>();
const deleteServiceAccount = jest.fn<AnyFn>();
const createServiceAccountKey = jest.fn<AnyFn>();
const revokeServiceAccountKey = jest.fn<AnyFn>();
const getServiceAccount = jest.fn<AnyFn>();
const toastError = jest.fn<AnyFn>();

jest.mock('@/lib/api', () => ({
  __esModule: true,
  ApiError: class ApiError extends Error { statusCode = 0; },
  default: {
    listServiceAccounts: (...a: unknown[]) => listServiceAccounts(...a),
    getOrganizationRoles: (...a: unknown[]) => getOrganizationRoles(...a),
    createServiceAccount: (...a: unknown[]) => createServiceAccount(...a),
    updateServiceAccount: (...a: unknown[]) => updateServiceAccount(...a),
    deleteServiceAccount: (...a: unknown[]) => deleteServiceAccount(...a),
    createServiceAccountKey: (...a: unknown[]) => createServiceAccountKey(...a),
    revokeServiceAccountKey: (...a: unknown[]) => revokeServiceAccountKey(...a),
    getServiceAccount: (...a: unknown[]) => getServiceAccount(...a),
  },
}));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: toastError, warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() })));
let lastStepUpTitle = '';
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ title, details, onConfirmed }: { title?: string; details?: React.ReactNode; onConfirmed: (t: string) => void }) => {
    lastStepUpTitle = title ?? '';
    return (
      <div>
        <div data-testid="stepup-details">{details}</div>
        <button data-testid="stepup-modal" onClick={() => onConfirmed('step-up-token')}>confirm</button>
      </div>
    );
  },
}));

const DAY = 86_400_000;

function saKey(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sk1',
    name: 'prod-key',
    prefix: 'pb_sa',
    display: 'pb_sa_…c3d4',
    kind: 'service_account',
    serviceAccountId: 'sa-1',
    serviceAccountName: 'ci-deploy',
    scope: null,
    organizationId: 'org-1',
    ipAllowlist: null,
    createdAt: new Date(Date.now() - DAY).toISOString(),
    expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
    lastUsedAt: null,
    createdFrom: null,
    lastClientVersion: null,
    createdIp: null,
    revoked: false,
    status: 'active',
    neverUsed: true,
    expiringSoon: false,
    ...overrides,
  };
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sa-1',
    organizationId: 'org-1',
    name: 'ci-deploy',
    description: 'Deploys from CI',
    roles: [{ id: 'role-1', name: 'Admin', permissions: ['pipelines:write'] }],
    permissions: ['pipelines:write'],
    tokenBudget: 1000,
    usage: { exchanges: 12, resetAt: new Date(Date.now() + 3 * DAY).toISOString() },
    disabled: false,
    createdBy: 'u1',
    createdByEmail: 'creator@example.com',
    createdAt: new Date(Date.now() - 5 * DAY).toISOString(),
    lastUsedAt: null,
    keys: [saKey()],
    seatsConsumed: 0,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  lastStepUpTitle = '';
  listServiceAccounts.mockResolvedValue({
    success: true,
    data: {
      serviceAccounts: [account()],
      billing: { accounts: 1, maxAccounts: 50, seatsConsumed: 0, budgetPeriodDays: 3 },
    },
  });
  getOrganizationRoles.mockResolvedValue({
    success: true,
    data: { roles: [{ id: 'role-1', name: 'Admin', permissions: ['pipelines:write'] }] },
  });
});

describe('ServiceAccountsSection', () => {
  it('states the billing rule: no seat, own token budget', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    expect(await screen.findByText(/1 of 50 service accounts/i)).toBeInTheDocument();
    expect(screen.getAllByText(/no seat/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/refreshed every 3 days/i)).toBeInTheDocument();
    // The account's own consumption, not the org's API quota.
    expect(screen.getByText(/12 \/ 1000 token exchanges this period/i)).toBeInTheDocument();
  });

  it('creates an account through step-up, with the roles that were ticked', async () => {
    createServiceAccount.mockResolvedValue({ success: true, data: { serviceAccount: account({ id: 'sa-2' }) } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    await waitFor(() => expect(listServiceAccounts).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'reporting-bot' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Pushes DORA events' } });
    fireEvent.click(at(screen.getAllByRole('checkbox', { name: 'Admin' }), 0));
    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    // A machine credential is a durable grant — nothing is sent before step-up.
    expect(createServiceAccount).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('stepup-modal'));

    await waitFor(() => expect(createServiceAccount).toHaveBeenCalledWith(
      'org-1',
      // Empty budget = unlimited, stated explicitly rather than left to a default.
      { name: 'reporting-bot', description: 'Pushes DORA events', roleIds: ['role-1'], tokenBudget: -1 },
      'step-up-token',
    ));
  });

  it('sets a token budget at create', async () => {
    createServiceAccount.mockResolvedValue({ success: true, data: { serviceAccount: account({ id: 'sa-2' }) } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    await waitFor(() => expect(listServiceAccounts).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'reporting-bot' } });
    fireEvent.change(screen.getByLabelText('Token budget'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(await screen.findByTestId('stepup-details')).toHaveTextContent(/at most 500 tokens per period/i);
    fireEvent.click(screen.getByTestId('stepup-modal'));

    await waitFor(() => expect(createServiceAccount).toHaveBeenCalledWith(
      'org-1', expect.objectContaining({ tokenBudget: 500 }), 'step-up-token',
    ));
  });

  it('refuses a token budget the API would reject, before step-up', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    await waitFor(() => expect(listServiceAccounts).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'reporting-bot' } });
    fireEvent.change(screen.getByLabelText('Token budget'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/token budget/i));
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
  });

  it('edits the description and budget, sending only what changed', async () => {
    updateServiceAccount.mockResolvedValue({ success: true, data: { serviceAccount: account() } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    expect(screen.getByLabelText('Token budget for ci-deploy')).toHaveValue('1000');
    fireEvent.change(screen.getByLabelText('Token budget for ci-deploy'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(lastStepUpTitle).toMatch(/update this service account/i);
    expect(screen.getByTestId('stepup-details')).toHaveTextContent(/unlimited/i);
    fireEvent.click(screen.getByTestId('stepup-modal'));

    await waitFor(() => expect(updateServiceAccount).toHaveBeenCalledWith(
      'org-1', 'sa-1', { tokenBudget: -1 }, 'step-up-token',
    ));
  });

  it('clears a description with null', async () => {
    updateServiceAccount.mockResolvedValue({ success: true, data: { serviceAccount: account() } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    fireEvent.change(screen.getByLabelText('Description for ci-deploy'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    fireEvent.click(screen.getByTestId('stepup-modal'));

    await waitFor(() => expect(updateServiceAccount).toHaveBeenCalledWith(
      'org-1', 'sa-1', { description: null }, 'step-up-token',
    ));
  });

  it('an unchanged edit closes without a step-up or a write', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    expect(updateServiceAccount).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Token budget for ci-deploy')).not.toBeInTheDocument();
  });

  it('opens a detail drawer read fresh from the single-account endpoint', async () => {
    getServiceAccount.mockResolvedValue({
      success: true,
      data: { serviceAccount: account({ permissions: ['pipelines:write', 'plugins:read'], description: 'Fresh description' }) },
    });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /details/i }));

    await waitFor(() => expect(getServiceAccount).toHaveBeenCalledWith('org-1', 'sa-1', expect.anything()));
    const drawer = await screen.findByRole('dialog', { name: /service account details/i });
    expect(await within(drawer).findByText('Fresh description')).toBeInTheDocument();
    expect(within(drawer).getByText(/Effective permissions \(2\)/)).toBeInTheDocument();
    expect(within(drawer).getByText(/Keys \(1\)/)).toBeInTheDocument();
  });

  it('rejects a name that is not a machine identifier, without calling the API', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    await waitFor(() => expect(listServiceAccounts).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Not A Name!' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    expect(toastError).toHaveBeenCalled();
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    expect(createServiceAccount).not.toHaveBeenCalled();
  });

  it('issues a key with an IP allowlist and reveals the secret exactly once', async () => {
    createServiceAccountKey.mockResolvedValue({
      success: true,
      data: { key: 'pb_sa_SECRETVALUE', accessKey: saKey({ id: 'sk2' }) },
    });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /new key/i }));
    fireEvent.change(screen.getByLabelText('Expires (days)'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('IP allowlist'), { target: { value: '203.0.113.7, 10.0.0.0/8' } });
    fireEvent.click(screen.getByRole('button', { name: /issue key/i }));
    fireEvent.click(await screen.findByTestId('stepup-modal'));

    await waitFor(() => expect(createServiceAccountKey).toHaveBeenCalledWith(
      'org-1',
      'sa-1',
      { name: 'ci-deploy-key', expiresIn: 7 * 86400, ipAllowlist: ['203.0.113.7', '10.0.0.0/8'] },
      'step-up-token',
    ));
    // Shown once, right here — it is unrecoverable afterwards.
    expect(await screen.findByText(/never shown again/i)).toBeInTheDocument();
  });

  it('refuses an out-of-range key expiry before step-up', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /new key/i }));
    fireEvent.change(screen.getByLabelText('Expires (days)'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /issue key/i }));

    expect(toastError).toHaveBeenCalledWith('Expiry must be 1-365 days');
    expect(createServiceAccountKey).not.toHaveBeenCalled();
  });

  it('batches role edits: ticking a box sends nothing until Save', async () => {
    updateServiceAccount.mockResolvedValue({ success: true, data: { serviceAccount: account({ roles: [] }) } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    // The per-account checkbox (labelled with the account) — unticking Admin
    // edits a DRAFT. A step-up per click meant three re-verifications to grant
    // three roles, and a half-applied set if you abandoned one.
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Admin for ci-deploy' }));
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
    expect(updateServiceAccount).not.toHaveBeenCalled();

    // Save opens the one dialog, and sends the whole set (roles are replaced).
    fireEvent.click(screen.getByRole('button', { name: /save roles/i }));
    expect(lastStepUpTitle).toMatch(/roles/i);
    fireEvent.click(await screen.findByTestId('stepup-modal'));

    await waitFor(() => expect(updateServiceAccount).toHaveBeenCalledWith(
      'org-1', 'sa-1', { roleIds: [] }, 'step-up-token',
    ));
    expect(updateServiceAccount).toHaveBeenCalledTimes(1);
  });

  it('discards an unsaved role edit without sending anything', async () => {
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Admin for ci-deploy' }));
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));

    expect(screen.queryByRole('button', { name: /save roles/i })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Admin for ci-deploy' })).toBeChecked();
    expect(updateServiceAccount).not.toHaveBeenCalled();
  });

  it('deletes from ONE dialog that says what goes with it', async () => {
    deleteServiceAccount.mockResolvedValue({ success: true });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /delete/i }));
    expect(deleteServiceAccount).not.toHaveBeenCalled();
    expect(lastStepUpTitle).toMatch(/delete this service account\?/i);
    expect(await screen.findByTestId('stepup-details')).toHaveTextContent(/all 1 of its keys/i);

    fireEvent.click(await screen.findByTestId('stepup-modal'));
    await waitFor(() => expect(deleteServiceAccount).toHaveBeenCalledWith('org-1', 'sa-1', 'step-up-token'));
  });

  it('shows a machine key with the same hygiene flags as a personal one', async () => {
    // The hand-rolled key rows here used to omit never-used / expiring-soon —
    // on exactly the credentials most likely to be stale.
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    expect(await screen.findByText('pb_sa_…c3d4')).toBeInTheDocument();
    // The badge, not the account's "never used" summary line.
    expect(screen.getByTitle(/this key has never been used/i)).toBeInTheDocument();
  });

  it('offers an empty state, not a bare sentence, when there are no accounts', async () => {
    listServiceAccounts.mockResolvedValue({ success: true, data: { serviceAccounts: [], billing: null } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);
    expect(await screen.findByText('No service accounts yet')).toBeInTheDocument();
  });

  it('revokes one key after confirmation, without step-up', async () => {
    revokeServiceAccountKey.mockResolvedValue({ success: true, data: { revoked: true } });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /^revoke$/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /revoke key/i }));

    // Revocation only ever REMOVES access, so it is not gated behind a second
    // factor — a compromised key must be killable immediately.
    await waitFor(() => expect(revokeServiceAccountKey).toHaveBeenCalledWith('org-1', 'sa-1', 'sk1'));
    expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument();
  });

  it('surfaces a load failure instead of an empty state', async () => {
    listServiceAccounts.mockResolvedValue({ success: false });
    render(<ServiceAccountsSection orgId="org-1" readOnly={false} />);

    expect(await screen.findByText(/failed to load service accounts/i)).toBeInTheDocument();
    expect(screen.queryByText('No service accounts yet')).not.toBeInTheDocument();
  });
});
