// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** One input of a {@link settleEach} batch with how its call settled. */
export interface SettledItem<T, R> {
  item: T;
  result: PromiseSettledResult<R>;
}

/**
 * `Promise.allSettled(items.map(run))`, with each result kept beside the item
 * it came from — so a batch writer reports a failure against its input without
 * re-indexing a parallel array. Order follows `items`.
 */
export function settleEach<T, P extends Promise<unknown>>(
  items: readonly T[],
  run: (item: T) => P,
): Promise<Array<SettledItem<T, Awaited<P>>>> {
  return Promise.all(items.map(async (item): Promise<SettledItem<T, Awaited<P>>> => {
    try {
      return { item, result: { status: 'fulfilled', value: await run(item) } };
    } catch (reason) {
      return { item, result: { status: 'rejected', reason } };
    }
  }));
}
