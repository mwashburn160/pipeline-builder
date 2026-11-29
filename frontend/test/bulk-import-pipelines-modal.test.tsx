// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * BulkImportPipelinesModal: the paste box is labelled, and an import's
 * per-item outcome is shown (a partial success is not masked).
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const bulkCreatePipelines = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { bulkCreatePipelines: (...a: unknown[]) => bulkCreatePipelines(...a) } }));

import BulkImportPipelinesModal from '@/components/pipeline/BulkImportPipelinesModal';

describe('BulkImportPipelinesModal', () => {
  it('imports the pasted specs from a labelled box and shows each outcome', async () => {
    bulkCreatePipelines.mockResolvedValue({ success: true, data: { created: 1, updated: 0, failed: 1, errors: [{ index: 1, error: 'bad project' }], items: [] } });
    const onImported = jest.fn<AnyFn>();
    render(<BulkImportPipelinesModal onClose={() => undefined} onImported={onImported} />);
    fireEvent.change(screen.getByLabelText('Pipeline specs (JSON)'), { target: { value: '[{"project":"a","props":{}},{"project":"!","props":{}}]' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('1 failed')).toBeInTheDocument();
    expect(screen.getByText(/bad project/)).toBeInTheDocument();
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
  });
});
