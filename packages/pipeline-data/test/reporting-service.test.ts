// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for ReportingService.
 * Mocks the db module and verifies correct SQL template usage.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { apiCoreMock, cacheKeyLog } from './helpers/mock-api-core.js';

const mockExecute = jest.fn<AnyFn>();
/** Every context `runWithTenantContext` was entered with, in order. */
const tenantContexts: unknown[] = [];
const mockInsert = jest.fn<AnyFn>();
const mockSelect = jest.fn<AnyFn>();

jest.unstable_mockModule('../src/database/postgres-connection.js', () => ({
  db: {
    execute: mockExecute,
    insert: mockInsert,
    select: mockSelect,
  },
}));

// withTenantTx wraps every reporting query in a tx that SET LOCALs the
// RLS GUCs. For unit tests we mock it to a pass-through invoking the
// callback with the same fake `db` so existing `mockExecute` assertions
// still match without per-test rewrites.
jest.unstable_mockModule('../src/database/tenancy.js', () => ({
  withTenantTx: (fn: (tx: unknown) => unknown) => fn({
    execute: mockExecute,
    insert: mockInsert,
    select: mockSelect,
  }),
  // Mirrors withTenantTx above: in a unit test there is no replica, so the real
  // helper falls back to the primary and these suites care about the SQL, not
  // the routing. Deliberately does NOT replay the real helper's
  // `SET TRANSACTION READ ONLY` — adding a statement here would shift every
  // mockExecute call index these tests assert on, and that guardrail is covered
  // by read-routing.test.ts and tenancy.test.ts against the real module.
  withTenantTxRead: (fn: (tx: unknown) => unknown) => fn({
    execute: mockExecute,
    insert: mockInsert,
    select: mockSelect,
  }),
  runWithTenantContext: <T>(ctx: unknown, fn: () => T) => { tenantContexts.push(ctx); return fn(); },
  getTenantContext: () => undefined,
  tenantContext: { run: <T>(_ctx: unknown, fn: () => T) => fn(), getStore: () => undefined },
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const { ReportingService } = await import('../src/api/reporting-service.js');
const { resolveEventRetentionDays, resolveDoraRetentionDays, retentionCutoff } = await import('../src/api/reporting/retention.js');
type ReportingService = InstanceType<typeof ReportingService>;

describe('ReportingService', () => {
  let service: ReportingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ReportingService();
  });

  // Event ingest — persistence boundary (registry-bound tenancy + AWS scrub)

  describe('ingestEvents', () => {
    /**
     * Wire the mocked tx so `ingestEvents` resolves against a registry and
     * captures the exact rows handed to `.values(...)`. Returns the captured
     * insert batch + the `onConflictDoNothing`/`returning` spies so a test can
     * assert idempotency wiring and the scrubbed persisted payload.
     */
    function wireIngest(registryRows: Array<{ pipelineId: string; orgId: string }>, duplicates: Set<string> = new Set()) {
      // tx.select({...}).from(...).where(...) → registry rows (awaited directly)
      mockSelect.mockReturnValue({
        from: jest.fn<AnyFn>().mockReturnValue({
          where: jest.fn<AnyFn>().mockResolvedValue(registryRows),
        }),
      });

      let capturedRows: Array<Record<string, unknown>> = [];
      const returning = jest.fn<AnyFn>().mockImplementation((projection?: Record<string, unknown>) =>
        // echo one inserted row per captured row (minus any the test marks as
        // dedup-swallowed) so `inserted` counts match — narrowed to the keys
        // the code's `.returning({...})` PROJECTION names, exactly as Postgres
        // would: an echo of every column hid that the projection omitted
        // `durationMs`, so every compute metric read as unmeasured.
        Promise.resolve(capturedRows.filter((r) => !duplicates.has(String(r.executionId))).map((r) => narrow(projection, {
          orgId: r.orgId,
          pipelineId: r.pipelineId,
          eventType: r.eventType,
          status: r.status,
          stageName: r.stageName,
          environment: r.environment,
          executionId: r.executionId,
          sourceEventId: r.sourceEventId,
          // The metric fan-out reads these two: a harness that echoed only the
          // stage fields would make the compute metrics look unreachable.
          durationMs: r.durationMs,
          detail: r.detail,
        }))),
      );
      function narrow(projection: Record<string, unknown> | undefined, row: Record<string, unknown>): Record<string, unknown> {
        if (!projection) return row;
        return Object.fromEntries(Object.entries(row).filter(([k]) => k in projection));
      }
      const onConflictDoNothing = jest.fn<AnyFn>().mockReturnValue({ returning });
      const values = jest.fn<AnyFn>().mockImplementation((rows: Array<Record<string, unknown>>) => {
        capturedRows = rows;
        return { onConflictDoNothing };
      });
      mockInsert.mockReturnValue({ values });

      return { getRows: () => capturedRows, values, onConflictDoNothing, returning };
    }

    /**
     * A terminal CodeBuild ACTION's duration times
     * its compute size, fanned out as vCPU-minutes. Charged to NOTHING — the
     * tier ladder was derived without pipeline execution in it.
     */
    describe('compute consumption fan-out', () => {
      // The compute size arrives inside `detail`, not as a top-level field:
      // the ingest ROUTE accepts it as its own field on the wire (so an
      // oversized `detail` cannot shed it) and folds it in before calling this
      // service, which is why `IngestEvent` has no such property.
      const action = (over: Record<string, unknown> = {}, computeType: string | null = 'BUILD_GENERAL1_MEDIUM') => ({
        pipelineId: 'pl-1',
        eventSource: 'codepipeline' as const,
        eventType: 'ACTION' as const,
        status: 'SUCCEEDED',
        executionId: 'exec-1',
        startedAt: '2026-11-01T00:00:00.000Z',
        completedAt: '2026-11-01T00:10:00.000Z',
        durationMs: 600_000,
        detail: computeType === null ? {} : { computeType },
        ...over,
      });

      it('emits credits from duration x compute size, narrowing AWS\'s spelling', async () => {
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const metrics: unknown[] = [];
        await service.ingestEvents([action()], (m) => metrics.push(m));

        expect(metrics).toEqual([expect.objectContaining({
          kind: 'compute',
          orgId: 'acme',
          pipelineId: 'pl-1',
          computeType: 'MEDIUM',
          durationMs: 600_000,
          credits: 40, // 10 min x 4 vCPU
        })]);
      });

      it('reports an unreadable compute size as UNMEASURED rather than as free', async () => {
        // Never guessed as SMALL, which is the cheapest and therefore the most
        // flattering guess. Zero credits would also make the coverage gap look
        // like idleness.
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const metrics: Array<Record<string, unknown>> = [];
        await service.ingestEvents([action({}, null)], (m) => metrics.push(m as never));

        expect(metrics[0]).toMatchObject({ kind: 'compute', computeType: null, credits: null });
      });

      it('reports an action with no measured duration as UNMEASURED', async () => {
        // The forwarder refuses to compute a duration unless AWS declared a
        // start time; counting those as zero is what this prevents.
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const metrics: Array<Record<string, unknown>> = [];
        await service.ingestEvents(
          [action({ durationMs: undefined, completedAt: undefined })],
          (m) => metrics.push(m as never),
        );

        expect(metrics[0]).toMatchObject({ kind: 'compute', computeType: 'MEDIUM', credits: null });
      });

      it.each(['CANCELED', 'ABANDONED'])('counts a %s action, which ran (and consumed) before it ended', async (status) => {
        // The forwarder reads the compute size for every terminal state, these
        // included; dropping them here left that consumption out of the series.
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const metrics: unknown[] = [];
        await service.ingestEvents([action({ status })], (m) => metrics.push(m));

        expect(metrics).toEqual([expect.objectContaining({ kind: 'compute', credits: 40 })]);
      });

      it('emits nothing for a NON-terminal action, which has no final consumption', async () => {
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const metrics: unknown[] = [];
        await service.ingestEvents([action({ status: 'STARTED' })], (m) => metrics.push(m));

        expect(metrics).toEqual([]);
      });

      it('emits nothing for an event the dedup index swallowed', async () => {
        // Load-bearing here in a way it is not for stage metrics: a duplicated
        // vCPU-minute figure is a double-charge waiting for the day the charge
        // is switched on.
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }], new Set(['exec-1']));
        const metrics: unknown[] = [];
        await service.ingestEvents([action()], (m) => metrics.push(m));

        expect(metrics).toEqual([]);
      });
    });

    /**
     * TENANCY. An event's org comes from the pipeline REGISTRY, not the token,
     * so the `reporting:ingest` scope alone let any holder post events for
     * another org's pipeline id and have them attributed there — one org
     * writing rows into another's reports. `caller` carries the orgs this
     * token may write for.
     */
    describe('cross-org tenancy', () => {
      const event = (pipelineId: string) => ({
        pipelineId,
        eventSource: 'codepipeline' as const,
        eventType: 'ACTION' as const,
        status: 'SUCCEEDED',
        executionId: `exec-${pipelineId}`,
      });

      it('drops events for a pipeline owned by another org', async () => {
        const wire = wireIngest([{ pipelineId: 'pl-victim', orgId: 'victim-org' }]);
        const result = await service.ingestEvents([event('pl-victim')], undefined, { allowedOrgIds: ['attacker-org'] });

        expect(result.inserted).toBe(0);
        expect(result.droppedForeignOrg).toBe(1);
        // Not counted as `skipped` — that means "pipeline not registered yet",
        // a producer running ahead of registration, not a refusal.
        expect(result.skipped).toBe(0);
        expect(wire.getRows()).toEqual([]);
      });

      it('accepts events for the caller org and its descendant teams', async () => {
        wireIngest([{ pipelineId: 'pl-own', orgId: 'parent-org' }, { pipelineId: 'pl-team', orgId: 'team-a' }]);
        const result = await service.ingestEvents(
          [event('pl-own'), event('pl-team')], undefined,
          { allowedOrgIds: ['parent-org', 'team-a'] },
        );
        expect(result.inserted).toBe(2);
        expect(result.droppedForeignOrg).toBe(0);
      });

      it('lets a verified internal service write cross-tenant', async () => {
        // The plugin service posts plugin-build events for every tenant and
        // holds a signed service key no external client can mint.
        wireIngest([{ pipelineId: 'pl-any', orgId: 'some-other-org' }]);
        const result = await service.ingestEvents(
          [event('pl-any')], undefined,
          { allowedOrgIds: [], crossTenant: true },
        );
        expect(result.inserted).toBe(1);
        expect(result.droppedForeignOrg).toBe(0);
      });

      it('drops everything when the route could not establish a caller org', async () => {
        // An empty allow-list without the service flag means "we do not know
        // who this is" — fail closed rather than attribute by registry alone.
        const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([event('pl-1')], undefined, { allowedOrgIds: [] });
        expect(result.inserted).toBe(0);
        expect(result.droppedForeignOrg).toBe(1);
        expect(wire.getRows()).toEqual([]);
      });

      it('is unrestricted when no caller is supplied, for in-process callers', async () => {
        // Backfills and tests call this directly, already cross-tenant. The
        // route ALWAYS passes a caller, so this path is never reachable from
        // an HTTP request.
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([event('pl-1')]);
        expect(result.inserted).toBe(1);
      });
    });

    /**
     * Impossible timestamps are refused HERE, at the durable boundary, instead of
     * being clamped to 0 when the metrics are computed. A clamp reported a broken
     * clock as an instant deploy and moved deployment frequency, change-failure
     * rate and lead time for the whole org with no signal that anything was wrong.
     */
    describe('timestamp validation', () => {
      const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
      const timed = (over: Record<string, unknown>) => ({
        pipelineId: 'pl-1',
        eventSource: 'codepipeline' as const,
        eventType: 'STAGE' as const,
        status: 'SUCCEEDED',
        executionId: 'exec-1',
        ...over,
      });

      it('drops an event that completed before it started', async () => {
        const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([timed({
          startedAt: at(-60_000), completedAt: at(-120_000),
        })]);
        expect(result.inserted).toBe(0);
        expect(result.droppedInvalidTime).toBe(1);
        expect(wire.getRows()).toEqual([]);
      });

      it('drops an event dated in the future', async () => {
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([timed({ completedAt: at(60 * 60 * 1000) })]);
        expect(result.inserted).toBe(0);
        expect(result.droppedInvalidTime).toBe(1);
      });

      it('admits a small amount of clock skew', async () => {
        // A real CodePipeline event can be a little ahead of our clock; dropping
        // those would lose healthy events during ordinary NTP drift.
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([timed({ completedAt: at(30_000) })]);
        expect(result.inserted).toBe(1);
        expect(result.droppedInvalidTime).toBe(0);
      });

      it('drops a negative duration', async () => {
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([timed({ durationMs: -5 })]);
        expect(result.inserted).toBe(0);
        expect(result.droppedInvalidTime).toBe(1);
      });

      it('keeps the good events in a batch that also carries a bad one', async () => {
        // The whole batch must not be lost to one bad producer.
        const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([
          timed({ executionId: 'exec-ok', startedAt: at(-120_000), completedAt: at(-60_000) }),
          timed({ executionId: 'exec-bad', startedAt: at(-60_000), completedAt: at(-120_000) }),
        ]);
        expect(result.inserted).toBe(1);
        expect(result.droppedInvalidTime).toBe(1);
        expect(wire.getRows()).toHaveLength(1);
      });

      it('accepts an event with no timestamps at all', async () => {
        wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
        const result = await service.ingestEvents([timed({})]);
        expect(result.inserted).toBe(1);
        expect(result.droppedInvalidTime).toBe(0);
      });
    });

    /**
     * The events Lambda's cold-start recovery. Its in-memory `lastShaByPipeline` is
     * empty in a fresh container, so the next deploy resolved as a SINGLE commit —
     * lead time far too short and `commitCount` stuck at 1, on most invocations.
     *
     * It reads the bound back from stored `commit_sha`, so it MUST enforce the same
     * tenancy as the write path: without it, any `reporting:ingest` holder could pull
     * another tenant's commit history through the same endpoint.
     */
    describe('getLastDeployedCommit', () => {
      /** Registry lookup → `rows`, then the commit query → `commitRows`. */
      function wireLastDeploy(registryRows: Array<{ orgId: string }>, commitRows: Array<Record<string, unknown>>) {
        mockSelect.mockReturnValue({
          from: jest.fn<AnyFn>().mockReturnValue({
            where: jest.fn<AnyFn>().mockResolvedValue(registryRows),
          }),
        });
        mockExecute.mockResolvedValue({ rows: commitRows });
      }

      it('returns the last deployed commit for a pipeline in the caller scope', async () => {
        wireLastDeploy([{ orgId: 'acme' }], [{ commit_sha: 'abc123', completed_at: '2026-01-01T00:00:00Z' }]);
        const result = await service.getLastDeployedCommit('pl-1', undefined, { allowedOrgIds: ['acme'] });
        expect(result).toEqual({ commitSha: 'abc123', deployedAt: '2026-01-01T00:00:00Z' });
      });

      it('refuses a pipeline owned by another org, without querying for its commits', async () => {
        wireLastDeploy([{ orgId: 'victim-org' }], [{ commit_sha: 'secret', completed_at: null }]);
        const result = await service.getLastDeployedCommit('pl-victim', undefined, { allowedOrgIds: ['attacker-org'] });
        expect(result).toEqual({ commitSha: null, deployedAt: null });
        // The commit query never ran — the refusal is before it, not a filter on it.
        expect(mockExecute).not.toHaveBeenCalled();
      });

      it('lets a verified internal service read cross-tenant', async () => {
        wireLastDeploy([{ orgId: 'some-other-org' }], [{ commit_sha: 'abc123', completed_at: null }]);
        const result = await service.getLastDeployedCommit('pl-any', undefined, { allowedOrgIds: [], crossTenant: true });
        expect(result.commitSha).toBe('abc123');
      });

      it('fails closed for an empty allow-list', async () => {
        wireLastDeploy([{ orgId: 'acme' }], [{ commit_sha: 'abc123', completed_at: null }]);
        const result = await service.getLastDeployedCommit('pl-1', undefined, { allowedOrgIds: [] });
        expect(result.commitSha).toBeNull();
      });

      it('returns nulls for an unregistered pipeline, indistinguishably from no deploys', async () => {
        // An unregistered id must not confirm or deny that a pipeline exists.
        wireLastDeploy([], []);
        const result = await service.getLastDeployedCommit('pl-nope', undefined, { allowedOrgIds: ['acme'] });
        expect(result).toEqual({ commitSha: null, deployedAt: null });
      });

      it('returns nulls when the pipeline has deployed but carried no commit', async () => {
        wireLastDeploy([{ orgId: 'acme' }], []);
        const result = await service.getLastDeployedCommit('pl-1', undefined, { allowedOrgIds: ['acme'] });
        expect(result).toEqual({ commitSha: null, deployedAt: null });
      });
    });

    it('redacts AWS account ids from detail (incl. ARN account segment) and errorMessage before persisting', async () => {
      const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);

      const result = await service.ingestEvents([
        {
          pipelineId: 'pl-1',
          eventSource: 'codepipeline',
          eventType: 'ACTION',
          status: 'FAILED',
          executionId: 'exec-9',
          errorMessage: 'Access denied for account 123456789012 in region us-east-1',
          detail: {
            roleArn: 'arn:aws:iam::123456789012:role/deploy',
            accountId: '210987654321',
            nested: { message: 'assumed arn:aws:sts::123456789012:assumed-role/x' },
            durationMs: 1234567890123, // 13-digit ms timestamp — must survive
          },
        },
      ]);

      // `affectedOrgs` drives the ingest route's live-execution SSE fan-out.
      expect(result).toEqual({
        inserted: 1,
        skipped: 0,
        unregisteredPipelineIds: [],
        affectedOrgs: ['acme'],
        droppedForeignOrg: 0,
        droppedInvalidTime: 0,
        foreignPipelineIds: [],
        insertedExecutionIds: ['exec-9'],
        insertedPipelineIds: ['pl-1'],
      });

      const [row] = wire.getRows();
      // Tenant binding comes from the registry, never the event.
      expect(row.orgId).toBe('acme');
      expect(row.pipelineId).toBe('pl-1');
      // Free-form fields scrubbed.
      expect(row.errorMessage).toBe('Access denied for account [REDACTED] in region us-east-1');
      expect(row.detail).toEqual({
        roleArn: 'arn:aws:iam::[REDACTED]:role/deploy',
        accountId: '[REDACTED]', // account-named key dropped wholesale
        nested: { message: 'assumed arn:aws:sts::[REDACTED]:assumed-role/x' },
        durationMs: 1234567890123,
      });
      // Idempotency wiring preserved.
      expect(wire.onConflictDoNothing).toHaveBeenCalledTimes(1);
    });

    it('stamps provenance: the EventBridge id, the ingest key id, and the SQS message id in detail', async () => {
      const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
      await service.ingestEvents([
        {
          pipelineId: 'pl-1',
          eventSource: 'codepipeline',
          eventType: 'PIPELINE',
          status: 'SUCCEEDED',
          executionId: 'exec-1',
          sourceEventId: 'eb-1111',
          sourceMessageId: 'sqs-2222',
        },
      ], undefined, { allowedOrgIds: ['acme'], keyId: 'key-abc' });
      const [row] = wire.getRows();
      expect(row.sourceEventId).toBe('eb-1111');
      expect(row.ingestKeyId).toBe('key-abc');
      expect(row.detail).toEqual({ sourceMessageId: 'sqs-2222' });
    });

    it('names the pipeline ids it refused as foreign-org (never the org they resolve to)', async () => {
      wireIngest([{ pipelineId: 'pl-mine', orgId: 'acme' }, { pipelineId: 'pl-theirs', orgId: 'globex' }]);
      const result = await service.ingestEvents([
        { pipelineId: 'pl-mine', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'SUCCEEDED', executionId: 'e1' },
        { pipelineId: 'pl-theirs', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'SUCCEEDED', executionId: 'e2' },
      ], undefined, { allowedOrgIds: ['acme'] });
      expect(result.foreignPipelineIds).toEqual(['pl-theirs']);
      expect(result.insertedPipelineIds).toEqual(['pl-mine']);
      expect(result.insertedExecutionIds).toEqual(['e1']);
    });

    it('round-trips a clean event unchanged (only account-id-shaped tokens are touched)', async () => {
      const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);

      const cleanDetail = { pluginName: 'nodejs-build', region: 'us-east-1', attempts: 3 };
      await service.ingestEvents([
        {
          pipelineId: 'pl-1',
          eventSource: 'plugin-build',
          eventType: 'BUILD',
          status: 'failed',
          errorMessage: 'Docker build failed: exit code 1',
          detail: cleanDetail,
        },
      ]);

      const [row] = wire.getRows();
      expect(row.errorMessage).toBe('Docker build failed: exit code 1');
      expect(row.detail).toEqual(cleanDetail);
    });

    it('leaves undefined detail/errorMessage undefined (no scrub applied)', async () => {
      const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);

      await service.ingestEvents([
        { pipelineId: 'pl-1', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'SUCCEEDED' },
      ]);

      const [row] = wire.getRows();
      expect(row.errorMessage).toBeUndefined();
      expect(row.detail).toBeUndefined();
    });

    it('skips events for unregistered pipeline ids and does not insert them (tenant binding unchanged)', async () => {
      const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);

      const result = await service.ingestEvents([
        { pipelineId: 'pl-1', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'SUCCEEDED' },
        { pipelineId: 'pl-unknown', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'FAILED' },
      ]);

      expect(result.inserted).toBe(1);
      expect(result.skipped).toBe(1);
      expect(result.unregisteredPipelineIds).toEqual(['pl-unknown']);
      // Only the registered event made it into the insert batch.
      const rows = wire.getRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].pipelineId).toBe('pl-1');
    });

    it('does not call insert when no events resolve to a registered pipeline', async () => {
      const wire = wireIngest([]);

      const result = await service.ingestEvents([
        { pipelineId: 'pl-unknown', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'FAILED' },
      ]);

      expect(result).toEqual({
        inserted: 0,
        skipped: 1,
        unregisteredPipelineIds: ['pl-unknown'],
        affectedOrgs: [],
        droppedForeignOrg: 0,
        droppedInvalidTime: 0,
        foreignPipelineIds: [],
        insertedExecutionIds: [],
        insertedPipelineIds: [],
      });
      expect(wire.values).not.toHaveBeenCalled();
    });

    it('persists commit_timestamp/commit_count and emits a deploy metric for a terminal deploy stage', async () => {
      const wire = wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
      const metrics: unknown[] = [];

      await service.ingestEvents([
        {
          pipelineId: 'pl-1',
          eventSource: 'codepipeline',
          eventType: 'STAGE',
          status: 'SUCCEEDED',
          executionId: 'e1',
          stageName: 'Deploy-prod',
          environment: 'production',
          commitTimestamp: '2026-07-02T00:00:00Z',
          commitCount: 3,
        },
      ], (m) => metrics.push(m));

      const [row] = wire.getRows();
      // New Phase-4 lead-time columns persist (as Date / int, not scrubbed).
      expect(row.commitTimestamp).toEqual(new Date('2026-07-02T00:00:00Z'));
      expect(row.commitCount).toBe(3);
      // one metric emitted for the terminal deploy-stage event, with
      // the registry-resolved org (never the caller's claimed org).
      expect(metrics).toEqual([
        { kind: 'stage', pipelineId: 'pl-1', orgId: 'acme', stage: 'Deploy-prod', environment: 'production', result: 'succeeded' },
      ]);
    });

    // At-least-once delivery: a re-delivered STAGE outcome is swallowed by the
    // dedup index (ON CONFLICT DO NOTHING → not in RETURNING). The Prometheus
    // counters have no idempotency of their own, so the metric must follow the
    // INSERTED set, not the request batch — else every redelivery double-counts.
    it('emits NO stage metric for a re-delivered event the dedup index swallowed', async () => {
      wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }], new Set(['e-dup']));
      const metrics: unknown[] = [];

      const result = await service.ingestEvents([
        { pipelineId: 'pl-1', eventSource: 'codepipeline', eventType: 'STAGE', status: 'FAILED', executionId: 'e-dup', stageName: 'Deploy-prod', environment: 'production' },
        { pipelineId: 'pl-1', eventSource: 'codepipeline', eventType: 'STAGE', status: 'SUCCEEDED', executionId: 'e-new', stageName: 'Deploy-prod', environment: 'production' },
      ], (m) => metrics.push(m));

      expect(result.inserted).toBe(1);
      expect(metrics).toEqual([
        { kind: 'stage', pipelineId: 'pl-1', orgId: 'acme', stage: 'Deploy-prod', environment: 'production', result: 'succeeded' },
      ]);
    });

    it('does not emit a stage metric for non-terminal or non-STAGE events', async () => {
      wireIngest([{ pipelineId: 'pl-1', orgId: 'acme' }]);
      const metrics: unknown[] = [];

      await service.ingestEvents([
        { pipelineId: 'pl-1', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'SUCCEEDED', executionId: 'e1' },
        { pipelineId: 'pl-1', eventSource: 'codepipeline', eventType: 'STAGE', status: 'STARTED', executionId: 'e1', stageName: 'Build' },
      ], (m) => metrics.push(m));

      expect(metrics).toEqual([]);
    });
  });

  // Category 1: Pipeline Execution & Performance

  describe('getExecutionCount', () => {
    it('should return execution counts per pipeline', async () => {
      const mockRows = [
        { id: 'p1', project: 'app', organization: 'acme', pipeline_name: 'acme-app-pipeline', total: 10, succeeded: 8, failed: 2, canceled: 0, first_execution: '2026-01-01', last_execution: '2026-03-01' },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getExecutionCount('acme');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(result).toEqual(mockRows);
    });

    it('should return empty array when no executions', async () => {
      mockExecute.mockResolvedValue({ rows: [] });

      const result = await service.getExecutionCount('empty-org');

      expect(result).toEqual([]);
    });

    it('accepts an optional [from,to] window (honors the dashboard date range)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });

      await service.getExecutionCount('acme', undefined, { from: '2026-06-01T00:00:00Z', to: '2026-07-01T00:00:00Z' });

      // The range rides the query; a distinct cache key per window keeps ranged
      // and all-time counts from colliding.
      expect(mockExecute).toHaveBeenCalledTimes(1);
    });
  });

  describe('getSuccessRate', () => {
    it('should return time-series success rate', async () => {
      const mockRows = [
        { period: '2026-03-01', succeeded: 5, failed: 1, canceled: 0, success_pct: 83.3 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getSuccessRate('acme', 'week', '2026-03-01', '2026-03-15');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(result).toEqual(mockRows);
    });

    it('rejects an invalid interval before touching the DB (defense-in-depth guard)', async () => {
      // The route (parseReportInterval) is the boundary, but the service asserts
      // the DATE_TRUNC interval too so a bypassing caller fails fast with a clear
      // error instead of a raw Postgres error.
      await expect(
        service.getSuccessRate('acme', 'hour', '2026-03-01', '2026-03-15'),
      ).rejects.toThrow('Invalid report interval');
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  describe('listPipelineExecutions', () => {
    it('returns per-execution rolled-up rows for a pipeline (single query)', async () => {
      // The GROUP BY execution_id + CASE roll-up happens in SQL; the service
      // just maps the driver rows through. One execution rolled up to `failed`
      // with its failing stage surfaced.
      const mockRows = [
        { execution_id: 'exec-2', status: 'failed', started_at: '2026-07-02T10:00:00Z', ended_at: '2026-07-02T10:05:00Z', duration_ms: 300000, failing_stage: 'Deploy', failing_action: 'Terraform' },
        { execution_id: 'exec-1', status: 'succeeded', started_at: '2026-07-01T10:00:00Z', ended_at: '2026-07-01T10:03:00Z', duration_ms: 180000, failing_stage: null, failing_action: null },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.listPipelineExecutions('acme', 'p1');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(result).toEqual(mockRows);
    });

    it('runs a rollup (multi-org) read under sysadmin context when given an org subtree', async () => {
      // With orgIds spanning the org→team subtree the query uses an IN (...)
      // predicate; passing only the subtree ids is how cross-org executions are
      // excluded. runWithTenantContext is mocked to pass-through, so we just
      // assert the query still fires with the rollup arg.
      mockExecute.mockResolvedValue({ rows: [] });

      const result = await service.listPipelineExecutions('acme', 'p1', ['acme', 'team-child'], { from: '2026-06-01', to: '2026-07-01' }, 10);

      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(result).toEqual([]);
    });
  });

  describe('getAverageDuration', () => {
    it('should return duration stats per pipeline', async () => {
      const mockRows = [
        { id: 'p1', project: 'app', pipeline_name: 'acme-app', avg_ms: 120000, min_ms: 60000, max_ms: 300000, p95_ms: 250000, executions: 20 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getAverageDuration('acme', '2026-01-01', '2026-03-15');

      expect(result).toEqual(mockRows);
    });
  });

  describe('getStageFailures', () => {
    it('should return stage failure heatmap', async () => {
      const mockRows = [
        { stage_name: 'Build', failures: 5, total: 20, failure_pct: 25.0 },
        { stage_name: 'Test', failures: 2, total: 18, failure_pct: 11.1 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getStageFailures('acme', '2026-01-01', '2026-03-15');

      expect(result).toHaveLength(2);
    });
  });

  describe('getStageBottlenecks', () => {
    it('should return slowest stages', async () => {
      const mockRows = [
        { id: 'p1', pipeline_name: 'acme-app', stage_name: 'Deploy', avg_ms: 300000, max_ms: 600000 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getStageBottlenecks('acme', '2026-01-01', '2026-03-15');

      expect(result).toEqual(mockRows);
    });
  });

  describe('getActionFailures', () => {
    it('should return action failure rates', async () => {
      const mockRows = [
        { action_name: 'nodejs-build', failures: 3, total: 15, failure_pct: 20.0 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getActionFailures('acme', '2026-01-01', '2026-03-15');

      expect(result).toEqual(mockRows);
    });
  });

  describe('getErrors', () => {
    it('should return categorized errors with limit', async () => {
      const mockRows = [
        { error_pattern: 'npm ERR! code ELIFECYCLE', occurrences: 5, affected_pipelines: 2, last_seen: '2026-03-10' },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getErrors('acme', '2026-01-01', '2026-03-15', 10);

      expect(result).toEqual(mockRows);
    });

    it('should default to 20 results', async () => {
      mockExecute.mockResolvedValue({ rows: [] });

      await service.getErrors('acme', '2026-01-01', '2026-03-15');

      expect(mockExecute).toHaveBeenCalledTimes(1);
    });
  });

  // DORA is now DEPLOY-BASIS ONLY. getDoraMetrics issues four scoped scans per
  // call, in this order: (0) terminal deploy-stage rows, (1) deployment_outcomes
  // in-window, (2) production restored/failed outcomes for MTTR, (3) coverage.
  // These golden-dataset fixtures feed those four result sets and PROVE each
  // metric's JS math (freq / measured lead / two-class CFR / real MTTR /
  // coverage). The run-basis frequency, lead-time proxy, and inferred CFR/MTTR
  // are gone — no test asserts them any more.
  describe('getDoraMetrics (deploy-basis golden datasets)', () => {
    const FROM = '2026-07-01T00:00:00Z';
    const TO = '2026-07-11T00:00:00Z'; // 10-day window

    /** Queue the five scan results in the order getDoraMetrics reads them:
     *  0=deploy, 1=outcomes, 2=mttr, 3=coverage, 4=incidents. */
    function wireScans(deploy: unknown[], outcomes: unknown[], mttr: unknown[], coverage: unknown[], incidents: unknown[] = []) {
      mockExecute
        .mockResolvedValueOnce({ rows: deploy })
        .mockResolvedValueOnce({ rows: outcomes })
        .mockResolvedValueOnce({ rows: mttr })
        .mockResolvedValueOnce({ rows: coverage })
        .mockResolvedValueOnce({ rows: incidents })
        .mockResolvedValueOnce({ rows: [] }); // 5=lead-time gap reasons
    }

    it('computes DF, two-class CFR, measured lead time, per-env — plus MTTR and coverage', async () => {
      wireScans(
        [
          // production: 3 succeeded (two with commit times → lead 600s + 3600s),
          // 1 failed. attempts = 4.
          { environment: 'production', execution_id: 'e1', status: 'SUCCEEDED', completed_at: '2026-07-02T00:10:00Z', commit_ts: '2026-07-02T00:00:00Z' },
          { environment: 'production', execution_id: 'e2', status: 'SUCCEEDED', completed_at: '2026-07-03T01:00:00Z', commit_ts: '2026-07-03T00:00:00Z' },
          { environment: 'production', execution_id: 'e3', status: 'SUCCEEDED', completed_at: '2026-07-04T00:00:00Z', commit_ts: null },
          { environment: 'production', execution_id: 'e4', status: 'FAILED', completed_at: '2026-07-05T00:00:00Z', commit_ts: null },
          // staging: 1 succeeded.
          { environment: 'staging', execution_id: 's1', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null },
        ],
        [
          // Post-deploy failures, each on (anchored to) an in-window successful deploy.
          { environment: 'production', outcome: 'failed', execution_id: 'e3' },
          { environment: 'staging', outcome: 'failed', execution_id: 's1' },
        ],
        [
          { outcome: 'failed', execution_id: 'e3', restored_at: '2026-07-05T00:00:00Z', deployed_at: '2026-07-04T00:00:00Z' },
          // Measured from e3's failure (07-05 00:00), not its deploy (07-04): 3600s.
          { outcome: 'restored', execution_id: 'e3', restored_at: '2026-07-05T01:00:00Z', failed_at: '2026-07-05T00:00:00Z', deployed_at: '2026-07-04T00:00:00Z' },
        ],
        [{ registered: 5, deploying: 2 }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO);

      expect(mockExecute).toHaveBeenCalledTimes(6); // + the lead-time gap scan
      expect(result.headline).toBe('production');
      expect(result.filters).toEqual({ pipelineId: null, environment: null });
      // Headline (production) is first.
      expect(result.environments.map((e) => e.environment)).toEqual(['production', 'staging']);

      const prod = result.environments[0];
      // Deployment Frequency: 3 successful deploys over 10 days → 0.3/day — but 3
      // deploys are below MIN_DORA_SAMPLE, so the band is `insufficient`, not high.
      expect(prod.deploymentFrequency).toEqual({ deployments: 3, perDay: 0.3, level: 'insufficient', n: 3 });
      // Two-class CFR: (1 deploy-time + 1 post-deploy) / 4 attempts = 50% (n = 4: unbanded).
      expect(prod.changeFailureRate).toEqual({
        rate: 50, deployTimeFailures: 1, postDeployFailures: 1, attempts: 4, level: 'insufficient', n: 4,
      });
      // Measured lead time: median(600s, 3600s) = 2100s (elite). Sample = 2.
      // p90/p95 interpolate the same 2-sample set [600, 3600] the median came from:
      // 600 + (3600-600)*0.90 and *0.95. Reported, never scored — the level is median-only.
      expect(prod.leadTime).toEqual({ deployments: 2, medianSeconds: 2100, p90Seconds: 3300, p95Seconds: 3450, level: 'insufficient', n: 2, unknownReasons: {} });

      const stg = result.environments[1];
      expect(stg.deploymentFrequency).toEqual({ deployments: 1, perDay: 0.1, level: 'insufficient', n: 1 });
      expect(stg.changeFailureRate).toEqual({
        rate: 100, deployTimeFailures: 0, postDeployFailures: 1, attempts: 1, level: 'insufficient', n: 1,
      });
      // No commit timestamps in staging → lead time unknown.
      expect(stg.leadTime).toEqual({ deployments: 0, medianSeconds: null, p90Seconds: null, p95Seconds: null, level: null, n: 0, unknownReasons: {} });

      // MTTR (production-only): 1 incident, 1 restored, median gap 3600s — one
      // measurement, so `insufficient` rather than high.
      expect(result.meanTimeToRestore).toEqual({ incidents: 1, restored: 1, medianSeconds: 3600, p90Seconds: 3600, p95Seconds: 3600, level: 'insufficient', n: 1 });

      // Coverage: 5 registered, 2 deploying → 3 without deploys.
      expect(result.coverage).toEqual({ registered: 5, deploying: 2, withoutDeploys: 3 });
    });

    it('returns an empty panel (no envs, null MTTR, coverage) when nothing deployed', async () => {
      wireScans([], [], [], [{ registered: 2, deploying: 0 }]);

      const result = await service.getDoraMetrics('acme', FROM, TO);

      expect(result.environments).toEqual([]);
      expect(result.meanTimeToRestore).toEqual({ incidents: 0, restored: 0, medianSeconds: null, p90Seconds: null, p95Seconds: null, level: null, n: 0 });
      expect(result.coverage).toEqual({ registered: 2, deploying: 0, withoutDeploys: 2 });
    });

    it('anchors a post-deploy marker to its deploy: one on a deploy outside the window does not count', async () => {
      // A prod deploy from before the window is marked failed now. It used to land
      // in THIS window's numerator with attempts=0; anchored to its deploy, it is
      // the earlier window's failure.
      wireScans([], [{ environment: 'production', outcome: 'failed', execution_id: 'old' }], [], [{ registered: 1, deploying: 0 }]);

      const result = await service.getDoraMetrics('acme', FROM, TO);

      expect(result.environments).toEqual([]);
    });

    it('a failed marker on a deploy that already failed at deploy time is one failure, not two', async () => {
      wireScans(
        [{ environment: 'production', execution_id: 'x', status: 'FAILED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null }],
        [{ environment: 'production', outcome: 'failed', execution_id: 'x' }],
        [], [{ registered: 1, deploying: 1 }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO);

      expect(result.environments[0].changeFailureRate).toMatchObject({ deployTimeFailures: 1, postDeployFailures: 0, attempts: 1, rate: 100 });
    });

    it('clamps a negative MTTR gap to zero (restored before the recorded failure time)', async () => {
      wireScans(
        [{ environment: 'production', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null }],
        [],
        [{ outcome: 'restored', restored_at: '2026-07-06T00:00:00Z', failed_at: '2026-07-06T01:00:00Z', deployed_at: '2026-07-02T00:00:00Z' }], // -3600s
        [{ registered: 1, deploying: 1 }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO);

      expect(result.meanTimeToRestore.medianSeconds).toBe(0);
      expect(result.meanTimeToRestore.restored).toBe(1);
    });

    it('clamps a negative lead-time delta to zero (commit after deploy — clock skew)', async () => {
      wireScans(
        [{ environment: 'production', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: '2026-07-02T01:00:00Z' }],
        [], [], [{ registered: 1, deploying: 1 }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO);

      expect(result.environments[0].leadTime).toEqual({ deployments: 1, medianSeconds: 0, p90Seconds: 0, p95Seconds: 0, level: 'insufficient', n: 1, unknownReasons: {} });
    });

    it('runs a rollup (multi-org) read when given an org subtree', async () => {
      wireScans(
        [{ environment: 'production', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null }],
        [], [], [{ registered: 3, deploying: 1 }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO, ['acme', 'team-child']);

      expect(result.environments[0].deploymentFrequency.deployments).toBe(1);
      expect(result.coverage.deploying).toBe(1);
    });

    it('echoes the environment/pipeline filters', async () => {
      wireScans([], [], [], [{ registered: 0, deploying: 0 }]);

      const result = await service.getDoraMetrics('acme', FROM, TO, undefined, {
        environment: 'production', pipelineId: 'p-1',
      });

      expect(result.filters).toEqual({ pipelineId: 'p-1', environment: 'production' });
    });
  });

  // webhook-ingested incidents correlate to the most recent successful
  // deploy → automated post-deploy CFR + real MTTR. These golden fixtures prove
  // the JS correlation math: window boundary, dedup vs a manual outcome on the
  // same deploy, and the incident-precedence recovery time.
  describe('getDoraMetrics — incident correlation', () => {
    const FROM = '2026-07-01T00:00:00Z';
    const TO = '2026-07-11T00:00:00Z';

    function wireScans(deploy: unknown[], outcomes: unknown[], mttr: unknown[], coverage: unknown[], incidents: unknown[]) {
      mockExecute
        .mockResolvedValueOnce({ rows: deploy })
        .mockResolvedValueOnce({ rows: outcomes })
        .mockResolvedValueOnce({ rows: mttr })
        .mockResolvedValueOnce({ rows: coverage })
        .mockResolvedValueOnce({ rows: incidents })
        .mockResolvedValueOnce({ rows: [] }); // 5=lead-time gap reasons
    }

    // One successful production deploy the incidents can attribute to.
    const prodDeploy = { environment: 'production', execution_id: 'exec-A', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null };

    it('correlates an in-window incident → post-deploy failure (CFR) + real MTTR (resolved−opened)', async () => {
      wireScans(
        [prodDeploy],
        [], [],
        [{ registered: 1, deploying: 1 }],
        // Opened 2h after the deploy completed (well within 24h); resolved 1h later.
        [{ environment: 'production', opened_at: '2026-07-02T02:00:00Z', resolved_at: '2026-07-02T03:00:00Z' }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO);

      const prod = result.environments[0];
      // The successful deploy is now a post-deploy failure via the incident.
      expect(prod.changeFailureRate).toEqual({
        rate: 100, deployTimeFailures: 0, postDeployFailures: 1, attempts: 1, level: 'insufficient', n: 1,
      });
      // Real MTTR = resolved_at − opened_at = 3600s (not a manual restored−deployed).
      expect(result.meanTimeToRestore).toEqual({ incidents: 1, restored: 1, medianSeconds: 3600, p90Seconds: 3600, p95Seconds: 3600, level: 'insufficient', n: 1 });
    });

    it('keeps production incident recovery in MTTR under a NON-production env filter', async () => {
      // MTTR is production-only and documented as independent of the env
      // filter. Incident-sourced MTTR correlates a production incident against a
      // production DEPLOY, so both scans must still return production rows when
      // the caller asks for staging. They used to be filtered strictly, and
      // incident recovery vanished from MTTR the moment anyone looked at a
      // non-production environment.
      const stagingDeploy = { environment: 'staging', execution_id: 'exec-S', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null };
      wireScans(
        [stagingDeploy, prodDeploy],
        [], [],
        [{ registered: 1, deploying: 1 }],
        [{ environment: 'production', opened_at: '2026-07-02T02:00:00Z', resolved_at: '2026-07-02T03:00:00Z' }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO, undefined, { environment: 'staging' });

      expect(result.meanTimeToRestore).toEqual({ incidents: 1, restored: 1, medianSeconds: 3600, p90Seconds: 3600, p95Seconds: 3600, level: 'insufficient', n: 1 });
      // ...while the REPORTED environments are only the one that was asked for.
      // Production was fetched as plumbing for MTTR, not to be shown.
      expect(result.environments.map((e) => e.environment)).toEqual(['staging']);
    });

    it('correlates at the exact window boundary (24h) but NOT one second past it', async () => {
      // Boundary-inclusive: an incident opened exactly 24h after the deploy correlates.
      wireScans(
        [prodDeploy], [], [], [{ registered: 1, deploying: 1 }],
        [{ environment: 'production', opened_at: '2026-07-03T00:00:00Z', resolved_at: null }],
      );
      const atBoundary = await service.getDoraMetrics('acme', FROM, TO);
      expect(atBoundary.environments[0].changeFailureRate.postDeployFailures).toBe(1);

      jest.clearAllMocks();

      // One second past 24h: no eligible deploy → not attributable, no CFR impact.
      wireScans(
        [prodDeploy], [], [], [{ registered: 1, deploying: 1 }],
        [{ environment: 'production', opened_at: '2026-07-03T00:00:01Z', resolved_at: null }],
      );
      const pastBoundary = await service.getDoraMetrics('acme', FROM, TO);
      expect(pastBoundary.environments[0].changeFailureRate.postDeployFailures).toBe(0);
      // Uncorrelated incident contributes nothing to MTTR either.
      expect(pastBoundary.meanTimeToRestore).toEqual({ incidents: 0, restored: 0, medianSeconds: null, p90Seconds: null, p95Seconds: null, level: null, n: 0 });
    });

    it('dedups an incident against a manual failed outcome on the SAME deploy (counts once)', async () => {
      wireScans(
        [prodDeploy],
        // Manual failed outcome on exec-A.
        [{ environment: 'production', outcome: 'failed', execution_id: 'exec-A' }],
        // Manual failed also surfaces in the production MTTR scan for exec-A.
        [{ outcome: 'failed', execution_id: 'exec-A', restored_at: '2026-07-02T05:00:00Z', deployed_at: null }],
        [{ registered: 1, deploying: 1 }],
        // Incident ALSO correlates to exec-A (2h recovery), resolved.
        [{ environment: 'production', opened_at: '2026-07-02T02:00:00Z', resolved_at: '2026-07-02T04:00:00Z' }],
      );

      const result = await service.getDoraMetrics('acme', FROM, TO);

      // exec-A flagged by both a manual failure AND an incident → ONE post-deploy failure.
      expect(result.environments[0].changeFailureRate.postDeployFailures).toBe(1);
      // Incident takes precedence for MTTR: 1 incident, resolved gap = 7200s (not
      // the manual failed marker double-counting it).
      expect(result.meanTimeToRestore).toEqual({ incidents: 1, restored: 1, medianSeconds: 7200, p90Seconds: 7200, p95Seconds: 7200, level: 'insufficient', n: 1 });
    });

    it('adds a 6th (incidents) scan and reads it last', async () => {
      wireScans([], [], [], [{ registered: 0, deploying: 0 }], []);
      await service.getDoraMetrics('acme', FROM, TO);
      // 0=deploy,1=outcomes,2=mttr,3=coverage,4=incidents,5=lead-time gaps
      expect(mockExecute).toHaveBeenCalledTimes(6);
    });

    it('incident scan queries the incidents table over the opened_at window', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);
      const dialect = new PgDialect();
      const arg = mockExecute.mock.calls[4]?.[0] as SQL; // 5th scan = incidents
      const { sql } = dialect.sqlToQuery(arg);
      expect(sql).toContain('incidents');
      expect(sql).toContain('i.opened_at');
    });

    // a per-org correlation-window override (threaded via
    // DoraOptions.incidentWindowHours) changes which deploy an incident attributes
    // to. Same fixture, two windows: default 24h correlates; a 1h override does not.
    it('respects a per-org incident window override in correlation', async () => {
      // Incident opens 2h after the deploy completed.
      const incident = [{ environment: 'production', opened_at: '2026-07-02T02:00:00Z', resolved_at: null }];

      // Default window (24h): the 2h-old deploy correlates → post-deploy failure.
      wireScans([prodDeploy], [], [], [{ registered: 1, deploying: 1 }], incident);
      const wide = await service.getDoraMetrics('acme', FROM, TO);
      expect(wide.environments[0].changeFailureRate.postDeployFailures).toBe(1);

      jest.clearAllMocks();

      // 1h override: 2h is outside the window → NOT attributable, no CFR impact.
      wireScans([prodDeploy], [], [], [{ registered: 1, deploying: 1 }], incident);
      const narrow = await service.getDoraMetrics('acme', FROM, TO, undefined, { incidentWindowHours: 1 });
      expect(narrow.environments[0].changeFailureRate.postDeployFailures).toBe(0);
      expect(narrow.meanTimeToRestore).toEqual({ incidents: 0, restored: 0, medianSeconds: null, p90Seconds: null, p95Seconds: null, level: null, n: 0 });
    });
  });

  // DORA compute survey fixes: per-execution DF, lead-time via the PIPELINE
  // event's commit ts, correlation look-back to `from − windowHours`, MTTR
  // right-censoring at `to`, cache-key window inclusion, and exact band edges.
  describe('getDoraMetrics — compute survey fixes', () => {
    const FROM = '2026-07-01T00:00:00Z';
    const TO = '2026-07-11T00:00:00Z';
    const dialect = new PgDialect();

    function wireScans(deploy: unknown[], outcomes: unknown[], mttr: unknown[], coverage: unknown[], incidents: unknown[] = []) {
      mockExecute
        .mockResolvedValueOnce({ rows: deploy })
        .mockResolvedValueOnce({ rows: outcomes })
        .mockResolvedValueOnce({ rows: mttr })
        .mockResolvedValueOnce({ rows: coverage })
        .mockResolvedValueOnce({ rows: incidents })
        .mockResolvedValueOnce({ rows: [] }); // 5=lead-time gap reasons
    }

    // the deploy scan groups per (environment, execution), so two deploy
    // STAGE rows of ONE execution collapse to a SINGLE deployment row. Proven at
    // the SQL layer (JS receives post-grouping rows); one grouped row → 1 deploy.
    it('deploy scan groups per (env, execution), not per stage', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);
      const { sql } = dialect.sqlToQuery(mockExecute.mock.calls[0]?.[0] as SQL);
      expect(sql).toContain('GROUP BY e.environment, e.execution_id');
      // No grouping by stage. (stage_name does appear: notOvertaken matches a
      // retried stage to its own later outcome — a filter, not a grain.)
      expect(sql).not.toMatch(/GROUP BY[^\n]*stage_name/);
    });

    it('one per-execution deploy row (two stages already rolled up) counts as 1 deployment', async () => {
      wireScans(
        [{ environment: 'production', execution_id: 'exec-1', status: 'SUCCEEDED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null, in_window: true }],
        [], [], [{ registered: 1, deploying: 1 }],
      );
      const result = await service.getDoraMetrics('acme', FROM, TO);
      expect(result.environments[0].deploymentFrequency.deployments).toBe(1);
      expect(result.environments[0].changeFailureRate.attempts).toBe(1);
    });

    // commit time rides the PIPELINE/source event (environment IS NULL), so
    // the deploy scan joins the execution's EARLIEST commit across ALL its events
    // via a dedicated exec_commits CTE (not the STAGE row's own commit column).
    it('commit time joins the execution\'s earliest commit via exec_commits (any event type)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);
      const { sql } = dialect.sqlToQuery(mockExecute.mock.calls[0]?.[0] as SQL);
      expect(sql).toContain('exec_commits');
      expect(sql).toContain('MIN(c.commit_timestamp)');
      expect(sql).toContain('LEFT JOIN exec_commits');
      // The commit CTE is NOT restricted to STAGE rows — it scans any event of the
      // execution (the PIPELINE event carries the commit). Its only event filter
      // is `commit_timestamp IS NOT NULL`.
      expect(sql).toContain('c.commit_timestamp IS NOT NULL');
      expect(sql).not.toContain("c.event_type = 'STAGE'");
    });

    it('counts the stored lead-time gap reasons per environment, folding an unknown reason into no_commit_data', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [{ environment: 'production', execution_id: 'exec-1', status: 'SUCCEEDED', completed_at: '2026-07-02T01:00:00Z', commit_ts: null, in_window: true }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ registered: 1, deploying: 1 }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [
            { environment: 'production', reason: 'no_token', n: '2' },
            { environment: 'production', reason: 'from_the_future', n: 1 },
            { environment: 'production', reason: 'no_commit_data', n: 1 },
            { environment: 'staging', reason: 'rate_limited', n: 4 }, // no staging env row → ignored
          ],
        });
      const result = await service.getDoraMetrics('acme', FROM, TO);
      expect(result.environments).toHaveLength(1);
      expect(result.environments[0].leadTime.unknownReasons).toEqual({ no_token: 2, no_commit_data: 2 });
      const { sql } = dialect.sqlToQuery(mockExecute.mock.calls[5]?.[0] as SQL);
      expect(sql).toMatch(/FROM "dora_deployments" d/);
      expect(sql).toMatch(/d\.succeeded = true AND d\.lead_time_gap IS NOT NULL/);
    });

    it('lead time derives from the joined commit_ts on the per-execution row', async () => {
      wireScans(
        // commit_ts came from the PIPELINE event (joined in SQL); completed 1h later.
        [{ environment: 'production', execution_id: 'exec-1', status: 'SUCCEEDED', completed_at: '2026-07-02T01:00:00Z', commit_ts: '2026-07-02T00:00:00Z', in_window: true }],
        [], [], [{ registered: 1, deploying: 1 }],
      );
      const result = await service.getDoraMetrics('acme', FROM, TO);
      expect(result.environments[0].leadTime).toEqual({ deployments: 1, medianSeconds: 3600, p90Seconds: 3600, p95Seconds: 3600, level: 'insufficient', n: 1, unknownReasons: {} });
    });

    // Correlation look-back — the deploy scan reaches back `from − windowHours`, and
    // a look-back-only row (in_window=false) correlates an incident WITHOUT itself
    // counting toward DF/CFR attempts.
    it('an incident at the window leading edge after a just-prior deploy: MTTR counts it, this window\'s CFR does not', async () => {
      wireScans(
        // Deploy completed 2h BEFORE `from` → in_window=false; kept only for correlation.
        [{ environment: 'production', execution_id: 'exec-LB', status: 'SUCCEEDED', completed_at: '2026-06-30T22:00:00Z', commit_ts: null, in_window: false }],
        [], [], [{ registered: 1, deploying: 1 }],
        // Incident opens 1h into the window — within 24h of the pre-window deploy.
        [{ environment: 'production', opened_at: '2026-07-01T01:00:00Z', resolved_at: '2026-07-01T02:00:00Z' }],
      );
      const result = await service.getDoraMetrics('acme', FROM, TO);
      // The look-back deploy is not an in-window deployment, and a post-deploy
      // failure is anchored to its deploy: the CFR it belongs to is the PREVIOUS
      // window's, so no production CFR row appears here…
      expect(result.environments).toEqual([]);
      // …but it IS the deploy the incident correlates to, and the incident was
      // opened in this window → it counts toward this window's MTTR.
      expect(result.meanTimeToRestore).toEqual({ incidents: 1, restored: 1, medianSeconds: 3600, p90Seconds: 3600, p95Seconds: 3600, level: 'insufficient', n: 1 });
    });

    it('widens the deploy scan lower bound to from − windowHours (look-back), keeping [from,to] in_window', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);
      const { sql, params } = dialect.sqlToQuery(mockExecute.mock.calls[0]?.[0] as SQL);
      expect(sql).toContain('AS in_window');
      // Default window is 24h → lower bound is FROM minus one day.
      expect(params).toContain('2026-06-30T00:00:00.000Z');
      expect(params).toContain(FROM); // the in_window boundary is still `from`
    });

    // MTTR right-censoring — a resolution AFTER `to` is unobserved: the incident
    // counts (unresolved), but contributes no recovery time (no unbounded gap).
    it('right-censors an incident resolved after the window end (counts, no MTTR gap)', async () => {
      wireScans(
        [{ environment: 'production', execution_id: 'exec-1', status: 'SUCCEEDED', completed_at: '2026-07-10T00:00:00Z', commit_ts: null, in_window: true }],
        [], [], [{ registered: 1, deploying: 1 }],
        // Opened just inside the window, resolved 2 days AFTER `to` → censored.
        [{ environment: 'production', opened_at: '2026-07-10T12:00:00Z', resolved_at: '2026-07-13T00:00:00Z' }],
      );
      const result = await service.getDoraMetrics('acme', FROM, TO);
      // Incident is attributed (CFR) but its resolution is not observed in-window.
      expect(result.environments[0].changeFailureRate.postDeployFailures).toBe(1);
      expect(result.meanTimeToRestore).toEqual({ incidents: 1, restored: 0, medianSeconds: null, p90Seconds: null, p95Seconds: null, level: null, n: 0 });
    });

    // Cache key — the effective incident window is part of the key so the scorecard
    // (default window) and an explicit /dora override never collide on stale data.
    it('cache key includes the effective incident window (default vs override differ)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      cacheKeyLog.length = 0;
      await service.getDoraMetrics('acme', FROM, TO); // default 24h
      await service.getDoraMetrics('acme', FROM, TO, undefined, { incidentWindowHours: 1 });
      const doraKeys = cacheKeyLog.filter((k) => k.includes(':dora:'));
      expect(doraKeys).toHaveLength(2);
      expect(doraKeys[0]).not.toBe(doraKeys[1]);
      expect(doraKeys[0].endsWith(':24')).toBe(true);
      expect(doraKeys[1].endsWith(':1')).toBe(true);
    });

    // Band boundaries — DF elite is inclusive at ≥1/day; MTTR elite is EXCLUSIVE
    // below 3600s, so an exactly-3600s recovery lands in 'high'.
    it('classifies exactly 1/day DF as elite and exactly 3600s MTTR as high', async () => {
      // Exactly 10 successful deploys over the 10-day window → 1.0/day (elite).
      const deploys: unknown[] = [];
      for (let i = 0; i < 10; i++) {
        deploys.push({ environment: 'production', execution_id: `ok-${i}`, status: 'SUCCEEDED', completed_at: '2026-07-03T00:00:00Z', commit_ts: null, in_window: true });
      }
      wireScans(
        deploys, [], [], [{ registered: 1, deploying: 1 }],
        // Five incidents (MIN_DORA_SAMPLE recoveries, so MTTR is banded), each
        // opened within 24h of the deploy → correlates; each resolved exactly
        // 3600s after opened.
        [12, 13, 14, 15, 16].map((h) => ({
          environment: 'production',
          opened_at: `2026-07-03T${h}:00:00Z`,
          resolved_at: `2026-07-03T${h + 1}:00:00Z`,
        })),
      );
      const result = await service.getDoraMetrics('acme', FROM, TO);
      const prod = result.environments[0];
      expect(prod.deploymentFrequency.perDay).toBe(1);
      expect(prod.deploymentFrequency.level).toBe('elite'); // ≥1/day inclusive
      // MTTR exactly 3600s → elite is <3600 (exclusive) → 'high'.
      expect(result.meanTimeToRestore.medianSeconds).toBe(3600);
      expect(result.meanTimeToRestore.level).toBe('high');
    });

    it('classifies exactly 5% CFR as elite (inclusive edge) and 1/day DF as elite', async () => {
      // 20 attempts, exactly 1 deploy-time failure, no post-deploy failures → 5.0%.
      const deploys: unknown[] = [
        { environment: 'production', execution_id: 'f', status: 'FAILED', completed_at: '2026-07-02T00:00:00Z', commit_ts: null, in_window: true },
      ];
      for (let i = 0; i < 19; i++) {
        deploys.push({ environment: 'production', execution_id: `s-${i}`, status: 'SUCCEEDED', completed_at: '2026-07-03T00:00:00Z', commit_ts: null, in_window: true });
      }
      wireScans(deploys, [], [], [{ registered: 1, deploying: 1 }]);
      const result = await service.getDoraMetrics('acme', FROM, TO);
      const prod = result.environments[0];
      expect(prod.changeFailureRate.rate).toBe(5);
      expect(prod.changeFailureRate.level).toBe('elite'); // ≤5% is elite
      // 19 deploys / 10 days = 1.9/day ≥1 → elite.
      expect(prod.deploymentFrequency.level).toBe('elite');
    });
  });

  // per-org DORA settings (incident correlation window), the incidents
  // list, and the wiring-test dry-run correlation.
  describe('incident settings + list + test correlation', () => {
    it('getReportingSettings returns the stored override + env default', async () => {
      mockExecute.mockResolvedValueOnce({ rows: [{ incident_window_hours: 6, event_retention_days: null, dora_retention_days: null }] });
      const s = await service.getReportingSettings('acme');
      expect(s).toEqual({
        incidentWindowHours: 6,
        defaultWindowHours: 24,
        eventRetentionDays: null,
        doraRetentionDays: null,
        defaultEventRetentionDays: 30,
        defaultDoraRetentionDays: 180,
      });
    });

    it('getReportingSettings returns null override when no row is stored', async () => {
      mockExecute.mockResolvedValueOnce({ rows: [] });
      const s = await service.getReportingSettings('acme');
      expect(s).toEqual({
        incidentWindowHours: null,
        defaultWindowHours: 24,
        eventRetentionDays: null,
        doraRetentionDays: null,
        defaultEventRetentionDays: 30,
        defaultDoraRetentionDays: 180,
      });
    });

    it('getReportingSettings reads RETENTION from the account root for a team (incident window stays the team\'s)', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [{ incident_window_hours: 6, event_retention_days: null, dora_retention_days: null }] }) // team row
        .mockResolvedValueOnce({ rows: [{ event_retention_days: 120, dora_retention_days: 545 }] }); // root row
      const s = await service.getReportingSettings('team-1', 'root-1');
      expect(s).toMatchObject({ incidentWindowHours: 6, eventRetentionDays: 120, doraRetentionDays: 545 });
      expect(mockExecute).toHaveBeenCalledTimes(2);
      expect(new PgDialect().sqlToQuery(mockExecute.mock.calls[1][0] as SQL).params).toContain('root-1');
    });

    it('getReportingSettings surfaces stored retention overrides', async () => {
      mockExecute.mockResolvedValueOnce({ rows: [{ incident_window_hours: null, event_retention_days: 30, dora_retention_days: 180 }] });
      const s = await service.getReportingSettings('acme');
      expect(s).toMatchObject({ eventRetentionDays: 30, doraRetentionDays: 180 });
    });

    it('setReportingSettings upserts only the provided fields and refreshes updated_at', async () => {
      const values = jest.fn<(...a: unknown[]) => unknown>();
      const onConflictDoUpdate = jest.fn<(...a: unknown[]) => Promise<unknown>>().mockResolvedValue(undefined);
      values.mockReturnValue({ onConflictDoUpdate });
      mockInsert.mockReturnValue({ values });

      await service.setReportingSettings('acme', { incidentWindowHours: 12 });

      const inserted = values.mock.calls[0][0] as Record<string, unknown>;
      expect(inserted.orgId).toBe('acme');
      expect(inserted.incidentWindowHours).toBe(12);
      const conflictArg = onConflictDoUpdate.mock.calls[0][0] as { set: Record<string, unknown> };
      expect(conflictArg.set).toHaveProperty('incidentWindowHours', 12);
      // A partial write for the window must NOT touch retention columns in the update set.
      expect(conflictArg.set).not.toHaveProperty('eventRetentionDays');
      expect(conflictArg.set).not.toHaveProperty('doraRetentionDays');
    });

    it('setReportingSettings updates only retention columns when only retention is provided', async () => {
      const values = jest.fn<(...a: unknown[]) => unknown>();
      const onConflictDoUpdate = jest.fn<(...a: unknown[]) => Promise<unknown>>().mockResolvedValue(undefined);
      values.mockReturnValue({ onConflictDoUpdate });
      mockInsert.mockReturnValue({ values });

      await service.setReportingSettings('acme', { eventRetentionDays: 45, doraRetentionDays: 200 });

      const conflictArg = onConflictDoUpdate.mock.calls[0][0] as { set: Record<string, unknown> };
      expect(conflictArg.set).toHaveProperty('eventRetentionDays', 45);
      expect(conflictArg.set).toHaveProperty('doraRetentionDays', 200);
      expect(conflictArg.set).not.toHaveProperty('incidentWindowHours');
    });

    it('listIncidents resolves the window then LATERAL-correlates each incident', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [] }) // getReportingSettings → default window
        .mockResolvedValueOnce({
          rows: [
            { incidentId: 'i1', environment: 'production', severity: 'critical', openedAt: '2026-07-02T02:00:00Z', resolvedAt: '2026-07-02T03:00:00Z', createdAt: '2026-07-02T02:00:01Z', resolved: true, correlatedExecutionId: 'exec-A', deployCompletedAt: '2026-07-02T00:00:00Z' },
            { incidentId: 'i2', environment: 'staging', severity: 'warning', openedAt: '2026-07-03T00:00:00Z', resolvedAt: null, createdAt: '2026-07-03T00:00:01Z', resolved: false, correlatedExecutionId: null, deployCompletedAt: null },
          ],
        });

      const items = await service.listIncidents('acme', { limit: 25, offset: 0 });

      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({ incidentId: 'i1', resolved: true, correlatedExecutionId: 'exec-A' });
      expect(items[1]).toMatchObject({ incidentId: 'i2', resolved: false, correlatedExecutionId: null });

      const dialect = new PgDialect();
      const { sql } = dialect.sqlToQuery(mockExecute.mock.calls[1]?.[0] as SQL);
      expect(sql).toContain('LATERAL');
      // Seconds as a double, never `hours => …::int`: a legal fractional window
      // (0.5h) made Postgres reject the cast and the endpoint 500.
      expect(sql).toContain('make_interval(secs =>');
      expect(sql).not.toContain('::int)');
      expect(sql).toContain("e.status = 'SUCCEEDED'");
    });

    it('testIncidentCorrelation reports a hit when a recent deploy is in-window', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [] }) // settings → default window
        .mockResolvedValueOnce({ rows: [{ execution_id: 'exec-A', completed_at: '2026-07-02T00:00:00Z' }] });

      const r = await service.testIncidentCorrelation('acme', 'production');
      expect(r.correlated).toBe(true);
      expect(r.executionId).toBe('exec-A');
      expect(r.environment).toBe('production');
      expect(r.windowHours).toBe(24);
    });

    it('testIncidentCorrelation reports no hit when nothing is in-window', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [] }) // settings
        .mockResolvedValueOnce({ rows: [] }); // no correlating deploy
      const r = await service.testIncidentCorrelation('acme', 'production');
      expect(r.correlated).toBe(false);
      expect(r.executionId).toBeNull();
    });
  });

  // per-pipeline build health (standard reporting, every tier).
  describe('getBuildHealth', () => {
    it('shapes per-stage rows and sums totals across stages', async () => {
      mockExecute.mockResolvedValue({
        rows: [
          { stage: 'Build', runs: 10, successes: 8, failures: 2, successRate: 80, p50Ms: 1000, p90Ms: 2000, p99Ms: 3000 },
          { stage: 'Deploy', runs: 5, successes: 5, failures: 0, successRate: 100, p50Ms: 5000, p90Ms: 6000, p99Ms: 7000 },
        ],
      });

      const result = await service.getBuildHealth('acme', 'p1', '2026-07-01', '2026-07-11');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(result.stages).toHaveLength(2);
      // Totals sum across stages: 15 runs, 2 failures → 13.3% failure rate.
      expect(result.totals).toEqual({ runs: 15, failures: 2, failureRate: 13.3 });
    });

    it('returns empty stages + zero totals when the pipeline has no stage activity', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const result = await service.getBuildHealth('acme', 'p1', '2026-07-01', '2026-07-11');
      expect(result).toEqual({ stages: [], totals: { runs: 0, failures: 0, failureRate: 0 } });
    });

    it('rolls stages up per execution and projects duration percentiles', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getBuildHealth('acme', 'p1', '2026-07-01', '2026-07-11');
      const dialect = new PgDialect();
      const { sql, params } = dialect.sqlToQuery(mockExecute.mock.calls[0]?.[0] as SQL);
      expect(sql).toContain("e.event_type = 'STAGE'");
      expect(sql).toContain('e.pipeline_id =');
      expect(sql).toContain('PERCENTILE_CONT(0.5)');
      expect(sql).toContain('PERCENTILE_CONT(0.9)');
      expect(sql).toContain('PERCENTILE_CONT(0.99)');
      expect(params).toContain('p1');
    });
  });

  describe('recordIncident', () => {
    /** Wire the prior-row read (select→from→where→limit) and the upsert's returning. */
    function wireIncident(prior: Record<string, unknown> | undefined, storedResolvedAt: Date | null = null) {
      mockSelect.mockReturnValue({
        from: jest.fn<AnyFn>().mockReturnValue({
          where: jest.fn<AnyFn>().mockReturnValue({
            limit: jest.fn<AnyFn>().mockResolvedValue(prior ? [prior] : []),
          }),
        }),
      });
      const returning = jest.fn<AnyFn>().mockResolvedValue([{ resolvedAt: storedResolvedAt }]);
      const onConflictDoUpdate = jest.fn<AnyFn>().mockReturnValue({ returning });
      const values = jest.fn<AnyFn>().mockReturnValue({ onConflictDoUpdate });
      mockInsert.mockReturnValue({ values });
      return { values, onConflictDoUpdate };
    }

    it('upserts on (org_id, incident_id) and refreshes resolved_at', async () => {
      const { values, onConflictDoUpdate } = wireIncident(undefined, new Date('2026-07-02T03:00:00Z'));

      const result = await service.recordIncident('acme', {
        incidentId: 'pd-123',
        environment: 'production',
        openedAt: '2026-07-02T02:00:00Z',
        resolvedAt: '2026-07-02T03:00:00Z',
        severity: 'critical',
      });

      const inserted = values.mock.calls[0][0] as Record<string, unknown>;
      expect(inserted.incidentId).toBe('pd-123');
      expect(inserted.orgId).toBe('acme');
      expect(inserted.environment).toBe('production');
      expect(inserted.openedAt).toEqual(new Date('2026-07-02T02:00:00Z'));
      expect(inserted.resolvedAt).toEqual(new Date('2026-07-02T03:00:00Z'));
      expect(inserted.severity).toBe('critical');
      // Idempotent upsert keyed on (org_id, incident_id).
      const conflictArg = onConflictDoUpdate.mock.calls[0][0] as { set: Record<string, unknown> };
      expect(conflictArg.set).toHaveProperty('resolvedAt');
      // A first sighting is NEW (and so changed), with no before-state.
      expect(result).toMatchObject({ incidentId: 'pd-123', created: true, changed: true, before: null });
      expect(result.after).toEqual({
        environment: 'production', openedAt: '2026-07-02T02:00:00.000Z', resolvedAt: '2026-07-02T03:00:00.000Z', severity: 'critical',
      });
    });

    it('reports an unchanged repeat-interval re-post as NOT changed, and a resolve as changed with before/after', async () => {
      const prior = {
        environment: 'production', openedAt: new Date('2026-07-02T02:00:00Z'), resolvedAt: null, severity: 'critical',
      };
      wireIncident(prior, null);
      const repost = await service.recordIncident('acme', {
        incidentId: 'fp-1', environment: 'production', openedAt: '2026-07-02T02:00:00Z', severity: 'critical',
      });
      expect(repost).toMatchObject({ created: false, changed: false });

      wireIncident(prior, new Date('2026-07-02T04:00:00Z'));
      const resolved = await service.recordIncident('acme', {
        incidentId: 'fp-1', environment: 'production', openedAt: '2026-07-02T02:00:00Z', resolvedAt: '2026-07-02T04:00:00Z', severity: 'critical',
      });
      expect(resolved).toMatchObject({ created: false, changed: true });
      expect(resolved.before?.resolvedAt).toBeNull();
      expect(resolved.after.resolvedAt).toBe('2026-07-02T04:00:00.000Z');
    });

    it('a redelivered FIRING post never wipes a stored resolve (COALESCE unless re-opened)', async () => {
      const { onConflictDoUpdate } = wireIncident(undefined);

      await service.recordIncident('acme', {
        incidentId: 'fp-1', environment: 'production', openedAt: '2026-07-02T02:00:00Z', severity: 'critical',
      });

      const { set } = onConflictDoUpdate.mock.calls[0][0] as { set: { resolvedAt: SQL } };
      const q = new PgDialect().sqlToQuery(set.resolvedAt);
      expect(q.sql).toContain('COALESCE(excluded.resolved_at');
      expect(q.sql).toContain('= excluded.opened_at');
      expect(q.sql).toContain('ELSE excluded.resolved_at');
    });

    it('leaves resolved_at null for an open incident', async () => {
      const { values } = wireIncident(undefined);

      await service.recordIncident('acme', {
        incidentId: 'pd-open', environment: 'staging', openedAt: '2026-07-02T02:00:00Z', severity: 'warning',
      });

      const inserted = values.mock.calls[0][0] as Record<string, unknown>;
      expect(inserted.resolvedAt).toBeNull();
    });
  });

  describe('recordDeploymentOutcome', () => {
    function wireOutcome(prior: Record<string, unknown> | undefined) {
      const where = jest.fn<AnyFn>().mockReturnValue({
        limit: jest.fn<AnyFn>().mockResolvedValue(prior ? [prior] : []),
      });
      mockSelect.mockReturnValue({ from: jest.fn<AnyFn>().mockReturnValue({ where }) });
      const onConflictDoUpdate = jest.fn<AnyFn>().mockResolvedValue(undefined);
      const values = jest.fn<AnyFn>().mockReturnValue({ onConflictDoUpdate });
      mockInsert.mockReturnValue({ values });
      return { where, values, onConflictDoUpdate };
    }

    it('upserts on (org_id, execution_id, outcome) so another org\'s row never collides', async () => {
      const { values, onConflictDoUpdate } = wireOutcome(undefined);
      const result = await service.recordDeploymentOutcome('acme', 'exec-1', { outcome: 'failed', at: '2026-07-02T02:00:00Z' });

      expect((values.mock.calls[0][0] as Record<string, unknown>).orgId).toBe('acme');
      const { target } = onConflictDoUpdate.mock.calls[0][0] as { target: Array<{ name: string }> };
      expect(target.map((c) => c.name)).toEqual(['org_id', 'execution_id', 'outcome']);
      expect(result).toEqual({ previous: null });
    });

    it('reads the prior marker org-filtered', async () => {
      const { where } = wireOutcome({ at: new Date('2026-07-01T00:00:00Z'), environment: 'production' });
      const result = await service.recordDeploymentOutcome('acme', 'exec-1', { outcome: 'failed', at: '2026-07-02T02:00:00Z' });

      const q = new PgDialect().sqlToQuery(where.mock.calls[0][0] as SQL);
      expect(q.sql).toContain('"org_id" = $1');
      expect(q.params).toEqual(['acme', 'exec-1', 'failed']);
      expect(result.previous).toEqual({ at: '2026-07-01T00:00:00.000Z', environment: 'production' });
    });

    it('the unique index the conflict target names leads with org_id', async () => {
      const { getTableConfig } = await import('drizzle-orm/pg-core');
      const { deploymentOutcome } = await import('../src/database/schema/pipeline.js');
      const unique = getTableConfig(deploymentOutcome).indexes.filter((i) => i.config.unique);
      expect(unique.map((i) => i.config.columns.map((c) => (c as { name: string }).name)))
        .toEqual([['org_id', 'execution_id', 'outcome']]);
    });
  });

  describe('hasExecution', () => {
    it('checks events and DORA deploys, both org-filtered, under the caller\'s tenant context', async () => {
      tenantContexts.length = 0;
      mockExecute.mockResolvedValueOnce({ rows: [{ found: true }] });
      await expect(service.hasExecution('acme', 'exec-1')).resolves.toBe(true);

      const q = new PgDialect().sqlToQuery(mockExecute.mock.calls[0][0] as SQL);
      expect(q.sql).toContain('FROM pipeline_events WHERE org_id = $1 AND execution_id = $2');
      expect(q.sql).toContain('FROM dora_deployments WHERE org_id = $3 AND execution_id = $4');
      expect(q.params).toEqual(['acme', 'exec-1', 'acme', 'exec-1']);
      expect(tenantContexts).toEqual([{ orgId: 'acme', isSuperAdmin: false }]);
    });

    it('is false for an execution the org never ran', async () => {
      mockExecute.mockResolvedValueOnce({ rows: [{ found: false }] });
      await expect(service.hasExecution('acme', 'nope')).resolves.toBe(false);
      mockExecute.mockResolvedValueOnce({ rows: [] });
      await expect(service.hasExecution('acme', 'nope')).resolves.toBe(false);
    });
  });

  describe('getDoraTrend (deploy-basis)', () => {
    it('returns per-bucket deploy frequency + two-class change-failure points', async () => {
      const d = (exec: string, status: string, period: string) => ({
        environment: 'production', execution_id: exec, status, completed_at: `${period}T10:00:00Z`, commit_ts: null, in_window: true, period,
      });
      mockExecute
        // 0 = deploys (with their bucket), 1 = failed outcomes, 2 = incidents
        .mockResolvedValueOnce({ rows: [d('a', 'SUCCEEDED', '2026-07-01'), d('b', 'FAILED', '2026-07-01'), d('c', 'SUCCEEDED', '2026-07-02')] })
        .mockResolvedValueOnce({ rows: [{ environment: 'production', outcome: 'failed', execution_id: 'a' }] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await service.getDoraTrend('acme', 'day', '2026-07-01', '2026-07-03');

      expect(mockExecute).toHaveBeenCalledTimes(3);
      expect(result).toEqual([
        { period: '2026-07-01', deployments: 1, failed: 1, postDeployFailures: 1, total: 2, changeFailurePct: 100 },
        { period: '2026-07-02', deployments: 1, failed: 0, postDeployFailures: 0, total: 1, changeFailurePct: 0 },
      ]);
    });
  });

  // DORA generated-SQL coverage — pins the deploy-basis QUERY CONSTRUCTION
  // (rendered via drizzle's PgDialect; a live Postgres is not feasible in this
  // jest-ESM setup — see the note that used to live here). Locks the deploy-stage
  // predicate, the commit-time projection, MTTR's production-only join, and the
  // env/pipeline scope clauses.
  describe('DORA generated SQL (deploy-basis)', () => {
    const dialect = new PgDialect();
    function rendered(callIndex = 0): { sql: string; params: unknown[] } {
      const arg = mockExecute.mock.calls[callIndex]?.[0] as SQL | undefined;
      if (!arg) throw new Error(`tx.execute was not called (index ${callIndex})`);
      return dialect.sqlToQuery(arg);
    }

    const FROM = '2026-07-01T00:00:00Z';
    const TO = '2026-07-11T00:00:00Z';

    it('getDoraMetrics: deploy scan is STAGE + environment-tagged, projects commit_timestamp', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);

      // Call 0 = the terminal deploy-stage scan.
      const { sql } = rendered(0);
      expect(sql).toContain("e.event_type = 'STAGE'");
      expect(sql).toContain('e.environment IS NOT NULL');
      // commit time joins the execution's earliest commit (any event), not
      // the deploy STAGE row — projected from the exec_commits CTE (alias `c`).
      expect(sql).toContain('commit_timestamp');
      expect(sql).toContain('exec_commits');
      // per-execution grouping — one deployment per (env, execution), NOT per stage.
      expect(sql).toContain('GROUP BY e.environment, e.execution_id');
      expect(sql).not.toMatch(/GROUP BY[^\n]*stage_name/);
      // No run-basis PIPELINE roll-up any more.
      expect(sql).not.toContain("e.event_type = 'PIPELINE'");
      // Unscoped ⇒ no per-pipeline / single-environment predicate.
      expect(sql).not.toContain('e.pipeline_id =');
      expect(sql).not.toContain('e.environment =');
    });

    it('getDoraMetrics: MTTR scan (call 2) is production-only and joins the deploy completion', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);

      const { sql, params } = rendered(2);
      expect(sql).toContain('deployment_outcomes');
      expect(sql).toContain('d.environment =');
      expect(params).toContain('production');
    });

    it('getDoraMetrics: env + pipeline scoping filters the deploy scan', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO, undefined, { environment: 'staging', pipelineId: 'p-1' });

      const { sql, params } = rendered(0);
      expect(sql).toContain('e.pipeline_id =');
      // The deploy SCAN admits production alongside the requested env, because
      // incident-sourced MTTR (production-only, independent of the env filter)
      // correlates production incidents against production deploys. Filtering
      // the scan strictly dropped them all under `?environment=staging`.
      expect(sql).toContain('e.environment IN (');
      expect(params).toContain('p-1');
      expect(params).toContain('staging');
      expect(params).toContain('production');
    });

    it('getDoraMetrics: coverage stays STRICT to the requested env', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO, undefined, { environment: 'staging' });

      // Scan order: 0=deploy, 1=outcomes, 2=mttr, 3=coverage, 4=incidents.
      expect(rendered(3).sql).toContain('e.environment =');
      expect(rendered(3).sql).not.toContain('e.environment IN (');
    });

    it('getDoraMetrics: per-pipeline scopes post-deploy outcomes and MTTR through the execution', async () => {
      // Outcomes carry no pipeline id. Unscoped, another pipeline's `failed`
      // marker counted against this one's change-failure rate and its
      // recoveries fed this one's MTTR.
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO, undefined, { pipelineId: 'p-1' });

      for (const scan of [1, 2]) {
        const { sql, params } = rendered(scan);
        expect(sql).toContain('o.execution_id IN (SELECT pe.execution_id');
        expect(params).toContain('p-1');
      }
    });

    it('getDoraMetrics: org-wide leaves the outcome scans unscoped', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraMetrics('acme', FROM, TO);
      expect(rendered(1).sql).not.toContain('pe.execution_id');
    });

    it('getDoraTrend: buckets deploy-stage terminal executions (no PIPELINE roll-up)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getDoraTrend('acme', 'day', FROM, TO);

      const { sql } = rendered(0);
      expect(sql).toContain("e.event_type = 'STAGE'");
      expect(sql).toContain('e.environment IS NOT NULL');
      expect(sql).toContain('DATE_TRUNC');
      // per-execution grouping in the trend CTE, not per stage.
      expect(sql).toContain('GROUP BY e.environment, e.execution_id');
      expect(sql).not.toMatch(/GROUP BY[^\n]*stage_name/);
      expect(sql).not.toContain("e.event_type = 'PIPELINE'");
    });
  });

  // Report-rollup parity: getErrors + the build reports are execution/build
  // reports, so they thread `orgIds` the same way the sibling execution reports
  // do — a multi-org rollup renders an `IN (...)` org predicate binding the
  // subtree ids (single-org stays `= $org`). Rendered via PgDialect to assert
  // the generated predicate rather than executing against a real Postgres.
  describe('report-rollup parity', () => {
    const dialect = new PgDialect();
    function rendered(callIndex = 0): { sql: string; params: unknown[] } {
      const arg = mockExecute.mock.calls[callIndex]?.[0] as SQL | undefined;
      if (!arg) throw new Error('tx.execute was not called');
      return dialect.sqlToQuery(arg);
    }

    it('getErrors: single-org uses `= $org` (no rollup)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getErrors('acme', '2026-01-01', '2026-03-15', 10);
      const { sql, params } = rendered();
      expect(sql).toContain('p.org_id = ');
      expect(sql).not.toMatch(/p\.org_id in \(/i);
      expect(params).toContain('acme');
    });

    it('getErrors: rollup renders an IN predicate binding the subtree ids', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getErrors('acme', '2026-01-01', '2026-03-15', 10, ['acme', 'team-child']);
      const { sql, params } = rendered();
      expect(sql).toMatch(/p\.org_id in \(/i);
      expect(params).toContain('acme');
      expect(params).toContain('team-child');
    });

    it('getBuildSuccessRate: rollup renders an IN predicate on e.org_id', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getBuildSuccessRate('acme', 'week', '2026-01-01', '2026-03-15', ['acme', 'team-child']);
      const { sql, params } = rendered();
      expect(sql).toMatch(/e\.org_id in \(/i);
      expect(params).toContain('acme');
      expect(params).toContain('team-child');
    });

    it('getBuildDuration: rollup renders an IN predicate on e.org_id', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getBuildDuration('acme', '2026-01-01', '2026-03-15', ['acme', 'team-child']);
      const { sql, params } = rendered();
      expect(sql).toMatch(/e\.org_id in \(/i);
      expect(params).toContain('team-child');
    });

    it('getBuildFailures: rollup renders an IN predicate on e.org_id', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getBuildFailures('acme', '2026-01-01', '2026-03-15', 20, ['acme', 'team-child']);
      const { sql, params } = rendered();
      expect(sql).toMatch(/e\.org_id in \(/i);
      expect(params).toContain('team-child');
    });

    // The operator reads: cross-org by construction, so NO org predicate is
    // rendered and the read runs under the sysadmin scope (RLS off) — without
    // it a system-org caller would see only the system org's own pipelines.
    it('getPlatformErrors: no org predicate, sysadmin scope, shared SQL', async () => {
      mockExecute.mockResolvedValue({ rows: [{ error_pattern: 'boom', occurrences: 2 }] });
      tenantContexts.length = 0;
      const rows = await service.getPlatformErrors('2026-01-01', '2026-03-15', 7);
      const { sql, params } = rendered();
      expect(sql).not.toMatch(/org_id/i);
      expect(sql).toContain("e.status = 'FAILED'");
      expect(params).toContain(7);
      expect(tenantContexts).toEqual([{ isSuperAdmin: true }]);
      expect(rows).toEqual([{ error_pattern: 'boom', occurrences: 2 }]);
    });

    it('getPlatformBuildFailures: no org predicate, sysadmin scope, shared SQL', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      tenantContexts.length = 0;
      await service.getPlatformBuildFailures('2026-01-01', '2026-03-15', 5);
      const { sql, params } = rendered();
      expect(sql).not.toMatch(/org_id/i);
      expect(sql).toContain("e.event_source = 'plugin-build'");
      expect(params).toContain(5);
      expect(tenantContexts).toEqual([{ isSuperAdmin: true }]);
    });

    it('build reports default to single-org `= $org` when no rollup ids are passed', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getBuildDuration('acme', '2026-01-01', '2026-03-15');
      const { sql, params } = rendered();
      expect(sql).toContain('e.org_id = ');
      expect(sql).not.toMatch(/e\.org_id in \(/i);
      expect(params).toContain('acme');
    });
  });

  // Subtree validation for the multi-org rollup. The rollup read runs under
  // sysadmin context (RLS OFF), so `orgIds` is the ONLY tenancy gate. orgScope
  // validates defensively that the requesting (anchor) org is present in the
  // resolved set before honoring the bypass — a set that omits the caller's own
  // org is a malformed/spoofed rollup and collapses to the safe single-org scope
  // rather than reading arbitrary orgs under sysadmin.
  describe('report-rollup subtree validation', () => {
    const dialect = new PgDialect();
    function rendered(callIndex = 0): { sql: string; params: unknown[] } {
      const arg = mockExecute.mock.calls[callIndex]?.[0] as SQL | undefined;
      if (!arg) throw new Error('tx.execute was not called');
      return dialect.sqlToQuery(arg);
    }

    it('honors the rollup when the anchor org IS present in the subtree', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getErrors('acme', '2026-01-01', '2026-03-15', 10, ['acme', 'team-child']);
      const { sql, params } = rendered();
      expect(sql).toMatch(/p\.org_id in \(/i);
      expect(params).toContain('acme');
      expect(params).toContain('team-child');
    });

    it('drops a subtree that OMITS the anchor org and falls back to single-org `= $anchor`', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      // A subtree that does not include the requesting org ('acme') — e.g. a
      // spoofed/miscomputed set naming only foreign orgs — must NOT be trusted
      // under the sysadmin bypass.
      await service.getErrors('acme', '2026-01-01', '2026-03-15', 10, ['victim-org', 'other-org']);
      const { sql, params } = rendered();
      expect(sql).toContain('p.org_id = ');
      expect(sql).not.toMatch(/p\.org_id in \(/i);
      expect(params).toContain('acme');
      // The foreign ids never reach the query.
      expect(params).not.toContain('victim-org');
      expect(params).not.toContain('other-org');
    });

    it('matches the anchor case-insensitively (org id casing does not break the guard)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getErrors('ACME', '2026-01-01', '2026-03-15', 10, ['acme', 'team-child']);
      const { sql, params } = rendered();
      // Anchor present (case-insensitively) ⇒ rollup honored.
      expect(sql).toMatch(/p\.org_id in \(/i);
      expect(params).toContain('team-child');
    });
  });

  // Category 2: Plugin Inventory & Builds

  describe('getPluginSummary', () => {
    it('should return plugin counts', async () => {
      const mockRow = { total: 10, active: 8, inactive: 2, public: 3, private: 7, unique_names: 5 };
      mockExecute.mockResolvedValue({ rows: [mockRow] });

      const result = await service.getPluginSummary('acme');

      expect(result).toEqual(mockRow);
    });

    it('should return zeros when no plugins', async () => {
      mockExecute.mockResolvedValue({ rows: [] });

      const result = await service.getPluginSummary('empty-org');

      expect(result.total).toBe(0);
    });
  });

  describe('getPluginDistribution', () => {
    it('should return type/compute distribution', async () => {
      const mockRows = [
        { plugin_type: 'CodeBuildStep', compute_type: 'SMALL', count: 5 },
        { plugin_type: 'ShellStep', compute_type: 'MEDIUM', count: 2 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getPluginDistribution('acme');

      expect(result).toHaveLength(2);
    });
  });

  describe('getPluginVersions', () => {
    it('should return version counts per plugin', async () => {
      const mockRows = [
        { name: 'nodejs-build', version_count: 3, latest_version: '1.2.0', has_default: true },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getPluginVersions('acme');

      expect(result).toEqual([{ ...mockRows[0], managed: false }]);
    });

    it('marks the managed toolchain plugins, which never carry a default by design', async () => {
      mockExecute.mockResolvedValue({
        rows: [
          { name: 'cdk-synth', version_count: 1, latest_version: '1.1.16', has_default: false },
          { name: 'pipeline-bootstrap', version_count: 1, latest_version: '1.0.0', has_default: false },
          { name: 'trivy', version_count: 2, latest_version: '2.0.0', has_default: false },
        ],
      });
      const result = await service.getPluginVersions('managed-org');
      expect(result.map((r) => [r.name, r.managed])).toEqual([['cdk-synth', true], ['pipeline-bootstrap', true], ['trivy', false]]);
    });

    it('guards the ::int[] version sort against non-numeric versions (no whole-summary throw)', async () => {
      // A non-numeric-dotted version ('latest', '') must not blow up the org
      // summary: the ORDER BY only casts numeric-dotted cores and sorts the rest
      // to the bottom via a sentinel, so the query never throws on bad data.
      mockExecute.mockResolvedValue({ rows: [] });
      await service.getPluginVersions('acme');

      const dialect = new PgDialect();
      const arg = mockExecute.mock.calls[0]?.[0] as SQL;
      const { sql } = dialect.sqlToQuery(arg);
      // The cast is gated behind a numeric-dotted regex CASE (not applied to raw).
      expect(sql).toContain("~ '^[0-9]+([.][0-9]+)*$'");
      expect(sql).toContain('ELSE ARRAY[-1]');
      expect(sql).toContain('::int[]');
    });
  });

  describe('getBuildSuccessRate', () => {
    it('should return build success rate over time', async () => {
      const mockRows = [
        { period: '2026-03-01', succeeded: 8, failed: 2, success_pct: 80.0 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getBuildSuccessRate('acme', 'week', '2026-01-01', '2026-03-15');

      expect(result).toEqual(mockRows);
    });
  });

  describe('getBuildDuration', () => {
    it('should return build duration per plugin', async () => {
      const mockRows = [
        { plugin_name: 'nodejs-build', avg_ms: 45000, max_ms: 120000, builds: 10 },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getBuildDuration('acme', '2026-01-01', '2026-03-15');

      expect(result).toEqual(mockRows);
    });
  });

  describe('getBuildFailures', () => {
    it('should return build failure details', async () => {
      const mockRows = [
        { plugin_name: 'python-test', error_message: 'Docker build failed', occurrences: 3, last_seen: '2026-03-12' },
      ];
      mockExecute.mockResolvedValue({ rows: mockRows });

      const result = await service.getBuildFailures('acme', '2026-01-01', '2026-03-15');

      expect(result).toEqual(mockRows);
    });
  });
});

// reporting retention: the resolve/cutoff age logic (standard vs DORA
// split, per-org override vs env default, boundary) + the batched per-org sweep.
describe('reporting retention', () => {
  let service: ReportingService;
  beforeEach(() => { jest.clearAllMocks(); service = new ReportingService(); });

  const rows = (n: number) => Array.from({ length: n }, () => ({}));
  const render = (call: number) => new PgDialect().sqlToQuery(mockExecute.mock.calls[call]?.[0] as SQL);

  describe('resolveEventRetentionDays / resolveDoraRetentionDays', () => {
    it('falls back to the env default (30 / 180) when no override is set', () => {
      expect(resolveEventRetentionDays(null)).toBe(30);
      expect(resolveEventRetentionDays(undefined)).toBe(30);
      expect(resolveDoraRetentionDays(null)).toBe(180);
      expect(resolveDoraRetentionDays(undefined)).toBe(180);
    });

    it('a valid per-org override wins over the default', () => {
      expect(resolveEventRetentionDays(45)).toBe(45);
      expect(resolveDoraRetentionDays(400)).toBe(400);
    });

    it('rejects out-of-range/invalid overrides (clamps max, ignores < 1 and non-integers)', () => {
      expect(resolveEventRetentionDays(0)).toBe(30); // below min → default
      expect(resolveEventRetentionDays(-5)).toBe(30); // negative → default
      expect(resolveEventRetentionDays(1.5)).toBe(30); // non-integer → default
      expect(resolveDoraRetentionDays(9999)).toBe(730); // above max → clamped
    });

    it('passes the -1 unlimited sentinel through instead of falling back to the default', () => {
      expect(resolveEventRetentionDays(-1)).toBe(-1);
      expect(resolveDoraRetentionDays(-1)).toBe(-1);
      // -1 is the ONLY negative that survives; -2 is still out-of-range → default.
      expect(resolveEventRetentionDays(-2)).toBe(30);
      expect(resolveDoraRetentionDays(-2)).toBe(180);
    });
  });

  describe('retentionCutoff (boundary)', () => {
    it('subtracts exactly N days from now, so rows with created_at < cutoff are expired', () => {
      const now = new Date('2026-08-20T00:00:00Z');
      expect(retentionCutoff(now, 30).toISOString()).toBe('2026-07-21T00:00:00.000Z');
      expect(retentionCutoff(now, 180).toISOString()).toBe('2026-02-21T00:00:00.000Z');
      // A row created exactly at the cutoff is NOT expired (strict <).
      expect(retentionCutoff(now, 1).getTime()).toBe(now.getTime() - 86_400_000);
    });
  });

  describe('purgeExpiredReportingData', () => {
    it('short-circuits (single query, all-zero counts) when no org has reporting data', async () => {
      mockExecute.mockResolvedValueOnce({ rows: [] }); // org enumeration → none
      const res = await service.purgeExpiredReportingData({ now: new Date('2026-08-20T00:00:00Z') });
      expect(res).toEqual({ orgs: 0, standardEvents: 0, doraEvents: 0, deploymentOutcomes: 0, incidents: 0 });
      expect(mockExecute).toHaveBeenCalledTimes(1);
    });

    it('sweeps each org with the split windows and default retention, summing per-table counts', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme' }] }) // enumerate orgs
        .mockResolvedValueOnce({ rows: [] }) // overrides (none → defaults)
        .mockResolvedValueOnce({ rows: rows(5) }) // standard events
        .mockResolvedValueOnce({ rows: rows(3) }) // dora events
        .mockResolvedValueOnce({ rows: rows(2) }) // deployment_outcomes
        .mockResolvedValueOnce({ rows: rows(1) }); // incidents

      const res = await service.purgeExpiredReportingData({ now });
      expect(res).toEqual({ orgs: 1, standardEvents: 5, doraEvents: 3, deploymentOutcomes: 2, incidents: 1 });

      // Standard-event delete: environment IS NULL, cut at the 30-day window.
      const std = render(2);
      expect(std.sql).toContain('DELETE FROM');
      expect(std.sql).toContain('ctid');
      expect(std.sql).toContain('environment IS NULL');
      expect(std.params).toContain('acme');
      expect(std.params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 30).getTime())).toBe(true);

      // A row carrying a COMMIT timestamp is DORA source data even with no
      // environment: lead time joins deploys to it. It used to be purged on the
      // 30-day standard window while the deploys it explains lived 180 days, so
      // lead time read "unknown" for every older range.
      expect(std.sql).toContain('commit_timestamp IS NULL');

      // DORA-event delete: deploy rows AND commit-bearing source rows, cut at
      // the 180-day window.
      const dora = render(3);
      expect(dora.sql).toContain('environment IS NOT NULL OR commit_timestamp IS NOT NULL');
      expect(dora.params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 180).getTime())).toBe(true);

      // deployment_outcomes + incidents both use the DORA (180-day) window.
      expect(render(4).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 180).getTime())).toBe(true);
      expect(render(5).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 180).getTime())).toBe(true);
    });

    it('honors a per-org override for both windows', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme' }] })
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme', event_retention_days: 10, dora_retention_days: 20 }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await service.purgeExpiredReportingData({ now });
      expect(render(2).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 10).getTime())).toBe(true);
      expect(render(3).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 20).getTime())).toBe(true);
    });

    it('a TEAM follows its ROOT\'s retention override (retention is synced onto the root only)', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'team-1' }] })
        .mockResolvedValueOnce({ rows: [{ org_id: 'root-1', event_retention_days: 10, dora_retention_days: 20 }] })
        .mockResolvedValue({ rows: [] });

      await service.purgeExpiredReportingData({ now, resolveRetentionOrgId: async (id) => (id === 'team-1' ? 'root-1' : id) });
      expect(render(2).params).toContain('team-1');
      expect(render(2).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 10).getTime())).toBe(true);
      expect(render(3).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 20).getTime())).toBe(true);
    });

    it('SKIPS an org whose root cannot be resolved (never purges on a possibly-shorter default)', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'team-1' }] })
        .mockResolvedValueOnce({ rows: [] });

      const res = await service.purgeExpiredReportingData({ now, resolveRetentionOrgId: async () => null });
      expect(res.orgs).toBe(0);
      expect(mockExecute).toHaveBeenCalledTimes(2); // enumerate + overrides, no deletes
    });

    it('batches with ctid LIMIT and loops until a short batch drains the table', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme' }] }) // enumerate
        .mockResolvedValueOnce({ rows: [] }) // overrides
        .mockResolvedValueOnce({ rows: rows(2) }) // std batch 1 (== batchSize → loop)
        .mockResolvedValueOnce({ rows: rows(1) }) // std batch 2 (< batchSize → drained)
        .mockResolvedValueOnce({ rows: [] }) // dora
        .mockResolvedValueOnce({ rows: [] }) // outcomes
        .mockResolvedValueOnce({ rows: [] }); // incidents

      const res = await service.purgeExpiredReportingData({ now, batchSize: 2 });
      expect(res.standardEvents).toBe(3); // 2 + 1 across two batches
      expect(render(2).sql).toContain('LIMIT');
    });

    it('skips the standard-event window for an org whose event retention is -1 (still purges DORA source)', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme' }] }) // enumerate
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme', event_retention_days: -1, dora_retention_days: 180 }] })
        .mockResolvedValueOnce({ rows: rows(3) }) // dora events (standard skipped → this is first delete)
        .mockResolvedValueOnce({ rows: rows(2) }) // deployment_outcomes
        .mockResolvedValueOnce({ rows: rows(1) }); // incidents

      const res = await service.purgeExpiredReportingData({ now });
      expect(res).toEqual({ orgs: 1, standardEvents: 0, doraEvents: 3, deploymentOutcomes: 2, incidents: 1 });
      // No standard-event (environment IS NULL) delete was issued for this org.
      const deletes = mockExecute.mock.calls.slice(2).map((_, i) => render(i + 2));
      expect(deletes.some((q) => q.sql.includes('environment IS NULL'))).toBe(false);
      // The first delete IS the DORA-source (environment IS NOT NULL) window.
      expect(render(2).sql).toContain('environment IS NOT NULL');
      expect(render(2).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 180).getTime())).toBe(true);
    });

    it('skips the DORA-source windows for an org whose dora retention is -1 (still purges standard events)', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme' }] }) // enumerate
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme', event_retention_days: 30, dora_retention_days: -1 }] })
        .mockResolvedValueOnce({ rows: rows(4) }); // standard events (only delete issued)

      const res = await service.purgeExpiredReportingData({ now });
      expect(res).toEqual({ orgs: 1, standardEvents: 4, doraEvents: 0, deploymentOutcomes: 0, incidents: 0 });
      // Only ONE delete ran (standard); no DORA-source deletes were issued.
      expect(mockExecute).toHaveBeenCalledTimes(3); // enumerate + overrides + 1 delete
      expect(render(2).sql).toContain('environment IS NULL');
      expect(render(2).params.some((p) => p instanceof Date && (p as Date).getTime() === retentionCutoff(now, 30).getTime())).toBe(true);
    });

    it('fully skips an org whose event AND dora retention are both -1 (no deletes issued)', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme' }] }) // enumerate
        .mockResolvedValueOnce({ rows: [{ org_id: 'acme', event_retention_days: -1, dora_retention_days: -1 }] });

      const res = await service.purgeExpiredReportingData({ now });
      expect(res).toEqual({ orgs: 1, standardEvents: 0, doraEvents: 0, deploymentOutcomes: 0, incidents: 0 });
      // Only the enumeration + overrides reads ran; no DELETE statements at all.
      expect(mockExecute).toHaveBeenCalledTimes(2);
    });

    it('still purges a normal org in the same run while fully skipping an unlimited org', async () => {
      const now = new Date('2026-08-20T00:00:00Z');
      mockExecute
        .mockResolvedValueOnce({ rows: [{ org_id: 'unlimited' }, { org_id: 'acme' }] }) // enumerate (unlimited first)
        .mockResolvedValueOnce({ rows: [{ org_id: 'unlimited', event_retention_days: -1, dora_retention_days: -1 }] }) // acme has no override row → defaults
        .mockResolvedValueOnce({ rows: rows(5) }) // acme standard events
        .mockResolvedValueOnce({ rows: rows(3) }) // acme dora events
        .mockResolvedValueOnce({ rows: rows(2) }) // acme deployment_outcomes
        .mockResolvedValueOnce({ rows: rows(1) }); // acme incidents

      const res = await service.purgeExpiredReportingData({ now });
      expect(res).toEqual({ orgs: 2, standardEvents: 5, doraEvents: 3, deploymentOutcomes: 2, incidents: 1 });
      // The 'unlimited' org issued no deletes; the four deletes all target 'acme'.
      expect(mockExecute).toHaveBeenCalledTimes(6); // enumerate + overrides + 4 acme deletes
      for (let i = 2; i <= 5; i++) {
        expect(render(i).params).toContain('acme');
        expect(render(i).params).not.toContain('unlimited');
      }
      expect(render(2).sql).toContain('environment IS NULL');
      expect(render(3).sql).toContain('environment IS NOT NULL');
    });
  });
});
