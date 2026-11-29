// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Unit tests for the shared platform org-hierarchy HTTP lookups
 * ({@link fetchParentOrgId}, {@link fetchOrgDescendants}).
 *
 * The transport ({@link InternalHttpClient}) and the service-auth header signer
 * are mocked so no real network call or JWT signing happens — these tests focus
 * on the response handling: status-code gating, the descendants element-level
 * validation (the trust boundary), and the throw-on-transport contract that
 * lets each caller keep its own fallback policy.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

// Mock logger to avoid Winston open handles.
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

// Stub the service-auth header so no JWT signing / secret loading is required.
// SYSTEM_ORG_ID is re-exported by org-hierarchy-http (fetchOrgNames default org),
// so the mock must provide it or ESM linking against auth.js throws.
jest.unstable_mockModule('../src/middleware/service-tokens.js', () => ({
  getServiceAuthHeader: jest.fn(() => 'Bearer test-token'),
}));

// Mock the shared HTTP client: controllable `get`/`post` spies back every
// InternalHttpClient instance the helpers construct.
const mockGet = jest.fn<(...args: any[]) => any>();
const mockPost = jest.fn<(...args: any[]) => any>();
jest.unstable_mockModule('../src/services/http-client.js', () => ({
  InternalHttpClient: jest.fn().mockImplementation(() => ({ get: mockGet, post: mockPost })),
}));

const { fetchParentOrgId, fetchOrgDescendants, fetchOrgNames, fetchPipelineOrganization } = await import('../src/helpers/org-hierarchy-http.js');

const OPTS = { service: { host: 'platform', port: 3000 }, serviceName: 'reporting' as const };

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

describe('fetchOrgDescendants', () => {
  it('returns the validated id list on the happy path', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { orgIds: ['self', 'child-1', 'child-2'] } }, headers: {} });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toEqual(['self', 'child-1', 'child-2']);
  });

  it('filters out non-string elements (trust-boundary validation)', async () => {
    mockGet.mockResolvedValue({
      statusCode: 200,
      body: { data: { orgIds: ['self', 42, null, 'child-1', { id: 'x' }, undefined, 'child-2'] } },
      headers: {},
    });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toEqual(['self', 'child-1', 'child-2']);
  });

  it('returns undefined when validation collapses the subtree to <= 1 real id', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { orgIds: ['self', 99, false] } }, headers: {} });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toBeUndefined();
  });

  it('returns undefined for a single-org subtree (no descendants)', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { orgIds: ['self'] } }, headers: {} });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toBeUndefined();
  });

  it('returns undefined when orgIds is not an array', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { orgIds: 'not-an-array' } }, headers: {} });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toBeUndefined();
  });

  it('returns undefined on a non-2xx response', async () => {
    mockGet.mockResolvedValue({ statusCode: 500, body: {}, headers: {} });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toBeUndefined();
  });

  it('throws on a non-2xx response when throwOnHttpError is set (fail-closed callers)', async () => {
    mockGet.mockResolvedValue({ statusCode: 503, body: {}, headers: {} });
    await expect(fetchOrgDescendants('self', { ...OPTS, throwOnHttpError: true })).rejects.toThrow(/HTTP 503/);
  });

  // Regression: a strict caller read a malformed 200 (no orgIds array) as "no
  // descendants", so a scoped rollout silently covered only the scope org.
  it('throws on a malformed 200 body when throwOnHttpError is set', async () => {
    for (const body of [{}, { data: {} }, { data: { orgIds: 'self' } }, null]) {
      mockGet.mockResolvedValue({ statusCode: 200, body, headers: {} });
      await expect(fetchOrgDescendants('self', { ...OPTS, throwOnHttpError: true }))
        .rejects.toThrow('descendant-org lookup failed for self: malformed body');
    }
  });

  it('keeps a malformed 200 body as undefined for non-strict callers', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { orgIds: 'self' } }, headers: {} });
    await expect(fetchOrgDescendants('self', OPTS)).resolves.toBeUndefined();
  });

  it('propagates a transport failure so the caller can degrade to its safe default', async () => {
    // Matches fetchParentOrgId's contract: unreachable/timeout throws here; the
    // caller (reporting/compliance) catches and falls back to single-org.
    mockGet.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(fetchOrgDescendants('self', OPTS)).rejects.toThrow('ECONNREFUSED');
  });
});

