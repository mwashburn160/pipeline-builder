// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// git-analysis SSRF posture: every outbound provider call goes through api-core's
// pinned-connection `safeFetch` (resolve → PIN the vetted IP → refuse redirects →
// cap body + time), NOT the old `assertSafeUrl`-then-global-`fetch` pattern that
// left a DNS-rebinding window. These assert (a) the guard rejects before any
// connection, (b) a refused redirect is a hard failure (never retried, never
// read), (c) a 5xx is retried, (d) the body cap is passed down, and (e) the
// analyzers encodeURIComponent their path segments.

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

type SafeFetchArgs = [string, Record<string, unknown>?];
const mockSafeFetch = jest.fn<(...a: SafeFetchArgs) => Promise<any>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  safeFetch: (...args: SafeFetchArgs) => mockSafeFetch(...args),
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  CoreConstants: {
    GITHUB_API_BASE_URL: 'https://api.github.com',
    BITBUCKET_API_BASE_URL: 'https://api.bitbucket.org/2.0',
  },
}));

const { fetchWithTimeout, MAX_RESPONSE_BYTES } = await import('../src/services/git-analysis/http.js');
const { analyzeGitHubRepo } = await import('../src/services/git-analysis/github-analyzer.js');
const { analyzeBitbucketRepo } = await import('../src/services/git-analysis/bitbucket-analyzer.js');
const { analyzeGitLabRepo } = await import('../src/services/git-analysis/gitlab-analyzer.js');
const { analyzeRepository, buildEnhancedPrompt } = await import('../src/services/git-analysis-service.js');

/** Minimal SafeFetchResponse double. */
function safeRes(body: string, over: Record<string, unknown> = {}) {
  const buf = Buffer.from(body, 'utf8');
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    redirected: false,
    headers: {},
    body: buf,
    text: () => body,
    json: () => JSON.parse(body),
    ...over,
  };
}

beforeEach(() => {
  mockSafeFetch.mockReset();
  mockSafeFetch.mockImplementation(async () => safeRes('{}'));
});

describe('fetchWithTimeout', () => {
  it('rejects (without a second attempt) when safeFetch refuses an unsafe host', async () => {
    mockSafeFetch.mockRejectedValue(new Error('url resolves to a private address'));
    await expect(fetchWithTimeout('https://169.254.169.254/latest/meta-data'))
      .rejects.toThrow('private address');
  });

  it('passes the https-only guard, per-attempt timeout and body cap down to safeFetch', async () => {
    await fetchWithTimeout('https://api.github.com/repos/a/b', { headers: { Accept: 'x' } });

    expect(mockSafeFetch).toHaveBeenCalledWith(
      'https://api.github.com/repos/a/b',
      expect.objectContaining({
        headers: { Accept: 'x' },
        protocols: ['https:'],
        maxResponseBytes: MAX_RESPONSE_BYTES,
        timeoutMs: expect.any(Number),
      }),
    );
  });

  it('takes the per-attempt timeout and the retry budget from PIPELINE_GIT_HTTP_TIMEOUT_MS / _RETRIES', async () => {
    process.env.PIPELINE_GIT_HTTP_TIMEOUT_MS = '9000';
    process.env.PIPELINE_GIT_HTTP_RETRIES = '0';
    try {
      mockSafeFetch.mockResolvedValue(safeRes('boom', { ok: false, status: 503, statusText: 'Unavailable' }));
      const out = await fetchWithTimeout('https://api.github.com/repos/a/b');
      // No retry with a budget of 0: the 5xx is returned as is.
      expect(mockSafeFetch).toHaveBeenCalledTimes(1);
      expect(out.status).toBe(503);
      expect(mockSafeFetch.mock.calls[0][1]).toEqual(expect.objectContaining({ timeoutMs: 9000 }));
    } finally {
      delete process.env.PIPELINE_GIT_HTTP_TIMEOUT_MS;
      delete process.env.PIPELINE_GIT_HTTP_RETRIES;
    }
  });

  it('treats a refused redirect as a hard failure — never retried, body never read', async () => {
    const redirect = safeRes('', { ok: false, status: 302, redirected: true, json: () => { throw new Error('read'); } });
    mockSafeFetch.mockResolvedValue(redirect);

    await expect(fetchWithTimeout('https://api.github.com/repos/a/b')).rejects.toThrow(/redirected \(refused\)/);
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
  });

  it('retries a 5xx and returns the successful attempt', async () => {
    const bad = safeRes('boom', { ok: false, status: 500, statusText: 'Server Error' });
    const good = safeRes('{}');
    mockSafeFetch.mockResolvedValueOnce(bad).mockResolvedValueOnce(good);

    const out = await fetchWithTimeout('https://api.github.com/repos/a/b');

    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
    expect(out).toBe(good);
  });
});

