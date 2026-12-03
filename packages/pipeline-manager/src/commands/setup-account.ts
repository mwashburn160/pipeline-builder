// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra setup-account` / `infra remove-account` — the ACCOUNT CONNECTOR: one
 * CloudFormation stack per (AWS account, organization) holding every
 * Pipeline Builder part the account needs, set up and updated by ONE command.
 *
 *  - RUNNER (default; --no-runner drops it): a Lambda that starts and stops this
 *    account's pipelines on requests the platform SIGNS with the owning
 *    organization's runner signing key and POSTs to its Function URL (or an
 *    IP-allowlisted API Gateway); it verifies them against
 *    `<platform>/api/pipelines/runner/runners/<connectorId>/jwks.json`. --deploy
 *    adds the deploy CodeBuild project; the inspect CodeBuild project and results
 *    bucket are always there.
 *  - REPORTING (default; --no-reporting drops it): an EventBridge rule filtered to
 *    the allowlisted pipeline-name prefixes feeding an encrypted SQS queue (+
 *    dead-letter queue) and the events Lambda that forwards CodePipeline state
 *    changes to the platform. Each extra --regions region gets a small FORWARDER
 *    stack sending its events to the home region's bus; a region dropped from
 *    --regions gets its forwarder deleted.
 *  - KEY RENEWAL: a scheduled Lambda rotating the organization's platform
 *    credentials stored in the home region — every one `store-token` stores
 *    (platform, reporting-ingest, registry-push, pipeline-registry-write),
 *    whichever exist.
 *
 * IDENTITY. A connector with a runner is REGISTERED first: its platform id is
 * the connector id (every signed request's `aud`, the stack's RunnerId, the
 * name suffix of every resource) and never changes; its NAME is free text the
 * dashboard edits (--name sets it; default `<account id> · <home region>`). A
 * reporting-only connector is not registered: its stack and names carry the
 * organization id. One connector per AWS account per organization: an update
 * finds this organization's connector among the account's stacks (scanned in
 * every enabled region) — or `--account <id or name>` names it.
 *
 * The template outgrows CloudFormation's 51,200-byte inline limit, so it is
 * uploaded to the home region's CDK bootstrap bucket (--bootstrap creates it).
 * A stack policy, set before every update, refuses replacing the runner's
 * endpoint, the deploy grant key or the reporting queues, and deleting a part
 * that stays enabled. After every update the endpoint is re-registered (PATCH)
 * or test-pinged, so the platform learns the connector's capabilities at once.
 *
 * remove-account: revoke the connector on the platform FIRST (step-up), revoke
 * the reporting key, delete the forwarders and the home stack, and list what is
 * deliberately kept. The endpoint URL is a secret: sent to the platform, never printed.
 */

