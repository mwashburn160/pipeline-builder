// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the Idempotency-Key guard on POST /plugins/deploy-generated.
 *
 * The auto-plugin-creation path (generate-pipeline.ts) sends
 * `Idempotency-Key: <requestId>:<name>`; an SSE retry must NOT enqueue a
 * duplicate buildkit build or double the `plugins` quota. The route claims the
 * key via the Redis IdempotencyStore (SET…NX) BEFORE reserving quota or
 * enqueuing, and releases it on any pre-enqueue failure so a legit retry isn't
 * wrongly suppressed.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// -- Mocks (before imports) ---------------------------------------------------

const mockReserveQuota = jest.fn<(...args: any[]) => any>(() =>
  Promise.resolve({ exceeded: false, quota: { type: 'plugins', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } }));
const mockDecrementQuota = jest.fn();
const mockValidatePlugin = jest.fn<(...args: any[]) => any>(() =>
  Promise.resolve({ blocked: false, violations: [], warnings: [] }));

const mockIdemReserve = jest.fn<(...args: any[]) => Promise<boolean>>().mockResolvedValue(true);
const mockIdemDelete = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);
// Reads back the reservation body on a duplicate to recover the ORIGINAL
// request's id (the build streams under that id, not the retry's).
const mockIdemGet = jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue(null);

const mockEnqueueBuild = jest.fn<(...args: any[]) => any>().mockResolvedValue(undefined);
const mockGetOrgTier = jest.fn<(...args: any[]) => any>().mockResolvedValue('developer');
const mockCreateBuildJobData = jest.fn<(...args: any[]) => any>((p) => p);
const mockEmitPluginAudit = jest.fn();
// the route binds the build-log stream's owner at enqueue so a cross-org
// ticket mint for this requestId is refused.
const mockBindStreamOwner = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);
const mockRmSync = jest.fn();

jest.unstable_mockModule('fs', () => ({
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  rmSync: mockRmSync,
}));

// Object storage (MinIO/S3) for the staged build context.
const mockPutPluginArtifact = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);
const mockDeletePluginArtifact = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/services/plugin-artifact-storage.js', () => ({
  putPluginArtifact: mockPutPluginArtifact,
  deletePluginArtifact: mockDeletePluginArtifact,
  pluginArtifactKey: (orgId: string, requestId: string) => `${orgId}/${requestId}.zip`,
}));

// A REAL quota client whose quota service is unreachable (nothing listens on
// port 1) — used to drive the route with what an outage actually looks like:
// the safe HTTP client returns null, so reserve RESOLVES `unavailable` rather
// than throwing. Loaded by file path, not through the mocked api-core entry.
// The CPU-credit admission gate fails CLOSED when the quota service cannot
// answer, and this suite deliberately points a REAL quota client at an
// unreachable port — so without this stub every case here would 503 on credits
// before reaching the idempotency behaviour it exists to test. Credits have
// their own suite (`build-credits.test.ts`); this one is about the key.
const mockAdmitBuildOnCredits = jest.fn<(...args: any[]) => Promise<any>>(async () => ({ admitted: true }));
jest.unstable_mockModule('../src/queue/build-credits.js', () => ({
  admitBuildOnCredits: mockAdmitBuildOnCredits,
  chargeBuildCredits: jest.fn(async () => undefined),
  buildTrigger: () => 'user',
  creditsForBuild: () => 0,
  buildSpendsCredits: () => true,
  failedBuildIsCharged: () => false,
  BUILDKIT_VCPU: 1.5,
}));

const realQuota = await import('@pipeline-builder/api-core/lib/services/quota.js') as {
  createQuotaService: (cfg: { host: string; port: number; timeout: number }) => any;
  reserveQuota: (...args: any[]) => Promise<any>;
};
const unreachableQuotaService = realQuota.createQuotaService({ host: '127.0.0.1', port: 1, timeout: 500 });

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockEmitPluginAudit,
  reserveQuota: mockReserveQuota,
  decrementQuota: mockDecrementQuota,
  getServiceAuthHeader: () => 'Bearer service-token',
  resolveVisibility: (_req: any, val: string) => val || 'private',
  createComplianceClient: () => ({ validatePlugin: mockValidatePlugin }),
  validateBody: jest.fn(() => ({
    ok: true,
    value: {
      name: 'my-plugin',
      description: 'd',
      version: '1.0.0',
      pluginType: 'CodeBuildStep',
      computeType: 'MEDIUM',
      keywords: [],
      primaryOutputDirectory: null,
      installCommands: [],
      commands: ['echo hi'],
      env: {},
      buildArgs: {},
      dockerfile: 'FROM node',
      visibility: 'private',
    },
  })),
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendError: jest.fn((res: any, status: number, msg: string) => res.status(status).json({ message: msg })),
  sendQuotaReserveDenied: jest.fn((res: any, _t: string, r: any) => (r.unavailable
    ? res.status(503).json({ message: 'quota unavailable' })
    : res.status(429).json({ message: 'quota exceeded' }))),
  sendSuccess: jest.fn((res: any, status: number, data?: any) => res.status(status).json({ success: true, data })),
  PluginDeployGeneratedSchema: {},
}));

