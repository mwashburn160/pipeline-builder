// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET /organization/:id/pipeline-organization` — the organization identity the
 * pipeline service names an org's pipelines after: `{ slug, rootSlug,
 * organization }`, 404 for an unknown / soft-deleted org. The service-principal
 * gate rides the route (org-settings-delegation.test.ts).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockGetPipelineOrganization = jest.fn<(...a: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (params: Record<string, unknown>, key: string) => params?.[key],
  sendError: (res: any, status: number, message: string, code?: string) =>
    res.status(status).json({ success: false, message, code }),
  sendSuccess: (res: any, status: number, data: unknown) =>
    res.status(status).json({ success: true, statusCode: status, data }),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: jest.fn() }));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/helpers/seats.js', () => ({ pooledSeatUsage: jest.fn(), pooledFeatureEntitlements: jest.fn() }));
jest.unstable_mockModule('../src/services/index.js', () => ({
  organizationService: { getPipelineOrganization: (...a: unknown[]) => mockGetPipelineOrganization(...a) },
}));

const { getOrganizationPipelineOrganization } = await import('../src/controllers/organization-internal.js');
const call = getOrganizationPipelineOrganization as unknown as (req: any, res: any) => Promise<void>;

function mockRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}
const req = (id: string) => ({ user: { sub: 'service:pipeline', principalType: 'service' }, params: { id }, body: {} });

beforeEach(() => { mockGetPipelineOrganization.mockReset(); });

describe('getOrganizationPipelineOrganization', () => {
  it('answers a team\'s identity, named after its root', async () => {
    mockGetPipelineOrganization.mockResolvedValue({ slug: 'frontend', rootSlug: 'acme', organization: 'acme-frontend' });
    const res = mockRes();
    await call(req('team-1'), res);
    expect(mockGetPipelineOrganization).toHaveBeenCalledWith('team-1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: { slug: 'frontend', rootSlug: 'acme', organization: 'acme-frontend' },
    }));
  });

  it('is 404 for an unknown or soft-deleted org', async () => {
    mockGetPipelineOrganization.mockResolvedValue(null);
    const res = mockRes();
    await call(req('gone'), res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});
