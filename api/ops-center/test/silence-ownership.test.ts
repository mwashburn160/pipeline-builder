// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Silence ownership (list + expire) for non-sysadmins.
 *
 * Regression: ownership used to be "any `org_id` matcher whose value equals my
 * org", ignoring isEqual / isRegex. A sysadmin silence `org_id!="org-a"`
 * (silence everyone EXCEPT org-a) therefore showed up in org-a's list and an
 * org-a member could expire it — un-silencing every other tenant.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

type Matcher = { name: string; value: string; isRegex: boolean; isEqual: boolean };
type Silence = { id: string; matchers: Matcher[] };

const mockListSilences = jest.fn<() => Promise<Silence[]>>();
const mockDeleteSilence = jest.fn<(id: string) => Promise<void>>();
const mockListAlerts = jest.fn<(orgId?: string) => Promise<Array<{ labels: Record<string, string> }>>>();

jest.unstable_mockModule('../src/observability/alertmanager-client.js', () => ({
  listSilences: () => mockListSilences(),
  deleteSilence: (id: string) => mockDeleteSilence(id),
  expireSilence: (id: string) => mockDeleteSilence(id),
  listAlerts: (orgId?: string) => mockListAlerts(orgId),
  createSilence: jest.fn(async () => ({ silenceID: 'new' })),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: jest.fn() }));

const { observabilityAlerts, observabilitySilencesList, observabilitySilenceDelete, observabilitySilenceCreate } = await import('../src/observability/controller.js');
const { makeRes } = await import('./helpers/pglite-controller.js');

const m = (value: string, over: Partial<Matcher> = {}): Matcher => ({ name: 'org_id', value, isRegex: false, isEqual: true, ...over });

const OWN: Silence = { id: 's-own', matchers: [m('org-a'), { name: 'alertname', value: 'X', isRegex: false, isEqual: true }] };
const NEGATED: Silence = { id: 's-neg', matchers: [m('org-a', { isEqual: false })] };
const REGEX: Silence = { id: 's-re', matchers: [m('org-a', { isRegex: true })] };
const OTHER: Silence = { id: 's-b', matchers: [m('org-b')] };

const req = (over: Record<string, unknown> = {}) => ({
  method: 'GET',
  headers: {},
  params: {},
  query: {},
  body: undefined,
  user: { sub: 'u-a', organizationId: 'org-a', role: 'admin' },
  ...over,
});

beforeEach(() => {
  mockListSilences.mockReset().mockResolvedValue([OWN, NEGATED, REGEX, OTHER]);
  mockDeleteSilence.mockReset().mockResolvedValue(undefined);
});

describe('silence ownership for a non-sysadmin', () => {
  it('lists only silences with a positive, literal org_id matcher for the caller', async () => {
    const res = makeRes();
    await observabilitySilencesList(req() as never, res as never);
    expect(res.statusCode).toBe(200);
    expect((res.body?.data?.silences as Silence[]).map((s) => s.id)).toEqual(['s-own']);
  });

  it.each([
    ['a negated org_id matcher (org_id!="org-a" — silences every OTHER tenant)', 's-neg'],
    ['a regex org_id matcher', 's-re'],
    ['another org\'s silence', 's-b'],
  ])('cannot expire %s', async (_label, id) => {
    const res = makeRes();
    await observabilitySilenceDelete(req({ method: 'DELETE', params: { id } }) as never, res as never);
    expect(res.statusCode).toBe(403);
    expect(mockDeleteSilence).not.toHaveBeenCalled();
  });

  it('can expire its own silence', async () => {
    const res = makeRes();
    await observabilitySilenceDelete(req({ method: 'DELETE', params: { id: 's-own' } }) as never, res as never);
    expect(res.statusCode).toBeLessThan(300);
    expect(mockDeleteSilence).toHaveBeenCalledWith('s-own');
  });
});

describe('silence creation for a non-sysadmin', () => {
  // A second org_id matcher naming ANOTHER org made the silence "owned" by that
  // org too: it appeared in org-b's list and org-b could expire it.
  it('refuses a foreign org_id matcher anywhere in the list, not only the first', async () => {
    const res = makeRes();
    await observabilitySilenceCreate(req({
      method: 'POST',
      body: {
        matchers: [{ name: 'org_id', value: 'org-a' }, { name: 'org_id', value: 'org-b' }],
        durationMs: 60_000,
        comment: 'maintenance',
      },
    }) as never, res as never);
    expect(res.statusCode).toBe(403);
  });

  it('refuses an unbounded matcher list', async () => {
    const res = makeRes();
    await observabilitySilenceCreate(req({
      method: 'POST',
      body: { matchers: Array.from({ length: 500 }, (_, i) => ({ name: `l${i}`, value: 'v' })), durationMs: 60_000, comment: 'c' },
    }) as never, res as never);
    expect(res.statusCode).toBe(400);
  });
});

describe('alert listing for a non-sysadmin', () => {
  // Alertmanager holds every tenant's alerts AND the platform's own (no org_id).
  const ALERTS: Array<{ labels: Record<string, string> }> = [
    { labels: { alertname: 'TenantA', org_id: 'org-a' } },
    { labels: { alertname: 'PlatformDiskFull' } },
  ];
  beforeEach(() => { mockListAlerts.mockReset().mockResolvedValue(ALERTS); });

  it('shows a member only its own org\'s alerts', async () => {
    const res = makeRes();
    await observabilityAlerts(req() as never, res as never);
    expect(mockListAlerts).toHaveBeenCalledWith('org-a');
    expect((res.body?.data?.alerts as typeof ALERTS).map((a) => a.labels.alertname)).toEqual(['TenantA']);
  });

  it('shows a caller with no organization nothing — never the fleet-wide (no org_id) alerts', async () => {
    const res = makeRes();
    await observabilityAlerts(req({ user: { sub: 'u-x', role: 'member' } }) as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.alerts).toEqual([]);
    expect(mockListAlerts).not.toHaveBeenCalled();
  });
});
