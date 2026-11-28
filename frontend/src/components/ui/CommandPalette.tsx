import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { preloadWhenIdle } from '@/lib/preload';

/** The palette's module: fetched on first open (and preloaded once the browser is idle). */
const loadDialog = () => import('./CommandPaletteDialog');
const CommandPaletteDialog = dynamic(() => loadDialog().then((mod) => mod.CommandPaletteDialog), {
  ssr: false,
  loading: () => null,
});

interface CommandPaletteProps {
  isSuperAdmin: boolean;
  isAdmin: boolean;
  isDark: boolean;
  onToggleDark: () => void;
  onOpenRef?: React.RefObject<(() => void) | null>;
}

/**
 * The ⌘K command palette's always-mounted half: the shortcut, the open state and
 * the opener the top-bar search button calls. The palette itself
 * (`CommandPaletteDialog` — the command list, resource search and nav icons) is
 * its own chunk, loaded the first time it opens instead of riding in every
 * dashboard route's first-load JS. It is preloaded when the browser goes idle,
 * so a ⌘K pressed after the page settles opens without waiting on the network.
 */
export function CommandPalette({ isSuperAdmin, isAdmin, isDark, onToggleDark, onOpenRef }: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => preloadWhenIdle(loadDialog), []);

  // Expose the opener via ref.
  useEffect(() => {
    if (!onOpenRef) return;
    (onOpenRef as React.MutableRefObject<(() => void) | null>).current = () => setOpen(true);
  }, [onOpenRef]);

  // Open/close with Cmd+K. Attached before paint so a shortcut pressed right
  // after a client-side navigation is not lost.
  useLayoutEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  if (!open) return null;
  return (
    <CommandPaletteDialog
      isSuperAdmin={isSuperAdmin}
      isAdmin={isAdmin}
      isDark={isDark}
      onToggleDark={onToggleDark}
      onClose={close}
    />
  );
}
