import { useState, useRef, useEffect, useEffectEvent } from 'react';
import { Plus, ChevronDown, ChevronLeft, ChevronRight, FileJson, LayoutTemplate, MoreHorizontal, Rocket } from 'lucide-react';
import { useFeatureGate } from '@/hooks/useFeatureGate';
import { FeatureLock } from '@/components/ui/FeatureLock';
import type { BuilderProps, Visibility } from '@/types';
import { Button } from '@/components/ui/Button';
import { buttonClasses } from '@/components/ui/buttonClasses';
import { MenuButton, MenuItem } from '@/components/ui/MenuButton';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { TabBar, type TabBarItem } from '@/components/ui/TabBar';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Modal } from '@/components/ui/Modal';
import GitUrlTab, { GitUrlTabRef } from './GitUrlTab';
import PromptGenerateTab, { PromptGenerateTabRef } from './PromptGenerateTab';
import UploadConfigTab, { UploadConfigTabRef } from './UploadConfigTab';
import FormBuilderTab, { FormBuilderTabRef } from './FormBuilderTab';
import { WIZARD_STEPS } from '@/lib/wizard-validation';
import { JsonPreviewPanel } from './JsonPreviewPanel';
import { DeployNextStep } from './PipelineDeployGuidance';
import { DeployWithField, type DeployWithChoice, type PipelineDraftName } from './DeployWithField';
import { useBuilderWizard } from '@/hooks/useBuilderWizard';
import { useIsDirty } from '@/hooks/useIsDirty';
import { useMutation } from '@/hooks/useMutation';
import { usePipelineCheck, type CheckDraft } from '@/hooks/usePipelineCheck';
import { checkBlocksCreate, PipelineCheckPanel } from './PipelineCheckPanel';
import { CreateTemplateModal } from './CreateTemplateModal';
import { deploySummary, type SourceSummary } from '@/lib/source-options';

/** The four create modes (tabs). */
export type CreatePipelineTab = 'ai' | 'prompt' | 'upload' | 'form';

/** Props for {@link CreatePipelineModal}. */
interface CreatePipelineModalProps {
  /** Whether the modal is currently visible. */
  isOpen: boolean;
  /** Callback to close the modal. */
  onClose: () => void;
  /** Callback invoked with assembled BuilderProps when the user submits. */
  onSubmit: (props: BuilderProps, visibility: Visibility, description?: string, keywords?: string[]) => Promise<void>;
  /** Whether a create request is in flight. */
  createLoading: boolean;
  /** Error message from the last create attempt, if any. */
  createError: string | null;
  /** Success message from the last create attempt, if any. */
  createSuccess: string | null;
  /** `pipelines:publish` — required for the `public` rung of the visibility ladder. */
  canPublish: boolean;
  /** Optional pre-filled Git URL (opens on Git URL tab and starts generation). */
  initialGitUrl?: string;
  /**
   * The pipeline the last submit created. When set the modal shows the next
   * step — deploy it — in place of the form: a created pipeline is only a
   * config, and nothing runs or reports until it is deployed. After Create and
   * deploy, that deploy starts there at once (one step-up) on the runner the
   * review's "Deploy with" chose.
   */
  createdPipelineId?: string | null;
  /** The tab it opens on (default: Git URL) — the dashboard's "Upload config" / "Create manually". */
  initialTab?: CreatePipelineTab;
  /** The created pipeline's deploy reached `deployed` (the opener refreshes its list). */
  onDeployed?: () => void;
  /** `templates:write` / `templates:publish` — Save as template on the review (absent: not offered). */
  templates?: { canWrite: boolean; canPublish: boolean };
}

/**
 * Modal for creating a new pipeline configuration — every create entry point
 * (dashboard Generate, the Pipelines page, onboarding) opens this one.
 *
 * Offers four input modes via tabs: Git URL (repo analysis + AI generation),
 * From prompt, Upload (JSON file/paste), and Wizard (step-by-step form). The
 * Wizard tab uses a multi-step flow with Previous/Next navigation, while the
 * other tabs submit directly.
 *
 * The review ends with "Deploy with" (DeployWithField): the pipeline runner
 * that would deploy the draft. "Create and deploy" creates the row and then
 * deploys through that runner (DeployPipelinePanel's autoStart: one step-up,
 * progress in place, registered on success; a failure keeps the saved
 * pipeline with Retry / Change runner). "Create only" just creates it.
 *
 * The footer is `⋯ More · Cancel · [Create only ▾]`: Create only is the split
 * button's main action — nothing deploys unless it is picked on purpose — and
 * its ▾ menu holds Create and deploy, disabled with the reason while no runner
 * is chosen. ⋯ More holds Preview JSON and Save as template.
 */
