// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * SourceConnectionPicker (the create review's / edit page's Source connection):
 *  - lists the account's matching connections; a pending or errored one can't
 *    be chosen, and a pending one links to its own console page;
 *  - offers the stored GitHub token on github.com, or the command that stores it;
 *  - makes the default choice (defaultSourcePick) once, never over the person's;
 *  - "Paste a connection ARN…" warns about another account / region;
 *  - every unavailable reason (and a failed read) falls back to the paste field;
 *  - follows the Deploy with runner / region, and the edit page's own endpoint;
 *  - reports the runner's account and how the source reads (the deploy summary).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SOURCE_OPTIONS_UNAVAILABLE_REASONS } from '@pipeline-builder/api-core/pipeline-runners';

const api = { getSourceOptions: jest.fn<AnyFn>(), getPipelineSourceOptions: jest.fn<AnyFn>() };
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import { SourceConnectionPicker } from '../src/components/pipeline/SourceConnectionPicker';
import type { SourcePick } from '../src/lib/pipeline-source-draft';
import { SOURCE_OPTIONS_UNAVAILABLE_COPY } from '../src/lib/source-options';

const ACCOUNT = '123456789012';
const arn = (id: string, account = ACCOUNT, region = 'us-east-1') => `arn:aws:codeconnections:${region}:${account}:connection/${id}`;
const conn = (id: string, status = 'AVAILABLE') => ({ arn: arn(id), name: `conn-${id}`, providerType: 'GitHub', status });
const available = (over: Record<string, unknown> = {}) => ({
  success: true,
  data: { available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: ACCOUNT, connections: [], githubToken: null, truncated: false, lastUsedConnectionArn: null, defaultSkipped: null, ...over },
});
const orgToken = { secretName: 'pipeline-builder/o1/github-token', scope: 'org', lastChangedDate: '2026-11-01T12:00:00Z' };
const URL = 'https://github.com/acme/web';

