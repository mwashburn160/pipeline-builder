// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connector identity: every verified reply echoes the connector id,
 * the request id, the AWS account and home region; the platform refuses a reply from the
 * wrong connector, pins the connector to its first AWS account and stops
 * delivering when a later reply comes from another one.
 */

import { describe, expect, it } from '@jest/globals';
import { deliverPush, interpretReply } from '../../src/runners/delivery.js';
import { claimsOf, reply, runnerRow, testDeps } from '../helpers/runner-fakes.js';

const RID = '11111111-2222-4333-8444-555555555555';
const JTI = '99999999-2222-4333-8444-555555555555';
const ACCT = '111111111111';
const claims = { runnerId: RID, requestId: JTI, action: 'start' as const, pipelineId: 'p', requestedBy: 'u' };
const identity = (over: Record<string, unknown> = {}) => ({ runnerId: RID, requestId: JTI, accountId: ACCT, homeRegion: 'us-east-1', name: 'Prod', ...over });

describe('interpretReply carries the echoed identity', () => {
  it('on a success and on a refusal', () => {
    expect(interpretReply(200, { outcome: 'started', executionId: 'e', identity: identity() })).toMatchObject({ kind: 'success', identity: { runnerId: RID, requestId: JTI, accountId: ACCT, name: 'Prod' } });
    expect(interpretReply(403, { errorCode: 'RUNNER_REFUSED', identity: identity() })).toMatchObject({ kind: 'fail', code: 'RUNNER_REFUSED', identity: { runnerId: RID } });
  });

  it('a malformed identity makes the reply unusable', () => {
    expect(interpretReply(200, { outcome: 'started', identity: { runnerId: 'x' } })).toEqual({ kind: 'fail', code: 'RUNNER_IDENTITY_MISMATCH' });
  });
});

describe('deliverPush checks the identity and pins the AWS account', () => {
  it('signs the connector name as an informational claim', async () => {
    const deps = testDeps();
    const runner = runnerRow({ id: RID, label: 'Prod — US East' });
    deps.store.runners.set(RID, runner);
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: identity() }));
    await deliverPush(deps, runner, claims);
    expect(claimsOf(String(deps.fetchMock.mock.calls[0]![1].body))).toMatchObject({ aud: RID, name: 'Prod — US East' });
  });

  it('refuses a reply echoing another connector id or another request id', async () => {
    for (const bad of [identity({ runnerId: '22222222-2222-4333-8444-555555555555' }), identity({ requestId: '33333333-2222-4333-8444-555555555555' })]) {
      const deps = testDeps();
      const runner = runnerRow({ id: RID });
      deps.store.runners.set(RID, runner);
      deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: bad }));
      expect(await deliverPush(deps, runner, claims)).toEqual({ kind: 'fail', code: 'RUNNER_IDENTITY_MISMATCH' });
    }
  });

  it('a success without the identity echo is refused', async () => {
    const deps = testDeps();
    const runner = runnerRow({ id: RID });
    deps.store.runners.set(RID, runner);
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e' }, { noIdentity: true }));
    expect(await deliverPush(deps, runner, claims)).toEqual({ kind: 'fail', code: 'RUNNER_IDENTITY_MISMATCH' });
  });

  it('an echo without the AWS account or home region is refused', async () => {
    for (const bad of [identity({ accountId: undefined }), identity({ homeRegion: undefined })]) {
      const deps = testDeps();
      const runner = runnerRow({ id: RID });
      deps.store.runners.set(RID, runner);
      deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: bad }));
      expect(await deliverPush(deps, runner, claims)).toEqual({ kind: 'fail', code: 'RUNNER_IDENTITY_MISMATCH' });
    }
  });

  it('pins the connector to the AWS account of its first identity reply', async () => {
    const deps = testDeps();
    const runner = runnerRow({ id: RID });
    deps.store.runners.set(RID, runner);
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: identity() }));
    expect(await deliverPush(deps, runner, claims)).toMatchObject({ kind: 'success' });
    expect(deps.store.runners.get(RID)!.awsAccountId).toBe(ACCT);
  });

  it('a reply from ANOTHER account flags the connector and is refused', async () => {
    const deps = testDeps();
    const runner = runnerRow({ id: RID, awsAccountId: ACCT });
    deps.store.runners.set(RID, runner);
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: identity({ accountId: '222222222222' }) }));
    expect(await deliverPush(deps, runner, claims)).toEqual({ kind: 'fail', code: 'RUNNER_ACCOUNT_CHANGED' });
    expect(deps.store.runners.get(RID)).toMatchObject({ awsAccountId: ACCT, accountMismatchId: '222222222222', health: 'unreachable' });
  });

  it('nothing is delivered to a flagged connector until an admin confirms the new account', async () => {
    const deps = testDeps();
    const runner = runnerRow({ id: RID, awsAccountId: ACCT, accountMismatchId: '222222222222' });
    expect(await deliverPush(deps, runner, claims)).toEqual({ kind: 'fail', code: 'RUNNER_ACCOUNT_CHANGED' });
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });
});

