// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's source actions: list_sources (the account's CodeConnections
 * connections that match the repository, and the GitHub token secret by the
 * deploy job's own rule) and check_source (the pre-deploy check). Every AWS
 * call faked; secret VALUES are never read.
 */

import { describe, it, expect } from '@jest/globals';
import { awsError, claims, clock, fakeFetch, fakeSender, makeKey, signJws, type SentCommand } from './helpers/runner-fixtures.js';

const { createRunner, accountFromFunctionArn } = await import('../src/lambda/runner-handler.js');
type RunnerConfig = import('../src/lambda/runner-handler.js').RunnerConfig;

const ACCOUNT = '123456789012';
const FN_ARN = `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:pipeline-builder-runner-default`;
const key = makeKey('k1');
const connArn = (id: string, region = 'eu-west-2', account = ACCOUNT) => `arn:aws:codeconnections:${region}:${account}:connection/${id}`;
const HOST_ARN = `arn:aws:codeconnections:eu-west-2:${ACCOUNT}:host/ghe-1234`;

type Responder = (name: string, input: any, region?: string) => unknown;

/** A CodeConnections fake over a fixed account: these connections and hosts. */
function connections(list: Array<Record<string, unknown>>, hosts: Array<Record<string, unknown>> = [], pageSize = 100): Responder {
  return (name, input) => {
    if (name === 'ListConnectionsCommand') {
      const start = input.NextToken ? Number(input.NextToken) : 0;
      const next = start + pageSize < list.length ? String(start + pageSize) : undefined;
      return { Connections: list.slice(start, start + pageSize), ...(next ? { NextToken: next } : {}) };
    }
    if (name === 'ListHostsCommand') return { Hosts: hosts };
    if (name === 'GetConnectionCommand') {
      const hit = list.find((c) => c.ConnectionArn === input.ConnectionArn);
      return hit ? { Connection: hit } : awsError('ResourceNotFoundException', 400);
    }
    if (name === 'GetHostCommand') {
      const hit = hosts.find((h) => h.HostArn === input.HostArn);
      return hit ?? awsError('ResourceNotFoundException', 400);
    }
    throw new Error(`unexpected ${name}`);
  };
}

/** A Secrets Manager fake: DescribeSecret answers for these names only. */
function secrets(existing: Record<string, string | null>): Responder {
  return (name, input) => {
    if (name !== 'DescribeSecretCommand') throw new Error(`unexpected ${name} — a secret value must never be read`);
    if (!Object.hasOwn(existing, input.SecretId)) return awsError('ResourceNotFoundException', 400);
    const date = existing[input.SecretId];
    return { Name: input.SecretId, ...(date ? { LastChangedDate: new Date(date) } : {}) };
  };
}

function setup(opts: { config?: Partial<RunnerConfig>; cc?: Responder; sm?: Responder } = {}) {
  const c = clock();
  const aws: SentCommand[] = [];
  const f = fakeFetch({ '/api/pipelines/runner/runners/runner-1/jwks.json': () => ({ status: 200, body: { keys: [key.jwk] } }) });
  const config: RunnerConfig = {
    runnerId: 'runner-1',
    platformBaseUrl: 'https://platform.example',
    allowedRegions: ['us-east-1', 'eu-west-2'],
    allowedPrefixes: ['acme-'],
    version: '9.9.9',
    deploy: { enabled: false },
    ...opts.config,
  };
  const runner = createRunner(config, {
    fetch: f.fn,
    now: c.now,
    tagging: (region) => fakeSender(() => { throw new Error('no pipeline lookup for a source action'); }, aws, region),
    codepipeline: (region) => fakeSender(() => { throw new Error('no CodePipeline call'); }, aws, region),
    codebuild: () => fakeSender(() => { throw new Error('no deploy here'); }, aws),
    kms: () => fakeSender(() => { throw new Error('no deploy here'); }, aws),
    s3: () => fakeSender(() => { throw new Error('no S3 call'); }, aws),
    codeconnections: (region) => fakeSender(opts.cc ?? connections([]), aws, region),
    secrets: (region) => fakeSender(opts.sm ?? secrets({}), aws, region),
    sqs: () => { throw new Error('no SQS'); },
    ssm: () => { throw new Error('no SSM'); },
    github: async () => { throw new Error('no GitHub read for a source action'); },
    log: () => {},
  });
  const account = accountFromFunctionArn(FN_ARN)!;
  let n = 0;
  const send = (sources: Record<string, unknown>, action: 'list_sources' | 'check_source' = 'list_sources') =>
    runner.process(signJws(key, claims({ action, pipelineId: undefined, jti: `req-${++n}`, sources })), { account });
  const ping = () => runner.process(signJws(key, claims({ action: 'ping', pipelineId: undefined, jti: `req-${++n}` })), { account });
  return { aws, send, ping };
}

