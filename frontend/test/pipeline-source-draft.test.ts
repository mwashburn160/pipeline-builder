// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create review's source edits (src/lib/pipeline-source-draft.ts):
 *  - Source connection / Branch / Run on push patch the draft's source without
 *    a regeneration, leaving the rest of the config alone;
 *  - the Ask-agent path carries a branch / subdirectory as the browse URL the
 *    server parses (GitHub /tree/, GitLab /-/tree/, Bitbucket /src/).
 */

import { describe, it, expect } from '@jest/globals';
import { applySourceOverrides, browseUrl, draftSource } from '@/lib/pipeline-source-draft';
import type { BuilderProps } from '@/types';

const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc-123';
const DRAFT: BuilderProps = {
  project: 'web',
  synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
} as BuilderProps;

describe('applySourceOverrides', () => {
  it('sets the connection, branch and trigger of a codestar source, copying (never mutating) the draft', () => {
    const out = applySourceOverrides(DRAFT, { source: { type: 'codestar', connectionArn: ARN }, branch: 'develop', runOnPush: false });
    expect(draftSource(out)).toEqual({ type: 'codestar', options: { repo: 'acme/web', branch: 'develop', trigger: 'NONE', connectionArn: ARN } });
    expect(draftSource(DRAFT)?.options).toEqual({ repo: 'acme/web', branch: 'main', trigger: 'AUTO' });
    expect((out.synth as { plugin: unknown }).plugin).toEqual({ name: 'cdk-synth' });
  });

  it('leaves fields it was not given, and drops an emptied connection', () => {
    const withArn = applySourceOverrides(DRAFT, { source: { type: 'codestar', connectionArn: ARN } });
    expect(draftSource(withArn)?.options).toEqual({ repo: 'acme/web', branch: 'main', trigger: 'AUTO', connectionArn: ARN });
    expect(draftSource(applySourceOverrides(withArn, { source: { type: 'codestar', connectionArn: '' } }))?.options).not.toHaveProperty('connectionArn');
  });

  it('turns a codestar draft into a token-less GitHub source: repo, branch and trigger only', () => {
    const withArn = applySourceOverrides(DRAFT, { source: { type: 'codestar', connectionArn: ARN } });
    const cloned = { ...withArn, synth: { ...withArn.synth, source: { type: 'codestar', options: { ...draftSource(withArn)!.options, codeBuildCloneOutput: true } } } } as BuilderProps;
    const out = applySourceOverrides(cloned, { source: { type: 'github' }, branch: 'develop' });
    expect(draftSource(out)).toEqual({ type: 'github', options: { repo: 'acme/web', branch: 'develop', trigger: 'AUTO' } });
  });

  it('turns a GitHub draft back into a codestar source with the connection, never keeping a token', () => {
    const github = { ...DRAFT, synth: { source: { type: 'github', options: { repo: 'a/b', branch: 'main', token: 'secretsmanager:x', trigger: 'NONE' } } } } as BuilderProps;
    expect(draftSource(applySourceOverrides(github, { source: { type: 'codestar', connectionArn: ARN } })))
      .toEqual({ type: 'codestar', options: { repo: 'a/b', branch: 'main', trigger: 'NONE', connectionArn: ARN } });
  });

  it('never changes an s3 or codecommit source', () => {
    const s3 = { ...DRAFT, synth: { source: { type: 's3', options: { bucketName: 'b' } } } } as BuilderProps;
    expect(draftSource(applySourceOverrides(s3, { source: { type: 'github' } }))).toEqual({ type: 's3', options: { bucketName: 'b' } });
    expect(draftSource(applySourceOverrides(s3, { source: { type: 'codestar', connectionArn: ARN } }))).toEqual({ type: 's3', options: { bucketName: 'b' } });
  });
});

describe('browseUrl', () => {
  it('composes each provider\'s browse form, replacing a ref already in the URL', () => {
    expect(browseUrl('https://github.com/acme/web', 'develop', 'services/api')).toBe('https://github.com/acme/web/tree/develop/services/api');
    expect(browseUrl('https://github.com/acme/web/tree/main/old', 'main', '')).toBe('https://github.com/acme/web/tree/main');
    expect(browseUrl('https://gitlab.com/g/sub/web.git', 'dev', 'app')).toBe('https://gitlab.com/g/sub/web/-/tree/dev/app');
    expect(browseUrl('git@bitbucket.org:acme/svc.git', 'release', '')).toBe('https://bitbucket.org/acme/svc/src/release');
  });

  it('encodes a branch holding "/" as ONE segment, so the server does not read its tail as the directory', () => {
    // The server takes the ref as the first segment after /tree/ and decodes it.
    expect(browseUrl('https://github.com/acme/web', 'feature/login', 'app')).toBe('https://github.com/acme/web/tree/feature%2Flogin/app');
    expect(browseUrl('https://github.com/acme/web', 'main', '/my dir/sub/')).toBe('https://github.com/acme/web/tree/main/my%20dir/sub');
  });

  it('returns the URL as typed when there is no branch to name', () => {
    expect(browseUrl('https://github.com/acme/web', '', '')).toBe('https://github.com/acme/web');
  });
});
