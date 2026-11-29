// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** A list known to hold at least one entry (a palette, a dash pattern set). */
export type NonEmpty<T> = readonly [T, ...T[]];

/**
 * The entry for position `n`, wrapping round the list — series colours, tile
 * palettes. `n` is any non-negative integer.
 */
export function cyclic<T>(items: NonEmpty<T>, n: number): T {
  // `n % length` is always in range; the fallback only satisfies the index type.
  return items[n % items.length] ?? items[0];
}

/** The single entry of a one-entry list; `undefined` for an empty or longer one. */
export function soleEntry<T>(items: readonly T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

/** A copy with the entry at `index` replaced by `change(entry)`; an unchanged copy when there is none. */
export function updateAt<T>(items: readonly T[], index: number, change: (item: T) => T): T[] {
  const next = [...items];
  const current = items[index];
  if (current !== undefined) next[index] = change(current);
  return next;
}

/** A copy with the entries at `i` and `j` swapped; an unchanged copy when either is missing. */
export function swapAt<T>(items: readonly T[], i: number, j: number): T[] {
  const next = [...items];
  const a = items[i];
  const b = items[j];
  if (a !== undefined && b !== undefined) {
    next[i] = b;
    next[j] = a;
  }
  return next;
}
