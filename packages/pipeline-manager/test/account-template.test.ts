// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner stack's IAM, EXACTLY: tag:GetResources (which AWS cannot scope),
 * the four CodePipeline actions on one ARN per allowlisted (region, prefix) and
 * nothing wider unless the operator chose '*', and logs through the basic
 * execution role — no secret value, no schedule (push-only: the runner holds no
 * platform credential). The source actions add read-only CodeConnections calls
 * and DescribeSecret on the GitHub token secrets. Plus both entry points and the CLI's parameter set.
 */

import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from '@jest/globals';

/** The token secrets' ARN leaves: the org default (AWS's 6-character suffix) and any owner's. Nothing else, e.g. `github-tokens-backup`. */
const GITHUB_TOKEN_LEAVES = ['github-token', 'github-token-??????', 'github-token/*'];

const {
  buildAccountTemplate, CDK_BOOTSTRAP_ROLE_KINDS, DEFAULT_CDK_QUALIFIER, DEFAULT_WAF_RATE_LIMIT, pipelineActionResources, accountStackParameters,
  RUNNER_DEPLOY_BUILD_ACTIONS, RUNNER_PIPELINE_ACTIONS, RUNNER_SOURCE_LIST_ACTIONS, RUNNER_SOURCE_READ_ACTIONS, runnerFunctionName, DEPLOY_RESULT_FILE,
  DEPLOY_TIMEOUT_MAX_MINUTES, DEPLOY_CONCURRENCY,
} = await import('../src/utils/account-template.js');
const {
  DEPLOY_BUILD_QUEUED_TIMEOUT_MINUTES, DEPLOY_BUILD_TIMEOUT_MINUTES, DEPLOY_JOB_EXPORTED_VARIABLES, DEPLOY_JOB_OVERRIDE_ENV,
  deployGrantEncryptionContext, deployLogGroupName, deployProjectName, RUNNER_TUNABLE_DEFAULTS, DEPLOY_GRANT_KMS_CONTEXT_KEYS, runnerStackName,
} = await import('@pipeline-builder/api-core/pipeline-runners');
const YAML = await import('yaml');

type Json = any;
const rawBase = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'templates', 'account-stack.json'), 'utf-8');
const base = (): Json => JSON.parse(rawBase);

const role = (tpl: Json) => tpl.Resources.RunnerRole.Properties;
const policyStatements = (tpl: Json): Json[] => role(tpl).Policies[0].PolicyDocument.Statement;

const ACTIONS = [
  'codepipeline:StartPipelineExecution',
  'codepipeline:StopPipelineExecution',
  'codepipeline:GetPipelineExecution',
  'codepipeline:ListTagsForResource',
];

describe('account-stack.json', () => {
  it('RunnerId: a stack with the runner is always bound to the connector it was registered as (a Rule), a reporting-only one has none', () => {
    expect(base().Parameters.RunnerId.Default).toBe('');
    expect(base().Rules.RunnerNeedsItsId).toEqual({
      RuleCondition: { 'Fn::Equals': [{ Ref: 'EnableRunner' }, 'true'] },
      Assertions: [{ Assert: { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'RunnerId' }, ''] }] }, AssertDescription: expect.any(String) }],
    });
  });

  it('has no hard-coded partition', () => {
    expect(rawBase).not.toMatch(/arn:aws:/);
  });

  it('runs on nodejs26.x, 30 s timeout, reserved concurrency 2, and the push-only environment', () => {
    const fn = base().Resources.RunnerFunction.Properties;
    expect(fn.Runtime).toBe('nodejs26.x');
    expect(fn.ReservedConcurrentExecutions).toBe(2);
    expect(fn.Timeout).toBe(30);
    expect(Object.keys(fn.Environment.Variables).sort()).toEqual([
      'ALLOWED_PIPELINE_PREFIXES', 'ALLOWED_REGIONS', 'DEPLOY_ENABLED', 'DEPLOY_GRANT_KEY_ARN', 'DEPLOY_PROJECT_NAME',
      'INSPECT_PROJECT_NAME', 'INSPECT_RESULTS_BUCKET', 'NODE_ENV', 'PLATFORM_BASE_URL',
      'REGISTRY_CREDENTIAL_SECRET', 'REGISTRY_PULL_HOST', 'REPORTING_DLQ_URL', 'REPORTING_LAST_EVENT_PARAMETER', 'RUNNER_ID', 'RUNNER_VERSION',
    ]);
  });

  it('reports a semver version even when deployed by hand (default 0.0.0 = outdated)', () => {
    expect(base().Parameters.PipelineManagerVersion.Default).toBe('0.0.0');
    expect(base().Resources.RunnerFunction.Properties.Environment.Variables.RUNNER_VERSION).toEqual({ Ref: 'PipelineManagerVersion' });
  });

  it('has no poll machinery: no schedule, no secret for the runner, no mode', () => {
    const tpl = base();
    // The runner's own resources (reporting and key renewal are separate parts of the stack).
    const runnerConditions = new Set(['RunnerOn', 'UseDeploy', 'UseFunctionUrl', 'UseApiGateway', 'UseWaf']);
    const types = Object.values<Json>(tpl.Resources).filter((r) => runnerConditions.has(r.Condition)).map((r) => r.Type);
    expect(types).not.toContain('AWS::Events::Rule');
    // The runner holds no secret of its own: the deploy job's role reads the
    // registry pull credential. The runner may DESCRIBE the GitHub token secrets
    // (the source picker) and read their VALUE (inspect_repository), nothing more.
    const runnerSecretActions = [...JSON.stringify(tpl.Resources.RunnerRole).matchAll(/"(secretsmanager:[A-Za-z]+)"/g)].map((m) => m[1]);
    expect(runnerSecretActions).toEqual(['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue']);
    expect(JSON.stringify(tpl.Resources.RunnerFunction)).not.toMatch(/KeySecretName|"Mode"/);
    expect(JSON.stringify(tpl.Resources.RunnerFunction)).not.toMatch(/KeySecretName|ScheduleExpression|"Mode"/);
    expect(Object.keys(tpl.Parameters)).not.toContain('Mode');
  });

  it('Function URL entry point: AuthType NONE and the public invoke permissions', () => {
    const r = base().Resources;
    expect(r.FunctionUrl).toMatchObject({ Type: 'AWS::Lambda::Url', Condition: 'UseFunctionUrl', Properties: { AuthType: 'NONE' } });
    expect(r.FunctionUrlPermission.Properties).toMatchObject({ Action: 'lambda:InvokeFunctionUrl', Principal: '*', FunctionUrlAuthType: 'NONE' });
    expect(r.FunctionUrlInvokePermission.Properties).toMatchObject({ Action: 'lambda:InvokeFunction', InvokedViaFunctionUrl: true });
  });

  it('API Gateway entry point: a regional REST API whose resource policy admits only AllowedIps, and no Function URL', () => {
    const tpl = base();
    const api = tpl.Resources.RunnerApi;
    expect(api.Condition).toBe('UseApiGateway');
    expect(api.Properties.Policy.Statement).toEqual([{
      Effect: 'Allow',
      Principal: '*',
      Action: 'execute-api:Invoke',
      Resource: 'execute-api:/*',
      Condition: { IpAddress: { 'aws:SourceIp': { Ref: 'AllowedIps' } } },
    }]);
    expect(tpl.Conditions).toMatchObject({
      UseFunctionUrl: { 'Fn::And': [{ Condition: 'RunnerOn' }, { 'Fn::Equals': [{ Ref: 'EntryPoint' }, 'function-url'] }] },
      UseApiGateway: { 'Fn::And': [{ Condition: 'RunnerOn' }, { 'Fn::Equals': [{ Ref: 'EntryPoint' }, 'api-gateway'] }] },
      UseWaf: { 'Fn::And': [{ Condition: 'UseApiGateway' }, { 'Fn::Equals': [{ Ref: 'EnableWaf' }, 'true'] }] },
    });
    // Every Function URL resource is gated on the Function URL entry point.
    for (const k of ['FunctionUrl', 'FunctionUrlPermission', 'FunctionUrlInvokePermission']) expect(tpl.Resources[k].Condition).toBe('UseFunctionUrl');
    expect(tpl.Outputs.EndpointUrl.Value['Fn::If'][0]).toBe('UseFunctionUrl');
  });
});

