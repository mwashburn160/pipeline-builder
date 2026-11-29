// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Escape closes the panel that contains focus. When focus has fallen out of
 * every panel (the focused control was removed or blurred, so it sits on
 * <body>), Escape used to do nothing at all — the dialog could only be closed
 * with the mouse. The topmost open panel now takes it, and only that one.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { Modal } from '../src/components/ui/Modal';

function blurActive() {
  (document.activeElement as HTMLElement | null)?.blur();
  expect(document.activeElement).toBe(document.body);
}

describe('Escape with focus in no dialog', () => {
  it('closes the open dialog when focus has fallen to <body>', () => {
    const onClose = jest.fn();
    render(
      <Modal title="Only" onClose={onClose}>
        <button type="button">inside</button>
      </Modal>,
    );
    blurActive();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes only the topmost of stacked dialogs', () => {
    const outerClose = jest.fn();
    function Stacked() {
      const [inner, setInner] = useState(true);
      return (
        <Modal title="Outer" onClose={outerClose}>
          <button type="button">outer button</button>
          {inner && (
            <Modal title="Inner" onClose={() => setInner(false)}>
              <button type="button">inner button</button>
            </Modal>
          )}
        </Modal>
      );
    }
    render(<Stacked />);
    expect(screen.getByRole('dialog', { name: 'Inner' })).toBeInTheDocument();

    blurActive();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Inner' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();
    expect(outerClose).not.toHaveBeenCalled();
  });

  it('still closes only the dialog that contains focus', () => {
    const outerClose = jest.fn();
    const innerClose = jest.fn();
    render(
      <Modal title="Outer" onClose={outerClose}>
        <button type="button">outer button</button>
        <Modal title="Inner" onClose={innerClose}>
          <button type="button">inner button</button>
        </Modal>
      </Modal>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'inner button' }), { key: 'Escape' });
    expect(innerClose).toHaveBeenCalledTimes(1);
    expect(outerClose).not.toHaveBeenCalled();
  });
});
