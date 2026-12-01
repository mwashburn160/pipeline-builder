// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, jest } from '@jest/globals';
import {
  chooseGitHubTokenSecret,
  connectionArnParts,
  connectionMatchesRepository,
  gitUrlCredentialProblem,
  providerForHost,
  repositoryLocation,
  secretLookupFromDescribe,
} from '../src/types/pipeline-source.js';

const ARN = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/0a1b2c3d-1111-2222-3333-444455556666';

describe('gitUrlCredentialProblem', () => {
  it('names credentials in an https or ssh URL, or an scp-style password', () => {
    for (const url of ['https://u:p@github.com/a/b', 'https://tok@github.com/a/b', 'http://u@gitlab.example.com/a/b', 'ssh://u:p@host/a/b', 'u:p@host:a/b']) {
      expect(gitUrlCredentialProblem(url)).toMatch(/Remove the credentials from the URL/);
    }
  });
  it('allows a plain URL and an SSH user without a password', () => {
    for (const url of ['https://github.com/a/b', 'git@github.com:a/b.git', 'ssh://git@github.com/a/b', 'gitlab@ghe.example.com:a/b', 'not a url']) {
      expect(gitUrlCredentialProblem(url)).toBeNull();
    }
  });
});

describe('secretLookupFromDescribe', () => {
  it('a described secret is found with its last-changed date; one scheduled for deletion is absent', () => {
    expect(secretLookupFromDescribe({ LastChangedDate: new Date('2026-11-01T00:00:00Z') })).toEqual({ lastChangedDate: '2026-11-01T00:00:00.000Z' });
    expect(secretLookupFromDescribe({})).toEqual({ lastChangedDate: null });
    expect(secretLookupFromDescribe({ DeletedDate: new Date(), LastChangedDate: new Date() })).toBeNull();
  });
});

describe('repositoryLocation', () => {
  it('refuses a URL carrying credentials (never a location built from it)', () => {
    expect(repositoryLocation('https://user:ghp_x@github.com/acme/app')).toBeNull();
    expect(repositoryLocation('https://ghp_x@github.com/acme/app')).toBeNull();
    expect(repositoryLocation('ssh://u:pw@ghe.example.com/acme/app.git')).toBeNull();
    expect(repositoryLocation('git@github.com:acme/app.git')).toEqual({ host: 'github.com', owner: 'acme', path: 'acme/app' });
  });

  it('reads host, owner and path from https, browse and ssh URLs', () => {
    expect(repositoryLocation('https://github.com/Acme/App.git')).toEqual({ host: 'github.com', owner: 'Acme', path: 'Acme/App' });
    expect(repositoryLocation('https://github.com/acme/app/tree/main/services/api')).toEqual({ host: 'github.com', owner: 'acme', path: 'acme/app' });
    expect(repositoryLocation('https://gitlab.com/group/sub/app/-/tree/main')).toEqual({ host: 'gitlab.com', owner: 'group', path: 'group/sub/app' });
    expect(repositoryLocation('https://bitbucket.org/team/app/src/main/')).toEqual({ host: 'bitbucket.org', owner: 'team', path: 'team/app' });
    expect(repositoryLocation('git@GHE.Example.com:platform/app.git')).toEqual({ host: 'ghe.example.com', owner: 'platform', path: 'platform/app' });
  });

  it('is null for what is not a repository URL', () => {
    expect(repositoryLocation('')).toBeNull();
    expect(repositoryLocation('not a url')).toBeNull();
    expect(repositoryLocation('https://github.com/')).toBeNull();
    expect(repositoryLocation('https://github.com/only-owner')).toBeNull();
    expect(repositoryLocation('ftp://github.com/a/b')).toBeNull();
  });

  it('reads an ssh:// URL with a port, and scp-style URLs with any SSH user', () => {
    expect(repositoryLocation('ssh://git@ghe.example.com:2222/platform/app.git')).toEqual({ host: 'ghe.example.com', owner: 'platform', path: 'platform/app' });
    expect(repositoryLocation('ssh://deploy@git.example.com/team/app')).toEqual({ host: 'git.example.com', owner: 'team', path: 'team/app' });
    expect(repositoryLocation('gitlab@ghe.example.com:a/b.git')).toEqual({ host: 'ghe.example.com', owner: 'a', path: 'a/b' });
  });
});

