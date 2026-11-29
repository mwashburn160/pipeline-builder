// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * DataTable sorting and clickable rows.
 *
 *  - A clickable row answers Enter/Space only when the ROW has focus. A key
 *    pressed on a control inside it (a checkbox, a row action) belongs to that
 *    control: the row used to swallow it (preventDefault) and open the row.
 *  - Client-side sort cycles asc → desc and keeps nulls last.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Inbox } from 'lucide-react';
import { DataTable, type Column } from '../src/components/ui/DataTable';

interface Row { id: string; name: string; size: number | null }
const rows: Row[] = [
  { id: 'a', name: 'alpha', size: 3 },
  { id: 'b', name: 'bravo', size: null },
  { id: 'c', name: 'charlie', size: 1 },
];
const onAction = jest.fn<AnyFn>();
const columns: Column<Row>[] = [
  { id: 'name', header: 'Name', render: (r) => r.name, sortValue: (r) => r.name },
  { id: 'size', header: 'Size', render: (r) => String(r.size ?? '-'), sortValue: (r) => r.size },
  { id: 'act', header: 'Actions', render: (r) => <button type="button" onClick={(e) => { e.stopPropagation(); onAction(r.id); }}>{`act ${r.id}`}</button> },
];
const empty = { icon: Inbox, title: 'Nothing', description: 'none' };

const names = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);

describe('DataTable', () => {
  it('opens the row on Enter/Space only when the row itself has focus', () => {
    const onRowClick = jest.fn<AnyFn>();
    render(<DataTable data={rows} columns={columns} isLoading={false} emptyState={empty} getRowKey={(r) => r.id} onRowClick={onRowClick} animated={false} />);
    const action = screen.getByRole('button', { name: 'act a' });
    const notPrevented = fireEvent.keyDown(action, { key: ' ' });
    expect(notPrevented).toBe(true);
    fireEvent.keyDown(action, { key: 'Enter' });
    expect(onRowClick).not.toHaveBeenCalled();

    const row = action.closest('tr')!;
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onRowClick).toHaveBeenCalledWith(rows[0], 0);
  });

  it('sorts ascending then descending, nulls last', () => {
    render(<DataTable data={rows} columns={columns} isLoading={false} emptyState={empty} getRowKey={(r) => r.id} animated={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Size/ }));
    expect(names()).toEqual(['charlie', 'alpha', 'bravo']);
    expect(screen.getByRole('columnheader', { name: /Size/ })).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(screen.getByRole('button', { name: /Size/ }));
    expect(screen.getByRole('columnheader', { name: /Size/ })).toHaveAttribute('aria-sort', 'descending');
    expect(names()[0]).toBe('alpha');
  });
});
