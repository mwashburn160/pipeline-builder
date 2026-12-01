// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import {
  EXPECTED_OUTCOMES,
  INSPECT_CONNECTION_ACTION_CAPABILITY,
  INSPECT_CONNECTION_CAPABILITY,
  INSPECT_CONNECTION_STATES,
  inspectConnectionRepositoryProblem,
  parseRunnerCapabilities,
  RUN_REQUEST_ACTIONS,
  RUNNER_ACTIONS,
  RUNNER_ERRORS,
  runnerSupportsAction,
} from '../src/types/pipeline-runners.js';
import {
  parseInspectionStartedReply,
  parseInspectionStatusReply,
  parseRepositorySnapshot,
  REPOSITORY_BUILD_FILES,
  REPOSITORY_MAX_WORKFLOWS,
  REPOSITORY_WORKFLOWS_DIR,
} from '../src/types/pipeline-source.js';

const b64 = (s: string) => Buffer.from(s).toString('base64');

const snapshot = {
  branch: 'main',
  listings: {
    '': [{ name: 'package.json', type: 'file' }, { name: '.github', type: 'dir' }],
    '.github/workflows': [{ name: 'ci.yml', type: 'file' }],
  },
  files: { 'package.json': b64('{"scripts":{"test":"jest"}}'), '.github/workflows/ci.yml': b64('on: push') },
  languages: { TypeScript: 1200, Shell: 80 },
};

describe('inspect_connection_start / inspect_connection_status', () => {
  it('are signed actions with their own outcomes, never recorded as run requests', () => {
    expect(RUNNER_ACTIONS).toEqual(expect.arrayContaining(['inspect_connection_start', 'inspect_connection_status']));
    expect(EXPECTED_OUTCOMES.inspect_connection_start).toEqual(['inspection_started']);
    expect(EXPECTED_OUTCOMES.inspect_connection_status).toEqual(['inspection_status']);
    expect(RUN_REQUEST_ACTIONS as readonly string[]).not.toContain('inspect_connection_start');
    expect(RUN_REQUEST_ACTIONS as readonly string[]).not.toContain('inspect_connection_status');
  });

  it('are gated by inspect_connection:1, which a pong may report', () => {
    expect(INSPECT_CONNECTION_ACTION_CAPABILITY).toEqual({
      inspect_connection_start: INSPECT_CONNECTION_CAPABILITY,
      inspect_connection_status: INSPECT_CONNECTION_CAPABILITY,
    });
    expect(runnerSupportsAction(['sources:1', 'inspect:1'], 'inspect_connection_start')).toBe(false);
    expect(runnerSupportsAction(['inspect_connection:1'], 'inspect_connection_status')).toBe(true);
    expect(parseRunnerCapabilities(['inspect_connection:1', 'x'])).toEqual(['inspect_connection:1']);
  });

  it('has runner refusals of its own', () => {
    expect(RUNNER_ERRORS.INSPECT_BUILD_NOT_FOUND).toMatchObject({ httpStatus: 404, category: 'runner' });
    expect(RUNNER_ERRORS.INSPECT_REGION_UNSUPPORTED).toMatchObject({ httpStatus: 409, category: 'runner' });
    expect(RUNNER_ERRORS.INSPECT_BUSY).toMatchObject({ httpStatus: 409, category: 'runner' });
  });
});

describe('inspectConnectionRepositoryProblem', () => {
  it('accepts a host and an owner/…/repo path', () => {
    expect(inspectConnectionRepositoryProblem({ host: 'github.com', path: 'acme/api' })).toBeNull();
    expect(inspectConnectionRepositoryProblem({ host: 'gitlab.example.com', path: 'group/sub/api' })).toBeNull();
  });

  it('refuses a path that could leave the repository URL, a bad host, and extra fields', () => {
    for (const path of ['acme', 'acme/..', '../api', 'acme//api', 'acme/a?b', 'acme/a#b', 'a b/c']) {
      expect(inspectConnectionRepositoryProblem({ host: 'github.com', path })).not.toBeNull();
    }
    expect(inspectConnectionRepositoryProblem({ host: 'GitHub.com', path: 'a/b' })).not.toBeNull();
    expect(inspectConnectionRepositoryProblem({ host: 'github.com/x', path: 'a/b' })).not.toBeNull();
    expect(inspectConnectionRepositoryProblem({ host: 'github.com', path: 'a/b', extra: 1 })).not.toBeNull();
  });
});

