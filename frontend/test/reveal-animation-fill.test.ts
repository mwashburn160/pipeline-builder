// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CSS entrance reveals (`.reveal`, `.reveal-on-view`) must not FILL
 * FORWARDS.
 *
 * An animation that fills forwards on `transform` keeps its element a
 * containing block for `position: fixed` descendants after it ends — even when
 * the final keyframe is `transform: none`. Table rows reveal this way, and a
 * row's actions menu (RowActionsMenu) is `position: fixed` off its trigger's
 * rect: trapped in the row, it rendered clipped inside the table's scroll box
 * and could not be opened. `backwards` holds the hidden first frame through the
 * stagger delay and leaves nothing behind once the reveal is done.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from '@jest/globals';

const css = readFileSync(resolve(__dirname, '../src/styles/globals.css'), 'utf8');

/** The `animation:` declarations of every rule whose selector names `cls`. */
function animationsOf(cls: string): string[] {
  const out: string[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rule.exec(css); m; m = rule.exec(css)) {
    if (!m[1]!.split(',').some((sel) => new RegExp(`\\.${cls}(?![\\w-])`).test(sel))) continue;
    for (const decl of m[2]!.split(';')) {
      if (/^\s*animation\s*:/.test(decl)) out.push(decl.trim());
    }
  }
  return out;
}

describe('reveal animations', () => {
  it.each(['reveal', 'reveal-on-view'])('.%s fills backwards only', (cls) => {
    const decls = animationsOf(cls);
    expect(decls.length).toBeGreaterThan(0);
    for (const decl of decls) {
      expect(decl).toMatch(/\bbackwards\b/);
      expect(decl).not.toMatch(/\b(both|forwards)\b/);
    }
  });
});
