// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's inspect_repository: read a private github.com repository for
 * Generate from Git with the org's stored GitHub token, inside the account —
 * the token is read with GetSecretValue, sent only to api.github.com, and never
 * returned. Answers carry only the fields the platform's analyzer reads.
 */

import { describe, it, expect } from '@jest/globals';
import { awsError, claims, clock, fakeFetch, fakeSender, makeKey, signJws, type SentCommand, INSPECT_CONFIG } from './helpers/runner-fixtures.js';

const { createRunner, accountFromFunctionArn } = await import('../src/lambda/runner-handler.js');
type RunnerConfig = import('../src/lambda/runner-handler.js').RunnerConfig;
type GitHubGet = import('../src/lambda/runner-inspect.js').GitHubGet;

const ACCOUNT = '123456789012';
const FN_ARN = `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:pipeline-builder-runner-default`;
const key = makeKey('k1');
const TOKEN = 'ghp_secretvalue';

/** Secrets Manager: these names exist; GetSecretValue answers their value. */
function secrets(values: Record<string, string>) {
  return (name: string, input: { SecretId: string }) => {
    if (!Object.hasOwn(values, input.SecretId)) return awsError('ResourceNotFoundException', 400);
    if (name === 'DescribeSecretCommand') return { Name: input.SecretId };
    if (name === 'GetSecretValueCommand') return { SecretString: values[input.SecretId] };
    throw new Error(`unexpected ${name}`);
  };
}

/** GitHub: path (after api.github.com) → status + body text. */
function github(routes: Record<string, { status: number; body?: unknown; raw?: string | null }>) {
  const calls: Array<{ url: string; token: string }> = [];
  const get: GitHubGet = async (url, token) => {
    calls.push({ url, token });
    const path = url.replace('https://api.github.com', '');
    const r = routes[path];
    if (!r) return { status: 404, text: '{"message":"Not Found"}' };
    return { status: r.status, text: r.raw !== undefined ? r.raw : JSON.stringify(r.body) };
  };
  return { get, calls };
}

function setup(opts: { sm?: Record<string, string>; gh?: ReturnType<typeof github>; logs?: string[] } = {}) {
  const c = clock();
  const aws: SentCommand[] = [];
  const f = fakeFetch({ '/api/pipelines/runner/runners/runner-1/jwks.json': () => ({ status: 200, body: { keys: [key.jwk] } }) });
  const config: RunnerConfig = {
    runnerId: 'runner-1',
    platformBaseUrl: 'https://platform.example',
    inspectConnection: INSPECT_CONFIG,
    allowedRegions: ['us-east-1', 'eu-west-2'],
    allowedPrefixes: ['acme-'],
    version: '9.9.9',
    deploy: { enabled: false },
  };
  const gh = opts.gh ?? github({});
  const runner = createRunner(config, {
    fetch: f.fn,
    now: c.now,
    tagging: (region) => fakeSender(() => { throw new Error('no pipeline lookup for an inspection'); }, aws, region),
    codepipeline: (region) => fakeSender(() => { throw new Error('no CodePipeline call'); }, aws, region),
    codebuild: () => fakeSender(() => { throw new Error('no deploy here'); }, aws),
    kms: () => fakeSender(() => { throw new Error('no deploy here'); }, aws),
    s3: () => fakeSender(() => { throw new Error('no S3 call'); }, aws),
    codeconnections: (region) => fakeSender(() => { throw new Error('no CodeConnections call'); }, aws, region),
    secrets: (region) => fakeSender(secrets(opts.sm ?? {}) as never, aws, region),
    sqs: () => { throw new Error('no SQS'); },
    ssm: () => { throw new Error('no SSM'); },
    github: gh.get,
    log: (_l, msg, data) => { opts.logs?.push(`${msg} ${JSON.stringify(data ?? {})}`); },
  });
  const account = accountFromFunctionArn(FN_ARN)!;
  let n = 0;
  const send = (inspect: Record<string, unknown>) =>
    runner.process(signJws(key, claims({ action: 'inspect_repository', pipelineId: undefined, jti: `req-${++n}`, inspect })), { account });
  const ping = () => runner.process(signJws(key, claims({ action: 'ping', pipelineId: undefined, jti: `req-${++n}` })), { account });
  return { aws, gh, send, ping };
}

const block = (reads: unknown[], over: Record<string, unknown> = {}) => ({
  orgId: 'org-1', region: 'eu-west-2', repository: { owner: 'AcmeCorp', repo: 'api' }, reads, ...over,
});
const OWNER_SECRET = 'pipeline-builder/org-1/github-token/acmecorp';
const ORG_SECRET = 'pipeline-builder/org-1/github-token';

describe('ping', () => {
  it('reports no capability for the baseline actions', async () => {
    const r = await setup().ping();
    expect((r.body as { capabilities: string[] }).capabilities).toEqual([]);
  });
});

