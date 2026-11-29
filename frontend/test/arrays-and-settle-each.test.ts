// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The small list helpers that stand in for unchecked index reads. */

import { describe, it, expect } from '@jest/globals';
import { cyclic, soleEntry, swapAt, updateAt } from '../src/lib/arrays';
import { settleEach } from '../src/lib/settle-each';

describe('arrays', () => {
  it('cyclic wraps round the list', () => {
    expect([0, 1, 2, 3].map((n) => cyclic(['a', 'b', 'c'], n))).toEqual(['a', 'b', 'c', 'a']);
  });

  it('soleEntry is the entry of a one-entry list only', () => {
    expect(soleEntry(['x'])).toBe('x');
    expect(soleEntry([])).toBeUndefined();
    expect(soleEntry(['x', 'y'])).toBeUndefined();
  });

  it('updateAt changes one entry and leaves an out-of-range index alone', () => {
    const items = [1, 2, 3];
    expect(updateAt(items, 1, (n) => n * 10)).toEqual([1, 20, 3]);
    expect(updateAt(items, 5, (n) => n * 10)).toEqual([1, 2, 3]);
    expect(items).toEqual([1, 2, 3]);
  });

  it('swapAt swaps two entries and leaves an out-of-range pair alone', () => {
    expect(swapAt(['a', 'b', 'c'], 0, 2)).toEqual(['c', 'b', 'a']);
    expect(swapAt(['a', 'b'], 0, 2)).toEqual(['a', 'b']);
  });
});

describe('settleEach', () => {
  it('pairs each item with how its call settled, in input order', async () => {
    const results = await settleEach(['ok', 'bad', 'ok2'], async (id) => {
      if (id === 'bad') throw new Error('nope');
      return id.toUpperCase();
    });
    expect(results.map(({ item, result }) => [item, result.status])).toEqual([
      ['ok', 'fulfilled'], ['bad', 'rejected'], ['ok2', 'fulfilled'],
    ]);
    expect(results[0]?.result).toEqual({ status: 'fulfilled', value: 'OK' });
    expect(results[1]?.result).toEqual({ status: 'rejected', reason: new Error('nope') });
  });
});
