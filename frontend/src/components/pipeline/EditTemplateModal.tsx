// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useRef, useEffect, useCallback, useId } from 'react';
import { formatDateTime } from '@/lib/format';
import { useMutation } from '@/hooks/useMutation';
import { useEntityFetch } from '@/hooks/useEntityFetch';
import { ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Modal } from '@/components/ui/Modal';
import { ReadonlyField } from '@/components/ui/ReadonlyField';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { ConcurrencyConflictAlert } from '@/components/ui/ConcurrencyConflictAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import api from '@/lib/api';
import { expectedUpdatedAtOf, isConcurrencyConflict } from '@/lib/api/concurrency';
import { PipelineTemplate, BuilderProps, TemplateVisibility } from '@/types';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import FormBuilderTab, { FormBuilderTabRef } from './FormBuilderTab';
import { JsonPreviewPanel } from './JsonPreviewPanel';
import { useBuilderWizard } from '@/hooks/useBuilderWizard';
import CollapsibleSection from './editors/CollapsibleSection';
import { WIZARD_STEPS } from '@/lib/wizard-validation';
import { useIsDirty } from '@/hooks/useIsDirty';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';
import { INPUT_NAME_RE, toEditableInputs, toTemplateInputs, type EditableInput } from '@/lib/template-inputs';

/** Props for {@link EditTemplateModal}. */
interface EditTemplateModalProps {
  /** The template record to edit (may be partial; full data is fetched on mount). */
  template: PipelineTemplate;
  /** `templates:publish` — required to change access to/from PUBLIC. */
  canPublish: boolean;
  /** Callback to close the modal. */
  onClose: () => void;
  /** Callback invoked after a successful save so the parent can refresh its list. */
  onSaved: () => void;
}

/**
 * Modal for editing an existing pipeline template.
 *
 * Fetches the full template record by ID on mount, then renders a wizard-mode
 * FormBuilderTab pre-populated with the template's props (where vars/metadata/
 * stages are edited). Additional template-only fields (name, category, access,
 * and the declared inputs) are edited alongside the config on the first step.
 */
