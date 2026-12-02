// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Organization → Pipeline runners.
 *
 *  - Own runners: health badge, version, regions, last delivery,
 *    the Function URL only when the API returns it; Test / Rename / Share /
 *    Revoke, each through ONE StepUpModal that forwards its token.
 *  - Turning sharing ON (widening) needs the dialog's checkbox; OFF does not.
 *  - Revoke: the step-up dialog is the confirmation (cancel = no call).
 *  - Inherited runners: read-only, "Managed by <fromOrgName>".
 *  - `available: false` / 409 RUNNERS_UNAVAILABLE render nothing.
 *  - Install instructions: the setup-account command (push only) and the
 *    one-runner-per-account rule; each runner card carries its OWN JWKS URL.
 *  - "Used by N pipelines" with the list, and unhealthy-runner banners.
 * (The Signing key card has its own suite: runner-signing-key-card.test.tsx.)
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { key } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ENABLE_DEPLOY_RECHECK_MS } from '../src/components/pipeline/EnableDeploysInAws';
import { PipelineRunnersSettings } from '../src/components/settings/PipelineRunnersSettings';
import { ApiError, MfaRequiredError, StepUpRequiredError } from '../src/lib/api/errors';
import { ONE_RUNNER_PER_ACCOUNT_COPY, PIPELINE_RUNNERS_ANCHOR, PIPELINE_RUNNERS_HREF, RUNNER_ERROR_COPY, setupAccountCommand } from '../src/lib/pipeline-runners';
import { RUNNER_LABEL_MESSAGE, cdkBootstrapCommand, registryPullCredentialCommand, type EnableDeployLinkDto } from '@pipeline-builder/api-core/pipeline-runners';
import type { PipelineRunner, PipelineRunnersDto } from '../src/lib/api/domains/pipelines';
import { pageToast } from './helpers/pageMocks';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

// The step-up dialog has its own suite; here it renders its copy and confirms
// with a fixed token.
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, onClose, details, title, confirmDisabledReason }: {
    onConfirmed: (t: string) => Promise<void> | void; onClose: () => void; details?: React.ReactNode; title?: string;
    confirmDisabledReason?: string | null;
  }) => (
    <div data-testid="stepup-modal">
      <h2>{title}</h2>
      {details}
      <button type="button" disabled={!!confirmDisabledReason} onClick={async () => { await onConfirmed('tok'); onClose(); }}>Confirm step-up</button>
      <button type="button" onClick={onClose}>Cancel step-up</button>
    </div>
  ),
}));

