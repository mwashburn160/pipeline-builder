// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import {
  ORG_SLUG_PATTERN,
  pipelineOrganizationIdentity,
  CODEPIPELINE_NAME_MAX_LENGTH,
  STACK_NAME_MAX_LENGTH,
  derivedPipelineNameLength,
  maxProjectLength,
  pipelineNameError,
  projectNameError,
} from '../src/types/pipeline-naming.js';
import { defaultPipelineName, pipelineStackName } from '../src/utils/pipeline-identity.js';

describe('pipeline naming limits', () => {
  it('predicts exactly the length defaultPipelineName derives (clean and lossy pairs)', () => {
    for (const [org, project] of [['acme', 'shop'], ['acme', 'spring_boot'], ['Acme Corp', 'my.app'], ['a-b', 'c']] as const) {
      expect(derivedPipelineNameLength(org, project)).toBe(defaultPipelineName(org, project).length);
    }
  });

  it('accepts a project whose derived names fit, at exactly the maximum length', () => {
    const clean = 'a'.repeat(maxProjectLength('acme', 'abc'));
    expect(projectNameError(clean, 'acme')).toBeNull();
    expect(defaultPipelineName('acme', clean).length).toBe(CODEPIPELINE_NAME_MAX_LENGTH);
    expect(pipelineStackName(clean, 'acme').length).toBeLessThanOrEqual(STACK_NAME_MAX_LENGTH);

    const lossy = `${'b'.repeat(maxProjectLength('acme', 'a_b') - 2)}_b`;
    expect(projectNameError(lossy, 'acme')).toBeNull();
    expect(defaultPipelineName('acme', lossy).length).toBe(CODEPIPELINE_NAME_MAX_LENGTH);
  });

  it('refuses one character more, naming the limit', () => {
    const tooLong = 'a'.repeat(maxProjectLength('acme', 'abc') + 1);
    const message = projectNameError(tooLong, 'acme');
    expect(message).toMatch(/at most 86 characters/);
    expect(message).toMatch(/100-character limit/);
  });

  it('refuses characters outside the allowed set', () => {
    expect(projectNameError('my app', 'acme')).toMatch(/letters, digits, hyphens/);
    expect(projectNameError('-app', 'acme')).toMatch(/start with a letter or digit/);
    expect(projectNameError('a/b', 'acme')).not.toBeNull();
    expect(projectNameError('{{ vars.app }}', 'acme')).not.toBeNull();
    expect(projectNameError('spring_boot.v2', 'acme')).toBeNull();
  });

  it('requires a project', () => {
    expect(projectNameError('  ', 'acme')).toBe('Project is required');
  });

  it('checks an explicit pipeline name against CodePipeline', () => {
    expect(pipelineNameError('acme-shop-pipeline')).toBeNull();
    expect(pipelineNameError('x'.repeat(101))).toMatch(/at most 100/);
    expect(pipelineNameError('bad name')).toMatch(/only letters/);
  });
});

describe('org slugs and the organization identity', () => {
  it('a slug is 2-20 lowercase letters and digits, letter first — no hyphen, no underscore', () => {
    for (const ok of ['acme', 'acmecorp2', 'ab', 'a'.repeat(20)]) expect(ORG_SLUG_PATTERN.test(ok)).toBe(true);
    for (const bad of ['acme-corp', 'acme_corp', '9lives', 'a', 'a'.repeat(21), 'Acme']) expect(ORG_SLUG_PATTERN.test(bad)).toBe(false);
  });

  it('the identity has exactly one hyphen per level', () => {
    expect(pipelineOrganizationIdentity('acme')).toBe('acme');
    expect(pipelineOrganizationIdentity('frontend', 'acme')).toBe('acme-frontend');
  });

  it('a team identity of two maximal slugs still leaves a usable project length', () => {
    const team = pipelineOrganizationIdentity('b'.repeat(20), 'a'.repeat(20));
    expect(maxProjectLength(team, 'web')).toBe(49);
    expect(maxProjectLength(team)).toBe(40);
  });
});
