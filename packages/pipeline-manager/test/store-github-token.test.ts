// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra store-github-token`: the org's GitHub token stored under the ONE name
 * the GitHub source and DORA lead time read (`pipeline-builder/<orgId>/github-token`),
 * read from stdin / a hidden prompt (never argv), checked against GitHub, written
 * per region — and never printed.
 */

import { describe, it, expect, jest } from '@jest/globals';

const { GITHUB_TOKEN_STORE_COMMAND } = await import('@pipeline-builder/api-core');
const {
  githubTokenSecretName, missingGithubScopes, readGithubToken, runStoreGithubToken,
} = await import('../src/commands/store-github-token.js');

const TOKEN = 'ghp_SuperSecretValue0123456789';

describe('githubTokenSecretName', () => {
  it('is the per-org secret path, or the per-owner one (lowercased) with an owner', () => {
    expect(githubTokenSecretName('64a0b1c2d3e4f5a6b7c8d9e0')).toBe('pipeline-builder/64a0b1c2d3e4f5a6b7c8d9e0/github-token');
    expect(githubTokenSecretName('org-1', 'AcmeCorp')).toBe('pipeline-builder/org-1/github-token/acmecorp');
  });
});

describe('readGithubToken', () => {
  it('reads a piped token from stdin (trimmed), never argv', async () => {
    const token = await readGithubToken({ isTTY: false, readStdin: async () => `${TOKEN}\n`, prompt: async () => 'unused' });
    expect(token).toBe(TOKEN);
  });

  it('prompts (hidden) on a terminal', async () => {
    const prompt = jest.fn(async () => ` ${TOKEN} `);
    expect(await readGithubToken({ isTTY: true, readStdin: async () => 'unused', prompt })).toBe(TOKEN);
    expect(prompt).toHaveBeenCalled();
  });

  it('refuses an empty token', async () => {
    await expect(readGithubToken({ isTTY: false, readStdin: async () => '  \n', prompt: async () => '' })).rejects.toThrow(/No GitHub token/);
  });
});

describe('missingGithubScopes', () => {
  it('lists the classic-token scopes the GitHub source needs that are missing; null when GitHub does not say (fine-grained)', () => {
    expect(missingGithubScopes('repo, admin:repo_hook')).toEqual([]);
    expect(missingGithubScopes('read:user')).toEqual(['repo', 'admin:repo_hook']);
    expect(missingGithubScopes(undefined)).toBeNull();
  });
});