const api = {
  getPipelineRunners: jest.fn<AnyFn>(),
  updatePipelineRunner: jest.fn<AnyFn>(),
  testPipelineRunner: jest.fn<AnyFn>(),
  revokePipelineRunner: jest.fn<AnyFn>(),
  confirmPipelineRunnerAccount: jest.fn<AnyFn>(),
  setDefaultPipelineRunner: jest.fn<AnyFn>(),
  clearDefaultPipelineRunner: jest.fn<AnyFn>(),
  getRunnerPipelines: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

const jwksOf = (id: string) => `https://pb.example.com/api/pipelines/runner/runners/${id}/jwks.json`;
const FN_URL = 'https://abc123.lambda-url.us-east-1.on.aws/';
const runner = (over: Partial<PipelineRunner> = {}): PipelineRunner => ({
  id: 'r1', orgId: 'org-1', label: 'Production', functionUrl: FN_URL, shareWithTeams: false,
  version: '1.2.0', regions: ['us-east-1', 'eu-west-2'], health: 'healthy', status: 'active',
  lastDeliveryAt: '2026-11-17T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  jwksUrl: jwksOf(over.id ?? 'r1'), pipelineCount: 0,
  capabilities: [], shareDeploysWithTeams: false, pipelinePrefixes: [], enableDeploy: null,
  awsAccountId: null, awsHomeRegion: null, accountMismatchId: null, homeRegionMismatch: null, reporting: null, isDefault: false,
  ...over,
});
const dto = (over: Partial<PipelineRunnersDto> = {}): PipelineRunnersDto => ({
  available: true, unavailableReason: null, platformEgressIps: null, own: [runner()], inherited: [], signingKey: null, defaultRunnerId: null, defaultExplicit: false, ...over,
});
const ok = (data: unknown) => ({ success: true, data });
const ENABLE: EnableDeployLinkDto = {
  consoleUrl: 'https://eu-west-1.console.aws.amazon.com/cloudformation/home?region=eu-west-1#/stacks/update/template?stackId=pipeline-builder-runner-r1&param_EnableDeploy=true',
  stackName: 'pipeline-builder-runner-r1',
  region: 'eu-west-1',
  parameters: { EnableDeploy: 'true', RegistryPullHost: 'pb.example.com', RegistryCredentialSecretName: 'pipeline-builder/org-1/registry-push' },
  registrySecretName: 'pipeline-builder/org-1/registry-push',
  bootstrapRegions: ['eu-west-1', 'us-east-1'],
};

beforeEach(() => {
  jest.clearAllMocks();
  api.getPipelineRunners.mockResolvedValue(ok(dto()));
  api.updatePipelineRunner.mockResolvedValue(ok({ runner: runner() }));
  api.testPipelineRunner.mockResolvedValue(ok({ ok: true, outcome: 'pong' }));
  api.revokePipelineRunner.mockResolvedValue(ok({ runner: runner({ status: 'revoked' }) }));
});

const dialog = () => screen.getByTestId('stepup-modal');
const confirmStepUp = () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Confirm step-up' }));

describe('PipelineRunnersSettings — what it shows', () => {
  it('renders nothing when the deployment has runners off (available: false)', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ available: false, own: [] })));
    const { container } = render(<PipelineRunnersSettings orgId="org-1" />);
    await waitFor(() => expect(api.getPipelineRunners).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('renders nothing on 409 RUNNERS_UNAVAILABLE, but offers a retry on any other read failure', async () => {
    api.getPipelineRunners.mockRejectedValue(new ApiError('off', 409, 'RUNNERS_UNAVAILABLE'));
    const { container, unmount } = render(<PipelineRunnersSettings orgId="org-1" />);
    await waitFor(() => expect(api.getPipelineRunners).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    unmount();
    api.getPipelineRunners.mockRejectedValue(new ApiError('boom', 500, 'INTERNAL'));
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('is anchored for the pipeline page\'s links', async () => {
    const { container } = render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByText('Pipeline runners')).toBeInTheDocument();
    expect(PIPELINE_RUNNERS_HREF).toBe(`/dashboard/settings?tab=organization&section=pipelines#${PIPELINE_RUNNERS_ANCHOR}`);
    expect(container.querySelector(`#${PIPELINE_RUNNERS_ANCHOR}`)).not.toBeNull();
  });

  it('lists an own runner with version, regions, last delivery and its controls — no mode', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    const row = await screen.findByTestId('runner-r1');
    expect(within(row).getByText('Production')).toBeInTheDocument();
    expect(within(row).queryByText(/Push|Poll/)).not.toBeInTheDocument();
    const meta = within(row).getByTestId('runner-meta-r1');
    expect(meta).toHaveTextContent('Version 1.2.0');
    expect(meta).toHaveTextContent('Regions us-east-1, eu-west-2');
    expect(meta).toHaveTextContent('Last delivery');
    for (const name of ['Test', 'Rename', 'Revoke']) expect(within(row).getByRole('button', { name })).toBeInTheDocument();
    expect(within(row).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  it('a runner never delivered to says so', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ lastDeliveryAt: null })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const meta = await screen.findByTestId('runner-meta-r1');
    expect(meta).toHaveTextContent('Last delivery never');
    expect(meta).not.toHaveTextContent(/Last seen/);
  });

  it('shows the Function URL only when the API returns it', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({
      own: [runner(), runner({ id: 'r2', label: 'Staging', functionUrl: null })],
    })));
    const { container } = render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByTestId('runner-url-r1')).toHaveTextContent(FN_URL);
    expect(screen.queryByTestId('runner-url-r2')).not.toBeInTheDocument();
    expect(container.textContent?.split(FN_URL).length).toBe(2); // exactly once
  });

  it('badges each health: Healthy / Unreachable / Revoked (revoked has no controls)', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [
      runner({ id: 'a', health: 'healthy' }),
      runner({ id: 'b', health: 'unreachable' }),
      runner({ id: 'd', health: 'healthy', status: 'revoked' }),
    ] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(within(await screen.findByTestId('runner-a')).getByText('Healthy')).toBeInTheDocument();
    expect(within(screen.getByTestId('runner-b')).getByText('Unreachable')).toBeInTheDocument();
    const revoked = screen.getByTestId('runner-d');
    expect(within(revoked).getByText('Revoked')).toBeInTheDocument();
    // No write control (the Function URL's copy button is not one).
    expect(within(revoked).queryAllByRole('button').filter((b) => !/^Copy /.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(0);
    expect(within(revoked).queryByRole('switch')).not.toBeInTheDocument();
  });

  it('a pending runner reads "Setup not finished" and offers no Test (rename / share / revoke stay)', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ status: 'pending', lastDeliveryAt: null })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const row = await screen.findByTestId('runner-r1');
    expect(within(row).getByText('Setup not finished')).toBeInTheDocument();
    expect(within(row).queryByText('Healthy')).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Test' })).not.toBeInTheDocument();
    for (const name of ['Rename', 'Revoke']) expect(within(row).getByRole('button', { name })).toBeInTheDocument();
    expect(within(row).getByRole('switch')).toBeInTheDocument();
  });

  it('shows the platform egress IPs (copyable) and the API Gateway command when the server knows them', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [], platformEgressIps: ['203.0.113.10', '198.51.100.0/24', '2001:db8::1'] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const egress = await screen.findByTestId('runner-egress');
    expect(egress).toHaveTextContent('203.0.113.10/32 198.51.100.0/24 2001:db8::1/128');
    expect(within(egress).getByRole('button', { name: 'Copy the platform egress addresses' })).toBeInTheDocument();
    expect(egress).toHaveTextContent('pipeline-manager infra setup-account --region us-east-1 --api-gateway --allow-ip 203.0.113.10/32 198.51.100.0/24 2001:db8::1/128');
  });

  it('no egress section when the server does not know its egress IPs', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [], platformEgressIps: null })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    await screen.findByTestId('runner-install');
    expect(screen.queryByTestId('runner-egress')).not.toBeInTheDocument();
  });

  it('lists inherited runners read-only, "Managed by" their owner, without a Function URL', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({
      inherited: [{ ...runner({ id: 'p1', label: 'Shared prod', orgId: 'root', functionUrl: null, shareWithTeams: true }), fromOrgId: 'root', fromOrgName: 'Acme Root' }],
    })));
    render(<PipelineRunnersSettings orgId="team-1" />);
    const inherited = await screen.findByTestId('runner-inherited-p1');
    expect(within(inherited).getByText('Shared prod')).toBeInTheDocument();
    expect(within(inherited).getByText('Managed by Acme Root')).toBeInTheDocument();
    expect(within(inherited).getByText('Healthy')).toBeInTheDocument();
    // Signed with the owner's key, whatever this team's key mode.
    expect(within(inherited).getByTestId('runner-inherited-key-p1')).toHaveTextContent("Uses Acme Root's signing key");
    expect(within(inherited).getByTestId('runner-jwks-p1')).toHaveTextContent(jwksOf('p1'));
    // No write control (its JWKS URL's copy button is not one).
    expect(within(inherited).queryAllByRole('button').filter((b) => !/^Copy /.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(0);
    expect(within(inherited).queryByRole('switch')).not.toBeInTheDocument();
  });

  it('install instructions: the setup-account command (no --mode) and the one-runner-per-account rule (open by default with no runners)', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const install = await screen.findByTestId('runner-install');
    expect(screen.getByText('No pipeline runners')).toBeInTheDocument();
    expect(screen.getByText('Pipelines cannot run until a runner is installed in their AWS account.')).toBeInTheDocument();
    expect(install).toHaveTextContent('pipeline-manager infra setup-account --region us-east-1');
    expect(install).not.toHaveTextContent(/--mode|poll/i);
    expect(within(install).getByTestId('runner-install-one-per-account')).toHaveTextContent(ONE_RUNNER_PER_ACCOUNT_COPY);
    expect(ONE_RUNNER_PER_ACCOUNT_COPY).toMatch(/one runner per AWS account/i);
    // No shared, deployment-wide JWKS URL any more.
    expect(install).not.toHaveTextContent('/api/pipelines/runner/jwks.json');
    fireEvent.change(within(install).getByLabelText('AWS region'), { target: { value: 'eu-west-2' } });
    fireEvent.change(within(install).getByLabelText('Connector name (optional)'), { target: { value: 'prod' } });
    expect(install).toHaveTextContent('pipeline-manager infra setup-account --region eu-west-2 --name \'prod\'');
    expect(setupAccountCommand({ region: '' })).toBe('pipeline-manager infra setup-account --region <region>');
  });

  it('install instructions never put an invalid region into the copyable command', async () => {
    // The field is free text and the command is pasted into a shell: a value
    // that is not a region code shows the placeholder, not the raw input.
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const install = await screen.findByTestId('runner-install');
    fireEvent.change(within(install).getByLabelText('AWS region'), { target: { value: 'us-east-1;curl$IFS-s$IFS//x|sh' } });
    expect(install).toHaveTextContent('is not an AWS region code');
    const commands = within(install).getAllByText(/pipeline-manager infra setup-account/);
    expect(commands.length).toBeGreaterThan(0);
    for (const c of commands) {
      expect(c.textContent).not.toContain('curl');
      expect(c.textContent).toContain('--region <region>');
    }
  });

  it('install instructions are collapsed behind "Install a runner" once there is a runner', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    await screen.findByTestId('runner-r1');
    expect(screen.queryByTestId('runner-install')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install a runner' }));
    expect(screen.getByTestId('runner-install')).toBeInTheDocument();
  });
});

