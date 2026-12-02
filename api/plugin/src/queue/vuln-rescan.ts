// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scheduled vulnerability rescan.
 *
 * New CVEs are published against packages that were clean when the image was
 * built, so a build-time scan goes stale. On every `PLUGIN_RESCAN_SCHEDULE` slot
 * (a cron read in `PLUGIN_RESCAN_TIMEZONE`; default `0 1 * * *` UTC, daily
 * 01:00) this job refreshes grype's vulnerability DB and re-scans two
 * sets of images, each image (by digest) scanned at most once per pass:
 *
 *  (a) every non-deleted image plugin (`plugins` rows) — ACTIVE OR NOT: an
 *      inactive version is hidden from new resolution, but pipelines already
 *      synthesized against it keep running its pinned digest, so its exposure
 *      is as real as an active one's. Scanned from its own org's namespace; its
 *      `vuln*` / `scannedAt` / summary / flag are updated (and `runAsRoot`
 *      filled where unknown);
 *  (b) every LISTED version (`plugin_listing_versions`) that is not yanked, or
 *      is yanked but whose `public/*` image has not been collected yet — from
 *      ITS OWN public image (`public/<publisher>/<name>@<digest>`, the signed
 *      SBOM read with the plugin service's pull credential), independent of the
 *      source plugin row: a force-deleted or purged source must not leave the
 *      published copy (which installers keep running) unscanned. Its own facts
 *      are updated from its own scan, and its advisory drafts (N20,
 *      `openRescanDraft`) compare against its own stored facts.
 *
 * Every scanned version gets a fresh `scan_summary` — all Critical/High
 * findings, counts, the DB build time, the binaries the scanner cannot see —
 * and that summary is the next pass's BASELINE: "new" means a finding identity
 * (advisory × package × version) the previous summary did not carry, never "a
 * bigger count" (one CVE fixed and another published leaves the count flat).
 * A version with NO previous summary (persisted unscanned under
 * `PLUGIN_ALLOW_UNSCANNED`) has no baseline: its first rescan only ESTABLISHES
 * one, and reports nothing as new unless that rescan newly flags it — then the
 * flag's findings are the news.
 *
 * The fresh summary is then fanned out to the pipelines on the version
 * (`syncVersionExposures`): exposures opened / refreshed for every pipeline
 * declaring or running that image, or closed when it came back clean.
 *
 * Scan gates on the result (docs/plugin-publishing.md "Scan gates"):
 *  - a version whose GATED criticals (fixable, or KEV-listed under
 *    `PLUGIN_VULN_GATE_KEV`) exceed `PLUGIN_VULN_MAX_FINDINGS` is FLAGGED
 *    (`scan_flagged_at` + `scan_flag`), and unflagged once a rescan finds them
 *    resolved — each transition audited (`plugin.vuln.flagged` /
 *    `plugin.vuln.cleared`), as is a waiver newly applied by a rescan
 *    (`plugin.vuln.waived`). Lookup grades a flagged version `error`
 *    (`VULN_FLAGGED`) — it never skips or refuses it;
 *  - a version with NEW critical/high findings goes to
 *    {@link onNewCriticalOrHigh} (metrics) and N31 — to the owning org for a
 *    tenant row, to every installing org for a listed version (yanked ones
 *    included: installs pinned to them still run them) — per each org's
 *    plugin security notification settings, deduplicated per (version, CVE).
 *
 * The expired kept setup images (services/kept-setup-images.ts) and the DB
 * build-time / waiver-expiry gauges are swept hourly by their own schedulers
 * ({@link createRescanUpkeepSchedulers}), each under its own leader lock.
 *
 * Waivers: every active `PLUGIN_VULN_WAIVERS` entry that exempted NOTHING in a
 * completed pass is exported as `plugin_vuln_waiver_unmatched{plugin,targets}`
 * = 1 — an exemption nobody needs any more is one nobody is reviewing either.
 *
 * Scheduling (queue/rescan-schedule.ts has the rules): every pod ticks each
 * minute; the one holding the Redis leader lock reads the run history
 * (`plugin_vuln_rescan_runs`, Postgres) and starts a pass when the latest cron
 * slot is newer than the newest run's — one pass per slot however many replicas,
 * one catch-up pass after downtime, a fresh install waiting for the next slot,
 * and a failed pass retried for its slot after a 5 / 15 / 60 min (then hourly)
 * backoff. The pass runs detached from the tick, beating a heartbeat on its row;
 * the partial unique index on running rows keeps it to one fleet-wide, and a row
 * whose heartbeat stopped is finished as failed. A system admin's Run now
 * ({@link requestRescan}) starts a manual pass on the next tick. The gauges
 * `plugin_vuln_rescan_{last_completed,expected_by,next_run}_timestamp_seconds`
 * and `plugin_vuln_rescan_running` feed PluginVulnRescanStale (a completed
 * pass is overdue for its slot) and PluginVulnRescanLong (a pass running 12 h).
 *
 * A pass does not run, and does not count as completed, when the DB refresh
 * fails OR when the DB — however it is refreshed — is older than
 * `PLUGIN_VULN_DB_MAX_AGE_HOURS`: rescanning with last week's DB would stamp a
 * fresh `scannedAt` on stale data. Where an operator job refreshes the DB
 * (`PLUGIN_GRYPE_DB_AUTO_UPDATE=false`) the refresh here is a no-op and the age
 * check is the ONLY thing that notices that job has stopped.
 * A single image that fails to rescan keeps its previous scan (its `scannedAt`
 * still says when that was) and is counted in the progress metrics.
 */

import { randomUUID } from 'crypto';

import {
  ADVISORY_SEVERITIES, createLogger, createScheduler, errorMessage, isManagedToolchainPlugin, isSystemOrgId, newScanFindings, nextCronRun, parseCron, parseVulnWaivers, previousCronRun, recordAudit, runWithAuditContext, scanFindingKey, SYSTEM_ACTOR_ID, SYSTEM_ORG_ID,
  vulnWaiverLabels, leaderLockKey,
  type PluginScanFinding, type RemoteAuditEvent, type PluginScanFlag, type PluginScanSummary, type Scheduler, type VulnWaiver,
  compareSemverLenient,
} from '@pipeline-builder/api-core';
import { incCounter, resetGauge, setGauge } from '@pipeline-builder/api-server';
import { Config } from '@pipeline-builder/pipeline-core';
import {
  pipelinesOnVersion, reopenLapsedAcceptances, runWithTenantContext, schema, syncVersionExposures, versionReferencedPredicate, withTenantTx,
  type VulnRescanTrigger,
} from '@pipeline-builder/pipeline-data';
import { and, asc, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { getHealthRedisConnection } from './connections.js';
import { config } from '../config.js';
import { backoffMs, coveredSlot, decideRescan, HEARTBEAT_STALE_MS, RESCAN_HEARTBEAT_MS, RESCAN_TICK_MS, type RescanDecision } from './rescan-schedule.js';
import type { RegistryInfo } from '../helpers/registry-auth.js';
import { matchedWaiversFor, scanFlagFor, waivedFor, type FloorInput } from '../helpers/scan-gates.js';
import type { PluginImageRef } from '../helpers/supply-chain.js';
import {
  assertVulnDbFresh,
  inspectRunAsRoot,
  onNewCriticalOrHigh,
  refreshVulnDb,
  scanColumns,
  scanPluginImage,
  scanSummary,
  VulnDbStaleError,
  vulnDbBuiltAt,
  type VulnCounts,
  type VulnScanResult,
} from '../helpers/vuln-scan.js';
import { reportVulnWaivers } from '../helpers/waiver-report.js';
import { openRescanDraft } from '../services/ecosystem/advisories.js';
import { installingOrgs } from '../services/ecosystem/install-notify.js';
import { listings, publishers } from '../services/ecosystem/store.js';
import { isActiveListing } from '../services/ecosystem/util.js';
import { sweepKeptSetupImages } from '../services/kept-setup-images.js';
import { notifyAcceptancesLapsed, notifyRescanFindings } from '../services/plugin-security-notifications.js';
import type { RemediationCandidate } from '../services/remediation/queueing.js';
import { rescanRunStore, type RescanRunStore } from '../services/rescan-runs.js';
import { notifyToolchainHygiene } from '../services/toolchain-hygiene.js';

const logger = createLogger('vuln-rescan');

const LOCK_KEY = leaderLockKey('plugin', 'vuln-rescan');
/** The pending Run now (`{ requestedBy, requestedAt }`); consumed by the pass it starts. */
export const RESCAN_REQUEST_KEY = 'plugin:vuln-rescan:requested';
/** Set (NX, with a TTL) by an accepted Run now: at most one request per window. */
export const RESCAN_REQUEST_THROTTLE_KEY = 'plugin:vuln-rescan:request-throttle';
/** Run now is accepted at most once per this window (fleet-wide). */
export const RESCAN_REQUEST_WINDOW_MS = 15 * 60_000;
/** Finished run rows older than this are pruned after each completed pass. */
const RUN_RETENTION_MS = 365 * 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** `PLUGIN_RESCAN_ENABLED=false` switches the nightly rescan off (default on). */
export function isRescanEnabled(): boolean {
  return config.rescan.enabled;
}

/** The Redis surface the Run now flag and its throttle need (ioredis satisfies it). */
export interface RescanRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
  pttl(key: string): Promise<number>;
}

/** One image plugin (set a) as the rescan reads it. */
interface TenantRow {
  id: string;
  orgId: string;
  name: string;
  version: string;
  imageDigest: string | null;
  scannedAt: Date | null;
  scanFlaggedAt: Date | null;
  scanSummary: PluginScanSummary | null;
  runAsRoot: boolean | null;
  createdBy: string | null;
  deletedAt: Date | null;
  yankedAt: Date | null;
}

/** One listed version (set b) as the rescan reads it. */
interface ListedRow {
  id: string;
  listingId: string;
  version: string;
  imageDigest: string | null;
  imageRepository: string | null;
  yankedAt: Date | null;
  scannedAt: Date | null;
  scanFlaggedAt: Date | null;
  scanSummary: PluginScanSummary | null;
}

export interface RescanPassResult {
  /** Plugin rows + listed versions visited. */
  total: number;
  rescanned: number;
  failed: number;
  /** Of `total`, the listed versions (set b). */
  listed: number;
  newCriticalOrHigh: number;
  /** Private advisory drafts opened for listed versions. */
  advisoryDrafts: number;
  /** Versions flagged after this pass (gated criticals over the floor). */
  flagged: number;
  /** Findings across the DISTINCT images scanned this pass. */
  catalog: VulnCounts;
}

/**
 * Progress of the CURRENT pass, published after every image — and the final
 * values of the last one, which is what PluginVulnRescanFailingImages reads:
 * a failed image keeps its previous scan, so a pass where many images fail
 * still "completes" and nothing else would say most of the catalog went
 * unrescanned.
 */
function publishProgress(p: Pick<RescanPassResult, 'total' | 'rescanned' | 'failed'>): void {
  setGauge('plugin_vuln_rescan_plugins', { state: 'total' }, p.total);
  setGauge('plugin_vuln_rescan_plugins', { state: 'rescanned' }, p.rescanned);
  setGauge('plugin_vuln_rescan_plugins', { state: 'failed' }, p.failed);
}

/** One image's scan, as the pass caches it by digest. */
interface ImageScan {
  scan: VulnScanResult;
  uncataloguedBinaries: string[] | null;
}

/** One pass's state: the DISTINCT images already scanned, by digest. */
interface PassContext {
  registry: RegistryInfo;
  scans: Map<string, ImageScan>;
  result: RescanPassResult;
  now: Date;
  /** The DB build time this pass established (and refused to run without). */
  dbBuiltAt: Date;
  /** `vulnWaiverLabels` keys of the waiver entries that exempted something this pass. */
  matchedWaivers: Set<string>;
  /** Every rescanned version with its fresh summary — what remediation is queued from once the pass completes. */
  remediationCandidates: RemediationCandidate[];
}

/**
 * The scan of one image, scanned at most once per pass (by digest). Only a
 * completed scan is remembered: a failure (e.g. one namespace's pull) is
 * retried when the other set reaches the same digest from its own ref.
 */
async function scanOnce(ctx: PassContext, ref: PluginImageRef & { imageDigest: string }): Promise<ImageScan | null> {
  const cached = ctx.scans.get(ref.imageDigest);
  if (cached) return cached;
  const { scan, uncataloguedBinaries } = await scanPluginImage(ref, ctx.registry, 'rescan', { dbBuiltAt: ctx.dbBuiltAt });
  if (!scan) return null;
  const entry = { scan, uncataloguedBinaries };
  ctx.scans.set(ref.imageDigest, entry);
  for (const severity of ADVISORY_SEVERITIES) ctx.result.catalog[severity] += scan[severity];
  return entry;
}

/** Which kind of row a version is (the audit record's `targetType`), and the org it belongs to. */
interface VersionKind { kind: 'plugin' | 'listing-version'; orgId: string }

/** A waiver entry's identity across separate parses of the env. */
const waiverKey = (w: VulnWaiver): string => JSON.stringify(vulnWaiverLabels(w));

/**
 * Everything the gates decide about one rescanned version: its new flag
 * columns, its new summary, and the side effects — audit of a flag transition
 * and of a waiver this rescan newly applied, the waiver entries still in use.
 */
function evaluate(
  ctx: PassContext,
  image: ImageScan,
  row: { id: string; version: string; imageDigest: string; scanFlaggedAt: Date | null; scanSummary: PluginScanSummary | null },
  pluginName: string,
  who: VersionKind,
): { scanFlaggedAt: Date | null; scanFlag: PluginScanFlag | null; scanSummary: PluginScanSummary; newFindings: PluginScanFinding[]; audits: RemoteAuditEvent[] } {
  const { scan } = image;
  // Name AND org are what a PLUGIN_VULN_WAIVERS entry matches on. Without them
  // the rescan would keep flagging a version whose findings the build gate
  // waived, so the two would disagree about the same image — and the org bound
  // is what stops a tenant's same-named plugin inheriting the exemption.
  const input: FloorInput = {
    vulnCriticalFixable: scan.criticalFixable,
    vulnHighFixable: scan.highFixable,
    findings: scan.findings,
    pluginName,
    orgId: who.orgId,
    pluginVersion: row.version,
  };
  const flag = scanFlagFor(input);
  const waived = waivedFor(input);
  for (const w of matchedWaiversFor(input)) ctx.matchedWaivers.add(waiverKey(w));
  const summary = scanSummary(scan, { imageDigest: row.imageDigest, trigger: 'rescan', waived, uncataloguedBinaries: image.uncataloguedBinaries });
  const auditBase = { actorId: SYSTEM_ACTOR_ID, orgId: who.orgId, targetType: who.kind, targetId: row.id };
  const subject = { pluginName, pluginVersion: row.version, imageDigest: row.imageDigest, trigger: 'rescan' as const };
  // RETURNED, not recorded: the caller emits them only once the row update
  // that makes them true has committed — a failed write must not leave a
  // "flagged" on the trail for a version whose column still says otherwise.
  const audits: RemoteAuditEvent[] = [];

  if (flag && !row.scanFlaggedAt) {
    audits.push({ ...auditBase, action: 'plugin.vuln.flagged', details: { ...subject, gated: flag.gated, high: flag.high, kev: flag.kev ?? 0, maxFindings: flag.maxFindings, findings: flag.findings.map((f) => f.id) } });
  } else if (!flag && row.scanFlaggedAt) {
    audits.push({ ...auditBase, action: 'plugin.vuln.cleared', details: { ...subject, critical: scan.critical, criticalFixable: scan.criticalFixable, flaggedSince: row.scanFlaggedAt.toISOString() } });
  }

  // A waiver the rescan applies changes a verdict exactly as one applied at
  // build does, so it is audited the same way — but only when it covers
  // something the previous scan's waiver did not, or every version carrying a
  // standing waiver would write the same record every night and bury the one
  // that matters.
  const before = new Set(row.scanSummary?.waived ?? []);
  const newlyWaived = waived.filter((f) => !before.has(scanFindingKey(f)));
  for (const f of waived) incCounter('plugin_vuln_waived_total', { plugin: pluginName, advisory: f.id, trigger: 'rescan' });
  if (newlyWaived.length > 0) {
    audits.push({
      ...auditBase,
      action: 'plugin.vuln.waived',
      details: { ...subject, waived: newlyWaived.length, packages: [...new Set(newlyWaived.map((f) => f.packageName))], findings: newlyWaived.map((f) => f.id) },
    });
  }

  return {
    scanFlaggedAt: flag ? (row.scanFlaggedAt ?? ctx.now) : null,
    scanFlag: flag,
    scanSummary: summary,
    newFindings: newFindingsOf(row, scan.findings, flag),
    audits,
  };
}

/**
 * The findings this rescan reports as NEW. Against the previous summary when
 * there is one; without one (a version persisted unscanned) the
 * rescan only establishes the baseline, and the news is the version NEWLY
 * flagged — its gated findings — or nothing.
 */
function newFindingsOf(
  row: { scanFlaggedAt: Date | null; scanSummary: PluginScanSummary | null },
  findings: readonly PluginScanFinding[],
  flag: PluginScanFlag | null,
): PluginScanFinding[] {
  if (row.scanSummary) return [...newScanFindings(row.scanSummary, findings), ...kevNewlyListed(row.scanSummary, findings)];
  return flag && !row.scanFlaggedAt ? [...flag.findings] : [];
}

/**
 * Findings the previous summary ALREADY carried that CISA has since added to
 * KEV: not new by identity, but a different emergency — the N31 dedupe keys on
 * KEV status too, so these re-notify.
 */
function kevNewlyListed(before: PluginScanSummary, findings: readonly PluginScanFinding[]): PluginScanFinding[] {
  const was = new Map((before.findings ?? []).map((f) => [scanFindingKey(f), f.kev === true]));
  return findings.filter((f) => f.kev === true && was.get(scanFindingKey(f)) === false);
}

/** Rescan one image plugin (set a): update it, report new findings to its org. */
async function rescanTenantRow(ctx: PassContext, row: TenantRow): Promise<'rescanned' | 'failed'> {
  const ref = { orgId: row.orgId, name: row.name, imageDigest: row.imageDigest! };
  const image = await scanOnce(ctx, ref);
  if (!image) return 'failed';
  const { scan } = image;

  let runAsRoot = row.runAsRoot;
  if (runAsRoot === null) {
    runAsRoot = await inspectRunAsRoot(ref, ctx.registry).catch((err) => {
      logger.warn('Image config unreadable; runAsRoot stays unknown', { pluginId: row.id, error: errorMessage(err) });
      return null;
    });
  }

  const { newFindings, audits, ...cols } = evaluate(ctx, image, { ...row, imageDigest: row.imageDigest! }, row.name, { kind: 'plugin', orgId: row.orgId });
  await withTenantTx((tx) => tx
    .update(schema.plugin)
    .set({ ...scanColumns(scan), ...cols, ...(runAsRoot !== null ? { runAsRoot } : {}) })
    .where(eq(schema.plugin.id, row.id)));
  for (const a of audits) recordAudit(a);
  if (cols.scanFlag) ctx.result.flagged++;
  ctx.remediationCandidates.push({
    kind: 'plugin',
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    version: row.version,
    imageDigest: row.imageDigest,
    deleted: row.deletedAt !== null,
    yanked: row.yankedAt !== null,
    createdBy: row.createdBy,
    summary: cols.scanSummary,
  });
  await syncVersionExposures(
    { pluginName: row.name, pluginVersion: row.version, pluginPublisher: null, imageDigest: row.imageDigest! },
    { scanSummary: cols.scanSummary, scanFlag: cols.scanFlag, scanFlaggedAt: cols.scanFlaggedAt },
  );

  if (newFindings.length > 0) {
    ctx.result.newCriticalOrHigh++;
    onNewCriticalOrHigh({ id: row.id, orgId: row.orgId, name: row.name, version: row.version, imageDigest: row.imageDigest!, listingVersionIds: [] }, newFindings, scan);
    // A managed toolchain half picked up a KEV or fixable Critical: the orgs
    // whose toolchain DEFAULT is this release hear it (hygiene notice N34).
    if (isSystemOrgId(row.orgId) && isManagedToolchainPlugin(row.name)
      && newFindings.some((f) => f.kev === true || (f.severity === 'critical' && f.fixedIn.length > 0))) {
      void notifyToolchainHygiene({
        kind: 'vulnerable',
        releaseVersion: row.version,
        plugin: row.name,
        criticalFixable: scan.criticalFixable,
        kev: scan.findings.filter((f) => f.kev === true).length,
      });
    }
    await notifyRescanFindings({
      versionKey: `plugin:${row.id}`,
      plugin: row.name,
      version: row.version,
      critical: scan.critical,
      high: scan.high,
      findings: newFindings,
      flagged: cols.scanFlag !== null,
      imageDigest: row.imageDigest,
      orgs: [{ orgId: row.orgId, uploaderId: row.createdBy }],
      ...(cols.scanFlag ? { suggestedVersion: await newestUnflaggedOrgVersion(row.orgId, row.name, row.version) } : {}),
    });
  }
  return 'rescanned';
}

/** `public/<handle>/<name>` → `<name>`. */
const nameOfRepository = (repo: string): string => repo.split('/').pop() ?? repo;
/** `public/<handle>/<name>` → `<handle>` — the publisher a listed version's pipelines record. */
const publisherOfRepository = (repo: string): string | null => {
  const parts = repo.split('/');
  return parts.length >= 3 ? parts[parts.length - 2]! : null;
};

/**
 * Rescan one listed version (set b) from its OWN public image: update its own
 * facts, summary and flag, open an advisory draft (N20) and tell the installing
 * orgs (N31) when it carries findings its own previous summary did not.
 */
async function rescanListedVersion(ctx: PassContext, lv: ListedRow): Promise<'rescanned' | 'failed'> {
  const repo = lv.imageRepository!;
  const name = nameOfRepository(repo);
  // THE PUBLISHER'S OWN ORG, never a blanket SYSTEM_ORG_ID.
  //
  // This pass used to pass `SYSTEM_ORG_ID` for every listed version, while the
  // plugin name came from the tenant's public repo path (`public/<handle>/<name>`
  // -> `<name>`). Together those are exactly the inheritance `applyVulnWaivers`
  // exists to refuse: "Matching on the name alone would hand every one of them
  // the operator's exemption, so a tenant could inherit a waiver simply by
  // choosing the name." A waiver like `lint:<date>:openssl` silently suppressed
  // the scan flag on any tenant's `lint` — and with the flag went the resolution
  // warning, the N31 notice, the advisory draft and the exposure sync.
  //
  // `?? ''` and NOT `?? SYSTEM_ORG_ID` for the community publisher: an unknown
  // owner must fall AWAY from the exemption, not into it. `applyVulnWaivers`
  // returns everything counted for any org that is not the system org.
  // Resolved BEFORE the scan because the waiver decision depends on it. The
  // same two reads this function already made further down for the N31
  // notification, hoisted rather than duplicated.
  const listing = await listings.byId(lv.listingId);
  const publisher = listing ? await publishers.byId(listing.publisherId) : null;
  const orgId = publisher?.ownerOrgId ?? '';
  const image = await scanOnce(ctx, { orgId, name, imageDigest: lv.imageDigest!, imageRepository: repo });
  if (!image) return 'failed';
  const { scan } = image;

  const cols = scanColumns(scan);
  const { newFindings, audits, ...gate } = evaluate(ctx, image, { ...lv, imageDigest: lv.imageDigest! }, name, { kind: 'listing-version', orgId });
  await withTenantTx((tx) => tx
    .update(schema.pluginListingVersion)
    .set({
      // No vuln_medium / vuln_low columns on a listing version: the summary
      // carries those counts.
      vulnCritical: cols.vulnCritical,
      vulnHigh: cols.vulnHigh,
      vulnCriticalFixable: cols.vulnCriticalFixable,
      vulnHighFixable: cols.vulnHighFixable,
      scannedAt: cols.scannedAt,
      ...gate,
    })
    .where(eq(schema.pluginListingVersion.id, lv.id)));
  for (const a of audits) recordAudit(a);
  if (gate.scanFlag) ctx.result.flagged++;
  if (publisher && !lv.yankedAt) {
    ctx.remediationCandidates.push({ kind: 'listing_version', listingId: lv.listingId, version: lv.version, publisherHandle: publisher.handle, summary: gate.scanSummary });
  }
  await syncVersionExposures(
    { pluginName: name, pluginVersion: lv.version, pluginPublisher: publisherOfRepository(repo), imageDigest: lv.imageDigest! },
    { scanSummary: gate.scanSummary, scanFlag: gate.scanFlag, scanFlaggedAt: gate.scanFlaggedAt },
  );

  if (newFindings.length === 0) return 'rescanned';
  ctx.result.newCriticalOrHigh++;
  onNewCriticalOrHigh({ id: lv.id, orgId: SYSTEM_ORG_ID, name, version: lv.version, imageDigest: lv.imageDigest!, listingVersionIds: [lv.id] }, newFindings, scan);
  if (await openRescanDraft({ listingVersion: lv, findings: newFindings })) ctx.result.advisoryDrafts++;

  // The orgs whose installs reach this version hear it, under their own
  // settings. A YANKED version too: yanking stops NEW installs, but every
  // install already pinned to it keeps running it until it is moved — those
  // orgs are exactly the ones a new Critical in it concerns.
  try {
    if (listing && publisher) {
      // Installing orgs (active listings only), PLUS every org whose pipelines
      // reference this image — a suspended listing, an uninstalled one, a team
      // on its root's install: the pipelines still run it, so their owners hear it.
      const installed = isActiveListing(listing) ? await installingOrgs(publisher, listing, lv.version) : [];
      const referencing = await pipelinesOnVersion({ pluginName: listing.name, pluginVersion: lv.version, imageDigest: lv.imageDigest });
      const orgs = [...new Map([...installed.map((o) => o.orgId), ...referencing.map((r) => r.orgId)].map((o) => [o.toLowerCase(), { orgId: o }])).values()];
      await notifyRescanFindings({
        versionKey: `listing-version:${lv.id}`,
        plugin: `${publisher.handle}/${listing.name}`,
        version: lv.version,
        critical: scan.critical,
        high: scan.high,
        findings: newFindings,
        flagged: gate.scanFlag !== null,
        imageDigest: lv.imageDigest,
        orgs,
        ...(gate.scanFlag ? { suggestedVersion: await newestUnflaggedListedVersion(lv.listingId, lv.version) } : {}),
      });
    }
  } catch (err) {
    logger.warn('Installing orgs of a rescanned version unreadable; N31 not sent', { listingVersionId: lv.id, error: errorMessage(err) });
  }
  return 'rescanned';
}

/** The newest live, unflagged, non-yanked version of an org plugin above `than` — what its pipelines' owners are told to move to. */
async function newestUnflaggedOrgVersion(orgId: string, name: string, than: string): Promise<string | null> {
  const p = schema.plugin;
  const rows = await withTenantTx((tx) => tx.select({ version: p.version }).from(p)
    .where(and(eq(p.orgId, orgId), eq(p.name, name), eq(p.isActive, true), isNull(p.deletedAt), isNull(p.yankedAt), isNull(p.scanFlaggedAt)))) as Array<{ version: string }>;
  return newestAbove(rows.map((r) => r.version), than);
}

/** The newest unyanked, unflagged version of a listing above `than`. */
async function newestUnflaggedListedVersion(listingId: string, than: string): Promise<string | null> {
  const v = schema.pluginListingVersion;
  const rows = await withTenantTx((tx) => tx.select({ version: v.version }).from(v)
    .where(and(eq(v.listingId, listingId), isNull(v.yankedAt), isNull(v.scanFlaggedAt)))) as Array<{ version: string }>;
  return newestAbove(rows.map((r) => r.version), than);
}

function newestAbove(versions: readonly string[], than: string): string | null {
  const above = versions.filter((x) => compareSemverLenient(x, than) > 0);
  return above.reduce<string | null>((best, x) => (best === null || compareSemverLenient(x, best) > 0 ? x : best), null);
}

/**
 * Reopen the pipeline risk acceptances whose deadline passed and tell their
 * pipelines' owners (N33). Runs at the end of every pass; never fails the pass.
 */
async function sweepLapsedAcceptances(now: Date): Promise<number> {
  try {
    const lapsed = await reopenLapsedAcceptances(now);
    if (lapsed.length === 0) return 0;
    // Each auto-reopen changes what that pipeline's lookups and runtime checks
    // refuse, on nobody's request — the same `pipeline.vuln.reopened` a person's
    // reopen writes, marked `trigger: 'lapsed'`, after the reopen committed.
    for (const l of lapsed) {
      recordAudit({
        action: 'pipeline.vuln.reopened',
        actorId: SYSTEM_ACTOR_ID,
        orgId: l.orgId,
        targetType: 'pipeline',
        targetId: l.pipelineId,
        details: {
          exposureId: l.id,
          pluginName: l.pluginName,
          pluginVersion: l.pluginVersion,
          imageDigest: l.imageDigest,
          acceptedUntil: l.acceptedUntil?.toISOString() ?? null,
          triagedBy: l.triagedBy,
          trigger: 'lapsed',
        },
      });
    }
    await notifyAcceptancesLapsed(lapsed.map((l) => ({
      exposureId: l.id,
      orgId: l.orgId,
      pipelineId: l.pipelineId,
      plugin: l.pluginPublisher ? `${l.pluginPublisher}/${l.pluginName}` : l.pluginName,
      version: l.pluginVersion,
      imageDigest: l.imageDigest,
      acceptedUntil: l.acceptedUntil,
      triagedBy: l.triagedBy,
      reason: l.triageReason,
    })));
    return lapsed.length;
  } catch (err) {
    logger.warn('Lapsed acceptance sweep failed', { error: errorMessage(err) });
    return 0;
  }
}

/** Visit one row, isolating its failure from the rest of the pass. */
async function visit(ctx: PassContext, what: Record<string, unknown>, fn: () => Promise<'rescanned' | 'failed'>): Promise<void> {
  ctx.result.total++;
  try {
    if (await fn() === 'rescanned') ctx.result.rescanned++;
    else ctx.result.failed++;
  } catch (err) {
    ctx.result.failed++;
    logger.error('Rescan of one image failed', { ...what, error: errorMessage(err) });
  }
  publishProgress(ctx.result);
}

/** Page through (a): non-deleted image plugins, active or not, across all orgs. */
async function rescanTenantRows(ctx: PassContext): Promise<void> {
  const p = schema.plugin;
  const pageSize = config.rescan.pageSize;
  let cursor: string | undefined;
  for (;;) {
    const page: TenantRow[] = await withTenantTx((tx) => tx
      .select({
        id: p.id,
        orgId: p.orgId,
        name: p.name,
        version: p.version,
        imageDigest: p.imageDigest,
        scannedAt: p.scannedAt,
        scanFlaggedAt: p.scanFlaggedAt,
        scanSummary: p.scanSummary,
        runAsRoot: p.runAsRoot,
        createdBy: p.createdBy,
        deletedAt: p.deletedAt,
        yankedAt: p.yankedAt,
      })
      .from(p)
      .where(and(
        // NOT filtered on isActive: deactivation hides a version from new
        // resolution, it does not stop the pipelines pinned to its digest. A
        // soft-deleted row is rescanned too while any pipeline still references
        // its image — a safety net for rows deleted before references were
        // recorded (a referenced version can no longer be deleted): its
        // exposures must not freeze, and N31 must still reach those pipelines.
        or(isNull(p.deletedAt), versionReferencedPredicate({ digest: sql`${p.imageDigest}`, name: sql`${p.name}`, version: sql`${p.version}`, orgId: sql`${p.orgId}` })),
        isNotNull(p.imageDigest),
        ...(cursor === undefined ? [] : [gt(p.id, cursor)]),
      ))
      .orderBy(asc(p.id))
      .limit(pageSize));
    for (const row of page) await visit(ctx, { pluginId: row.id, orgId: row.orgId }, () => rescanTenantRow(ctx, row));
    if (page.length < pageSize) break;
    cursor = page[page.length - 1]!.id;
  }
}

/**
 * Page through (b): every listed version with a public image that is not
 * yanked — or is yanked but whose image is still stored (installs pinned to it
 * keep running it until maintenance collects it).
 */
async function rescanListedVersions(ctx: PassContext): Promise<void> {
  const v = schema.pluginListingVersion;
  const pageSize = config.rescan.pageSize;
  let cursor: string | undefined;
  for (;;) {
    const page: ListedRow[] = await withTenantTx((tx) => tx
      .select({
        id: v.id,
        listingId: v.listingId,
        version: v.version,
        imageDigest: v.imageDigest,
        imageRepository: v.imageRepository,
        yankedAt: v.yankedAt,
        scannedAt: v.scannedAt,
        scanFlaggedAt: v.scanFlaggedAt,
        scanSummary: v.scanSummary,
      })
      .from(v)
      .where(and(
        isNotNull(v.imageDigest),
        isNotNull(v.imageRepository),
        or(isNull(v.yankedAt), isNull(v.imageCollectedAt)),
        ...(cursor === undefined ? [] : [gt(v.id, cursor)]),
      ))
      .orderBy(asc(v.id))
      .limit(pageSize));
    for (const lv of page) {
      ctx.result.listed++;
      await visit(ctx, { listingVersionId: lv.id }, () => rescanListedVersion(ctx, lv));
    }
    if (page.length < pageSize) break;
    cursor = page[page.length - 1]!.id;
  }
}

/**
 * `plugin_vuln_waiver_unmatched{plugin,targets}`: 1 for each ACTIVE (unexpired)
 * waiver entry that exempted nothing in this completed pass, 0 for one still
 * in use. The series set is reset first, so an entry deleted from the env stops
 * reporting instead of alerting forever on its last value.
 */
function publishUnmatchedWaivers(ctx: PassContext): void {
  resetGauge('plugin_vuln_waiver_unmatched');
  for (const w of parseVulnWaivers()) {
    if (w.expires.getTime() < ctx.now.getTime()) continue; // expiry has its own gauge
    setGauge('plugin_vuln_waiver_unmatched', vulnWaiverLabels(w), ctx.matchedWaivers.has(waiverKey(w)) ? 0 : 1);
  }
}

/**
 * Queue the nightly remediations of a COMPLETED pass (services/remediation/
 * queueing.ts) and load any missing canary fixture. Never fails the pass; a
 * no-op when PLUGIN_REMEDIATION_ENABLED=false.
 */
async function queueRemediations(candidates: RemediationCandidate[]): Promise<void> {
  try {
    const { remediationConfig } = await import('../config.js');
    if (!remediationConfig().enabled) return;
    const [{ queuePassRemediations }, { enqueueRemediationJob }, { ensureRemediationCanaries }, { enqueueBuild }] = await Promise.all([
      import('../services/remediation/queueing.js'),
      import('./plugin-remediation.js'),
      import('../services/remediation/canary.js'),
      import('./connections.js'),
    ]);
    const queued = await queuePassRemediations(candidates, { enqueue: (orgId, data, opts) => enqueueRemediationJob(orgId, data, opts) });
    logger.info('Remediations queued after the rescan pass', { ...queued });
    await ensureRemediationCanaries((jobName, data) => enqueueBuild('unlimited', jobName, data));
  } catch (err) {
    logger.error('Remediation queueing failed after a completed pass', { error: errorMessage(err) });
  }
}

/**
 * One full pass: every image plugin (a), then every listed version from its own
 * public image (b). Throws when the vulnerability DB can't be refreshed, or is
 * older than `PLUGIN_VULN_DB_MAX_AGE_HOURS` ({@link VulnDbStaleError}) — the
 * pass did not run.
 */
export async function rescanAllPlugins(trigger: VulnRescanTrigger = 'schedule'): Promise<RescanPassResult> {
  await refreshVulnDb({ force: true });
  const dbBuiltAt = await assertVulnDbFresh();
  const ctx: PassContext = {
    registry: Config.get('registry') as RegistryInfo,
    scans: new Map(),
    now: new Date(),
    dbBuiltAt,
    matchedWaivers: new Set(),
    remediationCandidates: [],
    result: { total: 0, rescanned: 0, failed: 0, listed: 0, newCriticalOrHigh: 0, advisoryDrafts: 0, flagged: 0, catalog: { critical: 0, high: 0, medium: 0, low: 0 } },
  };

  // One run id for every audit row this pass writes, so a reviewer can pull
  // the whole night's flag/clear/waive/reopen set together.
  await runWithAuditContext({ job: { jobId: 'vuln-rescan', runId: randomUUID(), trigger } }, () =>
    runWithTenantContext({ isSuperAdmin: true }, async () => {
      await rescanTenantRows(ctx);
      await rescanListedVersions(ctx);
      await sweepLapsedAcceptances(ctx.now);
    }));

  for (const severity of ADVISORY_SEVERITIES) {
    setGauge('plugin_vuln_catalog_findings', { severity }, ctx.result.catalog[severity]);
  }
  setGauge('plugin_vuln_flagged_versions', {}, ctx.result.flagged);
  publishUnmatchedWaivers(ctx);
  // The pass completed: queue tonight's remediations from what it found.
  await queueRemediations(ctx.remediationCandidates);
  return ctx.result;
}

/** What one tick needs — injectable so the schedule is testable without Postgres, Redis or grype. */
export interface RescanTickDeps {
  store: RescanRunStore;
  redis: RescanRedis;
  now: () => Date;
  /** When this scheduler started: a fresh install waits for the first slot after it. */
  startedAt: Date;
  /** `PLUGIN_RESCAN_SCHEDULE` and `PLUGIN_RESCAN_TIMEZONE`. */
  schedule: string;
  timeZone: string;
  /** One full pass ({@link rescanAllPlugins}). */
  pass: (trigger: VulnRescanTrigger) => Promise<RescanPassResult>;
  /** How often a running pass refreshes its heartbeat (default {@link RESCAN_HEARTBEAT_MS}). */
  heartbeatMs?: number;
}

/** The default dependencies: the real store, the given Redis, the configured schedule. */
function defaultDeps(redis: RescanRedis, store: RescanRunStore = rescanRunStore, startedAt = new Date()): RescanTickDeps {
  return {
    store,
    redis,
    now: () => new Date(),
    startedAt,
    schedule: config.rescan.schedule,
    timeZone: config.rescan.timeZone,
    pass: rescanAllPlugins,
  };
}

const epochSeconds = (d: Date) => Math.floor(d.getTime() / 1000);

/**
 * Publish the schedule's gauges from the run history: the latest slot a
 * completed pass is expected by, the next slot, whether a pass is running (and
 * since when), and the last completion. Read-only — the leader publishes after
 * its decision, and every other pod on its skipped ticks, so a gauge never
 * sticks at a stale value on a pod that lost leadership.
 */
async function publishScheduleGauges(deps: RescanTickDeps): Promise<void> {
  const now = deps.now();
  const schedule = parseCron(deps.schedule);
  const expectedBy = schedule ? previousCronRun(schedule, now, deps.timeZone) : null;
  const nextRun = schedule ? nextCronRun(schedule, now, deps.timeZone) : null;
  if (expectedBy) setGauge('plugin_vuln_rescan_expected_by_timestamp_seconds', {}, epochSeconds(expectedBy));
  if (nextRun) setGauge('plugin_vuln_rescan_next_run_timestamp_seconds', {}, epochSeconds(nextRun));
  const latest = await deps.store.latest();
  // A fresh install has no completed pass until its first slot (up to a whole
  // schedule period away): PluginVulnRescanNeverCompleted stays quiet meanwhile.
  const awaitingFirstSlot = !latest && (!expectedBy || expectedBy.getTime() <= deps.startedAt.getTime());
  setGauge('plugin_vuln_rescan_awaiting_first_slot', {}, awaitingFirstSlot ? 1 : 0);
  const running = latest?.outcome === 'running' && now.getTime() - latest.heartbeatAt.getTime() <= HEARTBEAT_STALE_MS;
  setGauge('plugin_vuln_rescan_running', {}, running ? 1 : 0);
  setGauge('plugin_vuln_rescan_current_started_timestamp_seconds', {}, running ? epochSeconds(latest!.startedAt) : 0);
  const last = await deps.store.lastCompletedAt();
  if (last) setGauge('plugin_vuln_rescan_last_completed_timestamp_seconds', {}, epochSeconds(last));
}

/** A pending Run now's requester, read without consuming it. */
async function pendingRequest(redis: RescanRedis): Promise<{ requestedBy: string; requestedAt: string } | null> {
  const raw = await redis.get(RESCAN_REQUEST_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { requestedBy?: unknown; requestedAt?: unknown };
    return { requestedBy: String(v.requestedBy ?? ''), requestedAt: String(v.requestedAt ?? '') };
  } catch {
    return { requestedBy: '', requestedAt: '' };
  }
}

/** Run one pass for a started row: heartbeat while it runs, then finish the row. */
async function runPass(deps: RescanTickDeps, id: string, trigger: VulnRescanTrigger, slotAt: Date): Promise<void> {
  const schedule = parseCron(deps.schedule)!;
  const heartbeat = setInterval(() => {
    deps.store.heartbeat(id).catch((err: unknown) => logger.warn('Rescan heartbeat failed', { error: errorMessage(err) }));
  }, deps.heartbeatMs ?? RESCAN_HEARTBEAT_MS);
  heartbeat.unref();
  setGauge('plugin_vuln_rescan_running', {}, 1);
  const started = deps.now();
  setGauge('plugin_vuln_rescan_current_started_timestamp_seconds', {}, epochSeconds(started));
  try {
    const pass = await deps.pass(trigger);
    const finished = deps.now();
    await deps.store.complete(id, { slotAt: coveredSlot(slotAt, finished, schedule, deps.timeZone), counts: pass });
    setGauge('plugin_vuln_rescan_last_completed_timestamp_seconds', {}, epochSeconds(finished));
    incCounter('plugin_vuln_rescan_runs_total', { outcome: 'completed', trigger });
    logger.info('Vulnerability rescan completed', {
      trigger,
      durationMs: finished.getTime() - started.getTime(),
      total: pass.total,
      rescanned: pass.rescanned,
      failed: pass.failed,
      listed: pass.listed,
      newCriticalOrHigh: pass.newCriticalOrHigh,
      advisoryDrafts: pass.advisoryDrafts,
      flagged: pass.flagged,
    });
    await deps.store.prune(new Date(finished.getTime() - RUN_RETENTION_MS))
      .catch((err: unknown) => logger.warn('Rescan run history prune failed', { error: errorMessage(err) }));
  } catch (err) {
    // A stale DB is its own outcome: the pass was REFUSED, deliberately, and the
    // fix (the DB refresh — in-process, or the operator's job) is elsewhere than
    // for a pass that broke. Both back off the same way.
    const stale = err instanceof VulnDbStaleError;
    const outcome = stale ? 'stale_db' : 'failed';
    const attempt = (await deps.store.failuresForSlot(slotAt).catch(() => 0)) + 1;
    const retryAt = new Date(deps.now().getTime() + backoffMs(attempt));
    await deps.store.fail(id, { outcome, error: errorMessage(err), retryAt })
      .catch((e: unknown) => logger.error('Could not record a failed rescan pass', { error: errorMessage(e) }));
    incCounter('plugin_vuln_rescan_runs_total', { outcome, trigger });
    logger.error(stale ? 'Vulnerability rescan REFUSED: the vulnerability DB is too old' : 'Vulnerability rescan did not run', {
      trigger, error: errorMessage(err), retryAt: retryAt.toISOString(),
    });
  } finally {
    clearInterval(heartbeat);
    setGauge('plugin_vuln_rescan_running', {}, 0);
    setGauge('plugin_vuln_rescan_current_started_timestamp_seconds', {}, 0);
  }
}

/**
 * One scheduler tick (runs under the leader lock, every minute): decide from
 * the run history and the schedule ({@link decideRescan}), and START a due pass.
 * The pass runs on its own — the tick returns at once with its promise — so a
 * multi-hour pass never holds the minutely scheduler (or its staleness alert)
 * hostage; the partial unique index on running rows, plus the heartbeat, keep
 * it to one pass fleet-wide.
 */
export async function runRescanTick(deps: RescanTickDeps): Promise<{ decision: RescanDecision; pass: Promise<void> | null }> {
  const schedule = parseCron(deps.schedule);
  if (!schedule) throw new Error(`PLUGIN_RESCAN_SCHEDULE is not a cron expression: ${deps.schedule}`);
  const decideNow = async (): Promise<RescanDecision> => decideRescan({
    now: deps.now(),
    schedule,
    timeZone: deps.timeZone,
    latest: await deps.store.latest(),
    startedAt: deps.startedAt,
    manualRequested: (await deps.redis.get(RESCAN_REQUEST_KEY)) !== null,
  });

  let decision = await decideNow();
  if (decision.kind === 'interrupted') {
    // The pass's pod died mid-run: finish its row as failed, then decide again
    // (normally: back off, then retry the same slot).
    const latest = await deps.store.latest();
    const attempt = latest ? (await deps.store.failuresForSlot(latest.slotAt)) + 1 : 1;
    await deps.store.fail(decision.runId, {
      outcome: 'failed',
      error: 'interrupted: the pass stopped reporting (its pod most likely restarted or was evicted)',
      retryAt: new Date(deps.now().getTime() + backoffMs(attempt)),
    });
    logger.warn('A vulnerability rescan pass stopped reporting; finished it as failed', { runId: decision.runId });
    decision = await decideNow();
  }

  let pass: Promise<void> | null = null;
  if (decision.kind === 'run') {
    let requestedBy: string | null = null;
    if (decision.manual) {
      const raw = await deps.redis.getdel(RESCAN_REQUEST_KEY);
      try { requestedBy = raw ? String((JSON.parse(raw) as { requestedBy?: unknown }).requestedBy ?? '') || null : null; } catch { requestedBy = null; }
    }
    const id = await deps.store.start({ slotAt: decision.slotAt, trigger: decision.trigger, requestedBy });
    if (id === null) {
      decision = { kind: 'wait', reason: 'running', until: null };
    } else {
      pass = runPass(deps, id, decision.trigger, decision.slotAt);
    }
  }
  await publishScheduleGauges(deps);
  return { decision, pass };
}

/** Run now was refused: the rescan is off, or one was accepted in the last window. */
export class RescanRequestRefused extends Error {
  constructor(readonly code: 'disabled' | 'throttled', message: string, readonly nextAllowedAt: Date | null = null) {
    super(message);
    this.name = 'RescanRequestRefused';
  }
}

/**
 * Queue a Run now (POST /plugins/admin/vuln-rescan/run): the next tick starts
 * a manual pass — or, when one is running, the tick after it ends. At most one
 * request per {@link RESCAN_REQUEST_WINDOW_MS}; a repeat inside the window is
 * refused with the time the next one is allowed, and requests never stack.
 */
export async function requestRescan(requestedBy: string, deps: RescanTickDeps = defaultDeps(getHealthRedisConnection() as unknown as RescanRedis)): Promise<{ queued: true; runningNow: boolean }> {
  if (!isRescanEnabled()) throw new RescanRequestRefused('disabled', 'The vulnerability rescan is switched off (PLUGIN_RESCAN_ENABLED=false).');
  const now = deps.now();
  const accepted = await deps.redis.set(RESCAN_REQUEST_THROTTLE_KEY, now.toISOString(), 'PX', RESCAN_REQUEST_WINDOW_MS, 'NX');
  if (accepted === null) {
    const ttl = await deps.redis.pttl(RESCAN_REQUEST_THROTTLE_KEY);
    const nextAllowedAt = new Date(now.getTime() + Math.max(ttl, 0));
    throw new RescanRequestRefused('throttled', `A rescan was requested in the last ${RESCAN_REQUEST_WINDOW_MS / 60_000} minutes; the next one is allowed at ${nextAllowedAt.toISOString()}.`, nextAllowedAt);
  }
  await deps.redis.set(RESCAN_REQUEST_KEY, JSON.stringify({ requestedBy, requestedAt: now.toISOString() }));
  const latest = await deps.store.latest();
  const runningNow = latest?.outcome === 'running' && now.getTime() - latest.heartbeatAt.getTime() <= HEARTBEAT_STALE_MS;
  return { queued: true, runningNow };
}

/** One run as the console shows it. */
export interface RescanRunDto {
  id: string;
  trigger: VulnRescanTrigger;
  requestedBy: string | null;
  slotAt: string;
  startedAt: string;
  finishedAt: string | null;
  outcome: string;
  total: number | null;
  rescanned: number | null;
  failed: number | null;
  listed: number | null;
  newCriticalOrHigh: number | null;
  flagged: number | null;
  error: string | null;
  retryAt: string | null;
}

export interface RescanStatusDto {
  enabled: boolean;
  schedule: string;
  timeZone: string;
  nextRunAt: string | null;
  expectedBy: string | null;
  running: { trigger: VulnRescanTrigger; startedAt: string; slotAt: string } | null;
  pending: { requestedBy: string; requestedAt: string } | null;
  nextRequestAllowedAt: string | null;
  runs: RescanRunDto[];
}

/** GET /plugins/admin/vuln-rescan: the schedule, the run in progress, a pending Run now and the last 10 runs. */
export async function rescanStatus(deps: RescanTickDeps = defaultDeps(getHealthRedisConnection() as unknown as RescanRedis)): Promise<RescanStatusDto> {
  const now = deps.now();
  const schedule = parseCron(deps.schedule);
  const runs = await deps.store.recent(10);
  const latest = runs[0] ?? null;
  const running = latest?.outcome === 'running' && now.getTime() - latest.heartbeatAt.getTime() <= HEARTBEAT_STALE_MS ? latest : null;
  const ttl = await deps.redis.pttl(RESCAN_REQUEST_THROTTLE_KEY);
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  return {
    enabled: isRescanEnabled(),
    schedule: deps.schedule,
    timeZone: deps.timeZone,
    nextRunAt: schedule ? iso(nextCronRun(schedule, now, deps.timeZone)) : null,
    expectedBy: schedule ? iso(previousCronRun(schedule, now, deps.timeZone)) : null,
    running: running ? { trigger: running.trigger, startedAt: running.startedAt.toISOString(), slotAt: running.slotAt.toISOString() } : null,
    pending: await pendingRequest(deps.redis),
    nextRequestAllowedAt: ttl > 0 ? new Date(now.getTime() + ttl).toISOString() : null,
    runs: runs.map((r) => ({
      id: r.id,
      trigger: r.trigger,
      requestedBy: r.requestedBy,
      slotAt: r.slotAt.toISOString(),
      startedAt: r.startedAt.toISOString(),
      finishedAt: iso(r.finishedAt),
      outcome: r.outcome,
      total: r.total,
      rescanned: r.rescanned,
      failed: r.failedImages,
      listed: r.listed,
      newCriticalOrHigh: r.newCriticalOrHigh,
      flagged: r.flagged,
      error: r.error,
      retryAt: iso(r.retryAt),
    })),
  };
}

/**
 * Build (not start) the leader-locked rescan scheduler, or `null` when
 * `PLUGIN_RESCAN_ENABLED=false`. It ticks every minute ({@link RESCAN_TICK_MS})
 * and runs a pass per PLUGIN_RESCAN_SCHEDULE slot (read in
 * PLUGIN_RESCAN_TIMEZONE). PLUGIN_RESCAN_LOCK_TTL_MS (default
 * DEFAULT_LEADER_LOCK_TTL_MS) is the decision lock's crash-recovery window.
 * The schedule is read (and validated, refusing the boot when bad) even when
 * the rescan is off.
 */
export function createVulnRescanScheduler(opts: { redis?: () => ReturnType<typeof getHealthRedisConnection>; store?: RescanRunStore } = {}): Scheduler | null {
  const redis = opts.redis ?? getHealthRedisConnection;
  const schedule = config.rescan.schedule;
  const timeZone = config.rescan.timeZone;
  if (!isRescanEnabled()) {
    logger.info('Vulnerability rescan disabled (PLUGIN_RESCAN_ENABLED=false)');
    return null;
  }
  const startedAt = new Date();
  const deps = (): RescanTickDeps => ({ ...defaultDeps(redis() as unknown as RescanRedis, opts.store, startedAt), schedule, timeZone });
  return createScheduler({
    name: 'vuln-rescan',
    intervalMs: RESCAN_TICK_MS,
    lock: { redis, key: LOCK_KEY, ttlMs: config.rescan.lockTtlMs },
    run: async () => { await runRescanTick(deps()); },
    onSkipped: () => publishScheduleGauges(deps()),
  });
}

/**
 * The hourly side jobs that used to ride the rescan's tick, each a scheduler
 * with ITS OWN leader lock (so neither competes with the rescan's): the
 * vulnerability DB's build-time gauge (what lets PluginVulnDbStale see an
 * operator-refreshed DB going stale between passes) with the waiver expiry
 * gauges, and the sweep of expired kept setup images. They run whether or not
 * the rescan is on.
 */
export function createRescanUpkeepSchedulers(): Scheduler[] {
  return [
    createScheduler({
      name: 'vuln-db-age',
      intervalMs: HOUR_MS,
      lock: { redis: getHealthRedisConnection, key: leaderLockKey('plugin', 'vuln-db-age'), ttlMs: config.rescan.lockTtlMs },
      run: async () => {
        // Refreshed hourly so the waiver expiry gauge keeps counting down on a
        // long-lived pod instead of freezing at its boot value.
        reportVulnWaivers();
        await vulnDbBuiltAt();
      },
    }),
    createScheduler({
      name: 'kept-setup-sweep',
      intervalMs: HOUR_MS,
      lock: { redis: getHealthRedisConnection, key: leaderLockKey('plugin', 'kept-setup-sweep'), ttlMs: config.rescan.lockTtlMs },
      // Kept setup images past PLUGIN_KEPT_SETUP_IMAGE_TTL_DAYS (never throws).
      run: async () => { await sweepKeptSetupImages(); },
    }),
  ];
}
