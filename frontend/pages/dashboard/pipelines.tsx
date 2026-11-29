import { useState, useMemo, useCallback } from 'react';
import { VISIBILITY_RUNGS_WIDEST_FIRST } from '@/components/ui/visibility-rungs';
import dynamic from 'next/dynamic';
import { useOpenOnCreateQuery } from '@/hooks/useOpenOnCreateQuery';
import { useUrlTab } from '@/hooks/useUrlTab';
import { useToast } from '@/components/ui/Toast';
import { formatError } from '@/lib/constants';
import { Plus, GitBranch, Search, Upload } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useFeatureGate } from '@/hooks/useFeatureGate';
import { FeatureLockedAction } from '@/components/ui/FeatureLock';
import { useListPage } from '@/hooks/useListPage';
import { useDelete } from '@/hooks/useDelete';
import { useFormState } from '@/hooks/useFormState';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { RoleBanner } from '@/components/ui/RoleBanner';
import { TabBar } from '@/components/ui/TabBar';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { FilterInput } from '@/components/ui/FilterInput';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { DataTable } from '@/components/ui/DataTable';
import { ResourceList } from '@/components/ui/ResourceList';
import { FilterBar } from '@/components/ui/FilterBar';
import { DeployedPipelinesPanel } from '@/components/pipeline/DeployedPipelinesPanel';
import { usePipelineColumns, PIPELINE_SORT_FIELD } from '@/components/pipeline/usePipelineColumns';
import { BulkActionBar, BulkActionBarSpacer, useRowSelection } from '@/components/dashboard/BulkActionBar';
import api from '@/lib/api';
import { ApiError } from '@/lib/api/errors';
// Every refresh below follows a write, so the shared pipeline cache the command
// palette / dashboard home / deployment-drift view read from must be dropped too.
import { invalidate, queryTags } from '@/lib/api-cache';
import { PIPELINE_LIST_FIELDS, type PipelineSummary } from '@/lib/api/domains/pipelines';
import { mapCommonParams, canWritePipeline } from '@/lib/resource-helpers';
import { buildListSummary } from '@/lib/list-summary';
import { pluginWarningsToast } from '@/lib/pipeline-security';
import type { BuilderProps, Visibility } from '@/types';

// Modals and the recently-deleted panel load on first use — none of them is
// part of the list's first paint, and the create/edit wizards are large.
const CreatePipelineModal = dynamic(() => import('@/components/pipeline/CreatePipelineModal'), { ssr: false });
const EditPipelineModal = dynamic(() => import('@/components/pipeline/EditPipelineModal'), { ssr: false });
const BulkImportPipelinesModal = dynamic(() => import('@/components/pipeline/BulkImportPipelinesModal'), { ssr: false });
const RecentlyDeletedPanel = dynamic(() => import('@/components/RecentlyDeletedPanel').then((m) => m.RecentlyDeletedPanel), { ssr: false });

/** `fields` for the list request — every rendered column, never `props`. */
const LIST_FIELDS = PIPELINE_LIST_FIELDS.join(',');

// ─── Page ───────────────────────────────────────────────

/** Pipeline management page. Lists, creates, edits, and deletes CI/CD pipelines with filtering and sorting. */
/** The two states of the list, as the query string spells them. */
const DELETED_VIEWS = ['active', 'deleted'] as const;

