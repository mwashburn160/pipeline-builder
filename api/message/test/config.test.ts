// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The REAL config module: the retry budgets and the export cap are read from
 * their env vars, defaulted, and clamped (garbage falls back to the default).
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

const VARS = [
  'SUPPORT_INCIDENT_CONSUME_ATTEMPTS',
  'MESSAGE_SUPPORT_EXPORT_MAX_CASES',
  'MESSAGE_ATTACHMENT_DELETE_ATTEMPTS',
  'MESSAGE_ATTACHMENT_DELETE_RETRY_DELAY_MS',
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  jest.resetModules();
  for (const k of VARS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of VARS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('message config', () => {
  it('ships the defaults', async () => {
    const { config } = await import('../src/config.js');
    expect(config.support.incidentConsumeAttempts).toBe(3);
    expect(config.support.caseExportMax).toBe(5000);
    expect(config.attachments.deleteAttempts).toBe(3);
    expect(config.attachments.deleteRetryDelayMs).toBe(250);
  });

  it('reads each env var', async () => {
    process.env.SUPPORT_INCIDENT_CONSUME_ATTEMPTS = '5';
    process.env.MESSAGE_SUPPORT_EXPORT_MAX_CASES = '20000';
    process.env.MESSAGE_ATTACHMENT_DELETE_ATTEMPTS = '4';
    process.env.MESSAGE_ATTACHMENT_DELETE_RETRY_DELAY_MS = '0';
    const { config } = await import('../src/config.js');
    expect(config.support.incidentConsumeAttempts).toBe(5);
    expect(config.support.caseExportMax).toBe(20000);
    expect(config.attachments.deleteAttempts).toBe(4);
    expect(config.attachments.deleteRetryDelayMs).toBe(0);
  });

  it('rejects garbage to the default and clamps out-of-range values', async () => {
    process.env.SUPPORT_INCIDENT_CONSUME_ATTEMPTS = '50';
    process.env.MESSAGE_SUPPORT_EXPORT_MAX_CASES = 'lots';
    process.env.MESSAGE_ATTACHMENT_DELETE_ATTEMPTS = '0';
    process.env.MESSAGE_ATTACHMENT_DELETE_RETRY_DELAY_MS = '999999';
    const { config } = await import('../src/config.js');
    expect(config.support.incidentConsumeAttempts).toBe(10);
    expect(config.support.caseExportMax).toBe(5000);
    expect(config.attachments.deleteAttempts).toBe(1);
    expect(config.attachments.deleteRetryDelayMs).toBe(10_000);
  });
});
