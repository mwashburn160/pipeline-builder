// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import {
  EVENTS_CAPABILITY,
  IDENTITY_CAPABILITY,
  parseRunnerCapabilities,
  parseRunnerReplyIdentity,
  parseRunnerReporting,
  claimRegion,
  RUNNER_ERRORS,
} from '../src/types/pipeline-runners.js';

const ID = '11111111-2222-4333-8444-555555555555';
const JTI = '99999999-2222-4333-8444-555555555555';

describe('account connector identity in replies', () => {
  it('knows the identity:1 and events:1 capabilities', () => {
    expect(IDENTITY_CAPABILITY).toBe('identity:1');
    expect(EVENTS_CAPABILITY).toBe('events:1');
    expect(parseRunnerCapabilities(['identity:1', 'events:1', 'bogus'])).toEqual(['identity:1', 'events:1']);
  });

  it('parses the echoed connector id, request id, AWS account id and (informational) name', () => {
    expect(parseRunnerReplyIdentity({ runnerId: ID, requestId: JTI, accountId: '111111111111', name: 'Prod\n East' }))
      .toEqual({ runnerId: ID, requestId: JTI, accountId: '111111111111', name: 'Prod East' });
    expect(parseRunnerReplyIdentity({ runnerId: ID, requestId: JTI })).toEqual({ runnerId: ID, requestId: JTI });
  });

  it('is undefined when the reply carries no identity, null when it carries a malformed one', () => {
    expect(parseRunnerReplyIdentity(undefined)).toBeUndefined();
    for (const bad of [
      'x', [], { requestId: JTI }, { runnerId: ID }, { runnerId: 'not-a-uuid', requestId: JTI },
      { runnerId: ID, requestId: JTI, accountId: '12345' }, { runnerId: ID, requestId: JTI, accountId: 111111111111 },
    ]) expect(parseRunnerReplyIdentity(bad)).toBeNull();
  });

  it('a name that is not a string is dropped, never a reason to refuse', () => {
    expect(parseRunnerReplyIdentity({ runnerId: ID, requestId: JTI, name: 7 })).toEqual({ runnerId: ID, requestId: JTI });
  });

  it('parses the reporting health a pong carries (failed events in the dead-letter queue, last event time)', () => {
    expect(parseRunnerReporting({ failedEvents: 3, lastEventAt: '2026-12-01T10:00:00.000Z' }))
      .toEqual({ failedEvents: 3, lastEventAt: '2026-12-01T10:00:00.000Z' });
    expect(parseRunnerReporting({ failedEvents: 0, lastEventAt: null })).toEqual({ failedEvents: 0, lastEventAt: null });
    for (const bad of [undefined, 'x', { failedEvents: -1, lastEventAt: null }, { failedEvents: 1.5, lastEventAt: null },
      { failedEvents: 1, lastEventAt: 'yesterday' }, { lastEventAt: null }]) expect(parseRunnerReporting(bad)).toBeUndefined();
  });

  it('has codes for a reply from the wrong connector and for a connector whose AWS account changed', () => {
    expect(RUNNER_ERRORS.RUNNER_IDENTITY_MISMATCH).toEqual({ httpStatus: null, retryable: false, category: 'recorded' });
    expect(RUNNER_ERRORS.RUNNER_ACCOUNT_CHANGED).toEqual({ httpStatus: 409, retryable: false, category: 'platform' });
  });

  it('carries the connector\'s home region and the region an action acted in', () => {
    expect(parseRunnerReplyIdentity({ runnerId: ID, requestId: JTI, accountId: '111111111111', homeRegion: 'us-east-1', region: 'eu-west-2' }))
      .toEqual({ runnerId: ID, requestId: JTI, accountId: '111111111111', homeRegion: 'us-east-1', region: 'eu-west-2' });
    expect(parseRunnerReplyIdentity({ runnerId: ID, requestId: JTI, homeRegion: 'nowhere' })).toBeNull();
    expect(parseRunnerReplyIdentity({ runnerId: ID, requestId: JTI, region: 7 })).toBeNull();
  });

  it('claimRegion: the region a signed request names (sources, inspect, connection inspect, deploy), else none', () => {
    expect(claimRegion({ sources: { region: 'eu-west-2' } })).toBe('eu-west-2');
    expect(claimRegion({ inspect: { region: 'us-east-2' } })).toBe('us-east-2');
    expect(claimRegion({ inspectConnection: { region: 'us-west-2' } })).toBe('us-west-2');
    expect(claimRegion({ deploy: { region: 'ap-south-1' } })).toBe('ap-south-1');
    expect(claimRegion({})).toBeUndefined();
  });
});