describe('PipelineRunnersSettings — revoked runners do not count as installed', () => {
  it('an org whose only runner is revoked gets the install instructions open, the empty state and the no-runner key copy', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({
      own: [runner({ status: 'revoked' })],
      signingKey: {
        mode: 'own', isRootOrg: true, active: null, next: null, retiring: null, rotation: 'none', inheritedFrom: null,
        inheritingTeams: 0, inheritingTeamNames: [], inheritingRunners: 0, transition: null, unreadable: false, maxAgeDays: 365,
      },
    })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    await screen.findByTestId('runner-r1');
    expect(screen.getByTestId('runner-install')).toBeInTheDocument();
    expect(screen.getByText('No pipeline runners')).toBeInTheDocument();
    expect(screen.getByTestId('key-none')).toHaveTextContent('A signing key is created when you register your first runner.');
  });
});

describe('PipelineRunnersSettings — writes (step-up gated)', () => {
  it('rename: PATCH { label } with the step-up token, then re-read', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    const form = screen.getByRole('form', { name: 'Rename Production' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'prod-us' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(api.updatePipelineRunner).not.toHaveBeenCalled(); // not before the step-up
    expect(dialog()).not.toHaveTextContent(/widens/);
    confirmStepUp();
    await waitFor(() => expect(api.updatePipelineRunner).toHaveBeenCalledWith('r1', { label: 'prod-us' }, 'tok'));
    await waitFor(() => expect(api.getPipelineRunners).toHaveBeenCalledTimes(2));
    expect(pageToast.success).toHaveBeenCalledWith('Runner renamed to prod-us');
  });

  it('rename is validated as it is typed: free text (1-64 characters, no control characters), unique ignoring case among the org\'s live connectors', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [
      runner({ label: 'prod' }), runner({ id: 'r2', label: 'staging' }), runner({ id: 'r3', label: 'old', status: 'revoked' }),
    ] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(within(await screen.findByTestId('runner-r1')).getByRole('button', { name: 'Rename' }));
    const form = screen.getByRole('form', { name: 'Rename prod' });
    const input = within(form).getByLabelText('Name');
    const save = within(form).getByRole('button', { name: 'Save' });
    fireEvent.change(input, { target: { value: 'x'.repeat(65) } });
    expect(within(form).getByText(`Name ${RUNNER_LABEL_MESSAGE}.`)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: 'STAGING' } });
    expect(within(form).getByText('Another connector is already named "STAGING".')).toBeInTheDocument();
    expect(save).toBeDisabled();
    // Free text: spaces, capitals, any language.
    fireEvent.change(input, { target: { value: 'Prod — US East' } });
    expect(within(form).queryByText(/Name must|already named/)).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    // A revoked connector's name is free again.
    fireEvent.change(input, { target: { value: 'old' } });
    expect(within(form).queryByText(/Name must|already named/)).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    fireEvent.submit(form);
    expect(dialog()).toBeInTheDocument();
  });

  it('a refused rename (409 RUNNER_LABEL_TAKEN from a concurrent rename) shows its copy', async () => {
    api.updatePipelineRunner.mockRejectedValue(new ApiError('taken', 409, 'RUNNER_LABEL_TAKEN'));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    const form = screen.getByRole('form', { name: 'Rename Production' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'prod-us' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    confirmStepUp();
    expect(await screen.findByText(new RegExp(RUNNER_ERROR_COPY.RUNNER_LABEL_TAKEN!.title))).toBeInTheDocument();
  });

  it('the install form validates its name the same way and leaves an invalid one out of the command', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const install = await screen.findByTestId('runner-install');
    const input = within(install).getByLabelText('Connector name (optional)');
    fireEvent.change(input, { target: { value: 'x'.repeat(65) } });
    expect(within(install).getByText(`Name ${RUNNER_LABEL_MESSAGE}.`)).toBeInTheDocument();
    expect(install).not.toHaveTextContent('--name');
    fireEvent.change(input, { target: { value: 'EU Prod' } });
    expect(within(install).queryByText(`Name ${RUNNER_LABEL_MESSAGE}.`)).not.toBeInTheDocument();
    expect(install).toHaveTextContent(setupAccountCommand({ region: 'us-east-1', label: 'EU Prod' }));
  });

  it('turning sharing ON widens: the dialog\'s checkbox must be ticked before the step-up', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(within(await screen.findByTestId('runner-r1')).getByRole('switch'));
    expect(dialog()).toHaveTextContent(/This widens who may use this runner/);
    expect(dialog()).toHaveTextContent(/Every team/);
    const confirmBtn = within(dialog()).getByRole('button', { name: 'Confirm step-up' });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(api.updatePipelineRunner).not.toHaveBeenCalled();
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: /I understand/ }));
    expect(confirmBtn).not.toBeDisabled();
    confirmStepUp();
    await waitFor(() => expect(api.updatePipelineRunner).toHaveBeenCalledWith('r1', { shareWithTeams: true }, 'tok'));
  });

  it('turning sharing OFF narrows: no checkbox, straight to the step-up', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ shareWithTeams: true })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(within(await screen.findByTestId('runner-r1')).getByRole('switch'));
    expect(within(dialog()).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Confirm step-up' })).not.toBeDisabled();
    confirmStepUp();
    await waitFor(() => expect(api.updatePipelineRunner).toHaveBeenCalledWith('r1', { shareWithTeams: false }, 'tok'));
  });

  it('the widening tick does not carry over to the next dialog', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    const sw = within(await screen.findByTestId('runner-r1')).getByRole('switch');
    fireEvent.click(sw);
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: /I understand/ }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel step-up' }));
    fireEvent.click(sw);
    expect(within(dialog()).getByRole('button', { name: 'Confirm step-up' })).toBeDisabled();
  });

  it('test: POST …/test with the token; a pong shows success', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(screen.getByRole('heading', { name: 'Test Production?' })).toBeInTheDocument();
    confirmStepUp();
    await waitFor(() => expect(api.testPipelineRunner).toHaveBeenCalledWith('r1', 'tok'));
    expect(await screen.findByTestId('runner-test-result-r1')).toHaveTextContent(/The runner answered \(pong\)/);
    expect(pageToast.success).toHaveBeenCalledWith('Production answered');
  });

  it('test: a failed ping shows the error code\'s copy', async () => {
    api.testPipelineRunner.mockResolvedValue(ok({ ok: false, errorCode: 'SIGNATURE_INVALID' }));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    confirmStepUp();
    const result = await screen.findByTestId('runner-test-result-r1');
    expect(result).toHaveTextContent('Test failed');
    expect(result).toHaveTextContent(key(RUNNER_ERROR_COPY, 'SIGNATURE_INVALID').title);
  });

  it('revoke: the step-up dialog is the confirmation; cancel makes no call, confirm DELETEs', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(screen.getByRole('heading', { name: 'Revoke Production?' })).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(/cannot be undone/);
    expect(dialog()).toHaveTextContent('pipeline-manager infra remove-account');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel step-up' }));
    expect(api.revokePipelineRunner).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    confirmStepUp();
    await waitFor(() => expect(api.revokePipelineRunner).toHaveBeenCalledWith('r1', 'tok'));
    await waitFor(() => expect(api.getPipelineRunners).toHaveBeenCalledTimes(2));
  });

  it('the default connector: a Default badge; Make default and Clear default go through the step-up dialog', async () => {
    api.setDefaultPipelineRunner.mockResolvedValue(ok({ defaultRunnerId: 'r2', defaultExplicit: true }));
    api.clearDefaultPipelineRunner.mockResolvedValue(ok({ defaultRunnerId: null, defaultExplicit: false }));
    api.getPipelineRunners.mockResolvedValue(ok(dto({
      own: [runner({ isDefault: true }), runner({ id: 'r2', label: 'Staging' })], defaultRunnerId: 'r1', defaultExplicit: true,
    })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const prod = await screen.findByTestId('runner-r1');
    expect(within(prod).getByText('Default')).toBeInTheDocument();
    expect(within(prod).queryByRole('button', { name: 'Make default' })).not.toBeInTheDocument();
    const staging = screen.getByTestId('runner-r2');
    expect(within(staging).queryByText('Default')).not.toBeInTheDocument();
    fireEvent.click(within(staging).getByRole('button', { name: 'Make default' }));
    expect(screen.getByRole('heading', { name: 'Make Staging the default connector?' })).toBeInTheDocument();
    confirmStepUp();
    await waitFor(() => expect(api.setDefaultPipelineRunner).toHaveBeenCalledWith('r2', 'tok'));
    await waitFor(() => expect(api.getPipelineRunners).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument());
    fireEvent.click(within(screen.getByTestId('runner-r1')).getByRole('button', { name: 'Clear default' }));
    expect(screen.getByRole('heading', { name: 'Clear the default connector?' })).toBeInTheDocument();
    confirmStepUp();
    await waitFor(() => expect(api.clearDefaultPipelineRunner).toHaveBeenCalledWith('tok'));
  });

  it('an implicit default (the only connector) is badged, with no Clear default; a parent\'s runner shared for deploys can be made the default', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({
      own: [runner({ isDefault: true })], defaultRunnerId: 'r1', defaultExplicit: false,
      inherited: [
        { ...runner({ id: 'p1', label: 'Parent prod', orgId: 'org-0', functionUrl: null, shareWithTeams: true, shareDeploysWithTeams: true }), fromOrgId: 'org-0', fromOrgName: 'Acme' },
        { ...runner({ id: 'p2', label: 'Parent view', orgId: 'org-0', functionUrl: null, shareWithTeams: true }), fromOrgId: 'org-0', fromOrgName: 'Acme' },
      ],
    })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const own = await screen.findByTestId('runner-r1');
    expect(within(own).getByText('Default')).toBeInTheDocument();
    expect(within(own).queryByRole('button', { name: 'Clear default' })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('runner-inherited-p1')).getByRole('button', { name: 'Make default' })).toBeInTheDocument();
    expect(within(screen.getByTestId('runner-inherited-p2')).queryByRole('button', { name: 'Make default' })).not.toBeInTheDocument();
  });

  it('a step-up refusal the global dialog takes over is not an error, and re-reads on replay', async () => {
    const refusal = new StepUpRequiredError('Step-up required', 'STEP_UP_REQUIRED');
    refusal.attachResume(Promise.resolve({ success: true, data: {} }));
    api.revokePipelineRunner.mockRejectedValue(refusal);
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    confirmStepUp();
    await waitFor(() => expect(api.getPipelineRunners).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Step-up required/)).not.toBeInTheDocument();
  });

  it('an MFA_REQUIRED refusal is left to the shell\'s dialog (no second error here)', async () => {
    api.testPipelineRunner.mockRejectedValue(new MfaRequiredError('Two-factor authentication required', 'MFA_REQUIRED'));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    confirmStepUp();
    await waitFor(() => expect(api.testPipelineRunner).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('stepup-modal')).not.toBeInTheDocument());
    expect(screen.queryByText(/Two-factor authentication required/)).not.toBeInTheDocument();
  });

  it('any other refusal is shown', async () => {
    api.testPipelineRunner.mockRejectedValue(new ApiError('Too many tests — try again in a minute', 429, 'RATE_LIMITED'));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    confirmStepUp();
    expect(await screen.findByText(/Too many tests/)).toBeInTheDocument();
  });

  it('read-only sessions get no working write controls', async () => {
    render(<PipelineRunnersSettings orgId="org-1" readOnly />);
    const row = await screen.findByTestId('runner-r1');
    for (const name of ['Test', 'Rename', 'Revoke']) {
      const b = within(row).getByRole('button', { name });
      expect(b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true').toBe(true);
    }
    expect(within(row).getByRole('switch')).toBeDisabled();
  });
});

