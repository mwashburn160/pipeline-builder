// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The two read-only panels `GitUrlTab` used to inline (571 lines, 13 useState),
 * plus the private-repo disclosure. Extracting them is only safe if what the
 * stream reports still renders — including the `unknown` sentinels the backend
 * sends for an unrecognised project type or package manager, which must NOT
 * appear as chips.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';
import { AnalysisResultPanel, MissingPluginsPanel, PluginStatusPanel } from '../src/components/pipeline/AnalysisResultPanel';
import { RepoReadPrompt } from '../src/components/pipeline/RepoReadPrompt';
import type { RepoAnalysisData, PluginCreationStatus, MissingPluginProposal, RepoReadBlock } from '../src/hooks/internal/useRepoAnalysis';
import { at } from './helpers/at';

const analysis: RepoAnalysisData = {
  owner: 'acme', repo: 'widgets', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: true, visibility: 'public', filesRead: [],
  projectType: 'node', languages: { TypeScript: 82, CSS: 10, HTML: 8 },
  frameworks: ['next'], packageManager: 'pnpm',
  hasDockerfile: true, hasCdkJson: false, description: 'A thing.',
};

describe('AnalysisResultPanel', () => {
  it('leads with the repo and shows what was detected', () => {
    render(<AnalysisResultPanel analysis={analysis} />);
    expect(screen.getByText('acme/widgets')).toBeInTheDocument();
    expect(screen.getByText('(github) · main')).toBeInTheDocument();
    expect(screen.getByText('node')).toBeInTheDocument();
    expect(screen.getByText('pnpm')).toBeInTheDocument();
    expect(screen.getByText('next')).toBeInTheDocument();
    expect(screen.getByText('Docker')).toBeInTheDocument();
    expect(screen.queryByText('AWS CDK')).not.toBeInTheDocument();
    expect(screen.getByText('A thing.')).toBeInTheDocument();
  });

  it('caps the language chips at three', () => {
    render(<AnalysisResultPanel analysis={{ ...analysis, languages: { a: 1, b: 2, c: 3, d: 4 } }} />);
    expect(screen.getByText('a 1%')).toBeInTheDocument();
    expect(screen.queryByText('d 4%')).not.toBeInTheDocument();
  });

  it('hides the "unknown" sentinels rather than showing them as chips', () => {
    render(<AnalysisResultPanel analysis={{ ...analysis, projectType: 'unknown', packageManager: 'unknown' }} />);
    expect(screen.queryByText('unknown')).not.toBeInTheDocument();
  });

  it('badges a private repository, and nothing for a public one', () => {
    const { rerender } = render(<AnalysisResultPanel analysis={analysis} />);
    expect(screen.queryByText('Private repository')).not.toBeInTheDocument();
    rerender(<AnalysisResultPanel analysis={{ ...analysis, visibility: 'private' }} />);
    expect(screen.getByText('Private repository')).toBeInTheDocument();
  });

  it('labels a draft generated without reading the repository', () => {
    render(<AnalysisResultPanel analysis={{ ...analysis, inspected: false, visibility: 'unknown' }} />);
    expect(screen.getByText('Not inspected — generated from the URL alone; check the plugins.')).toBeInTheDocument();
  });
});

/**
 * The from-URL stream PROPOSES the plugins a config references but the org
 * lacks; nothing is created until the user confirms, and only the names they
 * left ticked are sent.
 */