/** The picker with its value held, like the review holds it. */
function Harness({ initial = { type: 'codestar', connectionArn: '' } as SourcePick, onPick = jest.fn<AnyFn>(), onSummary, ...rest }: {
  initial?: SourcePick; onPick?: AnyFn; onSummary?: AnyFn; gitUrl?: string; pipelineId?: string; deployTarget?: { runnerId: string; region: string } | null;
  repoVisibility?: 'public' | 'private' | 'unknown';
}) {
  const [value, setValue] = useState<SourcePick>(initial);
  return (
    <>
      <SourceConnectionPicker gitUrl={rest.gitUrl ?? URL} pipelineId={rest.pipelineId} deployTarget={rest.deployTarget} repoVisibility={rest.repoVisibility}
        value={value} onChange={(p) => { setValue(p); onPick(p); }} onSummaryChange={onSummary} />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}
const valueOf = () => JSON.parse(screen.getByTestId('value').textContent!) as SourcePick;

beforeEach(() => {
  api.getSourceOptions.mockReset();
  api.getPipelineSourceOptions.mockReset();
});

describe('SourceConnectionPicker', () => {
  it('a private repository: prefers its one connection over the org token, and the token choice says it must read a private repository', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')], githubToken: orgToken }));
    render(<Harness repoVisibility="private" />);
    await waitFor(() => expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('a') }));
    expect(screen.queryByTestId('private-token-note')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: /Source connection/ }), { target: { value: '__github_token__' } });
    expect(valueOf()).toEqual({ type: 'github' });
    expect(screen.getByTestId('private-token-note')).toHaveTextContent(
      "The stored token must be able to read this private repository — the token pasted for inspection isn't stored or used to deploy.",
    );
  });

  it('lists the connections, a pending or errored one disabled, a pending one linked to its console page', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a'), conn('b'), conn('p', 'PENDING'), conn('e', 'ERROR')] }));
    render(<Harness deployTarget={{ runnerId: 'r1', region: 'us-east-1' }} />);
    const select = await screen.findByRole('combobox', { name: /Source connection/ });
    expect(api.getSourceOptions).toHaveBeenCalledWith({ gitUrl: URL, runnerId: 'r1', region: 'us-east-1' }, expect.anything());
    expect(screen.getByRole('option', { name: /conn-a \(GitHub\)$/ })).not.toBeDisabled();
    expect(screen.getByRole('option', { name: /conn-p .*handshake not finished/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /conn-e .*in error/ })).toBeDisabled();
    expect(screen.getByRole('link', { name: /finish it in the AWS console/ }))
      .toHaveAttribute('href', `https://us-east-1.console.aws.amazon.com/codesuite/settings/${ACCOUNT}/us-east-1/codestar-connections/connections/p?region=us-east-1`);
    // Two usable connections: nothing is chosen for the person.
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: '' });
    fireEvent.change(select, { target: { value: arn('b') } });
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('b') });
  });

  it('says when the org default connector was passed over for the listing, and why', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')], defaultSkipped: { runnerId: 'r9', label: 'dr', reason: 'unhealthy' } }));
    render(<Harness />);
    expect(await screen.findByTestId('default-runner-skipped')).toHaveTextContent('dr, your default connector, can\'t list its connections. It is not answering the platform.');
  });

  it('chooses the only usable connection for the person, but never over a choice they made', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')] }));
    render(<Harness />);
    await waitFor(() => expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('a') }));
    fireEvent.change(screen.getByRole('combobox', { name: /Source connection/ }), { target: { value: '' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: '' });
  });

  it('defaults to the stored token for a repository whose owner has its own secret, and says which secret it reads', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')], githubToken: { ...orgToken, secretName: 'pipeline-builder/o1/github-token/acme', scope: 'owner' } }));
    render(<Harness />);
    await waitFor(() => expect(valueOf()).toEqual({ type: 'github' }));
    expect(screen.getByRole('option', { name: 'Stored GitHub token (for acme)' })).toBeInTheDocument();
    expect(screen.getByTestId('github-token-choice')).toHaveTextContent('pipeline-builder/o1/github-token/acme');
    expect(screen.getByTestId('github-token-choice')).toHaveTextContent(/last changed/);
  });

  it('without a stored token: the token option is disabled and the command that stores one for the owner is shown', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a'), conn('b')] }));
    render(<Harness />);
    expect(await screen.findByRole('option', { name: /none stored yet/ })).toBeDisabled();
    expect(screen.getByTestId('github-token-store')).toHaveTextContent('pipeline-manager infra store-github-token --region us-east-1 --owner acme');
  });

  it('never offers the token off github.com, and says what a connection covers', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [{ ...conn('g'), providerType: 'GitLab' }, { ...conn('h'), providerType: 'GitLab' }] }));
    render(<Harness gitUrl="https://gitlab.com/grp/web" />);
    await screen.findByRole('combobox', { name: /Source connection/ });
    expect(screen.queryByRole('option', { name: /GitHub token/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('github-token-store')).not.toBeInTheDocument();
    expect(screen.getByText(/its GitLab authorization covers — make sure it covers grp/)).toBeInTheDocument();
  });

  it('a token-less GitHub pick that the repository can\'t use (off github.com, or no token stored) falls back to choosing', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [{ ...conn('g'), providerType: 'GitLab' }, { ...conn('h'), providerType: 'GitLab' }] }));
    render(<Harness gitUrl="https://gitlab.com/grp/web" initial={{ type: 'github' }} />);
    await screen.findByRole('combobox', { name: /Source connection/ });
    await waitFor(() => expect(valueOf()).toEqual({ type: 'codestar', connectionArn: '' }));
  });

  it('a GitHub-token pick with no token stored falls back to choosing', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a'), conn('b')] }));
    render(<Harness initial={{ type: 'github' }} />);
    await screen.findByRole('combobox', { name: /Source connection/ });
    await waitFor(() => expect(valueOf()).toEqual({ type: 'codestar', connectionArn: '' }));
  });

  it('never sends a URL with credentials in it: no lookup at all, the paste field', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')] }));
    render(<Harness gitUrl="https://someone:ghp_secret@github.com/acme/web.git" />);
    expect(await screen.findByLabelText(/Source connection/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 500));
    expect(api.getSourceOptions).not.toHaveBeenCalled();
  });

  it('sends the lookup without the URL\'s query string or fragment', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')] }));
    render(<Harness gitUrl="https://github.com/acme/web.git?ref=x#readme" />);
    await screen.findByRole('combobox', { name: /Source connection/ });
    expect((api.getSourceOptions.mock.calls[0]![0] as { gitUrl: string }).gitUrl).toBe('https://github.com/acme/web.git');
  });

  it('"Paste a connection ARN…" shows the field and warns when the ARN is in another account', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a'), conn('b')] }));
    render(<Harness />);
    fireEvent.change(await screen.findByRole('combobox', { name: /Source connection/ }), { target: { value: '__paste__' } });
    fireEvent.change(screen.getByLabelText(/Connection ARN/), { target: { value: arn('x', '999999999999') } });
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('x', '999999999999') });
    expect(screen.getByTestId('pasted-arn-mismatch')).toHaveTextContent(/account 999999999999/);
  });

  it('an ARN already on the draft that is not listed opens in the paste field', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')] }));
    render(<Harness initial={{ type: 'codestar', connectionArn: arn('z') }} />);
    expect(await screen.findByLabelText(/Connection ARN/)).toHaveValue(arn('z'));
    expect(screen.getByRole('combobox', { name: /Source connection/ })).toHaveValue('__paste__');
  });

  it.each(SOURCE_OPTIONS_UNAVAILABLE_REASONS)('unavailable (%s): the reason and the paste field', async (reason) => {
    api.getSourceOptions.mockResolvedValue({ success: true, data: { available: false, reason } });
    render(<Harness />);
    expect(await screen.findByTestId('source-options-unavailable')).toHaveTextContent(SOURCE_OPTIONS_UNAVAILABLE_COPY[reason].slice(0, 30));
    expect(screen.getByLabelText(/Source connection/)).toHaveAttribute('type', 'text');
  });

  it('a failed read says so, with Retry, and keeps the paste field', async () => {
    api.getSourceOptions.mockRejectedValue(new Error('boom'));
    render(<Harness />);
    expect(await screen.findByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Source connection/)).toHaveAttribute('type', 'text');
  });

  it('a URL that names no repository asks nothing: the paste field', async () => {
    render(<Harness gitUrl="not a url" />);
    expect(screen.getByLabelText(/Source connection/)).toHaveAttribute('type', 'text');
    await new Promise((r) => setTimeout(r, 500));
    expect(api.getSourceOptions).not.toHaveBeenCalled();
  });

  it('the edit page reads its stored pipeline\'s options', async () => {
    api.getPipelineSourceOptions.mockResolvedValue(available({ connections: [conn('a')] }));
    render(<Harness pipelineId="p-1" />);
    await screen.findByRole('combobox', { name: /Source connection/ });
    expect(api.getPipelineSourceOptions).toHaveBeenCalledWith('p-1', { gitUrl: URL }, expect.anything());
    expect(api.getSourceOptions).not.toHaveBeenCalled();
  });

  it('reports the runner account and the chosen connection for the deploy summary', async () => {
    api.getSourceOptions.mockResolvedValue(available({ connections: [conn('a')] }));
    const onSummary = jest.fn<AnyFn>();
    render(<Harness onSummary={onSummary} />);
    await waitFor(() => expect(onSummary).toHaveBeenLastCalledWith({ accountId: ACCOUNT, via: { kind: 'connection', name: 'conn-a', providerType: 'GitHub' } }));
  });
});