import { execFile, execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import * as os from 'os';
import path from 'path';
import {
  CloudFormationClient, DeleteStackCommand, DescribeStacksCommand, ListStackResourcesCommand, ListStacksCommand, SetStackPolicyCommand, type Stack, type StackStatus,
  waitUntilStackDeleteComplete,
} from '@aws-sdk/client-cloudformation';
import { LambdaClient, UpdateFunctionCodeCommand, waitUntilFunctionUpdatedV2 } from '@aws-sdk/client-lambda';
import { DescribeSecretCommand, GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import {
  AWS_REGION_PATTERN, cdkBootstrapCommand, DEPLOY_BUILD_TIMEOUT_MINUTES, MIN_CDK_BOOTSTRAP_VERSION, normalizeRunnerLabel, PIPELINE_PREFIX_PATTERN, registryPullCredentialCommand, reportingStackName,
  RUNNER_ERRORS, runnerJwksPath, runnerLabelError, RUNNER_STACK_PREFIX, runnerStackName,
  type RunnerErrorCode, type RunnerHealth, type RunnerOutcome, type RunnerSigningKeyDto, type RunnersUnavailableReason, type RunnerStatus,
} from '@pipeline-builder/api-core/pipeline-runners';
import { Command } from 'commander';
import { buildBootstrapCommand } from './bootstrap.js';
import { buildStepUpProvider, chooseStepUp, STORE_TOKEN_SCOPES } from './store-token.js';
import { APP_VERSION, cliEnv } from '../config/cli.constants.js';
import {
  accountStackParameters, accountStackPolicy, buildAccountTemplate, restrictStackPolicy, buildForwarderTemplate, CDK_BOOTSTRAP_ROLE_KINDS, connectorNameSuffix,
  DEFAULT_CDK_QUALIFIER, DEFAULT_WAF_RATE_LIMIT, DEPLOY_CONCURRENCY, DEPLOY_TIMEOUT_MAX_MINUTES, forwarderStackName, pipelineActionResources,
  reportingEventPattern, RUNNER_PIPELINE_ACTIONS, WAF_RATE_LIMIT_MAX, WAF_RATE_LIMIT_MIN,
} from '../utils/account-template.js';
import { auditLog } from '../utils/audit-log.js';
import { applyAwsProfile, resolveAwsRegion, resolveDeployRegion } from '../utils/aws-env.js';
import { readBootstrapVersion } from '../utils/cdk-bootstrap.js';
import { executeCdkShellCommand } from '../utils/cdk-utils.js';
import { createAuthenticatedClientAsync, printCommandHeader, printSslWarning, withProfileOption, withSslOptions } from '../utils/command-utils.js';
import { getApiConfig } from '../utils/config-loader.js';
import { ERROR_CODES, handleError, ValidationError } from '../utils/error-handler.js';
import { printInfo, printKeyValue, printSection, printSuccess, printWarning, setMachineOutput } from '../utils/output-utils.js';
import { ensurePlatformToken, scopeSecretLeaf } from '../utils/platform-secret.js';
import { registryOverrideFromBaseUrl } from '../utils/registry.js';
import { apiRefusal, extractListPage, unwrapData } from '../utils/response-utils.js';
import { resolveOrganizationId, revokeServiceAccountKey, STEP_UP_HEADER, type StepUpProvider } from '../utils/service-account.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const RUNNERS_ROUTE = '/api/pipelines/runners';
const SIGNING_KEY_ROUTE = `${RUNNERS_ROUTE}/signing-key`;
const RUNNERS_PANEL = 'Settings → Organization → Pipelines → Pipeline runners';

// ─── Plan (pure, offline) ────────────────────────────────────────────────────

export interface AccountPlanInput {
  /** `--name`: the connector's free-text name (a new connector: default `<account id> · <home region>`). */
  name?: string;
  /** `--account <id or name>`: the connector to update (default: this organization's connector in the account). */
  account?: string;
  /** `--region`: the home region (the stack's). */
  region: string;
  regions?: string;
  /** `--allowed-prefixes`. */
  allowedPrefixes?: string;
  /** commander's `--no-runner` (true unless given). */
  runner?: boolean;
  /** commander's `--no-reporting` (true unless given). */
  reporting?: boolean;
  /** `--dora`: DORA lead time in-account (reporting). */
  dora?: boolean;
  apiGateway?: boolean;
  allowIp?: string[];
  /** commander's `--no-waf` (true unless given). */
  waf?: boolean;
  /** `--waf-rate-limit <n>` as typed. */
  wafRateLimit?: string | number;
  /** `--generate-key`: create the org's signing key (step-up) when it has none. */
  generateKey?: boolean;
  /** `--default`: make this connector the organization's default (step-up) once it is set up. */
  default?: boolean;
  yes?: boolean;
  /** `--permissions-boundary`: an IAM permissions boundary for EVERY role. */
  permissionsBoundary?: string;
  /** `--bootstrap`: `cdk bootstrap` the home region (the template bucket) and, with --deploy, every allowlisted region that needs it. */
  bootstrap?: boolean;
  /** `--deploy` and its options (each needs it). */
  deploy?: boolean;
  requireBootstrap?: boolean;
  cdkQualifier?: string;
  deployTimeout?: string | number;
  deployConcurrency?: string | number;
  registryPullHost?: string;
}

/** The deploy half of a plan (`--deploy`). */
export interface RunnerDeployPlan {
  qualifier: string;
  timeoutMinutes: number;
  concurrency: number;
  requireBootstrap: boolean;
  bootstrap: boolean;
  registryPullHost?: string;
}

const QUALIFIER_RE = /^[A-Za-z0-9]{1,10}$/;
const BOUNDARY_RE = /^arn:[a-z-]+:iam::\d{12}:policy\/.+$/;
const PULL_HOST_RE = /^[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;

export interface AccountPlan {
  /** The typed name (trimmed), or undefined = keep / default. */
  name?: string;
  /** `--account`: the connector to update, by id or name. */
  account?: string;
  /** Where the stack lives (the home region). */
  region: string;
  /** Where the runner may act and reporting covers. */
  regions: string[];
  /**
   * The regions the account scan MUST cover (the home region, then every
   * --regions region): listed first, and an unreadable one fails the scan.
   */
  scanRegions: string[];
  /** Explicit prefixes, or undefined = derive from the org's registered pipeline names. */
  prefixes?: string[];
  runner: boolean;
  reporting: boolean;
  dora: boolean;
  apiGateway: boolean;
  allowIps: string[];
  waf: boolean;
  wafRateLimit: number;
  generateKey: boolean;
  /** --default: make the connector the org's default once it is set up. */
  makeDefault: boolean;
  /** --yes: confirms '*' prefixes and installing beside a parent organization's shared runner. */
  yes: boolean;
  /** '' = none. */
  permissionsBoundaryArn: string;
  /** --bootstrap. */
  bootstrap: boolean;
  /** The CDK bootstrap qualifier of the home region's template bucket (and the deploy regions'). */
  qualifier: string;
  deploy?: RunnerDeployPlan;
}

const IPV4_CIDR_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(3[0-2]|[12]?\d)$/;
const IPV6_CIDR_RE = /^[0-9a-fA-F:]{2,39}\/(12[0-8]|1[01]\d|[1-9]?\d)$/;

const csv = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Validate the flags into a plan. Throws ValidationError naming the flag. */
export function planAccount(input: AccountPlanInput): AccountPlan {
  let name: string | undefined;
  if (input.name !== undefined) {
    if (runnerLabelError(input.name)) throw new ValidationError(`--name ${runnerLabelError(input.name)!.replace(/^name /, '')}`, 'name');
    name = normalizeRunnerLabel(input.name);
  }
  if (!AWS_REGION_PATTERN.test(input.region)) throw new ValidationError(`--region "${input.region}" is not an AWS region`, 'region');
  const regions = input.regions ? csv(input.regions) : [input.region];
  if (regions.length === 0) throw new ValidationError('--regions needs at least one region', 'regions');
  for (const r of regions) if (!AWS_REGION_PATTERN.test(r)) throw new ValidationError(`--regions: "${r}" is not an AWS region`, 'regions');
  // The home region leads: it holds the stack, the reporting queue and the template bucket.
  const ordered = [input.region, ...regions.filter((r) => r !== input.region)];

  const runner = input.runner !== false;
  const reporting = input.reporting !== false;
  if (!runner && !reporting) throw new ValidationError('--no-runner and --no-reporting leave nothing to set up', 'runner');

  let prefixes: string[] | undefined;
  if (input.allowedPrefixes !== undefined) {
    prefixes = csv(input.allowedPrefixes);
    if (prefixes.length === 0) throw new ValidationError('--allowed-prefixes needs at least one prefix', 'allowed-prefixes');
    if (prefixes.includes('*')) {
      if (!input.yes) {
        throw new ValidationError(
          "--allowed-prefixes '*' lets the connector act on (and report) EVERY pipeline in the allowed regions — confirm with --yes", 'yes');
      }
      prefixes = ['*'];
    } else {
      for (const p of prefixes) if (p === '*' || !PIPELINE_PREFIX_PATTERN.test(p)) throw new ValidationError(`--allowed-prefixes "${p}" is not a valid CodePipeline name prefix`, 'allowed-prefixes');
    }
  }

  const allowIps = input.allowIp ?? [];
  const apiGateway = !!input.apiGateway;
  if (!runner) {
    const stray: Array<[string, unknown]> = [
      ['--api-gateway', apiGateway || undefined], ['--allow-ip', allowIps.length || undefined], ['--waf-rate-limit', input.wafRateLimit],
      ['--generate-key', input.generateKey || undefined], ['--deploy', input.deploy || undefined], ['--name', input.name], ['--account', input.account],
      ['--default', input.default || undefined],
    ];
    const s = stray.find(([, v]) => v !== undefined);
    if (s) throw new ValidationError(`${s[0]} needs the runner (it applies to a registered connector; drop --no-runner)`, 'runner');
  }
  if (apiGateway && allowIps.length === 0) throw new ValidationError('--api-gateway needs at least one --allow-ip <cidr> (the platform\'s egress IPs)', 'allow-ip');
  if (!apiGateway && allowIps.length > 0) throw new ValidationError('--allow-ip applies only with --api-gateway', 'allow-ip');
  for (const ip of allowIps) if (!IPV4_CIDR_RE.test(ip) && !IPV6_CIDR_RE.test(ip)) throw new ValidationError(`--allow-ip "${ip}" is not a CIDR`, 'allow-ip');

  const wafWanted = input.waf !== false;
  let wafRateLimit = DEFAULT_WAF_RATE_LIMIT;
  if (input.wafRateLimit !== undefined) {
    if (!apiGateway) throw new ValidationError('--waf-rate-limit applies only with --api-gateway (a Function URL has no WAF)', 'waf-rate-limit');
    if (!wafWanted) throw new ValidationError('--waf-rate-limit and --no-waf contradict each other', 'waf-rate-limit');
    const raw = String(input.wafRateLimit).trim();
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < WAF_RATE_LIMIT_MIN || n > WAF_RATE_LIMIT_MAX) {
      throw new ValidationError(`--waf-rate-limit "${input.wafRateLimit}" must be a whole number of requests per 5 minutes per IP, ${WAF_RATE_LIMIT_MIN}-${WAF_RATE_LIMIT_MAX}`, 'waf-rate-limit');
    }
    wafRateLimit = n;
  }
  const boundary = input.permissionsBoundary ?? '';
  if (boundary && !BOUNDARY_RE.test(boundary)) throw new ValidationError(`--permissions-boundary "${boundary}" is not an IAM policy ARN`, 'permissions-boundary');
  if (input.dora && !reporting) throw new ValidationError('--dora needs reporting (drop --no-reporting)', 'dora');
  const qualifier = input.cdkQualifier ?? DEFAULT_CDK_QUALIFIER;
  if (!QUALIFIER_RE.test(qualifier)) throw new ValidationError(`--cdk-qualifier "${qualifier}" must be 1-10 letters or digits (cdk bootstrap --qualifier)`, 'cdk-qualifier');
  const deploy = planDeploy(input, qualifier);

  return {
    ...(name !== undefined ? { name } : {}),
    ...(input.account !== undefined ? { account: input.account.trim() } : {}),
    region: input.region,
    regions: ordered,
    scanRegions: ordered,
    ...(prefixes ? { prefixes } : {}),
    runner,
    reporting,
    dora: !!input.dora,
    apiGateway,
    allowIps,
    waf: apiGateway && wafWanted,
    wafRateLimit,
    generateKey: !!input.generateKey,
    makeDefault: !!input.default,
    yes: !!input.yes,
    permissionsBoundaryArn: boundary,
    bootstrap: !!input.bootstrap,
    qualifier,
    ...(deploy ? { deploy } : {}),
  };
}

const wholeNumber = (raw: string | number | undefined, flag: string, min: number, max: number, fallback: number): number => {
  if (raw === undefined) return fallback;
  const t = String(raw).trim();
  const n = Number(t);
  if (!/^\d+$/.test(t) || n < min || n > max) throw new ValidationError(`${flag} "${raw}" must be a whole number, ${min}-${max}`, flag.slice(2));
  return n;
};

function planDeploy(input: AccountPlanInput, qualifier: string): RunnerDeployPlan | undefined {
  const given: Array<[string, unknown]> = [
    ['--require-bootstrap', input.requireBootstrap || undefined],
    ['--deploy-timeout', input.deployTimeout], ['--deploy-concurrency', input.deployConcurrency], ['--registry-pull-host', input.registryPullHost],
  ];
  if (!input.deploy) {
    const stray = given.find(([, v]) => v !== undefined);
    if (stray) throw new ValidationError(`${stray[0]} applies only with --deploy`, 'deploy');
    return undefined;
  }
  if (input.registryPullHost !== undefined && !PULL_HOST_RE.test(input.registryPullHost)) {
    throw new ValidationError(`--registry-pull-host "${input.registryPullHost}" must be a host or host:port`, 'registry-pull-host');
  }
  return {
    qualifier,
    timeoutMinutes: wholeNumber(input.deployTimeout, '--deploy-timeout', DEPLOY_BUILD_TIMEOUT_MINUTES.min, DEPLOY_TIMEOUT_MAX_MINUTES, DEPLOY_BUILD_TIMEOUT_MINUTES.default),
    concurrency: wholeNumber(input.deployConcurrency, '--deploy-concurrency', DEPLOY_CONCURRENCY.min, DEPLOY_CONCURRENCY.max, DEPLOY_CONCURRENCY.default),
    requireBootstrap: !!input.requireBootstrap,
    bootstrap: !!input.bootstrap,
    ...(input.registryPullHost !== undefined ? { registryPullHost: input.registryPullHost } : {}),
  };
}

/**
 * A DERIVED CodePipeline name, `<identity>-<project segment>-pipeline[-<8 hex>]`,
 * capturing the identity and how many slugs it has. Org slugs are
 * `[a-z][a-z0-9]{1,19}` (api-core ORG_SLUG_PATTERN — no hyphens), so an identity
 * is `<root>` or `<root>-<team>`, and the project segment (`[a-z0-9_]`) holds no
 * `-`: the name splits one way.
 */
const SLUG = '[a-z][a-z0-9]{1,19}';
const DERIVED_PIPELINE_NAME = new RegExp(`^(${SLUG}(?:-${SLUG})?)-[a-z0-9_]+-pipeline(?:-[0-9a-f]{8})?$`);

/**
 * The org's default pipeline-name prefix, from its registered pipeline names:
 * its pipeline ORGANIZATION IDENTITY + `-`.
 *  - A top-level org's runner gets `<root>-`, which every team identity
 *    (`<root>-<team>`) also starts with — so a runner the root SHARES with its
 *    teams admits their pipelines. No other root's names start with it (slugs
 *    hold no `-`: `acme-` never matches `acmecorp-…`).
 *  - A team's own runner gets `<root>-<team>-`: that team's pipelines only
 *    (`acme-front-` never matches `acme-frontend-…`).
 *
 * Only DERIVED names count. A custom name (`pipelineName` set by hand) says
 * nothing reliable about the org, so it is ignored — it can never widen the
 * prefix (a team's custom `acme-x-pipeline` does not turn its runner into the
 * root's). When names of a team and of its root both appear, the team's (more
 * specific) wins, for the same reason. Two different identities at the same
 * level cannot both be one org's: refused, asking for `--pipeline-prefix`.
 * Returns [] when no registered name is a derived one.
 */
export function prefixesFromPipelineNames(names: string[]): string[] {
  const identities = new Set<string>();
  for (const n of names) {
    const identity = DERIVED_PIPELINE_NAME.exec(n)?.[1];
    if (identity) identities.add(identity);
  }
  if (identities.size === 0) return [];
  const level = Math.max(...[...identities].map((i) => i.split('-').length));
  const candidates = [...identities].filter((i) => i.split('-').length === level).sort();
  if (candidates.length > 1) {
    throw new ValidationError(
      `Could not derive a pipeline-name prefix: your registered pipelines name more than one organization identity (${candidates.join(', ')}). `
      + 'Pass --allowed-prefixes <prefix>.', 'allowed-prefixes');
  }
  return [`${candidates[0]}-`];
}

/** The stack name and JWKS path before the runner id is known (dry run, help). */
const STACK_NAME_PATTERN = runnerStackName('<runnerId>');
const JWKS_PATH_PATTERN = runnerJwksPath('RUNNER_ID').replace('RUNNER_ID', '<runnerId>');

/** Where the account scan looks, as the dry run says it. */
const scanScope = (plan: AccountPlan): string =>
  `every enabled region of the account (EC2 DescribeRegions; ${plan.scanRegions.join(', ')} always)`;

/** The extra regions that get a reporting forwarder. */
const forwarderRegions = (plan: AccountPlan): string[] => (plan.reporting ? plan.regions.filter((r) => r !== plan.region) : []);

/** What a dry run prints. No call of any kind is made to build it. */
export function describePlan(plan: AccountPlan, bundleSha256?: string): Record<string, unknown> {
  const stackName = plan.runner ? STACK_NAME_PATTERN : reportingStackName('<orgId>');
  const steps = [
    ...(plan.runner ? [`list the account's connector stacks in ${scanScope(plan)}: one connector per AWS account per organization`] : []),
    ...(plan.deploy ? [
      `check the organization's registry-push secret (pipeline-builder/<orgId>/registry-push) in ${plan.region}: refused without it`,
      `check the CDK bootstrap (qualifier ${plan.deploy.qualifier}, version ${MIN_CDK_BOOTSTRAP_VERSION}+) in ${plan.regions.join(', ')}: `
        + (plan.deploy.bootstrap ? 'bootstrap the regions that need it' : plan.deploy.requireBootstrap ? 'refused when one is missing' : 'warned when one is missing'),
    ] : []),
    ...(plan.reporting ? [`check the organization's reporting-ingest secret (pipeline-builder/<orgId>/reporting-ingest) in ${plan.region}: refused without it`] : []),
    `find the CDK bootstrap bucket in ${plan.region} to upload the template to${plan.bootstrap ? ' (bootstrap the region if it has none)' : ''}`,
    ...(plan.runner ? [
      ...(plan.generateKey ? ['generate the organization\'s runner signing key if it has none (step-up)'] : []),
      'register a pending connector with the platform (step-up), or find this organization\'s connector in the account',
    ] : []),
    `set the stack policy, then deploy stack ${stackName}`,
    ...[plan.runner ? 'the runner' : null, plan.reporting ? 'the events handler' : null, 'the key renewal (when a credential exists)']
      .filter((x): x is string => x !== null).map((x) => `upload ${x}`),
    ...forwarderRegions(plan).map((r) => `deploy the reporting forwarder ${forwarderStackName('<suffix>')} in ${r}`),
    ...(plan.reporting ? ['delete the forwarders of regions no longer in --regions'] : []),
    ...(plan.runner ? [
      `read the ${plan.apiGateway ? 'API Gateway' : 'Function URL'} endpoint from the stack (never printed)`,
      'send the endpoint to the platform (step-up) — it pings the connector, and a pong makes it active — or test-ping it when unchanged',
      ...(plan.makeDefault ? ["make it the organization's default connector (step-up)"] : []),
    ] : []),
  ];
  return {
    stackName,
    ...(plan.name ? { name: plan.name } : plan.runner ? { name: '(kept, or <account id> · <home region> for a new connector)' } : {}),
    region: plan.region,
    regions: plan.regions,
    pipelinePrefixes: plan.prefixes ?? '(derived from your org\'s registered pipeline names at setup)',
    runner: plan.runner,
    reporting: plan.reporting ? { dora: plan.dora, eventPattern: plan.prefixes ? reportingEventPattern(plan.prefixes) : '(filtered to the derived prefixes)', forwarders: forwarderRegions(plan) } : false,
    permissionsBoundary: plan.permissionsBoundaryArn || '(none)',
    ...(plan.runner ? {
      entryPoint: plan.apiGateway ? 'api-gateway' : 'function-url',
      ...(plan.apiGateway ? { allowIps: plan.allowIps } : {}),
      ...(plan.apiGateway ? { waf: plan.waf ? { rateLimit: plan.wafRateLimit, per: '5 minutes per source IP', action: 'block' } : 'disabled (--no-waf)' } : {}),
      iam: {
        'tag:GetResources': '*',
        [RUNNER_PIPELINE_ACTIONS.join(', ')]: plan.prefixes
          ? pipelineActionResources(plan.regions, plan.prefixes).map((r) => r['Fn::Sub'])
          : '(one ARN per region x derived prefix)',
      },
      jwksUrl: `<platform>${JWKS_PATH_PATTERN}`,
    } : {}),
    ...(bundleSha256 ? { bundleSha256 } : {}),
    ...(plan.deploy ? { deploy: describeDeploy(plan, plan.deploy) } : {}),
    steps,
  };
}

/** The deploy half of a dry run: the project's settings and its role's exact IAM. */
function describeDeploy(plan: AccountPlan, d: RunnerDeployPlan): Record<string, unknown> {
  const sub = (s: string) => s.replace('${CdkQualifier}', d.qualifier);
  return {
    enabled: true,
    project: 'pipeline-builder-runner-deploy-<connectorId>',
    cdkQualifier: d.qualifier,
    timeoutMinutes: d.timeoutMinutes,
    concurrency: d.concurrency,
    registryPullHost: d.registryPullHost ?? '(the platform URL\'s host)',
    privileged: false,
    iam: {
      'sts:AssumeRole': plan.regions.flatMap((r) => CDK_BOOTSTRAP_ROLE_KINDS.map((k) => `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/cdk-${sub('${CdkQualifier}')}-${k}-role-\${AWS::AccountId}-${r}`)),
      'ssm:GetParameter': plan.regions.map((r) => `arn:\${AWS::Partition}:ssm:${r}:\${AWS::AccountId}:parameter/cdk-bootstrap/${d.qualifier}/version`),
      'secretsmanager:DescribeSecret': plan.regions.map((r) => `arn:\${AWS::Partition}:secretsmanager:${r}:\${AWS::AccountId}:secret:pipeline-builder/*`),
      'secretsmanager:GetSecretValue': `arn:\${AWS::Partition}:secretsmanager:${plan.region}:\${AWS::AccountId}:secret:pipeline-builder/<orgId>/registry-push-??????`,
      'kms:Decrypt': 'the grant key only, under {runnerId, purpose: deploy-grant, requestId} — each ciphertext for its own request only (the runner role may only Encrypt)',
    },
  };
}

// ─── Dependencies (all injectable) ───────────────────────────────────────────

export interface PlatformApi {
  get<T = unknown>(url: string, params?: Record<string, unknown>, headers?: Record<string, string>): Promise<T>;
  post<T = unknown>(url: string, data?: unknown, headers?: Record<string, string>): Promise<T>;
  put<T = unknown>(url: string, data?: unknown, headers?: Record<string, string>): Promise<T>;
  patch<T = unknown>(url: string, data?: unknown, headers?: Record<string, string>): Promise<T>;
  delete<T = unknown>(url: string, headers?: Record<string, string>): Promise<T>;
}

export interface RunnerDto {
  id: string;
  orgId?: string;
  label: string;
  /** pending (registered, endpoint not yet verified) | active | revoked. */
  status?: RunnerStatus;
  health?: RunnerHealth;
  /** Own org admins only. Compared, never printed. */
  functionUrl?: string | null;
}

/** A parent organization's runner shared with this team (`inherited` on the runner list). */
export interface InheritedRunnerDto extends RunnerDto {
  fromOrgId?: string;
  fromOrgName?: string;
}

/** What `GET /pipelines/runners` tells setup-runner. */
export interface RunnerList {
  own: RunnerDto[];
  inherited: InheritedRunnerDto[];
  signingKey: RunnerSigningKeyDto | null;
}

/** One `pipeline-builder-runner-*` stack in the account (read with the operator's credentials, never sent to the platform). */
export interface RunnerStackInfo {
  stackName: string;
  region: string;
  /** Its RunnerId parameter (the function's RUNNER_ID): the connector id. */
  runnerId?: string;
  /** Its AllowedPipelinePrefixes parameter. */
  prefixes: string[];
}

export interface AccountDeps {
  platform: PlatformApi;
  platformBaseUrl: string;
  stepUp: StepUpProvider;
  /** `aws cloudformation deploy` of the given template, uploaded to `s3Bucket` (written to a temp file). */
  deployStack(a: { stackName: string; template: Record<string, unknown>; parameters: string[]; region: string; s3Bucket: string }): Promise<void>;
  /** Set the stack's policy (before an update; after a create). */
  setStackPolicy(stackName: string, policy: Record<string, unknown>, region: string): Promise<void>;
  /** The stack's outputs and parameters, or undefined when it does not exist. */
  describeStack(stackName: string, region: string): Promise<{ status: string; outputs: Record<string, string>; parameters: Record<string, string> } | undefined>;
  /** The account's enabled regions (EC2 DescribeRegions, AllRegions=false), asked in `region`. */
  enabledRegions(region: string): Promise<string[]>;
  /**
   * Every connector stack with a runner (`pipeline-builder-runner-*`) in these
   * regions of the account. An unreadable region in `required` fails the call;
   * any other is warned about and skipped.
   */
  listRunnerStacks(regions: string[], required: string[]): Promise<RunnerStackInfo[]>;
  /** The regions (of `regions`) holding a forwarder stack of this name. */
  forwarderRegions(stackName: string, regions: string[]): Promise<string[]>;
  deleteStack(stackName: string, region: string): Promise<void>;
  /** Upload one bundled Lambda handler and wait until the function is updated. */
  uploadCode(functionName: string, region: string, bundle: LambdaBundle): Promise<void>;
  /** The org's registered pipeline names (for the default prefix). */
  registeredPipelineNames(): Promise<string[]>;
  /** SHA-256 (hex) of the runner bundle this CLI deploys. */
  bundleSha256(): string;
  /** A y/N question; false when nobody can answer (not a terminal, --json). */
  confirm(question: string): Promise<boolean>;
  warn(message: string): void;
  /** The org the operator's token acts for (secret names, OrgId). */
  organizationId(): Promise<string>;
  /** This AWS account's id (sts:GetCallerIdentity): the default name. */
  accountId(): Promise<string>;
  /** A region's CDK bootstrap version (undefined = not bootstrapped with that qualifier). */
  bootstrapVersion(region: string, qualifier: string): Promise<number | undefined>;
  /** The home region's CDK bootstrap bucket (the template goes there), or undefined when there is none. */
  bootstrapBucket(region: string, qualifier: string): Promise<string | undefined>;
  /** --bootstrap: `cdk bootstrap` the region with these credentials. */
  runBootstrap(region: string, qualifier: string): Promise<void>;
  /** Whether a Secrets Manager secret exists. */
  secretExists(name: string, region: string): Promise<boolean>;
  /**
   * remove-account: the ids of the key a secret holds (never the key itself),
   * or undefined when the secret carries none.
   */
  readStoredKey(secretName: string, region: string): Promise<{ keyId: string; serviceAccountId: string } | undefined>;
}

/** The connector's bundled Lambda handlers (dist/lambda/*). */
export type LambdaBundle = 'runner' | 'events' | 'renew';

async function stepUpHeaders(deps: AccountDeps): Promise<Record<string, string>> {
  return { [STEP_UP_HEADER]: await deps.stepUp() };
}

/** Why the platform cannot take runners right now (`available: false` / 409 RUNNERS_UNAVAILABLE), by reason. */
const RUNNERS_UNAVAILABLE_MESSAGES = {
  paused: 'Pipeline runs through runners are paused on this platform by its operator. Try again once they are resumed.',
  encryption_not_configured: 'Runners are unavailable: this platform has no secret encryption configured for runner signing keys — ask your platform operator.',
  key_service: 'Runs can\'t be signed right now because the key service is unreachable. Queued runs retry automatically.',
} as const satisfies Record<RunnersUnavailableReason, string>;

/** Why the platform cannot take runners right now (`available: false` / 409 RUNNERS_UNAVAILABLE). */
export function runnersUnavailableMessage(reason?: RunnersUnavailableReason | null): string {
  return reason && Object.hasOwn(RUNNERS_UNAVAILABLE_MESSAGES, reason)
    ? RUNNERS_UNAVAILABLE_MESSAGES[reason]
    : 'Runners are unavailable on this platform right now — ask your platform operator.';
}

/** A 409 RUNNERS_UNAVAILABLE refusal's `details.reason`, when the server sent one. */
export function refusalUnavailableReason(err: unknown): RunnersUnavailableReason | null {
  const reason = (err as { response?: { data?: { details?: { reason?: unknown } } } } | null)?.response?.data?.details?.reason;
  return typeof reason === 'string' && Object.hasOwn(RUNNERS_UNAVAILABLE_MESSAGES, reason) ? reason as RunnersUnavailableReason : null;
}

/** The org has no effective signing key and none will be created by this run. */
export const NO_ORG_KEY_MESSAGE = 'Your organization has no runner signing key yet, so the platform cannot sign requests to a runner. '
  + `Re-run with --generate-key, or generate one under ${RUNNERS_PANEL} (Signing key), then run setup-runner again.`;

export const KEY_UNREADABLE_MESSAGE = 'Your organization\'s runner signing key can\'t be read, so runs through your runners are paused until your platform operator fixes it (RUNNER_KEY_UNREADABLE).';

/** A team that inherits its key from a parent with no key: only that parent (or switching to its own key) can fix it. */
export function inheritedNoKeyMessage(parentName: string | undefined): string {
  return `Your organization uses the runner signing key of ${parentName ? `"${parentName}"` : 'its parent organization'}, which has no key yet. `
    + `Ask that organization's admins to generate one, or switch to your own key (Use our own key) under ${RUNNERS_PANEL}.`;
}

/** What the operator should do about each runner-specific refusal setup-runner can meet. */
const RUNNER_REFUSALS = {
  RUNNER_PING_FAILED: 'The platform could not get a pong from the runner at its endpoint (RUNNER_PING_FAILED). The stack is deployed and the runner stays pending: '
    + 'check the runner\'s CloudWatch logs (/aws/lambda/pipeline-builder-runner-<runnerId>) — a wrong PLATFORM_BASE_URL or RUNNER_ID, or an endpoint the platform cannot reach, shows there — '
    + 'then re-run setup-runner to retry. The platform removes a runner still pending after 24 h.',
  RUNNER_PENDING: 'The runner is still pending: its endpoint has not answered the platform\'s ping yet. Re-run setup-runner to send the endpoint again.',
  RUNNER_KEY_MISSING: NO_ORG_KEY_MESSAGE,
  RUNNER_KEY_UNREADABLE: KEY_UNREADABLE_MESSAGE,
  RUNNER_KEY_INHERITED: inheritedNoKeyMessage(undefined),
  RUNNERS_UNAVAILABLE: runnersUnavailableMessage(null),
} as const satisfies Partial<Record<RunnerErrorCode, string>>;

/** Turn the runner-specific refusals into what the operator should do. Anything else is rethrown as-is. */
export function explainRunnerError(err: unknown): never {
  const r = apiRefusal(err);
  // A 422 without a code is the ping failure too (the only 422 on these routes).
  const code = r.code && Object.hasOwn(RUNNER_REFUSALS, r.code)
    ? r.code as keyof typeof RUNNER_REFUSALS
    : r.status === RUNNER_ERRORS.RUNNER_PING_FAILED.httpStatus ? 'RUNNER_PING_FAILED' : undefined;
  if (code === 'RUNNERS_UNAVAILABLE') throw new Error(runnersUnavailableMessage(refusalUnavailableReason(err)));
  if (code) throw new Error(RUNNER_REFUSALS[code]);
  throw err;
}

async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    return explainRunnerError(err);
  }
}

