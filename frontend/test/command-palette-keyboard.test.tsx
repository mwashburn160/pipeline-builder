// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ⌘K opens anywhere — including over an open Modal. The palette is then the
 * topmost overlay: Tab must stay in its search field (the dialog beneath used
 * to pull focus to its own first control), Escape closes only the palette, and
 * the page-scroll lock is shared with the dialog rather than saved/restored
 * per overlay.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { useState } from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';

jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ isReadOnly: false, user: { id: 'u1', permissions: [], organizationId: 'o1' } })));
jest.mock('@/hooks/useBillingEnabled', () => ({ __esModule: true, useBillingEnabled: () => true }));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, useFeatures: () => ({ isEnabled: () => true, isLoaded: true, isSuperAdmin: false }) }));
jest.mock('@/lib/api', () => ({ __esModule: true, default: { listPlugins: () => Promise.reject(new Error('offline')) } }));
jest.mock('@/lib/api-cache', () => ({ __esModule: true, queries: { listPipelines: () => ({}) }, invalidate: {} }));
jest.mock('@/lib/query-cache', () => ({ __esModule: true, runQuery: () => Promise.reject(new Error('offline')), clearQueryCache: () => {} }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ push: jest.fn<AnyFn>(), query: {}, pathname: '/dashboard' })));

import { Modal } from '../src/components/ui/Modal';
import { CommandPaletteDialog } from '../src/components/ui/CommandPaletteDialog';

function Harness({ withModal }: { withModal: boolean }) {
  const [palette, setPalette] = useState(false);
  const [modal, setModal] = useState(withModal);
  return (
    <>
      <button type="button" onClick={() => setPalette(true)}>open palette</button>
      {modal && (
        <Modal title="Edit" onClose={() => setModal(false)}>
          <button type="button" onClick={() => setPalette(true)}>palette from modal</button>
        </Modal>
      )}
      {palette && (
        <CommandPaletteDialog isSuperAdmin={false} isAdmin={false} isDark={false} onToggleDark={() => undefined} onClose={() => setPalette(false)} />
      )}
    </>
  );
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

describe('command palette keyboard', () => {
  it('keeps Tab in the search field when opened over a Modal, and Escape closes only the palette', async () => {
    render(<Harness withModal />);
    const opener = screen.getByRole('button', { name: 'palette from modal' });
    opener.focus();
    fireEvent.click(opener);
    await flush();
    const input = screen.getByRole('combobox');
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Edit' })).toBeTruthy();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('locks page scroll while open and releases it on close', async () => {
    render(<Harness withModal={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'open palette' }));
    await flush();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(document.body.style.overflow).toBe('');
  });
});
