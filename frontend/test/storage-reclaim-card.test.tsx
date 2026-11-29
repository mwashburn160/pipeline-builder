// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * StorageReclaimCard: retiring a version deletes its registry image, which
 * cannot be undone — so it asks first; and the re-read after a retire keeps the
 * card on screen (it used to vanish while the list re-loaded, taking the focus
 * and any refusal message with it).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const getStorageReclaim = jest.fn<AnyFn>();
const pruneStorageVersion = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getStorageReclaim: (...a: unknown[]) => getStorageReclaim(...a),
    pruneStorageVersion: (...a: unknown[]) => pruneStorageVersion(...a),
  },
}));

import { StorageReclaimCard } from '@/components/quotas/StorageReclaimCard';

const plan = {
  orgId: 'org-1', bytes: 2 * 1024 ** 3, reclaimableBytes: 50 * 1024 * 1024,
  usedLabel: '2.0 GB', reclaimableLabel: '50 MB', incomplete: false, computedAt: 0,
  candidates: [{
    repo: 'org-org-1/one', tag: '1.0.0', pluginName: 'one', version: '1.0.0',
    totalBytes: 50 * 1024 * 1024, marginalBytes: 50 * 1024 * 1024, marginalLabel: '50 MB',
    eligible: true, reason: null, blockedBy: [],
  }],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ can: () => true });
  getStorageReclaim.mockResolvedValue({ success: true, data: plan });
  pruneStorageVersion.mockResolvedValue({ success: true });
});

describe('StorageReclaimCard', () => {
  it('asks before retiring, and Cancel retires nothing', async () => {
    render(<StorageReclaimCard />);
    fireEvent.click(await screen.findByRole('button', { name: /^Retire one 1\.0\.0$/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('50 MB');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(pruneStorageVersion).not.toHaveBeenCalled();
  });

  it('retires on confirm, and keeps the card on screen while the list re-reads', async () => {
    render(<StorageReclaimCard />);
    fireEvent.click(await screen.findByRole('button', { name: /^Retire one 1\.0\.0$/ }));
    let finishReread: (v: unknown) => void = () => {};
    getStorageReclaim.mockImplementationOnce(() => new Promise((r) => { finishReread = r; }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Retire version' }));
    await waitFor(() => expect(pruneStorageVersion).toHaveBeenCalledWith('org-org-1/one', '1.0.0'));
    await waitFor(() => expect(getStorageReclaim).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Storage you can free')).toBeInTheDocument();
    finishReread({ success: true, data: { ...plan, candidates: [] } });
    await waitFor(() => expect(screen.queryByText('Storage you can free')).not.toBeInTheDocument());
  });
});
