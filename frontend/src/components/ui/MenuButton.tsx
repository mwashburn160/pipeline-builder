// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A menu button: a trigger and a `role="menu"` panel beside it.
 *
 * Shared by the top bar's avatar and Help ("?") menus and the create dialog's
 * footer (the create split button and ⋯ More), so every menu owes the user the
 * same keyboard behaviour as the org switcher: Enter / Space / ArrowDown on the
 * trigger open it with focus on the first item, the arrow keys / Home / End
 * move through it, Escape closes it and returns focus to the trigger, Tab or
 * an outside click dismisses it.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';

interface MenuButtonProps {
  /** The menu's accessible name (and the trigger's, unless `triggerLabel` says otherwise). */
  label: string;
  /** The trigger's own name, when it shows text the name must contain
   *  (WCAG 2.5.3 Label in Name) — the avatar's initials. */
  triggerLabel?: string;
  /** What the trigger shows (an icon, the avatar, a label). */
  trigger: ReactNode;
  triggerClassName?: string;
  /** Renders the panel's content; `close` dismisses the menu. */
  children: (close: () => void) => ReactNode;
  /** Panel width class. */
  widthClassName?: string;
  /** The panel's edge lined up with the trigger's: `right` (top bar) or `left`. */
  align?: 'left' | 'right';
  /** `below` the trigger (top bar), or `above` it — a dialog footer at the bottom of the screen. */
  placement?: 'below' | 'above';
  /** The trigger can't be used (the menu stays closed). */
  disabled?: boolean;
}

export function MenuButton({
  label, triggerLabel = label, trigger, triggerClassName = '', children, widthClassName = 'w-56',
  align = 'right', placement = 'below', disabled = false,
}: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const menuItems = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const close = () => setOpen(false);

  // Focus the first item on open, so the arrow keys have a starting point.
  useEffect(() => {
    if (open) menuItems()[0]?.focus();
  }, [open]);

  // A trigger that becomes unusable closes its menu.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  // Close on an outside click.
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      // ArrowDown on the closed trigger opens it (Enter / Space are the button's own click).
      if (e.key === 'ArrowDown' && e.target === triggerRef.current && !disabled) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    const items = menuItems();
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      const next = e.key === 'ArrowDown'
        ? (index < 0 ? 0 : (index + 1) % items.length)
        : (index <= 0 ? items.length - 1 : index - 1);
      items[next]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      (e.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
    } else if (e.key === 'Tab') {
      // Tabbing out of a menu is a dismissal, not navigation within it.
      setOpen(false);
    }
  };

  const edge = align === 'right' ? 'right-0' : 'left-0';
  const side = placement === 'below' ? 'top-full mt-1.5' : 'bottom-full mb-1.5';
  return (
    // Delegates arrow/Home/End/Escape navigation for the menu it wraps; the wrapper itself is not a control.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div ref={ref} onKeyDown={onKeyDown} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={triggerLabel}
        title={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={label}
          className={`absolute ${edge} ${side} z-50 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-4rem)] overflow-y-auto bg-surface border border-default rounded-xl shadow-xl py-1 ${widthClassName}`}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

// `max-sm:py-3`: a 44px row on a phone, the touch-target size.
const ITEM_CLASS = 'w-full flex items-center gap-2 px-3 py-2 max-sm:py-3 text-sm text-fg-muted hover:bg-surface-muted hover:text-fg focus:bg-surface-muted focus:text-fg focus:outline-none transition-colors';

/** A link row in a {@link MenuButton}. */
export function MenuLink({ href, icon: Icon, children, onSelect }: { href: string; icon: LucideIcon; children: ReactNode; onSelect: () => void }) {
  return (
    <Link href={href} role="menuitem" onClick={onSelect} className={ITEM_CLASS}>
      <Icon className="w-4 h-4 shrink-0 text-fg-subtle" aria-hidden="true" />
      <span className="flex-1 min-w-0 truncate">{children}</span>
    </Link>
  );
}

/**
 * A button row in a {@link MenuButton}. A `disabled` row stays focusable (so
 * the arrow keys still reach it and its reason is read) but does nothing;
 * `description` is shown under its label and is its accessible description.
 */
export function MenuItem({ icon: Icon, children, onSelect, danger = false, disabled = false, description }: {
  icon: LucideIcon;
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  description?: string;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = `${id}-description`;
  return (
    <button
      type="button"
      role="menuitem"
      aria-disabled={disabled || undefined}
      // Named by its label alone; the description is its description, not part of its name.
      aria-labelledby={description ? labelId : undefined}
      aria-describedby={description ? descriptionId : undefined}
      onClick={disabled ? undefined : onSelect}
      className={`${ITEM_CLASS} ${disabled ? 'opacity-60 cursor-not-allowed hover:!bg-transparent hover:!text-fg-muted' : ''} ${danger && !disabled ? 'hover:!text-danger hover:!bg-danger-bg' : ''}`}
    >
      <Icon className="w-4 h-4 shrink-0 text-fg-subtle self-start mt-0.5" aria-hidden="true" />
      <span className="flex-1 min-w-0 text-left">
        <span id={labelId} className="block truncate">{children}</span>
        {description && <span id={descriptionId} className="block text-xs text-fg-subtle whitespace-normal">{description}</span>}
      </span>
    </button>
  );
}

/** A divider between groups of rows. */
export function MenuDivider() {
  return <div role="separator" className="my-1 border-t border-default" />;
}