describe('MissingPluginsPanel', () => {
  const proposal: MissingPluginProposal = {
    existing: ['deploy'],
    proposed: ['lint', 'scan'],
    refused: [{ name: 'trivy', error: 'PLUGIN_NAME_LISTED: "trivy" is a listed plugin' }],
  };

  it('lists existing, proposed and refused plugins, and creates nothing on render', () => {
    const onConfirm = jest.fn<AnyFn>();
    render(<MissingPluginsPanel proposal={proposal} creating={false} onConfirm={onConfirm} />);
    expect(screen.getByText('deploy')).toBeInTheDocument();
    expect(screen.getByText('lint')).toBeInTheDocument();
    expect(screen.getByText('trivy')).toBeInTheDocument();
    expect(screen.getByText(/nothing is created until you confirm/i)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('sends exactly the names the user left ticked', () => {
    const onConfirm = jest.fn<AnyFn>();
    render(<MissingPluginsPanel proposal={proposal} creating={false} onConfirm={onConfirm} />);
    fireEvent.click(at(screen.getAllByRole('checkbox'), 1)); // untick "scan"
    fireEvent.click(screen.getByRole('button', { name: /create 1 placeholder plugin$/i }));
    expect(onConfirm).toHaveBeenCalledWith(['lint']);
  });

  it('cannot confirm an empty selection', () => {
    render(<MissingPluginsPanel proposal={{ ...proposal, proposed: ['lint'] }} creating={false} onConfirm={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: /create 0 placeholder plugins/i })).toBeDisabled();
  });

  it('says so when every referenced plugin already exists', () => {
    render(<MissingPluginsPanel proposal={{ existing: ['deploy', 'scan'], proposed: [], refused: [] }} creating={false} onConfirm={jest.fn<AnyFn>()} />);
    expect(screen.getByText(/all referenced plugins already exist/i)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('PluginStatusPanel', () => {
  const base: PluginCreationStatus = { created: [], existing: [], builds: [] };

  it('shows in-flight builds and reassures that the pipeline can be created now', () => {
    render(<PluginStatusPanel status={{ ...base, created: ['build'], builds: [{ name: 'build' }] }} />);
    expect(screen.getByText(/placeholder plugins/i)).toBeInTheDocument();
    expect(screen.getByText(/plugin builds started/i)).toBeInTheDocument();
  });

  it('marks a failed build and suppresses the reassurance', () => {
    render(<PluginStatusPanel status={{ ...base, created: ['build'], builds: [{ name: 'build', error: 'boom' }] }} />);
    expect(screen.getByText('(boom)')).toBeInTheDocument();
    expect(screen.queryByText(/plugin builds started/i)).not.toBeInTheDocument();
  });

  it('says when the confirmed plugins turned out to exist already', () => {
    render(<PluginStatusPanel status={{ ...base, existing: ['deploy'] }} />);
    expect(screen.getByText(/already exist/i)).toBeInTheDocument();
  });
});

describe('RepoReadPrompt', () => {
  const base = { block: { kind: 'not_accessible' } as RepoReadBlock | null, storedToken: { available: true }, offerStoredAndSkip: true, mode: 'stored_token' as const, token: '', onModeChange: jest.fn<AnyFn>(), onTokenChange: jest.fn<AnyFn>() };

  it('shows nothing while the repository was readable and no token is typed', () => {
    render(<RepoReadPrompt {...base} block={null} />);
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
  });

  it('asks how to read it: the stored token, a pasted token, or not at all', () => {
    const onModeChange = jest.fn<AnyFn>();
    render(<RepoReadPrompt {...base} onModeChange={onModeChange} />);
    expect(screen.getByRole('radiogroup', { name: "This repository is private (or doesn't exist). How should it be read?" })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Use the stored GitHub token (read in your AWS account)' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Generate without inspecting (less accurate)' }));
    expect(onModeChange).toHaveBeenCalledWith('skip');
    fireEvent.click(screen.getByRole('radio', { name: 'Paste a token for this one inspection' }));
    expect(onModeChange).toHaveBeenCalledWith('token');
    // The token field is the pasted-token choice's own.
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
  });

  it('the pasted-token choice shows the field and reports what is typed', () => {
    const onTokenChange = jest.fn<AnyFn>();
    render(<RepoReadPrompt {...base} mode="token" onTokenChange={onTokenChange} />);
    fireEvent.change(screen.getByLabelText('Personal access token'), { target: { value: 'ghp_x' } });
    expect(onTokenChange).toHaveBeenCalledWith('ghp_x');
  });

  it('without a runner that can read it, offers no stored-token choice — and says how to get it when the runner needs an update', () => {
    const { rerender } = render(<RepoReadPrompt {...base} mode="token" storedToken={{ available: false, reason: 'runner_update_required', updateCommand: 'pipeline-manager infra setup-account' }} />);
    expect(screen.queryByRole('radio', { name: /stored GitHub token/ })).not.toBeInTheDocument();
    expect(screen.getByText(/update the pipeline runner/)).toHaveTextContent('pipeline-manager infra setup-account');
    rerender(<RepoReadPrompt {...base} mode="token" storedToken={null} />);
    expect(screen.queryByRole('radio', { name: /stored GitHub token/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/update the pipeline runner/)).not.toBeInTheDocument();
  });

  it('says why the stored token can\'t read it, for every reason the server gives', () => {
    const cases: Array<[string, RegExp]> = [
      ['token_missing', /^No GitHub token is stored for your organization yet/],
      ['no_runner', /^No pipeline runner can read with the stored GitHub token yet/],
      ['runner_unreachable', /^The pipeline runner that reads with the stored GitHub token can't be reached right now/],
      ['team_deploys_not_shared', /^The pipeline runner that holds the stored GitHub token isn't shared with your team/],
    ];
    for (const [reason, copy] of cases) {
      const { unmount } = render(<RepoReadPrompt {...base} mode="token" storedToken={{ available: false, reason }} />);
      expect(screen.getByTestId('stored-token-unavailable')).toHaveTextContent(copy);
      unmount();
    }
  });

  it('several runners could read with the stored token: the choice stays, and says how to pick one', () => {
    const { rerender } = render(<RepoReadPrompt {...base} storedToken={{ available: false, reason: 'runner_choice_required' }} />);
    expect(screen.getByRole('radio', { name: /stored GitHub token/ })).toBeInTheDocument();
    expect(screen.getByTestId('stored-token-choose-runner')).toHaveTextContent(/choose one under "Deploy with", then Generate again/);
    rerender(<RepoReadPrompt {...base} storedToken={{ available: false, reason: 'runner_choice_required' }} runnerChosen />);
    expect(screen.getByTestId('stored-token-choose-runner')).toHaveTextContent(/Generate again to read through the one chosen/);
  });

  it('a request-limit prompt names the host\'s limit and gives the server\'s reason', () => {
    render(<RepoReadPrompt {...base} block={{ kind: 'rate_limited', message: 'It resets at 13:00 UTC.' }} />);
    expect(screen.getByRole('radiogroup', { name: "The Git host's limit on anonymous reads is used up. How should it be read?" })).toBeInTheDocument();
    expect(screen.getByText('It resets at 13:00 UTC.')).toBeInTheDocument();
  });

  it('through the Ask agent only the pasted token is offered', () => {
    render(<RepoReadPrompt {...base} mode="token" offerStoredAndSkip={false} />);
    expect(screen.getAllByRole('radio')).toHaveLength(1);
  });

  it('keeps a typed token visible once the repository becomes readable', () => {
    render(<RepoReadPrompt {...base} block={null} mode="token" token="ghp_x" />);
    expect(screen.getByLabelText('Personal access token')).toHaveValue('ghp_x');
  });
});

describe('RepoReadPrompt: reading through a CodeConnections connection', () => {
  const ARN_A = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/a';
  const ARN_B = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/b';
  const connections = [
    { arn: ARN_A, name: 'acme-gitlab', providerType: 'GitLab' as const, status: 'AVAILABLE' as const },
    { arn: ARN_B, name: 'acme-gitlab-2', providerType: 'GitLab' as const, status: 'AVAILABLE' as const },
  ];
  const base = {
    block: { kind: 'not_accessible' } as RepoReadBlock | null, storedToken: null, offerStoredAndSkip: true, mode: 'connection' as const,
    token: '', onModeChange: jest.fn<AnyFn>(), onTokenChange: jest.fn<AnyFn>(),
    connections, connectionArn: ARN_A, onConnectionChange: jest.fn<AnyFn>(),
  };

  it('offers the account\'s connections, and picks one', () => {
    const onConnectionChange = jest.fn<AnyFn>();
    render(<RepoReadPrompt {...base} onConnectionChange={onConnectionChange} />);
    expect(screen.getByRole('radio', { name: 'Read through a CodeConnections connection (about a minute)' })).toBeChecked();
    const select = screen.getByRole('combobox', { name: 'Connection to read through' });
    expect(select).toHaveValue(ARN_A);
    fireEvent.change(select, { target: { value: ARN_B } });
    expect(onConnectionChange).toHaveBeenCalledWith(ARN_B);
  });

  it('offers no connection choice when the account has none, or through the Ask agent', () => {
    const { rerender } = render(<RepoReadPrompt {...base} mode="token" connections={[]} />);
    expect(screen.queryByRole('radio', { name: /CodeConnections/ })).not.toBeInTheDocument();
    rerender(<RepoReadPrompt {...base} mode="token" offerStoredAndSkip={false} />);
    expect(screen.queryByRole('radio', { name: /CodeConnections/ })).not.toBeInTheDocument();
  });

  it('says why a read through the connection failed, with the update command when the runner needs one', () => {
    render(<RepoReadPrompt {...base} connectionProblem={{ message: 'The pipeline runner needs an update.', updateCommand: 'pipeline-manager infra setup-account' }} />);
    expect(screen.getByTestId('connection-read-problem')).toHaveTextContent('The pipeline runner needs an update. pipeline-manager infra setup-account');
  });

  it('asks a self-hosted server it couldn\'t read directly, keeping the URL-only draft as the other choice', () => {
    const onModeChange = jest.fn<AnyFn>();
    render(<RepoReadPrompt {...base} block={{ kind: 'not_inspected' }} onModeChange={onModeChange} />);
    expect(screen.getByRole('radiogroup', { name: "This server can't be read directly. How should it be read?" })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Paste a token/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Keep the draft generated from the URL alone' }));
    expect(onModeChange).toHaveBeenCalledWith('skip');
  });
});
