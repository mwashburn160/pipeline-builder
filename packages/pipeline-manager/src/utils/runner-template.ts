// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner stack, completed for one install: `src/templates/runner-stack.json`
 * is deployable on its own for one region and one prefix, but a runner may be
 * allowlisted for several regions and several pipeline-name prefixes — a cross
 * product CloudFormation cannot express. {@link buildRunnerTemplate} fills the
 * `PipelineActions` statement with exactly one ARN per (region, prefix), so the
 * role can act on nothing else, and keys the API Gateway deployment to the IP
 * allowlist (the API's WAFv2 rate limit is plain parameters, EnableWaf and
 * WafRateLimit). The opt-in deploy half (EnableDeploy) gets the same treatment:
 * its role may assume the CDK bootstrap roles, read the bootstrap version and
 * describe secrets of exactly the allowlisted regions. So do the source actions
 * (list_sources / check_source): GetConnection / GetHost on the allowlisted
 * regions' connections and hosts, and DescribeSecret on their GitHub token
 * secrets only ({@link runnerSourceResources}). The inspect build's buildspec
 * is filled in from `inspect-buildspec.ts` (the raw template carries a
 * placeholder that fails, so the stack still deploys on its own).
 * {@link runnerStackParameters} is the matching parameter set. Pure
 * functions: the CLI writes the result to a temp file.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEPLOY_BUILD_TIMEOUT_MINUTES } from '@pipeline-builder/api-core/pipeline-runners';
import { inspectBuildspec } from './inspect-buildspec.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** The CodePipeline actions the runner handler calls — exactly these, nothing else on CodePipeline. */
export const RUNNER_PIPELINE_ACTIONS: readonly string[] = [
  'codepipeline:StartPipelineExecution',
  'codepipeline:StopPipelineExecution',
  'codepipeline:GetPipelineExecution',
  'codepipeline:ListTagsForResource',
];

/** What the runner calls on its own deploy project (RunnerRole `DeployBuild`, UseDeploy only) — exactly these. */
export const RUNNER_DEPLOY_BUILD_ACTIONS: readonly string[] = [
  'codebuild:StartBuild',
  'codebuild:BatchGetBuilds',
  'codebuild:StopBuild',
  'codebuild:ListBuildsForProject',
];

/**
 * The runner's CodeConnections LIST calls (RunnerRole `ListSourceConnections`):
 * AWS supports no resource scoping for these, so they are on `*` — read-only,
 * names and states. Both service prefixes: CodeConnections answers to either.
 */
export const RUNNER_SOURCE_LIST_ACTIONS: readonly string[] = [
  'codeconnections:ListConnections',
  'codeconnections:ListHosts',
  'codestar-connections:ListConnections',
  'codestar-connections:ListHosts',
];

/** The runner's per-resource CodeConnections reads (RunnerRole `ReadSourceConnections`), on the allowlisted regions only. */
export const RUNNER_SOURCE_READ_ACTIONS: readonly string[] = [
  'codeconnections:GetConnection',
  'codeconnections:GetHost',
  'codestar-connections:GetConnection',
  'codestar-connections:GetHost',
];

/** The CDK bootstrap roles the deploy job may assume: `cdk-<qualifier>-<kind>-role-<account>-<region>`. */
export const CDK_BOOTSTRAP_ROLE_KINDS: readonly string[] = ['deploy', 'file-publishing', 'image-publishing', 'lookup'];

/** CDK's default bootstrap qualifier (runner-stack.json's CdkQualifier default). */
export const DEFAULT_CDK_QUALIFIER = 'hnb659fds';

/** The deploy project's default ConcurrentBuildLimit (runner-stack.json's DeployConcurrency). */
export const DEFAULT_DEPLOY_CONCURRENCY = 2;

/**
 * The longest deploy build timeout a runner accepts (runner-stack.json's
 * DeployTimeoutMinutes MaxValue, setup-runner --deploy-timeout): api-core's
 * DEPLOY_BUILD_TIMEOUT_MINUTES.max, the platform's deploy deadline
 * (RUNNER_DEPLOY_DEADLINE_MINUTES, default 120). A longer build would only be
 * cancelled by the platform first and fail DEPLOY_TIMED_OUT.
 */
