// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's connection inspection: inspect_connection_start checks the
 * connection and starts the stack's inspect build with the clone overrides;
 * inspect_connection_status reads the build and, once it succeeded, the
 * snapshot it left in the results bucket (re-readable until its one-day expiry). Every AWS
 * call faked.
 */

import { describe, it, expect } from '@jest/globals';
import { awsError, claims, clock, fakeFetch, fakeSender, makeKey, signJws, type SentCommand } from './helpers/runner-fixtures.js';

const { startInspection, inspectionStatus, stopInspection } = await import('../src/lambda/runner-inspect-connection.js');

const ACCOUNT = '123456789012';
const ARN = `arn:aws:codeconnections:eu-west-2:${ACCOUNT}:connection/0a1b2c3d-4e5f-6789-abcd-ef0123456789`;
const HOST_ARN = `arn:aws:codeconnections:eu-west-2:${ACCOUNT}:host/ghe-1234`;
const UUID = '0b9d8c1e-3a4f-4b5c-8d7e-1f2a3b4c5d6e';
const PROJECT = 'pipeline-builder-inspect-r1';
const BUILD = `${PROJECT}:${UUID}`;
const CONFIG = { projectName: PROJECT, bucket: 'results-bucket', region: 'eu-west-2' };

const snapshot = {
  branch: 'main',
  listings: { '': [{ name: 'package.json', type: 'file' }] },
  files: { 'package.json': Buffer.from('{"scripts":{}}').toString('base64') },
  languages: { TypeScript: 100 },
};

const startClaim = (over: Record<string, unknown> = {}) => ({
  kind: 'start' as const,
  region: 'eu-west-2',
  connectionArn: ARN,
  repository: { host: 'github.com', path: 'acme/api' },
  branch: 'main',
  subdirectory: 'services/api',
  ...over,
});

function deps(opts: {
  connection?: Record<string, unknown> | null;
  host?: Record<string, unknown>;
  startBuild?: () => unknown;
  stopBuild?: () => unknown;
  build?: Record<string, unknown> | null;
  object?: { body: string; length?: number } | 'missing';
} = {}) {
  const log: SentCommand[] = [];
  const connection = opts.connection === undefined
    ? { ConnectionArn: ARN, ConnectionName: 'acme-github', ProviderType: 'GitHub', ConnectionStatus: 'AVAILABLE' }
    : opts.connection;
  return {
    log,
    codeconnections: () => fakeSender((name, input) => {
      if (name === 'GetConnectionCommand') return connection && input.ConnectionArn === ARN ? { Connection: connection } : awsError('ResourceNotFoundException', 400);
      if (name === 'GetHostCommand') return opts.host ?? awsError('ResourceNotFoundException', 400);
      throw new Error(`unexpected ${name}`);
    }, log),
    codebuild: () => fakeSender((name) => {
      if (name === 'StartBuildCommand') return opts.startBuild ? opts.startBuild() : { build: { id: BUILD } };
      if (name === 'BatchGetBuildsCommand') return { builds: opts.build ? [opts.build] : [], buildsNotFound: opts.build ? [] : [BUILD] };
      if (name === 'StopBuildCommand') return opts.stopBuild ? opts.stopBuild() : { build: { id: BUILD, buildStatus: 'STOPPED' } };
      throw new Error(`unexpected ${name}`);
    }, log),
    s3: () => fakeSender((name, input) => {
      if (name === 'GetObjectCommand') {
        if (opts.object === 'missing') return awsError('NoSuchKey', 404);
        const o = opts.object ?? { body: JSON.stringify(snapshot) };
        return { ContentLength: o.length ?? Buffer.byteLength(o.body), Body: { transformToByteArray: async () => Buffer.from(o.body) } };
      }
      if (name === 'DeleteObjectCommand') return {};
      throw new Error(`unexpected ${name} ${JSON.stringify(input)}`);
    }, log),
  };
}

