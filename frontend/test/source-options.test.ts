// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Source connection picker's rules (src/lib/source-options.ts): which
 * choice is made for the person, the console link of a pending connection, the
 * pasted-ARN warning, the copy per unavailable reason, and the deploy summary.
 */

import { describe, it, expect } from '@jest/globals';
import type { SourceOptionsDto } from '@pipeline-builder/api-core/pipeline-source';
import { SOURCE_OPTIONS_UNAVAILABLE_REASONS } from '@pipeline-builder/api-core/pipeline-runners';
import {
  connectionConsoleUrl, defaultSourcePick, deploySummary, pastedArnMismatch, SOURCE_OPTIONS_UNAVAILABLE_COPY, usableConnections,
} from '@/lib/source-options';

type Available = Extract<SourceOptionsDto, { available: true }>;
const ACCOUNT = '123456789012';
const arn = (id: string, account = ACCOUNT, region = 'us-east-1') => `arn:aws:codeconnections:${region}:${account}:connection/${id}`;
const conn = (id: string, status: 'AVAILABLE' | 'PENDING' | 'ERROR' = 'AVAILABLE') => ({ arn: arn(id), name: `conn-${id}`, providerType: 'GitHub' as const, status });
const options = (over: Partial<Available> = {}): Available => ({
  available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: ACCOUNT,
  connections: [], githubToken: null, truncated: false, lastUsedConnectionArn: null, defaultSkipped: null, ...over,
});
const orgToken = { secretName: 'pipeline-builder/o1/github-token', scope: 'org' as const, lastChangedDate: '2026-11-01T00:00:00Z' };
const ownerToken = { ...orgToken, secretName: 'pipeline-builder/o1/github-token/acme', scope: 'owner' as const };

describe('defaultSourcePick', () => {
  it('1. a secret stored for THIS owner wins on github.com — a token is the owner-specific choice', () => {
    expect(defaultSourcePick(options({ connections: [conn('a')], lastUsedConnectionArn: arn('a'), githubToken: ownerToken }), 'github.com'))
      .toEqual({ type: 'github' });
  });

  it('2. then the connection this org last used for the provider, when it is listed and available', () => {
    expect(defaultSourcePick(options({ connections: [conn('a'), conn('b')], lastUsedConnectionArn: arn('b'), githubToken: orgToken }), 'github.com'))
      .toEqual({ type: 'codestar', connectionArn: arn('b') });
    // A last-used connection that is pending (or gone) is not chosen.
    expect(defaultSourcePick(options({ connections: [conn('a'), conn('b', 'PENDING')], lastUsedConnectionArn: arn('b') }), 'github.com'))
      .toEqual({ type: 'codestar', connectionArn: arn('a') });
  });

  it('3. no usable connection but a stored org token on github.com: the token (a repository you may not own)', () => {
    expect(defaultSourcePick(options({ connections: [conn('p', 'PENDING')], githubToken: orgToken }), 'github.com')).toEqual({ type: 'github' });
  });

  it('4. exactly one usable connection and no token: that connection', () => {
    expect(defaultSourcePick(options({ connections: [conn('a'), conn('e', 'ERROR')] }), 'github.com')).toEqual({ type: 'codestar', connectionArn: arn('a') });
  });

  it('5. otherwise nothing: a connection AND an org token, or several connections — the person decides', () => {
    expect(defaultSourcePick(options({ connections: [conn('a')], githubToken: orgToken }), 'github.com')).toBeNull();
    expect(defaultSourcePick(options({ connections: [conn('a'), conn('b')] }), 'github.com')).toBeNull();
    expect(defaultSourcePick(options(), 'github.com')).toBeNull();
  });

  describe('a private repository', () => {
    it('prefers the one usable connection over the ORG token (an org-wide token is the likeliest to lack access)', () => {
      expect(defaultSourcePick(options({ connections: [conn('a')], githubToken: orgToken }), 'github.com', 'private'))
        .toEqual({ type: 'codestar', connectionArn: arn('a') });
    });

    it('still takes the token stored for THIS owner, and the last-used connection before anything else', () => {
      expect(defaultSourcePick(options({ connections: [conn('a')], githubToken: ownerToken }), 'github.com', 'private')).toEqual({ type: 'github' });
      expect(defaultSourcePick(options({ connections: [conn('a'), conn('b')], lastUsedConnectionArn: arn('b'), githubToken: orgToken }), 'github.com', 'private'))
        .toEqual({ type: 'codestar', connectionArn: arn('b') });
    });

    it('falls back to the org token only when no connection is usable, and chooses nothing among several', () => {
      expect(defaultSourcePick(options({ connections: [conn('p', 'PENDING')], githubToken: orgToken }), 'github.com', 'private')).toEqual({ type: 'github' });
      expect(defaultSourcePick(options({ connections: [conn('a'), conn('b')], githubToken: orgToken }), 'github.com', 'private')).toBeNull();
    });
  });

  it('never offers the token off github.com', () => {
    expect(defaultSourcePick(options({ githubToken: ownerToken }), 'gitlab.com')).toBeNull();
    expect(defaultSourcePick(options({ connections: [conn('a')], githubToken: ownerToken }), 'gitlab.com')).toEqual({ type: 'codestar', connectionArn: arn('a') });
  });

  it('usableConnections keeps AVAILABLE ones only', () => {
    expect(usableConnections(options({ connections: [conn('a'), conn('p', 'PENDING'), conn('e', 'ERROR')] })).map((c) => c.name)).toEqual(['conn-a']);
  });
});