export const DEPLOY_TIMEOUT_MAX_MINUTES: number = DEPLOY_BUILD_TIMEOUT_MINUTES.max;

/** Where the deploy job writes its result for the buildspec's post_build to export (runner-stack.json's buildspec). */
export const DEPLOY_RESULT_FILE = '/tmp/pb-deploy-result.env';

/** The deploy role's per-region statements, filled with one resource per allowlisted region. */
function deployRoleResources(regions: string[]): Record<string, Array<{ 'Fn::Sub': string }>> {
  const arn = (service: string, region: string, rest: string) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:${service}:${region}:\${AWS::AccountId}:${rest}` });
  return {
    AssumeCdkBootstrapRoles: regions.flatMap((r) => CDK_BOOTSTRAP_ROLE_KINDS.map((k) => ({
      'Fn::Sub': `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/cdk-\${CdkQualifier}-${k}-role-\${AWS::AccountId}-${r}`,
    }))),
    ReadCdkBootstrapVersion: regions.map((r) => arn('ssm', r, 'parameter/cdk-bootstrap/${CdkQualifier}/version')),
    DescribeAccountSecrets: regions.map((r) => arn('secretsmanager', r, 'secret:pipeline-builder/*')),
  };
}

/**
 * The GitHub token secrets' ARN leaves: the org default `github-token` — bare,
 * as a lookup of a secret that doesn't exist is authorized (so it answers "not
 * found", not "access denied"), and with the 6-character suffix AWS appends to
 * every secret ARN — and any owner's `github-token/<owner>`. Not
 * `github-token*`, which also matched unrelated secrets such as
 * `github-tokens-backup`.
 */
const GITHUB_TOKEN_SECRET_LEAVES = ['github-token', 'github-token-??????', 'github-token/*'];

/**
 * The runner role's per-region source statements: its own account's
 * connections and hosts (both service prefixes), and the GitHub token secrets
 * of any org (`pipeline-builder/<org>/github-token[/<owner>]`, nothing else) — described for
 * list_sources / check_source, their value read for inspect_repository. The
 * stack does not know its org; the signed claim names the one looked up.
 */
export function runnerSourceResources(regions: string[]): Record<string, Array<{ 'Fn::Sub': string }>> {
  const arn = (service: string, region: string, rest: string) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:${service}:${region}:\${AWS::AccountId}:${rest}` });
  return {
    ReadSourceConnections: regions.flatMap((r) => ['codeconnections', 'codestar-connections'].flatMap((svc) => [arn(svc, r, 'connection/*'), arn(svc, r, 'host/*')])),
    DescribeGitHubTokenSecrets: regions.flatMap((r) => GITHUB_TOKEN_SECRET_LEAVES.map((leaf) => arn('secretsmanager', r, `secret:pipeline-builder/*/${leaf}`))),
    ReadGitHubTokenSecrets: regions.flatMap((r) => GITHUB_TOKEN_SECRET_LEAVES.map((leaf) => arn('secretsmanager', r, `secret:pipeline-builder/*/${leaf}`))),
  };
}

export interface RunnerTemplateOptions {
  regions: string[];
  /** Pipeline-name prefixes; `['*']` = every pipeline in those regions (the CLI requires --yes). */
  prefixes: string[];
  apiGateway?: boolean;
  /** With apiGateway: the source CIDRs its resource policy admits. */
  allowIps?: string[];
  /** With apiGateway: attach the WAFv2 rate limit (default true; `false` = --no-waf). */
  waf?: boolean;
  /** With apiGateway + waf: requests per 5 minutes per source IP (omitted = {@link DEFAULT_WAF_RATE_LIMIT}, always passed explicitly). */
  wafRateLimit?: number;
}

/**
 * The WAF rate-based rule's default: requests one source IP may send in any
 * 5-minute window (keep in sync with runner-stack.json's WafRateLimit). The
 * platform sends a runner a few requests per run plus a status read every 15 s
 * per watched execution, so 1000 (~3.3 rps sustained) leaves room for a busy org
 * while sitting under the stage throttle (5 rps = 1500 per 5 minutes).
 */
export const DEFAULT_WAF_RATE_LIMIT = 1000;
/** WAFv2's bounds for a rate-based rule's limit. */
export const WAF_RATE_LIMIT_MIN = 10;
export const WAF_RATE_LIMIT_MAX = 2_000_000_000;

