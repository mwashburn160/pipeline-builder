import { useImperativeHandle, forwardRef, useId, useEffect, useEffectEvent, useRef, useState } from 'react';
import { GitBranch, Loader } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { AiProviderModelPicker } from '@/components/ui/AiProviderModelPicker';
import { useRepoAnalysis } from '@/hooks/internal/useRepoAnalysis';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { RepoReadPrompt } from '@/components/pipeline/RepoReadPrompt';
import { AnalysisResultPanel, MissingPluginsPanel, PluginStatusPanel } from '@/components/pipeline/AnalysisResultPanel';
import { AIServedBy } from '@/components/ui/AIServedBy';
import { AIQuotaHint } from '@/components/ui/AIQuotaHint';
import { useAIQuota } from '@/hooks/useAIQuota';
import { aiKeySource, aiQuotaBlocked } from '@/lib/ai-quota';
import { draftNameOf, GeneratedConfigReview, GenerationProgress, stageProgress, useGeneratedProps } from '@/components/pipeline/GeneratedConfigReview';
import { useReportDraftName, type DeployWithChoice, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { SourceConnectionPicker } from '@/components/pipeline/SourceConnectionPicker';
import type { SourcePick } from '@/lib/pipeline-source-draft';
import type { SourceSummary } from '@/lib/source-options';
import { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';
import { routesViaAskAgent } from '@/lib/ai-constants';
import { PipelineNamesModal, repoNameFromGitUrl } from '@/components/pipeline/PipelineNamesModal';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { IDLE_PIPELINE_CHECK, useReportCheckDraft, type CheckDraft, type PipelineCheckState } from '@/hooks/usePipelineCheck';
import { gitBranchProblem, repositoryLocation, subdirectoryProblem } from '@pipeline-builder/api-core/pipeline-source';
import { FormField } from '@/components/ui/FormField';
import { Switch } from '@/components/ui/Switch';
import { asGeneratedStages, asGeneratedSynth, type BuilderProps } from '@/types';

/** What the runner's clone is doing, as the progress line says it. */
const INSPECT_STATE_TEXT: Readonly<Record<string, string>> = {
  starting: 'starting the build',
  queued: 'waiting for the build to start',
  running: 'cloning and reading the build files',
  succeeded: 'done',
};

/** Methods exposed to the parent modal via ref. */
export interface GitUrlTabRef {
  /** Returns generated BuilderProps, or null if not yet generated. */
  getProps: () => Promise<BuilderProps | null>;
  /** Returns the AI-generated description string. */
  getDescription: () => string;
  /** Returns the AI-generated keywords as a comma-separated string. */
  getKeywords: () => string;
  /** The pipeline was created from this tab's draft (reports accepted / edited-then-accepted). */
  markAccepted: () => void;
  /**
   * The props to CREATE with, organization = the org's pipeline identity. When
   * the generated configuration has no project, asks for it first (default: the
   * repository's name) — registering, deploying and running it need one. Null
   * when nothing was generated, the project is invalid, or the person cancelled.
   */
  getPropsForCreate: () => Promise<BuilderProps | null>;
}

/** Props for the GitUrlTab component. */
interface GitUrlTabProps {
  /** Whether the tab inputs should be disabled. */
  disabled?: boolean;
  /** Optional pre-filled Git URL (from dashboard home). */
  initialUrl?: string;
  /** If true, auto-starts generation when initialUrl is provided. */
  autoGenerate?: boolean;
  /** The generated draft's name (project, pipeline name) as it settles — null while there is none usable. */
  onDraftChange?: (draft: PipelineDraftName | null) => void;
  /** The draft the modal's Check validates (null while there is none, or it is streaming). */
  onCheckDraft?: (draft: CheckDraft | null) => void;
  /** The modal's Check of this tab's draft (idle outside the modal). */
  check?: PipelineCheckState;
  /** Whether the tab holds a draft the discard prompt must protect. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Move the draft (wrapper JSON) into the Upload tab's editor. */
  onEditJson?: (json: string) => void;
  /** The analyzed repository's Git provider (null before an analysis). */
  onGitProviderChange?: (provider: string | null) => void;
  /** The create form's "Deploy with" runner and region — whose account the Source connection lists. */
  deployTarget?: DeployWithChoice | null;
  /** The runner's account and how the source reads (the create form's deploy summary); null without a draft. */
  onSourceSummaryChange?: (summary: SourceSummary | null) => void;
}

const GitUrlTab = forwardRef<GitUrlTabRef, GitUrlTabProps>(
  ({ disabled, initialUrl, autoGenerate, onDraftChange, onCheckDraft, check = IDLE_PIPELINE_CHECK, onDirtyChange, onEditJson, onGitProviderChange, deployTarget, onSourceSummaryChange }, ref) => {
    const uid = useId();
    const { can } = useAuthGuard();
    // Whether an automatic start may run (set below once the quota is read).
    const [autoGenerateAllowed, setAutoGenerateAllowed] = useState(false);
    const { organization } = usePipelineIdentity();
    // The "Name the pipeline" prompt on Create, while it is open (its initial project).
    const [namesPrompt, setNamesPrompt] = useState<{ initialProject: string } | null>(null);
    const namesAnswer = useRef<((project: string | null) => void) | null>(null);
    const answerNames = (project: string | null) => {
      setNamesPrompt(null);
      const resolve = namesAnswer.current;
      namesAnswer.current = null;
      resolve?.(project);
    };
    // The create modal closing mid-prompt settles the pending Create (as a cancel).
    useEffect(() => () => {
      namesAnswer.current?.(null);
      namesAnswer.current = null;
    }, []);
    const {
      gitUrl, setGitUrl, urlProblem, draftGitUrl,
      repoToken, setRepoToken,
      analyzing, analysis,
      draft: generated,
      checkingPlugins, missingPlugins, creatingPlugins, confirmMissingPlugins, pluginStatus,
      ai, generating, error, setError,
      previewJson, setPreviewJson,
      incomplete, failed, readBlock, storedToken, readMode, setReadMode,
      readConnections, readConnectionArn, setReadConnectionArn, connectionProblem, inspectState, cancel,
      target, updateTarget,
      generate: runGenerate,
      refine,
    } = useRepoAnalysis({ initialUrl, autoGenerate, autoGenerateAllowed, deployTarget });
    const {
      generatedProps, setGeneratedProps, stageCount, generatedDescription, generatedKeywords,
      projectOverride, setProjectOverride, servedBy, usage, draftId, validationWarnings,
    } = generated;
    // Read on open and after each generation — "N AI calls left" before the click.
    const { quota, loaded: quotaLoaded } = useAIQuota(generating);
    const keySource = aiKeySource(ai);
    const quotaBlocked = aiQuotaBlocked(quota?.summary, keySource);
    // An automatic start waits for the quota read, and never spends a used-up quota.
    const gateOpen = quotaLoaded && !quotaBlocked;
    useEffect(() => { setAutoGenerateAllowed(gateOpen); }, [gateOpen]);
    const handleGenerate = () => { void runGenerate(); };
    const canGenerate = !disabled && !generating && !ai.aiDisabled && !quotaBlocked && !!gitUrl.trim() && !urlProblem;

    // How the source reads the repository: the review's connection (target.connectionArn,
    // also sent to a regeneration) or the org's stored GitHub token.
    const [readsWithToken, setReadsWithToken] = useState(false);
    const sourcePick: SourcePick = readsWithToken ? { type: 'github' } : { type: 'codestar', connectionArn: target.connectionArn };
    const pickSource = (pick: SourcePick) => {
      setReadsWithToken(pick.type === 'github');
      updateTarget({ connectionArn: pick.type === 'codestar' ? pick.connectionArn : '' });
    };
    // The repository the draft was generated for: a draft of ANOTHER repository
    // starts its source choice over (a connection or token chosen for the last one
    // says nothing about this one), and the picker remounts with nothing touched.
    const draftLocation = repositoryLocation(draftGitUrl);
    const draftRepoKey = draftLocation ? `${draftLocation.host}/${draftLocation.path}` : '';
    useEffect(() => {
      setReadsWithToken(false);
      updateTarget({ connectionArn: '' });
    }, [draftRepoKey, updateTarget]);
    const { onPluginChange, onRemoveStep, onRemoveStage, removal, undoRemoval, withOverrides, projectError } = useGeneratedProps({
      generatedProps, setGeneratedProps, setPreviewJson, projectOverride, organization,
      sourceOverrides: { source: sourcePick, branch: target.branch, runOnPush: target.runOnPush },
    });
    const draft = generating ? null : withOverrides();
    useReportDraftName(onDraftChange, draftNameOf(draft, projectError));
    // No draft, no source to summarize.
    const hasDraft = !!draft;
    useEffect(() => { if (!hasDraft) onSourceSummaryChange?.(null); }, [hasDraft, onSourceSummaryChange]);

    // Referenced plugins the org lacks (the stream's proposal) and the draft
    // still uses: the create would build a pipeline whose steps cannot resolve.
    const stillMissing = missingPlugins ? missingNamesIn(draft, [...missingPlugins.proposed, ...missingPlugins.refused.map((r) => r.name)]) : [];
    const tabProblems = stillMissing.map((name) => `The plugin "${name}" doesn't exist in your organization yet — create its placeholder above, or pick another plugin in Review Plugins.`);
    useReportCheckDraft(onCheckDraft, draft ? { props: draft, description: generatedDescription || undefined, generatorWarnings: validationWarnings, tabProblems } : null);
    useEffect(() => { onDirtyChange?.(!!generatedProps || generating); }, [generatedProps, generating, onDirtyChange]);
    const analyzedProvider = analysis?.provider ?? null;
    useEffect(() => { onGitProviderChange?.(analyzedProvider); }, [analyzedProvider, onGitProviderChange]);

    const branchProblem = target.branch.trim() ? gitBranchProblem(target.branch.trim()) : null;
    const subdirProblem = subdirectoryProblem(target.subdirectory.trim());
    const analyzedTarget = analysis ? { branch: analysis.branch ?? analysis.defaultBranch, subdirectory: analysis.subdirectory ?? '' } : null;
    const targetChanged = !!analyzedTarget && (target.subdirectory.trim() !== analyzedTarget.subdirectory || (!!target.branch.trim() && target.branch.trim() !== analyzedTarget.branch));
    const regenerateWithTarget = () => { void runGenerate(target); };
    const editJson = () => {
      const current = withOverrides();
      if (current) onEditJson?.(generated.editJson(current));
    };

    // What became of each generated draft (the AI usage report's acceptance
    // rate). A draft is OFFERED when a generation settles with one — edits made
    // after that (plugin swaps, overrides) are what `edited_accepted` compares.
    const draftOutcome = useAiDraftOutcome();
    const generationSettled = useEffectEvent(() => {
      const offered = withOverrides();
      if (offered) draftOutcome.offered(routesViaAskAgent(ai.selectedProvider) ? 'agent' : 'pipeline-generate', offered, draftId);
    });
    useEffect(() => {
      if (!generating) generationSettled();
    }, [generating]);

    useImperativeHandle(ref, () => ({
      getProps: async (): Promise<BuilderProps | null> => {
        const props = withOverrides();
        if (!props) setError('Generate a configuration first using the button above.');
        return props;
      },
      getDescription: () => generatedDescription,
      getKeywords: () => generatedKeywords,
      markAccepted: () => draftOutcome.accepted(withOverrides()),
      getPropsForCreate: async (): Promise<BuilderProps | null> => {
        const props = withOverrides();
        if (!props) {
          setError('Generate a configuration first using the button above.');
          return null;
        }
        const project = props.project?.trim() ?? '';
        if (project) {
          if (projectError) {
            setError(projectError);
            return null;
          }
          return props;
        }
        const named = await new Promise<string | null>((resolve) => {
          namesAnswer.current?.(null);
          namesAnswer.current = resolve;
          setNamesPrompt({ initialProject: analysis?.repo || repoNameFromGitUrl(draftGitUrl || gitUrl) });
        });
        if (!named) return null;
        // Show what it was created with in the review's field too.
        setProjectOverride(named);
        return { ...props, project: named };
      },
    }));

    if (ai.loading) {
      return (
        <div className="flex items-center justify-center py-12">
          <LoadingSpinner size="md" className="mr-3" />
          <span className="text-sm text-fg-muted">Loading AI providers...</span>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <FormField
          label="Git repository URL"
          error={urlProblem ?? undefined}
          hint={(
            <>
              GitHub, GitLab and Bitbucket repositories are inspected (a <code>/tree/&lt;branch&gt;/&lt;dir&gt;</code> URL picks the branch and directory).
              A self-hosted URL is accepted but not inspected: the pipeline is generated from the URL alone, and deploying it needs an AWS CodeConnections connection for that host (GitHub Enterprise Server or GitLab self-managed).
            </>
          )}
        >
          <Input
            type="text"
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
            placeholder="https://github.com/owner/repo"
            className="text-sm"
            disabled={disabled || generating}
          />
        </FormField>

        <RepoReadPrompt
          block={readBlock}
          runnerChosen={!!deployTarget}
          storedToken={storedToken}
          offerStoredAndSkip={!routesViaAskAgent(ai.selectedProvider)}
          connections={readConnections}
          connectionArn={readConnectionArn}
          onConnectionChange={setReadConnectionArn}
          connectionProblem={connectionProblem}
          mode={readMode}
          onModeChange={setReadMode}
          token={repoToken}
          onTokenChange={setRepoToken}
          disabled={disabled || generating}
        />

        <AiProviderModelPicker ai={ai} disabled={disabled || generating} />

        {/* Generate Button — wraps under the AI-calls hint on a phone rather
            than squeezing its label onto two lines beside it. */}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {!ai.aiDisabled && <AIQuotaHint quota={quota} keySource={keySource} className="mr-auto" />}
          <Button
            onClick={handleGenerate}
            disabled={!canGenerate}
          >
            {generating ? (
              <>
                <LoadingSpinner size="sm" className="mr-2" />
                {analyzing ? 'Analyzing repository...' : 'Generating...'}
              </>
            ) : (
              <>
                <GitBranch className="w-4 h-4 mr-2" />
                Generate from URL
              </>
            )}
          </Button>
        </div>

        {generating && !previewJson && (inspectState ? (
          // A read through a connection: the runner's clone, about a minute — and the person can stop it.
          <div className="space-y-2">
            <GenerationProgress
              title="Reading the repository through the connection… (about a minute)"
              detail={`Cloning in your AWS account — ${INSPECT_STATE_TEXT[inspectState] ?? inspectState}`}
            />
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={cancel}>Cancel</Button>
            </div>
          </div>
        ) : (
          <GenerationProgress
            title={analyzing ? 'Analyzing repository structure...' : 'Generating pipeline configuration...'}
            detail={analyzing ? 'Scanning files, languages, and frameworks' : stageProgress(stageCount)}
          />
        ))}

        {/* Error — after a failed generation it is the ONE panel, with Regenerate
            (the review's "didn't finish" notice is only for a run that ended
            with neither a result nor an error). */}
        <ErrorAlert
          message={error || ai.error}
          onRetry={failed && error && canGenerate ? handleGenerate : undefined}
          retryLabel="Regenerate"
        />

        {analysis && <AnalysisResultPanel analysis={analysis} />}

        <GeneratedConfigReview
          generatedProps={generatedProps}
          draft={draft}
          previewJson={previewJson}
          generating={generating}
          disabled={disabled}
          projectOverride={projectOverride}
          setProjectOverride={setProjectOverride}
          organization={organization}
          onPluginChange={onPluginChange}
          onRemoveStep={onRemoveStep}
          onRemoveStage={onRemoveStage}
          removal={removal}
          onUndoRemoval={undoRemoval}
          sourceConnection={(
            <SourceConnectionPicker
              key={draftRepoKey}
              gitUrl={draftGitUrl}
              deployTarget={deployTarget}
              value={sourcePick}
              onChange={pickSource}
              repoVisibility={analysis?.visibility}
              onSummaryChange={onSourceSummaryChange}
              disabled={disabled || generating}
            />
          )}
          sourceFields={(
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField label="Branch" error={branchProblem ?? undefined}>
                  <Input type="text" value={target.branch} onChange={(e) => updateTarget({ branch: e.target.value })} placeholder={analysis?.defaultBranch ?? 'main'} className="text-sm" disabled={disabled || generating} />
                </FormField>
                <FormField label="Subdirectory" error={subdirProblem ?? undefined} hint="Leave empty for the repository root.">
                  <Input type="text" value={target.subdirectory} onChange={(e) => updateTarget({ subdirectory: e.target.value })} placeholder="services/api" className="text-sm" disabled={disabled || generating} />
                </FormField>
              </div>
              <div className="flex items-center gap-3">
                <Switch id={`${uid}-run-on-push`} checked={target.runOnPush} onChange={(runOnPush) => updateTarget({ runOnPush })} aria-label="Run on push" disabled={disabled || generating} />
                <label htmlFor={`${uid}-run-on-push`} className="text-sm text-fg-muted">
                  Run on push {target.runOnPush ? '— a run starts on every push to the branch' : '— runs start only when you start them'}
                </label>
              </div>
              {targetChanged && (
                <div className="flex items-center justify-between gap-3 rounded-lg bg-info-bg border border-info-border p-3">
                  <p className="text-xs text-info-strong">The build steps were generated for {analyzedTarget!.subdirectory ? `"${analyzedTarget!.subdirectory}"` : 'the repository root'} on {analyzedTarget!.branch}. Regenerate to read the new branch / directory.</p>
                  <Button variant="secondary" size="sm" onClick={regenerateWithTarget} disabled={disabled || generating || !!branchProblem || !!subdirProblem || quotaBlocked}>
                    Regenerate with these
                  </Button>
                </div>
              )}
            </div>
          )}
          check={check}
          generatorWarnings={validationWarnings}
          tabProblems={tabProblems}
          incomplete={incomplete}
          onRegenerate={handleGenerate}
          onEditJson={editJson}
          onRefine={(instruction) => { const current = withOverrides(); if (current) void refine(instruction, current); }}
          regenerateHint="or regenerate with a different URL."
        >
          {checkingPlugins && (
            <div className="rounded-xl bg-info-bg border border-info-border p-4">
              <div className="flex items-center gap-2">
                <Loader className="w-4 h-4 text-brand animate-spin" />
                <span className="text-sm text-info-strong font-medium">Checking referenced plugins...</span>
              </div>
            </div>
          )}
          {missingPlugins && (
            <MissingPluginsPanel
              proposal={missingPlugins}
              creating={creatingPlugins}
              disabled={disabled || generating}
              canCreate={can('plugins:write')}
              onConfirm={(names) => { void confirmMissingPlugins(names); }}
            />
          )}
          {pluginStatus && <PluginStatusPanel status={pluginStatus} />}
        </GeneratedConfigReview>
        {generatedProps && <AIServedBy servedBy={servedBy} usage={usage} />}
        {namesPrompt && (
          <PipelineNamesModal
            initialProject={namesPrompt.initialProject}
            organization={organization}
            onConfirm={(project) => answerNames(project)}
            onCancel={() => answerNames(null)}
          />
        )}
      </div>
    );
  },
);

/** Which of `names` the draft's synth or stage steps still reference. */
function missingNamesIn(props: BuilderProps | null, names: readonly string[]): string[] {
  if (!props || names.length === 0) return [];
  const used = new Set<string>();
  const synth = props.synth ? asGeneratedSynth(props.synth) : null;
  if (synth?.plugin?.name) used.add(synth.plugin.name);
  for (const stage of asGeneratedStages(props.stages)) {
    for (const step of stage.steps ?? []) if (step.plugin?.name) used.add(step.plugin.name);
  }
  return [...new Set(names)].filter((n) => used.has(n));
}

GitUrlTab.displayName = 'GitUrlTab';
export default GitUrlTab;
