/**
 * @jest-environment node
 */
// (The relay runs in the Next.js server, not the browser.)
// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Server-side error-report relay: forwards a sanitized report to the runtime
 * `ERROR_REPORT_URL` collector, is a clean no-op when that env is unset, drops
 * non-reports, and caps throughput (the endpoint is unauthenticated).
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '../pages/api/client-errors';
import { createRelayLimiter, cspReportsToClientErrors, relayClientError, sanitizeReport } from '../src/lib/error-report-relay';

const okFetch = () => jest.fn<AnyFn>(async () => new Response(null, { status: 202 })) as unknown as jest.Mock<AnyFn> & typeof fetch;

describe('error-report relay', () => {
  it('is a no-op when no collector is configured', async () => {
    const fetchImpl = okFetch();
    await expect(relayClientError({ message: 'boom' }, { endpoint: undefined, allow: () => true, fetchImpl })).resolves.toBe('disabled');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('forwards only known fields, truncated, to the collector', async () => {
    const fetchImpl = okFetch();
    const outcome = await relayClientError(
      { message: 'x'.repeat(5_000), name: 'Error', cookie: 'secret', stack: 42 },
      { endpoint: 'https://collector.test/r', allow: () => true, fetchImpl },
    );
    expect(outcome).toBe('forwarded');
    const [url, init] = (fetchImpl as jest.Mock<AnyFn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://collector.test/r');
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(['message', 'name']);
    expect(body.message).toHaveLength(2_000);
  });

  it('drops a body that is not a report', async () => {
    const fetchImpl = okFetch();
    expect(sanitizeReport(['nope'])).toBeNull();
    await expect(relayClientError({ foo: 'bar' }, { endpoint: 'https://c.test', allow: () => true, fetchImpl })).resolves.toBe('invalid');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never throws when the collector is down', async () => {
    const fetchImpl = jest.fn<AnyFn>(async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    await expect(relayClientError({ message: 'boom' }, { endpoint: 'https://c.test', allow: () => true, fetchImpl })).resolves.toBe('failed');
  });

  it('caps reports per window, then recovers in the next window', () => {
    let t = 0;
    const allow = createRelayLimiter(2, 1_000, () => t);
    expect([allow(), allow(), allow()]).toEqual([true, true, false]);
    t = 1_000;
    expect(allow()).toBe(true);
  });
});

describe('CSP violation reports', () => {
  it('turns a report-uri body (application/csp-report) into one CSPViolation, query stripped', () => {
    const raw = JSON.stringify({ 'csp-report': {
      'document-uri': 'https://app.example/invite/accept?token=secret',
      'violated-directive': 'script-src-elem',
      'effective-directive': 'script-src-elem',
      'blocked-uri': 'https://evil.example/x.js?k=1',
      'source-file': 'https://app.example/_next/static/chunks/a.js?v=2',
      'line-number': 7,
    } });
    expect(cspReportsToClientErrors(raw)).toEqual([{
      name: 'CSPViolation',
      message: 'script-src-elem blocked https://evil.example/x.js',
      stack: 'at https://app.example/_next/static/chunks/a.js:7',
      source: 'csp',
      url: 'https://app.example/invite/accept',
    }]);
  });

  it('turns a Reporting API batch (application/reports+json) into one report per csp-violation', () => {
    const raw = JSON.stringify([
      { type: 'csp-violation', url: 'https://app.example/x', body: { documentURL: 'https://app.example/x?code=1', effectiveDirective: 'script-src-elem', blockedURL: 'inline', disposition: 'enforce' } },
      { type: 'deprecation', body: { id: 'x' } },
      { type: 'csp-violation', body: { documentURL: 'https://app.example/y', effectiveDirective: 'img-src', blockedURL: 'data', disposition: 'report' } },
    ]);
    expect(cspReportsToClientErrors(raw).map((r) => [r.message, r.url])).toEqual([
      ['script-src-elem blocked inline', 'https://app.example/x'],
      ['img-src blocked data (report-only)', 'https://app.example/y'],
    ]);
  });

  it('caps a batch and yields nothing for an unparseable or foreign body', () => {
    const one = { type: 'csp-violation', body: { effectiveDirective: 'img-src', blockedURL: 'https://a.example/i.png' } };
    expect(cspReportsToClientErrors(JSON.stringify(Array(50).fill(one)))).toHaveLength(10);
    expect(cspReportsToClientErrors('{not json')).toEqual([]);
    expect(cspReportsToClientErrors(JSON.stringify({ message: 'hi' }))).toEqual([]);
    expect(cspReportsToClientErrors(JSON.stringify({ 'csp-report': { 'blocked-uri': 'x' } }))).toEqual([]);
  });
});

describe('/client-errors as the CSP report endpoint', () => {
  async function post(contentType: string, body: unknown): Promise<{ status: number; sent: unknown[] }> {
    const sent: unknown[] = [];
    const realFetch = global.fetch;
    process.env.ERROR_REPORT_URL = 'https://collector.test/r';
    global.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    let status = 0;
    const res = { setHeader: () => res, status: (s: number) => { status = s; return res; }, end: () => res } as unknown as NextApiResponse;
    try {
      await handler({ method: 'POST', headers: { 'content-type': contentType }, body } as unknown as NextApiRequest, res);
    } finally {
      global.fetch = realFetch;
      delete process.env.ERROR_REPORT_URL;
    }
    return { status, sent };
  }

  it('relays a report-uri violation (raw text body) as a CSPViolation', async () => {
    const { status, sent } = await post('application/csp-report', JSON.stringify({ 'csp-report': {
      'document-uri': 'https://app.example/login?next=/x', 'effective-directive': 'script-src-elem', 'blocked-uri': 'inline',
    } }));
    expect(status).toBe(204);
    expect(sent).toEqual([{ name: 'CSPViolation', message: 'script-src-elem blocked inline', source: 'csp', url: 'https://app.example/login' }]);
  });

  it('still relays an ordinary JSON error report unchanged', async () => {
    const { sent } = await post('application/json', { name: 'Error', message: 'boom' });
    expect(sent).toEqual([{ name: 'Error', message: 'boom' }]);
  });
});
