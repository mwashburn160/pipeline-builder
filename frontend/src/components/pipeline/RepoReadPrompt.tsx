// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId } from 'react';
import type { SourceConnectionDto } from '@pipeline-builder/api-core/pipeline-source';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { PROVIDER_LABEL } from '@/lib/source-options';
import { storedTokenOffered, type RepoReadBlock } from '@/hooks/internal/useRepoAnalysis';

/** How Generate from Git reads a repository it couldn't read anonymously. */
export type RepoReadMode = 'stored_token' | 'connection' | 'token' | 'skip';

/** Why the last read through a connection didn't happen (REPOSITORY_CONNECTION_READ_FAILED), with the runner's update command when it needs one. */
export interface ConnectionReadProblem {
  message: string;
  updateCommand?: string;
}

/**
 * Whether the org's stored GitHub token can read the repository — the
 * REPOSITORY_NOT_ACCESSIBLE answer's `details.storedToken` (github.com only):
 * a pipeline runner can read with it, or why none can.
 */
export interface StoredTokenChoice {
  available: boolean;
  reason?: string;
  updateCommand?: string;
}

/**
 * Why the stored GitHub token can't read the repository (the server's
 * `details.storedToken.reason`). `runner_update_required` also shows the command.
 * (`runner_choice_required` keeps the choice: see `chooseRunnerCopy`.)
 */
const STORED_TOKEN_UNAVAILABLE_COPY: Readonly<Record<string, string>> = {
  no_runner: 'No pipeline runner can read with the stored GitHub token yet.',
  runner_update_required: 'To read it with the stored GitHub token, update the pipeline runner:',
  runner_unreachable: "The pipeline runner that reads with the stored GitHub token can't be reached right now.",
  team_deploys_not_shared: "The pipeline runner that holds the stored GitHub token isn't shared with your team.",
  token_missing: 'No GitHub token is stored for your organization yet.',
};

/** The question, by why it is asked. */
const LEGEND: Readonly<Record<RepoReadBlock['kind'], string>> = {
  not_accessible: 'This repository is private (or doesn\'t exist). How should it be read?',
  rate_limited: 'The Git host\'s limit on anonymous reads is used up. How should it be read?',
  not_inspected: 'This server can\'t be read directly. How should it be read?',
};

interface RepoReadPromptProps {
  /**
   * Why to ask how to read it (null: don't ask): the repository couldn't be read
   * (REPOSITORY_NOT_ACCESSIBLE), or the Git host's request limit is used up
   * (RATE_LIMIT_EXCEEDED during the analysis), with the server's reason.
   */
  block: RepoReadBlock | null;
  /** The stored-token answer (github.com only); null: not offered. */
  storedToken: StoredTokenChoice | null;
  /** False through the Ask agent, whose tool forwards only the URL (and a pasted token). */
  offerStoredAndSkip: boolean;
  /** A runner is chosen under "Deploy with" (a stored-token read goes through it). */
  runnerChosen?: boolean;
  /** The account's AVAILABLE connections that match the repository; empty / null: no connection choice. */
  connections?: SourceConnectionDto[] | null;
  /** The connection to read through (with `mode` 'connection'). */
  connectionArn?: string;
  onConnectionChange?: (arn: string) => void;
  /** Why the last read through a connection failed. */
  connectionProblem?: ConnectionReadProblem | null;
  mode: RepoReadMode;
  onModeChange: (mode: RepoReadMode) => void;
  token: string;
  onTokenChange: (token: string) => void;
  disabled?: boolean;
}

/**
 * The question Generate from Git asks when a repository can't be read
 * anonymously — and only then: a public repository never sees it, and a
 * private one says so on the first try (GitHub answers a private repository
 * and a missing one with the same 404). The Git host's request limit for
 * anonymous reads asks the same question, with its reason (a token raises it).
 *
 *  - "Use the stored GitHub token" — the org's token, read inside its AWS
 *    account by a pipeline runner; offered when a runner can (else, for a
 *    runner that needs an update, the command that updates it);
 *  - "Read through a CodeConnections connection" — any provider: the runner
 *    clones it in a short CodeBuild job (about a minute); offered when the
 *    account has a usable connection for the repository's host;
 *  - "Paste a token for this one inspection" — never stored, never used to deploy;
 *  - "Generate without inspecting" — from the URL alone.
 *
 * A self-hosted server is never read directly: once a draft was generated from
 * its URL alone, the same question offers a connection (`not_inspected`), with
 * keeping that draft as the other answer.
 *
 * A typed token stays visible after the repository becomes readable, so it
 * doesn't vanish once the retry with it succeeds.
 */
