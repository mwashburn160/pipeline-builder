// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Exemption and scan lifecycles against a REAL Postgres (PGlite + the shipped
 * init script, as the application role under RLS):
 *
 *  - an exemption request whose expiry passed before review cannot be approved,
 *    is closed by the sweep, and can be re-requested before the sweep runs;
 *  - a rejection reason is only stored on a rejection;
 *  - the pre-expiry warning never stamps a row extended while its notice was in flight;
 *  - a due schedule never queues a second scan over one already pending/running;
 *  - a queued (pending) scan can be cancelled, and is then never claimed.
 */

import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// The audit sink is wired at service boot; these suites assert database state.
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ recordAudit: jest.fn() }));

const deliver = jest.fn<(...a: unknown[]) => Promise<{ ok: boolean }>>();
jest.unstable_mockModule('../src/helpers/notification-channels.js', () => ({
  inAppChannel: { deliver },
  getNotificationChannel: () => undefined,
}));

const { complianceExemptionService, CE_LAPSED } = await import('../src/services/compliance-exemption-service.js');
const { expireLapsedExemptions, warnExpiringExemptions } = await import('../src/helpers/exemption-expiry.js');
const { checkDueSchedules } = await import('../src/helpers/scan-scheduler.js');
const { complianceScanService } = await import('../src/services/compliance-scan-service.js');
const { executeScan } = await import('../src/helpers/scan-executor.js');

let tdb: TenantTestDb;
type PGlite = TenantTestDb['pglite'];
const owner = <T>(fn: (q: PGlite) => Promise<T>) => tdb.asOwner(fn);

const ORG = 'org-life';
const REQUESTER = 'user-requester';
const REVIEWER = 'user-reviewer';
const DAY = 86_400_000;

const asOrg = <T>(fn: () => Promise<T>, userId = REVIEWER) => asTenantContext({ orgId: ORG, userId }, fn);
const asSystem = <T>(fn: () => Promise<T>) => asTenantContext({ isSuperAdmin: true }, fn);

let ruleId: string;

async function seedExemption(over: { status?: string; expiresAt?: Date | null; createdBy?: string } = {}): Promise<{ id: string; entityId: string }> {
  const { rows } = await owner((q) => q.query<{ id: string; entity_id: string }>(
    `INSERT INTO compliance_exemptions (org_id, rule_id, entity_type, entity_id, reason, status, expires_at, created_by, updated_by)
     VALUES ($1, $2, 'pipeline', gen_random_uuid(), 'why', $3, $4, $5, $5) RETURNING id, entity_id`,
    [ORG, ruleId, over.status ?? 'pending', over.expiresAt === undefined ? null : over.expiresAt, over.createdBy ?? REQUESTER],
  ));
  return { id: rows[0]!.id, entityId: rows[0]!.entity_id };
}

async function exemptionRow(id: string) {
  const { rows } = await owner((q) => q.query<{ status: string; rejection_reason: string | null; expiry_warned_at: Date | null; created_by: string }>(
    'SELECT status, rejection_reason, expiry_warned_at, created_by FROM compliance_exemptions WHERE id = $1', [id],
  ));
  return rows[0]!;
}

beforeAll(async () => {
  tdb = await bootTenantDb();
}, 120_000);

afterAll(async () => {
  await tdb?.close();
});

beforeEach(async () => {
  deliver.mockReset();
  deliver.mockResolvedValue({ ok: true });
  await owner(async (q) => {
    await q.exec('DELETE FROM compliance_exemptions; DELETE FROM compliance_scans; DELETE FROM compliance_scan_schedules; DELETE FROM compliance_rules;');
    const { rows } = await q.query<{ id: string }>(
      "INSERT INTO compliance_rules (org_id, name, target, created_by, updated_by) VALUES ($1, 'r', 'pipeline', 'u', 'u') RETURNING id", [ORG],
    );
    ruleId = rows[0]!.id;
  });
});

