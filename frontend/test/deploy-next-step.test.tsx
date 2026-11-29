// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * DeployNextStep (the create modal's success state): its heading follows the
 * deploy panel's real phase — "Deploying it" only while a deploy is being
 * confirmed or runs; a cancelled Create-and-deploy step-up reads as the plain
 * next step — and `onDeployed` reaches the panel.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';
import type { DeployPanelPhase } from '../src/components/pipeline/DeployPipelinePanel';

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => (p: { onPhase?: (x: DeployPanelPhase) => void; onDeployed?: () => void }) => (
    <div>
      <button type="button" onClick={() => p.onPhase?.('confirming')}>confirming</button>
      <button type="button" onClick={() => p.onPhase?.('choosing')}>choosing</button>
      <button type="button" onClick={() => p.onPhase?.('deployed')}>deployed</button>
      <button type="button" onClick={() => p.onDeployed?.()}>fire-deployed</button>
    </div>
  ),
}));

import { DeployNextStep } from '../src/components/pipeline/PipelineDeployGuidance';

describe('DeployNextStep', () => {
  it('Create and deploy: "Deploying it" while confirming; back to "Next step: deploy it" after the step-up is cancelled', () => {
    render(<DeployNextStep pipelineId="p1" autoStart={{ runnerId: 'r1', region: 'us-east-1' }} />);
    expect(screen.getByRole('heading', { name: 'Deploying it' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('confirming'));
    expect(screen.getByRole('heading', { name: 'Deploying it' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('choosing'));
    expect(screen.getByRole('heading', { name: 'Next step: deploy it' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('deployed'));
    expect(screen.getByRole('heading', { name: 'Deployed' })).toBeInTheDocument();
  });

  it('passes onDeployed to the panel', () => {
    const onDeployed = jest.fn();
    render(<DeployNextStep pipelineId="p1" onDeployed={onDeployed} />);
    fireEvent.click(screen.getByText('fire-deployed'));
    expect(onDeployed).toHaveBeenCalledTimes(1);
  });
});
