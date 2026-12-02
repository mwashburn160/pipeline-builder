// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for queue/vuln-rescan: the nightly pass over (a) every active image
 * plugin and (b) every listed version FROM ITS OWN public image, deduplicated
 * by digest (DB refresh, per-row persistence incl. fixable counts and the
 * scan flag, new critical/high detection, advisory drafts and N31, failure
 * isolation), the tick's stale detection off the last-completed timestamp in
 * Redis, and the leader-locked scheduler. The database is the in-memory fake
 * ecosystem db; the scanner is mocked.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { drizzleMock, stubModule } from '@pipeline-builder/api-core/testing';
import { createFakeEcosystemDb } from './helpers/fake-ecosystem-db.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const db = createFakeEcosystemDb();

// -- scanner ------------------------------------------------------------------
const mockRefreshVulnDb = jest.fn<(...a: any[]) => Promise<void>>();
const DB_BUILT_AT = new Date('2026-09-21T00:00:00Z');
const mockAssertVulnDbFresh = jest.fn<(...a: any[]) => Promise<Date>>();
const mockVulnDbBuiltAt = jest.fn<(...a: any[]) => Promise<Date | null>>(async () => DB_BUILT_AT);
class MockVulnDbStaleError extends Error {}
const mockScanPluginImage = jest.fn<(...a: any[]) => Promise<any>>();
const mockInspectRunAsRoot = jest.fn<(...a: any[]) => Promise<boolean>>();
const mockOnNewCriticalOrHigh = jest.fn();
const key = (f: any) => `${f.id}|${f.packageName}|${f.packageVersion}`;
jest.unstable_mockModule('../src/helpers/vuln-scan.js', () => ({
  refreshVulnDb: mockRefreshVulnDb,
  assertVulnDbFresh: mockAssertVulnDbFresh,
  vulnDbBuiltAt: mockVulnDbBuiltAt,
  VulnDbStaleError: MockVulnDbStaleError,
  scanPluginImage: mockScanPluginImage,
  inspectRunAsRoot: mockInspectRunAsRoot,
  onNewCriticalOrHigh: mockOnNewCriticalOrHigh,
  // The real builder is covered by vuln-scan.test.ts; this keeps the fields the rescan reads back.
  scanSummary: (scan: any, input: any) => ({
    critical: scan.critical,
    high: scan.high,
    findings: scan.findings,
    truncated: false,
    waived: input.waived.map(key),
    trigger: input.trigger,
    imageDigest: input.imageDigest,
    uncataloguedBinaries: input.uncataloguedBinaries ?? [],
  }),
  scanColumns: (scan: any) => ({
    vulnCritical: scan.critical,
    vulnHigh: scan.high,
    vulnMedium: scan.medium,
    vulnLow: scan.low,
    vulnCriticalFixable: scan.criticalFixable,
    vulnHighFixable: scan.highFixable,
    scannedAt: scan.scannedAt,
  }),
}));

// -- advisory drafts, installers, listings, N31 ---------------------------------
const mockOpenRescanDraft = jest.fn<(...a: any[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/services/ecosystem/advisories.js', () => ({ openRescanDraft: mockOpenRescanDraft }));
const mockInstallingOrgs = jest.fn<(...a: any[]) => Promise<Array<{ orgId: string; install: null }>>>();
jest.unstable_mockModule('../src/services/ecosystem/install-notify.js', () => ({ installingOrgs: mockInstallingOrgs }));
const LISTING = { id: 'l-1', name: 'lint', state: 'listed', publisherId: 'pub-1' };
// A TENANT publisher: `ownerOrgId` is its own org, never the system org. The
// rescan keys the vulnerability-waiver decision on this, so the field is
// load-bearing rather than decoration — see the orgId assertions below.
const PUBLISHER = { id: 'pub-1', handle: 'acme', tier: 'verified', suspendedAt: null, ownerOrgId: 'org-acme' };
jest.unstable_mockModule('../src/services/ecosystem/store.js', () => ({
  listings: { byId: async (id: string) => (id === LISTING.id ? LISTING : null) },
  publishers: { byId: async (id: string) => (id === PUBLISHER.id ? PUBLISHER : null) },
}));
const mockNotifyRescanFindings = jest.fn<(...a: any[]) => Promise<number>>();
const mockNotifyAcceptancesLapsed = jest.fn<(...a: any[]) => Promise<number>>(async () => 0);
jest.unstable_mockModule('../src/services/plugin-security-notifications.js', () => ({ notifyRescanFindings: mockNotifyRescanFindings, notifyAcceptancesLapsed: mockNotifyAcceptancesLapsed }));
// The toolchain hygiene notice (its own suite: toolchain-hygiene.test.ts); here only WHEN it fires.
const mockNotifyToolchainHygiene = jest.fn<(...a: any[]) => Promise<unknown>>(async () => ({ orgDefaultOrgs: 0, pinnedOrgs: 0 }));
jest.unstable_mockModule('../src/services/toolchain-hygiene.js', () => ({ notifyToolchainHygiene: mockNotifyToolchainHygiene }));
// The kept-setup-image sweep rides the scheduler tick (its own suite: kept-setup-images.test.ts).
const mockSweepKeptSetupImages = jest.fn<(...a: any[]) => Promise<unknown>>(async () => ({ discarded: 0, remaining: 0 }));
jest.unstable_mockModule('../src/services/kept-setup-images.js', () => ({ sweepKeptSetupImages: mockSweepKeptSetupImages }));

// -- metrics / scheduler ------------------------------------------------------
const mockSetGauge = jest.fn();
const mockResetGauge = jest.fn();
const mockIncCounter = jest.fn();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { setGauge: mockSetGauge, resetGauge: mockResetGauge, incCounter: mockIncCounter }));
const mockCreateScheduler = jest.fn((opts: any) => ({ opts, start: jest.fn(), stop: jest.fn() }));
const mockReportVulnWaivers = jest.fn();
jest.unstable_mockModule('../src/helpers/waiver-report.js', () => ({ reportVulnWaivers: mockReportVulnWaivers }));
const mockRecordAudit = jest.fn();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ createScheduler: mockCreateScheduler, recordAudit: mockRecordAudit }));
const mockHealthRedis = { get: jest.fn(), set: jest.fn() };
jest.unstable_mockModule('../src/queue/connections.js', () => ({ getHealthRedisConnection: () => mockHealthRedis }));
jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  Config: { get: () => ({ host: 'registry', port: 5000, network: '', http: true }) },
}));

// -- fake database ------------------------------------------------------------
const tenantContexts: unknown[] = [];
/** The tenant context each exposure sync ran in, beside its arguments. */
const syncContexts: unknown[] = [];
let currentContext: unknown = null;
const mockSyncVersionExposures = jest.fn<(...a: any[]) => Promise<{ opened: number; closed: number }>>(async () => {
  syncContexts.push(currentContext);
  return { opened: 0, closed: 0 };
});
jest.unstable_mockModule('drizzle-orm', () => drizzleMock(db.ops));
let mockPipelinesOnVersion: () => Array<{ orgId: string }> = () => [];
let mockLapsed: () => unknown[] = () => [];
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  ...db.pipelineData,
  syncVersionExposures: mockSyncVersionExposures,
  // The soft-deleted-but-still-referenced safety net: the in-memory db has no
  // pipelines, so the predicate contributes nothing (an `or` part of undefined).
  versionReferencedPredicate: () => undefined,
  pipelinesOnVersion: async () => mockPipelinesOnVersion(),
  reopenLapsedAcceptances: async () => mockLapsed(),
  runWithTenantContext: async (ctx: unknown, fn: () => unknown) => {
    tenantContexts.push(ctx);
    currentContext = ctx;
    try { return await fn(); } finally { currentContext = null; }
  },
}));

