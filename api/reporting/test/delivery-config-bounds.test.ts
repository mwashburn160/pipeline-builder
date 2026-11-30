// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The delivery and PDF-probe knobs: read from the env, defaulted to the values
 * the code used to hard-code, and bounded so a typo cannot disable what they
 * guard (a 0 ms Slack budget, no in-app batching, a redelivery let through while
 * the first attempt still runs).
 */

import { afterEach, describe, expect, it } from '@jest/globals';
import { config } from '../src/config.js';

const KEYS = [
  'REPORT_DELIVERY_TIMEOUT_MS', 'REPORT_DELIVERY_IN_APP_CONCURRENCY', 'REPORT_DELIVERY_STALE_MS',
  'REPORT_EMAIL_STATUS_CACHE_MS', 'REPORT_PDF_AVAILABILITY_CACHE_MS',
];
afterEach(() => { for (const k of KEYS) delete process.env[k]; });

describe('delivery config', () => {
  it('defaults to the values the code used to hard-code', () => {
    expect(config.delivery).toMatchObject({ destinationTimeoutMs: 5_000, inAppConcurrency: 10, staleMs: 900_000, emailStatusCacheMs: 60_000 });
    expect(config.pdf.availabilityCacheMs).toBe(60_000);
  });

  it('reads each knob from its env var', () => {
    process.env.REPORT_DELIVERY_TIMEOUT_MS = '8000';
    process.env.REPORT_DELIVERY_IN_APP_CONCURRENCY = '25';
    process.env.REPORT_DELIVERY_STALE_MS = '1800000';
    process.env.REPORT_EMAIL_STATUS_CACHE_MS = '0';
    process.env.REPORT_PDF_AVAILABILITY_CACHE_MS = '5000';
    expect(config.delivery).toMatchObject({ destinationTimeoutMs: 8_000, inAppConcurrency: 25, staleMs: 1_800_000, emailStatusCacheMs: 0 });
    expect(config.pdf.availabilityCacheMs).toBe(5_000);
  });

  it('ignores garbage and clamps out-of-range values', () => {
    process.env.REPORT_DELIVERY_TIMEOUT_MS = 'slow';
    process.env.REPORT_DELIVERY_IN_APP_CONCURRENCY = '0';
    process.env.REPORT_DELIVERY_STALE_MS = '10';
    process.env.REPORT_EMAIL_STATUS_CACHE_MS = '-1';
    process.env.REPORT_PDF_AVAILABILITY_CACHE_MS = '-1';
    expect(config.delivery).toMatchObject({ destinationTimeoutMs: 5_000, inAppConcurrency: 1, staleMs: 60_000, emailStatusCacheMs: 0 });
    expect(config.pdf.availabilityCacheMs).toBe(0);
    process.env.REPORT_DELIVERY_IN_APP_CONCURRENCY = '5000';
    expect(config.delivery.inAppConcurrency).toBe(100);
  });
});
