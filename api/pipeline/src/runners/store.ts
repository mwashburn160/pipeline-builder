// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Persistence for runners, run requests and the registry's runner link.
 *
 * Every method runs ELEVATED (sysadmin tenant scope) with the org predicates
 * stated explicitly by the caller: the dispatcher and the sweep act outside any
 * user's org, and a team reads its ancestors' shared runners. The
 * service layer above is what decides which org ids a caller may name.
 */

import { ACTIVE_DEPLOY_STATUSES, IN_PROGRESS_RUN_REQUEST_STATUSES, type RunnerLinkDetail, type RunnerLinkStatus } from '@pipeline-builder/api-core/pipeline-runners';
import { runWithTenantContext, schema, withTenantTx, type RunRequestStatus } from '@pipeline-builder/pipeline-data';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';

export type RunnerRow = typeof schema.pipelineRunner.$inferSelect;
export type RunnerInsert = typeof schema.pipelineRunner.$inferInsert;
export type RunRequestRow = typeof schema.pipelineRunRequest.$inferSelect;
export type RunRequestInsert = typeof schema.pipelineRunRequest.$inferInsert;
export type RunnerDeployRow = typeof schema.pipelineRunnerDeploy.$inferSelect;
export type RunnerDeployInsert = typeof schema.pipelineRunnerDeploy.$inferInsert;

/** A deploy / undeploy request with its deploy half. */
export interface DeployRequestPair {
  request: RunRequestRow;
  deploy: RunnerDeployRow;
}

export { PENDING_STATUSES, TERMINAL_STATUSES } from './vocabulary.js';
import { PENDING_STATUSES } from './vocabulary.js';

/** The registry facts routing needs: the delivery hint and the runner link. */
export interface RegistryLink {
  pipelineName: string;
  region: string | null;
  runnerId: string | null;
  /** The last probe's outcome (`runner_link_status`); `unlinked` before any. */
  linkStatus?: RunnerLinkStatus;
  linkCheckedAt?: Date | null;
  linkDetail?: RunnerLinkDetail | null;
}

/** What one probe (discovery, rediscovery, the registration probe, Find runner again) records on the registry row. */
export interface RunnerLinkWrite {
  status: RunnerLinkStatus;
  checkedAt: Date;
  detail: RunnerLinkDetail | null;
  /** Set only by a single match; omitted, the existing `runner_id` is kept. */
  runnerId?: string;
}

export interface RunnerStore {
  insertRunner(row: RunnerInsert): Promise<RunnerRow>;
  getRunner(id: string): Promise<RunnerRow | null>;
  /** Runners of the given orgs (optionally active only), oldest first. */
  listRunners(orgIds: readonly string[], opts?: { activeOnly?: boolean }): Promise<RunnerRow[]>;
  /** Every active runner (the sweep). */
  listActiveRunners(): Promise<RunnerRow[]>;
  /** Pending + active runners of one org (the per-org cap). */
  countRunners(orgId: string): Promise<number>;
  updateRunner(id: string, patch: Partial<RunnerInsert>): Promise<RunnerRow | null>;
  /** Atomically bump the failure counter; returns the updated row. */
  recordRunnerFailure(id: string): Promise<RunnerRow | null>;
  /** healthy → unreachable, only if it is still healthy: the row when THIS call made the transition, else null. */
  markRunnerUnreachable(id: string): Promise<RunnerRow | null>;
  countUnhealthyRunners(): Promise<number>;
  /** Failed reporting events (each active connector's last events:1 pong), summed. */
  sumReportingFailedEvents(): Promise<number>;

