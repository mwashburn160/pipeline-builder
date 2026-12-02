// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, jest } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  Config: { getAny: () => ({ serviceName: 'test-service' }) },
}));

const { routeLabel } = await import('../src/api/metrics.js');

describe('routeLabel', () => {
  it('uses the matched route pattern under its mount', () => {
    expect(routeLabel({ baseUrl: '/plugins', route: { path: '/:id' } } as never)).toBe('/plugins/:id');
  });

  it('masks concrete ids in the mount path (uuid, ObjectId, digits, any case)', () => {
    expect(routeLabel({ baseUrl: '/orgs/550E8400-E29B-41D4-A716-446655440000', route: { path: '/x' } } as never)).toBe('/orgs/:id/x');
    expect(routeLabel({ baseUrl: '/orgs/65f1c0ffee0123456789abcd', route: { path: '/x' } } as never)).toBe('/orgs/:id/x');
    expect(routeLabel({ baseUrl: '/users/123', route: { path: '/posts' } } as never)).toBe('/users/:id/posts');
  });

  it('keeps version-like segments that are not bare ids', () => {
    expect(routeLabel({ baseUrl: '/api/v2/plugins', route: { path: '/' } } as never)).toBe('/api/v2/plugins/');
  });

  it('collapses an unmatched request to its mount, or to <unmatched>', () => {
    expect(routeLabel({ baseUrl: '/pipelines', route: undefined } as never)).toBe('/pipelines/*');
    expect(routeLabel({ baseUrl: '', route: undefined } as never)).toBe('<unmatched>');
  });
});

describe('createMetricHelpers', () => {
  it('REGRESSION: a call whose label keys differ from the first use never throws into the caller', async () => {
    // @prometheus-io/client fixes a metric's label names on creation and THROWS on an
    // unknown one. These helpers run inside `finish` listeners, timers and
    // request handlers, where that throw is an uncaught exception or a 500 for
    // a request whose real work succeeded — the metric must lose, not the caller.
    const { Registry } = await import('@prometheus-io/client');
    const { createMetricHelpers } = await import('../src/api/metrics.js');
    const helpers = createMetricHelpers(new Registry());
    helpers.incCounter('drift_total', { reason: 'a' });
    expect(() => helpers.incCounter('drift_total', { reason: 'a', extra: 'b' })).not.toThrow();
    helpers.observe('drift_seconds', { route: 'r' }, 1);
    expect(() => helpers.observe('drift_seconds', { other: 'x' }, 1)).not.toThrow();
    helpers.setGauge('drift_gauge', { a: '1' }, 1);
    expect(() => helpers.setGauge('drift_gauge', { b: '1' }, 1)).not.toThrow();
  });
});

describe('the /metrics exposition (series the alerts and dashboards depend on)', () => {
  it('keeps every default/process series, the HTTP metrics and the service label', async () => {
    const { metricsHandler } = await import('../src/api/metrics.js');
    let body = '';
    const headers: Record<string, string> = {};
    const res = {
      set: (k: string, v: string) => { headers[k] = v; },
      end: (b: string) => { body = b; },
    };
    await metricsHandler()({} as never, res as never);
    expect(headers['Content-Type']).toMatch(/^text\/plain/);
    // Default metrics read by alert-rules.yml, Grafana and the ops-center catalog.
    for (const series of ['process_cpu_seconds_total', 'process_resident_memory_bytes', 'nodejs_external_memory_bytes']) {
      expect(body).toMatch(new RegExp(`^${series}\\{[^}]*service="test-service"`, 'm'));
    }
    // The HTTP metrics keep their names and types.
    expect(body).toContain('# TYPE http_request_duration_seconds histogram');
    expect(body).toContain('# TYPE http_requests_total counter');
    expect(body).toContain('# TYPE http_requests_by_org_total counter');
  });
});
