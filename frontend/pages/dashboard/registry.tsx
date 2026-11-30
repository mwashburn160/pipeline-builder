// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { config } from '@/lib/config';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Trash2, HardDrive, ChevronLeft } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useToast } from '@/components/ui/Toast';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { Button } from '@/components/ui/Button';
import { RepositoryList, type RepositoryListHandle } from '@/components/registry/RepositoryList';
import { TagTable } from '@/components/registry/TagTable';
import { ManifestDetail } from '@/components/registry/ManifestDetail';
import { CopyTagModal } from '@/components/registry/CopyTagModal';
import { DeleteTagConfirm } from '@/components/registry/DeleteTagConfirm';
import { DeleteRepoConfirm } from '@/components/registry/DeleteRepoConfirm';
import { BulkDeleteConfirm } from '@/components/registry/BulkDeleteConfirm';
import { RecentActionsPanel, type RecentAction } from '@/components/registry/RecentActionsPanel';
import { openShortcutsOverlay, useShortcutsOverlayOpen } from '@/lib/keyboard-shortcuts';
import { RegistryGcModal } from '@/components/registry/RegistryGcModal';
import { StorageUsageModal } from '@/components/registry/StorageUsageModal';
import { useRepositoryList } from '@/hooks/useRepositoryList';
import { useImageTags, invalidateImageTags } from '@/hooks/useImageTags';
import { useImageDetail } from '@/hooks/useImageDetail';
import { usePolling } from '@/hooks/usePolling';
import { useTagsWithMetadata } from '@/hooks/useTagsWithMetadata';
import api, { ApiError } from '@/lib/api';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';

type HealthState = 'checking' | 'ok' | 'error';

const RECENT_ACTIONS_MAX = 20;

/**
 * Docker registry browser (sysadmin only): lists repos with namespace grouping, drills into
 * tags, shows the manifest summary + raw JSON, and supports cross-repo
 * tag-copy (incl. multi-arch promotions) + tag deletion.
 *
 * State is encoded in the URL so refresh / back / forward / deep links
 * all work:
 *  - ?repo=<repoPath>     selected repo (drives middle column)
 *  - ?tag=<tagRef>        selected tag (drives right column)
 *  - ?platform=<os>/<arch>  drilled-into platform inside a multi-arch tag
 *  - ?action=copy&source=<repo:ref>  opens the copy modal pre-populated
 *    (deep-link target for Slack-driven "please promote X" workflows)
 *
 * Keyboard:
 *  - j / k         move repo selection down / up
 *  - c             copy the active tag
 *  - d             delete the active tag
 *  - /             focus the repo filter
 *  - ?             show the shortcuts overlay
 *  - Esc           close any open modal
 */

/**
 * The 3-column layout assumes ~1024px of horizontal space (repo list +
 * tag table + manifest detail). On narrower viewports the panes overlap
 * each other or the manifest detail gets squeezed unusable. We surface a
 * one-line warning rather than try to reflow — the operator's first
 * choice will be a wider window.
 */