export default function EditTemplateModal({ template, canPublish, onClose, onSaved }: EditTemplateModalProps) {
  const uid = useId();
  const [name, setName] = useState(template.name);
  const [category, setCategory] = useState(template.category);
  const [visibility, setVisibility] = useState<TemplateVisibility>(template.visibility ?? 'private');
  const [inputs, setInputs] = useState<EditableInput[]>(toEditableInputs(template.inputs));

  const [validationError, setValidationError] = useState<string | null>(null);
  // A 412: the template changed since this form loaded it (optimistic concurrency).
  const [conflict, setConflict] = useState(false);
  const saveM = useMutation({
    fn: (data: Parameters<typeof api.updatePipelineTemplate>[1]) => api.updatePipelineTemplate(template.id, data),
    scopeKey: template.id,
    errorFallback: 'Failed to update template',
    onError: (err) => { if (isConcurrencyConflict(err)) setConflict(true); },
  });
  const { run: saveAsync, pending: loading, reset: clearError } = saveM;
  const error = conflict ? null : saveM.error;
  const [success, setSuccess] = useState<string | null>(null);

  const formRef = useRef<FormBuilderTabRef>(null);
  const { currentStep, setCurrentStep, next: handleNext, prev: handlePrevious, reset: resetWizard, scrollRef, preview } = useBuilderWizard(formRef);
  // The builder owns the bulk of the form, so it reports its own edits; the
  // fields this modal owns are compared here. Together they gate the discard prompt.
  const [formDirty, setFormDirty] = useState(false);
  const ownFieldsDirty = useIsDirty({ name, category, visibility, inputs });

  const autoClose = useAutoCloseTimer();

  // Fetch full template data by ID to ensure props/inputs are populated.
  // useEntityFetch only re-fetches when `id` changes, so stale re-mounts during
  // the 1.5s success-close window won't overwrite user edits.
  const fetchTemplate = useCallback(async (id: string): Promise<PipelineTemplate> => {
    const response = await api.getPipelineTemplate(id);
    return response.data?.template ?? template;
  }, [template]);
  const { entity: fullTemplate, fetching, reload } = useEntityFetch<PipelineTemplate>(template.id, fetchTemplate, template);

  // Reset wizard/preview state when the fetched template changes (parent may keep
  // us mounted within the close window).
  useEffect(() => {
    resetWizard();
    setSuccess(null);
  }, [template.id, resetWizard]);

  // Seed editable fields from the fetched (full) record.
  useEffect(() => {
    if (!fullTemplate) return;
    setName(fullTemplate.name);
    setCategory(fullTemplate.category);
    setVisibility(fullTemplate.visibility ?? 'private');
    setInputs(toEditableInputs(fullTemplate.inputs));
  }, [fullTemplate]);

  // Resolved template data (fetched by ID, or fallback to list data).
  const t = fullTemplate ?? template;

  // Re-read the record after a concurrency conflict; the builder remounts on the
  // new `updatedAt` (below) and the seed effect resets the template fields.
  const handleReload = () => {
    setConflict(false);
    clearError();
    setValidationError(null);
    setSuccess(null);
    resetWizard();
    reload();
  };

  const addInput = () => setInputs((rows) => [...rows, { name: '', label: '', type: 'string', required: false, default: '', options: '' }]);
  const updateInput = (i: number, patch: Partial<EditableInput>) => setInputs((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const removeInput = (i: number) => setInputs((rows) => rows.filter((_, idx) => idx !== i));

  const resolveProps = (): BuilderProps | null => {
    return formRef.current?.getProps() ?? null;
  };

  const handlePreview = () => {
    clearError();
    preview.show(formRef.current?.getPropsPreview() ?? null);
  };

  const handleSave = async () => {
    clearError();
    setConflict(false);
    setValidationError(null);
    setSuccess(null);

    // Say WHY a save is refused (as the create modal does) — bouncing to step one
    // with no message read as a broken Save button.
    if (!name.trim()) {
      setValidationError('Template name is required.');
      formRef.current?.goToStep(0);
      return;
    }
    for (const r of inputs) {
      if (r.name.trim() && !INPUT_NAME_RE.test(r.name.trim())) {
        setValidationError(`Input name "${r.name.trim()}" must be a valid identifier (letters, digits and underscores, not starting with a digit).`);
        formRef.current?.goToStep(0);
        return;
      }
    }

    const parsedProps = resolveProps();
    if (!parsedProps) return;

    // Get description/keywords from form state.
    const desc = formRef.current?.getDescription() ?? t.description ?? '';
    const kw = formRef.current?.getKeywords() ?? t.keywords?.join(', ') ?? '';

    const response = await saveAsync({
      name: name.trim(),
      description: desc,
      keywords: kw.split(',').map((k) => k.trim()).filter((k) => k),
      category: category.trim() || 'general',
      visibility,
      props: parsedProps,
      inputs: toTemplateInputs(inputs),
      // The version this edit was based on: a concurrent edit is a 412, not an overwrite.
      expectedUpdatedAt: expectedUpdatedAtOf(t),
    });

    if (response?.success) {
      setSuccess('Template updated successfully!');
      onSaved();
      autoClose.schedule(onClose, 1500);
    }
  };

  const isLastStep = currentStep === WIZARD_STEPS.length - 1;

  // Template-only fields (name / category / access / inputs), injected into the
  // FormBuilderTab's first step alongside the pipeline config.
  const templateMetaSlot = (
    <div className="mt-4 pt-4 border-t border-default space-y-4">
      <h3 className="text-sm font-medium text-fg-muted">Template details</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="label" htmlFor={`${uid}-template-name`}>Template name</label>
          <Input id={`${uid}-template-name`} value={name} onChange={(e) => setName(e.target.value)} placeholder="node-service" disabled={loading} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-category`}>Category</label>
          <Input id={`${uid}-category`} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="backend" disabled={loading} />
        </div>
      </div>

      <div>
        <label className="label" htmlFor="template-visibility">Visibility</label>
        <VisibilitySelect
          id="template-visibility"
          value={visibility}
          onChange={setVisibility}
          canPublish={canPublish}
          disabled={loading}
        />
        <p className="text-xs text-fg-subtle mt-1">{visibilityHint(canPublish, 'templates:publish')}</p>
      </div>

      {/* Inputs (parameters) — declared vars users fill in on instantiate. */}
      <div className="pt-2 border-t border-default">
        <div className="flex items-center justify-between mb-1">
          <span className="text-sm font-medium text-fg-muted">Inputs (parameters)</span>
          <Button type="button" variant="secondary" size="xs" onClick={addInput} disabled={loading}>
            <Plus className="w-3.5 h-3.5 mr-1 inline" /> Add input
          </Button>
        </div>
        <p className="text-xs text-fg-muted mb-2">
          Each input maps to a <code>{'{{ vars.<name> }}'}</code> value referenced in the template body above.
        </p>
        {inputs.length === 0 ? (
          <p className="text-xs text-fg-subtle">No inputs — the template instantiates as a fixed clone. Add one to let users set the repo, branch, env, etc.</p>
        ) : (
          <div className="space-y-2">
            {inputs.map((row, i) => (
              <div key={i} className="rounded-lg border border-default p-2 space-y-2">
                <div className="flex items-center gap-2">
                  <Input value={row.name} onChange={(e) => updateInput(i, { name: e.target.value })} placeholder="name (repo)" aria-label="Input name" disabled={loading} className="text-sm" />
                  <Input value={row.label} onChange={(e) => updateInput(i, { label: e.target.value })} placeholder="label (Repository URL)" aria-label="Input label" disabled={loading} className="text-sm" />
                  <Select value={row.type} onChange={(e) => updateInput(i, { type: e.target.value as EditableInput['type'] })} aria-label="Input type" disabled={loading} className="text-sm !w-28">
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                  </Select>
                  <Button type="button" variant="ghost" size="xs" onClick={() => removeInput(i)} aria-label="Remove input" disabled={loading} className="text-danger shrink-0">
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Input value={row.default} onChange={(e) => updateInput(i, { default: e.target.value })} placeholder="default (optional)" aria-label="Input default" disabled={loading} className="text-sm" />
                  <Input value={row.options} onChange={(e) => updateInput(i, { options: e.target.value })} placeholder="options: a,b,c (optional)" aria-label="Input options" disabled={loading} className="text-sm" />
                  <label className="flex items-center gap-1 text-xs text-fg-muted whitespace-nowrap shrink-0">
                    <Checkbox checked={row.required} onChange={(e) => updateInput(i, { required: e.target.checked })} disabled={loading} className="h-4 w-4" /> req
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const jsonPreview = <JsonPreviewPanel preview={preview} edit={{ subject: 'template', disabled: loading }} />;

  const footer = (
    <div className="flex items-center justify-between">
      <Button
        variant="secondary"
        onClick={handlePreview}
        disabled={loading || fetching}
      >
        {preview.open ? 'Refresh JSON' : 'Edit JSON'}
      </Button>

      <div className="flex items-center space-x-3">
        <Button variant="secondary" onClick={onClose} disabled={loading}>
          Cancel
        </Button>

        {currentStep > 0 && (
          <Button variant="secondary" onClick={handlePrevious} disabled={loading || fetching}>
            <ChevronLeft className="w-4 h-4 mr-1" />
            Previous
          </Button>
        )}

        {!isLastStep ? (
          <Button onClick={handleNext} disabled={loading || fetching}>
            Next
            <ChevronRight className="w-4 h-4 ml-1" />
          </Button>
        ) : (
          <Button onClick={handleSave} disabled={loading || fetching}>
            {loading ? (<><LoadingSpinner size="sm" className="mr-2" />Saving...</>) : 'Save Changes'}
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      title="Edit template"
      onClose={onClose}
      maxWidth="max-w-4xl"
      tall
      scrollRef={scrollRef}
      preFooter={jsonPreview}
      footer={footer}
      dirty={formDirty || ownFieldsDirty}
    >
      <ErrorAlert message={validationError ?? error} className="mb-4" />
      <ConcurrencyConflictAlert show={conflict} onReload={handleReload} reloading={fetching} className="mb-4" />
      <SuccessAlert message={success} className="mb-4" />

      {fetching ? (
        <div className="flex justify-center py-12"><LoadingSpinner size="lg" /></div>
      ) : (
        <>
          {/* System Information (collapsible, read-only) */}
          <div className="mb-4">
            <CollapsibleSection title="System information" hasContent={true}>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <ReadonlyField label="ID" value={t.id} valueClassName="font-mono" />
                <ReadonlyField label="Org ID" value={t.orgId} />
                <ReadonlyField label="Created by" value={t.createdBy} />
                <ReadonlyField label="Created at" value={formatDateTime(t.createdAt)} />
                <ReadonlyField label="Updated by" value={t.updatedBy} />
                <ReadonlyField label="Updated at" value={formatDateTime(t.updatedAt)} />
              </div>
            </CollapsibleSection>
          </div>

          <FormBuilderTab
            key={t.updatedAt}
            ref={formRef}
            onDirtyChange={setFormDirty}
            disabled={loading}
            initialProps={t.props}
            initialDescription={t.description || ''}
            initialKeywords={t.keywords?.join(', ') || ''}
            currentStep={currentStep}
            onStepChange={setCurrentStep}
            accessStatusSlot={templateMetaSlot}
            hideToolchain
          />
        </>
      )}
    </Modal>
  );
}