const rescan = await import('../src/queue/vuln-rescan.js');

const DIGEST = (c: string) => `sha256:${c.repeat(64)}`;
const finding = (id: string, severity: 'critical' | 'high' = 'critical', fixedIn: string[] = ['3.0.2']) =>
  ({ id, severity, packageName: 'openssl', packageVersion: '3.0.1', fixedIn });
const scan = (c: number, h: number, over: Record<string, unknown> = {}) => ({
  critical: c, high: h, medium: 0, low: 0, criticalFixable: 0, highFixable: 0, scannedAt: new Date('2026-09-21'), findings: [], dbBuiltAt: DB_BUILT_AT, ...over,
});
/** The previous scan's summary — the rescan's baseline for "new". */
const summary = (findings: any[], over: Record<string, unknown> = {}) => ({
  critical: findings.filter((f) => f.severity === 'critical').length, findings, truncated: false, waived: [], ...over,
});
/** What scanPluginImage resolves for a completed scan. */
const scanned = (sc: unknown, uncataloguedBinaries: string[] | null = []) => ({ scan: sc, packages: [], uncataloguedBinaries });

function plugin(id: string, over: Record<string, unknown> = {}) {
  return db.seed('plugins', {
    id,
    orgId: 'org-1',
    name: `p-${id}`,
    version: '1.0.0',
    imageDigest: DIGEST('a'),
    isActive: true,
    vulnCritical: 0,
    vulnHigh: 0,
    scannedAt: new Date('2026-09-01'),
    scanFlaggedAt: null,
    scanSummary: summary([]),
    runAsRoot: false,
    createdBy: 'u-1',
    ...over,
  });
}
function listed(id: string, over: Record<string, unknown> = {}) {
  return db.seed('plugin_listing_versions', {
    id,
    listingId: LISTING.id,
    version: '1.0.0',
    imageDigest: DIGEST('b'),
    imageRepository: 'public/acme/lint',
    vulnCritical: 0,
    vulnHigh: 0,
    scannedAt: new Date('2026-09-01'),
    scanFlaggedAt: null,
    scanSummary: summary([]),
    imageCollectedAt: null,
    ...over,
  });
}
const pluginRow = (id: string) => db.tables.plugins!.find((r) => r.id === id)!;
const listedRow = (id: string) => db.tables.plugin_listing_versions!.find((r) => r.id === id)!;

beforeEach(() => {
  jest.clearAllMocks();
  db.reset();
  tenantContexts.length = 0;
  syncContexts.length = 0;
  mockOpenRescanDraft.mockResolvedValue({ id: 'adv-1' });
  mockRefreshVulnDb.mockResolvedValue(undefined);
  mockAssertVulnDbFresh.mockResolvedValue(DB_BUILT_AT);
  mockScanPluginImage.mockResolvedValue(scanned(scan(0, 0)));
  mockInstallingOrgs.mockResolvedValue([]);
  mockNotifyRescanFindings.mockResolvedValue(1);
});
afterEach(() => {
  delete process.env.PLUGIN_RESCAN_ENABLED;
  delete process.env.PLUGIN_RESCAN_LOCK_TTL_MS;
  delete process.env.PLUGIN_RESCAN_SCHEDULE;
  delete process.env.PLUGIN_RESCAN_TIMEZONE;
  delete process.env.PLUGIN_VULN_MAX_FINDINGS;
  delete process.env.PLUGIN_VULN_WAIVERS;
  delete process.env.PLUGIN_VULN_GATE_KEV;
});