async function listRunners(deps: AccountDeps): Promise<RunnerList> {
  const res = unwrapData<{ available?: boolean; unavailableReason?: RunnersUnavailableReason | null; own?: RunnerDto[]; inherited?: InheritedRunnerDto[]; signingKey?: RunnerSigningKeyDto | null }>(
    await guarded(() => deps.platform.get(RUNNERS_ROUTE)),
  );
  if (res.available === false) throw new Error(runnersUnavailableMessage(res.unavailableReason));
  return { own: res.own ?? [], inherited: res.inherited ?? [], signingKey: res.signingKey ?? null };
}

async function testRunner(deps: AccountDeps, runnerId: string): Promise<{ ok: boolean; outcome?: RunnerOutcome; errorCode?: string }> {
  try {
    const res = unwrapData<{ ok?: boolean; outcome?: RunnerOutcome; errorCode?: string }>(
      await deps.platform.post(`${RUNNERS_ROUTE}/${encodeURIComponent(runnerId)}/test`, {}, await stepUpHeaders(deps)),
    );
    return { ok: !!res.ok, ...(res.outcome ? { outcome: res.outcome } : {}), ...(res.errorCode ? { errorCode: res.errorCode } : {}) };
  } catch (err) {
    return { ok: false, errorCode: apiRefusal(err).code ?? 'TEST_FAILED' };
  }
}

