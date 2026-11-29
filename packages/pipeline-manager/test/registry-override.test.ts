// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { defaultPipelineName, pipelineStackName } from '../src/config/cli.constants.js';
import { bakePlatformRegistry, buildRegistryPayload, identityMismatchWarning, readDeployedNames, readStepManifest, registryOverrideFromBaseUrl } from '../src/utils/registry.js';

describe('registryOverrideFromBaseUrl', () => {
  it.each([
    ['https://p.example.com', { pullHost: 'p.example.com', pullPort: 443 }],
    ['http://p.example.com', { pullHost: 'p.example.com', pullPort: 80 }],
    ['https://p.example.com:8443', { pullHost: 'p.example.com', pullPort: 8443 }],
  ])('maps %s', (url, expected) => {
    expect(registryOverrideFromBaseUrl(url as string)).toEqual(expected);
  });

  it.each([undefined, '', 'garbage'])('returns undefined for %s', (bad) => {
    expect(registryOverrideFromBaseUrl(bad as string | undefined)).toBeUndefined();
  });
});

describe('bakePlatformRegistry', () => {
  const saved = process.env.IMAGE_REGISTRY_PULL_HOST;
  beforeEach(() => { delete process.env.IMAGE_REGISTRY_PULL_HOST; });
  afterEach(() => {
    if (saved === undefined) delete process.env.IMAGE_REGISTRY_PULL_HOST;
    else process.env.IMAGE_REGISTRY_PULL_HOST = saved;
  });

  it('bakes the pull target from the base URL', () => {
    const props: Record<string, unknown> = {};
    bakePlatformRegistry(props, 'https://p.example.com');
    expect(props.registry).toEqual({ pullHost: 'p.example.com', pullPort: 443 });
  });

  it('is a no-op when IMAGE_REGISTRY_PULL_HOST is set (explicit env wins)', () => {
    process.env.IMAGE_REGISTRY_PULL_HOST = 'operator.example.com';
    const props: Record<string, unknown> = {};
    bakePlatformRegistry(props, 'https://p.example.com');
    expect(props.registry).toBeUndefined();
  });

  it('is a no-op for an unparseable/absent base URL', () => {
    const props: Record<string, unknown> = {};
    bakePlatformRegistry(props, undefined);
    bakePlatformRegistry(props, 'garbage');
    expect(props.registry).toBeUndefined();
  });
});

describe('readStepManifest', () => {
  it('reads the manifest the synth app wrote into the cloud assembly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pb-manifest-'));
    const steps = [{ stageName: 'test-wave', actionName: 'jest', pluginId: 'pl-1', pluginName: 'jest', pluginVersion: '1.0.0', imageDigest: null }];
    writeFileSync(join(dir, 'pb-step-manifest.json'), JSON.stringify(steps));
    await expect(readStepManifest(dir)).resolves.toEqual(steps);
  });

  it('returns undefined when absent or malformed (registration proceeds without it)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pb-manifest-'));
    await expect(readStepManifest(dir)).resolves.toBeUndefined();
    writeFileSync(join(dir, 'pb-step-manifest.json'), '{"not":"an array"}');
    await expect(readStepManifest(dir)).resolves.toBeUndefined();
  });
});

describe('buildRegistryPayload stack name', () => {
  // The registry must record the SAME stack name the synth app deploys
  // (boilerplate.ts), or audit-stacks reports a live stack as orphaned.
  it('records the derived stack name', async () => {
    const payload = await buildRegistryPayload(
      { id: 'pl-1', project: 'spring_boot', organization: 'system' },
      'us-east-1',
    );
    // An underscore pair is rewritten with the raw-pair hash (never the hyphen pair's stack).
    expect(payload.stackName).toBe(pipelineStackName('spring_boot', 'system'));
    expect(payload.stackName).toMatch(/^spring-boot-system-[0-9a-f]{8}$/);
  });

  // Regression: the platform stores project/organization SANITIZED
  // (`spring-boot` -> `spring_boot`) while the synth app names the stack and the
  // CodePipeline from the RAW `props` it is handed. Deriving the registry names
  // from the record recorded `spring-boot-system-<hash>` for a stack deployed as
  // `spring-boot-system`, so audit-stacks reported it orphaned.
  it('derives the stack and pipeline names from the synth props, not the sanitized record', async () => {
    const payload = await buildRegistryPayload(
      {
        id: 'pl-1',
        project: 'spring_boot',
        organization: 'acme',
        props: { project: 'Spring-Boot', organization: 'Acme' },
      },
      'us-east-1',
    );
    expect(payload.stackName).toBe('spring-boot-acme');
    expect(payload.stackName).toBe(pipelineStackName('Spring-Boot', 'Acme'));
    expect(payload.pipelineName).toBe(defaultPipelineName('Acme', 'Spring-Boot'));
  });

  // The synth resolves the pipeline's self-references (PipelineBuilder →
  // resolvePipelineProps) before naming the stack, so a templated `project` must
  // be registered under the resolved value, not the placeholder text.
  it('derives the names from the RESOLVED props when project is templated', async () => {
    const payload = await buildRegistryPayload(
      {
        id: 'pl-1',
        project: 'app',
        organization: 'acme',
        props: { project: '{{ vars.service }}', organization: 'acme', vars: { service: 'checkout' } },
      },
      'us-east-1',
    );
    expect(payload.stackName).toBe(pipelineStackName('checkout', 'acme'));
    expect(payload.pipelineName).toBe(defaultPipelineName('acme', 'checkout'));
  });

  it('records the synth props pipelineName over the record\'s (the CodePipeline is named from props)', async () => {
    const payload = await buildRegistryPayload(
      {
        id: 'pl-1',
        pipelineName: 'record-name',
        project: 'app',
        organization: 'acme',
        props: { project: 'app', organization: 'acme', pipelineName: 'deployed-name' },
      },
      'us-east-1',
    );
    expect(payload.pipelineName).toBe('deployed-name');
  });
});

