// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback, useRef } from 'react';
import type { BuilderProps } from '@/types';
import { useAIProviders } from '@/hooks/useAIProviders';
import { useAiStreamGeneration } from '@/hooks/useAiStreamGeneration';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import { routesViaAskAgent } from '@/lib/ai-constants';
import { streamAgentDraft } from '@/lib/ask-agent-draft';
import { browseUrl } from '@/lib/pipeline-source-draft';
import { refineStream } from '@/lib/refine-draft';
import { gitUrlCredentialProblem, repositoryLocation, type RepoVisibility, type SourceConnectionDto } from '@pipeline-builder/api-core/pipeline-source';
import { lookupGitUrl, usableConnections } from '@/lib/source-options';
import { useUnmountedRef } from '../useUnmountedRef';
import type { ConnectionReadProblem, RepoReadMode, StoredTokenChoice } from '@/components/pipeline/RepoReadPrompt';
import { useGeneratedDraft, type GeneratedDraftResult } from './useGeneratedDraft';

/** Analysis data returned by the backend analyzing event. */
export interface RepoAnalysisData {
  owner: string;
  repo: string;
  provider: string;
  defaultBranch: string;
  projectType: string;
  languages: Record<string, number>;
  frameworks: string[];
  packageManager: string;
  hasDockerfile: boolean;
  hasCdkJson: boolean;
  description: string;
  /** The branch the analysis read (and the generated source tracks). */
  branch: string;
  /** The directory it read ('' = the repository root). */
  subdirectory: string;
  /** False when the repository wasn't read (a self-hosted host, or "Generate without inspecting"): generated from the URL alone. */
  inspected: boolean;
  /** From the host's own flag; `unknown` when it wasn't read. */
  visibility: RepoVisibility;
  /** The build / CI files whose contents the generator was given (paths only). */
  filesRead: string[];
}

/**
 * The plugins a generated config references but the org lacks, from the stream's
 * `missing-plugins` event. A PROPOSAL: nothing has been created — the user picks
 * which `proposed` names to create, and `confirmMissingPlugins`
 * sends exactly those.
 */
export interface MissingPluginProposal {
  existing: string[];
  /** Missing, safe-named and not listed: placeholders the user may create. */
  proposed: string[];
  /** Missing but not creatable (a listed plugin's name, or an unsafe name), with why. */
  refused: Array<{ name: string; error: string }>;
}

/** What the confirmed creation did (`POST /pipelines/generate/missing-plugins`). */
export interface PluginCreationStatus {
  created: string[];
  existing: string[];
  builds: Array<{ name: string; requestId?: string; error?: string }>;
}

export interface UseRepoAnalysisOptions {
  /** Optional pre-filled Git URL (from dashboard home). */
  initialUrl?: string;
  /** If true, auto-starts generation once providers have loaded. */
  autoGenerate?: boolean;
  /**
   * Whether an automatic start may happen now: false until the AI quota has
   * been read, and while it is used up — an automatic generation must never
   * be what spends (or is refused for) the last AI call.
   */
  autoGenerateAllowed?: boolean;
  /** The create form's "Deploy with" runner and region: a stored-token read goes through them. */
  deployTarget?: { runnerId: string; region: string } | null;
}

/** What the review chose for the generated source, re-sent on a regeneration. */
export interface RepoTargetChoice {
  branch: string;
  subdirectory: string;
  runOnPush: boolean;
  connectionArn: string;
}

/** The stored-token read couldn't run (`details.reason`; `runner_choice_required`: several runners, none named). */
const REPOSITORY_STORED_TOKEN_UNAVAILABLE = 'REPOSITORY_STORED_TOKEN_UNAVAILABLE';
/** The read through a connection didn't happen (`details.reason`, `updateCommand`). */
const REPOSITORY_CONNECTION_READ_FAILED = 'REPOSITORY_CONNECTION_READ_FAILED';

/**
 * The first answer to "how should it be read?" — in order: the stored token on
 * github.com when a runner can read with it; else a connection when the account
 * has one (the main option for GitLab, Bitbucket and self-hosted servers); else
 * a pasted token (a self-hosted server, never read directly: keeping the URL-only draft).
 */
function defaultReadMode(opts: { storedTokenAvailable: boolean; connections: number; block: RepoReadBlock['kind'] }): RepoReadMode {
  if (opts.storedTokenAvailable && opts.block !== 'not_inspected') return 'stored_token';
  if (opts.connections > 0) return 'connection';
  return opts.block === 'not_inspected' ? 'skip' : 'token';
}