describe('analyzer path-segment encoding', () => {
  it('encodeURIComponent-s owner/repo so a traversal owner cannot escape api.github.com', async () => {
    mockSafeFetch.mockImplementation(async () => safeRes(JSON.stringify({ default_branch: 'main' })));

    await analyzeGitHubRepo({ host: 'github.com', owner: '../../evil', repo: 'x', provider: 'github' } as any).catch(() => {});

    const urls: string[] = mockSafeFetch.mock.calls.map((c) => c[0]);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => !u.includes('../'))).toBe(true);
    expect(urls[0]).toContain(encodeURIComponent('../../evil'));
  });

  it('encodeURIComponent-s owner/repo for Bitbucket', async () => {
    mockSafeFetch.mockImplementation(async () => safeRes(JSON.stringify({ mainbranch: { name: 'main' } })));

    await analyzeBitbucketRepo({ host: 'bitbucket.org', owner: '..%2f..', repo: 'x/y', provider: 'bitbucket' } as any).catch(() => {});

    const urls: string[] = mockSafeFetch.mock.calls.map((c) => c[0]);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => !u.includes('/x/y'))).toBe(true);
    expect(urls[0]).toContain(encodeURIComponent('x/y'));
  });
});

/**
 * The analyzers' own branches (they sat at 12.5% / 16.7% branch coverage): the
 * token header, a failed repo read, the fail-soft secondary reads, the entry-type
 * filters and the field fallbacks.
 */