describe('providerForHost', () => {
  it('recognises a public host whatever its case, and with www.', () => {
    expect(providerForHost('GitHub.com')).toBe('github');
    expect(providerForHost('www.github.com')).toBe('github');
    expect(providerForHost('www.gitlab.com')).toBe('gitlab');
    expect(providerForHost('ghe.example.com')).toBe('unknown');
  });
});

describe('connectionArnParts', () => {
  it('splits a CodeConnections ARN (either service prefix, any partition)', () => {
    expect(connectionArnParts(ARN)).toEqual({ partition: 'aws', region: 'eu-west-2', accountId: '123456789012' });
    expect(connectionArnParts('arn:aws-us-gov:codestar-connections:us-gov-west-1:210987654321:connection/abc-123'))
      .toEqual({ partition: 'aws-us-gov', region: 'us-gov-west-1', accountId: '210987654321' });
  });

  it('is null for anything else', () => {
    expect(connectionArnParts('arn:aws:s3:::bucket')).toBeNull();
    expect(connectionArnParts(' ')).toBeNull();
  });
});

describe('connectionMatchesRepository', () => {
  it('matches a public host by provider type', () => {
    expect(connectionMatchesRepository({ providerType: 'GitHub' }, 'github.com')).toBe(true);
    expect(connectionMatchesRepository({ providerType: 'GitLab' }, 'gitlab.com')).toBe(true);
    expect(connectionMatchesRepository({ providerType: 'Bitbucket' }, 'bitbucket.org')).toBe(true);
    expect(connectionMatchesRepository({ providerType: 'GitLab' }, 'github.com')).toBe(false);
    // A self-managed connection never stands in for the public host.
    expect(connectionMatchesRepository({ providerType: 'GitHubEnterpriseServer', hostEndpoint: 'https://github.com' }, 'github.com')).toBe(false);
  });

  it('matches a self-hosted server by the host endpoint, case-insensitively', () => {
    const ghe = { providerType: 'GitHubEnterpriseServer' as const, hostEndpoint: 'https://GHE.example.com/' };
    expect(connectionMatchesRepository(ghe, 'ghe.example.com')).toBe(true);
    expect(connectionMatchesRepository(ghe, 'other.example.com')).toBe(false);
    expect(connectionMatchesRepository({ providerType: 'GitLabSelfManaged', hostEndpoint: 'https://git.corp:8443' }, 'git.corp')).toBe(true);
    // No host endpoint: the connection's host is unknown, so it matches nothing.
    expect(connectionMatchesRepository({ providerType: 'GitLabSelfManaged' }, 'git.corp')).toBe(false);
  });
});

describe('chooseGitHubTokenSecret', () => {
  const found = (lastChangedDate: string | null = '2026-10-01T00:00:00.000Z') => ({ lastChangedDate });

  it('chooses the owner secret when it exists (owner lowercased)', async () => {
    const describe = jest.fn(async (name: string) => (name.endsWith('/acmecorp') ? found() : null));
    await expect(chooseGitHubTokenSecret({ orgId: 'org-1', owner: 'AcmeCorp' }, describe)).resolves.toEqual({
      secret: 'pipeline-builder/org-1/github-token/acmecorp', owner: 'acmecorp', scope: 'owner', found: found(),
    });
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('falls back to the org default, found or not', async () => {
    await expect(chooseGitHubTokenSecret({ orgId: 'org-1', owner: 'acmecorp' }, async (n) => (n.endsWith('/github-token') ? found(null) : null)))
      .resolves.toEqual({ secret: 'pipeline-builder/org-1/github-token', owner: 'acmecorp', scope: 'org', found: { lastChangedDate: null } });
    await expect(chooseGitHubTokenSecret({ orgId: 'org-1', owner: 'acmecorp' }, async () => null))
      .resolves.toEqual({ secret: 'pipeline-builder/org-1/github-token', owner: 'acmecorp', scope: 'org', found: null });
  });

  it('skips the owner lookup for no owner or one outside GitHub\'s grammar, and honours the prefix', async () => {
    const describe = jest.fn(async (_name: string) => found());
    await expect(chooseGitHubTokenSecret({ orgId: 'org-1', owner: '-bad-', prefix: 'pb' }, describe))
      .resolves.toEqual({ secret: 'pb/org-1/github-token', scope: 'org', found: found() });
    expect(describe).toHaveBeenCalledWith('pb/org-1/github-token');
    expect(describe).toHaveBeenCalledTimes(1);
  });
});
