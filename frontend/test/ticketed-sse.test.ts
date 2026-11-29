// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * useTicketedSSE owns the ticket exchange + fresh-ticket reconnect for every
 * ticketed stream; useBuildStatus is a bounded consumer of it.
 *
 *   - Defaults keep the long-lived streams alive forever (no give-up).
 *   - `maxRetries` + `onGiveUp` bound a stream; the budget covers failed ticket
 *     mints as well as stream errors, and resets for a new subscription.
 *   - Returning `true` from `onMessage` closes the stream for good.
 *   - A build whose ticket mint blips once still streams (not failed on the
 *     first mint error); a build that can't reconnect fails.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook } from '@testing-library/react';
import { useTicketedSSE, type TicketedSSEOptions } from '../src/hooks/useTicketedSSE';
import { useBuildStatus } from '../src/hooks/useBuildStatus';
import { BUILD_SSE_MAX_RETRIES } from '../src/lib/constants';
import { ApiError } from '../src/lib/api/errors';
import { SESSION_REFRESH_UNAVAILABLE } from '../src/lib/api/client/shared';

const getBuildLogTicket = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    isAuthenticated: () => true,
    getBuildLogTicket: (...a: unknown[]) => getBuildLogTicket(...a),
  },
}));
const invalidatePlugins = jest.fn<AnyFn>();
jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { plugins: () => invalidatePlugins() } }));

