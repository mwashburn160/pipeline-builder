// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Install surfaces: the shared install controls (every state and the calls
 * they make), the consumption-policy tab (read-only vs editable, inheritance,
 * step-up save of only the changed fields), the approvals tab and the catalog.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { POLICY, catalogEntry, installView, officialEntry } from './helpers/pluginInstallFixtures';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));

let stepUpToken = 'tok';
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed }: { onConfirmed: (t: string) => void }) => (
    <button type="button" data-testid="stepup-confirm" onClick={() => onConfirmed(stepUpToken)}>confirm step-up</button>
  ),
}));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: {}, replace: jest.fn(), push: jest.fn() })));

const api = {
  createPluginInstall: jest.fn<AnyFn>(),
  updatePluginInstall: jest.fn<AnyFn>(),
  deletePluginInstall: jest.fn<AnyFn>(),
  approvePluginInstall: jest.fn<AnyFn>(),
  denyPluginInstall: jest.fn<AnyFn>(),
  listPluginInstalls: jest.fn<AnyFn>(),
  getInstallPolicy: jest.fn<AnyFn>(),
  updateInstallPolicy: jest.fn<AnyFn>(),
  getListingInstallState: jest.fn<AnyFn>(),
  getPluginCatalog: jest.fn<AnyFn>(),
  requestInstallChange: jest.fn<AnyFn>(),
  listInstallChangeRequests: jest.fn<AnyFn>(),
  approveInstallChange: jest.fn<AnyFn>(),
  rejectInstallChange: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, k: string) => (api as Record<string, unknown>)[k] }) }));

import { InstallControls } from '../src/components/plugin-installs/InstallControls';
import { ApiError, StepUpRequiredError } from '../src/lib/api/errors';
import { PolicyTab } from '../src/components/plugin-installs/PolicyTab';
import { ApprovalsTab } from '../src/components/plugin-installs/ApprovalsTab';
import { CatalogTab } from '../src/components/plugin-installs/CatalogTab';
import { InstallsTab } from '../src/components/plugin-installs/InstallsTab';

const ok = (data: unknown) => Promise.resolve({ success: true, statusCode: 200, data });

beforeEach(() => {
  jest.clearAllMocks();
  stepUpToken = 'tok';
  api.listInstallChangeRequests.mockReturnValue(ok({ changeRequests: [] }));
  api.getListingInstallState.mockReturnValue(ok({ versions: [
    { version: '1.2.0', breaking: false, yanked: false, paused: false, deprecated: false, publishedAt: '', changelog: null, vulnCritical: 0, vulnHigh: 0 },
    { version: '1.1.0', breaking: false, yanked: true, paused: false, deprecated: false, publishedAt: '', changelog: null, vulnCritical: 0, vulnHigh: 0 },
  ] }));
});

