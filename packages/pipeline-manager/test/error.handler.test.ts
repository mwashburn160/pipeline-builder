// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, jest, afterEach } from '@jest/globals';

import { ValidationError, NetworkError, handleError, reportError, ERROR_CODES } from '../src/utils/error-handler.js';

describe('ValidationError', () => {
  it('should create error with message', () => {
    const err = new ValidationError('Invalid value');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('ValidationError');
    expect(err.message).toBe('Invalid value');
  });

  it('should store all optional fields', () => {
    const err = new ValidationError('bad field', 'email', 'not-email', 'format', 'user@example.com');
    expect(err.field).toBe('email');
    expect(err.value).toBe('not-email');
    expect(err.rule).toBe('format');
    expect(err.expected).toBe('user@example.com');
  });

  it('should leave optional fields undefined when not provided', () => {
    const err = new ValidationError('oops');
    expect(err.field).toBeUndefined();
    expect(err.value).toBeUndefined();
    expect(err.rule).toBeUndefined();
    expect(err.expected).toBeUndefined();
  });
});

describe('NetworkError', () => {
  it('should create error with message', () => {
    const err = new NetworkError('Connection refused');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('NetworkError');
    expect(err.message).toBe('Connection refused');
  });

  it('should store all optional fields', () => {
    const cause = new Error('ECONNREFUSED');
    const err = new NetworkError('timeout', 'https://api.example.com', cause, 5000, true, false);
    expect(err.url).toBe('https://api.example.com');
    expect(err.cause).toBe(cause);
    expect(err.timeout).toBe(5000);
    expect(err.requestMade).toBe(true);
    expect(err.responseReceived).toBe(false);
  });

  it('should default requestMade to true and responseReceived to false', () => {
    const err = new NetworkError('error');
    expect(err.requestMade).toBe(true);
    expect(err.responseReceived).toBe(false);
  });
});

describe('handleError — standard exit codes', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  // Run handleError and capture the code it exits with (process.exit is mocked to
  // throw a sentinel so the test process survives; console.error is silenced).
  function exitCodeFor(err: unknown, fallback: number = ERROR_CODES.API_REQUEST): number {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(process, 'exit').mockImplementation(((c?: number) => { throw new Error(`__exit__${c}`); }) as never);
    try {
      handleError(err, fallback as never);
    } catch (e) {
      const m = (e as Error).message.match(/^__exit__(\d+)$/);
      if (m) return Number(m[1]);
    }
    throw new Error('handleError did not exit');
  }

  const axios = (status?: number) => ({ isAxiosError: true, ...(status ? { response: { status } } : {}) });
  const sysErr = (code: string) => Object.assign(new Error(code), { code });

  it('typed CLI errors → their canonical code', () => {
    expect(exitCodeFor(new ValidationError('bad'))).toBe(ERROR_CODES.VALIDATION); // 2
    expect(exitCodeFor(new NetworkError('down'))).toBe(ERROR_CODES.NETWORK); // 7
    expect(exitCodeFor(new NetworkError('slow', undefined, undefined, 5000))).toBe(ERROR_CODES.TIMEOUT); // 10
  });

  it('HTTP status → code', () => {
    expect(exitCodeFor(axios(400))).toBe(ERROR_CODES.VALIDATION); // 2
    expect(exitCodeFor(axios(401))).toBe(ERROR_CODES.AUTHENTICATION); // 4
    expect(exitCodeFor(axios(403))).toBe(ERROR_CODES.AUTHORIZATION); // 5
    expect(exitCodeFor(axios(404))).toBe(ERROR_CODES.NOT_FOUND); // 6
    expect(exitCodeFor(axios(426))).toBe(ERROR_CODES.CONFIGURATION); // 8 (CLIENT_UPGRADE_REQUIRED: run --upgrade)
    expect(exitCodeFor(axios(504))).toBe(ERROR_CODES.TIMEOUT); // 10
    expect(exitCodeFor(axios(500))).toBe(ERROR_CODES.API_REQUEST); // 3
    expect(exitCodeFor(axios())).toBe(ERROR_CODES.NETWORK); // 7 (no response = never reached server)
  });

  it('Node system errors → FILE_SYSTEM / NETWORK / TIMEOUT', () => {
    expect(exitCodeFor(sysErr('ENOENT'))).toBe(ERROR_CODES.FILE_SYSTEM); // 9
    expect(exitCodeFor(sysErr('EACCES'))).toBe(ERROR_CODES.FILE_SYSTEM); // 9
    expect(exitCodeFor(sysErr('ECONNREFUSED'))).toBe(ERROR_CODES.NETWORK); // 7
    expect(exitCodeFor(sysErr('ETIMEDOUT'))).toBe(ERROR_CODES.TIMEOUT); // 10
  });

  it('unclassifiable errors fall back to the caller-supplied code', () => {
    expect(exitCodeFor(new Error('boom'), ERROR_CODES.API_REQUEST)).toBe(ERROR_CODES.API_REQUEST); // 3
    expect(exitCodeFor(new Error('boom'), ERROR_CODES.GENERAL)).toBe(ERROR_CODES.GENERAL); // 1
  });

  it('a 429 QUOTA_EXCEEDED suggests the upgrade link, never "wait a moment"; a plain 429 keeps rate-limit wording', () => {
    const lines: string[] = [];
    jest.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    jest.spyOn(process, 'exit').mockImplementation(((c?: number) => { throw new Error(`__exit__${c}`); }) as never);
    const run = (data: unknown) => {
      lines.length = 0;
      try { handleError(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 429, data } }), ERROR_CODES.API_REQUEST); } catch { /* exit sentinel */ }
      return lines.join('\n');
    };
    const quota = run({ code: 'QUOTA_EXCEEDED', details: { quotaType: 'apiCalls' } });
    expect(quota).toContain('Retrying will not help until the quota resets');
    expect(quota).not.toContain('Rate limit exceeded');
    expect(run({ message: 'slow down' })).toContain('Rate limit exceeded - wait a moment before retrying');
  });
});

