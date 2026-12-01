// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate-from-Git → review → create, through the REAL CreatePipelineModal
 * (only `@/lib/api` mocked):
 *  - the review's Source connection (codestar drafts), Branch and Run on push
 *    patch the submitted source; a changed subdirectory regenerates with it;
 *  - one automatic Check (POST /pipelines/validate) replaces Preview
 *    Compliance: its problems, the generator's warnings and a taken slot are
 *    shown, and Create waits while the check says the create would be refused
 *    (or the draft references plugins the org lacks);
 *  - every tab stays mounted: a generated draft survives a tab switch, and
 *    Cancel asks before discarding it;
 *  - a run that ends without `done` keeps no partial preview;
 *  - a private repository opens the token field; auto-generate waits for a
 *    quota that allows it;
 *  - Edit JSON moves the draft into Upload; Refine sends it as previousConfig;
 *  - the initial tab is the caller's.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { GIT_URL_CREDENTIALS_MESSAGE } from '@pipeline-builder/api-core/pipeline-source';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { clearQueryCache } from '@/lib/query-cache';
import { at } from './helpers/at';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: true, isLoaded: true, label: 'AI', description: '', unlocks: '', upsellHref: '/', reason: '' }),
}));

jest.mock('@/components/pipeline/DeployPipelinePanel', () => ({
  __esModule: true,
  DeployPipelinePanel: ({ pipelineId, sourceProvider }: { pipelineId: string; sourceProvider?: string }) => <p>deploy-panel:{pipelineId}:{sourceProvider ?? 'none'}</p>,
}));

import CreatePipelineModal from '@/components/pipeline/CreatePipelineModal';

const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333';
const GENERATED = {
  project: 'web', organization: 'acme',
  synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
  stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'jest-runner' } }] }],
};
const ANALYZED = {
  owner: 'acme', repo: 'web', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: true,
  filesRead: ['package.json', '.github/workflows/ci.yml'], projectType: 'nodejs', languages: {}, frameworks: [], packageManager: 'pnpm',
  hasDockerfile: false, hasCdkJson: false, description: '',
};
const VALID = { valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [{ stageName: 'Test', steps: [{ plugin: 'jest-runner', version: 'latest', position: 'pre' }] }], plugins: ['jest-runner@latest'], iam: { roleType: 'default', callerSupplied: false } } };

function stream(events: Array<{ type: string; data?: unknown; message?: string; code?: string }>) {
  return (async function* run() { for (const e of events) yield e; })();
}

function renderModal(over: Record<string, unknown> = {}) {
  const onSubmit = jest.fn<AnyFn>().mockResolvedValue(undefined);
  const onClose = jest.fn<AnyFn>();
  render(<CreatePipelineModal isOpen onClose={onClose} onSubmit={onSubmit} createLoading={false} createError={null} createSuccess={null} canPublish {...over} />);
  return { onSubmit, onClose };
}

async function generate(events: Array<{ type: string; data?: unknown; message?: string; code?: string }> = [
  { type: 'analyzed', data: ANALYZED },
  { type: 'done', data: { props: GENERATED, description: 'd', keywords: [], validationWarnings: ['Stage plugin "lint" not found in available plugins'] } },
], url = 'https://github.com/acme/web') {
  apiFn('streamPipelineFromUrl').mockImplementation(() => stream(events));
  const handles = renderModal();
  fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: url } });
  const button = screen.getByRole('button', { name: /Generate from URL/ });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return handles;
}

beforeEach(() => {
  resetApiMock();
  clearQueryCache();
  mockAuthGuard({ can: () => true });
  apiFn('getAIProviders').mockResolvedValue({ success: true, data: { providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'm1', name: 'M1' }] }] } });
  apiFn('getAskProviders').mockResolvedValue({ success: true, data: { providers: [] } });
  apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
  apiFn('getPipelineIdentity').mockResolvedValue({ success: true, data: { organization: 'acme' } });
  apiFn('validatePipeline').mockResolvedValue({ success: true, data: VALID });
  // No runner to list connections: the review's Source connection is the paste field.
  apiFn('getSourceOptions').mockResolvedValue({ success: true, data: { available: false, reason: 'no_runner' } });
});

