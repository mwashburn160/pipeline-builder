// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The period line on a stakeholder report review. `periodStart` / `periodEnd`
 * are UTC instants of the period's civil bounds in the REPORT's timezone, and
 * `periodEnd` is EXCLUSIVE (the next period's start). Rendering both with a bare
 * `toLocaleDateString()` put a Tokyo report's September 1st on August 31st for a
 * viewer in Chicago, and a week ending Sunday read as ending Monday.
 */

import { describe, it, expect, jest, beforeAll, afterAll } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOwnQuotas: async () => ({ success: true, data: { quota: { quotas: {} } } }),
    getOrgAIConfig: async () => ({ data: { providers: {}, aiEnabled: true } }),
    listReportShareLinks: async () => ({ success: true, data: { links: [] } }),
  },
}));

import { ReportReview } from '@/components/reports/stakeholder/ReportReview';

const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Chicago'; });
afterAll(() => { process.env.TZ = originalTz; });

const run = (over: Record<string, unknown>) => ({
  id: 'r1', status: 'ready_for_review', version: 1, leadNotes: '',
  ...over,
}) as never;

describe('ReportReview period range', () => {
  it('renders the civil dates in the report timezone, with the exclusive end as the last day', () => {
    render(<ReportReview
      run={run({
        periodLabel: '2026-09',
        // Sep 1 – Oct 1 (exclusive) at Tokyo midnight.
        periodStart: '2026-08-31T15:00:00.000Z', periodEnd: '2026-09-30T15:00:00.000Z',
        snapshot: { timezone: 'Asia/Tokyo', sections: [], notes: [] },
      })}
      canAuthor={false} canShare={false} externalSharing={false} onChanged={jest.fn<AnyFn>()}
    />);
    expect(screen.getByText(/9\/1\/2026 – 9\/30\/2026/)).toBeInTheDocument();
  });

  it('without a snapshot timezone, still shows the last INCLUDED day', () => {
    render(<ReportReview
      run={run({
        periodLabel: '2026-W38',
        // Mon Sep 14 – Mon Sep 21 (exclusive), Chicago midnight.
        periodStart: '2026-09-14T05:00:00.000Z', periodEnd: '2026-09-21T05:00:00.000Z',
        snapshot: null,
      })}
      canAuthor={false} canShare={false} externalSharing={false} onChanged={jest.fn<AnyFn>()}
    />);
    expect(screen.getByText(/9\/14\/2026 – 9\/20\/2026/)).toBeInTheDocument();
  });
});
