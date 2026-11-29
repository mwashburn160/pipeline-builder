// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback, useId } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { LayoutTemplate, RefreshCw, Sparkles, Upload, Trash2, Pencil } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useFetch } from '@/hooks/useFetch';
import { useUrlTab } from '@/hooks/useUrlTab';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useToast } from '@/components/ui/Toast';
import { formatError } from '@/lib/constants';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { Modal } from '@/components/ui/Modal';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { useDelete } from '@/hooks/useDelete';
import { ResourceList } from '@/components/ui/ResourceList';
import { TabBar } from '@/components/ui/TabBar';
import api from '@/lib/api';
import type { PipelineTemplate, TemplateInput, Visibility } from '@/types';
import { pluginWarningsToast } from '@/lib/pipeline-security';
import { useMutation } from '@/hooks/useMutation';
import { FormField } from '@/components/ui/FormField';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { derivedPipelineNamePreview, pipelineNameFieldError, projectFieldError } from '@/lib/pipeline-naming';

// Authoring modals and the recently-deleted panel load on first use.
const RecentlyDeletedPanel = dynamic(() => import('@/components/RecentlyDeletedPanel').then((m) => m.RecentlyDeletedPanel), { ssr: false });
const CreateTemplateModal = dynamic(() => import('@/components/pipeline/CreateTemplateModal').then((m) => m.CreateTemplateModal), { ssr: false });
const EditTemplateModal = dynamic(() => import('@/components/pipeline/EditTemplateModal'), { ssr: false });
const ImportTemplateModal = dynamic(() => import('@/components/pipeline/ImportTemplateModal').then((m) => m.ImportTemplateModal), { ssr: false });

/** Gallery page size (the server pages the catalog; this is the first page's size). */
export const TEMPLATE_PAGE_SIZE = 24;

/** Badge tint per visibility rung — widest reach is the most prominent. */
const VISIBILITY_BADGE: Record<string, string> = {
  private: 'bg-surface-muted/50 text-fg-muted',
  org: 'bg-success-bg text-success-strong',
  public: 'bg-info-bg text-info-strong',
};

/** Hover text spelling out who each rung actually reaches. */
const VISIBILITY_TITLE: Record<string, string> = {
  private: 'Private — only you can see this draft',
  org: 'Org — everyone in your organization can see this',
  public: 'Public — shared with your organization and its teams',
};

/** Coerce a form value (always a string from inputs) to its declared type.
 *  Empty values are filtered out by the caller before this runs. */
function coerceValue(type: TemplateInput['type'], raw: string | boolean): string | number | boolean {
  if (type === 'boolean') return typeof raw === 'boolean' ? raw : raw === 'true';
  if (type === 'number') return Number(raw);
  return String(raw);
}

/**
 * Golden-path templates gallery. Browse the shared catalog, fill a template's
 * declared inputs, and instantiate it into a real pipeline (the instantiate
 * endpoint renders the props; creation goes through the normal pipeline-create
 * path, so compliance + quota still apply).
 */
/** The two states of the list, as the query string spells them. */
const DELETED_VIEWS = ['active', 'deleted'] as const;