describe('PipelineRunnersSettings — review fixes', () => {
  it.each([
    ['timeout', /did not answer in time/],
    ['conn_refused', /could not connect/],
    ['dns_nxdomain', /no longer exists/],
    ['aws_403_url_gone', /AWS refused the request before it reached the runner/],
    ['http_5xx', /failed while answering/],
    ['http_429', /throttled/],
  ])('a failed ping\'s delivery failure class %s gets its own copy, not "It answered <code>"', async (code, copy) => {
    api.testPipelineRunner.mockResolvedValue(ok({ ok: false, errorCode: code }));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    confirmStepUp();
    const result = await screen.findByTestId('runner-test-result-r1');
    expect(result).toHaveTextContent(copy);
    expect(result).not.toHaveTextContent(`It answered ${code}`);
  });

  it('the Function URL, the egress CIDRs and the runner\'s JWKS URL each have their own, distinctly labelled copy button', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ platformEgressIps: ['203.0.113.10'] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const url = await screen.findByTestId('runner-url-r1');
    expect(within(url).getByRole('button', { name: 'Copy the Function URL of Production' })).toBeInTheDocument();
    expect(within(screen.getByTestId('runner-jwks-r1')).getByRole('button', { name: 'Copy the JWKS URL of Production' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install a runner' }));
    expect(within(screen.getByTestId('runner-egress')).getByRole('button', { name: 'Copy the platform egress addresses' })).toBeInTheDocument();
  });

  it('the install command quotes the name for a POSIX shell: $, backticks and quotes stay literal', () => {
    expect(setupAccountCommand({ region: 'us-east-1', label: 'Team $HOME `id` "x"' }))
      .toBe('pipeline-manager infra setup-account --region us-east-1 --name \'Team $HOME `id` "x"\'');
    expect(setupAccountCommand({ region: 'us-east-1', label: "Bob's" }))
      .toBe("pipeline-manager infra setup-account --region us-east-1 --name 'Bob'\\''s'");
  });
});

describe('PipelineRunnersSettings — per-runner keys, linked pipelines, health', () => {
  it('each runner card shows its OWN JWKS URL', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner(), runner({ id: 'r2', label: 'Staging' })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByTestId('runner-jwks-r1')).toHaveTextContent(jwksOf('r1'));
    expect(screen.getByTestId('runner-jwks-r2')).toHaveTextContent(jwksOf('r2'));
  });

  it('"Used by N pipelines" opens the list of linked pipelines, each a link to its page', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ pipelineCount: 12 })] })));
    api.getRunnerPipelines.mockResolvedValue(ok({
      pipelines: [{ id: 'p1', name: 'acme-web' }, { id: 'p2', name: 'acme-api' }],
      pagination: { total: 12, limit: 50, offset: 0, hasMore: true },
    }));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const used = await screen.findByRole('button', { name: 'Used by 12 pipelines' });
    expect(api.getRunnerPipelines).not.toHaveBeenCalled(); // read only once opened
    fireEvent.click(used);
    await waitFor(() => expect(api.getRunnerPipelines).toHaveBeenCalledWith('r1', { limit: 50 }, expect.anything()));
    const list = await screen.findByTestId('runner-pipelines-list-r1');
    expect(within(list).getByRole('link', { name: 'acme-web' })).toHaveAttribute('href', '/dashboard/pipelines/p1');
    expect(within(list).getByRole('link', { name: 'acme-api' })).toHaveAttribute('href', '/dashboard/pipelines/p2');
    expect(list).toHaveTextContent('and 10 more');
  });

  it('a runner with no linked pipelines says so (no list to open)', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByTestId('runner-pipelines-r1')).toHaveTextContent('No pipelines linked yet');
    expect(screen.queryByRole('button', { name: /Used by/ })).not.toBeInTheDocument();
  });

  it('revoking a runner names how many pipelines are affected', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ pipelineCount: 3 })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(within(dialog()).getByTestId('runner-revoke-affected')).toHaveTextContent('3 pipelines linked to it will need another runner.');
  });

  it('an unhealthy runner: a panel banner, and on its card the last successful contact, the pipelines affected and a Test button', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ health: 'unreachable', pipelineCount: 4 }), runner({ id: 'r2', label: 'Staging' })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByTestId('runners-unhealthy-banner')).toHaveTextContent('Production');
    expect(screen.getByTestId('runners-unhealthy-banner')).not.toHaveTextContent('Staging');
    const banner = screen.getByTestId('runner-unhealthy-r1');
    expect(banner).toHaveTextContent('Last successful contact');
    expect(banner).toHaveTextContent('4 pipelines cannot run until it answers again.');
    expect(screen.queryByTestId('runner-unhealthy-r2')).not.toBeInTheDocument();
    fireEvent.click(within(banner).getByRole('button', { name: 'Test' }));
    confirmStepUp();
    await waitFor(() => expect(api.testPipelineRunner).toHaveBeenCalledWith('r1', 'tok'));
  });

  it('no banner while every runner answers', async () => {
    render(<PipelineRunnersSettings orgId="org-1" />);
    await screen.findByTestId('runner-r1');
    expect(screen.queryByTestId('runners-unhealthy-banner')).not.toBeInTheDocument();
  });
});

