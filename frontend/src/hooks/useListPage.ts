// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import { useDebounce } from './useDebounce';
import { useKeyedValue } from './useLatest';
import { runCancellableFetch } from './internal/fetchCore';
import { useTagEpoch } from './internal/useTagEpoch';
import type { PaginationState } from '@/components/ui/Pagination';
import { DEFAULT_PAGE_SIZE, usePagination } from './usePagination';
import { formatError } from '@/lib/constants';

// ─── Types ──────────────────────────────────────────────

export interface FilterField {
  /** Filter key name */
  key: string;
  /** 'text' fields are debounced; 'select' fields trigger immediately */
  type: 'text' | 'select';
  /** Default/initial value */
  defaultValue: string;
  /** If true, excluded from advancedFilterCount (e.g. primary search bar) */
  primary?: boolean;
}

/** What a fetcher receives: the active filters and sort, and always the page window. */
export type ListFetchParams = Record<string, string> & { limit: string; offset: string };

export interface UseListPageOptions<T> {
  /** Filter field definitions */
  fields: FilterField[];
  /**
   * Async function that fetches data given params.
   *
   * `signal` aborts as soon as this fetch is superseded — the next debounced
   * keystroke, a page/sort change, or unmount. Forward it to the API client so
   * the abandoned request stops on the wire; a fetcher that ignores it only has
   * its late answer discarded.
   */
  fetcher: (params: ListFetchParams, signal: AbortSignal) => Promise<{
    items: T[];
    pagination?: { total: number; offset: number };
  }>;
  /** Whether fetching is allowed (e.g. isAuthenticated) */
  enabled?: boolean;
  /** Initial page size. Defaults to {@link DEFAULT_PAGE_SIZE}. */
  pageSize?: number;
  /** Debounce delay for text fields in ms */
  debounceMs?: number;
  /** Build additional params from current filter values */
  buildParams?: (filters: Record<string, string>) => Record<string, string>;
  /**
   * Initial server-side sort. When set, `sortBy`/`sortOrder` are sent with the
   * very first fetch (and reflected in the returned sort state). Consumers that
   * don't opt into server-side sorting omit this and no sort params are sent.
   */
  initialSort?: { sortBy: string; sortOrder: string };
  /**
   * Opt into URL query-string sync: hydrate the initial filter/sort/offset state
   * from `router.query` on mount, and mirror changes back via a shallow
   * `router.replace` (debounced with the fetch). Makes the list state survive
   * refresh and be shareable. Off by default so pages adopt it deliberately.
   */
  urlSync?: boolean;
  /**
   * Shared-cache invalidation tags (`queryTags` in `@/lib/api-cache`): the page
   * re-reads whenever a write anywhere calls the matching `invalidate.*`
   * member, so a list is never left showing a row another surface just
   * deleted. The current page stays on screen while it does.
   */
  tags?: ReadonlyArray<string>;
}

export interface UseListPageResult<T> {
  data: T[];
  isLoading: boolean;
  error: string | null;
  setError: (msg: string | null) => void;
  filters: Record<string, string>;
  updateFilter: (key: string, value: string) => void;
  clearFilters: () => void;
  hasActiveFilters: boolean;
  advancedFilterCount: number;
  pagination: PaginationState;
  handlePageChange: (offset: number) => void;
  handlePageSizeChange: (limit: number) => void;
  refresh: () => void;
  /** Current server-side sort field ('' when unset). */
  sortBy: string;
  /** Current server-side sort direction ('' when unset). */
  sortOrder: string;
  /** Set the server-side sort. Triggers a refetch and resets to page 0. */
  setSort: (sortBy: string, sortOrder: string) => void;
}

// ─── Hook ───────────────────────────────────────────────

/**
 * Generic hook for paginated, filterable list pages.
 * Handles filter state, debouncing, pagination, and data fetching.
 *
 * @example
 * ```tsx
 * const list = useListPage<Pipeline>({
 *   fields: [
 *     { key: 'name', type: 'text', defaultValue: '', primary: true },
 *     { key: 'status', type: 'select', defaultValue: 'all' },
 *   ],
 *   fetcher: async (params, signal) => {
 *     const res = await api.listPipelines(params, { signal });
 *     return { items: res.data?.pipelines || [], pagination: res.data?.pagination };
 *   },
 *   enabled: isAuthenticated,
 * });
 * ```
 */
