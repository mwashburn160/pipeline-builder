// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for useCopyToClipboard — the clipboard-write hook with auto-reset
 * feedback state that consolidates the duplicated state machine across
 * CopyButton and CopyableId.
 *
 * Covers: idle → copied → idle transition, failed state on Clipboard
 * rejection, and timer cleanup on unmount (no stale state writes).
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useCopyToClipboard } from '../src/hooks/useCopyToClipboard';

// jsdom doesn't ship navigator.clipboard — swap in a per-test mock
function mockClipboard(impl: { writeText: (text: string) => Promise<void> }) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: impl,
  });
}

describe('useCopyToClipboard', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts in idle state', () => {
    const { result } = renderHook(() => useCopyToClipboard());
    expect(result.current.state).toBe('idle');
  });

  it('transitions idle → copied → idle after timer', async () => {
    mockClipboard({ writeText: jest.fn<AnyFn>().mockResolvedValue(undefined) });

    const { result } = renderHook(() => useCopyToClipboard(1500));

    await act(async () => {
      await result.current.copy('hello');
    });

    expect(result.current.state).toBe('copied');

    // Advance past the reset timer
    act(() => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(result.current.state).toBe('idle'));
  });

  it('passes the value through to clipboard.writeText', async () => {
    const writeText = jest.fn<AnyFn>().mockResolvedValue(undefined);
    mockClipboard({ writeText });

    const { result } = renderHook(() => useCopyToClipboard());

    await act(async () => {
      await result.current.copy('payload-x');
    });

    expect(writeText).toHaveBeenCalledWith('payload-x');
  });

  it('goes to failed state when clipboard API rejects', async () => {
    mockClipboard({ writeText: jest.fn<AnyFn>().mockRejectedValue(new Error('blocked')) });

    const { result } = renderHook(() => useCopyToClipboard());

    await act(async () => {
      await result.current.copy('x');
    });

    expect(result.current.state).toBe('failed');
  });

  it('resets to idle after a failed copy', async () => {
    mockClipboard({ writeText: jest.fn<AnyFn>().mockRejectedValue(new Error('blocked')) });

    const { result } = renderHook(() => useCopyToClipboard(500));

    await act(async () => {
      await result.current.copy('x');
    });
    expect(result.current.state).toBe('failed');

    act(() => {
      jest.advanceTimersByTime(500);
    });

    await waitFor(() => expect(result.current.state).toBe('idle'));
  });

  it('clears pending timer on unmount', async () => {
    mockClipboard({ writeText: jest.fn<AnyFn>().mockResolvedValue(undefined) });

    const { result, unmount } = renderHook(() => useCopyToClipboard(1500));

    await act(async () => {
      await result.current.copy('x');
    });
    expect(result.current.state).toBe('copied');

    const clearSpy = jest.spyOn(global, 'clearTimeout');
    unmount();
    // Cleanup runs clearTimer, which calls clearTimeout
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it('rapid clicks reset the timer (no stale "copied")', async () => {
    mockClipboard({ writeText: jest.fn<AnyFn>().mockResolvedValue(undefined) });

    const { result } = renderHook(() => useCopyToClipboard(1000));

    await act(async () => {
      await result.current.copy('a');
    });
    // Advance halfway
    act(() => { jest.advanceTimersByTime(500); });
    expect(result.current.state).toBe('copied');

    // Second copy resets the timer — should still be copied after another 500ms
    await act(async () => {
      await result.current.copy('b');
    });
    act(() => { jest.advanceTimersByTime(500); });
    expect(result.current.state).toBe('copied');

    // Full timer length from the second copy
    act(() => { jest.advanceTimersByTime(500); });
    await waitFor(() => expect(result.current.state).toBe('idle'));
  });

  it('schedules no reset after unmounting mid-write', async () => {
    let finish: () => void = () => undefined;
    mockClipboard({ writeText: () => new Promise<void>((r) => { finish = r; }) });
    const { result, unmount } = renderHook(() => useCopyToClipboard(1500));

    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.copy('x'); });
    unmount();
    const setSpy = jest.spyOn(global, 'setTimeout');
    await act(async () => { finish(); await pending; });

    // Cleanup already ran: a timer started now would never be cleared.
    expect(setSpy.mock.calls.filter(([, ms]) => ms === 1500)).toHaveLength(0);
    setSpy.mockRestore();
  });

  it('overlapping copies reset 1s after the LAST write lands', async () => {
    const finishers: Array<() => void> = [];
    mockClipboard({ writeText: () => new Promise<void>((r) => { finishers.push(r); }) });
    const { result } = renderHook(() => useCopyToClipboard(1000));

    let a: Promise<void> = Promise.resolve();
    let b: Promise<void> = Promise.resolve();
    act(() => { a = result.current.copy('a'); });
    act(() => { b = result.current.copy('b'); });
    await act(async () => { finishers[0]!(); await a; });
    act(() => { jest.advanceTimersByTime(600); });
    await act(async () => { finishers[1]!(); await b; });

    // The first write's timer must not cut the second's feedback short.
    act(() => { jest.advanceTimersByTime(500); });
    expect(result.current.state).toBe('copied');
    act(() => { jest.advanceTimersByTime(500); });
    expect(result.current.state).toBe('idle');
  });
});
