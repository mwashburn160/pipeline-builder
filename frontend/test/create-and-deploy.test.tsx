// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Create and deploy (CreatePipelineModal, every entry point that opens it):
 *  - the review resolves "Deploy with" for the draft's name: one deployable
 *    runner → shown read-only; several → a dropdown defaulting to the
 *    person's last-used runner; none → "No runner can deploy yet" with Enable
 *    deploys in AWS (and no Create and deploy);
 *  - "Create and deploy" creates the row, then the deploy panel opens its ONE
 *    step-up for that runner and region (autoStart); "Create only" is the
 *    plain create, the deploy left as the next step.
 * The panel's own behaviour (step-up, progress, Retry / Change runner, skip
 * when registered or running) is pinned in deploy-pipeline-panel.test.tsx.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { DEPLOY_SETUP_COMMAND } from '@pipeline-builder/api-core/pipeline-runners';

jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));
jest.mock('@/components/pipeline/GitUrlTab', () => {
  const { forwardRef } = jest.requireActual<typeof import('react')>('react');
  return { __esModule: true, default: forwardRef(() => <div>git-url-tab</div>) };
});
jest.mock('@/components/pipeline/PromptGenerateTab', () => {
  const { forwardRef } = jest.requireActual<typeof import('react')>('react');
  return { __esModule: true, default: forwardRef(() => <div>prompt-tab</div>) };
});
// An MFA-grade session: below it "Deploy with" offers no runner (deploy-with-field.test.tsx).
jest.mock('@/hooks/useSessionAssurance', () => ({ __esModule: true, useSessionAssurance: () => 2 }));
const panelProps: Array<Record<string, unknown>> = [];
jest.mock('@/components/pipeline/DeployPipelinePanel', () => ({
  __esModule: true,
  DeployPipelinePanel: (p: Record<string, unknown>) => { panelProps.push(p); return <div data-testid="deploy-panel">deploy-panel:{String(p.pipelineId)}</div>; },
}));

const api = {
  getPipelineIdentity: jest.fn<AnyFn>(),
  getNewPipelineDeployTargets: jest.fn<AnyFn>(),
  createPipelineTemplate: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';

const PROPS = { project: 'web', synth: { source: { type: 'github', options: { repo: 'acme/web' } }, plugin: { name: 'cdk-synth' } } };
const runner = (over: Record<string, unknown> = {}) => ({
  id: 'r1', label: 'prod', isOwn: true, ownerOrgName: null, regions: ['us-east-1'], deployable: true, reason: null, enableDeploy: null, isDefault: false, ...over,
});
/** The server's targets; with one deployable runner and no `preferred` given, it is the preferred one (as the server answers). */
const targets = (runners: Array<ReturnType<typeof runner>>, over: Record<string, unknown> = {}) => {
  const deployable = runners.filter((r) => r.deployable);
  const preferred = deployable.length === 1 ? { runnerId: deployable[0]!.id, region: null, via: 'only_usable' } : null;
  return {
    success: true,
    data: { available: true, unavailableReason: null, runners, preferred, defaultSkipped: null, setupCommand: DEPLOY_SETUP_COMMAND, pipelineName: 'acme-web-pipeline', ...over },
  };
};

function Harness({ onSubmit, created, templates }: { onSubmit: AnyFn; created?: string | null; templates?: { canWrite: boolean; canPublish: boolean } }) {
  return (
    <CreatePipelineModal
      isOpen onClose={() => undefined} onSubmit={onSubmit}
      createLoading={false} createError={null} createSuccess={created ? 'Pipeline created successfully!' : null} canPublish={false}
      createdPipelineId={created ?? null} templates={templates}
    />
  );
}

async function uploadDraft() {
  fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
  fireEvent.change(screen.getByLabelText('Pipeline Props (JSON)'), { target: { value: JSON.stringify(PROPS) } });
}
const deployWith = () => screen.getByTestId('deploy-with');
/** The ▾ half of the create split button. */
const createMenuToggle = () => screen.getByRole('button', { name: 'More create options' });
/** The split button's menu, opened if it is not, and its Create and deploy item. */
function deployItem() {
  if (createMenuToggle().getAttribute('aria-expanded') !== 'true') fireEvent.click(createMenuToggle());
  return screen.getByRole('menuitem', { name: 'Create and deploy' });
}
const deployEnabled = () => deployItem().getAttribute('aria-disabled') !== 'true';
/** The footer's ⋯ More menu, opened. */
function openMore() {
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  return screen.getByRole('menu', { name: 'More' });
}

beforeEach(() => {
  jest.clearAllMocks();
  panelProps.length = 0;
  api.getPipelineIdentity.mockResolvedValue({ success: true, data: { organization: 'acme' } });
});

describe('"Deploy with" on the review', () => {
  it('waits for a usable draft, then reads the targets for its name', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
    expect(deployWith()).toHaveTextContent(/Once the configuration has a project/);
    expect(deployItem()).toHaveAttribute('aria-disabled', 'true');
    await uploadDraft();
    await waitFor(() => expect(api.getNewPipelineDeployTargets).toHaveBeenCalledWith({ project: 'web' }, expect.anything()));
  });

  it('one deployable runner: shown read-only, and Create and deploy is enabled', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'offline', deployable: false, reason: 'unhealthy' })], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    expect(await screen.findByTestId('deploy-with-runner')).toHaveTextContent('prod (us-east-1)');
    expect(within(deployWith()).queryByRole('combobox')).not.toBeInTheDocument();
    await waitFor(() => expect(deployEnabled()).toBe(true));
  });

  it('several: a dropdown defaulting to the person\'s last-used runner', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })], { preferred: { runnerId: 'r2', region: null, via: 'last_used' } }));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    expect(await within(deployWith()).findByRole('combobox', { name: 'Pipeline runner' })).toHaveValue('r2');
    await waitFor(() => expect(deployEnabled()).toBe(true));
  });

  it('several and no last-used runner: nothing is picked for the person until they choose', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner(), runner({ id: 'r2', label: 'dr' })]));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    const select = await within(deployWith()).findByRole('combobox', { name: 'Pipeline runner' });
    expect(select).toHaveValue('');
    expect(deployItem()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(select, { target: { value: 'r1' } });
    await waitFor(() => expect(deployEnabled()).toBe(true));
  });

  it('none: "No runner can deploy yet" with Enable deploys in AWS, and only Create only', async () => {
    const enableDeploy = {
      consoleUrl: 'https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/update/template?stackId=x',
      stackName: 'x', region: 'us-east-1', parameters: { EnableDeploy: 'true' }, registrySecretName: 's', bootstrapRegions: ['us-east-1'],
    };
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'deploy_not_enabled', enableDeploy })]));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    expect(await within(deployWith()).findByText('No runner can deploy yet.')).toBeInTheDocument();
    expect(within(deployWith()).getByRole('link', { name: /Enable deploys in AWS for prod/ })).toHaveAttribute('href', enableDeploy.consoleUrl);
    expect(deployItem()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled();
  });
});