describe('analyzeGitHubRepo', () => {
  const parsed = { host: 'github.com', owner: 'acme', repo: 'web', provider: 'github' } as any;
  const route = (by: Record<string, ReturnType<typeof safeRes>>) =>
    mockSafeFetch.mockImplementation(async (url: string) => {
      const key = Object.keys(by).find((k) => url.endsWith(k));
      return key ? by[key]! : safeRes('{}');
    });

  it('sends the token as a Bearer header only when one is given', async () => {
    route({ '/repos/acme/web': safeRes('{}'), '/languages': safeRes('{}'), '/contents/?ref=main': safeRes('[]') });
    await analyzeGitHubRepo(parsed, { token: 'ghp_x' });
    expect((mockSafeFetch.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer ghp_x');
    mockSafeFetch.mockClear();
    await analyzeGitHubRepo(parsed);
    expect((mockSafeFetch.mock.calls[0][1] as any).headers.Authorization).toBeUndefined();
  });

  it('throws on a failed repo read, naming the status (a 404 is "not accessible", covered below)', async () => {
    route({ '/repos/acme/web': safeRes('{}', { ok: false, status: 502, statusText: 'Bad Gateway' }) });
    await expect(analyzeGitHubRepo(parsed)).rejects.toThrow('GitHub API error: 502 Bad Gateway');
  });

  it('reads metadata, languages and root entries (files and dirs only)', async () => {
    route({
      '/repos/acme/web': safeRes(JSON.stringify({ default_branch: 'trunk', description: 'web app', topics: ['cdk'] })),
      '/languages': safeRes(JSON.stringify({ TypeScript: 900 })),
      '/contents/?ref=trunk': safeRes(JSON.stringify([
        { name: 'package.json', type: 'file' }, { name: 'src', type: 'dir' }, { name: 'link', type: 'symlink' }, { name: 'Dockerfile', type: 'file' },
      ])),
    });
    const a = await analyzeGitHubRepo(parsed);
    expect(a).toEqual(expect.objectContaining({
      defaultBranch: 'trunk',
      description: 'web app',
      topics: ['cdk'],
      // GitHub answers BYTES per language; the analysis holds percentages.
      languages: { TypeScript: 100 },
      detectedFiles: ['package.json', 'src', 'Dockerfile'],
      hasDockerfile: true,
      projectType: 'nodejs',
    }));
  });

  it('REGRESSION: turns GitHub\'s bytes per language into percentages ("Python 1272%" was 1272 bytes)', async () => {
    route({
      '/repos/acme/web': safeRes('{}'),
      '/languages': safeRes(JSON.stringify({ Python: 1272 })),
      '/contents/?ref=main': safeRes('[]'),
    });
    expect((await analyzeGitHubRepo(parsed)).languages).toEqual({ Python: 100 });

    route({
      '/repos/acme/web': safeRes('{}'),
      '/languages': safeRes(JSON.stringify({ Python: 30_000, Shell: 9_000, Dockerfile: 1_000 })),
      '/contents/?ref=main': safeRes('[]'),
    });
    const a = await analyzeGitHubRepo(parsed);
    expect(a.languages).toEqual({ Python: 75, Shell: 22.5, Dockerfile: 2.5 });
    expect(a.projectType).toBe('python');
  });

  it('degrades a failed languages / contents read to empty, and falls back on missing fields', async () => {
    route({
      '/repos/acme/web': safeRes('{}'),
      '/languages': safeRes('', { ok: false, status: 403 }),
      '/contents/?ref=main': safeRes('', { ok: false, status: 404 }),
    });
    const a = await analyzeGitHubRepo(parsed);
    expect(a).toEqual(expect.objectContaining({ defaultBranch: 'main', description: '', topics: [], languages: {}, detectedFiles: [] }));
  });
});

describe('analyzeBitbucketRepo', () => {
  const parsed = { host: 'bitbucket.org', owner: 'acme', repo: 'svc', provider: 'bitbucket' } as any;
  const route = (repo: ReturnType<typeof safeRes>, src: ReturnType<typeof safeRes>) =>
    mockSafeFetch.mockImplementation(async (url: string) => (url.includes('/src/') ? src : repo));

  it('sends the token as a Bearer header only when one is given', async () => {
    route(safeRes('{}'), safeRes('{}'));
    await analyzeBitbucketRepo(parsed, { token: 'app-pw' });
    expect((mockSafeFetch.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer app-pw');
    mockSafeFetch.mockClear();
    await analyzeBitbucketRepo(parsed);
    expect((mockSafeFetch.mock.calls[0][1] as any).headers.Authorization).toBeUndefined();
  });

  it('throws on a failed repo read, naming the status', async () => {
    route(safeRes('{}', { ok: false, status: 500, statusText: 'Server Error' }), safeRes('{}'));
    await expect(analyzeBitbucketRepo(parsed)).rejects.toThrow('Bitbucket API error: 500 Server Error');
  });

  it('reads the main branch, the single language and the commit entries', async () => {
    route(
      safeRes(JSON.stringify({ mainbranch: { name: 'develop' }, language: 'python', description: 'svc' })),
      safeRes(JSON.stringify({
        values: [
          { path: 'requirements.txt', type: 'commit_file' }, { path: 'app', type: 'commit_directory' }, { path: 'x', type: 'commit_link' },
        ],
      })),
    );
    const a = await analyzeBitbucketRepo(parsed);
    expect(a).toEqual(expect.objectContaining({
      defaultBranch: 'develop',
      description: 'svc',
      topics: [],
      languages: { python: 100 },
      detectedFiles: ['requirements.txt', 'app'],
      projectType: 'python',
    }));
  });

  it('degrades a failed src read and a values-less body to no files, and falls back on missing fields', async () => {
    route(safeRes('{}'), safeRes('', { ok: false, status: 500 }));
    expect(await analyzeBitbucketRepo(parsed)).toEqual(expect.objectContaining({
      defaultBranch: 'main', description: '', languages: {}, detectedFiles: [],
    }));
    route(safeRes('{}'), safeRes('{}'));
    expect((await analyzeBitbucketRepo(parsed)).detectedFiles).toEqual([]);
  });
});

/** Branch, subdirectory, the file contents read for the prompt, and an inaccessible repository. */
describe('analyzers read the chosen branch and directory, and their build files', () => {
  const github = { host: 'github.com', owner: 'acme', repo: 'web', provider: 'github' } as any;
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
  const file = (content: string) => safeRes(JSON.stringify({ type: 'file', encoding: 'base64', content: b64(content) }));

  it('GitHub: lists the subdirectory on the branch, reads package.json scripts only and the workflows', async () => {
    mockSafeFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/repos/acme/web')) return safeRes(JSON.stringify({ default_branch: 'main' }));
      if (url.endsWith('/languages')) return safeRes('{}');
      if (url.endsWith('/contents/?ref=develop')) return safeRes(JSON.stringify([{ name: '.github', type: 'dir' }, { name: 'services', type: 'dir' }]));
      if (url.endsWith('/contents/services/api?ref=develop')) return safeRes(JSON.stringify([{ name: 'package.json', type: 'file' }, { name: 'Dockerfile', type: 'file' }]));
      if (url.endsWith('/contents/.github/workflows?ref=develop')) return safeRes(JSON.stringify([{ name: 'ci.yml', type: 'file' }, { name: 'notes.md', type: 'file' }]));
      if (url.endsWith('/contents/services/api/package.json?ref=develop')) return file(JSON.stringify({ scripts: { test: 'jest' }, dependencies: { huge: '1' } }));
      if (url.endsWith('/contents/services/api/Dockerfile?ref=develop')) return file('FROM node:22');
      if (url.endsWith('/contents/.github/workflows/ci.yml?ref=develop')) return file('jobs: {}');
      return safeRes('', { ok: false, status: 404 });
    });

    const a = await analyzeGitHubRepo(github, { branch: 'develop', subdirectory: 'services/api' });

    expect(a).toEqual(expect.objectContaining({ branch: 'develop', subdirectory: 'services/api', defaultBranch: 'main', projectType: 'nodejs', hasDockerfile: true }));
    expect(a.detectedFiles).toEqual(['package.json', 'Dockerfile', '.github/workflows']);
    expect(a.files).toEqual([
      { path: 'services/api/package.json', content: '{"scripts":{"test":"jest"}}' },
      { path: 'services/api/Dockerfile', content: 'FROM node:22' },
      { path: '.github/workflows/ci.yml', content: 'jobs: {}' },
    ]);
    // Each file read is capped well below the listing cap.
    const fileCall = mockSafeFetch.mock.calls.find((c) => c[0].includes('/package.json'))!;
    expect((fileCall[1] as any).maxResponseBytes).toBeLessThan(MAX_RESPONSE_BYTES);
  });

  it('GitHub: answers a 404 / 401 repository as not accessible, worded for with and without a token', async () => {
    const { RepositoryNotAccessibleError } = await import('../src/services/git-analysis/analysis-core.js');
    mockSafeFetch.mockImplementation(async () => safeRes('', { ok: false, status: 404, statusText: 'Not Found' }));
    const err = await analyzeGitHubRepo(github).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepositoryNotAccessibleError);
    expect((err as Error).message).toContain('add an access token');
    mockSafeFetch.mockImplementation(async () => safeRes('', { ok: false, status: 401, statusText: 'Unauthorized' }));
    expect(((await analyzeGitHubRepo(github, { token: 'ghp_x' }).catch((e: unknown) => e)) as Error).message).toContain("token can't read it");
  });

  it('GitHub: a chosen branch that does not exist is said plainly', async () => {
    mockSafeFetch.mockImplementation(async (url: string) => (url.endsWith('/repos/acme/web') || url.endsWith('/languages')
      ? safeRes(JSON.stringify({ default_branch: 'main' }))
      : safeRes('', { ok: false, status: 404 })));
    await expect(analyzeGitHubRepo(github, { branch: 'nope' })).rejects.toThrow('Branch "nope" was not found');
  });

  it('Bitbucket: names the branch in the listing path (the bare /src/ redirects) and reads raw files', async () => {
    const parsed = { host: 'bitbucket.org', owner: 'acme', repo: 'svc', provider: 'bitbucket' } as any;
    mockSafeFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/repositories/acme/svc')) return safeRes(JSON.stringify({ mainbranch: { name: 'develop' } }));
      if (url.endsWith('/src/develop/?pagelen=100')) return safeRes(JSON.stringify({ values: [{ path: 'buildspec.yml', type: 'commit_file' }] }));
      if (url.endsWith('/src/develop/buildspec.yml')) return safeRes('phases: {}');
      return safeRes('', { ok: false, status: 404 });
    });
    const a = await analyzeBitbucketRepo(parsed);
    expect(a.branch).toBe('develop');
    expect(a.files).toEqual([{ path: 'buildspec.yml', content: 'phases: {}' }]);
    expect(mockSafeFetch.mock.calls.some((c) => /\/src\/\?/.test(c[0]))).toBe(false);
  });

  it('refuses a traversal segment in a repository path', async () => {
    const { encodePath } = await import('../src/services/git-analysis/repo-files.js');
    expect(() => encodePath('a/../b')).toThrow();
    expect(encodePath('a b/c')).toBe('a%20b/c');
  });

  it('reads at most MAX_FILES files and at most REPOSITORY_MAX_WORKFLOWS workflows', async () => {
    const { filesToRead, MAX_FILES } = await import('../src/services/git-analysis/repo-files.js');
    const { REPOSITORY_MAX_WORKFLOWS: MAX_WORKFLOWS } = await import('@pipeline-builder/api-core/pipeline-source');
    const files = (names: string[]) => names.map((name) => ({ name, type: 'file' as const }));
    const all = ['package.json', 'buildspec.yml', 'buildspec.yaml', 'Dockerfile', '.gitlab-ci.yml', 'bitbucket-pipelines.yml'];
    const paths = filesToRead({ subdirectory: 'app', dirEntries: files(all), rootEntries: files(all), workflowEntries: files(['a.yml', 'b.yaml', 'c.yml', 'd.yml']) });
    expect(paths.length).toBe(MAX_FILES);
    expect(filesToRead({ subdirectory: '', dirEntries: [], rootEntries: [], workflowEntries: files(['a.yml', 'b.yaml', 'c.yml', 'd.yml']) }).length).toBe(MAX_WORKFLOWS);
  });
});

