// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import {
  EXPECTED_OUTCOMES,
  parseRunnerCapabilities,
  RUN_REQUEST_ACTIONS,
  RUNNER_ACTIONS,
  RUNNER_ERRORS,
  runnerSupportsAction,
  SOURCE_ACTION_CAPABILITY,
  SOURCE_CHECK_REFUSALS,
  SOURCE_OPTIONS_UNAVAILABLE_REASONS,
  SOURCES_CAPABILITY,
} from '../src/types/pipeline-runners.js';
import { MAX_SOURCE_CONNECTIONS, parseRunnerSourcesReply } from '../src/types/pipeline-source.js';

const ACCOUNT = '123456789012';
const conn = (id: string, over: Record<string, unknown> = {}) => ({
  arn: `arn:aws:codeconnections:eu-west-2:${ACCOUNT}:connection/${id}`,
  name: `conn-${id}`,
  providerType: 'GitHub',
  status: 'AVAILABLE',
  ...over,
});

describe('the source actions', () => {
  it('are signed actions with their own outcomes, never recorded as run requests', () => {
    expect(RUNNER_ACTIONS).toEqual(expect.arrayContaining(['list_sources', 'check_source']));
    expect(RUN_REQUEST_ACTIONS).not.toContain('list_sources');
    expect(RUN_REQUEST_ACTIONS).not.toContain('check_source');
    expect(EXPECTED_OUTCOMES.list_sources).toEqual(['sources']);
    expect(EXPECTED_OUTCOMES.check_source).toEqual(['source_ok']);
  });

  it('are gated by sources:1, independent of deploy:1', () => {
    expect(SOURCES_CAPABILITY).toBe('sources:1');
    expect(SOURCE_ACTION_CAPABILITY).toEqual({ list_sources: 'sources:1', check_source: 'sources:1' });
    expect(runnerSupportsAction([], 'list_sources')).toBe(false);
    expect(runnerSupportsAction(['deploy:1'], 'check_source')).toBe(false);
    expect(runnerSupportsAction(['sources:1'], 'list_sources')).toBe(true);
    expect(runnerSupportsAction(['sources:1'], 'deploy')).toBe(false);
    expect(runnerSupportsAction([], 'ping')).toBe(true);
    expect(parseRunnerCapabilities(['sources:1', 'bogus', 'deploy:1', 'sources:1'])).toEqual(['deploy:1', 'sources:1']);
  });

  it('refuse with runner codes the platform treats as final', () => {
    for (const code of SOURCE_CHECK_REFUSALS) {
      expect(RUNNER_ERRORS[code]).toEqual(expect.objectContaining({ category: 'runner', retryable: false }));
    }
    expect(SOURCE_CHECK_REFUSALS).toEqual([
      'SOURCE_REGION_NOT_ALLOWED', 'SOURCE_CONNECTION_NOT_FOUND', 'SOURCE_CONNECTION_NOT_AVAILABLE',
      'SOURCE_CONNECTION_WRONG_ACCOUNT', 'SOURCE_CONNECTION_WRONG_REGION', 'SOURCE_CONNECTION_WRONG_PROVIDER', 'GITHUB_TOKEN_MISSING',
    ]);
    expect(SOURCE_OPTIONS_UNAVAILABLE_REASONS).toEqual(['no_runner', 'runner_choice_required', 'runner_update_required', 'runner_unreachable', 'team_deploys_not_shared', 'rate_limited']);
  });
});

describe('parseRunnerSourcesReply', () => {
  const reply = (over: Record<string, unknown> = {}) => ({
    accountId: ACCOUNT,
    region: 'eu-west-2',
    connections: [conn('a'), conn('b', { providerType: 'GitHubEnterpriseServer', status: 'PENDING', hostEndpoint: 'https://ghe.example.com' })],
    githubToken: { secretName: 'pipeline-builder/org-1/github-token/acme', scope: 'owner', lastChangedDate: '2026-10-01T00:00:00.000Z' },
    truncated: false,
    ...over,
  });

  it('keeps a well-formed reply', () => {
    expect(parseRunnerSourcesReply(reply())).toEqual({
      accountId: ACCOUNT,
      region: 'eu-west-2',
      connections: [
        conn('a'),
        conn('b', { providerType: 'GitHubEnterpriseServer', status: 'PENDING', hostEndpoint: 'https://ghe.example.com' }),
      ],
      githubToken: { secretName: 'pipeline-builder/org-1/github-token/acme', scope: 'owner', lastChangedDate: '2026-10-01T00:00:00.000Z' },
      truncated: false,
    });
  });

  it('drops connections that are malformed or not in the reply\'s own account and region', () => {
    const parsed = parseRunnerSourcesReply(reply({
      connections: [
        conn('ok'),
        conn('bad-arn', { arn: 'arn:aws:s3:::nope' }),
        conn('other-account', { arn: 'arn:aws:codeconnections:eu-west-2:999999999999:connection/x' }),
        conn('other-region', { arn: `arn:aws:codeconnections:us-east-1:${ACCOUNT}:connection/y` }),
        conn('provider', { providerType: 'AzureDevOps' }),
        conn('status', { status: 'DELETING' }),
        conn('no-name', { name: '' }),
        conn('long-name', { name: 'x'.repeat(201) }),
        conn('host', { hostEndpoint: 'not a url' }),
        'not an object',
      ],
    }));
    expect(parsed?.connections.map((c) => c.name)).toEqual(['conn-ok']);
  });

  it('caps the list and says so', () => {
    const many = Array.from({ length: MAX_SOURCE_CONNECTIONS + 5 }, (_, i) => conn(`c${i}`));
    const parsed = parseRunnerSourcesReply(reply({ connections: many }));
    expect(parsed?.connections).toHaveLength(MAX_SOURCE_CONNECTIONS);
    expect(parsed?.truncated).toBe(true);
  });

  it('keeps no token for a malformed one, and refuses a reply without its account, region or list', () => {
    expect(parseRunnerSourcesReply(reply({ githubToken: { secretName: 'other/thing', scope: 'owner', lastChangedDate: null } }))?.githubToken).toBeNull();
    expect(parseRunnerSourcesReply(reply({ githubToken: { secretName: 'pipeline-builder/o/github-token', scope: 'team', lastChangedDate: null } }))?.githubToken).toBeNull();
    expect(parseRunnerSourcesReply(reply({ githubToken: { secretName: 'pipeline-builder/o/github-token', scope: 'org', lastChangedDate: 'yesterday' } }))?.githubToken)
      .toEqual({ secretName: 'pipeline-builder/o/github-token', scope: 'org', lastChangedDate: null });
    expect(parseRunnerSourcesReply(reply({ accountId: '12' }))).toBeNull();
    expect(parseRunnerSourcesReply(reply({ region: 'mars' }))).toBeNull();
    expect(parseRunnerSourcesReply(reply({ connections: 'x' }))).toBeNull();
    expect(parseRunnerSourcesReply(null)).toBeNull();
  });
});
