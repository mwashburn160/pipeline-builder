// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** `resolveWindow` — the Logs API time-window parser. */

import { jest, describe, it, expect } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
jest.unstable_mockModule('../src/observability/loki-client.js', () => ({}));
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ observability: { logRetentionHours: 168 } }));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: jest.fn() }));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => ({
  ensureAuthenticated: jest.fn(),
  withController: (_l: string, fn: unknown) => fn,
}));

const { resolveWindow } = await import('../src/observability/log-controller.js');

const RETENTION_MS = 168 * 60 * 60 * 1000;

describe('resolveWindow', () => {
  it('clamps a preset wider than retention, exactly as it clamps an absolute window', () => {
    // 168 h retention: the 30d preset asks for four times what Loki keeps.
    const w = resolveWindow({ range: '30d' });
    if ('error' in w) throw new Error(w.error);
    expect(w.clamped).toBe(true);
    expect(w.endMs - w.startMs).toBe(RETENTION_MS);
  });

  it('leaves a preset inside retention unclamped', () => {
    const w = resolveWindow({ range: '7d' });
    if ('error' in w) throw new Error(w.error);
    expect(w).toMatchObject({ clamped: false });
    expect(w.endMs - w.startMs).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('clamps an absolute window wider than retention', () => {
    const to = Date.now();
    const w = resolveWindow({ from: String(to - 2 * RETENTION_MS), to: String(to) });
    expect(w).toEqual({ startMs: to - RETENTION_MS, endMs: to, clamped: true });
  });

  it('accepts a preset range', () => {
    const w = resolveWindow({ range: '1h' });
    expect('error' in w).toBe(false);
  });

  it.each(['constructor', '__proto__', 'toString', 'valueOf'])(
    'rejects inherited Object.prototype name %p as an invalid range (not a NaN window)', (range) => {
      expect(resolveWindow({ range })).toEqual({ error: expect.stringMatching(/^Invalid range/) });
    },
  );
});
