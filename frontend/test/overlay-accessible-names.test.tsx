// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Accessibility defects the component catalogue's axe checks found
 * (frontend/CATALOG.md), pinned here so they stay fixed:
 *
 *  - Modal: a body that overflows with nothing focusable inside could not be
 *    scrolled from the keyboard (axe scrollable-region-focusable). While — and
 *    only while — it overflows, the scroll container is a focusable region
 *    named by the dialog title.
 *  - SideDrawer: `role="dialog"` sat on an `<aside>` (aria-allowed-role), and
 *    without `ariaLabel` the dialog had no name at all (aria-dialog-name).
 *  - DataTable: the column toggle's name did not contain its visible text
 *    "Columns" (WCAG 2.5.3 Label in Name).
 */

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { act, render, screen } from '@testing-library/react';
import { GitBranch } from 'lucide-react';
import { DataTable } from '../src/components/ui/DataTable';
import { Modal } from '../src/components/ui/Modal';
import { SideDrawer } from '../src/components/ui/SideDrawer';

/** jsdom does no layout: each observer is kept so a test can say "the size changed". */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  constructor(readonly callback: () => void) { FakeResizeObserver.instances.push(this); }
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** Pretend every element is `client` tall with `scroll` worth of content. */
function setBoxHeights(scroll: number, client: number) {
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => scroll });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => client });
}

describe('Modal body scroll region', () => {
  const realResizeObserver = globalThis.ResizeObserver;
  beforeEach(() => {
    FakeResizeObserver.instances = [];
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  });
  afterEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = realResizeObserver;
    delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  });

  const renderModal = () => render(
    <Modal title="Release notes" onClose={() => undefined}>
      <p>A long body with nothing focusable in it.</p>
    </Modal>,
  );

  it('is a focusable region named by the title while it overflows', () => {
    setBoxHeights(1200, 300);
    renderModal();
    const region = screen.getByRole('region', { name: 'Release notes' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toContainElement(screen.getByText('A long body with nothing focusable in it.'));
  });

  it('adds no tab stop while the body fits', () => {
    setBoxHeights(300, 300);
    renderModal();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(screen.getByText('A long body with nothing focusable in it.').parentElement).not.toHaveAttribute('tabindex');
  });

  it('follows the body as it grows and shrinks', () => {
    setBoxHeights(300, 300);
    renderModal();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    setBoxHeights(900, 300);
    act(() => FakeResizeObserver.instances.forEach((o) => o.callback()));
    expect(screen.getByRole('region', { name: 'Release notes' })).toBeInTheDocument();
    setBoxHeights(300, 300);
    act(() => FakeResizeObserver.instances.forEach((o) => o.callback()));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});

describe('SideDrawer dialog', () => {
  it('is a div dialog named by its title when no ariaLabel is given', () => {
    render(<SideDrawer title="Build #1284" onClose={() => undefined}><p>details</p></SideDrawer>);
    const dialog = screen.getByRole('dialog', { name: 'Build #1284' });
    expect(dialog.tagName).toBe('DIV');
    expect(dialog).not.toHaveAttribute('aria-label');
  });

  it('prefers an explicit ariaLabel', () => {
    render(<SideDrawer title="evt_0f3a9c" ariaLabel="Audit event details" onClose={() => undefined}><p>details</p></SideDrawer>);
    const dialog = screen.getByRole('dialog', { name: 'Audit event details' });
    expect(dialog).not.toHaveAttribute('aria-labelledby');
  });
});

describe('DataTable column toggle', () => {
  it('has an accessible name that contains its visible text', () => {
    render(
      <DataTable
        data={[{ id: 'a' }]}
        columns={[{ id: 'id', header: 'ID', render: (r: { id: string }) => r.id }]}
        isLoading={false}
        emptyState={{ icon: GitBranch, title: 'None', description: 'Nothing here.' }}
        showColumnToggle
      />,
    );
    const toggle = screen.getByRole('button', { name: /columns/i });
    expect(toggle).toHaveAccessibleName(expect.stringMatching(/^Columns/));
  });
});
