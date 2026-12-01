// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The inspect build's collector, RUN: the buildspec is rendered, its python
 * script is taken out of the heredoc and run against a real git repository —
 * the snapshot must pass api-core's parser, hold exactly the files the
 * analyzer reads, and never follow a symlink out of the clone.
 */

import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from '@jest/globals';
import { parseRepositorySnapshot, REPOSITORY_BUILD_FILES } from '@pipeline-builder/api-core/pipeline-source';
import { parse } from 'yaml';
import { inspectBuildspec } from '../src/utils/inspect-buildspec.js';

const hasPython = spawnSync('python3', ['--version']).status === 0;

/** The collector script inside the buildspec's first command. */
function collectorScript(): string {
  const spec = parse(inspectBuildspec()) as { phases: { build: { commands: string[] } } };
  const first = spec.phases.build.commands[0]!;
  const lines = first.split('\n');
  expect(lines[0]).toBe("cat > /tmp/pb-collect.py <<'PB_COLLECT'");
  const end = lines.indexOf('PB_COLLECT');
  expect(end).toBeGreaterThan(1);
  return lines.slice(1, end).join('\n');
}

describe('inspectBuildspec', () => {
  it('is a buildspec that writes, runs and uploads the collector', () => {
    const spec = parse(inspectBuildspec()) as { version: number; phases: { build: { commands: string[] } } };
    expect(spec.version).toBe(0.2);
    expect(spec.phases.build.commands.slice(1)).toEqual([
      'python3 /tmp/pb-collect.py > /tmp/pb-snapshot.json',
      'aws s3 cp /tmp/pb-snapshot.json "s3://${INSPECT_RESULTS_BUCKET}/${CODEBUILD_BUILD_ID#*:}.json" --only-show-errors',
    ]);
  });

  it('reads the analyzer\'s own build-file list', () => {
    expect(collectorScript()).toContain(`BUILD_FILES = ${JSON.stringify(REPOSITORY_BUILD_FILES)}`);
  });
});

(hasPython ? describe : describe.skip)('the collector, run against a clone', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pb-inspect-'));
  const repo = path.join(dir, 'repo');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function run(env: Record<string, string>): unknown {
    const script = path.join(dir, 'collect.py');
    writeFileSync(script, collectorScript());
    const out = execFileSync('python3', [script], { env: { PATH: process.env.PATH ?? '', CODEBUILD_SRC_DIR: repo, ...env }, encoding: 'utf8' });
    return JSON.parse(out);
  }

  mkdirSync(path.join(repo, '.github/workflows'), { recursive: true });
  mkdirSync(path.join(repo, 'services/api'), { recursive: true });
  writeFileSync(path.join(repo, 'package.json'), '{"scripts":{"test":"jest"}}');
  writeFileSync(path.join(repo, 'Dockerfile'), 'FROM node:22');
  writeFileSync(path.join(repo, 'index.ts'), 'export const x = 1;\n');
  writeFileSync(path.join(repo, '.github/workflows/ci.yml'), 'on: push');
  writeFileSync(path.join(repo, '.github/workflows/notes.txt'), 'not a workflow');
  writeFileSync(path.join(repo, 'services/api/package.json'), '{"scripts":{"build":"tsc"}}');
  writeFileSync(path.join(repo, 'services/api/main.py'), 'print(1)\n');
  // Over the per-file cap: skipped, like a direct read.
  writeFileSync(path.join(repo, 'buildspec.yaml'), 'x'.repeat(128 * 1024 + 1));
  // A symlink out of the clone: never followed, never listed.
  symlinkSync('/etc/hosts', path.join(repo, 'buildspec.yml'));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-qm', 'init']);

  it('collects what the analyzer reads, and the snapshot passes the parser', () => {
    const raw = run({ INSPECT_BRANCH: '', INSPECT_SUBDIRECTORY: 'services/api' });
    const snapshot = parseRepositorySnapshot(raw);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.branch).toBe('main');
    expect(Object.keys(snapshot!.listings).sort()).toEqual(['', '.github/workflows', 'services/api']);
    expect(snapshot!.listings['']!.map((e) => e.name)).not.toContain('buildspec.yml');
    expect(snapshot!.listings['']!.map((e) => e.name)).not.toContain('.git');
    expect(Object.keys(snapshot!.files).sort()).toEqual(['.github/workflows/ci.yml', 'Dockerfile', 'package.json', 'services/api/package.json']);
    expect(Buffer.from(snapshot!.files['services/api/package.json']!, 'base64').toString()).toBe('{"scripts":{"build":"tsc"}}');
    expect(Object.keys(snapshot!.languages).sort()).toEqual(['Dockerfile', 'Python', 'TypeScript']);
  });

  it('names the branch it was given, and refuses to leave the clone through the subdirectory', () => {
    const raw = run({ INSPECT_BRANCH: 'release/1', INSPECT_SUBDIRECTORY: '../..' }) as { branch: string; listings: Record<string, unknown> };
    expect(raw.branch).toBe('release/1');
    expect(Object.keys(raw.listings).sort()).toEqual(['', '.github/workflows']);
  });
});