describe('reportError — print without exiting (the audits\' own exit-code contract)', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('prints and RETURNS the standard code; never exits, never throws', () => {
    const errors: string[] = [];
    jest.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exited'); }) as never);
    expect(reportError(new ValidationError('bad --org'), ERROR_CODES.API_REQUEST)).toBe(ERROR_CODES.VALIDATION);
    expect(exit).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('bad --org');
  });

  it('handleError with exit:false still rethrows (which is why the audits use reportError)', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('boom');
    expect(() => handleError(err, ERROR_CODES.GENERAL, { exit: false })).toThrow(err);
  });
});

describe('reportError — credential redaction in the printed API response', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('masks credentials at any depth and in any key casing, keeping the rest', () => {
    const errors: string[] = [];
    jest.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
    const data = {
      message: 'refused',
      data: { accessToken: 'tok-ACCESS-1234567890', refreshToken: 'tok-REFRESH-0987654321', items: [{ apiKey: 'tok-KEY-55555' }] },
      Password: 'tok-PW-hunter2',
    };
    reportError(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 400, data } }), ERROR_CODES.API_REQUEST);
    const out = errors.join('\n');
    expect(out).not.toMatch(/tok-/);
    expect(out).toContain('refused');
    expect(out).toContain('[REDACTED]');
  });
});

describe('reportError — credential redaction in the printed URL', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  // The URL axios reports is RELATIVE to the base URL (`config.url`); it used to
  // fail `new URL()` and print verbatim, query-string credential included.
  it('masks query credentials (any casing) in a relative URL and strips userinfo from an absolute one', () => {
    const errors: string[] = [];
    jest.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
    reportError(Object.assign(new Error('x'), { isAxiosError: true, config: { url: '/api/things?Token=tok-Q-1&page=2' }, response: { status: 400 } }), ERROR_CODES.API_REQUEST);
    reportError(new NetworkError('down', 'https://alice:tok-PW-2@pb.example.com/api?apiKey=tok-K-3'), ERROR_CODES.NETWORK);
    const urls = errors.filter((l) => l.includes('URL:')).join('\n');
    expect(urls).not.toMatch(/tok-/);
    expect(urls).toContain('/api/things?Token=%5BREDACTED%5D&page=2');
    expect(urls).toContain('https://pb.example.com/api?apiKey=%5BREDACTED%5D');
  });
});