async function resolvePrefixes(plan: AccountPlan, deps: AccountDeps): Promise<string[]> {
  if (plan.prefixes) return plan.prefixes;
  const derived = prefixesFromPipelineNames(await deps.registeredPipelineNames());
  if (derived.length === 0) {
    throw new ValidationError(
      'Could not derive a pipeline-name prefix: your org has no registered pipelines with derived names yet. Pass --allowed-prefixes <prefix> '
      + "(or --allowed-prefixes '*' --yes for every pipeline).", 'allowed-prefixes');
  }
  return derived;
}

/** Where the org's signing key came from on this run. Key ids only. */
export interface SigningKeyStatus {
  /** existing: the org (own mode) has one; inherited: a parent's; generated: --generate-key now; with-first-runner: the platform creates it on registration (the parent's, named in `inheritedFrom`, for an inheriting team). */
  origin: 'existing' | 'inherited' | 'generated' | 'with-first-runner';
  kid: string | null;
  inheritedFrom?: string;
}

export interface AccountResult {
  action: 'created' | 'updated' | 'removed';
  /** The connector id (with a runner). */
  runnerId?: string;
  /** The connector's name (with a runner). */
  name?: string;
  stackName: string;
  region: string;
  regions: string[];
  prefixes?: string[];
  runner?: boolean;
  /** pending | active, as the platform last reported it. */
  status?: string;
  test?: { ok: boolean; outcome?: RunnerOutcome; errorCode?: string };
  /** The runner's own key set: what it verifies every request against. */
  jwksUrl?: string;
  signingKey?: SigningKeyStatus;
  bundleSha256?: string;
  /** Reporting: off, or on with the regions forwarding to the home region (and those whose forwarder was removed). */
  reporting?: { enabled: false } | { enabled: true; forwarders: string[]; removedForwarders: string[] };
  /** The credential secrets the key renewal rotates. */
  renewed?: string[];
  /** --default: the connector is now the organization's default. */
  default?: true;
  /** Deploys through the runner: off, or on with each allowlisted region's CDK bootstrap. */
  deploy?: { enabled: false } | { enabled: true; bootstrap: Record<string, RegionBootstrap> };
  /** remove-account: what is deliberately kept. */
  retained?: string[];
}

/** A region's CDK bootstrap as --enable-deploy found (or left) it. */
export type RegionBootstrap = 'ok' | 'missing' | 'outdated' | 'bootstrapped';

// ─── One runner per AWS account per organization ─────────────────────────────

/** The account's runner stacks, sorted by whose runner each one is. */
export interface AccountRunners {
  /** This org's runners (RunnerId is in its own list). */
  own: Array<{ stack: RunnerStackInfo; runner: RunnerDto }>;
  /** A parent organization's runners shared with this org. */
  inherited: Array<{ stack: RunnerStackInfo; runner: InheritedRunnerDto }>;
  /** Anyone else's (another organization's, or a stale stack of a revoked runner). */
  foreign: RunnerStackInfo[];
}

/** Sort the account's runner stacks by reading each RunnerId against the org's runner list. */
export function classifyAccountRunners(stacks: RunnerStackInfo[], list: RunnerList): AccountRunners {
  const out: AccountRunners = { own: [], inherited: [], foreign: [] };
  for (const stack of stacks) {
    const own = stack.runnerId ? list.own.find((r) => r.id === stack.runnerId) : undefined;
    if (own) { out.own.push({ stack, runner: own }); continue; }
    const inherited = stack.runnerId ? list.inherited.find((r) => r.id === stack.runnerId) : undefined;
    if (inherited) { out.inherited.push({ stack, runner: inherited }); continue; }
    out.foreign.push(stack);
  }
  return out;
}

/** Two prefix sets can name the same pipeline ('*' overlaps everything; 'acme-' overlaps 'acme-web-'). */
export function prefixesOverlap(a: string[], b: string[]): boolean {
  if (a.includes('*') || b.includes('*')) return a.length > 0 && b.length > 0;
  return a.some((x) => b.some((y) => x.startsWith(y) || y.startsWith(x)));
}

const where = (s: RunnerStackInfo): string => `stack ${s.stackName} in ${s.region}`;

/**
 * The account's runner stacks in EVERY enabled region: the rule is one runner
 * per account, and a runner stack in a region outside the stack region and
 * --regions is still in the account. The stack region and --regions come first
 * and must be readable; the rest follow in the order DescribeRegions answers.
 * Returns the stacks and the regions scanned.
 */
export async function accountRunnerStacks(plan: AccountPlan, deps: AccountDeps): Promise<{ stacks: RunnerStackInfo[]; regions: string[] }> {
  let enabled: string[];
  try {
    enabled = await deps.enabledRegions(plan.region);
  } catch (err) {
    throw new ValidationError(
      'Could not list this AWS account\'s enabled regions (ec2:DescribeRegions), so the one-runner-per-account check cannot cover the account: '
      + `${err instanceof Error ? err.message : String(err)}. Grant ec2:DescribeRegions to these credentials, then re-run.`, 'region');
  }
  const regions = [...new Set([...plan.scanRegions, ...enabled])];
  return { stacks: await deps.listRunnerStacks(regions, plan.scanRegions), regions };
}

/**
 * Read each region's runner stacks IN PARALLEL with `listOne`, in `regions`
 * order. A failed region in `required` fails the scan (naming it); any other
 * failed region is warned about and skipped.
 */
export async function scanRegionStacks(
  regions: string[],
  required: string[],
  listOne: (region: string) => Promise<RunnerStackInfo[]>,
  warn: (message: string) => void,
): Promise<RunnerStackInfo[]> {
  const settled = await Promise.allSettled(regions.map((r) => listOne(r)));
  const out: RunnerStackInfo[] = [];
  settled.forEach((res, i) => {
    const region = regions[i]!;
    if (res.status === 'fulfilled') { out.push(...res.value); return; }
    const why = res.reason instanceof Error ? res.reason.message : String(res.reason);
    if (required.includes(region)) {
      throw new ValidationError(`Could not list the runner stacks in ${region}: ${why}`, 'region');
    }
    warn(`Could not list the runner stacks in ${region} (${why}); the one-runner-per-account check skipped that region.`);
  });
  return out;
}

/**
 * Enforce the rule against what is in the account, before anything is created:
 * the runner to update (this org's, same label), or nothing (install a new one).
 * Refuses a second runner of this org; warns about other orgs' runners and asks
 * before installing beside a parent organization's shared runner.
 */
/** A connector named by `--account`: its id, or its name ignoring case. */
const named = (r: RunnerDto, account: string): boolean => r.id.toLowerCase() === account.toLowerCase() || r.label.toLowerCase() === account.toLowerCase();

/**
 * This organization's connector in the account, if any — one connector per
 * account per organization, so an update finds it whatever its name. With
 * `--account`, it must be the one named (by id or name).
 */
async function checkAccount(plan: AccountPlan, deps: AccountDeps, account: AccountRunners, prefixes: string[]): Promise<{ stack: RunnerStackInfo; runner: RunnerDto } | undefined> {
  const live = account.own.filter((o) => o.runner.status !== 'revoked');
  const mine = live[0];
  if (plan.account && mine && !named(mine.runner, plan.account)) {
    throw new ValidationError(
      `This AWS account's connector of your organization is "${mine.runner.label}" (${mine.runner.id}, ${where(mine.stack)}), not "${plan.account}". `
      + 'An organization has one connector per AWS account: update that one (drop --account, or name it).', 'account');
  }
  if (mine && mine.stack.region !== plan.region) {
    throw new ValidationError(
      `Your connector "${mine.runner.label}" lives in ${where(mine.stack)}. Update it there: `
      + `pipeline-manager infra setup-account --region ${mine.stack.region} (one connector covers every region in --regions).`, 'region');
  }
  const revoked = account.own.find((o) => o.runner.status === 'revoked');
  if (!mine && revoked) {
    throw new ValidationError(
      `${where(revoked.stack)} belongs to connector ${revoked.runner.id}, which the platform has revoked. `
      + `Remove it with "pipeline-manager infra remove-account --region ${revoked.stack.region}", then set up again.`, 'account');
  }
  if (mine) return mine;
  if (plan.account) {
    throw new ValidationError(`No connector "${plan.account}" of your organization in this AWS account (scanned ${account.own.length + account.inherited.length + account.foreign.length} connector stack(s)). Drop --account to set one up.`, 'account');
  }

  if (account.inherited.length > 0) {
    const names = account.inherited.map((i) => `"${i.runner.label}" of ${i.runner.fromOrgName ?? 'your parent organization'} (${where(i.stack)})`).join(', ');
    const msg = `This AWS account already has a parent organization's shared connector: ${names}. Your organization already reaches this account's pipelines through it. `
      + 'If you set up your own connector here, your pipelines that it matches move to it (the nearest one wins) and are signed with your organization\'s key.';
    deps.warn(msg);
    if (!plan.yes && !(await deps.confirm('Set up your own connector in this account anyway?'))) {
      throw new ValidationError('Not set up: this account already has your parent organization\'s shared connector. Re-run with --yes to set up your own anyway.', 'yes');
    }
  }

  if (account.foreign.length > 0) {
    const overlapping = account.foreign.filter((s) => prefixesOverlap(prefixes, s.prefixes));
    deps.warn(
      `This AWS account already has ${account.foreign.length} connector stack(s) that are not your organization's (${account.foreign.map((s) => where(s)).join(', ')}). `
      + 'Different organizations may each have their own connector in one account, but a shared AWS account is a shared trust boundary: '
      + 'anyone with AWS access here can reach every organization\'s pipelines directly, and each connector\'s role can act on any pipeline in the account that matches its prefixes. '
      + 'Give each organization distinct pipeline-name prefixes (--allowed-prefixes).'
      + (overlapping.length > 0
        ? ` Your prefixes (${prefixes.join(', ')}) overlap those of ${overlapping.map((s) => s.stackName).join(', ')} (${[...new Set(overlapping.flatMap((s) => s.prefixes))].join(', ')}).`
        : ''),
    );
  }
  return undefined;
}

