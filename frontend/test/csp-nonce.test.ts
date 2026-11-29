/**
 * @jest-environment node
 */
// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The nonce-based Content-Security-Policy (src/lib/csp.ts, proxy.ts).
 *
 * Properties under test: scripts are allowed by a fresh per-request nonce and
 * never by `'unsafe-inline'`; `'unsafe-eval'` appears only in development; the
 * proxy sends the SAME nonce to the browser (CSP header) and to the renderer
 * (`x-nonce` request header), overwriting any client-sent value; and the
 * renderer-side reader refuses anything that is not base64.
 */
import { describe, it, expect } from '@jest/globals';
import { NextRequest } from 'next/server';
import { buildContentSecurityPolicy, generateNonce, requestNonce, NONCE_HEADER, REPORTING_ENDPOINTS } from '../src/lib/csp';
import { proxy, config } from '../proxy';
import { at } from './helpers/at';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nextConfig = require('../next.config.js') as { headers: () => Promise<Array<{ source: string; headers: Array<{ key: string }> }>> };

const directive = (csp: string, name: string) =>
  csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));

describe('buildContentSecurityPolicy', () => {
  it('allows scripts by nonce + strict-dynamic, never unsafe-inline or unsafe-eval', () => {
    const csp = buildContentSecurityPolicy('abc123==');
    expect(directive(csp, 'script-src')).toBe("script-src 'self' 'nonce-abc123==' 'strict-dynamic'");
    expect(directive(csp, 'worker-src')).toBe("worker-src 'self'");
    // No script directive anywhere loosens it (default-src is the fallback for script-src-elem/-attr).
    for (const d of csp.split(';').map((x) => x.trim())) {
      if (/^(script-src|script-src-elem|script-src-attr|worker-src|default-src)\b/.test(d)) {
        expect(d).not.toMatch(/unsafe-inline|unsafe-eval|unsafe-hashes|\*|data:|blob:/);
      }
    }
  });

  it('adds unsafe-eval in development only', () => {
    expect(directive(buildContentSecurityPolicy('n', { dev: true }), 'script-src')).toContain("'unsafe-eval'");
  });

  it('pins every other directive', () => {
    expect(buildContentSecurityPolicy('n').split('; ').filter((d) => !d.startsWith('script-src'))).toEqual([
      "default-src 'self'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
      "font-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'self'",
      "form-action 'self'", "object-src 'none'", 'report-uri /client-errors', 'report-to csp',
    ]);
  });

  it('adds upgrade-insecure-requests only over HTTPS', () => {
    expect(buildContentSecurityPolicy('n')).not.toContain('upgrade-insecure-requests');
    expect(buildContentSecurityPolicy('n', { https: true }).split('; ')).toContain('upgrade-insecure-requests');
  });

  it('reports to the same-origin relay the Reporting-Endpoints header names', () => {
    expect(REPORTING_ENDPOINTS).toBe('csp="/client-errors"');
  });
});

describe('generateNonce', () => {
  it('is 128 bits of base64, different every time', () => {
    const a = generateNonce();
    const b = generateNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(a).not.toBe(b);
  });
});

describe('requestNonce', () => {
  it('reads the proxy header', () => {
    expect(requestNonce({ headers: { [NONCE_HEADER]: 'abc+/=' } })).toBe('abc+/=');
    expect(requestNonce({ headers: { [NONCE_HEADER]: ['first', 'second'] } })).toBe('first');
  });

  it('is undefined outside a request or for a non-base64 value', () => {
    expect(requestNonce(undefined)).toBeUndefined();
    expect(requestNonce({ headers: {} })).toBeUndefined();
    expect(requestNonce({ headers: { [NONCE_HEADER]: '"><script>' } })).toBeUndefined();
  });
});

describe('proxy', () => {
  it('sends one fresh nonce to both the browser and the renderer, overwriting a client value', () => {
    const res = proxy(new NextRequest('https://app.example/dashboard', { headers: { [NONCE_HEADER]: 'forged' } }));
    const csp = res.headers.get('content-security-policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(nonce).not.toBe('forged');
    // NextResponse.next({ request: { headers } }) forwards overridden request
    // headers to the renderer as `x-middleware-request-<name>`.
    expect(res.headers.get(`x-middleware-request-${NONCE_HEADER}`)).toBe(nonce);

    const again = proxy(new NextRequest('https://app.example/dashboard'));
    expect(again.headers.get('content-security-policy')).not.toBe(csp);
  });

  it('stamps the nonce on the policy the renderer reads too, and names the report endpoint', () => {
    const res = proxy(new NextRequest('https://app.example/plugins'));
    const csp = res.headers.get('content-security-policy');
    expect(res.headers.get('x-middleware-request-content-security-policy')).toBe(csp);
    expect(res.headers.get('reporting-endpoints')).toBe(REPORTING_ENDPOINTS);
  });

  it('upgrades insecure requests only when the gateway saw HTTPS', () => {
    const over = (proto?: string) => proxy(new NextRequest('http://frontend:3000/', {
      headers: proto ? { 'x-forwarded-proto': proto } : {},
    })).headers.get('content-security-policy') ?? '';
    expect(over('https')).toContain('upgrade-insecure-requests');
    expect(over('http')).not.toContain('upgrade-insecure-requests');
    expect(over()).not.toContain('upgrade-insecure-requests');
  });

  it('skips static assets, API routes and link prefetches', () => {
    const { source, missing } = at(config.matcher, 0);
    const re = new RegExp(`^${source}$`);
    expect(re.test('/dashboard')).toBe(true);
    expect(re.test('/')).toBe(true);
    expect(re.test('/_next/static/chunks/a.js')).toBe(false);
    expect(re.test('/api/client-errors')).toBe(false);
    expect(re.test('/plugin-icons/x.svg')).toBe(false);
    expect(missing.map((m) => m.key)).toEqual(['next-router-prefetch', 'purpose']);
  });
});

describe('next.config.js headers', () => {
  // The nonce policy is the only one a document may carry: a static CSP here
  // would be a second policy the browser intersects with it, and the static
  // security headers belong to the gateway (deploy/*/nginx/nginx.conf).
  it('declare no CSP and none of the gateway-owned security headers', async () => {
    const keys = (await nextConfig.headers()).flatMap((r) => r.headers.map((h) => h.key.toLowerCase()));
    for (const k of ['content-security-policy', 'content-security-policy-report-only', 'x-frame-options',
      'x-content-type-options', 'strict-transport-security', 'referrer-policy', 'permissions-policy']) {
      expect(keys).not.toContain(k);
    }
  });
});