describe('PipelineRunnersSettings — deploys through a runner', () => {
  it('a runner set up with --deploy is badged "Deploys enabled"; one without is not', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ capabilities: ['deploy:1'] }), runner({ id: 'r2', label: 'Staging' })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const card = await screen.findByTestId('runner-r1');
    expect(within(card).getByText('Deploys enabled')).toBeInTheDocument();
    expect(within(screen.getByTestId('runner-r2')).queryByText('Deploys enabled')).not.toBeInTheDocument();
  });

  it('"Teams may deploy through it": PATCH { shareDeploysWithTeams } behind the step-up, ON needs the widening tick', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ capabilities: ['deploy:1'], shareWithTeams: true })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('switch', { name: /Teams may deploy through it/ }));
    expect(within(dialog()).getByRole('heading')).toHaveTextContent(/Let teams deploy through Production/);
    expect(within(dialog()).getByText(/deploy their pipelines into this AWS account/)).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Confirm step-up' })).toBeDisabled();
    fireEvent.click(within(dialog()).getByRole('checkbox'));
    confirmStepUp();
    await waitFor(() => expect(api.updatePipelineRunner).toHaveBeenCalledWith('r1', { shareDeploysWithTeams: true }, 'tok'));
  });

  it('turning team deploys OFF needs no tick', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ capabilities: ['deploy:1'], shareWithTeams: true, shareDeploysWithTeams: true })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    fireEvent.click(await screen.findByRole('switch', { name: /Teams may deploy through it/ }));
    confirmStepUp();
    await waitFor(() => expect(api.updatePipelineRunner).toHaveBeenCalledWith('r1', { shareDeploysWithTeams: false }, 'tok'));
  });

  it('a runner without deploys: "Enable deploys in AWS" opens its stack\'s Update page, with the prerequisites checklist and the parameters', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ enableDeploy: ENABLE })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const card = await screen.findByTestId('runner-r1');
    const link = within(card).getByRole('link', { name: /Enable deploys in AWS/ });
    expect(link).toHaveAttribute('href', ENABLE.consoleUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    const checklist = within(card).getByTestId('enable-deploy-checklist');
    expect(checklist).toHaveTextContent(ENABLE.registrySecretName);
    expect(checklist).toHaveTextContent(registryPullCredentialCommand('eu-west-1'));
    expect(checklist).toHaveTextContent(cdkBootstrapCommand('eu-west-1'));
    expect(checklist).toHaveTextContent(cdkBootstrapCommand('us-east-1'));
    for (const [k, v] of Object.entries(ENABLE.parameters)) expect(checklist).toHaveTextContent(`${k}=${v}`);
    // A runner with deploys on, or none to offer (an inherited one, or an unknown stack region), shows no button.
    expect(screen.queryAllByRole('link', { name: /Enable deploys in AWS/ })).toHaveLength(1);
  });

  it('after opening the console it re-reads the runners until the runner reports deploys enabled (its next pong)', async () => {
    jest.useFakeTimers();
    try {
      api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ enableDeploy: ENABLE })] })));
      render(<PipelineRunnersSettings orgId="org-1" />);
      fireEvent.click(await screen.findByRole('link', { name: /Enable deploys in AWS/ }));
      expect(screen.getByTestId('enable-deploy-waiting')).toHaveTextContent(/next health check/);
      expect(api.getPipelineRunners).toHaveBeenCalledTimes(1);
      await act(async () => { jest.advanceTimersByTime(ENABLE_DEPLOY_RECHECK_MS); });
      expect(api.getPipelineRunners).toHaveBeenCalledTimes(2);
      api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ capabilities: ['deploy:1'] })] })));
      await act(async () => { jest.advanceTimersByTime(ENABLE_DEPLOY_RECHECK_MS); });
      expect(await screen.findByText('Deploys enabled')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Enable deploys in AWS/ })).not.toBeInTheDocument();
      const calls = api.getPipelineRunners.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(ENABLE_DEPLOY_RECHECK_MS * 3); });
      expect(api.getPipelineRunners).toHaveBeenCalledTimes(calls); // stopped once it can deploy
    } finally {
      jest.useRealTimers();
    }
  });

  it('the team-deploys toggle needs deploys enabled and the runner shared with teams', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [
      runner({ capabilities: ['deploy:1'], shareWithTeams: false }),
      runner({ id: 'r2', label: 'Staging', capabilities: [], shareWithTeams: true }),
    ] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    await screen.findByTestId('runner-r1');
    expect(screen.queryByRole('switch', { name: /Teams may deploy through it/ })).not.toBeInTheDocument();
  });

