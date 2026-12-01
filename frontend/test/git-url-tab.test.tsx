// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Create-from-Git-URL, through the REAL CreatePipelineModal → GitUrlTab →
 * useRepoAnalysis chain, with only `@/lib/api` mocked (the SSE stream is an
 * async generator the test scripts):
 *  - the stream's analysis, plugin check and missing-plugin PROPOSAL render,
 *    and nothing is created until the user confirms the names they picked;
 *  - the generated props (with the project/organization overrides) plus the
 *    generated description/keywords reach `onSubmit`;
 *  - Create before generating says to generate first; a stream error shows;
 *  - an `initialUrl` + `autoGenerate` (the dashboard hero) starts on its own;
 *  - the organization is the org's pipeline identity (`GET /pipelines/identity`),
 *    shown read-only and always submitted — never the generated or a typed one;
 *  - a generated config with no project asks for it on Create (default: the
 *    repository's name), checked as it is typed against the naming limits, and
 *    an invalid project in the review blocks Create;
 *  - "Local model" is the default: routed via the Ask agent only when its model
 *    answers a live check, otherwise straight to the local (OpenAI-compatible)
 *    provider with no warning; a warning only when neither can serve.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { clearQueryCache } from '@/lib/query-cache';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));

import { createRef } from 'react';
import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';
import GitUrlTab, { type GitUrlTabRef } from '@/components/pipeline/GitUrlTab';
import { repoNameFromGitUrl } from '@/components/pipeline/PipelineNamesModal';

const GENERATED = {
  project: 'web', organization: 'acme',
  synth: { source: { type: 'github', options: { repo: 'acme/web' } }, plugin: { name: 'cdk-synth' } },
  stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'jest-runner' } }] }],
};

function stream(events: Array<{ type: string; data?: unknown; message?: string; code?: string; status?: number }>) {
  return (async function* run() { for (const e of events) yield e; })();
}

function renderModal(over: Record<string, unknown> = {}) {
  const onSubmit = jest.fn<AnyFn>().mockResolvedValue(undefined);
  render(
    <CreatePipelineModal isOpen onClose={jest.fn<AnyFn>()} onSubmit={onSubmit} createLoading={false} createError={null} createSuccess={null} canPublish {...over} />,
  );
  return { onSubmit };
}

beforeEach(() => {
  resetApiMock();
  // The org identity is a cached read; each test sets its own.
  clearQueryCache();
  mockAuthGuard({ can: () => true });
  apiFn('getAIProviders').mockResolvedValue({ success: true, data: { providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'm1', name: 'M1' }] }] } });
  apiFn('getAskProviders').mockResolvedValue({ success: true, data: { providers: [] } });
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
  apiFn('getPipelineIdentity').mockResolvedValue({ success: true, data: { organization: 'acme' } });
});

