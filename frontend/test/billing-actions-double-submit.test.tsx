// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Billing writes are money: a double click must reach the provider ONCE.
 *
 * The loading flags these hooks used were React state, which does not exist
 * until the next render — so two clicks in the same frame each started a
 * request (two subscriptions, two Checkout sessions, two add-on purchases).
 * `useMutation`'s synchronous lock is what closes that.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import type { Subscription } from '../src/types';
import { useBillingActions } from '../src/components/billing/useBillingActions';
import { useAddonChange } from '../src/components/billing/useAddonChange';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/billing', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/lib/api-cache', () => ({
  __esModule: true,
  invalidate: { subscription: jest.fn() },
  queries: { subscription: jest.fn() },
}));

const createSubscription = jest.fn<AnyFn>();
const changeSubscription = jest.fn<AnyFn>();
const reactivateSubscription = jest.fn<AnyFn>();
const cancelSubscription = jest.fn<AnyFn>();
const createBillingPortalSession = jest.fn<AnyFn>();
const addAddon = jest.fn<AnyFn>();
const previewAddon = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual<typeof import('../src/lib/api')>('../src/lib/api');
  return {
    __esModule: true,
    ApiError: actual.ApiError,
    default: {
      createSubscription: (...a: unknown[]) => createSubscription(...a),
      changeSubscription: (...a: unknown[]) => changeSubscription(...a),
      reactivateSubscription: (...a: unknown[]) => reactivateSubscription(...a),
      cancelSubscription: (...a: unknown[]) => cancelSubscription(...a),
      createBillingPortalSession: (...a: unknown[]) => createBillingPortalSession(...a),
      addAddon: (...a: unknown[]) => addAddon(...a),
      previewAddon: (...a: unknown[]) => previewAddon(...a),
    },
  };
});

const SUB = { id: 's1', addons: [] } as unknown as Subscription;
const FREE_PLAN = { id: 'free', prices: { monthly: 0, annual: 0 } };

/** A promise the test settles by hand, so both clicks land while it is open. */
function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function renderActions(subscription: Subscription | null) {
  return renderHook(() => useBillingActions({
    subscription,
    plans: [FREE_PLAN] as never,
    bundles: [],
    billingInterval: 'monthly',
    billingProvider: 'stripe',
    onReload: jest.fn(),
    changeTab: jest.fn(),
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('billing writes are single-flight', () => {
  it('subscribing twice in one frame creates one subscription', async () => {
    const d = deferred();
    createSubscription.mockReturnValue(d.promise);
    const { result } = renderActions(null);
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.doSubscribe('free'); b = result.current.doSubscribe('free'); });
    expect(result.current.actionLoading).toBe(true);
    await act(async () => { d.resolve({ success: true }); await a; await b; });
    expect(createSubscription).toHaveBeenCalledTimes(1);
    expect(result.current.actionLoading).toBe(false);
  });

  it('reactivating twice in one frame sends one request', async () => {
    const d = deferred();
    reactivateSubscription.mockReturnValue(d.promise);
    const { result } = renderActions(SUB);
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.handleReactivate(); b = result.current.handleReactivate(); });
    await act(async () => { d.resolve({ success: true }); await a; await b; });
    expect(reactivateSubscription).toHaveBeenCalledTimes(1);
  });

  it('opening the payment portal twice starts one session', async () => {
    const d = deferred();
    createBillingPortalSession.mockReturnValue(d.promise);
    const { result } = renderActions(SUB);
    act(() => { void result.current.openBillingPortal(); void result.current.openBillingPortal(); });
    expect(result.current.portalLoading).toBe(true);
    await act(async () => { d.resolve({ success: false }); await Promise.resolve(); });
    expect(createBillingPortalSession).toHaveBeenCalledTimes(1);
  });

  it('confirming an add-on twice in one frame buys it once', async () => {
    previewAddon.mockResolvedValue({ success: true, data: {} });
    const d = deferred();
    addAddon.mockReturnValue(d.promise);
    const { result } = renderHook(() => useAddonChange(SUB, jest.fn<() => void>()));
    await act(async () => { await result.current.requestAddonChange('b1', 'Pack', 2); });
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.confirmAddonChange(); b = result.current.confirmAddonChange(); });
    expect(result.current.committing).toBe(true);
    await act(async () => { d.resolve({ success: true }); await a; await b; });
    expect(addAddon).toHaveBeenCalledTimes(1);
    expect(result.current.committing).toBe(false);
  });
});