describe('rescanAllPlugins — (a) tenant plugin rows', () => {
  it('forces a DB refresh and checks its age, then rescans every image plugin across orgs as superadmin', async () => {
    plugin('1');
    plugin('2', { orgId: 'org-2', imageDigest: DIGEST('c') });
    mockScanPluginImage
      .mockResolvedValueOnce(scanned(scan(0, 1, { medium: 2, low: 3, highFixable: 1 })))
      .mockResolvedValueOnce(scanned(scan(1, 0)));

    const r = await rescan.rescanAllPlugins();

    expect(mockRefreshVulnDb).toHaveBeenCalledWith({ force: true });
    expect(mockRefreshVulnDb.mock.invocationCallOrder[0]!).toBeLessThan(mockAssertVulnDbFresh.mock.invocationCallOrder[0]!);
    expect(mockAssertVulnDbFresh.mock.invocationCallOrder[0]!).toBeLessThan(mockScanPluginImage.mock.invocationCallOrder[0]!);
    expect(tenantContexts).toEqual([{ isSuperAdmin: true }]);
    // The pass's DB build time rides every scan (read once, not per image).
    expect(mockScanPluginImage).toHaveBeenCalledWith({ orgId: 'org-1', name: 'p-1', imageDigest: DIGEST('a') }, expect.objectContaining({ host: 'registry' }), 'rescan', { dbBuiltAt: DB_BUILT_AT });
    expect(r).toEqual({
      total: 2,
      rescanned: 2,
      failed: 0,
      listed: 0,
      // Counts grew, but no finding IDENTITY is new (the scans itemize none).
      newCriticalOrHigh: 0,
      advisoryDrafts: 0,
      flagged: 0,
      catalog: { critical: 1, high: 1, medium: 2, low: 3 },
    });
    expect(pluginRow('1')).toMatchObject({ vulnCritical: 0, vulnHigh: 1, vulnMedium: 2, vulnLow: 3, vulnCriticalFixable: 0, vulnHighFixable: 1, scanFlaggedAt: null, scanFlag: null });
    expect(pluginRow('1').scanSummary).toMatchObject({ trigger: 'rescan', imageDigest: DIGEST('a'), high: 1 });
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_catalog_findings', { severity: 'critical' }, 1);
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_plugins', { state: 'total' }, 2);
  });

  it('skips deleted and image-less rows, and pages by id', async () => {
    plugin('del', { deletedAt: new Date() });
    plugin('noimg', { imageDigest: null });
    for (let i = 0; i < 205; i++) plugin(`r${String(i).padStart(4, '0')}`, { imageDigest: DIGEST('a') });
    const r = await rescan.rescanAllPlugins();
    expect(r.total).toBe(205);
    // One digest across all of them: scanned ONCE.
    expect(mockScanPluginImage).toHaveBeenCalledTimes(1);
  });

  it('REGRESSION: rescans an INACTIVE version too — pipelines pinned to its digest still run it', async () => {
    plugin('off', { isActive: false });
    const r = await rescan.rescanAllPlugins();
    expect(r).toMatchObject({ total: 1, rescanned: 1 });
  });

  it('REFUSES to run on a DB older than PLUGIN_VULN_DB_MAX_AGE_HOURS — nothing is scanned or stamped', async () => {
    plugin('1');
    mockAssertVulnDbFresh.mockRejectedValue(new MockVulnDbStaleError('vulnerability DB was built … older than 36h'));
    await expect(rescan.rescanAllPlugins()).rejects.toBeInstanceOf(MockVulnDbStaleError);
    expect(mockScanPluginImage).not.toHaveBeenCalled();
    expect(pluginRow('1').scannedAt).toEqual(new Date('2026-09-01'));
  });

  it('flags a version whose FIXABLE criticals exceed PLUGIN_VULN_MAX_FINDINGS, keeps the first flag time, and clears it when resolved', async () => {
    plugin('1', { vulnCritical: 0 });
    const findings = [finding('CVE-1'), finding('CVE-2', 'critical', [])];
    mockScanPluginImage.mockResolvedValue(scanned(scan(2, 0, { criticalFixable: 1, findings })));

    await rescan.rescanAllPlugins();
    const flaggedAt = pluginRow('1').scanFlaggedAt as Date;
    expect(flaggedAt).toBeInstanceOf(Date);
    expect(pluginRow('1').scanFlag).toEqual({ gated: 1, high: 0, maxFindings: 0, findings: [finding('CVE-1')] });

    // Still flagged next pass: the flag keeps its original time.
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlaggedAt).toBe(flaggedAt);

    // Resolved (rebuilt / fixed upstream): unflagged.
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 0, findings: [finding('CVE-2', 'critical', [])] })));
    await rescan.rescanAllPlugins();
    expect(pluginRow('1')).toMatchObject({ scanFlaggedAt: null, scanFlag: null });

    // Each TRANSITION is audited once — not the pass where it merely stayed flagged.
    const actions = mockRecordAudit.mock.calls.map((c: any) => c[0].action);
    expect(actions).toEqual(['plugin.vuln.flagged', 'plugin.vuln.cleared']);
    expect(mockRecordAudit.mock.calls[0]![0]).toMatchObject({
      actorId: 'system',
      orgId: 'org-1',
      targetType: 'plugin',
      targetId: '1',
      details: expect.objectContaining({ gated: 1, findings: ['CVE-1'], imageDigest: DIGEST('a'), trigger: 'rescan' }),
    });
  });

  it('flags an UNFIXABLE KEV-listed Critical under PLUGIN_VULN_GATE_KEV (default on)', async () => {
    plugin('1');
    const kev = { ...finding('CVE-KEV', 'critical', []), kev: true };
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { findings: [kev] })));
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlag).toEqual({ gated: 1, high: 0, maxFindings: 0, kev: 1, findings: [kev] });

    process.env.PLUGIN_VULN_GATE_KEV = 'false';
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlag).toBeNull();
  });

  it('counts only FIXABLE criticals against the floor, and -1 disables it', async () => {
    plugin('1');
    mockScanPluginImage.mockResolvedValue(scanned(scan(5, 0, { criticalFixable: 0, findings: [finding('CVE-1', 'critical', [])] })));
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlaggedAt).toBeNull();

    process.env.PLUGIN_VULN_MAX_FINDINGS = '-1';
    mockScanPluginImage.mockResolvedValue(scanned(scan(5, 0, { criticalFixable: 5, findings: [finding('CVE-1')] })));
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlaggedAt).toBeNull();
  });

  it('reports only the NEW findings — by identity, against the previous summary — to the owning org (N31) and the metrics', async () => {
    plugin('1', { scanSummary: summary([finding('CVE-1')]), createdBy: 'uploader-1' });
    const findings = [finding('CVE-1'), finding('CVE-9', 'high')];
    mockScanPluginImage.mockResolvedValue(scanned(scan(2, 1, { criticalFixable: 1, highFixable: 1, findings })));

    const r = await rescan.rescanAllPlugins();

    expect(r.newCriticalOrHigh).toBe(1);
    expect(mockOnNewCriticalOrHigh).toHaveBeenCalledWith(
      expect.objectContaining({ id: '1', listingVersionIds: [], imageDigest: DIGEST('a') }),
      [finding('CVE-9', 'high')],
      expect.objectContaining({ critical: 2 }),
    );
    expect(mockNotifyRescanFindings).toHaveBeenCalledWith({
      versionKey: 'plugin:1',
      plugin: 'p-1',
      version: '1.0.0',
      critical: 2,
      high: 1,
      findings: [finding('CVE-9', 'high')],
      flagged: true,
      imageDigest: DIGEST('a'),
      orgs: [{ orgId: 'org-1', uploaderId: 'uploader-1' }],
      // Flagged: the newest unflagged version to move to (none published here).
      suggestedVersion: null,
    });
    // …and the new summary is the next pass's baseline: nothing new the second time.
    jest.clearAllMocks();
    await rescan.rescanAllPlugins();
    expect(mockNotifyRescanFindings).not.toHaveBeenCalled();
  });

  it('REGRESSION: one CVE fixed and another published (counts FLAT) is still a new finding', async () => {
    plugin('1', { vulnCritical: 1, scanSummary: summary([finding('CVE-OLD')]) });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { findings: [finding('CVE-NEW')] })));
    const r = await rescan.rescanAllPlugins();
    expect(r.newCriticalOrHigh).toBe(1);
    expect(mockNotifyRescanFindings.mock.calls[0]![0]).toMatchObject({ findings: [finding('CVE-NEW')] });
  });

  it('REGRESSION: a version with no summary yet only ESTABLISHES its baseline — no N31 flood for findings that are merely unrecorded', async () => {
    // Unfixable Critical: not gated, so the version does not become flagged.
    plugin('1', { scanSummary: null, imageDigest: DIGEST('c') });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 1, { findings: [finding('CVE-1', 'critical', []), finding('CVE-2', 'high')] })));
    const r = await rescan.rescanAllPlugins();
    expect(r.newCriticalOrHigh).toBe(0);
    expect(mockNotifyRescanFindings).not.toHaveBeenCalled();
    expect(mockOnNewCriticalOrHigh).not.toHaveBeenCalled();
    expect(pluginRow('1').scanSummary).toMatchObject({ trigger: 'rescan', findings: [finding('CVE-1', 'critical', []), finding('CVE-2', 'high')] });

    // The baseline holds from the next pass on: a finding beyond it IS new.
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 2, { findings: [finding('CVE-1', 'critical', []), finding('CVE-2', 'high'), finding('CVE-3', 'high')] })));
    const r2 = await rescan.rescanAllPlugins();
    expect(r2.newCriticalOrHigh).toBe(1);
    expect(mockNotifyRescanFindings.mock.calls[0]![0]).toMatchObject({ findings: [finding('CVE-3', 'high')] });
  });

  it('a version with no summary that the baseline rescan NEWLY flags is reported — with the flag\'s findings', async () => {
    plugin('1', { scanSummary: null, imageDigest: DIGEST('c') });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 1, { criticalFixable: 1, findings: [finding('CVE-1'), finding('CVE-2', 'high', [])] })));
    const r = await rescan.rescanAllPlugins();
    expect(r.newCriticalOrHigh).toBe(1);
    expect(mockNotifyRescanFindings.mock.calls[0]![0]).toMatchObject({ flagged: true, findings: [finding('CVE-1')] });
  });

  it('a version with no summary that was ALREADY flagged stays quiet on its baseline rescan', async () => {
    plugin('1', { scanSummary: null, scanFlaggedAt: new Date('2026-09-01'), imageDigest: DIGEST('c') });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-1')] })));
    const r = await rescan.rescanAllPlugins();
    expect(r.newCriticalOrHigh).toBe(0);
    expect(mockNotifyRescanFindings).not.toHaveBeenCalled();
  });

  it('fans the fresh summary out to the version\'s pipelines (an org row: publisher null), elevated, after the row is written', async () => {
    plugin('1', { orgId: 'org-2' });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-1')] })));
    await rescan.rescanAllPlugins();
    expect(mockSyncVersionExposures).toHaveBeenCalledTimes(1);
    expect(mockSyncVersionExposures).toHaveBeenCalledWith(
      { pluginName: 'p-1', pluginVersion: '1.0.0', pluginPublisher: null, imageDigest: DIGEST('a') },
      { scanSummary: pluginRow('1').scanSummary, scanFlag: pluginRow('1').scanFlag, scanFlaggedAt: pluginRow('1').scanFlaggedAt },
    );
    expect(pluginRow('1').scanFlag).not.toBeNull();
    expect(syncContexts).toEqual([{ isSuperAdmin: true }]);
  });

  it('syncs a CLEAN version too (so its open exposures close), and none for an image that failed to scan', async () => {
    plugin('1');
    plugin('2', { imageDigest: DIGEST('c') });
    mockScanPluginImage.mockResolvedValueOnce(scanned(scan(0, 0))).mockResolvedValueOnce({ scan: null, packages: null, uncataloguedBinaries: null });
    await rescan.rescanAllPlugins();
    expect(mockSyncVersionExposures).toHaveBeenCalledTimes(1);
    expect(mockSyncVersionExposures.mock.calls[0]![0]).toMatchObject({ pluginName: 'p-1' });
    expect(mockSyncVersionExposures.mock.calls[0]![1]).toMatchObject({ scanFlag: null, scanFlaggedAt: null });
  });

  it('writes the binaries the scanner cannot see into the summary', async () => {
    plugin('1');
    mockScanPluginImage.mockResolvedValue(scanned(scan(0, 0), ['/bin/hadolint']));
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanSummary).toMatchObject({ uncataloguedBinaries: ['/bin/hadolint'] });
  });

  it('fills runAsRoot only where unknown, and leaves it unknown when the config is unreadable', async () => {
    plugin('1', { runAsRoot: null });
    plugin('2', { runAsRoot: null, imageDigest: DIGEST('c') });
    plugin('3', { runAsRoot: true, imageDigest: DIGEST('d') });
    mockInspectRunAsRoot.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('crane 401'));
    await rescan.rescanAllPlugins();
    expect(mockInspectRunAsRoot).toHaveBeenCalledTimes(2);
    expect(pluginRow('1').runAsRoot).toBe(true);
    expect(pluginRow('2').runAsRoot).toBeNull();
    expect(pluginRow('3').runAsRoot).toBe(true);
  });

  it('an image that fails to rescan keeps its previous scan and is counted failed; the pass continues', async () => {
    plugin('1');
    plugin('2', { imageDigest: DIGEST('c') });
    plugin('3', { imageDigest: DIGEST('d') });
    mockScanPluginImage
      .mockResolvedValueOnce({ scan: null, packages: null, uncataloguedBinaries: null })
      .mockRejectedValueOnce(new Error('unexpected'))
      .mockResolvedValueOnce(scanned(scan(0, 0)));
    const r = await rescan.rescanAllPlugins();
    expect(r).toMatchObject({ total: 3, rescanned: 1, failed: 2 });
    expect(pluginRow('1').scannedAt).toEqual(new Date('2026-09-01'));
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_plugins', { state: 'failed' }, 2);
  });

  it('does not run at all when the DB refresh fails', async () => {
    plugin('1');
    mockRefreshVulnDb.mockRejectedValue(new Error('db offline'));
    await expect(rescan.rescanAllPlugins()).rejects.toThrow('db offline');
    expect(mockScanPluginImage).not.toHaveBeenCalled();
  });
});