describe('repository visibility, from the metadata read the analyzers already make', () => {
  const gh = { host: 'github.com', owner: 'acme', repo: 'web', provider: 'github' } as any;
  const bb = { host: 'bitbucket.org', owner: 'acme', repo: 'svc', provider: 'bitbucket' } as any;
  const gl = { host: 'gitlab.com', owner: 'acme', repo: 'svc', provider: 'gitlab' } as any;
  const metaThen = (meta: unknown) => mockSafeFetch.mockImplementation(async (url: string) =>
    (/\/(repos\/acme\/web|projects\/acme%2Fsvc|repositories\/acme\/svc)$/.test(url)
      ? safeRes(JSON.stringify(meta))
      // A listing: Bitbucket wraps it in `values`, GitHub and GitLab answer an array.
      : safeRes(url.includes('/src/') ? '{"values":[]}' : '[]')));

  it.each([
    [{ private: true }, 'private'],
    [{ private: false, visibility: 'internal' }, 'private'],
    [{ private: false, visibility: 'public' }, 'public'],
    [{}, 'unknown'],
  ])('GitHub %j → %s', async (meta, expected) => {
    metaThen(meta);
    expect((await analyzeGitHubRepo(gh)).visibility).toBe(expected);
  });

  it.each([
    [{ visibility: 'private' }, 'private'],
    [{ visibility: 'internal' }, 'private'],
    [{ visibility: 'public' }, 'public'],
    [{}, 'unknown'],
  ])('GitLab %j → %s', async (meta, expected) => {
    metaThen(meta);
    expect((await analyzeGitLabRepo(gl)).visibility).toBe(expected);
  });

  it.each([
    [{ is_private: true }, 'private'],
    [{ is_private: false }, 'public'],
    [{}, 'unknown'],
  ])('Bitbucket %j → %s', async (meta, expected) => {
    metaThen(meta);
    expect((await analyzeBitbucketRepo(bb)).visibility).toBe(expected);
  });
});

