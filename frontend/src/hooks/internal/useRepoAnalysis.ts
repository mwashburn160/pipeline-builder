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
import type { RepoVisibility } from '@pipeline-builder/api-core/pipeline-source';
import { formatJSON } from '@/lib/constants';
import { useUnmountedRef } from '../useUnmountedRef';
import type { RepoReadMode, StoredTokenChoice } from '@/components/pipeline/RepoReadPrompt';
import type { AIServedByInfo, AIUsageInfo } from '@/components/ui/AIServedBy';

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
}

/** What the review chose for the generated source, re-sent on a regeneration. */
export interface RepoTargetChoice {
  branch: string;
  subdirectory: string;
  runOnPush: boolean;
  connectionArn: string;
}

/** Error code the from-URL stream answers a private or missing repository with. */
const REPOSITORY_NOT_ACCESSIBLE = 'REPOSITORY_NOT_ACCESSIBLE';

/**
 * Everything behind "generate a pipeline from a Git URL": the form inputs, the
 * AI provider selection, the SSE generation run, and the analysis / plugin
 * status the stream reports along the way.
 *
 * This was thirteen `useState`s inline in `GitUrlTab`, which made the component
 * a 571-line mix of a long-running async protocol and its own markup.
 */
export function useRepoAnalysis({ initialUrl, autoGenerate, autoGenerateAllowed = true }: UseRepoAnalysisOptions) {
  const [gitUrl, setGitUrl] = useState(initialUrl || '');
  const [repoToken, setRepoToken] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<RepoAnalysisData | null>(null);
  const [generatedProps, setGeneratedProps] = useState<BuilderProps | null>(null);
  const [stageCount, setStageCount] = useState(0);
  const [generatedDescription, setGeneratedDescription] = useState('');
  const [generatedKeywords, setGeneratedKeywords] = useState('');
  const [checkingPlugins, setCheckingPlugins] = useState(false);
  const [missingPlugins, setMissingPlugins] = useState<MissingPluginProposal | null>(null);
  const [pluginStatus, setPluginStatus] = useState<PluginCreationStatus | null>(null);
  const [served, setServed] = useState<{ servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string } | null>(null);
  const [projectOverride, setProjectOverride] = useState('');
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  // The provider said 401/403/404: the tab asks how to read it (RepoReadPrompt).
  // Kept across retries with another way — cleared by a new URL or a successful read.
  const [repoNotAccessible, setRepoNotAccessible] = useState(false);
  // Whether the org's stored GitHub token could read it (the answer's details), and the person's choice.
  const [storedToken, setStoredToken] = useState<StoredTokenChoice | null>(null);
  const [readMode, setReadMode] = useState<RepoReadMode>('token');
  // The review's choices for the source (patched client-side; re-sent on a regeneration).
  const [target, setTarget] = useState<RepoTargetChoice>({ branch: '', subdirectory: '', runOnPush: true, connectionArn: '' });
  const updateTarget = useCallback((patch: Partial<RepoTargetChoice>) => setTarget((t) => ({ ...t, ...patch })), []);

  // The Git URL form checks the Ask agent's model is answering before making it
  // the default; when it is not, the local provider is selected instead.
  const ai = useAIProviders(() => api.getAIProviders(), { askAgent: true });
  const { generating, error, preview: previewJson, setError, setPreview: setPreviewJson, incomplete, failed, generate } = useAiStreamGeneration();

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
    setError(null);
    setAnalysis(null);
    setRepoNotAccessible(false);
    setStoredToken(null);
    setReadMode('token');
  }, [setError]);

  /**
   * Analyze + generate. `choice` (a "Regenerate with these" from the review)
   * names the branch / directory to read and the trigger / connection the
   * source gets; without it the URL's own branch and directory are read.
   */
  const runGenerate = useCallback(async (choice?: RepoTargetChoice) => {
    if (!gitUrl.trim()) {
      setError('Please enter a Git repository URL.');
      return;
    }
    if (!ai.selectedProvider || !ai.selectedModel) {
      setError('Please select a provider and model.');
      return;
    }

    setAnalyzing(true);
    setAnalysis(null);
    setGeneratedProps(null);
    setStageCount(0);
    setGeneratedDescription('');
    setGeneratedKeywords('');
    setCheckingPlugins(false);
    setMissingPlugins(null);
    setPluginStatus(null);
    setServed(null);
    setProjectOverride('');
    setValidationWarnings([]);
    if (!choice) setTarget((t) => ({ ...t, branch: '', subdirectory: '' }));

    const keyToUse = ai.customApiKey.trim() || undefined;
    // After REPOSITORY_NOT_ACCESSIBLE the person's choice decides how it is read:
    // the stored token or no read at all (never with a pasted token), or the token they paste.
    const viaAgent = routesViaAskAgent(ai.selectedProvider);
    const repoRead = repoNotAccessible && !viaAgent && readMode !== 'token' ? readMode : undefined;
    const tokenToUse = repoRead ? undefined : repoToken.trim() || undefined;
    const arn = choice?.connectionArn.trim() || undefined;

    await generate<{ props: BuilderProps; description?: string; keywords?: string[]; servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string; validationWarnings?: string[] }>({
      // Via the Ask agent the repo is analyzed by its propose_pipeline_from_repo
      // tool (the adapter re-emits the analysis as `analyzed`); it drafts only.
      // Its tool forwards only the URL, so a chosen branch / directory rides in
      // the browse URL the pipeline service parses back out.
      // Neither path creates plugins: the direct one PROPOSES the missing ones.
      stream: (signal) => (routesViaAskAgent(ai.selectedProvider)
        ? streamAgentDraft('pipeline-from-repo', choice ? browseUrl(gitUrl, choice.branch, choice.subdirectory) : gitUrl.trim(), ai.selectedModel, { repoToken: tokenToUse, signal })
        : api.streamPipelineFromUrl(gitUrl.trim(), ai.selectedProvider, ai.selectedModel, {
          apiKey: keyToUse,
          repoToken: tokenToUse,
          ...(choice ? { branch: choice.branch.trim() || undefined, subdirectory: choice.subdirectory.trim(), runOnPush: choice.runOnPush } : {}),
          ...(arn ? { connectionArn: arn } : {}),
          ...(repoRead ? { repoRead } : {}),
          signal,
        })),
      cancelledRef,
      onPartial: (data) => {
        const d = data as Record<string, unknown>;
        if (Array.isArray(d.stages)) setStageCount(d.stages.length);
      },
      onDone: (data) => {
        setGeneratedProps(data.props);
        setPreviewJson(formatJSON(data.props));
        setGeneratedDescription(data.description || '');
        setGeneratedKeywords(Array.isArray(data.keywords) ? data.keywords.join(', ') : '');
        setProjectOverride(data.props.project || '');
        setValidationWarnings(Array.isArray(data.validationWarnings) ? data.validationWarnings : []);
        // The draft id rides with the served info: the tab reports the draft's outcome under it.
        setServed({ servedBy: data.servedBy, usage: data.usage, ...(data.draftId ? { draftId: data.draftId } : {}) });
      },
      onError: (event) => {
        if (event.code !== REPOSITORY_NOT_ACCESSIBLE) return;
        const offered = (event.details as { storedToken?: StoredTokenChoice } | undefined)?.storedToken ?? null;
        // The first time it is asked, the stored token is chosen when a runner can read with it.
        if (!repoNotAccessible) setReadMode(offered?.available ? 'stored_token' : 'token');
        setRepoNotAccessible(true);
        setStoredToken(offered);
      },
      onEvent: (event) => {
        switch (event.type) {
          case 'analyzing':
            setAnalyzing(true);
            break;
          case 'analyzed':
            setAnalyzing(false);
            if (event.data) {
              const a = event.data as RepoAnalysisData;
              setAnalysis(a);
              // It was read (or deliberately not): the "how should it be read?" question is answered.
              setRepoNotAccessible(false);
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
      onSettled: () => setAnalyzing(false),
    });
  }, [gitUrl, repoToken, repoNotAccessible, readMode, ai.selectedProvider, ai.selectedModel, ai.customApiKey, generate, setError, setPreviewJson, cancelledRef]);

  /**
   * Refine the draft: the instruction plus the current draft as
   * `previousConfig` (see `refineStream`). The review's source choices are
   * kept — they are re-applied to whatever comes back.
   */
  const { selectedProvider, selectedModel, customApiKey } = ai;
  const refine = useCallback(async (instruction: string, current: BuilderProps) => {
    if (!instruction.trim() || !selectedProvider || !selectedModel) return;
    await generate<{ props: BuilderProps; description?: string; keywords?: string[]; servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string; validationWarnings?: string[] }>({
      stream: (signal) => refineStream({ selectedProvider, selectedModel, customApiKey }, instruction.trim(), current, signal),
      cancelledRef,
      onDone: (data) => {
        setGeneratedProps(data.props);
        setPreviewJson(formatJSON(data.props));
        if (data.description) setGeneratedDescription(data.description);
        if (Array.isArray(data.keywords)) setGeneratedKeywords(data.keywords.join(', '));
        if (data.props.project) setProjectOverride(data.props.project);
        setValidationWarnings(Array.isArray(data.validationWarnings) ? data.validationWarnings : []);
        // The refined draft is a new draft: its outcome is reported under its own id.
        setServed({ servedBy: data.servedBy, usage: data.usage, ...(data.draftId ? { draftId: data.draftId } : {}) });
      },
    });
  }, [selectedProvider, selectedModel, customApiKey, generate, cancelledRef, setPreviewJson]);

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
    repoToken, setRepoToken,
    analyzing,
    analysis,
    generatedProps, setGeneratedProps,
    stageCount,
    generatedDescription,
    generatedKeywords,
    checkingPlugins,
    missingPlugins,
    creatingPlugins,
    confirmMissingPlugins,
    pluginStatus,
    servedBy: served?.servedBy,
    usage: served?.usage,
    draftId: served?.draftId,
    projectOverride, setProjectOverride,
    ai,
    generating,
    error,
    setError,
    previewJson, setPreviewJson,
    incomplete,
    failed,
    validationWarnings,
    repoNotAccessible,
    storedToken,
    readMode, setReadMode,
    target, updateTarget,
    generate: runGenerate,
    refine,
  };
}
