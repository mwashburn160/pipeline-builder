// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pipeline runners — the source picker's grants, least privilege.
 *
 * The runner stack (packages/pipeline-manager/src/templates/runner-stack.json)
 * is what a customer deploys into their own AWS account. Its Lambda role is
 * the whole blast radius of a runner, so this pins EVERY action it holds:
 *   - the source actions (list_sources / check_source) only READ: List/Get on
 *     CodeConnections connections and hosts, and DescribeSecret on the GitHub
 *     token secrets — never UseConnection / PassConnection / a create, update
 *     or delete;
 *   - inspect_repository reads a secret VALUE, and only a GitHub token
 *     secret's (GetSecretValue on `pipeline-builder/<org>/github-token` (AWS's 6-character suffix) and `…/github-token/<owner>`) —
 *     never another secret, never BatchGetSecretValue;
 *   - the per-resource reads are scoped to the stack's own account and region
 *     (setup-runner widens them to exactly the allowlisted regions);
 *   - nothing else crept onto the role.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import { REPO_ROOT } from '../src/index.js';

type Doc = Record<string, any>;

const template: Doc = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/pipeline-manager/src/templates/runner-stack.json'), 'utf-8'));
const statements: Doc[] = template.Resources.RunnerRole.Properties.Policies[0].PolicyDocument.Statement
  .flatMap((st: Doc) => (st['Fn::If'] ? [st['Fn::If'][1]] : [st]));
const actionsOf = (st: Doc): string[] => [].concat(st.Action);
const resourcesOf = (st: Doc): string[] => [].concat(st.Resource).map((r: Doc | string) => (typeof r === 'string' ? r : r['Fn::Sub']));
const bySid = (sid: string): Doc => statements.find((st) => st.Sid === sid)!;

describe('runner role: the source picker grants', () => {
  it('holds exactly these actions, and no other', () => {
    expect(statements.flatMap(actionsOf).sort()).toEqual([
      'codebuild:BatchGetBuilds', 'codebuild:ListBuildsForProject', 'codebuild:StartBuild', 'codebuild:StopBuild',
      'codeconnections:GetConnection', 'codeconnections:GetHost', 'codeconnections:ListConnections', 'codeconnections:ListHosts',
      'codepipeline:GetPipelineExecution', 'codepipeline:ListTagsForResource', 'codepipeline:StartPipelineExecution', 'codepipeline:StopPipelineExecution',
      'codestar-connections:GetConnection', 'codestar-connections:GetHost', 'codestar-connections:ListConnections', 'codestar-connections:ListHosts',
      'secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue',
      'tag:GetResources',
    ]);
  });

  it('only reads connections: no use, pass, create, update, delete or tag', () => {
    for (const a of statements.flatMap(actionsOf).filter((x) => /^(codeconnections|codestar-connections):/.test(x))) {
      expect(a).toMatch(/:(List|Get)[A-Za-z]+$/);
    }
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