describe('Create and deploy / Create only', () => {
  it('Create and deploy creates the pipeline, then the deploy panel starts the deploy on the chosen runner and region', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner({ regions: ['us-east-1', 'eu-west-1'] })], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    const onSubmit = jest.fn<AnyFn>().mockResolvedValue(undefined);
    const { rerender } = render(<Harness onSubmit={onSubmit} />);
    await uploadDraft();
    fireEvent.change(await within(deployWith()).findByRole('combobox', { name: 'Region' }), { target: { value: 'eu-west-1' } });
    await waitFor(() => expect(deployEnabled()).toBe(true));
    fireEvent.click(deployItem());
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ project: 'web', organization: 'acme' });
    rerender(<Harness onSubmit={onSubmit} created="p-new" />);
    await screen.findByTestId('deploy-panel');
    expect(panelProps.at(-1)).toMatchObject({ pipelineId: 'p-new', autoStart: { runnerId: 'r1', region: 'eu-west-1' } });
    expect(screen.getByRole('region', { name: 'Deploying it' })).toBeInTheDocument();
  });

  it('Create only creates it and leaves the deploy as the next step (no autoStart)', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    const onSubmit = jest.fn<AnyFn>().mockResolvedValue(undefined);
    const { rerender } = render(<Harness onSubmit={onSubmit} />);
    await uploadDraft();
    await screen.findByTestId('deploy-with-runner');
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    rerender(<Harness onSubmit={onSubmit} created="p-new" />);
    await screen.findByTestId('deploy-panel');
    expect(panelProps.at(-1)!.autoStart).toBeUndefined();
    expect(screen.getByRole('region', { name: 'Next step: deploy' })).toBeInTheDocument();
  });

  it('a second click while the first create is still in flight does not submit twice', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    // The parent has not flipped createLoading yet (it stays false here): only the modal's own state guards the window.
    let release: () => void = () => undefined;
    const onSubmit = jest.fn<AnyFn>().mockReturnValue(new Promise<void>((r) => { release = r; }));
    render(<Harness onSubmit={onSubmit} />);
    await uploadDraft();
    await screen.findByTestId('deploy-with-runner');
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Create only/ })).toBeDisabled());
    expect(createMenuToggle()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Create only/ }));
    fireEvent.click(createMenuToggle());
    expect(screen.queryByRole('menuitem', { name: 'Create and deploy' })).not.toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: /Create only/ })).toBeEnabled());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('the deploy summary above Create and deploy', () => {
  it('appears once a runner is chosen, naming the region and runner', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
    expect(screen.queryByTestId('deploy-summary')).not.toBeInTheDocument();
    await uploadDraft();
    expect(await screen.findByTestId('deploy-summary')).toHaveTextContent('Deploys to us-east-1 through prod.');
  });

  it('is not shown while no runner can deploy (Create only)', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'unhealthy' })]));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    await screen.findByText(/No runner can deploy yet/);
    expect(screen.queryByTestId('deploy-summary')).not.toBeInTheDocument();
  });
});