describe('analyzeGitHubRepo through an injected reader (the runner path)', () => {
  const parsed = { host: 'github.com', owner: 'acme', repo: 'web', provider: 'github' } as any;
  const ok = (body: unknown) => ({ ok: true, status: 200, statusText: 'OK', json: <T>() => body as T });

  it('reads everything through the reader — no direct GitHub call — and reports a private repository', async () => {
    const reads: string[] = [];
    const reader = {
      authenticated: false,
      repo: async () => { reads.push('repo'); return ok({ default_branch: 'main', private: true }); },
      languages: async () => { reads.push('languages'); return ok({ Python: 10 }); },
      contents: async (path: string, ref: string) => {
        reads.push(`contents:${path}@${ref}`);
        return path === '' ? ok([{ name: 'Dockerfile', type: 'file' }]) : ok({ type: 'file', encoding: 'base64', content: Buffer.from('FROM python').toString('base64') });
      },
    };
    const a = await analyzeGitHubRepo(parsed, {}, reader);
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(reads).toEqual(['repo', 'languages', 'contents:@main', 'contents:Dockerfile@main']);
    expect(a).toEqual(expect.objectContaining({ visibility: 'private', hasDockerfile: true, files: [{ path: 'Dockerfile', content: 'FROM python' }] }));
  });
});

