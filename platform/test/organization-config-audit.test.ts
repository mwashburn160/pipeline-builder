// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * RBAC/audit Tier 2 — the org-configuration mutations must leave a trail:
 *  - `updateOrgAIConfig` → `admin.org.ai-config.update`, recording only WHICH
 *    provider slots changed (field names) and NEVER a provider API-key value.
 * A refactor that silently drops the audit call — or that leaks a key value
 * into `details` — should fail these tests loudly.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockAudit = jest.fn();
const mockUpdateAIConfig = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockGetAIConfig = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUpdateOrg = jest.fn<(...a: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (params: Record<string, unknown>, key: string) => params?.[key],
  isServicePrincipal: () => false,
  sendError: (res: any, status: number, message: string, code?: string) =>
    res.status(status).json({ success: false, message, code }),
  sendSuccess: (res: any, status: number, data: unknown, message?: string) =>
    res.status(status).json({ success: true, statusCode: status, data, message }),
}));

jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a) }));

jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());

jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({ isAncestorOrg: async () => false, expandOrgScope: jest.fn() }));
jest.unstable_mockModule('../src/helpers/seats.js', () => ({ pooledSeatUsage: jest.fn(), pooledFeatureEntitlements: jest.fn() }));

// The AI-config audit records only the changed provider slot NAMES — mirror the
// real helper: return the body's keys (never their secret values).
jest.unstable_mockModule('../src/services/index.js', () => ({
  organizationService: {
    updateAIConfig: (...a: unknown[]) => mockUpdateAIConfig(...a),
    getAIConfig: (...a: unknown[]) => mockGetAIConfig(...a),
    update: (...a: unknown[]) => mockUpdateOrg(...a),
  },
  orgHierarchyService: {},
  changedAiProviderFields: (body: Record<string, unknown>) => Object.keys(body ?? {}),
}));

jest.unstable_mockModule('../src/services/org-cascade-service.js', () => ({
  softDeleteOrg: jest.fn(),
  exportOrg: jest.fn(),
}));

jest.unstable_mockModule('../src/utils/validation.js', () => ({
  validateBody: (_schema: unknown, body: unknown) => body,
  createOrganizationSchema: {},
  updateOrganizationSchema: {},
  updateOrgIdentitySchema: {},
}));

const { updateOrganization, updateOrgAIConfig } = await import('../src/controllers/organization.js');
const { ORG_SLUG_IMMUTABLE } = await import('../src/services/org-errors.js');

function mockRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('updateOrgAIConfig audit — admin.org.ai-config.update', () => {
  it('records only the changed provider slot NAMES, never a key value', async () => {
    mockUpdateAIConfig.mockResolvedValue({ providers: { openai: { configured: true } }, aiEnabled: true });

    const req: any = {
      user: { sub: 'admin-1', organizationId: 'org-acme' },
      body: { openai: 'sk-SUPER-SECRET-KEY-VALUE', anthropic: 'sk-ant-SECRET' },
    };
    await (updateOrgAIConfig as any)(req, mockRes());

    expect(mockAudit).toHaveBeenCalledTimes(1);
    const call = (mockAudit.mock.calls[0] as any);
    expect(call[1]).toBe('admin.org.ai-config.update');
    expect(call[2]).toMatchObject({
      targetType: 'organization',
      targetId: 'org-acme',
      affectedOrgId: 'org-acme',
      details: { providers: ['openai', 'anthropic'] },
    });
    // The secret key values must never reach the audit trail.
    expect(JSON.stringify(call[2].details)).not.toContain('SUPER-SECRET');
    expect(JSON.stringify(call[2].details)).not.toContain('sk-ant-SECRET');
  });

  it('records the org AI switch with its before/after when it changes', async () => {
    mockGetAIConfig.mockResolvedValue({ providers: {}, aiEnabled: true });
    mockUpdateAIConfig.mockResolvedValue({ providers: {}, aiEnabled: false });
    const req: any = { user: { sub: 'admin-1', organizationId: 'org-acme' }, body: { aiEnabled: false } };
    await (updateOrgAIConfig as any)(req, mockRes());
    const call = mockAudit.mock.calls.find((c) => c[1] === 'admin.org.ai-config.update')!;
    expect((call[2] as { details: unknown }).details).toMatchObject({ aiEnabled: { before: true, after: false } });
  });
});

describe('updateOrganization (PUT /organization/:id) — audit + error mapping', () => {
  /**
   * `PUT /organization/:id` is `requireSystemAdmin`-gated and that gate now runs
   * FOR REAL (see helpers/controller-helper-mock.ts) — api-core's
   * `isSystemAdmin` reads the JWT's `isSuperAdmin` claim, so platform-admin
   * authority has to be carried by the FIXTURE.
   */
  const SYSADMIN = { sub: 'admin-1', organizationId: 'sysorg', isSuperAdmin: true };
  const req = (body: Record<string, unknown>, user: unknown = SYSADMIN): any =>
    ({ user, params: { id: 'org-acme' }, headers: {}, body });

  it('audits org.update against the edited org, naming the changed fields', async () => {
    mockUpdateOrg.mockResolvedValue({
      organization: { id: 'org-acme', name: 'Acme Corp', slug: 'acme', description: 'x' },
      before: { id: 'org-acme', name: 'Acme', slug: 'acme', description: '' },
    });
    const r = req({ name: 'Acme Corp', description: 'x' });
    const res = mockRes();
    await (updateOrganization as any)(r, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockAudit).toHaveBeenCalledWith(r, 'org.update', expect.objectContaining({
      targetType: 'organization',
      targetId: 'org-acme',
      affectedOrgId: 'org-acme',
      details: {
        fields: ['name', 'description'],
        before: { name: 'Acme', description: '' },
        after: { name: 'Acme Corp', description: 'x' },
      },
    }));
  });

  it('maps ORG_SLUG_IMMUTABLE to a 400 that says why, instead of a 500', async () => {
    mockUpdateOrg.mockRejectedValue(new Error(ORG_SLUG_IMMUTABLE));
    const res = mockRes();
    await (updateOrganization as any)(req({ slug: 'renamed' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'ORG_SLUG_IMMUTABLE',
      message: expect.stringContaining('cannot be changed: it names the organization\'s pipelines and pipeline-runner prefixes'),
    }));
    expect(mockAudit).not.toHaveBeenCalled();
  });

  // Negative: this route is fleet-wide (it can move tier/quota), so nothing
  // short of a platform admin reaches the service — not even an owner of the
  // very org named in `:id`.
  it.each([
    ['an anonymous caller', null, 401],
    ['an owner of the target org', { sub: 'o1', organizationId: 'org-acme', role: 'owner' }, 403],
  ] as const)('refuses %s: no write, no audit', async (_label, user, status) => {
    const res = mockRes();
    await (updateOrganization as any)(req({ name: 'Acme Corp' }, user), res);

    expect(res.status).toHaveBeenCalledWith(status);
    expect(mockUpdateOrg).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
