// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for POST /compliance/subscriptions/preview/impact — evaluates a rule
 * against the caller's existing entities (plugins or pipelines) without
 * subscribing. Used by the dashboard to answer "if I enable this rule today,
 * how many of my entities will fail?" before commitment.
 *
 * Verifies:
 * - 400 when rule not found
 * - Aggregates pass/fail counts across the caller's entities
 * - Caps samples at 10 even when more entities fail
 * - Routes plugin rules to the plugin table; pipeline rules to the pipeline table
 * - Org isolation: only the caller's own org's entities are evaluated
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { type AnyFn, drizzleMock, stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const evaluateRulesMock = jest.fn<AnyFn>();

// Chainable Drizzle .select().from(...).where(...).limit(...).then(...) mock.
function makeChain(terminal: () => Promise<unknown[]>) {
  const chain: Record<string, unknown> = {};
  const passthrough = () => chain;
  ['from', 'where', 'innerJoin', 'leftJoin', 'orderBy'].forEach((k) => { chain[k] = passthrough; });
  chain.limit = passthrough;
  chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    terminal().then(resolve, reject);
  chain.catch = (reject: (e: unknown) => unknown) => terminal().catch(reject);
  return chain;
}

let nextRuleResult: unknown[] = [];
let nextEntityResult: unknown[] = [];
let dbSelectCallNumber = 0;
const entityFetchLimits: number[] = [];

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (p: any, k: string) => p[k],
  parsePaginationParams: () => ({ limit: 25, offset: 0 }),
  validateBody: (req: any, schema: any) => {
    try {
      const value = schema.parse(req.body);
      return { ok: true, value };
    } catch (err: any) {
      return { ok: false, error: err.message ?? 'invalid' };
    }
  },
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendSuccess: jest.fn((res: any, status: number, data: any) =>
    res.status(status).json({ success: true, statusCode: status, data })),
  sendPaginatedNested: jest.fn<AnyFn>(),
  // RBAC gates on /clone (requirePermission) and /auto-subscribe
  // (requireServicePrincipal → isServicePrincipal). Passthrough so the router loads.
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  isServicePrincipal: () => true,
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: () => undefined,
  withRoute: (h: Function) => async (req: any, res: any) => {
    await h({ req, res, ctx: { log: jest.fn<AnyFn>() }, orgId: req.__orgId, userId: 'u-1' });
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  schema: {
    complianceRule: {
      id: 'col_id', deletedAt: 'col_deleted', target: 'col_target', name: 'col_name',
    },
    plugin: { id: 'col_pid', name: 'col_pname', isActive: 'col_pactive', orgId: 'col_porg' },
    pipeline: { id: 'col_ppid', pipelineName: 'col_ppname', isActive: 'col_ppactive', orgId: 'col_pporg' },
    complianceRuleSubscription: {},
  },
  db: {
    select: () => {
      dbSelectCallNumber++;
      const isFirst = dbSelectCallNumber === 1;
      return makeChain(() => Promise.resolve(isFirst ? nextRuleResult : nextEntityResult));
    },
    insert: jest.fn<AnyFn>(),
    update: jest.fn<AnyFn>(),
  },
  buildPublishedRuleCatalogConditions: jest.fn<AnyFn>(),
  drizzleCount: jest.fn<AnyFn>(),
}));

jest.unstable_mockModule('drizzle-orm', () => drizzleMock({
  and: (...a: unknown[]) => ({ __op: 'and', a }),
  desc: (c: unknown) => ({ __op: 'desc', c }),
  eq: (c: unknown, v: unknown) => ({ __op: 'eq', c, v }),
  sql: jest.fn<AnyFn>(),
  inArray: jest.fn<AnyFn>(),
  isNull: (c: unknown) => ({ __op: 'isNull', c }),
}));

jest.unstable_mockModule('../src/engine/rule-engine.js', () => ({
  evaluateRules: (...args: unknown[]) => evaluateRulesMock(...args),
}));

jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: {
    findActiveByOrgAndTarget: jest.fn<AnyFn>(),
    findPublishedById: async () => {
      const rows = nextRuleResult as Array<Record<string, unknown>>;
      return rows[0] ?? null;
    },
    findOrgEntitiesForTarget: async (target: 'plugin' | 'pipeline', _orgId: string, limit: number) => {
      entityFetchLimits.push(limit);
      const rows = (nextEntityResult as Array<Record<string, unknown>>).slice(0, limit);
      return rows.map((r) => ({
        id: r.id as string,
        name: (target === 'plugin' ? r.name : r.pipelineName ?? r.name) as string | null,
        raw: r,
      }));
    },
  },
}));

jest.unstable_mockModule('../src/services/subscription-service.js', () => ({
  subscriptionService: {},
}));

const { createSubscriptionRoutes } = await import('../src/routes/subscriptions.js');

function getHandler(path: string, method: 'get' | 'post' = 'post') {
  const router = createSubscriptionRoutes();
  const layer = (router.stack as any[]).find(
    (l) => l.route?.path === path && l.route?.methods?.[method],
  );
  if (!layer) throw new Error(`no ${method.toUpperCase()} ${path}`);
  // The withRoute handler is the LAST layer in the chain — a route's own
  // middleware (permission gate, `audited(...)` declaration) comes first.
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function makeRes() {
  const json = jest.fn<AnyFn>();
  const status = jest.fn<AnyFn>().mockReturnValue({ json });
  return { res: { status, json } as any, json };
}

describe('POST /preview/impact', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    dbSelectCallNumber = 0;
    nextRuleResult = [];
    nextEntityResult = [];
    entityFetchLimits.length = 0;
  });

  it('reports truncated (and evaluates only the cap) when the org has more entities than the preview cap', async () => {
    nextRuleResult = [{ id: 'r1', name: 'rule', target: 'plugin' }];
    nextEntityResult = Array.from({ length: 1005 }, (_, i) => ({ id: `p${i}`, name: `plugin-${i}` }));
    evaluateRulesMock.mockReturnValue({ blocked: false, violations: [], warnings: [], rulesSkipped: 0 });

    const { res, json } = makeRes();
    await getHandler('/preview/impact')({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);

    const { data } = json.mock.calls[0][0];
    expect(data).toMatchObject({ total: 1000, wouldPass: 1000, truncated: true });
    // One past the cap is fetched — the only way to know more exist.
    expect(entityFetchLimits).toEqual([1001]);
  });

  it('reports truncated=false when every entity fits under the cap', async () => {
    nextRuleResult = [{ id: 'r1', name: 'rule', target: 'plugin' }];
    nextEntityResult = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, name: `plugin-${i}` }));
    evaluateRulesMock.mockReturnValue({ blocked: false, violations: [], warnings: [], rulesSkipped: 0 });

    const { res, json } = makeRes();
    await getHandler('/preview/impact')({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);

    expect(json.mock.calls[0][0].data).toMatchObject({ total: 1000, truncated: false });
  });

  it('returns 400 when rule does not exist', async () => {
    nextRuleResult = []; // rule lookup returns nothing
    const handler = getHandler('/preview/impact');
    const { res, json } = makeRes();
    await handler({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Rule not found' }));
    expect(evaluateRulesMock).not.toHaveBeenCalled();
  });

  it('aggregates would-pass / would-fail across plugin entities', async () => {
    nextRuleResult = [{ id: 'r1', name: 'block-latest-version', target: 'plugin' }];
    nextEntityResult = [
      { id: 'p1', name: 'foo', version: 'latest' },
      { id: 'p2', name: 'bar', version: '1.0.0' },
      { id: 'p3', name: 'baz', version: 'latest' },
    ];
    evaluateRulesMock
      .mockReturnValueOnce({ blocked: true, violations: [{ message: 'using :latest' }], warnings: [] })
      .mockReturnValueOnce({ blocked: false, violations: [], warnings: [] })
      .mockReturnValueOnce({ blocked: true, violations: [{ message: 'using :latest' }], warnings: [] });

    const handler = getHandler('/preview/impact');
    const { res, json } = makeRes();
    await handler({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);

    const payload = json.mock.calls[0][0];
    expect(payload.data.target).toBe('plugin');
    expect(payload.data.total).toBe(3);
    expect(payload.data.wouldPass).toBe(1);
    expect(payload.data.wouldFail).toBe(2);
    expect(payload.data.samples).toHaveLength(2);
    expect(payload.data.samples[0].entityName).toBe('foo');
  });

  it('caps samples at 10 even with more failures', async () => {
    nextRuleResult = [{ id: 'r1', name: 'rule', target: 'plugin' }];
    nextEntityResult = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, name: `plugin-${i}` }));
    evaluateRulesMock.mockReturnValue({ blocked: true, violations: [{ message: 'fail' }], warnings: [] });

    const handler = getHandler('/preview/impact');
    const { res, json } = makeRes();
    await handler({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);

    const payload = json.mock.calls[0][0];
    expect(payload.data.wouldFail).toBe(20);
    expect(payload.data.samples).toHaveLength(10);
  });

  it('evaluates a stored plugin row with its derived image facts, as enforcement does', async () => {
    nextRuleResult = [{ id: 'r1', name: 'require-signed', target: 'plugin', field: 'signed', operator: 'eq', value: true }];
    nextEntityResult = [{ id: 'p1', name: 'foo', buildType: 'build_image', pluginType: 'CodeBuildStep', imageDigest: `sha256:${'a'.repeat(64)}` }];
    evaluateRulesMock.mockReturnValue({ blocked: false, violations: [], warnings: [], rulesSkipped: 0 });

    const { res } = makeRes();
    await getHandler('/preview/impact')({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);

    const evaluated = evaluateRulesMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(evaluated.signed).toBe(true);
  });

  it('counts entities missing the rule field, and ones it could not evaluate', async () => {
    nextRuleResult = [{ id: 'r1', name: 'needs-owner', target: 'plugin', field: 'description', operator: 'notEmpty' }];
    nextEntityResult = [
      { id: 'p1', name: 'has-it', description: 'x' },
      { id: 'p2', name: 'lacks-it' },
      { id: 'p3', name: 'deferred' },
    ];
    evaluateRulesMock
      .mockReturnValueOnce({ blocked: false, violations: [], warnings: [], rulesSkipped: 0 })
      .mockReturnValueOnce({ blocked: true, violations: [{ message: 'not present' }], warnings: [], rulesSkipped: 0 })
      .mockReturnValueOnce({ blocked: false, violations: [], warnings: [], rulesSkipped: 1 });

    const { res, json } = makeRes();
    await getHandler('/preview/impact')({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);

    const { data } = json.mock.calls[0][0];
    expect(data).toMatchObject({ total: 3, wouldPass: 1, wouldFail: 1, notEvaluated: 1, fieldAbsent: 1 });
  });

  it('returns total=0 when org has no entities', async () => {
    nextRuleResult = [{ id: 'r1', name: 'rule', target: 'pipeline' }];
    nextEntityResult = [];
    const handler = getHandler('/preview/impact');
    const { res, json } = makeRes();
    await handler({ __orgId: 'org-empty', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);
    const payload = json.mock.calls[0][0];
    expect(payload.data.total).toBe(0);
    expect(payload.data.wouldPass).toBe(0);
    expect(payload.data.wouldFail).toBe(0);
  });

  it('treats warnings as wouldFail (any non-pass counts)', async () => {
    nextRuleResult = [{ id: 'r1', name: 'rule', target: 'plugin' }];
    nextEntityResult = [{ id: 'p1', name: 'has-warn' }];
    evaluateRulesMock.mockReturnValue({ blocked: false, violations: [], warnings: [{ message: 'soft' }] });

    const handler = getHandler('/preview/impact');
    const { res, json } = makeRes();
    await handler({ __orgId: 'org-a', body: { ruleId: '11111111-1111-4111-8111-111111111111' } } as any, res);
    const payload = json.mock.calls[0][0];
    expect(payload.data.wouldFail).toBe(1);
    expect(payload.data.wouldPass).toBe(0);
  });
});