describe('Save as template from the review', () => {
  it('is offered only with templates:write', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()]));
    const { unmount } = render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    expect(within(openMore()).queryByRole('menuitem', { name: /Save as template/ })).not.toBeInTheDocument();
    unmount();
    render(<Harness onSubmit={jest.fn<AnyFn>()} templates={{ canWrite: true, canPublish: false }} />);
    await uploadDraft();
    expect(within(openMore()).getByRole('menuitem', { name: /Save as template/ })).toBeInTheDocument();
  });

  it('opens the template form with the source repository as an input, and saves the parameterized draft', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()]));
    api.createPipelineTemplate.mockResolvedValue({ success: true, data: { template: { id: 't1' } } });
    render(<Harness onSubmit={jest.fn<AnyFn>()} templates={{ canWrite: true, canPublish: false }} />);
    await uploadDraft();
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: /Save as template/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Create template' });
    expect(within(dialog).getByDisplayValue('web-template')).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue('repo')).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue('acme/web')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /Create template/ }));
    await waitFor(() => expect(api.createPipelineTemplate).toHaveBeenCalled());
    const body = api.createPipelineTemplate.mock.calls[0]![0] as { props: { synth: { source: unknown } }; inputs: unknown[]; name: string };
    expect(body.name).toBe('web-template');
    expect(body.props.synth.source).toEqual({ type: 'github', options: { repo: '{{ vars.repo }}' } });
    expect(body.inputs).toEqual([expect.objectContaining({ name: 'repo', required: true, default: 'acme/web' })]);
  });
});

describe('the create split button and the More menu', () => {
  it('is one split button: Create only, with Create and deploy behind a menu button', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    await screen.findByTestId('deploy-with-runner');
    expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Create and deploy' })).not.toBeInTheDocument();
    const toggle = createMenuToggle();
    expect(toggle).toHaveAttribute('aria-haspopup', 'menu');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Create and deploy' })).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('opens from the keyboard, moves focus into the menu, and Escape returns it to the toggle', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()], { preferred: { runnerId: 'r1', region: null, via: 'only_usable' } }));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    const toggle = createMenuToggle();
    toggle.focus();
    fireEvent.keyDown(toggle, { key: 'ArrowDown' });
    const item = await screen.findByRole('menuitem', { name: 'Create and deploy' });
    await waitFor(() => expect(item).toHaveFocus());
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(toggle).toHaveFocus();
  });

  it('a deploy that cannot happen shows Create and deploy disabled, with the reason', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner({ deployable: false, reason: 'unhealthy' })]));
    render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    await screen.findByText('No runner can deploy yet.');
    const item = deployItem();
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAccessibleDescription('No runner can deploy it yet');
    fireEvent.click(item);
    expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled();
  });

  it('More holds Preview JSON and, with templates:write, Save as template', async () => {
    api.getNewPipelineDeployTargets.mockResolvedValue(targets([runner()]));
    const { unmount } = render(<Harness onSubmit={jest.fn<AnyFn>()} />);
    await uploadDraft();
    expect(screen.queryByRole('button', { name: 'Preview JSON' })).not.toBeInTheDocument();
    let menu = openMore();
    expect(within(menu).getByRole('menuitem', { name: 'Preview JSON' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Save as template' })).not.toBeInTheDocument();
    unmount();
    render(<Harness onSubmit={jest.fn<AnyFn>()} templates={{ canWrite: true, canPublish: false }} />);
    await uploadDraft();
    menu = openMore();
    expect(within(menu).getByRole('menuitem', { name: 'Save as template' })).toBeInTheDocument();
  });
});
