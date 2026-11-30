// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, jest, afterEach } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import {
  ENABLE_DEPLOY_RECHECK_LIMIT_MS, ENABLE_DEPLOY_RECHECK_MS, useRecheckWhileEnabling,
} from '../src/components/pipeline/EnableDeploysInAws';

afterEach(() => { jest.useRealTimers(); });

describe('useRecheckWhileEnabling', () => {
  it('a new wait after a timed-out one polls again instead of starting stopped', async () => {
    jest.useFakeTimers();
    let reads = 0;
    const refetch = () => { reads += 1; };
    const { result, rerender } = renderHook(({ waiting }) => useRecheckWhileEnabling(waiting, refetch), {
      initialProps: { waiting: true },
    });
    // The first wait times out.
    await act(async () => { await jest.advanceTimersByTimeAsync(ENABLE_DEPLOY_RECHECK_LIMIT_MS); });
    expect(result.current.stopped).toBe(true);
    // That runner reports deploys (the wait ends), then another one is opened.
    rerender({ waiting: false });
    rerender({ waiting: true });
    expect(result.current.stopped).toBe(false);
    const before = reads;
    await act(async () => { await jest.advanceTimersByTimeAsync(ENABLE_DEPLOY_RECHECK_MS); });
    expect(reads).toBe(before + 1);
  });
});
