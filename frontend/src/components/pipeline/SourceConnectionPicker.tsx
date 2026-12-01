// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Source connection" — how a pipeline's source reads its repository, chosen
 * from what the deploy account actually has (`GET /pipelines/source-options`,
 * answered by the pipeline runner in that account):
 *  - a CodeConnections connection that matches the repository's host (a
 *    PENDING or ERROR one is shown but can't be chosen; a pending one links to
 *    its own console page, where its handshake is finished);
 *  - on github.com, the org's stored GitHub token (a token-less `github`
 *    source) — offered when the runner found the secret, else shown with the
 *    command that stores it for the repository's owner;
 *  - "Paste a connection ARN…", always — with a warning when the pasted ARN is
 *    in another account or region than the runner deploys to.
 * When the runner can't list (no runner, an out-of-date one, unreachable,
 * deploys not shared, rate limited, or the read failed) it is the paste field
 * with the reason. The choice made for the person is `defaultSourcePick`'s.
 *
 * The create review follows the "Deploy with" runner / region; the edit page
 * reads the stored pipeline's options (its last deploy's runner). When that
 * moves to another account or region, a chosen connection the new listing
 * doesn't have — or a GitHub-token choice the new account holds no token for —
 * is cleared, with a note naming where it isn't, and the default choice is made
 * afresh; one the new listing also has stays chosen.
 */