describe('rescanAllPlugins — managed toolchain hygiene', () => {
  const SYSTEM = '000000000000000000000001';

  it('a system-org managed half picking up a fixable Critical or a KEV notifies the orgs whose default it is', async () => {
    // Paged by id: `a-synth` scans first.
    plugin('a-synth', { orgId: SYSTEM, name: 'cdk-synth', version: '1.4.2' });
    plugin('b-boot', { orgId: SYSTEM, name: 'pipeline-bootstrap', version: '1.4.2', imageDigest: DIGEST('d') });
    mockScanPluginImage
      .mockResolvedValueOnce(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-1')] })))
      .mockResolvedValueOnce(scanned(scan(0, 1, { findings: [{ ...finding('CVE-2', 'high', []), kev: true }] })));
    await rescan.rescanAllPlugins();
    expect(mockNotifyToolchainHygiene.mock.calls.map((c) => c[0]).sort((a: any, b: any) => a.plugin.localeCompare(b.plugin))).toEqual([
      { kind: 'vulnerable', releaseVersion: '1.4.2', plugin: 'cdk-synth', criticalFixable: 1, kev: 0 },
      { kind: 'vulnerable', releaseVersion: '1.4.2', plugin: 'pipeline-bootstrap', criticalFixable: 0, kev: 1 },
    ]);
  });

  it('stays quiet for an unfixable non-KEV Critical, a High, a tenant\'s same-named row, or nothing new', async () => {
    plugin('a', { orgId: SYSTEM, name: 'cdk-synth', version: '1.4.2' });
    plugin('b', { orgId: SYSTEM, name: 'pipeline-bootstrap', version: '1.4.2', imageDigest: DIGEST('d') });
    plugin('c', { orgId: 'org-1', name: 'cdk-synth', version: '9.0.0', imageDigest: DIGEST('e') });
    plugin('d', { orgId: SYSTEM, name: 'cdk-synth', version: '1.4.3', imageDigest: DIGEST('f'), scanSummary: summary([finding('CVE-9')]) });
    mockScanPluginImage
      .mockResolvedValueOnce(scanned(scan(1, 0, { findings: [finding('CVE-1', 'critical', [])] })))
      .mockResolvedValueOnce(scanned(scan(0, 1, { highFixable: 1, findings: [finding('CVE-2', 'high')] })))
      .mockResolvedValueOnce(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-3')] })))
      .mockResolvedValueOnce(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-9')] })));
    await rescan.rescanAllPlugins();
    expect(mockNotifyToolchainHygiene).not.toHaveBeenCalled();
  });
});

describe('rescanAllPlugins — (b) listed versions from their own public image', () => {
  // THE WAIVER BOUNDARY. `PLUGIN_VULN_WAIVERS` is system-org-only on purpose:
  // listing names are chosen by whoever publishes them, so matching on the name
  // alone would let any publisher inherit the operator's exemption by picking
  // it. This pass handed `SYSTEM_ORG_ID` to every listed version, which is that
  // inheritance — and it reached the flag, the N31 notice, the advisory draft
  // and the exposure sync, all of which key off the suppressed result.
  describe('REGRESSION: an operator waiver does not reach a tenant publisher', () => {
    afterEach(() => { delete process.env.PLUGIN_VULN_WAIVERS; });

    it('still flags a tenant listing whose name matches a fleet waiver', async () => {
      process.env.PLUGIN_VULN_WAIVERS = 'lint:2099-01-01:openssl';
      listed('lv-w', { scanSummary: null });
      mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, {
        criticalFixable: 1,
        findings: [finding('CVE-2026-9')],
      })));

      await rescan.rescanAllPlugins();

      // Scanned as the TENANT, so no waiver applies and the flag stands.
      expect(mockScanPluginImage).toHaveBeenCalledWith(
        expect.objectContaining({ orgId: 'org-acme' }),
        expect.anything(), 'rescan', expect.anything());
      expect(listedRow('lv-w').scanFlaggedAt).toBeInstanceOf(Date);
      expect(listedRow('lv-w')).toMatchObject({ scanFlag: expect.objectContaining({ gated: 1 }) });
    });
  });

  it('REGRESSION: a listed version whose source plugin was force-deleted is still rescanned from public/*, updated, and gets its drafts + N31', async () => {
    // The publisher's org row is gone (force-deleted / purged); only the listing copy remains.
    listed('lv-1', { sourcePluginId: 'gone', vulnCritical: 0, scanSummary: null });
    const findings = [finding('CVE-2026-1')];
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 1, findings })));
    mockInstallingOrgs.mockResolvedValue([{ orgId: 'org-x', install: null }, { orgId: 'org-y', install: null }]);

    const r = await rescan.rescanAllPlugins();

    // The PUBLISHER'S org, not the system org. This pass used to hand
    // `SYSTEM_ORG_ID` to every listed version while taking the plugin name from
    // the tenant's own repo path (`public/acme/lint` -> `lint`) — which is the
    // pair `applyVulnWaivers` is system-org-only to prevent: an operator waiver
    // named `lint` would have silently suppressed this tenant's scan flag.
    expect(mockScanPluginImage).toHaveBeenCalledWith(
      { orgId: 'org-acme', name: 'lint', imageDigest: DIGEST('b'), imageRepository: 'public/acme/lint' },
      expect.objectContaining({ host: 'registry' }), 'rescan', { dbBuiltAt: DB_BUILT_AT });
    expect(listedRow('lv-1')).toMatchObject({ vulnCritical: 1, vulnCriticalFixable: 1, scanFlag: expect.objectContaining({ gated: 1 }) });
    expect(listedRow('lv-1').scanFlaggedAt).toBeInstanceOf(Date);
    expect(mockOpenRescanDraft).toHaveBeenCalledWith({ listingVersion: expect.objectContaining({ id: 'lv-1', version: '1.0.0' }), findings });
    expect(mockInstallingOrgs).toHaveBeenCalledWith(PUBLISHER, LISTING, '1.0.0');
    expect(mockNotifyRescanFindings).toHaveBeenCalledWith(expect.objectContaining({
      versionKey: 'listing-version:lv-1',
      plugin: 'acme/lint',
      version: '1.0.0',
      flagged: true,
      imageDigest: DIGEST('b'),
      orgs: [{ orgId: 'org-x' }, { orgId: 'org-y' }],
    }));
    expect(r).toMatchObject({ total: 1, listed: 1, rescanned: 1, advisoryDrafts: 1, newCriticalOrHigh: 1, flagged: 1 });
    // Its exposures are keyed by the LISTING's identity: publisher handle + listed name.
    expect(mockSyncVersionExposures).toHaveBeenCalledWith(
      { pluginName: 'lint', pluginVersion: '1.0.0', pluginPublisher: 'acme', imageDigest: DIGEST('b') },
      expect.objectContaining({ scanSummary: listedRow('lv-1').scanSummary, scanFlag: expect.objectContaining({ gated: 1 }) }),
    );
  });

  it('scans each image once per pass: a listed copy sharing its source row\'s digest reuses that scan', async () => {
    plugin('1', { imageDigest: DIGEST('b') });
    listed('lv-1', { sourcePluginId: '1' });
    mockScanPluginImage.mockResolvedValue(scanned(scan(0, 2)));
    const r = await rescan.rescanAllPlugins();
    expect(mockScanPluginImage).toHaveBeenCalledTimes(1);
    expect(listedRow('lv-1')).toMatchObject({ vulnHigh: 2 });
    expect(r).toMatchObject({ total: 2, rescanned: 2, catalog: { critical: 0, high: 2, medium: 0, low: 0 } });
  });

  it('a digest whose tenant-namespace scan failed is retried from the public copy', async () => {
    plugin('1', { imageDigest: DIGEST('b') });
    listed('lv-1');
    mockScanPluginImage.mockResolvedValueOnce({ scan: null, packages: null, uncataloguedBinaries: null }).mockResolvedValueOnce(scanned(scan(0, 0)));
    const r = await rescan.rescanAllPlugins();
    expect(mockScanPluginImage).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ rescanned: 1, failed: 1 });
  });

  it('covers yanked versions until their image is collected, and skips image-less ones', async () => {
    listed('yanked-live', { yankedAt: new Date(), imageDigest: DIGEST('c') });
    listed('yanked-gone', { yankedAt: new Date(), imageCollectedAt: new Date(), imageDigest: DIGEST('d') });
    listed('no-image', { imageDigest: null, imageRepository: null });
    listed('no-repo', { imageRepository: null, imageDigest: DIGEST('e') });
    const r = await rescan.rescanAllPlugins();
    expect(r).toMatchObject({ total: 1, listed: 1 });
    expect(mockScanPluginImage.mock.calls[0]![0]).toMatchObject({ imageDigest: DIGEST('c') });
  });

  it('a yanked (not yet collected) version still gets its facts, its draft check AND its installers told — pinned installs still run it', async () => {
    listed('lv-1', { yankedAt: new Date() });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { findings: [finding('CVE-1')] })));
    mockInstallingOrgs.mockResolvedValue([{ orgId: 'org-x', install: null }]);
    await rescan.rescanAllPlugins();
    expect(listedRow('lv-1').vulnCritical).toBe(1);
    expect(mockOpenRescanDraft).toHaveBeenCalled();
    expect(mockNotifyRescanFindings).toHaveBeenCalledWith(expect.objectContaining({ versionKey: 'listing-version:lv-1', orgs: [{ orgId: 'org-x' }] }));
  });

  it('compares a listed version against ITS OWN previous summary', async () => {
    const two = [finding('CVE-1'), finding('CVE-2')];
    listed('lv-same', { scanSummary: summary(two) });
    listed('lv-lag', { scanSummary: summary([]), imageDigest: DIGEST('c') });
    listed('lv-new', { scanSummary: null, scannedAt: null, imageDigest: DIGEST('d') });
    mockScanPluginImage.mockResolvedValue(scanned(scan(2, 0, { findings: two })));
    mockOpenRescanDraft.mockResolvedValueOnce({ id: 'adv-1' }).mockResolvedValueOnce(null); // the second was deduplicated
    const r = await rescan.rescanAllPlugins();
    // lv-new has no summary: its baseline pass reports only because it NEWLY becomes flagged (two fixable Criticals).
    expect(mockOpenRescanDraft.mock.calls.map((c) => (c[0] as any).listingVersion.id)).toEqual(['lv-lag', 'lv-new']);
    expect(mockOpenRescanDraft.mock.calls[0]![0]).toMatchObject({ findings: two });
    expect(r.advisoryDrafts).toBe(1);
    expect(listedRow('lv-lag').scanSummary).toMatchObject({ trigger: 'rescan', imageDigest: DIGEST('c') });
  });

  it('an unreadable installer set never fails the pass', async () => {
    listed('lv-1');
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0)));
    mockInstallingOrgs.mockRejectedValue(new Error('db blip'));
    const r = await rescan.rescanAllPlugins();
    expect(r).toMatchObject({ rescanned: 1, failed: 0 });
  });
});

