import { useState, useMemo, type KeyboardEvent, type ReactNode } from 'react';
import { AlertCircle, ArrowUp, ArrowDown, ArrowUpDown, Columns3 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { LoadingSpinner } from './Loading';
import { SkeletonTableRow } from './Skeleton';
import { EmptyState } from './EmptyState';
import { Callout } from './Callout';
import { RetryError } from './RetryError';
import { revealStyle } from './RevealOnView';

/** Definition for a single table column. */
export interface Column<T> {
  id: string;
  // Header is `ReactNode` so columns can render interactive controls
  // (e.g. select-all checkboxes) — most columns still pass a plain string.
  header: ReactNode;
  headerClassName?: string;
  cellClassName?: string;
  render: (item: T, index: number) => ReactNode;
  sortValue?: (item: T) => string | number | boolean | Date | null | undefined;
  hidden?: boolean;
  /** When true, the column cannot be toggled off by the user */
  locked?: boolean;
}

/** Props for the DataTable component. */
export interface DataTableProps<T> {
  data: T[];
  columns: Column<T>[];
  isLoading: boolean;
  emptyState: {
    icon: LucideIcon;
    title: string;
    description: ReactNode;
    action?: ReactNode;
  };
  getRowKey?: (item: T, index: number) => string;
  animated?: boolean;
  animationDelay?: number;
  maxAnimationDelay?: number;
  defaultSortColumn?: string;
  defaultSortDirection?: 'asc' | 'desc';
  /** Show the column visibility toggle button */
  showColumnToggle?: boolean;
  /** Number of skeleton rows to show while loading */
  skeletonRows?: number;
  /** When set, the whole row becomes a mouse click target (cursor + hover).
   *  Keyboard users use the focusable cell controls; opt-in, so only use it on
   *  tables whose rows have no conflicting per-cell actions. */
  onRowClick?: (item: T, index: number) => void;
  /**
   * Opt into server-side sorting. When true, the table does NOT sort `data`
   * in-memory (the parent is expected to fetch already-sorted rows); header
   * clicks still update the visible sort indicator and fire `onSortChange`.
   * Default `false` keeps the existing client-side sort for all other consumers.
   */
  serverSort?: boolean;
  /** Called on header click when `serverSort` is set, with the resolved column + direction. */
  onSortChange?: (columnId: string, direction: 'asc' | 'desc') => void;
  /**
   * The fetch that fills this table FAILED. Without it an empty `data` renders
   * `emptyState` — so a 500 reads as "No users yet", and the user believes the
   * list is genuinely empty. Set it and the table shows a retry box instead.
   * The error TEXT belongs to the page's banner; this is just the affordance.
   */
  loadFailed?: boolean;
  /** Retry handler for the {@link loadFailed} state (typically the list's `refresh`). */
  onRetry?: () => void;
  /**
   * Names the table's horizontal scroller and makes it a focusable region, so
   * the keyboard can scroll a table wider than its container (axe
   * scrollable-region-focusable, WCAG 2.1.1). Set it where the table is
   * expected to overflow (e.g. help content tables).
   */
  scrollRegionLabel?: string;
}

interface SortState {
  columnId: string | null;
  direction: 'asc' | 'desc';
}

/** Orders two present (non-null) sort values; nulls are placed by the caller. */
function compare(a: unknown, b: unknown): number {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.localeCompare(b);
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return a === b ? 0 : a ? -1 : 1;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  // Mixed / unknown shapes: try numeric coercion first (e.g. numeric
  // strings), then fall back to a localeCompare on string form so the
  // sort is at least deterministic instead of silently returning 0.
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) {
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  return String(a).localeCompare(String(b));
}

/** Sortable data table with loading skeletons, empty state, column visibility, and row animations. */
export function DataTable<T>({
  data,
  columns,
  isLoading,
  emptyState,
  getRowKey,
  animated = true,
  animationDelay = 0.03,
  maxAnimationDelay,
  defaultSortColumn,
  defaultSortDirection = 'asc',
  showColumnToggle = false,
  skeletonRows = 5,
  onRowClick,
  serverSort = false,
  onSortChange,
  loadFailed = false,
  onRetry,
  scrollRegionLabel,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<SortState>({
    columnId: defaultSortColumn ?? null,
    direction: defaultSortDirection,
  });

  // Initialize hiddenColumns with columns marked hidden by default
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    () => new Set(columns.filter((c) => c.hidden).map((c) => c.id)),
  );
  const [showColumnMenu, setShowColumnMenu] = useState(false);

  const visibleColumns = useMemo(
    () => columns.filter((c) => !hiddenColumns.has(c.id)),
    [columns, hiddenColumns],
  );

  const toggleableColumns = useMemo(
    () => columns.filter((c) => !c.locked),
    [columns],
  );

  const toggleColumn = (columnId: string) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(columnId)) {
        next.delete(columnId);
      } else {
        next.add(columnId);
      }
      return next;
    });
  };

  const sortedData = useMemo(() => {
    // Server-side sort: rows arrive already ordered — never re-sort in-memory.
    if (serverSort) return data;
    if (!sort.columnId) return data;
    const col = columns.find((c) => c.id === sort.columnId);
    if (!col?.sortValue) return data;
    const accessor = col.sortValue;
    return [...data].sort((a, b) => {
      const va = accessor(a);
      const vb = accessor(b);
      // A missing value sorts LAST in both directions: "newest first" must not
      // open with every never-run row.
      if (va == null || vb == null) return va == null ? (vb == null ? 0 : 1) : -1;
      const result = compare(va, vb);
      return sort.direction === 'asc' ? result : -result;
    });
  }, [data, sort, columns, serverSort]);

  const handleSort = (columnId: string) => {
    const direction: 'asc' | 'desc' =
      sort.columnId === columnId && sort.direction === 'asc' ? 'desc' : 'asc';
    setSort({ columnId, direction });
    // In server-sort mode the visible indicator still updates above, but the
    // actual re-order is delegated to the parent via the query params it sends.
    if (serverSort) onSortChange?.(columnId, direction);
  };

  // Skeleton loading state
  if (isLoading) {
    if (skeletonRows > 0) {
      return (
        <div className="data-table">
          <table className="min-w-full">
            <thead>
              <tr>
                {visibleColumns.map((col) => (
                  <th scope="col" key={col.id} className={col.headerClassName}>{col.header}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-default">
              {Array.from({ length: skeletonRows }).map((_, i) => (
                <SkeletonTableRow key={i} columns={visibleColumns.length} />
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return (
      <div className="flex justify-center py-12">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  // A failed load is NOT an empty list — never claim "nothing here" when we
  // simply don't know. Rows we already have survive a refresh failure: the page
  // banner reports it and the table keeps showing the last good data.
  if (sortedData.length === 0 && loadFailed) {
    return onRetry
      ? <RetryError message="Couldn't load this list." onRetry={onRetry} />
      : <Callout variant="danger" icon={AlertCircle}>Couldn&apos;t load this list.</Callout>;
  }

  if (sortedData.length === 0) {
    return <EmptyState {...emptyState} />;
  }

  return (
    <div className="relative">
      {/* Column visibility toggle */}
      {showColumnToggle && toggleableColumns.length > 0 && (
        <div className="flex justify-end mb-2">
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowColumnMenu((prev) => !prev)}
              // Named by its visible text ("Columns", plus the hidden count):
              // an aria-label without that word broke WCAG 2.5.3 Label in Name.
              aria-haspopup="menu"
              aria-expanded={showColumnMenu}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-fg-muted hover:text-fg rounded-lg hover:bg-surface-muted transition-colors"
            >
              <Columns3 className="w-3.5 h-3.5" aria-hidden="true" />
              Columns
              {hiddenColumns.size > 0 && (
                <span className="inline-flex items-center justify-center w-4 h-4 text-2xs font-bold rounded-full bg-brand-solid text-white">
                  {hiddenColumns.size}
                </span>
              )}
            </button>

            {showColumnMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowColumnMenu(false)} onKeyDown={(e) => { if (e.key === 'Escape') setShowColumnMenu(false); }} role="presentation" />
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape dismisses the popover; its checkboxes are the controls */}
                <div
                  className="absolute right-0 top-full mt-1 z-20 w-48 rounded-lg border border-default bg-surface py-1 shadow-lg"
                  role="group"
                  aria-label="Toggle column visibility"
                  onKeyDown={(e) => { if (e.key === 'Escape') setShowColumnMenu(false); }}
                >
                  {toggleableColumns.map((col) => (
                    <label
                      key={col.id}
                      className="flex items-center gap-2 px-3 py-1.5 text-sm text-fg-muted hover:bg-surface-muted cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={!hiddenColumns.has(col.id)}
                        onChange={() => toggleColumn(col.id)}
                        className="rounded border-default text-brand focus:ring-brand"
                      />
                      {col.header}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <div
        className={`data-table${scrollRegionLabel ? ' focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--pb-ring)]' : ''}`}
        {...(scrollRegionLabel ? { role: 'region', tabIndex: 0, 'aria-label': scrollRegionLabel } : {})}
      >
        <table className="min-w-full">
          <thead>
            <tr>
              {visibleColumns.map((col) => {
                const sortable = !!col.sortValue;
                const sorted = sort.columnId === col.id;

                return (
                  <th scope="col"
                    key={col.id}
                    className={col.headerClassName}
                    // For sortable columns that aren't currently sorted,
                    // announce 'none' so screen readers know the column
                    // can be sorted; for non-sortable columns omit entirely.
                    aria-sort={
                      sortable
                        ? sorted
                          ? sort.direction === 'asc' ? 'ascending' : 'descending'
                          : 'none'
                        : undefined
                    }
                  >
                    {sortable ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 hover:text-fg transition-colors"
                        onClick={() => handleSort(col.id)}
                      >
                        {col.header}
                        {sorted ? (
                          sort.direction === 'asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : (
                            <ArrowDown className="w-3 h-3" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-40" />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sortedData.map((item, i) => {
              const delay = maxAnimationDelay
                ? Math.min(i * animationDelay, maxAnimationDelay)
                : i * animationDelay;

              const key = getRowKey ? getRowKey(item, i) : String(i);

              // When a row is clickable, expose it to keyboard + assistive tech:
              // focusable and activatable with Enter/Space (mouse-only onClick
              // otherwise strands keyboard users, e.g. the logs row → detail
              // drawer). Keep the native row semantics — a `role="button"` on the
              // <tr> would override its implicit row role and break table
              // structure for assistive tech.
              const rowClickProps = onRowClick
                ? {
                    onClick: () => onRowClick(item, i),
                    onKeyDown: (e: KeyboardEvent<HTMLTableRowElement>) => {
                      // Only the row's own key: Enter/Space on a control inside
                      // it (a checkbox, a row action) belongs to that control.
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onRowClick(item, i);
                      }
                    },
                    tabIndex: 0,
                  }
                : {};
              // A CSS entrance (`.reveal`, globals.css): each row fades up once,
              // when it mounts, staggered by its position.
              const rowClass = `data-table-row${onRowClick ? ' cursor-pointer' : ''}${animated ? ' reveal' : ''}`;

              return (
                <tr
                  key={key}
                  {...rowClickProps}
                  className={rowClass}
                  style={animated ? revealStyle({ duration: 0.2, delay }) : undefined}
                >
                  {visibleColumns.map((col) => (
                    <td key={col.id} className={col.cellClassName}>
                      {col.render(item, i)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
