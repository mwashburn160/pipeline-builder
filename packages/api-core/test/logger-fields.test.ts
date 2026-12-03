// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The log line is the whole JSON record now (Alloy no longer cuts it to the
 * message), so what the logger writes is what Loki stores and the viewer shows:
 *
 *  - sensitive KEYS are redacted wherever they appear, nested included, while
 *    look-alike keys that carry no secret (promptLength, inputTokens) survive;
 *  - every line inside a request scope carries requestId / orgId / userId;
 *  - a line about ANOTHER org never lands in that org's tenant: `logTenant`
 *    (what Alloy routes on) is cleared, so it goes to the sysadmin-only _infra;
 *  - failures are logged with ONE set of field names (logFields.failure).
 */
import { describe, it, expect, afterEach } from '@jest/globals';

import { createLogger, setLogContextProvider } from '../src/utils/logger.js';
import { logFields } from '../src/utils/log-fields.js';
import { maskLine, SENSITIVE_VALUE_PATTERNS } from '../src/utils/sensitive-patterns.js';

function render(meta: Record<string, unknown>): Record<string, unknown> {
  return createLogger('fields-test').format.transform({ level: 'info', message: 'm', ...meta }) as Record<string, unknown>;
}

afterEach(() => setLogContextProvider(undefined));

describe('key denylist', () => {
  it.each([
    'password', 'Password', 'token', 'refreshToken', 'access_token', 'secret', 'clientSecret',
    'authorization', 'proxyAuthorization', 'cookie', 'set-cookie', 'setCookie', 'apiKey', 'api_key',
    'prompt', 'systemPrompt', 'body', 'requestBody', 'headers', 'credentials', 'privateKey', 'private_key',
  ])('redacts %s', (key) => {
    expect(render({ [key]: 'value-123' })[key]).toBe('[REDACTED]');
  });

  it('redacts denylisted keys nested in objects and arrays', () => {
    const out = render({ request: { headers: { a: 1 }, nested: [{ token: 't-1' }] } }) as { request: { headers: unknown; nested: Array<{ token: unknown }> } };
    expect(out.request.headers).toBe('[REDACTED]');
    expect(out.request.nested[0]!.token).toBe('[REDACTED]');
  });

  it.each(['promptLength', 'inputTokens', 'maxTokens', 'bodySize', 'tokenCount', 'headerCount'])('keeps the look-alike %s', (key) => {
    expect(render({ [key]: 42 })[key]).toBe(42);
  });
});

describe('maskLine on a stored JSON record (read-time / ingest backstop)', () => {
  it('redacts a denylisted key value and keeps the record valid JSON', () => {
    const masked = maskLine('{"level":"info","password":"hunter2","prompt":"secret plans","note":"ok"}');
    expect(JSON.parse(masked)).toEqual({ level: 'info', password: '[REDACTED]', prompt: '[REDACTED]', note: 'ok' });
  });
});

describe('Alloy (RE2) forms of the masking patterns', () => {
  // Alloy's stage.replace replaces each CAPTURE GROUP with `replace`: it does not
  // expand `$1`, and with NO capture group it replaces nothing. Verified against
  // the pinned Alloy image — a prefix-capturing form left `https://user:pa55@`
  // and `?token=abc123` in clear, and a group-less form left JWTs, bearer tokens,
  // AWS and Stripe keys untouched. So every RE2 form captures exactly the secret,
  // and its Alloy replacement is plain text.
  const groups = (re: string) => (re.replace(/\\./g, '').match(/\((?!\?)/g) ?? []).length;

  it.each(SENSITIVE_VALUE_PATTERNS.filter((p) => p.re2 !== null).map((p) => [p.name, p] as const))(
    '%s captures exactly the secret',
    (_name, p) => {
      expect(groups(p.re2!)).toBe(1);
      expect(p.re2Replacement).toBeDefined();
      expect(p.re2Replacement).not.toContain('$');
    },
  );
});

describe('request context stamping', () => {
  it('stamps requestId, orgId and userId from the request scope', () => {
    setLogContextProvider(() => ({ orgId: 'org-a', userId: 'u-1', requestId: 'req-1' }));
    expect(render({})).toMatchObject({ orgId: 'org-a', userId: 'u-1', requestId: 'req-1', logTenant: 'org-a' });
  });

  it('lets an explicit field override the ambient one', () => {
    setLogContextProvider(() => ({ orgId: 'org-a', userId: 'u-1', requestId: 'req-1' }));
    expect(render({ requestId: 'req-explicit' }).requestId).toBe('req-explicit');
  });
});

describe('tenant routing (logTenant)', () => {
  it('routes a line to its own org', () => {
    setLogContextProvider(() => ({ orgId: 'org-a' }));
    expect(render({ orgId: 'org-a' }).logTenant).toBe('org-a');
  });

  it('routes a background job line (no request scope) to the org it names', () => {
    expect(render({ orgId: 'org-b' }).logTenant).toBe('org-b');
  });

  it('sends a line about ANOTHER org to _infra (no logTenant), keeping its fields', () => {
    setLogContextProvider(() => ({ orgId: 'org-a', userId: 'admin-1' }));
    const out = render({ orgId: 'org-b' });
    expect(out.logTenant).toBeUndefined();
    expect(out.orgId).toBe('org-b');
  });

  it.each(['targetOrgId', 'teamOrgId', 'ownerOrgId', 'childOrgId', 'sourceOrgId', 'organizationId', 'parentOrgId', 'parentOrganizationId', 'callerOrgId', 'requestedOrgId'])('treats %s naming another org as cross-org', (key) => {
    setLogContextProvider(() => ({ orgId: 'org-a' }));
    expect(render({ [key]: 'org-b' }).logTenant).toBeUndefined();
  });

  it('keeps the tenant when the other-org key names the caller org', () => {
    setLogContextProvider(() => ({ orgId: 'org-a' }));
    expect(render({ targetOrgId: 'org-a' }).logTenant).toBe('org-a');
  });

  it('has no tenant outside any org (infra line)', () => {
    expect(render({}).logTenant).toBeUndefined();
  });
});

describe('logFields.failure', () => {
  it('gives one set of field names for a failure', () => {
    expect(logFields.failure(new Error('boom'), { status: 409, code: 'DUPLICATE_ENTRY' })).toEqual({ error: 'boom', status: 409, code: 'DUPLICATE_ENTRY' });
    expect(logFields.failure('plain text')).toEqual({ error: 'plain text' });
  });
});