// The REAL reservation helper (its api-core calls hit this file's api-core mock).
let realWithQuotaReservation: (...a: any[]) => unknown;
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withQuotaReservation: (...a: any[]) => realWithQuotaReservation(...a),
  withRoute: (handler: Function) => async (req: any, res: any) => {
    const ctx = req.context;
    await handler({ req, res, ctx, orgId: ctx.identity.orgId?.toLowerCase() || '', userId: ctx.identity.userId || '' });
  },
  getIdempotencyStore: () => ({ reserve: mockIdemReserve, delete: mockIdemDelete, get: mockIdemGet, set: jest.fn() }),
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  Config: { get: (section: string) => (section === 'registry' ? { host: 'r', port: 5000, network: '', http: true } : {}) },
  CoreConstants: { IDEMPOTENCY_TTL_MS: 300000 },
}));

// `buildPoolConfigured` is what `resolveBuildShape` reads to refuse a size
// with no machine behind it; stubbed true so this suite's subject stays the
// idempotency claim rather than the supply gate.
jest.unstable_mockModule('../src/helpers/docker-build.js', () => ({
  BUILD_TEMP_ROOT: '/tmp/builds',
  buildPoolConfigured: () => true,
  buildPoolEnvVar: (size: string) => `PLUGIN_BUILDKIT_ADDR_SIZE_${size}`,
}));
// The class/size resolver (its own suite: build-shape.test.ts); default: admitted.
const mockResolveBuildShape = jest.fn<(...args: any[]) => any>(() => ({ ok: true, buildClass: 'standard', buildSize: '1x' }));
jest.unstable_mockModule('../src/helpers/build-shape.js', () => ({ resolveBuildShape: mockResolveBuildShape }));
// The by-name delete / restore / purge lock; default: unlocked.
const mockIsPluginNameLocked = jest.fn<(...args: any[]) => Promise<boolean>>().mockResolvedValue(false);
jest.unstable_mockModule('../src/helpers/plugin-name-lock.js', () => ({
  isPluginNameLocked: mockIsPluginNameLocked,
  pluginNameLockedError: (name: string) => Object.assign(new Error(`Plugin "${name}" is being deleted`), { statusCode: 409, code: 'PLUGIN_NAME_LOCKED' }),
}));
jest.unstable_mockModule('../src/helpers/plugin-helpers.js', () => ({ createBuildJobData: mockCreateBuildJobData }));
jest.unstable_mockModule('../src/helpers/plugin-spec.js', () => ({ validateBuildArgs: jest.fn() }));
jest.unstable_mockModule('../src/queue/connections.js', () => ({ enqueueBuild: mockEnqueueBuild, getOrgTier: mockGetOrgTier }));
// Overwrite gate pre-check (throws a typed 403/409 for a non-writable / tombstoned
// (name, version)); default: deployable.
const mockAssertDeployable = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/services/plugin-service.js', () => ({ pluginService: { assertDeployable: mockAssertDeployable } }));

// The org's name-shadowing policy (helpers/name-shadowing-gate.ts); default:
// nothing shadowed.
const mockShadowingDecision = jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ mode: 'deny', shadows: [] });
jest.unstable_mockModule('../src/services/ecosystem/installs.js', () => ({ shadowingDecision: mockShadowingDecision }));
jest.unstable_mockModule('../src/services/ecosystem/context.js', () => ({ callerFromRequest: jest.fn(() => ({})) }));

({ withQuotaReservation: realWithQuotaReservation } = await import('@pipeline-builder/api-server/lib/api/quota-reservation.js'));
const { createDeployGeneratedPluginRoutes } = await import('../src/routes/deploy-generated-plugin.js');

// -- Helpers ------------------------------------------------------------------