// ─── Signing key ─────────────────────────────────────────────────────────────

/** The key the org's runners verify with, when it has one: its own active/next, or (inherit mode) its parent's active. */
function effectiveKid(sk: RunnerSigningKeyDto): string | null {
  if (sk.mode === 'inherit') return sk.inheritedFrom?.activeKid ?? sk.active?.kid ?? null;
  return sk.active?.kid ?? sk.next?.kid ?? null;
}

/**
 * Make sure requests to the runner can be signed, before anything is created:
 * an existing key passes; an org registering a new runner gets its key from
 * the platform with that registration (a root org or an own-mode team: its own
 * key; an inheriting team: its parent's); --generate-key creates one first
 * (step-up); with no registration and no key the run is refused with what to do.
 */
async function ensureSigningKey(plan: AccountPlan, deps: AccountDeps, sk: RunnerSigningKeyDto | null, willRegister: boolean): Promise<SigningKeyStatus> {
  if (!sk) throw new Error(runnersUnavailableMessage(null));
  if (sk.unreadable) throw new Error(KEY_UNREADABLE_MESSAGE);
  const kid = effectiveKid(sk);
  if (kid) {
    return sk.mode === 'inherit' && sk.inheritedFrom
      ? { origin: 'inherited', kid, inheritedFrom: sk.inheritedFrom.orgName }
      : { origin: 'existing', kid };
  }
  if (sk.mode === 'inherit') {
    // The platform creates the PARENT's key when this team's first runner
    // registers (ensureOrgKeyForFirstRunner); with nothing to register, only
    // the parent (or switching to an own key) can supply one.
    if (willRegister) return { origin: 'with-first-runner', kid: null, ...(sk.inheritedFrom?.orgName ? { inheritedFrom: sk.inheritedFrom.orgName } : {}) };
    throw new Error(inheritedNoKeyMessage(sk.inheritedFrom?.orgName));
  }
  if (plan.generateKey) {
    try {
      const created = unwrapData<RunnerSigningKeyDto>(await deps.platform.post(SIGNING_KEY_ROUTE, {}, await stepUpHeaders(deps)));
      return { origin: 'generated', kid: created?.active?.kid ?? null };
    } catch (err) {
      // Lost a race (another admin, or a concurrent registration, just created it): the key exists, which is all this run needs.
      if (apiRefusal(err).code === 'RUNNER_KEY_EXISTS') return { origin: 'existing', kid: null };
      return explainRunnerError(err);
    }
  }
  // The platform creates the org's own key when its first runner registers
  // (ensureOrgKeyForFirstRunner) — a root org or a team in own mode alike.
  if (willRegister) return { origin: 'with-first-runner', kid: null };
  throw new Error(NO_ORG_KEY_MESSAGE);
}

// ─── Install / update ────────────────────────────────────────────────────────

async function registerRunner(name: string, plan: AccountPlan, deps: AccountDeps): Promise<RunnerDto> {
  const created = unwrapData<{ runner?: RunnerDto }>(await guarded(async () => deps.platform.post(
    RUNNERS_ROUTE, { label: name, regions: plan.regions }, await stepUpHeaders(deps),
  )));
  if (!created.runner?.id) throw new Error('The platform registered the connector but returned no id');
  return created.runner;
}

/** Rename the connector (free text) when --name differs from its current name. */
async function renameIfAsked(plan: AccountPlan, deps: AccountDeps, runner: RunnerDto): Promise<RunnerDto> {
  if (!plan.name || plan.name === runner.label) return runner;
  const patched = unwrapData<{ runner?: RunnerDto }>(await guarded(async () => deps.platform.patch(
    `${RUNNERS_ROUTE}/${encodeURIComponent(runner.id)}`, { label: plan.name }, await stepUpHeaders(deps),
  )));
  return patched.runner ?? { ...runner, label: plan.name };
}

/**
 * A pending connector, or one whose endpoint changed, gets the endpoint PATCHed
 * (the platform checks the host and pings it, aud = its id; a pong activates
 * it). An active one with the same endpoint gets a test ping. Either ping
 * stores the capabilities the bundle reports, so they are known at once.
 */
async function activateOrTest(deps: AccountDeps, runner: RunnerDto, functionUrl: string): Promise<Pick<AccountResult, 'status' | 'test'>> {
  if (runner.status === 'active' && (!runner.functionUrl || runner.functionUrl === functionUrl)) {
    return { ...(runner.status ? { status: runner.status } : {}), test: await testRunner(deps, runner.id) };
  }
  const patched = unwrapData<{ runner?: RunnerDto }>(await guarded(async () => deps.platform.patch(
    `${RUNNERS_ROUTE}/${encodeURIComponent(runner.id)}`, { functionUrl }, await stepUpHeaders(deps),
  )));
  return { status: patched.runner?.status ?? 'active' };
}

/** The organization's credential secrets: `pipeline-builder/<orgId>/<leaf>`. */
const orgSecret = (orgId: string, leaf: string): string => `pipeline-builder/${orgId}/${leaf}`;
/**
 * The credential secrets the key renewal may rotate (each only when it exists):
 * every one `store-token` can store — the platform key and each scope's leaf.
 */
export const RENEWABLE_LEAVES: readonly string[] = ['platform', ...STORE_TOKEN_SCOPES.map(scopeSecretLeaf)];

/**
 * The bucket the template goes to: the home region's CDK bootstrap bucket. With
 * --bootstrap a region without one is bootstrapped; otherwise it is refused (the
 * combined template is over CloudFormation's 51,200-byte inline limit).
 */
async function templateBucket(plan: AccountPlan, deps: AccountDeps): Promise<string> {
  let bucket = await deps.bootstrapBucket(plan.region, plan.qualifier);
  if (!bucket && plan.bootstrap) {
    await deps.runBootstrap(plan.region, plan.qualifier);
    bucket = await deps.bootstrapBucket(plan.region, plan.qualifier);
  }
  if (!bucket) {
    throw new ValidationError(
      `${plan.region} has no CDK bootstrap bucket (qualifier ${plan.qualifier}): the account connector's template is uploaded there. `
      + `Bootstrap it — ${cdkBootstrapCommand(plan.region, plan.qualifier === DEFAULT_CDK_QUALIFIER ? undefined : plan.qualifier)} — or re-run with --bootstrap.`, 'bootstrap');
  }
  return bucket;
}

/** The registry host the deploy build pulls from: --registry-pull-host, else the platform URL's host[:port]. */
export function deployPullHost(plan: RunnerDeployPlan, platformBaseUrl: string): string {
  if (plan.registryPullHost) return plan.registryPullHost;
  const r = registryOverrideFromBaseUrl(platformBaseUrl);
  if (!r) throw new ValidationError(`Cannot derive the registry pull host from the platform URL "${platformBaseUrl}" — pass --registry-pull-host`, 'registry-pull-host');
  return r.pullPort === 443 || r.pullPort === 80 ? r.pullHost : `${r.pullHost}:${r.pullPort}`;
}

/**
 * --deploy, before anything is created: the org's registry-push secret
 * must exist in the stack region (refused), and every allowlisted region needs
 * a current CDK bootstrap (warned; --require-bootstrap refuses; --bootstrap
 * bootstraps it). The deploy job itself never bootstraps.
 */
async function checkDeploySetup(plan: AccountPlan, d: RunnerDeployPlan, deps: AccountDeps): Promise<{ secretName: string; bootstrap: Record<string, RegionBootstrap> }> {
  const secretName = orgSecret(await deps.organizationId(), 'registry-push');
  if (!(await deps.secretExists(secretName, plan.region))) {
    throw new ValidationError(
      `--deploy needs your organization's registry pull credential ${secretName} in ${plan.region}: the deploy build pulls the pipeline's cdk-synth image with it. `
      + `Store it first: ${registryPullCredentialCommand(plan.region)}`, 'deploy');
  }
  const state = async (region: string): Promise<RegionBootstrap> => {
    const v = await deps.bootstrapVersion(region, d.qualifier);
    return v === undefined ? 'missing' : v < MIN_CDK_BOOTSTRAP_VERSION ? 'outdated' : 'ok';
  };
  const bootstrap: Record<string, RegionBootstrap> = {};
  for (const region of plan.regions) {
    let s = await state(region);
    if (s !== 'ok' && d.bootstrap) {
      await deps.runBootstrap(region, d.qualifier);
      s = (await state(region)) === 'ok' ? 'bootstrapped' : s;
    }
    bootstrap[region] = s;
  }
  const bad = Object.entries(bootstrap).filter(([, s]) => s === 'missing' || s === 'outdated');
  if (bad.length > 0) {
    const what = bad.map(([r, s]) => `${r} (${s === 'missing' ? `no CDK bootstrap with qualifier ${d.qualifier}` : `bootstrap older than version ${MIN_CDK_BOOTSTRAP_VERSION}`}): ${cdkBootstrapCommand(r, d.qualifier)}`).join('; ');
    const msg = `Deploys through this runner need a current CDK bootstrap in every region it deploys to. Not ready: ${what}. (Or re-run with --bootstrap.)`;
    if (d.requireBootstrap) throw new ValidationError(msg, 'require-bootstrap');
    deps.warn(`${msg} Deploys into those regions fail with CDK_NOT_BOOTSTRAPPED / CDK_BOOTSTRAP_OUTDATED until then.`);
  }
  return { secretName, bootstrap };
}

/** The runner's own JWKS URL (absolute). */
export function runnerJwksUrl(platformBaseUrl: string, runnerId: string): string {
  return `${platformBaseUrl.replace(/\/+$/, '')}${runnerJwksPath(runnerId)}`;
}