describe('rescanAllPlugins — PLUGIN_VULN_WAIVERS', () => {
  const SYSTEM = '000000000000000000000001';

  it('applies a waiver like the build gate, audits it ONCE (not every night), and counts it per advisory', async () => {
    process.env.PLUGIN_VULN_WAIVERS = '*:2099-12-31:CVE-2026-0001';
    plugin('1', { orgId: SYSTEM });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-2026-0001')] })));

    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlag).toBeNull();
    expect(pluginRow('1').scanSummary).toMatchObject({ waived: ['CVE-2026-0001|openssl|3.0.1'] });
    expect(mockRecordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'plugin.vuln.waived',
      orgId: SYSTEM,
      targetType: 'plugin',
      targetId: '1',
      details: expect.objectContaining({ trigger: 'rescan', findings: ['CVE-2026-0001'], packages: ['openssl'] }),
    }));
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_vuln_waived_total', { plugin: 'p-1', advisory: 'CVE-2026-0001', trigger: 'rescan' });

    mockRecordAudit.mockClear();
    await rescan.rescanAllPlugins();
    expect(mockRecordAudit).not.toHaveBeenCalled();
  });

  it('a package-name waiver never exempts a KEV-listed Critical; an advisory-id one does', async () => {
    plugin('1', { orgId: SYSTEM, name: 'artillery' });
    const kev = { ...finding('CVE-2026-9999'), packageName: 'chromium', kev: true };
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 1, findings: [kev] })));

    process.env.PLUGIN_VULN_WAIVERS = 'artillery:2099-12-31:chromium';
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlag).toMatchObject({ gated: 1, kev: 1 });

    process.env.PLUGIN_VULN_WAIVERS = 'artillery:2099-12-31:CVE-2026-9999';
    await rescan.rescanAllPlugins();
    expect(pluginRow('1').scanFlag).toBeNull();
  });

  it('exports, per entry, whether an ACTIVE waiver matched anything in the completed pass — resetting the set first', async () => {
    process.env.PLUGIN_VULN_WAIVERS = '*:2099-12-31:CVE-2026-0001;trivy@1.0.0:2099-12-31:zlib;old:2020-01-01:x';
    plugin('1', { orgId: SYSTEM });
    mockScanPluginImage.mockResolvedValue(scanned(scan(1, 0, { criticalFixable: 1, findings: [finding('CVE-2026-0001')] })));

    await rescan.rescanAllPlugins();

    expect(mockResetGauge).toHaveBeenCalledWith('plugin_vuln_waiver_unmatched');
    expect(mockResetGauge.mock.invocationCallOrder[0]!).toBeLessThan(
      mockSetGauge.mock.invocationCallOrder[mockSetGauge.mock.calls.findIndex((c) => c[0] === 'plugin_vuln_waiver_unmatched')]!);
    const unmatched = mockSetGauge.mock.calls.filter((c) => c[0] === 'plugin_vuln_waiver_unmatched').map((c) => [c[1], c[2]]);
    // The expired entry is left to the expiry gauge.
    expect(unmatched).toEqual([
      [{ plugin: '*', targets: 'CVE-2026-0001' }, 0],
      [{ plugin: 'trivy@1.0.0', targets: 'zlib' }, 1],
    ]);
  });

  it('publishes nothing about waivers when the pass did not run', async () => {
    process.env.PLUGIN_VULN_WAIVERS = '*:2099-12-31:CVE-2026-0001';
    mockRefreshVulnDb.mockRejectedValue(new Error('db offline'));
    await expect(rescan.rescanAllPlugins()).rejects.toThrow();
    expect(mockSetGauge).not.toHaveBeenCalledWith('plugin_vuln_waiver_unmatched', expect.anything(), expect.anything());
  });
});