describe('GitUrlTab inside the create modal', () => {
  it('streams analysis + a missing-plugin proposal, creates only what was confirmed, and submits the result', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'analyzing' },
      { type: 'analyzed', data: { owner: 'acme', repo: 'web', provider: 'github', defaultBranch: 'main', projectType: 'node', languages: { TypeScript: 100 }, frameworks: ['next'], packageManager: 'pnpm', hasDockerfile: false, hasCdkJson: true, description: '' } },
      { type: 'partial', data: { stages: [{}, {}] } },
      { type: 'checking-plugins' },
      { type: 'missing-plugins', data: { existing: ['cdk-synth'], proposed: ['jest-runner', 'lint'], refused: [{ name: 'bad name', error: 'unsafe name' }] } },
      { type: 'done', data: { props: GENERATED, description: 'Generated web pipeline', keywords: ['web', 'node'] } },
    ]));
    apiFn('createMissingPlugins').mockResolvedValue({ success: true, data: { created: ['jest-runner'], existing: [], builds: [{ name: 'jest-runner', requestId: 'r1' }] } });
    const { onSubmit } = renderModal();

    const url = await screen.findByLabelText('Git repository URL');
    const generate = screen.getByRole('button', { name: /Generate from URL/ });
    expect(generate).toBeDisabled();
    fireEvent.change(url, { target: { value: 'https://github.com/acme/web' } });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);

    expect(await screen.findByTestId('missing-plugins-proposal')).toBeInTheDocument();
    expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledWith('https://github.com/acme/web', 'anthropic', 'm1', { apiKey: undefined, repoToken: undefined, signal: expect.any(AbortSignal) });
    expect(screen.getByText('bad name')).toBeInTheDocument();
    expect(apiFn('createMissingPlugins')).not.toHaveBeenCalled();

    // Untick one of the two proposed names, then confirm.
    fireEvent.click(screen.getByText('lint').closest('label')!.querySelector('input')!);
    fireEvent.click(screen.getByRole('button', { name: /Create 1 placeholder plugin$/ }));
    await waitFor(() => expect(apiFn('createMissingPlugins')).toHaveBeenCalledWith(['jest-runner']));
    await waitFor(() => expect(screen.queryByTestId('missing-plugins-proposal')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [props, visibility, desc, keywords] = at(onSubmit.mock.calls, 0);
    expect(props).toMatchObject({ project: 'web', organization: 'acme', stages: GENERATED.stages });
    expect(visibility).toBe('org');
    expect(desc).toBe('Generated web pipeline');
    expect(keywords).toEqual(['web', 'node']);
  });

  it('a generated draft is reported under the draft id the stream issued (discarded when the modal closes unused)', async () => {
    const DRAFT_ID = 'g'.repeat(32);
    apiFn('recordAiDraftOutcome').mockResolvedValue({ success: true });
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'done', data: { props: GENERATED, description: 'd', keywords: [], draftId: DRAFT_ID } },
    ]));
    const view = render(
      <CreatePipelineModal isOpen onClose={jest.fn<AnyFn>()} onSubmit={jest.fn<AnyFn>()} createLoading={false} createError={null} createSuccess={null} canPublish />,
    );
    fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
    const generate = screen.getByRole('button', { name: /Generate from URL/ });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    // The generation settled: its project override is filled in.
    await screen.findByDisplayValue('web');
    view.unmount();
    // The unmount report waits a microtask (StrictMode's simulated unmount must not spend the id).
    await Promise.resolve();
    expect(apiFn('recordAiDraftOutcome')).toHaveBeenCalledWith('pipeline-generate', 'discarded', DRAFT_ID);
  });

  it('Create before generating asks for a generation; a stream error is shown', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([{ type: 'error', data: { message: 'Repository not found' } }]));
    const { onSubmit } = renderModal();
    await screen.findByLabelText('Git repository URL');
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    expect(await screen.findByText('Generate a configuration first using the button above.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/missing' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
    expect(await screen.findByText(/Repository not found|Generation failed/)).toBeInTheDocument();
  });

  it('a generation that ends in an error shows ONE panel: the error, with Regenerate — not also "didn\'t finish"', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'analyzing' },
      { type: 'analyzed', data: { owner: 'dbarnett', repo: 'python-helloworld', provider: 'github', defaultBranch: 'main', projectType: 'python', languages: { Python: 100 }, frameworks: [], packageManager: 'unknown', hasDockerfile: false, hasCdkJson: false, description: '' } },
      { type: 'partial', data: { project: 'python-helloworld' } },
      { type: 'error', message: "The answer from the AI model (qwen2.5:7b) didn't match the pipeline format. Choose a larger or more capable model and try again.", code: 'AI_OUTPUT_INVALID', status: 502 },
    ]));
    renderModal();
    await screen.findByLabelText('Git repository URL');
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/dbarnett/python-helloworld' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));

    const alert = (await screen.findByText(/didn't match the pipeline format/)).closest('[role="alert"]') as HTMLElement;
    expect(within(alert).getByRole('button', { name: 'Regenerate' })).toBeInTheDocument();
    expect(screen.queryByText(/Generation didn.t finish/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Regenerate' })).toHaveLength(1);

    // Regenerate runs the generation again.
    fireEvent.click(within(alert).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
  });

  it('a stream that ends with neither a result nor an error keeps the "didn\'t finish" panel', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([{ type: 'analyzing' }, { type: 'partial', data: { project: 'x' } }]));
    renderModal();
    await screen.findByLabelText('Git repository URL');
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
    expect(await screen.findByText(/Generation didn.t finish/)).toBeInTheDocument();
  });

  it('auto-generates from an initial URL once the providers have loaded', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([{ type: 'done', data: { props: GENERATED } }]));
    renderModal({ initialGitUrl: 'https://github.com/acme/web' });
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Git repository URL')).toHaveValue('https://github.com/acme/web');
  });

  it('a refused placeholder creation is reported and the proposal stays', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'missing-plugins', data: { existing: [], proposed: ['lint'], refused: [] } },
      { type: 'done', data: { props: GENERATED } },
    ]));
    apiFn('createMissingPlugins').mockRejectedValue(new Error('plugin quota reached'));
    renderModal({ initialGitUrl: 'https://github.com/acme/web' });
    fireEvent.click(await screen.findByRole('button', { name: /Create 1 placeholder plugin$/ }));
    expect(await screen.findByText(/plugin quota reached/)).toBeInTheDocument();
    expect(screen.getByTestId('missing-plugins-proposal')).toBeInTheDocument();
  });
});

