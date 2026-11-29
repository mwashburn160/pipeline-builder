// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import {
  CONNECTION_ARN_PATTERN,
  GITHUB_TOKEN_STORE_COMMAND,
  githubOwnerProblem,
  githubTokenSecretName,
  githubTokenStoreCommand,
  gitBranchProblem,
  pipelineSourceProblem,
  subdirectoryProblem,
} from '../src/types/pipeline-source.js';

const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-1111-2222-3333-444455556666';

describe('pipelineSourceProblem', () => {
  it('refuses a pipeline without a source', () => {
    expect(pipelineSourceProblem(undefined)).toEqual(expect.objectContaining({ field: 'synth.source' }));
    expect(pipelineSourceProblem(null)).toEqual(expect.objectContaining({ field: 'synth.source' }));
    expect(pipelineSourceProblem({})).toEqual(expect.objectContaining({ field: 'synth.source.type' }));
  });

  it('refuses an unknown source type', () => {
    expect(pipelineSourceProblem({ type: 'svn', options: {} })?.field).toBe('synth.source.type');
  });

  it('refuses a codestar source with no connection ARN, or one that is not a CodeConnections ARN', () => {
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'acme/app' } })).toEqual(
      expect.objectContaining({ field: 'synth.source.options.connectionArn', message: expect.stringContaining('source connection') }),
    );
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'acme/app', connectionArn: '' } })?.field).toBe('synth.source.options.connectionArn');
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'acme/app', connectionArn: 'arn:aws:iam::123456789012:role/x' } })?.field).toBe('synth.source.options.connectionArn');
  });

  it('refuses a codestar source without an owner/repo', () => {
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'app', connectionArn: ARN } })?.field).toBe('synth.source.options.repo');
  });

  it('accepts a complete codestar source (both ARN service prefixes, partitions)', () => {
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'acme/app', branch: 'main', connectionArn: ARN, trigger: 'AUTO' } })).toBeNull();
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'group/sub/app', connectionArn: 'arn:aws-us-gov:codestar-connections:us-gov-west-1:123456789012:connection/abc-123' } })).toBeNull();
  });

  it('checks the required option of every other source type', () => {
    expect(pipelineSourceProblem({ type: 'github', options: { repo: 'acme/app' } })).toBeNull();
    expect(pipelineSourceProblem({ type: 'github', options: {} })?.field).toBe('synth.source.options.repo');
    expect(pipelineSourceProblem({ type: 's3', options: { bucketName: 'b' } })).toBeNull();
    expect(pipelineSourceProblem({ type: 's3', options: {} })?.field).toBe('synth.source.options.bucketName');
    expect(pipelineSourceProblem({ type: 'codecommit', options: { repositoryName: 'r' } })).toBeNull();
    expect(pipelineSourceProblem({ type: 'codecommit' })?.field).toBe('synth.source.options');
  });

  it('refuses an unknown trigger', () => {
    expect(pipelineSourceProblem({ type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN, trigger: 'PUSH' } })?.field).toBe('synth.source.options.trigger');
  });

  it('CONNECTION_ARN_PATTERN matches only connection ARNs', () => {
    expect(CONNECTION_ARN_PATTERN.test(ARN)).toBe(true);
    expect(CONNECTION_ARN_PATTERN.test(`${ARN}/extra`)).toBe(false);
    expect(CONNECTION_ARN_PATTERN.test('arn:aws:codeconnections:us-east-1:123:connection/x')).toBe(false);
  });
});

describe('gitBranchProblem / subdirectoryProblem', () => {
  it('accepts ordinary branch names and refuses unsafe refs', () => {
    expect(gitBranchProblem('main')).toBeNull();
    expect(gitBranchProblem('release/1.2')).toBeNull();
    for (const bad of ['', '/main', 'main/', 'a..b', 'a b', 'a//b', '-x', 'x.lock', 'a~1']) {
      expect(gitBranchProblem(bad)).not.toBeNull();
    }
  });

  it('accepts relative subdirectories and refuses traversal or absolute paths', () => {
    expect(subdirectoryProblem('')).toBeNull();
    expect(subdirectoryProblem('services/api')).toBeNull();
    for (const bad of ['/abs', '../up', 'a/../b', 'a/./b', 'a//b', 'a/', 'a\\b', 'x y']) {
      expect(subdirectoryProblem(bad)).not.toBeNull();
    }
  });
});

describe('per-owner GitHub tokens', () => {
  it('names the org default and the per-owner secret (owner lowercased)', () => {
    expect(githubTokenSecretName('org-1')).toBe('pipeline-builder/org-1/github-token');
    expect(githubTokenSecretName('org-1', 'AcmeCorp')).toBe('pipeline-builder/org-1/github-token/acmecorp');
    expect(githubTokenSecretName('org-1', 'acme', 'custom-prefix')).toBe('custom-prefix/org-1/github-token/acme');
  });

  it('refuses an owner outside GitHub\'s grammar', () => {
    for (const bad of ['', '-acme', 'acme-', 'ac--me', 'a/b', 'a'.repeat(40), 'acme_corp']) {
      expect(githubOwnerProblem(bad)).not.toBeNull();
      expect(() => githubTokenSecretName('org-1', bad)).toThrow();
    }
    expect(githubOwnerProblem('acme-corp-2')).toBeNull();
  });

  it('renders the store command, with --owner for an owner', () => {
    expect(GITHUB_TOKEN_STORE_COMMAND).toBe('pipeline-manager infra store-github-token --region <region>');
    expect(githubTokenStoreCommand()).toBe(GITHUB_TOKEN_STORE_COMMAND);
    expect(githubTokenStoreCommand('AcmeCorp')).toBe('pipeline-manager infra store-github-token --region <region> --owner acmecorp');
    expect(githubTokenStoreCommand(undefined, 'eu-west-2')).toBe('pipeline-manager infra store-github-token --region eu-west-2');
  });
});