describe('buildAccountTemplate IAM', () => {
  it('exactly tag:GetResources + the four actions the handler calls on each region x prefix, nothing else', () => {
    const tpl = buildAccountTemplate({ regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-', 'ops-'] });
    expect(role(tpl).ManagedPolicyArns).toEqual([{ 'Fn::Sub': 'arn:${AWS::Partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole' }]);
    expect(role(tpl).Policies).toHaveLength(1);
    expect(policyStatements(tpl).slice(0, 2)).toEqual([
      { Sid: 'FindPipelineByTag', Effect: 'Allow', Action: ['tag:GetResources'], Resource: '*' },
      {
        Sid: 'PipelineActions',
        Effect: 'Allow',
        Action: ACTIONS,
        Resource: [
          { 'Fn::Sub': 'arn:${AWS::Partition}:codepipeline:us-east-1:${AWS::AccountId}:acme-*' },
          { 'Fn::Sub': 'arn:${AWS::Partition}:codepipeline:us-east-1:${AWS::AccountId}:ops-*' },
          { 'Fn::Sub': 'arn:${AWS::Partition}:codepipeline:eu-west-2:${AWS::AccountId}:acme-*' },
          { 'Fn::Sub': 'arn:${AWS::Partition}:codepipeline:eu-west-2:${AWS::AccountId}:ops-*' },
        ],
      },
    ]);
  });

  it('no wildcard beyond the prefix: every pipeline ARN ends in <prefix>*, no wildcard action', () => {
    const tpl = buildAccountTemplate({ regions: ['us-west-2'], prefixes: ['team_a-'] });
    for (const r of policyStatements(tpl)[1].Resource) expect(r['Fn::Sub']).toMatch(/:team_a-\*$/);
    for (const s of policyStatements(tpl).slice(0, 2)) for (const a of s.Action) expect(a).not.toMatch(/(^\*$|:\*$)/);
  });

  it("'*' widens to the region's every pipeline (one ARN per region)", () => {
    expect(pipelineActionResources(['us-east-1', 'eu-west-1'], ['*', 'acme-'])).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:codepipeline:us-east-1:${AWS::AccountId}:*' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:codepipeline:eu-west-1:${AWS::AccountId}:*' },
    ]);
  });

  it('refuses an empty region or prefix list', () => {
    expect(() => pipelineActionResources([], ['a-'])).toThrow(/region/);
    expect(() => pipelineActionResources(['us-east-1'], [])).toThrow(/prefix/);
  });

  it('grants exactly the CodePipeline actions the handler sends (no GetPipelineState)', () => {
    const handlerSrc = ['runner-handler.ts', 'pipeline-tag.ts']
      .map((f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lambda', f), 'utf-8')).join('\n');
    // GetResources is tagging; GetQueueAttributes / GetParameter the reporting health (SQS / SSM).
    const used = [...new Set([...handlerSrc.matchAll(/new (\w+)Command\(/g)].map((m) => m[1]!))]
      .filter((n) => !['GetResources', 'GetQueueAttributes', 'GetParameter'].includes(n)).map((n) => `codepipeline:${n}`).sort();
    expect([...RUNNER_PIPELINE_ACTIONS].sort()).toEqual(used);
  });

  it('API Gateway: the deployment logical id is keyed to the IP allowlist (a resource policy change only applies once redeployed)', () => {
    const ids = (allowIps: string[]) => {
      const tpl = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['a-'], apiGateway: true, allowIps });
      const dep = Object.keys(tpl.Resources).filter((k) => tpl.Resources[k].Type === 'AWS::ApiGateway::Deployment');
      expect(dep).toHaveLength(1);
      expect(tpl.Resources.RunnerApiStage.Properties.DeploymentId).toEqual({ Ref: dep[0] });
      expect(tpl.Resources[dep[0]!].Condition).toBe('UseApiGateway');
      return dep[0];
    };
    expect(ids(['203.0.113.1/32'])).not.toBe(ids(['203.0.113.2/32']));
    expect(ids(['203.0.113.1/32', '198.51.100.0/24'])).toBe(ids(['198.51.100.0/24', '203.0.113.1/32']));
  });

  it('does not mutate the base template', () => {
    const b = base();
    buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['x-'] }, b);
    expect(b).toEqual(base());
    expect(RUNNER_PIPELINE_ACTIONS).toEqual(ACTIONS);
  });
});

