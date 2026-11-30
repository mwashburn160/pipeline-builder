// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * useAiStreamGeneration: a newer `generate()` supersedes the one in flight.
 * The older stream's events must not land in the newer run's preview/result,
 * and its end must not clear `generating` while the newer run still streams.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook } from '@testing-library/react';
import type { StreamEvent } from '../src/lib/api/client/stream';
import { useAiStreamGeneration } from '../src/hooks/useAiStreamGeneration';

/** A stream the test feeds one event at a time. */
function controlledStream() {
  const queue: Array<(r: IteratorResult<StreamEvent>) => void> = [];
  const pending: Array<IteratorResult<StreamEvent>> = [];
  let returned = false;
  const stream: AsyncGenerator<StreamEvent> = {
    next: () => new Promise((resolve) => {
      const ready = pending.shift();
      if (ready) resolve(ready); else queue.push(resolve);
    }),
    return: async () => { returned = true; const w = queue.shift(); w?.({ done: true, value: undefined }); return { done: true, value: undefined }; },
    throw: async (e) => { throw e; },
    [Symbol.asyncIterator]() { return this; },
    [Symbol.asyncDispose]: async () => undefined,
  } as AsyncGenerator<StreamEvent>;
  const push = (r: IteratorResult<StreamEvent>) => {
    const w = queue.shift();
    if (w) w(r); else pending.push(r);
  };
  return {
    stream,
    emit: (event: StreamEvent) => push({ done: false, value: event }),
    end: () => push({ done: true, value: undefined }),
    get returned() { return returned; },
  };
}

describe('useAiStreamGeneration', () => {
  it('drops a superseded run: its result, its preview and its settle', async () => {
    const { result } = renderHook(() => useAiStreamGeneration());
    const first = controlledStream();
    const second = controlledStream();
    const onDoneFirst = jest.fn<AnyFn>();
    const onDoneSecond = jest.fn<AnyFn>();
    const onSettledFirst = jest.fn<AnyFn>();

    let runA: Promise<void> = Promise.resolve();
    let runB: Promise<void> = Promise.resolve();
    act(() => { runA = result.current.generate({ stream: () => first.stream, onDone: onDoneFirst, onSettled: onSettledFirst }); });
    act(() => { runB = result.current.generate({ stream: () => second.stream, onDone: onDoneSecond }); });

    await act(async () => {
      first.emit({ type: 'partial', data: { from: 'first' } } as StreamEvent);
      first.emit({ type: 'done', data: { from: 'first' } } as StreamEvent);
      first.end();
      await runA;
    });

    expect(onDoneFirst).not.toHaveBeenCalled();
    expect(onSettledFirst).not.toHaveBeenCalled();
    expect(result.current.preview).toBeNull();
    expect(result.current.generating).toBe(true);
    expect(first.returned).toBe(true);

    await act(async () => {
      second.emit({ type: 'done', data: { from: 'second' } } as StreamEvent);
      second.end();
      await runB;
    });
    expect(onDoneSecond).toHaveBeenCalledWith({ from: 'second' });
    expect(result.current.generating).toBe(false);
  });

  // An async generator suspended in `await reader.read()` only acts on
  // `.return()` at its next event, so stopping a run must abort its request
  // directly — a git clone or a slow provider can go minutes between events.
  it('aborts a superseded run\'s request at once, not at its next event', () => {
    const { result } = renderHook(() => useAiStreamGeneration());
    const signals: AbortSignal[] = [];
    const start = (signal: AbortSignal) => { signals.push(signal); return controlledStream().stream; };
    act(() => { void result.current.generate({ stream: start, onDone: () => {} }); });
    act(() => { void result.current.generate({ stream: start, onDone: () => {} }); });
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
  });

  it('aborts the run in flight when the component unmounts', () => {
    const { result, unmount } = renderHook(() => useAiStreamGeneration());
    let signal: AbortSignal | undefined;
    act(() => { void result.current.generate({ stream: (s) => { signal = s; return controlledStream().stream; }, onDone: () => {} }); });
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('keeps the same `generate` across renders', () => {
    const { result, rerender } = renderHook(() => useAiStreamGeneration());
    const first = result.current.generate;
    rerender();
    expect(result.current.generate).toBe(first);
  });

  // One failure, one panel: a run that ended with an error is `failed` (the
  // error says what happened and offers Regenerate); `incomplete` — the yellow
  // "didn't finish" panel — is only for a run that ended with neither `done`
  // nor an error.
  it('a run that ends with an error is failed, not incomplete', async () => {
    const { result } = renderHook(() => useAiStreamGeneration());
    const s = controlledStream();
    let run: Promise<void> = Promise.resolve();
    act(() => { run = result.current.generate({ stream: () => s.stream, onDone: jest.fn<AnyFn>() }); });
    await act(async () => {
      s.emit({ type: 'partial', data: { project: 'p' } } as StreamEvent);
      s.emit({ type: 'error', message: 'Failed to generate pipeline from URL', code: 'AI_OUTPUT_INVALID', status: 502 } as StreamEvent);
      s.end();
      await run;
    });
    expect(result.current.error).toBe('Failed to generate pipeline from URL');
    expect(result.current.failed).toBe(true);
    expect(result.current.incomplete).toBe(false);
    expect(result.current.preview).toBeNull();
  });

  it('a thrown stream failure is failed, not incomplete', async () => {
    const { result } = renderHook(() => useAiStreamGeneration());
    await act(async () => {
      // eslint-disable-next-line require-yield
      await result.current.generate({ stream: () => (async function* boom() { throw new Error('socket hang up'); })(), onDone: jest.fn<AnyFn>() });
    });
    expect(result.current.failed).toBe(true);
    expect(result.current.incomplete).toBe(false);
  });

  it('a run that ends with neither done nor an error is incomplete, not failed; the next run resets both', async () => {
    const { result } = renderHook(() => useAiStreamGeneration());
    const s = controlledStream();
    let run: Promise<void> = Promise.resolve();
    act(() => { run = result.current.generate({ stream: () => s.stream, onDone: jest.fn<AnyFn>() }); });
    await act(async () => { s.end(); await run; });
    expect(result.current.incomplete).toBe(true);
    expect(result.current.failed).toBe(false);
    expect(result.current.error).toBeNull();

    const next = controlledStream();
    act(() => { run = result.current.generate({ stream: () => next.stream, onDone: jest.fn<AnyFn>() }); });
    expect(result.current.incomplete).toBe(false);
    expect(result.current.failed).toBe(false);
    await act(async () => { next.emit({ type: 'done', data: {} } as StreamEvent); next.end(); await run; });
  });
});
