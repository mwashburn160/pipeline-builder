// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * DeployWithField on its own (the create review's "Deploy with"):
 *  - a session below assurance 2 cannot deploy (the deploys route requires
 *    MFA + step-up): it says so, links to setting MFA up, reads no targets,
 *    and reports no choice — so Create and deploy stays disabled;
 *  - no deployable runner: the same NoDeployableRunner the deploy panel shows,
 *    setup command included.
 * Its runner choice with the modal is pinned in create-and-deploy.test.tsx.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, waitFor } from '@testing-library/react';
import { DEPLOY_SETUP_COMMAND } from '@pipeline-builder/api-core/pipeline-runners';
import { SECURITY_HREF } from '../src/lib/security-links';

let aal: 1 | 2 | null = 2;
jest.mock('@/hooks/useSessionAssurance', () => ({
  __esModule: true,
  useSessionAssurance: () => aal,
}));
const api = { getNewPipelineDeployTargets: jest.fn<AnyFn>() };
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import { DeployWithField } from '../src/components/pipeline/DeployWithField';
import { targetLabel } from '../src/lib/pipeline-deploys';
import { connectorSecondary } from '../src/lib/pipeline-runners';

const runner = (over: Record<string, unknown> = {}) => ({
  id: 'r1', label: 'prod', awsAccountId: null, awsHomeRegion: null, isOwn: true, ownerOrgName: null, regions: ['us-east-1'], deployable: true, reason: null, enableDeploy: null, isDefault: false, ...over,
});
/** The server's targets; with one deployable runner and no `preferred` given, it is the preferred one (as the server answers). */
const targets = (runners: Array<ReturnType<typeof runner>>, over: Record<string, unknown> = {}) => {
  const deployable = runners.filter((r) => r.deployable);
  const preferred = deployable.length === 1 ? { runnerId: deployable[0]!.id, region: deployable[0]!.regions.length === 1 ? deployable[0]!.regions[0] : null, via: 'only_usable' } : null;
  return {
    success: true,
    data: { available: true, unavailableReason: null, runners, preferred, defaultSkipped: null, setupCommand: DEPLOY_SETUP_COMMAND, pipelineName: 'acme-web-pipeline', ...over },
  };
};

beforeEach(() => {
  aal = 2;
  api.getNewPipelineDeployTargets.mockReset();
});

describe('DeployWithField', () => {
  it('below assurance 2: "Deploying needs MFA — set it up", no targets read, no choice reported', async () => {
    aal = 1;
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()]));
    const onChange = jest.fn<AnyFn>();
    render(<DeployWithField draft={{ project: 'web' }} onChange={onChange} />);
    expect(await screen.findByText(/Deploying needs MFA/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /set it up/i })).toHaveAttribute('href', SECURITY_HREF);
    await new Promise((r) => setTimeout(r, 500));
    expect(api.getNewPipelineDeployTargets).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ runnerId: expect.anything() }));
  });

  it('an MFA session chooses the runner as before', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()]));
    const onChange = jest.fn<AnyFn>();
    render(<DeployWithField draft={{ project: 'web' }} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ runnerId: 'r1', region: 'us-east-1' })));
    expect(screen.queryByText(/Deploying needs MFA/)).not.toBeInTheDocument();
  });

  it('preselects the server\'s preferred runner and region (the org default in its home region)', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets(
      [runner(), runner({ id: 'r2', label: 'dr', regions: ['us-east-1', 'eu-west-1'], isDefault: true })],
      { preferred: { runnerId: 'r2', region: 'eu-west-1', via: 'org_default' } },
    ));
    const onChange = jest.fn<AnyFn>();
    render(<DeployWithField draft={{ project: 'web' }} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ runnerId: 'r2', region: 'eu-west-1' })));
    expect(screen.getByRole('option', { name: /^dr .*\(default\)$/ })).toBeInTheDocument();
  });

  it('says when the org default can\'t deploy it, and why', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets(
      [runner(), runner({ id: 'r2', label: 'dr', deployable: false, reason: 'prefix_mismatch', isDefault: true })],
      { defaultSkipped: { runnerId: 'r2', label: 'dr', reason: 'prefix_mismatch' } },
    ));
    render(<DeployWithField draft={{ project: 'web' }} onChange={jest.fn<AnyFn>()} />);
    expect(await screen.findByTestId('default-runner-skipped')).toHaveTextContent(/dr, your default connector, can.t deploy it/i);
  });

  it('no deployable runner: the deploy panel\'s explanation, with the setup command', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([]));
    render(<DeployWithField draft={{ project: 'web' }} onChange={jest.fn<AnyFn>()} />);
    expect(await screen.findByText('No runner can deploy yet.')).toBeInTheDocument();
    expect(screen.getByText(DEPLOY_SETUP_COMMAND)).toBeInTheDocument();
    expect(screen.getByText(/Create only saves it/)).toBeInTheDocument();
  });

  it('reports why there is no choice yet (MFA, no runner), and null once there is one', async () => {
    aal = 1;
    const reasons = jest.fn<AnyFn>();
    const { unmount } = render(<DeployWithField draft={{ project: 'web' }} onChange={jest.fn<AnyFn>()} onBlockedReason={reasons} />);
    await waitFor(() => expect(reasons).toHaveBeenLastCalledWith('Deploying needs MFA'));
    unmount();

    aal = 2;
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([]));
    reasons.mockClear();
    const second = render(<DeployWithField draft={{ project: 'web' }} onChange={jest.fn<AnyFn>()} onBlockedReason={reasons} />);
    await waitFor(() => expect(reasons).toHaveBeenLastCalledWith('No runner can deploy it yet'));
    second.unmount();

    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()]));
    reasons.mockClear();
    render(<DeployWithField draft={{ project: 'web' }} onChange={jest.fn<AnyFn>()} onBlockedReason={reasons} />);
    await waitFor(() => expect(reasons).toHaveBeenLastCalledWith(null));
  });

describe('the connector\'s AWS account', () => {
  it('shows each connector\'s AWS account beside its name', () => {
    expect(targetLabel({ label: 'Prod', awsAccountId: '111111111111', awsHomeRegion: 'us-east-1', isOwn: true, ownerOrgName: null })).toBe('Prod — 111111111111 · us-east-1');
    expect(targetLabel({ label: 'Prod', awsAccountId: null, awsHomeRegion: null, isOwn: false, ownerOrgName: 'Parent' })).toBe('Prod (shared by Parent)');
    expect(connectorSecondary({ awsAccountId: '111111111111', awsHomeRegion: 'us-east-1' })).toBe('111111111111 · us-east-1');
    expect(connectorSecondary({ awsAccountId: '111111111111', awsHomeRegion: null })).toBe('111111111111');
    expect(connectorSecondary({ awsAccountId: null, awsHomeRegion: null })).toBeNull();
  });
});
});
