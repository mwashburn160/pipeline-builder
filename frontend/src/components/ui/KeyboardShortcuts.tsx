// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The keyboard-shortcuts overlay: `?` outside a text field (or Help menu →
 * Keyboard shortcuts) opens a dialog listing the app-wide shortcuts and the
 * current page's own. Mounted once by the dashboard shell; the dialog
 * (`KeyboardShortcutsDialog`) is its own chunk, fetched the first time it opens.
 */
import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import {
  isTypingTarget,
  openShortcutsOverlay,
  useShortcutsOverlayOpen,
} from '@/lib/keyboard-shortcuts';

const KeyboardShortcutsDialog = dynamic(
  () => import('./KeyboardShortcutsDialog').then((mod) => mod.KeyboardShortcutsDialog),
  { ssr: false, loading: () => null },
);

export function KeyboardShortcuts() {
  const open = useShortcutsOverlayOpen();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      e.preventDefault();
      openShortcutsOverlay();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return open ? <KeyboardShortcutsDialog /> : null;
}
