// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Alloy stores each service's WHOLE JSON record as the log line.
 *
 * It used to rewrite the line to the record's `message` (`stage.output
 * { source = "msg" }`), which discarded every other field at ingest — `error`,
 * `status`, `code`, `requestId`, `trace_id` — so the reason a warning was logged
 * never reached Loki and the log view could not show it. Keeping the record is
 * only safe while the ingest masking still runs over it, and the tenancy routing
 * is untouched, so both are pinned here for every target.
 */
import { describe, it, expect } from '@jest/globals';
import { read } from '../src/index.js';

const TARGETS = ['aws/eks', 'aws/ec2', 'local/docker', 'local/minikube'];
const configOf = (t: string) => read(`deploy/${t}/config/alloy/config.alloy`);
/** The config without comments, so a mention in prose never satisfies or fails a check. */
const code = (t: string) => configOf(t).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

describe.each(TARGETS)('Alloy on %s', (target) => {
  it('keeps the whole JSON record as the line (no stage.output)', () => {
    expect(code(target)).not.toMatch(/stage\.output\s*\{/);
  });

  it('still masks the stored line at ingest', () => {
    const src = configOf(target);
    expect(src).toContain('// BEGIN generated-masking');
    expect(src).toContain('// END generated-masking');
    const block = src.slice(src.indexOf('// BEGIN generated-masking'), src.indexOf('// END generated-masking'));
    expect((block.match(/stage\.replace\s*\{/g) ?? []).length).toBeGreaterThan(5);
    // Masking runs inside the same pipeline that writes to Loki.
    expect(src.indexOf('// END generated-masking')).toBeLessThan(src.indexOf('loki.write "default"'));
  });

  it('routes each line by logTenant (the logger clears it for a cross-org line), defaulting to _infra', () => {
    // NOT by orgId: a line about ANOTHER org keeps that org's id in `orgId` for
    // sysadmins, and must not land in that org's tenant (api-core logger).
    expect(code(target)).toMatch(/logTenant\s*=\s*"logTenant"/);
    expect(code(target)).toContain('template = "{{ if .logTenant }}{{ .logTenant }}{{ else }}_infra{{ end }}"');
    expect(code(target)).not.toContain('{{ if .orgId }}');
    expect(code(target)).toMatch(/stage\.tenant\s*\{\s*source\s*=\s*"tenant_id"/);
  });

  it('adds no stream label beyond the existing low-cardinality set', () => {
    const labelBlocks = [...code(target).matchAll(/stage\.labels\s*\{\s*values\s*=\s*\{([^}]*)\}/g)].map((m) => m[1]!);
    const labels = labelBlocks.flatMap((b) => [...b.matchAll(/(\w+)\s*=/g)].map((m) => m[1]!)).sort();
    // Docker discovers container/service via relabel rules, not stage.labels.
    const expected = target === 'local/docker'
      ? ['actor', 'event', 'eventCategory', 'level', 'pluginName', 'service_name']
      : ['actor', 'container', 'event', 'eventCategory', 'level', 'pluginName', 'pod', 'service', 'service_name'];
    expect(labels).toEqual(expected);
  });
});