describe('the shared build-file list', () => {
  it('is what both the analyzer and the inspect build read', () => {
    expect(REPOSITORY_BUILD_FILES).toEqual(['package.json', 'buildspec.yml', 'buildspec.yaml', 'Dockerfile', '.gitlab-ci.yml', 'bitbucket-pipelines.yml']);
    expect(REPOSITORY_WORKFLOWS_DIR).toBe('.github/workflows');
    expect(REPOSITORY_MAX_WORKFLOWS).toBe(3);
  });
});

describe('parseRepositorySnapshot', () => {
  it('accepts what the inspect build writes', () => {
    expect(parseRepositorySnapshot(snapshot)).toEqual(snapshot);
    expect(parseRepositorySnapshot({ ...snapshot, branch: null })).toEqual({ ...snapshot, branch: null });
  });

  it('refuses paths that could leave the repository', () => {
    expect(parseRepositorySnapshot({ ...snapshot, files: { '../etc/passwd': b64('x') } })).toBeNull();
    expect(parseRepositorySnapshot({ ...snapshot, listings: { 'a/../b': [] } })).toBeNull();
  });

  it('refuses oversized or malformed parts', () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}`, type: 'file' }));
    expect(parseRepositorySnapshot({ ...snapshot, listings: { '': many } })).toBeNull();
    expect(parseRepositorySnapshot({ ...snapshot, listings: { '': [{ name: 'x', type: 'symlink' }] } })).toBeNull();
    const files = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, b64('x')]));
    expect(parseRepositorySnapshot({ ...snapshot, files })).toBeNull();
    expect(parseRepositorySnapshot({ ...snapshot, files: { 'package.json': 'not base64!' } })).toBeNull();
    expect(parseRepositorySnapshot({ ...snapshot, languages: { Go: 'lots' } })).toBeNull();
    expect(parseRepositorySnapshot({ ...snapshot, extra: true })).toBeNull();
    expect(parseRepositorySnapshot('nope')).toBeNull();
  });
});

describe('inspection replies', () => {
  it('parses the started reply: a build of this runner\'s inspect project', () => {
    expect(parseInspectionStartedReply({ buildId: 'pipeline-builder-inspect-r1:0b9d8c1e-3a4f-4b5c-8d7e-1f2a3b4c5d6e' }))
      .toEqual({ buildId: 'pipeline-builder-inspect-r1:0b9d8c1e-3a4f-4b5c-8d7e-1f2a3b4c5d6e' });
    expect(parseInspectionStartedReply({ buildId: 'arn:aws:codebuild:x' })).toBeNull();
    expect(parseInspectionStartedReply({})).toBeNull();
  });

  it('parses a status: a snapshot only when succeeded, a failed phase only when failed', () => {
    expect(INSPECT_CONNECTION_STATES).toEqual(['queued', 'running', 'succeeded', 'failed', 'timed_out']);
    expect(parseInspectionStatusReply({ state: 'running' })).toEqual({ state: 'running' });
    expect(parseInspectionStatusReply({ state: 'succeeded', snapshot })).toEqual({ state: 'succeeded', snapshot });
    expect(parseInspectionStatusReply({ state: 'succeeded' })).toBeNull();
    expect(parseInspectionStatusReply({ state: 'running', snapshot })).toBeNull();
    expect(parseInspectionStatusReply({ state: 'failed', failedPhase: 'source' })).toEqual({ state: 'failed', failedPhase: 'source' });
    expect(parseInspectionStatusReply({ state: 'failed', failedPhase: 'nope' })).toBeNull();
    expect(parseInspectionStatusReply({ state: 'later' })).toBeNull();
  });
});