/** Install or update a runner. */
export async function setupAccountFlow(plan: AccountPlan, deps: AccountDeps): Promise<AccountResult> {
  const orgId = await deps.organizationId();
  // First platform call: runners unavailable stops here, before anything is created in AWS.
  const list = plan.runner ? await listRunners(deps) : undefined;
  const prefixes = await resolvePrefixes(plan, deps);
  const existing = list ? await checkAccount(plan, deps, classifyAccountRunners((await accountRunnerStacks(plan, deps)).stacks, list), prefixes) : undefined;
  const deploySetup = plan.deploy ? await checkDeploySetup(plan, plan.deploy, deps) : undefined;
  const reportingSecret = orgSecret(orgId, 'reporting-ingest');
  if (plan.reporting && !(await deps.secretExists(reportingSecret, plan.region))) {
    throw new ValidationError(
      `Reporting needs your organization's reporting-ingest credential in ${plan.region} (${reportingSecret}). Store it first: `
      + `pipeline-manager infra store-token --scope reporting:ingest --region ${plan.region} — or set up without reporting (--no-reporting).`, 'reporting');
  }
  const bucket = await templateBucket(plan, deps);

  // Which connector this is: this org's connector already in the account, else a
  // pending one left by an interrupted install, else a new one.
  let runner: RunnerDto | undefined;
  let signingKey: SigningKeyStatus | undefined;
  let action: AccountResult['action'] = 'created';
  if (list) {
    const pending = existing ? undefined : list.own.find((r) => r.status === 'pending' && (!plan.account || named(r, plan.account)));
    const bound = existing?.runner ?? pending;
    signingKey = await ensureSigningKey(plan, deps, list.signingKey, !bound);
    runner = bound ? await renameIfAsked(plan, deps, bound) : await registerRunner(plan.name ?? `${await deps.accountId()} · ${plan.region}`, plan, deps);
    if (bound) action = 'updated';
  }

  const stackName = runner ? runnerStackName(runner.id) : reportingStackName(orgId);
  const nameSuffix = connectorNameSuffix({ runnerId: runner?.id, orgId });
  // A failed FIRST create leaves the stack in ROLLBACK_COMPLETE, which CloudFormation
  // can never update: it holds nothing worth keeping, so it goes and is created again.
  if ((await deps.describeStack(stackName, plan.region))?.status === 'ROLLBACK_COMPLETE') {
    deps.warn(`${stackName} is in ROLLBACK_COMPLETE (its first create failed) — deleting it and creating it again`);
    await deps.deleteStack(stackName, plan.region);
  }
  if (!runner && await deps.describeStack(stackName, plan.region)) action = 'updated';
  const renewed: string[] = [];
  for (const leaf of RENEWABLE_LEAVES) if (await deps.secretExists(orgSecret(orgId, leaf), plan.region)) renewed.push(orgSecret(orgId, leaf));

  const policy = accountStackPolicy({ runner: plan.runner, reporting: plan.reporting, apiGateway: plan.apiGateway, deploy: !!plan.deploy });
  const isUpdate = !!(await deps.describeStack(stackName, plan.region));
  // An update obeys the policy as it is set BEFORE the update.
  if (isUpdate) await deps.setStackPolicy(stackName, policy, plan.region);
  await deps.deployStack({
    stackName,
    template: buildAccountTemplate({ regions: plan.regions, prefixes, apiGateway: plan.apiGateway, allowIps: plan.allowIps }),
    parameters: accountStackParameters({
      regions: plan.regions,
      prefixes,
      apiGateway: plan.apiGateway,
      allowIps: plan.allowIps,
      waf: plan.waf,
      ...(plan.waf ? { wafRateLimit: plan.wafRateLimit } : {}),
      ...(runner ? { runnerId: runner.id } : {}),
      orgId,
      platformBaseUrl: deps.platformBaseUrl,
      version: APP_VERSION,
      runner: plan.runner,
      reporting: plan.reporting,
      reportingSecretName: reportingSecret,
      dora: plan.dora,
      renewSecretNames: renewed,
      permissionsBoundaryArn: plan.permissionsBoundaryArn,
      ...(plan.deploy && deploySetup ? {
        deploy: {
          registryPullHost: deployPullHost(plan.deploy, deps.platformBaseUrl),
          registryCredentialSecretName: deploySetup.secretName,
          cdkQualifier: plan.deploy.qualifier,
          timeoutMinutes: plan.deploy.timeoutMinutes,
          concurrency: plan.deploy.concurrency,
        },
      } : {}),
    }),
    region: plan.region,
    s3Bucket: bucket,
  });
  if (!isUpdate) await deps.setStackPolicy(stackName, policy, plan.region);

  const outputs = (await deps.describeStack(stackName, plan.region))?.outputs ?? {};
  if (runner) await deps.uploadCode(outputs.FunctionName ?? `pipeline-builder-runner${nameSuffix}`, plan.region, 'runner');
  if (plan.reporting) await deps.uploadCode(outputs.EventsFunctionName ?? `pipeline-builder-events${nameSuffix}`, plan.region, 'events');
  if (renewed.length > 0) await deps.uploadCode(outputs.RenewFunctionName ?? `pipeline-builder-renew${nameSuffix}`, plan.region, 'renew');

  // Reporting in the other allowed regions: one forwarder each; a dropped region's forwarder goes.
  const forwarder = forwarderStackName(nameSuffix);
  const wanted = forwarderRegions(plan);
  for (const region of wanted) {
    await deps.deployStack({
      stackName: forwarder,
      template: buildForwarderTemplate(prefixes),
      parameters: [`HomeRegion=${plan.region}`, `NameSuffix=${nameSuffix}`, `PermissionsBoundaryArn=${plan.permissionsBoundaryArn}`],
      region,
      s3Bucket: bucket,
    });
  }
  const present = await deps.forwarderRegions(forwarder, (await deps.enabledRegions(plan.region)).filter((r) => r !== plan.region));
  const removedForwarders = present.filter((r) => !wanted.includes(r));
  for (const region of removedForwarders) await deps.deleteStack(forwarder, region);

  let activation: Pick<AccountResult, 'status' | 'test'> = {};
  if (runner) {
    const functionUrl = outputs.EndpointUrl;
    if (!functionUrl) throw new Error(`Stack ${stackName} has no EndpointUrl output`);
    activation = await activateOrTest(deps, runner, functionUrl);
    // --default: the org's default connector from now on (deploys, the Source connection list and repository reads use it).
    if (plan.makeDefault) await deps.platform.put(`${RUNNERS_ROUTE}/default`, { runnerId: runner.id }, await stepUpHeaders(deps));
  }

  return {
    action,
    ...(runner ? { runnerId: runner.id, name: runner.label } : {}),
    stackName,
    region: plan.region,
    regions: plan.regions,
    prefixes,
    runner: plan.runner,
    ...(activation.status ? { status: activation.status } : {}),
    ...(activation.test ? { test: activation.test } : {}),
    ...(runner ? { jwksUrl: runnerJwksUrl(deps.platformBaseUrl, runner.id), signingKey, bundleSha256: deps.bundleSha256() } : {}),
    reporting: plan.reporting ? { enabled: true, forwarders: wanted, removedForwarders } : { enabled: false },
    renewed,
    deploy: deploySetup ? { enabled: true, bootstrap: deploySetup.bootstrap } : { enabled: false },
    ...(runner && plan.makeDefault ? { default: true as const } : {}),
  };
}

/** What remove-account deliberately leaves in the account (each removable by hand). */
export const RETAINED_RESOURCES = [
  'the credential secrets (pipeline-builder/<orgId>/*): the stored keys are revoked, the secrets stay for other tools',
  'the deploy grant KMS key: scheduled for deletion by CloudFormation (7-30 day waiting period)',
  'the Lambda and CodeBuild log groups (CloudWatch Logs)',
  'the CDK bootstrap stack and its bucket (other CDK apps use them)',
];

/**
 * remove-account: revoke the connector on the platform FIRST (step-up; a stack
 * whose connector the platform still has is never deleted), revoke the
 * reporting credential, then delete the regional forwarders and the home stack.
 * The connector is this organization's connector in the account (or the one
 * `--account` names); `--no-runner` removes a reporting-only connector.
 */
export async function removeAccountFlow(plan: AccountPlan, deps: AccountDeps): Promise<AccountResult> {
  const orgId = await deps.organizationId();
  let runnerId: string | undefined;
  let name: string | undefined;
  let stack: { stackName: string; region: string } | undefined;
  if (plan.runner) {
    const list = await listRunners(deps);
    const scan = await accountRunnerStacks(plan, deps);
    const account = classifyAccountRunners(scan.stacks, list);
    const mine = account.own.filter((o) => !plan.account || named(o.runner, plan.account));
    const found = mine.find((o) => o.stack.region === plan.region) ?? mine[0];
    if (found && found.stack.region !== plan.region) {
      throw new ValidationError(`Your connector "${found.runner.label}" lives in ${where(found.stack)}: re-run remove-account with --region ${found.stack.region}.`, 'region');
    }
    if (!found) {
      const pending = list.own.find((r) => r.status === 'pending' && (!plan.account || named(r, plan.account)));
      if (!pending) {
        throw new ValidationError(`No connector of your organization${plan.account ? ` named "${plan.account}"` : ''} in this AWS account (no stack of it in any of its ${scan.regions.length} enabled regions with these credentials). `
          + `If it is installed in another account, run remove-account there (--profile), or revoke it under ${RUNNERS_PANEL}.`, 'account');
      }
      runnerId = pending.id;
      name = pending.label;
    } else {
      runnerId = found.runner.id;
      name = found.runner.label;
      stack = found.stack;
    }
    try {
      await deps.platform.delete(`${RUNNERS_ROUTE}/${encodeURIComponent(runnerId)}`, await stepUpHeaders(deps));
    } catch (err) {
      // Only the runner route's own 404 (NOT_FOUND) means the platform has no such connector.
      const r = apiRefusal(err);
      if (r.status !== 404 || r.code !== 'NOT_FOUND') explainRunnerError(err);
      deps.warn('The platform has no such connector any more — removing the stacks only');
    }
  } else {
    const stackName = reportingStackName(orgId);
    if (!(await deps.describeStack(stackName, plan.region))) throw new ValidationError(`No reporting-only connector (${stackName}) in ${plan.region}.`, 'region');
    stack = { stackName, region: plan.region };
  }

  const reportingSecret = orgSecret(orgId, 'reporting-ingest');
  if (await deps.secretExists(reportingSecret, plan.region)) {
    // Revoked with the operator's session through the org's key route: a key
    // may retire a sibling but never itself (`/auth/key/revoke` refuses that).
    const stored = await deps.readStoredKey(reportingSecret, plan.region);
    if (!stored) {
      deps.warn(`${reportingSecret} held no key to revoke`);
    } else {
      try {
        await revokeServiceAccountKey(deps.platform, orgId, stored.serviceAccountId, stored.keyId);
      } catch (err) {
        if (apiRefusal(err).status !== 404) throw err;
        deps.warn(`The key in ${reportingSecret} was already revoked on the platform`);
      }
    }
  }
  const nameSuffix = connectorNameSuffix({ runnerId, orgId });
  const forwarder = forwarderStackName(nameSuffix);
  const forwarders = await deps.forwarderRegions(forwarder, (await deps.enabledRegions(plan.region)).filter((r) => r !== plan.region));
  for (const region of forwarders) await deps.deleteStack(forwarder, region);
  // A stack policy guards updates only: DeleteStack is not subject to it.
  if (stack) await deps.deleteStack(stack.stackName, stack.region);
  return {
    action: 'removed',
    ...(runnerId ? { runnerId } : {}),
    ...(name ? { name } : {}),
    stackName: stack?.stackName ?? (runnerId ? runnerStackName(runnerId) : reportingStackName(orgId)),
    region: plan.region,
    regions: plan.regions,
    reporting: { enabled: false },
    retained: [...RETAINED_RESOURCES],
  };
}

// ─── Real dependencies ───────────────────────────────────────────────────────

/** A bundled handler `uploadCode` ships (dist/lambda/<name>.js once built). */
function bundlePath(bundle: LambdaBundle): string {
  const file = { runner: 'runner-handler.js', events: 'events-handler.js', renew: 'token-renew-handler.js' }[bundle];
  return path.join(__dirname, '../lambda', file);
}

