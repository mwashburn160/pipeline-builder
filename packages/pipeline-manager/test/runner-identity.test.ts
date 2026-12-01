// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connector identity on the runner: every reply to a request it
 * verified echoes the connector id, the request id, its AWS account and the
 * (informational) name; a ping reports identity:1, and events:1 with the
 * reporting health when the stack has EventBridge reporting.
 */

import { describe, expect, it } from '@jest/globals';
import { claims, clock, fakeFetch, fakeSender, makeKey, signJws, type SentCommand } from './helpers/runner-fixtures.js';

const { createRunner, configFromEnv } = await import('../src/lambda/runner-handler.js');
type RunnerConfig = import('../src/lambda/runner-handler.js').RunnerConfig;

const ACCOUNT = '123456789012';
const FN_ARN = `arn:aws:lambda:us-east-1:${ACCOUNT}:function:pipeline-builder-runner-x`;
const key = makeKey('k1');

function setup(config: Partial<RunnerConfig> = {}, aws: { sqs?: (n: string, i: any) => unknown; ssm?: (n: string, i: any) => unknown } = {}) {
  const c = clock();
  const sent: SentCommand[] = [];
  const logs: Array<{ msg: string; data?: Record<string, unknown> }> = [];
  const f = fakeFetch({ '/api/pipelines/runner/runners/runner-1/jwks.json': () => ({ status: 200, body: { keys: [key.jwk] } }) });
  const none = () => fakeSender(() => { throw new Error('unexpected AWS call'); }, sent);
  const runner = createRunner({
    runnerId: 'runner-1',
    platformBaseUrl: 'https://platform.example',
    allowedRegions: ['us-east-1'],
    allowedPrefixes: ['acme-'],
    version: '9.9.9',
    deploy: { enabled: false },
    ...config,
  }, {
    fetch: f.fn,
    now: c.now,
    tagging: none,
    codepipeline: none,
    codebuild: none,
    kms: none,
    s3: none,
    codeconnections: none,
    secrets: none,
    sqs: () => fakeSender(aws.sqs ?? (() => { throw new Error('no SQS'); }), sent),
    ssm: () => fakeSender(aws.ssm ?? (() => { throw new Error('no SSM'); }), sent),
    github: async () => { throw new Error('no GitHub'); },
    log: (_level, msg, data) => { logs.push({ msg, ...(data ? { data } : {}) }); },
  });
  const http = async (cl: Record<string, unknown>) => {
    const res = await runner.handler(
      { requestContext: { http: { method: 'POST' } }, headers: { 'content-type': 'application/jwt' }, body: signJws(key, claims(cl)) },
      { invokedFunctionArn: FN_ARN },
    ) as { statusCode: number; body: string };
    return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, any> };
  };
  return { http, logs, sent };
}

describe('the runner echoes its identity', () => {
  it('on a success: connector id, request id, AWS account and the signed name', async () => {
    const { http } = setup();
    const r = await http({ action: 'ping', pipelineId: undefined, jti: 'req-7', name: 'Prod — East' });
    expect(r.status).toBe(200);
    expect(r.body.identity).toEqual({ runnerId: 'runner-1', requestId: 'req-7', accountId: ACCOUNT, name: 'Prod — East' });
  });

  it('on a refusal of a verified request too', async () => {
    const { http } = setup();
    const r = await http({ action: 'inspect_connection_status', pipelineId: undefined, jti: 'req-8', inspectConnection: { kind: 'status', region: 'eu-west-9', buildId: 'pipeline-builder-inspect-x:11111111-2222-4333-8444-555555555555' } });
    expect(r.status).toBe(403);
    expect(r.body.identity).toMatchObject({ runnerId: 'runner-1', requestId: 'req-8', accountId: ACCOUNT });
  });

  it('never on a request it could not verify', async () => {
    const { http } = setup();
    const r = await http({ aud: 'someone-else' });
    expect(r.body).toEqual({ errorCode: 'SIGNATURE_INVALID', runnerVersion: '9.9.9' });
  });

  it('a malformed name claim is ignored (informational), the request still runs', async () => {
    const { http } = setup();
    const r = await http({ action: 'ping', pipelineId: undefined, name: 42 });
    expect(r.status).toBe(200);
    expect(r.body.identity).not.toHaveProperty('name');
  });

  it('logs the name (cleaned) beside the request', async () => {
    const { http, logs } = setup();
    await http({ action: 'ping', pipelineId: undefined, name: 'Prod\u0000\nEast' });
    expect(logs.find((l) => l.msg === 'Request handled')!.data).toMatchObject({ connectorName: 'Prod East' });
  });
});