class MockEventSource {
  static instances: MockEventSource[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  constructor(readonly url: string) { MockEventSource.instances.push(this); }
  close() { this.closed = true; }
}
const latest = () => at(MockEventSource.instances, -1, 'EventSource');
const originalEventSource = (globalThis as { EventSource?: unknown }).EventSource;

/** Settle pending promise callbacks (ticket mints) inside act. */
async function flush() {
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
}
/** Run every pending backoff timer, then settle the mint it triggers. */
async function runBackoff() {
  await act(async () => { jest.advanceTimersByTime(60_000); });
  await flush();
}

/** Tickets are single-use, so each mint returns a distinct one. */
let minted = 0;

beforeEach(() => {
  minted = 0;
  MockEventSource.instances = [];
  (globalThis as { EventSource?: unknown }).EventSource = MockEventSource;
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => {
  jest.useRealTimers();
  (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
});

function renderTicketed(overrides: Partial<TicketedSSEOptions> = {}) {
  const opts: TicketedSSEOptions = {
    subscriptionKey: 'k1',
    getTicket: jest.fn<AnyFn>().mockImplementation(async () => `t${++minted}`),
    buildUrl: (ticket, key) => `/stream/${key}?ticket=${ticket}`,
    onMessage: jest.fn<AnyFn>(),
    ...overrides,
  };
  const hook = renderHook((p: TicketedSSEOptions) => useTicketedSSE(p), { initialProps: opts });
  return { ...hook, opts };
}

describe('useTicketedSSE', () => {
  it('passes the subscription key to getTicket/buildUrl', async () => {
    const { opts } = renderTicketed();
    await flush();
    expect(opts.getTicket).toHaveBeenCalledWith('k1');
    expect(latest().url).toBe('/stream/k1?ticket=t1');
  });

  it('by default never gives up on failed ticket mints', async () => {
    const getTicket = jest.fn<AnyFn>().mockRejectedValue(new Error('503'));
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ getTicket, onGiveUp });
    await flush();
    for (let i = 0; i < 8; i++) await runBackoff();
    expect(getTicket).toHaveBeenCalledTimes(9);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it('gives up after maxRetries failed mints and calls onGiveUp once', async () => {
    const getTicket = jest.fn<AnyFn>().mockRejectedValue(new Error('503'));
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ getTicket, onGiveUp, maxRetries: 2 });
    await flush();
    for (let i = 0; i < 5; i++) await runBackoff();
    expect(getTicket).toHaveBeenCalledTimes(3); // first try + 2 retries
    expect(onGiveUp).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 401', new ApiError('Unauthorized', 401)],
    ['a 403', new ApiError('Forbidden', 403)],
  ])('stops at once and calls onGiveUp when the mint fails with %s (no budget needed)', async (_label, err) => {
    const getTicket = jest.fn<AnyFn>().mockRejectedValue(err);
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ getTicket, onGiveUp });
    await flush();
    for (let i = 0; i < 4; i++) await runBackoff();
    expect(getTicket).toHaveBeenCalledTimes(1);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a refresh that could not reach the server', new ApiError('later', 401, SESSION_REFRESH_UNAVAILABLE)],
    ['the transient-refresh 503', new ApiError('later', 503, SESSION_REFRESH_UNAVAILABLE)],
    ['a 500', new ApiError('boom', 500)],
    ['a network error', new TypeError('Failed to fetch')],
  ])('keeps backing off after %s', async (_label, err) => {
    const getTicket = jest.fn<AnyFn>().mockRejectedValue(err);
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ getTicket, onGiveUp });
    await flush();
    for (let i = 0; i < 3; i++) await runBackoff();
    expect(getTicket).toHaveBeenCalledTimes(4);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it('counts stream errors against maxRetries too', async () => {
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ onGiveUp, maxRetries: 1 });
    await flush();
    act(() => latest().onerror?.({}));
    await runBackoff();
    expect(MockEventSource.instances).toHaveLength(2);
    act(() => latest().onerror?.({}));
    await runBackoff();
    expect(MockEventSource.instances).toHaveLength(2);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
  });

  it('a stream that opens then drops at once still backs off and exhausts maxRetries', async () => {
    // A flapping endpoint (accepts, then drops immediately) must not reset the
    // backoff on every open — that reconnected at the base delay forever and a
    // bounded stream never gave up.
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ onGiveUp, maxRetries: 2 });
    await flush();
    for (let i = 0; i < 5; i++) {
      act(() => latest().onopen?.({}));
      act(() => latest().onerror?.({}));
      await runBackoff();
    }
    expect(MockEventSource.instances).toHaveLength(3); // first + 2 retries
    expect(onGiveUp).toHaveBeenCalledTimes(1);
  });

  it('grows the delay across open-then-drop cycles', async () => {
    renderTicketed();
    await flush();
    act(() => latest().onopen?.({}));
    act(() => latest().onerror?.({}));
    await act(async () => { jest.advanceTimersByTime(2_000); });
    await flush();
    expect(MockEventSource.instances).toHaveLength(2);
    act(() => latest().onopen?.({}));
    act(() => latest().onerror?.({}));
    // Second attempt waits 4 s, not the base 2 s again.
    await act(async () => { jest.advanceTimersByTime(2_000); });
    await flush();
    expect(MockEventSource.instances).toHaveLength(2);
    await act(async () => { jest.advanceTimersByTime(2_000); });
    await flush();
    expect(MockEventSource.instances).toHaveLength(3);
  });

  it('resets the retry budget once a connection has stayed up', async () => {
    const onGiveUp = jest.fn<AnyFn>();
    renderTicketed({ onGiveUp, maxRetries: 1 });
    await flush();
    act(() => latest().onerror?.({}));
    await runBackoff();
    act(() => latest().onopen?.({}));
    await act(async () => { jest.advanceTimersByTime(60_000); });
    act(() => latest().onerror?.({}));
    await runBackoff();
    expect(MockEventSource.instances).toHaveLength(3);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it('a new subscription key restarts a stream that gave up', async () => {
    const getTicket = jest.fn<AnyFn>().mockRejectedValue(new Error('503'));
    const onGiveUp = jest.fn<AnyFn>();
    const { rerender, opts } = renderTicketed({ getTicket, onGiveUp, maxRetries: 0 });
    await flush();
    expect(onGiveUp).toHaveBeenCalledTimes(1);

    getTicket.mockResolvedValue('t2');
    rerender({ ...opts, subscriptionKey: 'k2' });
    await flush();
    expect(latest().url).toBe('/stream/k2?ticket=t2');
  });

  it('drops the previous key\'s stream as soon as the key changes', async () => {
    let releaseK2!: (t: string) => void;
    const getTicket = jest.fn<AnyFn>()
      .mockResolvedValueOnce('t1')
      .mockImplementationOnce(() => new Promise<string>((res) => { releaseK2 = res; }));
    const onMessage = jest.fn<AnyFn>((d) => (d as { done?: boolean }).done === true);
    const { rerender, opts } = renderTicketed({ getTicket, onMessage });
    await flush();
    const first = latest();
    act(() => first.onopen?.({}));

    rerender({ ...opts, getTicket, onMessage, subscriptionKey: 'k2' });
    await flush();
    // Closed before k2's ticket arrives, and a queued k1 event is not delivered.
    expect(first.closed).toBe(true);
    act(() => first.onmessage?.({ data: JSON.stringify({ done: true }) }));
    expect(onMessage).not.toHaveBeenCalled();

    // k1's terminal event did not stop k2 from connecting.
    releaseK2('t2');
    await flush();
    expect(latest().url).toBe('/stream/k2?ticket=t2');
  });

  it('closes the stream for good when onMessage returns true', async () => {
    const getTicket = jest.fn<AnyFn>().mockResolvedValue('t');
    renderTicketed({ getTicket, onMessage: (d) => (d as { done?: boolean }).done === true });
    await flush();
    const es = latest();
    act(() => es.onopen?.({}));

    act(() => es.onmessage?.({ data: JSON.stringify({ done: false }) }));
    expect(es.closed).toBe(false);
    act(() => es.onmessage?.({ data: JSON.stringify({ done: true }) }));
    expect(es.closed).toBe(true);

    await runBackoff();
    expect(getTicket).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(1);
  });
});