describe('analyzeRepository without inspecting (repoRead: skip)', () => {
  it('answers from the URL alone — no provider call — keeping the provider, branch and directory', async () => {
    const parsed = { host: 'github.com', owner: 'acme', repo: 'web', provider: 'github', ref: 'dev', subpath: 'svc' } as any;
    const a = await analyzeRepository(parsed, {}, { skip: true });
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(a).toEqual(expect.objectContaining({
      provider: 'github', owner: 'acme', repo: 'web', branch: 'dev', subdirectory: 'svc', inspected: false, visibility: 'unknown', files: [],
    }));
    expect(buildEnhancedPrompt(a)).toContain('The repository was not inspected: only its URL is known.');
  });

  it('a self-hosted URL is the same not-inspected answer, its visibility unknown', async () => {
    const a = await analyzeRepository({ host: 'git.acme.io', owner: 't', repo: 'p', provider: 'unknown' } as any);
    expect(a).toEqual(expect.objectContaining({ inspected: false, visibility: 'unknown', branch: 'main' }));
  });
});

describe('a provider\'s rate limit is not a private repository', () => {
  const github = { host: 'github.com', owner: 'acme', repo: 'web', provider: 'github' } as any;
  const gitlab = { host: 'gitlab.com', owner: 'grp', repo: 'web', provider: 'gitlab' } as any;
  const bitbucket = { host: 'bitbucket.org', owner: 'acme', repo: 'web', provider: 'bitbucket' } as any;

  it('GitHub: a 403 with no requests left is RATE LIMITED (with its reset time), not "private or doesn\'t exist"', async () => {
    const { RepositoryRateLimitedError, RepositoryNotAccessibleError } = await import('../src/services/git-analysis/analysis-core.js');
    mockSafeFetch.mockImplementation(async () => safeRes('', {
      ok: false, status: 403, statusText: 'Forbidden', headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' },
    }));
    const err = await analyzeGitHubRepo(github).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepositoryRateLimitedError);
    expect(err).not.toBeInstanceOf(RepositoryNotAccessibleError);
    expect((err as Error).message).toContain('GitHub');
    expect((err as Error).message).toContain('2026-01-01 00:00 UTC');
    expect((err as Error).message).toContain('access token');
  });

  it('GitHub: a 403 that still has requests left stays "not accessible"', async () => {
    const { RepositoryNotAccessibleError } = await import('../src/services/git-analysis/analysis-core.js');
    mockSafeFetch.mockImplementation(async () => safeRes('', { ok: false, status: 403, statusText: 'Forbidden', headers: { 'x-ratelimit-remaining': '12' } }));
    expect(await analyzeGitHubRepo(github).catch((e: unknown) => e)).toBeInstanceOf(RepositoryNotAccessibleError);
  });

  it('a 429 from GitHub, GitLab or Bitbucket is rate limited', async () => {
    const { RepositoryRateLimitedError } = await import('../src/services/git-analysis/analysis-core.js');
    mockSafeFetch.mockImplementation(async () => safeRes('', { ok: false, status: 429, statusText: 'Too Many Requests', headers: {} }));
    for (const run of [() => analyzeGitHubRepo(github), () => analyzeGitLabRepo(gitlab), () => analyzeBitbucketRepo(bitbucket)]) {
      expect(await run().catch((e: unknown) => e)).toBeInstanceOf(RepositoryRateLimitedError);
    }
  });
});

