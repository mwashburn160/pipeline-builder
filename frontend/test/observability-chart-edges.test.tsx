// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Edge cases of the observability chart panels: a single-sample series (a
 * one-point <polyline> draws nothing), series that carry no samples at all (an
 * empty chart instead of "No data"), and non-numeric sample values (a "NaN"
 * stat).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';

const useObservabilityQuery = jest.fn<AnyFn>();
const useObservabilityLogs = jest.fn<AnyFn>();
jest.mock('@/hooks/useObservabilityQuery', () => ({ useObservabilityQuery: (...a: unknown[]) => useObservabilityQuery(...a) }));
jest.mock('@/hooks/useObservabilityLogs', () => ({ useObservabilityLogs: (...a: unknown[]) => useObservabilityLogs(...a) }));

import { LinePanel } from '@/components/observability/LinePanel';
import { StackedBarPanel } from '@/components/observability/StackedBarPanel';
import { StatPanel } from '@/components/observability/StatPanel';

const ok = (data: unknown) => ({ data, loading: false, error: null });

beforeEach(() => { jest.clearAllMocks(); });

describe('LinePanel', () => {
  it('draws a marker for a single-sample series (a one-point polyline is invisible)', () => {
    useObservabilityQuery.mockReturnValue(ok({ series: [{ labels: { status: 'ok' }, values: [{ time: 100, value: '3' }] }] }));
    const { container } = render(<LinePanel queryKey="q" title="Rate" />);
    expect(container.querySelectorAll('svg[role="img"] circle')).toHaveLength(1);
  });

  it('draws lines, not markers, for multi-point series', () => {
    useObservabilityQuery.mockReturnValue(ok({ series: [{ labels: { status: 'ok' }, values: [{ time: 100, value: '3' }, { time: 160, value: '4' }] }] }));
    const { container } = render(<LinePanel queryKey="q" title="Rate" />);
    expect(container.querySelectorAll('svg[role="img"] circle')).toHaveLength(0);
    expect(container.querySelectorAll('svg[role="img"] polyline')).toHaveLength(1);
  });
});

describe('StackedBarPanel', () => {
  it('series with no samples read as empty, not as a blank chart', () => {
    useObservabilityLogs.mockReturnValue(ok({ series: [{ labels: { event: 'login' }, values: [] }] }));
    render(<StackedBarPanel queryKey="q" title="Events" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText(/no data/i)).toBeInTheDocument();
  });
});

describe('StatPanel', () => {
  it('a non-numeric sample does not turn the stat into NaN', () => {
    useObservabilityQuery.mockReturnValue(ok({ samples: [{ labels: {}, value: '5' }, { labels: {}, value: 'NaN' }] }));
    render(<StatPanel queryKey="q" title="Up" />);
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.queryByText('NaN')).not.toBeInTheDocument();
  });

  it('only non-numeric samples read as no data', () => {
    useObservabilityQuery.mockReturnValue(ok({ samples: [{ labels: {}, value: 'NaN' }] }));
    render(<StatPanel queryKey="q" title="Up" />);
    expect(screen.queryByText('NaN')).not.toBeInTheDocument();
    expect(screen.getByText(/no data/i)).toBeInTheDocument();
  });
});