export function useListPage<T>(options: UseListPageOptions<T>): UseListPageResult<T> {
  const { fields, fetcher, enabled = true, pageSize = DEFAULT_PAGE_SIZE, debounceMs = 300, buildParams, initialSort, urlSync = false, tags } = options;
  const tagEpoch = useTagEpoch(tags);
  const router = useRouter();
  // One-shot guard: hydrate from the URL exactly once (before write-back begins),
  // so the mirror-to-URL effect can't feed back into hydration and loop.
  const hydratedRef = useRef(false);

  // Build initial filter state from field definitions. `fields` is usually an
  // inline literal, so it is keyed by its contents: `clearFilters` then depends
  // on the defaults themselves and is rebuilt only if they really change.
  const fieldDefaults = useKeyedValue(fields, JSON.stringify(fields));
  const initialFilters = useMemo(() => {
    const out: Record<string, string> = {};
    for (const f of fieldDefaults) out[f.key] = f.defaultValue;
    return out;
  }, [fieldDefaults]);

  const [filters, setFilters] = useState<Record<string, string>>(initialFilters);
  const [data, setData] = useState<T[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // `total` is driven by the server response, `limit`/`offset` by the user;
  // keep them split so we don't bounce pagination state on every fetch.
  // `usePagination` owns the page triple, the default size and THE clamp rule —
  // see its module doc for why every list shares one.
  const [total, setTotal] = useState(0);
  const page = usePagination(pageSize);
  const { limit, offset, setOffset, setLimit, reset: resetOffset } = page;
  const pagination = page.withTotal(total);
  // Server-side sort. Empty strings mean "unset" — no sort params are sent,
  // preserving behavior for consumers that don't opt in.
  const [sortState, setSortState] = useState<{ sortBy: string; sortOrder: string }>(
    initialSort ?? { sortBy: '', sortOrder: '' },
  );
  const [fetchKey, setFetchKey] = useState(0);

  // Memoize field key arrays to avoid recalculating on every render
  const textFieldKeys = useMemo(() => fields.filter(f => f.type === 'text').map(f => f.key), [fields]);
  const selectFieldKeys = useMemo(() => fields.filter(f => f.type === 'select').map(f => f.key), [fields]);

  // Debounce all text filter values as a single JSON string to avoid multiple hooks
  const textValues = useMemo(() => JSON.stringify(textFieldKeys.map(k => filters[k])), [textFieldKeys, filters]);
  const debouncedTextValues = useDebounce(textValues, debounceMs);

  // Parse debounced text values back — memoized to avoid object recreation
  const debouncedFilters = useMemo(() => {
    const result: Record<string, string> = { ...filters };
    try {
      const parsed: unknown = JSON.parse(debouncedTextValues);
      if (Array.isArray(parsed)) {
        textFieldKeys.forEach((key, i) => {
          const value: unknown = parsed[i];
          if (typeof value === 'string') result[key] = value;
        });
      }
    } catch {
      // Use raw filter values if parse fails
    }
    return result;
  }, [debouncedTextValues, textFieldKeys, filters]);

  // NOTE: the "reset to page 0 when filters/sort change" logic lives in the
  // updateFilter / clearFilters / setSort HANDLERS below, NOT in a dependency
  // effect. A dep-effect also fires for the URL→state HYDRATION commit, which
  // would immediately clobber a shared/refreshed `?…&offset=25` URL back to page
  // 0. Driving the reset from the user handlers means hydration (which calls
  // setFilters/setSortState directly) restores the offset intact.

  // Fetch data when debounced filters, pagination, or fetchKey change. Shares
  // the cancellable-fetch core with useFetch/useServerPagination so the
  // "drop stale state writes on deps-change/unmount" semantics live in one place.
  // Fold the dynamic select-filter values into ONE string dep (used by both the
  // fetch and the URL write-back effects). Spreading them into a dep array
  // (`...selectFieldKeys.map(...)`) would make its LENGTH track the number of
  // configured filters, so a conditionally-added filter changes the array size
  // between renders — which React forbids ("The final argument passed to
  // useEffect changed size between renders").
  const selectFilterKey = selectFieldKeys.map((k) => String(filters[k] ?? '')).join('\u0000');

  // The fetch itself is an Effect Event: it reads THIS render's fields,
  // filters, fetcher and buildParams (all rebuilt per render / per keystroke),
  // while the effect below decides WHEN to run — on settled values only, so a
  // keystroke in a text filter never fetches before the debounce elapses.
  const startFetch = useEffectEvent(() => {
    // Build params from debounced filter values
    const params: Record<string, string> = {};
    for (const f of fields) {
      const val = f.type === 'text' ? (debouncedFilters[f.key] ?? '').trim() : filters[f.key];
      if (val && val !== f.defaultValue) {
        params[f.key] = val;
      }
    }

    // Apply custom param transformations
    const finalParams: ListFetchParams = {
      ...params,
      ...(buildParams ? buildParams(debouncedFilters) : {}),
      limit: String(limit),
      offset: String(offset),
    };

    // Add server-side sort (only when opted into — empty means unset)
    if (sortState.sortBy) finalParams.sortBy = sortState.sortBy;
    if (sortState.sortOrder) finalParams.sortOrder = sortState.sortOrder;

    return runCancellableFetch((signal) => fetcher(finalParams, signal), {
      onStart: () => setIsLoading(true),
      onSuccess: (result) => {
        setData(result.items);
        if (result.pagination) {
          // The server may itself have clamped; `usePagination` then applies THE
          // clamp rule to this total, so a server that echoes the request
          // unchanged past the end can't leave an empty list on a live pager.
          setTotal(result.pagination.total);
          setOffset(result.pagination.offset);
        }
        setError(null);
      },
      // fetchCore normalizes the throw to an Error; formatError extracts its
      // message, preserving this hook's `error: string` contract.
      onError: (err) => setError(formatError(err, 'Failed to load data')),
      onSettled: () => setIsLoading(false),
    });
  });

  useEffect(() => {
    // Clear the initial loading state when disabled so a consumer gating on a
    // non-auth condition (e.g. "wait for an id") doesn't render a spinner
    // forever; `isLoading` inits true for the enabled-from-mount common case.
    if (!enabled) { setIsLoading(false); return; }
    return startFetch();
  }, [enabled, debouncedTextValues, selectFilterKey, limit, offset, sortState.sortBy, sortState.sortOrder, fetchKey, tagEpoch]);

  // URL → state (once, when the router is ready). Reads any managed filter keys,
  // sortBy/sortOrder, and offset from the query so a refresh/shared link restores
  // the view. Runs before the write-back effect can fire (hydratedRef guard).
  const hydrateFromUrl = useEffectEvent(() => {
    const q = router.query;
    const nextFilters: Record<string, string> = { ...initialFilters };
    let filtersChanged = false;
    for (const f of fields) {
      const v = q[f.key];
      if (typeof v === 'string' && v !== f.defaultValue) { nextFilters[f.key] = v; filtersChanged = true; }
    }
    if (filtersChanged) setFilters(nextFilters);
    const sb = typeof q.sortBy === 'string' ? q.sortBy : '';
    const so = typeof q.sortOrder === 'string' ? q.sortOrder : '';
    if (sb || so) setSortState({ sortBy: sb, sortOrder: so });
    const off = typeof q.offset === 'string' ? parseInt(q.offset, 10) : NaN;
    if (Number.isFinite(off) && off > 0) setOffset(off);
  });
  useEffect(() => {
    if (!urlSync || !router.isReady || hydratedRef.current) return;
    hydratedRef.current = true;
    hydrateFromUrl();
  }, [urlSync, router.isReady]);

  // state → URL (after hydration). Mirrors the settled (debounced) filter/sort/
  // offset state into a shallow `router.replace`. Deps are the same settled values
  // the fetch uses, so it writes at most once per settled change — never per keystroke.
  const writeToUrl = useEffectEvent(() => {
    const query: Record<string, string> = {};
    for (const f of fields) {
      const val = (f.type === 'text' ? debouncedFilters[f.key] : filters[f.key]) ?? '';
      if (val && val !== f.defaultValue) query[f.key] = val;
    }
    if (sortState.sortBy) query.sortBy = sortState.sortBy;
    if (sortState.sortOrder) query.sortOrder = sortState.sortOrder;
    if (offset > 0) query.offset = String(offset);
    void router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  });
  useEffect(() => {
    if (!urlSync || !hydratedRef.current) return;
    writeToUrl();
  }, [urlSync, debouncedTextValues, selectFilterKey, sortState.sortBy, sortState.sortOrder, offset]);

  // A changed filter/sort returns to page 1 (offset 0) — `usePagination.reset`.
  const updateFilter = useCallback((key: string, value: string) => {
    setFilters(prev => ({ ...prev, [key]: value }));
    resetOffset();
  }, [resetOffset]);

  const clearFilters = useCallback(() => {
    setFilters(initialFilters);
    resetOffset();
  }, [initialFilters, resetOffset]);

  const hasActiveFilters = useMemo(() => fields.some(f => {
    const val = filters[f.key];
    return f.type === 'select' ? val !== f.defaultValue : val !== '';
  }), [fields, filters]);

  const advancedFilterCount = useMemo(() => fields.filter(f => {
    if (f.primary) return false;
    const val = filters[f.key];
    return f.type === 'select' ? val !== f.defaultValue : val !== '';
  }).length, [fields, filters]);

  const refresh = useCallback(() => setFetchKey(k => k + 1), []);

  const setSort = useCallback((sortBy: string, sortOrder: string) => {
    setSortState(prev => (prev.sortBy === sortBy && prev.sortOrder === sortOrder ? prev : { sortBy, sortOrder }));
    resetOffset();
  }, [resetOffset]);

  return {
    data,
    isLoading,
    error,
    setError,
    filters,
    updateFilter,
    clearFilters,
    hasActiveFilters,
    advancedFilterCount,
    pagination,
    handlePageChange: setOffset,
    handlePageSizeChange: setLimit,
    refresh,
    sortBy: sortState.sortBy,
    sortOrder: sortState.sortOrder,
    setSort,
  };
}
