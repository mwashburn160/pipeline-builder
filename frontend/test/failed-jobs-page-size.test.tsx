// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * FailedJobsTable's page-size picker stays reachable after picking a size
 * larger than the total — otherwise the operator is stuck on that size.
 */

import { describe, it, expect } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { FailedJobsTable } from '@/components/build-queue/FailedJobsTable';

const jobs = Array.from({ length: 30 }, (_, i) => ({ id: `job-${i}`, pluginName: `plugin-${i}`, failedAt: '2026-01-01T00:00:00Z' }));
const noop = () => undefined;

describe('FailedJobsTable paging controls', () => {
  it('keeps the page-size picker when the chosen size already shows every job', () => {
    render(<FailedJobsTable jobs={jobs as never} pagination={{ total: 30, limit: 50, offset: 0, hasMore: false } as never} onPageChange={noop} onPageSizeChange={noop} title="Failed jobs" />);
    expect(screen.getByLabelText('Page size')).toHaveValue('50');
  });

  it('shows no paging controls when even the smallest size fits every job', () => {
    render(<FailedJobsTable jobs={jobs.slice(0, 8) as never} pagination={{ total: 8, limit: 25, offset: 0, hasMore: false } as never} onPageChange={noop} onPageSizeChange={noop} title="Failed jobs" />);
    expect(screen.queryByLabelText('Page size')).not.toBeInTheDocument();
  });
});