const mockQuotaService = {} as any;
const mockSseManager = { bindStreamOwner: mockBindStreamOwner } as any;
const router = createDeployGeneratedPluginRoutes(mockQuotaService, mockSseManager);

function getHandler() {
  const layer = (router as any).stack.find(
    (l: any) => l.route?.path === '/deploy-generated' && l.route?.methods.post,
  );
  if (!layer) throw new Error('deploy-generated handler not registered');
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

function mockReq(idempotencyKey?: string): any {
  return {
    headers: { authorization: 'Bearer user-tok', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
    user: { sub: 'user-9' },
    context: { identity: { orgId: 'ORG-1', userId: 'user-9' }, log: jest.fn(), requestId: 'req-1' },
  };
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn();
  return res;
}

// -- Tests --------------------------------------------------------------------

describe('POST /deploy-generated — Idempotency-Key guard', () => {
  const handler = getHandler();

  beforeEach(() => {
    jest.clearAllMocks();
    mockIdemReserve.mockResolvedValue(true);
    mockIdemGet.mockResolvedValue(null);
    mockEnqueueBuild.mockResolvedValue(undefined);
    mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'plugins', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } });
    mockValidatePlugin.mockResolvedValue({ blocked: false, violations: [], warnings: [] });
    mockPutPluginArtifact.mockResolvedValue(undefined);
  });

  it('claims the key BEFORE reserving quota and queues the build on first request', async () => {
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    // Key claimed under the org-namespaced deploy-generated prefix, with THIS
    // request's id persisted in the reservation body (so a later duplicate can
    // return the original id and tail the real build stream).
    expect(mockIdemReserve).toHaveBeenCalledWith(
      'plugin:deploy-generated:org-1:req-1:my-plugin',
      expect.objectContaining({ pending: true, body: { requestId: 'req-1' } }),
      expect.any(Number),
    );
    // Quota reserved + build enqueued exactly once; reservation kept (not released).
    expect(mockReserveQuota).toHaveBeenCalledTimes(1);
    expect(mockEnqueueBuild).toHaveBeenCalledTimes(1);
    expect(mockIdemDelete).not.toHaveBeenCalled();
    // stream owner bound (requestId, orgId) before the build was queued.
    expect(mockBindStreamOwner).toHaveBeenCalledWith('req-1', 'org-1');
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('defers the image facts in the compliance preflight (evaluated post-build), like the upload', async () => {
    await handler(mockReq(), mockRes());
    const [orgId, attributes, , , name, action, deferred] = mockValidatePlugin.mock.calls[0] as any[];
    expect([orgId, name, action]).toEqual(['org-1', 'my-plugin', 'deploy-generated']);
    expect(attributes).toMatchObject({ buildType: 'build_image', tags: expect.any(Array) });
    expect(attributes).not.toHaveProperty('signed');
    expect(deferred).toEqual(expect.arrayContaining(['signed', 'scanned']));
  });

  it('suppresses a duplicate (key already claimed): no quota reserve, no enqueue', async () => {
    mockIdemReserve.mockResolvedValueOnce(false);
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    // Suppressed before any stream is produced → no owner binding either.
    expect(mockBindStreamOwner).not.toHaveBeenCalled();
    // Returns a benign idempotent 202 so the caller isn't errored.
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ idempotent: true }),
    }));
  });

  it('duplicate returns the ORIGINAL request id (from the reservation body), not the retry\'s', async () => {
    // The winning request queued the build under `original-req-0` and stored
    // that id in the reservation body. This retry carries its own `req-1`, but
    // the build streams under the original id — so the route must echo the
    // stored original or the client tails an empty stream.
    mockIdemReserve.mockResolvedValueOnce(false);
    mockIdemGet.mockResolvedValueOnce({
      statusCode: 202, body: { requestId: 'original-req-0' }, pending: true, expiresAt: Date.now() + 1000,
    });
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(mockIdemGet).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ idempotent: true, requestId: 'original-req-0' }),
    }));
  });

  it('duplicate falls back to this request id when the reservation record can\'t be read', async () => {
    // Redis hiccup on the read-back — degrade to the caller's own id rather than
    // erroring the benign duplicate.
    mockIdemReserve.mockResolvedValueOnce(false);
    mockIdemGet.mockRejectedValueOnce(new Error('redis down'));
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ idempotent: true, requestId: 'req-1' }),
    }));
  });

  it('releases the key when quota is exceeded (so a legit retry can proceed)', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, quota: { type: 'plugins', limit: 1, used: 1, remaining: 0, resetAt: '2026-08-01T00:00:00Z' } });
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(mockIdemDelete).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
  });

  it('releases the key when compliance blocks the deploy', async () => {
    mockValidatePlugin.mockResolvedValueOnce({ blocked: true, violations: [{ rule: 'x' }], warnings: [] });
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(mockIdemDelete).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('quota service down: releases the key and answers 503 (reserve resolves `unavailable`, never throws)', async () => {
    // Drive the route through the REAL quota client against an unreachable
    // quota service — the realistic outage shape.
    mockReserveQuota.mockImplementationOnce((_qs: any, ...rest: any[]) => realQuota.reserveQuota(unreachableQuotaService, ...rest));
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(mockIdemDelete).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    expect(mockDecrementQuota).not.toHaveBeenCalled(); // nothing was reserved
  });

  it('releases the key when compliance is unreachable (503 fail-closed)', async () => {
    mockValidatePlugin.mockRejectedValueOnce(new Error('compliance unreachable'));
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(mockIdemDelete).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
    // Slot rolled back and nothing queued.
    expect(mockDecrementQuota).toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it('keeps the key, the slot and the staged context when a throw comes AFTER the build was queued', async () => {
    mockEmitPluginAudit.mockImplementationOnce(() => { throw new Error('audit down'); });
    await expect(handler(mockReq('req-1:my-plugin'), mockRes())).rejects.toThrow('audit down');

    // The queued build owns all three: a released key would let a retry queue
    // the build twice, and a deleted context would fail the build in flight.
    expect(mockEnqueueBuild).toHaveBeenCalledTimes(1);
    expect(mockIdemDelete).not.toHaveBeenCalled();
    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(mockDeletePluginArtifact).not.toHaveBeenCalled();
    expect(mockRmSync).not.toHaveBeenCalled();
  });

  it('releases the key when enqueue throws (build never queued → retry allowed)', async () => {
    mockEnqueueBuild.mockRejectedValueOnce(new Error('queue down'));
    const res = mockRes();
    await expect(handler(mockReq('req-1:my-plugin'), res)).rejects.toThrow('queue down');

    // Rollback try releases the idem key AND refunds the reserved slot, and the
    // staged context + local scratch dir don't orphan.
    expect(mockIdemDelete).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
    expect(mockDecrementQuota).toHaveBeenCalled();
    expect(mockDeletePluginArtifact).toHaveBeenCalledWith('org-1/req-1.zip');
    expect(mockRmSync).toHaveBeenCalledWith(expect.stringMatching(/^\/tmp\/builds\//), { recursive: true, force: true });
  });

  // The build worker runs on every replica; a context written only to THIS
  // pod's scratch dir failed every build BullMQ handed to another replica.
  it('stages the build context (a ZIP holding the Dockerfile) in object storage and hands the worker its key', async () => {
    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockPutPluginArtifact).toHaveBeenCalledTimes(1);
    const [key, body] = mockPutPluginArtifact.mock.calls[0] as [string, Buffer];
    expect(key).toBe('org-1/req-1.zip');
    // A real ZIP the worker's extractor can re-materialize.
    const { default: AdmZip } = await import('adm-zip');
    const entries = new AdmZip(body).getEntries().map((e) => [e.entryName, e.getData().toString('utf-8')]);
    expect(entries).toEqual([['Dockerfile', 'FROM node']]);

    // Staged BEFORE the build is queued, and the job carries the key.
    expect(mockPutPluginArtifact.mock.invocationCallOrder[0]).toBeLessThan(mockEnqueueBuild.mock.invocationCallOrder[0]);
    expect(mockCreateBuildJobData).toHaveBeenCalledWith(expect.objectContaining({
      buildRequest: expect.objectContaining({ s3Key: 'org-1/req-1.zip', dockerfile: 'Dockerfile' }),
    }));
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('never queues a build whose context could not be staged: 503, slot refunded, key released', async () => {
    mockPutPluginArtifact.mockRejectedValueOnce(new Error('minio down'));
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledWith(
      mockQuotaService, 'org-1', 'plugins', 'Bearer service-token', expect.any(Function), 1, '2026-08-01T00:00:00Z', undefined,
    );
    expect(mockIdemDelete).toHaveBeenCalledWith('plugin:deploy-generated:org-1:req-1:my-plugin');
  });

  it('is a no-op guard when no Idempotency-Key header is present', async () => {
    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockIdemReserve).not.toHaveBeenCalled();
    expect(mockIdemDelete).not.toHaveBeenCalled();
    // Normal flow still reserves + enqueues.
    expect(mockReserveQuota).toHaveBeenCalledTimes(1);
    expect(mockEnqueueBuild).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('refuses a deploy that would overwrite a non-writable / deleted version BEFORE the idem claim, quota and build', async () => {
    const { ConflictError } = await import('@pipeline-builder/api-core') as any;
    mockAssertDeployable.mockRejectedValueOnce(new ConflictError('belongs to another author'));
    const res = mockRes();
    await expect(handler(mockReq('req-1:my-plugin'), res)).rejects.toMatchObject({ statusCode: 409 });

    expect(mockAssertDeployable).toHaveBeenCalledWith('org-1', 'my-plugin', '1.0.0', 'user-9', { isSystemAdmin: false, canPublish: false });
    expect(mockIdemReserve).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
  });

  it('snapshots the caller visibility authority into the build job for the worker re-check', async () => {
    await handler(mockReq(), mockRes());
    expect(mockCreateBuildJobData).toHaveBeenCalledWith(expect.objectContaining({ access: { isSystemAdmin: false, canPublish: false } }));
  });

  it('answers 503 (not 429) and releases the key when the quota service cannot confirm', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, unavailable: true, quota: { type: 'plugins', limit: 0, used: 0, remaining: 0 } });
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(mockIdemDelete).toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
  });
});

// A refusal that comes before anything is queued must not leave the
// Idempotency-Key claimed: otherwise the retry (credits back, shape fixed)
// gets a 202 "already queued" with no build behind it.
describe('POST /deploy-generated — refusals hold no idempotency claim', () => {
  const handler = getHandler();
  // A stateful store: reserve wins only while the key is absent, delete frees it.
  const held = new Set<string>();

  beforeEach(() => {
    jest.clearAllMocks();
    held.clear();
    mockIdemReserve.mockImplementation(async (key: string) => (held.has(key) ? false : (held.add(key), true)));
    mockIdemDelete.mockImplementation(async (key: string) => { held.delete(key); });
    mockIdemGet.mockResolvedValue(null);
    mockAdmitBuildOnCredits.mockResolvedValue({ admitted: true });
    mockResolveBuildShape.mockReturnValue({ ok: true, buildClass: 'standard', buildSize: '1x' });
    mockIsPluginNameLocked.mockResolvedValue(false);
    mockEnqueueBuild.mockResolvedValue(undefined);
    mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'plugins', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } });
    mockValidatePlugin.mockResolvedValue({ blocked: false, violations: [], warnings: [] });
    mockPutPluginArtifact.mockResolvedValue(undefined);
  });

  it('CPU credits exhausted: 429, then a same-key retry once credits return really queues the build', async () => {
    mockAdmitBuildOnCredits.mockResolvedValueOnce({ admitted: false, used: 10, limit: 10 });
    const first = mockRes();
    await handler(mockReq('req-1:my-plugin'), first);
    expect(first.status).toHaveBeenCalledWith(429);
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();

    const retry = mockRes();
    await handler(mockReq('req-1:my-plugin'), retry);
    expect(retry.status).toHaveBeenCalledWith(202);
    expect(retry.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.not.objectContaining({ idempotent: true }) }));
    expect(mockEnqueueBuild).toHaveBeenCalledTimes(1);
  });

  it('build shape refused: 403, then a same-key retry with an admitted shape really queues the build', async () => {
    mockResolveBuildShape.mockReturnValueOnce({ ok: false, error: 'size above the tier ceiling' });
    const first = mockRes();
    await handler(mockReq('req-1:my-plugin'), first);
    expect(first.status).toHaveBeenCalledWith(403);
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();

    const retry = mockRes();
    await handler(mockReq('req-1:my-plugin'), retry);
    expect(retry.status).toHaveBeenCalledWith(202);
    expect(retry.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.not.objectContaining({ idempotent: true }) }));
    expect(mockEnqueueBuild).toHaveBeenCalledTimes(1);
  });

  it('tier lookup throws: the key is not left claimed, so the retry really queues the build', async () => {
    mockGetOrgTier.mockRejectedValueOnce(new Error('quota service down'));
    await expect(handler(mockReq('req-1:my-plugin'), mockRes())).rejects.toThrow('quota service down');
    expect(mockEnqueueBuild).not.toHaveBeenCalled();

    const retry = mockRes();
    await handler(mockReq('req-1:my-plugin'), retry);
    expect(retry.status).toHaveBeenCalledWith(202);
    expect(retry.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.not.objectContaining({ idempotent: true }) }));
    expect(mockEnqueueBuild).toHaveBeenCalledTimes(1);
  });

  it('refuses while a by-name delete/restore/purge holds the name: 409 PLUGIN_NAME_LOCKED, no claim, no quota, no credits, no build', async () => {
    mockIsPluginNameLocked.mockResolvedValueOnce(true);
    await expect(handler(mockReq('req-1:my-plugin'), mockRes())).rejects.toMatchObject({ statusCode: 409, code: 'PLUGIN_NAME_LOCKED' });

    expect(mockIsPluginNameLocked).toHaveBeenCalledWith('org-1', 'my-plugin');
    expect(mockIdemReserve).not.toHaveBeenCalled();
    expect(mockAdmitBuildOnCredits).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
  });
});