export default function TemplatesPage() {
  const uid = useId();
  const { accessDenied, user, isReady, can } = useAuthGuard();
  const toast = useToast();
  const router = useRouter();
  // Authoring a template is `templates:*`; INSTANTIATING one creates a pipeline,
  // which is still gated by `pipelines:write` on the create endpoint — the two
  // are deliberately separate so a curator can author starters without pipeline
  // write access, and a developer can use them without authoring any.
  const canWrite = can('templates:write');
  const canPublish = can('templates:publish');
  const canCreatePipeline = can('pipelines:write');
  const canPublishPipeline = can('pipelines:publish');
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  // In the URL: the deleted view is where someone goes to RESTORE something, so
  // "here is the one that got deleted" needs to be a link, and a refresh after a
  // restore should not bounce back to the active list.
  const [deletedView, setDeletedView] = useUrlTab<'active' | 'deleted'>('view', DELETED_VIEWS, 'active');

  // Delete state

  // Edit state
  const [editTarget, setEditTarget] = useState<PipelineTemplate | null>(null);

  // Mirrors the backend ladder gate on PUT/DELETE /pipeline-templates/:id:
  // a PUBLIC (shared) template needs pipelines:publish, a PRIVATE one belongs to
  // its author alone, and an ORG one just needs pipelines:write.
  const canManage = useCallback(
    (t: PipelineTemplate) => {
      if (user?.isSuperAdmin) return true;
      if (t.visibility === 'public') return canPublish;
      // `createdBy` is the author's user id — the same `sub` the frontend stores
      // as `user.id` — so a colleague sees no edit/delete affordance on a draft
      // the backend would refuse them anyway.
      if (t.visibility === 'private') return canWrite && t.createdBy === user?.id;
      return canWrite;
    },
    [canPublish, canWrite, user?.id, user?.isSuperAdmin],
  );

  // Server-paged gallery: one limit/offset window at a time, with the server's
  // total — no silent cap on how much of the catalog is reachable.
  const [page, setPage] = useState({ offset: 0, limit: TEMPLATE_PAGE_SIZE });
  const { data, loading, error: fetchError, refetch: fetchAll } = useFetch(async () => {
    if (!isReady) return null;
    const res = await api.listPipelineTemplates({ limit: String(page.limit), offset: String(page.offset), includeTotal: 'true' });
    if (!res.success || !res.data) throw new Error('Failed to load templates');
    return res.data;
  }, [isReady, page.offset, page.limit], { keepPreviousData: true });
  const templates: PipelineTemplate[] = data?.templates ?? [];
  const total = data?.pagination?.total ?? templates.length;
  const error = fetchError ? formatError(fetchError, 'Failed to load templates') : null;
  // A delete that emptied the last page steps back one page instead of
  // stranding the viewer on an empty one.
  useEffect(() => {
    if (data && data.templates.length === 0 && page.offset > 0) {
      setPage((p) => ({ ...p, offset: Math.max(0, p.offset - p.limit) }));
    }
  }, [data, page.offset]);

  // Instantiate modal state
  const [selected, setSelected] = useState<PipelineTemplate | null>(null);
  const [project, setProject] = useState('');
  const [pipelineName, setPipelineName] = useState('');
  // Visibility of the PIPELINE this creates — `org` is the pipeline create default.
  const [pipelineVisibility, setPipelineVisibility] = useState<Visibility>('org');
  const [inputValues, setInputValues] = useState<Record<string, string | boolean>>({});

  const openInstantiate = (t: PipelineTemplate) => {
    setSelected(t);
    setProject('');
    setPipelineName('');
    setPipelineVisibility('org');
    // Seed input values from declared defaults.
    const seed: Record<string, string | boolean> = {};
    for (const inp of t.inputs || []) {
      if (inp.default !== undefined) seed[inp.name] = inp.type === 'boolean' ? Boolean(inp.default) : String(inp.default);
      else if (inp.type === 'boolean') seed[inp.name] = false;
      else seed[inp.name] = '';
    }
    setInputValues(seed);
  };

  // The org's pipeline identity: shown read-only and never sent — the
  // instantiate route sets it on the rendered props, as a create would.
  const { organization } = usePipelineIdentity();
  const trimmedProject = project.trim();
  const projectError = trimmedProject ? projectFieldError(trimmedProject, organization) : null;
  const nameError = pipelineNameFieldError(pipelineName);

  const instantiate = useMutation({
    fn: async (template: PipelineTemplate) => {
      const inputs: Record<string, string | number | boolean> = {};
      for (const inp of template.inputs || []) {
        const raw = inputValues[inp.name];
        if (raw === undefined || raw === '') continue;
        inputs[inp.name] = coerceValue(inp.type, raw);
      }
      const inst = await api.instantiatePipelineTemplate(template.id, {
        project: project.trim(),
        pipelineName: pipelineName.trim() || undefined,
        inputs,
      });
      if (!inst.success || !inst.data) {
        throw new Error((inst as { message?: string }).message || 'Failed to render template');
      }

      const created = await api.createPipeline({
        project: project.trim(),
        pipelineName: pipelineName.trim() || undefined,
        description: inst.data.description,
        keywords: inst.data.keywords,
        visibility: pipelineVisibility,
        props: inst.data.props,
      });
      if (!created.success || !created.data) {
        // Surface the real reason (compliance / quota / validation), not a generic message.
        throw new Error((created as { message?: string }).message || 'Template rendered, but pipeline creation failed');
      }
      return created.data;
    },
    // The new pipeline must show up in every cached pipeline list.
    invalidates: ['pipelines'],
    errorFallback: 'Failed to create pipeline from template',
    toast: { error: true },
    onSuccess: (created) => {
      toast.success('Pipeline created from template');
      const pw = pluginWarningsToast(created.pluginWarnings);
      if (pw) toast.toast(pw.type, pw.message, 12000);
      setSelected(null);
      void router.push(`/dashboard/pipelines/${created.pipeline.id}`);
    },
  });
  const submitting = instantiate.pending;

  const handleCreate = async () => {
    if (!selected) return;
    if (!project.trim()) { toast.error('Project is required'); return; }
    if (projectError) { toast.error(projectError); return; }
    if (nameError) { toast.error(nameError); return; }
    // Client-side input validation (server re-validates).
    for (const inp of selected.inputs || []) {
      const v = inputValues[inp.name];
      if (inp.required && inp.default === undefined && (v === undefined || v === '')) {
        toast.error(`Input "${inp.label || inp.name}" is required`); return;
      }
      if (inp.type === 'number' && v !== undefined && v !== '' && !Number.isFinite(Number(v))) {
        toast.error(`Input "${inp.label || inp.name}" must be a number`); return;
      }
    }
    await instantiate.run(selected);
  };

  // `useDelete` also owns the step-up replay: a delete refused pending re-auth
  // refreshes the list once the person confirms, instead of toasting an error.
  const del = useDelete<PipelineTemplate>(
    async (t) => {
      const res = await api.deletePipelineTemplate(t.id);
      // Surface the real reason (permission / not found), not a generic message.
      if (!res.success) throw new Error(res.message || 'Failed to delete template');
    },
    () => { toast.success('Template deleted'); void fetchAll(); },
    (err) => toast.error(formatError(err, 'Failed to delete template')),
  );

  const modalFooter = (
    <div className="flex items-center justify-end gap-3">
      <Button variant="secondary" onClick={() => setSelected(null)} disabled={submitting}>Cancel</Button>
      <Button onClick={handleCreate} loading={submitting} disabledReason={canCreatePipeline ? undefined : 'Requires pipelines:write'}>Create pipeline</Button>
    </div>
  );

  const gallery = templates;

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout
      title="Templates"
      subtitle="Golden-path starters — instantiate a governed pipeline in a few fields"
      actions={
        <div className="flex items-center gap-2">
          {canWrite && (
            <Button variant="secondary" onClick={() => setShowImport(true)}>
              <Upload className="w-4 h-4 mr-1.5" /> Import
            </Button>
          )}
          {canWrite && (
            <Button onClick={() => setShowCreate(true)}>
              <LayoutTemplate className="w-4 h-4 mr-1.5" /> New template
            </Button>
          )}
          <IconButton onClick={fetchAll} title="Refresh" aria-label="Refresh" disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </IconButton>
        </div>
      }
    >
      <div className="page-section">
        {/* Active / Recently-deleted tabs (restore is write-gated). */}
        {canWrite && (
          <TabBar
            className="mb-4"
            items={[{ id: 'active', label: 'Active' }, { id: 'deleted', label: 'Recently deleted' }]}
            activeId={deletedView}
            onSelect={(id) => setDeletedView(id as 'active' | 'deleted')}
          />
        )}

        {canWrite && deletedView === 'deleted' ? (
          <RecentlyDeletedPanel
            resource="template"
            onRestored={fetchAll}
            // The tombstone list carries only the display `access` value, so the
            // private rung is gated by the backend's authorship check on restore.
            canRestoreRow={(r) => (r.visibility === 'public' ? canPublish : canWrite)}
          />
        ) : (
        <ResourceList<PipelineTemplate>
          loading={loading}
          error={error}
          onRefresh={fetchAll}
          isEmpty={gallery.length === 0}
          pagination={{ ...page, total }}
          onPageChange={(offset) => setPage((p) => ({ ...p, offset }))}
          onPageSizeChange={(limit) => setPage({ offset: 0, limit })}
          errorTitle="Failed to load templates"
          emptyState={{
            icon: LayoutTemplate,
            title: 'No templates yet',
            // Actionable empty state: explain the value, then offer the two ways
            // in. Read-only users can't publish, so they get context instead of
            // dead buttons.
            description: canWrite
              ? 'Golden-path templates let anyone spin up a governed pipeline by filling a few fields. Create one from an existing pipeline, or import a template file to get started — new templates start private, so you can iterate before sharing them with your org.'
              : 'Your own private drafts, templates shared with your org, and the shared system catalog all appear here. Ask an org admin to share one.',
            action: canWrite ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => setShowCreate(true)}>
                  <LayoutTemplate className="w-4 h-4 mr-1.5" /> Create your first template
                </Button>
                <Button variant="secondary" onClick={() => setShowImport(true)}>
                  <Upload className="w-4 h-4 mr-1.5" /> Import
                </Button>
              </div>
            ) : undefined,
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {gallery.map((t) => (
              <Card key={t.id} className="flex flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold text-fg">{t.name}</h3>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-2xs px-2 py-0.5 rounded bg-surface-muted/50 text-fg-muted">{t.category}</span>
                    <span
                      className={`text-2xs px-2 py-0.5 rounded ${VISIBILITY_BADGE[t.visibility] ?? VISIBILITY_BADGE.private}`}
                      title={VISIBILITY_TITLE[t.visibility] ?? VISIBILITY_TITLE.private}
                    >
                      {t.visibility}
                    </span>
                    {canManage(t) && (
                      <IconButton
                        onClick={() => setEditTarget(t)}
                        title="Edit template"
                        aria-label={`Edit template ${t.name}`}
                        tone="primary"
                      >
                        <Pencil className="w-4 h-4" />
                      </IconButton>
                    )}
                    {canManage(t) && (
                      <IconButton
                        onClick={() => del.open(t)}
                        title="Delete template"
                        aria-label={`Delete template ${t.name}`}
                        tone="danger"
                      >
                        <Trash2 className="w-4 h-4" />
                      </IconButton>
                    )}
                  </div>
                </div>
                {t.description && <p className="mt-1 text-sm text-fg-muted line-clamp-3">{t.description}</p>}
                <div className="mt-2 text-xs text-fg-subtle">{(t.inputs?.length ?? 0)} input{(t.inputs?.length ?? 0) === 1 ? '' : 's'}</div>
                <div className="mt-auto pt-3">
                  <Button onClick={() => openInstantiate(t)} disabledReason={canCreatePipeline ? undefined : 'Requires pipelines:write'} className="w-full">
                    <Sparkles className="w-4 h-4 mr-1.5" /> Use template
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </ResourceList>
        )}
      </div>

      {selected && (
        <Modal title={`Use “${selected.name}”`} onClose={() => (submitting ? undefined : setSelected(null))} maxWidth="max-w-lg" footer={modalFooter}>
          <div className="space-y-4">
            <FormField label="Project *" id={`${uid}-project`} error={projectError ?? undefined}>
              <Input value={project} onChange={(e) => setProject(e.target.value)} placeholder="my-service" disabled={submitting} />
            </FormField>
            <FormField label="Organization" id={`${uid}-organization`} hint="Your organization's pipeline name. Every pipeline it creates is named after it; it can't be changed.">
              <Input value={organization ?? ''} readOnly placeholder="Loading…" />
            </FormField>
            <FormField label="Pipeline name" id={`${uid}-pipeline-name`} error={nameError ?? undefined} hint="Optional. Left empty, it is derived from the organization and project.">
              <Input value={pipelineName} onChange={(e) => setPipelineName(e.target.value)} placeholder={derivedPipelineNamePreview(organization ?? '', project)} disabled={submitting} />
            </FormField>
            <div>
              <label htmlFor="tpl-pipeline-visibility" className="block text-sm font-medium text-fg-muted mb-1">Pipeline visibility</label>
              <VisibilitySelect
                id="tpl-pipeline-visibility"
                value={pipelineVisibility}
                onChange={setPipelineVisibility}
                canPublish={canPublishPipeline}
                disabled={submitting}
              />
              <p className="text-xs text-fg-subtle mt-1">{visibilityHint(canPublishPipeline, 'pipelines:publish')}</p>
            </div>

            {(selected.inputs?.length ?? 0) > 0 && (
              <div className="pt-2 border-t border-default space-y-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-fg-subtle">Template inputs</h4>
                {selected.inputs.map((inp) => (
                  <div key={inp.name}>
                    <label htmlFor={`tpl-input-${inp.name}`} className="block text-sm font-medium text-fg-muted mb-1">
                      {inp.label || inp.name}
                      {inp.required && inp.default === undefined && <span className="text-danger"> *</span>}
                    </label>
                    {inp.description && <p className="text-xs text-fg-subtle mb-1">{inp.description}</p>}
                    {inp.type === 'boolean' ? (
                      <Checkbox
                        id={`tpl-input-${inp.name}`}
                        checked={Boolean(inputValues[inp.name])}
                        onChange={(e) => setInputValues((s) => ({ ...s, [inp.name]: e.target.checked }))}
                        disabled={submitting}
                        className="h-4 w-4"
                      />
                    ) : inp.options && inp.options.length > 0 ? (
                      <Select
                        id={`tpl-input-${inp.name}`}
                        value={String(inputValues[inp.name] ?? '')}
                        onChange={(e) => setInputValues((s) => ({ ...s, [inp.name]: e.target.value }))}
                        disabled={submitting}
                      >
                        <option value="">Select…</option>
                        {inp.options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </Select>
                    ) : (
                      <Input
                        id={`tpl-input-${inp.name}`}
                        type={inp.type === 'number' ? 'number' : 'text'}
                        value={String(inputValues[inp.name] ?? '')}
                        onChange={(e) => setInputValues((s) => ({ ...s, [inp.name]: e.target.value }))}
                        placeholder={/repo|git|url/i.test(inp.name) ? 'https://github.com/owner/repo' : undefined}
                        disabled={submitting}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}

      {showCreate && canWrite && (
        <CreateTemplateModal
          canPublish={canPublish}
          onClose={() => setShowCreate(false)}
          onCreated={fetchAll}
        />
      )}

      {showImport && canWrite && (
        <ImportTemplateModal
          canPublish={canPublish}
          onClose={() => setShowImport(false)}
          onImported={fetchAll}
        />
      )}

      {editTarget && (
        <EditTemplateModal
          template={editTarget}
          canPublish={canPublish}
          onClose={() => setEditTarget(null)}
          onSaved={fetchAll}
        />
      )}

      {del.target && (
        <DeleteConfirmModal
          title="Delete template"
          itemName={del.target.name}
          loading={del.loading}
          onConfirm={() => void del.confirm()}
          onCancel={() => (del.loading ? undefined : del.close())}
        />
      )}
    </DashboardLayout>
  );
}
