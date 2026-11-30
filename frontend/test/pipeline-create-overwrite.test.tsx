// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Create → 409 PIPELINE_ALREADY_EXISTS (the project already has a pipeline):
 * the server's reason is shown on the create form, and nothing is overwritten —
 * the create review's Check says "already exists — Open it / Use a different
 * project name" instead.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { ApiError } from '@/lib/api/errors';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: false, isLoaded: true, label: 'x', description: '', unlocks: '', upsellHref: '/', reason: 'not on plan' }),
}));
jest.mock('@/components/pipeline/DeployedPipelinesPanel', () => ({ __esModule: true, DeployedPipelinesPanel: () => null }));

// Every dynamic() modal is the create stub: it submits a fixed body and shows
// the form's error line, which is all this flow needs from it.
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => function CreateStub({ onSubmit, onClose, createError, createdPipelineId }: { onSubmit?: (...a: unknown[]) => void; onClose?: () => void; createError?: string | null; createdPipelineId?: string | null }) {
    if (!onSubmit) return null;
    return (
      <div>
        {createdPipelineId && <p>created: {createdPipelineId}</p>}
        <button type="button" onClick={() => onSubmit({ project: 'web', organization: 'acme', pipelineName: 'web-pipeline' }, 'org')}>stub-submit</button>
        {onClose && <button type="button" onClick={onClose}>stub-close</button>}
        {createError && <p>form-error: {createError}</p>}
      </div>
    );
  },
}));

const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/pipelines', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const createPipeline = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listPipelines: () => Promise.resolve({ success: true, data: { pipelines: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } }),
    createPipeline: (...a: unknown[]) => createPipeline(...a),
  },
}));

import PipelinesPage from '../pages/dashboard/pipelines';
import { at } from './helpers/at';

beforeEach(() => {
  createPipeline.mockReset();
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
});

describe('pipelines — a create into a taken slot', () => {
  it('shows the server\'s person-facing reason on the form and never overwrites (the review offers Open it / another name)', async () => {
    createPipeline.mockRejectedValueOnce(new ApiError(
      'A pipeline for project "web" already exists in this organization (acme-web-pipeline). Open that pipeline to change it, or create this one under a different project name.',
      409, 'PIPELINE_ALREADY_EXISTS', { pipelineId: 'p-9', pipelineName: 'acme-web-pipeline' },
    ));
    render(<PipelinesPage />);
    fireEvent.click(at(await screen.findAllByRole('button', { name: /create pipeline/i }), 0));
    fireEvent.click(await screen.findByRole('button', { name: 'stub-submit' }));

    expect(await screen.findByText(/form-error: A pipeline for project "web" already exists/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Overwrite it' })).not.toBeInTheDocument();
    expect(createPipeline).toHaveBeenCalledTimes(1);
    expect(createPipeline.mock.calls[0]).toHaveLength(1);
  });
});

describe('pipelines — post-create next step', () => {
  it('a new pipeline keeps the dialog open on its deploy next step (no auto-close)', async () => {
    jest.useFakeTimers();
    try {
      createPipeline.mockResolvedValue({ success: true, data: { pipeline: { id: 'p-new' } } });
      render(<PipelinesPage />);
      fireEvent.click(at(await screen.findAllByRole('button', { name: /create pipeline/i }), 0));
      fireEvent.click(await screen.findByRole('button', { name: 'stub-submit' }));
      expect(await screen.findByText('created: p-new')).toBeInTheDocument();
      act(() => { jest.advanceTimersByTime(5000); });
      expect(screen.getByText('created: p-new')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('pipelines — post-create auto-close', () => {
  it('a create modal reopened after closing by hand is not shut by the earlier auto-close', async () => {
    jest.useFakeTimers();
    try {
      createPipeline.mockResolvedValue({ success: true, data: {} });
      render(<PipelinesPage />);
      fireEvent.click(at(await screen.findAllByRole('button', { name: /create pipeline/i }), 0));
      fireEvent.click(await screen.findByRole('button', { name: 'stub-submit' }));
      await waitFor(() => expect(createPipeline).toHaveBeenCalledTimes(1));
      await act(async () => {});

      // Closed by hand inside the 2s window, then opened again for the next one.
      fireEvent.click(screen.getByRole('button', { name: 'stub-close' }));
      expect(screen.queryByRole('button', { name: 'stub-submit' })).not.toBeInTheDocument();
      fireEvent.click(at(screen.getAllByRole('button', { name: /create pipeline/i }), 0));
      expect(screen.getByRole('button', { name: 'stub-submit' })).toBeInTheDocument();

      act(() => { jest.advanceTimersByTime(5000); });
      expect(screen.getByRole('button', { name: 'stub-submit' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('pipelines — reopening the create modal', () => {
  it('every entry point opens a clean form: a failed create\'s error does not reappear', async () => {
    createPipeline.mockRejectedValueOnce(new Error('Quota exceeded'));
    render(<PipelinesPage />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /create pipeline/i }).length).toBeGreaterThan(1));
    fireEvent.click(at(screen.getAllByRole('button', { name: /create pipeline/i }), 0));
    fireEvent.click(await screen.findByRole('button', { name: 'stub-submit' }));
    expect(await screen.findByText('form-error: Quota exceeded')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'stub-close' }));

    // The empty state's own "Create pipeline", not the header's.
    fireEvent.click(at(screen.getAllByRole('button', { name: /create pipeline/i }), -1));
    expect(await screen.findByRole('button', { name: 'stub-submit' })).toBeInTheDocument();
    expect(screen.queryByText(/form-error/)).not.toBeInTheDocument();
  });
});