describe('GitUrlTab default provider: Local model, routed by a live check of the Ask agent', () => {
  const LOCAL = { id: 'openai-compatible', name: 'Local model (OpenAI-compatible)', models: [{ id: 'qwen', name: 'Qwen 2.5 7B Instruct' }] };

  beforeEach(() => {
    apiFn('getAIProviders').mockResolvedValue({ success: true, data: { providers: [LOCAL] } });
    apiFn('getAskProviders').mockResolvedValue({ success: true, data: { providers: [LOCAL] } });
  });

  it('routes Local model via the Ask agent when its model answers', async () => {
    apiFn('getAskAvailability').mockResolvedValue({ success: true, data: { available: true } });
    renderModal();
    await waitFor(() => expect(screen.getByLabelText('Provider')).toHaveValue('ask-agent'));
    expect(apiFn('getAskAvailability')).toHaveBeenCalledWith({ probe: true, provider: 'openai-compatible' });
    expect(screen.getByRole('option', { name: 'Local model — default' })).toBeInTheDocument();
    expect(screen.queryByText(/not responding/)).not.toBeInTheDocument();
  });

  it('routes Local model straight to the local provider, with no warning, when the Ask agent\'s model is not responding', async () => {
    apiFn('getAskAvailability').mockResolvedValue({
      success: true,
      data: { available: false, reason: 'unreachable', message: 'The Ask assistant\'s self-hosted model is not responding.' },
    });
    renderModal();
    await waitFor(() => expect(screen.getByLabelText('Provider')).toHaveValue('openai-compatible'));
    expect(screen.getByRole('option', { name: 'Local model — default' })).toBeInTheDocument();
    expect(screen.queryByText(/not responding/)).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Ask agent/ })).not.toBeInTheDocument();
  });

  it('routes straight to the local provider when the check itself fails', async () => {
    apiFn('getAskAvailability').mockRejectedValue(new Error('network'));
    renderModal();
    await waitFor(() => expect(screen.getByLabelText('Provider')).toHaveValue('openai-compatible'));
    expect(screen.queryByText(/Could not confirm/)).not.toBeInTheDocument();
  });

  it('warns, and selects another provider, when the check fails and no local provider is configured', async () => {
    apiFn('getAIProviders').mockResolvedValue({ success: true, data: { providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'm1', name: 'M1' }] }] } });
    apiFn('getAskAvailability').mockRejectedValue(new Error('network'));
    renderModal();
    await waitFor(() => expect(screen.getByLabelText('Provider')).toHaveValue('anthropic'));
    expect(screen.getByText(/Could not confirm the local model is available/)).toBeInTheDocument();
  });

});

