// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The account connector's stack beyond the runner: EventBridge reporting
 * filtered to the allowlisted prefixes, the regional forwarder, key renewal,
 * the permissions boundary on every role, the stack policy and the parameters.
 */

import { describe, it, expect } from '@jest/globals';

const {
  accountStackParameters, accountStackPolicy, buildAccountTemplate, restrictStackPolicy, buildForwarderTemplate, connectorNameSuffix,
  forwarderStackName, reportingEventPattern, CODEPIPELINE_EVENT_DETAIL_TYPES,
} = await import('../src/utils/account-template.js');

type Json = any;
const DETAIL_TYPES = [
  'CodePipeline Pipeline Execution State Change', 'CodePipeline Stage Execution State Change', 'CodePipeline Action Execution State Change',
];
const RID = '11111111-2222-4333-8444-555555555555';

describe('reporting: the EventBridge rule', () => {
  it('matches only the allowlisted pipeline-name prefixes', () => {
    expect([...CODEPIPELINE_EVENT_DETAIL_TYPES]).toEqual(DETAIL_TYPES);
    expect(reportingEventPattern(['acme-', 'ops-'])).toEqual({
      'source': ['aws.codepipeline'], 'detail-type': DETAIL_TYPES, 'detail': { pipeline: [{ prefix: 'acme-' }, { prefix: 'ops-' }] },
    });
    expect(reportingEventPattern(['*'])).toEqual({ 'source': ['aws.codepipeline'], 'detail-type': DETAIL_TYPES });
    const tpl: Json = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] });
    expect(tpl.Resources.EventRule.Properties.EventPattern).toEqual(reportingEventPattern(['acme-']));
  });

  it('feeds an encrypted queue (and dead-letter queue) only the rule may send to, over TLS', () => {
    const r: Json = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] }).Resources;
    expect(r.EventQueue.Properties.SqsManagedSseEnabled).toBe(true);
    expect(r.EventDeadLetterQueue.Properties.SqsManagedSseEnabled).toBe(true);
    const [allow, tls] = r.EventQueuePolicy.Properties.PolicyDocument.Statement;
    expect(allow.Condition).toEqual({ ArnEquals: { 'aws:SourceArn': { 'Fn::GetAtt': ['EventRule', 'Arn'] } } });
    expect(tls).toMatchObject({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
  });

  it('the events Lambda: capped concurrency, partial batch failures, the last-event parameter, its org\'s secrets only', () => {
    const r: Json = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] }).Resources;
    expect(r.EventsFunction.Properties.ReservedConcurrentExecutions).toBe(5);
    expect(r.EventSourceMapping.Properties.FunctionResponseTypes).toEqual(['ReportBatchItemFailures']);
    expect(r.EventsFunction.Properties.Environment.Variables.LAST_EVENT_PARAMETER).toEqual({ Ref: 'LastEventParameter' });
    const secretGrant = r.EventsRole.Properties.Policies[0].PolicyDocument.Statement.find((s: Json) => s.Action === 'secretsmanager:GetSecretValue');
    expect(JSON.stringify(secretGrant.Resource)).not.toContain('pipeline-builder/*/');
    expect(JSON.stringify(secretGrant.Resource)).toContain('pipeline-builder/${OrgId}/reporting-ingest-*');
  });
});

describe('key renewal', () => {
  it('rotates only this org\'s credential secrets, on the schedule, when any are named', () => {
    const r: Json = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] }).Resources;
    expect(r.RenewFunction.Condition).toBe('RenewOn');
    expect(r.RenewFunction.Properties.Environment.Variables.PLATFORM_SECRET_NAMES).toEqual({ Ref: 'RenewSecretNames' });
    expect(r.RenewRole.Properties.Policies[0].PolicyDocument.Statement[0].Resource).toEqual({
      'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/${OrgId}/*',
    });
  });
});

