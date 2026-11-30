import { useEffect, useImperativeHandle, forwardRef, useRef, useState, ReactNode } from 'react';
import { BuilderProps } from '@/types';
import { FormBuilderState } from '@/types/form-types';
import { propsToFormState } from '@/types/props-parsing';
import { useFormBuilderState } from '@/hooks/useFormBuilderState';
import { usePlugins, usePluginCatalog } from '@/hooks/usePlugins';
import PipelineConfigSection from './sections/PipelineConfigSection';
import SynthSection from './sections/SynthSection';
import DefaultsSection from './sections/DefaultsSection';
import RoleSection from './sections/RoleSection';
import StagesSection from './sections/StagesSection';
import CollapsibleSection from './editors/CollapsibleSection';
import MetadataEditor from './editors/MetadataEditor';
import VarsEditor from './editors/VarsEditor';
import ToolchainReleaseSelector from './editors/ToolchainReleaseSelector';
import WizardStepper from './WizardStepper';
import { WIZARD_STEPS, validateStep, getStepStatuses } from '@/lib/wizard-validation';
import { formatError } from '@/lib/constants';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { pipelineNameFieldError, projectFieldError } from '@/lib/pipeline-naming';
import { useReportDraftName, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { useReportCheckDraft, type CheckDraft } from '@/hooks/usePipelineCheck';

/** Methods exposed to parent modals via React ref. */
export interface FormBuilderTabRef {
  /** Validates and assembles the current form state into BuilderProps, or null on validation failure. */
  getProps: () => BuilderProps | null;
  /** Assembles BuilderProps for preview without strict validation. */
  getPropsPreview: () => BuilderProps | null;
  /** Returns the current description field value. */
  getDescription: () => string;
  /** Returns the current keywords field value (comma-separated string). */
  getKeywords: () => string;
  /** Validates the current wizard step; returns true if the user can advance. */
  canProceed: () => boolean;
  /** Navigates to a specific wizard step by index. */
  goToStep: (step: number) => void;
  /** Replace the form state from a hand-edited BuilderProps (raw-JSON escape hatch).
   *  Description/keywords are pipeline fields (not part of `props`), so they're
   *  preserved. Returns an error string on invalid props, else null. */
  loadFromProps: (props: unknown) => string | null;
}

/** Props for {@link FormBuilderTab}. */
interface FormBuilderTabProps {
  /** Whether all form inputs should be disabled. */
  disabled?: boolean;
  /** Pre-existing BuilderProps to populate the form (used in edit mode). */
  initialProps?: BuilderProps;
  /** Initial description text (used in edit mode). */
  initialDescription?: string;
  /** Initial keywords as comma-separated string (used in edit mode). */
  initialKeywords?: string;
  /** Zero-based index of the active wizard step. */
  currentStep?: number;
  /** Callback when the active wizard step changes. */
  onStepChange?: (step: number) => void;
  /** Slot for rendering access/status controls injected by the parent modal. */
  accessStatusSlot?: ReactNode;
  /**
   * Fires when the form goes from pristine to edited (and back). The form state
   * lives in here, but the parent modal is what needs it — it feeds
   * `<Modal dirty>` so closing mid-edit asks before discarding.
   */
  onDirtyChange?: (dirty: boolean) => void;
  /** The draft's name (project, pipeline name) while both are valid — what the create form's "Deploy with" judges. */
  onDraftChange?: (draft: PipelineDraftName | null) => void;
  /** The form's config for the modal's Check (only while `checkEnabled`: the last step). */
  onCheckDraft?: (draft: CheckDraft | null) => void;
  /** Report a Check draft — the create modal sets it on the review (last) step. */
  checkEnabled?: boolean;
  /**
   * Leave out the "Toolchain" release selector — for TEMPLATES, which never
   * carry `toolchain` (the server strips it on save and ignores it on
   * instantiation), so offering it there would be a control that does nothing.
   */
  hideToolchain?: boolean;
  /**
   * Editing a stored pipeline: its project and organization stay as stored
   * (fixed at create — not synced to the org identity), and `pipelineNameLocked`
   * (registered as deployed) keeps its name too. Absent: a create or a template.
   */
  existingPipeline?: { pipelineId: string; pipelineNameLocked: boolean };
}

/**
 * Visual form builder for pipeline configuration.
 *
 * Renders one wizard step at a time with stepper navigation. Manages form
 * state via useFormBuilderState reducer and exposes imperative methods
 * through a ref for the parent modal to retrieve assembled BuilderProps.
 */
const FormBuilderTab = forwardRef<FormBuilderTabRef, FormBuilderTabProps>(
  ({ disabled, initialProps, initialDescription, initialKeywords, currentStep = 0, onStepChange, accessStatusSlot, onDirtyChange, onDraftChange, onCheckDraft, checkEnabled = false, hideToolchain = false, existingPipeline }, ref) => {
    const initialStateRef = useRef<FormBuilderState | undefined>(
      initialProps
        ? {
            ...propsToFormState(initialProps),
            description: initialDescription ?? '',
            keywords: initialKeywords ?? '',
          }
        : undefined,
    );
    const initialState = initialStateRef.current;

    const { state, dispatch, validationErrors, setValidationErrors, assembleBuilderProps, assembleBuilderPropsForPreview } = useFormBuilderState(initialState);

    // The organization is the org's pipeline identity — not a choice (the
    // server sets it and refuses any other) — so it follows the identity as it
    // loads, and is never what makes the form dirty.
    // A stored pipeline keeps the organization it was created with.
    const { organization: liveIdentity } = usePipelineIdentity();
    const identity = existingPipeline ? null : liveIdentity;
    useEffect(() => {
      if (identity && state.organization !== identity) dispatch({ type: 'SET_CORE', field: 'organization', value: identity });
    }, [identity, state.organization, dispatch]);

    // Report edits upward. The baseline is the state the form opened with, so
    // an edit-and-undo correctly reads as pristine again.
    const pristineRef = useRef<string | null>(null);
    const serializedState = JSON.stringify(existingPipeline ? state : { ...state, organization: '' });
    if (pristineRef.current === null) pristineRef.current = serializedState;
    const isDirty = pristineRef.current !== serializedState;
    useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
    const draftProject = state.project.trim();
    const draftName = state.pipelineName.trim();
    const draftUsable = !!draftProject && !projectFieldError(draftProject, state.organization.trim() || null) && !pipelineNameFieldError(state.pipelineName);
    useReportDraftName(onDraftChange, draftUsable ? { project: draftProject, ...(draftName ? { pipelineName: draftName } : {}) } : null);
    const checkProps = checkEnabled && draftProject ? assembleBuilderPropsForPreview() : null;
    useReportCheckDraft(onCheckDraft, checkProps ? {
      props: checkProps,
      ...(state.description.trim() ? { description: state.description.trim() } : {}),
      ...(state.keywords.trim() ? { keywords: state.keywords.split(',').map((k) => k.trim()).filter(Boolean) } : {}),
    } : null);
    const { plugins } = usePlugins();
    // The Official catalog is not in `GET /plugins`: listings (installed
    // or implicit Official) come from the catalog, for artifact-key output dirs.
    const { entries: catalog } = usePluginCatalog();
    const [visitedSteps, setVisitedSteps] = useState<Set<number>>(new Set([0]));

    useImperativeHandle(ref, () => ({
      getProps: (): BuilderProps | null => {
        return assembleBuilderProps();
      },
      getPropsPreview: (): BuilderProps | null => {
        return assembleBuilderPropsForPreview();
      },
      getDescription: () => state.description,
      getKeywords: () => state.keywords,
      canProceed: (): boolean => {
        const stepErrors = validateStep(state, currentStep);
        if (Object.keys(stepErrors).length > 0) {
          setValidationErrors(stepErrors);
          return false;
        }
        setValidationErrors({});
        return true;
      },
      goToStep: (step: number) => {
        setVisitedSteps((prev) => new Set([...prev, step]));
        onStepChange?.(step);
      },
      loadFromProps: (props: unknown): string | null => {
        if (!props || typeof props !== 'object' || Array.isArray(props)) {
          return 'JSON must be an object (the pipeline `props`).';
        }
        try {
          const next = propsToFormState(props);
          // description/keywords are pipeline-record fields, not part of `props` —
          // preserve whatever the user has in those inputs; the organization stays
          // the identity whatever the JSON says.
          dispatch({ type: 'REPLACE', value: { ...next, description: state.description, keywords: state.keywords, organization: identity ?? next.organization } });
          setValidationErrors({});
          return null;
        } catch (err) {
          return formatError(err, 'Failed to apply JSON to the form.');
        }
      },
    }));

    const handleStepClick = (index: number) => {
      if (index <= currentStep || visitedSteps.has(index)) {
        onStepChange?.(index);
      }
    };

    // The names are checked as they are typed (the rest of the step on Next): a
    // project or pipeline name the derived AWS names cannot carry says so at once.
    const configErrors: Record<string, string> = { ...validationErrors };
    const liveProject = state.project.trim() ? projectFieldError(state.project.trim(), state.organization.trim() || null) : null;
    if (liveProject) configErrors.project = liveProject;
    else if (state.project.trim()) delete configErrors.project;
    const liveName = pipelineNameFieldError(state.pipelineName);
    if (liveName) configErrors.pipelineName = liveName;
    else delete configErrors.pipelineName;

    // Shared section renderers
    const pipelineConfigContent = (
      <PipelineConfigSection
        project={state.project}
        organization={state.organization}
        pipelineName={state.pipelineName}
        identityFixed={!!existingPipeline}
        pipelineNameLocked={existingPipeline?.pipelineNameLocked ?? false}
        onProjectChange={(v) => dispatch({ type: 'SET_CORE', field: 'project', value: v })}
        onPipelineNameChange={(v) => dispatch({ type: 'SET_CORE', field: 'pipelineName', value: v })}
        description={state.description}
        keywords={state.keywords}
        onDescriptionChange={(v: string) => dispatch({ type: 'SET_DESCRIPTION', value: v })}
        onKeywordsChange={(v: string) => dispatch({ type: 'SET_KEYWORDS', value: v })}
        disabled={disabled}
        errors={configErrors}
      >
        <CollapsibleSection title="Global metadata" hasContent={state.global.length > 0}>
          <div className="mt-3">
            <MetadataEditor
              value={state.global}
              onChange={(v) => dispatch({ type: 'SET_GLOBAL_METADATA', value: v })}
              disabled={disabled}
            />
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="Pipeline variables" hasContent={state.vars.length > 0}>
          <div className="mt-3">
            <p className="text-xs text-fg-muted mb-2">
              Key-value variables exposed to <code>{'{{ pipeline.vars.* }}'}</code> templates in
              this pipeline and its plugin steps (e.g. an org id for a per-org secret path).
            </p>
            <VarsEditor
              value={state.vars}
              onChange={(v) => dispatch({ type: 'SET_VARS', value: v })}
              disabled={disabled}
            />
          </div>
        </CollapsibleSection>

        <DefaultsSection
          defaults={state.defaults}
          onEnabledChange={(v) => dispatch({ type: 'SET_DEFAULTS_ENABLED', value: v })}
          onNetworkTypeChange={(v) => dispatch({ type: 'SET_DEFAULTS_NETWORK_TYPE', value: v })}
          onNetworkChange={(v) => dispatch({ type: 'SET_DEFAULTS_NETWORK', value: v })}
          onSGTypeChange={(v) => dispatch({ type: 'SET_DEFAULTS_SG_TYPE', value: v })}
          onSGChange={(v) => dispatch({ type: 'SET_DEFAULTS_SG', value: v })}
          onMetadataChange={(v) => dispatch({ type: 'SET_DEFAULTS_METADATA', value: v })}
          disabled={disabled}
        />

        <RoleSection
          role={state.role}
          onTypeChange={(v) => dispatch({ type: 'SET_ROLE_TYPE', value: v })}
          onFieldChange={(field, value) => dispatch({ type: 'SET_ROLE_FIELD', field, value })}
          onMutableChange={(v) => dispatch({ type: 'SET_ROLE_MUTABLE', value: v })}
          disabled={disabled}
          errors={validationErrors}
        />

        {!hideToolchain && (
          <CollapsibleSection title="Toolchain" hasContent={state.toolchainRelease !== ''}>
            <div className="mt-3">
              <ToolchainReleaseSelector
                value={state.toolchainRelease}
                onChange={(v) => dispatch({ type: 'SET_TOOLCHAIN_RELEASE', value: v })}
                disabled={disabled}
              />
            </div>
          </CollapsibleSection>
        )}
      </PipelineConfigSection>
    );

    const synthContent = (
      <SynthSection
        synth={state.synth}
        connectionPicker={existingPipeline ? { pipelineId: existingPipeline.pipelineId } : undefined}
        onSourceTypeChange={(v) => dispatch({ type: 'SET_SYNTH_SOURCE_TYPE', value: v })}
        onS3Change={(field, value) => dispatch({ type: 'SET_SYNTH_S3', field, value })}
        onGithubChange={(field, value) => dispatch({ type: 'SET_SYNTH_GITHUB', field, value })}
        onCodestarChange={(field, value) => dispatch({ type: 'SET_SYNTH_CODESTAR', field, value })}
        onCodecommitChange={(field, value) => dispatch({ type: 'SET_SYNTH_CODECOMMIT', field, value })}
        onPluginChange={(v) => dispatch({ type: 'SET_SYNTH_PLUGIN', value: v })}
        onMetadataChange={(v) => dispatch({ type: 'SET_SYNTH_METADATA', value: v })}
        onNetworkTypeChange={(v) => dispatch({ type: 'SET_SYNTH_NETWORK_TYPE', value: v })}
        onNetworkChange={(v) => dispatch({ type: 'SET_SYNTH_NETWORK', value: v })}
        disabled={disabled}
        errors={validationErrors}
      />
    );

    const stagesContent = (
      <StagesSection
        stages={state.stages}
        onAddStage={() => dispatch({ type: 'ADD_STAGE' })}
        onRemoveStage={(index) => dispatch({ type: 'REMOVE_STAGE', index })}
        onStageFieldChange={(index, field, value) => dispatch({ type: 'SET_STAGE_FIELD', index, field, value })}
        onAddStep={(stageIndex) => dispatch({ type: 'ADD_STEP', stageIndex })}
        onRemoveStep={(stageIndex, stepIndex) => dispatch({ type: 'REMOVE_STEP', stageIndex, stepIndex })}
        onStepChange={(stageIndex, stepIndex, step) => dispatch({ type: 'SET_STEP', stageIndex, stepIndex, step })}
        disabled={disabled}
        errors={validationErrors}
        synth={state.synth}
        plugins={plugins}
        catalog={catalog}
      />
    );

    const validationSummary = Object.keys(validationErrors).length > 0 && (
      <div className="alert-error">
        <p className="font-medium">
          Please fix {Object.keys(validationErrors).length} validation error(s) above.
        </p>
      </div>
    );

    return (
      <div className="space-y-6">
        <WizardStepper
          steps={WIZARD_STEPS}
          currentStep={currentStep}
          onStepClick={handleStepClick}
          stepStatus={getStepStatuses(state, visitedSteps)}
        />

        <div>
          {currentStep === 0 && (
            <div className="space-y-4">
              {pipelineConfigContent}
              {accessStatusSlot}
            </div>
          )}
          {currentStep === 1 && synthContent}
          {currentStep === 2 && stagesContent}
        </div>

        {validationSummary}
      </div>
    );
  }
);

FormBuilderTab.displayName = 'FormBuilderTab';
export default FormBuilderTab;
