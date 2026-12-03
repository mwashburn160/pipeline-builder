// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The log row reads the stored JSON record: the message inline, every other
 * field in the expanded view (reason fields first), and the trace link from
 * the record's own trace_id. A plain-text line renders as before.
 */
import { describe, it, expect } from '@jest/globals';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { LogEntryRow } from '../src/components/observability/LogEntryRow';

const jsonLine = JSON.stringify({
  level: 'warn', message: 'Billing reconcile attempt failed', planId: 'pro',
  error: 'Billing service returned 409', status: 409, code: 'DUPLICATE_ENTRY', trace_id: 'abc123',
});

const entry = (line: string) => ({
  time: Date.parse('2026-12-02T23:12:49.486Z'),
  line,
  labels: { level: 'warn', service_name: 'billing-provision', orgId: 'o1' },
});

describe('LogEntryRow', () => {
  it('shows the record message inline, not the raw JSON', () => {
    render(<LogEntryRow entry={entry(jsonLine)} wrap={false} showOrg={false} />);
    expect(screen.getByText('Billing reconcile attempt failed')).toBeInTheDocument();
    expect(screen.queryByText(jsonLine)).not.toBeInTheDocument();
  });

  it('lists the record fields when expanded, reason fields first', () => {
    render(<LogEntryRow entry={entry(jsonLine)} wrap={false} showOrg={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show log entry details' }));
    const fields = screen.getByRole('group', { name: 'Log fields' });
    const keys = within(fields).getAllByRole('term').map((t) => t.textContent);
    expect(keys.slice(0, 3)).toEqual(['error', 'status', 'code']);
    expect(keys).toEqual(expect.arrayContaining(['planId', 'trace_id']));
    expect(within(fields).getByText('Billing service returned 409')).toBeInTheDocument();
  });

  it('links the trace from the record trace_id', () => {
    render(<LogEntryRow entry={entry(jsonLine)} wrap={false} showOrg={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show log entry details' }));
    expect(screen.getByRole('link', { name: /view trace/i })).toHaveAttribute('href', '/dashboard/observability/traces?traceId=abc123');
  });

  it('renders a plain-text line unchanged, with no field list', () => {
    const plain = '10.0.0.1 - - "GET /health HTTP/1.1" 200';
    render(<LogEntryRow entry={entry(plain)} wrap={false} showOrg={false} />);
    expect(screen.getByText(plain)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show log entry details' }));
    expect(screen.queryByRole('group', { name: 'Log fields' })).not.toBeInTheDocument();
  });
});
