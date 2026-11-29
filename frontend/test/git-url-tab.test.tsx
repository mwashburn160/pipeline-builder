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
 *  - a generated config with no project or organization asks for them on
 *    Create (defaults: the repository's name, the org's name) before anything
 *    is created — registering and the pipeline runner need both;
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

function stream(events: Array<{ type: string; data?: unknown }>) {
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
  mockAuthGuard({ can: () => true });
  apiFn('getAIProviders').mockResolvedValue({ success: true, data: { providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'm1', name: 'M1' }] }] } });
  apiFn('getAskProviders').mockResolvedValue({ success: true, data: { providers: [] } });
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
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
    expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledWith('https://github.com/acme/web', 'anthropic', 'm1', undefined, undefined);
    expect(screen.getByText('bad name')).toBeInTheDocument();
    expect(apiFn('createMissingPlugins')).not.toHaveBeenCalled();

    // Untick one of the two proposed names, then confirm.
    fireEvent.click(screen.getByText('lint').closest('label')!.querySelector('input')!);
    fireEvent.click(screen.getByRole('button', { name: /Create 1 placeholder plugin$/ }));
    await waitFor(() => expect(apiFn('createMissingPlugins')).toHaveBeenCalledWith(['jest-runner']));
    await waitFor(() => expect(screen.queryByTestId('missing-plugins-proposal')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Create$/ }));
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
    fireEvent.click(screen.getByRole('button', { name: /^Create$/ }));
    expect(await screen.findByText('Generate a configuration first using the button below.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/missing' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
    expect(await screen.findByText(/Repository not found|Generation failed/)).toBeInTheDocument();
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

describe('GitUrlTab: a generated config without a project or organization asks for them on Create', () => {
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
    await screen.findByText('Ready to submit');
    return out;
  };

  it('both blank: asks on Create with the repository and org names filled in, and creates with what was entered', async () => {
    mockAuthGuard({ can: () => true, user: { id: 'u1', organizationId: 'org-1', organizationName: 'system' } });
    const { onSubmit } = await generateWith({ ...GENERATED, project: '', organization: '' });

    fireEvent.click(screen.getByRole('button', { name: /^Create$/ }));
    const prompt = await screen.findByRole('dialog', { name: 'Name the pipeline' });
    expect(prompt).toHaveTextContent('The generated configuration has no project name or organization.');
    expect(screen.getByLabelText('Project name')).toHaveValue('axum_rust');
    expect(within(screen.getByRole('dialog', { name: 'Name the pipeline' })).getByLabelText('Organization')).toHaveValue('system');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'axum-api' } });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Name the pipeline' })).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ project: 'axum-api', organization: 'system' });
    expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument();
    // The review fields show what it was created with.
    expect(screen.getByDisplayValue('axum-api')).toBeInTheDocument();
  });

  it('only the organization blank: asks for it, keeping the generated project', async () => {
    mockAuthGuard({ can: () => true, user: { id: 'u1', organizationId: 'org-1', organizationName: 'system' } });
    const { onSubmit } = await generateWith({ ...GENERATED, project: 'web', organization: '  ' });
    fireEvent.click(screen.getByRole('button', { name: /^Create$/ }));
    expect(await screen.findByText(/The generated configuration has no organization\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Project name')).toHaveValue('web');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Name the pipeline' })).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(at(onSubmit.mock.calls, 0)?.[0]).toMatchObject({ project: 'web', organization: 'system' }));
  });

  it('a name left empty is refused in the prompt; Cancel creates nothing', async () => {
    mockAuthGuard({ can: () => true, user: { id: 'u1', organizationId: 'org-1' } });
    const { onSubmit } = await generateWith({ ...GENERATED, project: '', organization: '' });
    fireEvent.click(screen.getByRole('button', { name: /^Create$/ }));
    await screen.findByRole('dialog', { name: 'Name the pipeline' });
    // No org name on the session: the field opens empty.
    expect(within(screen.getByRole('dialog', { name: 'Name the pipeline' })).getByLabelText('Organization')).toHaveValue('');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Name the pipeline' })).getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter both a project name and an organization.')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Name the pipeline' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('the tab closing while the prompt is open settles the pending Create as a cancel', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'done', data: { props: { ...GENERATED, project: '', organization: '' }, description: 'd', keywords: [] } },
    ]));
    const ref = createRef<GitUrlTabRef>();
    const view = render(<GitUrlTab ref={ref} initialUrl="https://github.com/acme/web" autoGenerate />);
    await screen.findByText('Ready to submit');
    let pending!: Promise<unknown>;
    act(() => { pending = ref.current!.getPropsForCreate(); });
    await screen.findByRole('dialog', { name: 'Name the pipeline' });
    view.unmount();
    await expect(pending).resolves.toBeNull();
  });

  it('both set: creates without asking', async () => {
    const { onSubmit } = await generateWith(GENERATED);
    fireEvent.click(screen.getByRole('button', { name: /^Create$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Name the pipeline' })).not.toBeInTheDocument();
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