export function RepoReadPrompt({
  block, storedToken, offerStoredAndSkip, runnerChosen = false, connections = null, connectionArn = '', onConnectionChange, connectionProblem = null,
  mode, onModeChange, token, onTokenChange, disabled,
}: RepoReadPromptProps) {
  const name = useId();
  const tokenField = (
    <Input
      type="password"
      autoComplete="off"
      value={token}
      onChange={(e) => onTokenChange(e.target.value)}
      aria-label="Personal access token"
      placeholder="Personal access token for private repos"
      className="text-sm"
      disabled={disabled}
    />
  );
  if (!block) return token ? <div>{tokenField}</div> : null;

  const notInspected = block.kind === 'not_inspected';
  const offerStored = offerStoredAndSkip && !notInspected && storedTokenOffered(storedToken);
  const offerConnection = offerStoredAndSkip && !!connections && connections.length > 0;
  // Several runners could read with it and none was named: "Deploy with" names one —
  // and lists them only once a draft exists, so before one it says how to get there.
  const chooseRunner = offerStored && storedToken?.reason === 'runner_choice_required'
    ? (runnerChosen
      ? 'Several pipeline runners can read it — Generate again to read through the one chosen under "Deploy with".'
      : 'Several pipeline runners can read it — choose one under "Deploy with", then Generate again. "Deploy with" lists them once there is a draft: generate without inspecting first if there is none yet.')
    : null;
  // Why the stored token isn't a choice (only where it would have been one).
  const unavailable = offerStoredAndSkip && storedToken && !storedTokenOffered(storedToken) && storedToken.reason
    ? STORED_TOKEN_UNAVAILABLE_COPY[storedToken.reason] ?? null
    : null;
  const updateCommand = storedToken?.reason === 'runner_update_required' ? storedToken.updateCommand : undefined;
  const radio = (value: RepoReadMode, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="radio" name={name} value={value} checked={mode === value} onChange={() => onModeChange(value)} disabled={disabled} />
      {label}
    </label>
  );

  return (
    <fieldset role="radiogroup" aria-labelledby={`${name}-legend`} className="space-y-2 rounded-md border border-warning-border bg-warning-bg p-3">
      <legend id={`${name}-legend`} className="text-sm font-medium text-warning-strong px-1">
        {LEGEND[block.kind]}
      </legend>
      {block.kind === 'rate_limited' && block.message && <p className="text-xs text-warning-strong">{block.message}</p>}
      {offerStored && radio('stored_token', 'Use the stored GitHub token (read in your AWS account)')}
      {chooseRunner && <p className="text-xs text-warning-strong pl-6" data-testid="stored-token-choose-runner">{chooseRunner}</p>}
      {offerConnection && radio('connection', 'Read through a CodeConnections connection (about a minute)')}
      {offerConnection && mode === 'connection' && (
        <div className="pl-6">
          <Select
            aria-label="Connection to read through"
            className="text-sm max-sm:text-base"
            value={connectionArn}
            onChange={(e) => onConnectionChange?.(e.target.value)}
            disabled={disabled}
          >
            {connections!.map((c) => <option key={c.arn} value={c.arn}>{c.name} ({PROVIDER_LABEL[c.providerType]})</option>)}
          </Select>
          <p className="text-xs text-fg-subtle mt-1">A pipeline runner clones it in your AWS account with this connection; it also becomes the pipeline&apos;s source.</p>
        </div>
      )}
      {connectionProblem && (
        <p className="text-xs text-warning-strong pl-6" data-testid="connection-read-problem">
          {connectionProblem.message}{connectionProblem.updateCommand && <> <code className="break-all">{connectionProblem.updateCommand}</code></>}
        </p>
      )}
      {!notInspected && radio('token', 'Paste a token for this one inspection')}
      {!notInspected && mode === 'token' && <div className="pl-6">{tokenField}</div>}
      {offerStoredAndSkip && radio('skip', notInspected ? 'Keep the draft generated from the URL alone' : 'Generate without inspecting (less accurate)')}
      {unavailable && (
        <p className="text-xs text-fg-subtle" data-testid="stored-token-unavailable">
          {unavailable}{updateCommand && <> <code className="break-all">{updateCommand}</code></>}
        </p>
      )}
      <p className="text-xs text-fg-subtle">Then Generate again.</p>
    </fieldset>
  );
}