describe('SourceConnectionPicker: Deploy with moves to another account or region', () => {
  const OTHER = '222222222222';

  it('clears a chosen connection the new runner\'s account / region doesn\'t have, and says so', async () => {
    api.getSourceOptions.mockImplementation(async (q: { runnerId?: string }) => (q.runnerId === 'r2'
      ? available({ runnerId: 'r2', runnerAccountId: OTHER, region: 'us-west-2', connections: [{ ...conn('z'), arn: arn('z', OTHER, 'us-west-2') }] })
      : available({ connections: [conn('a'), conn('b')] })));
    const { rerender } = render(<Harness deployTarget={{ runnerId: 'r1', region: 'us-east-1' }} />);
    fireEvent.change(await screen.findByRole('combobox', { name: /Source connection/ }), { target: { value: arn('a') } });
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('a') });
    rerender(<Harness deployTarget={{ runnerId: 'r2', region: 'us-west-2' }} />);
    await waitFor(() => expect(screen.getByTestId('source-cleared')).toHaveTextContent(`Source connection cleared — it isn't in ${OTHER} · us-west-2`));
    // The new listing's one usable connection is then chosen afresh.
    await waitFor(() => expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('z', OTHER, 'us-west-2') }));
  });

  it('keeps a chosen connection the new runner also lists', async () => {
    api.getSourceOptions.mockImplementation(async (q: { region?: string }) => available({ region: q.region, connections: [conn('a'), conn('b')] }));
    const { rerender } = render(<Harness deployTarget={{ runnerId: 'r1', region: 'us-east-1' }} />);
    fireEvent.change(await screen.findByRole('combobox', { name: /Source connection/ }), { target: { value: arn('b') } });
    rerender(<Harness deployTarget={{ runnerId: 'r3', region: 'us-east-1' }} />);
    await waitFor(() => expect(api.getSourceOptions).toHaveBeenLastCalledWith(expect.objectContaining({ runnerId: 'r3' }), expect.anything()));
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: arn('b') });
    expect(screen.queryByTestId('source-cleared')).not.toBeInTheDocument();
  });

  it('clears a GitHub-token choice the new account holds no token for, and says so', async () => {
    api.getSourceOptions.mockImplementation(async (q: { runnerId?: string }) => (q.runnerId === 'r2'
      ? available({ runnerId: 'r2', runnerAccountId: OTHER, region: 'us-west-2' })
      : available({ githubToken: orgToken, connections: [conn('a')] })));
    const { rerender } = render(<Harness deployTarget={{ runnerId: 'r1', region: 'us-east-1' }} />);
    fireEvent.change(await screen.findByRole('combobox', { name: /Source connection/ }), { target: { value: '__github_token__' } });
    rerender(<Harness deployTarget={{ runnerId: 'r2', region: 'us-west-2' }} />);
    await waitFor(() => expect(screen.getByTestId('source-cleared')).toHaveTextContent(`Source connection cleared — it isn't in ${OTHER} · us-west-2`));
    expect(valueOf()).toEqual({ type: 'codestar', connectionArn: '' });
  });
});