describe('buildAccountTemplate IAM: the source actions (list_sources / check_source)', () => {
  const statement = (tpl: Json, sid: string): Json => policyStatements(tpl).find((st) => st.Sid === sid);

  it('lists connections and hosts (AWS cannot scope a List) under both service prefixes, nothing else', () => {
    const st = statement(buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] }), 'ListSourceConnections');
    expect(st).toEqual({ Sid: 'ListSourceConnections', Effect: 'Allow', Action: [...RUNNER_SOURCE_LIST_ACTIONS], Resource: '*' });
    expect(RUNNER_SOURCE_LIST_ACTIONS).toEqual([
      'codeconnections:ListConnections', 'codeconnections:ListHosts', 'codestar-connections:ListConnections', 'codestar-connections:ListHosts',
    ]);
  });

  it('reads one connection or host only in the allowlisted regions of its own account', () => {
    const st = statement(buildAccountTemplate({ regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-'] }), 'ReadSourceConnections');
    expect(actionsOf(st)).toEqual([...RUNNER_SOURCE_READ_ACTIONS]);
    expect(RUNNER_SOURCE_READ_ACTIONS).toEqual([
      'codeconnections:GetConnection', 'codeconnections:GetHost', 'codestar-connections:GetConnection', 'codestar-connections:GetHost',
    ]);
    const expected = ['us-east-1', 'eu-west-2'].flatMap((r) => ['codeconnections', 'codestar-connections'].flatMap((svc) => ['connection/*', 'host/*']
      .map((kind) => `arn:\${AWS::Partition}:${svc}:${r}:\${AWS::AccountId}:${kind}`)));
    expect(subs(st)).toEqual(expected);
  });

  it('describes only the GitHub token secrets, any org, in the allowlisted regions — never a value', () => {
    const st = statement(buildAccountTemplate({ regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-'] }), 'DescribeGitHubTokenSecrets');
    expect(actionsOf(st)).toEqual(['secretsmanager:DescribeSecret']);
    expect(subs(st)).toEqual(['us-east-1', 'eu-west-2'].flatMap((r) => GITHUB_TOKEN_LEAVES.map((leaf) => `arn:\${AWS::Partition}:secretsmanager:${r}:\${AWS::AccountId}:secret:pipeline-builder/*/${leaf}`)));
  });

  it('reads the VALUE of only the GitHub token secrets, any org, in the allowlisted regions (inspect_repository)', () => {
    const st = statement(buildAccountTemplate({ regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-'] }), 'ReadGitHubTokenSecrets');
    expect(actionsOf(st)).toEqual(['secretsmanager:GetSecretValue']);
    expect(subs(st)).toEqual(['us-east-1', 'eu-west-2'].flatMap((r) => GITHUB_TOKEN_LEAVES.map((leaf) => `arn:\${AWS::Partition}:secretsmanager:${r}:\${AWS::AccountId}:secret:pipeline-builder/*/${leaf}`)));
  });

  it('grants exactly the CodeConnections commands runner-sources.ts sends', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lambda', 'runner-sources.ts'), 'utf-8');
    const used = [...new Set([...src.matchAll(/new (\w+)Command\(/g)].map((m) => m[1]!))].filter((n) => n !== 'DescribeSecret').sort();
    const granted = [...RUNNER_SOURCE_LIST_ACTIONS, ...RUNNER_SOURCE_READ_ACTIONS].filter((a) => a.startsWith('codeconnections:')).map((a) => a.split(':')[1]).sort();
    expect(granted).toEqual(used);
  });

  it('the base template alone (one region) grants the same, in its own region', () => {
    const sts = policyStatements(base());
    expect(subs(sts.find((st: Json) => st.Sid === 'DescribeGitHubTokenSecrets'))).toEqual(GITHUB_TOKEN_LEAVES.map((leaf) => `arn:\${AWS::Partition}:secretsmanager:\${AWS::Region}:\${AWS::AccountId}:secret:pipeline-builder/*/${leaf}`));
    expect(subs(sts.find((st: Json) => st.Sid === 'ReadSourceConnections'))).toHaveLength(4);
    expect(subs(sts.find((st: Json) => st.Sid === 'ReadGitHubTokenSecrets'))).toEqual(GITHUB_TOKEN_LEAVES.map((leaf) => `arn:\${AWS::Partition}:secretsmanager:\${AWS::Region}:\${AWS::AccountId}:secret:pipeline-builder/*/${leaf}`));
  });
});

describe('buildAccountTemplate IAM: the events role follows events into every allowlisted region', () => {
  // Forwarders send other regions' CodePipeline events to the home rule, and the
  // handler reads tags, build facts, logs and commits in the EVENT's region: a
  // home-region-only grant made every forwarded event fail its tag lookup.
  const opts = { regions: ['us-east-1', 'eu-west-1'], prefixes: ['acme-', 'shop-'] };
  const eventsStatements = (tpl: Json): Json[] => tpl.Resources.EventsRole.Properties.Policies[0].PolicyDocument.Statement
    .map((s: Json) => s['Fn::If'] ? s['Fn::If'][1] : s);
  const bySid = (tpl: Json, sid: string): Json => eventsStatements(tpl).find((s: Json) => s.Sid === sid);
  const subs = (st: Json): string[] => st.Resource.map((r: Json) => r['Fn::Sub']);

  it('tags: only the allowlisted pipelines, in every allowlisted region', () => {
    const st = bySid(buildAccountTemplate(opts, base()), 'EventPipelineTags');
    expect(st.Action).toBe('codepipeline:ListTagsForResource');
    expect(subs(st)).toEqual(pipelineActionResources(opts.regions, opts.prefixes).map((r) => r['Fn::Sub']));
  });

  it('build facts, build logs and commit metadata: one resource per allowlisted region', () => {
    const tpl = buildAccountTemplate(opts, base());
    for (const [sid, service, rest] of [
      ['EventBuildFacts', 'codebuild', 'project/*'],
      ['EventBuildLogs', 'logs', 'log-group:/aws/codebuild/*:*'],
      ['EventCommitMeta', 'codecommit', '*'],
    ] as const) {
      expect(subs(bySid(tpl, sid))).toEqual(opts.regions.map((r) => `arn:\${AWS::Partition}:${service}:${r}:\${AWS::AccountId}:${rest}`));
    }
  });
});

describe('API Gateway WAF rate limit', () => {
  it('a REGIONAL WebACL with one IP rate-based rule, associated with the runner stage, only on the API Gateway entry point', () => {
    const tpl = base();
    expect(tpl.Conditions.UseWaf).toEqual({ 'Fn::And': [{ Condition: 'UseApiGateway' }, { 'Fn::Equals': [{ Ref: 'EnableWaf' }, 'true'] }] });
    const acl = tpl.Resources.RunnerWebAcl;
    expect(acl).toMatchObject({ Type: 'AWS::WAFv2::WebACL', Condition: 'UseWaf', Properties: { Scope: 'REGIONAL', DefaultAction: { Allow: {} } } });
    expect(acl.Properties.Rules).toHaveLength(1);
    expect(acl.Properties.Rules[0]).toMatchObject({
      Action: { Block: {} },
      Statement: { RateBasedStatement: { Limit: { Ref: 'WafRateLimit' }, AggregateKeyType: 'IP' } },
      VisibilityConfig: { CloudWatchMetricsEnabled: true, SampledRequestsEnabled: true },
    });
    const assoc = tpl.Resources.RunnerWebAclAssociation;
    expect(assoc).toMatchObject({ Type: 'AWS::WAFv2::WebACLAssociation', Condition: 'UseWaf' });
    expect(assoc.Properties.WebACLArn).toEqual({ 'Fn::GetAtt': ['RunnerWebAcl', 'Arn'] });
    expect(assoc.Properties.ResourceArn).toEqual({ 'Fn::Sub': 'arn:${AWS::Partition}:apigateway:${AWS::Region}::/restapis/${RunnerApi}/stages/${RunnerApiStage}' });
  });

  it('the rate limit is a parameter with a default inside the WAFv2 bounds, and WAF is on by default', () => {
    const p = base().Parameters;
    expect(p.WafRateLimit).toMatchObject({ Type: 'Number', Default: 1000, MinValue: 10, MaxValue: 2000000000 });
    expect(p.EnableWaf).toMatchObject({ Type: 'String', Default: 'true', AllowedValues: ['true', 'false'] });
    expect(DEFAULT_WAF_RATE_LIMIT).toBe(p.WafRateLimit.Default);
  });

  it('the Function URL entry point is unchanged: no WAF resource can exist without the API', () => {
    const tpl = base();
    const waf = Object.entries<Json>(tpl.Resources).filter(([, r]) => String(r.Type).startsWith('AWS::WAFv2::'));
    expect(waf.map(([k]) => k).sort()).toEqual(['RunnerWebAcl', 'RunnerWebAclAssociation']);
    for (const [, r] of waf) expect(r.Condition).toBe('UseWaf');
    expect(tpl.Resources.FunctionUrl.Properties).toEqual({ AuthType: 'NONE', TargetFunctionArn: { 'Fn::GetAtt': ['RunnerFunction', 'Arn'] } });
  });

  it('buildAccountTemplate keeps the WAF (and the association still points at the stage once the deployment is re-keyed)', () => {
    const tpl = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['a-'], apiGateway: true, allowIps: ['203.0.113.1/32'] });
    expect(tpl.Resources.RunnerWebAcl).toBeDefined();
    expect(tpl.Resources.RunnerWebAclAssociation.Properties.ResourceArn['Fn::Sub']).toContain('${RunnerApiStage}');
  });
});

describe('accountStackParameters', () => {
  it('API Gateway: WAF on with the given rate limit, or off with waf: false', () => {
    const common = { regions: ['us-east-1'], prefixes: ['a-'], apiGateway: true, allowIps: ['1.2.3.4/32'], runnerId: 'r', orgId: 'org-1', platformBaseUrl: 'https://p', version: 'v' };
    const on = accountStackParameters({ ...common, wafRateLimit: 500 });
    expect(on).toContain('EnableWaf=true');
    expect(on).toContain('WafRateLimit=500');
    // `aws cloudformation deploy` keeps an EXISTING stack's value for an omitted
    // parameter, so the default must be sent explicitly or a stack once deployed
    // with --waf-rate-limit 50 would silently keep 50 after a plain re-run.
    const dflt = accountStackParameters(common);
    expect(dflt).toContain('EnableWaf=true');
    expect(dflt).toContain(`WafRateLimit=${DEFAULT_WAF_RATE_LIMIT}`);
    const off = accountStackParameters({ ...common, waf: false, wafRateLimit: 500 });
    expect(off).toContain('EnableWaf=false');
    expect(off.some((x) => x.startsWith('WafRateLimit='))).toBe(false);
  });

  it('Function URL: no WAF parameter at all', () => {
    const p = accountStackParameters({ regions: ['us-east-1'], prefixes: ['a-'], runnerId: 'r', orgId: 'org-1', platformBaseUrl: 'https://p', version: 'v', wafRateLimit: 500 });
    expect(p.some((x) => /^(EnableWaf|WafRateLimit)=/.test(x))).toBe(false);
  });

  it('API Gateway entry point', () => {
    expect(accountStackParameters({
      regions: ['us-east-1', 'eu-west-2'],
      prefixes: ['acme-'],
      apiGateway: true,
      allowIps: ['203.0.113.0/24', '198.51.100.7/32'],
      runnerId: 'r-1',
      orgId: 'org-1',
      platformBaseUrl: 'https://p.example',
      version: '1.2.3',
    })).toEqual([
      'RunnerId=r-1', 'PlatformBaseUrl=https://p.example', 'EntryPoint=api-gateway', 'AllowedRegions=us-east-1,eu-west-2',
      'AllowedPipelinePrefixes=acme-', 'PipelinePrefix=acme-', 'NameSuffix=-r-1', 'PipelineManagerVersion=1.2.3',
      'EnableRunner=true', 'EnableReporting=false', 'OrgId=org-1', 'ReportingSecretName=', 'DoraEnabled=false', 'RenewSecretNames=', 'PermissionsBoundaryArn=',
      'AllowedIps=203.0.113.0/24,198.51.100.7/32', 'EnableWaf=true', 'WafRateLimit=1000', 'EnableDeploy=false',
    ]);
  });

  it('Function URL, all pipelines', () => {
    const p = accountStackParameters({ regions: ['us-east-1'], prefixes: ['*'], runnerId: 'r-2', orgId: 'org-1', platformBaseUrl: 'https://p', version: 'v' });
    expect(p).toContain('RunnerId=r-2');
    expect(p).toContain('EntryPoint=function-url');
    expect(p).toContain('AllowedPipelinePrefixes=*');
    expect(p.some((x) => x.startsWith('AllowedIps='))).toBe(false);
  });

  it('every parameter it passes exists in the template', () => {
    const declared = Object.keys(base().Parameters);
    const passed = accountStackParameters({
      regions: ['us-east-1'], prefixes: ['a-'], apiGateway: true, allowIps: ['1.2.3.4/32'], runnerId: 'r', orgId: 'org-1', platformBaseUrl: 'https://p', version: 'v', wafRateLimit: 200,
    }).map((kv) => kv.split('=')[0]);
    for (const k of passed) expect(declared).toContain(k);
  });

  it('names: stack, function and NameSuffix carry the runner id (never the label), within the AWS name limits', () => {
    const id = '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b';
    expect(runnerStackName(id)).toBe(`pipeline-builder-runner-${id}`);
    expect(runnerFunctionName(id)).toBe(`pipeline-builder-runner-${id}`);
    // Lambda function and IAM role names are at most 64 characters.
    expect(runnerFunctionName(id).length).toBeLessThanOrEqual(64);
    expect(accountStackParameters({ regions: ['us-east-1'], prefixes: ['a-'], runnerId: id, orgId: 'org-1', platformBaseUrl: 'https://p', version: 'v' }))
      .toContain(`NameSuffix=-${id}`);
  });
});

// ─── Deploys through the runner (EnableDeploy / UseDeploy) ───────────────────

const DEPLOY_RESOURCES = ['DeployGrantKey', 'DeployLogGroup', 'DeployProject', 'DeployRole'];
const deployTpl = (regions = ['us-east-1', 'eu-west-2']) => buildAccountTemplate({ regions, prefixes: ['acme-'] });
const deployRole = (tpl: Json) => tpl.Resources.DeployRole.Properties;
const deployStatements = (tpl: Json): Json[] => deployRole(tpl).Policies[0].PolicyDocument.Statement;
const actionsOf = (st: Json): string[] => [].concat(st.Action);
const subs = (st: Json): string[] => [].concat(st.Resource).map((r: Json) => (typeof r === 'string' ? r : r['Fn::Sub'] ?? JSON.stringify(r)));
/** The RunnerRole's statements once the UseDeploy Fn::If is taken (true) or not. */
const runnerStatementsWhen = (tpl: Json, useDeploy: boolean): Json[] => policyStatements(tpl).flatMap((st) => {
  if (!st['Fn::If']) return [st];
  if (st['Fn::If'][0] === 'RunnerReporting') return []; // the reporting health read (account-connector-template.test.ts)
  expect(st['Fn::If'][0]).toBe('UseDeploy');
  const taken = useDeploy ? st['Fn::If'][1] : st['Fn::If'][2];
  return taken?.Ref === 'AWS::NoValue' ? [] : [taken];
});

describe('account-stack.json: deploys (opt-in)', () => {
  it('EnableDeploy is off by default and gates every deploy resource (condition UseDeploy)', () => {
    const tpl = base();
    expect(tpl.Parameters.EnableDeploy).toMatchObject({ Type: 'String', Default: 'false', AllowedValues: ['true', 'false'] });
    // Deploys belong to the runner: no runner, no deploy project.
    expect(tpl.Conditions.UseDeploy).toEqual({ 'Fn::And': [{ Condition: 'RunnerOn' }, { 'Fn::Equals': [{ Ref: 'EnableDeploy' }, 'true'] }] });
    for (const k of DEPLOY_RESOURCES) expect(tpl.Resources[k].Condition).toBe('UseDeploy');
    const types = Object.fromEntries(DEPLOY_RESOURCES.map((k) => [k, tpl.Resources[k].Type]));
    expect(types).toEqual({
      DeployGrantKey: 'AWS::KMS::Key', DeployLogGroup: 'AWS::Logs::LogGroup', DeployProject: 'AWS::CodeBuild::Project', DeployRole: 'AWS::IAM::Role',
    });
  });

  it('declares the deploy parameters with their defaults and bounds (the api-core contract)', () => {
    const p = base().Parameters;
    expect(p.RegistryPullHost).toMatchObject({ Type: 'String', Default: '' });
    expect(p.RegistryCredentialSecretName).toMatchObject({ Type: 'String', Default: '' });
    expect(p.CdkQualifier).toMatchObject({ Type: 'String', Default: DEFAULT_CDK_QUALIFIER });
    expect(DEFAULT_CDK_QUALIFIER).toBe('hnb659fds');
    expect(p.DeployTimeoutMinutes).toMatchObject({
      Type: 'Number', Default: DEPLOY_BUILD_TIMEOUT_MINUTES.default, MinValue: DEPLOY_BUILD_TIMEOUT_MINUTES.min, MaxValue: 120,
    });
    expect(p.DeployConcurrency).toMatchObject({ Type: 'Number', Default: DEPLOY_CONCURRENCY.default, MinValue: DEPLOY_CONCURRENCY.min, MaxValue: DEPLOY_CONCURRENCY.max });
    expect(p.PermissionsBoundaryArn).toMatchObject({ Type: 'String', Default: '' });
  });

  it('caps the deploy build timeout at the platform\'s deploy deadline (a longer build is cancelled by the platform first)', () => {
    const deadline = Number(RUNNER_TUNABLE_DEFAULTS.RUNNER_DEPLOY_DEADLINE_MINUTES);
    expect(base().Parameters.DeployTimeoutMinutes.MaxValue).toBe(deadline);
    expect(DEPLOY_TIMEOUT_MAX_MINUTES).toBe(DEPLOY_BUILD_TIMEOUT_MINUTES.max);
    expect(DEPLOY_BUILD_TIMEOUT_MINUTES.max).toBe(deadline);
    expect(base().Parameters.DeployTimeoutMinutes.MaxValue).toBe(DEPLOY_BUILD_TIMEOUT_MINUTES.max);
    expect(DEPLOY_TIMEOUT_MAX_MINUTES).toBe(120);
  });

  it('the deploy project: named for the runner, no source / artifacts, not privileged, an inline buildspec running deploy-job', () => {
    const tpl = base();
    const pr = tpl.Resources.DeployProject.Properties;
    expect(pr.Name).toEqual({ 'Fn::Sub': deployProjectName('${RunnerId}') });
    expect(pr.Source.Type).toBe('NO_SOURCE');
    expect(pr.Artifacts).toEqual({ Type: 'NO_ARTIFACTS' });
    expect(pr.ServiceRole).toEqual({ 'Fn::GetAtt': ['DeployRole', 'Arn'] });
    expect(pr.QueuedTimeoutInMinutes).toBe(DEPLOY_BUILD_QUEUED_TIMEOUT_MINUTES);
    expect(pr.TimeoutInMinutes).toEqual({ Ref: 'DeployTimeoutMinutes' });
    expect(pr.ConcurrentBuildLimit).toEqual({ Ref: 'DeployConcurrency' });
    expect(pr.Environment.PrivilegedMode).toBe(false);
    expect(pr.Environment.ImagePullCredentialsType).toBe('SERVICE_ROLE');
    expect(pr.Environment.RegistryCredential).toEqual({ Credential: { Ref: 'RegistryCredentialSecretName' }, CredentialProvider: 'SECRETS_MANAGER' });
    const env = Object.fromEntries(pr.Environment.EnvironmentVariables.map((v: Json) => [v.Name, v.Value]));
    expect(env.PLATFORM_BASE_URL).toEqual({ Ref: 'PlatformBaseUrl' });
    expect(env.PB_RUNNER_ID).toEqual({ Ref: 'RunnerId' });
    expect(env.PB_CDK_QUALIFIER).toEqual({ Ref: 'CdkQualifier' });
    // The request's own values arrive only as StartBuild overrides, never as project defaults.
    for (const name of DEPLOY_JOB_OVERRIDE_ENV) expect(Object.keys(env)).not.toContain(name);
    for (const v of pr.Environment.EnvironmentVariables) expect(v.Type ?? 'PLAINTEXT').toBe('PLAINTEXT');
    expect(pr.LogsConfig.CloudWatchLogs).toEqual({ Status: 'ENABLED', GroupName: { 'Fn::Sub': deployLogGroupName('${RunnerId}') } });

    const spec = YAML.parse(pr.Source.BuildSpec) as Json;
    expect(spec.version).toBe(0.2);
    expect(spec.env['exported-variables']).toEqual([...DEPLOY_JOB_EXPORTED_VARIABLES]);
    expect(spec.phases.build.commands).toEqual([`pipeline-manager pipeline deploy-job --result-file ${DEPLOY_RESULT_FILE}`]);
    // post_build reads back only a code / a stage of the fixed vocabularies — never a message.
    expect(spec.phases.post_build.commands).toHaveLength(2);
    for (const c of spec.phases.post_build.commands) expect(c).toMatch(/\[A-Z_\]|\[a-z_\]/);
    expect(Object.keys(spec.phases)).toEqual(['build', 'post_build']);
  });

  it('its log group: the CodeBuild group name, kept 90 days', () => {
    expect(base().Resources.DeployLogGroup.Properties).toEqual({ LogGroupName: { 'Fn::Sub': deployLogGroupName('${RunnerId}') }, RetentionInDays: 90 });
  });

  it('the deploy role: trusted by CodeBuild for THIS project only, an optional permissions boundary, a name within IAM limits', () => {
    const r = deployRole(deployTpl());
    expect(r.AssumeRolePolicyDocument.Statement).toEqual([{
      Effect: 'Allow',
      Principal: { Service: 'codebuild.amazonaws.com' },
      Action: 'sts:AssumeRole',
      Condition: {
        StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } },
        ArnLike: { 'aws:SourceArn': { 'Fn::Sub': `arn:\${AWS::Partition}:codebuild:\${AWS::Region}:\${AWS::AccountId}:project/${deployProjectName('${RunnerId}')}` } },
      },
    }]);
    expect(r.ManagedPolicyArns).toBeUndefined();
    // The connector's one boundary, on every role (account-connector-template.test.ts).
    expect(r.PermissionsBoundary).toEqual({ 'Fn::If': ['HasPermissionsBoundary', { Ref: 'PermissionsBoundaryArn' }, { Ref: 'AWS::NoValue' }] });
    expect(base().Conditions.HasPermissionsBoundary).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'PermissionsBoundaryArn' }, ''] }] });
    // pb-runner-deploy-<uuid> fits IAM's 64 characters.
    expect(r.RoleName).toEqual({ 'Fn::Sub': 'pb-runner-deploy${NameSuffix}' });
    expect(`pb-runner-deploy-${'3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b'}`.length).toBeLessThanOrEqual(64);
  });

  it('deploy role IAM, EXACTLY: assume only the CDK bootstrap roles per allowlisted region, read the bootstrap version, describe pipeline-builder secrets, read the pull credential, write its own logs', () => {
    const tpl = deployTpl();
    const role = (kind: string, region: string) => `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/cdk-\${CdkQualifier}-${kind}-role-\${AWS::AccountId}-${region}`;
    expect(CDK_BOOTSTRAP_ROLE_KINDS).toEqual(['deploy', 'file-publishing', 'image-publishing', 'lookup']);
    expect(deployStatements(tpl)).toEqual([
      {
        Sid: 'AssumeCdkBootstrapRoles',
        Effect: 'Allow',
        Action: ['sts:AssumeRole'],
        Resource: ['us-east-1', 'eu-west-2'].flatMap((r) => CDK_BOOTSTRAP_ROLE_KINDS.map((k) => ({ 'Fn::Sub': role(k, r) }))),
      },
      {
        Sid: 'ReadCdkBootstrapVersion',
        Effect: 'Allow',
        Action: ['ssm:GetParameter'],
        Resource: ['us-east-1', 'eu-west-2'].map((r) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:ssm:${r}:\${AWS::AccountId}:parameter/cdk-bootstrap/\${CdkQualifier}/version` })),
      },
      {
        Sid: 'DescribeAccountSecrets',
        Effect: 'Allow',
        Action: ['secretsmanager:DescribeSecret'],
        Resource: ['us-east-1', 'eu-west-2'].map((r) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:secretsmanager:${r}:\${AWS::AccountId}:secret:pipeline-builder/*` })),
      },
      {
        Sid: 'ReadRegistryPullCredential',
        Effect: 'Allow',
        Action: ['secretsmanager:GetSecretValue'],
        Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:${RegistryCredentialSecretName}-??????' }],
      },
      {
        Sid: 'WriteDeployLogs',
        Effect: 'Allow',
        Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        Resource: [{ 'Fn::Sub': `arn:\${AWS::Partition}:logs:\${AWS::Region}:\${AWS::AccountId}:log-group:${deployLogGroupName('${RunnerId}')}:*` }],
      },
    ]);
  });

  it('the deploy role never gets iam:*, a CloudFormation write, a wildcard action or a "*" resource', () => {
    for (const regions of [['us-east-1'], ['us-east-1', 'eu-west-2', 'ap-southeast-2']]) {
      const sts = deployStatements(deployTpl(regions));
      for (const st of sts) {
        expect(st.Effect).toBe('Allow');
        for (const a of actionsOf(st)) {
          expect(a).not.toMatch(/^iam:/);
          expect(a).not.toMatch(/^cloudformation:/);
          expect(a).not.toMatch(/\*/);
          expect(a).not.toMatch(/^kms:/);
        }
        for (const r of subs(st)) expect(r).not.toBe('*');
      }
      const assume = sts.find((s) => s.Sid === 'AssumeCdkBootstrapRoles')!;
      expect(subs(assume)).toHaveLength(regions.length * 4);
      for (const r of subs(assume)) {
        expect(r).toMatch(/^arn:\$\{AWS::Partition\}:iam::\$\{AWS::AccountId\}:role\/cdk-\$\{CdkQualifier\}-(deploy|file-publishing|image-publishing|lookup)-role-\$\{AWS::AccountId\}-([a-z0-9-]+)$/);
        expect(regions).toContain(/-([a-z]{2}-[a-z]+-\d)$/.exec(r)![1]);
      }
      // No other statement can reach a role.
      for (const st of sts.filter((s) => s !== assume)) expect(actionsOf(st)).not.toContain('sts:AssumeRole');
    }
  });

  it('the runner role gets only StartBuild / BatchGetBuilds / StopBuild / ListBuildsForProject on its own deploy project, and only with UseDeploy', () => {
    const tpl = deployTpl();
    const always = [
      'FindPipelineByTag', 'PipelineActions', 'ListSourceConnections', 'ReadSourceConnections', 'DescribeGitHubTokenSecrets', 'ReadGitHubTokenSecrets',
      'InspectBuild', 'PassCodeConnectionToInspectBuild', 'PassCodeStarConnectionToInspectBuild', 'ReadInspectResults',
    ];
    expect(runnerStatementsWhen(tpl, false).map((s) => s.Sid)).toEqual(always);
    const on = runnerStatementsWhen(tpl, true);
    expect(on.map((s) => s.Sid)).toEqual([...always, 'DeployBuild']);
    expect(on[always.length]).toEqual({
      Sid: 'DeployBuild',
      Effect: 'Allow',
      Action: [...RUNNER_DEPLOY_BUILD_ACTIONS],
      Resource: [{ 'Fn::Sub': `arn:\${AWS::Partition}:codebuild:\${AWS::Region}:\${AWS::AccountId}:project/${deployProjectName('${RunnerId}')}` }],
    });
    expect(RUNNER_DEPLOY_BUILD_ACTIONS).toEqual(['codebuild:StartBuild', 'codebuild:BatchGetBuilds', 'codebuild:StopBuild', 'codebuild:ListBuildsForProject']);
    // The runner never passes a role, never touches IAM or CloudFormation, and of
    // Secrets Manager only describes and reads the GitHub token secrets.
    for (const st of on) {
      for (const a of actionsOf(st)) {
        expect(a).not.toMatch(/^(iam|cloudformation|kms):/);
        if (a.startsWith('secretsmanager:')) {
          expect([['DescribeGitHubTokenSecrets', 'secretsmanager:DescribeSecret'], ['ReadGitHubTokenSecrets', 'secretsmanager:GetSecretValue']]).toContainEqual([st.Sid, a]);
        }
      }
    }
  });

  it('the grant key: only the RunnerRole may Encrypt and only the DeployRole may Decrypt, both under the grant encryption context', () => {
    const key = base().Resources.DeployGrantKey.Properties;
    expect(key.EnableKeyRotation).toBe(true);
    expect(key.KeySpec ?? 'SYMMETRIC_DEFAULT').toBe('SYMMETRIC_DEFAULT');
    const sts: Json[] = key.KeyPolicy.Statement;
    // The fixed pairs are matched by value; the request id (a different value per
    // request) must be PRESENT, and no other context key is allowed. KMS then
    // binds each ciphertext to its request: a decrypt under another request's
    // context fails.
    const context = deployGrantEncryptionContext('X', 'REQ');
    const fixed = Object.fromEntries(Object.entries(context).filter(([k]) => k !== 'requestId').map(([k, v]) => [
      `kms:EncryptionContext:${k}`, k === 'runnerId' ? { Ref: 'RunnerId' } : v,
    ]));
    const ctx = {
      'StringEquals': fixed,
      'Null': { 'kms:EncryptionContext:requestId': 'false' },
      'ForAllValues:StringEquals': { 'kms:EncryptionContextKeys': [...DEPLOY_GRANT_KMS_CONTEXT_KEYS] },
    };
    expect(Object.keys(context).sort()).toEqual([...DEPLOY_GRANT_KMS_CONTEXT_KEYS].sort());
    const runner = sts.find((s) => s.Sid === 'RunnerEncryptsGrants')!;
    expect(runner).toEqual({
      Sid: 'RunnerEncryptsGrants',
      Effect: 'Allow',
      Principal: { AWS: { 'Fn::GetAtt': ['RunnerRole', 'Arn'] } },
      Action: 'kms:Encrypt',
      Resource: '*',
      Condition: ctx,
    });
    const job = sts.find((s) => s.Sid === 'DeployJobDecryptsGrants')!;
    expect(job).toEqual({
      Sid: 'DeployJobDecryptsGrants',
      Effect: 'Allow',
      Principal: { AWS: { 'Fn::GetAtt': ['DeployRole', 'Arn'] } },
      Action: 'kms:Decrypt',
      Resource: '*',
      Condition: ctx,
    });
    // Nobody else — not the account root, so no IAM policy can grant either — may use the key's data plane or grant it.
    const DATA = /^kms:(Encrypt|Decrypt|ReEncrypt|GenerateDataKey|CreateGrant|\*)/;
    for (const st of sts.filter((s) => s !== runner && s !== job)) {
      for (const a of actionsOf(st)) expect(a).not.toMatch(DATA);
    }
    const admin = sts.find((s) => s.Sid === 'KeyAdministration')!;
    expect(admin.Principal).toEqual({ AWS: { 'Fn::Sub': 'arn:${AWS::Partition}:iam::${AWS::AccountId}:root' } });
    expect(actionsOf(admin)).toContain('kms:PutKeyPolicy');
    expect(sts).toHaveLength(3);
  });

  it('the runner Lambda learns the project, pull host, credential and key from the stack only', () => {
    const v = base().Resources.RunnerFunction.Properties.Environment.Variables;
    expect(v.DEPLOY_ENABLED).toEqual({ Ref: 'EnableDeploy' });
    expect(v.DEPLOY_PROJECT_NAME).toEqual({ 'Fn::If': ['UseDeploy', { 'Fn::Sub': deployProjectName('${RunnerId}') }, ''] });
    expect(v.REGISTRY_PULL_HOST).toEqual({ Ref: 'RegistryPullHost' });
    expect(v.REGISTRY_CREDENTIAL_SECRET).toEqual({ Ref: 'RegistryCredentialSecretName' });
    expect(v.DEPLOY_GRANT_KEY_ARN).toEqual({ 'Fn::If': ['UseDeploy', { 'Fn::GetAtt': ['DeployGrantKey', 'Arn'] }, ''] });
  });

  it('the runner sends exactly the CodeBuild and KMS commands its role / the key policy allow', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lambda', 'runner-deploy.ts'), 'utf-8');
    const used = [...new Set([...src.matchAll(/new (\w+)Command\(/g)].map((m) => m[1]!))].sort();
    const codebuild = used.filter((n) => n !== 'Encrypt' && n !== 'GetResources').map((n) => `codebuild:${n}`).sort();
    expect(codebuild).toEqual([...RUNNER_DEPLOY_BUILD_ACTIONS].sort());
    expect(used).toContain('Encrypt');
    expect(used).not.toContain('Decrypt');
  });
});

