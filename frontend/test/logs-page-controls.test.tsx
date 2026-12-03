// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Two capabilities the log API has always offered and the page never sent:
 *
 *  - `spanMs` on the context drill-down (server default 60s, clamp 600s). The
 *    page passed none, so "show context" was stuck at ±1 minute and could not
 *    be widened to see what a slow request did before it failed.
 *  - `name` on the export, which the server sanitises into Content-Disposition.
 *    Without one every download lands as `pipeline-builder-logs`.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import LogsPage from '../pages/dashboard/logs';
import { at } from './helpers/at';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
let volumeChartThrows = false;
jest.mock('@/components/observability/LogVolumeChart', () => ({
  __esModule: true,
  LogVolumeChart: () => {
    if (volumeChartThrows) throw new Error('chart exploded');
    return null;
  },
}));

const ENTRY = {
  time: 1_700_000_000_000,
  line: 'connection refused',
  labels: { level: 'error', service: 'platform', orgId: 'org-1' },
};

const logSearch = jest.fn<AnyFn>();
const logVolume = jest.fn<AnyFn>();
const logContext = jest.fn<AnyFn>();
const logExport = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const api = {
    logSearch: (...a: unknown[]) => logSearch(...a),
    logVolume: (...a: unknown[]) => logVolume(...a),
    logContext: (...a: unknown[]) => logContext(...a),
    logExport: (...a: unknown[]) => logExport(...a),
    listOrganizations: async () => ({ data: { organizations: [{ id: 'a'.repeat(24), name: 'Acme' }] } }),
  };
  return { __esModule: true, default: api };
});
const triggerBlobDownload = jest.fn<AnyFn>();
jest.mock('@/lib/download', () => ({ __esModule: true, triggerBlobDownload: (...a: unknown[]) => triggerBlobDownload(...a) }));

