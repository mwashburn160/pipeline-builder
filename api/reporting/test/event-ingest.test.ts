// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for POST /reports/events ingest endpoint.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';
import { routeChain } from './helpers/route-chain.js';

const mockSelect = jest.fn<(...args: unknown[]) => unknown>();
const mockInsert = jest.fn<(...args: unknown[]) => unknown>();
const mockSendError = jest.fn((_res: any, code: number, msg: string, ..._rest: unknown[]) => ({ error: msg, code }));
const mockSendBadRequest = jest.fn((_res: any, msg: string, _code?: string) => msg);
const mockSendSuccess = jest.fn((_res: any, _code: number, data: any) => data);

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: any, opts?: any) => async (req: any, res: any) => {
    const ctx = { log: jest.fn<AnyFn>(), identity: { orgId: 'test-org', userId: 'user-1' }, requestId: 'req-1' };
    await handler({ req, res, ctx, orgId: opts?.requireOrgId === false ? '' : 'test-org', userId: 'user-1' });
  },
  createAuthenticatedWithOrgRoute: () => [jest.fn((_req: any, _res: any, next: any) => next())],
  createApp: () => ({ app: { use: jest.fn<AnyFn>(), get: jest.fn<AnyFn>() }, sseManager: {} }),
  runServer: jest.fn<AnyFn>(),
  attachRequestContext: () => jest.fn<AnyFn>(),
  incCounter: (...a: unknown[]) => mockIncCounter(...a),
  setGauge: (...a: unknown[]) => mockSetGauge(...a),
  resetGauge: (...a: unknown[]) => mockResetGauge(...a),
}));

const mockIncCounter = jest.fn<(...a: unknown[]) => void>();
const mockSetGauge = jest.fn<(...a: unknown[]) => void>();
const mockResetGauge = jest.fn<(...a: unknown[]) => void>();
const mockRecordAudit = jest.fn<(e: unknown) => void>();

// WHO the caller is, for the ingest tenancy check. The real events Lambda holds a
// signed service key, so the default fixture is a verified service principal —
// which is also what keeps these metric/SSE tests about the route's own behaviour
// rather than about org resolution (that has its own tests below).
const mockVerifyServicePrincipal = jest.fn<(req: unknown) => boolean>().mockReturnValue(true);
const mockResolveOrgRollup = jest.fn<(orgId: string) => Promise<string[] | undefined>>();

// First-event self-registration: the internal call to the pipeline service.
const mockRegisterFirstEvent = jest.fn<(pipelines: unknown, allowedOrgIds: unknown) => Promise<string[]>>().mockResolvedValue([]);
jest.unstable_mockModule('../src/services/first-event-registration.js', () => ({
  registerFirstEventPipelines: (pipelines: unknown, allowedOrgIds: unknown) => mockRegisterFirstEvent(pipelines, allowedOrgIds),
}));

jest.unstable_mockModule('../src/helpers/report-helpers.js', () => ({
  resolveOrgRollup: (orgId: string) => mockResolveOrgRollup(orgId),
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendSuccess: mockSendSuccess,
  sendBadRequest: mockSendBadRequest,
  sendError: mockSendError,
  requireAuth: jest.fn((_req: any, _res: any, next: any) => next()),
  hasScope: (req: any, scope: string) => req?.user?.scope === scope,
  verifyServicePrincipal: (req: any) => mockVerifyServicePrincipal(req),
  recordAudit: (e: unknown) => mockRecordAudit(e),
  hashAccountInArn: (arn: string) => arn,
  hashId: (value: string) => value,
  parseDateRange: jest.fn(() => ({ from: '2026-01-01T00:00:00Z', to: '2026-01-31T00:00:00Z' })),
  REPORT_INTERVALS: ['day', 'week', 'month'] as const,
  isSystemAdmin: jest.fn((req: any) => req?.user?.isSuperAdmin === true),
  parseQueryIntClamped: jest.fn((val: any, def: number, max: number) =>
    Math.min(Math.max(1, parseInt(String(val ?? def), 10) || def), max)),
  validateBulkArray: jest.fn((value: any, _name: string, max?: number) =>
    Array.isArray(value) && value.length > 0 && (!max || value.length <= max)
      ? { value }
      : { error: 'invalid' }),
}));

const mockSseSend = jest.fn<AnyFn>();
const mockLastDeployedCommit = jest.fn<AnyFn>()
  .mockResolvedValue({ commitSha: 'abc123', deployedAt: '2026-03-01T00:00:00Z' });
const mockIngestEvents = jest.fn<AnyFn>()
  .mockResolvedValue({ inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] });
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  reportingService: {
    invalidateOrg: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    ingestEvents: (...a: unknown[]) => mockIngestEvents(...a),
    getLastDeployedCommit: (...a: unknown[]) => mockLastDeployedCommit(...a),
  },
  runWithTenantContext: (_ctx: any, fn: () => unknown) => fn(),
  db: {
    select: mockSelect,
    insert: mockInsert,
  },
  schema: {
    pipelineRegistry: {
      pipelineId: 'pipeline_id',
      orgId: 'org_id',
    },
    pipelineEvent: 'pipeline_events',
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  CoreConstants: {
    MAX_EVENTS_PER_BATCH: 100,
  },
}));