describe('the languages read is optional', () => {
  it('a languages request that throws (network, after retries) leaves languages empty — GitHub and GitLab', async () => {
    mockSafeFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/languages')) throw new Error('socket hang up');
      if (url.includes('/contents/') || url.includes('/repository/tree')) return safeRes('[]');
      return safeRes(JSON.stringify({ default_branch: 'main' }));
    });
    expect((await analyzeGitHubRepo({ host: 'github.com', owner: 'acme', repo: 'web', provider: 'github' } as any)).languages).toEqual({});
    expect((await analyzeGitLabRepo({ host: 'gitlab.com', owner: 'grp', repo: 'web', provider: 'gitlab' } as any)).languages).toEqual({});
  });
});

describe('a renamed or moved repository (a redirect)', () => {
  const github = { host: 'github.com', owner: 'acme', repo: 'old-name', provider: 'github' } as any;
  const ok = (body: unknown) => ({ ok: true, status: 200, statusText: 'OK', json: <T>() => body as T });
  const status = (s: number) => ({ ok: false, status: s, statusText: '', json: <T>() => ({}) as T });

  it('a 3xx on the metadata read (through a runner) is "renamed or moved — use its current URL", not a crash or "private"', async () => {
    const { RepositoryMovedError } = await import('../src/services/git-analysis/analysis-core.js');
    const reader = { authenticated: true, repo: async () => status(301), languages: async () => ok({}), contents: async () => ok([]) };
    const err = await analyzeGitHubRepo(github, {}, reader as any).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepositoryMovedError);
    expect((err as Error).message).toContain('renamed or moved');
  });

  it('a refused redirect on the direct metadata read is the same', async () => {
    const { RepositoryMovedError } = await import('../src/services/git-analysis/analysis-core.js');
    mockSafeFetch.mockImplementation(async () => safeRes('', { ok: false, status: 301, statusText: 'Moved Permanently', redirected: true }));
    expect(await analyzeGitHubRepo(github).catch((e: unknown) => e)).toBeInstanceOf(RepositoryMovedError);
  });

  it('a 3xx on a listing or file read is treated as missing: the analysis still answers', async () => {
    const reader = {
      authenticated: true,
      repo: async () => ok({ default_branch: 'main' }),
      languages: async () => ok({}),
      contents: async (path: string) => (path === '' ? ok([{ name: 'Dockerfile', type: 'file' }]) : status(302)),
    };
    const a = await analyzeGitHubRepo(github, {}, reader as any);
    expect(a.files).toEqual([]);
    expect(a.detectedFiles).toEqual(['Dockerfile']);
  });
});