// P2: the AI-generated deploy used to skip the name-shadowing policy that the
// ZIP upload enforces, so a `deny` org could deploy a `trivy` that silently
// overrides the Official listing for every unqualified reference.
describe('POST /deploy-generated — name-shadowing policy', () => {
  const handler = getHandler();

  beforeEach(() => {
    jest.clearAllMocks();
    mockIdemReserve.mockResolvedValue(true);
    mockShadowingDecision.mockResolvedValue({ mode: 'deny', shadows: [] });
  });

  it('refuses a name the org policy denies with 409 — before the idempotency claim and the quota', async () => {
    mockShadowingDecision.mockResolvedValueOnce({ mode: 'deny', shadows: ['official/my-plugin'] });
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('would override official/my-plugin') }));
    expect(mockIdemReserve).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
    expect(mockEmitPluginAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'plugin.shadowing.denied',
      details: expect.objectContaining({ pluginName: 'my-plugin', shadows: ['official/my-plugin'] }),
    }));
  });

  it('proceeds under `warn`, recording what it shadows on the plugin.deploy audit', async () => {
    mockShadowingDecision.mockResolvedValueOnce({ mode: 'warn', shadows: ['official/my-plugin'] });
    const res = mockRes();
    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(202);
    expect(mockEmitPluginAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'plugin.deploy',
      details: expect.objectContaining({ shadows: ['official/my-plugin'] }),
    }));
  });

  it('proceeds when the policy cannot be evaluated (best-effort), shadows "not established"', async () => {
    mockShadowingDecision.mockRejectedValueOnce(new Error('listing read failed'));
    const res = mockRes();
    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(202);
    const deploy = mockEmitPluginAudit.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.action === 'plugin.deploy');
    expect(deploy.details.shadows).toBeUndefined();
  });
});

