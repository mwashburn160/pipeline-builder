// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The gateway's Content-Security-Policy and security headers, pinned on all
 * four targets.
 *
 * App documents carry the frontend's per-request nonce policy
 * (frontend/src/lib/csp.ts); API responses carry helmet's. nginx must never add
 * a SECOND CSP to either (the browser intersects two policies), so its own is a
 * fallback keyed on the upstream having sent none, and it is the no-content
 * policy: nothing that gets it should run script. The other security headers
 * have one source, the gateway, which hides an upstream copy so each header
 * reaches the browser once.
 */

import { describe, expect, it } from '@jest/globals';
import { ALL_TARGETS, read } from '../src/index.js';

/** The directives of a policy string, keyed by name. */
function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...values] = d.split(/\s+/);
    return [name, values];
  }));
}

/** Server-level text of the main gateway server (before its first location). */
function serverPreamble(conf: string): string {
  const start = conf.indexOf('# Security Headers');
  expect(start).toBeGreaterThan(-1);
  return conf.slice(start, conf.indexOf('\n        location ', start));
}

describe.each(ALL_TARGETS.map((t) => [t]))('%s nginx.conf', (target) => {
  const conf = read(`${target}/nginx/nginx.conf`);

  it('keys the CSP fallback on the upstream having sent none', () => {
    const map = conf.match(/map \$upstream_http_content_security_policy \$pb_csp_fallback \{([^}]*)\}/);
    expect(map).not.toBeNull();
    expect(map![1]).toMatch(/default\s+"";/);
  });

  it('falls back to the no-content policy', () => {
    const map = conf.match(/map \$upstream_http_content_security_policy \$pb_csp_fallback \{\s*""\s+"([^"]*)";/);
    expect(map).not.toBeNull();
    expect(Object.fromEntries(directives(map![1]))).toEqual({
      'default-src': ["'none'"],
      'frame-ancestors': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
    });
    expect(map![1]).not.toMatch(/unsafe-(inline|eval)/);
  });

  it('sets the CSP only from the fallback map, once', () => {
    const csp = conf.match(/add_header\s+Content-Security-Policy\b[^;]*;/g) ?? [];
    expect(csp).toEqual(['add_header Content-Security-Policy $pb_csp_fallback always;']);
  });

  it('keys Referrer-Policy on the upstream having sent none', () => {
    const map = conf.match(/map \$upstream_http_referrer_policy \$pb_referrer_policy_fallback \{([^}]*)\}/);
    expect(map).not.toBeNull();
    expect(map![1]).toMatch(/""\s+"strict-origin-when-cross-origin";/);
    expect(map![1]).toMatch(/default\s+"";/);
    expect(conf.match(/add_header\s+Referrer-Policy\b[^;]*;/g)).toEqual([
      'add_header Referrer-Policy $pb_referrer_policy_fallback always;',
    ]);
  });

  it('owns X-Frame-Options, nosniff, HSTS and Permissions-Policy, hiding an upstream copy', () => {
    const server = serverPreamble(conf);
    for (const header of ['X-Frame-Options', 'X-Content-Type-Options', 'Strict-Transport-Security', 'Permissions-Policy']) {
      expect(server).toContain(`proxy_hide_header ${header};`);
      expect(server).toMatch(new RegExp(`add_header ${header} "[^"]+" always;`));
    }
    expect(server).toContain('add_header X-Frame-Options "DENY" always;');
    expect(server).toContain('add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;');
  });

  it('forwards the scheme to the frontend (its CSP adds upgrade-insecure-requests on HTTPS)', () => {
    const block = conf.match(/location \/ \{\s*set \$service "frontend";([^}]*)\}/);
    expect(block).not.toBeNull();
    expect(block![1]).toMatch(/proxy_set_header X-Forwarded-Proto \$(scheme|http_x_forwarded_proto);/);
  });

  it('serves /health without a location add_header (it would drop the server-level headers)', () => {
    const block = conf.match(/location \/health \{([^}]*)\}/);
    expect(block).not.toBeNull();
    expect(block![1]).not.toMatch(/^\s*add_header\b/m);
    expect(block![1]).toContain('default_type application/json;');
  });
});

describe('the four gateway CSP fallbacks', () => {
  it('are identical', () => {
    const maps = ALL_TARGETS.map((t) =>
      read(`${t}/nginx/nginx.conf`).match(/map \$upstream_http_content_security_policy \$pb_csp_fallback \{[^}]*\}/)?.[0]);
    expect(new Set(maps).size).toBe(1);
  });

  it('use one HSTS value everywhere, admin consoles included', () => {
    const files = ALL_TARGETS.map((t) => `${t}/nginx/nginx.conf`)
      .concat(['deploy/aws/ec2', 'deploy/aws/eks'].flatMap((t) => [`${t}/nginx/admin-consoles.conf`, `${t}/nginx/rustfs-console.conf`]));
    const values = new Set(files.flatMap((f) =>
      [...read(f).matchAll(/add_header Strict-Transport-Security "([^"]+)"/g)].map((m) => m[1])));
    expect([...values]).toEqual(['max-age=63072000; includeSubDomains']);
  });
});

describe('Grafana', () => {
  // The gateway adds no CSP on /grafana/ (its location-level add_header drops
  // the server fallback), so Grafana's own nonce-based policy is the only one.
  it.each([
    ['deploy/local/docker', 'deploy/local/docker/docker-compose.yml', /GF_SECURITY_CONTENT_SECURITY_POLICY: "true"/],
    ...['deploy/local/minikube', 'deploy/aws/ec2', 'deploy/aws/eks'].map((t) =>
      [t, `${t}/k8s/grafana.yaml`, /- name: GF_SECURITY_CONTENT_SECURITY_POLICY\n\s+value: "true"/] as const),
  ])('%s enables its built-in CSP', (_target, file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
});
