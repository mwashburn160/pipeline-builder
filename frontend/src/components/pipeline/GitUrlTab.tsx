import { useImperativeHandle, forwardRef, useId, useEffect, useEffectEvent, useRef, useState } from 'react';
import { GitBranch, Loader } from 'lucide-react';
import type { BuilderProps } from '@/types';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { AiProviderModelPicker } from '@/components/ui/AiProviderModelPicker';
import { useRepoAnalysis } from '@/hooks/internal/useRepoAnalysis';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { PrivateRepoFields } from '@/components/pipeline/PrivateRepoFields';
import { AnalysisResultPanel, MissingPluginsPanel, PluginStatusPanel } from '@/components/pipeline/AnalysisResultPanel';
import { AIServedBy } from '@/components/ui/AIServedBy';
import { AIQuotaHint } from '@/components/ui/AIQuotaHint';
import { useAIQuota } from '@/hooks/useAIQuota';
import { aiKeySource, aiQuotaBlocked } from '@/lib/ai-quota';
import { draftNameOf, GeneratedConfigReview, GenerationProgress, stageProgress, useGeneratedProps } from '@/components/pipeline/GeneratedConfigReview';
import { useReportDraftName, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';
import { routesViaAskAgent } from '@/lib/ai-constants';
import { PipelineNamesModal, repoNameFromGitUrl } from '@/components/pipeline/PipelineNamesModal';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';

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
}

const GitUrlTab = forwardRef<GitUrlTabRef, GitUrlTabProps>(
  ({ disabled, initialUrl, autoGenerate, onDraftChange }, ref) => {
    const uid = useId();
    const { can } = useAuthGuard();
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
      gitUrl, setGitUrl,
      repoToken, setRepoToken,
      analyzing, analysis,
      generatedProps, setGeneratedProps,
      stageCount, generatedDescription, generatedKeywords,
      checkingPlugins, missingPlugins, creatingPlugins, confirmMissingPlugins, pluginStatus,
      servedBy, usage, draftId,
      projectOverride, setProjectOverride,
      ai, generating, error, setError,
      previewJson, setPreviewJson,
      generate: handleGenerate,
    } = useRepoAnalysis({ initialUrl, autoGenerate });
    // Read on open and after each generation — "N AI calls left" before the click.
    const { quota } = useAIQuota(generating);
    const keySource = aiKeySource(ai);
    const quotaBlocked = aiQuotaBlocked(quota?.summary, keySource);

    const { onPluginChange, withOverrides, projectError } = useGeneratedProps({
      generatedProps, setGeneratedProps, setPreviewJson, projectOverride, organization,
    });
    useReportDraftName(onDraftChange, draftNameOf(generating ? null : withOverrides(), projectError));

    // What became of each generated draft (the AI usage report's acceptance
    // rate). A draft is OFFERED when a generation settles with one — edits made
    // after that (plugin swaps, overrides) are what `edited_accepted` compares.
    const draftOutcome = useAiDraftOutcome();
    const generationSettled = useEffectEvent(() => {
      const draft = withOverrides();
      if (draft) draftOutcome.offered(routesViaAskAgent(ai.selectedProvider) ? 'agent' : 'pipeline-generate', draft, draftId);
    });
    useEffect(() => {
      if (!generating) generationSettled();
    }, [generating]);

    useImperativeHandle(ref, () => ({
      getProps: async (): Promise<BuilderProps | null> => {
        const props = withOverrides();
        if (!props) setError('Generate a configuration first using the button below.');
        return props;
      },
      getDescription: () => generatedDescription,
      getKeywords: () => generatedKeywords,
      markAccepted: () => draftOutcome.accepted(withOverrides()),
      getPropsForCreate: async (): Promise<BuilderProps | null> => {
        const props = withOverrides();
        if (!props) {
          setError('Generate a configuration first using the button below.');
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
          setNamesPrompt({ initialProject: analysis?.repo || repoNameFromGitUrl(gitUrl) });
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
        {/* Git URL Input */}
        <div>
          <label className="label" htmlFor={`${uid}-git-repository-url`}>Git repository URL</label>
          <Input
            id={`${uid}-git-repository-url`}
            type="text"
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
            placeholder="https://github.com/owner/repo"
            className="text-sm"
            disabled={disabled || generating}
          />
          <p className="text-xs text-fg-subtle mt-1">
            Supports GitHub, GitLab, Bitbucket, and self-hosted Git URLs.
          </p>
        </div>

        <PrivateRepoFields
          value={repoToken}
          onChange={setRepoToken}
          disabled={disabled || generating}
        />

        <AiProviderModelPicker ai={ai} disabled={disabled || generating} />

        {/* Generate Button */}
        <div className="flex items-center justify-end gap-3">
          {!ai.aiDisabled && <AIQuotaHint quota={quota} keySource={keySource} className="mr-auto" />}
          <Button
            onClick={handleGenerate}
            disabled={disabled || generating || ai.aiDisabled || quotaBlocked || !gitUrl.trim()}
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

        {generating && !previewJson && (
          <GenerationProgress
            title={analyzing ? 'Analyzing repository structure...' : 'Generating pipeline configuration...'}
            detail={analyzing ? 'Scanning files, languages, and frameworks' : stageProgress(stageCount)}
          />
        )}

        {/* Error */}
        <ErrorAlert message={error || ai.error} />

        {analysis && <AnalysisResultPanel analysis={analysis} />}

        <GeneratedConfigReview
          generatedProps={generatedProps}
          previewJson={previewJson}
          generating={generating}
          disabled={disabled}
          projectOverride={projectOverride}
          setProjectOverride={setProjectOverride}
          organization={organization}
          onPluginChange={onPluginChange}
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

GitUrlTab.displayName = 'GitUrlTab';
export default GitUrlTab;