describe('useBuildStatus', () => {
  it('retries a failed ticket mint instead of failing the build', async () => {
    getBuildLogTicket.mockRejectedValueOnce(new Error('503')).mockResolvedValue('tk');
    const { result } = renderHook(() => useBuildStatus('req-1'));
    await flush();
    expect(result.current.status).toBe('building');

    await runBackoff();
    expect(result.current.status).toBe('building');
    expect(latest().url).toBe('/api/plugins/logs/req-1?ticket=tk');
  });

  it('marks the build failed once reconnects are exhausted', async () => {
    getBuildLogTicket.mockRejectedValue(new Error('503'));
    const { result } = renderHook(() => useBuildStatus('req-1'));
    await flush();
    for (let i = 1; i < BUILD_SSE_MAX_RETRIES; i++) {
      await runBackoff();
      expect(result.current.status).toBe('building');
    }
    await runBackoff();
    expect(getBuildLogTicket).toHaveBeenCalledTimes(BUILD_SSE_MAX_RETRIES + 1);
    expect(result.current.status).toBe('failed');
  });

  it('records events, completes, and closes the stream on COMPLETED', async () => {
    getBuildLogTicket.mockResolvedValue('tk');
    const { result } = renderHook(() => useBuildStatus('req-1'));
    await flush();
    const es = latest();
    act(() => es.onmessage?.({ data: JSON.stringify({ ts: '1', type: 'INFO', message: 'step' }) }));
    expect(es.closed).toBe(false);
    act(() => es.onmessage?.({ data: JSON.stringify({ ts: '2', type: 'COMPLETED', message: 'done' }) }));

    expect(result.current.status).toBe('completed');
    expect(result.current.events).toHaveLength(2);
    expect(result.current.lastEvent?.message).toBe('done');
    expect(invalidatePlugins).toHaveBeenCalled();
    expect(es.closed).toBe(true);
    await runBackoff();
    expect(MockEventSource.instances).toHaveLength(1);
  });

  it('fails and closes the stream on ERROR', async () => {
    getBuildLogTicket.mockResolvedValue('tk');
    const { result } = renderHook(() => useBuildStatus('req-1'));
    await flush();
    act(() => latest().onmessage?.({ data: JSON.stringify({ ts: '1', type: 'ERROR', message: 'boom' }) }));
    expect(result.current.status).toBe('failed');
    expect(latest().closed).toBe(true);
  });

  it('keeps building and the stream open on a non-final attempt ERROR', async () => {
    getBuildLogTicket.mockResolvedValue('tk');
    const { result } = renderHook(() => useBuildStatus('req-1'));
    await flush();
    const es = latest();
    act(() => es.onmessage?.({ data: JSON.stringify({ ts: '1', type: 'ERROR', message: 'try 1', data: { attemptsMade: 1, maxAttempts: 3 } }) }));
    expect(result.current.status).toBe('building');
    expect(es.closed).toBe(false);
    act(() => es.onmessage?.({ data: JSON.stringify({ ts: '2', type: 'ERROR', message: 'try 3', data: { attemptsMade: 3, maxAttempts: 3 } }) }));
    expect(result.current.status).toBe('failed');
    expect(es.closed).toBe(true);
  });

  it('honours an explicit final flag over the attempt counts (permanent failure before the budget)', async () => {
    getBuildLogTicket.mockResolvedValue('tk');
    const { result } = renderHook(() => useBuildStatus('req-1'));
    await flush();
    const es = latest();
    act(() => es.onmessage?.({ data: JSON.stringify({ ts: '1', type: 'ERROR', message: 'unrecoverable', data: { attemptsMade: 1, maxAttempts: 3, final: true } }) }));
    expect(result.current.status).toBe('failed');
    expect(es.closed).toBe(true);
  });

  it('stays idle without a request id', async () => {
    const { result } = renderHook(() => useBuildStatus(null));
    await flush();
    expect(result.current.status).toBe('idle');
    expect(getBuildLogTicket).not.toHaveBeenCalled();
  });
});