const github = (over: Record<string, unknown> = {}) => ({ orgId: 'org-1', region: 'eu-west-2', repository: { host: 'github.com', owner: 'AcmeCorp' }, ...over });
const conn = (id: string, over: Record<string, unknown> = {}) => ({
  ConnectionName: `conn-${id}`, ConnectionArn: connArn(id), ProviderType: 'GitHub', OwnerAccountId: ACCOUNT, ConnectionStatus: 'AVAILABLE', ...over,
});

describe('ping', () => {
  it('reports sources:1 and inspect:1 without deploys, and beside deploy:1 with them', async () => {
    const without = await setup().ping();
    expect((without.body as { capabilities: string[] }).capabilities).toEqual(['sources:1', 'inspect:1', 'identity:1']);
    const deploy = { enabled: true, projectName: 'p', registryPullHost: 'r.example', registryCredentialSecret: 's', grantKeyArn: 'arn:aws:kms:eu-west-2:123456789012:key/k' };
    const withDeploy = await setup({ config: { deploy: deploy as unknown as RunnerConfig['deploy'] } }).ping();
    expect((withDeploy.body as { capabilities: string[] }).capabilities).toEqual(['deploy:1', 'sources:1', 'inspect:1', 'identity:1']);
  });
});

describe('list_sources', () => {
  it('lists the matching connections, sorted by name, with the owner\'s token secret', async () => {
    const t = setup({
      cc: connections([
        conn('b', { ConnectionName: 'zeta' }),
        conn('a', { ConnectionName: 'alpha', ConnectionStatus: 'PENDING' }),
        conn('gl', { ProviderType: 'GitLab' }),
        conn('az', { ProviderType: 'AzureDevOps' }),
      ]),
      sm: secrets({ 'pipeline-builder/org-1/github-token/acmecorp': '2026-10-01T00:00:00.000Z' }),
    });
    const r = await t.send(github());
    expect(r).toEqual({
      status: 200,
      body: {
        outcome: 'sources',
        runnerVersion: '9.9.9',
        accountId: ACCOUNT,
        region: 'eu-west-2',
        connections: [
          { arn: connArn('a'), name: 'alpha', providerType: 'GitHub', status: 'PENDING' },
          { arn: connArn('b'), name: 'zeta', providerType: 'GitHub', status: 'AVAILABLE' },
        ],
        githubToken: { secretName: 'pipeline-builder/org-1/github-token/acmecorp', scope: 'owner', lastChangedDate: '2026-10-01T00:00:00.000Z' },
        truncated: false,
      },
    });
    // Connections are regional: listed in the claim's region only; no pipeline lookup at all.
    expect(t.aws.filter((a) => a.name === 'ListConnectionsCommand').map((a) => a.region)).toEqual(['eu-west-2']);
    expect(t.aws.some((a) => a.name === 'GetResourcesCommand')).toBe(false);
    expect(t.aws.some((a) => a.name === 'GetSecretValueCommand')).toBe(false);
  });

  it('falls back to the org default secret, and offers no token when neither exists', async () => {
    const withDefault = await setup({ sm: secrets({ 'pipeline-builder/org-1/github-token': null }) }).send(github());
    expect((withDefault.body as { githubToken: unknown }).githubToken).toEqual({ secretName: 'pipeline-builder/org-1/github-token', scope: 'org', lastChangedDate: null });
    const none = await setup().send(github());
    expect((none.body as { githubToken: unknown }).githubToken).toBeNull();
  });

  it('looks up only the org named in the signed claim', async () => {
    const t = setup({ sm: secrets({ 'pipeline-builder/org-2/github-token': null }) });
    await t.send(github({ orgId: 'org-1' }));
    const looked = t.aws.filter((a) => a.name === 'DescribeSecretCommand').map((a) => a.input.SecretId);
    expect(looked).toEqual(['pipeline-builder/org-1/github-token/acmecorp', 'pipeline-builder/org-1/github-token']);
  });

  it('offers no GitHub token for a repository not on github.com, and matches a self-managed server by its host', async () => {
    const t = setup({
      cc: connections(
        [conn('ghe', { ProviderType: 'GitHubEnterpriseServer', HostArn: HOST_ARN }), conn('gh')],
        [{ HostArn: HOST_ARN, Name: 'ghe', ProviderType: 'GitHubEnterpriseServer', ProviderEndpoint: 'https://ghe.example.com', Status: 'AVAILABLE' }],
      ),
    });
    const r = await t.send(github({ repository: { host: 'ghe.example.com', owner: 'platform' } }));
    const body = r.body as { connections: Array<{ name: string; hostEndpoint?: string }>; githubToken: unknown };
    expect(body.connections).toEqual([expect.objectContaining({ name: 'conn-ghe', hostEndpoint: 'https://ghe.example.com' })]);
    expect(body.githubToken).toBeNull();
    expect(t.aws.some((a) => a.name === 'DescribeSecretCommand')).toBe(false);
  });

  it('follows pages and caps the list at 100, saying it was truncated', async () => {
    const many = Array.from({ length: 130 }, (_, i) => conn(`c${String(i).padStart(3, '0')}`));
    const r = await setup({ cc: connections(many, [], 50) }).send(github());
    const body = r.body as { connections: unknown[]; truncated: boolean };
    expect(body.connections).toHaveLength(100);
    expect(body.truncated).toBe(true);
  });

  it('refuses a region outside the runner\'s allowlist before any AWS call', async () => {
    const t = setup();
    expect(await t.send(github({ region: 'ap-south-1' }))).toEqual({ status: 403, body: { errorCode: 'SOURCE_REGION_NOT_ALLOWED', runnerVersion: '9.9.9' } });
    expect(t.aws).toEqual([]);
  });

  it('a role without the new permissions answers RUNNER_PERMISSION_DENIED', async () => {
    const r = await setup({ cc: () => awsError('AccessDeniedException', 400) }).send(github());
    expect(r).toEqual({ status: 403, body: { errorCode: 'RUNNER_PERMISSION_DENIED', runnerVersion: '9.9.9' } });
  });
});

