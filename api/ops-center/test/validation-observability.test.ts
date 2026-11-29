// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The observability request-body schemas (moved from platform's
 * validation-body-schemas suite with utils/validation-observability.ts): the
 * lenient fields stay lenient (a non-boolean `enabled` is ignored, not refused).
 */

import { jest, describe, it, expect } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';

jest.unstable_mockModule('../src/config/index.js', () => mockConfig());

const obs = await import('../src/utils/validation-observability.js');

describe('alert destination schemas', () => {
  it('defaults a non-string target to empty and ignores a non-boolean enabled', () => {
    expect(obs.createAlertDestinationSchema.parse({ channel: 'in-app', label: 'x', target: 5, enabled: 'yes' }))
      .toEqual({ channel: 'in-app', label: 'x', target: '', enabled: undefined });
  });

  it('refuses an unknown channel and a bad severity', () => {
    expect(obs.createAlertDestinationSchema.safeParse({ channel: 'fax', label: 'x' }).success).toBe(false);
    expect(obs.updateAlertDestinationSchema.safeParse({ minSeverity: 'info' }).success).toBe(false);
  });
});

describe('dashboard schemas', () => {
  it('accepts a null description, ignores a non-object layout and keeps panel extras only when typed', () => {
    const parsed = obs.updateDashboardSchema.parse({
      description: null,
      layoutJson: 'nope',
      panels: [{ queryKey: 'k', title: 't', groupBy: 3, format: 'bytes', position: 'x' }],
    });
    expect(parsed.description).toBeNull();
    expect(parsed.layoutJson).toBeUndefined();
    expect(parsed.panels?.[0]).toEqual({ queryKey: 'k', title: 't', groupBy: null, format: 'bytes', position: undefined });
  });

  it('refuses an empty name, an unknown visibility and a panel span out of range', () => {
    expect(obs.createDashboardSchema.safeParse({ name: '' }).success).toBe(false);
    expect(obs.createDashboardSchema.safeParse({ name: 'd', visibility: 'world' }).success).toBe(false);
    expect(obs.createDashboardSchema.safeParse({ name: 'd', panels: [{ queryKey: 'k', title: 't', span: 13 }] }).success).toBe(false);
  });

  // layoutJson is stored verbatim and fed to every viewer's grid: an object must
  // be the `{ [panelKey]: {x, y, w, h, minW?, minH?} }` map, nothing else.
  it('accepts a well-formed layout and refuses arbitrary objects stored as one', () => {
    const ok = obs.updateDashboardSchema.parse({ layoutJson: { a: { x: 0, y: 1, w: 6, h: 2 }, b: { x: 6, y: 1, w: 6, h: 2, minW: 2 } } });
    expect(ok.layoutJson).toEqual({ a: { x: 0, y: 1, w: 6, h: 2 }, b: { x: 6, y: 1, w: 6, h: 2, minW: 2 } });
    expect(obs.updateDashboardSchema.safeParse({ layoutJson: { a: { x: 'left', y: 0, w: 1, h: 1 } } }).success).toBe(false);
    expect(obs.updateDashboardSchema.safeParse({ layoutJson: { a: { x: 0, y: 0, w: 1, h: 1, html: '<b>' } } }).success).toBe(false);
    expect(obs.updateDashboardSchema.safeParse({ layoutJson: { a: { nested: { deep: true } } } }).success).toBe(false);
    expect(obs.updateDashboardSchema.safeParse({ layoutJson: { a: { x: -1, y: 0, w: 1, h: 1 } } }).success).toBe(false);
    const huge = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`p${i}`, { x: 0, y: i, w: 1, h: 1 }]));
    expect(obs.updateDashboardSchema.safeParse({ layoutJson: huge }).success).toBe(false);
  });
});


describe('alert rule schemas', () => {
  // The PromQL rewriter splices into the expression once per selector, so an
  // unbounded expr is quadratic work on the request thread.
  it('caps the expression and the free-text fields', () => {
    const base = { name: 'n', expr: 'up', summary: 's' };
    expect(obs.createAlertRuleSchema.safeParse(base).success).toBe(true);
    expect(obs.createAlertRuleSchema.safeParse({ ...base, expr: 'up+'.repeat(2000) }).success).toBe(false);
    expect(obs.updateAlertRuleSchema.safeParse({ expr: 'up+'.repeat(2000) }).success).toBe(false);
    expect(obs.createAlertRuleSchema.safeParse({ ...base, forDuration: '1m'.repeat(100) }).success).toBe(false);
  });
});