describe('InstallControls', () => {
  it('installs, and reports a pending request when approval is required', async () => {
    const onChanged = jest.fn<AnyFn>();
    api.createPluginInstall.mockReturnValue(ok({ install: installView({ status: 'pending_approval' }) }));
    render(<InstallControls entry={catalogEntry({ needsApproval: true })} canInstall onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request install' }));
    expect(await screen.findByRole('status')).toHaveTextContent('An approver in your organization has been notified');
    expect(api.createPluginInstall).toHaveBeenCalledWith({ publisher: 'acme', name: 'terraform-plan' });
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows the server message when an install is refused', async () => {
    api.createPluginInstall.mockRejectedValue(new Error("Your organization's plugin policy doesn't allow community plugins"));
    render(<InstallControls entry={catalogEntry()} canInstall onChanged={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("doesn't allow community plugins");
  });

  it('without plugins:install, explains instead of offering the button', () => {
    render(<InstallControls entry={catalogEntry()} canInstall={false} onChanged={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    expect(screen.getByText(/Install plugins permission/)).toBeInTheDocument();
  });

  it('implicit Official: labelled, and pinning creates an explicit install', async () => {
    api.createPluginInstall.mockReturnValue(ok({ install: installView() }));
    render(<InstallControls entry={officialEntry()} canInstall onChanged={() => undefined} />);
    expect(screen.getByText(/Installed automatically \(Official\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pin or change policy' }));
    const dialog = await screen.findByRole('dialog');
    // Yanked versions are not offered.
    await waitFor(() => expect(within(dialog).getByRole('option', { name: '1.2.0' })).toBeInTheDocument());
    expect(within(dialog).queryByRole('option', { name: /1\.1\.0/ })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Version policy'), { target: { value: 'pinned' } });
    fireEvent.change(within(dialog).getByLabelText('Baseline version'), { target: { value: '1.2.0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create install' }));
    await waitFor(() => expect(api.createPluginInstall).toHaveBeenCalledWith({
      publisher: 'pipeline-builder', name: 'trivy', versionPolicy: 'pinned', version: '1.2.0',
    }));
  });

  it('installed: upgrade (with changelog + vuln delta), change policy and uninstall', async () => {
    const install = installView({ upgrade: { version: '2.0.0', breaking: true, changelog: 'Drops v1 flags', vulnDelta: { newCritical: 1, newHigh: 2 } } });
    api.updatePluginInstall.mockReturnValue(ok({ install }));
    api.deletePluginInstall.mockReturnValue(ok({ removed: true, implicitFallback: false }));
    render(<InstallControls entry={catalogEntry({ install })} canInstall onChanged={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: /Upgrade to 2.0.0/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('marked this version as breaking');
    expect(dialog).toHaveTextContent('1 critical and 2 high');
    expect(dialog).toHaveTextContent('Drops v1 flags');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Upgrade' }));
    await waitFor(() => expect(api.updatePluginInstall).toHaveBeenCalledWith('i1', { version: '2.0.0' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Uninstall' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Uninstall' }));
    await waitFor(() => expect(api.deletePluginInstall).toHaveBeenCalledWith('i1'));
    expect(await screen.findByRole('status')).toHaveTextContent('Uninstalled.');
  });

  it('a caller who needs an approver is told who can do a major upgrade, not offered a button the server refuses', async () => {
    const install = installView({ upgrade: { version: '2.0.0', breaking: false, changelog: null, vulnDelta: { newCritical: 0, newHigh: 0 } } });
    render(<InstallControls entry={catalogEntry({ install, needsApproval: true })} canInstall onChanged={() => undefined} />);
    expect(screen.queryByRole('button', { name: /Upgrade to 2.0.0/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('upgrade-needs-approver')).toHaveTextContent(/Manage plugin installs/);
  });

  it('labels policy "latest" as a request for a caller who needs an approver', async () => {
    render(<InstallControls entry={catalogEntry({ install: installView(), needsApproval: true })} canInstall onChanged={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change policy' }));
    const dialog = await screen.findByRole('dialog');
    const latest = within(dialog).getByRole('option', { name: /sends a request to an approver/ }) as HTMLOptionElement;
    expect(latest.value).toBe('latest');
    expect(latest.disabled).toBe(false);
  });

  it('still offers a same-major, non-breaking upgrade to that caller', () => {
    const install = installView({ upgrade: { version: '1.9.0', breaking: false, changelog: null, vulnDelta: { newCritical: 0, newHigh: 0 } } });
    render(<InstallControls entry={catalogEntry({ install, needsApproval: true })} canInstall onChanged={() => undefined} />);
    expect(screen.getByRole('button', { name: /Upgrade to 1.9.0/ })).toBeInTheDocument();
  });

  describe('upgrade goes through the shared mutation', () => {
    const minor = { version: '1.9.0', breaking: false, changelog: null, vulnDelta: { newCritical: 0, newHigh: 0 } };
    const openUpgrade = async (onChanged: () => void = () => undefined) => {
      render(<InstallControls entry={catalogEntry({ install: installView({ upgrade: minor }) })} canInstall onChanged={onChanged} />);
      fireEvent.click(screen.getByRole('button', { name: /Upgrade to 1.9.0/ }));
      return within(await screen.findByRole('dialog')).getByRole('button', { name: 'Upgrade' });
    };

    it('a double click on Upgrade sends ONE request', async () => {
      let land!: (v: unknown) => void;
      api.updatePluginInstall.mockReturnValue(new Promise((r) => { land = r; }));
      const onChanged = jest.fn<AnyFn>();
      const confirm = await openUpgrade(onChanged);
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      land({ success: true, statusCode: 200, data: {} });
      expect(await screen.findByRole('status')).toHaveTextContent('Upgraded to 1.9.0.');
      expect(api.updatePluginInstall).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('a step-up refusal is handed to the global step-up flow, not shown as an error', async () => {
      let confirmStepUp!: (v: unknown) => void;
      const refusal = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
      refusal.attachResume(new Promise((r) => { confirmStepUp = r; }));
      api.updatePluginInstall.mockReturnValue(Promise.reject(refusal));
      const onChanged = jest.fn<AnyFn>();
      fireEvent.click(await openUpgrade(onChanged));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
      // The person confirms in the global dialog and the replay lands: the owner re-reads.
      confirmStepUp({ success: true });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    });

    it('a requestable refusal opens the change request (no error, no re-read)', async () => {
      api.updatePluginInstall.mockReturnValue(Promise.reject(new ApiError('needs approver', 403, 'INSUFFICIENT_PERMISSIONS', { requestable: true })));
      const onChanged = jest.fn<AnyFn>();
      fireEvent.click(await openUpgrade(onChanged));
      const req = await screen.findByRole('dialog', { name: /request a change/i });
      expect(req).toHaveTextContent('Upgrade to 1.9.0');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it('any other refusal shows as the error', async () => {
      api.updatePluginInstall.mockReturnValue(Promise.reject(new ApiError('Version 1.9.0 was yanked', 409, 'CONFLICT')));
      fireEvent.click(await openUpgrade());
      expect(await screen.findByRole('alert')).toHaveTextContent('Version 1.9.0 was yanked');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('pending: withdraw; inherited installs are read-only', async () => {
    api.deletePluginInstall.mockReturnValue(ok({ removed: true, implicitFallback: false }));
    const { unmount } = render(<InstallControls entry={catalogEntry({ install: installView({ status: 'pending_approval' }) })} canInstall onChanged={() => undefined} />);
    expect(screen.getByText('Pending approval')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw request' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(api.deletePluginInstall).toHaveBeenCalledWith('i1'));
    unmount();

    render(<InstallControls entry={catalogEntry({ install: installView({ inherited: true }) })} canInstall onChanged={() => undefined} />);
    expect(screen.getByText(/from your root organization/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Uninstall' })).toBeNull();
  });

  it('blocked, paused and denied show their reason', () => {
    const { rerender } = render(<InstallControls entry={catalogEntry({ installable: false, blocked: { reason: 'advisory', message: 'Blocked by advisory PBSA-1' } })} canInstall onChanged={() => undefined} />);
    expect(screen.getByText('Blocked by advisory PBSA-1')).toBeInTheDocument();
    rerender(<InstallControls entry={catalogEntry({ installable: false, listing: { ...catalogEntry().listing, paused: true } })} canInstall onChanged={() => undefined} />);
    expect(screen.getByText(/Paused by the publisher/)).toBeInTheDocument();
    rerender(<InstallControls entry={catalogEntry({ install: installView({ status: 'denied' }) })} canInstall onChanged={() => undefined} />);
    expect(screen.getByText('Install request denied')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove request' })).toBeInTheDocument();
  });
});

function policyResponse(over: Record<string, unknown> = {}) {
  return { policy: POLICY, effective: POLICY, inheritsFromRoot: false, updatedBy: null, updatedAt: null, canEdit: true, ...over };
}

describe('PolicyTab', () => {
  it('says the policy could not be loaded when the read answers without one (instead of loading forever)', async () => {
    api.getInstallPolicy.mockReturnValue(Promise.resolve({ success: true, statusCode: 200 }));
    render(<PolicyTab canManage />);
    expect(await screen.findByText(/Could not load the plugin policy/)).toBeInTheDocument();
    expect(screen.queryByText(/Loading the policy/)).not.toBeInTheDocument();
  });

  it('is read-only without plugin_installs:manage', async () => {
    api.getInstallPolicy.mockReturnValue(ok(policyResponse({ canEdit: false })));
    render(<PolicyTab canManage={false} />);
    expect(await screen.findByText(/Only members with the Manage plugin installs permission/)).toBeInTheDocument();
    expect(screen.getByLabelText('Allowed publisher tiers: Official')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save policy' })).toBeNull();
  });

  it('shows inheritance and the effective policy for a team', async () => {
    api.getInstallPolicy.mockReturnValue(ok(policyResponse({ inheritsFromRoot: true, effective: { ...POLICY, allowedTiers: ['official'] } })));
    render(<PolicyTab canManage />);
    expect(await screen.findByText('Inherited from your root organization')).toBeInTheDocument();
    expect(screen.getByTestId('effective-policy')).toHaveTextContent('Allowed tiers' + 'Official');
  });

  it('saves only the changed fields, through step-up', async () => {
    api.getInstallPolicy.mockReturnValue(ok(policyResponse()));
    api.updateInstallPolicy.mockReturnValue(ok(policyResponse({ policy: { ...POLICY, blockOnAdvisory: 'high' } })));
    render(<PolicyTab canManage />);
    const save = await screen.findByRole('button', { name: 'Save policy' });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Block on security advisory'), { target: { value: 'high' } });
    fireEvent.change(screen.getByLabelText('Block a listing'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(screen.getByText(/Enter a listing as publisher\/name/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Block a listing'), { target: { value: 'acme/tf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(screen.getByRole('list', { name: 'Blocked listings' })).toHaveTextContent('acme/tf');

    fireEvent.click(save);
    fireEvent.click(screen.getByTestId('stepup-confirm'));
    await waitFor(() => expect(api.updateInstallPolicy).toHaveBeenCalledWith(
      { blockOnAdvisory: 'high', blockedListings: [{ publisher: 'acme', name: 'tf' }] }, 'tok',
    ));
    expect(toast.success).toHaveBeenCalled();
  });

  it('edits the fixable-High warning threshold (never a gate)', async () => {
    api.getInstallPolicy.mockReturnValue(ok(policyResponse()));
    api.updateInstallPolicy.mockReturnValue(ok(policyResponse({ policy: { ...POLICY, warnFixableHigh: 3 } })));
    render(<PolicyTab canManage />);
    const save = await screen.findByRole('button', { name: 'Save policy' });
    expect(screen.queryByText(/Block versions flagged/)).not.toBeInTheDocument();
    const max = screen.getByLabelText('Warn above this many fixable High findings');
    expect(max).toHaveValue(0);
    fireEvent.change(max, { target: { value: '-1' } });
    expect(screen.getByText(/Enter a whole number of 0 or more/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(max, { target: { value: '3' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    fireEvent.click(screen.getByTestId('stepup-confirm'));
    await waitFor(() => expect(api.updateInstallPolicy).toHaveBeenCalledWith({ warnFixableHigh: 3 }, 'tok'));
  });

  it('clears the fixable-High threshold back to never warn (null)', async () => {
    api.getInstallPolicy.mockReturnValue(ok(policyResponse({ policy: { ...POLICY, warnFixableHigh: 2 } })));
    api.updateInstallPolicy.mockReturnValue(ok(policyResponse()));
    render(<PolicyTab canManage />);
    const max = await screen.findByLabelText('Warn above this many fixable High findings');
    expect(max).toHaveValue(2);
    fireEvent.change(max, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    fireEvent.click(screen.getByTestId('stepup-confirm'));
    await waitFor(() => expect(api.updateInstallPolicy).toHaveBeenCalledWith({ warnFixableHigh: null }, 'tok'));
  });

  it('warns before turning off implicit Official installs', async () => {
    api.getInstallPolicy.mockReturnValue(ok(policyResponse()));
    render(<PolicyTab canManage />);
    fireEvent.change(await screen.findByLabelText('Official plugins'), { target: { value: 'explicit' } });
    expect(screen.getByText(/installed deliberately: pipelines/)).toBeInTheDocument();
  });
});

describe('ApprovalsTab', () => {
  it('approves and denies pending requests (with a reason)', async () => {
    api.listPluginInstalls.mockReturnValue(ok({ installs: [installView({ status: 'pending_approval' }), installView({ id: 'i2', name: 'other', status: 'pending_approval' })], policy: POLICY }));
    api.approvePluginInstall.mockReturnValue(ok({ install: installView() }));
    api.denyPluginInstall.mockReturnValue(ok({ install: installView({ status: 'denied' }) }));
    render(<ApprovalsTab />);
    const rows = await screen.findAllByTestId('approval-row');
    expect(api.listPluginInstalls).toHaveBeenCalledWith({ status: 'pending_approval' }, expect.anything());
    fireEvent.click(within(at(rows, 0)).getByRole('button', { name: /^Approve/ }));
    await waitFor(() => expect(api.approvePluginInstall).toHaveBeenCalledWith('i1'));

    fireEvent.click(within(at(rows, 1)).getByRole('button', { name: /^Deny/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'unvetted' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(api.denyPluginInstall).toHaveBeenCalledWith('i2', 'unvetted'));
  });

  it('keeps a request locked while ITS approval runs, even after another one finishes', async () => {
    api.listPluginInstalls.mockReturnValue(ok({ installs: [installView({ status: 'pending_approval' }), installView({ id: 'i2', name: 'other', status: 'pending_approval' })], policy: POLICY }));
    const release: Record<string, (v: unknown) => void> = {};
    api.approvePluginInstall.mockImplementation((id: unknown) => new Promise((r) => { release[id as string] = r; }));
    render(<ApprovalsTab />);
    const rows = await screen.findAllByTestId('approval-row');
    fireEvent.click(within(at(rows, 0)).getByRole('button', { name: /^Approve/ }));
    fireEvent.click(within(at(rows, 1)).getByRole('button', { name: /^Approve/ }));
    await waitFor(() => expect(api.approvePluginInstall).toHaveBeenCalledTimes(2));

    release.i1?.({ success: true, data: { install: installView() } });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    // i2's approval is still out: its buttons stay locked, and a click starts nothing.
    const second = within(at(screen.getAllByTestId('approval-row'), 1));
    expect(second.getByRole('button', { name: /^Approve/ })).toBeDisabled();
    expect(second.getByRole('button', { name: /^Deny/ })).toBeDisabled();
    fireEvent.click(second.getByRole('button', { name: /^Approve/ }));
    expect(api.approvePluginInstall).toHaveBeenCalledTimes(2);
    release.i2?.({ success: true, data: { install: installView() } });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
  });

  it('names the request on each Approve / Deny button', async () => {
    api.listPluginInstalls.mockReturnValue(ok({ installs: [installView({ id: 'i2', name: 'other', status: 'pending_approval' })], policy: POLICY }));
    render(<ApprovalsTab />);
    expect(await screen.findByRole('button', { name: 'Approve installing acme/other' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny installing acme/other' })).toBeInTheDocument();
  });

  it('empty state', async () => {
    api.listPluginInstalls.mockReturnValue(ok({ installs: [], policy: POLICY }));
    render(<ApprovalsTab />);
    expect(await screen.findByText('No pending install requests')).toBeInTheDocument();
  });
});

describe('CatalogTab and InstallsTab', () => {
  it('says when the catalog has more than one page, and loads the next', async () => {
    api.getPluginCatalog
      .mockReturnValueOnce(ok({ listings: [catalogEntry()], total: 2, limit: 200, offset: 0, hasMore: true }))
      .mockReturnValueOnce(ok({ listings: [officialEntry('trivy')], total: 2, limit: 200, offset: 1, hasMore: false }));
    render(<CatalogTab canInstall usage={{}} />);
    expect(await screen.findByTestId('catalog-count')).toHaveTextContent('Showing 1 of 2');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(api.getPluginCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 1, limit: 200 })));
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(2));
    expect(screen.queryByTestId('catalog-count')).not.toBeInTheDocument();
  });

  it('drops a "Load more" page that lands after the filters changed', async () => {
    let releaseMore: (v: unknown) => void = () => undefined;
    api.getPluginCatalog
      .mockReturnValueOnce(ok({ listings: [officialEntry('first')], total: 2, hasMore: true }))
      .mockReturnValueOnce(new Promise((res) => { releaseMore = res; }))
      .mockReturnValue(ok({ listings: [officialEntry('filtered')], total: 1, hasMore: false }));
    render(<CatalogTab canInstall usage={{}} />);
    await screen.findByTestId('catalog-count');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(api.getPluginCatalog).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByLabelText('Catalog category'), { target: { value: 'security' } });
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')[0]).toHaveTextContent('Reference: filtered'));
    // The old continuation (offset 1 of the unfiltered list) now resolves.
    releaseMore({ success: true, statusCode: 200, data: { listings: [officialEntry('stale')], total: 2, hasMore: false } });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getAllByTestId('catalog-card')).toHaveLength(1);
    expect(screen.queryByText(/Reference: stale/)).not.toBeInTheDocument();
  });

  it('lists catalog entries with tier, reference and usage, and filters by category', async () => {
    api.getPluginCatalog.mockReturnValue(ok({ listings: [officialEntry('trivy'), catalogEntry()] }));
    render(<CatalogTab canInstall usage={{ trivy: 2, 'acme/terraform-plan': 1 }} initialQuery="t" />);
    const cards = await screen.findAllByTestId('catalog-card');
    expect(cards).toHaveLength(2);
    expect(at(cards, 0)).toHaveTextContent('Reference: trivy');
    expect(at(cards, 0)).toHaveTextContent('used by 2 pipelines');
    expect(at(cards, 1)).toHaveTextContent('Reference: acme/terraform-plan');
    expect(at(cards, 1).querySelector('[data-tier="verified"]')).not.toBeNull();
    expect(api.getPluginCatalog).toHaveBeenCalledWith({ q: 't', category: undefined, installed: undefined, limit: 200 }, expect.anything());

    fireEvent.change(screen.getByLabelText('Catalog category'), { target: { value: 'security' } });
    fireEvent.change(screen.getByLabelText('Install state'), { target: { value: 'installed' } });
    await waitFor(() => expect(api.getPluginCatalog).toHaveBeenLastCalledWith({ q: 't', category: 'security', installed: true, limit: 200 }, expect.anything()));
  });

  it('shows the review score, vote count and install count on a catalog card', async () => {
    api.getPluginCatalog.mockReturnValue(ok({ listings: [
      catalogEntry({ rating: { score: 4.3, count: 27 }, installCount: 1520 }),
      catalogEntry({ listing: { ...catalogEntry().listing, id: 'l2', name: 'unrated' } }),
    ] }));
    render(<CatalogTab canInstall usage={{}} />);
    const cards = await screen.findAllByTestId('catalog-card');
    const stats = within(at(cards, 0)).getByTestId('catalog-stats');
    expect(stats).toHaveTextContent('4.3 out of 5 (27 ratings)');
    expect(stats).toHaveTextContent('1.5k installs');
    // Unrated and never installed: no stats row at all.
    expect(within(at(cards, 1)).queryByTestId('catalog-stats')).toBeNull();
  });

  it('installs tab asks for implicit Official installs on demand', async () => {
    api.listPluginInstalls.mockReturnValue(ok({ installs: [installView({ upgrade: { version: '2.0.0', breaking: false, changelog: null, vulnDelta: { newCritical: 0, newHigh: 0 } } })], policy: POLICY }));
    render(<InstallsTab canInstall usage={{}} />);
    const row = await screen.findByTestId('install-row');
    expect(row).toHaveTextContent('acme/terraform-plan');
    expect(row).toHaveTextContent('Upgrade available: v2.0.0');
    expect(api.listPluginInstalls).toHaveBeenLastCalledWith({ status: 'all', implicit: false }, expect.anything());
    fireEvent.click(screen.getByLabelText('Show automatic Official installs'));
    await waitFor(() => expect(api.listPluginInstalls).toHaveBeenLastCalledWith({ status: 'all', implicit: true }, expect.anything()));
  });
});

describe('install change requests', () => {
  const major = { version: '2.0.0', breaking: false, changelog: null, vulnDelta: { newCritical: 0, newHigh: 0 } };

  it('a caller who needs an approver requests the major upgrade, with a note', async () => {
    api.requestInstallChange.mockReturnValue(ok({ changeRequest: {} }));
    const onChanged = jest.fn<AnyFn>();
    render(<InstallControls entry={catalogEntry({ install: installView({ upgrade: major }), needsApproval: true })} canInstall onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request upgrade to 2.0.0' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/note for the approver/i), { target: { value: 'Need the new flags' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(api.requestInstallChange).toHaveBeenCalledWith('i1', { version: '2.0.0', note: 'Need the new flags' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/change requested/i);
    expect(onChanged).toHaveBeenCalled();
  });

  it('says so when a change is already waiting (409)', async () => {
    api.requestInstallChange.mockReturnValue(Promise.reject(new ApiError('dup', 409, 'DUPLICATE_ENTRY')));
    render(<InstallControls entry={catalogEntry({ install: installView({ upgrade: major }), needsApproval: true })} canInstall onChanged={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request upgrade to 2.0.0' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText(/already waiting for approval/i)).toBeInTheDocument();
  });

  it('turns a policy change the server calls requestable into a request', async () => {
    api.updatePluginInstall.mockReturnValue(Promise.reject(new ApiError('needs approver', 403, 'INSUFFICIENT_PERMISSIONS', { requestable: true })));
    api.requestInstallChange.mockReturnValue(ok({ changeRequest: {} }));
    render(<InstallControls entry={catalogEntry({ install: installView(), needsApproval: true })} canInstall onChanged={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change policy' }));
    const policy = await screen.findByRole('dialog');
    fireEvent.change(within(policy).getByLabelText('Version policy'), { target: { value: 'latest' } });
    fireEvent.click(within(policy).getByRole('button', { name: 'Save' }));
    const req = await screen.findByRole('dialog', { name: /request a change/i });
    fireEvent.click(within(req).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(api.requestInstallChange).toHaveBeenCalledWith('i1', expect.objectContaining({ versionPolicy: 'latest' })));
  });

  it('shows a pending change on the install and offers no second request', () => {
    const install = installView({ upgrade: major, pendingChange: { version: '2.0.0', versionPolicy: 'minor', requestedBy: 'u2', requestedAt: '2026-09-20T00:00:00Z', note: null } });
    render(<InstallControls entry={catalogEntry({ install, needsApproval: true })} canInstall onChanged={() => undefined} />);
    expect(screen.getByTestId('pending-change')).toHaveTextContent(/v2\.0\.0.*waiting for an approver/);
    expect(screen.queryByRole('button', { name: /request upgrade/i })).not.toBeInTheDocument();
  });

  it('approvers see requested changes oldest first beside install requests, and approve or reject them', async () => {
    api.listPluginInstalls.mockReturnValue(ok({ installs: [], policy: POLICY }));
    api.listInstallChangeRequests.mockReturnValue(ok({ changeRequests: [
      { installId: 'i1', listing: 'acme/terraform-plan', from: { version: '1.2.0', versionPolicy: 'minor' }, to: { version: '2.0.0', versionPolicy: 'minor' }, requestedBy: 'u2', requestedAt: '2026-09-20T00:00:00Z', note: 'Need v2' },
    ] }));
    api.approveInstallChange.mockReturnValue(ok({ install: installView() }));
    api.rejectInstallChange.mockReturnValue(ok({ install: installView() }));
    render(<ApprovalsTab />);
    const row = await screen.findByTestId('change-request-row');
    expect(row).toHaveTextContent('v1.2.0');
    expect(row).toHaveTextContent('v2.0.0');
    expect(row).toHaveTextContent('Need v2');
    fireEvent.click(within(row).getByRole('button', { name: /approve the change/i }));
    await waitFor(() => expect(api.approveInstallChange).toHaveBeenCalledWith('i1'));

    fireEvent.click(within(await screen.findByTestId('change-request-row')).getByRole('button', { name: /reject the change/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Not yet' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.rejectInstallChange).toHaveBeenCalledWith('i1', 'Not yet'));
  });
});
