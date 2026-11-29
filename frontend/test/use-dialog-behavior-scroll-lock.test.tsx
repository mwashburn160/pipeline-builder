// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * useDialogBehavior locks page scroll while a dialog is open. With dialogs
 * stacked (a confirm opened from a modal), the lock must be released only when
 * the LAST one closes — whatever order they close in, including both at once.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { useRef } from 'react';
import { render } from '@testing-library/react';
import { useDialogBehavior } from '../src/hooks/useDialogBehavior';

function Dialog({ children }: { children?: React.ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogBehavior({ panelRef, onClose: () => undefined });
  return <div ref={panelRef} role="dialog"><button type="button">x</button>{children}</div>;
}

function Stack({ outer, inner }: { outer: boolean; inner: boolean }) {
  return (
    <>
      {outer && <Dialog>{inner && <Dialog />}</Dialog>}
    </>
  );
}

function Siblings({ a, b }: { a: boolean; b: boolean }) {
  return <>{a && <Dialog />}{b && <Dialog />}</>;
}

describe('useDialogBehavior scroll lock', () => {
  beforeEach(() => { document.body.style.overflow = ''; });

  it('restores page scroll when a modal closes with its nested dialog still open', () => {
    const { rerender } = render(<Stack outer inner={false} />);
    rerender(<Stack outer inner />);
    expect(document.body.style.overflow).toBe('hidden');

    rerender(<Stack outer={false} inner={false} />);
    expect(document.body.style.overflow).toBe('');
  });

  it('keeps the lock while any dialog is open, whichever closes first', () => {
    const { rerender } = render(<Siblings a b={false} />);
    rerender(<Siblings a b />);
    rerender(<Siblings a={false} b />);
    expect(document.body.style.overflow).toBe('hidden');
    rerender(<Siblings a={false} b={false} />);
    expect(document.body.style.overflow).toBe('');
  });
});
