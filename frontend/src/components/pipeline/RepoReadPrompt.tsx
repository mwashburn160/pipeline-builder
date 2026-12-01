// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId } from 'react';
import { Input } from '@/components/ui/Input';

/** How Generate from Git reads a repository it couldn't read anonymously. */
export type RepoReadMode = 'stored_token' | 'token' | 'skip';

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

interface RepoReadPromptProps {
  /** The repository couldn't be read (REPOSITORY_NOT_ACCESSIBLE): ask how to read it. */
  open: boolean;
  /** The stored-token answer (github.com only); null: not offered. */
  storedToken: StoredTokenChoice | null;
  /** False through the Ask agent, whose tool forwards only the URL (and a pasted token). */
  offerStoredAndSkip: boolean;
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
 * and a missing one with the same 404).
 *
 *  - "Use the stored GitHub token" — the org's token, read inside its AWS
 *    account by a pipeline runner; offered when a runner can (else, for a
 *    runner that needs an update, the command that updates it);
 *  - "Paste a token for this one inspection" — never stored, never used to deploy;
 *  - "Generate without inspecting" — from the URL alone.
 *
 * A typed token stays visible after the repository becomes readable, so it
 * doesn't vanish once the retry with it succeeds.
 */
export function RepoReadPrompt({ open, storedToken, offerStoredAndSkip, mode, onModeChange, token, onTokenChange, disabled }: RepoReadPromptProps) {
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
  if (!open) return token ? <div>{tokenField}</div> : null;

  const offerStored = offerStoredAndSkip && !!storedToken?.available;
  const updateCommand = offerStoredAndSkip && storedToken && !storedToken.available && storedToken.reason === 'runner_update_required'
    ? storedToken.updateCommand
    : undefined;
  const radio = (value: RepoReadMode, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="radio" name={name} value={value} checked={mode === value} onChange={() => onModeChange(value)} disabled={disabled} />
      {label}
    </label>
  );

  return (
    <fieldset role="radiogroup" aria-labelledby={`${name}-legend`} className="space-y-2 rounded-md border border-warning-border bg-warning-bg p-3">
      <legend id={`${name}-legend`} className="text-sm font-medium text-warning-strong px-1">
        This repository is private (or doesn&apos;t exist). How should it be read?
      </legend>
      {offerStored && radio('stored_token', 'Use the stored GitHub token (read in your AWS account)')}
      {radio('token', 'Paste a token for this one inspection')}
      {mode === 'token' && <div className="pl-6">{tokenField}</div>}
      {offerStoredAndSkip && radio('skip', 'Generate without inspecting (less accurate)')}
      {updateCommand && (
        <p className="text-xs text-fg-subtle">
          To read it with the stored GitHub token, update the pipeline runner: <code className="break-all">{updateCommand}</code>
        </p>
      )}
      <p className="text-xs text-fg-subtle">Then Generate again.</p>
    </fieldset>
  );
}