export interface RunnerStackParamsInput extends RunnerTemplateOptions {
  /** The registered runner's id — always set: a runner is registered before its stack is deployed. */
  runnerId: string;
  platformBaseUrl: string;
  allowIps?: string[];
  version: string;
  /** `--enable-deploy`: the deploy parameters (omitted = EnableDeploy=false, always passed explicitly). */
  deploy?: RunnerDeployParams;
}

/** The deploy half of the runner stack's parameters. */
export interface RunnerDeployParams {
  /** The platform registry host (`host` or `host:port`) the build pulls system/cdk-synth from. */
  registryPullHost: string;
  /** `pipeline-builder/<orgId>/registry-push`. */
  registryCredentialSecretName: string;
  cdkQualifier?: string;
  timeoutMinutes?: number;
  concurrency?: number;
  /** '' / omitted = no permissions boundary. */
  permissionsBoundaryArn?: string;
}

/** The stack tag that carries the runner's label (display only: the stack is named by the runner id, api-core `runnerStackName`). */
export const RUNNER_LABEL_TAG = 'pb.runner-label';

/** Name suffix on the role/function/API/log group (`pipeline-builder-runner-<runnerId>`). */
export function runnerNameSuffix(runnerId: string): string {
  return `-${runnerId}`;
}

/** The CFN-managed function name for a runner (keep in sync with runner-stack.json). */
export function runnerFunctionName(runnerId: string): string {
  return `pipeline-builder-runner${runnerNameSuffix(runnerId)}`;
}

/** One `Fn::Sub` ARN per (region, prefix). A `*` prefix grants the region's every pipeline. */
export function pipelineActionResources(regions: string[], prefixes: string[]): Array<{ 'Fn::Sub': string }> {
  if (regions.length === 0) throw new Error('At least one region is required');
  if (prefixes.length === 0) throw new Error('At least one pipeline prefix is required');
  const all = prefixes.includes('*');
  const out: Array<{ 'Fn::Sub': string }> = [];
  for (const region of regions) {
    for (const prefix of all ? ['*'] : prefixes) {
      const name = prefix === '*' ? '*' : `${prefix}*`;
      out.push({ 'Fn::Sub': `arn:\${AWS::Partition}:codepipeline:${region}:\${AWS::AccountId}:${name}` });
    }
  }
  return out;
}

/** Load the base template (src/templates in tests, dist/templates once built). */
export function loadRunnerBaseTemplate(): Record<string, any> {
  return JSON.parse(readFileSync(path.join(__dirname, '../templates/runner-stack.json'), 'utf-8'));
}

/** The runner template for this install: the base with PipelineActions scoped to regions x prefixes. */
export function buildRunnerTemplate(opts: RunnerTemplateOptions, base: Record<string, any> = loadRunnerBaseTemplate()): Record<string, any> {
  const tpl = JSON.parse(JSON.stringify(base)) as Record<string, any>;
  const statements = tpl.Resources.RunnerRole.Properties.Policies[0].PolicyDocument.Statement as Array<Record<string, any>>;
  const actions = statements.find((s) => s.Sid === 'PipelineActions');
  if (!actions) throw new Error('runner-stack.json has no PipelineActions statement');
  actions.Action = [...RUNNER_PIPELINE_ACTIONS];
  actions.Resource = pipelineActionResources(opts.regions, opts.prefixes);
  for (const [sid, resources] of Object.entries(runnerSourceResources(opts.regions))) {
    const st = statements.find((s) => s.Sid === sid);
    if (!st) throw new Error(`runner-stack.json's RunnerRole has no ${sid} statement`);
    st.Resource = resources;
  }
  const listSources = statements.find((s) => s.Sid === 'ListSourceConnections');
  if (!listSources) throw new Error('runner-stack.json has no ListSourceConnections statement');
  listSources.Action = [...RUNNER_SOURCE_LIST_ACTIONS];
  statements.find((s) => s.Sid === 'ReadSourceConnections')!.Action = [...RUNNER_SOURCE_READ_ACTIONS];
  const deployBuild = statements.find((s) => s['Fn::If']?.[1]?.Sid === 'DeployBuild');
  if (!deployBuild) throw new Error('runner-stack.json has no DeployBuild statement');
  deployBuild['Fn::If'][1].Action = [...RUNNER_DEPLOY_BUILD_ACTIONS];
  // The deploy job's role: the CDK bootstrap roles, bootstrap version and secrets
  // of exactly the allowlisted regions (a cross product CloudFormation cannot express).
  const deployStatements = tpl.Resources.DeployRole.Properties.Policies[0].PolicyDocument.Statement as Array<Record<string, any>>;
  for (const [sid, resources] of Object.entries(deployRoleResources(opts.regions))) {
    const st = deployStatements.find((s) => s.Sid === sid);
    if (!st) throw new Error(`runner-stack.json's DeployRole has no ${sid} statement`);
    st.Resource = resources;
  }
  // The inspect build's collector reads the analyzer's own file list (api-core): rendered here, never copied.
  const inspect = tpl.Resources.InspectProject;
  if (!inspect) throw new Error('runner-stack.json has no InspectProject');
  inspect.Properties.Source.BuildSpec = inspectBuildspec();
  if (opts.apiGateway) keyApiDeployment(tpl, opts.allowIps ?? []);
  return tpl;
}

