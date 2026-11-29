// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Format a Date or ISO string as a short relative-time label
 * ("just now", "2m ago", "3h ago", "5d ago"). Falls back to a localized
 * absolute date string for anything older than 30 days.
 *
 * Uses Intl.RelativeTimeFormat (Node 12+, all modern browsers) — no deps.
 */
const RTF = typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function'
  ? new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' })
  : null;

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function formatRelativeTime(value: string | Date | number, now: number = Date.now()): string {
  const ts = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(ts)) return '';

  const diffMs = ts - now;
  const absMs = Math.abs(diffMs);

  if (absMs < 30 * SECOND_MS) return 'just now';
  if (!RTF) return new Date(ts).toLocaleString();

  // Pick the unit from the ROUNDED count, so 59m40s reads "1 hr. ago" rather
  // than "60 min. ago" (and 23h40m "1 day ago", not "24 hr. ago"). Rounded on
  // the magnitude: `Math.round` sends -0.5 up to -0, so 30 s ago read as
  // "this minute" while 30 s ahead read as "in 1 min.".
  const sign = diffMs < 0 ? -1 : 1;
  const count = (unitMs: number) => sign * Math.round(absMs / unitMs);
  const minutes = count(MINUTE_MS);
  if (Math.abs(minutes) < 60) return RTF.format(minutes, 'minute');
  const hours = count(HOUR_MS);
  if (Math.abs(hours) < 24) return RTF.format(hours, 'hour');
  const days = count(DAY_MS);
  if (Math.abs(days) < 30) return RTF.format(days, 'day');

  return new Date(ts).toLocaleDateString();
}