// -- the scheduled pass ---------------------------------------------------------

type Row = {
  id: string;
  slotAt: Date;
  trigger: 'schedule' | 'catch_up' | 'manual';
  requestedBy: string | null;
  startedAt: Date;
  heartbeatAt: Date;
  finishedAt: Date | null;
  outcome: 'running' | 'completed' | 'failed' | 'stale_db';
  error: string | null;
  retryAt: Date | null;
  total: number | null;
  rescanned: number | null;
  failedImages: number | null;
  listed: number | null;
  newCriticalOrHigh: number | null;
  flagged: number | null;
};

/** An in-memory run store (the real one is covered against PGlite in rescan-runs-store.test.ts). */
function fakeStore(clock: { now: Date }) {
  const rows: Row[] = [];
  let n = 0;
  const store = {
    rows,
    latest: jest.fn(async () => [...rows].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0] ?? null),
    failuresForSlot: jest.fn(async (slot: Date) => rows.filter((r) => r.slotAt.getTime() === slot.getTime() && (r.outcome === 'failed' || r.outcome === 'stale_db')).length),
    start: jest.fn(async ({ slotAt, trigger, requestedBy }: { slotAt: Date; trigger: Row['trigger']; requestedBy: string | null }) => {
      if (rows.some((r) => r.outcome === 'running')) return null;
      const id = `run-${++n}`;
      rows.push({ id, slotAt, trigger, requestedBy, startedAt: clock.now, heartbeatAt: clock.now, finishedAt: null, outcome: 'running', error: null, retryAt: null, total: null, rescanned: null, failedImages: null, listed: null, newCriticalOrHigh: null, flagged: null });
      return id;
    }),
    heartbeat: jest.fn(async (id: string) => { const r = rows.find((x) => x.id === id); if (r) r.heartbeatAt = clock.now; }),
    complete: jest.fn(async (id: string, { slotAt, counts }: { slotAt: Date; counts: any }) => {
      Object.assign(rows.find((r) => r.id === id)!, { outcome: 'completed', finishedAt: clock.now, slotAt, total: counts.total, rescanned: counts.rescanned, failedImages: counts.failed, listed: counts.listed, newCriticalOrHigh: counts.newCriticalOrHigh, flagged: counts.flagged });
    }),
    fail: jest.fn(async (id: string, { outcome, error, retryAt }: { outcome: 'failed' | 'stale_db'; error: string; retryAt: Date }) => {
      Object.assign(rows.find((r) => r.id === id)!, { outcome, error, retryAt, finishedAt: clock.now });
    }),
    lastCompletedAt: jest.fn(async () => rows.filter((r) => r.outcome === 'completed').map((r) => r.finishedAt!).sort((a, b) => b.getTime() - a.getTime())[0] ?? null),
    recent: jest.fn(async (limit: number) => [...rows].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).slice(0, limit)),
    prune: jest.fn(async () => 0),
  };
  return store;
}

/** A Redis double with the commands the run-now flag and its throttle use. */
function fakeRedis(clock: { now: Date }) {
  const kv = new Map<string, { v: string; exp: number | null }>();
  const live = (k: string) => { const e = kv.get(k); if (e && e.exp !== null && e.exp <= clock.now.getTime()) kv.delete(k); return kv.get(k); };
  return {
    kv,
    get: jest.fn(async (k: string) => live(k)?.v ?? null),
    set: jest.fn(async (k: string, v: string, ...args: unknown[]) => {
      const nx = args.includes('NX');
      const pxAt = args.indexOf('PX');
      if (nx && live(k)) return null;
      kv.set(k, { v, exp: pxAt >= 0 ? clock.now.getTime() + Number(args[pxAt + 1]) : null });
      return 'OK';
    }),
    getdel: jest.fn(async (k: string) => { const e = live(k); kv.delete(k); return e?.v ?? null; }),
    pttl: jest.fn(async (k: string) => { const e = live(k); return !e ? -2 : e.exp === null ? -1 : e.exp - clock.now.getTime(); }),
  };
}