describe('the Git URL review', () => {
  it('asks for the source connection and submits the chosen one, branch and trigger', async () => {
    const { onSubmit } = await generate();
    const connection = await screen.findByLabelText(/Source connection/);
    expect(screen.getAllByText(/a codestar source needs connectionArn/).length).toBeGreaterThan(0);
    fireEvent.change(connection, { target: { value: ARN } });
    fireEvent.change(screen.getByLabelText('Branch'), { target: { value: 'develop' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Run on push' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({
      synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'develop', trigger: 'NONE', connectionArn: ARN } } },
    });
  });

  it('lists the account\'s connections, and creates with the one picked', async () => {
    apiFn('getSourceOptions').mockResolvedValue({ success: true, data: {
      available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: '123456789012', truncated: false, lastUsedConnectionArn: null,
      connections: [{ arn: ARN, name: 'acme-github', providerType: 'GitHub', status: 'AVAILABLE' }, { arn: `${ARN}0`, name: 'other', providerType: 'GitHub', status: 'AVAILABLE' }],
      githubToken: null,
    } });
    const { onSubmit } = await generate();
    const select = await screen.findByRole('combobox', { name: /Source connection/ });
    expect(apiFn('getSourceOptions')).toHaveBeenCalledWith({ gitUrl: 'https://github.com/acme/web' }, expect.anything());
    fireEvent.change(select, { target: { value: ARN } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ synth: { source: { type: 'codestar', options: { connectionArn: ARN } } } });
  });

  it('a repository whose owner has its own stored token reads with it: a token-less GitHub source, no connection', async () => {
    apiFn('getSourceOptions').mockResolvedValue({ success: true, data: {
      available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: '123456789012', truncated: false, lastUsedConnectionArn: null,
      connections: [{ arn: ARN, name: 'acme-github', providerType: 'GitHub', status: 'AVAILABLE' }],
      githubToken: { secretName: 'pipeline-builder/o1/github-token/acme', scope: 'owner', lastChangedDate: null },
    } });
    const { onSubmit } = await generate();
    const select = await screen.findByRole('combobox', { name: /Source connection/ });
    await waitFor(() => expect(select).toHaveValue('__github_token__'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect((at(onSubmit.mock.calls, 0)[0] as { synth: { source: unknown } }).synth.source)
      .toEqual({ type: 'github', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } });
  });

  it('a changed subdirectory regenerates with the branch, directory, trigger and connection', async () => {
    await generate();
    fireEvent.change(await screen.findByLabelText('Subdirectory'), { target: { value: 'services/api' } });
    fireEvent.change(screen.getByLabelText(/Source connection/), { target: { value: ARN } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate with these' }));
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(at(apiFn('streamPipelineFromUrl').mock.calls, 1)).toEqual(['https://github.com/acme/web', 'anthropic', 'm1', expect.objectContaining({
      branch: 'main', subdirectory: 'services/api', runOnPush: true, connectionArn: ARN,
    })]);
  });

  it('the Source connection follows the repository the draft was generated for, not the URL being edited', async () => {
    await generate();
    await waitFor(() => expect(apiFn('getSourceOptions')).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://gitlab.com/other/app' } });
    await new Promise((r) => setTimeout(r, 600));
    for (const [q] of apiFn('getSourceOptions').mock.calls as Array<[{ gitUrl: string }]>) expect(q.gitUrl).toBe('https://github.com/acme/web');
  });

  it('a URL with credentials in it is refused inline, and Generate stays off', async () => {
    renderModal();
    const field = await screen.findByLabelText('Git repository URL');
    fireEvent.change(field, { target: { value: 'https://me:ghp_secret@github.com/acme/web' } });
    expect(screen.getByText(GIT_URL_CREDENTIALS_MESSAGE)).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeDisabled();
    expect(apiFn('streamPipelineFromUrl')).not.toHaveBeenCalled();
  });

  it('refuses an unsafe subdirectory inline', async () => {
    await generate();
    fireEvent.change(await screen.findByLabelText('Subdirectory'), { target: { value: '../etc' } });
    expect(await screen.findByText(/no "\.\."/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Regenerate with these' })).toBeDisabled();
  });

  it('lists the files the generator read', async () => {
    await generate();
    expect(await screen.findByText(/package\.json, \.github\/workflows\/ci\.yml/)).toBeInTheDocument();
  });

  it('says a self-hosted host is not inspected', async () => {
    expect.assertions(1);
    renderModal();
    expect(await screen.findByText(/self-hosted.*not inspected/i)).toBeInTheDocument();
  });
});

describe('the automatic Check', () => {
  it('validates the draft once it settles, shows the generator\'s warnings, and has no Preview Compliance button', async () => {
    await generate();
    await waitFor(() => expect(apiFn('validatePipeline')).toHaveBeenCalled());
    expect(at(apiFn('validatePipeline').mock.calls, 0)[0]).toMatchObject({ project: 'web', props: expect.objectContaining({ project: 'web' }), visibility: 'org' });
    expect(await screen.findByText(/Generator: Stage plugin "lint" not found/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Preview Compliance/ })).not.toBeInTheDocument();
  });

  it('blocks the create split button (both halves) while the check says the create would be refused', async () => {
    apiFn('validatePipeline').mockResolvedValue({ success: true, data: { ...VALID, valid: false, problems: [{ stage: 'compliance', message: 'Public repos are blocked' }] } });
    const { onSubmit } = await generate();
    expect(await screen.findByText('Public repos are blocked')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create only' })).toBeDisabled();
    // The split button's ▾ half (whose menu holds Create and deploy) is blocked with it.
    expect(screen.getByRole('button', { name: 'More create options' })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('a taken slot reads as a person can act on, links the existing pipeline, and blocks Create', async () => {
    apiFn('validatePipeline').mockResolvedValue({ success: true, data: { ...VALID, slot: { taken: true, pipelineId: 'p-9', pipelineName: 'acme-web-pipeline', deleted: false }, warnings: [{ stage: 'name', message: 'x', details: { code: 'PIPELINE_ALREADY_EXISTS', pipelineId: 'p-9' } }] } });
    await generate();
    const slot = await screen.findByTestId('slot-status');
    expect(slot).toHaveTextContent('A pipeline for web already exists');
    expect(within(slot).getByRole('link', { name: 'Open it' })).toHaveAttribute('href', '/dashboard/pipelines/p-9');
    fireEvent.click(within(slot).getByRole('button', { name: 'Use a different project name' }));
    expect(screen.getByLabelText('Project')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Create only' })).toBeDisabled();
  });

  it('missing plugins block Create until they are created or swapped', async () => {
    await generate([
      { type: 'missing-plugins', data: { existing: [], proposed: ['jest-runner'], refused: [] } },
      { type: 'done', data: { props: GENERATED } },
    ]);
    expect(await screen.findByText(/jest-runner.*doesn't exist/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeDisabled());
  });
});

describe('the draft survives', () => {
  it('a tab switch keeps the generated draft; Cancel then asks before discarding it', async () => {
    const { onClose } = await generate();
    await screen.findByLabelText(/Source connection/);
    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Git URL' }));
    expect(screen.getByLabelText('Project')).toHaveValue('web');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a run that does not finish', () => {
  it('keeps no partial preview and offers Regenerate', async () => {
    await generate([{ type: 'partial', data: { project: 'half' } }]);
    expect(await screen.findByText(/Generation didn't finish/)).toBeInTheDocument();
    expect(screen.queryByText(/"half"/)).not.toBeInTheDocument();
    expect(screen.queryByText('Ready to submit')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
  });
});

describe('a private repository', () => {
  const notAccessible = (storedToken?: Record<string, unknown>) => [{
    type: 'error', code: 'REPOSITORY_NOT_ACCESSIBLE', message: 'This repository is private or doesn\'t exist — add an access token and Generate again.',
    ...(storedToken ? { details: { storedToken } } : {}),
  }];
  const generateAgain = () => fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
  const lastOpts = () => at(apiFn('streamPipelineFromUrl').mock.calls, -1)[3] as Record<string, unknown>;

  it('asks how to read it, the stored token first when a runner can read with it, and generates with that choice', async () => {
    await generate(notAccessible({ available: true }));
    const stored = await screen.findByRole('radio', { name: 'Use the stored GitHub token (read in your AWS account)' });
    expect(stored).toBeChecked();
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'stored_token' }));
    expect(lastOpts().repoToken).toBeUndefined();
  });

  it('generates without inspecting, or with a pasted token — and the choice stays while it retries', async () => {
    await generate(notAccessible());
    expect(screen.queryByRole('radio', { name: /stored GitHub token/ })).not.toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: 'Paste a token for this one inspection' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Generate without inspecting (less accurate)' }));
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'skip' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Paste a token for this one inspection' }));
    fireEvent.change(screen.getByLabelText('Personal access token'), { target: { value: 'ghp_x' } });
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(3));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoToken: 'ghp_x' }));
    expect(lastOpts()).not.toHaveProperty('repoRead');
  });

  it('a stored-token read that fails falls back to pasting a token — never a choice that is no longer offered', async () => {
    apiFn('streamPipelineFromUrl')
      .mockImplementationOnce(() => stream(notAccessible({ available: true })))
      .mockImplementationOnce(() => stream(notAccessible()));
    renderModal();
    fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeEnabled());
    generateAgain();
    expect(await screen.findByRole('radio', { name: /stored GitHub token/ })).toBeChecked();
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('radio', { name: /stored GitHub token/ })).not.toBeInTheDocument());
    expect(screen.getByRole('radio', { name: 'Paste a token for this one inspection' })).toBeChecked();
    expect(screen.getByLabelText('Personal access token')).toBeInTheDocument();
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream(notAccessible()));
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(3));
    expect(lastOpts()).not.toHaveProperty('repoRead');
  });

  it('the Git host\'s request limit asks how to read it too — with the server\'s reason, not "private"', async () => {
    const limited = 'GitHub\'s limit on repository reads is used up for now. It resets at 2026-12-01 13:00 UTC. Add an access token (it raises the limit), or try again later.';
    await generate([{ type: 'error', code: 'REPOSITORY_RATE_LIMITED', message: limited, details: { storedToken: { available: true }, resetAt: '2026-12-01T13:00:00.000Z' } } as never]);
    expect(await screen.findByText('The Git host\'s limit on anonymous reads is used up. How should it be read?')).toBeInTheDocument();
    expect(screen.queryByText(/This repository is private/)).not.toBeInTheDocument();
    expect(screen.getAllByText(limited).length).toBeGreaterThan(0);
    expect(screen.getByRole('radio', { name: /stored GitHub token/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Generate without inspecting (less accurate)' })).toBeInTheDocument();
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts()).toEqual(expect.objectContaining({ repoRead: 'stored_token' }));
  });

  it('a platform rate limit is just an error — no read prompt, even once the analysis has started', async () => {
    await generate([{ type: 'analyzing' }, { type: 'error', code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' } as never]);
    expect(await screen.findByText('Too many requests')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Paste a token/ })).not.toBeInTheDocument();
  });

  it('a moved repository says to use its current URL — no read prompt', async () => {
    const moved = 'This repository was renamed or moved — use its current URL and Generate again.';
    await generate([{ type: 'analyzing' }, { type: 'error', code: 'REPOSITORY_MOVED', message: moved } as never]);
    expect(await screen.findByText(moved)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Paste a token/ })).not.toBeInTheDocument();
  });

  it('a pasted token never follows the URL to another Git host', async () => {
    await generate(notAccessible());
    fireEvent.change(await screen.findByLabelText('Personal access token'), { target: { value: 'ghp_x' } });
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/other' } });
    expect(screen.getByLabelText('Personal access token')).toHaveValue('ghp_x');
    fireEvent.change(screen.getByLabelText('Git repository URL'), { target: { value: 'https://gitlab.com/acme/web' } });
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream(notAccessible()));
    generateAgain();
    await waitFor(() => expect(apiFn('streamPipelineFromUrl')).toHaveBeenCalledTimes(2));
    expect(lastOpts().repoToken).toBeUndefined();
  });

  it('auto-generate waits when the AI quota is used up', async () => {
    apiFn('getOwnQuotas').mockResolvedValue({ success: true, data: { quota: { quotas: { aiCalls: { used: 5, limit: 5, remaining: 0, unlimited: false } } } } });
    renderModal({ initialGitUrl: 'https://github.com/acme/web' });
    await screen.findByLabelText('Git repository URL');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(apiFn('streamPipelineFromUrl')).not.toHaveBeenCalled();
  });
});

describe('Edit JSON and Refine', () => {
  it('Edit JSON moves the draft (with its review edits) into the Upload tab', async () => {
    await generate();
    fireEvent.change(await screen.findByLabelText(/Source connection/), { target: { value: ARN } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit JSON' }));
    const editor = await screen.findByLabelText(/Pipeline Props \(JSON\)/);
    expect((editor as HTMLTextAreaElement).value).toContain(ARN);
    expect(screen.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
  });

  it('Refine streams the instruction with the current draft as previousConfig, keeping the review\'s source edits', async () => {
    const { onSubmit } = await generate();
    fireEvent.change(await screen.findByLabelText(/Source connection/), { target: { value: ARN } });
    apiFn('streamPipelineFromPrompt').mockImplementation(() => stream([{ type: 'done', data: { props: { ...GENERATED, stages: [] } } }]));
    fireEvent.change(screen.getByLabelText('Refine'), { target: { value: 'drop the test stage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    await waitFor(() => expect(apiFn('streamPipelineFromPrompt')).toHaveBeenCalledTimes(1));
    const [prompt, provider, model, opts] = at(apiFn('streamPipelineFromPrompt').mock.calls, 0) as [string, string, string, { previousConfig: Record<string, unknown> }];
    expect([prompt, provider, model]).toEqual(['drop the test stage', 'anthropic', 'm1']);
    expect(opts.previousConfig).toMatchObject({ project: 'web', synth: { source: { options: { connectionArn: ARN } } } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(at(onSubmit.mock.calls, 0)[0]).toMatchObject({ stages: [], synth: { source: { options: { connectionArn: ARN } } } });
  });

  it('a refined draft is tracked under its own draft id (reported when a later refinement replaces it)', async () => {
    await generate();
    const refineTo = async (draftId: string, instruction: string) => {
      apiFn('streamPipelineFromPrompt').mockImplementation(() => stream([{ type: 'done', data: { props: { ...GENERATED, stages: [] }, draftId } }]));
      fireEvent.change(await screen.findByLabelText('Refine'), { target: { value: instruction } });
      fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    };
    await refineTo('draft-refined', 'drop the test stage');
    await refineTo('draft-refined-2', 'add a lint stage');
    await waitFor(() => expect(apiFn('recordAiDraftOutcome')).toHaveBeenCalledWith('pipeline-generate', 'discarded', 'draft-refined'));
  });
});

describe('after the create', () => {
  it('tells the deploy step which Git provider the repository is on (a CodeConnections source does not say)', async () => {
    apiFn('streamPipelineFromUrl').mockImplementation(() => stream([
      { type: 'analyzed', data: ANALYZED },
      { type: 'done', data: { props: GENERATED } },
    ]));
    const onSubmit = jest.fn<AnyFn>().mockResolvedValue(undefined);
    const base = { isOpen: true, onClose: jest.fn<AnyFn>(), onSubmit, createLoading: false, createError: null, canPublish: true } as const;
    const view = render(<CreatePipelineModal {...base} createSuccess={null} />);
    fireEvent.change(await screen.findByLabelText('Git repository URL'), { target: { value: 'https://github.com/acme/web' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate from URL/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Generate from URL/ }));
    fireEvent.change(await screen.findByLabelText(/Source connection/), { target: { value: ARN } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create only' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create only' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    view.rerender(<CreatePipelineModal {...base} createSuccess="Pipeline created" createdPipelineId="p-new" />);
    expect(await screen.findByText('deploy-panel:p-new:github')).toBeInTheDocument();
  });
});

describe('the opening tab', () => {
  it('opens on the tab the caller asked for', async () => {
    renderModal({ initialTab: 'upload' });
    expect(screen.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
  });
});
