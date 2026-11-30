// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { LayoutTemplate, Plus, Trash2, Wand2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useIsDirty } from '@/hooks/useIsDirty';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Checkbox } from '@/components/ui/Checkbox';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { LoadingSpinner } from '@/components/ui/Loading';
import { formatError } from '@/lib/constants';
import api from '@/lib/api';
import { queries } from '@/lib/api-cache';
import { useQuery } from '@/hooks/useQuery';
import type { Pipeline, BuilderProps, TemplateVisibility } from '@/types';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';
import { useMutation } from '@/hooks/useMutation';
import { INPUT_NAME_RE, toEditableInputs, toTemplateInputs, type EditableInput } from '@/lib/template-inputs';
import { draftTemplate } from '@/lib/draft-template';

/** How each rung reads back in the post-save confirmation. */
const VISIBILITY_BLURB: Record<TemplateVisibility, string> = {
  private: 'a private draft only you can see',
  org: 'shared with your organization',
  public: 'shared with your organization and its teams',
};

/**
 * A row in the CREATE editor: the shared row plus `replaces`.
 *
 * `replaces` is the literal value in the source pipeline's props to swap for
 * `{{ vars.<name> }}` — what turns a fixed config into a parameterized template (the
 * source repository → vars.repo). It exists only here: editing an existing template has no source
 * pipeline to parameterize, which is why the shared row model does NOT carry it and this
 * one extends rather than reuses it.
 */
interface CreatableInput extends EditableInput {
  replaces: string;
}


/** The source's repository identity — the value the pipeline actually builds:
 *  `synth.source.options.repo` (GitHub / CodeStar, `owner/name`) or
 *  `options.repositoryName` (CodeCommit). Null for a source without one (S3).
 *  Parameterizing THIS (not some URL elsewhere in the props) is what makes an
 *  instance build a different repository: instantiate bakes `{{ vars.repo }}`
 *  in the source into the supplied value. */
function detectRepo(props: BuilderProps | undefined | null): string | null {
  const options = (props?.synth?.source as { options?: Record<string, unknown> } | undefined)?.options;
  const repo = options?.repo ?? options?.repositoryName;
  return typeof repo === 'string' && repo.trim() && !repo.includes('{{') ? repo : null;
}

/** Swap each input's `replaces` literal with `{{ vars.<name> }}` throughout the
 *  props JSON, so instantiate can bake a user-supplied value back in. Pure. */
function parameterizeProps(props: BuilderProps, rows: CreatableInput[]): BuilderProps {
  let json = JSON.stringify(props);
  for (const r of rows) {
    // Only rows that also become a declared input (`toTemplateInputs` keeps
    // named rows, trimmed). Substituting a nameless row would write
    // `{{ vars. }}` — a reference to nothing — into the saved props, breaking
    // that value in every instance of the template.
    const name = r.name.trim();
    if (!name || !r.replaces.trim()) continue;
    json = json.split(r.replaces).join(`{{ vars.${name} }}`);
  }
  return JSON.parse(json) as BuilderProps;
}


/** The input "Parameterize repository" declares (its `replaces` is the source's repository). */
const REPO_INPUT: Omit<CreatableInput, 'replaces'> = { name: 'repo', label: 'Repository', type: 'string', required: true, default: '', options: '' };

interface CreateTemplateModalProps {
  /** Pre-selected pipeline (the "Save as template" flow). When omitted, the modal
   *  shows a picker to choose which pipeline to base the template on. */
  pipeline?: Pipeline;
  /**
   * A draft not created yet (the create review's "Save as template"): its
   * source's repository / branch / connection arrive already parameterized as
   * inputs (`draftTemplate`), with the draft's values as their defaults.
   */
  draft?: { props: BuilderProps; name: string; description: string; keywords: string };
  /** `templates:publish` — required to publish a PUBLIC (shared) template. */
  canPublish: boolean;
  onClose: () => void;
  /** Called after a template is created (so the caller can refresh). */
  onCreated: () => void;
}

/** Columns the source-pipeline picker renders. */
const PICKER_FIELDS = ['pipelineName', 'project'] as const;

/**
 * Create a golden-path pipeline template from an existing pipeline's config.
 * A template = the pipeline's `props` (BuilderProps) + metadata; instantiating it
 * clones a governed starting point. Sharing scope is set by `visibility` — a
 * three-rung ladder: private (a personal draft only you can see), org (everyone
 * in your organization), or public (also your org's teams, gated by
 * `templates:publish`). The shared SYSTEM catalog (all orgs) is a superadmin
 * action from the system org and isn't offered here.
 */
