// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The account connector's reporting health: after events reach the platform,
 * the handler stamps LAST_EVENT_PARAMETER (SSM) with the time — at most once a
 * minute, best-effort — and the runner's health ping reads it back.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { _resetLastEventForTests, stampLastEvent } from '../src/health.js';

const send = jest.fn<(cmd: Record<string, unknown>) => Promise<unknown>>();
(globalThis as Record<string, unknown>).__ssmSend = send;

describe('stampLastEvent', () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({});
    _resetLastEventForTests();
    process.env.LAST_EVENT_PARAMETER = '/pipeline-builder/events-x/last-event';
  });

  it('writes the time to the parameter, at most once a minute', async () => {
    await stampLastEvent(Date.parse('2026-12-01T10:00:00Z'));
    await stampLastEvent(Date.parse('2026-12-01T10:00:30Z'));
    await stampLastEvent(Date.parse('2026-12-01T10:01:05Z'));
    expect(send.mock.calls.map(([c]) => [c.__type, c.Name, c.Value, c.Overwrite])).toEqual([
      ['PutParameter', '/pipeline-builder/events-x/last-event', '2026-12-01T10:00:00.000Z', true],
      ['PutParameter', '/pipeline-builder/events-x/last-event', '2026-12-01T10:01:05.000Z', true],
    ]);
  });

  it('does nothing without the parameter, and never throws', async () => {
    delete process.env.LAST_EVENT_PARAMETER;
    await stampLastEvent(Date.now());
    expect(send).not.toHaveBeenCalled();
    process.env.LAST_EVENT_PARAMETER = '/p';
    send.mockRejectedValue(new Error('AccessDenied'));
    await expect(stampLastEvent(Date.now())).resolves.toBeUndefined();
  });
});
