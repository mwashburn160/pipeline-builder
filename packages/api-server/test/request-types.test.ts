// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockGetIdentity = jest.fn();
const mockLoggerInfo = jest.fn();
const mockLoggerWarn = jest.fn();
const mockLoggerError = jest.fn();
// Real-ish redactor so the SSE-redaction test can assert masking without the
// full winston format: mask a top-level `token`/`password`/`secret` key.
const mockRedactSensitive = jest.fn((v: unknown) => {
  if (v == null || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = /password|secret|token/i.test(k) ? '[REDACTED]' : val;
  }
  return out;
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getIdentity: mockGetIdentity,
  createLogger: () => ({
    info: mockLoggerInfo,
    warn: mockLoggerWarn,
    error: mockLoggerError,
    debug: jest.fn(),
  }),
  createCacheService: () => ({}),
  errorMessage: (e: unknown) => String(e),
  redactSensitive: mockRedactSensitive,
}));

jest.unstable_mockModule('uuid', () => ({
  v7: () => 'generated-uuid',
}));

const { createRequestContext } = await import('../src/api/request-types.js');

function mockReq(overrides: Record<string, unknown> = {}): any {
  return { headers: {}, ...overrides };
}

function fakeSse(logStreamEnabled = true): any {
  return { sendAsOrg: jest.fn(), logStreamEnabled };
}

describe('createRequestContext', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset();
    mockLoggerInfo.mockReset();
    mockLoggerWarn.mockReset();
    mockLoggerError.mockReset();
  });

  it('returns context with identity from getIdentity', () => {
    mockGetIdentity.mockReturnValue({ orgId: 'org-x', userId: 'u1' });
    const ctx = createRequestContext(mockReq(), fakeSse());
    expect(ctx.identity).toEqual({ orgId: 'org-x', userId: 'u1' });
  });

  it('prefers req.requestId over identity.requestId', () => {
    mockGetIdentity.mockReturnValue({ requestId: 'identity-id' });
    const ctx = createRequestContext(mockReq({ requestId: 'app-id' }), fakeSse());
    expect(ctx.requestId).toBe('app-id');
  });

  it('falls back to identity.requestId when req.requestId is absent', () => {
    mockGetIdentity.mockReturnValue({ requestId: 'identity-id' });
    const ctx = createRequestContext(mockReq(), fakeSse());
    expect(ctx.requestId).toBe('identity-id');
  });

  it('generates a uuid when neither requestId is present', () => {
    mockGetIdentity.mockReturnValue({});
    const ctx = createRequestContext(mockReq(), fakeSse());
    expect(ctx.requestId).toBe('generated-uuid');
  });

  it('log function dispatches to winston error for ERROR type', () => {
    mockGetIdentity.mockReturnValue({});
    const sse = fakeSse();
    const ctx = createRequestContext(mockReq(), sse);
    ctx.log('ERROR', 'failure', { x: 1 });
    expect(mockLoggerError).toHaveBeenCalledWith('failure', expect.any(Object));
    expect(sse.sendAsOrg).toHaveBeenCalledWith('generated-uuid', undefined, 'ERROR', 'failure', { x: 1 });
  });

  it('log function dispatches to winston warn for WARN type', () => {
    mockGetIdentity.mockReturnValue({});
    const sse = fakeSse();
    const ctx = createRequestContext(mockReq(), sse);
    ctx.log('WARN', 'careful');
    expect(mockLoggerWarn).toHaveBeenCalledWith('careful', expect.any(Object));
  });

  it('log function dispatches to winston info for INFO type', () => {
    mockGetIdentity.mockReturnValue({});
    const sse = fakeSse();
    const ctx = createRequestContext(mockReq(), sse);
    ctx.log('INFO', 'hello');
    expect(mockLoggerInfo).toHaveBeenCalledWith('hello', expect.any(Object));
  });

  it('redacts sensitive fields in the SSE payload before send', () => {
    mockGetIdentity.mockReturnValue({});
    const sse = fakeSse();
    const ctx = createRequestContext(mockReq(), sse);
    ctx.log('INFO', 'creds', { token: 'sk-secret', user: 'alice' });
    // The SSE frame must carry the masked payload, not the raw secret.
    expect(sse.sendAsOrg).toHaveBeenCalledWith('generated-uuid', undefined, 'INFO', 'creds', {
      token: '[REDACTED]',
      user: 'alice',
    });
  });

  it('does not push log lines to SSE when the service has no log stream', () => {
    mockGetIdentity.mockReturnValue({});
    const sse = fakeSse(false);
    const ctx = createRequestContext(mockReq(), sse);
    ctx.log('INFO', 'hello', { a: 1 });
    ctx.log('ERROR', 'boom');
    expect(mockLoggerInfo).toHaveBeenCalledWith('hello', expect.any(Object));
    expect(sse.sendAsOrg).not.toHaveBeenCalled();
  });

  it('REGRESSION: scopes the SSE line to the org requireAuth verified (the id may be the caller\'s X-Request-Id)', () => {
    mockGetIdentity.mockReturnValue({ orgId: 'header-org' });
    const sse = fakeSse();
    const ctx = createRequestContext(mockReq({ requestId: 'victim-build' }), sse);
    ctx.identity = { orgId: 'verified-org' } as typeof ctx.identity;
    ctx.log('INFO', 'step');
    expect(sse.sendAsOrg).toHaveBeenCalledWith('victim-build', 'verified-org', 'INFO', 'step', undefined);
  });

  it('stamps log lines with the identity requireAuth re-derived, not the pre-auth one', () => {
    // The context is built pre-auth, when identity can only come from the
    // client-settable x-org-id header; requireAuth then REPLACES ctx.identity
    // with the verified one. The logger captured the first object, so every
    // later line carried the header's org.
    mockGetIdentity.mockReturnValue({ orgId: 'header-org' });
    const ctx = createRequestContext(mockReq(), fakeSse(false));
    ctx.identity = { orgId: 'verified-org' } as typeof ctx.identity;
    ctx.log('INFO', 'after auth');
    expect(mockLoggerInfo).toHaveBeenCalledWith('after auth', expect.objectContaining({ orgId: 'verified-org' }));
  });
});
