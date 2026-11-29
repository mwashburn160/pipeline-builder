// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline's identity on every write path, against a REAL Postgres (PGlite +
 * the shipped init script, as the app role under RLS):
 *
 *  - create: the organization is the caller's org IDENTITY (platform's slug,
 *    a team's `<root>-<team>`), never the body's; a different one is a 400; the
 *    project must fit the derived names; a project whose sanitized slot is
 *    another pipeline's different project is a 409; an `?upsert=true` that
 *    would rename a registered pipeline is a 409;
 *  - update: the project and organization are fixed, and once registered the
 *    derived CodePipeline / stack names are too;
 *  - registry: the server derives the expected names; the names actually
 *    deployed are recorded, with `identityMismatch` when they differ.
 */

import { randomUUID } from 'node:crypto';
import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ recordAudit: () => {} }));
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  recordPipelineResolution: jest.fn(), resolveContractPlugin: jest.fn(), checkPluginContracts: jest.fn(), formatContractViolations: jest.fn(),
}));

const { createOnePipeline, preparePipelineCreate, pipelineUpdateIdentityRefusal } = await import('../src/helpers/pipeline-write.js');
const { setPipelineOrganizationFetch } = await import('../src/helpers/pipeline-organization.js');
const { pipelineRegistryService } = await import('../src/services/pipeline-registry-service.js');
const { runWithTenantContext } = await import('@pipeline-builder/pipeline-data');
const { defaultPipelineName, pipelineStackName } = await import('@pipeline-builder/api-core');

process.env.JWT_SECRET ||= 'pipeline-naming-test-secret';

let tdb: TenantTestDb;
const ROOT = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER = 'user-1';
const IDENTITY = 'acme';

const req = () => ({
  headers: {},
  query: {},
  user: { sub: USER, organizationId: ROOT, organizationName: 'Acme Corp', permissions: ['pipelines:write'], role: 'admin' },
  context: { identity: { orgId: ROOT, userId: USER } },
}) as never;

const asOrg = <T>(fn: () => Promise<T>) => runWithTenantContext({ orgId: ROOT, isSuperAdmin: false }, fn);
const synth = { plugin: { name: 'cdk-synth' } };

async function prepare(body: Record<string, unknown>, upsert = false) {
  return asOrg(() => preparePipelineCreate(req(), body as never, ROOT, { upsert }));
}

async function create(body: Record<string, unknown>, upsert = false) {
  return asOrg(async () => {
    const prepared = await preparePipelineCreate(req(), body as never, ROOT, { upsert });
    if ('rejection' in prepared) throw new Error(prepared.rejection.message);
    const outcome = await createOnePipeline(req(), body as never, prepared, { orgId: ROOT, userId: USER, serviceAuth: 'Bearer s', upsert });
    if (outcome.status !== 'saved') throw new Error(outcome.status);
    return outcome.pipeline;
  });
}

const register = (pipelineId: string, deployed: { pipelineName?: string; stackName?: string } = {}) =>
  asOrg(() => pipelineRegistryService.upsert({ pipelineId, orgId: ROOT, region: 'us-east-1', ...deployed }));

beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); setPipelineOrganizationFetch(null); });
beforeEach(async () => {
  setPipelineOrganizationFetch(async () => ({ organization: IDENTITY }));
  await tdb.asOwner((q) => q.exec('DELETE FROM pipeline_run_requests; DELETE FROM pipeline_registry; DELETE FROM pipelines;'));
});

