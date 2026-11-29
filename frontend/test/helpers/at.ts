// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Indexed reads for assertions, under `noUncheckedIndexedAccess`.
 *
 * `calls[0].path` no longer type-checks: `calls[0]` may be `undefined`. A test
 * that reads an element it expects to exist should say so — and fail with a
 * message naming what was missing, not a `TypeError` on `undefined`.
 *
 *   at(calls, 0).path
 *   at(fn.mock.calls, 1)[0]        // second call's first argument
 *   key(record, 'acme').status
 */

/** The element at `index` (negative counts from the end); throws if there is none. */
export function at<T>(items: readonly T[], index: number, what = 'element'): T {
  const value = items.at(index);
  if (value === undefined) {
    throw new Error(`expected ${what} at index ${index}, but there ${items.length === 1 ? 'is' : 'are'} only ${items.length}`);
  }
  return value;
}

/** The value under `name`; throws if the key is absent. */
export function key<T>(record: Readonly<Record<string, T>>, name: string): T {
  const value = record[name];
  if (value === undefined) {
    throw new Error(`expected key "${name}", got [${Object.keys(record).join(', ')}]`);
  }
  return value;
}