/** Whether the stored token is a choice: a runner can read with it, or several can and one must be named. */
export function storedTokenOffered(choice: StoredTokenChoice | null | undefined): boolean {
  return !!choice && (choice.available || choice.reason === 'runner_choice_required');
}

/** Error code the from-URL stream answers a private or missing repository with. */
const REPOSITORY_NOT_ACCESSIBLE = 'REPOSITORY_NOT_ACCESSIBLE';
/** The Git host's request limit (during the analysis) — also any platform rate limit (before it). */
const RATE_LIMIT_EXCEEDED = 'RATE_LIMIT_EXCEEDED';

/**
 * Why the tab asks how to read the repository: it couldn't be read, the host's
 * request limit is used up (with the server's reason), or it is on a
 * self-hosted server, which is only ever read through a connection.
 */
export type RepoReadBlock = { kind: 'not_accessible' } | { kind: 'rate_limited'; message: string } | { kind: 'not_inspected' };

/**
 * Everything behind "generate a pipeline from a Git URL": the form inputs, the
 * AI provider selection, the SSE generation run, and the analysis / plugin
 * status the stream reports along the way.
 *
 * This was thirteen `useState`s inline in `GitUrlTab`, which made the component
 * a 571-line mix of a long-running async protocol and its own markup.
 */
