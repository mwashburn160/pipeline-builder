// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for pipeline-events Lambda handler.
 */

import { jest, describe, it, expect, beforeEach, beforeAll, afterEach } from '@jest/globals';

/**
 * The stored credential is an OPAQUE service-account key — no claims, no
 * signature, nothing to verify locally. The handler trades it at platform's
 * `/auth/token/exchange` for a short-lived token, so `mockFetch` serves that
 * exchange, and the cutover behaviours under test are caching, re-reading the
 * secret after a 401, and refusing a pre-cutover JWT.
 */
const STORED_KEY = 'pb_sa_0123456789abcdef0123456789abcdef';
/** The token the exchange hands back. Never verified — only presented. */
const EXCHANGED_TOKEN = 'exchanged.access.token';

/** The exchange response, in api-core's `{ success, data }` envelope. */
function exchangeResponse(token: string = EXCHANGED_TOKEN, expiresIn = 300) {
  return { ok: true, status: 200, json: () => Promise.resolve({ success: true, data: { accessToken: token, expiresIn } }) };
}

// Mock Secrets Manager — returns the stored service-account key for any id.
// The github-token secret path resolves to the same string, which is fine: the
// commit-resolution tests mock the SCM fetch response regardless of the auth header.
const mockSend = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({
  SecretString: JSON.stringify({ password: STORED_KEY }),
});
jest.unstable_mockModule('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: jest.fn(() => ({ send: mockSend })),
  GetSecretValueCommand: jest.fn((params: unknown) => params),
}));

// CodePipeline is loaded by the SUT lazily via dynamic import() (see src/index.ts) —
// mock the module here. `send` resolves the pb.pipeline-id / pb.deploys tags, keyed
// by the ARN so different pipelines differ.
const mockTagsSend = jest.fn<(cmd: { resourceArn: string }) => Promise<unknown>>();
jest.unstable_mockModule('@aws-sdk/client-codepipeline', () => ({
  CodePipelineClient: jest.fn(() => ({ send: mockTagsSend })),
  ListTagsForResourceCommand: jest.fn((input: unknown) => input),
}));

// SQS (self-healing redrive) and CodeCommit (commit resolution) are
// NOT real dependencies of this package — they exist only in the Lambda runtime. The
// handler dynamic-imports them by name; jest's moduleNameMapper points both to
// test/aws-sdk-stub.js (see package.json), whose clients call these send fns via
// globalThis so we can install mocks and assert on the issued commands.
const mockSqsSend = jest.fn<(cmd: Record<string, unknown>) => Promise<unknown>>();
const mockCcSend = jest.fn<(cmd: Record<string, unknown>) => Promise<unknown>>();
const mockCwSend = jest.fn<(cmd: Record<string, unknown>) => Promise<unknown>>();
(globalThis as any).__sqsSend = mockSqsSend;
(globalThis as any).__ccSend = mockCcSend;
(globalThis as any).__cwSend = mockCwSend;

/** A CloudWatch GetMetricStatistics reply whose latest 1-minute Maximum is `ageSec`. */
const ageDatapoints = (ageSec: number) => ({
  Datapoints: [
    { Timestamp: new Date(Date.now() - 3 * 60 * 1000), Maximum: 1 },
    { Timestamp: new Date(Date.now() - 60 * 1000), Maximum: ageSec },
  ],
});

// Mock fetch globally
const mockFetch = jest.fn<(url: string, opts?: any) => any>();
global.fetch = mockFetch as unknown as typeof fetch;

import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';

// Must import after mocks
let handler: (event: SQSEvent, context?: { awsRequestId: string }) => Promise<SQSBatchResponse>;
let resetForTests: () => void;

beforeAll(async () => {
  process.env.PLATFORM_BASE_URL = 'https://api.example.com';
  process.env.PLATFORM_SECRET_NAME = 'pipeline-builder/test-org/platform';
  const mod = await import('../src/index.js');
  handler = mod.handler;
  resetForTests = mod._resetForTests;
});

function createSQSEvent(records: Array<Record<string, unknown>>): SQSEvent {
  return {
    Records: records.map((body, i) => ({
      messageId: `msg-${i}`,
      receiptHandle: `handle-${i}`,
      body: JSON.stringify(body),
      attributes: {} as any,
      messageAttributes: {},
      md5OfBody: '',
      eventSource: 'aws:sqs',
      eventSourceARN: 'arn:aws:sqs:us-east-1:123:pipeline-builder-events',
      awsRegion: 'us-east-1',
    })),
  };
}

const MOCK_CODEPIPELINE_EVENT = {
  'detail-type': 'CodePipeline Pipeline Execution State Change',
  'source': 'aws.codepipeline',
  'detail': {
    'pipeline': 'acme-webapp-pipeline',
    'execution-id': 'exec-123',
    'state': 'SUCCEEDED',
    'start-time': '2026-03-15T10:00:00Z',
  },
  'time': '2026-03-15T10:05:00Z',
  'region': 'us-east-1',
  'account': '123456789012',
};

/** Resolve pb.pipeline-id (+ pb.deploys) by the pipeline name embedded in the ARN. */
function tagResolver(cmd: { resourceArn: string }) {
  const arn = cmd.resourceArn;
  if (arn.includes('untagged-pipeline')) return Promise.resolve({ tags: [] });
  if (arn.includes('denied-pipeline')) {
    return Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }));
  }
  // A pipeline that declares a deploy stage surfaces a pb.deploys tag mapping the
  // stage name → environment (DORA deploy attribution).
  if (arn.includes('prod-pipeline')) {
    return Promise.resolve({
      tags: [
        { key: 'pb.pipeline-id', value: 'pipeline-uuid-1' },
        { key: 'pb.deploys', value: 'Deploy:production' },
      ],
    });
  }
  return Promise.resolve({ tags: [{ key: 'pb.pipeline-id', value: 'pipeline-uuid-1' }] });
}

