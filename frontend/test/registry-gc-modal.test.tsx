// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Registry GC deletes manifests: a double click must start ONE sweep. */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { pageToast } from './helpers/pageMocks';
import { RegistryGcModal } from '../src/components/registry/RegistryGcModal';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const runRegistryGc = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { runRegistryGc: (...a: unknown[]) => runRegistryGc(...a) },
}));

const RESULT = { reposScanned: 1, candidates: 2, deleted: 0, companionsDeleted: 0, failedRepos: 0 };

beforeEach(() => { jest.clearAllMocks(); });

describe('RegistryGcModal', () => {
  it('a double click on the dry run starts one sweep', async () => {
    let resolve!: (v: unknown) => void;
    runRegistryGc.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<RegistryGcModal open onClose={jest.fn()} onRealRunComplete={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Namespace prefix'), { target: { value: 'org-acme/' } });
    const run = screen.getByRole('button', { name: 'Run dry-run' });
    act(() => { fireEvent.click(run); fireEvent.click(run); });
    resolve({ success: true, data: RESULT });
    await waitFor(() => expect(pageToast.success).toHaveBeenCalledWith(expect.stringMatching(/Dry-run: 2 candidates/)));
    expect(runRegistryGc).toHaveBeenCalledTimes(1);
  });

  it('a real run closes and refreshes only once it lands', async () => {
    runRegistryGc.mockResolvedValue({ success: true, data: { ...RESULT, deleted: 2 } });
    const onClose = jest.fn();
    const onRealRunComplete = jest.fn();
    render(<RegistryGcModal open onClose={onClose} onRealRunComplete={onRealRunComplete} />);
    fireEvent.change(screen.getByLabelText('Namespace prefix'), { target: { value: 'org-acme/' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Run GC' }));
    expect(runRegistryGc).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
    await waitFor(() => expect(onRealRunComplete).toHaveBeenCalledTimes(1));
    expect(runRegistryGc).toHaveBeenCalledWith({ prefix: 'org-acme/', dryRun: false });
    expect(onClose).toHaveBeenCalled();
  });
});
