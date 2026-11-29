// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * useOwnQuota re-reads the quota when an operation settles. Reads are not
 * ordered on the wire: the read started when the surface opened must not land
 * after the post-operation one and put the pre-spend "N left" back on screen.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook } from '@testing-library/react';

const getOwnQuotas = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { getOwnQuotas: () => getOwnQuotas() } }));

import { useOwnQuota } from '../src/hooks/useOwnQuota';

const left = (remaining: number) => ({ data: { quota: { tier: 'pro', quotas: { cpuCredits: { remaining } } } } });

describe('useOwnQuota read ordering', () => {
  it('keeps the newest read when an older one answers last', async () => {
    const answers: Array<(v: unknown) => void> = [];
    getOwnQuotas.mockImplementation(() => new Promise((r) => { answers.push(r); }));
    const { result, rerender } = renderHook(({ busy }) => useOwnQuota('cpuCredits', busy), { initialProps: { busy: true } });
    // The operation settles: a second read goes out while the first is pending.
    rerender({ busy: false });
    expect(answers).toHaveLength(2);

    await act(async () => { answers[1]!(left(3)); });
    await act(async () => { answers[0]!(left(10)); });
    expect((result.current.quota?.summary as unknown as { remaining: number }).remaining).toBe(3);
  });
});
