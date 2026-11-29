// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * useMemberRoles: the role list belongs to the org it was read for. A slow read
 * for the previous org must not land after an org switch and offer that org's
 * roles in the next org's "Manage roles" dialog.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook, waitFor } from '@testing-library/react';

const getOrganizationRoles = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getOrganizationRoles: (...a: unknown[]) => getOrganizationRoles(...a) },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ success: jest.fn(), error: jest.fn() }) }));

import { useMemberRoles } from '../src/hooks/useMemberRoles';

const rolesOf = (org: string) => ({ success: true, data: { roles: [{ id: `${org}-admin`, name: `${org} admin` }] } });

describe('useMemberRoles across an org switch', () => {
  it('never shows the previous org\'s roles', async () => {
    let answerA: (v: unknown) => void = () => undefined;
    getOrganizationRoles.mockImplementation((org: unknown) => (org === 'org-a'
      ? new Promise((r) => { answerA = r; })
      : Promise.resolve(rolesOf('org-b'))));

    const { result, rerender } = renderHook(
      ({ orgId }) => useMemberRoles({ orgId, canManageRoles: true, isAuthenticated: true, onRolesChanged: () => undefined }),
      { initialProps: { orgId: 'org-a' } },
    );
    rerender({ orgId: 'org-b' });
    await waitFor(() => expect(result.current.roles.map((r) => r.id)).toEqual(['org-b-admin']));

    // org-a's read answers late.
    await act(async () => { answerA(rolesOf('org-a')); });
    expect(result.current.roles.map((r) => r.id)).toEqual(['org-b-admin']);
  });

  it('drops the list when the viewer can no longer manage roles', async () => {
    getOrganizationRoles.mockImplementation(async () => rolesOf('org-a'));
    const { result, rerender } = renderHook(
      ({ can }) => useMemberRoles({ orgId: 'org-a', canManageRoles: can, isAuthenticated: true, onRolesChanged: () => undefined }),
      { initialProps: { can: true } },
    );
    await waitFor(() => expect(result.current.roles).toHaveLength(1));
    rerender({ can: false });
    expect(result.current.roles).toEqual([]);
  });
});