export default function PipelinesPage() {
  const { accessDenied, user, isReady, isAuthenticated, isSuperAdmin, can } = useAuthGuard();
  const toast = useToast();
  const canViewPublic = isSuperAdmin;
  // Fine-grained RBAC: write controls (create/edit/delete/bulk/select) unlock
  // on `pipelines:write`, not org-admin role, so a custom-group member granted
  // the capability gets them too. Role-admins hold it in their bundle.
  const canWrite = can('pipelines:write');
  // Batch create/update/delete is a tier-gated feature: the backend attaches
  // `requireFeature('bulk_operations')` to the bulk routes, so without the flag
  // every bulk action 403s. Gate the select checkboxes + bulk toolbar on it so
  // we don't surface controls that are guaranteed to fail. (`can`-gated too, so
  // read-only members never see them.) The Bulk-import ENTRY point stays visible
  // as a FeatureLockedAction — a row checkbox can't carry a reason, a button can.
  const bulkGate = useFeatureGate('bulk_operations');
  const canBulk = canWrite && bulkGate.entitled;

  // ── Data ──

  // Offset-paged (page numbers, page size and a URL-synced offset), so the
  // keyset `cursor` the endpoint also offers doesn't fit here; `fields` does —
  // the list never renders `props`, the heaviest column by far.
  const list = useListPage<PipelineSummary>({
    fields: [
      { key: 'name', type: 'text', defaultValue: '', primary: true },
      { key: 'id', type: 'text', defaultValue: '' },
      { key: 'orgId', type: 'text', defaultValue: '' },
      { key: 'project', type: 'text', defaultValue: '' },
      { key: 'visibility', type: 'select', defaultValue: 'all' },
      { key: 'status', type: 'select', defaultValue: 'all' },
      { key: 'default', type: 'select', defaultValue: 'all' },
      // Plugin security fixes election: `off` = pipelines opted out of every
      // remediation rollout (the Remediations tab links here with ?remediationUpgrades=off).
      { key: 'remediationUpgrades', type: 'select', defaultValue: 'all' },
    ],
    // Server-side default sort mirrors the previous client-side default
    // (name ascending) so the initial view is unchanged.
    initialSort: { sortBy: 'pipelineName', sortOrder: 'asc' },
    fetcher: async (params, signal) => {
      const p: Record<string, string> = {
        ...mapCommonParams(params),
        limit: params.limit,
        offset: params.offset,
        includeTotal: 'true',
        fields: LIST_FIELDS,
      };
      if (params.name) p.pipelineName = params.name;
      if (params.id) p.id = params.id;
      if (params.orgId) p.orgId = params.orgId;
      if (params.project) p.project = params.project;
      if (params.remediationUpgrades && params.remediationUpgrades !== 'all') p.remediationUpgrades = params.remediationUpgrades;
      if (params.sortBy) p.sortBy = params.sortBy;
      if (params.sortOrder) p.sortOrder = params.sortOrder;
      const response = await api.listPipelines(p, { signal });
      return { items: response.data?.pipelines || [], pagination: response.data?.pagination };
    },
    enabled: isAuthenticated,
    urlSync: true,
    // A pipeline write anywhere (the editor, a template, the command palette)
    // re-reads this page.
    tags: [queryTags.pipelines],
  });

  // Any write here invalidates the shared pipeline cache AND re-reads this page.
  const { refresh: refreshList } = list;
  const afterWrite = useCallback(() => { invalidate.pipelines(); refreshList(); }, [refreshList]);

  const del = useDelete<PipelineSummary>(
    (p) => api.deletePipeline(p.id),
    () => { afterWrite(); toast.success('Pipeline deleted'); },
    (err) => list.setError(formatError(err, 'Failed to delete pipeline')),
  );

  // Backend already returns the right scope (own org + system-public catalog)
  // for non-admins. No client-side filter — see resource-helpers.mapCommonParams.
  const filteredPipelines = list.data;

  // Always-on result feedback + current-page exception surfacing. The list is
  // server-paginated, so inactive/private counts are scoped to THIS page (hence
  // the "on this page" qualifier) — surfacing anomalies without claiming totals.
  const listSummary = useMemo(
    () => buildListSummary(filteredPipelines, list.pagination.total, {
      noun: 'pipeline',
      isLoading: list.isLoading,
      flags: [
        { label: 'inactive', pred: (p) => !p.isActive },
        { label: 'private', pred: (p) => p.visibility === 'private' },
      ],
    }),
    [filteredPipelines, list.isLoading, list.pagination.total],
  );

  // ── Create ──

  const [showCreateModal, setShowCreateModal] = useState(false);
  // Active vs. Recently-deleted view (tabs). Restore is write-gated, so the tab
  // only renders for writers.
  // In the URL: the deleted view is where someone goes to RESTORE something, so
  // "here is the one that got deleted" needs to be a link, and a refresh after a
  // restore should not bounce back to the active list.
  const [deletedView, setDeletedView] = useUrlTab<'active' | 'deleted'>('view', DELETED_VIEWS, 'active');
  const createForm = useFormState();
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);
  // The pipeline the last create made: the modal stays open on its deploy next step.
  const [createdPipelineId, setCreatedPipelineId] = useState<string | null>(null);
  // The post-create auto-close: tracked so it can't fire after unmount, or shut
  // a create modal reopened (and half-filled) after closing this one by hand.
  const createClose = useAutoCloseTimer();
  const closeCreateModal = () => { createClose.cancel(); setShowCreateModal(false); setCreateSuccess(null); setCreatedPipelineId(null); };
  const [editPipeline, setEditPipeline] = useState<PipelineSummary | null>(null);
  const [showBulkCreate, setShowBulkCreate] = useState(false);

  // Open the create modal when arrived via the sidebar "Create pipeline"
  // shortcut (`?create=1`).
  useOpenOnCreateQuery(() => { if (canWrite) setShowCreateModal(true); }, isReady && !!user);

  const openCreate = () => { setShowCreateModal(true); createForm.reset(); setCreateSuccess(null); setCreatedPipelineId(null); };

  /**
   * A create whose (project, organization) slot is already taken comes back 409
   * instead of silently replacing the existing pipeline's props. Hold the
   * submission here and ask, rather than surfacing a raw conflict the user can
   * only read: confirming re-sends the same body with `upsert`.
   */
  const [slotConflict, setSlotConflict] = useState<{
    /** The rejected submission, held verbatim so "Overwrite" re-sends exactly it. */
    args: [BuilderProps, Visibility, string | undefined, string[] | undefined];
    pipelineName?: string;
    project: string;
    organization?: string;
  } | null>(null);

  /**
   * Returns the 409 when the slot was taken, so the caller can offer the
   * overwrite. The conflict is caught INSIDE the action because
   * `useFormState.run` swallows failures into the form's error line — without
   * this the conflict would never reach the caller.
   */
  const submitCreatePipeline = async (
    props: BuilderProps, visibility: Visibility, description?: string, keywords?: string[], upsert?: boolean,
  ): Promise<ApiError | null> => {
    setCreateSuccess(null);
    let conflict: ApiError | null = null;
    await createForm.run(
      async () => {
        try {
          return await api.createPipeline({
            project: props.project,
            // The org's pipeline identity; absent, the server sets it.
            ...(props.organization ? { organization: props.organization } : {}),
            pipelineName: props.pipelineName,
            description,
            keywords,
            props,
            visibility,
          }, upsert ? { upsert: true } : undefined);
        } catch (err) {
          if (err instanceof ApiError && err.statusCode === 409) conflict = err;
          throw err;
        }
      },
      {
        onSuccess: (result) => {
          if (!result?.success) return;
          const overwrote = result.data?.inserted === false;
          setCreateSuccess(overwrote ? 'Existing pipeline updated!' : 'Pipeline created successfully!');
          afterWrite();
          toast.success(overwrote ? 'Pipeline updated' : 'Pipeline created');
          // Severity-graded plugin warnings never block the save; say them anyway.
          const pw = pluginWarningsToast(result.data?.pluginWarnings);
          if (pw) toast.toast(pw.type, pw.message, 12000);
          // Why this config's DORA deploy attribution may be wrong — told now,
          // not discovered later in a report that credits the wrong stage.
          for (const w of result.data?.warnings ?? []) toast.warning(w, 12000);
          setSlotConflict(null);
          // A NEW pipeline stays open on its next step (deploy it): nothing runs
          // or reports until it is deployed. An overwrite closes as before.
          const newId = !overwrote ? result.data?.pipeline?.id : undefined;
          if (newId) setCreatedPipelineId(newId);
          else createClose.schedule(closeCreateModal, 2000);
        },
      },
    );
    return conflict;
  };

  const handleCreatePipeline = async (props: BuilderProps, visibility: Visibility, description?: string, keywords?: string[]) => {
    const conflict = await submitCreatePipeline(props, visibility, description, keywords);
    if (!conflict) return;
    // The dialog now owns this refusal — clear the form's copy of it so the
    // question isn't also sitting behind the dialog as a dead-end error.
    createForm.setError(null);
    const details = conflict.details as {
      pipelineName?: string;
      normalized?: { project: string; organization: string };
    } | undefined;
    setSlotConflict({
      args: [props, visibility, description, keywords],
      pipelineName: details?.pipelineName,
      project: details?.normalized?.project ?? props.project,
      organization: details?.normalized?.organization ?? props.organization,
    });
  };

  // ── Bulk Operations ──

  const selection = useRowSelection();
  const { selectedIds, clear: clearSelection } = selection;
  const [bulkLoading, setBulkLoading] = useState(false);
  // Gate bulk delete behind a confirmation modal (mirrors single-row delete's
  // DeleteConfirmModal), since the bulk action is destructive and irreversible.
  const [showBulkDelete, setShowBulkDelete] = useState(false);

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setBulkLoading(true);
    try {
      const res = await api.bulkDeletePipelines(Array.from(selectedIds));
      // The server's count, not the selection's: an id that no longer matched
      // is skipped, not deleted.
      const count = res.data?.deleted ?? 0;
      clearSelection();
      setShowBulkDelete(false);
      afterWrite();
      toast.success(`${count} pipeline${count === 1 ? '' : 's'} deleted`);
    } catch (err) {
      list.setError(formatError(err, 'Failed to delete pipelines'));
    } finally {
      setBulkLoading(false);
    }
  };

  const handleBulkActivate = async (isActive: boolean) => {
    if (selectedIds.size === 0) return;
    setBulkLoading(true);
    try {
      const res = await api.bulkUpdatePipelines(Array.from(selectedIds), { isActive });
      // A 200 can still carry refused rows (a compliance block, the compliance
      // service down): report what the server actually changed, and why the
      // rest did not.
      const count = res.data?.updated ?? 0;
      const failures = res.data?.errors ?? [];
      clearSelection();
      afterWrite();
      const verb = isActive ? 'activated' : 'deactivated';
      const [firstFailure] = failures;
      if (!firstFailure) {
        toast.success(`${count} pipeline${count === 1 ? '' : 's'} ${verb}`);
      } else {
        toast.error(`${count} ${verb}, ${failures.length} failed: ${firstFailure.error}${failures.length > 1 ? ` (+${failures.length - 1} more)` : ''}`, 12000);
      }
      const pw = pluginWarningsToast(res.data?.pluginWarnings);
      if (pw) toast.toast(pw.type, pw.message, 12000);
    } catch (err) {
      list.setError(formatError(err, `Failed to ${isActive ? 'activate' : 'deactivate'} pipelines`));
    } finally {
      setBulkLoading(false);
    }
  };

  // ── Filters ──

  const [showAdvanced, setShowAdvanced] = useState(false);

  // Server-side sort: translate a column click into sortBy/sortOrder query
  // params the backend honors, instead of an in-memory reorder of one page.
  const { setSort } = list;
  const handleServerSort = useCallback((columnId: string, direction: 'asc' | 'desc') => {
    setSort(PIPELINE_SORT_FIELD[columnId] ?? columnId, direction);
  }, [setSort]);

  // ── Columns ──

  const canWriteRow = useCallback(
    (pipeline: PipelineSummary) => canWritePipeline(can, isSuperAdmin, pipeline, user?.id, user?.organizationId),
    [can, isSuperAdmin, user?.id, user?.organizationId],
  );
  const openDelete = del.open;
  const pipelineColumns = usePipelineColumns({
    selectable: canBulk,
    selectedIds,
    onToggleSelect: selection.toggle,
    canWriteRow,
    onEdit: setEditPipeline,
    onDelete: openDelete,
  });

  // ── Render ──

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout
      title="Pipelines"
      subtitle="Create, edit, and monitor pipeline configurations"
      actions={
        canWrite ? (
          <div className="flex items-center gap-2">
            {/* Bulk import needs the `bulk_operations` feature — the backend
                bulk route 403s without it. Show the entry either way: enabled
                when entitled, otherwise muted + lock-marked with the reason, so
                the capability is discoverable instead of silently absent. */}
            {canBulk ? (
              <Button variant="secondary" onClick={() => setShowBulkCreate(true)}>
                <Upload className="w-4 h-4 mr-2" />
                Bulk import
              </Button>
            ) : (
              <FeatureLockedAction flag="bulk_operations" label="Bulk import" icon={Upload} />
            )}
            <Button onClick={openCreate}>
              <Plus className="w-4 h-4 mr-2" />
              Create Pipeline
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="page-section">
        <RoleBanner isSuperAdmin={isSuperAdmin} resourceName="pipelines" size="sm" />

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
          <RecentlyDeletedPanel resource="pipeline" onRestored={afterWrite} canRestoreRow={(r) => canWritePipeline(can, isSuperAdmin, { visibility: r.visibility, createdBy: r.createdBy }, user?.id)} />
        ) : (
        <>
        <DeployedPipelinesPanel canWrite={can('pipeline_registry:write')} />

        {/* Sticky search + advanced-filter panel stays above the list shell.
            FilterBar is its own sticky surface with a "/" hotkey and a
            collapsible advanced panel — pulling it into ResourceList's
            inline header would defeat both. */}
        <FilterBar
          sticky
          searchValue={list.filters.name ?? ''}
          onSearchChange={(v) => list.updateFilter('name', v)}
          searchPlaceholder="Search pipelines... (press /)"
          showAdvanced={showAdvanced}
          onToggleAdvanced={() => setShowAdvanced(!showAdvanced)}
          advancedFilterCount={list.advancedFilterCount}
          onClearAll={list.clearFilters}
          summary={listSummary}
          advancedContent={
            <>
              <FilterInput type="text" aria-label="Filter by project" value={list.filters.project} onChange={(e) => list.updateFilter('project', e.target.value)} placeholder="Project..." className="max-w-[160px]" />
              <FilterSelect aria-label="Filter by status" value={list.filters.status} onChange={(e) => list.updateFilter('status', e.target.value)}>
                <option value="all">All status</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </FilterSelect>
              <FilterSelect aria-label="Filter by default" value={list.filters.default} onChange={(e) => list.updateFilter('default', e.target.value)}>
                <option value="all">All pipelines</option>
                <option value="default">Default only</option>
              </FilterSelect>
              <FilterSelect aria-label="Filter by plugin security fixes" value={list.filters.remediationUpgrades} onChange={(e) => list.updateFilter('remediationUpgrades', e.target.value)}>
                <option value="all">Any security fixes setting</option>
                <option value="off">Opted out of security fixes</option>
              </FilterSelect>
              {canViewPublic && (
                <FilterSelect aria-label="Filter by visibility" value={list.filters.visibility} onChange={(e) => list.updateFilter('visibility', e.target.value)}>
                  <option value="all">All visibility</option>
                  {VISIBILITY_RUNGS_WIDEST_FIRST.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </FilterSelect>
              )}
            </>
          }
        />

        {/* Spacer when sticky bulk bar is visible */}
        {canBulk && <BulkActionBarSpacer count={selectedIds.size} />}

        {/* ResourceList owns: error+retry, refresh button, empty state, and
            offset Pagination. Body is custom so we preserve DataTable's
            defaultSortColumn + showColumnToggle features (which ResourceList's
            table-mode slot doesn't forward). We swap emptyState manually when
            filters are active because ResourceList's built-in
            `filteredEmptyState` keys off the filter input it renders itself,
            and our filter input lives in FilterBar above. */}
        <ResourceList<PipelineSummary>
          loading={list.isLoading}
          error={list.error}
          onRefresh={list.refresh}
          isEmpty={filteredPipelines.length === 0}
          pagination={list.pagination}
          onPageChange={list.handlePageChange}
          onPageSizeChange={list.handlePageSizeChange}
          errorTitle="Failed to load pipelines"
          emptyState={list.hasActiveFilters ? {
            icon: Search,
            title: 'No pipelines match your filters',
            description: 'Try adjusting your search or filter criteria.',
            action: <Button variant="secondary" onClick={list.clearFilters}>Clear filters</Button>,
          } : {
            icon: GitBranch,
            title: 'No pipelines yet',
            description: 'Get started by creating your first pipeline, or fork one from the system catalog.',
            action: canWrite ? <Button onClick={() => setShowCreateModal(true)}>Create pipeline</Button> : undefined,
          }}
        >
          <DataTable
            data={filteredPipelines}
            columns={pipelineColumns}
            isLoading={list.isLoading}
            emptyState={{
              icon: GitBranch,
              title: 'No pipelines yet',
              description: 'Get started by creating your first pipeline, or fork one from the system catalog.',
              action: canWrite ? <Button onClick={() => setShowCreateModal(true)}>Create pipeline</Button> : undefined,
            }}
            getRowKey={(p) => p.id}
            defaultSortColumn="name"
            showColumnToggle
            serverSort
            onSortChange={handleServerSort}
          />
        </ResourceList>

        </>
        )}
      </div>

      {showCreateModal && (
      <CreatePipelineModal
        isOpen
        onClose={closeCreateModal}
        onSubmit={handleCreatePipeline}
        createLoading={createForm.loading}
        createError={createForm.error}
        createSuccess={createSuccess}
        createdPipelineId={createdPipelineId}
        canPublish={can('pipelines:publish')}
      />
      )}

      {slotConflict && (
        <ConfirmDialog
          title="That project already has a pipeline"
          confirmLabel="Overwrite it"
          cancelLabel="Keep the existing one"
          tone="danger"
          loading={createForm.loading}
          // Closed either way once the overwrite settles: a refusal is reported
          // on the create form's error line, which this dialog would otherwise
          // sit in front of — leaving a button that silently repeats the failure.
          onConfirm={() => { void submitCreatePipeline(...slotConflict.args, true).then(() => setSlotConflict(null)); }}
          onCancel={() => setSlotConflict(null)}
        >
          <p>
            <strong>{slotConflict.organization}</strong> / <strong>{slotConflict.project}</strong>
            {slotConflict.pipelineName ? <> already has the pipeline <strong>{slotConflict.pipelineName}</strong>.</> : ' already has a pipeline.'}
          </p>
          <p>
            Overwriting replaces its configuration — stages, plugins and source — with what you just entered.
            Its history, id and owner are kept, and the change is recorded as an update.
          </p>
          <p className="text-fg-subtle">
            Names are normalized, so <code>My-App</code> and <code>my_app</code> are the same project.
          </p>
        </ConfirmDialog>
      )}

      {showBulkCreate && (
        <BulkImportPipelinesModal onClose={() => setShowBulkCreate(false)} onImported={refreshList} />
      )}

      {del.target && (
        <DeleteConfirmModal title="Delete pipeline" itemName={del.target.pipelineName || 'Unnamed Pipeline'} loading={del.loading} onConfirm={del.confirm} onCancel={del.close} />
      )}

      {showBulkDelete && (
        <DeleteConfirmModal
          title="Delete pipelines"
          itemName={`${selectedIds.size} pipeline${selectedIds.size > 1 ? 's' : ''}`}
          loading={bulkLoading}
          onConfirm={handleBulkDelete}
          onCancel={() => setShowBulkDelete(false)}
        />
      )}

      {editPipeline && (
        <EditPipelineModal pipeline={editPipeline} canPublish={can('pipelines:publish')} onClose={() => setEditPipeline(null)} onSaved={refreshList} />
      )}

      {/* Sticky bottom bulk actions bar */}
      {canBulk && (
        <BulkActionBar
          count={selectedIds.size}
          busy={bulkLoading}
          onActivate={(isActive) => void handleBulkActivate(isActive)}
          onDelete={() => setShowBulkDelete(true)}
          onClear={clearSelection}
        />
      )}
    </DashboardLayout>
  );
}
