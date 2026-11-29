// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tooltip timing and dismissal (WCAG 1.4.13 Content on Hover or Focus).
 *
 *  - Escape dismisses a showing tooltip without moving focus or the pointer.
 *  - Hover and focus arriving together arm ONE timer: the first used to be
 *    orphaned, so leaving the trigger cleared only the second and the bubble
 *    popped up anyway after the pointer had gone.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Tooltip } from '../src/components/ui/Tooltip';

describe('Tooltip', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('is dismissed by Escape', () => {
    render(<Tooltip content="Copy the id"><button type="button">copy</button></Tooltip>);
    const btn = screen.getByRole('button', { name: 'copy' });
    fireEvent.focus(btn);
    act(() => { jest.advanceTimersByTime(400); });
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.keyDown(btn, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('does not appear after the pointer left when hover and focus both armed it', () => {
    render(<Tooltip content="Copy the id"><button type="button">copy</button></Tooltip>);
    const btn = screen.getByRole('button', { name: 'copy' });
    fireEvent.mouseEnter(btn.parentElement!);
    fireEvent.focus(btn);
    fireEvent.mouseLeave(btn.parentElement!);
    fireEvent.blur(btn);
    act(() => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
