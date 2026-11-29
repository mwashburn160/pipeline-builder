// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A toast does not expire under the reader (WCAG 2.2.1 Timing Adjustable):
 * hovering the stack or moving focus into it (to reach an "Undo") pauses every
 * timer, and leaving resumes each with the time it had left. The stack also
 * fits a phone: never wider than the viewport less its gutters.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from '../src/components/ui/Toast';

let fire: ReturnType<typeof useToast>;
function Harness() {
  fire = useToast();
  return <button type="button">outside</button>;
}

describe('Toast timers pause while the stack is in use', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('pauses on hover and resumes with the remaining time on leave', () => {
    render(<ToastProvider><Harness /></ToastProvider>);
    act(() => { fire.success('saved'); }); // 4s
    act(() => { jest.advanceTimersByTime(3000); });
    const stack = screen.getByTestId('toast-stack');
    fireEvent.mouseEnter(stack);
    act(() => { jest.advanceTimersByTime(10_000); });
    expect(screen.getByText('saved')).toBeInTheDocument();
    fireEvent.mouseLeave(stack);
    act(() => { jest.advanceTimersByTime(900); });
    expect(screen.getByText('saved')).toBeInTheDocument();
    act(() => { jest.advanceTimersByTime(200); });
    expect(screen.queryByText('saved')).not.toBeInTheDocument();
  });

  it('pauses while focus is inside the stack, including a toast that arrives meanwhile', () => {
    render(<ToastProvider><Harness /></ToastProvider>);
    act(() => { fire.info('deleted', undefined, { label: 'Undo', onClick: () => undefined }); });
    const undo = screen.getByRole('button', { name: 'Undo' });
    act(() => { undo.focus(); });
    act(() => { fire.success('another'); });
    act(() => { jest.advanceTimersByTime(20_000); });
    expect(screen.getByText('deleted')).toBeInTheDocument();
    expect(screen.getByText('another')).toBeInTheDocument();
    act(() => { screen.getByRole('button', { name: 'outside' }).focus(); });
    act(() => { jest.advanceTimersByTime(4100); });
    expect(screen.queryByText('deleted')).not.toBeInTheDocument();
    expect(screen.queryByText('another')).not.toBeInTheDocument();
  });

  it('never grows wider than a phone screen', () => {
    render(<ToastProvider><Harness /></ToastProvider>);
    expect(screen.getByTestId('toast-stack').className).toContain('max-w-[min(24rem,calc(100vw-2rem))]');
  });
});

describe('Toast pause after dismissing the focused toast', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('resumes once focus is gone with the dismissed toast, even without a blur', () => {
    render(<ToastProvider><Harness /></ToastProvider>);
    act(() => { fire.success('first'); fire.success('second'); });
    const closes = screen.getAllByRole('button', { name: 'Dismiss notification' });
    act(() => { closes[0]!.focus(); });
    // A browser that drops focus to <body> on removal without a blur event:
    // detach the focused node behind React's back.
    act(() => { (document.activeElement as HTMLElement).remove(); });
    act(() => { fire.info('third'); });
    act(() => { jest.advanceTimersByTime(4100); });
    expect(screen.queryByText('second')).not.toBeInTheDocument();
    expect(screen.queryByText('third')).not.toBeInTheDocument();
  });
});