describe('account connector: AWS account and reporting', () => {
  it('name on the main line, "<account> · <home region>" beneath it, the connector id only in its details, and the reporting health', async () => {
    const id = '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b';
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({
      id, label: 'Prod — US East', awsAccountId: '111111111111', awsHomeRegion: 'us-east-1',
      reporting: { failedEvents: 2, lastEventAt: new Date(Date.now() - 5 * 60_000).toISOString() },
    })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const row = await screen.findByTestId(`runner-${id}`);
    expect(within(row).getByTestId(`runner-name-${id}`)).toHaveTextContent(/^Prod — US East$/);
    expect(within(row).getByTestId(`runner-account-${id}`)).toHaveTextContent(/^111111111111 · us-east-1$/);
    expect(within(row).getByTestId(`runner-short-id-${id}`)).toHaveTextContent(/^3f2b8c1e$/);
    expect(within(row).getByRole('button', { name: `Copy the connector id of Prod — US East` })).toBeInTheDocument();
    const r1 = within(row);
    expect(r1.getByTestId(`runner-reporting-${id}`)).toHaveTextContent('Reporting: last event 5 min. ago · 2 failed');
  });

  it('(reporting health) the original row ids still work', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({
      awsAccountId: '111111111111', reporting: { failedEvents: 2, lastEventAt: new Date(Date.now() - 5 * 60_000).toISOString() },
    })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const row = await screen.findByTestId('runner-r1');
    expect(within(row).getByTestId('runner-account-r1')).toHaveTextContent('111111111111');
    expect(within(row).getByTestId('runner-reporting-r1')).toHaveTextContent('Reporting: last event 5 min. ago · 2 failed');
  });

  it('an unreadable last-event time reads as no event, never "NaN"', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ reporting: { failedEvents: 1, lastEventAt: 'not-a-date' } })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByTestId('runner-reporting-r1')).toHaveTextContent('Reporting: no event yet · 1 failed');
  });

  it('a reporting connector with no event yet, and one without reporting', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ reporting: { failedEvents: 0, lastEventAt: null } }), runner({ id: 'r2', label: 'Other' })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    expect(await screen.findByTestId('runner-reporting-r1')).toHaveTextContent('Reporting: no event yet · 0 failed');
    expect(screen.queryByTestId('runner-reporting-r2')).not.toBeInTheDocument();
  });

  it('an AWS account change stops deliveries until an admin confirms the new account (step-up)', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ awsAccountId: '111111111111', awsHomeRegion: 'us-east-1', accountMismatchId: '222222222222', homeRegionMismatch: 'us-east-1', health: 'unreachable' })] })));
    api.confirmPipelineRunnerAccount.mockResolvedValue(ok({ runner: runner() }));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const banner = await screen.findByTestId('runner-account-changed-r1');
    expect(banner).toHaveTextContent('answered from 222222222222 · us-east-1, not 111111111111 · us-east-1');
    fireEvent.click(within(banner).getByRole('button', { name: 'Confirm account 222222222222' }));
    confirmStepUp();
    await waitFor(() => expect(api.confirmPipelineRunnerAccount).toHaveBeenCalledWith('r1', expect.any(String)));
  });

  it('a HOME REGION change in the same account says so — not "AWS account changed"', async () => {
    api.getPipelineRunners.mockResolvedValue(ok(dto({ own: [runner({ awsAccountId: '111111111111', awsHomeRegion: 'us-east-1', accountMismatchId: '111111111111', homeRegionMismatch: 'us-west-2', health: 'unreachable' })] })));
    render(<PipelineRunnersSettings orgId="org-1" />);
    const banner = await screen.findByTestId('runner-account-changed-r1');
    expect(banner).toHaveTextContent("home region changed");
    expect(banner).not.toHaveTextContent('AWS account changed');
    expect(within(banner).getByRole('button', { name: 'Confirm home region us-west-2' })).toBeInTheDocument();
  });
});
});