export function useRepoAnalysis({ initialUrl, autoGenerate, autoGenerateAllowed = true, deployTarget }: UseRepoAnalysisOptions) {
  const [gitUrl, setGitUrl] = useState(initialUrl || '');
  // The URL the current draft was generated from (what its review reads connections for).
  const [draftGitUrl, setDraftGitUrl] = useState('');
  const [repoToken, setRepoToken] = useState('');
  // The Git host a pasted token was typed for: a token never follows the URL to another host.
  const tokenHostRef = useRef(repositoryLocation(initialUrl ?? '')?.host ?? null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<RepoAnalysisData | null>(null);
  const [checkingPlugins, setCheckingPlugins] = useState(false);
  const [missingPlugins, setMissingPlugins] = useState<MissingPluginProposal | null>(null);
  const [pluginStatus, setPluginStatus] = useState<PluginCreationStatus | null>(null);
  // The provider said 401/403/404: the tab asks how to read it (RepoReadPrompt).
  // Kept across retries with another way — cleared by a new URL or a successful read.
  const [readBlock, setReadBlock] = useState<RepoReadBlock | null>(null);
  const repoNotAccessible = readBlock !== null;
  // Whether the org's stored GitHub token could read it (the answer's details), and the person's choice.
  const [storedToken, setStoredToken] = useState<StoredTokenChoice | null>(null);
  const [readMode, setReadModeState] = useState<RepoReadMode>('token');
  // Once the person answers, the default is never applied over their answer again.
  const readModeTouchedRef = useRef(false);
  const setReadMode = useCallback((mode: RepoReadMode) => { readModeTouchedRef.current = true; setReadModeState(mode); }, []);
  // The account's usable connections for the repository (the "Read through a
  // connection" choice), the one to read through, and why the last read failed.
  const [readConnections, setReadConnections] = useState<SourceConnectionDto[] | null>(null);
  const [readConnectionArn, setReadConnectionArn] = useState('');
  const [connectionProblem, setConnectionProblem] = useState<ConnectionReadProblem | null>(null);
  // The runner's clone, while a read through a connection runs (the `inspecting` events).
  const [inspectState, setInspectState] = useState<string | null>(null);
  // The review's choices for the source (patched client-side; re-sent on a regeneration).
  const [target, setTarget] = useState<RepoTargetChoice>({ branch: '', subdirectory: '', runOnPush: true, connectionArn: '' });
  const updateTarget = useCallback((patch: Partial<RepoTargetChoice>) => setTarget((t) => ({ ...t, ...patch })), []);

  // The Git URL form checks the Ask agent's model is answering before making it
  // the default; when it is not, the local provider is selected instead.
  const ai = useAIProviders(() => api.getAIProviders(), { askAgent: true });
  const { generating, error, preview: previewJson, setError, setPreview: setPreviewJson, incomplete, failed, cancel, generate } = useAiStreamGeneration();
  const draft = useGeneratedDraft(setPreviewJson);
  const { reset: resetDraft, onPartial, accept } = draft;

  // Set on unmount (e.g. the create modal closes or the user switches tab
  // mid-generation) so the async SSE loop stops consuming events + stops
  // calling setState on a dead component, and the generator's abort/`finally`
  // fires (server-side git clone is torn down).
  const cancelledRef = useUnmountedRef();

  /**
   * Typing a new URL invalidates whatever the last run found, so the URL setter
   * clears the previous error and analysis with it.
   */
  const changeGitUrl = useCallback((value: string) => {
    setGitUrl(value);
    const host = repositoryLocation(value)?.host ?? null;
    if (host) {
      if (tokenHostRef.current && host !== tokenHostRef.current) setRepoToken('');
      tokenHostRef.current = host;
    }
    setError(null);
    setAnalysis(null);
    setReadBlock(null);
    setStoredToken(null);
    setReadModeState('token');
    readModeTouchedRef.current = false;
    setReadConnections(null);
    setReadConnectionArn('');
    setConnectionProblem(null);
  }, [setError]);

  /**
   * Analyze + generate. `choice` (a "Regenerate with these" from the review)
   * names the branch / directory to read and the trigger / connection the
   * source gets; without it the URL's own branch and directory are read.
   */
  // A URL carrying credentials is refused before anything is sent (the field says why).
  const urlProblem = gitUrlCredentialProblem(gitUrl);
  const viaAgent = routesViaAskAgent(ai.selectedProvider);
  // The read the person can actually make: a choice no longer offered (the stored
  // token after it couldn't read, or anything but a pasted token through the Ask
  // agent) falls back to pasting a token — never a choice the prompt doesn't show.
  const fallbackMode: RepoReadMode = readBlock?.kind === 'not_inspected' ? 'skip' : 'token';
  const effectiveReadMode: RepoReadMode = (readMode === 'stored_token' && !storedTokenOffered(storedToken))
    || (readMode === 'connection' && !(readConnections && readConnections.length > 0))
    || (readMode !== 'token' && viaAgent)
    ? fallbackMode
    : readMode;

  // Asked how to read it: which connections the account has for the repository
  // (through the "Deploy with" runner / region when one is chosen). None through the Ask agent.
  const runnerId = deployTarget?.runnerId;
  const region = deployTarget?.region;
  const askingKind = readBlock?.kind ?? null;
  useEffect(() => {
    if (!askingKind || viaAgent || !repositoryLocation(gitUrl)) return undefined;
    const controller = new AbortController();
    void (async () => {
      let usable: SourceConnectionDto[] = [];
      let lastUsed: string | null = null;
      try {
        const res = await api.getSourceOptions({ gitUrl: lookupGitUrl(gitUrl), ...(runnerId ? { runnerId } : {}), ...(region ? { region } : {}) }, { signal: controller.signal });
        if (res?.data?.available) {
          usable = usableConnections(res.data);
          lastUsed = res.data.lastUsedConnectionArn;
        }
      } catch {
        // No listing: no connection choice (the other answers stay).
      }
      if (controller.signal.aborted) return;
      setReadConnections(usable);
      setReadConnectionArn((arn) => (usable.some((c) => c.arn === arn) ? arn : (usable.find((c) => c.arn === lastUsed) ?? usable[0])?.arn ?? ''));
    })();
    return () => controller.abort();
  }, [askingKind, viaAgent, gitUrl, runnerId, region]);

  // The first answer is chosen for the person once the connections are known — never over theirs.
  useEffect(() => {
    if (!askingKind || readModeTouchedRef.current || readConnections === null) return;
    setReadModeState(defaultReadMode({ storedTokenAvailable: !!storedToken?.available, connections: readConnections.length, block: askingKind }));
  }, [askingKind, readConnections, storedToken]);

  const runGenerate = useCallback(async (choice?: RepoTargetChoice) => {
    if (!gitUrl.trim()) {
      setError('Please enter a Git repository URL.');
      return;
    }
    if (urlProblem) {
      setError(urlProblem);
      return;
    }
    if (!ai.selectedProvider || !ai.selectedModel) {
      setError('Please select a provider and model.');
      return;
    }

    setAnalyzing(true);
    setAnalysis(null);
    resetDraft();
    setCheckingPlugins(false);
    setMissingPlugins(null);
    setPluginStatus(null);
    setDraftGitUrl(gitUrl.trim());
    if (!choice) setTarget((t) => ({ ...t, branch: '', subdirectory: '' }));

    const keyToUse = ai.customApiKey.trim() || undefined;
    // After REPOSITORY_NOT_ACCESSIBLE the person's choice decides how it is read:
    // the stored token or no read at all (never with a pasted token), or the token they paste.
    const repoRead = repoNotAccessible && effectiveReadMode !== 'token' ? effectiveReadMode : undefined;
    const tokenToUse = repoRead ? undefined : repoToken.trim() || undefined;
    // A stored-token read goes through the "Deploy with" runner (and region) when
    // one is chosen; a read through a connection through its runner, in the connection's region.
    const via = repoRead === 'stored_token' && deployTarget
      ? { runnerId: deployTarget.runnerId, region: deployTarget.region }
      : repoRead === 'connection' && deployTarget ? { runnerId: deployTarget.runnerId } : {};
    // Read through a connection, and it becomes the generated source's too.
    const arn = (repoRead === 'connection' ? readConnectionArn : choice?.connectionArn.trim()) || undefined;
    setConnectionProblem(null);
    setInspectState(null);
    // A RATE_LIMIT_EXCEEDED once the analysis has started is the Git host's limit;
    // before it (no `analyzing` event yet) it is the platform's own, a plain error.
    let analysisStarted = false;

    await generate<GeneratedDraftResult>({
      // Via the Ask agent the repo is analyzed by its propose_pipeline_from_repo
      // tool (the adapter re-emits the analysis as `analyzed`); it drafts only.
      // Its tool forwards only the URL, so a chosen branch / directory rides in
      // the browse URL the pipeline service parses back out.
      // Neither path creates plugins: the direct one PROPOSES the missing ones.
      stream: (signal) => (viaAgent
        ? streamAgentDraft('pipeline-from-repo', choice ? browseUrl(gitUrl, choice.branch, choice.subdirectory) : gitUrl.trim(), ai.selectedModel, { repoToken: tokenToUse, signal })
        : api.streamPipelineFromUrl(gitUrl.trim(), ai.selectedProvider, ai.selectedModel, {
          apiKey: keyToUse,
          repoToken: tokenToUse,
          ...(choice ? { branch: choice.branch.trim() || undefined, subdirectory: choice.subdirectory.trim(), runOnPush: choice.runOnPush } : {}),
          ...(arn ? { connectionArn: arn } : {}),
          ...(repoRead ? { repoRead } : {}),
          ...via,
          signal,
        })),
      cancelledRef,
      onPartial,
      onDone: (data) => accept(data, 'generate'),
      onError: (event) => {
        // A read through a connection that didn't happen: the question stays, saying why.
        if (event.code === REPOSITORY_CONNECTION_READ_FAILED) {
          const details = event.details as { updateCommand?: string } | undefined;
          setConnectionProblem({ message: event.message ?? 'Reading the repository through the connection failed.', ...(details?.updateCommand ? { updateCommand: details.updateCommand } : {}) });
          return;
        }
        // Several runners could read with the stored token and none was named: the
        // choice stays, and says to pick one under "Deploy with".
        if (event.code === REPOSITORY_STORED_TOKEN_UNAVAILABLE && (event.details as { reason?: string } | undefined)?.reason === 'runner_choice_required') {
          setStoredToken({ available: true, reason: 'runner_choice_required' });
          return;
        }
        const hostLimit = event.code === RATE_LIMIT_EXCEEDED && analysisStarted;
        if (event.code !== REPOSITORY_NOT_ACCESSIBLE && !hostLimit) return;
        const offered = (event.details as { storedToken?: StoredTokenChoice } | undefined)?.storedToken ?? null;
        // The first time it is asked, the stored token is chosen when a runner can read with it
        // (a connection, once the account's are known — see the default above).
        if (!repoNotAccessible) setReadModeState(offered?.available ? 'stored_token' : 'token');
        setReadBlock(hostLimit ? { kind: 'rate_limited', message: event.message ?? '' } : { kind: 'not_accessible' });
        setStoredToken(offered);
      },
      onEvent: (event) => {
        switch (event.type) {
          case 'analyzing':
            analysisStarted = true;
            setAnalyzing(true);
            break;
          case 'inspecting':
            setInspectState(((event.data as { state?: string } | undefined)?.state) ?? 'running');
            break;
          case 'analyzed':
            setAnalyzing(false);
            setInspectState(null);
            if (event.data) {
              const a = event.data as RepoAnalysisData;
              setAnalysis(a);
              // It was read (or deliberately not): the "how should it be read?" question is answered —
              // except a self-hosted server read from its URL alone, which a connection can still read.
              const selfHostedUnread = a.inspected === false && a.provider === 'unknown' && repoRead !== 'skip' && !viaAgent;
              setReadBlock(selfHostedUnread ? { kind: 'not_inspected' } : null);
              if (selfHostedUnread) readModeTouchedRef.current = false;
              // The review starts from what was analyzed.
              setTarget((t) => ({ ...t, branch: a.branch ?? a.defaultBranch ?? '', subdirectory: a.subdirectory ?? '' }));
            }
            break;
          case 'checking-plugins':
            setCheckingPlugins(true);
            break;
          case 'missing-plugins':
            setCheckingPlugins(false);
            if (event.data) setMissingPlugins(event.data as MissingPluginProposal);
            break;
        }
      },
      onSettled: () => { setAnalyzing(false); setInspectState(null); },
    });
  }, [gitUrl, urlProblem, repoToken, repoNotAccessible, effectiveReadMode, readConnectionArn, viaAgent, deployTarget, ai.selectedProvider, ai.selectedModel, ai.customApiKey, generate, setError, resetDraft, onPartial, accept, cancelledRef]);

  /**
   * Refine the draft: the instruction plus the current draft as
   * `previousConfig` (see `refineStream`). The review's source choices are
   * kept — they are re-applied to whatever comes back.
   */
  const { selectedProvider, selectedModel, customApiKey } = ai;
  const refine = useCallback(async (instruction: string, current: BuilderProps) => {
    if (!instruction.trim() || !selectedProvider || !selectedModel) return;
    await generate<GeneratedDraftResult>({
      stream: (signal) => refineStream({ selectedProvider, selectedModel, customApiKey }, instruction.trim(), current, signal),
      cancelledRef,
      onDone: (data) => accept(data, 'refine'),
    });
  }, [selectedProvider, selectedModel, customApiKey, generate, cancelledRef, accept]);

  /**
   * Create the placeholder plugins the user confirmed — only those names, and
   * only on this explicit action: a model's output never creates anything by
   * itself. The server re-checks each name and creates it as the user.
   */
  const createPlugins = useMutation({
    fn: (names: string[]) => api.createMissingPlugins(names),
    invalidates: ['plugins'],
    errorFallback: 'Failed to create the plugins.',
    onSuccess: (res) => {
      if (res.data) setPluginStatus(res.data);
      setMissingPlugins(null);
    },
    // The run's error banner is the stream's; a failed creation shows there too.
    onError: (_err, message) => setError(message),
  });
  const creatingPlugins = createPlugins.pending;
  const { run: runCreatePlugins } = createPlugins;
  const confirmMissingPlugins = useCallback(async (names: string[]) => {
    if (names.length === 0) return;
    setError(null);
    await runCreatePlugins(names);
  }, [setError, runCreatePlugins]);

  // Auto-generate when initialUrl + autoGenerate are set. Fires exactly once,
  // when both provider and model are non-empty AND providers have finished
  // loading. `autoGenAttemptedRef` — not a trimmed dependency list — is what
  // makes it once-only, so the effect can depend on everything it reads: the
  // guard flips before the first call and short-circuits every later run.
  const autoGenAttemptedRef = useRef(false);
  useEffect(() => {
    if (
      autoGenerate &&
      initialUrl &&
      ai.selectedProvider &&
      ai.selectedModel &&
      !ai.loading &&
      autoGenerateAllowed &&
      !autoGenAttemptedRef.current
    ) {
      autoGenAttemptedRef.current = true;
      void runGenerate();
    }
  }, [autoGenerate, autoGenerateAllowed, initialUrl, ai.loading, ai.selectedProvider, ai.selectedModel, runGenerate]);

  return {
    gitUrl, setGitUrl: changeGitUrl,
    urlProblem,
    draftGitUrl,
    repoToken, setRepoToken,
    analyzing,
    analysis,
    draft,
    checkingPlugins,
    missingPlugins,
    creatingPlugins,
    confirmMissingPlugins,
    pluginStatus,
    ai,
    generating,
    error,
    setError,
    previewJson, setPreviewJson,
    incomplete,
    failed,
    readBlock,
    storedToken,
    readMode: effectiveReadMode, setReadMode,
    readConnections, readConnectionArn, setReadConnectionArn, connectionProblem,
    inspectState,
    cancel,
    target, updateTarget,
    generate: runGenerate,
    refine,
  };
}