describe('GitUrlTab: the organization is the org identity; a generated config without a project asks for it on Create', () => {
  const generateWith = async (props: Record<string, unknown>, url = 'https://github.com/acme/axum_rust.git') => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'analyzed', data: { owner: 'acme', repo: 'axum_rust', provider: 'github', defaultBranch: 'main', projectType: 'rust', languages: { Rust: 100 }, frameworks: ['axum'], packageManager: 'cargo', hasDockerfile: true, hasCdkJson: false, description: '' } },
      { type: 'done', data: { props, description: 'd', keywords: [] } },
    ]));
    const out = renderModal();
    fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: url } });
    const generate = screen.getByRole('button', { name: /Generate from URL/ });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await screen.findByRole('button', { name: 'Edit JSON' });
    return out;
  };
  const dialog = () => screen.getByRole('dialog', { name: 'Name the pipeline' });

  beforeEach(() => {
    apiFn('getPipelineIdentity').mockResolvedValue({ success: true, data: { organization: 'acme-frontend' } });
  });

  it('shows the identity read-only in the review and submits it, whatever the generation said', async () => {
    const { onSubmit } = await generateWith({ ...GENERATED, organization: 'neubig' });
    const org = await screen.findByDisplayValue('acme-frontend');
    expect(org).toHaveAttribute('readonly');
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ project: 'web', organization: 'acme-frontend' });
    expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument();
  });

  it('no project: asks on Create with the repository name filled in and the organization read-only, and creates with it', async () => {
    const { onSubmit } = await generateWith({ ...GENERATED, project: '', organization: '' });

    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await screen.findByRole('dialog', { name: 'Name the pipeline' });
    expect(dialog()).toHaveTextContent('The generated configuration has no project name.');
    expect(screen.getByLabelText('Project name')).toHaveValue('axum_rust');
    const org = within(dialog()).getByLabelText('Organization');
    expect(org).toHaveValue('acme-frontend');
    expect(org).toHaveAttribute('readonly');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'axum-api' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ project: 'axum-api', organization: 'acme-frontend' });
    expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument();
    // The review field shows what it was created with.
    expect(screen.getByDisplayValue('axum-api')).toBeInTheDocument();
  });

  it('only the organization blank: creates without asking, with the identity', async () => {
    const { onSubmit } = await generateWith({ ...GENERATED, project: 'web', organization: '  ' });
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(at(onSubmit.mock.calls, 0)?.[0]).toMatchObject({ project: 'web', organization: 'acme-frontend' }));
    expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument();
  });

  it('the prompt checks the project as it is typed and refuses an empty or invalid one; Cancel creates nothing', async () => {
    const { onSubmit } = await generateWith({ ...GENERATED, project: '', organization: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await screen.findByRole('dialog', { name: 'Name the pipeline' });
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'my app' } });
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(/letters, digits, hyphens/);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Create' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'a'.repeat(80) } });
    // acme-frontend (13) + the fixed parts leave 100 - 13 - 1 - 9 = 77 characters.
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(/at most 77 characters/);
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: '' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Create' }));
    expect(await within(dialog()).findByText('Project is required')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('an invalid project in the review blocks Create', async () => {
    const { onSubmit } = await generateWith(GENERATED);
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'web/app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    expect(await screen.findAllByText(/Project must start with a letter or digit/)).not.toHaveLength(0);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('the tab closing while the prompt is open settles the pending Create as a cancel', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'done', data: { props: { ...GENERATED, project: '', organization: '' }, description: 'd', keywords: [] } },
    ]));
    const ref = createRef<GitUrlTabRef>();
    const view = render(<GitUrlTab ref={ref} initialUrl="https://github.com/acme/web" autoGenerate />);
    await screen.findByRole('button', { name: 'Edit JSON' });
    let pending!: Promise<unknown>;
    act(() => { pending = ref.current!.getPropsForCreate(); });
    await screen.findByRole('dialog', { name: 'Name the pipeline' });
    view.unmount();
    await expect(pending).resolves.toBeNull();
  });
});

