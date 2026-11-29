// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A rule's effective window must not be inverted: `effectiveUntil` before
 * `effectiveFrom` is a rule that is never in force, which the server used to
 * store silently. Create refuses it in the schema; update refuses it against
 * the window the rule would END UP with — a single bound sent is compared with
 * the stored rule's other bound.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { routeHandler } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const ruleCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const ruleUpdate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const ruleFindById = jest.fn<(...a: unknown[]) => Promise<unknown>>();

const realApiCore = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ sendError: realApiCore.sendError }));
jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: {
    create: (...a: unknown[]) => ruleCreate(...a),
    update: (...a: unknown[]) => ruleUpdate(...a),
    findById: (...a: unknown[]) => ruleFindById(...a),
  },
}));
jest.unstable_mockModule('../src/helpers/inherited-rule-guard.js', () => ({ rejectIfInheritedRule: async () => false }));

const { createCreateRuleRoutes } = await import('../src/routes/create-rules.js');
const { createUpdateRuleRoutes } = await import('../src/routes/update-rules.js');

const ID = '33333333-3333-4333-8333-333333333333';
const EARLY = '2026-01-01T00:00:00.000Z';
const LATE = '2026-06-01T00:00:00.000Z';
const INVERTED = 'effectiveUntil: effectiveUntil must be on or after effectiveFrom';

function call(router: unknown, method: 'post' | 'put', path: string, body: Record<string, unknown>) {
  const json = jest.fn();
  const res = { headersSent: false, status: jest.fn(() => res), json, setHeader: jest.fn() } as any;
  const req = {
    params: { id: ID },
    body,
    headers: {},
    user: { sub: 'u-1', organizationId: 'org-a' },
    context: { identity: { orgId: 'org-a', userId: 'u-1' }, requestId: 'r-1', log: jest.fn() },
  } as any;
  return routeHandler(router, method, path)(req, res).then(() => ({
    status: res.status.mock.calls.at(-1)?.[0],
    body: json.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined,
  }));
}

const createRule = (extra: Record<string, unknown>) =>
  call(createCreateRuleRoutes(), 'post', '/', { name: 'r', target: 'plugin', ...extra });
const updateRule = (extra: Record<string, unknown>) => call(createUpdateRuleRoutes(), 'put', '/:id', extra);

beforeEach(() => {
  jest.clearAllMocks();
  ruleCreate.mockImplementation(async (data) => ({ id: ID, ...(data as object) }));
  ruleUpdate.mockImplementation(async (_id, data) => ({ id: ID, name: 'r', ...(data as object) }));
  ruleFindById.mockResolvedValue({ id: ID, name: 'r', effectiveFrom: new Date(EARLY), effectiveUntil: new Date(LATE) });
});

function expectInverted(r: { status: unknown; body?: Record<string, unknown> }) {
  expect(r.status).toBe(400);
  expect(JSON.stringify(r.body)).toContain('VALIDATION_ERROR');
  expect(JSON.stringify(r.body)).toContain(INVERTED);
}

describe('POST /compliance/rules — effective window', () => {
  it('refuses effectiveUntil before effectiveFrom', async () => {
    expectInverted(await createRule({ effectiveFrom: LATE, effectiveUntil: EARLY }));
    expect(ruleCreate).not.toHaveBeenCalled();
  });

  it('accepts an ordered window, an equal one, and a single bound', async () => {
    expect((await createRule({ effectiveFrom: EARLY, effectiveUntil: LATE })).status).toBe(201);
    expect((await createRule({ effectiveFrom: EARLY, effectiveUntil: EARLY })).status).toBe(201);
    expect((await createRule({ effectiveUntil: EARLY })).status).toBe(201);
  });
});

describe('PUT /compliance/rules/:id — effective window', () => {
  it('refuses both bounds sent inverted', async () => {
    expectInverted(await updateRule({ effectiveFrom: LATE, effectiveUntil: EARLY }));
    expect(ruleUpdate).not.toHaveBeenCalled();
  });

  it('refuses an effectiveUntil before the STORED effectiveFrom', async () => {
    ruleFindById.mockResolvedValue({ id: ID, name: 'r', effectiveFrom: new Date(LATE), effectiveUntil: null });
    expectInverted(await updateRule({ effectiveUntil: EARLY }));
    expect(ruleUpdate).not.toHaveBeenCalled();
  });

  it('refuses an effectiveFrom after the STORED effectiveUntil', async () => {
    ruleFindById.mockResolvedValue({ id: ID, name: 'r', effectiveFrom: null, effectiveUntil: new Date(EARLY) });
    expectInverted(await updateRule({ effectiveFrom: LATE }));
    expect(ruleUpdate).not.toHaveBeenCalled();
  });

  it('accepts a bound that fits the stored one, and clearing the other bound', async () => {
    expect((await updateRule({ effectiveUntil: '2026-03-01T00:00:00.000Z' })).status).toBe(200);
    // Moving `from` past the stored `until` is fine when the same request clears `until`.
    expect((await updateRule({ effectiveFrom: '2027-01-01T00:00:00.000Z', effectiveUntil: null })).status).toBe(200);
    expect(ruleUpdate).toHaveBeenCalledTimes(2);
  });
});