const MIN_USABLE_WIDTH = 1024;
export default function RegistryPage() {
  // The page gate is declared once, in page-access.ts (nav entry): browsing the
  // registry needs `registry:read`, which a Platform Operator and a Platform
  // Observer now hold. The three write affordances each carry their own rung,
  // because the page was previously drawn for a superadmin who held all of
  // them — a flag check here would have rendered a nav item that resolves to a
  // permanent loading spinner.
  const { accessDenied, isReady, can } = useAuthGuard();
  /** May copy/promote a tag (additive). */
  const canCopy = can('registry:write');
  /** May delete a tag, bulk-delete, prune a repo, or run GC (no undo). */
  const canPurge = can('registry:purge');
  const router = useRouter();
  const toast = useToast();

  // URL-encoded selection state.
  const repo = typeof router.query.repo === 'string' ? router.query.repo : null;
  const tag = typeof router.query.tag === 'string' ? router.query.tag : null;
  const platform = typeof router.query.platform === 'string' ? router.query.platform : null;
  const action = typeof router.query.action === 'string' ? router.query.action : null;
  const actionSource = typeof router.query.source === 'string' ? router.query.source : null;
  // Filter persists across navigation (operator triages many tags in the
  // same org without losing their search context).
  const repoFilter = typeof router.query.repoFilter === 'string' ? router.query.repoFilter : '';

  const setQuery = useCallback((patch: Record<string, string | null>) => {
    const next = { ...router.query };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    void router.replace({ pathname: router.pathname, query: next }, undefined, { shallow: true });
  }, [router]);

  const { groups, repos, hasMore, loading, error, loadMore, refresh } = useRepositoryList();
  const { tags, loading: tagsLoading, error: tagsError, refresh: refreshTags } = useImageTags(repo);
  const { kind, loading: manifestLoading, error: manifestError } = useImageDetail(repo, tag);
  const { metadata: tagMetadata, loading: enrichingMetadata } = useTagsWithMetadata(repo, tags);

  const [copyTag, setCopyTag] = useState<string | null>(null);
  const [deleteTag, setDeleteTag] = useState<string | null>(null);
  const [deleteRepo, setDeleteRepo] = useState<string | null>(null);
  const [bulkDelete, setBulkDelete] = useState<string[] | null>(null);
  // The app-wide `?` overlay (it lists this page's keys too); these stand down while it is open.
  const shortcutsOpen = useShortcutsOverlayOpen();
  const [health, setHealth] = useState<HealthState>('checking');
  const [recentActions, setRecentActions] = useState<RecentAction[]>([]);
  const [narrowViewport, setNarrowViewport] = useState(false);
  // Which single pane a narrow viewport shows (drill-down): the deepest selection wins.
  const mobilePane: 'repo' | 'tag' | 'manifest' = tag ? 'manifest' : repo ? 'tag' : 'repo';
  const repoListRef = useRef<RepositoryListHandle>(null);

  // Manual registry GC + storage-usage inspector (sysadmin ops). Open state lives
  // here so the keyboard-shortcut guard can see them; form state lives in the modals.
  const [gcOpen, setGcOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const closeGc = useCallback(() => setGcOpen(false), []);
  const closeStorage = useCallback(() => setStorageOpen(false), []);

  /** Push a new entry to the recent-actions ring buffer (most-recent first, capped). */
  const recordAction = useCallback((a: RecentAction) => {
    setRecentActions((prev) => [a, ...prev].slice(0, RECENT_ACTIONS_MAX));
  }, []);

  // Health badge: ping on mount + at the observability cadence while the tab is visible. usePolling
  // pauses when hidden and re-pings on visibility regain so the badge reflects
  // truth shortly after the operator refocuses.
  const unmountedRef = useUnmountedRef();
  usePolling(async () => {
    try {
      await api.listImages({ limit: 1 });
      if (!unmountedRef.current) setHealth('ok');
    } catch {
      if (!unmountedRef.current) setHealth('error');
    }
  }, config.observabilityRefreshMs);

  /**
   * 403 mid-session: a registry call refused (sysadmin demoted while the page
   * was open, or a server-side gate the profile doesn't reflect yet). Render the
   * same AccessDenied state the route guard uses — it says what's missing,
   * rather than a toast plus a silent teleport to /dashboard. The data hooks
   * each CATCH their fetch error into an `error` state, so observe those.
   */
  const is403 = (e: unknown): boolean => e instanceof ApiError && e.statusCode === 403;
  const serverDenied = is403(error) || is403(tagsError) || is403(manifestError);

  // Track narrow viewports — the 3-column layout doesn't reflow below ~1024px.
  useEffect(() => {
    const check = () => setNarrowViewport(window.innerWidth < MIN_USABLE_WIDTH);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  // If the selected tag is gone after a refresh (e.g. just deleted), clear it.
  useEffect(() => {
    if (tag && tags && !tags.includes(tag)) {
      setQuery({ tag: null, platform: null });
    }
  }, [tag, tags, setQuery]);

  // Deep-link: ?action=copy&source=<repo:ref> opens the modal pre-populated.
  // Strips the `action`/`source` params after consuming them so the URL
  // state is stable on subsequent navigation.
  // Waits for the session (`isReady`), then opens the modal only for a viewer
  // who may copy — a `registry:read`-only viewer following a shared link lands
  // on the tag itself, not on a form whose submit can only be refused.
  useEffect(() => {
    if (!isReady) return;
    if (action === 'copy' && actionSource && !copyTag) {
      const sepIdx = actionSource.lastIndexOf(':');
      if (sepIdx > 0) {
        const sRepo = actionSource.slice(0, sepIdx);
        const sRef = actionSource.slice(sepIdx + 1);
        setQuery({ repo: sRepo, tag: sRef, action: null, source: null });
        if (canCopy) setCopyTag(sRef);
      }
    }
  }, [isReady, canCopy, action, actionSource, copyTag, setQuery]);

  const onSelectRepo = (name: string) => setQuery({ repo: name, tag: null, platform: null });
  const onSelectTag = (t: string) => setQuery({ tag: t, platform: null });
  const onSelectPlatform = (osArch: string) => setQuery({ platform: osArch });

  // After a successful copy: toast + record + invalidate target repo cache.
  const onCopySuccess = (targetRepo: string, targetRef: string, sourceDigest?: string, blobs?: number) => {
    const target = `${targetRepo}:${targetRef}`;
    const source = copyTag ? `${repo}:${copyTag}` : '';
    setCopyTag(null);
    if (targetRepo === repo) refreshTags();
    else invalidateImageTags(targetRepo);
    const isPromotion = targetRepo.startsWith('system/');
    toast.success(
      isPromotion
        ? `Promoted ${source} → ${target} (audit-logged)`
        : `Copied ${source} → ${target}`,
    );
    recordAction({
      kind: 'copy', at: new Date().toISOString(),
      source, target, digest: sourceDigest, blobs, isPromotion,
    });
  };

  const onDeleted = (digest?: string) => {
    const ref = deleteTag;
    setDeleteTag(null);
    setQuery({ tag: null, platform: null });
    refreshTags();
    if (repo && ref) {
      toast.success(`Deleted ${repo}:${ref}`);
      recordAction({ kind: 'delete', at: new Date().toISOString(), repo, ref, digest });
    }
  };

  /**
   * Repo-prune callback from DeleteRepoConfirm — clears selection if the
   * pruned repo was active, refreshes the (nonEmpty-filtered) list so the
   * repo drops out, and records/toasts the outcome.
   */
  const onRepoDeleted = (
    name: string,
    result: { deletedManifests: number; deletedTags: number; alreadyEmpty?: boolean },
  ) => {
    setDeleteRepo(null);
    if (repo === name) setQuery({ repo: null, tag: null, platform: null });
    void refresh();
    if (result.alreadyEmpty) {
      toast.success(`Pruned empty repository ${name}`);
    } else {
      toast.success(
        `Deleted repository ${name} (${result.deletedTags} tag${result.deletedTags === 1 ? '' : 's'})`,
      );
    }
    recordAction({
      kind: 'delete', at: new Date().toISOString(),
      repo: name, ref: '(entire repository)',
    });
  };

  /**
   * Per-tag callback from BulkDeleteConfirm — recorded incrementally.
   * Failures are recorded silently here (no toast) — a single summary
   * toast fires from `onBulkDone` so a batch of 20 failures doesn't spawn
   * 20 stacked toasts. The audit log is the authoritative per-tag record.
   */
  const onBulkProgress = (ref: string, digest?: string, err?: Error) => {
    if (!repo) return;
    if (err) return; // intentionally silent — summarized in onBulkDone
    recordAction({ kind: 'delete', at: new Date().toISOString(), repo, ref, digest });
  };

  /** Final callback from BulkDeleteConfirm — one summary toast + UI refresh. */
  const onBulkDone = ({ succeeded, failed }: { succeeded: number; failed: number }) => {
    setBulkDelete(null);
    refreshTags();
    if (failed === 0) toast.success(`Deleted ${succeeded} tag${succeeded === 1 ? '' : 's'}`);
    else if (succeeded === 0) toast.error(`All ${failed} delete${failed === 1 ? '' : 's'} failed`);
    else toast.warning(`Deleted ${succeeded}, ${failed} failed`);
    // If the currently-selected tag was in the batch, clear it.
    if (tag && bulkDelete?.includes(tag)) setQuery({ tag: null, platform: null });
  };

  /**
   * Clickable breadcrumb segments. The last segment is non-interactive
   * (current location); earlier segments walk the URL state back.
   */
  const breadcrumbs = useMemo(() => {
    const out: Array<{ label: string; onClick?: () => void }> = [];
    if (repo && tag) {
      out.push({
        label: `${repo}:${tag}`,
        onClick: platform ? () => setQuery({ platform: null }) : undefined,
      });
      if (platform) out.push({ label: platform });
    } else if (repo) {
      out.push({ label: repo });
    }
    return out;
  }, [repo, tag, platform, setQuery]);

  // The repo names string list — used for CopyTagModal target-repo autocomplete.
  const knownRepoNames = useMemo(() => repos.map((r) => r.name), [repos]);

  // Keyboard shortcuts (bound at window level), listed in the app-wide `?`
  // overlay (REGISTRY_SHORTCUTS in src/lib/keyboard-shortcuts.ts). Skipped
  // when typing in a form field or while any modal is open intercepting keys.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if (inField) return;
      if (copyTag || deleteTag || bulkDelete || shortcutsOpen || deleteRepo || gcOpen || storageOpen) return;

      switch (e.key) {
        case 'j': repoListRef.current?.step(1); break;
        case 'k': repoListRef.current?.step(-1); break;
        // Both shortcuts open a modal whose submit needs a permission this
        // holder may not have, so they are inert without it rather than
        // offering a dialog that 403s.
        case 'c':
          if (tag && canCopy) { e.preventDefault(); setCopyTag(tag); }
          break;
        case 'd':
          if (tag && canPurge) { e.preventDefault(); setDeleteTag(tag); }
          break;
        case '/': {
          e.preventDefault();
          const input = document.getElementById('registry-repo-filter') as HTMLInputElement | null;
          input?.focus();
          break;
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [tag, copyTag, deleteTag, bulkDelete, shortcutsOpen, deleteRepo, gcOpen, storageOpen, canCopy, canPurge]);

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  // A 403 from the registry service itself, not from this page's gate: the
  // per-repo ownership filter runs after `registry:read` and refuses a
  // repository outside the caller's namespaces. Name the permission rather than
  // "system administrator access", which stopped being the requirement when
  // `registry:read` became a Role's to hold.
  if (serverDenied) return <AccessDenied denial={{ kind: 'permission', permission: 'registry:read', pathname: router.pathname }} />;
  if (!isReady) return <LoadingPage />;

  // Focus model: the "active" column is the right-most one with data —
  // manifest detail > tag table > repo list. It carries a brand accent along
  // its top edge so the operator's eye lands on what they just drilled into.
  // The other columns are NOT dimmed: opacity on text fails contrast
  // (WCAG 1.4.3) — a dimmed hint read at 3.45:1, its subtle line at 2.81:1.
  const activeColumn: 'repo' | 'tag' | 'manifest' = tag ? 'manifest' : repo ? 'tag' : 'repo';
  const columnAccent = (col: 'repo' | 'tag' | 'manifest') =>
    `border-t-2 ${col === activeColumn ? 'border-brand' : 'border-transparent'}`;

  return (
    <DashboardLayout
      title="Registry"
      subtitle="Docker image repository browser"
      actions={
        <div className="flex items-center gap-3">
          <Button variant="secondary" size="sm" onClick={() => setStorageOpen(true)} title="Inspect per-namespace storage consumption">
            <HardDrive className="w-3.5 h-3.5 mr-1" /> Storage usage
          </Button>
          {canPurge && (
            <Button variant="secondary" size="sm" onClick={() => setGcOpen(true)} title="Run manual registry garbage collection">
              <Trash2 className="w-3.5 h-3.5 mr-1" /> Run GC
            </Button>
          )}
          <button
            onClick={openShortcutsOverlay}
            title="Keyboard shortcuts (?)"
            className="text-xs text-fg-muted hover:text-fg"
          >
            <kbd className="px-1.5 py-0.5 border border-default rounded font-mono">?</kbd>
          </button>
          <HealthBadge state={health} />
        </div>
      }
      mainClassName="!px-0"
    >
      <div className="flex flex-col h-[calc(100dvh-80px)] border-t border-default">
        {/* Narrow viewports drill DOWN one pane at a time (repos → tags →
            manifest) instead of squeezing three fixed columns into ~390px. This
            bar is the way back up; the panes themselves hide below. */}
        {narrowViewport && mobilePane !== 'repo' && (
          <div className="px-4 py-2 text-xs flex items-center gap-2 border-b border-default">
            <button
              // `setQuery` deletes a key on null — an empty string would leave
              // `?repo=` behind and keep the pane "selected".
              onClick={() => setQuery(mobilePane === 'manifest'
                ? { tag: null, platform: null }
                : { repo: null, tag: null, platform: null })}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {mobilePane === 'manifest' ? 'Tags' : 'Repositories'}
            </button>
            <span className="text-fg-subtle truncate">{mobilePane === 'manifest' ? `${repo}:${tag}` : repo}</span>
          </div>
        )}
        {health === 'error' && (
          <div className="px-4 py-2 text-xs border-b border-danger-border bg-danger-bg text-danger-strong">
            Registry health check failed. Some panes below may show their own error — the shared cause is registry connectivity.
          </div>
        )}
        <div className="flex flex-1 min-h-0">
          <div className={`${narrowViewport ? (mobilePane === 'repo' ? 'w-full' : 'hidden') : 'w-72'} flex-shrink-0 ${columnAccent('repo')}`}>
            <RepositoryList
              ref={repoListRef}
              groups={groups}
              selectedRepo={repo}
              loading={loading}
              error={error}
              hasMore={hasMore}
              filter={repoFilter}
              onFilterChange={(f) => setQuery({ repoFilter: f || null })}
              onSelect={onSelectRepo}
              onLoadMore={loadMore}
              onRefresh={refresh}
              onDelete={(name) => setDeleteRepo(name)}
              canPurge={canPurge}
            />
          </div>
          <div className={`flex-shrink-0 ${narrowViewport ? (mobilePane === 'tag' ? 'w-full' : 'hidden') : tag ? 'w-[28rem]' : 'flex-1'} ${columnAccent('tag')}`}>
            {repo ? (
              <TagTable
                repo={repo}
                tags={tags}
                loading={tagsLoading}
                enrichingMetadata={enrichingMetadata}
                error={tagsError}
                selectedTag={tag}
                onSelect={onSelectTag}
                onCopy={(t) => setCopyTag(t)}
                onDelete={(t) => setDeleteTag(t)}
                onBulkDelete={(t) => setBulkDelete(t)}
                onRefresh={refreshTags}
                metadata={tagMetadata}
                canCopy={canCopy}
                canPurge={canPurge}
              />
            ) : (
              <div className="p-6 text-sm text-fg-muted">
                Select a repository to view its tags. <span className="text-fg-subtle">(Tip: press <kbd className="px-1 py-0.5 border rounded text-xs">?</kbd> to see all keyboard shortcuts.)</span>
              </div>
            )}
          </div>
          {tag && (
            <div className={`flex-1 ${narrowViewport && mobilePane !== 'manifest' ? 'hidden' : ''} ${columnAccent('manifest')}`}>
              <ManifestDetail
                kind={kind}
                loading={manifestLoading}
                error={manifestError}
                breadcrumbs={breadcrumbs}
                onSelectPlatform={onSelectPlatform}
                repo={repo}
              />
            </div>
          )}
        </div>

        <RecentActionsPanel actions={recentActions} />
      </div>

      {copyTag && repo && canCopy && (
        <CopyTagModal
          sourceRepo={repo}
          sourceRef={copyTag}
          knownRepos={knownRepoNames}
          onClose={() => setCopyTag(null)}
          onSuccess={onCopySuccess}
        />
      )}

      {deleteTag && repo && (
        <DeleteTagConfirm
          repo={repo}
          tagRef={deleteTag}
          onClose={() => setDeleteTag(null)}
          onDeleted={onDeleted}
        />
      )}

      {deleteRepo && (
        <DeleteRepoConfirm
          repo={deleteRepo}
          onClose={() => setDeleteRepo(null)}
          onDeleted={(result) => onRepoDeleted(deleteRepo, result)}
        />
      )}

      {bulkDelete && repo && bulkDelete.length > 0 && (
        <BulkDeleteConfirm
          repo={repo}
          refs={bulkDelete}
          onClose={() => setBulkDelete(null)}
          onProgress={onBulkProgress}
          onDone={onBulkDone}
        />
      )}

      <RegistryGcModal open={gcOpen} onClose={closeGc} onRealRunComplete={refresh} />

      <StorageUsageModal open={storageOpen} onClose={closeStorage} />

    </DashboardLayout>
  );
}

function HealthBadge({ state }: { state: HealthState }) {
  const { color, label } = state === 'checking'
    ? { color: 'bg-gray-400', label: 'Checking…' }
    : state === 'ok'
      ? { color: 'bg-green-500', label: 'Registry OK' }
      : { color: 'bg-red-500', label: 'Registry error' };
  return (
    <span className="inline-flex items-center gap-2 text-xs text-fg-muted">
      <span className={`w-2 h-2 rounded-full ${color}`} aria-hidden />
      {label}
    </span>
  );
}
