import { useEffect, useState, useImperativeHandle, forwardRef, useId } from 'react';
import { Sparkles } from 'lucide-react';
import type { BuilderProps } from '@/types';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Textarea } from '@/components/ui/Textarea';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { AiProviderModelPicker } from '@/components/ui/AiProviderModelPicker';
import { AIServedBy, type AIServedByInfo, type AIUsageInfo } from '@/components/ui/AIServedBy';
import { AIQuotaHint } from '@/components/ui/AIQuotaHint';
import { useAIQuota } from '@/hooks/useAIQuota';
import { aiKeySource, aiQuotaBlocked } from '@/lib/ai-quota';
import { useAIProviders } from '@/hooks/useAIProviders';
import { useAiStreamGeneration } from '@/hooks/useAiStreamGeneration';
import api from '@/lib/api';
import { routesViaAskAgent } from '@/lib/ai-constants';
import { streamAgentDraft } from '@/lib/ask-agent-draft';
import { AI_MAX_PROMPT_LENGTH, formatJSON } from '@/lib/constants';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';
import { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';
import { draftNameOf, GeneratedConfigReview, GenerationProgress, stageProgress, useGeneratedProps } from '@/components/pipeline/GeneratedConfigReview';
import { useReportDraftName, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { IDLE_PIPELINE_CHECK, useReportCheckDraft, type CheckDraft, type PipelineCheckState } from '@/hooks/usePipelineCheck';
import { refineStream } from '@/lib/refine-draft';
import { draftSource } from '@/lib/pipeline-source-draft';
import { ConnectionArnField } from '@/components/pipeline/editors/ConnectionArnField';

/**
 * Methods exposed to the parent modal via ref. Intentionally identical to
 * {@link import('./GitUrlTab').GitUrlTabRef} so CreatePipelineModal can resolve
 * props/description/keywords through one uniform interface regardless of which
 * AI mode produced them.
 */
export interface PromptGenerateTabRef {
  /** Returns generated BuilderProps, or null if not yet generated. */
  getProps: () => Promise<BuilderProps | null>;
  /** Returns the AI-generated description string. */
  getDescription: () => string;
  /** Returns the AI-generated keywords as a comma-separated string. */
  getKeywords: () => string;
  /** The pipeline was created from this tab's draft (reports accepted / edited-then-accepted). */
  markAccepted: () => void;
}

/** Props for the PromptGenerateTab component. */
interface PromptGenerateTabProps {
  /** Whether the tab inputs should be disabled. */
  disabled?: boolean;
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
}

/**
 * Pipeline-create mode that generates a full pipeline configuration from a
 * free-text prompt via `POST /api/pipelines/generate/stream` (SSE). Mirrors the
 * plugin prompt builder's UX and shares GitUrlTab's review (GeneratedConfigReview),
 * but drives the prompt endpoint instead of repo analysis.
 */
const PromptGenerateTab = forwardRef<PromptGenerateTabRef, PromptGenerateTabProps>(
  ({ disabled, onDraftChange, onCheckDraft, check = IDLE_PIPELINE_CHECK, onDirtyChange, onEditJson }, ref) => {
    const uid = useId();
    const [prompt, setPrompt] = useState('');
    const [generatedProps, setGeneratedProps] = useState<BuilderProps | null>(null);
    const [stageCount, setStageCount] = useState(0);
    const [generatedDescription, setGeneratedDescription] = useState('');
    const [generatedKeywords, setGeneratedKeywords] = useState('');
    const [projectOverride, setProjectOverride] = useState('');
    const { organization } = usePipelineIdentity();
    const [servedBy, setServedBy] = useState<{ servedBy?: AIServedByInfo; usage?: AIUsageInfo } | null>(null);
    const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
    // The review's Source connection, for a codestar draft.
    const [connectionArn, setConnectionArn] = useState('');

    const ai = useAIProviders(() => api.getAIProviders(), { askAgent: true });
    const { generating, error, preview: previewJson, setError, setPreview: setPreviewJson, incomplete, failed, generate } = useAiStreamGeneration();
    // Read on open and after each generation — "N AI calls left" before the click.
    const { quota } = useAIQuota(generating);
    const keySource = aiKeySource(ai);
    const quotaBlocked = aiQuotaBlocked(quota?.summary, keySource);

    const { onPluginChange, onRemoveStep, onRemoveStage, removal, undoRemoval, withOverrides, projectError } = useGeneratedProps({
      generatedProps, setGeneratedProps, setPreviewJson, projectOverride, organization,
      // Only a codestar draft takes a connection (this tab offers no source switch).
      sourceOverrides: draftSource(generatedProps)?.type === 'codestar' ? { source: { type: 'codestar', connectionArn } } : {},
    });
    const draft = generating ? null : withOverrides();
    useReportDraftName(onDraftChange, draftNameOf(draft, projectError));
    useReportCheckDraft(onCheckDraft, draft ? { props: draft, description: generatedDescription || undefined, generatorWarnings: validationWarnings } : null);
    useEffect(() => { onDirtyChange?.(!!generatedProps || generating || !!prompt.trim()); }, [generatedProps, generating, prompt, onDirtyChange]);
    const editJson = () => {
      const current = withOverrides();
      if (!current) return;
      onEditJson?.(formatJSON({
        ...(generatedDescription ? { description: generatedDescription } : {}),
        ...(generatedKeywords ? { keywords: generatedKeywords.split(',').map((k) => k.trim()).filter(Boolean) } : {}),
        props: current,
      }));
    };
    // What became of each generated draft (the AI usage report's acceptance rate).
    const draftOutcome = useAiDraftOutcome();

    useImperativeHandle(ref, () => ({
      getProps: async (): Promise<BuilderProps | null> => {
        const props = withOverrides();
        if (!props) {
          setError('Generate a configuration first using the button above.');
          return null;
        }
        // The project is checked as it is typed; Create waits for a valid one
        // (the generated draft may have none — registering, deploying and
        // running the pipeline all need it).
        if (!props.project?.trim()) {
          setError('Enter a project name in the review below before creating.');
          return null;
        }
        if (projectError) {
          setError(projectError);
          return null;
        }
        return props;
      },
      getDescription: () => generatedDescription,
      getKeywords: () => generatedKeywords,
      markAccepted: () => draftOutcome.accepted(withOverrides()),
    }));

    // Set on unmount (e.g. the create modal closes mid-generation) so the async
    // stream loop stops consuming + stops calling setState on a dead component.
    const cancelledRef = useUnmountedRef();

    const handleGenerate = async () => {
      if (!prompt.trim()) {
        setError('Please describe the pipeline you want to generate.');
        return;
      }
      if (!ai.selectedProvider || !ai.selectedModel) {
        setError('Please select a provider and model.');
        return;
      }

      setGeneratedProps(null);
      setStageCount(0);
      setGeneratedDescription('');
      setGeneratedKeywords('');
      setProjectOverride('');
      setServedBy(null);
      setValidationWarnings([]);

      const keyToUse = ai.customApiKey.trim() || undefined;

      await generate<{ props: BuilderProps; description?: string; keywords?: string[]; servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string; validationWarnings?: string[] }>({
        stream: (signal) => (routesViaAskAgent(ai.selectedProvider)
          ? streamAgentDraft('pipeline', prompt.trim(), ai.selectedModel, { signal })
          : api.streamPipelineFromPrompt(prompt.trim(), ai.selectedProvider, ai.selectedModel, { apiKey: keyToUse, signal })),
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
          setServedBy({ servedBy: data.servedBy, usage: data.usage });
          setValidationWarnings(Array.isArray(data.validationWarnings) ? data.validationWarnings : []);
          draftOutcome.offered(routesViaAskAgent(ai.selectedProvider) ? 'agent' : 'pipeline-generate', data.props, data.draftId);
        },
      });
    };

    /** Refine the draft (previousConfig = the draft); the Source connection is kept. */
    const handleRefine = async (instruction: string) => {
      const current = withOverrides();
      if (!current || !instruction.trim()) return;
      await generate<{ props: BuilderProps; description?: string; keywords?: string[]; servedBy?: AIServedByInfo; usage?: AIUsageInfo; draftId?: string; validationWarnings?: string[] }>({
        stream: (signal) => refineStream(ai, instruction.trim(), current, signal),
        cancelledRef,
        onDone: (data) => {
          setGeneratedProps(data.props);
          setPreviewJson(formatJSON(data.props));
          if (data.description) setGeneratedDescription(data.description);
          if (Array.isArray(data.keywords)) setGeneratedKeywords(data.keywords.join(', '));
          if (data.props.project) setProjectOverride(data.props.project);
          setServedBy({ servedBy: data.servedBy, usage: data.usage });
          setValidationWarnings(Array.isArray(data.validationWarnings) ? data.validationWarnings : []);
          // The refined draft is a new draft: the one it replaces is reported
          // discarded and its outcome is reported under its own id.
          draftOutcome.offered(routesViaAskAgent(ai.selectedProvider) ? 'agent' : 'pipeline-generate', data.props, data.draftId);
        },
      });
    };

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
        <AiProviderModelPicker ai={ai} disabled={disabled || generating} />

        {/* Prompt Input */}
        <div>
          <label className="label" htmlFor={`${uid}-describe-your-pipeline`}>Describe your pipeline</label>
          <Textarea
            id={`${uid}-describe-your-pipeline`}
            value={prompt}
            onChange={(e) => { setPrompt(e.target.value); setError(null); }}
            placeholder={'Example: "A CI/CD pipeline for a Node.js API: install deps, run unit tests, build a Docker image, then deploy to staging on the main branch."'}
            rows={4}
            className="text-sm"
            disabled={disabled || generating}
            maxLength={AI_MAX_PROMPT_LENGTH}
          />
          <div className="flex items-center justify-between mt-2">
            <p className="text-xs text-fg-muted">
              {prompt.length}/{AI_MAX_PROMPT_LENGTH} characters
            </p>
            <Button
              onClick={handleGenerate}
              disabled={disabled || generating || ai.aiDisabled || quotaBlocked || !prompt.trim()}
            >
              {generating ? (
                <>
                  <LoadingSpinner size="sm" className="mr-2" />
                  Generating...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 mr-2" />
                  Generate from prompt
                </>
              )}
            </Button>
          </div>
          {!ai.aiDisabled && <AIQuotaHint quota={quota} keySource={keySource} className="mt-2" />}
        </div>

        {generating && !previewJson && (
          <GenerationProgress title="Generating pipeline configuration..." detail={stageProgress(stageCount)} />
        )}

        {/* Error */}
        {/* After a failed generation the error is the ONE panel, with Regenerate. */}
        <ErrorAlert
          message={error || ai.error}
          onRetry={failed && error && !disabled && !generating && !ai.aiDisabled && !quotaBlocked && prompt.trim() ? () => { void handleGenerate(); } : undefined}
          retryLabel="Regenerate"
        />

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
          sourceConnection={draftSource(generatedProps)?.type === 'codestar' ? (
            <ConnectionArnField label="Source connection *" value={connectionArn} onChange={setConnectionArn} disabled={disabled || generating} />
          ) : undefined}
          check={check}
          generatorWarnings={validationWarnings}
          incomplete={incomplete}
          onRegenerate={() => { void handleGenerate(); }}
          onEditJson={editJson}
          onRefine={(instruction) => { void handleRefine(instruction); }}
          regenerateHint="or refine your prompt and regenerate."
        />
        {generatedProps && <AIServedBy servedBy={servedBy?.servedBy} usage={servedBy?.usage} />}
      </div>
    );
  },
);

PromptGenerateTab.displayName = 'PromptGenerateTab';
export default PromptGenerateTab;