import { useEffect, useEffectEvent, useId, useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import {
  githubOwnerProblem, githubTokenStoreCommand, providerForHost, repositoryLocation, type GitProvider, type RepoVisibility,
  type SourceConnectionDto,
} from '@pipeline-builder/api-core/pipeline-source';
import { ConnectionArnField } from '@/components/pipeline/editors/ConnectionArnField';
import { Callout } from '@/components/ui/Callout';
import { FormField } from '@/components/ui/FormField';
import { LoadingSpinner } from '@/components/ui/Loading';
import { RetryError } from '@/components/ui/RetryError';
import { Select } from '@/components/ui/Select';
import { useDebounce } from '@/hooks/useDebounce';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { formatDate } from '@/lib/format';
import type { SourcePick } from '@/lib/pipeline-source-draft';
import {
  connectionConsoleUrl, defaultSourcePick, lookupGitUrl, pastedArnMismatch, PROVIDER_LABEL, SOURCE_OPTIONS_UNAVAILABLE_COPY,
  type AvailableSourceOptions, type SourceSummary,
} from '@/lib/source-options';

/** How long a typed URL must hold still before the account is asked. */
const URL_SETTLE_MS = 400;
const GITHUB_TOKEN = '__github_token__';
const PASTE = '__paste__';

/** A hosted provider's name in a sentence (a self-managed host is named by its hostname). */
const HOSTED_PROVIDER_NAME: Partial<Record<GitProvider, string>> = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' };

/** Why a connection can't be chosen, as its option says it. */
const STATUS_NOTE: Record<Exclude<SourceConnectionDto['status'], 'AVAILABLE'>, string> = {
  PENDING: 'handshake not finished',
  ERROR: 'in error',
};

export interface SourceConnectionPickerProps {
  /** The repository's URL ('' or unparseable: nothing to match connections against — the paste field). */
  gitUrl: string;
  /** A stored pipeline (the edit page): its own endpoint, defaulting to the runner it last deployed through. */
  pipelineId?: string;
  /** The "Deploy with" runner and region (absent: the server resolves the runner). */
  deployTarget?: { runnerId: string; region: string } | null;
  value: SourcePick;
  onChange: (pick: SourcePick) => void;
  /** The runner's account and how the source reads — the create form's deploy summary. */
  onSummaryChange?: (summary: SourceSummary | null) => void;
  disabled?: boolean;
  /** Validation error from the caller (e.g. the edit form's own check), shown on the paste field. */
  error?: string;
  /** The analysis's visibility: a private repository prefers a connection, and the token choice says what it must read. */
  repoVisibility?: RepoVisibility;
}

/** The select's value for the current pick. */
function selectValueOf(value: SourcePick, options: AvailableSourceOptions | null, pasting: boolean): string {
  if (value.type === 'github') return GITHUB_TOKEN;
  if (pasting) return PASTE;
  if (!value.connectionArn) return '';
  return options?.connections.some((c) => c.arn === value.connectionArn) ? value.connectionArn : PASTE;
}

export function SourceConnectionPicker({
  gitUrl, pipelineId, deployTarget, value, onChange, onSummaryChange, disabled = false, error, repoVisibility = 'unknown',
}: SourceConnectionPickerProps) {
  const uid = useId();
  const settledUrl = useDebounce(gitUrl.trim(), URL_SETTLE_MS);
  const location = useMemo(() => repositoryLocation(settledUrl), [settledUrl]);
  const runnerId = deployTarget?.runnerId;
  const region = deployTarget?.region;
  const read = useFetch(async (signal) => {
    if (!location) return null;
    const q = { gitUrl: lookupGitUrl(settledUrl), ...(runnerId ? { runnerId } : {}), ...(region ? { region } : {}) };
    const res = pipelineId
      ? await api.getPipelineSourceOptions(pipelineId, q, { signal })
      : await api.getSourceOptions(q, { signal });
    // No answer is a failed read (the paste field, with Retry) — never a listing that never arrives.
    if (!res?.data || typeof res.data.available !== 'boolean') throw new Error("The connection lookup didn't answer");
    return res.data;
  }, [settledUrl, pipelineId, runnerId, region]);
  const answer = location ? read.data : null;
  const options = answer?.available ? answer : null;
  const [pasting, setPasting] = useState(false);
  // Once the person has chosen, nothing is chosen for them again — until a move
  // to another account or region clears their choice.
  const [touched, setTouched] = useState(false);
  // Where a chosen source was cleared from (`<account> · <region>`), said once until the next choice.
  const [clearedFor, setClearedFor] = useState<string | null>(null);
  const isGitHub = !!location && providerForHost(location.host) === 'github';

  // A new listing for another account / region: a choice it can't serve is cleared.
  const listingKey = options ? `${options.runnerAccountId} · ${options.region}` : null;
  const [seenListing, setSeenListing] = useState<string | null>(null);
  const clearUnservable = useEffectEvent((listing: AvailableSourceOptions, where: string) => {
    const chosenElsewhere = value.type === 'github'
      ? !(isGitHub && listing.githubToken)
      : !!value.connectionArn && !pasting && !listing.connections.some((c) => c.arn === value.connectionArn);
    if (!chosenElsewhere) return;
    setTouched(false);
    setClearedFor(where);
    onChange({ type: 'codestar', connectionArn: '' });
  });
  useEffect(() => {
    if (!options || !listingKey || listingKey === seenListing) return;
    if (seenListing !== null) clearUnservable(options, listingKey);
    setSeenListing(listingKey);
  }, [options, listingKey, seenListing]);

  // The choice made for the person, once per listing, while nothing is chosen.
  const applyDefault = useEffectEvent((listing: AvailableSourceOptions) => {
    if (touched || value.type !== 'codestar' || value.connectionArn) return;
    const pick = defaultSourcePick(listing, location?.host ?? '', repoVisibility);
    if (pick) onChange(pick);
  });
  // Again after a clear: the new listing's default replaces the choice it couldn't serve.
  useEffect(() => { if (options) applyDefault(options); }, [options, clearedFor]);

  // The stored token is a choice only on github.com with a token stored: once the
  // answer says otherwise (another host, no secret, no listing), a token pick
  // falls back to choosing — never a github source for a repository it can't read.
  const tokenUnusable = value.type === 'github'
    && (!location || (!!answer && !(answer.available && isGitHub && answer.githubToken)));
  useEffect(() => {
    if (tokenUnusable) onChange({ type: 'codestar', connectionArn: '' });
  }, [tokenUnusable, onChange]);

  const select = (next: string) => {
    setTouched(true);
    setClearedFor(null);
    setPasting(next === PASTE);
    if (next === GITHUB_TOKEN) onChange({ type: 'github' });
    else if (next === PASTE || next === '') onChange({ type: 'codestar', connectionArn: '' });
    else onChange({ type: 'codestar', connectionArn: next });
  };

  const selectValue = selectValueOf(value, options, pasting);
  const chosen = options?.connections.find((c) => c.arn === (value.type === 'codestar' ? value.connectionArn : '')) ?? null;
  const showPaste = !options || selectValue === PASTE;

  // The deploy summary's half: the runner's account and how the source reads.
  const summaryKey = JSON.stringify([
    options?.runnerAccountId ?? null,
    value.type === 'github' ? 'token' : chosen ? chosen.arn : value.connectionArn ? 'pasted' : '',
  ]);
  const reportSummary = useEffectEvent(() => {
    if (!onSummaryChange) return;
    const accountId = options?.runnerAccountId ?? null;
    let via: SourceSummary['via'] = null;
    if (value.type === 'github') via = { kind: 'github-token' };
    else if (chosen) via = { kind: 'connection', name: chosen.name, providerType: chosen.providerType };
    else if (value.connectionArn.trim()) via = { kind: 'pasted' };
    onSummaryChange({ accountId, via });
  });
  useEffect(() => { reportSummary(); }, [summaryKey]);

  const pasteField = (label: string) => (
    <>
      <ConnectionArnField
        label={label}
        value={value.type === 'codestar' ? value.connectionArn : ''}
        onChange={(arn) => { setTouched(true); onChange({ type: 'codestar', connectionArn: arn }); }}
        disabled={disabled}
        error={error}
      />
      {options && value.type === 'codestar' && (() => {
        const mismatch = pastedArnMismatch(value.connectionArn, options.runnerAccountId, options.region);
        return mismatch ? <p role="status" className="text-xs text-warning-strong mt-1" data-testid="pasted-arn-mismatch">{mismatch}</p> : null;
      })()}
    </>
  );

  if (!location) return pasteField('Source connection *');

  if (read.error && !answer) {
    return (
      <div className="space-y-2" data-testid="source-connection-picker">
        <RetryError message={formatError(read.error, "Couldn't load your connections")} onRetry={read.refetch} />
        {pasteField('Source connection *')}
      </div>
    );
  }

  if (!answer) {
    return (
      <p className="text-xs text-fg-muted flex items-center gap-2" data-testid="source-connection-picker">
        <LoadingSpinner size="sm" label={null} /> Looking up your connections…
      </p>
    );
  }

  if (!answer.available) {
    return (
      <div className="space-y-2" data-testid="source-connection-picker">
        <p className="text-xs text-fg-muted" data-testid="source-options-unavailable">
          {SOURCE_OPTIONS_UNAVAILABLE_COPY[answer.reason]}
          {answer.reason === 'runner_update_required' && answer.updateCommand && (
            <> <code className="break-all">{answer.updateCommand}</code></>
          )}
        </p>
        {pasteField('Source connection *')}
      </div>
    );
  }

  const listing = answer;
  const pending = listing.connections.filter((c) => c.status === 'PENDING');
  const token = isGitHub ? listing.githubToken : null;
  const owner = location.owner;
  const storeCommand = githubTokenStoreCommand(githubOwnerProblem(owner) === null ? owner : undefined, listing.region);
  const providerName = HOSTED_PROVIDER_NAME[providerForHost(location.host)] ?? location.host;

  return (
    <div className="space-y-2" data-testid="source-connection-picker">
      <FormField label="Source connection *" error={showPaste ? undefined : error}>
        <Select
          id={`${uid}-source`}
          className="max-sm:text-base"
          value={selectValue}
          disabled={disabled}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Choose how to read the repository…</option>
          {listing.connections.length > 0 && (
            <optgroup label="CodeConnections connections">
              {listing.connections.map((c) => (
                <option key={c.arn} value={c.arn} disabled={c.status !== 'AVAILABLE'}>
                  {c.name} ({PROVIDER_LABEL[c.providerType]}){c.status !== 'AVAILABLE' ? ` — ${STATUS_NOTE[c.status]}` : ''}
                </option>
              ))}
            </optgroup>
          )}
          {isGitHub && (
            <option value={GITHUB_TOKEN} disabled={!token}>
              {token ? `Stored GitHub token (${token.scope === 'owner' ? `for ${owner}` : 'organization default'})` : 'Stored GitHub token — none stored yet'}
            </option>
          )}
          <option value={PASTE}>Paste a connection ARN…</option>
        </Select>
      </FormField>

      {clearedFor && (
        <p role="status" className="text-xs text-warning-strong" data-testid="source-cleared">
          Source connection cleared — it isn&apos;t in {clearedFor}.
        </p>
      )}

      {value.type === 'github' && token && (
        <p className="text-xs text-fg-muted" data-testid="github-token-choice">
          Reads the repository with <code className="break-all">{token.secretName}</code>
          {token.lastChangedDate ? `, last changed ${formatDate(token.lastChangedDate)}` : ''}. The deploy picks the owner&apos;s secret when it exists, else the organization&apos;s.
        </p>
      )}

      {value.type === 'github' && repoVisibility === 'private' && (
        <p className="text-xs text-warning-strong" data-testid="private-token-note">
          The stored token must be able to read this private repository — the token pasted for inspection isn&apos;t stored or used to deploy.
        </p>
      )}

      {isGitHub && !token && (
        <p className="text-xs text-fg-subtle" data-testid="github-token-store">
          No GitHub token is stored for {owner} yet. To read the repository with one instead of a connection, store it: <code className="break-all">{storeCommand}</code>
        </p>
      )}

      {pending.length > 0 && (
        <ul className="text-xs text-fg-subtle space-y-1" data-testid="pending-connections">
          {pending.map((c) => (
            <li key={c.arn}>
              {c.name} is waiting for its handshake —{' '}
              <a href={connectionConsoleUrl(c.arn)} target="_blank" rel="noopener noreferrer" className="action-link inline-flex items-center gap-1">
                finish it in the AWS console<ExternalLink className="w-3 h-3" aria-hidden />
              </a>
              , then choose it here.
            </li>
          ))}
        </ul>
      )}

      {showPaste && pasteField('Connection ARN *')}

      {listing.connections.length === 0 && !token && (
        <Callout variant="info">
          No {providerName} connection in account {listing.runnerAccountId} ({listing.region}) yet. Create one, finish its handshake, and it shows up here.
        </Callout>
      )}

      <p className="text-xs text-fg-subtle">
        A connection reads only the repositories its {isGitHub ? 'GitHub App installation' : `${providerName} authorization`} covers — make sure it covers {owner}.
        {listing.truncated ? ' Only the first 100 connections are listed; paste the ARN of one that is not.' : ''}
      </p>
    </div>
  );
}
