// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `fmtDate` on the reports' bucket labels. A bucket `period` is a NAIVE
 * wall-clock in the report timezone (`DATE_TRUNC(...)::text`, e.g.
 * `2026-03-05 00:00:00`), and some fields are bare days (`2026-03-05`). A bare
 * day parses as UTC midnight, so west of UTC it rendered as the day BEFORE; the
 * space-separated form is not an ECMAScript date format at all, so its parse is
 * engine-defined. Both are calendar dates and must render as that date.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { fmtDate } from '@/components/reports/ReportHelpers';

const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Chicago'; });
afterAll(() => { process.env.TZ = originalTz; });

const year = new Date().getFullYear();

describe('fmtDate', () => {
  it('a bare YYYY-MM-DD renders as that calendar day, not the UTC-shifted one', () => {
    expect(fmtDate(`${year}-03-05`)).toBe('Mar 5');
  });

  it('a naive bucket label (space or T, no zone) renders as its wall-clock day', () => {
    expect(fmtDate(`${year}-03-05 00:00:00`)).toBe('Mar 5');
    expect(fmtDate(`${year}-03-05T00:00:00`)).toBe('Mar 5');
  });

  it('an instant with a zone is still shown in the viewer zone', () => {
    // 03:00Z on the 5th is the evening of the 4th in Chicago.
    expect(fmtDate(`${year}-03-05T03:00:00Z`)).toBe('Mar 4');
  });

  it('adds the year for another calendar year, and — for null or garbage', () => {
    expect(fmtDate('2001-03-05')).toBe('Mar 5, 2001');
    expect(fmtDate(null)).toBe('—');
    expect(fmtDate('not a date')).toBe('—');
  });
});