describe('startInspection', () => {
  it('checks the connection, then starts the inspect build with the clone overrides', async () => {
    const d = deps();
    expect(await startInspection(startClaim(), ACCOUNT, CONFIG, d)).toEqual({ buildId: BUILD });
    const start = d.log.find((c) => c.name === 'StartBuildCommand')!;
    expect(start.input).toEqual({
      projectName: PROJECT,
      sourceTypeOverride: 'GITHUB',
      sourceLocationOverride: 'https://github.com/acme/api.git',
      sourceVersion: 'main',
      gitCloneDepthOverride: 1,
      sourceAuthOverride: { type: 'CODECONNECTIONS', resource: ARN },
      environmentVariablesOverride: [
        { name: 'INSPECT_BRANCH', value: 'main', type: 'PLAINTEXT' },
        { name: 'INSPECT_SUBDIRECTORY', value: 'services/api', type: 'PLAINTEXT' },
      ],
    });
  });

  it('clones the default branch when none is named', async () => {
    const d = deps();
    await startInspection(startClaim({ branch: '', subdirectory: '' }), ACCOUNT, CONFIG, d);
    const input = d.log.find((c) => c.name === 'StartBuildCommand')!.input;
    expect(input).not.toHaveProperty('sourceVersion');
    expect(input.environmentVariablesOverride).toEqual([
      { name: 'INSPECT_BRANCH', value: '', type: 'PLAINTEXT' },
      { name: 'INSPECT_SUBDIRECTORY', value: '', type: 'PLAINTEXT' },
    ]);
  });

  it.each([
    ['GitLab', 'gitlab.com', 'GITLAB', undefined],
    ['Bitbucket', 'bitbucket.org', 'BITBUCKET', undefined],
    ['GitHubEnterpriseServer', 'git.acme.dev', 'GITHUB_ENTERPRISE', 'https://git.acme.dev'],
    ['GitLabSelfManaged', 'gitlab.acme.dev', 'GITLAB_SELF_MANAGED', 'https://gitlab.acme.dev'],
  ])('maps a %s connection to its CodeBuild source type', async (providerType, host, type, endpoint) => {
    const d = deps({
      connection: { ConnectionArn: ARN, ConnectionName: 'c', ProviderType: providerType, ConnectionStatus: 'AVAILABLE', ...(endpoint ? { HostArn: HOST_ARN } : {}) },
      ...(endpoint ? { host: { HostArn: HOST_ARN, ProviderEndpoint: endpoint } } : {}),
    });
    await startInspection(startClaim({ repository: { host, path: 'group/api' } }), ACCOUNT, CONFIG, d);
    const input = d.log.find((c) => c.name === 'StartBuildCommand')!.input;
    expect(input.sourceTypeOverride).toBe(type);
    expect(input.sourceLocationOverride).toBe(`https://${host}/group/api.git`);
  });

  it('refuses a region other than the stack\'s own before any AWS call', async () => {
    const d = deps();
    expect(await startInspection(startClaim({ region: 'us-east-1', connectionArn: ARN.replace('eu-west-2', 'us-east-1') }), ACCOUNT, CONFIG, d)).toBe('INSPECT_REGION_UNSUPPORTED');
    expect(d.log).toEqual([]);
  });

  it.each([
    ['another account\'s connection', startClaim({ connectionArn: ARN.replace(ACCOUNT, '999999999999') }), {}, 'SOURCE_CONNECTION_WRONG_ACCOUNT'],
    ['a missing connection', startClaim(), { connection: null }, 'SOURCE_CONNECTION_NOT_FOUND'],
    ['a pending connection', startClaim(), { connection: { ConnectionArn: ARN, ConnectionName: 'c', ProviderType: 'GitHub', ConnectionStatus: 'PENDING' } }, 'SOURCE_CONNECTION_NOT_AVAILABLE'],
    ['a connection for another provider', startClaim({ repository: { host: 'gitlab.com', path: 'a/b' } }), {}, 'SOURCE_CONNECTION_WRONG_PROVIDER'],
  ])('refuses %s and starts nothing', async (_n, claim, opts, code) => {
    const d = deps(opts);
    expect(await startInspection(claim, ACCOUNT, CONFIG, d)).toBe(code);
    expect(d.log.some((c) => c.name === 'StartBuildCommand')).toBe(false);
  });

  it('answers INSPECT_BUSY when the project is at its build limit', async () => {
    const d = deps({ startBuild: () => awsError('AccountLimitExceededException', 400) });
    expect(await startInspection(startClaim(), ACCOUNT, CONFIG, d)).toBe('INSPECT_BUSY');
  });
});