describe('repoNameFromGitUrl (the default project name)', () => {
  it.each([
    ['https://github.com/acme/axum_rust', 'axum_rust'],
    ['https://github.com/acme/axum_rust.git', 'axum_rust'],
    ['https://gitlab.example.com/group/sub/app/', 'app'],
    ['git@github.com:acme/web.git', 'web'],
    ['https://github.com/acme/web?tab=readme#top', 'web'],
    ['https://github.com', ''],
    ['', ''],
  ])('%s → %s', (url, name) => {
    expect(repoNameFromGitUrl(url)).toBe(name);
  });
});

describe('the stored-token read and the "Deploy with" runner', () => {
  const notAccessible = { type: 'error', code: 'REPOSITORY_NOT_ACCESSIBLE', message: 'private', details: { storedToken: { available: true } } };
  const lastOpts = () => at(apiFn('streamPipelineFromUrl').mock.calls, -1)[3] as Record<string, unknown>;
  const generateAgain = () => fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
  const target = { runnerId: '0f1e2d3c-4b5a-4968-8776-655443322110', region: 'us-west-2', label: 'prod · us-west-2', runnerLabel: 'prod', runnerSecondary: null };

  it('a stored-token read is sent through the runner and region chosen under "Deploy with"', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([notAccessible as never]));
    render(<GitUrlTab initialUrl="https://github.com/acme/web" autoGenerate deployTarget={target} />);
    expect(await screen.findByRole('radio', { name: /stored GitHub token/ })).toBeChecked();
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'stored_token', runnerId: target.runnerId, region: 'us-west-2' }));
  });

  it('several runners and none chosen: says so by the stored-token choice, which stays — and Generate again sends the runner once one is chosen', async () => {
    apiFn('streamPipelineFromUrl')
      .mockImplementationOnce(() => stream([notAccessible as never]))
      .mockImplementationOnce(() => stream([{ type: 'error', code: 'REPOSITORY_STORED_TOKEN_UNAVAILABLE', message: 'Several pipeline runners could read with the stored GitHub token', details: { reason: 'runner_choice_required' } } as never]));
    const view = render(<GitUrlTab initialUrl="https://github.com/acme/web" autoGenerate />);
    await screen.findByRole('radio', { name: /stored GitHub token/ });
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('stored-token-choose-runner')).toHaveTextContent(/Several pipeline runners can read it/);
    expect(screen.getByRole('radio', { name: /stored GitHub token/ })).toBeChecked();
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([notAccessible as never]));
    view.rerender(<GitUrlTab initialUrl="https://github.com/acme/web" autoGenerate deployTarget={target} />);
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(3));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'stored_token', runnerId: target.runnerId }));
  });
});