/**
 * A REST API's resource policy takes effect only once the API is DEPLOYED, and
 * CloudFormation creates an `AWS::ApiGateway::Deployment` only when its logical
 * id is new. So the deployment is renamed after a hash of the allowlist: a
 * changed `--allow-ip` gets a new deployment (and the stage moves to it) instead
 * of an updated policy that never applies.
 */
function keyApiDeployment(tpl: Record<string, any>, allowIps: string[]): void {
  const hash = createHash('sha256').update([...allowIps].sort().join(',')).digest('hex').slice(0, 12);
  const id = `RunnerApiDeployment${hash}`;
  const resources = tpl.Resources as Record<string, any>;
  resources[id] = resources.RunnerApiDeployment;
  delete resources.RunnerApiDeployment;
  resources.RunnerApiStage.Properties.DeploymentId = { Ref: id };
}

/** `--parameter-overrides` for `aws cloudformation deploy` (Key=Value strings). */
export function runnerStackParameters(p: RunnerStackParamsInput): string[] {
  const params: Record<string, string> = {
    RunnerId: p.runnerId,
    PlatformBaseUrl: p.platformBaseUrl,
    EntryPoint: p.apiGateway ? 'api-gateway' : 'function-url',
    AllowedRegions: p.regions.join(','),
    AllowedPipelinePrefixes: p.prefixes.includes('*') ? '*' : p.prefixes.join(','),
    PipelinePrefix: p.prefixes.includes('*') ? '' : p.prefixes[0]!,
    NameSuffix: runnerNameSuffix(p.runnerId),
    PipelineManagerVersion: p.version,
  };
  if (p.apiGateway && p.allowIps && p.allowIps.length > 0) params.AllowedIps = p.allowIps.join(',');
  if (p.apiGateway) {
    const waf = p.waf !== false;
    params.EnableWaf = waf ? 'true' : 'false';
    // Always explicit: `aws cloudformation deploy` keeps an existing stack's value
    // for an omitted parameter, so "omitted" would mean "whatever was set last",
    // not the template default.
    if (waf) params.WafRateLimit = String(p.wafRateLimit ?? DEFAULT_WAF_RATE_LIMIT);
  }
  // Explicit for the same reason: a re-run without --enable-deploy turns deploys OFF
  // (and removes the deploy project, role, log group and key) rather than keeping them.
  params.EnableDeploy = p.deploy ? 'true' : 'false';
  if (p.deploy) {
    params.RegistryPullHost = p.deploy.registryPullHost;
    params.RegistryCredentialSecretName = p.deploy.registryCredentialSecretName;
    params.CdkQualifier = p.deploy.cdkQualifier ?? DEFAULT_CDK_QUALIFIER;
    params.DeployTimeoutMinutes = String(p.deploy.timeoutMinutes ?? DEPLOY_BUILD_TIMEOUT_MINUTES.default);
    params.DeployConcurrency = String(p.deploy.concurrency ?? DEFAULT_DEPLOY_CONCURRENCY);
    params.DeployPermissionsBoundaryArn = p.deploy.permissionsBoundaryArn ?? '';
  }
  return Object.entries(params).map(([k, v]) => `${k}=${v}`);
}
