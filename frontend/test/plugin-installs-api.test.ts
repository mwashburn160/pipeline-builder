// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The install / catalog / policy API domain: every method hits the contract's
 * path with the right verb and body; the policy write carries the step-up token.
 */
import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import type { ApiCore } from '../src/lib/api/core';
import { pluginInstallsApi } from '../src/lib/api/domains/plugin-installs';
import { at } from './helpers/at';

function fakeCore() {
  const calls: Array<{ path: string; init: RequestInit }> = [];
  const core = {
    request: jest.fn<AnyFn>((path: string, init: RequestInit = {}) => {
      calls.push({ path, init });
      return Promise.resolve({ success: true, statusCode: 200, data: {} });
    }),
    stepUpHeader: (t?: string) => (t ? { 'X-Step-Up-Token': t } : {}),
    // `requestInstallChange` declares the Ask proposer on the request it FILES,
    // so the approver can see an assistant drafted it.
    proposedByHeader: (o?: { proposedByAgent?: boolean }) => (o?.proposedByAgent ? { 'X-PB-Proposed-By': 'ask-agent' } : {}),
  } as unknown as ApiCore;
  return { api: pluginInstallsApi(core), calls };
}

const body = (init: RequestInit) => (init.body ? JSON.parse(String(init.body)) : undefined);

describe('plugin installs API', () => {
  it('reads the catalog with its filters', async () => {
    const { api, calls } = fakeCore();
    await api.getPluginCatalog();
    await api.getPluginCatalog({ q: 'tf plan', category: 'deploy', installed: false });
    expect(at(calls, 0).path).toBe('/api/plugins/catalog');
    expect(at(calls, 1).path).toBe('/api/plugins/catalog?q=tf+plan&category=deploy&installed=false');
    expect(at(calls, 1).init.method).toBeUndefined();
  });

  it('drains every catalog page for the pipeline editor', async () => {
    const pages = [
      { listings: [{ listing: { id: 'a' } }, { listing: { id: 'b' } }], hasMore: true },
      { listings: [{ listing: { id: 'c' } }], hasMore: false },
    ];
    const paths: string[] = [];
    const core = {
      request: jest.fn<AnyFn>((path: string) => { paths.push(path); return Promise.resolve({ success: true, data: pages[paths.length - 1] }); }),
      stepUpHeader: () => ({}),
    } as unknown as ApiCore;
    const all = await pluginInstallsApi(core).getAllPluginCatalog();
    expect(all.map((e) => e.listing.id)).toEqual(['a', 'b', 'c']);
    expect(paths).toEqual(['/api/plugins/catalog?limit=200&offset=0', '/api/plugins/catalog?limit=200&offset=2']);
  });

  it('install change requests hit their routes', async () => {
    const { api, calls } = fakeCore();
    await api.requestInstallChange('i/1', { version: '2.0.0', note: 'n' });
    await api.listInstallChangeRequests();
    await api.approveInstallChange('i1');
    await api.rejectInstallChange('i1', 'no');
    expect(calls.map((c) => [c.init.method ?? 'GET', c.path])).toEqual([
      ['POST', '/api/plugins/installs/i%2F1/change-requests'],
      ['GET', '/api/plugins/installs/change-requests'],
      ['POST', '/api/plugins/installs/i1/change-requests/approve'],
      ['POST', '/api/plugins/installs/i1/change-requests/reject'],
    ]);
    expect(body(at(calls, 0).init)).toEqual({ version: '2.0.0', note: 'n' });
    expect(body(at(calls, 3).init)).toEqual({ reason: 'no' });
  });

  it('reads a listing install state with encoded segments', async () => {
    const { api, calls } = fakeCore();
    await api.getListingInstallState('acme co', 'tf/plan');
    expect(at(calls, 0).path).toBe('/api/plugins/listings/acme%20co/tf%2Fplan/install-state');
  });

  it('lists installs, optionally with the implicit Official ones', async () => {
    const { api, calls } = fakeCore();
    await api.listPluginInstalls();
    await api.listPluginInstalls({ status: 'pending_approval', implicit: true });
    expect(at(calls, 0).path).toBe('/api/plugins/installs');
    expect(at(calls, 1).path).toBe('/api/plugins/installs?status=pending_approval&implicit=true');
  });

  it('creates, updates, deletes, approves and denies installs', async () => {
    const { api, calls } = fakeCore();
    await api.createPluginInstall({ publisher: 'acme', name: 'terraform-plan', versionPolicy: 'pinned', version: '1.0.0' });
    await api.updatePluginInstall('i 1', { version: '2.0.0' });
    await api.deletePluginInstall('i1');
    await api.approvePluginInstall('i1');
    await api.denyPluginInstall('i1', 'not vetted');
    await api.denyPluginInstall('i2');

    expect(calls[0]).toMatchObject({ path: '/api/plugins/installs', init: { method: 'POST' } });
    expect(body(at(calls, 0).init)).toEqual({ publisher: 'acme', name: 'terraform-plan', versionPolicy: 'pinned', version: '1.0.0' });
    expect(calls[1]).toMatchObject({ path: '/api/plugins/installs/i%201', init: { method: 'PATCH' } });
    expect(body(at(calls, 1).init)).toEqual({ version: '2.0.0' });
    expect(calls[2]).toMatchObject({ path: '/api/plugins/installs/i1', init: { method: 'DELETE' } });
    expect(calls[3]).toMatchObject({ path: '/api/plugins/installs/i1/approve', init: { method: 'POST' } });
    expect(calls[4]).toMatchObject({ path: '/api/plugins/installs/i1/deny', init: { method: 'POST' } });
    expect(body(at(calls, 4).init)).toEqual({ reason: 'not vetted' });
    expect(body(at(calls, 5).init)).toEqual({});
  });

  it('reads the policy and saves a partial policy with the step-up token', async () => {
    const { api, calls } = fakeCore();
    await api.getInstallPolicy();
    await api.updateInstallPolicy({ blockOnAdvisory: 'high' }, 'tok');
    expect(at(calls, 0).path).toBe('/api/plugins/install-policy');
    expect(calls[1]).toMatchObject({ path: '/api/plugins/install-policy', init: { method: 'PUT', headers: { 'X-Step-Up-Token': 'tok' } } });
    expect(body(at(calls, 1).init)).toEqual({ blockOnAdvisory: 'high' });
  });

  it('reads the shadowing report', async () => {
    const { api, calls } = fakeCore();
    await api.getPluginShadowing();
    expect(at(calls, 0).path).toBe('/api/plugins/shadowing');
  });
});
