// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useRef } from 'react';
import { Timer } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { TAP_TARGET } from '@/components/ui/responsive';
import { Modal } from '@/components/ui/Modal';

/** `m:ss` for the visual countdown. */
function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * The spoken / written remaining time. Coarse on purpose — it is the
 * `aria-live` text, and a screen reader must not be handed a new sentence every
 * second: whole minutes while more than one is left, then 15-second steps.
 */
function remainingWords(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds > 60) return `${Math.ceil(seconds / 60)} minutes`;
  return `${Math.max(15, Math.ceil(seconds / 15) * 15)} seconds`;
}

interface IdleWarningDialogProps {
  remainingMs: number;
  /** "Stay signed in" — also Escape, the close button and the backdrop. */
  onStay: () => void;
  onSignOut: () => void;
}

/** The "Are you still there?" countdown `IdleSessionGuard` shows (and loads on demand). */
export function IdleWarningDialog({ remainingMs, onStay, onSignOut }: IdleWarningDialogProps) {
  const stayRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title="Are you still there?"
      titleIcon={<Timer className="h-5 w-5 text-warning shrink-0" aria-hidden="true" />}
      // Escape, the close button and the backdrop are all a person answering:
      // they count as "Stay signed in".
      onClose={onStay}
      initialFocusRef={stayRef}
    >
      <div className="space-y-4">
        <p className="text-sm text-fg" aria-live="polite" aria-atomic="true">
          You&apos;ll be signed out in {remainingWords(remainingMs)} for inactivity.
        </p>
        <p className="text-3xl font-semibold tabular-nums text-center" role="timer" aria-label="Time left before sign-out">
          {clock(remainingMs)}
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onSignOut} className={`max-sm:flex-1 ${TAP_TARGET}`}>
            Sign out
          </Button>
          <Button ref={stayRef} type="button" variant="primary" onClick={onStay} className={`max-sm:flex-1 ${TAP_TARGET}`}>
            Stay signed in
          </Button>
        </div>
      </div>
    </Modal>
  );
}