export function CreateTemplateModal({ pipeline, draft, canPublish, onClose, onCreated }: CreateTemplateModalProps) {
  const preselected = !!pipeline || !!draft;
  // A draft's template form: computed once per draft (its inputs seed the editor below).
  const fromDraft = useMemo(() => (draft ? draftTemplate(draft.props) : null), [draft]);

  // Pipeline picker (New-template flow): EVERY pipeline, id/name/project only —
  // the chosen one's props are fetched by id on selection. A capped page would
  // leave pipelines past the cap unpickable.
  const pickerQ = useQuery(preselected ? null : queries.allPipelines(PICKER_FIELDS));
  const pipelines = pickerQ.data ?? [];
  const pipelinesLoading = pickerQ.loading;
  const [selectedId, setSelectedId] = useState(pipeline?.id ?? '');
  // The pipeline whose `props` will back the template (fetched full to guarantee props).
  const [source, setSource] = useState<Pipeline | null>(pipeline ?? null);
  const [sourceLoading, setSourceLoading] = useState(false);

  const [name, setName] = useState(draft?.name ?? (pipeline ? `${pipeline.pipelineName || pipeline.project}-template` : ''));
  const [category, setCategory] = useState('general');
  const [description, setDescription] = useState(draft?.description ?? '');
  const [keywords, setKeywords] = useState(draft?.keywords ?? '');
  const [visibility, setVisibility] = useState<TemplateVisibility>('private');
  const dirty = useIsDirty({ selectedId, name, category, description, keywords, visibility });
  const [inputs, setInputs] = useState<CreatableInput[]>(() => toEditableInputs(fromDraft?.inputs).map((r) => ({ ...r, replaces: '' })));
  // The config the template is saved from: the draft's (already parameterized), else the chosen pipeline's.
  const sourceProps = fromDraft?.props ?? source?.props;

  const addInput = () => setInputs((rows) => [...rows, { name: '', label: '', type: 'string', required: false, default: '', options: '', replaces: '' }]);
  const updateInput = (i: number, patch: Partial<CreatableInput>) => setInputs((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const removeInput = (i: number) => setInputs((rows) => rows.filter((_, idx) => idx !== i));

  // One-click: declare a `repo` input pre-filled with the source's repository as
  // its `replaces` value, so the template can target ANY repo on instantiate.
  const parameterizeRepo = () => {
    const repo = detectRepo(sourceProps);
    setInputs((rows) => (rows.some((r) => r.name === REPO_INPUT.name)
      ? rows
      : [...rows, { ...REPO_INPUT, replaces: repo ?? '' }]));
  };

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  // On success the modal stays open ~1.5s to show the confirmation; the submit
  // button must stay locked for exactly that window, or a second click creates
  // a duplicate template (or a name-conflict error stacks on the success banner).
  const [created, setCreated] = useState(false);

  const unmountedRef = useUnmountedRef();
  const autoClose = useAutoCloseTimer();
  // Monotonic token guarding selectPipeline's async fetch: rapid re-selection
  // (or unmount) must not let an older response overwrite the current source.
  const selectGenRef = useRef(0);
  // Which source we've already auto-parameterized the repo for. Keyed by id so
  // (a) we add the repo input at most once per source and (b) removing it
  // doesn't get undone, while selecting a DIFFERENT pipeline re-triggers.
  const autoRepoRef = useRef<string | null>(null);

  const pickerError = pickerQ.error;
  useEffect(() => {
    if (pickerError) setError(formatError(pickerError, 'Failed to load pipelines'));
  }, [pickerError]);

  // Preselected (Save-as-template): guarantee we have the full config (props),
  // even if the caller passed a list-trimmed pipeline row. Runs once per
  // preselection — an Effect Event, so a re-rendered `pipeline` prop or
  // `selectPipeline` can't re-issue the fetch.
  const loadPreselected = useEffectEvent(() => {
    if (pipeline && !pipeline.props) void selectPipeline(pipeline.id);
  });
  useEffect(() => {
    if (preselected) loadPreselected();
  }, [preselected]);

  // Auto-parameterize the repository: once a source pipeline's props are loaded,
  // if the source names a repository, pre-add the `repo` input by default so the
  // template targets ANY repo on instantiate (repo-parameterized is the default,
  // not an opt-in click). Runs at most once per source (autoRepoRef), so removing
  // the input is respected; picking a different pipeline re-triggers. The
  // "Parameterize repository" button remains for the no-detected-URL / re-add case.
  useEffect(() => {
    if (!source?.props || autoRepoRef.current === source.id) return;
    autoRepoRef.current = source.id;
    const repo = detectRepo(source.props);
    if (!repo) return;
    setInputs((rows) => (rows.some((r) => r.name === REPO_INPUT.name)
      ? rows
      : [...rows, { ...REPO_INPUT, replaces: repo }]));
  }, [source]);

  // Fetch the full pipeline (with props) when one is selected.
  const selectPipeline = async (id: string) => {
    const gen = ++selectGenRef.current;
    setSelectedId(id);
    setError(null);
    setSuccess(null);
    if (!id) { setSource(null); return; }
    setSourceLoading(true);
    try {
      const res = await api.getPipelineById(id);
      if (unmountedRef.current || selectGenRef.current !== gen) return; // superseded / unmounted
      const p = res.success ? res.data?.pipeline : undefined;
      if (!p) { setError('Could not load the selected pipeline.'); return; }
      setSource(p);
      if (!name.trim()) setName(`${p.pipelineName || p.project}-template`);
    } catch (err) {
      if (unmountedRef.current || selectGenRef.current !== gen) return;
      setError(formatError(err, 'Failed to load the selected pipeline'));
    } finally {
      if (!unmountedRef.current && selectGenRef.current === gen) setSourceLoading(false);
    }
  };

  const createM = useMutation({
    // Declared inputs → vars.<name>; swap each input's `replaces` literal in the
    // captured props for `{{ vars.<name> }}` so the template is parameterized
    // (e.g. the source repository becomes vars.repo). A template with no inputs
    // instantiates as a clone of the source pipeline's config.
    fn: async (baseProps: BuilderProps) => {
      const templateInputs = toTemplateInputs(inputs);
      const finalProps = parameterizeProps(baseProps, inputs);
      const res = await api.createPipelineTemplate({
        name: name.trim(),
        description: description.trim() || undefined,
        keywords: keywords.trim() ? keywords.split(',').map((k) => k.trim()).filter(Boolean) : undefined,
        category: category.trim() || 'general',
        visibility,
        props: finalProps,
        inputs: templateInputs,
      });
      if (!res.success) throw new Error(res.message || 'Failed to create template.');
      return res;
    },
    errorFallback: 'Failed to create template',
    onError: (_err, message) => setError(message),
    onSuccess: () => {
      setCreated(true);
      setSuccess(`Template "${name.trim()}" saved as ${VISIBILITY_BLURB[visibility]}.`);
      onCreated();
      autoClose.schedule(onClose, 1500);
    },
  });
  const saving = createM.pending || created;

  const handleCreate = async () => {
    if (!name.trim()) { setError('Template name is required.'); return; }
    if (!sourceProps) { setError('Select a pipeline to base the template on.'); return; }
    for (const r of inputs) {
      // A value to replace with no name to replace it by is a half-filled row,
      // not an empty one — say so rather than quietly dropping the intent.
      if (!r.name.trim() && r.replaces.trim()) {
        setError(`Give the input that replaces "${r.replaces.trim()}" a name.`); return;
      }
      if (r.name.trim() && !INPUT_NAME_RE.test(r.name.trim())) {
        setError(`Input name "${r.name}" must be a valid identifier (letters/digits/_, not starting with a digit).`); return;
      }
    }

    setError(null);
    setSuccess(null);
    await createM.run(sourceProps);
  };

  const footer = (
    <ModalFooter
      onCancel={onClose}
      onConfirm={handleCreate}
      loading={saving}
      confirmDisabled={!sourceProps || !name.trim()}
      confirmLabel={<span className="inline-flex items-center gap-2"><LayoutTemplate className="w-4 h-4" />Create template</span>}
    />
  );

  return (
    <Modal title="Create template" onClose={onClose} maxWidth="max-w-lg" tall footer={footer} dirty={dirty}>
      <div className="space-y-4">
        <p className="text-sm text-fg-muted">
          Save a pipeline&apos;s configuration as a reusable golden-path starter. Teams instantiate it to spin up a governed pipeline in a few fields.
        </p>

        <ErrorAlert message={error} />
        <SuccessAlert message={success} />

        {/* Source pipeline */}
        {draft ? (
          <FormField label="Source pipeline" hint="the draft under review — not created yet">
            <Input value={draft.props.project || 'New pipeline'} disabled className="!bg-gray-50 dark:!bg-gray-800" />
          </FormField>
        ) : preselected ? (
          <FormField label="Source pipeline">
            <Input value={pipeline?.pipelineName || pipeline?.project || ''} disabled className="!bg-gray-50 dark:!bg-gray-800" />
          </FormField>
        ) : (
          <FormField label="Source pipeline" hint={pipelinesLoading ? 'Loading…' : 'the pipeline this template is based on'}>
            <Select value={selectedId} onChange={(e) => void selectPipeline(e.target.value)} disabled={saving || pipelinesLoading}>
              <option value="">Select a pipeline…</option>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.pipelineName || p.project}</option>
              ))}
            </Select>
          </FormField>
        )}

        {sourceLoading && (
          <p className="text-xs text-fg-subtle flex items-center gap-1.5"><LoadingSpinner size="sm" /> Loading pipeline config…</p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FormField label="Template name">
            <Input value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="node-service" disabled={saving} />
          </FormField>
          <FormField label="Category">
            <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="backend" disabled={saving} />
          </FormField>
        </div>

        <FormField label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this starter sets up" disabled={saving} />
        </FormField>

        <FormField label="Keywords" hint="comma-separated (optional)">
          <Input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="golden-path, backend" disabled={saving} />
        </FormField>

        {/* Inputs (parameters) — declared vars users fill in on instantiate. */}
        <div className="pt-2 border-t border-default">
          <div className="flex items-center justify-between mb-1">
            <span className="text-sm font-medium text-fg-muted">Inputs (parameters)</span>
            <div className="flex items-center gap-3">
              <Button type="button" variant="link" onClick={parameterizeRepo} disabled={saving || !sourceProps} className="text-xs">
                <Wand2 className="w-3.5 h-3.5 mr-1 inline" /> Parameterize repository
              </Button>
              <Button type="button" variant="secondary" size="xs" onClick={addInput} disabled={saving}>
                <Plus className="w-3.5 h-3.5 mr-1 inline" /> Add input
              </Button>
            </div>
          </div>
          <p className="text-xs text-fg-muted mb-2">
            Each input becomes a <code>{'{{ vars.<name> }}'}</code> value. Set <strong>Replaces</strong> to the current value in this pipeline the input should substitute (e.g. the source repository) — “Parameterize repository” auto-detects it.
          </p>
          {inputs.length === 0 ? (
            <p className="text-xs text-fg-subtle">No inputs — the template instantiates as a fixed clone. Add one to let users set the repo, branch, env, etc.</p>
          ) : (
            <div className="space-y-2">
              {inputs.map((row, i) => (
                <div key={i} className="rounded-lg border border-default p-2 space-y-2">
                  <div className="flex items-center gap-2">
                    <Input value={row.name} onChange={(e) => updateInput(i, { name: e.target.value })} placeholder="name (repo)" aria-label="Input name" disabled={saving} className="text-sm" />
                    <Input value={row.label} onChange={(e) => updateInput(i, { label: e.target.value })} placeholder="label (Repository URL)" aria-label="Input label" disabled={saving} className="text-sm" />
                    <Select value={row.type} onChange={(e) => updateInput(i, { type: e.target.value as CreatableInput['type'] })} aria-label="Input type" disabled={saving} className="text-sm !w-28">
                      <option value="string">string</option>
                      <option value="number">number</option>
                      <option value="boolean">boolean</option>
                    </Select>
                    <Button type="button" variant="ghost" size="xs" onClick={() => removeInput(i)} aria-label="Remove input" disabled={saving} className="text-danger shrink-0">
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input value={row.default} onChange={(e) => updateInput(i, { default: e.target.value })} placeholder="default (optional)" aria-label="Input default" disabled={saving} className="text-sm" />
                    <Input value={row.options} onChange={(e) => updateInput(i, { options: e.target.value })} placeholder="options: a,b,c (optional)" aria-label="Input options" disabled={saving} className="text-sm" />
                    <Input value={row.replaces} onChange={(e) => updateInput(i, { replaces: e.target.value })} placeholder="replaces value in config" aria-label="Value to replace" disabled={saving} className="text-sm" />
                    <label className="flex items-center gap-1 text-xs text-fg-muted whitespace-nowrap shrink-0">
                      <Checkbox checked={row.required} onChange={(e) => updateInput(i, { required: e.target.checked })} disabled={saving} className="h-4 w-4" /> req
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <FormField label="Visibility" hint={visibilityHint(canPublish, 'templates:publish')}>
          <VisibilitySelect
            value={visibility}
            onChange={setVisibility}
            canPublish={canPublish}
            disabled={saving}
          />
        </FormField>
      </div>
    </Modal>
  );
}