  insertRequest(row: RunRequestInsert): Promise<RunRequestRow>;
  getRequest(id: string): Promise<RunRequestRow | null>;
  /** Update a request, only while its status is one of `fromStatuses` (when given). */
  updateRequest(id: string, patch: Partial<RunRequestInsert>, fromStatuses?: readonly RunRequestStatus[]): Promise<RunRequestRow | null>;
  /** Pending requests whose expiry passed. */
  listExpired(now: Date): Promise<RunRequestRow[]>;
  /** A runner's requests in the given statuses (oldest first). */
  listRunnerRequests(runnerId: string, statuses: readonly RunRequestStatus[]): Promise<RunRequestRow[]>;
  /** Queued requests (the sweep re-kicks them: a lost job, a queue that was down, a signing key restored). */
  listQueued(limit: number): Promise<RunRequestRow[]>;
  /** An org's pending (queued|delivering) start/stop requests. */
  countPending(orgId: string): Promise<number>;
  /** A runner's deliveries in flight. */
  countDelivering(runnerId: string): Promise<number>;
  /** The pending START request for (org, pipeline), if one exists. */
  findPendingStart(orgId: string, pipelineId: string): Promise<RunRequestRow | null>;
  /** Whether any request names `id` as its parent (a re-discovery already ran). */
  hasChildRequests(id: string): Promise<boolean>;
  /** Delete `pending` runners created before `before`. */
  deletePendingRunnersBefore(before: Date): Promise<number>;
  /** Delete requests in `statuses` requested before `before` (retention). */
  deleteRequestsBefore(statuses: readonly RunRequestStatus[], before: Date): Promise<number>;

  getRegistryLink(pipelineId: string, orgId: string): Promise<RegistryLink | null>;
  /**
   * Set (or clear with null) a pipeline's runner link; `onlyIfRunnerId` makes a
   * clear conditional. Setting marks the link `linked`, clearing `unlinked`.
   */
  setRegistryRunner(pipelineId: string, orgId: string, runnerId: string | null, onlyIfRunnerId?: string): Promise<boolean>;
  /** Record a probe's state/outcome on the pipeline's registry row (no row: false). */
  writeRunnerLink(pipelineId: string, orgId: string, write: RunnerLinkWrite): Promise<boolean>;
  /**
   * Rows left `checking` since before `before` (a replica died mid-probe): put
   * back `linked` / `unlinked` by their runner_id. Returns how many.
   */
  resetStaleLinkChecks(before: Date): Promise<number>;
  /** Clear every pipeline link to a runner (status `unlinked`). */
  clearRunnerLinks(runnerId: string): Promise<number>;
  /** runnerId → how many registry rows link to it (any org). */
  pipelineCounts(runnerIds: readonly string[]): Promise<Map<string, number>>;
  /** The pipelines linked to a runner (any org), by name, paginated. */
  listRunnerPipelines(runnerId: string, limit: number, offset: number): Promise<{ rows: Array<{ id: string; name: string }>; total: number }>;
  /** The orgs OTHER than `ownerOrgId` with a pipeline linked to the runner (teams using a shared runner). */
  linkedOrgIds(runnerId: string, ownerOrgId: string): Promise<string[]>;
  /** pipelineId → its linked runner `{ id, label }` (the Deployment card), for one org's pipelines. */
  runnerLinks(pipelineIds: readonly string[], orgId: string): Promise<Map<string, { id: string; label: string }>>;

  // -- Deploys through a runner (action deploy / undeploy) --