const { createEventIngestRoutes } = await import('../src/routes/event-ingest.js');

describe('POST /reports/events', () => {
  let router: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockVerifyServicePrincipal.mockReturnValue(true);
    mockResolveOrgRollup.mockResolvedValue(undefined);
    mockRegisterFirstEvent.mockResolvedValue([]);
    // A real send spy: the live-execution fan-out is a behaviour of this route,
    // and it was passing an empty manager that swallowed everything.
    router = createEventIngestRoutes({ send: mockSseSend } as never);

    // Default: registry lookup returns a match
    const mockFrom = jest.fn<AnyFn>().mockReturnValue({
      where: jest.fn<AnyFn>().mockReturnValue({
        limit: jest.fn<() => Promise<unknown>>().mockResolvedValue([{ pipelineId: 'p-1', orgId: 'acme' }]),
      }),
    });
    mockSelect.mockReturnValue({ from: mockFrom });

    // Default: insert succeeds
    mockInsert.mockReturnValue({
      values: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    });
  });

  it('should reject empty events array', async () => {
    const handler = routeChain(router, '/');
    expect(handler).toBeDefined();

    const req = ingestReq({ body: { events: [] } });
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };

    await handler(req, res);

    // Empty array fails the schema's `.min(1)` — must be rejected as a 400
    // VALIDATION_ERROR and must never reach the DB insert / ingest path.
    expect(mockSendBadRequest).toHaveBeenCalledWith(
      expect.anything(), expect.any(String), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
    expect(mockSendSuccess).not.toHaveBeenCalled();
  });

  it('should reject more than 100 events', async () => {
    const handler = routeChain(router, '/');

    const events = Array.from({ length: 101 }, (_, i) => ({
      pipelineId: `pipeline-uuid-${i}`,
      eventSource: 'codepipeline',
      eventType: 'PIPELINE',
      status: 'SUCCEEDED',
    }));

    expect(events).toHaveLength(101); // guard: must actually exceed MAX_EVENTS_PER_BATCH (100)

    const req = ingestReq({ body: { events } });
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };

    await handler(req, res);

    // 101 valid events pass per-item schema but trip the batch-size cap — must
    // be rejected as a 400 VALIDATION_ERROR naming the limit, never ingested.
    expect(mockSendBadRequest).toHaveBeenCalledWith(
      expect.anything(), expect.stringContaining('Maximum 100'), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
    expect(mockSendSuccess).not.toHaveBeenCalled();
  });

  it('should reject request without events field', async () => {
    const handler = routeChain(router, '/');

    const req = ingestReq({ body: {} });
    const res = { status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() };

    await handler(req, res);

    // Missing `events` field fails the required-array schema — must be rejected
    // as a 400 VALIDATION_ERROR and must not reach the ingest path.
    expect(mockSendBadRequest).toHaveBeenCalledWith(
      expect.anything(), expect.any(String), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
    expect(mockSendSuccess).not.toHaveBeenCalled();
  });

  // --- reporting:ingest scope guard -------------------------------------------

  const validEvent = { pipelineId: 'p-1', eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'SUCCEEDED' };
  /**
   * A request shaped like the real one. `headers` matters: the ingest tenancy check
   * calls `verifyServicePrincipal`, which reads `req.headers.authorization` — a bare
   * `{ body, user }` fixture made the route throw before it ran.
   */
  const ingestReq = (over: Record<string, unknown> = {}) => ({
    headers: {},
    body: { events: [validEvent] },
    user: { sub: 'svc', scope: 'reporting:ingest' },
    ...over,
  });
  const getHandler = () => routeChain(router, '/');
  const res = () => ({ status: jest.fn<AnyFn>().mockReturnThis(), json: jest.fn<AnyFn>() });

  it('rejects a non-scoped token with 403 (scope is always enforced)', async () => {
    await getHandler()(ingestReq({ user: { sub: 'u-1' } }), res());
    expect(mockSendError).toHaveBeenCalledWith(expect.anything(), 403, expect.stringContaining('reporting:ingest'), expect.anything());
    expect(mockIngestEvents).not.toHaveBeenCalled();
  });

  it('accepts a reporting:ingest-scoped token', async () => {
    await getHandler()(ingestReq(), res());
    expect(mockSendError).not.toHaveBeenCalled();
    expect(mockIngestEvents).toHaveBeenCalled();
  });

  it('stores a structured failure as detail.failure (merged with the free-form detail)', async () => {
    const failure = { code: 'PLUGIN_NOT_INSTALLED', message: 'acme/lint is not installed', plugins: [{ name: 'lint', publisher: 'acme', version: '1.2.0' }] };
    await getHandler()(ingestReq({ body: { events: [{ ...validEvent, status: 'FAILED', detail: { stage: 'Build' }, failure }, validEvent] } }), res());
    const [events] = mockIngestEvents.mock.calls[0] as [Array<Record<string, unknown>>];
    expect(events[0]).toEqual(expect.objectContaining({ detail: { stage: 'Build', failure } }));
    expect(events[0]).not.toHaveProperty('failure');
    expect(events[1]).not.toHaveProperty('detail');
  });

  it('stores a build\'s queue / provisioning wait as detail.buildPhases (the Flow report reads it)', async () => {
    const action = { ...validEvent, eventType: 'ACTION', stageName: 'Build', actionName: 'Build' };
    await getHandler()(ingestReq({
      body: {
        events: [
          { ...action, detail: { stage: 'Build' }, computeType: 'BUILD_GENERAL1_SMALL', buildPhases: { queuedMs: 42_500, provisioningMs: 17_000 } },
          { ...action, buildPhases: { queuedMs: 1000 } },
          action,
        ],
      },
    }), res());
    const [events] = mockIngestEvents.mock.calls[0] as [Array<Record<string, unknown>>];
    expect(events[0]).toEqual(expect.objectContaining({
      detail: { stage: 'Build', computeType: 'BUILD_GENERAL1_SMALL', buildPhases: { queuedMs: 42_500, provisioningMs: 17_000 } },
    }));
    expect(events[0]).not.toHaveProperty('buildPhases');
    expect(events[1]).toEqual(expect.objectContaining({ detail: { buildPhases: { queuedMs: 1000 } } }));
    expect(events[2]).not.toHaveProperty('detail');
  });

  it.each([
    [{ queuedMs: -1 }],
    [{ queuedMs: 1.5 }],
    [{ provisioningMs: 'slow' }],
    [{ queuedMs: 10, extra: 1 }],
  ])('400s a malformed buildPhases %j without ingesting', async (buildPhases) => {
    await getHandler()(ingestReq({ body: { events: [{ ...validEvent, eventType: 'ACTION', buildPhases }] } }), res());
    expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
  });

  // CodePipeline sends RESUMED when a failed stage is retried. Refusing it 400'd
  // the forwarder's whole batch, so the run's neighbouring events never landed.
  it.each(['PIPELINE', 'STAGE'])('accepts a RESUMED %s event (a retried stage)', async (eventType) => {
    await getHandler()(ingestReq({ body: { events: [{ ...validEvent, eventType, stageName: 'Build', status: 'RESUMED' }] } }), res());
    expect(mockSendBadRequest).not.toHaveBeenCalled();
    const [events] = mockIngestEvents.mock.calls[0] as [Array<Record<string, unknown>>];
    expect(events[0]).toEqual(expect.objectContaining({ status: 'RESUMED' }));
  });

  it('still refuses a status CodePipeline never sends', async () => {
    await getHandler()(ingestReq({ body: { events: [{ ...validEvent, status: 'RESUMING' }] } }), res());
    expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('status'), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
  });

  // `execution_id` / `stage_name` / `action_name` are VARCHAR(255): an over-long
  // value used to pass the schema and fail the INSERT (a 500 the forwarder
  // retries forever) instead of a 400 it can dead-letter.
  it.each(['executionId', 'stageName', 'actionName'])('refuses an over-long %s before the insert', async (field) => {
    await getHandler()(ingestReq({ body: { events: [{ ...validEvent, [field]: 'x'.repeat(256) }] } }), res());
    expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
  });

  it('rejects a malformed failure', async () => {
    await getHandler()(ingestReq({ body: { events: [{ ...validEvent, failure: { message: 'no code' } }] } }), res());
    expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'VALIDATION_ERROR');
    expect(mockIngestEvents).not.toHaveBeenCalled();
  });

  // The route passes an onMetric hook into ingestEvents that fans each
  // registered terminal deploy/stage outcome into Prometheus counters.
  it('fans a terminal deploy-stage metric into pipeline_stage_result_total + pipeline_deploy_result_total', async () => {
    mockIngestEvents.mockImplementationOnce(async (_events: unknown, onMetric: (m: unknown) => void) => {
      onMetric({ kind: 'stage', pipelineId: 'p-1', orgId: 'acme', stage: 'Deploy-prod', environment: 'production', result: 'succeeded' });
      return { inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] };
    });

    await getHandler()(ingestReq(), res());

    expect(mockIncCounter).toHaveBeenCalledWith('pipeline_stage_result_total',
      { pipeline_id: 'p-1', stage: 'Deploy-prod', environment: 'production', org_id: 'acme', result: 'succeeded' });
    expect(mockIncCounter).toHaveBeenCalledWith('pipeline_deploy_result_total',
      { environment: 'production', org_id: 'acme', result: 'succeeded' });
  });

  it('does NOT emit the deploy counter for a non-deploy stage metric (no environment)', async () => {
    mockIngestEvents.mockImplementationOnce(async (_events: unknown, onMetric: (m: unknown) => void) => {
      onMetric({ kind: 'stage', pipelineId: 'p-1', orgId: 'acme', stage: 'Build', environment: null, result: 'failed' });
      return { inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] };
    });

    await getHandler()(ingestReq(), res());

    expect(mockIncCounter).toHaveBeenCalledWith('pipeline_stage_result_total', expect.objectContaining({ result: 'failed', environment: '' }));
    expect(mockIncCounter).not.toHaveBeenCalledWith('pipeline_deploy_result_total', expect.anything());
  });
  /**
   * Measured, not charged. NOTHING here enters a quota counter: the tier
   * ladder was derived without pipeline execution in it, so charging this before
   * re-deriving the ladder would raise every account's consumption with no
   * change in its behaviour.
   */
  describe('pipeline compute consumption (measured, not charged)', () => {
    const compute = (over: Record<string, unknown> = {}) => ({
      kind: 'compute',
      pipelineId: 'p-1',
      orgId: 'acme',
      computeType: 'MEDIUM',
      durationMs: 600_000,
      credits: 40,
      ...over,
    });

    it('counts the credits by org and compute size, and the action as measured', async () => {
      mockIngestEvents.mockImplementationOnce(async (_e: unknown, onMetric: (m: unknown) => void) => {
        onMetric(compute());
        return { inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] };
      });

      await getHandler()(ingestReq(), res());

      expect(mockIncCounter).toHaveBeenCalledWith('pipeline_compute_credits_total',
        { org_id: 'acme', compute_type: 'MEDIUM' }, 40);
      expect(mockIncCounter).toHaveBeenCalledWith('pipeline_compute_actions_total',
        { org_id: 'acme', compute_type: 'MEDIUM', measured: 'true' });
    });

    it('counts an UNMEASURABLE action without adding credits for it', async () => {
      // The coverage half, and the reason `credits` is null rather than 0: AWS
      // does not always declare a `start-time`, and counting those as zero
      // consumption would make the gap look like idleness.
      mockIngestEvents.mockImplementationOnce(async (_e: unknown, onMetric: (m: unknown) => void) => {
        onMetric(compute({ durationMs: null, credits: null, computeType: null }));
        return { inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] };
      });

      await getHandler()(ingestReq(), res());

      expect(mockIncCounter).toHaveBeenCalledWith('pipeline_compute_actions_total',
        { org_id: 'acme', compute_type: 'unknown', measured: 'false' });
      expect(mockIncCounter).not.toHaveBeenCalledWith('pipeline_compute_credits_total', expect.anything(), expect.anything());
    });

    it('never counts a compute metric as a stage outcome', async () => {
      // The discriminator is what prevents it: a compute metric reaching the
      // stage branch would publish a `pipeline_stage_result_total` series with
      // an empty stage and an invented result.
      mockIngestEvents.mockImplementationOnce(async (_e: unknown, onMetric: (m: unknown) => void) => {
        onMetric(compute());
        return { inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] };
      });

      await getHandler()(ingestReq(), res());

      expect(mockIncCounter).not.toHaveBeenCalledWith('pipeline_stage_result_total', expect.anything());
      expect(mockIncCounter).not.toHaveBeenCalledWith('pipeline_deploy_result_total', expect.anything());
    });
  });

  /**
   * Managed toolchain runs —
   * ALERTING ONLY. The release label is what the ingest stamped from the
   * platform's manifest; the series carries no org (the gate reads the rows).
   */
  describe('pipeline_toolchain_runs_total', () => {
    const toolchain = (over: Record<string, unknown> = {}) => ({
      kind: 'toolchain', toolchainRelease: '1.1.0', action: 'synth', outcome: 'failed', platformDefaultRelease: '1.0.0', ...over,
    });
    const ok = { inserted: 1, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] };

    it('counts by release, action and outcome — and nothing else', async () => {
      mockIngestEvents.mockImplementationOnce(async (_e: unknown, onMetric: (m: unknown) => void) => {
        onMetric(toolchain());
        onMetric(toolchain({ action: 'self-mutation', outcome: 'succeeded' }));
        return ok;
      });
      await getHandler()(ingestReq(), res());
      expect(mockIncCounter).toHaveBeenCalledWith('pipeline_toolchain_runs_total', { toolchain_release: '1.1.0', action: 'synth', outcome: 'failed' });
      expect(mockIncCounter).toHaveBeenCalledWith('pipeline_toolchain_runs_total', { toolchain_release: '1.1.0', action: 'self-mutation', outcome: 'succeeded' });
      // Never a stage outcome.
      expect(mockIncCounter).not.toHaveBeenCalledWith('pipeline_stage_result_total', expect.anything());
    });

    it('publishes the default it saw as the alert baseline, one series per pod', async () => {
      mockIngestEvents.mockImplementationOnce(async (_e: unknown, onMetric: (m: unknown) => void) => {
        onMetric(toolchain());
        return ok;
      });
      await getHandler()(ingestReq(), res());
      expect(mockResetGauge).toHaveBeenCalledWith('pipeline_toolchain_platform_default_seen_timestamp_seconds');
      expect(mockSetGauge).toHaveBeenCalledWith('pipeline_toolchain_platform_default_seen_timestamp_seconds', { toolchain_release: '1.0.0' }, expect.any(Number));
    });

    it('publishes no baseline when there is no platform default', async () => {
      mockIngestEvents.mockImplementationOnce(async (_e: unknown, onMetric: (m: unknown) => void) => {
        onMetric(toolchain({ platformDefaultRelease: null }));
        return ok;
      });
      await getHandler()(ingestReq(), res());
      expect(mockSetGauge).not.toHaveBeenCalled();
    });
  });

  /**
   * The live execution channel. The fan-out used to be driven off the
   * stage-metric hook, which only fires for STAGE events — so a batch of
   * PIPELINE or BUILD events landed rows and pushed NO frame, and the dashboard
   * quietly fell back to manual refresh for exactly the events an execution view
   * exists to show. It is driven off `affectedOrgs` (every org with a row in the
   * batch) instead.
   */
  describe('live execution SSE', () => {
    it('pushes a frame for a batch that produced no stage metric at all', async () => {
      mockIngestEvents.mockImplementationOnce(async () =>
        // No onMetric call: a PIPELINE/BUILD-only batch.
        ({ inserted: 2, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] }));

      await getHandler()(ingestReq(), res());

      expect(mockSseSend).toHaveBeenCalledWith('acme', 'MESSAGE', 'execution-updated', expect.any(Object));
    });

    it('sends one frame per affected org, not one per event', async () => {
      mockIngestEvents.mockImplementationOnce(async () =>
        ({ inserted: 50, skipped: 0, unregisteredPipelineIds: [], affectedOrgs: ['acme', 'globex'], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] }));

      await getHandler()(ingestReq(), res());

      expect(mockSseSend).toHaveBeenCalledTimes(2);
    });

    it('stays silent when nothing landed', async () => {
      mockIngestEvents.mockImplementationOnce(async () =>
        ({ inserted: 0, skipped: 1, unregisteredPipelineIds: ['p-x'], affectedOrgs: [], foreignPipelineIds: [], insertedPipelineIds: [], insertedExecutionIds: [] }));

      await getHandler()(ingestReq(), res());

      expect(mockSseSend).not.toHaveBeenCalled();
    });
  });

  /**
   * WHICH ORGS THE CALLER MAY WRITE FOR. An event's org comes from the pipeline
   * REGISTRY, not the token, so the `reporting:ingest` scope alone let any holder
   * post events for another org's pipeline id and have them attributed there. The
   * route resolves the allowed set and hands it to `ingestEvents`, which drops the
   * rest — so what is asserted here is the SET the route computes.
   */
  describe('caller org scope', () => {
    const callerArg = () => (mockIngestEvents.mock.calls.at(-1) as unknown[])[2];

    it('lets a verified internal service write cross-tenant', async () => {
      // The plugin service posts plugin-build events for every tenant and holds a
      // signed service key no external client can mint.
      await getHandler()(ingestReq(), res());
      expect(callerArg()).toEqual({ allowedOrgIds: [], crossTenant: true });
    });

    it('confines a normal caller to its own org and descendant teams', async () => {
      mockVerifyServicePrincipal.mockReturnValue(false);
      mockResolveOrgRollup.mockResolvedValue(['parent-org', 'team-a']);
      await getHandler()(ingestReq({ user: { sub: 'u-1', scope: 'reporting:ingest', organizationId: 'parent-org' } }), res());
      expect(callerArg()).toEqual({ allowedOrgIds: ['parent-org', 'team-a'] });
    });

    it('NARROWS to the caller org when the rollup cannot be resolved', async () => {
      // resolveOrgRollup is fail-soft (undefined on any error), which is the wrong
      // direction for a tenancy boundary: an unreachable platform must never widen
      // the set. A parent loses its teams' events during that outage rather than
      // the outage granting anyone extra reach.
      mockVerifyServicePrincipal.mockReturnValue(false);
      mockResolveOrgRollup.mockResolvedValue(undefined);
      await getHandler()(ingestReq({ user: { sub: 'u-1', scope: 'reporting:ingest', organizationId: 'parent-org' } }), res());
      expect(callerArg()).toEqual({ allowedOrgIds: ['parent-org'] });
    });

    it('fails CLOSED with an empty set when the token carries no org', async () => {
      mockVerifyServicePrincipal.mockReturnValue(false);
      await getHandler()(ingestReq({ user: { sub: 'u-1', scope: 'reporting:ingest' } }), res());
      // Empty and NOT cross-tenant ⇒ ingestEvents drops every event.
      expect(callerArg()).toEqual({ allowedOrgIds: [] });
    });

    it('counts and logs foreign-org drops rather than swallowing them', async () => {
      mockIngestEvents.mockResolvedValueOnce({
        inserted: 0,
        skipped: 0,
        unregisteredPipelineIds: [],
        affectedOrgs: [],
        insertedPipelineIds: [],
        insertedExecutionIds: [],
        droppedForeignOrg: 2,
        droppedInvalidTime: 0,
        foreignPipelineIds: ['p-theirs'],
      });
      mockVerifyServicePrincipal.mockReturnValue(false);
      await getHandler()(ingestReq({ user: { sub: 'u-1', scope: 'reporting:ingest', organizationId: 'acme', token_use: 'api_key', jti: 'key-1' } }), res());
      expect(mockIncCounter).toHaveBeenCalledWith('reporting_ingest_foreign_org_dropped_total', {});
      expect(mockIncCounter).toHaveBeenCalledWith('reporting_ingest_rejected_total', { reason: 'foreign_org' }, 2);
      // …and a durable FAILURE row naming the refused pipelines + the key, never the owning org.
      const rejected = mockRecordAudit.mock.calls.map((c) => c[0] as any).find((e) => e.action === 'reporting.ingest.rejected');
      expect(rejected).toMatchObject({
        orgId: 'acme',
        outcome: 'failure',
        details: { reason: 'foreign_org', dropped: 2, pipelineIds: ['p-theirs'], keyId: 'key-1' },
      });
    });

    it('meters events dropped for impossible timestamps', async () => {
      // A bad clock on a build host skews DF/CFR/lead time for the whole org, so
      // the drop needs to be a number an operator can alert on.
      mockIngestEvents.mockResolvedValueOnce({
        inserted: 0,
        skipped: 0,
        unregisteredPipelineIds: [],
        affectedOrgs: [],
        foreignPipelineIds: [],
        insertedPipelineIds: [],
        insertedExecutionIds: [],
        droppedForeignOrg: 0,
        droppedInvalidTime: 3,
      });
      await getHandler()(ingestReq(), res());
      expect(mockIncCounter).toHaveBeenCalledWith('reporting_ingest_invalid_time_dropped_total', expect.anything());
    });
  });

  /**
   * First-event self-registration. A pipeline created in the dashboard and
   * deployed by anything but `pipeline-manager pipeline deploy` had no registry
   * row, so every event it sent was skipped and its reports stayed empty. The
   * route now asks the pipeline service to register such pipelines (tagged,
   * same org, live — the pipeline service enforces that) and ingests the events
   * it registered. A failed registration keeps today's skip + metric.
   */
  describe('first-event self-registration', () => {
    const PID = '11111111-1111-4111-8111-111111111111';
    const PID2 = '22222222-2222-4222-8222-222222222222';
    const tagged = (pipelineId: string, over: Record<string, unknown> = {}) => ({
      pipelineId, eventSource: 'codepipeline', eventType: 'PIPELINE', status: 'STARTED', region: 'us-east-1', ...over,
    });
    const result = (over: Record<string, unknown> = {}) => ({
      inserted: 0,
      skipped: 0,
      unregisteredPipelineIds: [],
      affectedOrgs: [],
      droppedForeignOrg: 0,
      droppedInvalidTime: 0,
      foreignPipelineIds: [],
      insertedPipelineIds: [],
      insertedExecutionIds: [],
      ...over,
    });
    const orgCaller = { user: { sub: 'u-1', scope: 'reporting:ingest', organizationId: 'acme' } };
    beforeEach(() => {
      mockVerifyServicePrincipal.mockReturnValue(false);
      mockResolveOrgRollup.mockResolvedValue(['acme', 'team-a']);
    });

    it('registers an unregistered tagged pipeline, then ingests its events instead of skipping them', async () => {
      mockIngestEvents
        .mockResolvedValueOnce(result({ skipped: 2, unregisteredPipelineIds: [PID, PID] }))
        .mockResolvedValueOnce(result({ inserted: 2, affectedOrgs: ['acme'], insertedPipelineIds: [PID] }));
      mockRegisterFirstEvent.mockResolvedValueOnce([PID]);

      const events = [tagged(PID), tagged(PID, { eventType: 'STAGE', stageName: 'Build', status: 'SUCCEEDED' })];
      await getHandler()(ingestReq({ ...orgCaller, body: { events } }), res());

      // Offered once per pipeline, with the event's region, for the caller's allowed orgs.
      expect(mockRegisterFirstEvent).toHaveBeenCalledWith([{ pipelineId: PID, region: 'us-east-1' }], ['acme', 'team-a']);
      expect(mockIngestEvents).toHaveBeenCalledTimes(2);
      const retried = (mockIngestEvents.mock.calls[1] as unknown[])[0] as Array<Record<string, unknown>>;
      expect(retried).toHaveLength(2);
      expect(retried.every((e) => e.pipelineId === PID && !('region' in e))).toBe(true);
      // The same tenancy allow-list on the second pass.
      expect((mockIngestEvents.mock.calls[1] as unknown[])[2]).toEqual({ allowedOrgIds: ['acme', 'team-a'] });
      expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, { inserted: 2, skipped: 0, total: 2 });
      expect(mockIncCounter).not.toHaveBeenCalledWith('reporting_ingest_rejected_total', { reason: 'unregistered_pipeline' }, expect.anything());
      expect(mockSseSend).toHaveBeenCalledWith('acme', 'MESSAGE', 'execution-updated', expect.any(Object));
    });

    const HEX = 'abcdef12-3456-4abc-8def-abcdef123456';
    it('matches a pipeline id tagged in UPPER case: ingested, offered and retried as the registry\'s lower-case uuid', async () => {
      mockIngestEvents
        .mockResolvedValueOnce(result({ skipped: 1, unregisteredPipelineIds: [HEX] }))
        .mockResolvedValueOnce(result({ inserted: 1, affectedOrgs: ['acme'], insertedPipelineIds: [HEX] }));
      // The pipeline service answers the registered id as its uuid column reads: lower case.
      mockRegisterFirstEvent.mockResolvedValueOnce([HEX]);

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged(HEX.toUpperCase())] } }), res());

      const first = (mockIngestEvents.mock.calls[0] as unknown[])[0] as Array<Record<string, unknown>>;
      expect(first[0]!.pipelineId).toBe(HEX);
      expect(mockRegisterFirstEvent).toHaveBeenCalledWith([{ pipelineId: HEX, region: 'us-east-1' }], ['acme', 'team-a']);
      expect(mockIngestEvents).toHaveBeenCalledTimes(2);
      expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, { inserted: 1, skipped: 0, total: 1 });
    });

    it('re-ingests only the pipelines that registered; the rest stay skipped and counted', async () => {
      mockIngestEvents
        .mockResolvedValueOnce(result({ skipped: 2, unregisteredPipelineIds: [PID, PID2] }))
        .mockResolvedValueOnce(result({ inserted: 1, affectedOrgs: ['acme'] }));
      mockRegisterFirstEvent.mockResolvedValueOnce([PID]);

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged(PID), tagged(PID2)] } }), res());

      const retried = (mockIngestEvents.mock.calls[1] as unknown[])[0] as Array<Record<string, unknown>>;
      expect(retried.map((e) => e.pipelineId)).toEqual([PID]);
      expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, { inserted: 1, skipped: 1, total: 2 });
      expect(mockIncCounter).toHaveBeenCalledWith('reporting_ingest_rejected_total', { reason: 'unregistered_pipeline' }, 1);
    });

    it('fails safe: nothing registered keeps today\'s skip and metric, with no second ingest', async () => {
      mockIngestEvents.mockResolvedValueOnce(result({ skipped: 1, unregisteredPipelineIds: [PID] }));
      mockRegisterFirstEvent.mockResolvedValueOnce([]);

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged(PID)] } }), res());

      expect(mockIngestEvents).toHaveBeenCalledTimes(1);
      expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, { inserted: 0, skipped: 1, total: 1 });
      expect(mockIncCounter).toHaveBeenCalledWith('reporting_ingest_rejected_total', { reason: 'unregistered_pipeline' }, 1);
    });

    it('never offers a non-uuid id or a non-CodePipeline event (no pb.pipeline-id tag behind it)', async () => {
      mockIngestEvents.mockResolvedValueOnce(result({ skipped: 2, unregisteredPipelineIds: ['not-a-uuid', PID2] }));

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged('not-a-uuid'), tagged(PID2, { eventSource: 'plugin-build', status: 'completed', eventType: 'BUILD' })] } }), res());

      expect(mockRegisterFirstEvent).not.toHaveBeenCalled();
    });

    it('never offers an id the contract would refuse (not an RFC UUID): one bad id must not 400 the whole call', async () => {
      // Loose 8-4-4-4-12 hex, but version digit 1 with variant nibble 1 — the
      // contract's z.uuid() refuses it, which failed the registration of every
      // other candidate in the same call.
      const LOOSE = '11111111-1111-1111-1111-111111111111';
      mockIngestEvents.mockResolvedValueOnce(result({ skipped: 2, unregisteredPipelineIds: [LOOSE, PID] }));

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged(LOOSE), tagged(PID)] } }), res());

      expect(mockRegisterFirstEvent).toHaveBeenCalledWith([{ pipelineId: PID, region: 'us-east-1' }], ['acme', 'team-a']);
    });

    it('offers a malformed region as no region at all (it is what trigger/cancel later address)', async () => {
      mockIngestEvents.mockResolvedValueOnce(result({ skipped: 1, unregisteredPipelineIds: [PID] }));

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged(PID, { region: 'evil.example.com' })] } }), res());

      expect(mockRegisterFirstEvent).toHaveBeenCalledWith([{ pipelineId: PID }], ['acme', 'team-a']);
    });

    it('offers the first well-formed CodePipeline name the events carried, and never stores it', async () => {
      mockIngestEvents
        .mockResolvedValueOnce(result({ skipped: 3, unregisteredPipelineIds: [PID, PID2] }))
        .mockResolvedValueOnce(result({ inserted: 2, affectedOrgs: ['acme'], insertedPipelineIds: [PID] }));
      mockRegisterFirstEvent.mockResolvedValueOnce([PID]);

      const events = [
        tagged(PID, { pipelineName: 'not a name!' }),
        tagged(PID, { eventType: 'STAGE', stageName: 'Build', pipelineName: 'acme-web-pipeline' }),
        tagged(PID2, { pipelineName: 'x'.repeat(101) }),
      ];
      await getHandler()(ingestReq({ ...orgCaller, body: { events } }), res());

      expect(mockRegisterFirstEvent).toHaveBeenCalledWith(
        [{ pipelineId: PID, region: 'us-east-1', pipelineName: 'acme-web-pipeline' }, { pipelineId: PID2, region: 'us-east-1' }],
        ['acme', 'team-a'],
      );
      for (const call of mockIngestEvents.mock.calls) {
        const batch = (call as unknown[])[0] as Array<Record<string, unknown>>;
        expect(batch.every((e) => !('pipelineName' in e))).toBe(true);
      }
    });

    it('re-ingests only ids it offered: a reply naming any other id cannot re-run or discount events', async () => {
      // PID2's events LANDED in the first pass; a reply that names it anyway must
      // not re-ingest them or subtract them from `skipped`.
      mockIngestEvents
        .mockResolvedValueOnce(result({ inserted: 1, skipped: 1, unregisteredPipelineIds: [PID], affectedOrgs: ['acme'] }))
        .mockResolvedValueOnce(result({ inserted: 1, affectedOrgs: ['acme'] }));
      mockRegisterFirstEvent.mockResolvedValueOnce([PID, PID2]);

      await getHandler()(ingestReq({ ...orgCaller, body: { events: [tagged(PID), tagged(PID2)] } }), res());

      const retried = (mockIngestEvents.mock.calls[1] as unknown[])[0] as Array<Record<string, unknown>>;
      expect(retried.map((e) => e.pipelineId)).toEqual([PID]);
      expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, { inserted: 2, skipped: 0, total: 2 });
    });

    it('never self-registers for a cross-tenant service caller (no org the events were authenticated for)', async () => {
      mockVerifyServicePrincipal.mockReturnValue(true);
      mockIngestEvents.mockResolvedValueOnce(result({ skipped: 1, unregisteredPipelineIds: [PID] }));

      await getHandler()(ingestReq({ body: { events: [tagged(PID)] } }), res());

      expect(mockRegisterFirstEvent).not.toHaveBeenCalled();
    });

    it('never self-registers when the token carries no org', async () => {
      mockIngestEvents.mockResolvedValueOnce(result({ skipped: 1, unregisteredPipelineIds: [PID] }));

      await getHandler()(ingestReq({ user: { sub: 'u-1', scope: 'reporting:ingest' }, body: { events: [tagged(PID)] } }), res());

      expect(mockRegisterFirstEvent).not.toHaveBeenCalled();
    });
  });

  /**
   * GET /reports/events/last-deploy-commit — the events Lambda's cold-start
   * recovery. Its in-memory commit-range bound is empty in a fresh container, and
   * without this the next deploy resolved as a single commit: lead time far too
   * short, `commitCount` stuck at 1, on most invocations.
   */
  describe('GET last-deploy-commit', () => {
    const lookupHandler = () => routeChain(router, '/last-deploy-commit', 'get');
    const lookupReq = (query: Record<string, unknown>) => ({
      headers: {},
      query,
      user: { sub: 'svc', scope: 'reporting:ingest' },
    });

    it('returns the bound for a pipeline', async () => {
      const r = res();
      await lookupHandler()(lookupReq({ pipelineId: 'p-1' }), r);
      expect(mockSendSuccess).toHaveBeenCalledWith(r, 200, { commitSha: 'abc123', deployedAt: '2026-03-01T00:00:00Z' });
    });

    it('requires a pipelineId', async () => {
      await lookupHandler()(lookupReq({}), res());
      expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('pipelineId'), expect.anything());
      expect(mockLastDeployedCommit).not.toHaveBeenCalled();
    });

    it('treats an absent environment as "last shipped anywhere"', async () => {
      // The Lambda asks while handling the SOURCE event, which carries no
      // environment — the execution has not reached a deploy stage yet.
      await lookupHandler()(lookupReq({ pipelineId: 'p-1' }), res());
      expect(mockLastDeployedCommit).toHaveBeenCalledWith('p-1', undefined, expect.anything());
    });

    it('looks an upper-case uuid up as the registry\'s lower-case one', async () => {
      await lookupHandler()(lookupReq({ pipelineId: 'ABCDEF12-3456-4ABC-8DEF-ABCDEF123456' }), res());
      expect(mockLastDeployedCommit).toHaveBeenCalledWith('abcdef12-3456-4abc-8def-abcdef123456', undefined, expect.anything());
    });

    it('narrows to one environment when given', async () => {
      await lookupHandler()(lookupReq({ pipelineId: 'p-1', environment: 'production' }), res());
      expect(mockLastDeployedCommit).toHaveBeenCalledWith('p-1', 'production', expect.anything());
    });

    it('ignores an empty environment rather than filtering on ""', async () => {
      await lookupHandler()(lookupReq({ pipelineId: 'p-1', environment: '' }), res());
      expect(mockLastDeployedCommit).toHaveBeenCalledWith('p-1', undefined, expect.anything());
    });

    it('enforces the SAME tenancy allow-list as the write path', async () => {
      // Without this the endpoint would hand any `reporting:ingest` holder another
      // tenant's commit history — the read-side twin of the ingest hole.
      mockVerifyServicePrincipal.mockReturnValue(false);
      mockResolveOrgRollup.mockResolvedValue(['acme', 'team-a']);
      await lookupHandler()({
        ...lookupReq({ pipelineId: 'p-1' }),
        user: { sub: 'u-1', scope: 'reporting:ingest', organizationId: 'acme' },
      }, res());
      expect(mockLastDeployedCommit).toHaveBeenCalledWith('p-1', undefined, { allowedOrgIds: ['acme', 'team-a'] });
    });

    it('fails CLOSED with an empty set when the token carries no org', async () => {
      // Same as the write path: an unknown caller reads nothing, rather than the
      // registry alone deciding what it may see.
      mockVerifyServicePrincipal.mockReturnValue(false);
      await lookupHandler()(lookupReq({ pipelineId: 'p-1' }), res());
      expect(mockLastDeployedCommit).toHaveBeenCalledWith('p-1', undefined, { allowedOrgIds: [] });
    });

    it('answers 200 with nulls when the pipeline has never deployed', async () => {
      // Not a 404: "never deployed here" is a normal answer the Lambda acts on
      // (resolve a single commit), and a 404 would be indistinguishable from a
      // wrong URL.
      mockLastDeployedCommit.mockResolvedValueOnce({ commitSha: null, deployedAt: null });
      const r = res();
      await lookupHandler()(lookupReq({ pipelineId: 'p-new' }), r);
      expect(mockSendSuccess).toHaveBeenCalledWith(r, 200, { commitSha: null, deployedAt: null });
    });
  });
});