describe('accountStackParameters: deploys', () => {
  const common = { regions: ['us-east-1'], prefixes: ['a-'], runnerId: 'r', orgId: 'org-1', platformBaseUrl: 'https://p', version: 'v' };

  it('EnableDeploy is always explicit, so a re-run without --enable-deploy turns deploys off', () => {
    const p = accountStackParameters(common);
    expect(p).toContain('EnableDeploy=false');
    expect(p.some((x) => /^(RegistryPullHost|RegistryCredentialSecretName|DeployTimeoutMinutes)=/.test(x))).toBe(false);
  });

  it('with deploy: every deploy parameter, explicit (an omitted one would keep the stack\'s old value)', () => {
    const p = accountStackParameters({
      ...common,
      deploy: { registryPullHost: 'registry.example.com', registryCredentialSecretName: 'pipeline-builder/org-1/registry-push' },
    });
    expect(p).toEqual(expect.arrayContaining([
      'EnableDeploy=true', 'RegistryPullHost=registry.example.com', 'RegistryCredentialSecretName=pipeline-builder/org-1/registry-push',
      `CdkQualifier=${DEFAULT_CDK_QUALIFIER}`, `DeployTimeoutMinutes=${DEPLOY_BUILD_TIMEOUT_MINUTES.default}`, 'DeployConcurrency=2', 'PermissionsBoundaryArn=',
    ]));
    const custom = accountStackParameters({
      ...common,
      deploy: {
        registryPullHost: 'r:8443',
        registryCredentialSecretName: 's',
        cdkQualifier: 'abc123',
        timeoutMinutes: 90,
        concurrency: 3,
      },
      permissionsBoundaryArn: 'arn:aws:iam::123456789012:policy/boundary',
    });
    expect(custom).toEqual(expect.arrayContaining([
      'CdkQualifier=abc123', 'DeployTimeoutMinutes=90', 'DeployConcurrency=3', 'PermissionsBoundaryArn=arn:aws:iam::123456789012:policy/boundary',
    ]));
    const declared = Object.keys(base().Parameters);
    for (const k of custom.map((kv) => kv.split('=')[0])) expect(declared).toContain(k);
  });
});

