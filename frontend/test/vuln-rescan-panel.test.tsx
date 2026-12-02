// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ecosystem console's vulnerability rescan card: the schedule and its zone,
 * the next run in the viewer's time zone, the pass in progress, the last runs,
 * and Run now behind a step-up (with the 15-minute limit shown).
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { pageToast } from './helpers/pageMocks';
import { ApiError } from '../src/lib/api/errors';
import { key } from './helpers/at';
import { VulnRescanPanel } from '../src/components/ecosystem/VulnRescanPanel';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ title, details, onConfirmed, onClose }: { title?: string; details?: ReactNode; onConfirmed: (t: string) => Promise<void>; onClose: () => void }) => (
    <div data-testid="step-up">
      <p>{title}</p>
      {details}
      <button onClick={() => { void onConfirmed('step-tok').then(onClose, () => {}); }}>Verify step-up</button>
    </div>
  ),
}));

const api = {
  getVulnRescanStatus: jest.fn<AnyFn>(),
  requestVulnRescan: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => key(api as Record<string, AnyFn>, k)(...a) }),
}));

const RUN = {
  id: 'r-1', trigger: 'schedule', requestedBy: null, slotAt: '2026-12-01T01:00:00.000Z', startedAt: '2026-12-01T01:00:20.000Z',
  finishedAt: '2026-12-01T01:42:00.000Z', outcome: 'completed', total: 120, rescanned: 118, failed: 2, listed: 30,
  newCriticalOrHigh: 3, flagged: 1, error: null, retryAt: null,
};
const STATUS = {
  enabled: true, schedule: '0 1 * * *', timeZone: 'UTC',
  nextRunAt: '2026-12-02T01:00:00.000Z', expectedBy: '2026-12-01T01:00:00.000Z',
  running: null, pending: null, nextRequestAllowedAt: null,
  runs: [RUN, { ...RUN, id: 'r-0', trigger: 'manual', requestedBy: 'u-9', outcome: 'stale_db', finishedAt: '2026-11-30T09:00:00.000Z', total: null, error: 'vulnerability DB is 40h old', retryAt: '2026-11-30T09:05:00.000Z' }],
};
const ok = <T,>(data: T) => ({ success: true, statusCode: 200, data });
const canAll = () => true;

beforeEach(() => {
  jest.clearAllMocks();
  api.getVulnRescanStatus.mockResolvedValue(ok(STATUS));
  api.requestVulnRescan.mockResolvedValue(ok({ queued: true, runningNow: false }));
});

describe('VulnRescanPanel', () => {
  it('shows the schedule with its zone, the next run, and the last runs with their outcome and counts', async () => {
    render(<VulnRescanPanel can={canAll} />);
    expect(await screen.findByText('0 1 * * *')).toBeInTheDocument();
    expect(screen.getByText(/UTC/)).toBeInTheDocument();
    expect(screen.getByTestId('rescan-next-run')).toHaveAttribute('dateTime', '2026-12-02T01:00:00.000Z');
    const rows = within(screen.getByRole('table', { name: 'Recent rescan passes' })).getAllByRole('row');
    expect(rows).toHaveLength(3); // header + 2 runs
    expect(rows[1]).toHaveTextContent('Completed');
    expect(rows[1]).toHaveTextContent('118 / 120');
    expect(rows[2]).toHaveTextContent('Run now');
    expect(rows[2]).toHaveTextContent('DB too old');
    expect(rows[2]).toHaveTextContent('vulnerability DB is 40h old');
  });

  it('shows the pass in progress and a queued Run now', async () => {
    api.getVulnRescanStatus.mockResolvedValue(ok({
      ...STATUS,
      running: { trigger: 'catch_up', startedAt: '2026-12-02T09:00:00.000Z', slotAt: '2026-12-02T01:00:00.000Z' },
      pending: { requestedBy: 'u-1', requestedAt: '2026-12-02T09:05:00.000Z' },
      nextRequestAllowedAt: '2026-12-02T09:20:00.000Z',
    }));
    render(<VulnRescanPanel can={canAll} />);
    expect(await screen.findByTestId('rescan-running')).toHaveTextContent(/catch-up/i);
    expect(screen.getByTestId('rescan-pending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled();
  });

  it('Run now asks for a step-up, sends its token, and refreshes', async () => {
    render(<VulnRescanPanel can={canAll} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run now' }));
    fireEvent.click(within(screen.getByTestId('step-up')).getByRole('button', { name: 'Verify step-up' }));
    await waitFor(() => expect(api.requestVulnRescan).toHaveBeenCalledWith('step-tok'));
    await waitFor(() => expect(pageToast.success).toHaveBeenCalled());
    await waitFor(() => expect(api.getVulnRescanStatus).toHaveBeenCalledTimes(2));
  });

  it('says when the next Run now is allowed when the server refuses one (429)', async () => {
    api.requestVulnRescan.mockRejectedValue(new ApiError('too soon', 429, 'RATE_LIMIT_EXCEEDED', { nextAllowedAt: '2026-12-01T09:15:00.000Z' }));
    render(<VulnRescanPanel can={canAll} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run now' }));
    fireEvent.click(within(screen.getByTestId('step-up')).getByRole('button', { name: 'Verify step-up' }));
    expect(await screen.findByText(/too soon/)).toBeInTheDocument();
  });

  it('disables Run now without plugins:moderate, and when the rescan is switched off', async () => {
    const { unmount } = render(<VulnRescanPanel can={() => false} />);
    expect(await screen.findByRole('button', { name: 'Run now' })).toBeDisabled();
    unmount();
    api.getVulnRescanStatus.mockResolvedValue(ok({ ...STATUS, enabled: false }));
    render(<VulnRescanPanel can={canAll} />);
    expect(await screen.findByText(/switched off/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled();
  });
});
