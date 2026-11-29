// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** One line of a unified diff. */
export interface DiffLine {
  op: 'same' | 'add' | 'del';
  text: string;
}

/** Above this many lines per side the LCS table gets expensive; fall back to "all removed, all added". */
const MAX_LINES = 2000;

/**
 * A minimal line diff (longest common subsequence) for review views — e.g. the
 * Dockerfile of a plugin version against the previous approved one. `null`
 * sides are treated as empty.
 */
export function diffLines(previous: string | null, current: string | null): DiffLine[] {
  const a = previous ? previous.split('\n') : [];
  const b = current ? current.split('\n') : [];
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return [...a.map((text) => ({ op: 'del' as const, text })), ...b.map((text) => ({ op: 'add' as const, text }))];
  }
  // lcs(i, j) = LCS length of a[i..] and b[j..]; an empty suffix (either
  // index at its end) has none, which is what a read past the table gives.
  const width = b.length + 1;
  const table = new Array<number>((a.length + 1) * width).fill(0);
  const lcs = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (;;) {
    const del = a[i];
    const add = b[j];
    if (del !== undefined && add !== undefined && del === add) { out.push({ op: 'same', text: del }); i += 1; j += 1; }
    else if (del !== undefined && (add === undefined || lcs(i + 1, j) >= lcs(i, j + 1))) { out.push({ op: 'del', text: del }); i += 1; }
    else if (add !== undefined) { out.push({ op: 'add', text: add }); j += 1; }
    else { break; }
  }
  return out;
}