/** SHA-256 of the runner bundle: what release notes list, so an operator can check what runs in their account. */
export function sha256OfFile(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

type RealDeps = 'deployStack' | 'setStackPolicy' | 'describeStack' | 'enabledRegions' | 'listRunnerStacks' | 'forwarderRegions' | 'deleteStack' | 'uploadCode'
  | 'bundleSha256' | 'confirm' | 'warn' | 'accountId' | 'bootstrapVersion' | 'bootstrapBucket' | 'runBootstrap' | 'secretExists' | 'readStoredKey';

/** Every stack status but DELETE_COMPLETE: the ListStacks filter for stacks that still exist. */
const LIVE_STACK_STATUSES: StackStatus[] = [
  'CREATE_IN_PROGRESS', 'CREATE_FAILED', 'CREATE_COMPLETE', 'ROLLBACK_IN_PROGRESS', 'ROLLBACK_FAILED', 'ROLLBACK_COMPLETE',
  'DELETE_IN_PROGRESS', 'DELETE_FAILED', 'UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 'UPDATE_COMPLETE',
  'UPDATE_FAILED', 'UPDATE_ROLLBACK_IN_PROGRESS', 'UPDATE_ROLLBACK_FAILED', 'UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS',
  'UPDATE_ROLLBACK_COMPLETE', 'REVIEW_IN_PROGRESS', 'IMPORT_IN_PROGRESS', 'IMPORT_COMPLETE', 'IMPORT_ROLLBACK_IN_PROGRESS',
  'IMPORT_ROLLBACK_FAILED', 'IMPORT_ROLLBACK_COMPLETE',
];

/** One region's connector stacks with a runner: list the summaries, keep the runner-prefixed names, describe only those. */
async function listRegionRunnerStacks(region: string): Promise<RunnerStackInfo[]> {
  const cfn = new CloudFormationClient({ region });
  const names: string[] = [];
  let next: string | undefined;
  do {
    const page = await cfn.send(new ListStacksCommand({ StackStatusFilter: LIVE_STACK_STATUSES, ...(next ? { NextToken: next } : {}) }));
    for (const s of page.StackSummaries ?? []) if (s.StackName?.startsWith(RUNNER_STACK_PREFIX)) names.push(s.StackName);
    next = page.NextToken;
  } while (next);
  const described = await Promise.all(names.map(async (name) => (await cfn.send(new DescribeStacksCommand({ StackName: name }))).Stacks?.[0]));
  return described.flatMap((s) => { const info = s ? runnerStackInfo(s, region) : undefined; return info ? [info] : []; });
}

/** A DescribeStacks entry as {@link RunnerStackInfo}, or undefined when it is not a connector stack with a runner. */
export function runnerStackInfo(s: Stack, region: string): RunnerStackInfo | undefined {
  if (!s.StackName?.startsWith(RUNNER_STACK_PREFIX) || s.StackStatus === 'DELETE_COMPLETE') return undefined;
  const params = Object.fromEntries((s.Parameters ?? []).map((p) => [p.ParameterKey ?? '', p.ParameterValue ?? '']));
  return {
    stackName: s.StackName,
    region,
    ...(params.RunnerId ? { runnerId: params.RunnerId } : {}),
    prefixes: csv(params.AllowedPipelinePrefixes),
  };
}

const notFound = (err: unknown): boolean => /does not exist|ResourceNotFound|NoSuchBucket/i.test(`${(err as { name?: string })?.name ?? ''} ${(err as Error)?.message ?? ''}`);

function realAwsDeps(profile: string | undefined, interactive: boolean): Pick<AccountDeps, RealDeps> {
  const aws = (args: string[]): void => {
    // Progress to stderr: stdout stays clean for --json (and never carries outputs).
    execFileSync('aws', [...args, ...(profile ? ['--profile', profile] : [])], { stdio: ['ignore', 2, 2] });
  };
  return {
    async accountId() {
      const id = await new STSClient({}).send(new GetCallerIdentityCommand({}));
      if (!id.Account) throw new Error('Could not read this AWS account\'s id (sts:GetCallerIdentity)');
      return id.Account;
    },
    bootstrapVersion: (region, qualifier) => readBootstrapVersion(region, qualifier),
    async bootstrapBucket(region, qualifier) {
      // The CDK bootstrap stack names its bucket in the BucketName output.
      try {
        const out = await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: 'CDKToolkit' }));
        const stack = out.Stacks?.[0];
        const params = Object.fromEntries((stack?.Parameters ?? []).map((p) => [p.ParameterKey ?? '', p.ParameterValue ?? '']));
        if ((params.Qualifier || DEFAULT_CDK_QUALIFIER) !== qualifier) return undefined;
        return stack?.Outputs?.find((o) => o.OutputKey === 'BucketName')?.OutputValue || undefined;
      } catch (err) {
        if (notFound(err)) return undefined;
        throw err;
      }
    },
    async runBootstrap(region, qualifier) {
      const id = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
      if (!id.Account) throw new Error('Could not read this AWS account\'s id (sts:GetCallerIdentity) to bootstrap it');
      const command = buildBootstrapCommand({ account: id.Account, region, profile, ...(qualifier !== DEFAULT_CDK_QUALIFIER ? { qualifier } : {}) });
      printInfo(`Bootstrapping CDK in ${region}`, { qualifier });
      executeCdkShellCommand(command, { showOutput: false });
    },
    async secretExists(name, region) {
      try {
        const out = await new SecretsManagerClient({ region }).send(new DescribeSecretCommand({ SecretId: name }));
        return !out.DeletedDate;
      } catch (err) {
        if ((err as { name?: string })?.name === 'ResourceNotFoundException') return false;
        throw err;
      }
    },
    async readStoredKey(secretName, region) {
      const out = await new SecretsManagerClient({ region }).send(new GetSecretValueCommand({ SecretId: secretName }));
      const stored = JSON.parse(out.SecretString ?? '{}') as { keyId?: unknown; serviceAccountId?: unknown };
      return typeof stored.keyId === 'string' && stored.keyId && typeof stored.serviceAccountId === 'string' && stored.serviceAccountId
        ? { keyId: stored.keyId, serviceAccountId: stored.serviceAccountId }
        : undefined;
    },
    bundleSha256: () => sha256OfFile(bundlePath('runner')),
    warn: (m) => printWarning(m),
    async confirm(question) {
      if (!interactive) return false;
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      try {
        return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
      } finally {
        rl.close();
      }
    },
    async enabledRegions(region) {
      const args = ['ec2', 'describe-regions', '--no-all-regions', '--query', 'Regions[].RegionName', '--output', 'json', '--region', region,
        ...(profile ? ['--profile', profile] : [])];
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile('aws', args, { encoding: 'utf-8' }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(out)));
      });
      const regions: unknown = JSON.parse(stdout);
      if (!Array.isArray(regions) || !regions.every((r) => typeof r === 'string' && AWS_REGION_PATTERN.test(r))) {
        throw new Error('describe-regions answered no region list');
      }
      return regions as string[];
    },
    async listRunnerStacks(regions, required) {
      return scanRegionStacks(regions, required, listRegionRunnerStacks, (m) => printWarning(m));
    },
    async forwarderRegions(stackName, regions) {
      const found = await Promise.all(regions.map(async (region) => {
        try {
          const out = await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: stackName }));
          return out.Stacks?.[0] && out.Stacks[0].StackStatus !== 'DELETE_COMPLETE' ? region : undefined;
        } catch (err) {
          if (notFound(err)) return undefined;
          printWarning(`Could not read ${region} for a reporting forwarder (${(err as Error)?.message ?? err}) — skipped`);
          return undefined;
        }
      }));
      return found.filter((r): r is string => !!r);
    },
    async deployStack({ stackName, template, parameters, region, s3Bucket }) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'account-stack-'));
      try {
        const file = path.join(tmp, 'template.json');
        fs.writeFileSync(file, JSON.stringify(template));
        // --s3-bucket: the template is over CloudFormation's 51,200-byte inline limit.
        aws(['cloudformation', 'deploy', '--stack-name', stackName, '--template-file', file, '--s3-bucket', s3Bucket, '--s3-prefix', 'pipeline-builder-account',
          '--parameter-overrides', ...parameters, '--capabilities', 'CAPABILITY_NAMED_IAM', '--no-fail-on-empty-changeset', '--region', region]);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    async setStackPolicy(stackName, policy, region) {
      const cfn = new CloudFormationClient({ region });
      // Only the resources the stack has: CloudFormation refuses a policy naming any other.
      const present: string[] = [];
      let NextToken: string | undefined;
      do {
        const page = await cfn.send(new ListStackResourcesCommand({ StackName: stackName, NextToken }));
        for (const r of page.StackResourceSummaries ?? []) if (r.LogicalResourceId) present.push(r.LogicalResourceId);
        NextToken = page.NextToken;
      } while (NextToken);
      const narrowed = restrictStackPolicy(policy as { Statement: Array<Record<string, unknown>> }, present);
      await cfn.send(new SetStackPolicyCommand({ StackName: stackName, StackPolicyBody: JSON.stringify(narrowed) }));
    },
    async describeStack(stackName, region) {
      const cfn = new CloudFormationClient({ region });
      try {
        const out = await cfn.send(new DescribeStacksCommand({ StackName: stackName }));
        const s = out.Stacks?.[0];
        if (!s) return undefined;
        return {
          status: s.StackStatus ?? '',
          outputs: Object.fromEntries((s.Outputs ?? []).map((o) => [o.OutputKey ?? '', o.OutputValue ?? ''])),
          parameters: Object.fromEntries((s.Parameters ?? []).map((p) => [p.ParameterKey ?? '', p.ParameterValue ?? ''])),
        };
      } catch (err) {
        if (/does not exist/i.test((err as Error)?.message ?? '')) return undefined;
        throw err;
      }
    },
    async deleteStack(stackName, region) {
      const cfn = new CloudFormationClient({ region });
      await cfn.send(new DeleteStackCommand({ StackName: stackName }));
      await waitUntilStackDeleteComplete({ client: cfn, maxWaitTime: 900 }, { StackName: stackName });
    },
    async uploadCode(functionName, region, bundle) {
      const handlerSrc = bundlePath(bundle);
      if (!fs.existsSync(handlerSrc)) throw new Error(`Bundled ${bundle} handler not found at ${handlerSrc} — was the package built?`);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'account-code-'));
      try {
        // ESM bundle: the zip entry must be index.mjs (Handler stays index.handler).
        fs.copyFileSync(handlerSrc, path.join(tmp, 'index.mjs'));
        const zipPath = path.join(tmp, 'index.zip');
        execFileSync('zip', ['-j', zipPath, 'index.mjs'], { cwd: tmp, stdio: 'pipe' });
        const lambda = new LambdaClient({ region });
        await lambda.send(new UpdateFunctionCodeCommand({ FunctionName: functionName, ZipFile: fs.readFileSync(zipPath) }));
        await waitUntilFunctionUpdatedV2({ client: lambda, maxWaitTime: 300 }, { FunctionName: functionName });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  };
}

function describeSigningKey(k: SigningKeyStatus): string {
  if (k.origin === 'inherited') return `${k.kid} (inherited from ${k.inheritedFrom ?? 'the parent organization'})`;
  if (k.origin === 'generated') return `${k.kid ?? '(created)'} (generated now)`;
  if (k.origin === 'with-first-runner') {
    return k.inheritedFrom
      ? `created by the platform with this runner, for ${k.inheritedFrom} (the key this organization inherits)`
      : 'created by the platform with this runner';
  }
  return k.kid ?? '(none)';
}

function printResult(r: AccountResult, json: boolean): void {
  if (json) {
    console.log(JSON.stringify({ success: true, ...r }, null, 2));
    return;
  }
  console.log('');
  printSection(r.action === 'removed' ? 'Account Connector Removed' : 'Account Connector Ready');
  const removed = r.action === 'removed';
  printKeyValue({
    'Connector Id': r.runnerId ?? '(reporting only)',
    ...(r.name ? { Name: r.name } : {}),
    'Stack': r.stackName,
    'Home Region': r.region,
    ...(!removed ? { 'Covers': r.regions.join(', '), 'Pipeline Prefixes': (r.prefixes ?? []).join(', ') } : {}),
    ...(r.test ? { 'Test Ping': r.test.ok ? `✓ ${r.test.outcome ?? 'pong'}` : `✗ ${r.test.errorCode ?? 'failed'}` } : {}),
    ...(r.status ? { Status: r.status } : {}),
    ...(r.jwksUrl ? { 'JWKS URL': r.jwksUrl } : {}),
    ...(r.signingKey ? { 'Signing Key': describeSigningKey(r.signingKey) } : {}),
    ...(r.bundleSha256 ? { 'Bundle SHA-256': r.bundleSha256 } : {}),
    ...(!removed && r.reporting ? {
      Reporting: r.reporting.enabled
        ? `✓${r.reporting.forwarders.length ? ` (forwarded from ${r.reporting.forwarders.join(', ')})` : ''}${r.reporting.removedForwarders.length ? `; forwarder removed from ${r.reporting.removedForwarders.join(', ')}` : ''}`
        : 'off (--no-reporting)',
    } : {}),
    ...(!removed && r.renewed ? { 'Key Renewal': r.renewed.length ? r.renewed.join(', ') : 'none (no credential stored in this region)' } : {}),
    ...(!removed && r.deploy ? {
      Deploys: r.deploy.enabled
        ? `enabled (CDK bootstrap: ${Object.entries(r.deploy.bootstrap).map(([region, st]) => `${region} ${st}`).join(', ')})`
        : 'off (--deploy turns them on)',
    } : {}),
  });
  if (r.test && !r.test.ok) printWarning(`The test ping failed — check the runner's CloudWatch logs, then retest under ${RUNNERS_PANEL}.`);
  if (removed) {
    printInfo('Kept on purpose:', Object.fromEntries((r.retained ?? []).map((x, i) => [String(i + 1), x])));
    printSuccess('Account connector removed.');
  } else {
    if (r.jwksUrl) printInfo(`The runner verifies every request against its own key set: ${r.jwksUrl}. See the signing key with "pipeline-manager runner signing-key status".`);
    printSuccess(`Account connector ${r.action}. Remove it with: pipeline-manager infra remove-account --region ${r.region}${r.runner === false ? ' --no-runner' : ''}`);
  }
}