describe('ping capabilities and reporting health', () => {
  it('reports identity:1 always; events:1 and the reporting health when the stack has reporting', async () => {
    const plain = setup();
    expect((await plain.http({ action: 'ping', pipelineId: undefined })).body.capabilities).toEqual(expect.arrayContaining(['identity:1']));
    expect((await plain.http({ action: 'ping', pipelineId: undefined, jti: 'req-2' })).body.capabilities).not.toContain('events:1');

    const { http, sent } = setup(
      { reporting: { deadLetterQueueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/dlq', lastEventParameter: '/pipeline-builder/events/last-event' } },
      {
        sqs: (n) => (n === 'GetQueueAttributesCommand' ? { Attributes: { ApproximateNumberOfMessages: '4' } } : {}),
        ssm: (n) => (n === 'GetParameterCommand' ? { Parameter: { Value: '2026-12-01T10:00:00.000Z' } } : {}),
      },
    );
    const r = await http({ action: 'ping', pipelineId: undefined });
    expect(r.body.capabilities).toEqual(expect.arrayContaining(['identity:1', 'events:1']));
    expect(r.body.reporting).toEqual({ failedEvents: 4, lastEventAt: '2026-12-01T10:00:00.000Z' });
    expect(sent.map((s) => s.name)).toEqual(['GetQueueAttributesCommand', 'GetParameterCommand']);
  });

  it('a parameter not written yet is "never"; a reporting read failure only drops the health, never the pong', async () => {
    const never = setup(
      { reporting: { deadLetterQueueUrl: 'https://sqs/q', lastEventParameter: '/p' } },
      { sqs: () => ({ Attributes: { ApproximateNumberOfMessages: '0' } }), ssm: () => { throw Object.assign(new Error('x'), { name: 'ParameterNotFound' }); } },
    );
    expect((await never.http({ action: 'ping', pipelineId: undefined })).body.reporting).toEqual({ failedEvents: 0, lastEventAt: null });
    const broken = setup({ reporting: { deadLetterQueueUrl: 'https://sqs/q', lastEventParameter: '/p' } }, { sqs: () => { throw new Error('boom'); } });
    const r = await broken.http({ action: 'ping', pipelineId: undefined });
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('reporting');
  });

  it('configFromEnv reads the reporting queue and parameter', () => {
    const env = { PLATFORM_BASE_URL: 'https://p', ALLOWED_REGIONS: 'us-east-1', ALLOWED_PIPELINE_PREFIXES: 'acme-', RUNNER_ID: 'r', REPORTING_DLQ_URL: 'https://sqs/q', REPORTING_LAST_EVENT_PARAMETER: '/p' };
    expect(configFromEnv(env).reporting).toEqual({ deadLetterQueueUrl: 'https://sqs/q', lastEventParameter: '/p' });
    expect(configFromEnv({ ...env, REPORTING_DLQ_URL: '' }).reporting).toBeUndefined();
  });

  describe('regions in replies', () => {
    it('every reply carries the connector\'s home region; an action naming a region echoes it', async () => {
      const prev = process.env.AWS_REGION;
      process.env.AWS_REGION = 'us-east-1';
      try {
        const { http } = setup();
        const ping = await http({ action: 'ping', pipelineId: undefined });
        expect(ping.body.identity).toMatchObject({ homeRegion: 'us-east-1' });
        expect(ping.body.identity).not.toHaveProperty('region');
        const status = await http({ action: 'inspect_connection_status', pipelineId: undefined, jti: 'req-9', inspectConnection: { kind: 'status', region: 'eu-west-9', buildId: 'pipeline-builder-inspect-x:11111111-2222-4333-8444-555555555555' } });
        expect(status.body.identity).toMatchObject({ homeRegion: 'us-east-1', region: 'eu-west-9' });
      } finally {
        if (prev === undefined) delete process.env.AWS_REGION; else process.env.AWS_REGION = prev;
      }
    });
  });
});
