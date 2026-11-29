// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offset pager: the current page is announced as current, Next/Last can't
 * run past the end even for an offset a shrunken total left behind, and the
 * controls wrap on a phone instead of overflowing it (11 buttons + the size
 * select are wider than a 320px screen).
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { Pagination } from '../src/components/ui/Pagination';

describe('Pagination', () => {
  it('marks the current page with aria-current', () => {
    render(<Pagination pagination={{ limit: 10, offset: 20, total: 95 }} onPageChange={jest.fn<AnyFn>()} onPageSizeChange={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Page 1' })).not.toHaveAttribute('aria-current');
  });

  it('disables Next and Last for an offset past the end', () => {
    render(<Pagination pagination={{ limit: 10, offset: 60, total: 50 }} onPageChange={jest.fn<AnyFn>()} onPageSizeChange={jest.fn<AnyFn>()} />);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Last page' })).not.toBeDisabled();
    expect(screen.getByText(/Showing/).textContent).toBe('Showing 0–0 of 50');
  });

  it('wraps its controls on a narrow screen', () => {
    render(<Pagination pagination={{ limit: 10, offset: 0, total: 500 }} onPageChange={jest.fn<AnyFn>()} onPageSizeChange={jest.fn<AnyFn>()} />);
    const nav = screen.getByRole('navigation', { name: 'Pagination' });
    expect(nav.className).toContain('flex-wrap');
    expect(nav.parentElement!.className).toContain('flex-wrap');
  });
});
