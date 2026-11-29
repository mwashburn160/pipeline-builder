// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { validateFormState } from '../src/types/props-validation';
import { createInitialFormState, createEmptyStep, createEmptyStage, createEmptyPlugin } from '../src/types/form-types';
import type { FormBuilderState } from '../src/types/form-types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function validState(): FormBuilderState {
  const state = createInitialFormState();
  state.project = 'my-project';
  state.organization = 'my-org';
  state.synth.sourceType = 'github';
  state.synth.github.repo = 'owner/repo';
  state.synth.plugin.name = 'synth-plugin';
  return state;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('validateFormState', () => {
  it('should return no errors for valid state', () => {
    const errors = validateFormState(validState());
    expect(Object.keys(errors)).toHaveLength(0);
  });

  it('should require project', () => {
    const state = validState();
    state.project = '';
    const errors = validateFormState(state);
    expect(errors.project).toBe('Project is required');
  });

  it('never requires the organization: the server sets the org identity', () => {
    const state = validState();
    state.organization = '  ';
    expect(validateFormState(state).organization).toBeUndefined();
  });

  it('checks the project against the naming limits, and a templated one not at all', () => {
    const state = validState();
    state.organization = 'acme';
    state.project = 'web app';
    expect(validateFormState(state).project).toMatch(/letters, digits, hyphens/);
    state.project = 'a'.repeat(87);
    expect(validateFormState(state).project).toMatch(/at most 86 characters/);
    state.project = '{{ vars.app }}';
    expect(validateFormState(state).project).toBeUndefined();
  });

  it('checks a typed pipeline name against CodePipeline (empty = derived)', () => {
    const state = validState();
    state.pipelineName = 'bad name';
    expect(validateFormState(state).pipelineName).toMatch(/only letters, digits/);
    state.pipelineName = '';
    expect(validateFormState(state).pipelineName).toBeUndefined();
  });

  describe('synth source validation', () => {
    it('should require s3 bucket name', () => {
      const state = validState();
      state.synth.sourceType = 's3';
      state.synth.s3.bucketName = '';
      const errors = validateFormState(state);
      expect(errors['synth.s3.bucketName']).toBe('Bucket name is required');
    });

    it('should require github repo', () => {
      const state = validState();
      state.synth.sourceType = 'github';
      state.synth.github.repo = '';
      const errors = validateFormState(state);
      expect(errors['synth.github.repo']).toBe('Repository is required');
    });

    it('should require github repo format owner/repo', () => {
      const state = validState();
      state.synth.sourceType = 'github';
      state.synth.github.repo = 'invalid-repo';
      const errors = validateFormState(state);
      expect(errors['synth.github.repo']).toBe('Format: owner/repo');
    });

    it('accepts a template placeholder as the github repo (a template body is filled in at instantiate)', () => {
      const state = validState();
      state.synth.sourceType = 'github';
      state.synth.github.repo = '{{ vars.repo }}';
      expect(validateFormState(state)['synth.github.repo']).toBeUndefined();
    });

    it('should accept valid github repo format', () => {
      const state = validState();
      state.synth.sourceType = 'github';
      state.synth.github.repo = 'owner/repo';
      const errors = validateFormState(state);
      expect(errors['synth.github.repo']).toBeUndefined();
    });

    it('should require codestar repo', () => {
      const state = validState();
      state.synth.sourceType = 'codestar';
      state.synth.codestar.repo = '';
      state.synth.codestar.connectionArn = 'arn:aws:codestar-connections:us-east-1:123456789012:connection/abc';
      const errors = validateFormState(state);
      expect(errors['synth.codestar.repo']).toBe('Repository is required');
    });

    it('should require codestar connection ARN', () => {
      const state = validState();
      state.synth.sourceType = 'codestar';
      state.synth.codestar.repo = 'my-repo';
      state.synth.codestar.connectionArn = '';
      const errors = validateFormState(state);
      expect(errors['synth.codestar.connectionArn']).toBe('Connection ARN is required');
    });

    it('refuses a connection ARN that is not a CodeConnections connection, as the service does', () => {
      const state = validState();
      state.synth.sourceType = 'codestar';
      state.synth.codestar.repo = 'acme/web';
      state.synth.codestar.connectionArn = 'arn:aws:iam::123456789012:role/x';
      expect(validateFormState(state)['synth.codestar.connectionArn']).toMatch(/source connection/);
      state.synth.codestar.connectionArn = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc-123';
      expect(validateFormState(state)['synth.codestar.connectionArn']).toBeUndefined();
    });
  });

  it('should require synth plugin name', () => {
    const state = validState();
    state.synth.plugin.name = '';
    const errors = validateFormState(state);
    expect(errors['synth.plugin.name']).toBe('Plugin name is required');
  });

  describe('role validation', () => {
    it('should require roleArn when type is roleArn', () => {
      const state = validState();
      state.role.type = 'roleArn';
      state.role.roleArn = '';
      const errors = validateFormState(state);
      expect(errors['role.roleArn']).toBe('Role ARN is required');
    });

    it('should require roleName when type is roleName', () => {
      const state = validState();
      state.role.type = 'roleName';
      state.role.roleName = '';
      const errors = validateFormState(state);
      expect(errors['role.roleName']).toBe('Role name is required');
    });

    it('should not require role when type is none', () => {
      const state = validState();
      state.role.type = 'none';
      const errors = validateFormState(state);
      expect(errors['role.roleArn']).toBeUndefined();
      expect(errors['role.roleName']).toBeUndefined();
    });
  });

  describe('stage validation', () => {
    it('should require stage name', () => {
      const state = validState();
      const step = createEmptyStep();
      step.plugin.name = 'test-plugin';
      state.stages = [{ ...createEmptyStage(), stageName: '', steps: [step] }];
      const errors = validateFormState(state);
      expect(errors['stages.0.stageName']).toBe('Stage name is required');
    });

    it('should require at least one step per stage', () => {
      const state = validState();
      state.stages = [{ ...createEmptyStage(), stageName: 'build', steps: [] }];
      const errors = validateFormState(state);
      expect(errors['stages.0.steps']).toBe('Stage must have at least one step');
    });

    it('should require plugin name in steps', () => {
      const state = validState();
      const step = createEmptyStep();
      step.plugin = createEmptyPlugin();
      state.stages = [{ ...createEmptyStage(), stageName: 'build', steps: [step] }];
      const errors = validateFormState(state);
      expect(errors['stages.0.steps.0.plugin.name']).toBe('Plugin name is required');
    });

    it('should validate multiple stages and steps', () => {
      const state = validState();
      const step1 = createEmptyStep();
      step1.plugin.name = 'plugin-a';
      const step2 = createEmptyStep();
      // step2 has empty plugin name

      state.stages = [
        { ...createEmptyStage(), stageName: 'build', steps: [step1] },
        { ...createEmptyStage(), stageName: '', steps: [step2] },
      ];
      const errors = validateFormState(state);
      expect(errors['stages.1.stageName']).toBe('Stage name is required');
      expect(errors['stages.1.steps.0.plugin.name']).toBe('Plugin name is required');
      expect(errors['stages.0.stageName']).toBeUndefined();
      expect(errors['stages.0.steps.0.plugin.name']).toBeUndefined();
    });
  });

  describe('OIDC role trust conditions', () => {
    const oidc = (conditions: string) => {
      const state = validState();
      state.role.type = 'oidc';
      state.role.oidcIssuer = 'https://token.actions.githubusercontent.com';
      state.role.oidcConditions = conditions;
      return validateFormState(state);
    };

    it('requires a :sub condition (an OIDC role without one trusts every repository)', () => {
      expect(oidc('')['role.oidcConditions']).toMatch(/subject condition is required/);
      expect(oidc('token.actions.githubusercontent.com:aud=sts.amazonaws.com')['role.oidcConditions']).toBeDefined();
    });

    it('refuses a wildcard-only subject', () => {
      expect(oidc('token.actions.githubusercontent.com:sub=*')['role.oidcConditions']).toBeDefined();
    });

    it('accepts a scoped subject', () => {
      expect(oidc('token.actions.githubusercontent.com:sub=repo:acme/app:ref:refs/heads/main')['role.oidcConditions']).toBeUndefined();
    });
  });
});
