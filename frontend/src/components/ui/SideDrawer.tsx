import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDialogBehavior } from '@/hooks/useDialogBehavior';
import { useBackdropDismiss } from './backdrop-dismiss';

interface SideDrawerProps {
  /** Heading shown in the drawer header. */
  title: ReactNode;
  /** Optional secondary line under the title (badges, timestamp, …). */
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** Accessible name for the dialog. Without it the dialog is named by `title`. */
  ariaLabel?: string;
}

/**
 * Right-edge slide-in detail drawer. Overlays the page (portaled to <body> so
 * `fixed` measures against the viewport, not the dashboard's transformed
 * ancestors). Closes on Escape, backdrop click, and the X button; focus moves
 * to the close button on open and restores to the trigger on close.
 *
 * Shared shell for record-detail views (e.g. the audit log). Only render it
 * when there's something to show (`{selected && <SideDrawer …>}`).
 */
export function SideDrawer({ title, subtitle, onClose, children, ariaLabel }: SideDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Portaled to <body> once mounted (no `document` during SSR). The dialog
  // behaviour waits for the portal: run before the panel exists, focus-in
  // finds nothing to focus and never retries.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Escape / Tab trap / focus-in / focus-restore / scroll-lock (shared hook).
  useDialogBehavior({ panelRef, onClose, initialFocusRef: closeRef, active: mounted });
  const backdrop = useBackdropDismiss(onClose);

  if (!mounted) return null;

  return createPortal(
      <div className="fixed inset-0 z-40" role="presentation" onMouseDown={backdrop.onMouseDown} onClick={backdrop.onClick}>
        <div className="absolute inset-0 bg-black/30" />
        {/* A <div>: `dialog` is not an allowed role on <aside> (a complementary landmark). */}
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- stopPropagation only, see onClick */}
        <div
          ref={panelRef}
          className="absolute top-0 right-0 h-full w-full max-w-2xl bg-surface shadow-2xl flex flex-col"
          role="dialog"
          aria-modal="true"
          {...(ariaLabel ? { 'aria-label': ariaLabel } : { 'aria-labelledby': titleId })}
          // Not an interaction: keeps a click inside the drawer from reaching
          // the backdrop's close handler (Escape closes via useDialogBehavior).
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-5 py-4 border-b border-default flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="text-sm font-mono text-fg break-all">{title}</h2>
              {subtitle && <div className="mt-1 text-xs text-fg-muted flex items-center gap-2 flex-wrap">{subtitle}</div>}
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close details"
              className="text-fg-subtle hover:text-fg transition-colors flex-shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">{children}</div>
        </div>
      </div>,
    document.body,
  );
}
