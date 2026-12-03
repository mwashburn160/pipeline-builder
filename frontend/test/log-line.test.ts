// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A stored log line is the service's whole JSON record (Alloy no longer
 * reduces it to the message), so the viewer reads the message out of it and
 * shows every other key as a field — the reason fields first.
 */
import { describe, it, expect } from '@jest/globals';
import { parseLogLine } from '../src/lib/log-line';

describe('parseLogLine', () => {
  it('reads the message and lists every other key, reason fields first', () => {
    const line = JSON.stringify({
      level: 'warn', message: 'Billing reconcile attempt failed', service: 'platform',
      orgId: 'o1', planId: 'pro', error: 'Billing service returned 409', status: 409,
      code: 'DUPLICATE_ENTRY', requestId: 'req-1', timestamp: '2026-12-02T23:12:49.486Z',
    });
    const parsed = parseLogLine(line);
    expect(parsed.message).toBe('Billing reconcile attempt failed');
    expect(parsed.fields.map(([k]) => k)).toEqual([
      'error', 'status', 'code', 'requestId', 'level', 'orgId', 'planId', 'service', 'timestamp',
    ]);
    expect(Object.fromEntries(parsed.fields)).toMatchObject({ status: '409', error: 'Billing service returned 409' });
  });

  it('shows nested values as compact JSON, and null/booleans as text', () => {
    const parsed = parseLogLine(JSON.stringify({ message: 'm', details: { a: 1, b: [2, 3] }, ok: false, gone: null }));
    expect(Object.fromEntries(parsed.fields)).toEqual({ details: '{"a":1,"b":[2,3]}', ok: 'false', gone: 'null' });
  });

  it('leaves a plain-text line exactly as it is, with no fields', () => {
    expect(parseLogLine('10.0.0.1 - - "GET /health HTTP/1.1" 200')).toEqual({ message: '10.0.0.1 - - "GET /health HTTP/1.1" 200', fields: [] });
  });

  it('treats JSON that is not an object as plain text', () => {
    expect(parseLogLine('[1,2]')).toEqual({ message: '[1,2]', fields: [] });
    expect(parseLogLine('"quoted"')).toEqual({ message: '"quoted"', fields: [] });
  });

  it('keeps the whole line as the message when the record has no string message', () => {
    const line = JSON.stringify({ msg: 'other shape', level: 'info' });
    const parsed = parseLogLine(line);
    expect(parsed.message).toBe(line);
    expect(parsed.fields.map(([k]) => k)).toEqual(['level', 'msg']);
  });
});