beforeEach(() => {
  jest.clearAllMocks();
  volumeChartThrows = false;
  mockAuthGuard({ isAuthenticated: true, user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  logSearch.mockResolvedValue({ data: { entries: [ENTRY], window: { from: 0, to: 1, clamped: false } } });
  logVolume.mockResolvedValue({ data: { series: [], step: 60 } });
  logContext.mockResolvedValue({ data: { before: [], after: [] } });
  logExport.mockResolvedValue({ blob: new Blob(['x']), filename: 'incident-4821.log' });
});

/** Expand the one rendered entry and open its context drill-down. */
async function openContext() {
  render(<LogsPage />);
  await screen.findByText('connection refused');
  fireEvent.click(screen.getByRole('button', { name: /show log entry details/i }));
  fireEvent.click(screen.getByRole('button', { name: /show context/i }));
  return screen.findByRole('dialog', { name: /^context$/i });
}

describe('log context window', () => {
  it('asks for the server default on the first open', async () => {
    await openContext();
    await waitFor(() => expect(logContext).toHaveBeenCalledWith(expect.objectContaining({ spanMs: 60_000 })));
  });

  it('widens the same anchor in place, up to the 600s the server allows', async () => {
    const dialog = await openContext();
    await waitFor(() => expect(logContext).toHaveBeenCalledTimes(1));

    fireEvent.change(within(dialog).getByLabelText('Context window'), { target: { value: '600000' } });
    await waitFor(() => expect(logContext).toHaveBeenCalledTimes(2));
    // Same entry, wider window — not a fresh search.
    expect(at(logContext.mock.calls, 1)[0]).toMatchObject({ at: ENTRY.time, spanMs: 600_000 });
  });

  it('a slower read for an earlier span does not replace the one now selected', async () => {
    const dialog = await openContext();
    await waitFor(() => expect(logContext).toHaveBeenCalledTimes(1));
    const line = (t: number, text: string) => ({ ...ENTRY, time: ENTRY.time + t, line: text });
    let finishWide!: (v: unknown) => void;
    logContext
      .mockImplementationOnce(() => new Promise((r) => { finishWide = r; }))
      .mockResolvedValueOnce({ data: { before: [], after: [line(1, 'narrow-window-line')] } });

    fireEvent.change(within(dialog).getByLabelText('Context window'), { target: { value: '600000' } });
    fireEvent.change(within(dialog).getByLabelText('Context window'), { target: { value: '30000' } });
    expect(await within(dialog).findByText('narrow-window-line')).toBeInTheDocument();

    await act(async () => { finishWide({ data: { before: [], after: [line(2, 'wide-window-line')] } }); });
    expect(within(dialog).queryByText('wide-window-line')).not.toBeInTheDocument();
    expect(within(dialog).getByText('narrow-window-line')).toBeInTheDocument();
  });

  it('a read still in flight when the modal closes does not reopen it', async () => {
    const dialog = await openContext();
    await waitFor(() => expect(logContext).toHaveBeenCalledTimes(1));
    let finish!: (v: unknown) => void;
    logContext.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    fireEvent.change(within(dialog).getByLabelText('Context window'), { target: { value: '600000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^context$/i })).not.toBeInTheDocument());

    await act(async () => { finish({ data: { before: [], after: [] } }); });
    expect(screen.queryByRole('dialog', { name: /^context$/i })).not.toBeInTheDocument();
  });

  it('shows a neighbouring JSON line as its message, with every field one click away', async () => {
    const dialog = await openContext();
    await waitFor(() => expect(logContext).toHaveBeenCalledTimes(1));
    const neighbour = {
      ...ENTRY,
      time: ENTRY.time + 1,
      line: JSON.stringify({ message: 'retry scheduled', error: 'upstream 503', requestId: 'req-9', attempt: 2 }),
    };
    logContext.mockResolvedValueOnce({ data: { before: [], after: [neighbour] } });
    fireEvent.change(within(dialog).getByLabelText('Context window'), { target: { value: '600000' } });

    expect(await within(dialog).findByText('retry scheduled')).toBeInTheDocument();
    expect(within(dialog).queryByText(/"message"/)).not.toBeInTheDocument();
    const rows = within(dialog).getAllByRole('button', { name: /show log entry details/i });
    fireEvent.click(rows[rows.length - 1]!);
    const fields = within(dialog).getByRole('group', { name: 'Log fields' });
    expect(within(fields).getByText('upstream 503')).toBeInTheDocument();
    expect(within(fields).getByText('req-9')).toBeInTheDocument();
  });

  it('offers nothing beyond the server clamp', async () => {
    const dialog = await openContext();
    const values = within(dialog).getAllByRole('option').map((o) => Number((o as HTMLOptionElement).value));
    expect(Math.max(...values)).toBe(600_000);
  });
});

describe('log export name', () => {
  it('omits `name` until one is typed, then sends it trimmed', async () => {
    render(<LogsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /\.log$/i }));
    await waitFor(() => expect(logExport).toHaveBeenCalled());
    expect(at(logExport.mock.calls, 0)[0]).not.toHaveProperty('name');

    fireEvent.change(screen.getByLabelText('Download file name'), { target: { value: '  incident-4821  ' } });
    fireEvent.click(screen.getByRole('button', { name: /\.jsonl$/i }));
    await waitFor(() => expect(logExport).toHaveBeenCalledTimes(2));
    expect(at(logExport.mock.calls, 1)[0]).toMatchObject({ name: 'incident-4821', format: 'jsonl' });
  });

  it('is not offered without `logs:export`', async () => {
    mockAuthGuard({ isAuthenticated: true, user: { id: 'u1', organizationId: 'org-1' }, can: (p: string) => p !== 'logs:export' });
    render(<LogsPage />);
    await screen.findByText('connection refused');
    expect(screen.queryByLabelText('Download file name')).not.toBeInTheDocument();
  });
});

describe('context drill-down shows the anchor once', () => {
  it('drops the copy of the anchor the inclusive `after` window returns', async () => {
    const next = { ...ENTRY, time: ENTRY.time + 5, line: 'retrying' };
    logContext.mockResolvedValue({ data: { before: [], after: [ENTRY, next] } });
    const dialog = await openContext();
    await within(dialog).findByText('retrying');
    expect(within(dialog).getAllByText('connection refused')).toHaveLength(1);
    // And no spinner claiming it is still loading.
    expect(dialog.querySelector('.animate-spin')).toBeNull();
  });
});

describe('a failed search is not "no matches"', () => {
  it('shows the retry, not the empty state', async () => {
    logSearch.mockRejectedValue(new Error('Loki timed out'));
    render(<LogsPage />);
    expect(await screen.findByText(/loki timed out/i)).toBeInTheDocument();
    expect(screen.queryByText('No matching log entries')).not.toBeInTheDocument();
  });
});

describe('sysadmin tenant selection', () => {
  it('sends the selected orgs as `orgs`, and nothing until one is chosen', async () => {
    mockAuthGuard({ isAuthenticated: true, user: { id: 'u1', organizationId: 'org-1', isSuperAdmin: true }, can: () => true });
    render(<LogsPage />);
    await waitFor(() => expect(logSearch).toHaveBeenCalled());
    expect(at(logSearch.mock.calls, 0)[0]).not.toHaveProperty('orgs');

    const picker = screen.getByLabelText('Organizations to read');
    fireEvent.focus(picker);
    fireEvent.click(await screen.findByRole('option', { name: /all organizations/i }));
    await waitFor(() => expect(logSearch.mock.calls.at(-1)![0]).toMatchObject({ orgs: ['all'] }));
  });

  it('is not offered to an org member', async () => {
    render(<LogsPage />);
    await screen.findByText('connection refused');
    expect(screen.queryByLabelText('Organizations to read')).not.toBeInTheDocument();
  });
});

describe('tenant cap note', () => {
  it('says only the first 99 organizations were read when the search was truncated', async () => {
    logSearch.mockResolvedValue({ data: { entries: [ENTRY], window: { from: 0, to: 1, clamped: false }, tenantsTruncated: true } });
    render(<LogsPage />);
    expect(await screen.findByText(/Showing the first 99 organizations only/)).toBeInTheDocument();
  });

  it('says so when only the volume read was truncated', async () => {
    logVolume.mockResolvedValue({ data: { series: [], step: 60, tenantsTruncated: true } });
    render(<LogsPage />);
    expect(await screen.findByText(/Showing the first 99 organizations only/)).toBeInTheDocument();
  });

  it('shows no note when neither read was truncated', async () => {
    render(<LogsPage />);
    await screen.findByText('connection refused');
    expect(screen.queryByText(/first 99 organizations/)).toBeNull();
  });
});

describe('a crashing volume chart is contained', () => {
  it('shows a chart-sized Retry card and keeps the log list working', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    volumeChartThrows = true;
    render(<LogsPage />);
    expect(await screen.findByText('connection refused')).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Log volume could not be displayed');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