// The ZIP upload refuses a name/version outside the plugin identity grammar
// (both become the registry repository and tag, listing URLs and notice
// subjects). The AI deploy path persists the same rows and pushes the same
// images, so it must refuse the same identities — up front, before the idem
// claim, the quota slot and a build that could only fail late.
describe('POST /deploy-generated — plugin identity', () => {
  const handler = getHandler();
  const valid = {
    name: 'my-plugin',
    description: 'd',
    version: '1.0.0',
    pluginType: 'CodeBuildStep',
    computeType: 'MEDIUM',
    keywords: [],
    primaryOutputDirectory: null,
    installCommands: [],
    commands: ['echo hi'],
    env: {},
    buildArgs: {},
    dockerfile: 'FROM node',
    visibility: 'private',
  };

  beforeEach(() => { jest.clearAllMocks(); });

  it.each([
    ['an uppercase / spaced name', { name: 'My Plugin' }],
    ['a name with a path separator', { name: 'tools/../system/trivy' }],
    ['a name with a CR/LF', { name: 'trivy\r\nBcc: x' }],
    ['a non-semver version', { version: 'latest' }],
  ])('refuses %s with 400 before the idempotency claim, quota and build', async (_label, over) => {
    const { validateBody } = await import('@pipeline-builder/api-core') as any;
    validateBody.mockReturnValueOnce({ ok: true, value: { ...valid, ...over } });
    const res = mockRes();
    await handler(mockReq('req-1:my-plugin'), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockAssertDeployable).not.toHaveBeenCalled();
    expect(mockIdemReserve).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockEnqueueBuild).not.toHaveBeenCalled();
  });
});