describe('reporting health (events:1 pong)', () => {
  it('stores the failed-event count and last event time a pong reports, and clears them when reporting is off', async () => {
    const { recordRunnerSuccess } = await import('../../src/runners/lifecycle.js');
    const deps = testDeps();
    const runner = runnerRow({ id: RID });
    deps.store.runners.set(RID, runner);
    await recordRunnerSuccess(deps, runner, { capabilities: ['events:1'], reporting: { failedEvents: 4, lastEventAt: '2026-11-19T11:00:00.000Z' } });
    expect(deps.store.runners.get(RID)).toMatchObject({ reportingFailedEvents: 4, reportingLastEventAt: new Date('2026-11-19T11:00:00.000Z') });
    await recordRunnerSuccess(deps, deps.store.runners.get(RID)!, { capabilities: [] });
    expect(deps.store.runners.get(RID)).toMatchObject({ reportingFailedEvents: null, reportingLastEventAt: null });
  });

  it('the sweep publishes the failed events waiting across active connectors (no per-connector label)', async () => {
    const { runSweep, REPORTING_FAILED_GAUGE } = await import('../../src/runners/lifecycle.js');
    const deps = testDeps();
    deps.store.runners.set(RID, runnerRow({ id: RID }));
    deps.store.runners.set('22222222-2222-4333-8444-555555555555', runnerRow({ id: '22222222-2222-4333-8444-555555555555' }));
    // Each connector's health ping answers with 3 failed events waiting.
    deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'pong', capabilities: ['events:1'], reporting: { failedEvents: 3, lastEventAt: null } }));
    await runSweep(deps);
    expect(REPORTING_FAILED_GAUGE).toBe('pipeline_runner_reporting_failed_events');
    expect(deps.gauges).toContainEqual([REPORTING_FAILED_GAUGE, 6]);
  });

  describe('home region and request region', () => {
    it('pins the home region together with the account; a reply from another home region is refused and flagged', async () => {
      const deps = testDeps();
      const runner = runnerRow({ id: RID });
      deps.store.runners.set(RID, runner);
      deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: identity({ homeRegion: 'us-east-1' }) }));
      await deliverPush(deps, runner, claims);
      expect(deps.store.runners.get(RID)).toMatchObject({ awsAccountId: ACCT, awsHomeRegion: 'us-east-1' });
      deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'started', executionId: 'e', identity: identity({ homeRegion: 'eu-west-1' }) }));
      expect(await deliverPush(deps, deps.store.runners.get(RID)!, claims)).toEqual({ kind: 'fail', code: 'RUNNER_ACCOUNT_CHANGED' });
      expect(deps.store.runners.get(RID)).toMatchObject({ accountMismatchId: ACCT, homeRegionMismatch: 'eu-west-1', health: 'unreachable' });
    });

    it('refuses a reply that acted in another region than the request named', async () => {
      const deps = testDeps();
      const runner = runnerRow({ id: RID });
      deps.store.runners.set(RID, runner);
      const listing = {
        runnerId: RID,
        requestId: JTI,
        action: 'list_sources' as const,
        requestedBy: 'u',
        sources: { orgId: 'o', region: 'eu-west-2', repository: { host: 'github.com', owner: 'acme' } },
      };
      deps.fetchMock.mockResolvedValue(reply(200, { outcome: 'sources', accountId: ACCT, region: 'eu-west-2', connections: [], githubToken: null, truncated: false, identity: identity({ region: 'us-east-1' }) }));
      expect(await deliverPush(deps, runner, listing as any)).toEqual({ kind: 'fail', code: 'RUNNER_IDENTITY_MISMATCH' });
    });

    it('a reply to a request that named a region must echo it (an omitted region is not a match)', async () => {
      const deps = testDeps();
      const runner = runnerRow({ id: RID });
      deps.store.runners.set(RID, runner);
      const listing = {
        runnerId: RID,
        requestId: JTI,
        action: 'list_sources' as const,
        requestedBy: 'u',
        sources: { orgId: 'o', region: 'eu-west-2', repository: { host: 'github.com', owner: 'acme' } },
      };
      const body = { outcome: 'sources', accountId: ACCT, region: 'eu-west-2', connections: [], githubToken: null, truncated: false };
      deps.fetchMock.mockResolvedValue(reply(200, { ...body, identity: identity() }));
      expect(await deliverPush(deps, runner, listing as any)).toEqual({ kind: 'fail', code: 'RUNNER_IDENTITY_MISMATCH' });
      // The same reply WITH the region echoed is accepted.
      deps.fetchMock.mockResolvedValue(reply(200, { ...body, identity: identity({ region: 'eu-west-2' }) }));
      expect(await deliverPush(deps, runner, listing as any)).toMatchObject({ kind: 'success', outcome: 'sources' });
    });
  });
});