describe('exemption review and lapse', () => {
  it('refuses to approve a pending request whose expiry already passed', async () => {
    const { id } = await seedExemption({ expiresAt: new Date(Date.now() - DAY) });
    await expect(asOrg(() => complianceExemptionService.review(id, ORG, REVIEWER, 'approved'))).rejects.toThrow(CE_LAPSED);
    expect((await exemptionRow(id)).status).toBe('pending');
  });

  it('still lets a reviewer reject a lapsed request', async () => {
    const { id } = await seedExemption({ expiresAt: new Date(Date.now() - DAY) });
    await asOrg(() => complianceExemptionService.review(id, ORG, REVIEWER, 'rejected', 'too late'));
    expect(await exemptionRow(id)).toMatchObject({ status: 'rejected', rejection_reason: 'too late' });
  });

  it('stores no rejection reason on an approval', async () => {
    const { id } = await seedExemption({ expiresAt: new Date(Date.now() + 30 * DAY) });
    await asOrg(() => complianceExemptionService.review(id, ORG, REVIEWER, 'approved', 'stray text'));
    expect(await exemptionRow(id)).toMatchObject({ status: 'approved', rejection_reason: null });
  });

  it('reopens a lapsed pending request for a new requester instead of 409-ing until the sweep', async () => {
    const { id, entityId } = await seedExemption({ expiresAt: new Date(Date.now() - DAY) });
    const reopened = await asOrg(() => complianceExemptionService.create({
      ruleId, entityType: 'pipeline', entityId, reason: 'again', expiresAt: new Date(Date.now() + 10 * DAY).toISOString(),
    }, ORG, REVIEWER), REVIEWER);
    expect(reopened.id).toBe(id);
    expect(await exemptionRow(id)).toMatchObject({ status: 'pending', created_by: REVIEWER });
  });

  it('the sweep closes a pending request that lapsed unreviewed', async () => {
    const { id } = await seedExemption({ expiresAt: new Date(Date.now() - DAY) });
    const live = await seedExemption({ expiresAt: new Date(Date.now() + DAY) });
    await asSystem(() => expireLapsedExemptions(new Date()));
    expect((await exemptionRow(id)).status).toBe('expired');
    expect((await exemptionRow(live.id)).status).toBe('pending');
  });
});

describe('pre-expiry warning', () => {
  it('does not stamp a row extended past the horizon while its notice was in flight', async () => {
    const { id } = await seedExemption({ status: 'approved', expiresAt: new Date(Date.now() + 2 * DAY) });
    deliver.mockImplementation(async () => {
      // An approver extends it concurrently (the extension clears the stamp).
      await owner((q) => q.query("UPDATE compliance_exemptions SET expires_at = now() + interval '60 days', expiry_warned_at = NULL WHERE id = $1", [id]));
      return { ok: true };
    });
    await asSystem(() => warnExpiringExemptions(new Date()));
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await exemptionRow(id)).expiry_warned_at).toBeNull();
  });

  it('stamps the rows it warned about', async () => {
    const { id } = await seedExemption({ status: 'approved', expiresAt: new Date(Date.now() + 2 * DAY) });
    await asSystem(() => warnExpiringExemptions(new Date()));
    expect((await exemptionRow(id)).expiry_warned_at).not.toBeNull();
  });
});

describe('scheduled scans', () => {
  async function seedDueSchedule(): Promise<string> {
    const { rows } = await owner((q) => q.query<{ id: string }>(
      `INSERT INTO compliance_scan_schedules (org_id, target, cron_expression, next_run_at, created_by, updated_by)
       VALUES ($1, 'pipeline', '0 * * * *', now() - interval '1 minute', 'u', 'u') RETURNING id`, [ORG],
    ));
    return rows[0]!.id;
  }
  const scans = () => owner((q) => q.query<{ status: string; triggered_by: string }>('SELECT status, triggered_by FROM compliance_scans ORDER BY created_at')).then((r) => r.rows);
  const nextRunAt = (id: string) => owner((q) => q.query<{ next_run_at: Date }>('SELECT next_run_at FROM compliance_scan_schedules WHERE id = $1', [id])).then((r) => r.rows[0]!.next_run_at);

  it('queues a scan for a due schedule', async () => {
    const id = await seedDueSchedule();
    await asSystem(() => checkDueSchedules());
    expect(await scans()).toEqual([{ status: 'pending', triggered_by: 'scheduled' }]);
    expect((await nextRunAt(id)).getTime()).toBeGreaterThan(Date.now());
  });

  it('advances, without queuing a second scan, while one of the same target is still running', async () => {
    const id = await seedDueSchedule();
    await owner((q) => q.query("INSERT INTO compliance_scans (org_id, target, status, triggered_by, user_id, started_at) VALUES ($1, 'pipeline', 'running', 'scheduled', 'u', now())", [ORG]));
    await asSystem(() => checkDueSchedules());
    expect(await scans()).toEqual([{ status: 'running', triggered_by: 'scheduled' }]);
    expect((await nextRunAt(id)).getTime()).toBeGreaterThan(Date.now());
  });
});

describe('scan cancel', () => {
  it('cancels a queued scan, which the executor then never claims', async () => {
    const scan = await asOrg(() => complianceScanService.create(ORG, REVIEWER, 'pipeline', false));
    const cancelled = await asOrg(() => complianceScanService.cancel(scan.id, ORG, REVIEWER));
    expect(cancelled).toMatchObject({ id: scan.id, status: 'cancelled', cancelledBy: REVIEWER });
    await executeScan(scan.id);
    const { rows } = await owner((q) => q.query<{ status: string; started_at: Date | null }>('SELECT status, started_at FROM compliance_scans WHERE id = $1', [scan.id]));
    expect(rows[0]).toEqual({ status: 'cancelled', started_at: null });
  });
});
