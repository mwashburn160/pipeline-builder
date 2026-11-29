// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Dashboard page audit filters: a `?requestId=` deep link (as preserved by the
 * /observability/audit-activity redirect) reaches the audit-trail query (inside
 * the dashboard's batched refresh), and the filter form writes event / actor /
 * requestId into the URL.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DashboardPage from '../pages/dashboard/observability/[id]';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const replace = jest.fn<AnyFn>();
let mockQuery: Record<string, string> = {};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: mockQuery, pathname: '/dashboard/observability/[id]', replace, push: jest.fn<AnyFn>() })));

// The grid driver is lazy + layout-heavy; render panels in order instead.
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => function Grid({ panels, renderPanel }: { panels: unknown[]; renderPanel: (p: unknown, i: number) => React.ReactNode }) {
    return <div>{panels.map((p, i) => <div key={i}>{renderPanel(p, i)}</div>)}</div>;
  },
}));

let tablePanelThrows = false;
jest.mock('@/components/observability/TablePanel', () => {
  const actual = jest.requireActual('@/components/observability/TablePanel') as { TablePanel: (p: object) => React.ReactElement };
  return {
    __esModule: true,
    TablePanel: (props: object) => {
      if (tablePanelThrows) throw new Error('panel exploded');
      return actual.TablePanel(props);
    },
  };
});

const observabilityQueryBatch = jest.fn<AnyFn>();
const cloneDashboard = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    cloneDashboard: (...a: unknown[]) => cloneDashboard(...a),
    getDashboard: jest.fn<AnyFn>().mockResolvedValue({
      data: {
        dashboard: {
          id: 'd1', orgId: 'system', createdBy: 'system', createdAt: '', updatedBy: '', updatedAt: '',
          name: 'Audit activity', description: null, layoutJson: {}, visibility: 'public',
          panels: [{
            id: 'p1', dashboardId: 'd1', queryKey: 'audit_recent_events', vizKind: 'table',
            title: 'Recent events', span: 12, groupBy: null, format: null, position: 0,
          }],
        },
      },
    }),
    observabilityQueryBatch: (...a: unknown[]) => observabilityQueryBatch(...a),
  },
}));

beforeEach(() => {
  replace.mockReset();
  observabilityQueryBatch.mockReset().mockImplementation(async (_range: unknown, queries: Array<{ id: string }>) => ({
    data: { results: Object.fromEntries(queries.map((q) => [q.id, { ok: true, data: { entries: [], range: '1h' } }])) },
  }));
  mockQuery = { id: 'd1' };
  tablePanelThrows = false;
});

describe('Dashboard page — audit filters', () => {
  it('forwards a requestId deep link to the recent-events query and shows it in the banner', async () => {
    mockQuery = { id: 'd1', requestId: 'req-42' };
    render(<DashboardPage />);
    await waitFor(() => expect(observabilityQueryBatch).toHaveBeenCalled());
    expect(observabilityQueryBatch).toHaveBeenCalledWith(
      '1h',
      [expect.objectContaining({ key: 'audit_recent_events', audit: true, requestId: 'req-42' })],
      expect.anything(),
    );
    expect(screen.getByText('requestId=req-42')).toBeInTheDocument();
  });

  it('writes the filter form into the URL (shallow), dropping blanks', async () => {
    render(<DashboardPage />);
    fireEvent.change(await screen.findByLabelText('Request ID'), { target: { value: ' req-7 ' } });
    fireEvent.change(screen.getByLabelText('Event'), { target: { value: 'pipeline.delete' } });
    fireEvent.click(screen.getByRole('button', { name: /apply filters/i }));
    expect(replace).toHaveBeenCalledWith(
      { pathname: '/dashboard/observability/[id]', query: { id: 'd1', range: '1h', event: 'pipeline.delete', requestId: 'req-7' } },
      undefined,
      { shallow: true },
    );
  });
});

describe('Dashboard page — Clone', () => {
  it('a double click while the clone is in flight makes ONE copy', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
    let resolve!: (v: unknown) => void;
    cloneDashboard.mockReset().mockImplementation(() => new Promise((r) => { resolve = r; }));
    render(<DashboardPage />);
    const clone = await screen.findByRole('button', { name: /Clone/ });
    fireEvent.click(clone);
    fireEvent.click(clone);
    await waitFor(() => expect(clone).toBeDisabled());
    fireEvent.click(clone);
    expect(cloneDashboard).toHaveBeenCalledTimes(1);
    resolve({ data: { dashboard: { id: 'd2', name: 'Copy' } } });
    await waitFor(() => expect(clone).toBeEnabled());
  });
});

describe('Dashboard page — a crashing panel is contained', () => {
  it('replaces just that panel with a Retry card naming it; the page keeps working', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    tablePanelThrows = true;
    render(<DashboardPage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Recent events could not be displayed');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByLabelText('Request ID')).toBeInTheDocument();
  });
});
