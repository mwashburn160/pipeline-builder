import { useState } from 'react';
import { localDay } from '@/lib/local-day';
import Link from 'next/link';
import { RefreshCw, Download, Timer } from 'lucide-react';
import { usePolling } from '@/hooks/usePolling';
import { Skeleton } from '@/components/ui/Skeleton';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { downloadCsv } from '@/lib/csv-export';

// ─── Formatting ─────────────────────────────────────────


/** A zone-less `YYYY-MM-DD` or `YYYY-MM-DD[ T]HH:MM[:SS[.fff]]` — a calendar
 *  date / wall clock, not an instant. */
const NAIVE_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;

/**
 * Format a date as "Jul 27" — but include the year ("Jul 27, 2025") when it
 * falls in a different calendar year than today, so long/older reporting windows
 * aren't ambiguous. Null → "—".
 *
 * A zone-less value (a bucket `period` is the report timezone's wall clock, e.g.
 * `2026-03-05 00:00:00`; some fields are bare days) is read as that calendar
 * date. `new Date('2026-03-05')` is UTC midnight — the 4th anywhere west of
 * UTC — and the space-separated form's parse is engine-defined.
 */
export function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const naive = NAIVE_DATE.exec(iso);
  const d = naive
    ? new Date(Number(naive[1]), Number(naive[2]) - 1, Number(naive[3]))
    : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const opts: Intl.DateTimeFormatOptions =
    d.getFullYear() === new Date().getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
  return d.toLocaleDateString(undefined, opts);
}

/** A wait in seconds as the largest sensible unit (waits are often seconds, so seconds are kept). */
export function fmtWait(s: number | null): string {
  if (s === null) return '—';
  if (s < 120) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86_400) return `${(s / 3600).toFixed(1)}h`;
  return `${(s / 86_400).toFixed(1)}d`;
}

/** A bucket `period` label (`2026-09-14 00:00:00`) without the midnight time part. */
export const periodLabel = (p: string) => p.replace(/ 00:00:00$/, '');

// ─── Shared Components ──────────────────────────────────

export function ReportEmpty({ text }: { text: string }) {
  return <p className="text-sm text-fg-subtle py-8 text-center">{text}</p>;
}

export function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="h3 tracking-tight mb-3">{children}</h2>;
}

interface StackedTimelineBarProps {
  /** ISO period label rendered on the left (formatted via {@link fmtDate}). */
  period: string;
  succeeded: number;
  failed: number;
  /** Optional third (yellow) segment. Omit for a two-segment pass/fail bar. */
  canceled?: number;
}

/**
 * One period row of the stacked pass/fail(/cancel) timeline: a date label, a
 * flex track split into green/red[/yellow] segments proportional to the counts,
 * and the period total. Shared by the pipeline Execution Timeline and the plugin
 * Build Success Rate visuals (identical markup; canceled is pipeline-only).
 */
export function StackedTimelineBar({ period, succeeded, failed, canceled }: StackedTimelineBarProps) {
  const total = succeeded + failed + (canceled ?? 0);
  const sPct = total > 0 ? (succeeded / total) * 100 : 0;
  const fPct = total > 0 ? (failed / total) * 100 : 0;
  const cPct = total > 0 ? ((canceled ?? 0) / total) * 100 : 0;
  // The segments are colour alone: the counts they stand for are the bar's
  // accessible name (and its hover title), so the split is not lost on anyone
  // who can't tell green from red.
  const parts = [`${succeeded} succeeded`, `${failed} failed`, ...(canceled !== undefined ? [`${canceled} canceled`] : [])];
  const summary = `${fmtDate(period)}: ${parts.join(', ')} of ${total}`;
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-fg-subtle w-16 shrink-0 tabular-nums">{fmtDate(period)}</span>
      <div className="flex-1 h-4 bg-surface-muted rounded overflow-hidden flex" role="img" aria-label={summary} title={summary}>
        {sPct > 0 && <div className="h-full bg-green-500" style={{ width: `${sPct}%` }} title={`${succeeded} succeeded`} />}
        {fPct > 0 && <div className="h-full bg-red-500" style={{ width: `${fPct}%` }} title={`${failed} failed`} />}
        {cPct > 0 && <div className="h-full bg-yellow-400" style={{ width: `${cPct}%` }} title={`${canceled} canceled`} />}
      </div>
      <span className="text-xs text-fg-subtle w-12 text-right tabular-nums">{total}</span>
    </div>
  );
}

/** Map of supported column counts to Tailwind grid classes (avoids dynamic class generation). */
const gridColsClass: Record<number, string> = {
  1: 'sm:grid-cols-1',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
  5: 'sm:grid-cols-5',
  6: 'sm:grid-cols-6',
};

/** Skeleton cards matching the summary stat card layout. */
export function StatCardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className={`grid grid-cols-2 ${gridColsClass[count] ?? 'sm:grid-cols-4'} gap-4`}>
      {Array.from({ length: count }).map((_, i) => (
        <Card key={i} className="py-4 text-center">
          <Skeleton className="h-8 w-16 mx-auto mb-2" />
          <Skeleton className="h-3 w-20 mx-auto" />
        </Card>
      ))}
    </div>
  );
}