const at = (iso: string) => new Date(iso);
const PASS = { total: 5, rescanned: 4, failed: 1, listed: 2, newCriticalOrHigh: 1, advisoryDrafts: 0, flagged: 1, catalog: { critical: 0, high: 0, medium: 0, low: 0 } };

function harness(nowIso: string, over: Record<string, unknown> = {}) {
  const clock = { now: at(nowIso) };
  const store = fakeStore(clock);
  const redis = fakeRedis(clock);
  const pass = jest.fn(async (_trigger: string) => PASS);
  const deps = { store, redis, now: () => clock.now, startedAt: at('2026-11-30T12:00:00Z'), schedule: '0 1 * * *', timeZone: 'UTC', pass, ...over };
  return { clock, store, redis, pass, deps };
}

describe('runRescanTick — one pass per cron slot', () => {
  it('a fresh install waits for the next slot, publishing when it is expected', async () => {
    const h = harness('2026-11-30T13:00:00Z');
    const t = await rescan.runRescanTick(h.deps as any);
    expect(t.decision).toEqual({ kind: 'wait', reason: 'fresh_install', until: at('2026-12-01T01:00:00Z') });
    expect(h.pass).not.toHaveBeenCalled();
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_next_run_timestamp_seconds', {}, Date.parse('2026-12-01T01:00:00Z') / 1000);
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_running', {}, 0);
    // PluginVulnRescanNeverCompleted stays quiet while a fresh install waits for its first slot.
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_awaiting_first_slot', {}, 1);
  });

  it('once a pass has started, it no longer awaits its first slot', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    await (await rescan.runRescanTick(h.deps as any)).pass;
    const awaiting = mockSetGauge.mock.calls.filter((c) => c[0] === 'plugin_vuln_rescan_awaiting_first_slot');
    expect(awaiting[awaiting.length - 1]).toEqual(['plugin_vuln_rescan_awaiting_first_slot', {}, 0]);
  });

  it('runs the slot as it passes, records it, and stamps completion with the counts', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    const t = await rescan.runRescanTick(h.deps as any);
    expect(t.decision).toMatchObject({ kind: 'run', trigger: 'schedule' });
    await t.pass;
    expect(h.pass).toHaveBeenCalledWith('schedule');
    expect(h.store.rows[0]).toMatchObject({ outcome: 'completed', trigger: 'schedule', slotAt: at('2026-12-01T01:00:00Z'), total: 5, rescanned: 4, failedImages: 1, flagged: 1 });
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_vuln_rescan_runs_total', { outcome: 'completed', trigger: 'schedule' });
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_last_completed_timestamp_seconds', {}, Math.floor(at('2026-12-01T01:00:20Z').getTime() / 1000));
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_expected_by_timestamp_seconds', {}, Date.parse('2026-12-01T01:00:00Z') / 1000);
  });

  it('does not run again for a slot it already covered', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    await (await rescan.runRescanTick(h.deps as any)).pass;
    h.clock.now = at('2026-12-01T09:00:00Z');
    const t = await rescan.runRescanTick(h.deps as any);
    expect(t.decision).toMatchObject({ kind: 'wait', reason: 'not_due' });
    expect(h.pass).toHaveBeenCalledTimes(1);
  });

  it('after downtime runs ONE catch-up pass for the latest slot', async () => {
    const h = harness('2026-11-28T01:00:20Z', { startedAt: at('2026-11-27T12:00:00Z') });
    await (await rescan.runRescanTick(h.deps as any)).pass;
    h.clock.now = at('2026-12-02T09:00:00Z');
    await (await rescan.runRescanTick(h.deps as any)).pass;
    await rescan.runRescanTick(h.deps as any);
    expect(h.pass.mock.calls.map((c) => c[0])).toEqual(['schedule', 'catch_up']);
    expect(h.store.rows[1]).toMatchObject({ trigger: 'catch_up', slotAt: at('2026-12-02T01:00:00Z') });
  });

  it('a pass that runs past the next slot covers it — no immediate second pass', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    let release!: () => void;
    h.pass.mockImplementationOnce(async () => { await new Promise<void>((r) => { release = r; }); return PASS; });
    const t = await rescan.runRescanTick(h.deps as any);
    h.clock.now = at('2026-12-02T02:00:00Z');
    release();
    await t.pass;
    expect(h.store.rows[0]!.slotAt).toEqual(at('2026-12-02T01:00:00Z'));
    h.clock.now = at('2026-12-02T02:01:00Z');
    expect((await rescan.runRescanTick(h.deps as any)).decision).toMatchObject({ kind: 'wait', reason: 'not_due' });
  });

  it('while a pass runs, ticks wait and the running gauge is up; it beats its heartbeat', async () => {
    const h = harness('2026-12-01T01:00:20Z', { heartbeatMs: 5 });
    let release!: () => void;
    h.pass.mockImplementationOnce(async () => { await new Promise<void>((r) => { release = r; }); return PASS; });
    const t = await rescan.runRescanTick(h.deps as any);
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_running', {}, 1);
    expect((await rescan.runRescanTick(h.deps as any)).decision).toEqual({ kind: 'wait', reason: 'running', until: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.store.heartbeat).toHaveBeenCalled();
    release();
    await t.pass;
    const running = mockSetGauge.mock.calls.filter((c) => c[0] === 'plugin_vuln_rescan_running');
    expect(running[running.length - 1]).toEqual(['plugin_vuln_rescan_running', {}, 0]);
  });
});

describe('runRescanTick — failures', () => {
  it('a failed pass records its error and backs off 5 minutes, then 15, then retries the same slot', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    h.pass.mockRejectedValueOnce(new Error('registry down')).mockRejectedValueOnce(new Error('registry down'));
    await (await rescan.runRescanTick(h.deps as any)).pass;
    expect(h.store.rows[0]).toMatchObject({ outcome: 'failed', error: 'registry down', retryAt: at('2026-12-01T01:05:20Z') });
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_vuln_rescan_runs_total', { outcome: 'failed', trigger: 'schedule' });
    h.clock.now = at('2026-12-01T01:03:00Z');
    expect((await rescan.runRescanTick(h.deps as any)).decision).toMatchObject({ kind: 'wait', reason: 'backoff' });
    h.clock.now = at('2026-12-01T01:05:30Z');
    await (await rescan.runRescanTick(h.deps as any)).pass;
    expect(h.store.rows[1]).toMatchObject({ outcome: 'failed', slotAt: at('2026-12-01T01:00:00Z'), retryAt: at('2026-12-01T01:20:30Z') });
    h.clock.now = at('2026-12-01T01:21:00Z');
    await (await rescan.runRescanTick(h.deps as any)).pass;
    expect(h.store.rows[2]).toMatchObject({ outcome: 'completed', slotAt: at('2026-12-01T01:00:00Z') });
  });

  it('a pass refused for a stale DB is recorded as stale_db and backs off the same way', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    h.pass.mockRejectedValueOnce(new MockVulnDbStaleError('too old'));
    await (await rescan.runRescanTick(h.deps as any)).pass;
    expect(h.store.rows[0]).toMatchObject({ outcome: 'stale_db', retryAt: at('2026-12-01T01:05:20Z') });
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_vuln_rescan_runs_total', { outcome: 'stale_db', trigger: 'schedule' });
  });

  it('a running row whose heartbeat stopped (its pod died) is finished as failed and retried after its backoff', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    h.store.rows.push({ id: 'dead', slotAt: at('2026-12-01T01:00:00Z'), trigger: 'schedule', requestedBy: null, startedAt: at('2026-12-01T01:00:10Z'), heartbeatAt: at('2026-12-01T01:00:10Z'), finishedAt: null, outcome: 'running', error: null, retryAt: null, total: null, rescanned: null, failedImages: null, listed: null, newCriticalOrHigh: null, flagged: null });
    h.clock.now = at('2026-12-01T01:30:00Z');
    const t = await rescan.runRescanTick(h.deps as any);
    expect(h.store.rows[0]).toMatchObject({ id: 'dead', outcome: 'failed', retryAt: at('2026-12-01T01:35:00Z') });
    expect(h.store.rows[0]!.error).toMatch(/stopped reporting/);
    expect(t.decision).toMatchObject({ kind: 'wait', reason: 'backoff' });
  });
});