describe('check_source', () => {
  const codestar = (arn: string, over: Record<string, unknown> = {}) => github({ source: { type: 'codestar', connectionArn: arn }, ...over });
  const refused = (code: string, status = 409) => ({ status, body: { errorCode: code, runnerVersion: '9.9.9' } });

  it('accepts an AVAILABLE connection in the runner\'s account and the deploy region that serves the repository', async () => {
    const t = setup({ cc: connections([conn('a')]) });
    expect(await t.send(codestar(connArn('a')), 'check_source')).toEqual({ status: 200, body: { outcome: 'source_ok', runnerVersion: '9.9.9' } });
  });

  it('refuses another account or region from the ARN alone, before any AWS call', async () => {
    const t = setup({ cc: connections([conn('a')]) });
    expect(await t.send(codestar(connArn('a', 'eu-west-2', '999999999999')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_WRONG_ACCOUNT'));
    expect(await t.send(codestar(connArn('a', 'us-east-1')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_WRONG_REGION'));
    expect(t.aws).toEqual([]);
  });

  it('refuses a connection that does not exist, is not AVAILABLE, or is for another provider', async () => {
    const t = setup({ cc: connections([conn('p', { ConnectionStatus: 'PENDING' }), conn('e', { ConnectionStatus: 'ERROR' }), conn('gl', { ProviderType: 'GitLab' })]) });
    expect(await t.send(codestar(connArn('missing')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_NOT_FOUND', 404));
    expect(await t.send(codestar(connArn('p')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_NOT_AVAILABLE'));
    expect(await t.send(codestar(connArn('e')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_NOT_AVAILABLE'));
    expect(await t.send(codestar(connArn('gl')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_WRONG_PROVIDER'));
  });

  it('without a repository (a saved pipeline records no host) checks existence, status, account and region, not the provider', async () => {
    const t = setup({ cc: connections([conn('gl', { ProviderType: 'GitLab' }), conn('p', { ConnectionStatus: 'PENDING' })]) });
    const bare = (arn: string) => { const { repository: _r, ...rest } = codestar(arn); return rest; };
    expect((await t.send(bare(connArn('gl')), 'check_source')).status).toBe(200);
    expect(await t.send(bare(connArn('p')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_NOT_AVAILABLE'));
    expect(await t.send(bare(connArn('missing')), 'check_source')).toEqual(refused('SOURCE_CONNECTION_NOT_FOUND', 404));
  });

  it('checks a self-managed connection against its host\'s endpoint', async () => {
    const host = { HostArn: HOST_ARN, Name: 'ghe', ProviderType: 'GitHubEnterpriseServer', ProviderEndpoint: 'https://ghe.example.com', Status: 'AVAILABLE' };
    const t = setup({ cc: connections([conn('ghe', { ProviderType: 'GitHubEnterpriseServer', HostArn: HOST_ARN })], [host]) });
    const at = (h: string) => codestar(connArn('ghe'), { repository: { host: h, owner: 'platform' } });
    expect((await t.send(at('ghe.example.com'), 'check_source')).status).toBe(200);
    expect(await t.send(at('other.example.com'), 'check_source')).toEqual(refused('SOURCE_CONNECTION_WRONG_PROVIDER'));
  });

  it('a token-less GitHub source needs the owner\'s or the org\'s token secret', async () => {
    const ok = setup({ sm: secrets({ 'pipeline-builder/org-1/github-token': null }) });
    expect((await ok.send(github({ source: { type: 'github' } }), 'check_source')).status).toBe(200);
    expect(await setup().send(github({ source: { type: 'github' } }), 'check_source')).toEqual(refused('GITHUB_TOKEN_MISSING'));
    expect(await setup().send(github({ repository: { host: 'gitlab.com', owner: 'a' }, source: { type: 'github' } }), 'check_source'))
      .toEqual(refused('SOURCE_CONNECTION_WRONG_PROVIDER'));
  });
});