describe('buildAccountTemplate: the inspect build', () => {
  it('fills in the inspect buildspec, which the raw template leaves as a placeholder that fails', async () => {
    const { inspectBuildspec, INSPECT_BUILDSPEC_PLACEHOLDER } = await import('../src/utils/inspect-buildspec.js');
    expect(base().Resources.InspectProject.Properties.Source.BuildSpec).toBe(INSPECT_BUILDSPEC_PLACEHOLDER);
    const tpl = buildAccountTemplate({ regions: ['us-east-1'], prefixes: ['acme-'] });
    expect(tpl.Resources.InspectProject.Properties.Source.BuildSpec).toBe(inspectBuildspec());
  });

  it('tells the runner where the inspect build and its results are', () => {
    const env = base().Resources.RunnerFunction.Properties.Environment.Variables;
    expect(env.INSPECT_PROJECT_NAME).toEqual({ 'Fn::Sub': 'pipeline-builder-inspect-${RunnerId}' });
    expect(env.INSPECT_RESULTS_BUCKET).toEqual({ Ref: 'InspectResultsBucket' });
  });

  it('a wide install outgrows the 51,200 bytes `cloudformation deploy` takes inline — why setup-account uploads it — but not S3\'s 1 MB', () => {
    const regions = ['us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'eu-west-1', 'eu-west-2', 'eu-central-1', 'ap-southeast-2'];
    const tpl = buildAccountTemplate({ regions, prefixes: ['acme-', 'beta-', 'gamma-'], apiGateway: true, allowIps: ['10.0.0.0/8'] });
    const bytes = Buffer.byteLength(JSON.stringify(tpl));
    expect(bytes).toBeGreaterThan(51_200);
    expect(bytes).toBeLessThan(1_000_000);
  });
});
