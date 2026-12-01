// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pipeline runners — the source picker's grants, least privilege.
 *
 * The runner stack (packages/pipeline-manager/src/templates/account-stack.json)
 * is what a customer deploys into their own AWS account. Its Lambda role is
 * the whole blast radius of a runner, so this pins EVERY action it holds:
 *   - the source actions (list_sources / check_source) only READ: List/Get on
 *     CodeConnections connections and hosts, and DescribeSecret on the GitHub
 *     token secrets — never UseConnection / PassConnection / a create, update
 *     or delete;
 *   - the connection inspection (inspect_connection_*) starts and reads ONE
 *     CodeBuild project — the stack's inspect project — may pass a connection
 *     to CodeBuild only (never use one itself), and may read and delete the
 *     results bucket's objects; the inspect build's own role may use the
 *     account's connections in its region, write that bucket and its log group,
 *     and nothing else; the bucket is encrypted, private, TLS-only, writable by
 *     the build and readable by the runner only, and empties itself in a day;
 *   - inspect_repository reads a secret VALUE, and only a GitHub token
 *     secret's (GetSecretValue on `pipeline-builder/<org>/github-token` (AWS's 6-character suffix) and `…/github-token/<owner>`) —
 *     never another secret, never BatchGetSecretValue;
 *   - the per-resource reads are scoped to the stack's own account and region
 *     (setup-account widens them to exactly the allowlisted regions);
 *   - nothing else crept onto the role.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import { REPO_ROOT } from '../src/index.js';

type Doc = Record<string, any>;

const template: Doc = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/pipeline-manager/src/templates/account-stack.json'), 'utf-8'));
const statements: Doc[] = template.Resources.RunnerRole.Properties.Policies[0].PolicyDocument.Statement
  .flatMap((st: Doc) => (st['Fn::If'] ? [st['Fn::If'][1]] : [st]));
const actionsOf = (st: Doc): string[] => [].concat(st.Action);
const resourcesOf = (st: Doc): string[] => [].concat(st.Resource).map((r: Doc | string) => (typeof r === 'string' ? r : r['Fn::Sub']));
const bySid = (sid: string): Doc => statements.find((st) => st.Sid === sid)!;