export default function CreatePipelineModal({
  isOpen, onClose, onSubmit,
  createLoading, createError, createSuccess, canPublish, initialGitUrl, createdPipelineId, initialTab = 'ai', onDeployed, templates,
}: CreatePipelineModalProps) {
  const [activeTab, setActiveTabState] = useState<CreatePipelineTab>(initialTab);
  // Tabs mount on their first visit and then stay mounted (hidden), so a
  // draft survives a switch away and back; an unvisited tab costs nothing.
  const [visited, setVisited] = useState<ReadonlySet<CreatePipelineTab>>(() => new Set([initialTab]));
  const setActiveTab = (tab: CreatePipelineTab) => {
    setActiveTabState(tab);
    setVisited((prev) => (prev.has(tab) ? prev : new Set([...prev, tab])));
  };
  // AI generation is a paid feature. The two AI tabs (Git URL, From prompt) hit a
  // server-side `requireFeature('ai_generation')` gate — pre-gate them with an
  // upsell so an unentitled org sees why, instead of a 403 dead-end on submit.
  // (`useFeatureGate` carries the superadmin bypass, same as the nav.)
  const aiEnabled = useFeatureGate('ai_generation').entitled;
  // Preselect `org` — the backend's create default for pipelines (a pipeline is
  // a team asset); `private` stays an explicit opt-in personal draft.
  const [visibility, setVisibility] = useState<Visibility>('org');
  const [previewError, setPreviewError] = useState<string | null>(null);
  // Each tab's current draft (what the Check validates) and whether it holds unsaved work.
  const [checkDrafts, setCheckDrafts] = useState<Partial<Record<CreatePipelineTab, CheckDraft | null>>>({});
  const [tabDirty, setTabDirty] = useState<Partial<Record<CreatePipelineTab, boolean>>>({});
  const reportCheckDraft = (tab: CreatePipelineTab) => (d: CheckDraft | null) => setCheckDrafts((prev) => ({ ...prev, [tab]: d }));
  // The Git URL draft's provider, and the one the last create was made from
  // (the deploy step's DORA hint: a CodeConnections source does not name it).
  const [gitProvider, setGitProvider] = useState<string | null>(null);
  const [createdProvider, setCreatedProvider] = useState<string | null>(null);
  // Edit JSON's draft, handed to the Upload tab once it is mounted.
  const [pendingJson, setPendingJson] = useState<string | null>(null);
  useEffect(() => {
    if (pendingJson === null || !uploadRef.current) return;
    uploadRef.current.loadJson(pendingJson);
    setPendingJson(null);
    // `visited`: the Upload tab mounts (and attaches its ref) on its first visit.
  }, [pendingJson, visited]);
  const reportDirty = (tab: CreatePipelineTab) => (dirty: boolean) => setTabDirty((prev) => (prev[tab] === dirty ? prev : { ...prev, [tab]: dirty }));

  const uploadRef = useRef<UploadConfigTabRef>(null);
  const formRef = useRef<FormBuilderTabRef>(null);
  const { currentStep, setCurrentStep, next: handleNext, prev: handlePrevious, reset: resetWizard, scrollRef, preview } = useBuilderWizard(formRef);
  // The builder owns the bulk of the form, so it reports its own edits; the
  // fields this modal owns are compared here. Together they gate the discard prompt.
  const ownFieldsDirty = useIsDirty({ visibility });
  const aiRef = useRef<GitUrlTabRef>(null);
  const promptRef = useRef<PromptGenerateTabRef>(null);
  // "Deploy with": each tab's draft name, the runner it resolved to, and what the last submit asked for.
  const [drafts, setDrafts] = useState<Partial<Record<CreatePipelineTab, PipelineDraftName | null>>>({});
  const [deployChoice, setDeployChoice] = useState<DeployWithChoice | null>(null);
  // Why "Deploy with" has no choice yet (Create and deploy's reason in the split button's menu).
  const [deployBlocked, setDeployBlocked] = useState<string | null>(null);
  const [deployIntent, setDeployIntent] = useState<DeployWithChoice | null>(null);
  // Which button started the in-flight submit (its spinner), while `submitM` is pending.
  const [submitIntent, setSubmitIntent] = useState<'create' | 'deploy' | null>(null);
  // The Git URL review's source (runner account + how it reads) — the deploy summary's second half.
  const [sourceSummary, setSourceSummary] = useState<SourceSummary | null>(null);
  // Save as template: the draft it opens with (null = closed).
  const [templateDraft, setTemplateDraft] = useState<{ props: BuilderProps; name: string; description: string; keywords: string } | null>(null);
  const reportDraft = (tab: CreatePipelineTab) => (d: PipelineDraftName | null) => setDrafts((prev) => (prev[tab] === d ? prev : { ...prev, [tab]: d }));

  // Reset wizard/preview/compliance state whenever the modal (re)opens. The
  // component is rendered unconditionally and only gated by `if (!isOpen)`, so
  // without this a mid-flow close→reopen would restore stale step/preview/
  // compliance state while the child tabs remount empty (stepper desync).
  useEffect(() => {
    if (isOpen) {
      setActiveTabState(initialTab);
      setVisited(new Set([initialTab]));
      setVisibility('org');
      resetWizard();
      setPreviewError(null);
      setDeployIntent(null);
    }
  }, [isOpen, resetWizard, initialTab]);

  // The automatic Check: the active tab's draft (the wizard's on its last step),
  // as the create would send it.
  const isLastWizardStep = currentStep === WIZARD_STEPS.length - 1;
  const checkDraft = activeTab === 'form' && !isLastWizardStep ? null : (checkDrafts[activeTab] ?? null);
  const check = usePipelineCheck(checkDraft ? {
    project: checkDraft.props.project ?? '',
    props: checkDraft.props as unknown as Record<string, unknown>,
    ...(checkDraft.description ? { description: checkDraft.description } : {}),
    ...(checkDraft.keywords && checkDraft.keywords.length > 0 ? { keywords: checkDraft.keywords } : {}),
    visibility,
  } : null);
  // A refused create (e.g. the slot was taken meanwhile): check again, so the
  // review shows why with what to do.
  const recheckAfterRefusal = useEffectEvent(() => check.recheck());
  useEffect(() => {
    if (createError) recheckAfterRefusal();
  }, [createError]);

  // A create that succeeded from an AI tab ACCEPTED that tab's draft (the AI
  // usage report's acceptance rate). Read on the success transition only.
  const draftCreated = useEffectEvent(() => {
    if (activeTab === 'ai') aiRef.current?.markAccepted();
    else if (activeTab === 'prompt') promptRef.current?.markAccepted();
  });
  useEffect(() => {
    if (createSuccess) draftCreated();
  }, [createSuccess]);

  // The draft is resolved (organization lookup, From Git's names prompt)
  // before onSubmit flips createLoading — `useMutation`'s synchronous lock stops
  // a second click in that window from creating the pipeline twice.
  const submitM = useMutation({
    fn: async (intent: 'create' | 'deploy', choice: DeployWithChoice | null, create: () => Promise<void>) => {
      setDeployIntent(choice);
      setSubmitIntent(intent);
      setCreatedProvider(activeTab === 'ai' ? gitProvider : null);
      try {
        await create();
      } finally {
        setSubmitIntent(null);
      }
    },
    errorFallback: 'Could not create the pipeline',
  });
  if (!isOpen) return null;

  const resolveProps = async (): Promise<BuilderProps | null> => {
    if (activeTab === 'upload') {
      return await uploadRef.current?.getProps() ?? null;
    }
    if (activeTab === 'ai') {
      return await aiRef.current?.getProps() ?? null;
    }
    if (activeTab === 'prompt') {
      return await promptRef.current?.getProps() ?? null;
    }
    return formRef.current?.getProps() ?? null;
  };

  const handlePreview = async () => {
    setPreviewError(null);
    let props: BuilderProps | null = null;
    switch (activeTab) {
      case 'form':
        props = formRef.current?.getPropsPreview() ?? null;
        break;
      case 'upload':
        props = await uploadRef.current?.getProps() ?? null;
        break;
      case 'ai':
        props = await aiRef.current?.getProps() ?? null;
        break;
      case 'prompt':
        props = await promptRef.current?.getProps() ?? null;
        break;
    }
    if (!preview.show(props)) setPreviewError('Fix validation errors above before previewing.');
  };

  const handleSubmit = (intent: 'create' | 'deploy' = 'create') => {
    const choice = intent === 'deploy' ? deployChoice : null;
    if (intent === 'deploy' && !choice) return;
    void submitM.run(intent, choice, submitCreate);
  };

  /**
   * The active tab's description and keywords (comma-separated). They live on
   * each authoring tab — pipeline-record fields, not part of `props`.
   */
  const tabDescriptionKeywords = (): { desc: string; kw: string } => {
    switch (activeTab) {
      case 'upload':
        return { desc: uploadRef.current?.getDescription() ?? '', kw: uploadRef.current?.getKeywords() ?? '' };
      case 'ai':
        return { desc: aiRef.current?.getDescription() ?? '', kw: aiRef.current?.getKeywords() ?? '' };
      case 'prompt':
        return { desc: promptRef.current?.getDescription() ?? '', kw: promptRef.current?.getKeywords() ?? '' };
      case 'form':
        // The wizard was missing here once, so what was typed into its Description
        // and Keywords fields was silently dropped from the create request.
        return { desc: formRef.current?.getDescription() ?? '', kw: formRef.current?.getKeywords() ?? '' };
    }
  };

  /** Save as template: the draft as it would be created, opened in the template form. */
  const saveAsTemplate = async () => {
    setPreviewError(null);
    const props = activeTab === 'form' ? (formRef.current?.getPropsPreview() ?? null) : await resolveProps();
    if (!props) {
      setPreviewError('Fix the configuration above before saving it as a template.');
      return;
    }
    const { desc, kw } = tabDescriptionKeywords();
    setTemplateDraft({ props, name: `${props.project?.trim() || 'pipeline'}-template`, description: desc, keywords: kw });
  };

  const submitCreate = async () => {
    // From Git: a configuration without a project or organization asks for them first.
    const props = activeTab === 'ai' ? (await aiRef.current?.getPropsForCreate() ?? null) : await resolveProps();
    if (!props) return;
    const { desc, kw } = tabDescriptionKeywords();
    const keywordsArray = kw.split(',').map(k => k.trim()).filter(k => k);
    await onSubmit(props, visibility, desc || undefined, keywordsArray.length > 0 ? keywordsArray : undefined);
  };

  /** Edit JSON from an AI tab: the draft moves into the Upload tab's editor. */
  const editJson = (json: string) => {
    setPendingJson(json);
    setActiveTab('upload');
  };

  // AI tab selected without the entitlement — show the upsell, block submit/preview
  // (they would 403 server-side), and skip the AI tab's generation calls.
  const aiGated = (activeTab === 'ai' || activeTab === 'prompt') && !aiEnabled;
  // Create waits while the Check says the create would be refused (a check
  // still running, or one that could not run, does not hold it: the create
  // itself re-runs every check).
  const checkBlocks = !!checkDraft && checkBlocksCreate(check, checkDraft.tabProblems);
  const isSubmitDisabled = createLoading || submitM.pending || aiGated || checkBlocks;
  const isWizardTab = activeTab === 'form';
  const isLastStep = isLastWizardStep;
  // The review is where the deploy target is resolved: every direct-submit tab, the wizard's last step.
  const showDeployWith = !aiGated && (!isWizardTab || isLastStep);
  const draft = drafts[activeTab] ?? null;
  // The review's last step, where the draft is whole: the create buttons, the summary and Save as template.
  const atReview = !aiGated && (!isWizardTab || isLastStep);
  // Why Create and deploy can't be picked (null: it can).
  const deployReason = checkBlocks
    ? 'Fix the problems the Check found first'
    : deployChoice ? null : (deployBlocked ?? 'Choose a pipeline runner under "Deploy with"');
  const summary = atReview && deployChoice
    ? deploySummary({ runnerLabel: deployChoice.runnerLabel, region: deployChoice.region, secondary: deployChoice.runnerSecondary, source: activeTab === 'ai' ? sourceSummary : null })
    : null;

  const accessSlot = (
    <div className="mt-4 pt-4 border-t border-default">
      <label htmlFor="create-pipeline-visibility" className="block text-sm font-medium text-fg-muted mb-3">Visibility</label>
      <VisibilitySelect
        id="create-pipeline-visibility"
        value={visibility}
        onChange={setVisibility}
        canPublish={canPublish}
        disabled={createLoading}
      />
      <p className="text-xs text-fg-subtle mt-1">{visibilityHint(canPublish, 'pipelines:publish')}</p>
    </div>
  );

  const tabItems: TabBarItem[] = [
    { id: 'ai', label: 'Git URL' },
    { id: 'prompt', label: 'From prompt' },
    { id: 'upload', label: 'Upload' },
    { id: 'form', label: 'Wizard' },
  ];

  const tabs = (
    <div className="px-6">
      <TabBar
        items={tabItems}
        activeId={activeTab}
        onSelect={(id) => setActiveTab(id as CreatePipelineTab)}
        className="!mb-0"
      />
    </div>
  );

  const jsonPreview = <JsonPreviewPanel preview={preview} />;

  const footer = (requestClose: () => void) => (
    <div className="space-y-2">
    {summary && (
      <div className="text-xs text-right max-sm:text-left break-words" data-testid="deploy-summary">
        <p className="text-fg-muted">{summary.main}</p>
        {summary.secondary && <p className="text-fg-subtle font-mono" data-testid="deploy-summary-secondary">{summary.secondary}</p>}
      </div>
    )}
    <div className="flex items-center justify-between gap-2">
      <MenuButton
        label="More"
        trigger={<><MoreHorizontal className="w-4 h-4 sm:mr-2" aria-hidden="true" /><span className="max-sm:hidden">More</span></>}
        triggerClassName={buttonClasses('secondary', 'md', false, '')}
        align="left"
        placement="above"
        disabled={createLoading}
      >
        {(close) => (
          <>
            <MenuItem icon={FileJson} disabled={aiGated} onSelect={() => { close(); void handlePreview(); }}>Preview JSON</MenuItem>
            {atReview && templates?.canWrite && (
              <MenuItem icon={LayoutTemplate} onSelect={() => { close(); void saveAsTemplate(); }}>Save as template</MenuItem>
            )}
          </>
        )}
      </MenuButton>

      <div className="flex items-center gap-2 sm:gap-3">
        <Button
          variant="secondary"
          onClick={requestClose}
          disabled={createLoading}
        >
          Cancel
        </Button>

        {isWizardTab && currentStep > 0 && (
          <Button variant="secondary" onClick={handlePrevious} disabled={createLoading}>
            <ChevronLeft className="w-4 h-4 mr-1" />
            Previous
          </Button>
        )}

        {isWizardTab && !isLastStep ? (
          <Button onClick={handleNext} disabled={createLoading}>
            Next
            <ChevronRight className="w-4 h-4 ml-1" />
          </Button>
        ) : (
          <div className="flex items-stretch">
            <Button
              className="rounded-r-none"
              onClick={() => { void handleSubmit('create'); }}
              disabled={isSubmitDisabled}
            >
              {submitIntent || createLoading ? <LoadingSpinner size="sm" className="mr-2" /> : <Plus className="w-4 h-4 mr-2" />}
              {submitIntent === 'deploy' ? 'Creating and deploying…' : 'Create only'}
            </Button>
            <MenuButton
              label="More create options"
              trigger={<ChevronDown className="w-4 h-4" aria-hidden="true" />}
              triggerClassName={buttonClasses('primary', 'md', false, 'h-full rounded-l-none border-l border-white/30 !px-2.5')}
              placement="above"
              widthClassName="w-72"
              disabled={isSubmitDisabled}
            >
              {(close) => (
                <MenuItem
                  icon={Rocket}
                  disabled={!!deployReason}
                  description={deployReason ?? (deployChoice ? `Create it, then deploy it to ${deployChoice.label}` : undefined)}
                  onSelect={() => { close(); void handleSubmit('deploy'); }}
                >
                  Create and deploy
                </MenuItem>
              )}
            </MenuButton>
          </div>
        )}
      </div>
    </div>
    </div>
  );

  // Created: the form is done with; what matters now is deploying it.
  if (createdPipelineId) {
    return (
      <Modal
        title="Pipeline created"
        onClose={onClose}
        maxWidth="max-w-2xl"
        footer={(
          <div className="flex items-center justify-end">
            <Button onClick={onClose}>Done</Button>
          </div>
        )}
      >
        <SuccessAlert message={createSuccess} className="mb-4" />
        <DeployNextStep pipelineId={createdPipelineId} autoStart={deployIntent ?? undefined} onDeployed={onDeployed} sourceProvider={createdProvider ?? undefined} />
      </Modal>
    );
  }

  return (
    <>
    <Modal
      title="Create pipeline"
      onClose={onClose}
      maxWidth="max-w-4xl"
      tall
      scrollRef={scrollRef}
      subHeader={tabs}
      preFooter={jsonPreview}
      footer={footer}
      // Any tab's draft — every tab stays mounted, so a draft on a hidden tab counts.
      dirty={Object.values(tabDirty).some(Boolean) || ownFieldsDirty}
    >
      <ErrorAlert message={createError ?? submitM.error} className="mb-4" />
      <SuccessAlert message={createSuccess} className="mb-4" />


      {/* Every tab stays mounted (hidden when not active), so a paid AI draft
          survives a switch to another tab and back. */}
      {visited.has('ai') && <div hidden={activeTab !== 'ai'}>
        {aiEnabled ? (
          <GitUrlTab
            ref={aiRef}
            disabled={createLoading}
            initialUrl={initialGitUrl}
            autoGenerate={!!initialGitUrl}
            onDraftChange={reportDraft('ai')}
            onCheckDraft={reportCheckDraft('ai')}
            onDirtyChange={reportDirty('ai')}
            onEditJson={editJson}
            onGitProviderChange={setGitProvider}
            deployTarget={deployChoice}
            onSourceSummaryChange={setSourceSummary}
            check={check}
          />
        ) : <AiLocked />}
      </div>}
      {visited.has('prompt') && <div hidden={activeTab !== 'prompt'}>
        {aiEnabled ? (
          <PromptGenerateTab
            ref={promptRef}
            disabled={createLoading}
            onDraftChange={reportDraft('prompt')}
            onCheckDraft={reportCheckDraft('prompt')}
            onDirtyChange={reportDirty('prompt')}
            onEditJson={editJson}
            check={check}
          />
        ) : <AiLocked />}
      </div>}
      {visited.has('upload') && <div hidden={activeTab !== 'upload'}>
        <UploadConfigTab
          ref={uploadRef}
          disabled={createLoading}
          onDraftChange={reportDraft('upload')}
          onCheckDraft={reportCheckDraft('upload')}
          onDirtyChange={reportDirty('upload')}
        />
      </div>}
      {visited.has('form') && <div hidden={activeTab !== 'form'}>
        <FormBuilderTab
          ref={formRef}
          onDirtyChange={reportDirty('form')}
          onDraftChange={reportDraft('form')}
          onCheckDraft={reportCheckDraft('form')}
          checkEnabled={isLastStep}
          disabled={createLoading}
          currentStep={currentStep}
          onStepChange={setCurrentStep}
          accessStatusSlot={accessSlot}
        />
      </div>}

      {/* The AI tabs show the Check in their review; Upload and the wizard's last step here. */}
      {(activeTab === 'upload' || (activeTab === 'form' && isLastStep)) && checkDraft && (
        <div className="mt-4">
          <PipelineCheckPanel check={check} project={checkDraft.props.project ?? ''} />
        </div>
      )}

      {/* The wizard renders the picker inside its own step; every other create
          mode submits directly, so it shows here — no tab creates with an
          unseen sharing rung. */}
      {!isWizardTab && !aiGated && accessSlot}

      {showDeployWith && <DeployWithField key={activeTab} draft={draft} onChange={setDeployChoice} onBlockedReason={setDeployBlocked} disabled={createLoading} />}

      {previewError && (
        <div className="mt-4 rounded-xl bg-warning-bg border border-warning-border p-3">
          <p className="text-sm text-warning-strong">{previewError}</p>
        </div>
      )}

    </Modal>
    {templateDraft && (
      <CreateTemplateModal
        draft={templateDraft}
        canPublish={templates?.canPublish ?? false}
        onClose={() => setTemplateDraft(null)}
        onCreated={() => {}}
      />
    )}
    </>
  );
}

/** The AI tabs without the `ai_generation` entitlement: the upsell, and the tabs that need no AI. */
function AiLocked() {
  return (
    <div className="space-y-2">
      <FeatureLock flag="ai_generation" />
      <p className="text-sm text-fg-muted">
        Or use the <span className="font-medium">Upload</span> or <span className="font-medium">Wizard</span> tabs to build a pipeline without AI.
      </p>
    </div>
  );
}