describe('pipeline-events handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetForTests();
    // DORA commit enrichment is gated on DORA_ENABLED (`setup-events --with-dora`).
    // Off by default; the Phase-4 block turns it on (its beforeEach runs after this).
    delete process.env.DORA_ENABLED;
    mockSend.mockResolvedValue({
      SecretString: JSON.stringify({ password: STORED_KEY }),
    });
    mockTagsSend.mockImplementation(tagResolver);

    // Default CloudWatch: the DLQ's oldest message is 60s old (inside the ceiling).
    mockCwSend.mockReset();
    mockCwSend.mockImplementation(() => Promise.resolve(ageDatapoints(60)));

    // Default SQS: empty DLQ, no active move task → no redrive.
    mockSqsSend.mockImplementation((cmd) => {
      if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '0' } });
      if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
      return Promise.resolve({ TaskHandle: 'task-1' });
    });

    // Default: API calls succeed; anything else 404s (health POST tolerates this).
    mockFetch.mockImplementation((url: string, _opts?: unknown) => {
      if (url.includes('/auth/token/exchange')) return exchangeResponse();
      if (url.includes('/api/reports/events')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ data: { inserted: 1, skipped: 0 } }),
        });
      }
      if (url.includes('/api/reports/ingest-health')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('Not found') });
    });
  });

  /**
   * An ingest POST, matched on the EXACT path rather than a substring: the
   * cold-start bound lookup is `GET /api/reports/events/last-deploy-commit`, whose
   * URL also contains `/reports/events` and carries no body at all — a substring
   * match picked that up instead and tried to parse an undefined body.
   */
  const isIngestCall = (c: unknown[]) => String(c[0]).endsWith('/api/reports/events');

  function lastEventsBody() {
    const call = mockFetch.mock.calls.find(isIngestCall);
    return call ? JSON.parse((call as any[])[1].body) : null;
  }

  function ingestHealthBody() {
    const call = mockFetch.mock.calls.find((c: any[]) => c[0].includes('/reports/ingest-health'));
    return call ? JSON.parse(call[1].body) : null;
  }

  it('should use stored JWT token and POST events to reporting API', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

    expect(mockSend).toHaveBeenCalled(); // token from Secrets Manager
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.example.com/api/reports/events',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: `Bearer ${EXCHANGED_TOKEN}` }),
      }),
    );
  });

  it('should resolve the pb.pipeline-id tag and report against it (no ARN/account)', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

    const body = lastEventsBody();
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({
      pipelineId: 'pipeline-uuid-1',
      eventSource: 'codepipeline',
      eventType: 'PIPELINE',
      status: 'SUCCEEDED',
      executionId: 'exec-123',
    });
    expect(body.events[0].durationMs).toBe(300000); // 5 minutes
    // The ARN/account never leave AWS — not in the payload.
    expect(body.events[0].pipelineArn).toBeUndefined();
    expect(body.events[0].detail.account).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('123456789012');
    expect(JSON.stringify(body)).not.toContain('arn:aws:codepipeline');
  });

  // The region is what a FIRST-EVENT self-registration records for a pipeline
  // the platform has no registry row for (trigger/cancel address it there).
  it('forwards the region the event came from (the EventBridge envelope\'s)', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT, { ...MOCK_CODEPIPELINE_EVENT, region: 'eu-west-1' }]));
    const { events } = lastEventsBody();
    expect(events[0].region).toBe('us-east-1');
    expect(events[1].region).toBe('eu-west-1');
  });

  // The CodePipeline name the pipeline ACTUALLY deployed as: a first-event
  // self-registration records it instead of the name derived from the record.
  it('forwards the CodePipeline name the event carried', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
    const { events } = lastEventsBody();
    expect(events[0].pipelineName).toBe('acme-webapp-pipeline');
    expect(events[0].stackName).toBeUndefined();
  });

  it('forwards the EventBridge event id and SQS messageId per event, capped at 128', async () => {
    await handler(createSQSEvent([
      { ...MOCK_CODEPIPELINE_EVENT, id: 'evt-0b1c2d3e' },
      { ...MOCK_CODEPIPELINE_EVENT, id: 'e'.repeat(300) },
      MOCK_CODEPIPELINE_EVENT, // no id on the body → no sourceEventId
    ]));
    const { events } = lastEventsBody();
    expect(events[0]).toMatchObject({ sourceEventId: 'evt-0b1c2d3e', sourceMessageId: 'msg-0' });
    expect(events[1].sourceEventId).toHaveLength(128);
    expect(events[1].sourceMessageId).toBe('msg-1');
    expect(events[2].sourceEventId).toBeUndefined();
    expect(events[2].sourceMessageId).toBe('msg-2');
  });

  it('sends the Lambda awsRequestId as X-Request-Id on the ingest and ingest-health POSTs', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]), { awsRequestId: 'req-lambda-1' });
    const ingest = mockFetch.mock.calls.find(isIngestCall) as any[];
    const health = mockFetch.mock.calls.find((c: any[]) => c[0].includes('/reports/ingest-health')) as any[];
    expect(ingest[1].headers['X-Request-Id']).toBe('req-lambda-1');
    expect(health[1].headers['X-Request-Id']).toBe('req-lambda-1');
  });

  it('falls back to one uuid per batch for X-Request-Id without a Lambda context', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
    const ingest = mockFetch.mock.calls.find(isIngestCall) as any[];
    const health = mockFetch.mock.calls.find((c: any[]) => c[0].includes('/reports/ingest-health')) as any[];
    expect(ingest[1].headers['X-Request-Id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(health[1].headers['X-Request-Id']).toBe(ingest[1].headers['X-Request-Id']);
  });

  it('never logs a pipeline ARN or the account id — only a short digest', async () => {
    const lines: string[] = [];
    const spies = [
      jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }),
      jest.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }),
    ];
    try {
      await handler(createSQSEvent([
        { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'untagged-pipeline' } },
        { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'denied-pipeline' } },
      ]));
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const out = lines.join('\n');
    expect(out).toContain('pb.pipeline-id'); // the warnings did fire
    expect(out).toMatch(/arn#[0-9a-f]{12}/);
    expect(out).not.toContain('arn:aws:codepipeline');
    expect(out).not.toContain('123456789012');
  });

  it('should classify stage events correctly', async () => {
    await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      'detail-type': 'CodePipeline Stage Execution State Change',
      'detail': { ...MOCK_CODEPIPELINE_EVENT.detail, stage: 'Build' },
    }]));

    const body = lastEventsBody();
    expect(body.events[0].eventType).toBe('STAGE');
    expect(body.events[0].stageName).toBe('Build');
  });

  it('should classify action events and promote the failure summary to errorMessage', async () => {
    await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      'detail-type': 'CodePipeline Action Execution State Change',
      'detail': {
        ...MOCK_CODEPIPELINE_EVENT.detail,
        'state': 'FAILED',
        'stage': 'Build',
        'action': 'nodejs-build',
        'execution-result': {
          'external-execution-summary': 'Build failed: exit code 1',
          'external-execution-url': 'https://console.aws/build/123',
        },
      },
    }]));

    const body = lastEventsBody();
    expect(body.events[0].eventType).toBe('ACTION');
    expect(body.events[0].actionName).toBe('nodejs-build');
    expect(body.events[0].errorMessage).toBe('Build failed: exit code 1');
    // The log URL stays in detail for drill-down.
    expect(body.events[0].detail['execution-result']['external-execution-url'])
      .toBe('https://console.aws/build/123');
  });

  it('promotes a failed synth\'s PB_SYNTH_FAILURE line (read from the build log) to the failure reason', async () => {
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    const cbSend = jest.fn(async () => ({ builds: [{ logs: { groupName: '/aws/codebuild/synth', streamName: 'abc' } }] }));
    const logsSend = jest.fn(async (_cmd: unknown) => ({
      events: [
        { message: 'noise' },
        { message: 'PB_SYNTH_FAILURE {"code":"PLUGIN_NOT_INSTALLED","message":"acme/lint is not installed","plugins":[{"plugin":"acme/lint","code":"PLUGIN_NOT_INSTALLED","message":"not installed"}]}' },
      ],
    }));
    _setFailureReasonLoaderForTests((async (pkg: string) => (pkg.endsWith('codebuild')
      ? { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
      : { CloudWatchLogsClient: class { send = logsSend; }, FilterLogEventsCommand: class { constructor(public input: unknown) {} } })) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'state': 'FAILED',
          'stage': 'Build',
          'action': 'Synth',
          'type': { provider: 'CodeBuild', category: 'Build' },
          'execution-result': {
            'external-execution-id': 'synth-project:0b7e3c2a-1111-2222-3333-444455556666',
            'external-execution-summary': 'Error while executing command: pipeline-manager pipeline synth. Reason: exit status 1',
          },
        },
      }]));
      const event = lastEventsBody().events[0];
      expect(event.errorMessage).toBe('PLUGIN_NOT_INSTALLED: acme/lint is not installed');
      expect(event.detail.pbFailure).toEqual({
        code: 'PLUGIN_NOT_INSTALLED',
        message: 'acme/lint is not installed',
        plugins: [{ plugin: 'acme/lint', code: 'PLUGIN_NOT_INSTALLED', message: 'not installed' }],
      });
      expect((logsSend.mock.calls[0]![0] as { input: { filterPattern: string } }).input.filterPattern).toBe('"PB_SYNTH_FAILURE"');
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  it('follows FilterLogEvents pages: an empty first page with a nextToken does not hide the marker', async () => {
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    const cbSend = jest.fn(async () => ({ builds: [{ logs: { groupName: '/aws/codebuild/synth', streamName: 'abc' } }] }));
    const logsSend = jest.fn(async (cmd: unknown) => ((cmd as { input: { nextToken?: string } }).input.nextToken
      ? { events: [{ message: 'PB_SYNTH_FAILURE {"code":"PLUGIN_NOT_INSTALLED","message":"acme/lint is not installed","plugins":[]}' }] }
      : { events: [], nextToken: 'page-2' }));
    _setFailureReasonLoaderForTests((async (pkg: string) => (pkg.endsWith('codebuild')
      ? { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
      : { CloudWatchLogsClient: class { send = logsSend; }, FilterLogEventsCommand: class { constructor(public input: unknown) {} } })) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'state': 'FAILED',
          'stage': 'Build',
          'action': 'Synth',
          'type': { provider: 'CodeBuild', category: 'Build' },
          'execution-result': { 'external-execution-id': 'synth-project:0b7e3c2a-1111-2222-3333-444455556666' },
        },
      }]));
      expect(lastEventsBody().events[0].errorMessage).toBe('PLUGIN_NOT_INSTALLED: acme/lint is not installed');
      expect(logsSend).toHaveBeenCalledTimes(2);
      expect((logsSend.mock.calls[1]![0] as { input: { nextToken?: string } }).input.nextToken).toBe('page-2');
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  it('promotes the compute size a SUCCEEDED CodeBuild action ran on, raw as AWS spells it', async () => {
    // Duration x compute size is the vCPU-minute figure the tier ladder is
    // derived from. Raw rather than
    // normalised because this Lambda ships as ONE bundled file and cannot import
    // the vocabulary (see single-file-constraint.test.ts).
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    const cbSend = jest.fn(async () => ({ builds: [{ environment: { computeType: 'BUILD_GENERAL1_LARGE' } }] }));
    _setFailureReasonLoaderForTests((async () => (
      { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
    )) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'state': 'SUCCEEDED',
          'stage': 'Build',
          'action': 'Build',
          'type': { provider: 'CodeBuild', category: 'Build' },
          'execution-result': { 'external-execution-id': 'build-project:0b7e3c2a-1111-2222-3333-444455556666' },
        },
      }]));
      expect(lastEventsBody().events[0].computeType).toBe('BUILD_GENERAL1_LARGE');
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  it('spends no AWS call on a non-CodeBuild action or a non-terminal one', async () => {
    // Reading the size mid-flight would spend a call to learn something with no
    // duration to pair it with.
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    const cbSend = jest.fn(async () => ({ builds: [{ environment: { computeType: 'BUILD_GENERAL1_SMALL' } }] }));
    _setFailureReasonLoaderForTests((async () => (
      { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
    )) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'state': 'STARTED',
          'stage': 'Build',
          'action': 'Build',
          'type': { provider: 'CodeBuild', category: 'Build' },
          'execution-result': { 'external-execution-id': 'build-project:0b7e3c2a-1111-2222-3333-444455556666' },
        },
      }]));
      expect(cbSend).not.toHaveBeenCalled();
      expect(lastEventsBody().events[0].computeType).toBeUndefined();
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  it.each(['CANCELED', 'ABANDONED'])('reads the compute size of a %s CodeBuild action too (it ran)', async (state) => {
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    const cbSend = jest.fn(async () => ({ builds: [{ environment: { computeType: 'BUILD_GENERAL1_MEDIUM' } }] }));
    _setFailureReasonLoaderForTests((async () => (
      { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
    )) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          state,
          'stage': 'Build',
          'action': 'Build',
          'type': { provider: 'CodeBuild', category: 'Build' },
          'execution-result': { 'external-execution-id': 'build-project:0b7e3c2a-1111-2222-3333-444455556666' },
        },
      }]));
      expect(lastEventsBody().events[0].computeType).toBe('BUILD_GENERAL1_MEDIUM');
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  it('forwards the action without a compute size when the read is refused', async () => {
    // Best-effort by design: the ingest then records the action as UNMEASURED
    // rather than as free, which is what keeps the coverage gap visible.
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    _setFailureReasonLoaderForTests((async () => { throw new Error('AccessDenied'); }) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'state': 'SUCCEEDED',
          'stage': 'Build',
          'action': 'Build',
          'type': { provider: 'CodeBuild', category: 'Build' },
          'execution-result': { 'external-execution-id': 'build-project:0b7e3c2a-1111-2222-3333-444455556666' },
        },
      }]));
      const event = lastEventsBody().events[0];
      expect(event.computeType).toBeUndefined();
      expect(event.eventType).toBe('ACTION');
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  describe('queue and provisioning time (Flow report)', () => {
    const terminalBuildAction = (state = 'SUCCEEDED') => ({
      ...MOCK_CODEPIPELINE_EVENT,
      'detail-type': 'CodePipeline Action Execution State Change',
      'detail': {
        ...MOCK_CODEPIPELINE_EVENT.detail,
        state,
        'stage': 'Build',
        'action': 'Build',
        'type': { provider: 'CodeBuild', category: 'Build' },
        'execution-result': { 'external-execution-id': 'build-project:0b7e3c2a-1111-2222-3333-444455556666' },
      },
    });

    it('forwards the QUEUED / PROVISIONING durations from the SAME BatchGetBuilds read as the compute size', async () => {
      const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
      const cbSend = jest.fn(async () => ({
        builds: [{
          environment: { computeType: 'BUILD_GENERAL1_MEDIUM' },
          phases: [
            { phaseType: 'SUBMITTED', durationInSeconds: 0 },
            // Exact start/end wins over the whole-second duration.
            { phaseType: 'QUEUED', startTime: new Date('2026-03-15T10:00:01.000Z'), endTime: new Date('2026-03-15T10:00:43.500Z'), durationInSeconds: 42 },
            { phaseType: 'PROVISIONING', durationInSeconds: 17 },
            { phaseType: 'BUILD', durationInSeconds: 120 },
          ],
        }],
      }));
      _setFailureReasonLoaderForTests((async () => (
        { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
      )) as never);
      try {
        await handler(createSQSEvent([terminalBuildAction()]));
        const event = lastEventsBody().events[0];
        expect(event.computeType).toBe('BUILD_GENERAL1_MEDIUM');
        expect(event.buildPhases).toEqual({ queuedMs: 42_500, provisioningMs: 17_000 });
        // One AWS call serves both.
        expect(cbSend).toHaveBeenCalledTimes(1);
      } finally {
        _setFailureReasonLoaderForTests(undefined);
      }
    });

    it('omits a phase AWS did not report (never guessed as zero), and the field when neither was', async () => {
      const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
      const cbSend = jest.fn<(...a: unknown[]) => Promise<unknown>>()
        .mockResolvedValueOnce({ builds: [{ environment: { computeType: 'BUILD_GENERAL1_SMALL' }, phases: [{ phaseType: 'QUEUED', durationInSeconds: 3 }] }] })
        .mockResolvedValueOnce({ builds: [{ environment: { computeType: 'BUILD_GENERAL1_SMALL' }, phases: [{ phaseType: 'BUILD', durationInSeconds: 3 }] }] });
      _setFailureReasonLoaderForTests((async () => (
        { CodeBuildClient: class { send = cbSend; }, BatchGetBuildsCommand: class { constructor(public input: unknown) {} } }
      )) as never);
      try {
        const latest = () => JSON.parse((mockFetch.mock.calls.filter(isIngestCall).at(-1) as any[])[1].body);
        await handler(createSQSEvent([terminalBuildAction()]));
        expect(latest().events[0].buildPhases).toEqual({ queuedMs: 3000 });
        await handler(createSQSEvent([terminalBuildAction('CANCELED')]));
        expect(latest().events[0].computeType).toBe('BUILD_GENERAL1_SMALL');
        expect(latest().events[0].buildPhases).toBeUndefined();
      } finally {
        _setFailureReasonLoaderForTests(undefined);
      }
    });

    it('forwards an approval action with its type.category intact in detail (the approval-wait report keys on it)', async () => {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          state: 'SUCCEEDED',
          stage: 'Release',
          action: 'ManualApproval',
          type: { owner: 'AWS', provider: 'Manual', category: 'Approval', version: '1' },
        },
      }]));
      const event = lastEventsBody().events[0];
      expect(event.detail.type).toEqual({ owner: 'AWS', provider: 'Manual', category: 'Approval', version: '1' });
      expect(event.buildPhases).toBeUndefined();
    });
  });

  it('forwards a failed CodeBuild action unchanged when its log cannot be read', async () => {
    const { _setFailureReasonLoaderForTests } = await import('../src/failure-reason.js');
    _setFailureReasonLoaderForTests((async () => { throw new Error('AccessDenied'); }) as never);
    try {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Action Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'state': 'FAILED',
          'action': 'Synth',
          'execution-result': {
            'external-execution-id': 'synth-project:0b7e3c2a-1111-2222-3333-444455556666',
            'external-execution-summary': 'exit status 1',
          },
        },
      }]));
      const event = lastEventsBody().events[0];
      expect(event.errorMessage).toBe('exit status 1');
      expect(event.detail.pbFailure).toBeUndefined();
    } finally {
      _setFailureReasonLoaderForTests(undefined);
    }
  });

  it('should handle multiple events in batch', async () => {
    await handler(createSQSEvent([
      MOCK_CODEPIPELINE_EVENT,
      { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, state: 'FAILED' } },
    ]));
    expect(lastEventsBody().events).toHaveLength(2);
  });

  it('should SKIP events for untagged pipelines (no POST)', async () => {
    await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'untagged-pipeline' },
    }]));
    // No resolvable id → nothing posted to reporting.
    expect(mockFetch.mock.calls.find(isIngestCall)).toBeUndefined();
  });

  it('should SKIP CodeBuild (non-pipeline) events', async () => {
    await handler(createSQSEvent([{
      'detail-type': 'CodeBuild Build State Change',
      'source': 'aws.codebuild',
      'detail': { 'build-status': 'FAILED', 'project-name': 'some-project' },
      'time': '2026-03-15T10:05:00Z',
      'region': 'us-east-1',
      'account': '123456789012',
    }]));
    expect(mockFetch.mock.calls.find(isIngestCall)).toBeUndefined();
  });

  it('reports AccessDenied as a BATCH ITEM failure, not a whole-batch throw', async () => {
    // The mapping declares `ReportBatchItemFailures`, so a record whose resolution
    // fails is returned by messageId and redelivered ALONE — it no longer drags its
    // nine healthy neighbours back onto the queue with it.
    //
    // The failure still surfaces: a WARN naming the messageId, and after
    // maxReceiveCount the message lands in the DLQ. What it no longer does is fail
    // the Lambda invocation, which is the point.
    const res = await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'denied-pipeline' },
    }]));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'msg-0' }]);
  });

  it.each([
    ['an error with no status or retry hint (a dropped socket)', Object.assign(new Error('socket hang up'), { name: 'Error' })],
    ['a TypeError from the transport', new TypeError('fetch failed')],
  ])('retries (batch item failure) a tag lookup that fails with %s — only a definitive answer skips', async (_label, err) => {
    mockTagsSend.mockImplementationOnce(() => Promise.reject(err));
    const res = await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'flaky-pipeline' },
    }]));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'msg-0' }]);
  });

  it.each([
    ['ResourceNotFoundException', { name: 'ResourceNotFoundException', $metadata: { httpStatusCode: 400 } }],
    ['InvalidArnException', { name: 'InvalidArnException', $metadata: { httpStatusCode: 400 } }],
  ])('skips (never retries) a tag lookup answered with %s', async (_label, shape) => {
    mockTagsSend.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('definitive'), shape)));
    const res = await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'gone-pipeline' },
    }]));
    expect(res.batchItemFailures).toEqual([]);
  });

  it('keeps the good records when ONE record in the batch fails to resolve', async () => {
    // This is the behaviour the whole change is for: one bad message must not hold
    // healthy events past the reporting settle window while it retries.
    const res = await handler(createSQSEvent([
      MOCK_CODEPIPELINE_EVENT,
      { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'denied-pipeline' } },
    ]));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    // The healthy record was still forwarded.
    const body = lastEventsBody();
    expect(body.events).toHaveLength(1);
  });

  it('returns no item failures when every record succeeds', async () => {
    // An EMPTY batchItemFailures means "delete the whole batch" — the success case.
    const res = await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
    expect(res.batchItemFailures).toEqual([]);
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['an array', [1, 2]],
    ['a number', 42],
    ['a non-string detail-type', { ...MOCK_CODEPIPELINE_EVENT, 'detail-type': 7 }],
    ['a non-object detail', { ...MOCK_CODEPIPELINE_EVENT, detail: 'nope' }],
  ])('skips (never retries) a JSON body that is %s, keeping the good records', async (_label, body) => {
    const res = await handler(createSQSEvent([body as unknown as Record<string, unknown>, MOCK_CODEPIPELINE_EVENT]));
    // A throw here used to fail the record, which SQS redelivered until the DLQ.
    expect(res.batchItemFailures).toEqual([]);
    expect(lastEventsBody().events).toHaveLength(1);
  });

  it('should throw if PLATFORM_BASE_URL is not set', async () => {
    const origUrl = process.env.PLATFORM_BASE_URL;
    delete process.env.PLATFORM_BASE_URL;
    await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).rejects.toThrow('PLATFORM_BASE_URL');
    process.env.PLATFORM_BASE_URL = origUrl;
  });

  it('POSTs to the reporting API without a double slash when PLATFORM_BASE_URL ends in "/"', async () => {
    const origUrl = process.env.PLATFORM_BASE_URL;
    process.env.PLATFORM_BASE_URL = 'https://api.example.com/';
    try {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      const urls = mockFetch.mock.calls.map((c) => String(c[0]));
      expect(urls).toContain('https://api.example.com/api/reports/events');
      expect(urls.filter((u) => u.includes('.com//'))).toEqual([]);
    } finally {
      process.env.PLATFORM_BASE_URL = origUrl;
    }
  });

  it('refuses a malformed DORA_ENABLED instead of silently disabling DORA', async () => {
    process.env.DORA_ENABLED = 'maybe';
    await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).rejects.toThrow('Invalid environment variable DORA_ENABLED="maybe" is not a boolean');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns every posted record for retry when the reporting API fails', async () => {
    // The POST is ONE call for the whole batch, so a 500 means none of these events
    // landed — each record that carried one must come back. Records that parsed to
    // nothing are NOT returned: retrying them would loop until the DLQ.
    mockFetch.mockImplementation((url: string) => {
      // The exchange must keep resolving: the handler trades the stored key for
      // a token before every batch.
      if (url.includes('/auth/token/exchange')) return exchangeResponse();
      return Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('Internal Server Error') });
    });
    const res = await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT, MOCK_CODEPIPELINE_EVENT]));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'msg-0' }, { itemIdentifier: 'msg-1' }]);
  });

  it('returns only the records that carried an event when the reporting call THROWS', async () => {
    // An unreachable platform / timeout is as transient as a 5xx. Throwing would
    // redeliver the whole batch, the intentional skip (untagged) included.
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/auth/token/exchange')) return exchangeResponse();
      return Promise.reject(new Error('ECONNRESET'));
    });
    const res = await handler(createSQSEvent([
      MOCK_CODEPIPELINE_EVENT,
      { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'untagged-pipeline' } },
    ]));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'msg-0' }]);
  });

  describe('a refused event does not poison the batch', () => {
    /** Ingest that refuses (400) any request carrying the event with this executionId. */
    function ingestRefusing(badExecutionId: string, otherStatus = 200) {
      mockFetch.mockImplementation((url: string, opts?: any) => {
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.endsWith('/api/reports/events')) {
          const { events } = JSON.parse(opts.body);
          if (events.some((e: any) => e.executionId === badExecutionId)) {
            return Promise.resolve({ ok: false, status: 400, text: () => Promise.resolve('detail exceeds 8KB serialized size') });
          }
          if (otherStatus !== 200) {
            return Promise.resolve({ ok: false, status: otherStatus, text: () => Promise.resolve('unavailable') });
          }
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: { inserted: events.length } }) });
        }
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('Not found') });
      });
    }
    const withExecution = (id: string) => ({ ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, 'execution-id': id } });
    const ingestBodies = () => mockFetch.mock.calls.filter(isIngestCall).map((c: any[]) => JSON.parse(c[1].body).events.map((e: any) => e.executionId));

    it('delivers the rest and drops the refused event (no retry of anything)', async () => {
      ingestRefusing('bad');
      const res = await handler(createSQSEvent([withExecution('good-1'), withExecution('bad'), withExecution('good-2')]));
      // Nothing comes back: the good events landed, the refused one would be refused forever.
      expect(res.batchItemFailures).toEqual([]);
      // One batch POST, then one POST per event.
      expect(ingestBodies()).toEqual([['good-1', 'bad', 'good-2'], ['good-1'], ['bad'], ['good-2']]);
      // Only the delivered events count toward delivery health.
      expect(ingestHealthBody()).toMatchObject({ forwarded: 2 });
    });

    it('drops a lone refused event without a per-event resend', async () => {
      ingestRefusing('bad');
      const res = await handler(createSQSEvent([withExecution('bad')]));
      expect(res.batchItemFailures).toEqual([]);
      expect(ingestBodies()).toEqual([['bad']]);
    });

    it('still retries an event whose single resend fails transiently', async () => {
      ingestRefusing('bad', 503);
      const res = await handler(createSQSEvent([withExecution('good-1'), withExecution('bad')]));
      expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'msg-0' }]);
    });
  });

  describe('pb.deploys → per-stage environment', () => {
    it('should set environment on a deploy-stage STAGE event listed in pb.deploys', async () => {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Stage Execution State Change',
        'detail': {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'pipeline': 'prod-pipeline',
          'stage': 'Deploy',
          'source-revisions': [{ revisionId: 'abc123def456', branchName: 'main' }],
        },
      }]));

      const body = lastEventsBody();
      expect(body.events).toHaveLength(1);
      expect(body.events[0]).toMatchObject({
        pipelineId: 'pipeline-uuid-1',
        eventType: 'STAGE',
        stageName: 'Deploy',
        commitSha: 'abc123def456',
        commitRef: 'main',
        environment: 'production',
      });
    });

    it('should NOT set environment on a non-deploy stage (not in pb.deploys)', async () => {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        'detail-type': 'CodePipeline Stage Execution State Change',
        'detail': { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'prod-pipeline', stage: 'Build' },
      }]));
      expect(lastEventsBody().events[0].environment).toBeUndefined();
    });

    it('should NOT set environment on a PIPELINE event (no stage ⇒ not a deploy)', async () => {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'prod-pipeline' },
      }]));
      expect(lastEventsBody().events[0].environment).toBeUndefined();
    });

    it('should leave commit/ref/environment undefined for events with no revision and no deploy stage', async () => {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      const body = lastEventsBody();
      expect(body.events[0].commitSha).toBeUndefined();
      expect(body.events[0].commitRef).toBeUndefined();
      expect(body.events[0].environment).toBeUndefined();
    });
  });

  describe('in-account commit range (commitTimestamp/commitCount)', () => {
    // Commit enrichment only runs when DORA is enabled (setup-events --with-dora).
    beforeEach(() => { process.env.DORA_ENABLED = 'true'; });

    it('skips commit resolution (no SCM call) when DORA is disabled, even with a valid source', async () => {
      delete process.env.DORA_ENABLED; // entitlement gate off (org without advanced_reporting)
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{
            revisionId: 'deadbeef',
            branchName: 'main',
            revisionUrl: 'https://us-east-1.console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/deadbeef?region=us-east-1',
          }],
        },
      }]));
      const body = lastEventsBody();
      expect(body.events[0].commitSha).toBe('deadbeef'); // standard reporting still forwards
      expect(body.events[0].commitTimestamp).toBeUndefined(); // DORA enrichment skipped
      expect(body.events[0].commitCount).toBeUndefined();
      expect(mockCcSend).not.toHaveBeenCalled(); // no CodeCommit GetCommit
    });

    it('resolves a CodeCommit commit timestamp via GetCommit (single commit, cold start)', async () => {
      mockCcSend.mockImplementation(() => Promise.resolve({
        commit: { committer: { date: '1710000000 +0000' }, parents: ['cafebabe'] },
      }));
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{
            revisionId: 'deadbeef',
            branchName: 'main',
            revisionUrl: 'https://us-east-1.console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/deadbeef?region=us-east-1',
          }],
        },
      }]));

      const body = lastEventsBody();
      expect(body.events[0].commitSha).toBe('deadbeef');
      expect(body.events[0].commitTimestamp).toBe(new Date(1710000000 * 1000).toISOString());
      expect(body.events[0].commitCount).toBe(1);
      expect(mockCcSend).toHaveBeenCalled();
    });

    /**
     * COLD-START RECOVERY. The exclusive lower bound for "commits since the last
     * deploy" lives in a warm-container map, so a fresh container had none and the
     * range collapsed to the single newest commit — lead time came out as that
     * commit's age and `commitCount` as 1, on most invocations, with nothing in the
     * data marking the number as degraded. The bound is now read back from the
     * reporting API, which persists it as `commit_sha`.
     */
    it('recovers the commit-range lower bound from the reporting API on a cold start', async () => {
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('/api/reports/events/last-deploy-commit')) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: { commitSha: 'cafebabe', deployedAt: '2026-03-01T00:00:00Z' } }) });
        }
        if (String(url).endsWith('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });
      // TWO unshipped commits: deadbeef → middle → cafebabe, where cafebabe is the
      // recovered bound (already deployed, so EXCLUSIVE — the walk stops on it).
      // The SDK stub spreads a command's input flat, so the id is `cmd.commitId`.
      mockCcSend.mockImplementation((cmd: any) => {
        if (cmd?.commitId === 'deadbeef') return Promise.resolve({ commit: { committer: { date: '1710000600 +0000' }, parents: ['middle'] } });
        if (cmd?.commitId === 'middle') return Promise.resolve({ commit: { committer: { date: '1710000300 +0000' }, parents: ['cafebabe'] } });
        // Reaching the bound itself would mean the walk ignored it.
        throw new Error(`walked past the bound to ${String(cmd?.commitId)}`);
      });

      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{
            revisionId: 'deadbeef',
            branchName: 'main',
            revisionUrl: 'https://us-east-1.console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/deadbeef?region=us-east-1',
          }],
        },
      }]));

      // The bound was asked for at all — that is the fix.
      expect(mockFetch.mock.calls.some((c: any[]) => String(c[0]).includes('last-deploy-commit'))).toBe(true);
      const body = lastEventsBody();
      // Lead time is measured from the OLDEST UNSHIPPED commit — `middle`, not HEAD
      // and not the already-deployed bound. Without the recovered bound this would
      // have been HEAD's own timestamp and a count of 1.
      expect(body.events[0].commitTimestamp).toBe(new Date(1710000300 * 1000).toISOString());
      expect(body.events[0].commitCount).toBe(2);
    });

    it('still forwards the event when the bound lookup fails, resolving a single commit', async () => {
      // Best-effort: a reporting-API blip must degrade lead time, never fail the
      // batch — that would redeliver events the ingest already has.
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('/api/reports/events/last-deploy-commit')) {
          return Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve('down') });
        }
        if (String(url).endsWith('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });
      mockCcSend.mockImplementation(() => Promise.resolve({
        commit: { committer: { date: '1710000000 +0000' }, parents: ['cafebabe'] },
      }));

      const res = await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{
            revisionId: 'deadbeef',
            branchName: 'main',
            revisionUrl: 'https://us-east-1.console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/deadbeef?region=us-east-1',
          }],
        },
      }]));

      expect(res.batchItemFailures).toEqual([]);
      expect(lastEventsBody().events[0].commitCount).toBe(1);
    });

    it('resolves a GitHub commit timestamp via the commits API', async () => {
      mockFetch.mockImplementation((url: string) => {
      // The exchange must keep resolving: the handler trades the stored key for
      // a token before every batch.
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('api.github.com')) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ commit: { committer: { date: '2026-03-14T09:00:00Z' } } }) });
        }
        if (url.includes('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });

      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{
            revisionId: 'abc123',
            branchName: 'main',
            revisionUrl: 'https://github.com/acme/webapp/commit/abc123',
          }],
        },
      }]));

      const body = lastEventsBody();
      expect(body.events[0].commitTimestamp).toBe('2026-03-14T09:00:00.000Z');
      expect(body.events[0].commitCount).toBe(1);
      const ghCall = mockFetch.mock.calls.find((c: any[]) => c[0].includes('api.github.com'));
      expect(ghCall![0]).toContain('/repos/acme/webapp/commits/abc123');
    });

    const mockBitbucket = (bitbucketStatus: number) => {
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('api.bitbucket.org')) {
          return Promise.resolve({ ok: bitbucketStatus === 200, status: bitbucketStatus, json: () => Promise.resolve({ date: '2026-03-15T10:00:00+00:00' }) });
        }
        if (url.includes('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });
    };
    const bitbucketEvent = (sha: string) => createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: {
        ...MOCK_CODEPIPELINE_EVENT.detail,
        'source-revisions': [{ revisionId: sha, branchName: 'main', revisionUrl: `https://bitbucket.org/acme/webapp/commits/${sha}` }],
      },
    }]);

    it('resolves a Bitbucket commit timestamp via the commit API', async () => {
      mockBitbucket(200);
      await handler(bitbucketEvent('bb111'));
      expect(lastEventsBody().events[0]).toMatchObject({ commitTimestamp: '2026-03-15T10:00:00.000Z', commitCount: 1 });
      const bbCall = mockFetch.mock.calls.find((c: any[]) => c[0].includes('api.bitbucket.org'));
      expect(bbCall![0]).toBe('https://api.bitbucket.org/2.0/repositories/acme/webapp/commit/bb111');
    });

    it('omits the Bitbucket commit fields when rate-limited (never fails the batch)', async () => {
      mockBitbucket(429);
      await handler(bitbucketEvent('bb222'));
      expect(lastEventsBody().events[0].commitSha).toBe('bb222');
      expect(lastEventsBody().events[0].commitTimestamp).toBeUndefined();
    });

    it('omits commitTimestamp/commitCount when the source type is unknown (no revisionUrl)', async () => {
      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{ revisionId: 'abc123', branchName: 'main' }],
        },
      }]));
      const body = lastEventsBody();
      expect(body.events[0].commitSha).toBe('abc123');
      expect(body.events[0].commitTimestamp).toBeUndefined();
      expect(body.events[0].commitCount).toBeUndefined();
      // No SCM calls attempted for an unknown source.
      expect(mockFetch.mock.calls.find((c: any[]) => c[0].includes('api.github.com'))).toBeUndefined();
      expect(mockCcSend).not.toHaveBeenCalled();
    });

    it('omits the fields (never fails the batch) when commit resolution errors', async () => {
      mockCcSend.mockImplementation(() => Promise.reject(new Error('boom')));
      await expect(handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'source-revisions': [{
            revisionId: 'deadbeef',
            revisionUrl: 'https://console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/deadbeef',
          }],
        },
      }]))).resolves.toEqual({ batchItemFailures: [] });
      const body = lastEventsBody();
      expect(body.events[0].commitTimestamp).toBeUndefined();
      expect(body.events[0].commitCount).toBeUndefined();
    });
  });

  describe('S12 — cache freshness', () => {
    beforeEach(() => { process.env.DORA_ENABLED = 'true'; });
    afterEach(() => { jest.restoreAllMocks(); });

    const ccEvent = {
      ...MOCK_CODEPIPELINE_EVENT,
      detail: {
        ...MOCK_CODEPIPELINE_EVENT.detail,
        'source-revisions': [{
          revisionId: 'feedface',
          revisionUrl: 'https://console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/feedface',
        }],
      },
    };

    it('does NOT cache an empty commit result — a later event for the same sha retries the SCM', async () => {
      mockCcSend.mockImplementationOnce(() => Promise.reject(new Error('throttled')));
      await handler(createSQSEvent([ccEvent]));
      expect(lastEventsBody().events[0].commitTimestamp).toBeUndefined();

      mockFetch.mock.calls.length = 0;
      mockCcSend.mockImplementation(() => Promise.resolve({ commit: { committer: { date: '1710000000 +0000' }, parents: [] } }));
      await handler(createSQSEvent([ccEvent]));
      expect(lastEventsBody().events[0].commitTimestamp).toBe(new Date(1710000000 * 1000).toISOString());
    });

    it('re-reads the pipeline tags once the positive cache entry expires (pb.deploys changed by a re-synth)', async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockTagsSend).toHaveBeenCalledTimes(1); // served from cache

      clock.mockReturnValue(now + 16 * 60 * 1000);
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockTagsSend).toHaveBeenCalledTimes(2); // expired → re-resolved
    });
  });

  describe('ingest-health + self-healing DLQ redrive', () => {
    it('POSTs ingest-health after a successful batch (forwarded + lastEventAt)', async () => {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      const health = ingestHealthBody();
      expect(health).toMatchObject({ forwarded: 1, dropped: 0, lastEventAt: '2026-03-15T10:05:00Z' });
    });

    it('starts a DLQ→main move task when the DLQ is non-empty and none is running', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '5' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

      const move = mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask');
      expect(move).toBeDefined();
      expect(move![0].SourceArn).toBe('arn:aws:sqs:us-east-1:123:pipeline-builder-events-dlq');
      expect(move![0].DestinationArn).toBe('arn:aws:sqs:us-east-1:123:pipeline-builder-events');
      // Health still reports the current DLQ depth as `dropped`.
      expect(ingestHealthBody()).toMatchObject({ dropped: 5 });
    });

    it('derives the DLQ ARN/URL in the trigger queue\'s OWN partition (GovCloud)', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '2' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });
      const ev = createSQSEvent([{ ...MOCK_CODEPIPELINE_EVENT, region: 'us-gov-west-1' }]);
      for (const r of ev.Records) {
        (r as any).eventSourceARN = 'arn:aws-us-gov:sqs:us-gov-west-1:123:pipeline-builder-events';
        (r as any).awsRegion = 'us-gov-west-1';
      }

      await handler(ev);

      const move = mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask');
      expect(move![0].SourceArn).toBe('arn:aws-us-gov:sqs:us-gov-west-1:123:pipeline-builder-events-dlq');
      expect(move![0].DestinationArn).toBe('arn:aws-us-gov:sqs:us-gov-west-1:123:pipeline-builder-events');
      const attrs = mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'GetQueueAttributes');
      expect((attrs![0] as any).QueueUrl).toBe('https://sqs.us-gov-west-1.amazonaws.com/123/pipeline-builder-events-dlq');
      // ...and the pipeline tag lookup used the same partition.
      expect(mockTagsSend.mock.calls.map((c) => c[0].resourceArn)).toContain('arn:aws-us-gov:codepipeline:us-gov-west-1:123456789012:acme-webapp-pipeline');
    });

    it('uses the .com.cn endpoint suffix for a China-partition queue', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '0' } });
        return Promise.resolve({ Results: [] });
      });
      const ev = createSQSEvent([{ ...MOCK_CODEPIPELINE_EVENT, region: 'cn-north-1' }]);
      for (const r of ev.Records) (r as any).eventSourceARN = 'arn:aws-cn:sqs:cn-north-1:123:pipeline-builder-events';

      await handler(ev);

      const attrs = mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'GetQueueAttributes');
      expect((attrs![0] as any).QueueUrl).toBe('https://sqs.cn-north-1.amazonaws.com.cn/123/pipeline-builder-events-dlq');
      expect(mockTagsSend.mock.calls.map((c) => c[0].resourceArn)).toContain('arn:aws-cn:codepipeline:cn-north-1:123456789012:acme-webapp-pipeline');
    });

    it('does NOT start a move task when one is already running (one-at-a-time)', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '5' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [{ Status: 'RUNNING' }] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeUndefined();
    });

    it('does NOT start a move task when the DLQ is empty', async () => {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeUndefined();
    });

    it('never fails the batch when the redrive machinery throws', async () => {
      mockSqsSend.mockImplementation(() => Promise.reject(new Error('sqs boom')));
      // An EMPTY batchItemFailures is the success shape: "delete the whole batch".
      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).resolves.toEqual({ batchItemFailures: [] });
      // The events batch still posted successfully.
      expect(lastEventsBody().events).toHaveLength(1);
    });
  });

  it('should not compute duration for STARTED events', async () => {
    await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, state: 'STARTED' },
    }]));
    const body = lastEventsBody();
    expect(body.events[0].durationMs).toBeUndefined();
    expect(body.events[0].completedAt).toBeUndefined();
  });

  // A superseded execution and an abandoned action are over: without a
  // completedAt they read as still running in every report.
  it.each(['SUPERSEDED', 'ABANDONED'])('treats %s as terminal (completedAt + duration)', async (state) => {
    await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, state },
    }]));
    const event = lastEventsBody().events[0];
    expect(event.completedAt).toBe(MOCK_CODEPIPELINE_EVENT.time);
    expect(event.durationMs).toBeDefined();
  });

  // A retried stage re-opens the execution after its terminal FAILED. The row must
  // say WHEN it re-opened (event.time), not the execution's original start, or the
  // reports cannot tell "running again" from "failed".
  it('stamps a RESUMED event with the moment it resumed, and leaves it non-terminal', async () => {
    await handler(createSQSEvent([{
      ...MOCK_CODEPIPELINE_EVENT,
      detail: { ...MOCK_CODEPIPELINE_EVENT.detail, state: 'RESUMED' },
    }]));
    const event = lastEventsBody().events[0];
    expect(event.status).toBe('RESUMED');
    expect(event.startedAt).toBe(MOCK_CODEPIPELINE_EVENT.time);
    expect(event.startedAt).not.toBe(MOCK_CODEPIPELINE_EVENT.detail['start-time']);
    expect(event.completedAt).toBeUndefined();
    expect(event.durationMs).toBeUndefined();
  });

  it('omits the duration when AWS sent no start-time, instead of reporting 0', async () => {
    // `startedAt` falls back to `event.time` so the row still lands in the report
    // windows (which filter on started_at) — but on a TERMINAL event that makes
    // start and completion the same instant, so the duration used to come out as
    // exactly 0 and be reported as a real measurement, dragging every average and
    // p95 stage duration toward zero.
    const { 'start-time': _dropped, ...detailWithoutStart } = MOCK_CODEPIPELINE_EVENT.detail as Record<string, unknown>;
    await handler(createSQSEvent([{ ...MOCK_CODEPIPELINE_EVENT, detail: { ...detailWithoutStart, state: 'SUCCEEDED' } }]));
    const body = lastEventsBody();
    expect(body.events[0].durationMs).toBeUndefined();
    // The window field is still populated — unknown duration, known bucket.
    expect(body.events[0].startedAt).toBeDefined();
    expect(body.events[0].completedAt).toBeDefined();
  });

  it('does NOT emit the removed idempotencyKey field (dedupe is the ingest DB partial-unique index)', async () => {
    await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
    const body = lastEventsBody();
    expect(body.events[0]).not.toHaveProperty('idempotencyKey');
    // The internal orgId keying field is stripped before the wire, too.
    expect(body.events[0]).not.toHaveProperty('orgId');
  });

  describe('per-org GitHub token (packages#5)', () => {
    beforeEach(() => { process.env.DORA_ENABLED = 'true'; });

    it('selects the github-token secret for the RESOLVED org, not the container org', async () => {
      mockTagsSend.mockImplementation((cmd: { resourceArn: string }) => {
        if (cmd.resourceArn.includes('org-pipeline')) {
          return Promise.resolve({
            tags: [
              { key: 'pb.pipeline-id', value: 'pipeline-uuid-9' },
              { key: 'OrgId', value: 'org-xyz' },
            ],
          });
        }
        return tagResolver(cmd);
      });
      mockFetch.mockImplementation((url: string) => {
      // The exchange must keep resolving: the handler trades the stored key for
      // a token before every batch.
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('api.github.com')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ commit: { committer: { date: '2026-03-14T09:00:00Z' } } }) });
        if (url.includes('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });

      await handler(createSQSEvent([{
        ...MOCK_CODEPIPELINE_EVENT,
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'pipeline': 'org-pipeline',
          'source-revisions': [{ revisionId: 'abc123', revisionUrl: 'https://github.com/acme/webapp/commit/abc123' }],
        },
      }]));

      // The resolved org's secrets, the repository owner's first, then the org default.
      const ghSecretIds = mockSend.mock.calls
        .map((c: any[]) => String(c[0]?.SecretId ?? ''))
        .filter((id) => id.includes('github-token'));
      expect(ghSecretIds[0]).toBe('pipeline-builder/org-xyz/github-token/acme');
      expect(ghSecretIds.every((id) => id.startsWith('pipeline-builder/org-xyz/'))).toBe(true);
    });
  });

  describe('ingest-health per resolved org (packages#6)', () => {
    it('posts a separate ingest-health signal per org with its own forwarded count', async () => {
      mockTagsSend.mockImplementation((cmd: { resourceArn: string }) => {
        if (cmd.resourceArn.includes('org-a-pipeline')) return Promise.resolve({ tags: [{ key: 'pb.pipeline-id', value: 'p-a' }, { key: 'OrgId', value: 'org-a' }] });
        if (cmd.resourceArn.includes('org-b-pipeline')) return Promise.resolve({ tags: [{ key: 'pb.pipeline-id', value: 'p-b' }, { key: 'OrgId', value: 'org-b' }] });
        return tagResolver(cmd);
      });

      await handler(createSQSEvent([
        { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'org-a-pipeline' } },
        { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'org-b-pipeline' } },
        { ...MOCK_CODEPIPELINE_EVENT, detail: { ...MOCK_CODEPIPELINE_EVENT.detail, pipeline: 'org-b-pipeline', state: 'FAILED' } },
      ]));

      const healthCalls = mockFetch.mock.calls
        .filter((c: any[]) => c[0].includes('/reports/ingest-health'))
        .map((c: any[]) => JSON.parse(c[1].body));
      const a = healthCalls.find((h: any) => h.orgId === 'org-a');
      const b = healthCalls.find((h: any) => h.orgId === 'org-b');
      expect(a).toMatchObject({ orgId: 'org-a', forwarded: 1 });
      expect(b).toMatchObject({ orgId: 'org-b', forwarded: 2 });
    });

    it('resets an org forwarded counter ONLY after a confirmed 2xx health POST (packages#8)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-03-15T12:00:00Z'));
      // ingest-health fails the first time → forwarded MUST NOT be zeroed.
      mockFetch.mockImplementation((url: string) => {
      // The exchange must keep resolving: the handler trades the stored key for
      // a token before every batch.
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve('down') });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      const firstHealth = ingestHealthBody();
      expect(firstHealth.forwarded).toBe(1);

      // Advance past the health throttle; this time ingest-health succeeds. The
      // un-acked event from the first batch is still counted → forwarded === 2.
      jest.setSystemTime(new Date('2026-03-15T12:02:00Z'));
      mockFetch.mockImplementation((url: string) => {
      // The exchange must keep resolving: the handler trades the stored key for
      // a token before every batch.
        if (url.includes('/auth/token/exchange')) return exchangeResponse();
        if (url.includes('/api/reports/events')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        if (url.includes('/api/reports/ingest-health')) return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('nf') });
      });
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

      const healthBodies = mockFetch.mock.calls
        .filter((c: any[]) => c[0].includes('/reports/ingest-health'))
        .map((c: any[]) => JSON.parse(c[1].body));
      expect(healthBodies[healthBodies.length - 1].forwarded).toBe(2);
      jest.useRealTimers();
    });
  });

  describe('DLQ poison-message ceiling (packages#B)', () => {
    it('does NOT redrive when the oldest DLQ message exceeds the poison-age ceiling', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '5' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });
      mockCwSend.mockImplementation(() => Promise.resolve(ageDatapoints(7 * 60 * 60)));

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeUndefined();
      // Depth is still reported so the UI can show the stuck DLQ.
      expect(ingestHealthBody().dropped).toBe(5);
    });

    it('DOES redrive when the oldest DLQ message is within the ceiling', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '3' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });
      mockCwSend.mockImplementation(() => Promise.resolve(ageDatapoints(60)));

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeDefined();
    });

    it('asks SQS ONLY for ApproximateNumberOfMessages (the age is not a queue attribute)', async () => {
      // Real SQS rejects the whole call with InvalidAttributeName when asked for
      // ApproximateAgeOfOldestMessage, which pinned depth at 0 and disabled the redrive.
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') {
          const names = (cmd as any).AttributeNames as string[];
          if (names.some(n => n !== 'ApproximateNumberOfMessages')) {
            return Promise.reject(Object.assign(new Error('Unknown Attribute'), { name: 'InvalidAttributeName' }));
          }
          return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '4' } });
        }
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

      expect(ingestHealthBody().dropped).toBe(4);
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeDefined();
    });

    it('reads the age from the AWS/SQS CloudWatch metric for the DLQ', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '2' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

      const call = mockCwSend.mock.calls.find((c: any[]) => c[0].__type === 'GetMetricStatistics');
      expect(call![0]).toMatchObject({
        Namespace: 'AWS/SQS',
        MetricName: 'ApproximateAgeOfOldestMessage',
        Dimensions: [{ Name: 'QueueName', Value: 'pipeline-builder-events-dlq' }],
        Statistics: ['Maximum'],
      });
    });

    it('uses the LATEST datapoint, not the largest', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '2' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });
      // Older datapoint was over the ceiling; the latest (after a purge) is fresh.
      mockCwSend.mockImplementation(() => Promise.resolve({
        Datapoints: [
          { Timestamp: new Date(Date.now() - 60 * 1000), Maximum: 30 },
          { Timestamp: new Date(Date.now() - 10 * 60 * 1000), Maximum: 7 * 60 * 60 },
        ],
      }));

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeDefined();
    });

    it('defers the redrive when no age datapoint exists yet (fail safe), still reporting depth', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '3' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });
      mockCwSend.mockImplementation(() => Promise.resolve({ Datapoints: [] }));

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeUndefined();
      expect(ingestHealthBody().dropped).toBe(3);
    });

    it('skips the redrive when the CloudWatch read is denied, without failing the batch', async () => {
      mockSqsSend.mockImplementation((cmd) => {
        if (cmd.__type === 'GetQueueAttributes') return Promise.resolve({ Attributes: { ApproximateNumberOfMessages: '3' } });
        if (cmd.__type === 'ListMessageMoveTasks') return Promise.resolve({ Results: [] });
        return Promise.resolve({ TaskHandle: 'task-1' });
      });
      mockCwSend.mockImplementation(() => Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDenied' })));

      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).resolves.toEqual({ batchItemFailures: [] });
      expect(mockSqsSend.mock.calls.find((c: any[]) => c[0].__type === 'StartMessageMoveTask')).toBeUndefined();
      expect(ingestHealthBody().dropped).toBe(3);
    });

    it('does not read the age when the DLQ is empty', async () => {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(mockCwSend).not.toHaveBeenCalled();
    });
  });

  describe('CodeCommit walk-cap omission (packages#7)', () => {
    beforeEach(() => { process.env.DORA_ENABLED = 'true'; });

    it('omits commitTimestamp/commitCount when the range walk hits MAX_COMMIT_WALK (no understated lead time)', async () => {
      let n = 0;
      // Every commit resolves to a date + an ever-fresh parent, so the second
      // event's range walk NEVER reaches the boundary → it truncates at the cap.
      mockCcSend.mockImplementation((cmd: any) => Promise.resolve({
        commit: { committer: { date: '1710000000 +0000' }, parents: [`p-${cmd.commitId}-${++n}`] },
      }));

      const ccEvent = (sha: string, deploy = false) => ({
        ...MOCK_CODEPIPELINE_EVENT,
        ...(deploy && { 'detail-type': 'CodePipeline Stage Execution State Change' }),
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          ...(deploy && { pipeline: 'prod-pipeline', stage: 'Deploy' }),
          'execution-id': `exec-${sha}`,
          'source-revisions': [{ revisionId: sha, revisionUrl: `https://console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/${sha}` }],
        },
      });

      // First event: a SUCCESSFUL DEPLOY of head1 (cold start, single commit) →
      // establishes the range lower bound. Only a successful deploy may set it.
      await handler(createSQSEvent([ccEvent('head1', true)]));
      // Second event: range walk head2 → … never hits head1 within MAX_COMMIT_WALK.
      await handler(createSQSEvent([ccEvent('head2')]));

      const eventsCalls = mockFetch.mock.calls.filter(isIngestCall);
      const body = JSON.parse(eventsCalls[eventsCalls.length - 1][1].body);
      expect(body.events[0].commitSha).toBe('head2');
      expect(body.events[0].commitTimestamp).toBeUndefined();
      expect(body.events[0].commitCount).toBeUndefined();
    });
    /**
     * The range bound is "the last sha a deploy SHIPPED". A pipeline-level event,
     * a non-deploy stage and a FAILED deploy did not ship theirs, so none of them
     * may move it — if they did, the next range would start from a commit that
     * never reached an environment (here: the walk would be truncated → omitted).
     */
    it.each([
      ['a pipeline-level event', { }],
      ['a non-deploy stage', { 'detail-type': 'CodePipeline Stage Execution State Change', 'stage': 'Build' }],
      ['a FAILED deploy', { 'detail-type': 'CodePipeline Stage Execution State Change', 'stage': 'Deploy', 'state': 'FAILED' }],
    ])('%s does not advance the range bound', async (_label, over: Record<string, string>) => {
      let n = 0;
      mockCcSend.mockImplementation((cmd: any) => Promise.resolve({
        commit: { committer: { date: '1710000000 +0000' }, parents: [`p-${cmd.commitId}-${++n}`] },
      }));
      const { 'detail-type': detailType, ...detailOver } = over;
      const ev = (sha: string, withOver: boolean) => ({
        ...MOCK_CODEPIPELINE_EVENT,
        ...(withOver && detailType && { 'detail-type': detailType }),
        detail: {
          ...MOCK_CODEPIPELINE_EVENT.detail,
          'pipeline': 'prod-pipeline',
          ...(withOver && detailOver),
          'execution-id': `exec-${sha}`,
          'source-revisions': [{ revisionId: sha, revisionUrl: `https://console.aws.amazon.com/codesuite/codecommit/repositories/my-repo/commits/${sha}` }],
        },
      });
      await handler(createSQSEvent([ev('head1', true)]));
      await handler(createSQSEvent([ev('head2', false)]));
      const eventsCalls = mockFetch.mock.calls.filter(isIngestCall);
      const body = JSON.parse(eventsCalls[eventsCalls.length - 1][1].body);
      // No bound → resolved as the single newest commit, not a truncated range.
      expect(body.events[0]).toMatchObject({ commitSha: 'head2', commitCount: 1 });
    });
  });
  /**
   * The Lambda is a KEY HOLDER, not a verifier. It stores an opaque
   * `pb_sa_…` key, trades it for a short-lived token per batch, and checks
   * NOTHING locally — an opaque key has no claims to check, and the exchange
   * already re-reads the account, its org and the key's own state. What matters
   * here is that it caches the token, re-reads the SECRET after a 401 (the
   * rotator replaces the key underneath a warm container), and refuses a
   * pre-cutover JWT loudly instead of failing as an opaque 401 from reporting.
   */
  describe('stored service-account key (exchange)', () => {
    /** Did the batch reach the reporting API? */
    const posted = () => mockFetch.mock.calls.some(isIngestCall);
    const exchanges = () => mockFetch.mock.calls.filter((c: any[]) => c[0].includes('/auth/token/exchange'));

    it('exchanges the stored key and presents the token it got back', async () => {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      const call = exchanges()[0];
      expect(call[0]).toBe('https://api.example.com/api/auth/token/exchange');
      expect(JSON.parse((call[1] as { body: string }).body)).toEqual({ key: STORED_KEY });
      expect(posted()).toBe(true);
    });

    it('caches the exchanged token — a second batch does not exchange again', async () => {
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(exchanges()).toHaveLength(1);
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(exchanges()).toHaveLength(1);
    });

    it('re-reads the SECRET (not just the token) after a 401, picking up a rotated key', async () => {
      // The rotator replaced the key while this container stayed warm: the first
      // POST 401s on the retired credential, and the retry must come from a fresh
      // READ of the secret, not from re-exchanging the key already in memory.
      const ROTATED_KEY = 'pb_sa_ffffffffffffffffffffffffffffffff';
      let posts = 0;
      mockSend
        .mockResolvedValueOnce({ SecretString: JSON.stringify({ password: STORED_KEY }) })
        .mockResolvedValue({ SecretString: JSON.stringify({ password: ROTATED_KEY }) });
      mockFetch.mockImplementation((url: string, opts?: any) => {
        if (url.includes('/auth/token/exchange')) {
          const { key } = JSON.parse(opts.body);
          return exchangeResponse(key === ROTATED_KEY ? 'rotated.token' : EXCHANGED_TOKEN);
        }
        if (url.includes('/api/reports/events')) {
          posts += 1;
          if (posts === 1) return Promise.resolve({ ok: false, status: 401, text: () => Promise.resolve('unauthorized') });
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: {} }) });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      });

      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));

      // Two secret reads: the initial one, then the re-read after the 401.
      expect(mockSend.mock.calls.length).toBeGreaterThanOrEqual(2);
      const retry = mockFetch.mock.calls.filter(isIngestCall)[1];
      expect((retry[1] as any).headers.Authorization).toBe('Bearer rotated.token');
    });

    it('FAILS CLOSED (retryable) when the exchange refuses the key, naming what to check', async () => {
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/auth/token/exchange')) {
          return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      });
      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).rejects.toThrow(/exchange refused \(401\)/);
      expect(posted()).toBe(false);
    });

    it('REGRESSION: re-reads the SECRET after the EXCHANGE refuses the key, so a rotation does not wedge a warm container', async () => {
      const ROTATED_KEY = 'pb_sa_ffffffffffffffffffffffffffffffff';
      mockSend
        .mockResolvedValueOnce({ SecretString: JSON.stringify({ password: STORED_KEY }) })
        .mockResolvedValue({ SecretString: JSON.stringify({ password: ROTATED_KEY }) });
      mockFetch.mockImplementation((url: string, opts?: any) => {
        if (url.includes('/auth/token/exchange')) {
          const { key } = JSON.parse(opts.body);
          return key === ROTATED_KEY
            ? exchangeResponse('rotated.token')
            : Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      });
      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).rejects.toThrow(/exchange refused \(401\)/);
      await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
      expect(JSON.parse((exchanges().at(-1)![1] as { body: string }).body)).toEqual({ key: ROTATED_KEY });
      expect(posted()).toBe(true);
    });

    it('FAILS CLOSED when the exchange is unreachable', async () => {
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/auth/token/exchange')) return Promise.reject(new Error('platform unreachable'));
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      });
      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).rejects.toThrow(/unreachable/);
      expect(posted()).toBe(false);
    });

    it('REFUSES a pre-cutover JWT in the secret, naming the fix', async () => {
      mockSend.mockResolvedValue({ SecretString: JSON.stringify({ password: 'header.payload.signature' }) });
      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT])))
        .rejects.toThrow(/holds a JWT, not a service-account key/);
      expect(posted()).toBe(false);
    });

    it('REFUSES a secret with no credential at all, naming the fix', async () => {
      mockSend.mockResolvedValue({ SecretString: JSON.stringify({ username: 'acme' }) });
      await expect(handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]))).rejects.toThrow(/store-token/);
      expect(posted()).toBe(false);
    });

    it('prefers PLATFORM_ACCESS_KEY over Secrets Manager, and never re-reads it on a 401', async () => {
      process.env.PLATFORM_ACCESS_KEY = 'pb_sa_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      try {
        await handler(createSQSEvent([MOCK_CODEPIPELINE_EVENT]));
        expect(mockSend).not.toHaveBeenCalled();
        expect(JSON.parse((exchanges()[0][1] as { body: string }).body).key).toBe(process.env.PLATFORM_ACCESS_KEY);
      } finally {
        delete process.env.PLATFORM_ACCESS_KEY;
      }
    });
  });
});