describe('inspectionStatus', () => {
  const status = { kind: 'status' as const, region: 'eu-west-2', buildId: BUILD };

  it('refuses a build of any other project, without an AWS call', async () => {
    const d = deps();
    expect(await inspectionStatus({ ...status, buildId: `pipeline-builder-inspect-other:${UUID}` }, CONFIG, d)).toBe('INSPECT_BUILD_NOT_FOUND');
    expect(d.log).toEqual([]);
  });

  it('answers INSPECT_BUILD_NOT_FOUND for an unknown build', async () => {
    expect(await inspectionStatus(status, CONFIG, deps({ build: null }))).toBe('INSPECT_BUILD_NOT_FOUND');
  });

  it.each([
    [{ buildStatus: 'IN_PROGRESS', currentPhase: 'QUEUED' }, { state: 'queued' }],
    [{ buildStatus: 'IN_PROGRESS', currentPhase: 'PROVISIONING' }, { state: 'queued' }],
    [{ buildStatus: 'IN_PROGRESS', currentPhase: 'BUILD' }, { state: 'running' }],
    [{ buildStatus: 'TIMED_OUT' }, { state: 'timed_out' }],
    [{ buildStatus: 'FAILED', phases: [{ phaseType: 'DOWNLOAD_SOURCE', phaseStatus: 'FAILED' }] }, { state: 'failed', failedPhase: 'source' }],
    [{ buildStatus: 'FAILED', phases: [{ phaseType: 'DOWNLOAD_SOURCE', phaseStatus: 'SUCCEEDED' }, { phaseType: 'BUILD', phaseStatus: 'FAILED' }] }, { state: 'failed', failedPhase: 'build' }],
    [{ buildStatus: 'STOPPED' }, { state: 'failed', failedPhase: 'other' }],
    [{ buildStatus: 'FAULT' }, { state: 'failed', failedPhase: 'other' }],
  ])('maps %j', async (build, expected) => {
    expect(await inspectionStatus(status, CONFIG, deps({ build: { id: BUILD, ...build } }))).toEqual(expected);
  });

  it('returns the snapshot once the build succeeded, and again on a re-read (a reply lost in transit is polled again)', async () => {
    const d = deps({ build: { id: BUILD, buildStatus: 'SUCCEEDED' } });
    expect(await inspectionStatus(status, CONFIG, d)).toEqual({ state: 'succeeded', snapshot });
    expect(await inspectionStatus(status, CONFIG, d)).toEqual({ state: 'succeeded', snapshot });
    const get = d.log.find((c) => c.name === 'GetObjectCommand')!;
    expect(get.input).toEqual({ Bucket: 'results-bucket', Key: `${UUID}.json` });
    // Never deleted here: the platform rides out a dropped status reply by polling
    // again, so a read-once delete failed a build that had succeeded. The bucket's
    // one-day lifecycle removes it.
    expect(d.log.some((c) => c.name === 'DeleteObjectCommand')).toBe(false);
  });

  it.each([
    ['too large', { object: { body: '{}', length: 1024 * 1024 + 1 } }],
    ['malformed', { object: { body: JSON.stringify({ ...snapshot, files: { '../x': 'AA==' } }) } }],
    ['not JSON', { object: { body: 'nope' } }],
  ])('treats a %s snapshot as a failed build', async (_n, opts) => {
    const d = deps({ build: { id: BUILD, buildStatus: 'SUCCEEDED' }, ...opts });
    expect(await inspectionStatus(status, CONFIG, d)).toEqual({ state: 'failed', failedPhase: 'build' });
  });

  it('treats a missing snapshot as a failed build', async () => {
    expect(await inspectionStatus(status, CONFIG, deps({ build: { id: BUILD, buildStatus: 'SUCCEEDED' }, object: 'missing' })))
      .toEqual({ state: 'failed', failedPhase: 'build' });
  });
});

const { createRunner, accountFromFunctionArn, configFromEnv } = await import('../src/lambda/runner-handler.js');
type RunnerConfig = import('../src/lambda/runner-handler.js').RunnerConfig;

describe('stopInspection', () => {
  const stop = { kind: 'stop' as const, region: 'eu-west-2', buildId: BUILD };

  it('stops the stack\'s own inspect build', async () => {
    const d = deps();
    expect(await stopInspection(stop, CONFIG, d)).toEqual({ stopped: true });
    expect(d.log).toEqual([expect.objectContaining({ name: 'StopBuildCommand', input: { id: BUILD } })]);
  });

  it('refuses a build of any other project, without an AWS call', async () => {
    const d = deps();
    expect(await stopInspection({ ...stop, buildId: `pipeline-builder-inspect-other:${UUID}` }, CONFIG, d)).toBe('INSPECT_BUILD_NOT_FOUND');
    expect(d.log).toEqual([]);
  });

  it('answers stopped: false for a build that already finished', async () => {
    expect(await stopInspection(stop, CONFIG, deps({ stopBuild: () => awsError('InvalidInputException', 400) }))).toEqual({ stopped: false });
  });

  it('answers INSPECT_BUILD_NOT_FOUND for an unknown build', async () => {
    expect(await stopInspection(stop, CONFIG, deps({ stopBuild: () => awsError('ResourceNotFoundException', 400) }))).toBe('INSPECT_BUILD_NOT_FOUND');
  });
});