describe('Run now', () => {
  it('queues one manual pass that the next tick runs even when nothing is due, then consumes the request', async () => {
    const h = harness('2026-12-01T09:00:00Z');
    await expect(rescan.requestRescan('u-admin', h.deps as any)).resolves.toEqual({ queued: true, runningNow: false });
    const t = await rescan.runRescanTick(h.deps as any);
    expect(t.decision).toMatchObject({ kind: 'run', trigger: 'manual' });
    await t.pass;
    expect(h.store.rows[0]).toMatchObject({ trigger: 'manual', requestedBy: 'u-admin', outcome: 'completed' });
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_vuln_rescan_runs_total', { outcome: 'completed', trigger: 'manual' });
    expect((await rescan.runRescanTick(h.deps as any)).decision.kind).toBe('wait');
  });

  it('is limited to once every 15 minutes (the refusal says when it is next allowed)', async () => {
    const h = harness('2026-12-01T09:00:00Z');
    await rescan.requestRescan('u-1', h.deps as any);
    await expect(rescan.requestRescan('u-2', h.deps as any)).rejects.toMatchObject({ nextAllowedAt: at('2026-12-01T09:15:00Z') });
    h.clock.now = at('2026-12-01T09:15:01Z');
    await expect(rescan.requestRescan('u-2', h.deps as any)).resolves.toMatchObject({ queued: true });
  });

  it('a request made while a pass runs queues ONE pass after it (not two)', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    let release!: () => void;
    h.pass.mockImplementationOnce(async () => { await new Promise<void>((r) => { release = r; }); return PASS; });
    const t = await rescan.runRescanTick(h.deps as any);
    await expect(rescan.requestRescan('u-1', h.deps as any)).resolves.toEqual({ queued: true, runningNow: true });
    expect((await rescan.runRescanTick(h.deps as any)).decision).toMatchObject({ kind: 'wait', reason: 'running' });
    release();
    await t.pass;
    await (await rescan.runRescanTick(h.deps as any)).pass;
    expect(h.pass.mock.calls.map((c) => c[0])).toEqual(['schedule', 'manual']);
    expect((await rescan.runRescanTick(h.deps as any)).decision.kind).toBe('wait');
  });

  it('is refused while the rescan is switched off', async () => {
    process.env.PLUGIN_RESCAN_ENABLED = 'false';
    const h = harness('2026-12-01T09:00:00Z');
    await expect(rescan.requestRescan('u-1', h.deps as any)).rejects.toMatchObject({ code: 'disabled' });
  });
});

describe('rescanStatus', () => {
  it('reports the schedule, zone, next run, pending request, the run in progress and the last runs', async () => {
    const h = harness('2026-12-01T01:00:20Z');
    let release!: () => void;
    h.pass.mockImplementationOnce(async () => { await new Promise<void>((r) => { release = r; }); return PASS; });
    const t = await rescan.runRescanTick(h.deps as any);
    await rescan.requestRescan('u-1', h.deps as any);
    const s = await rescan.rescanStatus(h.deps as any);
    expect(s).toMatchObject({
      enabled: true,
      schedule: '0 1 * * *',
      timeZone: 'UTC',
      nextRunAt: '2026-12-02T01:00:00.000Z',
      expectedBy: '2026-12-01T01:00:00.000Z',
      running: { trigger: 'schedule', startedAt: '2026-12-01T01:00:20.000Z' },
      pending: { requestedBy: 'u-1' },
      nextRequestAllowedAt: '2026-12-01T01:15:20.000Z',
    });
    expect(s.runs).toHaveLength(1);
    release();
    await t.pass;
  });
});

describe('createVulnRescanScheduler', () => {
  it('is disabled by PLUGIN_RESCAN_ENABLED=false', () => {
    process.env.PLUGIN_RESCAN_ENABLED = 'False';
    expect(rescan.isRescanEnabled()).toBe(false);
    expect(rescan.createVulnRescanScheduler()).toBeNull();
    expect(mockCreateScheduler).not.toHaveBeenCalled();
  });

  it('ticks every minute under one Redis leader lock, publishing the schedule gauges on a pod that lost it', async () => {
    const clock = { now: new Date() };
    const store = fakeStore(clock);
    expect(rescan.createVulnRescanScheduler({ store: store as any })).not.toBeNull();
    const opts = mockCreateScheduler.mock.calls[0]![0];
    expect(opts).toMatchObject({ name: 'vuln-rescan', intervalMs: 60_000, lock: { key: 'plugin:vuln-rescan:leader', ttlMs: 120_000 } });
    expect(opts.startupDelayMs).toBeUndefined();
    expect(opts.lock.redis()).toBe(mockHealthRedis);
    await opts.onSkipped();
    expect(mockSetGauge).toHaveBeenCalledWith('plugin_vuln_rescan_running', {}, 0);
    expect(store.start).not.toHaveBeenCalled();
  });
});

describe('createRescanUpkeepSchedulers — the hourly side jobs, each under its own lock', () => {
  it('refreshes the DB-age gauge and waiver expiries, and sweeps kept setup images — even with the rescan off', async () => {
    process.env.PLUGIN_RESCAN_ENABLED = 'false';
    const schedulers = rescan.createRescanUpkeepSchedulers();
    expect(schedulers).toHaveLength(2);
    const [dbAge, sweep] = mockCreateScheduler.mock.calls.map((c) => c[0]);
    expect(dbAge).toMatchObject({ intervalMs: 3_600_000, lock: { key: 'plugin:vuln-db-age:leader' } });
    expect(sweep).toMatchObject({ intervalMs: 3_600_000, lock: { key: 'plugin:kept-setup-sweep:leader' } });
    await dbAge.run();
    expect(mockVulnDbBuiltAt).toHaveBeenCalledTimes(1);
    expect(mockReportVulnWaivers).toHaveBeenCalledTimes(1);
    await sweep.run();
    expect(mockSweepKeptSetupImages).toHaveBeenCalledTimes(1);
  });
});