/** The rule, after the options in `setup-account --help`. */
export const SETUP_ACCOUNT_HELP = `
One account connector per AWS account per organization:
  setup-account installs (or updates) ONE stack holding the runner, EventBridge reporting
  and key renewal for this AWS account. One connector covers every region it lists in
  --regions (the home region holds the stack; each other region gets a small reporting
  forwarder), so update it (same --region) rather than adding another. The account's
  connector stacks (${STACK_NAME_PATTERN}) are listed in EVERY enabled region
  (ec2:DescribeRegions); each one's RUNNER_ID says whose it is.

  Another organization may have its own connector in the same account. That is allowed, but a
  shared AWS account is a shared trust boundary: give each organization distinct
  pipeline-name prefixes (--allowed-prefixes). The reporting rule only forwards events of
  pipelines matching them.

  A team already reaches an account through its parent organization's shared connector. If
  that connector is in the account, setup-account warns and asks before installing the team's
  own (--yes to skip the question); the team's own connector then wins for its pipelines.

Identity:
  The connector id is its platform id: every signed request's audience, the suffix of every
  resource name; it never changes. Its NAME is free text (--name, or edit it under
  ${RUNNERS_PANEL}); --account <id or name> picks the connector to update or remove.

Template:
  The template is uploaded to the home region's CDK bootstrap bucket (--bootstrap creates it).

Signing key:
  The platform signs every request with your organization's runner signing key, verified
  against <platform>${JWKS_PATH_PATTERN}. An organization without one gets it
  with its first connector; --generate-key (step-up) creates your own key first.
`;

const READY_COMMANDS = { setup: 'setup-account', remove: 'remove-account' } as const;

/** The options both commands take. */
function withConnectorOptions(cmd: Command): Command {
  return withSslOptions(withProfileOption(cmd
    .option('--region <region>', 'The connector\'s home region: its stack, reporting queue and template bucket (default: AWS_REGION / the profile\'s region)')
    .option('--regions <csv>', 'Regions the connector acts in and reports from (default: the home region)')
    .option('--account <id or name>', 'The connector to update or remove, by id or name (default: this organization\'s connector in the account)')
    .option('--no-runner', 'No runner: reporting (and key renewal) only')
    .option('-p, --password <password>', 'Password for the step-up the connector writes require (prefer PLATFORM_PASSWORD)')
    .option('--step-up <method>', 'auto, password, totp or browser', 'auto')
    .option('--no-browser', 'With browser step-up: print the approval URL instead of opening a browser')
    .option('-y, --yes', "Confirm --allowed-prefixes '*', and installing beside a parent organization's shared connector", false)
    .option('--json', 'Output result as JSON', false)));
}

async function runConnector(kind: keyof typeof READY_COMMANDS, options: Record<string, any>): Promise<void> {
  const command = READY_COMMANDS[kind];
  const executionId = printCommandHeader(kind === 'setup' ? 'Setup Account Connector' : 'Remove Account Connector', undefined, { quiet: options.json });
  if (options.json) setMachineOutput(true);
  try {
    printSslWarning(options.verifySsl);
    const region = options.region || (options.dryRun ? resolveAwsRegion() : await resolveDeployRegion(undefined, options.profile));
    const plan = planAccount({
      region,
      regions: options.regions,
      account: options.account,
      runner: options.runner,
      yes: options.yes,
      ...(kind === 'setup' ? {
        name: options.name,
        allowedPrefixes: options.allowedPrefixes,
        reporting: options.reporting,
        dora: options.dora,
        apiGateway: options.apiGateway,
        allowIp: options.allowIp,
        waf: options.waf,
        wafRateLimit: options.wafRateLimit,
        generateKey: options.generateKey,
        default: options.default,
        permissionsBoundary: options.permissionsBoundary,
        bootstrap: options.bootstrap,
        deploy: options.deploy,
        requireBootstrap: options.requireBootstrap,
        cdkQualifier: options.cdkQualifier,
        deployTimeout: options.deployTimeout,
        deployConcurrency: options.deployConcurrency,
        registryPullHost: options.registryPullHost,
      } : {}),
    });

    if (kind === 'setup' && options.dryRun) {
      const bundle = bundlePath('runner');
      const d = describePlan(plan, fs.existsSync(bundle) ? sha256OfFile(bundle) : undefined);
      if (options.json) {console.log(JSON.stringify({ success: true, dryRun: true, ...d }, null, 2));} else {
        printSection('Dry Run — No Changes Made');
        printInfo('Plan', d);
      }
      return;
    }

    applyAwsProfile(options.profile);
    await ensurePlatformToken(options);
    const password = (options.password as string | undefined) || cliEnv('PLATFORM_PASSWORD');
    const method = chooseStepUp({
      requested: options.stepUp,
      password,
      interactive: !!process.stdin.isTTY && !options.json,
      gated: `${kind === 'remove' ? 'Revoking' : 'Registering'} this account's connector (and generating a signing key) is`,
      noPasswordHint: 'or, for an account with no password, run it in a terminal (browser or authenticator-app step-up).',
    });
    const client = await createAuthenticatedClientAsync(options);
    const deps: AccountDeps = {
      ...realAwsDeps(options.profile, !!process.stdin.isTTY && !options.json),
      organizationId: () => resolveOrganizationId(client),
      platform: client,
      platformBaseUrl: client.getBaseUrl() || getApiConfig().api.baseUrl,
      stepUp: buildStepUpProvider(method, client, {
        password, verifySsl: options.verifySsl, browser: options.browser, purpose: `${kind === 'remove' ? 'remove' : 'set up'} this AWS account's connector`,
      }),
      async registeredPipelineNames() {
        const names: string[] = [];
        for (let offset = 0; ;) {
          const page = extractListPage<{ pipelineName?: string }>(await client.get(`${client.getConfig().api.pipelineUrl}/registry`, { limit: 500, offset }), 'registry');
          names.push(...page.items.map((r) => r.pipelineName ?? '').filter(Boolean));
          offset += page.items.length;
          if (!page.hasMore || page.items.length === 0) return names;
        }
      },
    };

    const result = kind === 'remove' ? await removeAccountFlow(plan, deps) : await setupAccountFlow(plan, deps);
    auditLog(command, { executionId, action: result.action, runnerId: result.runnerId ?? null, region: plan.region });
    printResult(result, !!options.json);
  } catch (error) {
    handleError(error, ERROR_CODES.API_REQUEST, { exit: true, context: { command, executionId } });
  }
}

/**
 * Registers `infra setup-account`.
 *
 * @example
 * ```bash
 * pipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2 --allowed-prefixes acme- --name "Prod — US East"
 * pipeline-manager infra setup-account --region us-east-1 --api-gateway --allow-ip 203.0.113.10/32 --deploy
 * pipeline-manager infra setup-account --region us-east-1 --no-runner
 * pipeline-manager infra setup-account --region us-east-1 --dry-run --json
 * ```
 */
export function setupAccount(program: Command): void {
  withConnectorOptions(program
    .command('setup-account')
    .description('Install or update this AWS account\'s connector: the runner, EventBridge reporting and key renewal, in one stack')
    .option('--name <name>', 'The connector\'s name, free text (a new connector: "<account id> · <home region>"); renames an existing one')
    .option('--allowed-prefixes <csv>', "CodePipeline name prefixes the connector acts on and reports (default: your org's identity + '-', from its registered pipelines' derived names; '*' = all, needs --yes)")
    .option('--no-reporting', 'No EventBridge reporting (runs started through the runner show as started, without progress)')
    .option('--dora', 'Reporting: resolve commit timestamps in-account for DORA lead time (advanced_reporting add-on)', false)
    .option('--api-gateway', 'Front the runner with an API Gateway restricted to --allow-ip instead of a Function URL', false)
    .option('--allow-ip <cidr...>', 'With --api-gateway: the platform egress CIDRs the API admits')
    .option('--waf-rate-limit <n>', `With --api-gateway: requests per 5 minutes one source IP may send before WAF blocks it (default ${DEFAULT_WAF_RATE_LIMIT})`)
    .option('--no-waf', 'With --api-gateway: do not attach the WAF rate limit (no WAFv2 web ACL)')
    .option('--generate-key', 'If your organization has no runner signing key yet, generate one (step-up) instead of stopping', false)
    .option('--default', 'Make this connector your organization\'s default (step-up): deploys, the Source connection list and repository reads use it when nobody chooses one', false)
    .option('--permissions-boundary <arn>', 'An IAM permissions boundary for EVERY role in the connector\'s stacks')
    .option('--bootstrap', 'cdk bootstrap (these credentials) the home region when it has no template bucket, and with --deploy each allowlisted region that needs it', false)
    .option('--cdk-qualifier <qualifier>', `The regions' CDK bootstrap qualifier (default ${DEFAULT_CDK_QUALIFIER})`)
    .option('--deploy', 'Let the platform deploy never-deployed pipelines through this connector (a deploy CodeBuild project; needs the registry-push secret). Without it, deploys are off', false)
    .option('--require-bootstrap', 'With --deploy: refuse when an allowlisted region has no current CDK bootstrap (default: warn)', false)
    .option('--deploy-timeout <minutes>', `With --deploy: the deploy build timeout, ${DEPLOY_BUILD_TIMEOUT_MINUTES.min}-${DEPLOY_TIMEOUT_MAX_MINUTES} (default ${DEPLOY_BUILD_TIMEOUT_MINUTES.default})`)
    .option('--deploy-concurrency <n>', `With --deploy: deploy builds at once, ${DEPLOY_CONCURRENCY.min}-${DEPLOY_CONCURRENCY.max} (default ${DEPLOY_CONCURRENCY.default})`)
    .option('--registry-pull-host <host[:port]>', 'With --deploy: the registry host the deploy build pulls from (default: the platform URL\'s host)')
    .option('--dry-run', 'Show what would be deployed without calling AWS or the platform', false))
    .addHelpText('after', SETUP_ACCOUNT_HELP)
    .action(async (options) => runConnector('setup', options));
}

/**
 * Registers `infra remove-account`.
 *
 * @example
 * ```bash
 * pipeline-manager infra remove-account --region us-east-1
 * pipeline-manager infra remove-account --region us-east-1 --no-runner
 * ```
 */
export function removeAccount(program: Command): void {
  withConnectorOptions(program
    .command('remove-account')
    .description('Revoke this AWS account\'s connector on the platform, then delete its stacks'))
    .action(async (options) => runConnector('remove', options));
}
