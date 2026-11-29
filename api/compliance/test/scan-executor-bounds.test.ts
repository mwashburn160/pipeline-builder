// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The scan's entity safety bound (`COMPLIANCE_SCAN_ENTITY_MAX_TOTAL`) holds on
 * EVERY page, the short last one included. It was only checked after a FULL
 * page, so a final short page could carry the total past the bound and the scan
 * completed over more entities than it promised to materialize.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// Pages of 2; a bound of 2. Entities arrive as a full page (2) then a short one
// (1) → 3 > 2, crossed on the SHORT page.
process.env.COMPLIANCE_SCAN_ENTITY_PAGE_SIZE = '2';
process.env.COMPLIANCE_SCAN_ENTITY_MAX_TOTAL = '2';

const updateSets: Record<string, unknown>[] = [];
const selectPages: unknown[][] = [];
const updateReturning: unknown[][] = [];

function chain(terminal: () => Promise<unknown[]>): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  for (const n of ['from', 'where', 'orderBy', 'limit', 'returning']) c[n] = () => c;
  c.set = (payload: Record<string, unknown>) => { updateSets.push(payload); return c; };
  (c as { then: unknown }).then = (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) => terminal().then(res, rej);
  return c;
}

const evaluateEntity = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ recordAudit: jest.fn() }));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter: () => undefined }));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  schema: {
    complianceScan: { id: 'id', status: 'status' },
    plugin: { id: 'pid', isActive: 'pactive', orgId: 'porg' },
    pipeline: { id: 'plid', isActive: 'plactive', orgId: 'plorg' },
  },
  runWithTenantContext: (_c: unknown, fn: () => unknown) => fn(),
  withTenantTx: (fn: (tx: unknown) => unknown) => fn({
    select: () => chain(() => Promise.resolve(selectPages.shift() ?? [])),
    update: () => chain(() => Promise.resolve(updateReturning.shift() ?? [{ id: 'scan-1' }])),
  }),
}));
jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: { findActiveByOrgAndTarget: async () => [{ id: 'rule-1' }] },
}));
jest.unstable_mockModule('../src/services/compliance-exemption-service.js', () => ({
  complianceExemptionService: { getActiveExemptionsForEntities: async () => new Map() },
}));
jest.unstable_mockModule('../src/helpers/org-hierarchy-client.js', () => ({ resolveParentOrgId: async () => undefined }));
jest.unstable_mockModule('../src/helpers/evaluate-entity.js', () => ({ evaluateEntity }));
jest.unstable_mockModule('../src/helpers/compliance-check-log.js', () => ({ logComplianceCheck: async () => undefined }));
jest.unstable_mockModule('../src/helpers/compliance-notifier.js', () => ({
  notifyComplianceBlock: async () => undefined,
  notifyComplianceWarnings: async () => undefined,
}));

const { executeScan } = await import('../src/helpers/scan-executor.js');

describe('scan entity safety bound', () => {
  it('fails the scan when the SHORT last page carries the total past the bound', async () => {
    updateReturning.push([{ id: 'scan-1', status: 'running', orgId: 'org-1', target: 'plugin', userId: 'u', triggeredBy: 'manual' }]);
    selectPages.push([{ id: 'p1' }, { id: 'p2' }], [{ id: 'p3' }]);

    await executeScan('scan-1');

    expect(evaluateEntity).not.toHaveBeenCalled();
    expect(updateSets.some((s) => s.status === 'failed')).toBe(true);
    expect(updateSets.some((s) => s.status === 'completed')).toBe(false);
  });
});
