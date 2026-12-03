// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin BUILD reports (Reports → Plugins → Builds), against a REAL Postgres.
 *
 * They read `pipeline_events` rows with `event_source = 'plugin-build'`, whose
 * plugin name lives in `detail->>'pluginName'`. The table ALSO has a
 * `plugin_name` column (per-plugin runtime telemetry, set on ACTION rows), so a
 * query that selects `detail->>'pluginName' AS plugin_name` and then groups by
 * the bare name `plugin_name` groups by the COLUMN — Postgres resolves an
 * unqualified GROUP BY name to an input column before an output alias — and
 * fails with "must appear in the GROUP BY clause". These run the service methods
 * the routes call, as the application role under the init script's RLS, single
 * org and cross-org (the operator's failures view, under a sysadmin context).
 */

import { randomUUID } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { runWithTenantContext } from '../src/database/tenancy.js';
import { reportingService } from '../src/api/reporting-service.js';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '../src/testing/index.js';

let tdb: TenantTestDb;
const owner = <T>(fn: (q: PGlite) => Promise<T>) => tdb.asOwner(fn);

const ORG = 'org-builds';
const OTHER = 'org-other';
const FROM = '2026-11-01T00:00:00Z';
const TO = '2026-12-01T00:00:00Z';
const asOrg = <T>(fn: () => Promise<T>, orgId = ORG) => asTenantContext({ orgId }, fn);

interface BuildSeed { orgId?: string; plugin: string; status: string; durationMs?: number | null; error?: string | null; at?: string }

async function seedBuild(s: BuildSeed): Promise<void> {
  await owner((db) => db.query(
    `INSERT INTO pipeline_events
       (id, org_id, event_source, event_type, status, error_message, started_at, completed_at, duration_ms, detail)
     VALUES ($1, $2, 'plugin-build', 'BUILD', $3, $4, $5, $5, $6, $7::jsonb)`,
    [randomUUID(), s.orgId ?? ORG, s.status, s.error ?? null, s.at ?? '2026-11-30T10:00:00Z',
      s.durationMs === undefined ? 60_000 : s.durationMs, JSON.stringify({ pluginName: s.plugin })],
  ));
}

beforeAll(async () => {
  tdb = await bootTenantDb();
  await seedBuild({ plugin: 'eslint', status: 'completed', durationMs: 40_000 });
  await seedBuild({ plugin: 'eslint', status: 'completed', durationMs: 80_000 });
  await seedBuild({ plugin: 'eslint', status: 'failed', durationMs: 20_000, error: 'npm ERR! 404' });
  await seedBuild({ plugin: 'trivy', status: 'completed', durationMs: 120_000 });
  await seedBuild({ plugin: 'trivy', status: 'failed', durationMs: null, error: 'grype gate' });
  await seedBuild({ plugin: 'trivy', status: 'failed', durationMs: 5_000, error: 'grype gate' });
  await seedBuild({ plugin: 'cypress', status: 'started', durationMs: null });
  await seedBuild({ orgId: OTHER, plugin: 'semgrep', status: 'failed', durationMs: 9_000, error: 'boom' });
}, 120_000);

afterAll(async () => { await tdb?.close(); });

describe('build success rate', () => {
  it('runs, finished builds only', async () => {
    const rows = await asOrg(() => reportingService.getBuildSuccessRate(ORG, 'week', FROM, TO));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ succeeded: 3, failed: 3 });
  });
});

describe('build duration', () => {
  it('runs, and groups by the plugin the BUILD event names', async () => {
    const rows = await asOrg(() => reportingService.getBuildDuration(ORG, FROM, TO));
    expect(rows).toEqual([
      { plugin_name: 'trivy', avg_ms: 62_500, max_ms: 120_000, builds: 2 },
      { plugin_name: 'eslint', avg_ms: 46_667, max_ms: 80_000, builds: 3 },
    ]);
  });

  it('reads a rollup subtree', async () => {
    const rows = await asOrg(() => reportingService.getBuildDuration(ORG, FROM, TO, [ORG, OTHER]));
    expect(rows.map((r) => r.plugin_name).sort()).toEqual(['eslint', 'semgrep', 'trivy']);
  });
});

describe('build failures', () => {
  it('runs for one org, top error first', async () => {
    const rows = await asOrg(() => reportingService.getBuildFailures(ORG, FROM, TO, 10));
    expect(rows[0]).toMatchObject({ plugin_name: 'trivy', error_message: 'grype gate', occurrences: 2 });
    expect(rows).toHaveLength(2);
  });

  it('runs across every org for the operator (sysadmin context)', async () => {
    const rows = await runWithTenantContext({ isSuperAdmin: true }, () => reportingService.getPlatformBuildFailures(FROM, TO, 10));
    expect(rows.map((r) => r.plugin_name).sort()).toEqual(['eslint', 'semgrep', 'trivy']);
  });
});
