// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The operational tunables moved out of code into `config` (backend query
 * timeouts, the log export budget, alert-delivery health, the email-status
 * cache, the Kubernetes client) and the floors added to the existing knobs:
 * each is READ from its variable, DEFAULTS to the value it had as a constant,
 * and is VALIDATED — garbage falls back to the default, and a value under the
 * floor is raised to it rather than shipping a timeout of 0 or a negative
 * growth step.
 */

import { jest, describe, it, expect, afterEach } from '@jest/globals';

type Config = typeof import('../src/config/index.js')['config'];

const touched = new Set<string>();

async function load(env: Record<string, string> = {}): Promise<Config> {
  for (const [k, v] of Object.entries(env)) {
    touched.add(k);
    process.env[k] = v;
  }
  jest.resetModules();
  return (await import('../src/config/index.js')).config;
}

const saved = { ...process.env };
afterEach(() => {
  for (const k of touched) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  touched.clear();
});

/** [path into config, env var, default, a valid override, floor (or null)] */
const INT_KNOBS: Array<[(c: Config) => number, string, number, number, number | null]> = [
  [(c) => c.observability.prometheusQueryTimeoutMs, 'PROMETHEUS_QUERY_TIMEOUT_MS', 15_000, 2500, 1],
  [(c) => c.observability.lokiQueryTimeoutMs, 'LOKI_QUERY_TIMEOUT_MS', 30_000, 4000, 1],
  [(c) => c.observability.logExport.maxBytes, 'LOG_EXPORT_MAX_BYTES', 100 * 1024 * 1024, 2048, 1024],
  [(c) => c.observability.logExport.maxEntries, 'LOG_EXPORT_MAX_ENTRIES', 1_000_000, 10, 1],
  [(c) => c.observability.logExport.deadlineMs, 'LOG_EXPORT_DEADLINE_MS', 60_000, 5000, 1000],
  [(c) => c.observability.logExport.pageSize, 'LOG_EXPORT_PAGE_SIZE', 5000, 500, 1],
  [(c) => c.observability.alertEmailStatusTtlMs, 'ALERT_EMAIL_STATUS_TTL_MS', 300_000, 60_000, 1000],
  [(c) => c.observability.alertDelivery.failureNotifyThreshold, 'ALERT_DELIVERY_FAILURE_NOTIFY_THRESHOLD', 3, 5, 1],
  [(c) => c.observability.alertDelivery.healthWindowMs, 'ALERT_DELIVERY_HEALTH_WINDOW_MS', 3_600_000, 120_000, 60_000],
  [(c) => c.observability.alertDelivery.healthIntervalMs, 'ALERT_DELIVERY_HEALTH_INTERVAL_MS', 300_000, 30_000, 10_000],
  [(c) => c.observability.alertDelivery.statusTtlMs, 'ALERT_DELIVERY_STATUS_TTL_MS', 30 * 86_400_000, 7 * 86_400_000, 3_600_000],
  [(c) => c.observability.alertDelivery.statusRetentionIntervalMs, 'ALERT_DELIVERY_STATUS_RETENTION_INTERVAL_MS', 21_600_000, 600_000, 60_000],
  [(c) => c.kubernetes.requestTimeoutMs, 'K8S_REQUEST_TIMEOUT_MS', 10_000, 3000, 1],
  [(c) => c.pvcAutoExpand.ceilingFactor, 'PVC_AUTOEXPAND_CEILING_MULTIPLE', 4, 2, 1],
  [(c) => c.pvcAutoExpand.maxGi, 'PVC_AUTOEXPAND_MAX_GI', 500, 100, 1],
  [(c) => c.nodeDiskAutoExpand.ceilingFactor, 'NODE_DISK_AUTOEXPAND_CEILING_MULTIPLE', 4, 3, 1],
  [(c) => c.observability.alertDeliveryTimeoutMs, 'ALERT_DELIVERY_TIMEOUT_MS', 5000, 800, 1],
];

describe.each(INT_KNOBS)('%#: integer knob', (get, name, def, valid, floor) => {
  it(`${name}: defaults to ${def}`, async () => {
    delete process.env[name];
    touched.add(name);
    expect(get(await load())).toBe(def);
  });

  it(`${name}: reads the variable`, async () => {
    expect(get(await load({ [name]: String(valid) }))).toBe(valid);
  });

  it(`${name}: falls back to the default on garbage`, async () => {
    expect(get(await load({ [name]: '12abc' }))).toBe(def);
  });

  if (floor !== null) {
    it(`${name}: raises a value under the floor to ${floor}`, async () => {
      expect(get(await load({ [name]: String(floor - 1000_000_000) }))).toBe(floor);
    });
  }
});

describe('growth steps', () => {
  it('never lets a zero or negative step percent shrink a volume', async () => {
    const c = await load({ PVC_AUTOEXPAND_STEP_PERCENT: '-50', NODE_DISK_AUTOEXPAND_STEP_PERCENT: '0' });
    expect(c.pvcAutoExpand.stepFactor).toBe(1.01);
    expect(c.nodeDiskAutoExpand.stepFactor).toBe(1.01);
  });

  it('defaults to a 50% step', async () => {
    delete process.env.PVC_AUTOEXPAND_STEP_PERCENT;
    touched.add('PVC_AUTOEXPAND_STEP_PERCENT');
    expect((await load()).pvcAutoExpand.stepFactor).toBe(1.5);
  });
});

describe('switches', () => {
  it.each(['PVC_AUTOEXPAND_ENABLED', 'POSTGRES_RUNG_ENABLED', 'NODE_DISK_AUTOEXPAND_ENABLED'])(
    '%s: off by default, on for true, off for an unrecognised value', async (name) => {
      const key = ({
        PVC_AUTOEXPAND_ENABLED: (c: Config) => c.pvcAutoExpand.enabled,
        POSTGRES_RUNG_ENABLED: (c: Config) => c.postgresRung.enabled,
        NODE_DISK_AUTOEXPAND_ENABLED: (c: Config) => c.nodeDiskAutoExpand.enabled,
      } as Record<string, (c: Config) => boolean>)[name]!;
      delete process.env[name];
      touched.add(name);
      expect(key(await load())).toBe(false);
      expect(key(await load({ [name]: 'true' }))).toBe(true);
      expect(key(await load({ [name]: 'sure' }))).toBe(false);
    },
  );
});

describe('kubernetes service endpoint', () => {
  it('reads the kubelet-injected host and port per access, port defaulting to 443', async () => {
    const c = await load({ KUBERNETES_SERVICE_HOST: '10.0.0.9' });
    delete process.env.KUBERNETES_SERVICE_PORT;
    touched.add('KUBERNETES_SERVICE_PORT');
    expect(c.kubernetes.serviceHost).toBe('10.0.0.9');
    expect(c.kubernetes.servicePort).toBe('443');
    process.env.KUBERNETES_SERVICE_PORT = '6443';
    expect(c.kubernetes.servicePort).toBe('6443');
    delete process.env.KUBERNETES_SERVICE_HOST;
    expect(c.kubernetes.serviceHost).toBeUndefined();
  });
});
