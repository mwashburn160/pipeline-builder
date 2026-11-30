// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useRef, type MouseEvent } from 'react';

/**
 * The backdrop handlers of an overlay that closes on a click outside it.
 *
 * A press that starts inside the panel and is released over the backdrop (a
 * text selection dragged past the panel's edge) fires `click` on the backdrop,
 * the common ancestor — so a bare `onClick` closed the dialog, and the form in
 * it, though nobody clicked outside. Only a press that STARTED on the backdrop
 * itself dismisses. A click with no press before it (keyboard, tests) does too.
 */
export function useBackdropDismiss(onDismiss: () => void): {
  onMouseDown: (e: MouseEvent<HTMLElement>) => void;
  onClick: () => void;
} {
  const pressStartedInside = useRef(false);
  return {
    // React bubbles through portals, so a press in a nested popover reaches
    // here with a target other than the backdrop too.
    onMouseDown: (e) => { pressStartedInside.current = e.target !== e.currentTarget; },
    onClick: () => {
      const inside = pressStartedInside.current;
      pressStartedInside.current = false;
      if (!inside) onDismiss();
    },
  };
}