  /**
   * Insert a deploy / undeploy request and its deploy half in ONE transaction.
   * A second active deploy of the pipeline fails 23505 (the one-active-deploy index).
   */
  insertDeploy(request: RunRequestInsert, deploy: Omit<RunnerDeployInsert, 'requestId'>): Promise<DeployRequestPair>;
  getDeploy(requestId: string): Promise<RunnerDeployRow | null>;
  /** Update a deploy half; `onlyIfUnfinished` leaves a finished one (finished_at set) alone. */
  updateDeploy(requestId: string, patch: Partial<RunnerDeployInsert>, opts?: { onlyIfUnfinished?: boolean }): Promise<RunnerDeployRow | null>;
  /**
   * The grant exchange, atomically: only while the grant is unused and its
   * hash is `grantHash` — of two concurrent exchanges exactly one gets the row.
   */
  claimGrant(requestId: string, grantHash: string, patch: Partial<RunnerDeployInsert>): Promise<RunnerDeployRow | null>;
  /** The pipeline's ACTIVE (queued|delivering|deploying) deploy, if any. */
  findActiveDeploy(orgId: string, pipelineId: string): Promise<RunRequestRow | null>;
  /** The pipeline's most recent deploy request (any status). */
  latestDeploy(orgId: string, pipelineId: string): Promise<RunRequestRow | null>;
  /** The runner of `userId`'s most recent deploy request in the org (any pipeline, any status), or null. */
  lastDeployRunnerOf(orgId: string, userId: string): Promise<string | null>;
  /**
   * Of `arns`, the connection of the org's most recently created or updated
   * live pipeline with a codestar source, or null. The listing it is asked
   * about is already filtered to one provider (or self-managed host), so this
   * is the org's last-used connection for that provider.
   */
  lastUsedConnectionOf(orgId: string, arns: readonly string[]): Promise<string | null>;
  /** Active deploys on a runner (MAX_ACTIVE_DEPLOYS_PER_RUNNER). */
  countActiveDeploys(runnerId: string): Promise<number>;
  /** In-progress (deploying|undeploying) requests whose poll or deadline is due. */
  listDeploysDue(now: Date, limit: number): Promise<DeployRequestPair[]>;
  /** In-progress requests past their deadline (the overdue gauge). */
  countOverdueDeploys(now: Date): Promise<number>;
  /** The org's explicit default connector, or null. */
  getRunnerDefault(orgId: string): Promise<RunnerDefault | null>;
  /** Make `runnerId` the org's default; returns the runner it replaced (null: there was none). */
  setRunnerDefault(orgId: string, runnerId: string, setBy: string): Promise<string | null>;
  /** Clear the org's default; returns the runner it named (null: there was none). */
  clearRunnerDefault(orgId: string): Promise<string | null>;
  /** Delete every org's default naming `runnerId` (but `exceptOrgId`'s); returns how many. */
  clearRunnerDefaults(runnerId: string, opts?: { exceptOrgId?: string }): Promise<number>;
}

/** An org's explicit default connector. */
export interface RunnerDefault {
  runnerId: string;
  setBy: string;
  setAt: Date;
}

const elevated = <T>(fn: Parameters<typeof withTenantTx<T>>[0]): Promise<T> =>
  runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx(fn));

const R = schema.pipelineRunner;
const Q = schema.pipelineRunRequest;
const G = schema.pipelineRegistry;
const D = schema.pipelineRunnerDeploy;
const P = schema.pipeline;
const F = schema.pipelineRunnerDefault;
const IN_PROGRESS = [...IN_PROGRESS_RUN_REQUEST_STATUSES];

