// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import { pipelineOrganizationIdentity } from '../src/types/pipeline-naming.js';
import { defaultPipelineName, pipelineIdentityHash, pipelineStackName } from '../src/utils/pipeline-identity.js';

describe('pipelineIdentityHash', () => {
  it('is null for a clean pair (letters, digits, hyphens; case-insensitive)', () => {
    expect(pipelineIdentityHash('spring-boot', 'acme')).toBeNull();
    expect(pipelineIdentityHash('Api2', 'Acme-Corp')).toBeNull();
  });

  it('hashes an underscore pair: `_` and `-` derive the same names, so the hash keeps them apart', () => {
    expect(pipelineIdentityHash('spring_boot', 'acme')).toMatch(/^[0-9a-f]{8}$/);
    expect(pipelineIdentityHash('my_app', 'acme_corp')).toMatch(/^[0-9a-f]{8}$/);
  });

  it('is a stable 8-hex hash for a pair outside the clean set, distinct per raw input', () => {
    const a = pipelineIdentityHash('spring.boot', 'acme');
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(pipelineIdentityHash('spring.boot', 'acme')).toBe(a);
    expect(pipelineIdentityHash('Spring.Boot', 'ACME')).toBe(a);
    expect(pipelineIdentityHash('spring@boot', 'acme')).not.toBe(a);
  });

  it('separates project from organization unambiguously', () => {
    expect(pipelineIdentityHash('a.b', 'c')).not.toBe(pipelineIdentityHash('a', 'b.c'));
    expect(pipelineIdentityHash('a:b', 'c')).not.toBe(pipelineIdentityHash('a', 'b:c'));
  });
});

describe('defaultPipelineName', () => {
  it('keeps <org>-<project>-pipeline for a clean pair; the organization keeps its hyphens', () => {
    expect(defaultPipelineName('my-org', 'my-project')).toBe('my-org-my_project-pipeline');
  });

  it('names a team pipeline after its identity, so it starts with the root slug and a hyphen', () => {
    const team = pipelineOrganizationIdentity('frontend', 'acme');
    expect(team).toBe('acme-frontend');
    expect(defaultPipelineName(team, 'web')).toBe('acme-frontend-web-pipeline');
    expect(defaultPipelineName(team, 'web').startsWith('acme-')).toBe(true);
    expect(defaultPipelineName(pipelineOrganizationIdentity('acme'), 'web')).toBe('acme-web-pipeline');
  });

  it('keeps a team pipeline distinct from a root pipeline whose project holds the team slug', () => {
    expect(defaultPipelineName('acme-frontend', 'web')).not.toBe(defaultPipelineName('acme', 'frontend-web'));
  });

  it('gives a team identity a stable, valid stack name', () => {
    const a = pipelineStackName('web', 'acme-frontend');
    expect(a).toBe(pipelineStackName('web', 'acme-frontend'));
    expect(a).toMatch(/^web-acme-frontend-[0-9a-f]{8}$/);
    expect(a).not.toBe(pipelineStackName('web-acme', 'frontend'));
  });

  it('appends the hash for an underscore pair, so it never shares a name with the hyphen pair', () => {
    expect(defaultPipelineName('acme', 'spring_boot')).toBe(`acme-spring_boot-pipeline-${pipelineIdentityHash('spring_boot', 'acme')}`);
    expect(defaultPipelineName('acme', 'spring_boot')).not.toBe(defaultPipelineName('acme', 'spring-boot'));
  });

  it('appends the hash for a pair outside the clean set', () => {
    expect(defaultPipelineName('acme', 'my.app'))
      .toBe(`acme-my_app-pipeline-${pipelineIdentityHash('my.app', 'acme')}`);
    expect(defaultPipelineName('acme', 'my.app')).not.toBe(defaultPipelineName('acme', 'my_app'));
  });
});