describe('the runner handler', () => {
  const key = makeKey('k1');

  function setup(config: Partial<RunnerConfig> = {}) {
    const d = deps();
    const f = fakeFetch({ '/api/pipelines/runner/runners/runner-1/jwks.json': () => ({ status: 200, body: { keys: [key.jwk] } }) });
    const runner = createRunner({
      runnerId: 'runner-1',
      platformBaseUrl: 'https://platform.example',
      allowedRegions: ['eu-west-2', 'us-east-1'],
      allowedPrefixes: ['acme-'],
      version: '9.9.9',
      deploy: { enabled: false },
      inspectConnection: CONFIG,
      ...config,
    }, {
      fetch: f.fn,
      now: clock().now,
      tagging: () => fakeSender(() => { throw new Error('no pipeline lookup'); }),
      codepipeline: () => fakeSender(() => { throw new Error('no CodePipeline call'); }),
      kms: () => fakeSender(() => { throw new Error('no KMS call'); }),
      secrets: () => fakeSender(() => { throw new Error('no secret read'); }),
      sqs: () => { throw new Error('no SQS'); },
      ssm: () => { throw new Error('no SSM'); },
      github: async () => { throw new Error('no GitHub read'); },
      codeconnections: d.codeconnections,
      codebuild: d.codebuild,
      s3: d.s3,
      log: () => {},
    });
    const account = accountFromFunctionArn(`arn:aws:lambda:eu-west-2:${ACCOUNT}:function:pipeline-builder-runner-r1`)!;
    let n = 0;
    const send = (action: string, inspectConnection?: unknown) =>
      runner.process(signJws(key, claims({ action, pipelineId: undefined, jti: `req-${++n}`, ...(inspectConnection ? { inspectConnection } : {}) })), { account });
    return { d, send };
  }

  it('requires the inspect project and bucket — every runner stack has them', () => {
    const base = { PLATFORM_BASE_URL: 'https://p', ALLOWED_REGIONS: 'eu-west-2', ALLOWED_PIPELINE_PREFIXES: '*', AWS_REGION: 'eu-west-2' };
    expect(configFromEnv({ ...base, INSPECT_PROJECT_NAME: PROJECT, INSPECT_RESULTS_BUCKET: 'results-bucket' }).inspectConnection).toEqual(CONFIG);
    expect(() => configFromEnv(base)).toThrow(/INSPECT_PROJECT_NAME/);
  });

  it('starts an inspection and answers its status', async () => {
    const t = setup();
    expect(await t.send('inspect_connection_start', startClaim())).toEqual({ status: 200, body: { outcome: 'inspection_started', buildId: BUILD, runnerVersion: '9.9.9' } });
    const r = await t.send('inspect_connection_status', { kind: 'status', region: 'eu-west-2', buildId: BUILD });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ errorCode: 'INSPECT_BUILD_NOT_FOUND' });
  });

  it('stops an inspection (inspect_connection_stop)', async () => {
    const r = await setup().send('inspect_connection_stop', { kind: 'stop', region: 'eu-west-2', buildId: BUILD });
    expect(r).toEqual({ status: 200, body: { outcome: 'inspection_stopped', stopped: true, runnerVersion: '9.9.9' } });
  });

  it('refuses a region outside the allowlist, and answers a refusal with its code', async () => {
    const t = setup();
    const outside = await t.send('inspect_connection_start', startClaim({ region: 'ap-south-1', connectionArn: ARN.replace('eu-west-2', 'ap-south-1') }));
    expect(outside.body).toMatchObject({ errorCode: 'SOURCE_REGION_NOT_ALLOWED' });
    const wrong = await t.send('inspect_connection_start', startClaim({ connectionArn: ARN.replace(ACCOUNT, '999999999999') }));
    expect(wrong).toMatchObject({ status: 409, body: { errorCode: 'SOURCE_CONNECTION_WRONG_ACCOUNT' } });
  });

});