describe('connectionConsoleUrl', () => {
  it('deep-links a connection to its own console page, in its region and account', () => {
    expect(connectionConsoleUrl(arn('0a1b'))).toBe(`https://us-east-1.console.aws.amazon.com/codesuite/settings/${ACCOUNT}/us-east-1/codestar-connections/connections/0a1b?region=us-east-1`);
  });

  it('falls back to the connections list for another partition or a malformed ARN', () => {
    expect(connectionConsoleUrl(`arn:aws-cn:codeconnections:cn-north-1:${ACCOUNT}:connection/x`)).toBe('https://console.aws.amazon.com/codesuite/settings/connections');
    expect(connectionConsoleUrl('nope')).toBe('https://console.aws.amazon.com/codesuite/settings/connections');
  });
});

describe('pastedArnMismatch', () => {
  it('warns when a pasted ARN is in another account or region than the runner deploys to', () => {
    expect(pastedArnMismatch(arn('x', '999999999999'), ACCOUNT, 'us-east-1')).toMatch(/account 999999999999.*account 123456789012/);
    expect(pastedArnMismatch(arn('x', ACCOUNT, 'eu-west-1'), ACCOUNT, 'us-east-1')).toMatch(/eu-west-1.*us-east-1/);
  });

  it('says nothing for a matching ARN, an unparseable one, or an unknown runner account', () => {
    expect(pastedArnMismatch(arn('x'), ACCOUNT, 'us-east-1')).toBeNull();
    expect(pastedArnMismatch('arn:aws:nope', ACCOUNT, 'us-east-1')).toBeNull();
    expect(pastedArnMismatch(arn('x', '999999999999'), null, null)).toBeNull();
  });
});

describe('SOURCE_OPTIONS_UNAVAILABLE_COPY', () => {
  it('has a line for every unavailable reason', () => {
    for (const reason of SOURCE_OPTIONS_UNAVAILABLE_REASONS) expect(SOURCE_OPTIONS_UNAVAILABLE_COPY[reason]).toMatch(/\w/);
  });
});

describe('deploySummary', () => {
  it('main line: the connector name, the region and the connection; secondary: "<account> · <home region>"', () => {
    expect(deploySummary({ runnerLabel: 'Prod — US East', region: 'us-east-1', secondary: '123456789012 · us-east-1', source: { accountId: ACCOUNT, via: { kind: 'connection', name: 'acme-github', providerType: 'GitHub' } } }))
      .toEqual({ main: 'Deploys to us-east-1 through Prod — US East, reading GitHub through connection acme-github.', secondary: '123456789012 · us-east-1' });
  });

  it('says when the source reads with the stored GitHub token, or through a pasted connection', () => {
    expect(deploySummary({ runnerLabel: 'r', region: 'us-east-1', secondary: null, source: { accountId: ACCOUNT, via: { kind: 'github-token' } } }).main)
      .toBe('Deploys to us-east-1 through r, reading GitHub with the stored GitHub token.');
    expect(deploySummary({ runnerLabel: 'r', region: 'us-east-1', secondary: null, source: { accountId: null, via: { kind: 'pasted' } } }).main)
      .toBe('Deploys to us-east-1 through r, reading the repository through the pasted connection.');
  });

  it('leaves out what it does not know', () => {
    expect(deploySummary({ runnerLabel: 'r', region: 'us-east-1', secondary: null, source: null })).toEqual({ main: 'Deploys to us-east-1 through r.', secondary: null });
  });
});