describe('runner role: the source picker grants', () => {
  it('holds exactly these actions, and no other', () => {
    expect(statements.flatMap(actionsOf).sort()).toEqual([
      'codebuild:BatchGetBuilds', 'codebuild:BatchGetBuilds', 'codebuild:ListBuildsForProject', 'codebuild:StartBuild', 'codebuild:StartBuild', 'codebuild:StopBuild', 'codebuild:StopBuild',
      'codeconnections:GetConnection', 'codeconnections:GetHost', 'codeconnections:ListConnections', 'codeconnections:ListHosts', 'codeconnections:PassConnection',
      'codepipeline:GetPipelineExecution', 'codepipeline:ListTagsForResource', 'codepipeline:StartPipelineExecution', 'codepipeline:StopPipelineExecution',
      'codestar-connections:GetConnection', 'codestar-connections:GetHost', 'codestar-connections:ListConnections', 'codestar-connections:ListHosts',
      'codestar-connections:PassConnection',
      's3:GetObject',
      'secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue',
      // The reporting health a ping reports (events:1): its own dead-letter queue depth and last-event parameter.
      'sqs:GetQueueAttributes', 'ssm:GetParameter',
      'tag:GetResources',
    ]);
  });

  it('only reads connections — and passes one to CodeBuild alone: no use, create, update, delete or tag', () => {
    const pass = statements.filter((st) => actionsOf(st).some((a) => /:PassConnection$/.test(a)));
    expect(pass.map((st) => st.Sid).sort()).toEqual(['PassCodeConnectionToInspectBuild', 'PassCodeStarConnectionToInspectBuild']);
    expect(bySid('PassCodeConnectionToInspectBuild')).toEqual({
      Sid: 'PassCodeConnectionToInspectBuild',
      Effect: 'Allow',
      Action: ['codeconnections:PassConnection'],
      Resource: { 'Fn::Sub': 'arn:${AWS::Partition}:codeconnections:${AWS::Region}:${AWS::AccountId}:connection/*' },
      Condition: { StringEquals: { 'codeconnections:PassedToService': 'codebuild.amazonaws.com' } },
    });
    expect(bySid('PassCodeStarConnectionToInspectBuild')).toEqual({
      Sid: 'PassCodeStarConnectionToInspectBuild',
      Effect: 'Allow',
      Action: ['codestar-connections:PassConnection'],
      Resource: { 'Fn::Sub': 'arn:${AWS::Partition}:codestar-connections:${AWS::Region}:${AWS::AccountId}:connection/*' },
      Condition: { StringEquals: { 'codestar-connections:PassedToService': 'codebuild.amazonaws.com' } },
    });
    for (const a of statements.flatMap(actionsOf).filter((x) => /^(codeconnections|codestar-connections):/.test(x) && !/:PassConnection$/.test(x))) {
      expect(a).toMatch(/:(List|Get)[A-Za-z]+$/);
    }
  });

  it('starts, reads and stops the stack\'s own inspect project only, and reads its results only', () => {
    expect(bySid('InspectBuild')).toEqual({
      Sid: 'InspectBuild',
      Effect: 'Allow',
      Action: ['codebuild:StartBuild', 'codebuild:BatchGetBuilds', 'codebuild:StopBuild'],
      Resource: { 'Fn::Sub': 'arn:${AWS::Partition}:codebuild:${AWS::Region}:${AWS::AccountId}:project/pipeline-builder-inspect-${RunnerId}' },
    });
    expect(bySid('ReadInspectResults')).toEqual({
      Sid: 'ReadInspectResults',
      Effect: 'Allow',
      // Read only: the snapshot is re-readable (a dropped status reply is polled again) and expires after a day.
      Action: 's3:GetObject',
      Resource: { 'Fn::Sub': '${InspectResultsBucket.Arn}/*' },
    });
  });

  it('the per-resource reads stay in its own account and region', () => {
    expect(resourcesOf(bySid('ReadSourceConnections'))).toEqual([
      'arn:${AWS::Partition}:codeconnections:${AWS::Region}:${AWS::AccountId}:connection/*',
      'arn:${AWS::Partition}:codeconnections:${AWS::Region}:${AWS::AccountId}:host/*',
      'arn:${AWS::Partition}:codestar-connections:${AWS::Region}:${AWS::AccountId}:connection/*',
      'arn:${AWS::Partition}:codestar-connections:${AWS::Region}:${AWS::AccountId}:host/*',
    ]);
    // AWS supports no resource scoping for List; that statement holds List only.
    expect(actionsOf(bySid('ListSourceConnections')).every((a) => /:List/.test(a))).toBe(true);
    expect(bySid('ListSourceConnections').Resource).toBe('*');
  });

  it('describes only the GitHub token secrets', () => {
    expect(bySid('DescribeGitHubTokenSecrets')).toEqual({
      Sid: 'DescribeGitHubTokenSecrets',
      Effect: 'Allow',
      Action: ['secretsmanager:DescribeSecret'],
      Resource: [
        { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/*/github-token' },
        { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/*/github-token-??????' },
        { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/*/github-token/*' },
      ],
    });
  });

  it('reads the value of the GitHub token secrets only (inspect_repository), and no other secret', () => {
    expect(bySid('ReadGitHubTokenSecrets')).toEqual({
      Sid: 'ReadGitHubTokenSecrets',
      Effect: 'Allow',
      Action: ['secretsmanager:GetSecretValue'],
      Resource: [
        { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/*/github-token' },
        { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/*/github-token-??????' },
        { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:pipeline-builder/*/github-token/*' },
      ],
    });
    const valueReads = statements.filter((st) => actionsOf(st).some((a) => /GetSecretValue/.test(a)));
    expect(valueReads.map((st) => st.Sid)).toEqual(['ReadGitHubTokenSecrets']);
    expect(JSON.stringify(template.Resources.RunnerRole)).not.toMatch(/BatchGetSecretValue/);
  });
});

describe('the inspect build: its role, project and results bucket', () => {
  const r = template.Resources;
  const buildStatements: Doc[] = r.InspectBuildRole.Properties.Policies[0].PolicyDocument.Statement;
  const buildActions = buildStatements.flatMap(actionsOf).sort();

  it('the build role uses the account\'s connections in its region, writes the results and its logs, nothing else', () => {
    expect(buildActions).toEqual([
      'codeconnections:GetConnection', 'codeconnections:GetConnectionToken', 'codeconnections:UseConnection',
      'codestar-connections:GetConnection', 'codestar-connections:GetConnectionToken', 'codestar-connections:UseConnection',
      'logs:CreateLogStream', 'logs:PutLogEvents',
      's3:PutObject',
    ]);
    const use = buildStatements.find((st) => st.Sid === 'UseConnections')!;
    expect(resourcesOf(use)).toEqual([
      'arn:${AWS::Partition}:codeconnections:${AWS::Region}:${AWS::AccountId}:connection/*',
      'arn:${AWS::Partition}:codestar-connections:${AWS::Region}:${AWS::AccountId}:connection/*',
    ]);
    expect(resourcesOf(buildStatements.find((st) => st.Sid === 'WriteResults')!)).toEqual(['${InspectResultsBucket.Arn}/*']);
    const trust = r.InspectBuildRole.Properties.AssumeRolePolicyDocument.Statement[0];
    expect(trust.Principal).toEqual({ Service: 'codebuild.amazonaws.com' });
    expect(trust.Condition).toEqual({
      StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } },
      ArnLike: { 'aws:SourceArn': { 'Fn::Sub': 'arn:${AWS::Partition}:codebuild:${AWS::Region}:${AWS::AccountId}:project/pipeline-builder-inspect-${RunnerId}' } },
    });
  });

  it('the project is small, unprivileged, outside any VPC and short-lived', () => {
    const p = r.InspectProject.Properties;
    expect(p.Name).toEqual({ 'Fn::Sub': 'pipeline-builder-inspect-${RunnerId}' });
    expect(p.Environment).toMatchObject({ ComputeType: 'BUILD_GENERAL1_SMALL', PrivilegedMode: false });
    expect(p).not.toHaveProperty('VpcConfig');
    expect(p.TimeoutInMinutes).toBe(10);
    expect(p.Source.Type).toBe('NO_SOURCE');
  });

  it('the bucket is encrypted, private, TLS-only, empties itself in a day, and only the build writes / only the runner reads', () => {
    const b = r.InspectResultsBucket.Properties;
    expect(b.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm).toBe('AES256');
    expect(b.PublicAccessBlockConfiguration).toEqual({ BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });
    expect(b.LifecycleConfiguration.Rules[0]).toMatchObject({ Status: 'Enabled', ExpirationInDays: 1 });
    expect(b).not.toHaveProperty('VersioningConfiguration');
    expect(b).not.toHaveProperty('BucketName');
    const policy: Doc[] = r.InspectResultsBucketPolicy.Properties.PolicyDocument.Statement;
    const deny = (sid: string) => policy.find((st) => st.Sid === sid)!;
    expect(deny('DenyInsecureTransport')).toMatchObject({ Effect: 'Deny', Principal: '*', Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
    expect(deny('OnlyTheInspectBuildWrites')).toMatchObject({
      Effect: 'Deny',
      Principal: '*',
      Action: 's3:PutObject',
      Condition: { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::GetAtt': ['InspectBuildRole', 'Arn'] } } },
    });
    expect(deny('OnlyTheRunnerReads')).toMatchObject({
      Effect: 'Deny',
      Principal: '*',
      Action: ['s3:GetObject', 's3:DeleteObject'],
      Condition: { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::GetAtt': ['RunnerRole', 'Arn'] } } },
    });
  });
});