describe('fetchParentOrgId', () => {
  it('returns the parent id on the happy path', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { parentOrgId: 'parent-1' } }, headers: {} });
    await expect(fetchParentOrgId('child', OPTS)).resolves.toBe('parent-1');
  });

  it('returns undefined for a root org (null parent)', async () => {
    mockGet.mockResolvedValue({ statusCode: 200, body: { data: { parentOrgId: null } }, headers: {} });
    await expect(fetchParentOrgId('root', OPTS)).resolves.toBeUndefined();
  });

  it('returns undefined on a non-2xx response', async () => {
    mockGet.mockResolvedValue({ statusCode: 404, body: {}, headers: {} });
    await expect(fetchParentOrgId('child', OPTS)).resolves.toBeUndefined();
  });

  it('propagates a transport failure', async () => {
    mockGet.mockRejectedValue(new Error('ETIMEDOUT'));
    await expect(fetchParentOrgId('child', OPTS)).rejects.toThrow('ETIMEDOUT');
  });
});

describe('fetchOrgNames', () => {
  it('returns a lowercased id→name map on the happy path', async () => {
    mockPost.mockResolvedValue({
      statusCode: 200,
      body: { data: { names: { AAAA: 'Acme', bbbb: 'Beta' } } },
      headers: {},
    });
    await expect(fetchOrgNames(['AAAA', 'bbbb'], OPTS)).resolves.toEqual({ aaaa: 'Acme', bbbb: 'Beta' });
  });

  it('drops non-string values (trust-boundary validation)', async () => {
    mockPost.mockResolvedValue({
      statusCode: 200,
      body: { data: { names: { a: 'Acme', b: 42, c: null, d: 'Delta' } } },
      headers: {},
    });
    await expect(fetchOrgNames(['a', 'b', 'c', 'd'], OPTS)).resolves.toEqual({ a: 'Acme', d: 'Delta' });
  });

  it('short-circuits to {} for an empty id list (no request)', async () => {
    await expect(fetchOrgNames([], OPTS)).resolves.toEqual({});
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('returns {} on a non-2xx response (fail-soft)', async () => {
    mockPost.mockResolvedValue({ statusCode: 403, body: {}, headers: {} });
    await expect(fetchOrgNames(['a'], OPTS)).resolves.toEqual({});
  });

  it('returns {} when the names payload is missing/malformed', async () => {
    mockPost.mockResolvedValue({ statusCode: 200, body: { data: { names: 'nope' } }, headers: {} });
    await expect(fetchOrgNames(['a'], OPTS)).resolves.toEqual({});
  });

  it('propagates a transport failure', async () => {
    mockPost.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(fetchOrgNames(['a'], OPTS)).rejects.toThrow('ECONNREFUSED');
  });
});

describe('fetchPipelineOrganization', () => {
  it('returns the identity platform reports, for a root org and a team', async () => {
    mockGet.mockResolvedValueOnce({ statusCode: 200, body: { data: { slug: 'acme', rootSlug: null, organization: 'acme' } }, headers: {} });
    await expect(fetchPipelineOrganization('o1', OPTS)).resolves.toEqual({ slug: 'acme', rootSlug: null, organization: 'acme' });
    mockGet.mockResolvedValueOnce({ statusCode: 200, body: { data: { slug: 'web', rootSlug: 'acme', organization: 'acme-web' } }, headers: {} });
    await expect(fetchPipelineOrganization('o2', OPTS)).resolves.toEqual({ slug: 'web', rootSlug: 'acme', organization: 'acme-web' });
    expect(mockGet.mock.calls[1]![0]).toBe('/organization/o2/pipeline-organization');
  });

  it('fails CLOSED: a non-2xx answer or a malformed body throws (a pipeline is never named after a guess)', async () => {
    mockGet.mockResolvedValueOnce({ statusCode: 404, body: {}, headers: {} });
    await expect(fetchPipelineOrganization('o1', OPTS)).rejects.toThrow(/HTTP 404/);
    mockGet.mockResolvedValueOnce({ statusCode: 200, body: { data: { slug: 'acme', rootSlug: 7, organization: 'acme' } }, headers: {} });
    await expect(fetchPipelineOrganization('o1', OPTS)).rejects.toThrow(/malformed/);
    mockGet.mockResolvedValueOnce({ statusCode: 200, body: { data: { slug: 'acme' } }, headers: {} });
    await expect(fetchPipelineOrganization('o1', OPTS)).rejects.toThrow(/malformed/);
  });
});