/** Skeleton matching a card with a section heading and content. */
export function SectionCardSkeleton({ lines = 4 }: { lines?: number }) {
  return (
    <Card>
      <Skeleton className="h-4 w-32 mb-4" />
      <div className="space-y-3">
        {Array.from({ length: lines }).map((_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-4 flex-1 rounded" />
            <Skeleton className="h-3 w-8" />
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Skeleton for a two-column card grid. */
export function TwoColumnSkeleton() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <SectionCardSkeleton lines={5} />
      <SectionCardSkeleton lines={5} />
    </div>
  );
}

// ─── Date Range Picker ──────────────────────────────────

interface DateRangePickerProps {
  from: string;
  to: string;
  onFromChange: (v: string) => void;
  onToChange: (v: string) => void;
  /** Effective cap on the selectable span in days (default 730 — the report
   *  hard-cap). A span past this warns the user (the backend also floors it). */
  maxRangeDays?: number;
  /** Where to buy a longer window when the cap is the org's retention (a
   *  billing add-on deep link). Omitted when the cap is the fixed ceiling. */
  extendHref?: string;
}

export function DateRangePicker({ from, to, onFromChange, onToChange, maxRangeDays = 730, extendHref }: DateRangePickerProps) {
  // Local today: the `max` on both date inputs.
  const today = localDay(new Date());
  // Warn (don't block) when the chosen span exceeds the effective cap — the
  // backend floors the window at the retention horizon, so a wider pick silently
  // returns less than asked; the truncation banner on the report explains it.
  const spanDays =
    from && to ? Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000) : 0;
  const overCap = spanDays > maxRangeDays;
  return (
    <div className="flex items-center gap-2">
      <input
        type="date"
        value={from}
        max={to || today}
        onChange={(e) => onFromChange(e.target.value)}
        className="filter-select text-xs tabular-nums"
        aria-label="From date"
      />
      <span className="text-xs text-fg-subtle">→</span>
      <input
        type="date"
        value={to}
        min={from || undefined}
        max={today}
        onChange={(e) => onToChange(e.target.value)}
        className="filter-select text-xs tabular-nums"
        aria-label="To date"
      />
      {overCap && (
        <span className="text-xs text-warning" title={`Reports cap at ${maxRangeDays} days`}>
          &gt;{maxRangeDays}d — will be capped
          {extendHref && (
            <>{' · '}<Link href={extendHref} className="underline hover:no-underline">Extend retention</Link></>
          )}
        </span>
      )}
    </div>
  );
}

// ─── Auto-Refresh Toggle ────────────────────────────────

/**
 * Opt-in cadences (default Off). One tick re-reads every report on the active
 * tab plus the ingest-freshness strip — 7-10 requests, each spending one
 * `apiCalls` — so the floor is a minute: a 30s option cost an open tab up to
 * 1,200 calls an hour for reports that move with pipeline runs, not seconds.
 */
const REFRESH_OPTIONS = [
  { label: 'Off', value: 0 },
  { label: '1m', value: 60_000 },
  { label: '5m', value: 300_000 },
  { label: '15m', value: 900_000 },
];

interface AutoRefreshProps {
  onRefresh: () => void;
  loading: boolean;
}

export function AutoRefresh({ onRefresh, loading }: AutoRefreshProps) {
  const [interval, setInterval_] = useState(0);
  // Off (0) disables polling; ticks skip while the tab is hidden. The first
  // refresh comes one interval after picking a cadence, as before.
  usePolling(onRefresh, interval, { immediate: false });

  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-1 border border-default rounded-lg overflow-hidden">
        {REFRESH_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => setInterval_(opt.value)}
            className={`px-2 py-1 text-xs font-medium transition-colors ${
              interval === opt.value
                ? 'bg-brand-solid text-white'
                : 'text-fg-muted hover:bg-surface-muted'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {interval > 0 && (
        <Timer className="w-3.5 h-3.5 text-brand animate-pulse" />
      )}
      {/* Icon-only, so it carries its own name — a screen reader otherwise
          announces an unnamed button. */}
      <Button variant="secondary" onClick={onRefresh} disabled={loading} aria-label="Refresh reports" className="px-3 py-1.5 text-sm">
        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
      </Button>
    </div>
  );
}

// ─── CSV Export ──────────────────────────────────────────

interface ExportButtonProps {
  data: Record<string, unknown>[];
  filename: string;
}

export function ExportCSVButton({ data, filename }: ExportButtonProps) {
  const handleExport = () => {
    const [first] = data;
    if (!first) return;
    // Delegate to the shared serializer — it owns the formula-injection defense,
    // newline/quote escaping (this inline copy missed `\n`), header quoting, and
    // the DOM-attached anchor (Firefox needs it) in ONE place.
    downloadCsv(data, Object.keys(first), filename);
  };

  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={handleExport}
      disabled={data.length === 0}
      title="Export to CSV"
    >
      <Download className="w-3.5 h-3.5 mr-1" />
      CSV
    </Button>
  );
}