/** A cloud assembly holding one pipeline stack, named as the synth named it. */
function assembly(stackName: string, pipelineName: unknown, opts: { explicitStackName?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'pb-assembly-'));
  const template = { Resources: { Pipeline: { Type: 'AWS::CodePipeline::Pipeline', Properties: { Name: pipelineName } }, Role: { Type: 'AWS::IAM::Role' } } };
  writeFileSync(join(dir, 'Stack.template.json'), JSON.stringify(template));
  const artifacts: Record<string, unknown> = {
    [opts.explicitStackName ? 'Stack' : stackName]: {
      type: 'aws:cloudformation:stack',
      properties: { templateFile: 'Stack.template.json', ...(opts.explicitStackName ? { stackName } : {}) },
    },
    Tree: { type: 'cdk:tree', properties: { file: 'tree.json' } },
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: '36.0.0', artifacts }));
  return dir;
}

describe('the registry records the names ACTUALLY deployed', () => {
  const PIPE = { id: 'pl-1', orgId: 'org-1', project: 'web', organization: 'acme', props: { project: 'web', organization: 'acme' } };

  it('sends no project / organization / orgId — the platform reads the record itself', async () => {
    const payload = await buildRegistryPayload(PIPE, 'us-east-1');
    expect(payload).toEqual({
      pipelineId: 'pl-1',
      region: 'us-east-1',
      pipelineName: defaultPipelineName('acme', 'web'),
      stackName: pipelineStackName('web', 'acme'),
    });
  });

  it('reads the stack and CodePipeline names from the deployed cloud assembly', async () => {
    const dir = assembly('edited-stack', 'edited-pipeline');
    expect(await readDeployedNames(dir)).toEqual({ stackName: 'edited-stack', pipelineName: 'edited-pipeline' });
    const payload = await buildRegistryPayload(PIPE, 'us-east-1', dir);
    expect(payload).toMatchObject({ stackName: 'edited-stack', pipelineName: 'edited-pipeline' });
  });

  it('honours an explicit stackName in the manifest', async () => {
    expect(await readDeployedNames(assembly('real-name', 'p', { explicitStackName: true }))).toEqual({ stackName: 'real-name', pipelineName: 'p' });
  });

  it('falls back to the derivation the synth used when there is no readable assembly, or the name is a token', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'pb-assembly-'));
    expect(await readDeployedNames(empty)).toBeUndefined();
    expect(await readDeployedNames(assembly('s', { 'Fn::Join': ['', ['a']] }))).toEqual({ stackName: 's' });
    const payload = await buildRegistryPayload(PIPE, 'us-east-1', assembly('s', { Ref: 'X' }));
    expect(payload).toMatchObject({ stackName: 's', pipelineName: defaultPipelineName('acme', 'web') });
  });

  it('warns when the platform reports the deployed names differ from the record\'s', () => {
    const msg = identityMismatchWarning({
      success: true,
      data: { identityMismatch: { expected: { pipelineName: 'acme-web-pipeline', stackName: 'web-acme' }, actual: { pipelineName: 'x-web-pipeline', stackName: 'web-x' } } },
    });
    expect(msg).toMatch(/x-web-pipeline/);
    expect(msg).toMatch(/acme-web-pipeline/);
    expect(msg).toMatch(/runners/);
    expect(identityMismatchWarning({ success: true, data: { identityMismatch: null } })).toBeUndefined();
    expect(identityMismatchWarning(undefined)).toBeUndefined();
  });
});