describe('the connector Lambdas run on Graviton', () => {
  it('runner, events and renewal are arm64 in the rendered template (Function URL and API Gateway entry points)', () => {
    for (const apiGateway of [false, true]) {
      const r: Json = buildAccountTemplate({ regions: ['us-east-1', 'eu-west-1'], prefixes: ['acme-'], apiGateway }).Resources;
      const fns = Object.entries(r).filter(([, v]: [string, Json]) => v.Type === 'AWS::Lambda::Function');
      expect(fns.map(([k]) => k).sort()).toEqual(['EventsFunction', 'RenewFunction', 'RunnerFunction']);
      for (const [k, v] of fns as Array<[string, Json]>) expect([k, v.Properties.Architectures]).toEqual([k, ['arm64']]);
    }
  });
});

describe('every role takes the permissions boundary', () => {
  it('in the account stack and the forwarder', () => {
    for (const tpl of [buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] }), buildForwarderTemplate(['acme-'])] as Json[]) {
      const roles = Object.entries(tpl.Resources).filter(([, v]: [string, Json]) => v.Type === 'AWS::IAM::Role');
      expect(roles.length).toBeGreaterThan(0);
      for (const [, v] of roles as Array<[string, Json]>) {
        expect(v.Properties.PermissionsBoundary).toEqual({ 'Fn::If': ['HasPermissionsBoundary', { Ref: 'PermissionsBoundaryArn' }, { Ref: 'AWS::NoValue' }] });
      }
    }
  });
});

describe('the regional forwarder', () => {
  it('forwards the same filtered events to the home default bus; its role may only put events there', () => {
    const tpl: Json = buildForwarderTemplate(['acme-']);
    expect(tpl.Resources.ForwardRule.Properties.EventPattern).toEqual(reportingEventPattern(['acme-']));
    expect(tpl.Resources.ForwardRule.Properties.Targets[0].Arn).toEqual({ 'Fn::Sub': 'arn:${AWS::Partition}:events:${HomeRegion}:${AWS::AccountId}:event-bus/default' });
    expect(tpl.Resources.ForwarderRole.Properties.Policies[0].PolicyDocument.Statement).toEqual([{
      Sid: 'PutOnHomeBus',
      Effect: 'Allow',
      Action: 'events:PutEvents',
      Resource: { 'Fn::Sub': 'arn:${AWS::Partition}:events:${HomeRegion}:${AWS::AccountId}:event-bus/default' },
    }]);
    expect(forwarderStackName(`-${RID}`)).toBe(`pipeline-builder-forwarder-${RID}`);
  });
});

describe('names', () => {
  it('a runner connector is suffixed by its id; a reporting-only one by its org', () => {
    expect(connectorNameSuffix({ runnerId: RID, orgId: 'org1' })).toBe(`-${RID}`);
    expect(connectorNameSuffix({ orgId: '0123456789abcdef01234567' })).toBe('-0123456789abcdef01234567');
  });
});

describe('the stack policy', () => {
  it('no replacing the runner endpoint, the grant key or the queues; no deleting what stays enabled', () => {
    const policy = accountStackPolicy({ runner: true, reporting: true, apiGateway: false, deploy: true });
    const deny = policy.Statement.filter((s: Json) => s.Effect === 'Deny');
    expect(deny).toContainEqual({
      Effect: 'Deny',
      Principal: '*',
      Action: 'Update:Replace',
      Resource: expect.arrayContaining([
        'LogicalResourceId/FunctionUrl', 'LogicalResourceId/DeployGrantKey', 'LogicalResourceId/EventQueue', 'LogicalResourceId/EventDeadLetterQueue',
      ]),
    });
    expect(deny.find((s: Json) => s.Action === 'Update:Delete')!.Resource).toEqual(expect.arrayContaining(['LogicalResourceId/FunctionUrl', 'LogicalResourceId/EventQueue']));
    expect(policy.Statement).toContainEqual({ Effect: 'Allow', Principal: '*', Action: 'Update:*', Resource: '*' });
    // Turning reporting off may delete its queues.
    const off = accountStackPolicy({ runner: true, reporting: false, apiGateway: true, deploy: false });
    const del = off.Statement.find((s: Json) => s.Action === 'Update:Delete')!.Resource as string[];
    expect(del).not.toContain('LogicalResourceId/EventQueue');
    expect(del).toContain('LogicalResourceId/RunnerApi');
  });
});

