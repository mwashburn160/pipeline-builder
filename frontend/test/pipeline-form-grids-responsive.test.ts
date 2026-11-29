// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline / deployments / build-queue / toolchain forms open full-screen on
 * a phone: a multi-column field grid there must stack (`grid-cols-1
 * sm:grid-cols-N`), or two inputs squeeze into ~160px each.
 */

import { describe, it, expect } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const ROOTS = ['pipeline', 'deployments', 'build-queue', 'toolchain'].map((d) => join(__dirname, '..', 'src', 'components', d));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });
}

describe('form grids stack on a phone', () => {
  it('no className uses a fixed grid-cols-N (N > 1) with no breakpoint', () => {
    const offenders: string[] = [];
    for (const f of ROOTS.flatMap(files)) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        for (const m of line.matchAll(/className=["'`{]([^"'`}]*)/g)) {
          const classes = m[1]!.split(/\s+/);
          // A grid that already changes at a breakpoint (stat tiles: 2 → 4) chose its phone layout.
          const responsive = classes.some((c) => /^(sm|md|lg):grid-cols-/.test(c));
          if (classes.some((c) => /^grid-cols-[2-9]$/.test(c)) && !responsive) {
            offenders.push(`${f.split('/src/')[1]}:${i + 1}`);
          }
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