describe('runStoreGithubToken', () => {
  const deps = (over: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const upsert = jest.fn(async (_n: string, _v: string, region: string) => (region === 'eu-west-2' ? 'updated' as const : 'created' as const));
    return {
      out,
      upsert,
      d: {
        orgId: async () => 'org-1',
        token: async () => TOKEN,
        verify: async () => ({ ok: true as const, login: 'octocat', missingScopes: [] as string[] }),
        upsert,
        print: (line: string) => { out.push(line); },
        ...over,
      },
    };
  };

  it('writes the raw token to pipeline-builder/<orgId>/github-token in every region, saying created vs updated', async () => {
    const { d, out, upsert } = deps();
    const result = await runStoreGithubToken({ regions: ['us-east-1', 'eu-west-2'], verify: true }, d);
    expect(upsert).toHaveBeenCalledWith('pipeline-builder/org-1/github-token', TOKEN, 'us-east-1');
    expect(upsert).toHaveBeenCalledWith('pipeline-builder/org-1/github-token', TOKEN, 'eu-west-2');
    expect(result).toEqual({ secretName: 'pipeline-builder/org-1/github-token', regions: [{ region: 'us-east-1', outcome: 'created' }, { region: 'eu-west-2', outcome: 'updated' }] });
    expect(out.join('\n')).toContain('pipeline-builder/org-1/github-token');
  });

  it('never prints the token value', async () => {
    const { d, out } = deps({ verify: async () => ({ ok: true, login: 'octocat', missingScopes: ['admin:repo_hook'] }) });
    await runStoreGithubToken({ regions: ['us-east-1'], verify: true }, d);
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(out.join('\n')).toContain('admin:repo_hook');
  });

  it('stops before writing when GitHub rejects the token', async () => {
    const { d, upsert } = deps({ verify: async () => ({ ok: false, reason: 'GitHub rejected the token (401).' }) });
    await expect(runStoreGithubToken({ regions: ['us-east-1'], verify: true }, d)).rejects.toThrow('GitHub rejected the token');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('--no-verify skips the GitHub check', async () => {
    const verify = jest.fn(async () => ({ ok: false as const, reason: 'x' }));
    const { d, upsert } = deps({ verify });
    await runStoreGithubToken({ regions: ['us-east-1'], verify: false }, d);
    expect(verify).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('names the command the deploy and validate messages point at', () => {
    expect(GITHUB_TOKEN_STORE_COMMAND).toBe('pipeline-manager infra store-github-token --region <region>');
  });
});

describe('runStoreGithubToken --owner', () => {
  const base = (over: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const upsert = jest.fn(async (_n: string, _v: string, _r: string) => 'created' as const);
    return {
      out,
      upsert,
      d: {
        orgId: async () => 'org-1',
        token: async () => TOKEN,
        verify: async (_t: string, _owner?: string) => ({ ok: true as const, login: 'octocat', missingScopes: [] as string[], ownerVisible: true }),
        upsert,
        print: (line: string) => { out.push(line); },
        ...over,
      },
    };
  };

  it('stores the per-owner secret and checks the token can see the owner', async () => {
    const verify = jest.fn(async (_t: string, _owner?: string) => ({ ok: true as const, login: 'octocat', missingScopes: [] as string[], ownerVisible: true }));
    const { d, upsert } = base({ verify });
    const result = await runStoreGithubToken({ regions: ['us-east-1'], verify: true, owner: 'AcmeCorp' }, d);
    expect(verify).toHaveBeenCalledWith(TOKEN, 'acmecorp');
    expect(upsert).toHaveBeenCalledWith('pipeline-builder/org-1/github-token/acmecorp', TOKEN, 'us-east-1');
    expect(result.secretName).toBe('pipeline-builder/org-1/github-token/acmecorp');
  });

  it('says so when the token cannot see the owner', async () => {
    const { d, out } = base({ verify: async () => ({ ok: true, login: 'octocat', missingScopes: [], ownerVisible: false }) });
    await runStoreGithubToken({ regions: ['us-east-1'], verify: true, owner: 'acmecorp' }, d);
    expect(out.join('\n')).toMatch(/cannot see the GitHub owner "acmecorp"/);
  });

  it('refuses an owner outside GitHub\'s grammar before reading the token', async () => {
    const token = jest.fn(async () => TOKEN);
    const { d, upsert } = base({ token });
    await expect(runStoreGithubToken({ regions: ['us-east-1'], verify: true, owner: '-bad-' }, d)).rejects.toThrow(/GitHub owner/);
    expect(token).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('verifyGithubToken checks /orgs/<owner>, then /users/<owner>', async () => {
    const { verifyGithubToken } = await import('../src/commands/store-github-token.js');
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url.endsWith('/user')) return new Response(JSON.stringify({ login: 'octocat' }), { status: 200, headers: { 'x-oauth-scopes': 'repo, admin:repo_hook' } });
      if (url.endsWith('/orgs/acmecorp')) return new Response('{}', { status: 404 });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const check = await verifyGithubToken(TOKEN, 'acmecorp', fetchImpl);
    expect(check).toEqual({ ok: true, login: 'octocat', missingScopes: [], ownerVisible: true });
    expect(calls).toEqual(['https://api.github.com/user', 'https://api.github.com/orgs/acmecorp', 'https://api.github.com/users/acmecorp']);
  });
});
