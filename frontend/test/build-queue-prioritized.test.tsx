// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Remediation builds wait in BullMQ's `prioritized` state, which it counts
 * apart from `waiting`. The build-queue page shows that count, top level and
 * per tier, and counts it as queued work: a tier holding only prioritized jobs
 * is not "idle", and a prioritized backlog reads as backlogged.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import BuildQueuePage from '../pages/dashboard/build-queue';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/usePolling', () => ({ __esModule: true, usePolling: () => {} }));

const getQueueStatus = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getQueueStatus: (...a: unknown[]) => getQueueStatus(...a),
    getQueueFailed: () => Promise.resolve({ data: { jobs: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } }),
    getQueueDlq: () => Promise.resolve({ data: { jobs: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } }),
  },
}));

const counts = { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 };

beforeEach(() => {
  mockAuthGuard({ isSuperAdmin: true, isAdmin: true, user: { id: 'op', organizationId: 'system' } });
});

it('shows the prioritized count, per tier too, and treats it as queued work', async () => {
  getQueueStatus.mockResolvedValue({
    data: { ...counts, prioritized: 7, tiers: { pro: { ...counts, prioritized: 7 }, team: { ...counts } } },
  });
  render(<BuildQueuePage />);

  expect(await screen.findByText('Backlogged')).toBeInTheDocument();
  expect(screen.queryByText(/tiers idle/)).not.toBeInTheDocument();
  const pro = (await screen.findByText('pro')).closest('tr')!;
  expect(within(pro).getByText('7')).toBeInTheDocument();
  expect(screen.getAllByText('Prioritized').length).toBeGreaterThanOrEqual(2); // the stat tile and the tier column
});

it('reads an absent prioritized count as none', async () => {
  getQueueStatus.mockResolvedValue({ data: { ...counts, tiers: { pro: { ...counts } } } });
  render(<BuildQueuePage />);
  expect(await screen.findByText('Idle')).toBeInTheDocument();
  expect(screen.getByText(/tiers idle/)).toBeInTheDocument();
});
