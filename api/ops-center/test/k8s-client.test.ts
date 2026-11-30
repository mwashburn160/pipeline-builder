// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The in-cluster Kubernetes client the autoscaling controllers share: refuses
 * outside a pod, authenticates as the ServiceAccount, surfaces a non-2xx with
 * its status — and BOUNDS every call. An unbounded request against a stalled
 * API server parked the Alertmanager webhook (and the cooldown it holds)
 * indefinitely.
 */

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';

jest.unstable_mockModule('fs/promises', () => ({ readFile: async () => 'sa-token\n' }));

const { k8sRequest } = await import('../src/utils/k8s-client.js');
const { config } = await import('../src/config/index.js');

const realFetch = global.fetch;
const fetchMock = jest.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const savedHost = process.env.KUBERNETES_SERVICE_HOST;

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1';
});

afterAll(() => {
  global.fetch = realFetch;
  if (savedHost === undefined) delete process.env.KUBERNETES_SERVICE_HOST;
  else process.env.KUBERNETES_SERVICE_HOST = savedHost;
});

describe('k8sRequest', () => {
  it('refuses outside a pod', async () => {
    delete process.env.KUBERNETES_SERVICE_HOST;
    await expect(k8sRequest('/api/v1/x')).rejects.toThrow(/not running in a Kubernetes pod/);
  });

  it('sends the ServiceAccount token and a bounded timeout signal', async () => {
    fetchMock.mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    await expect(k8sRequest('/api/v1/x')).resolves.toEqual({ ok: true });
    const init = fetchMock.mock.calls[0]![1]!;
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sa-token');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(config.kubernetes.requestTimeoutMs).toBe(10_000);
    // Host/port come from the kubelet-injected variables, read per call.
    expect(fetchMock.mock.calls[0]![0]).toBe('https://10.0.0.1:443/api/v1/x');
  });

  it('throws with the status on a non-2xx', async () => {
    fetchMock.mockResolvedValue(new Response('forbidden', { status: 403 }));
    await expect(k8sRequest('/api/v1/x')).rejects.toThrow(/-> 403 forbidden/);
  });
});