/** The Drizzle/Postgres implementation. */
export function createDrizzleRunnerStore(): RunnerStore {
  return {
    insertRunner: (row) => elevated(async (tx) => (await tx.insert(R).values(row).returning())[0]!),
    getRunner: (id) => elevated(async (tx) => (await tx.select().from(R).where(eq(R.id, id)))[0] ?? null),
    listRunners: (orgIds, opts) => (orgIds.length === 0 ? Promise.resolve([]) : elevated((tx) => tx.select().from(R)
      .where(and(inArray(R.orgId, [...orgIds]), opts?.activeOnly ? eq(R.status, 'active') : undefined))
      .orderBy(asc(R.createdAt), asc(R.id)))),
    listActiveRunners: () => elevated((tx) => tx.select().from(R).where(eq(R.status, 'active'))),
    countRunners: (orgId) => elevated(async (tx) => (await tx.select({ n: sql<number>`count(*)::int` }).from(R)
      .where(and(eq(R.orgId, orgId), inArray(R.status, ['pending', 'active']))))[0]?.n ?? 0),
    updateRunner: (id, patch) => elevated(async (tx) => (await tx.update(R).set(patch).where(eq(R.id, id)).returning())[0] ?? null),
    recordRunnerFailure: (id) => elevated(async (tx) => (await tx.update(R)
      .set({ consecutiveFailures: sql`${R.consecutiveFailures} + 1` }).where(eq(R.id, id)).returning())[0] ?? null),
    markRunnerUnreachable: (id) => elevated(async (tx) => (await tx.update(R)
      .set({ health: 'unreachable' }).where(and(eq(R.id, id), eq(R.health, 'healthy'))).returning())[0] ?? null),
    countUnhealthyRunners: () => elevated(async (tx) => (await tx.select({ n: sql<number>`count(*)::int` }).from(R)
      .where(and(eq(R.status, 'active'), sql`${R.health} <> 'healthy'`)))[0]?.n ?? 0),
    sumReportingFailedEvents: () => elevated(async (tx) => (await tx.select({ n: sql<number>`coalesce(sum(${R.reportingFailedEvents}), 0)::int` }).from(R)
      .where(eq(R.status, 'active')))[0]?.n ?? 0),

    insertRequest: (row) => elevated(async (tx) => (await tx.insert(Q).values(row).returning())[0]!),
    getRequest: (id) => elevated(async (tx) => (await tx.select().from(Q).where(eq(Q.id, id)))[0] ?? null),
    updateRequest: (id, patch, from) => elevated(async (tx) => (await tx.update(Q).set(patch)
      .where(and(eq(Q.id, id), from && from.length > 0 ? inArray(Q.status, [...from]) : undefined)).returning())[0] ?? null),
    listExpired: (now) => elevated((tx) => tx.select().from(Q)
      .where(and(inArray(Q.status, [...PENDING_STATUSES]), lte(Q.expiresAt, now))).limit(500)),
    listRunnerRequests: (runnerId, statuses) => elevated((tx) => tx.select().from(Q)
      .where(and(eq(Q.runnerId, runnerId), inArray(Q.status, [...statuses]))).orderBy(asc(Q.requestedAt)).limit(500)),
    listQueued: (limit) => elevated((tx) => tx.select().from(Q).where(eq(Q.status, 'queued')).orderBy(asc(Q.requestedAt)).limit(limit)),
    countPending: (orgId) => elevated(async (tx) => (await tx.select({ n: sql<number>`count(*)::int` }).from(Q)
      .where(and(eq(Q.orgId, orgId), inArray(Q.status, [...PENDING_STATUSES]), inArray(Q.action, ['start', 'stop']))))[0]?.n ?? 0),
    countDelivering: (runnerId) => elevated(async (tx) => (await tx.select({ n: sql<number>`count(*)::int` }).from(Q)
      .where(and(eq(Q.runnerId, runnerId), eq(Q.status, 'delivering'), inArray(Q.action, ['start', 'stop']))))[0]?.n ?? 0),
    findPendingStart: (orgId, pipelineId) => elevated(async (tx) => (await tx.select().from(Q)
      .where(and(eq(Q.orgId, orgId), eq(Q.pipelineId, pipelineId), eq(Q.action, 'start'), inArray(Q.status, [...PENDING_STATUSES])))
      .orderBy(asc(Q.requestedAt)).limit(1))[0] ?? null),
    hasChildRequests: (id) => elevated(async (tx) => (await tx.select({ id: Q.id }).from(Q).where(eq(Q.parentRequestId, id)).limit(1)).length > 0),
    deletePendingRunnersBefore: (before) => elevated(async (tx) => (await tx.delete(R)
      .where(and(eq(R.status, 'pending'), lt(R.createdAt, before))).returning({ id: R.id })).length),
    deleteRequestsBefore: (statuses, before) => elevated(async (tx) => (await tx.delete(Q)
      .where(and(inArray(Q.status, [...statuses]), lt(Q.requestedAt, before))).returning({ id: Q.id })).length),

    getRegistryLink: (pipelineId, orgId) => elevated(async (tx) => {
      const [row] = await tx.select({
        pipelineName: G.pipelineName,
        region: G.region,
        runnerId: G.runnerId,
        linkStatus: G.runnerLinkStatus,
        linkCheckedAt: G.runnerLinkCheckedAt,
        linkDetail: G.runnerLinkDetail,
      }).from(G).where(and(eq(G.pipelineId, pipelineId), eq(G.orgId, orgId)));
      return row ? {
        pipelineName: row.pipelineName,
        region: row.region ?? null,
        runnerId: row.runnerId ?? null,
        linkStatus: row.linkStatus,
        linkCheckedAt: row.linkCheckedAt ?? null,
        linkDetail: row.linkDetail ?? null,
      } : null;
    }),
    setRegistryRunner: (pipelineId, orgId, runnerId, onlyIfRunnerId) => elevated(async (tx) => {
      const rows = await tx.update(G).set({ runnerId, runnerLinkStatus: runnerId ? 'linked' : 'unlinked' })
        .where(and(eq(G.pipelineId, pipelineId), eq(G.orgId, orgId), onlyIfRunnerId ? eq(G.runnerId, onlyIfRunnerId) : undefined))
        .returning({ id: G.id });
      return rows.length > 0;
    }),
    writeRunnerLink: (pipelineId, orgId, write) => elevated(async (tx) => {
      const rows = await tx.update(G).set({
        runnerLinkStatus: write.status,
        runnerLinkCheckedAt: write.checkedAt,
        runnerLinkDetail: write.detail,
        ...(write.runnerId ? { runnerId: write.runnerId } : {}),
      }).where(and(eq(G.pipelineId, pipelineId), eq(G.orgId, orgId))).returning({ id: G.id });
      return rows.length > 0;
    }),
    resetStaleLinkChecks: (before) => elevated(async (tx) => (await tx.update(G)
      .set({ runnerLinkStatus: sql`CASE WHEN ${G.runnerId} IS NULL THEN 'unlinked' ELSE 'linked' END` })
      .where(and(eq(G.runnerLinkStatus, 'checking'), lt(G.runnerLinkCheckedAt, before))).returning({ id: G.id })).length),
    clearRunnerLinks: (runnerId) => elevated(async (tx) => (await tx.update(G).set({ runnerId: null, runnerLinkStatus: 'unlinked' })
      .where(eq(G.runnerId, runnerId)).returning({ id: G.id })).length),
    pipelineCounts: async (runnerIds) => {
      const unique = [...new Set(runnerIds)];
      if (unique.length === 0) return new Map();
      const rows = await elevated((tx) => tx.select({ runnerId: G.runnerId, n: count() }).from(G)
        .where(inArray(G.runnerId, unique)).groupBy(G.runnerId));
      return new Map(rows.filter((r) => r.runnerId).map((r) => [r.runnerId!, Number(r.n)]));
    },
    listRunnerPipelines: (runnerId, limit, offset) => elevated(async (tx) => {
      const rows = await tx.select({ id: G.pipelineId, name: G.pipelineName }).from(G)
        .where(eq(G.runnerId, runnerId)).orderBy(asc(G.pipelineName), asc(G.pipelineId)).limit(limit).offset(offset);
      const [total] = await tx.select({ n: count() }).from(G).where(eq(G.runnerId, runnerId));
      return { rows, total: Number(total?.n ?? 0) };
    }),
    linkedOrgIds: (runnerId, ownerOrgId) => elevated(async (tx) => (await tx.selectDistinct({ orgId: G.orgId }).from(G)
      .where(and(eq(G.runnerId, runnerId), ne(G.orgId, ownerOrgId)))).map((r) => r.orgId)),
    runnerLinks: async (pipelineIds, orgId) => {
      const unique = [...new Set(pipelineIds)];
      if (unique.length === 0) return new Map();
      const rows = await elevated((tx) => tx.select({ pipelineId: G.pipelineId, id: R.id, label: R.label })
        .from(G).innerJoin(R, eq(R.id, G.runnerId))
        .where(and(eq(G.orgId, orgId), inArray(G.pipelineId, unique))));
      return new Map(rows.map((r) => [r.pipelineId, { id: r.id, label: r.label }]));
    },

    insertDeploy: (request, deploy) => elevated(async (tx) => {
      const [req] = await tx.insert(Q).values(request).returning();
      const [dep] = await tx.insert(D).values({ ...deploy, requestId: req!.id }).returning();
      return { request: req!, deploy: dep! };
    }),
    getDeploy: (requestId) => elevated(async (tx) => (await tx.select().from(D).where(eq(D.requestId, requestId)))[0] ?? null),
    updateDeploy: (requestId, patch, opts) => elevated(async (tx) => (await tx.update(D).set(patch)
      .where(and(eq(D.requestId, requestId), opts?.onlyIfUnfinished ? isNull(D.finishedAt) : undefined)).returning())[0] ?? null),
    claimGrant: (requestId, grantHash, patch) => elevated(async (tx) => (await tx.update(D).set(patch)
      .where(and(eq(D.requestId, requestId), eq(D.grantHash, grantHash), isNull(D.grantUsedAt), isNull(D.finishedAt))).returning())[0] ?? null),
    findActiveDeploy: (orgId, pipelineId) => elevated(async (tx) => (await tx.select().from(Q)
      .where(and(eq(Q.orgId, orgId), eq(Q.pipelineId, pipelineId), eq(Q.action, 'deploy'), inArray(Q.status, [...ACTIVE_DEPLOY_STATUSES])))
      .orderBy(asc(Q.requestedAt)).limit(1))[0] ?? null),
    latestDeploy: (orgId, pipelineId) => elevated(async (tx) => (await tx.select().from(Q)
      .where(and(eq(Q.orgId, orgId), eq(Q.pipelineId, pipelineId), eq(Q.action, 'deploy')))
      .orderBy(desc(Q.requestedAt), desc(Q.id)).limit(1))[0] ?? null),
    lastDeployRunnerOf: (orgId, userId) => elevated(async (tx) => (await tx.select({ runnerId: Q.runnerId }).from(Q)
      .where(and(eq(Q.orgId, orgId), eq(Q.requestedBy, userId), eq(Q.action, 'deploy'), isNotNull(Q.runnerId)))
      .orderBy(desc(Q.requestedAt), desc(Q.id)).limit(1))[0]?.runnerId ?? null),
    lastUsedConnectionOf: async (orgId, arns) => {
      if (arns.length === 0) return null;
      const arn = sql<string>`${P.props}->'synth'->'source'->'options'->>'connectionArn'`;
      return elevated(async (tx) => (await tx.select({ arn }).from(P)
        .where(and(eq(P.orgId, orgId), isNull(P.deletedAt), sql`${P.props}->'synth'->'source'->>'type' = 'codestar'`, inArray(arn, [...arns])))
        .orderBy(desc(P.updatedAt), desc(P.id)).limit(1))[0]?.arn ?? null);
    },
    countActiveDeploys: (runnerId) => elevated(async (tx) => (await tx.select({ n: sql<number>`count(*)::int` }).from(Q)
      .where(and(eq(Q.runnerId, runnerId), eq(Q.action, 'deploy'), inArray(Q.status, [...ACTIVE_DEPLOY_STATUSES]))))[0]?.n ?? 0),
    listDeploysDue: (now, limit) => elevated(async (tx) => (tx.select({ request: Q, deploy: D }).from(Q)
      .innerJoin(D, eq(D.requestId, Q.id))
      .where(and(inArray(Q.status, IN_PROGRESS), or(lte(D.nextPollAt, now), lte(D.deadlineAt, now), and(isNull(D.nextPollAt), isNull(D.deadlineAt)))))
      .orderBy(asc(D.nextPollAt)).limit(limit))),
    countOverdueDeploys: (now) => elevated(async (tx) => (await tx.select({ n: sql<number>`count(*)::int` }).from(Q)
      .innerJoin(D, eq(D.requestId, Q.id))
      .where(and(inArray(Q.status, IN_PROGRESS), isNotNull(D.deadlineAt), lt(D.deadlineAt, now))))[0]?.n ?? 0),
    getRunnerDefault: (orgId) => elevated(async (tx) => (await tx.select({ runnerId: F.runnerId, setBy: F.setBy, setAt: F.setAt }).from(F)
      .where(eq(F.orgId, orgId)))[0] ?? null),
    setRunnerDefault: (orgId, runnerId, setBy) => elevated(async (tx) => {
      const before = (await tx.select({ runnerId: F.runnerId }).from(F).where(eq(F.orgId, orgId)).for('update'))[0]?.runnerId ?? null;
      await tx.insert(F).values({ orgId, runnerId, setBy, setAt: new Date() })
        .onConflictDoUpdate({ target: F.orgId, set: { runnerId, setBy, setAt: new Date() } });
      return before;
    }),
    clearRunnerDefault: (orgId) => elevated(async (tx) => (await tx.delete(F).where(eq(F.orgId, orgId))
      .returning({ runnerId: F.runnerId }))[0]?.runnerId ?? null),
    clearRunnerDefaults: (runnerId, opts) => elevated(async (tx) => (await tx.delete(F)
      .where(and(eq(F.runnerId, runnerId), opts?.exceptOrgId ? ne(F.orgId, opts.exceptOrgId) : undefined))
      .returning({ orgId: F.orgId })).length),
  };
}
