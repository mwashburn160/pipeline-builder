// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Your plan couldn't be set up" notice (helpers/billing-setup-notice.ts).
 *
 * When billing refuses the plan chosen at signup for good, the org silently
 * stays on the free tier unless someone tells its admins. The notice goes to
 * every active owner/admin, in-app and by email, and never throws.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockLogger = { info: jest.fn<AnyFn>(), warn: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), debug: jest.fn<AnyFn>() };
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ createLogger: () => mockLogger }));

const lean = <T>(v: T) => ({ select: () => ({ lean: () => Promise.resolve(v) }) });
const mockOrgFindById = jest.fn<AnyFn>();
const mockMembersFind = jest.fn<AnyFn>();
const mockUserFind = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/models/index.js', () => ({
  Organization: { findById: (...a: unknown[]) => mockOrgFindById(...a) },
  UserOrganization: { find: (...a: unknown[]) => mockMembersFind(...a) },
  User: { find: (...a: unknown[]) => mockUserFind(...a) },
}));
jest.unstable_mockModule('../src/helpers/org-id.js', () => ({ toOrgId: (id: string) => id }));

const mockSend = jest.fn<(...a: unknown[]) => Promise<boolean>>();
jest.unstable_mockModule('../src/utils/email.js', () => ({ emailService: { send: (...a: unknown[]) => mockSend(...a) } }));
const mockInApp = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.unstable_mockModule('../src/helpers/in-app-notify.js', () => ({ sendInAppNotification: (...a: unknown[]) => mockInApp(...a) }));

const { notifyBillingSetupRefused } = await import('../src/helpers/billing-setup-notice.js');

beforeEach(() => {
  jest.clearAllMocks();
  mockOrgFindById.mockReturnValue(lean({ name: 'Acme' }));
  mockMembersFind.mockReturnValue(lean([{ userId: 'u1' }, { userId: 'u2' }]));
  mockUserFind.mockReturnValue(lean([{ email: 'a@acme.test' }, { email: 'b@acme.test' }]));
  mockSend.mockResolvedValue(true);
  mockInApp.mockResolvedValue(undefined);
});

describe('notifyBillingSetupRefused', () => {
  it('tells every active owner/admin in-app and by email, naming the plan and what to do', async () => {
    await expect(notifyBillingSetupRefused('org-1', { planId: 'pro', reason: 'NOT_FOUND' })).resolves.toBe(true);

    const memberQuery = mockMembersFind.mock.calls[0]![0] as Record<string, unknown>;
    expect(memberQuery).toMatchObject({ organizationId: 'org-1', isActive: true });
    expect(mockInApp).toHaveBeenCalledTimes(2);
    expect(mockInApp.mock.calls.map((c) => (c[0] as { recipientUserId: string }).recipientUserId)).toEqual(['u1', 'u2']);
    const notice = mockInApp.mock.calls[0]![0] as { recipientOrgId: string; subject: string; content: string };
    expect(notice.recipientOrgId).toBe('org-1');
    expect(notice.subject).toMatch(/plan couldn't be set up/i);
    expect(notice.content).toContain('pro');
    expect(notice.content).toMatch(/Usage & billing/);
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ to: ['a@acme.test', 'b@acme.test'], subject: notice.subject }));
  });

  it('sends nothing when the org has no active admin', async () => {
    mockMembersFind.mockReturnValue(lean([]));
    await expect(notifyBillingSetupRefused('org-1', { planId: 'pro', reason: 'VALIDATION_ERROR' })).resolves.toBe(false);
    expect(mockInApp).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('never throws: a failure is logged and reported as false', async () => {
    mockInApp.mockRejectedValue(new Error('message service down'));
    await expect(notifyBillingSetupRefused('org-1', { planId: 'pro', reason: 'NOT_FOUND' })).resolves.toBe(false);
    expect(mockLogger.warn).toHaveBeenCalled();
  });
});