describe('create: the organization is the caller\'s org identity', () => {
  it('an omitted organization is set from platform, in the record and in props', async () => {
    const p = await create({ project: 'shop', props: { project: 'shop', synth } });
    expect(p.organization).toBe('acme');
    expect((p.props as unknown as Record<string, unknown>).organization).toBe('acme');
    expect(p.pipelineName).toBe('acme-shop-pipeline');
  });

  it('the identity (any case) is accepted', async () => {
    const p = await create({ project: 'shop', organization: 'ACME', props: { project: 'shop', organization: 'acme', synth } });
    expect(p.organization).toBe('acme');
  });

  it('a different organization, top-level or in props, is refused with 400 PIPELINE_ORGANIZATION_MISMATCH', async () => {
    for (const body of [
      { project: 'shop', organization: 'neubig', props: { project: 'shop', synth } },
      { project: 'shop', props: { project: 'shop', organization: 'Acme Corp', synth } },
    ]) {
      const out = await prepare(body);
      expect(out).toMatchObject({ rejection: { status: 400, code: 'PIPELINE_ORGANIZATION_MISMATCH', details: { expected: 'acme' } } });
      expect((out as { rejection: { message: string } }).rejection.message).toMatch(/"acme"/);
    }
  });

  it('a team creates under <root>-<team>, so its names start with the root slug', async () => {
    setPipelineOrganizationFetch(async () => ({ organization: 'acme-frontend' }));
    const p = await create({ project: 'web', props: { project: 'web', synth } });
    expect(p.organization).toBe('acme-frontend');
    expect(p.pipelineName).toBe('acme-frontend-web-pipeline');
  });

  it('platform unreachable: the create is refused (503), never named after a guess', async () => {
    setPipelineOrganizationFetch(async () => { throw new Error('ECONNREFUSED'); });
    await expect(prepare({ project: 'shop', props: { project: 'shop', synth } })).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('create: the project must fit the derived names', () => {
  it('a project with characters outside the allowed set is a 400 PIPELINE_NAME_INVALID', async () => {
    await expect(prepare({ project: 'my app', props: { project: 'my app', synth } }))
      .resolves.toMatchObject({ rejection: { status: 400, code: 'PIPELINE_NAME_INVALID', details: { field: 'project' } } });
  });

  it('a project too long for the 100-character CodePipeline name is refused, naming the limit', async () => {
    const out = await prepare({ project: 'a'.repeat(87), props: { project: 'a'.repeat(87), synth } });
    expect(out).toMatchObject({ rejection: { status: 400, code: 'PIPELINE_NAME_INVALID', details: { field: 'project', maxLength: 86 } } });
    expect((out as { rejection: { message: string } }).rejection.message).toMatch(/100-character/);
    const ok = await create({ project: 'a'.repeat(86), props: { project: 'a'.repeat(86), synth } });
    expect(ok.pipelineName!.length).toBe(100);
    expect(pipelineStackName('a'.repeat(86), 'acme').length).toBeLessThanOrEqual(128);
  });

  it('a templated project is checked by the value it resolves to', async () => {
    const bad = { project: '{{ vars.app }}', props: { project: '{{ vars.app }}', vars: { app: 'x'.repeat(90) }, synth } };
    await expect(prepare(bad)).resolves.toMatchObject({ rejection: { code: 'PIPELINE_NAME_INVALID' } });
    const p = await create({ project: '{{ vars.app }}', props: { project: '{{ vars.app }}', vars: { app: 'shop' }, synth } });
    expect(p.pipelineName).toBe('acme-shop-pipeline');
  });

  it('an explicit pipeline name must be a CodePipeline name', async () => {
    await expect(prepare({ project: 'shop', pipelineName: 'x'.repeat(101), props: { project: 'shop', synth } }))
      .resolves.toMatchObject({ rejection: { code: 'PIPELINE_NAME_INVALID', details: { field: 'pipelineName' } } });
  });
});

describe('create: slot collision', () => {
  it('spring_boot after spring-boot is a 409 PIPELINE_PROJECT_COLLISION naming the existing project', async () => {
    await create({ project: 'spring-boot', props: { project: 'spring-boot', synth } });
    for (const upsert of [false, true]) {
      const out = await prepare({ project: 'spring_boot', props: { project: 'spring_boot', synth } }, upsert);
      expect(out).toMatchObject({ rejection: { status: 409, code: 'PIPELINE_PROJECT_COLLISION', details: { existingProject: 'spring-boot' } } });
    }
  });

  it('the same project in another case is the same pipeline, not a collision', async () => {
    await create({ project: 'shop', props: { project: 'shop', synth } });
    await expect(prepare({ project: 'Shop', props: { project: 'Shop', synth } }, true)).resolves.not.toHaveProperty('rejection');
  });

  it('an upsert that would rename a REGISTERED pipeline is a 409 PIPELINE_IDENTITY_FROZEN', async () => {
    const p = await create({ project: 'shop', props: { project: 'shop', synth } });
    await register(p.id);
    await expect(prepare({ project: 'shop', pipelineName: 'acme-renamed', props: { project: 'shop', synth } }, true))
      .resolves.toMatchObject({ rejection: { status: 409, code: 'PIPELINE_IDENTITY_FROZEN' } });
    await expect(prepare({ project: 'shop', props: { project: 'shop', synth } }, true)).resolves.not.toHaveProperty('rejection');
  });
});

describe('update: identity', () => {
  const stored = () => create({ project: 'shop', props: { project: 'shop', synth } });
  const refusal = (existing: Awaited<ReturnType<typeof stored>>, update: Record<string, unknown>) =>
    asOrg(() => pipelineUpdateIdentityRefusal(existing, update, ROOT));

  it('props with another organization are refused with 400 PIPELINE_ORGANIZATION_MISMATCH', async () => {
    const existing = await stored();
    await expect(refusal(existing, { props: { project: 'shop', organization: 'other', synth } }))
      .resolves.toMatchObject({ status: 400, code: 'PIPELINE_ORGANIZATION_MISMATCH' });
  });

  it('props with another project are refused with 400 PIPELINE_PROJECT_IMMUTABLE', async () => {
    const existing = await stored();
    await expect(refusal(existing, { props: { project: 'shop2', organization: 'acme', synth } }))
      .resolves.toMatchObject({ status: 400, code: 'PIPELINE_PROJECT_IMMUTABLE' });
    await expect(refusal(existing, { props: { project: 'Shop', organization: 'acme', synth } })).resolves.toBeNull();
  });

  it('a rename is allowed before registration and frozen after (409 PIPELINE_IDENTITY_FROZEN)', async () => {
    const existing = await stored();
    const rename = { pipelineName: 'acme-shop-main', props: { ...(existing.props as object), pipelineName: 'acme-shop-main' } };
    await expect(refusal(existing, rename)).resolves.toBeNull();
    await register(existing.id);
    const frozen = await refusal(existing, rename);
    expect(frozen).toMatchObject({
      status: 409,
      code: 'PIPELINE_IDENTITY_FROZEN',
      details: { current: { pipelineName: 'acme-shop-pipeline' }, next: { pipelineName: 'acme-shop-main' } },
    });
    expect(frozen!.message).toMatch(/orphan/);
    // A props edit that keeps the names is fine.
    await expect(refusal(existing, { props: { ...(existing.props as object), stages: [] } })).resolves.toBeNull();
  });

  it('while a runner deploy is in flight (not yet registered), a rename is frozen too; a finished one frees it', async () => {
    const existing = await stored();
    const rename = { pipelineName: 'acme-shop-main', props: { ...(existing.props as object), pipelineName: 'acme-shop-main' } };
    const requestId = randomUUID();
    await tdb.asOwner((q) => q.query(
      `INSERT INTO pipeline_run_requests (id, org_id, pipeline_id, action, requested_by, expires_at, status)
       VALUES ($1, $2, $3, 'deploy', $4, now() + interval '1 hour', 'deploying')`,
      [requestId, ROOT, existing.id, USER],
    ));
    await expect(refusal(existing, rename)).resolves.toMatchObject({
      status: 409, code: 'PIPELINE_IDENTITY_FROZEN', details: { lock: 'deploying' },
    });
    // The upsert path is frozen alike.
    await expect(prepare({ project: 'shop', pipelineName: 'acme-renamed', props: { project: 'shop', synth } }, true))
      .resolves.toMatchObject({ rejection: { status: 409, code: 'PIPELINE_IDENTITY_FROZEN' } });
    await tdb.asOwner((q) => q.query('UPDATE pipeline_run_requests SET status = \'failed\' WHERE id = $1', [requestId]));
    await expect(refusal(existing, rename)).resolves.toBeNull();
  });

  it('once registered, a templated project that resolves differently is frozen too', async () => {
    const existing = await create({ project: '{{ vars.app }}', props: { project: '{{ vars.app }}', vars: { app: 'shop' }, synth } });
    await register(existing.id);
    await expect(refusal(existing, { props: { project: '{{ vars.app }}', organization: 'acme', vars: { app: 'other' }, synth } }))
      .resolves.toMatchObject({ code: 'PIPELINE_IDENTITY_FROZEN' });
  });
});

describe('registry: expected names derived, actual names recorded', () => {
  const row = (pipelineId: string) => tdb.asOwner((q) => q.query<{ pipeline_name: string; stack_name: string; project: string; organization: string; identity_mismatch: unknown }>(
    'SELECT pipeline_name, stack_name, project, organization, identity_mismatch FROM pipeline_registry WHERE pipeline_id = $1', [pipelineId],
  )).then((r) => r.rows[0]);

  it('no names sent (the dashboard dialog): the derived names, no mismatch', async () => {
    const p = await create({ project: 'shop', props: { project: 'shop', synth } });
    const result = await register(p.id);
    expect(result).toMatchObject({ pipelineName: 'acme-shop-pipeline', stackName: 'shop-acme', identityMismatch: null });
    expect(await row(p.id)).toEqual({ pipeline_name: 'acme-shop-pipeline', stack_name: 'shop-acme', project: 'shop', organization: 'acme', identity_mismatch: null });
  });

  it('names actually deployed that differ: recorded, with the mismatch', async () => {
    const p = await create({ project: 'shop', props: { project: 'shop', synth } });
    const result = await register(p.id, { pipelineName: 'neubig-shop-pipeline', stackName: 'shop-neubig' });
    const mismatch = {
      expected: { pipelineName: 'acme-shop-pipeline', stackName: 'shop-acme' },
      actual: { pipelineName: 'neubig-shop-pipeline', stackName: 'shop-neubig' },
    };
    expect(result).toMatchObject({ pipelineName: 'neubig-shop-pipeline', stackName: 'shop-neubig', identityMismatch: mismatch });
    expect((await row(p.id))!.identity_mismatch).toEqual(mismatch);
    // A later registration under the expected names clears it.
    await register(p.id, { pipelineName: 'acme-shop-pipeline', stackName: 'shop-acme' });
    expect((await row(p.id))!.identity_mismatch).toBeNull();
  });

  it('first event: the event\'s CodePipeline name is recorded, and a differing one flagged', async () => {
    const p = await create({ project: 'shop', props: { project: 'shop', synth } });
    await pipelineRegistryService.registerFromFirstEvent([{ pipelineId: p.id, region: 'us-east-1', pipelineName: 'neubig-shop-pipeline' }], [ROOT]);
    expect(await row(p.id)).toMatchObject({
      pipeline_name: 'neubig-shop-pipeline',
      stack_name: 'shop-acme',
      identity_mismatch: {
        expected: { pipelineName: 'acme-shop-pipeline', stackName: 'shop-acme' },
        actual: { pipelineName: 'neubig-shop-pipeline', stackName: 'shop-acme' },
      },
    });
  });

  it('an unknown pipeline is still refused', async () => {
    await expect(register(randomUUID())).rejects.toThrow('PR_PIPELINE_NOT_OWNED');
  });

  it('derivation sanity', () => {
    expect(defaultPipelineName('acme', 'shop')).toBe('acme-shop-pipeline');
  });
});