describe('inspect_repository', () => {
  it('reads with the owner\'s token and answers only what the analyzer reads', async () => {
    const gh = github({
      '/repos/AcmeCorp/api': { status: 200, body: { default_branch: 'main', description: 'svc', topics: ['x'], private: true, visibility: 'private', owner: { login: 'AcmeCorp' }, permissions: { admin: true } } },
      '/repos/AcmeCorp/api/languages': { status: 200, body: { Python: 900 } },
      '/repos/AcmeCorp/api/contents/?ref=main': { status: 200, body: [{ name: 'Dockerfile', type: 'file', sha: 'abc', url: 'u' }, { name: '.github', type: 'dir' }] },
      '/repos/AcmeCorp/api/contents/.github/workflows/ci%20build.yml?ref=feature%2Flogin': { status: 200, body: { name: 'ci build.yml', type: 'file', encoding: 'base64', content: 'b24=', sha: 's' } },
    });
    const t = setup({ sm: { [OWNER_SECRET]: TOKEN, [ORG_SECRET]: 'ghp_org' }, gh });
    const r = await t.send(block([
      { kind: 'repo' }, { kind: 'languages' }, { kind: 'contents', path: '', ref: 'main' },
      { kind: 'contents', path: '.github/workflows/ci build.yml', ref: 'feature/login' },
    ]));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      outcome: 'repository_reads',
      runnerVersion: '9.9.9',
      results: [
        { status: 200, body: { default_branch: 'main', description: 'svc', topics: ['x'], private: true, visibility: 'private' } },
        { status: 200, body: { Python: 900 } },
        { status: 200, body: [{ name: 'Dockerfile', type: 'file' }, { name: '.github', type: 'dir' }] },
        { status: 200, body: { name: 'ci build.yml', type: 'file', encoding: 'base64', content: 'b24=' } },
      ],
    });
    expect(gh.calls.every((c) => c.token === TOKEN)).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    expect(t.aws.map((a) => a.name)).toEqual(['DescribeSecretCommand', 'GetSecretValueCommand']);
    expect(t.aws[1]!.input).toEqual({ SecretId: OWNER_SECRET });
  });

  it('falls back to the org token, and passes GitHub\'s refusals through as statuses', async () => {
    const gh = github({ '/repos/AcmeCorp/api': { status: 404, body: { message: 'Not Found' } } });
    const t = setup({ sm: { [ORG_SECRET]: 'ghp_org' }, gh });
    const r = await t.send(block([{ kind: 'repo' }]));
    expect(r.body).toEqual({ outcome: 'repository_reads', runnerVersion: '9.9.9', results: [{ status: 404 }] });
    expect(gh.calls[0]!.token).toBe('ghp_org');
  });

  it('refuses GITHUB_TOKEN_MISSING when no token is stored, without calling GitHub', async () => {
    const t = setup();
    const r = await t.send(block([{ kind: 'repo' }]));
    expect(r).toMatchObject({ status: 409, body: { errorCode: 'GITHUB_TOKEN_MISSING' } });
    expect(t.gh.calls).toHaveLength(0);
  });

  it('refuses a region outside its allowlist before reading any secret', async () => {
    const t = setup({ sm: { [ORG_SECRET]: TOKEN } });
    const r = await t.send(block([{ kind: 'repo' }], { region: 'ap-south-1' }));
    expect(r).toMatchObject({ status: 403, body: { errorCode: 'SOURCE_REGION_NOT_ALLOWED' } });
    expect(t.aws).toHaveLength(0);
  });

  it('answers a response over the per-read cap, or a body that is not the expected shape, as a failed read', async () => {
    const gh = github({
      '/repos/AcmeCorp/api/contents/big.json?ref=main': { status: 200, raw: null },
      '/repos/AcmeCorp/api/languages': { status: 200, body: { Python: 'lots' } },
    });
    const t = setup({ sm: { [ORG_SECRET]: TOKEN }, gh });
    const r = await t.send(block([{ kind: 'contents', path: 'big.json', ref: 'main' }, { kind: 'languages' }]));
    expect((r.body as { results: unknown[] }).results).toEqual([{ status: 413 }, { status: 502 }]);
  });

  it('keeps the whole reply under the platform cap counted in BYTES, not characters', async () => {
    const { INSPECT_MAX_REPLY_BYTES } = await import('@pipeline-builder/api-core/pipeline-runners');
    // Ten ~100k-character answers: under the cap counted in characters, over it in
    // UTF-8 bytes (each carries 5000 three-byte characters).
    const routes: Record<string, { status: number; body: unknown }> = {};
    const reads: unknown[] = [];
    for (let i = 0; i < 10; i++) {
      routes[`/repos/AcmeCorp/api/contents/f${i}?ref=main`] = { status: 200, body: { name: `f${i}`, type: 'file', encoding: 'base64', content: 'A'.repeat(95_000) + '€'.repeat(5000) } };
      reads.push({ kind: 'contents', path: `f${i}`, ref: 'main' });
    }
    const t = setup({ sm: { [ORG_SECRET]: TOKEN }, gh: github(routes) });
    const r = await t.send(block(reads));
    const results = (r.body as { results: Array<{ status: number; body?: unknown }> }).results;
    const bytes = results.reduce((n, x) => n + (x.body === undefined ? 0 : Buffer.byteLength(JSON.stringify(x.body))), 0);
    expect(bytes).toBeLessThanOrEqual(INSPECT_MAX_REPLY_BYTES);
  });

  it('never logs the token', async () => {
    const logs: string[] = [];
    const t = setup({ sm: { [ORG_SECRET]: TOKEN }, gh: github({ '/repos/AcmeCorp/api': { status: 200, body: { default_branch: 'main' } } }), logs });
    await t.send(block([{ kind: 'repo' }]));
    expect(logs.join('\n')).not.toContain(TOKEN);
  });
});

describe('githubGet (the real transport)', () => {
  it('answers a redirect (a renamed repository) with its status and never follows it with the token', async () => {
    const { createServer } = await import('node:http');
    const hits: Array<{ path: string; auth?: string }> = [];
    const server = createServer((req, res) => {
      hits.push({ path: req.url ?? '', auth: req.headers.authorization });
      if (req.url === '/moved') {
        res.writeHead(301, { Location: '/elsewhere' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const { githubGet } = await import('../src/lambda/runner-inspect.js');
      const got = await githubGet(`http://127.0.0.1:${port}/moved`, TOKEN);
      expect(got.status).toBe(301);
      expect(hits.map((h) => h.path)).toEqual(['/moved']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