describe('restrictStackPolicy', () => {
  it('names only resources the stack has: a Function URL connector has no RunnerApi (CloudFormation refuses the policy otherwise)', () => {
    const policy = accountStackPolicy({ runner: true, reporting: true, apiGateway: false, deploy: true });
    const present = ['FunctionUrl', 'DeployGrantKey', 'EventQueue', 'EventDeadLetterQueue', 'RunnerFunction'];
    const narrowed = restrictStackPolicy(policy, present);
    const named = narrowed.Statement.flatMap((st) => (Array.isArray(st.Resource) ? (st.Resource as string[]) : []));
    expect(named).not.toContain('LogicalResourceId/RunnerApi');
    expect(named.every((r) => present.includes(r.replace('LogicalResourceId/', '')))).toBe(true);
    expect(narrowed.Statement.find((st) => st.Action === 'Update:Replace')!.Resource).toEqual(expect.arrayContaining([
      'LogicalResourceId/FunctionUrl', 'LogicalResourceId/DeployGrantKey', 'LogicalResourceId/EventQueue', 'LogicalResourceId/EventDeadLetterQueue',
    ]));
    expect(narrowed.Statement).toContainEqual({ Effect: 'Allow', Principal: '*', Action: 'Update:*', Resource: '*' });
  });

  it('drops a Deny left with no resources (a statement needs one) and keeps the Allow', () => {
    const policy = accountStackPolicy({ runner: true, reporting: false, apiGateway: true, deploy: false });
    const narrowed = restrictStackPolicy(policy, ['RunnerFunction']);
    expect(narrowed.Statement).toEqual([{ Effect: 'Allow', Principal: '*', Action: 'Update:*', Resource: '*' }]);
  });
});

describe('accountStackParameters', () => {
  it('passes the connector switches, the org, the secrets, the boundary — every one declared by the template', () => {
    const params = accountStackParameters({
      runnerId: RID,
      orgId: 'org1',
      platformBaseUrl: 'https://p',
      regions: ['us-east-1'],
      prefixes: ['acme-'],
      version: '1.0.0',
      runner: true,
      reporting: true,
      dora: false,
      reportingSecretName: 'pipeline-builder/org1/reporting-ingest',
      renewSecretNames: ['pipeline-builder/org1/reporting-ingest'],
      permissionsBoundaryArn: 'arn:aws:iam::111111111111:policy/b',
    });
    expect(params).toEqual(expect.arrayContaining([
      'EnableRunner=true', 'EnableReporting=true', 'OrgId=org1', `NameSuffix=-${RID}`, 'DoraEnabled=false',
      'ReportingSecretName=pipeline-builder/org1/reporting-ingest', 'RenewSecretNames=pipeline-builder/org1/reporting-ingest',
      'PermissionsBoundaryArn=arn:aws:iam::111111111111:policy/b', 'EnableDeploy=false',
    ]));
    const declared = Object.keys((buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] }) as Json).Parameters);
    for (const p of params) expect(declared).toContain(p.split('=')[0]);
    const reportingOnly = accountStackParameters({ orgId: 'org1', platformBaseUrl: 'https://p', regions: ['us-east-1'], prefixes: ['*'], version: '1.0.0', runner: false, reporting: true, reportingSecretName: 's', renewSecretNames: [] });
    expect(reportingOnly).toEqual(expect.arrayContaining(['EnableRunner=false', 'RunnerId=', 'NameSuffix=-org1', 'RenewSecretNames=', 'PermissionsBoundaryArn=']));
  });
});
