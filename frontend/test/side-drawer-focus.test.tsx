// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * SideDrawer moves focus into the drawer on open and gives it back on close.
 * Its panel lives in a portal that only exists after the first commit, so the
 * dialog behaviour has to wait for the portal (as Modal does with `active`).
 */

import { describe, it, expect } from '@jest/globals';
import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import { SideDrawer } from '../src/components/ui/SideDrawer';

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      {open && <SideDrawer title="Event 42" onClose={() => setOpen(false)}><p>details</p></SideDrawer>}
    </>
  );
}

describe('SideDrawer focus', () => {
  it('focuses the close button on open and restores focus to the trigger on close', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    trigger.focus();
    act(() => { trigger.click(); });
    const close = screen.getByRole('button', { name: 'Close details' });
    expect(document.activeElement).toBe(close);
    expect(document.body.style.overflow).toBe('hidden');
    act(() => { close.click(); });
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe('');
  });

  it('the close button does not submit an enclosing form', () => {
    render(<SideDrawer title="t" onClose={() => undefined}><p>x</p></SideDrawer>);
    expect(screen.getByRole('button', { name: 'Close details' }).getAttribute('type')).toBe('button');
  });
});
