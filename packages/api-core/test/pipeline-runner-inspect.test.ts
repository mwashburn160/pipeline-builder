// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import {
  EXPECTED_OUTCOMES,
  INSPECT_MAX_READS,
  RUN_REQUEST_ACTIONS,
  RUNNER_ACTIONS,
  runnerSupportsAction,
} from '../src/types/pipeline-runners.js';
import { parseRepositoryReadBody, parseRunnerRepositoryReads, repositoryReadProblem } from '../src/types/pipeline-source.js';

describe('inspect_repository', () => {
  it('is a signed action with its own outcome, never recorded as a run request', () => {
    expect(RUNNER_ACTIONS).toContain('inspect_repository');
    expect(EXPECTED_OUTCOMES.inspect_repository).toEqual(['repository_reads']);
    expect(RUN_REQUEST_ACTIONS as readonly string[]).not.toContain('inspect_repository');
  });

  it('is a baseline action every runner speaks — no capability gates it', () => {
    expect(runnerSupportsAction([], 'inspect_repository')).toBe(true);
  });
});

describe('repositoryReadProblem', () => {
  it('accepts the three reads the GitHub analyzer makes', () => {
    expect(repositoryReadProblem({ kind: 'repo' })).toBeNull();
    expect(repositoryReadProblem({ kind: 'languages' })).toBeNull();
    expect(repositoryReadProblem({ kind: 'contents', path: '', ref: 'main' })).toBeNull();
    expect(repositoryReadProblem({ kind: 'contents', path: '.github/workflows', ref: 'feature/login' })).toBeNull();
  });

  it('refuses a path that could leave the repository, and anything else', () => {
    for (const path of ['../x', 'a/../b', 'a//b', './a', '/a', 'a/', 'a\nb', 'x'.repeat(501)]) {
      expect(repositoryReadProblem({ kind: 'contents', path, ref: 'main' })).not.toBeNull();
    }
    expect(repositoryReadProblem({ kind: 'contents', path: 'a', ref: '' })).not.toBeNull();
    expect(repositoryReadProblem({ kind: 'contents', path: 'a', ref: 'a b' })).not.toBeNull();
    expect(repositoryReadProblem({ kind: 'commits' })).not.toBeNull();
    expect(repositoryReadProblem(null)).not.toBeNull();
  });
});

describe('parseRunnerRepositoryReads', () => {
  it('keeps one status (and body) per read', () => {
    expect(parseRunnerRepositoryReads({ results: [{ status: 200, body: { a: 1 } }, { status: 404 }] }))
      .toEqual([{ status: 200, body: { a: 1 } }, { status: 404 }]);
  });

  it('refuses a malformed reply', () => {
    expect(parseRunnerRepositoryReads({})).toBeNull();
    expect(parseRunnerRepositoryReads({ results: [{ status: 'ok' }] })).toBeNull();
    expect(parseRunnerRepositoryReads({ results: [{ status: 99 }] })).toBeNull();
    expect(parseRunnerRepositoryReads({ results: Array.from({ length: INSPECT_MAX_READS + 1 }, () => ({ status: 404 })) })).toBeNull();
  });
});

describe('parseRepositoryReadBody', () => {
  it('keeps only what the analyzer reads from the repository', () => {
    expect(parseRepositoryReadBody({ kind: 'repo' }, {
      default_branch: 'main', description: 'd', topics: ['a'], private: true, visibility: 'private', owner: { login: 'x' },
    })).toEqual({ default_branch: 'main', description: 'd', topics: ['a'], private: true, visibility: 'private' });
    expect(parseRepositoryReadBody({ kind: 'repo' }, { default_branch: 7 })).toBeNull();
  });

  it('keeps a language map of finite numbers', () => {
    expect(parseRepositoryReadBody({ kind: 'languages' }, { Python: 120 })).toEqual({ Python: 120 });
    expect(parseRepositoryReadBody({ kind: 'languages' }, { Python: 'lots' })).toBeNull();
  });

  it('keeps a listing as names and types, or one base64 file', () => {
    const read = { kind: 'contents', path: '', ref: 'main' } as const;
    expect(parseRepositoryReadBody(read, [{ name: 'a.py', type: 'file', sha: 'x' }, { name: 'src', type: 'dir' }, { name: 'l', type: 'symlink' }]))
      .toEqual([{ name: 'a.py', type: 'file' }, { name: 'src', type: 'dir' }]);
    expect(parseRepositoryReadBody(read, { name: 'Dockerfile', type: 'file', encoding: 'base64', content: 'RlJPTQ==', size: 4 }))
      .toEqual({ name: 'Dockerfile', type: 'file', encoding: 'base64', content: 'RlJPTQ==' });
    expect(parseRepositoryReadBody(read, { name: 'x', type: 'file', encoding: 'utf8', content: 'a' })).toBeNull();
  });

  it('drops listing entries whose names are not one path segment (as the snapshot parser does)', () => {
    const read = { kind: 'contents', path: '', ref: 'main' } as const;
    expect(parseRepositoryReadBody(read, [
      { name: '..', type: 'dir' }, { name: '.', type: 'dir' }, { name: 'a/b', type: 'file' }, { name: 'q?x', type: 'file' }, { name: 'ok.py', type: 'file' },
    ])).toEqual([{ name: 'ok.py', type: 'file' }]);
  });

  it('refuses a language map with a negative byte count (as the snapshot parser does)', () => {
    expect(parseRepositoryReadBody({ kind: 'languages' }, { Python: -1 })).toBeNull();
  });
});