describe('reading through a CodeConnections connection', () => {
  const ARN = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/a';
  const lastOpts = () => at(apiFn('streamPipelineFromUrl').mock.calls, -1)[3] as Record<string, unknown>;
  const generateAgain = () => fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
  const options = (connections: unknown[]) => ({
    success: true,
    data: { available: true, runnerId: 'r1', region: 'eu-west-2', runnerAccountId: '123456789012', connections, githubToken: null, truncated: false, lastUsedConnectionArn: null },
  });
  const gitlab = { arn: ARN, name: 'acme-gitlab', providerType: 'GitLab', status: 'AVAILABLE' };
  const notAccessible = { type: 'error', code: 'REPOSITORY_NOT_ACCESSIBLE', message: 'private' };

  it('a private GitLab repository: the connection is the default choice, and Generate again reads through it', async () => {
    apiFn('getSourceOptions').mockResolvedValue(options([gitlab]));
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([notAccessible as never]));
    render(<GitUrlTab initialUrl="https://gitlab.com/acme/web" autoGenerate />);
    // Chosen once the account's connections are known.
    const radio = await screen.findByRole('radio', { name: /CodeConnections connection/ });
    await waitFor(() => expect(radio).toBeChecked());
    expect(apiFn('getSourceOptions')).toHaveBeenCalledWith({ gitUrl: 'https://gitlab.com/acme/web' }, expect.anything());
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'connection', connectionArn: ARN }));
  });

  it('shows the clone\'s progress, with Cancel', async () => {
    apiFn('getSourceOptions').mockResolvedValue(options([gitlab]));
    let release: () => void = () => {};
    apiFn('streamPipelineFromUrl')
      .mockImplementationOnce(() => stream([notAccessible as never]))
      .mockImplementationOnce(({ signal }: never) => (async function* run() {
        yield { type: 'analyzing' };
        yield { type: 'inspecting', data: { state: 'running' } };
        await new Promise<void>((resolve) => { release = resolve; (signal as unknown as AbortSignal | undefined)?.addEventListener('abort', () => resolve()); });
      })() as never);
    render(<GitUrlTab initialUrl="https://gitlab.com/acme/web" autoGenerate />);
    await screen.findByRole('radio', { name: /CodeConnections connection/ });
    generateAgain();
    expect(await screen.findByText('Reading the repository through the connection… (about a minute)')).toBeInTheDocument();
    expect(screen.getByText(/Cloning in your AWS account/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    release();
    await waitFor(() => expect(screen.queryByText('Reading the repository through the connection… (about a minute)')).not.toBeInTheDocument());
  });

  it('a read that fails says why, and the question stays', async () => {
    apiFn('getSourceOptions').mockResolvedValue(options([gitlab]));
    apiFn('streamPipelineFromUrl')
      .mockImplementationOnce(() => stream([notAccessible as never]))
      .mockImplementationOnce(() => stream([{ type: 'error', code: 'REPOSITORY_CONNECTION_READ_FAILED', message: "The connection couldn't clone the repository.", details: { reason: 'clone_failed' } } as never]));
    render(<GitUrlTab initialUrl="https://gitlab.com/acme/web" autoGenerate />);
    await screen.findByRole('radio', { name: /CodeConnections connection/ });
    generateAgain();
    expect(await screen.findByTestId('connection-read-problem')).toHaveTextContent("The connection couldn't clone the repository.");
    expect(screen.getByRole('radio', { name: /CodeConnections connection/ })).toBeChecked();
  });

  it('a self-hosted server read from its URL alone is asked about once its draft is in', async () => {
    apiFn('getSourceOptions').mockResolvedValue(options([{ ...gitlab, providerType: 'GitLabSelfManaged', hostEndpoint: 'https://git.acme.dev' }]));
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'analyzing' },
      { type: 'analyzed', data: { owner: 'acme', repo: 'web', provider: 'unknown', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: false, visibility: 'unknown', filesRead: [], projectType: 'unknown', languages: {}, frameworks: [], packageManager: 'unknown', hasDockerfile: false, hasCdkJson: false, description: '' } },
      { type: 'done', data: { props: GENERATED } },
    ]));
    render(<GitUrlTab initialUrl="https://git.acme.dev/acme/web" autoGenerate />);
    expect(await screen.findByRole('radiogroup', { name: "This server can't be read directly. How should it be read?" })).toBeInTheDocument();
    const radio = await screen.findByRole('radio', { name: /CodeConnections connection/ });
    await waitFor(() => expect(radio).toBeChecked());
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'connection', connectionArn: ARN }));
  });
});
