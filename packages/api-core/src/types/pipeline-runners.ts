// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The cross-account pipeline runner CONTRACT — the one vocabulary the pipeline
 * service (signer + dispatcher), the runner Lambda (verifier + responder), the
 * `pipeline-manager infra setup-account` CLI and the dashboard all speak.
 *
 * Dependency-free on purpose (type-only imports at most): the browser imports it
 * through the `@pipeline-builder/api-core/pipeline-runners` subpath, and the
 * runner Lambda bundle (one self-contained file that may import only
 * `@aws-sdk/*` and `node:*`) has esbuild inline it. A value added here reaches
 * every exhaustive map keyed by these unions as a compile error.
 *
 * Wire-format note: every string below is ON THE WIRE (signed claims, HTTP
 * bodies, stored rows). Renaming one is a protocol change, not a refactor.
 */

// -----------------------------------------------------------------------------
// Tag, endpoints
// -----------------------------------------------------------------------------

/** The tag every platform-deployed pipeline carries — the runner's proof of identity. */
export const PIPELINE_ID_TAG = 'pb.pipeline-id';

/**
 * Where one runner fetches the public keys its run requests are signed with
 * (appended to PLATFORM_BASE_URL): the next, active and retiring keys of the
 * runner's owning org's EFFECTIVE key org. Keyed by the runner's own id, so
 * the runner needs no new setting and no org id ever appears in a URL. An
 * unknown, pending-and-unknown or revoked runner gets 404 (the runner fails
 * closed); a pending runner IS served, so its activation ping verifies.
 */
export function runnerJwksPath(runnerId: string): string {
  return `/api/pipelines/runner/runners/${encodeURIComponent(runnerId)}/jwks.json`;
}

// -----------------------------------------------------------------------------
// Runner rows
// -----------------------------------------------------------------------------

/** `pending`: registered, its endpoint has not answered the platform's ping yet. */
export const RUNNER_STATUSES = ['pending', 'active', 'revoked'] as const;
export type RunnerStatus = (typeof RUNNER_STATUSES)[number];

/** A runner's delivery health: unreachable after consecutive failed deliveries. */
export const RUNNER_HEALTH = ['healthy', 'unreachable'] as const;
export type RunnerHealth = (typeof RUNNER_HEALTH)[number];

// -----------------------------------------------------------------------------
// Run requests
// -----------------------------------------------------------------------------

export const RUN_REQUEST_STATUSES = [
  'queued', 'delivering', 'started', 'stopped', 'failed', 'expired',
  // A deploy / undeploy the runner accepted: its CodeBuild job is running (`deploying` / `undeploying`),
  // then finished (`deployed` / `undeployed`), or a person cancelled it (`cancelled`).
  'deploying', 'deployed', 'cancelled', 'undeploying', 'undeployed',
] as const;
export type RunRequestStatus = (typeof RUN_REQUEST_STATUSES)[number];

/** Still waiting to be delivered. */
export const PENDING_RUN_REQUEST_STATUSES = ['queued', 'delivering'] as const satisfies readonly RunRequestStatus[];
export type PendingRunRequestStatus = (typeof PENDING_RUN_REQUEST_STATUSES)[number];

/** Delivered and accepted, a runner job still running (deploy / undeploy only): the status poll decides what follows. */
export const IN_PROGRESS_RUN_REQUEST_STATUSES = ['deploying', 'undeploying'] as const satisfies readonly RunRequestStatus[];
export type InProgressRunRequestStatus = (typeof IN_PROGRESS_RUN_REQUEST_STATUSES)[number];

/** Nothing further happens after these. */
export const TERMINAL_RUN_REQUEST_STATUSES = [
  'started', 'stopped', 'failed', 'expired', 'deployed', 'cancelled', 'undeployed',
] as const satisfies readonly RunRequestStatus[];
export type TerminalRunRequestStatus = (typeof TERMINAL_RUN_REQUEST_STATUSES)[number];

/** Whether `s` is a terminal request status (false for anything unknown). */
export function isTerminalRunRequestStatus(s: unknown): s is TerminalRunRequestStatus {
  return typeof s === 'string' && (TERMINAL_RUN_REQUEST_STATUSES as readonly string[]).includes(s);
}

/** What a signed request asks the runner to do. */
export const RUNNER_ACTIONS = [
  'start', 'stop', 'probe', 'ping', 'status', 'deploy', 'deploy_status', 'deploy_cancel', 'undeploy',
  // The account's source connections (the create review's picker) and the pre-deploy source check.
  'list_sources', 'check_source',
  // Reading a private GitHub repository for Generate from Git with the stored token, inside the account.
  'inspect_repository',
  // Reading any private repository for Generate from Git through a CodeConnections connection: a short
  // CodeBuild job in the account clones it and leaves a bounded snapshot the platform reads back;
  // _stop ends that job early when the platform gives up on it (deadline, cancel, failure).
  'inspect_connection_start', 'inspect_connection_status', 'inspect_connection_stop',
] as const;
export type RunnerAction = (typeof RUNNER_ACTIONS)[number];

// -----------------------------------------------------------------------------
// Runner capabilities (reported in a pong, stored on the runner row)
// -----------------------------------------------------------------------------

/**
 * What a runner's STACK was set up with, beyond the baseline every runner
 * speaks (start/stop/probe/ping/status, the source actions, repository
 * inspection with the stored token or through a connection, and the identity
 * echo on every reply). Capabilities reflect per-stack settings only:
 * `deploy:1` — set up with `--deploy` (EnableDeploy=true): the bundle speaks
 * deploy, deploy_status, deploy_cancel and undeploy (one CodeBuild project).
 * `events:1` — the stack has EventBridge reporting, and a pong carries its
 * health (`reporting`: failed events in the dead-letter queue, last event time).
 */
export const RUNNER_CAPABILITIES = ['deploy:1', 'events:1'] as const;
export type RunnerCapability = (typeof RUNNER_CAPABILITIES)[number];

export const DEPLOY_CAPABILITY = 'deploy:1' as const satisfies RunnerCapability;
export const EVENTS_CAPABILITY = 'events:1' as const satisfies RunnerCapability;

/** A runner's successful answers (`outcome` of a 200). */
export const RUNNER_OUTCOMES = [
  'started', 'stopped', 'match', 'no_match', 'pong', 'status',
  'deploying', 'deploy_status', 'deploy_cancelled', 'undeploying',
  'sources', 'source_ok',
  'repository_reads',
  'inspection_started', 'inspection_status', 'inspection_stopped',
] as const;
export type RunnerOutcome = (typeof RUNNER_OUTCOMES)[number];

/** One runner action's contract. */
interface RunnerActionSpec {
  /** The outcome(s) a successful answer must carry. */
  readonly outcomes: readonly RunnerOutcome[];
  /**
   * The per-stack capability a runner must report before it is sent this
   * action (checked BEFORE signing): a stack set up without it has no project
   * to run the action, so the platform never asks.
   */
  readonly capability?: RunnerCapability;
  /** Recorded as a run request row (a ping, a status / deploy_status read, a deploy_cancel and the source / inspect actions never are). */
  readonly runRequest?: true;
}

/**
 * THE runner action catalog: every action's outcomes, gating capability and
 * whether it is recorded as a run request. Everything below is derived from it.
 */
export const RUNNER_ACTION_SPECS = {
  start: { outcomes: ['started'], runRequest: true },
  stop: { outcomes: ['stopped'], runRequest: true },
  probe: { outcomes: ['match', 'no_match'], runRequest: true },
  ping: { outcomes: ['pong'] },
  status: { outcomes: ['status'] },
  deploy: { outcomes: ['deploying'], capability: DEPLOY_CAPABILITY, runRequest: true },
  deploy_status: { outcomes: ['deploy_status'], capability: DEPLOY_CAPABILITY },
  deploy_cancel: { outcomes: ['deploy_cancelled'], capability: DEPLOY_CAPABILITY },
  undeploy: { outcomes: ['undeploying'], capability: DEPLOY_CAPABILITY, runRequest: true },
  list_sources: { outcomes: ['sources'] },
  check_source: { outcomes: ['source_ok'] },
  inspect_repository: { outcomes: ['repository_reads'] },
  inspect_connection_start: { outcomes: ['inspection_started'] },
  inspect_connection_status: { outcomes: ['inspection_status'] },
  inspect_connection_stop: { outcomes: ['inspection_stopped'] },
} as const satisfies Record<RunnerAction, RunnerActionSpec>;

type Specs = typeof RUNNER_ACTION_SPECS;

/** The actions recorded as a run request row. */
export type RunRequestAction = { [A in RunnerAction]: Specs[A] extends { runRequest: true } ? A : never }[RunnerAction];
export const RUN_REQUEST_ACTIONS: readonly RunRequestAction[] = RUNNER_ACTIONS.filter(
  (a): a is RunRequestAction => (RUNNER_ACTION_SPECS[a] as RunnerActionSpec).runRequest === true,
);

/** The outcome a successful answer to each action must carry. */
export const EXPECTED_OUTCOMES: Readonly<Record<RunnerAction, readonly RunnerOutcome[]>> = Object.fromEntries(
  RUNNER_ACTIONS.map((a) => [a, RUNNER_ACTION_SPECS[a].outcomes]),
) as unknown as Record<RunnerAction, readonly RunnerOutcome[]>;

/** Each gated action's capability, for the actions `capability` gates. */
function actionsGatedBy(capability: RunnerCapability): Readonly<Partial<Record<RunnerAction, RunnerCapability>>> {
  return Object.freeze(Object.fromEntries(
    RUNNER_ACTIONS.filter((a) => (RUNNER_ACTION_SPECS[a] as RunnerActionSpec).capability === capability).map((a) => [a, capability]),
  ));
}

/** The deploy actions (deploy, deploy_status, deploy_cancel, undeploy) → `deploy:1`. */
export const DEPLOY_ACTION_CAPABILITY = actionsGatedBy(DEPLOY_CAPABILITY);
/** The source actions — what a runner routes and whose `sources` claim it accepts. */
export const SOURCE_ACTIONS = ['list_sources', 'check_source'] as const satisfies readonly RunnerAction[];
/**
 * Every connection-inspection action — what a runner routes and whose
 * `inspectConnection` claim it accepts.
 */
export const INSPECT_CONNECTION_ACTIONS = ['inspect_connection_start', 'inspect_connection_status', 'inspect_connection_stop'] as const satisfies readonly RunnerAction[];

/** Whether a runner reporting `capabilities` may be sent `action`. */
export function runnerSupportsAction(capabilities: readonly string[], action: RunnerAction): boolean {
  const needed = (RUNNER_ACTION_SPECS[action] as RunnerActionSpec).capability;
  return needed === undefined || capabilities.includes(needed);
}

/** A pong's `capabilities`, kept to the known ones (deduplicated, catalog order); [] for anything malformed. */
export function parseRunnerCapabilities(raw: unknown): RunnerCapability[] {
  if (!Array.isArray(raw)) return [];
  return RUNNER_CAPABILITIES.filter((c) => raw.includes(c));
}

/** One allowlisted pipeline-name prefix a runner reports: `*` or CodePipeline name characters. */
export const PIPELINE_PREFIX_PATTERN = /^(?:\*|[A-Za-z0-9.@_-]{1,100})$/;
/** At most this many prefixes are stored per runner. */
export const MAX_PIPELINE_PREFIXES = 50;

/** A pong's `pipelinePrefixes`, valid ones only (deduplicated, at most {@link MAX_PIPELINE_PREFIXES}); [] for anything malformed. */
export function parsePipelinePrefixes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = [...new Set(raw.filter((p): p is string => typeof p === 'string' && PIPELINE_PREFIX_PATTERN.test(p)))];
  return out.slice(0, MAX_PIPELINE_PREFIXES);
}

/** Whether the runner's prefix allowlist covers `pipelineName` (as the runner's own check does; none reported = no match). */
export function pipelineNameMatchesPrefixes(pipelineName: string, prefixes: readonly string[]): boolean {
  return prefixes.some((p) => p === '*' || pipelineName.startsWith(p));
}

/** An AWS region name (`us-east-1`, `us-gov-west-1`). */
export const AWS_REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

// -----------------------------------------------------------------------------
// Runner labels and stacks
// -----------------------------------------------------------------------------

/**
 * A connector's NAME (the `label` column / field): free text the dashboard edits
 * at any time — 1-64 characters after trimming, any language, no control or
 * format characters (line breaks, NUL, bidi overrides). Unique per org among
 * non-revoked connectors, ignoring case (409 RUNNER_LABEL_TAKEN; a partial
 * unique index on lower(label)). The CLI finds a connector by its id or name.
 */
export const RUNNER_LABEL_MAX_LENGTH = 64;
/** What a name breaking the rule is told (after `name `). */
export const RUNNER_LABEL_MESSAGE = 'must be 1-64 characters, with no line breaks or other control characters';

const CONTROL_CHARS = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const CONTROL_CHARS_G = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** The stored form of a typed name: trimmed. */
export function normalizeRunnerLabel(raw: string): string {
  return raw.trim();
}

/** Why `label` is not a valid connector name (`name must be …`), or null when it is. Never echoes the value. */
export function runnerLabelError(label: string): string | null {
  const v = normalizeRunnerLabel(label);
  return v.length >= 1 && [...v].length <= RUNNER_LABEL_MAX_LENGTH && !CONTROL_CHARS.test(v) ? null : `name ${RUNNER_LABEL_MESSAGE}`;
}

/**
 * A name fit to LOG or show, from an untrusted source (a signed claim, a
 * runner's reply): control/format characters removed, whitespace runs
 * collapsed, capped at {@link RUNNER_LABEL_MAX_LENGTH}. Undefined when nothing
 * is left. Informational only — never compared, never a metric label.
 */
export function displayRunnerName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = [...raw.replace(CONTROL_CHARS_G, ' ').replace(/\s+/g, ' ').trim()].slice(0, RUNNER_LABEL_MAX_LENGTH).join('').trim();
  return v || undefined;
}

/** Every account connector stack WITH a runner starts with this (setup-account lists the account's stacks by it). */
export const RUNNER_STACK_PREFIX = 'pipeline-builder-runner-';

/**
 * CloudFormation stack name for a runner: `pipeline-builder-runner-<runnerId>`.
 * Named by the runner id, not its label, so two organizations' runners in one
 * AWS account never collide.
 */
export function runnerStackName(runnerId: string): string {
  return `${RUNNER_STACK_PREFIX}${runnerId}`;
}

/** A reporting-only account connector's stack (`setup-account --no-runner`): one per account and organization. */
export const REPORTING_STACK_PREFIX = 'pipeline-builder-reporting-';

/** The stack of a reporting-only account connector: `pipeline-builder-reporting-<orgId>`. */
export function reportingStackName(orgId: string): string {
  return `${REPORTING_STACK_PREFIX}${orgId}`;
}

/**
 * The region a runner's stack lives in, read from its endpoint (a Lambda
 * Function URL `https://<id>.lambda-url.<region>.on.aws/` or an API Gateway
 * stage `https://<id>.execute-api.<region>.amazonaws.com/…`). Null for any
 * other URL (and for none).
 */
export function runnerStackRegion(endpointUrl: string | null | undefined): string | null {
  const m = /^https:\/\/[^/.]+\.(?:lambda-url|execute-api)\.([a-z0-9-]+)\.(?:on\.aws|amazonaws\.com(?:\.cn)?)(?:[/:]|$)/.exec(endpointUrl ?? '');
  return m && AWS_REGION_PATTERN.test(m[1]!) ? m[1]! : null;
}

/** The secret (in the stack region) holding an org's registry pull credential, as `infra store-token --scope registry:push` names it. */
export function registryPullSecretName(orgId: string): string {
  return `pipeline-builder/${orgId}/registry-push`;
}

/** The command that stores an org's registry pull credential in a region (what `setup-account --deploy` checks first). */
export function registryPullCredentialCommand(region: string): string {
  return `pipeline-manager infra store-token --scope registry:push --region ${region}`;
}

/**
 * The oldest CDK bootstrap a deploy through a runner works with: version 21
 * gave the deploy role the CLI permissions (DescribeStackEvents, DeleteStack,
 * GetTemplate) the job's stack-state check, its cleanup of a failed first
 * deploy and an undeploy use through that role.
 */
export const MIN_CDK_BOOTSTRAP_VERSION = 21;

/** The command an operator runs to bootstrap a region for deploys (the CLI's own). */
export function cdkBootstrapCommand(region: string, qualifier?: string): string {
  return `pipeline-manager infra bootstrap --region ${region}${qualifier && qualifier !== 'hnb659fds' ? ` --qualifier ${qualifier}` : ''}`;
}

/**
 * How to turn deploys on for one of the caller's own runners without the CLI
 * (`enableDeploy` on a runner without `deploy:1`): the CloudFormation console
 * page that updates its stack, the parameters it sets, and what
 * `setup-account --deploy` would check first — the registry pull
 * credential in the stack region and a current CDK bootstrap in every region
 * the runner deploys to. Null for another org's runner (its owner's admins
 * update it) and when the stack's region can't be told.
 */
export interface EnableDeployLinkDto {
  consoleUrl: string;
  stackName: string;
  region: string;
  parameters: Record<string, string>;
  /** The Secrets Manager secret the deploy build pulls with (in {@link region}). */
  registrySecretName: string;
  /** Each needs a CDK bootstrap of {@link MIN_CDK_BOOTSTRAP_VERSION}+. */
  bootstrapRegions: string[];
}

/** The registry pull host (`host` or `host:port`) for a platform base URL, as setup-account derives it; null for no / a malformed URL. */
export function registryPullHostOf(platformBaseUrl: string | null | undefined): string | null {
  try {
    const u = new URL((platformBaseUrl ?? '').trim());
    return u.host || null;
  } catch {
    return null;
  }
}

/** {@link EnableDeployLinkDto} for a runner, or null when its stack's region can't be told (or there is no platform URL). */
export function enableDeployLink(a: {
  runnerId: string; orgId: string; functionUrl: string | null; regions: readonly string[]; platformBaseUrl: string | null | undefined;
}): EnableDeployLinkDto | null {
  const region = runnerStackRegion(a.functionUrl) ?? (a.regions.length === 1 ? a.regions[0]! : null);
  const registryPullHost = registryPullHostOf(a.platformBaseUrl);
  if (!region || !registryPullHost) return null;
  return {
    consoleUrl: enableDeployConsoleUrl({ runnerId: a.runnerId, region, orgId: a.orgId, registryPullHost }),
    stackName: runnerStackName(a.runnerId),
    region,
    parameters: enableDeployStackParameters({ orgId: a.orgId, registryPullHost }),
    registrySecretName: registryPullSecretName(a.orgId),
    bootstrapRegions: a.regions.length > 0 ? [...a.regions] : [region],
  };
}

/** The stack parameters `setup-account --deploy` sets to turn deploys on (the rest keep their defaults). */
export function enableDeployStackParameters(a: { orgId: string; registryPullHost: string }): Record<string, string> {
  return {
    EnableDeploy: 'true',
    RegistryPullHost: a.registryPullHost,
    RegistryCredentialSecretName: registryPullSecretName(a.orgId),
  };
}

/** The AWS console origin for a region's partition. */
function consoleOrigin(region: string): string {
  if (region.startsWith('us-gov-')) return 'https://console.amazonaws-us-gov.com';
  if (region.startsWith('cn-')) return 'https://console.amazonaws.cn';
  return `https://${region}.console.aws.amazon.com`;
}

/**
 * The CloudFormation console's Update stack page for a runner's stack, with
 * {@link enableDeployStackParameters} as `param_<Key>` values (the console
 * prefills them; the page states them too, for a console that does not).
 * The platform holds no AWS access: the operator applies the update in their
 * own account, and the runner reports `deploy:1` on its next pong.
 */
export function enableDeployConsoleUrl(a: { runnerId: string; region: string; orgId: string; registryPullHost: string }): string {
  const q = new URLSearchParams({ stackId: runnerStackName(a.runnerId) });
  for (const [k, v] of Object.entries(enableDeployStackParameters(a))) q.set(`param_${k}`, v);
  return `${consoleOrigin(a.region)}/cloudformation/home?region=${encodeURIComponent(a.region)}#/stacks/update/template?${q.toString()}`;
}

/**
 * The details of a `pong` (beside `outcome`), as a runner sends them — raw:
 * parse `capabilities` / `pipelinePrefixes` with {@link parseRunnerCapabilities}
 * / {@link parsePipelinePrefixes} before storing them.
 */
export interface RunnerPongDetails {
  regions?: unknown;
  runnerVersion?: unknown;
  capabilities?: unknown;
  pipelinePrefixes?: unknown;
  /** `events:1` only: {@link parseRunnerReporting}. */
  reporting?: unknown;
}

/** A 12-digit AWS account id. Stored and shown in plain form (pinning, not secrecy). */
export const AWS_ACCOUNT_ID_PATTERN = /^\d{12}$/;

/** Whether `v` is an ISO-8601 date-time string (`YYYY-MM-DDT…`, parseable) — what a reply's timestamps must be. */
export function isIsoDateTime(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What a runner echoes in every reply to a request it verified:
 * its connector id (the request's `aud`), the request id (`jti`), its AWS
 * account id and its name. The platform refuses a reply whose `runnerId` or
 * `requestId` is not the request's, and pins the connector to `accountId`.
 * `name` is informational (shown in logs), never checked.
 */
export interface RunnerReplyIdentity {
  runnerId: string;
  requestId: string;
  accountId?: string;
  /** The connector's home region (its stack's, the Lambda's AWS_REGION): pinned together with the account. */
  homeRegion?: string;
  /** The region the action acted in — echoed for an action whose signed claim names one ({@link claimRegion}). */
  region?: string;
  name?: string;
}

/** The region a signed request names (source listing/check, stored-token / connection inspect, deploy / undeploy), else undefined. */
export function claimRegion(c: { sources?: { region: string }; inspect?: { region: string }; inspectConnection?: { region: string }; deploy?: { region: string } }): string | undefined {
  return c.sources?.region ?? c.inspect?.region ?? c.inspectConnection?.region ?? c.deploy?.region;
}

/** A reply's `identity`: undefined when absent, null when malformed. */
export function parseRunnerReplyIdentity(raw: unknown): RunnerReplyIdentity | null | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.runnerId !== 'string' || !UUID_PATTERN.test(r.runnerId)) return null;
  if (typeof r.requestId !== 'string' || !UUID_PATTERN.test(r.requestId)) return null;
  if (r.accountId !== undefined && (typeof r.accountId !== 'string' || !AWS_ACCOUNT_ID_PATTERN.test(r.accountId))) return null;
  for (const k of ['homeRegion', 'region'] as const) {
    if (r[k] !== undefined && (typeof r[k] !== 'string' || !AWS_REGION_PATTERN.test(r[k] as string))) return null;
  }
  const name = displayRunnerName(r.name);
  return {
    runnerId: r.runnerId,
    requestId: r.requestId,
    ...(typeof r.accountId === 'string' ? { accountId: r.accountId } : {}),
    ...(typeof r.homeRegion === 'string' ? { homeRegion: r.homeRegion } : {}),
    ...(typeof r.region === 'string' ? { region: r.region } : {}),
    ...(name ? { name } : {}),
  };
}

/** The reporting health an `events:1` pong carries. */
export interface RunnerReportingHealth {
  /** Events waiting in the dead-letter queue (failed 3 times). */
  failedEvents: number;
  /** When the events Lambda last delivered an event to the platform (ISO), null when never. */
  lastEventAt: string | null;
}

/** A pong's `reporting`, or undefined when absent or malformed. */
export function parseRunnerReporting(raw: unknown): RunnerReportingHealth | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(r.failedEvents) || (r.failedEvents as number) < 0) return undefined;
  if (r.lastEventAt !== null && !isIsoDateTime(r.lastEventAt)) return undefined;
  return { failedEvents: r.failedEvents as number, lastEventAt: r.lastEventAt as string | null };
}

// -----------------------------------------------------------------------------
// Error codes
// -----------------------------------------------------------------------------

/**
 * Where a code comes from:
 *  - `platform` — the pipeline service answers with it (`code` of the error envelope);
 *  - `runner`   — a runner answers with it (`errorCode` of its 4xx/5xx body);
 *  - `recorded` — the platform records it on a request on its own (never an HTTP answer).
 * Any of them may end up as a failed request's `errorCode`.
 */
export type RunnerErrorCategory = 'platform' | 'runner' | 'recorded';

export interface RunnerErrorMeta {
  /** The HTTP status it is answered with; null for a `recorded` code. */
  readonly httpStatus: number | null;
  /**
   * The dispatcher delivers again on this code in a runner's 4xx answer (vs.
   * failing the request). Any 5xx is retried as a transport failure, whatever
   * its body says.
   */
  readonly retryable: boolean;
  readonly category: RunnerErrorCategory;
}

/** Every runner error code, with its metadata. */
export const RUNNER_ERRORS = {
  // -- The pipeline service's answers --
  RUNNERS_UNAVAILABLE: { httpStatus: 409, retryable: false, category: 'platform' },
  NO_RUNNER: { httpStatus: 409, retryable: false, category: 'platform' },
  RUNNER_UNREACHABLE: { httpStatus: 409, retryable: false, category: 'platform' },
  PIPELINE_NOT_FOUND_IN_RUNNERS: { httpStatus: 404, retryable: false, category: 'platform' },
  AMBIGUOUS_RUNNER: { httpStatus: 409, retryable: false, category: 'platform' },
  RUNNER_PING_FAILED: { httpStatus: 422, retryable: false, category: 'platform' },
  RUNNER_REVOKED: { httpStatus: 409, retryable: false, category: 'platform' },
  RUNNER_LIMIT: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Another non-revoked runner of the org already has this label (labels are how the CLI finds a runner). */
  RUNNER_LABEL_TAKEN: { httpStatus: 409, retryable: false, category: 'platform' },
  /**
   * The connector answered from a different AWS account than the one it was
   * pinned to: nothing is delivered to it until an admin confirms the new
   * account (POST …/runners/:id/confirm-account).
   */
  RUNNER_ACCOUNT_CHANGED: { httpStatus: 409, retryable: false, category: 'platform' },
  RUN_REQUEST_RATE_LIMITED: { httpStatus: 429, retryable: false, category: 'platform' },
  TOO_MANY_PENDING: { httpStatus: 429, retryable: false, category: 'platform' },
  RUNNER_PENDING: { httpStatus: 409, retryable: false, category: 'platform' },
  /** The org's effective signing key exists but cannot be decrypted (wrong master, rotated KMS key). That org only. */
  RUNNER_KEY_UNREADABLE: { httpStatus: 409, retryable: false, category: 'platform' },
  /** The org has no effective signing key (no shared key to fall back to). */
  RUNNER_KEY_MISSING: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Generate: the org already has a key. */
  RUNNER_KEY_EXISTS: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Rotate / mode switch / revoke while a rotation (a next or retiring key) or a mode switch is in progress. */
  RUNNER_KEY_TRANSITION_IN_PROGRESS: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Cancel with no next key, or finish with no retiring key. */
  RUNNER_KEY_NO_ROTATION: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Finish before the retiring key's retire_after. */
  RUNNER_KEY_RETIRE_TOO_EARLY: { httpStatus: 409, retryable: false, category: 'platform' },
  /** A key write (generate / rotate / finish / cancel / revoke) on an org in inherit mode. */
  RUNNER_KEY_INHERITED: { httpStatus: 409, retryable: false, category: 'platform' },
  /** A key-mode change on a root org (root orgs are always `own`). */
  RUNNER_KEY_MODE_ROOT_ORG: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Revoke: the typed confirmation is not the last {@link RUNNER_KEY_REVOKE_CONFIRM_CHARS} characters of the active kid. */
  RUNNER_KEY_CONFIRMATION_MISMATCH: { httpStatus: 400, retryable: false, category: 'platform' },
  // -- Deploys through a runner (the pipeline service's answers) --
  /** The runner does not list the `deploy:1` capability (an old bundle, or a stack without --deploy): update it with {@link DEPLOY_SETUP_COMMAND}. */
  RUNNER_DEPLOY_UNSUPPORTED: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Several runners can deploy this pipeline and none was named (`details.runners`: the deployable ones). */
  DEPLOY_RUNNER_REQUIRED: { httpStatus: 409, retryable: false, category: 'platform' },
  /** The runner named (or the only one) cannot deploy this pipeline (`details.reason`: a {@link DeployTargetReason}). */
  RUNNER_NOT_DEPLOYABLE: { httpStatus: 409, retryable: false, category: 'platform' },
  /** The pipeline already has a registry row: deploys through a runner are for a never-deployed pipeline only. */
  ALREADY_DEPLOYED: { httpStatus: 409, retryable: false, category: 'platform' },
  /**
   * Another deploy of this pipeline is active (`details.requestId`). Also what a
   * runner answers when its project already builds this pipeline for another
   * request id (the one platform code a runner may send: final, like any 4xx).
   */
  DEPLOY_IN_PROGRESS: { httpStatus: 409, retryable: false, category: 'platform' },
  /** The region asked for is not one of the runner's allowed regions (or several are and none was named). */
  DEPLOY_REGION_NOT_ALLOWED: { httpStatus: 409, retryable: false, category: 'platform' },
  /** The pipeline's pinned toolchain release ships no cdk-synth image speaking {@link DEPLOY_JOB_PROTOCOL_VERSION}. */
  TOOLCHAIN_TOO_OLD_FOR_DEPLOY: { httpStatus: 409, retryable: false, category: 'platform' },
  /** Cancel of a deploy that already finished. */
  DEPLOY_NOT_CANCELLABLE: { httpStatus: 409, retryable: false, category: 'platform' },
  /** DEPLOY_REQUESTS_PER_HOUR for the org. */
  DEPLOY_RATE_LIMITED: { httpStatus: 429, retryable: false, category: 'platform' },
  /** MAX_ACTIVE_DEPLOYS_PER_RUNNER deploys already active on the runner. */
  TOO_MANY_DEPLOYS: { httpStatus: 429, retryable: false, category: 'platform' },
  /** The deploy job's grant (or session) was refused (`details.reason`: a {@link DeployGrantRejectionReason}). */
  DEPLOY_GRANT_INVALID: { httpStatus: 401, retryable: false, category: 'platform' },
  // -- A runner's answers --
  SIGNATURE_INVALID: { httpStatus: 401, retryable: false, category: 'runner' },
  RUNNER_REFUSED: { httpStatus: 403, retryable: false, category: 'runner' },
  RUNNER_PERMISSION_DENIED: { httpStatus: 403, retryable: false, category: 'runner' },
  PIPELINE_NOT_FOUND: { httpStatus: 404, retryable: false, category: 'runner' },
  AMBIGUOUS_PIPELINE: { httpStatus: 409, retryable: false, category: 'runner' },
  PIPELINE_NOT_TAGGED: { httpStatus: 409, retryable: false, category: 'runner' },
  PIPELINE_IDENTITY_MISMATCH: { httpStatus: 409, retryable: false, category: 'runner' },
  /** The tagging index has not caught up with a fresh deploy (retried briefly). */
  NOT_YET_VISIBLE: { httpStatus: 409, retryable: true, category: 'runner' },
  /** The runner holds this request in flight with no final result yet. */
  DUPLICATE: { httpStatus: 409, retryable: true, category: 'runner' },
  /**
   * Anything unexpected inside the runner, or a reply the platform can't use
   * (an unknown code, a non-JSON 4xx). Final: a runner's own 4xx reply fails
   * the request. The runner answers it with a bare 500, which — like every
   * 5xx — the dispatcher retries as a transport failure (`http_5xx`), not by
   * this code.
   */
  RUNNER_ERROR: { httpStatus: 500, retryable: false, category: 'runner' },
  // -- A runner's answers to the deploy actions --
  /** The stack was not set up with --deploy (the platform clears the runner's stored capabilities). */
  DEPLOY_NOT_ENABLED: { httpStatus: 403, retryable: false, category: 'runner' },
  /** A pipeline tagged with this pipeline id already exists in the account (the platform links it instead). */
  PIPELINE_ALREADY_DEPLOYED: { httpStatus: 409, retryable: false, category: 'runner' },
  /** The deploy project is at its concurrent build limit (delivered again). */
  DEPLOY_BUSY: { httpStatus: 409, retryable: true, category: 'runner' },
  /** deploy_status / deploy_cancel: no such build in the runner's own deploy project. */
  DEPLOY_BUILD_NOT_FOUND: { httpStatus: 404, retryable: false, category: 'runner' },
  // -- A runner's answers to the source actions (check_source's refusals; list_sources uses only the first) --
  /** The region asked about is not one of the runner's allowed regions. */
  SOURCE_REGION_NOT_ALLOWED: { httpStatus: 403, retryable: false, category: 'runner' },
  /** No such CodeConnections connection in the account. */
  SOURCE_CONNECTION_NOT_FOUND: { httpStatus: 404, retryable: false, category: 'runner' },
  /** The connection exists but is not AVAILABLE (its handshake is pending, or it is in error). */
  SOURCE_CONNECTION_NOT_AVAILABLE: { httpStatus: 409, retryable: false, category: 'runner' },
  /** The connection ARN names another AWS account than the runner's. */
  SOURCE_CONNECTION_WRONG_ACCOUNT: { httpStatus: 409, retryable: false, category: 'runner' },
  /** The connection ARN names another region than the deploy's. */
  SOURCE_CONNECTION_WRONG_REGION: { httpStatus: 409, retryable: false, category: 'runner' },
  /** The connection is for another Git provider or server than the repository's host. */
  SOURCE_CONNECTION_WRONG_PROVIDER: { httpStatus: 409, retryable: false, category: 'runner' },
  /** A token-less GitHub source, and neither the owner's nor the org's GitHub token secret exists in the region. */
  GITHUB_TOKEN_MISSING: { httpStatus: 409, retryable: false, category: 'runner' },
  // -- A runner's answers to the connection inspection (its start also answers the source refusals above) --
  /** inspect_connection_status: no such build in the runner's own inspect project. */
  INSPECT_BUILD_NOT_FOUND: { httpStatus: 404, retryable: false, category: 'runner' },
  /** The inspect project lives in the runner stack's own region; the connection must be there too. */
  INSPECT_REGION_UNSUPPORTED: { httpStatus: 409, retryable: false, category: 'runner' },
  /** The inspect project is at its concurrent build limit. */
  INSPECT_BUSY: { httpStatus: 409, retryable: false, category: 'runner' },
  // -- Recorded by the platform --
  /** Not delivered within the request's lifetime. */
  /** A reply whose echoed connector id, request id or region is not the request's, or a success without the echo. */
  RUNNER_IDENTITY_MISMATCH: { httpStatus: null, retryable: false, category: 'recorded' },
  RUN_REQUEST_EXPIRED: { httpStatus: null, retryable: false, category: 'recorded' },
  /** A discovery probe that found nothing (probe rows only). */
  NO_MATCH: { httpStatus: null, retryable: false, category: 'recorded' },
  /**
   * The runner a queued request was routed to is no longer one its org may use
   * (an ancestor's runner un-shared from teams, or the team moved under another
   * parent): re-checked just before delivery, the request fails instead of
   * being sent, and the pipeline's stale link is cleared (the next run
   * rediscovers).
   */
  RUNNER_NOT_ELIGIBLE: { httpStatus: null, retryable: false, category: 'recorded' },
} as const satisfies Record<string, RunnerErrorMeta>;

export type RunnerErrorCode = keyof typeof RUNNER_ERRORS;
type CodesIn<C extends RunnerErrorCategory> = { [K in RunnerErrorCode]: (typeof RUNNER_ERRORS)[K]['category'] extends C ? K : never }[RunnerErrorCode];
/** Codes the pipeline service answers with on a runner path. */
export type RunnerApiErrorCode = CodesIn<'platform'>;
/** Codes a runner answers with. */
export type RunnerReplyErrorCode = CodesIn<'runner'>;
/** Codes the platform records on a request on its own. */
export type RunnerRecordedErrorCode = CodesIn<'recorded'>;

export const RUNNER_ERROR_CODES = Object.keys(RUNNER_ERRORS) as readonly RunnerErrorCode[];
const codesIn = <C extends RunnerErrorCategory>(c: C): readonly CodesIn<C>[] =>
  RUNNER_ERROR_CODES.filter((k): k is CodesIn<C> => RUNNER_ERRORS[k].category === c);
export const RUNNER_API_ERROR_CODES = codesIn('platform');
export const RUNNER_REPLY_ERROR_CODES = codesIn('runner');

/** Whether `code` is a known runner error code. */
export function isRunnerErrorCode(code: unknown): code is RunnerErrorCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(RUNNER_ERRORS, code);
}

/** The HTTP status a platform or runner code is answered with. */
export function runnerErrorStatus(code: RunnerApiErrorCode | RunnerReplyErrorCode): number {
  return RUNNER_ERRORS[code].httpStatus;
}

// -----------------------------------------------------------------------------
// Delivery failure classes
// -----------------------------------------------------------------------------

/**
 * Why a delivery attempt did not reach the runner, as recorded in a request's
 * `lastDeliveryError` (the runner's `NOT_YET_VISIBLE` / `DUPLICATE` and the
 * platform's `rediscovered` marker may appear there too). `dns_nxdomain` and
 * `aws_403_url_gone` (the Function URL was deleted or its auth changed) mark
 * the runner unreachable at once; the others count toward the threshold.
 */
export const RUNNER_DELIVERY_FAILURE_CLASSES = ['dns_nxdomain', 'aws_403_url_gone', 'conn_refused', 'timeout', 'http_5xx', 'http_429'] as const;
export type RunnerDeliveryFailureClass = (typeof RUNNER_DELIVERY_FAILURE_CLASSES)[number];

// -----------------------------------------------------------------------------
// Executions (CodePipeline's own states, as a started run reports them)
// -----------------------------------------------------------------------------

/** The execution states a Stop ends in (normalized: lower-case, no separators). */
export const STOPPED_EXECUTION_STATUSES = ['stopped', 'canceled', 'cancelled'] as const;

/** Execution states nothing further happens after (normalized: lower-case, no separators). */
export const TERMINAL_EXECUTION_STATUSES = ['succeeded', 'failed', ...STOPPED_EXECUTION_STATUSES, 'superseded'] as const;

/** An execution state, normalized as both lists spell them. */
function normalizeExecutionStatus(s: string): string {
  return s.toLowerCase().replace(/[\s_-]/g, '');
}

/** Whether a started run's `executionStatus` is final (case/dash-insensitive). */
export function isTerminalExecutionStatus(s: string | null | undefined): boolean {
  return !!s && (TERMINAL_EXECUTION_STATUSES as readonly string[]).includes(normalizeExecutionStatus(s));
}

/** Whether a started run's `executionStatus` is one a Stop ends in (case/dash-insensitive). */
export function isStoppedExecutionStatus(s: string | null | undefined): boolean {
  return !!s && (STOPPED_EXECUTION_STATUSES as readonly string[]).includes(normalizeExecutionStatus(s));
}

// -----------------------------------------------------------------------------
// The signed run request (compact JWS, EdDSA / Ed25519)
// -----------------------------------------------------------------------------

/** JWS header `typ`. */
export const RUN_REQUEST_TYP = 'pb-run+jwt';
/** JWS header `alg`. */
export const RUN_REQUEST_ALG = 'EdDSA';
/** Claim `iss`. */
export const RUN_REQUEST_ISS = 'pipeline-builder';

/** A run request lives this long, and its signed `exp` never exceeds it. */
export const RUN_REQUEST_TTL_MS = 600_000;
/** The longest `exp - iat` a runner accepts (= the request lifetime). */
export const RUN_REQUEST_MAX_LIFETIME_SECONDS = RUN_REQUEST_TTL_MS / 1000;
/** Clock skew a runner tolerates on `iat` / `exp`. */
export const RUN_REQUEST_CLOCK_SKEW_SECONDS = 120;

/** The claims a signed run request carries. */
export interface RunClaims {
  iss: string;
  /** The runner's id. */
  aud: string;
  /** The request id (a start's clientRequestToken; the runner's replay key). */
  jti: string;
  iat: number;
  exp: number;
  action: RunnerAction;
  /** Every action but `ping`. */
  pipelineId?: string;
  /** Where the pipeline was last seen — a lookup hint, never proof. */
  hint?: { region: string; pipelineName: string };
  /** stop and status only. */
  executionId?: string;
  /** deploy and undeploy only: what the runner's CodeBuild job runs. */
  deploy?: RunDeployClaim;
  /** deploy_status and deploy_cancel only: the deploy / undeploy request whose build is asked about (its `jti`). */
  deployRequestId?: string;
  /** deploy_status and deploy_cancel only: the build the runner answered `deploying` / `undeploying` with. */
  buildId?: string;
  /** list_sources and check_source only. */
  sources?: RunSourcesClaim;
  /** inspect_repository only. */
  inspect?: RunInspectClaim;
  /** inspect_connection_start, _status and _stop only. */
  inspectConnection?: RunInspectConnectionClaim;
  /** The connector's current name — informational (logs), never checked by the runner. */
  name?: string;
  requestedBy: string;
}

/**
 * The `deploy` claim block (actions `deploy` and `undeploy`). The runner
 * validates every field, KMS-encrypts `grant` under
 * {@link deployGrantEncryptionContext} and hands the job only that ciphertext
 * ({@link DEPLOY_JOB_ENV}.grantCiphertext): the cleartext grant never reaches
 * a CodeBuild env override (visible to BatchGetBuilds and CloudTrail).
 */
export interface RunDeployClaim {
  /** The single-use job grant ({@link DEPLOY_GRANT_PATTERN}). Never logged. */
  grant: string;
  /** {@link DEPLOY_JOB_PROTOCOL_VERSION} as the platform speaks it; the job refuses to run on a mismatch. */
  protocol: number;
  mode: DeployJobMode;
  region: string;
  /** The CodePipeline name (pipeline-core `deployedPipelineNames`). */
  pipelineName: string;
  /** The CloudFormation stack name (pipeline-core `deployedPipelineNames`). */
  stackName: string;
  /** The managed cdk-synth image of the pipeline's toolchain release, pinned by digest; the host is the runner stack's. */
  image: { repository: typeof DEPLOY_JOB_IMAGE_REPOSITORY; digest: string };
  /** The managed toolchain release that image belongs to. */
  toolchainRelease: string;
}

// -----------------------------------------------------------------------------
// Source connections (list_sources / check_source)
// -----------------------------------------------------------------------------

/**
 * The `sources` claim block (actions `list_sources` and `check_source`). The
 * runner's stack does not know which org it serves (a runner may be shared with
 * sub-organizations), so the platform names the asking org: the runner looks up
 * that org's GitHub token secrets only. `region` must be one of the runner's
 * allowed regions. Every field is checked by the runner before any AWS call.
 */
export interface RunSourcesClaim {
  /** The org asking (whose `<prefix>/<orgId>/github-token[/<owner>]` secrets are looked up). */
  orgId: string;
  /** The region the pipeline deploys to (connections are regional). */
  region: string;
  /**
   * The repository: its host (lowercased) and owner (first path segment).
   * Required everywhere but on check_source of a codestar connection: a saved
   * pipeline's codestar source records no host, so the deploy pre-check sends
   * none and the runner skips the provider match (existence, status, account
   * and region are still checked).
   */
  repository?: { host: string; owner: string };
  /** check_source only: the source the pipeline uses. */
  source?: RunSourceCheck;
}

/** What check_source checks: a CodeConnections connection, or a token-less GitHub source's token secret. */
export type RunSourceCheck = { type: 'codestar'; connectionArn: string } | { type: 'github' };

/** An org id as the platform signs it (a Mongo ObjectId or the system org's id): what may name a secret path segment. */
export const SOURCE_ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** A repository host (DNS name, lowercase). */
export const SOURCE_HOST_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** A repository owner / group segment. */
export const SOURCE_OWNER_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

/** check_source's refusals (a runner 4xx `errorCode`), in the order the runner checks them. */
export const SOURCE_CHECK_REFUSALS = [
  'SOURCE_REGION_NOT_ALLOWED', 'SOURCE_CONNECTION_NOT_FOUND', 'SOURCE_CONNECTION_NOT_AVAILABLE',
  'SOURCE_CONNECTION_WRONG_ACCOUNT', 'SOURCE_CONNECTION_WRONG_REGION', 'SOURCE_CONNECTION_WRONG_PROVIDER', 'GITHUB_TOKEN_MISSING',
] as const satisfies readonly RunnerErrorCode[];
export type SourceCheckRefusal = (typeof SOURCE_CHECK_REFUSALS)[number];

// -----------------------------------------------------------------------------
// Repository inspection with the stored GitHub token (inspect_repository)
// -----------------------------------------------------------------------------

/**
 * One GitHub API read the platform's repository analyzer asks for. The runner
 * builds the URL itself (`https://api.github.com/repos/<owner>/<repo>`, its
 * `/languages`, or `/contents/<path>?ref=<ref>`) — never from a string the
 * claim carries — and answers with only the fields the analyzer reads.
 */
export type RepositoryRead =
  | { kind: 'repo' }
  | { kind: 'languages' }
  | { kind: 'contents'; path: string; ref: string };

/**
 * The `inspect` claim block (action `inspect_repository`): read a github.com
 * repository with the org's stored GitHub token (the owner's secret when it
 * exists, else the org default — the deploy job's own rule), in an allowed
 * region. The token is read inside the account and is never returned or logged.
 */
export interface RunInspectClaim {
  /** The org asking (whose `<prefix>/<orgId>/github-token[/<owner>]` secret is read). */
  orgId: string;
  /** The region whose Secrets Manager holds the token (one of the runner's allowed regions). */
  region: string;
  /** The github.com repository. */
  repository: { owner: string; repo: string };
  /** At most {@link INSPECT_MAX_READS}, answered in order. */
  reads: RepositoryRead[];
}

/** Most reads one inspect_repository carries (the analyzer batches its reads per round). */
export const INSPECT_MAX_READS = 10;
/** Cap on ONE GitHub response the runner reads (bytes) — the analyzer's own per-file cap; larger answers 413. */
export const INSPECT_MAX_READ_BYTES = 128 * 1024;
/** Cap on the whole repository_reads reply (bytes); reads past it answer 413. */
export const INSPECT_MAX_REPLY_BYTES = 1024 * 1024;
/** Most entries of one directory listing the runner returns. */
export const INSPECT_MAX_LISTING_ENTRIES = 1000;
/** A repository name segment. */
export const INSPECT_REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

// -----------------------------------------------------------------------------
// Repository inspection through a CodeConnections connection (a CodeBuild job)
// -----------------------------------------------------------------------------

/**
 * The `inspectConnection` claim block. Start: clone `repository` on `branch`
 * through `connectionArn` (which must be AVAILABLE, in the runner's account and
 * in `region` — the runner stack's own region, where its inspect project is) and
 * collect a bounded snapshot. Status: how build `buildId` (one of this runner's
 * inspect builds) is doing, with the snapshot once it succeeded. The runner
 * builds the clone URL from the validated host and path only.
 */
export type RunInspectConnectionClaim =
  | {
    kind: 'start';
    region: string;
    connectionArn: string;
    repository: InspectConnectionRepository;
    /** '' = the repository's default branch. */
    branch: string;
    /** '' = the root. */
    subdirectory: string;
  }
  | { kind: 'status'; region: string; buildId: string }
  | { kind: 'stop'; region: string; buildId: string };

/** The repository a connection inspection clones: its host (lowercased) and its `owner/…/repo` path. */
export interface InspectConnectionRepository {
  host: string;
  path: string;
}

/** Most path segments a repository path has (a GitLab group may nest). */
const INSPECT_CONNECTION_MAX_SEGMENTS = 10;

/** Why `raw` is not a repository a connection inspection may clone, or null. */
export function inspectConnectionRepositoryProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not a repository';
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some((k) => k !== 'host' && k !== 'path')) return 'unexpected fields';
  if (typeof r.host !== 'string' || !SOURCE_HOST_PATTERN.test(r.host)) return 'malformed host';
  if (typeof r.path !== 'string') return 'malformed path';
  const segments = r.path.split('/');
  if (segments.length < 2 || segments.length > INSPECT_CONNECTION_MAX_SEGMENTS) return 'malformed path';
  if (segments.some((seg) => seg === '.' || seg === '..' || !SOURCE_OWNER_PATTERN.test(seg))) return 'malformed path';
  return null;
}

/** A connection inspection's state, as inspect_connection_status answers it. */
export const INSPECT_CONNECTION_STATES = ['queued', 'running', 'succeeded', 'failed', 'timed_out'] as const;
export type InspectConnectionState = (typeof INSPECT_CONNECTION_STATES)[number];

/**
 * Where a failed inspection failed: `source` — the clone (the connection can't
 * read the repository, or the branch isn't there); `build` — collecting the
 * snapshot; `other` — anything else.
 */
export const INSPECT_CONNECTION_FAILED_PHASES = ['source', 'build', 'other'] as const;
export type InspectConnectionFailedPhase = (typeof INSPECT_CONNECTION_FAILED_PHASES)[number];

/** How often the platform asks how an inspect build is doing. */
export const INSPECT_CONNECTION_POLL_MS = 5_000;
/** How long the platform waits for an inspect build in all, starting it included. */
export const INSPECT_CONNECTION_DEADLINE_MS = 6 * 60_000;
/** The inspect project's build timeout (runner-stack.json): CodeBuild stops a build past it. */
export const INSPECT_BUILD_TIMEOUT_MINUTES = 10;
/** The inspect project's name before the runner's name suffix (`pipeline-builder-inspect-<runnerId>`). */
export const INSPECT_PROJECT_PREFIX = 'pipeline-builder-inspect';
/** One of a runner's inspect builds: `pipeline-builder-inspect<suffix>:<uuid>`. */
export const INSPECT_BUILD_ID_PATTERN = /^pipeline-builder-inspect[A-Za-z0-9_-]{0,200}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Why the source options could not be listed (the picker falls back to pasting
 * an ARN and says why) — also why a stored-token read can't run:
 *  - `no_runner`: no runner can do it;
 *  - `runner_choice_required`: several can and none was named or is the obvious
 *    default — choose one (not `no_runner`, which would send someone to set one up);
 *  - `runner_unreachable` / `team_deploys_not_shared` / `rate_limited`: as named.
 */
export const SOURCE_OPTIONS_UNAVAILABLE_REASONS = ['no_runner', 'runner_choice_required', 'runner_unreachable', 'team_deploys_not_shared', 'rate_limited'] as const;
export type SourceOptionsUnavailableReason = (typeof SOURCE_OPTIONS_UNAVAILABLE_REASONS)[number];

// -----------------------------------------------------------------------------
// Per-org signing keys
// -----------------------------------------------------------------------------

/**
 * A signing key's lifecycle (`pipeline_runner_signing_keys.state`):
 *  - `next`     — published in the JWKS, not signing yet (signs from `activates_at`);
 *  - `active`   — signs every run request of the org (at most one per org);
 *  - `retiring` — published only, until `retire_after`;
 *  - `retired`  — gone from the JWKS; the row is kept for audit with its private key wiped.
 * At most one `next`, one `active` and one `retiring` per org (partial unique indexes).
 */
export const RUNNER_KEY_STATES = ['next', 'active', 'retiring', 'retired'] as const;
export type RunnerKeyState = (typeof RUNNER_KEY_STATES)[number];

/** The states a JWKS publishes (everything but `retired`). */
export const PUBLISHED_RUNNER_KEY_STATES = ['next', 'active', 'retiring'] as const satisfies readonly RunnerKeyState[];
export type PublishedRunnerKeyState = (typeof PUBLISHED_RUNNER_KEY_STATES)[number];

/** Why a key became `retired` (`pipeline_runner_signing_keys.retired_reason`). */
export const RUNNER_KEY_RETIRED_REASONS = ['finished', 'revoked', 'cancelled', 'mode_switch'] as const;
export type RunnerKeyRetiredReason = (typeof RUNNER_KEY_RETIRED_REASONS)[number];

/**
 * An org's key mode (`pipeline_runner_key_settings.mode`). `own`: the org signs
 * with its own keys. `inherit`: with its nearest `own` ancestor's. A missing
 * settings row means `inherit` for a sub-organization and `own` for a root org;
 * a root org is always `own`.
 */
export const RUNNER_KEY_MODES = ['inherit', 'own'] as const;
export type RunnerKeyMode = (typeof RUNNER_KEY_MODES)[number];

/** Where an org's own keys are in a rotation: none, a `next` key waiting to sign, or a `retiring` key still published. */
export const RUNNER_KEY_ROTATION_STATES = ['none', 'pending', 'overlap'] as const;
export type RunnerKeyRotationState = (typeof RUNNER_KEY_ROTATION_STATES)[number];

/** What a key-mode transition is (`pipeline_runner_key_settings.transition_kind`). */
export const RUNNER_KEY_TRANSITION_KINDS = ['to_own', 'to_inherit', 'ancestry'] as const;
export type RunnerKeyTransitionKind = (typeof RUNNER_KEY_TRANSITION_KINDS)[number];

/** A rotated-in `next` key starts signing this long after it is created (covers the runner's 10-minute JWKS cache and the route's 60 s cache). */
export const RUNNER_KEY_ACTIVATION_DELAY_MS = 10 * 60_000;
/** A key stays published (`retiring`) this long after it stops signing. */
export const RUNNER_KEY_RETIRE_WINDOW_MS = 60 * 60_000;
/** Each replica's decrypted-key cache re-checks the org's key version this often (the pub/sub backstop). */
export const RUNNER_KEY_CACHE_MS = 60_000;
/** The per-runner JWKS response is cached this long (`Cache-Control: public, max-age=60`, and server-side). */
export const RUNNER_JWKS_CACHE_SECONDS = 60;
/** Per-runner-id limit on the public JWKS route. */
export const RUNNER_JWKS_REQUESTS_PER_MINUTE = 10;
/** The per-IP backstop on the public JWKS route (generous: Lambdas share AWS egress addresses). */
export const RUNNER_JWKS_IP_REQUESTS_PER_MINUTE = 600;
/** Key writes (generate, rotate, cancel, finish, revoke, mode) per org per hour. */
export const RUNNER_KEY_WRITES_PER_HOUR = 5;
/** Revoke's typed confirmation: the last this-many characters of the active key id. */
export const RUNNER_KEY_REVOKE_CONFIRM_CHARS = 6;
/** The second age reminder is sent this many days after the first (which is sent at RUNNER_KEY_MAX_AGE_DAYS). */
export const RUNNER_KEY_AGE_FOLLOWUP_DAYS = 30;

/** The typed confirmation revoke requires for `kid`. */
export function runnerKeyRevokeConfirmation(kid: string): string {
  return kid.slice(-RUNNER_KEY_REVOKE_CONFIRM_CHARS);
}

/** Whole days from `since` to `now` (never negative; 0 when either date is unparseable). */
export function runnerKeyAgeDays(since: Date | string, now: Date | number = Date.now()): number {
  const from = typeof since === 'string' ? Date.parse(since) : since.getTime();
  const to = typeof now === 'number' ? now : now.getTime();
  return Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, Math.floor((to - from) / 86_400_000)) : 0;
}

// -----------------------------------------------------------------------------
// Runner link (pipeline_registry.runner_link_status)
// -----------------------------------------------------------------------------

/**
 * How a pipeline is linked to a runner:
 *  - `linked`    — `runner_id` is set (exactly one match, or a verified run);
 *  - `unlinked`  — never probed (a new registry row);
 *  - `not_found` — the last probe matched no runner (or the org has none);
 *  - `ambiguous` — the last probe matched two runners at the same level;
 *  - `checking`  — a probe is running.
 * A refresh that does not end in a single match keeps the old `runner_id` and
 * records its result in the detail; the status then names that result.
 */
export const RUNNER_LINK_STATUSES = ['linked', 'unlinked', 'not_found', 'ambiguous', 'checking'] as const;
export type RunnerLinkStatus = (typeof RUNNER_LINK_STATUSES)[number];

/** `pipeline_registry.runner_link_detail` — runner LABELS only, never an account id or a URL. */
export interface RunnerLinkDetail {
  /** Labels of the runners the last probe asked. */
  runnersChecked: string[];
  /** Labels of the runners that matched (two or more = ambiguous). */
  matched: string[];
  /** The code that ended the last probe without a single match (NO_RUNNER, AMBIGUOUS_RUNNER, PIPELINE_NOT_FOUND_IN_RUNNERS, …), else null. */
  errorCode: RunnerErrorCode | null;
}

/** Link-refresh requests per org per minute. */
export const RUNNER_LINK_REFRESHES_PER_MINUTE = 5;

// -----------------------------------------------------------------------------
// Health and tunable limits
// -----------------------------------------------------------------------------

/** Consecutive failed deliveries that mark a runner unreachable. */
export const UNREACHABLE_AFTER_FAILURES = 3;

/**
 * Each tunable runner limit's env name and default, as the env string a deploy
 * target declares (the deploy-contracts suite can read this literal). The
 * pipeline service parses them; each must be a whole number >= its minimum in
 * {@link RUNNER_TUNABLE_MINIMUMS}, else the default applies.
 *  - RUN_REQUESTS_PER_MINUTE — user start/stop requests per pipeline per minute;
 *  - MAX_PENDING_PER_ORG — pending (queued|delivering) user-initiated requests per org (429 TOO_MANY_PENDING above it; system-initiated runs queue past it);
 *  - MAX_IN_FLIGHT_PER_RUNNER — deliveries in flight to one runner;
 *  - RUNNER_HEALTH_PING_INTERVAL_SECONDS — every active runner is pinged this often;
 *  - RUNNER_UNHEALTHY_AFTER_PINGS — consecutive failed pings that mark it unreachable (a SIGNATURE_INVALID or RUNNER_REFUSED reply does at once);
 *  - RUNNER_KEY_MAX_AGE_DAYS — an active key this old earns an age reminder (and the badge);
 *  - DEPLOY_REQUESTS_PER_HOUR — deploys through a runner per org per hour (429 DEPLOY_RATE_LIMITED);
 *  - MAX_ACTIVE_DEPLOYS_PER_RUNNER — active (queued|delivering|deploying) deploys per runner (429 TOO_MANY_DEPLOYS);
 *  - RUNNER_DEPLOY_DEADLINE_MINUTES — an accepted deploy past this is cancelled and fails DEPLOY_TIMED_OUT;
 *  - RUNNER_DEPLOY_STATUS_POLL_SECONDS — each deploying request's build is polled (signed deploy_status) this often;
 *  - SOURCE_OPTIONS_REQUESTS_PER_MINUTE — source-option listings (a signed list_sources) per org per minute (above it the picker falls back to pasting an ARN);
 *  - SOURCE_OPTIONS_CACHE_SECONDS — how long one runner + region + repository's listing is reused.
 */
export const RUNNER_TUNABLE_DEFAULTS = {
  RUN_REQUESTS_PER_MINUTE: '6',
  MAX_PENDING_PER_ORG: '500',
  MAX_IN_FLIGHT_PER_RUNNER: '8',
  RUNNER_HEALTH_PING_INTERVAL_SECONDS: '60',
  RUNNER_UNHEALTHY_AFTER_PINGS: '2',
  RUNNER_KEY_MAX_AGE_DAYS: '365',
  DEPLOY_REQUESTS_PER_HOUR: '20',
  MAX_ACTIVE_DEPLOYS_PER_RUNNER: '2',
  RUNNER_DEPLOY_DEADLINE_MINUTES: '120',
  RUNNER_DEPLOY_STATUS_POLL_SECONDS: '30',
  SOURCE_OPTIONS_REQUESTS_PER_MINUTE: '30',
  SOURCE_OPTIONS_CACHE_SECONDS: '60',
} as const;
export type RunnerTunableEnv = keyof typeof RUNNER_TUNABLE_DEFAULTS;

/** The smallest value each tunable accepts. */
export const RUNNER_TUNABLE_MINIMUMS: Readonly<Record<RunnerTunableEnv, number>> = {
  RUN_REQUESTS_PER_MINUTE: 1,
  MAX_PENDING_PER_ORG: 1,
  MAX_IN_FLIGHT_PER_RUNNER: 1,
  RUNNER_HEALTH_PING_INTERVAL_SECONDS: 10,
  RUNNER_UNHEALTHY_AFTER_PINGS: 1,
  RUNNER_KEY_MAX_AGE_DAYS: 1,
  DEPLOY_REQUESTS_PER_HOUR: 1,
  MAX_ACTIVE_DEPLOYS_PER_RUNNER: 1,
  RUNNER_DEPLOY_DEADLINE_MINUTES: 15,
  RUNNER_DEPLOY_STATUS_POLL_SECONDS: 10,
  SOURCE_OPTIONS_REQUESTS_PER_MINUTE: 1,
  SOURCE_OPTIONS_CACHE_SECONDS: 5,
};

/** The bad values each warning sink was already told about (settings are re-read per request: warn once). */
const tunableWarned = new WeakMap<(message: string) => void, Set<string>>();

// eslint-disable-next-line no-console
const consoleWarn = (message: string): void => console.warn(message);

/**
 * Read one tunable from `env`: a whole number written in digits only
 * (`/^\d+$/` after trimming) at or above its minimum. Unset or blank is the
 * default; anything else (a fraction, sign, exponent, hex, unit, or a value
 * below the minimum) is the default too, with one `warn` per distinct value.
 */
export function runnerTunable(name: RunnerTunableEnv, env: Readonly<Record<string, string | undefined>>, warn: (message: string) => void = consoleWarn): number {
  const fallback = Number(RUNNER_TUNABLE_DEFAULTS[name]);
  const raw = (env[name] ?? '').trim();
  if (raw === '') return fallback;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (Number.isSafeInteger(n) && n >= RUNNER_TUNABLE_MINIMUMS[name]) return n;
  let seen = tunableWarned.get(warn);
  if (!seen) tunableWarned.set(warn, (seen = new Set()));
  const key = `${name}=${raw}`;
  if (!seen.has(key)) {
    seen.add(key);
    warn(`${name}=${JSON.stringify(raw)} is not a whole number of at least ${RUNNER_TUNABLE_MINIMUMS[name]} (digits only); using the default ${fallback}.`);
  }
  return fallback;
}

// -----------------------------------------------------------------------------
// Cache invalidation (Redis pub/sub)
// -----------------------------------------------------------------------------

/** The Redis pub/sub channel every pipeline replica subscribes to for key and pause changes. */
export const RUNNER_KEY_INVALIDATION_CHANNEL = 'runner-keys:invalidate';

/**
 * One invalidation message (JSON on {@link RUNNER_KEY_INVALIDATION_CHANNEL}),
 * published after the change COMMITS. Never carries key material.
 *  - `keys`  — drop the signer and JWKS cache entries of every org in `orgIds`
 *              (the changed org plus every descendant whose effective key org it is);
 *  - `pause` — the platform pause toggle changed; re-read it.
 */
export type RunnerKeyInvalidation =
  | { v: 1; kind: 'keys'; origin: string; orgIds: string[] }
  | { v: 1; kind: 'pause'; origin: string; paused: boolean };

/** Parse one channel message; null for anything malformed (ignored by subscribers). */
export function parseRunnerKeyInvalidation(raw: string): RunnerKeyInvalidation | null {
  let m: unknown;
  try { m = JSON.parse(raw); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  if (o.v !== 1 || typeof o.origin !== 'string') return null;
  if (o.kind === 'keys' && Array.isArray(o.orgIds) && o.orgIds.every((x) => typeof x === 'string')) {
    return { v: 1, kind: 'keys', origin: o.origin, orgIds: o.orgIds as string[] };
  }
  if (o.kind === 'pause' && typeof o.paused === 'boolean') return { v: 1, kind: 'pause', origin: o.origin, paused: o.paused };
  return null;
}

// -----------------------------------------------------------------------------
// Metrics
// -----------------------------------------------------------------------------

/** Metric names the key store, the sweep and the alert rules share. */
export const RUNNER_KEY_METRICS = {
  /** Gauge `{state}`: key rows per state across the deployment (retired included). */
  keys: 'pipeline_runner_signing_keys',
  /** Gauge: age in days of the OLDEST active key (no org label). */
  ageDays: 'pipeline_runner_signing_key_age_days',
  /** Gauge: active keys older than RUNNER_KEY_MAX_AGE_DAYS. */
  overAge: 'pipeline_runner_signing_keys_over_age',
  /** Gauge: orgs whose effective key could not be decrypted at the last attempt (the operator alert). */
  unreadable: 'pipeline_runner_signing_keys_unreadable',
  /** Counter `{source}`: cache entries dropped, source `pubsub` | `poll`. */
  invalidations: 'pipeline_runner_signing_key_invalidations_total',
} as const;

// -----------------------------------------------------------------------------
// Deploys through a runner (actions deploy / deploy_status / deploy_cancel / undeploy)
// -----------------------------------------------------------------------------

/** The statuses of a `deploy` request row. */
export const DEPLOY_REQUEST_STATUSES = ['queued', 'delivering', 'deploying', 'deployed', 'failed', 'expired', 'cancelled'] as const satisfies readonly RunRequestStatus[];
export type DeployRequestStatus = (typeof DEPLOY_REQUEST_STATUSES)[number];

/** The statuses of an `undeploy` request row (sent by the platform on purge; nobody cancels one). */
export const UNDEPLOY_REQUEST_STATUSES = ['queued', 'delivering', 'undeploying', 'undeployed', 'failed', 'expired'] as const satisfies readonly RunRequestStatus[];
export type UndeployRequestStatus = (typeof UNDEPLOY_REQUEST_STATUSES)[number];

/** A deploy in one of these is THE active deploy of its pipeline (partial unique index `pipeline_run_requests_one_active_deploy_uq`). */
export const ACTIVE_DEPLOY_STATUSES = ['queued', 'delivering', 'deploying'] as const satisfies readonly DeployRequestStatus[];
export type ActiveDeployStatus = (typeof ACTIVE_DEPLOY_STATUSES)[number];

/**
 * Where the deploy job is (the job's progress posts and its exported
 * PB_DEPLOY_STAGE; `queued` until the build starts). `cleaning`: deleting this
 * pipeline's own never-completed first stack (ROLLBACK_COMPLETE / DELETE_FAILED)
 * before deploying again. `removing`: an undeploy deleting the stack.
 */
export const DEPLOY_STAGES = [
  'queued', 'starting', 'authenticating', 'fetching', 'prechecking', 'cleaning', 'synthesizing', 'deploying', 'registering', 'removing', 'done',
] as const;
export type DeployStage = (typeof DEPLOY_STAGES)[number];

/** A deploy build's state as a runner reports it (CodeBuild's BuildStatus, normalized). */
export const DEPLOY_BUILD_STATES = ['in_progress', 'succeeded', 'failed', 'stopped', 'timed_out'] as const;
export type DeployBuildState = (typeof DEPLOY_BUILD_STATES)[number];

const CODEBUILD_BUILD_STATES: Readonly<Record<string, DeployBuildState>> = {
  IN_PROGRESS: 'in_progress',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  FAULT: 'failed',
  STOPPED: 'stopped',
  TIMED_OUT: 'timed_out',
};

/** CodeBuild's `buildStatus` → {@link DeployBuildState}: absent is still running, an unknown final status is `failed`. */
export function deployBuildState(codebuildStatus: string | null | undefined): DeployBuildState {
  if (!codebuildStatus) return 'in_progress';
  return Object.hasOwn(CODEBUILD_BUILD_STATES, codebuildStatus) ? CODEBUILD_BUILD_STATES[codebuildStatus]! : 'failed';
}

/** What kind of thing made a deploy fail — what the dashboard's next steps are keyed by. */
export const DEPLOY_FAILURE_CLASSES = ['account_setup', 'definition', 'aws_permission', 'cloudformation', 'image', 'platform', 'timeout', 'cancelled', 'unknown'] as const;
export type DeployFailureClass = (typeof DEPLOY_FAILURE_CLASSES)[number];

export interface RunnerDeployErrorMeta {
  readonly class: DeployFailureClass;
  /** Sending the same pipeline again (Retry / Change runner) can succeed without editing the pipeline. */
  readonly retryable: boolean;
  /** The failure's headline, one sentence — the dashboard's bold line and the deploy notification's subject. */
  readonly title: string;
}

/** A short name per failure class (the dashboard's fallback headline, a notification without a code's own title). */
export const DEPLOY_FAILURE_CLASS_LABELS: Readonly<Record<DeployFailureClass, string>> = {
  account_setup: 'Runner account setup',
  definition: 'Pipeline definition',
  aws_permission: 'AWS permissions',
  cloudformation: 'CloudFormation',
  image: 'Deploy image',
  platform: 'Platform',
  timeout: 'Timed out',
  cancelled: 'Cancelled',
  unknown: 'Unknown',
};

/**
 * Every deploy RESULT code: the job's (its result post and exported
 * PB_DEPLOY_RESULT) and the platform's own (grant refusals, deadline, cancel).
 * Recorded as a deploy request's `errorCode`; never an HTTP answer (those are
 * {@link RUNNER_ERRORS}), and no code is in both catalogs.
 */
export const RUNNER_DEPLOY_ERRORS = {
  /** The job's grant exchange was refused (reused, unknown, wrong state). */
  DEPLOY_GRANT_REJECTED: { class: 'platform', retryable: false, title: 'The deploy job\'s one-time credential was refused.' },
  /** The grant expired before the job exchanged it ({@link DEPLOY_GRANT_TTL_MS}): the build queued too long. */
  DEPLOY_GRANT_EXPIRED: { class: 'platform', retryable: true, title: 'The deploy job started too late to use its credential.' },
  /** The job could not read the pipeline through its session. */
  PIPELINE_FETCH_FAILED: { class: 'platform', retryable: true, title: 'The deploy job could not read this pipeline from the platform.' },
  /** A plugin of the pipeline did not resolve (lookup through the session). */
  PLUGIN_RESOLUTION_FAILED: { class: 'definition', retryable: false, title: 'A plugin this pipeline uses could not be resolved.' },
  /** The synthesized pipeline / stack names or region are not the ones the request named. */
  DEPLOY_TARGET_MISMATCH: { class: 'definition', retryable: false, title: 'The synthesized pipeline is not the one this deploy named.' },
  /** A stack of that name exists and is not this pipeline's (tagged for another pipeline, or untagged). */
  STACK_OWNED_BY_OTHER_PIPELINE: { class: 'definition', retryable: false, title: 'A stack with this pipeline\'s name already belongs to something else.' },
  /** The target region has no CDK bootstrap (`pipeline-manager bootstrap --region <r>`). */
  CDK_NOT_BOOTSTRAPPED: { class: 'account_setup', retryable: true, title: 'The target region has no CDK bootstrap.' },
  /** The region's CDK bootstrap is older than the toolchain needs. */
  CDK_BOOTSTRAP_OUTDATED: { class: 'account_setup', retryable: true, title: 'The target region\'s CDK bootstrap is too old for this pipeline.' },
  /** Secrets the pipeline needs are not in the account's Secrets Manager. */
  ACCOUNT_SECRETS_MISSING: { class: 'account_setup', retryable: true, title: 'Secrets this pipeline needs are not in the runner\'s AWS account.' },
  /** A bootstrap role refused an AWS call (or the permissions boundary did). */
  DEPLOY_PERMISSION_DENIED: { class: 'aws_permission', retryable: true, title: 'AWS refused an action the deploy needed.' },
  /** `cdk deploy` failed in CloudFormation. */
  CFN_DEPLOY_FAILED: { class: 'cloudformation', retryable: true, title: 'CloudFormation could not deploy the pipeline\'s stack.' },
  /** Deleting this pipeline's stack (cleaning a failed first deploy, or an undeploy) did not reach DELETE_COMPLETE. */
  STACK_DELETE_FAILED: { class: 'cloudformation', retryable: true, title: 'This pipeline\'s old stack could not be deleted.' },
  /** CodeBuild could not pull the cdk-synth image (registry credential or host). */
  DEPLOY_IMAGE_PULL_FAILED: { class: 'image', retryable: true, title: 'The runner\'s deploy project could not pull the deploy image.' },
  /** The image's deploy-job protocol is not the claim's ({@link DEPLOY_JOB_PROTOCOL_VERSION}). */
  DEPLOY_JOB_PROTOCOL_MISMATCH: { class: 'image', retryable: false, title: 'The deploy image speaks a different deploy protocol than the platform.' },
  /**
   * The synthesized stack has Docker image assets: the deploy build is never
   * privileged (no such mode exists on the runner), so a retry fails the same
   * way. A runtime guard — the stacks this product synthesizes carry none.
   */
  DEPLOY_NEEDS_PRIVILEGED: { class: 'image', retryable: false, title: 'This pipeline\'s stack carries a Docker image asset, which a runner cannot deploy.' },
  /** Past RUNNER_DEPLOY_DEADLINE_MINUTES, or CodeBuild's own timeout. */
  DEPLOY_TIMED_OUT: { class: 'timeout', retryable: true, title: 'The deploy did not finish in time.' },
  /** A person cancelled it. */
  DEPLOY_CANCELLED: { class: 'cancelled', retryable: true, title: 'The deploy was cancelled.' },
  /** Anything else inside the job. */
  DEPLOY_JOB_ERROR: { class: 'unknown', retryable: true, title: 'The deploy job failed.' },
} as const satisfies Record<string, RunnerDeployErrorMeta>;

export type RunnerDeployErrorCode = keyof typeof RUNNER_DEPLOY_ERRORS;
export const RUNNER_DEPLOY_ERROR_CODES = Object.keys(RUNNER_DEPLOY_ERRORS) as readonly RunnerDeployErrorCode[];

/** Whether `code` is a known deploy result error code. */
export function isRunnerDeployErrorCode(code: unknown): code is RunnerDeployErrorCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(RUNNER_DEPLOY_ERRORS, code);
}

/** The job's success result. */
export const DEPLOY_RESULT_OK = 'OK';
/** Everything a job may report as its result (PB_DEPLOY_RESULT / POST result): a fixed list — never a message, log line or ARN. */
export const DEPLOY_JOB_RESULT_CODES = [DEPLOY_RESULT_OK, ...RUNNER_DEPLOY_ERROR_CODES] as const;
export type DeployJobResultCode = typeof DEPLOY_RESULT_OK | RunnerDeployErrorCode;

export function isDeployJobResultCode(code: unknown): code is DeployJobResultCode {
  return code === DEPLOY_RESULT_OK || isRunnerDeployErrorCode(code);
}

/** Any code a failed deploy request may record: a deploy result code or a runner catalog code (delivery, refusal). */
export type DeployErrorCode = RunnerDeployErrorCode | RunnerErrorCode;

/** Runner answers that mean the account's runner setup refused the deploy (fixable there). */
const ACCOUNT_SETUP_RUNNER_CODES: readonly string[] = ['DEPLOY_NOT_ENABLED', 'RUNNER_REFUSED', 'RUNNER_PERMISSION_DENIED', 'RUNNER_DEPLOY_UNSUPPORTED'];

/**
 * A failed deploy's class and retryability from its recorded code: the
 * deploy catalog's own; a runner refusal of the setup is `account_setup`; a
 * pipeline already in the runner's account is `account_setup` and not
 * retryable (the platform registers that pipeline instead, so a Retry only
 * answers ALREADY_DEPLOYED); any other runner catalog code (not delivered, bad
 * signature, …) `platform`; an unknown code `unknown`. Null for no code.
 */
export function deployFailureOf(code: string | null | undefined): { failureClass: DeployFailureClass; retryable: boolean } | null {
  if (!code) return null;
  if (isRunnerDeployErrorCode(code)) return { failureClass: RUNNER_DEPLOY_ERRORS[code].class, retryable: RUNNER_DEPLOY_ERRORS[code].retryable };
  if (code === 'PIPELINE_ALREADY_DEPLOYED') return { failureClass: 'account_setup', retryable: false };
  if (ACCOUNT_SETUP_RUNNER_CODES.includes(code)) return { failureClass: 'account_setup', retryable: true };
  if (isRunnerErrorCode(code)) return { failureClass: 'platform', retryable: true };
  return { failureClass: 'unknown', retryable: true };
}

/** The title of a deploy that was never delivered (RUN_REQUEST_EXPIRED). */
export const DEPLOY_EXPIRED_TITLE = 'The deploy was not delivered to the pipeline runner within 10 minutes, so it expired.';

/**
 * A failed deploy's one-line headline: the deploy result code's own title; an
 * expiry's; else the failure class's label; else a plain "failed". The
 * dashboard refines runner catalog codes with the runner banner's copy.
 */
export function deployFailureTitle(code: string | null | undefined, failureClass: DeployFailureClass | null | undefined): string {
  if (isRunnerDeployErrorCode(code)) return RUNNER_DEPLOY_ERRORS[code].title;
  if (code === 'RUN_REQUEST_EXPIRED') return DEPLOY_EXPIRED_TITLE;
  return failureClass ? `The deploy failed (${DEPLOY_FAILURE_CLASS_LABELS[failureClass].toLowerCase()}).` : 'The deploy failed.';
}

/** Why a grant exchange was refused (`details.reason` of 401 DEPLOY_GRANT_INVALID; the rejections metric's `reason` label). */
export const DEPLOY_GRANT_REJECTION_REASONS = ['reused', 'expired', 'unknown', 'wrong_state'] as const;
export type DeployGrantRejectionReason = (typeof DEPLOY_GRANT_REJECTION_REASONS)[number];

// ---- Grant and session tokens ----

/** A deploy job grant: this prefix + 32 random bytes, base64url (single use, minted at queue time; only its sha256 is stored in clear). */
export const DEPLOY_GRANT_PREFIX = 'pb_dg_';
/** A deploy session token: this prefix + 32 random bytes, base64url (opaque; body only; valid to the deploy deadline). */
export const DEPLOY_SESSION_PREFIX = 'pb_ds_';
/** Random bytes in a grant / session token. */
export const DEPLOY_TOKEN_RANDOM_BYTES = 32;
export const DEPLOY_GRANT_PATTERN = /^pb_dg_[A-Za-z0-9_-]{43}$/;
export const DEPLOY_SESSION_PATTERN = /^pb_ds_[A-Za-z0-9_-]{43}$/;

/** The deploy project's QueuedTimeoutInMinutes (the runner stack's literal must equal it). */
export const DEPLOY_BUILD_QUEUED_TIMEOUT_MINUTES = 30;
/** Build provisioning (image pull, env start) on top of the queue, inside the grant's life. */
export const DEPLOY_GRANT_PROVISIONING_MARGIN_MS = 15 * 60_000;

/** A grant's life: queue + provisioning, never shorter than the delivery lifetime. */
export function deployGrantTtlMs(queuedTimeoutMinutes: number = DEPLOY_BUILD_QUEUED_TIMEOUT_MINUTES): number {
  return Math.max(RUN_REQUEST_TTL_MS, queuedTimeoutMinutes * 60_000 + DEPLOY_GRANT_PROVISIONING_MARGIN_MS);
}
/** {@link deployGrantTtlMs} for the stack's queue timeout (45 min). */
export const DEPLOY_GRANT_TTL_MS = deployGrantTtlMs();

/**
 * The runner stack's DeployTimeoutMinutes parameter (CodeBuild TimeoutInMinutes).
 * `max` is the platform's deploy deadline (RUNNER_DEPLOY_DEADLINE_MINUTES'
 * default, 120): a longer build would only be cancelled by the platform first
 * (DEPLOY_TIMED_OUT).
 */
export const DEPLOY_BUILD_TIMEOUT_MINUTES = {
  default: 60,
  min: 10,
  max: Number(RUNNER_TUNABLE_DEFAULTS.RUNNER_DEPLOY_DEADLINE_MINUTES),
} as const;

/** The KMS encryption context `purpose` the grant is wrapped under in the runner's account. */
export const DEPLOY_GRANT_KMS_PURPOSE = 'deploy-grant';

/** Every key of {@link deployGrantEncryptionContext} (the grant key's policy allows these and no other). */
export const DEPLOY_GRANT_KMS_CONTEXT_KEYS = ['runnerId', 'purpose', 'requestId'] as const;

/**
 * The KMS encryption context of a wrapped grant: only the RunnerRole encrypts
 * and only the DeployRole decrypts under it. `requestId` (the deploy request's
 * id = PB_REQUEST_ID) binds each ciphertext to ONE request: KMS refuses to
 * decrypt it under any other request's context.
 */
export function deployGrantEncryptionContext(runnerId: string, requestId: string): {
  runnerId: string; purpose: typeof DEPLOY_GRANT_KMS_PURPOSE; requestId: string;
} {
  return { runnerId, purpose: DEPLOY_GRANT_KMS_PURPOSE, requestId };
}

/** The KMS ciphertext blob of a grant, base64 (PB_DEPLOY_GRANT_CIPHERTEXT). */
export const DEPLOY_GRANT_CIPHERTEXT_PATTERN = /^[A-Za-z0-9+/]{16,4096}={0,2}$/;

// ---- The job ----

/** The managed image the deploy job runs (the pipeline's toolchain cdk-synth, pinned by digest). */
export const DEPLOY_JOB_IMAGE_REPOSITORY = 'system/cdk-synth';
/** An image digest. */
export const DEPLOY_IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * The deploy-job protocol the platform speaks. `pipeline-manager pipeline
 * deploy-job --protocol` prints the image's; a toolchain release records the
 * one its cdk-synth ships; the platform refuses an older release
 * (TOOLCHAIN_TOO_OLD_FOR_DEPLOY) and the job refuses a claim that differs
 * (DEPLOY_JOB_PROTOCOL_MISMATCH). Bump on any incompatible change to the
 * claim, the env, the session facade or the result codes.
 */
export const DEPLOY_JOB_PROTOCOL_VERSION = 1;

/**
 * The cdk-synth half's plugin-spec `metadata` key recording the deploy-job
 * protocol its image ships (`pipeline-manager pipeline deploy-job --protocol`).
 * The upload of that half copies it onto the release
 * (`toolchain_release.deploy_job_protocol`); a release without it cannot
 * deploy a pipeline through a runner (TOOLCHAIN_TOO_OLD_FOR_DEPLOY).
 */
export const DEPLOY_JOB_PROTOCOL_METADATA_KEY = 'pb:deploy-job:protocol';

/** The protocol a cdk-synth row's `metadata` records (a whole number >= 1, as a number or digit string), else null. */
export function deployJobProtocolFromMetadata(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = (metadata as Record<string, unknown>)[DEPLOY_JOB_PROTOCOL_METADATA_KEY];
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,6}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** What the job does: deploy the pipeline, or delete its stack (only when tagged for this pipeline). */
export const DEPLOY_JOB_MODES = ['deploy', 'undeploy'] as const;
export type DeployJobMode = (typeof DEPLOY_JOB_MODES)[number];

/** Every env name of the deploy job. The runner overrides only {@link DEPLOY_JOB_OVERRIDE_ENV}; the job exports {@link DEPLOY_JOB_EXPORTED_VARIABLES}. */
export const DEPLOY_JOB_ENV = {
  requestId: 'PB_REQUEST_ID',
  pipelineId: 'PB_PIPELINE_ID',
  region: 'PB_TARGET_REGION',
  pipelineName: 'PB_PIPELINE_NAME',
  stackName: 'PB_STACK_NAME',
  grantCiphertext: 'PB_DEPLOY_GRANT_CIPHERTEXT',
  toolchainRelease: 'PB_TOOLCHAIN_RELEASE',
  protocol: 'PB_DEPLOY_PROTOCOL',
  mode: 'PB_JOB_MODE',
  result: 'PB_DEPLOY_RESULT',
  stage: 'PB_DEPLOY_STAGE',
} as const;
export type DeployJobEnvName = (typeof DEPLOY_JOB_ENV)[keyof typeof DEPLOY_JOB_ENV];

/** The job's exported variables (read back through BatchGetBuilds by deploy_status). */
export const DEPLOY_JOB_EXPORTED_VARIABLES = [DEPLOY_JOB_ENV.result, DEPLOY_JOB_ENV.stage] as const;
/** The only env overrides the runner passes to StartBuild. */
export const DEPLOY_JOB_OVERRIDE_ENV = [
  DEPLOY_JOB_ENV.requestId, DEPLOY_JOB_ENV.pipelineId, DEPLOY_JOB_ENV.region, DEPLOY_JOB_ENV.pipelineName, DEPLOY_JOB_ENV.stackName,
  DEPLOY_JOB_ENV.grantCiphertext, DEPLOY_JOB_ENV.toolchainRelease, DEPLOY_JOB_ENV.protocol, DEPLOY_JOB_ENV.mode,
] as const;

/** The runner stack's deploy CodeBuild project. */
export function deployProjectName(runnerId: string): string {
  return `pipeline-builder-runner-deploy-${runnerId}`;
}

/** Its CloudWatch log group. */
export function deployLogGroupName(runnerId: string): string {
  return `/aws/codebuild/${deployProjectName(runnerId)}`;
}

/** Where to look in the runner's account for a deploy's build logs. Never an account id (a build id is `<project>:<uuid>`). */
export interface DeployLogHint {
  project: string;
  logGroup: string;
  buildId: string | null;
}

export function deployLogHint(runnerId: string, buildId: string | null): DeployLogHint {
  return { project: deployProjectName(runnerId), logGroup: deployLogGroupName(runnerId), buildId };
}

/** The command that turns deploys on for a runner. */
export const DEPLOY_SETUP_COMMAND = 'pipeline-manager infra setup-account --deploy';

// ---- The session facade (the job's only platform surface) ----

/** The facade routes under `/api/pipelines/runner/deploys/:requestId/`. `session` exchanges the grant; the rest take the session token. */
export const DEPLOY_SESSION_LEAVES = ['session', 'pipeline', 'plugin-lookup', 'progress', 'registry', 'result'] as const;
export type DeploySessionLeaf = (typeof DEPLOY_SESSION_LEAVES)[number];

export function runnerDeployPath(requestId: string, leaf: DeploySessionLeaf): string {
  return `/api/pipelines/runner/deploys/${encodeURIComponent(requestId)}/${leaf}`;
}

// ---- Runner replies to the deploy actions (details beside `outcome`) ----

/** `deploying` / `undeploying` (the build started, or the one already running for this request id). */
export interface RunnerDeployStartedReply {
  buildId: string;
}

/** `deploy_status`: state, stage and result code only — never logs, messages or ARNs. */
export interface RunnerDeployStatusReply {
  buildState: DeployBuildState;
  stage: DeployStage | null;
  resultCode: DeployJobResultCode | null;
}

/** `deploy_cancelled` (StopBuild accepted; the final status comes from the poll). */
export interface RunnerDeployCancelledReply {
  buildState: DeployBuildState;
}

// ---- Runner selection and purge ----

/**
 * Why a purge left a pipeline's stack in the customer's account instead of
 * asking its runner to remove it (purge result `stackRetained.reason`, the 409's
 * `details.stackRetainedReason`, and the deleted-pipeline row's notice).
 * `undeploy_not_queued`: an undeploy through a capable runner was planned, but
 * queueing it failed after the purge landed.
 */
export const STACK_RETAINED_REASONS = ['no_runner', 'runner_not_deploy_capable', 'toolchain_too_old', 'no_stack', 'undeploy_not_queued'] as const;
export type StackRetainedReason = (typeof STACK_RETAINED_REASONS)[number];

/** Why an eligible runner cannot deploy a pipeline (`GET …/deploy-targets`, `details.reason` of RUNNER_NOT_DEPLOYABLE). */
export const DEPLOY_TARGET_REASONS = ['deploy_not_enabled', 'unhealthy', 'prefix_mismatch', 'team_deploys_not_shared', 'region'] as const;
export type DeployTargetReason = (typeof DEPLOY_TARGET_REASONS)[number];

/**
 * How a connector was chosen when the caller named none, in precedence order:
 * the pipeline's last deploy runner, the org's default connector (an explicit
 * one, or the only eligible connector), the only usable connector, the
 * caller's last-used one. (`explicit`: the caller named it.)
 */
export const RUNNER_PICK_SOURCES = ['explicit', 'pipeline_last_deploy', 'org_default', 'only_usable', 'last_used'] as const;
export type RunnerPickSource = (typeof RUNNER_PICK_SOURCES)[number];

/** The connector (and region) used when the caller names none, and why. */
export interface RunnerPickDto {
  runnerId: string;
  /** Its preselected region: the pipeline's last deploy region, the default's home region (when allowed), else its only region; null = choose. */
  region: string | null;
  via: RunnerPickSource;
}

/** The org's default connector could not be used for this choice, and why. */
export interface DefaultRunnerSkippedDto {
  runnerId: string;
  label: string;
  reason: DeployTargetReason;
}

// ---- Metrics ----

/** Metric names the deploy path and its alerts share. */
export const RUNNER_DEPLOY_METRICS = {
  /** Counter `{outcome}`: finished deploys (deployed | failed | expired | cancelled). */
  deploys: 'pipeline_runner_deploys_total',
  /** Counter `{class}`: failed deploys by {@link DeployFailureClass} (RunnerDeployPlatformFailures on class="platform"). */
  failuresByClass: 'pipeline_runner_deploy_failures_total',
  /** Histogram: accepted → finished. */
  duration: 'pipeline_runner_deploy_duration_seconds',
  /** Gauge: deploying requests past their deadline (RunnerDeployStuck). */
  overdue: 'pipeline_runner_deploys_overdue',
  /** Counter `{reason}`: refused grant exchanges by {@link DeployGrantRejectionReason} (RunnerDeployGrantReuse on reason="reused"). */
  grantRejections: 'pipeline_runner_deploy_grant_rejections_total',
} as const;

// -----------------------------------------------------------------------------
// DTOs (HTTP bodies; dates are ISO strings)
// -----------------------------------------------------------------------------

/** One of an org's published keys. Never key material: id, state and dates only. */
export interface RunnerSigningKeySummary {
  /** RFC 7638 thumbprint (the JWK `kid`). */
  kid: string;
  state: PublishedRunnerKeyState;
  createdAt: string;
  /** User id of whoever created it (the registering user for an auto-created first key); null when unknown. */
  createdBy: string | null;
  /** `next`: when it starts signing. `active` / `retiring`: when it started signing. */
  activatesAt: string;
  /** `retiring` only: when it leaves the JWKS (and Finish now is allowed). */
  retireAfter: string | null;
  /** Whole days since `activatesAt` (0 for `next`). */
  ageDays: number;
}

/** `signingKey` on `GET /pipelines/runners`. */
export interface RunnerSigningKeyDto {
  mode: RunnerKeyMode;
  /** True for a root org (always `own`; no mode switch). */
  isRootOrg: boolean;
  /** This org's OWN keys (all null in inherit mode outside a transition). */
  active: RunnerSigningKeySummary | null;
  next: RunnerSigningKeySummary | null;
  retiring: RunnerSigningKeySummary | null;
  rotation: RunnerKeyRotationState;
  /** In inherit mode: the effective key org (nearest `own` ancestor). Null in own mode. */
  inheritedFrom: { orgId: string; orgName: string; activeKid: string | null; rotation: RunnerKeyRotationState } | null;
  /** Descendant teams whose effective key org is this org (a parent's card: "Used by 3 teams"). */
  inheritingTeams: number;
  /** Their names, for the rotate / revoke / mode dialogs. */
  inheritingTeamNames: string[];
  /** Runners (own + those teams') that verify with this org's keys. */
  inheritingRunners: number;
  /** A mode switch or ancestry change in progress, else null. */
  transition: { kind: RunnerKeyTransitionKind; switchAt: string; until: string } | null;
  /** The effective key cannot be decrypted: no actions, the operator must fix it. */
  unreadable: boolean;
  /** RUNNER_KEY_MAX_AGE_DAYS as configured (the badge threshold). */
  maxAgeDays: number;
}

/** Where a {@link RunnerKeyServiceUnavailableError} came from: the org's KMS config lookup, or KMS itself. */
export const RUNNER_KEY_SERVICE_SOURCES = ['kms_config', 'kms'] as const;
export type RunnerKeyServiceSource = (typeof RUNNER_KEY_SERVICE_SOURCES)[number];

/**
 * A signing key could not be USED for a reason that is not the key: the
 * per-org KMS config lookup (platform) failed, or KMS could not be reached
 * (network, throttling, a 5xx). Transient — it says nothing about the stored
 * ciphertext, so it is never RUNNER_KEY_UNREADABLE (no unreadable gauge, no
 * operator notice): the caller answers 409 RUNNERS_UNAVAILABLE and a queued
 * request stays queued. Only a real decrypt failure of the ciphertext (wrong
 * master, tampered or wrong-org blob, a KMS key that refuses it) is
 * RUNNER_KEY_UNREADABLE.
 */
export class RunnerKeyServiceUnavailableError extends Error {
  /** The catalog code this maps to. */
  readonly code = 'RUNNERS_UNAVAILABLE' as const satisfies RunnerApiErrorCode;
  /** The unavailable reason it answers with (`details.reason`): never the operator pause. */
  readonly reason = 'key_service' as const satisfies RunnersUnavailableReason;

  constructor(readonly source: RunnerKeyServiceSource, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RunnerKeyServiceUnavailableError';
  }
}

/** Whether `err` is a {@link RunnerKeyServiceUnavailableError} (by name too: bundles may carry their own copy of the class). */
export function isRunnerKeyServiceUnavailable(err: unknown): err is RunnerKeyServiceUnavailableError {
  return err instanceof RunnerKeyServiceUnavailableError
    || (err instanceof Error && err.name === 'RunnerKeyServiceUnavailableError' && (err as { code?: unknown }).code === 'RUNNERS_UNAVAILABLE');
}

/**
 * Why runners are unavailable (`available: false`, and `details.reason` of a
 * 409 RUNNERS_UNAVAILABLE): `paused` — the operator's pause toggle;
 * `encryption_not_configured` — the deployment is not set up; `key_service` — a transient key-service failure (the org's KMS config
 * lookup or KMS itself, {@link RunnerKeyServiceUnavailableError}) while
 * resolving a signing key: queued runs retry on their own. Only the first
 * two are ever a deployment-wide `available: false`.
 */
export const RUNNERS_UNAVAILABLE_REASONS = ['paused', 'encryption_not_configured', 'key_service'] as const;
export type RunnersUnavailableReason = (typeof RUNNERS_UNAVAILABLE_REASONS)[number];

/** One runner on `GET /pipelines/runners`. Never an AWS account id. */
export interface PipelineRunnerDto {
  id: string;
  orgId: string;
  label: string;
  /** Only for the OWNING org's admins (null everywhere else). A secret. */
  functionUrl: string | null;
  shareWithTeams: boolean;
  version: string | null;
  regions: string[];
  health: RunnerHealth;
  status: RunnerStatus;
  lastDeliveryAt: string | null;
  createdAt: string;
  /** Absolute: PLATFORM_BASE_URL + {@link runnerJwksPath}(id). */
  jwksUrl: string;
  /** Pipelines linked to this runner (`pipeline_registry.runner_id`). */
  pipelineCount: number;
  /** What its bundle reported in its last pong (`deploy:1`: deploys enabled). */
  capabilities: RunnerCapability[];
  /** Teams this runner is shared with may also DEPLOY through it (off by default; needs shareWithTeams). */
  shareDeploysWithTeams: boolean;
  /** The pipeline-name prefixes its stack allows (`*` = all), as its last pong reported them. */
  pipelinePrefixes: string[];
  /** For the owning org's admins, on an active runner without `deploy:1`: turn deploys on in the AWS console. */
  enableDeploy: EnableDeployLinkDto | null;
  /** The AWS account the connector is pinned to (plain form); null until its first identity reply. */
  awsAccountId: string | null;
  /** Its home region, pinned together with the account. */
  awsHomeRegion: string | null;
  /** A DIFFERENT account (or home region) a later reply came from: nothing is delivered until an admin confirms it (confirm-account). */
  accountMismatchId: string | null;
  homeRegionMismatch: string | null;
  /** EventBridge reporting health from its last events:1 pong; null when reporting is off (or unknown). */
  reporting: { failedEvents: number; lastEventAt: string | null } | null;
  /** The viewing org's default connector (explicitly, or as its only eligible one). */
  isDefault: boolean;
}

/** A parent org's runner shared with this team (signed with the parent's effective key). */
export interface InheritedPipelineRunnerDto extends PipelineRunnerDto {
  fromOrgId: string;
  fromOrgName: string;
}

/** `GET /pipelines/runners`. */
export interface PipelineRunnersListDto {
  available: boolean;
  unavailableReason: RunnersUnavailableReason | null;
  platformEgressIps: string[] | null;
  own: PipelineRunnerDto[];
  inherited: InheritedPipelineRunnerDto[];
  /** Null while runners are unavailable. */
  signingKey: RunnerSigningKeyDto | null;
  /** The org's default connector: its explicit one, else its only eligible connector; null when neither. */
  defaultRunnerId: string | null;
  /** The default was set by an admin (false: implicit — the only eligible connector, or none). */
  defaultExplicit: boolean;
}

/** `GET /pipelines/:pipelineId/runner-link` (and the 202 of `POST …/runner-link/refresh`, with `status: 'checking'`). */
export interface RunnerLinkDto {
  pipelineId: string;
  status: RunnerLinkStatus;
  /**
   * The linked runner, when `runner_id` is set (it may be kept through a failed refresh).
   * `isOwn`: the caller's org owns it (false for an ancestor's shared runner) — what
   * decides "shared by …" and the Test action, never inferred from `ownerOrgName`.
   * `ownerOrgName` is set for every runner that is not the caller's own.
   */
  runner: {
    id: string;
    label: string;
    health: RunnerHealth;
    lastDeliveryAt: string | null;
    ownerOrgName: string | null;
    isOwn: boolean;
    /** What its bundle reported in its last pong (`deploy:1`: a purge removes the pipeline's stack through it). */
    capabilities: RunnerCapability[];
  } | null;
  checkedAt: string | null;
  detail: RunnerLinkDetail | null;
  /** The platform pause toggle is on (the pipeline page's banner). */
  deliveriesPaused: boolean;
}

/**
 * `deployment` on each row of `GET /pipelines/deleted` (the Recently deleted
 * list): what a PURGE of the tombstone does to its stack. Null when the
 * pipeline has no registration (nothing deployed, nothing to remove).
 */
export interface DeletedPipelineDeploymentDto {
  stackName: string | null;
  region: string | null;
  /** The registry row's linked runner (labels only), or null. */
  runner: { id: string; label: string; capabilities: RunnerCapability[] } | null;
  /**
   * A purge sends that runner an `undeploy` and the stack goes with the
   * pipeline (an active runner listing `deploy:1`, and a stack name and region
   * to remove). False: the stack stays in the account — remove it with
   * `cdk destroy` / CloudFormation (and a purge needs `?force=true`).
   */
  stackRemovedOnPurge: boolean;
}

/** One row of `GET /pipelines/admin/runner-signing-keys` (operators). Never key material. */
export interface RunnerKeyStatusRow {
  orgId: string;
  orgName: string | null;
  mode: RunnerKeyMode;
  inheritedFrom: { orgId: string; orgName: string | null } | null;
  /** The org's own active key (null in inherit mode or before the first key). */
  activeKid: string | null;
  keyAgeDays: number | null;
  rotation: RunnerKeyRotationState;
  /** A mode switch or ancestry change is in progress. */
  inTransition: boolean;
  overAge: boolean;
  unreadable: boolean;
  /** The org's own non-revoked runners. */
  runnerCount: number;
}

/** `GET|PUT /pipelines/admin/runner-deliveries` — the platform pause toggle. */
export interface RunnerDeliveriesDto {
  paused: boolean;
  pausedAt: string | null;
  pausedBy: string | null;
  reason: string | null;
}

/**
 * THE answer of Run (`POST /pipelines/:id/executions`, 202), Stop
 * (`POST /pipelines/:id/executions/:executionId/stop`, 202) and plugin-upgrade's
 * redeploy (`redeploy` of each upgraded pipeline). Poll
 * `GET /pipelines/:id/run-requests/:requestId` for progress.
 */
export interface QueuedRunRequestDto {
  requestId: string;
  status: PendingRunRequestStatus;
  runnerLabel: string;
}

/** One key the per-runner JWKS publishes. */
export interface RunnerPublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  use: 'sig';
  alg: 'EdDSA';
}

/** `GET /pipelines/runner/runners/:runnerId/jwks.json`. */
export interface RunnerJwksDto {
  keys: RunnerPublicJwk[];
}

// ---- Register deployment DTOs ----

/** One runner on `GET /pipelines/:pipelineId/register-runners`. Never an account id or a URL. */
export interface RegisterRunnerDto {
  id: string;
  label: string;
  /** The caller's org owns it (false for an ancestor's shared runner). */
  isOwn: boolean;
  /** Set for every runner that is not the caller's own. */
  ownerOrgName: string | null;
  /** Its allowed regions (the dialog fills the Region field from a single one). */
  regions: string[];
  /** `unreachable`: a link probe through it fails until it answers again. */
  health: RunnerHealth;
}

/**
 * `GET /pipelines/:pipelineId/register-runners` (`pipelines:read`) — what the
 * Register deployment dialog needs: every runner the org can register the
 * pipeline with (deploys enabled or not — registering only links), and the
 * pipeline's registration state.
 */
export interface RegisterRunnersDto {
  pipelineId: string;
  /** False when deliveries are paused or runner secrets are not set up: no runner can link it. */
  available: boolean;
  unavailableReason: RunnersUnavailableReason | null;
  /** Empty when not `available`. */
  runners: RegisterRunnerDto[];
  /** It has a registry row now. */
  registered: boolean;
  /** Any pipeline event was ever ingested for it — false and not registered: never deployed. */
  hasEvents: boolean;
  /** The runner it is linked to now — only while the link status is `linked` (null otherwise). */
  linkedRunnerId: string | null;
}

// ---- Deploy DTOs ----

/** One eligible runner on `GET /pipelines/:pipelineId/deploy-targets`. Never an account id or a URL. */
export interface DeployTargetRunnerDto {
  id: string;
  label: string;
  /** The AWS account and home region the connector is pinned to (its secondary line); null until known. */
  awsAccountId: string | null;
  awsHomeRegion: string | null;
  /** The caller's org owns it (false for an ancestor's shared runner). */
  isOwn: boolean;
  /** Set for every runner that is not the caller's own. */
  ownerOrgName: string | null;
  /** Its allowed regions (a deploy into one of them; required in the body when there are several). */
  regions: string[];
  deployable: boolean;
  /** Null when deployable. */
  reason: DeployTargetReason | null;
  /** The caller's own runner with deploys off (`deploy_not_enabled`): turn them on in the AWS console. */
  enableDeploy: EnableDeployLinkDto | null;
  /** The org's default connector (explicitly, or as its only eligible one). */
  isDefault: boolean;
}

/** What both deploy-target listings answer: the eligible runners for a pipeline name. */
export interface DeployTargetsBaseDto {
  available: boolean;
  unavailableReason: RunnersUnavailableReason | null;
  /** Every eligible runner, deployable or not. */
  runners: DeployTargetRunnerDto[];
  /**
   * The runner (and region) a deploy that names none uses — the pipeline's
   * last deploy runner, the org default, the only deployable runner, or the
   * caller's last-used one, first that can deploy it ({@link RUNNER_PICK_SOURCES});
   * null: several can and none is the obvious one (choose).
   */
  preferred: RunnerPickDto | null;
  /** The org's default connector exists but can't deploy this pipeline (the picker says why). */
  defaultSkipped: DefaultRunnerSkippedDto | null;
  /** {@link DEPLOY_SETUP_COMMAND}, for the "no deployable runner" copy. */
  setupCommand: string;
}

/** `GET /pipelines/:pipelineId/deploy-targets`. */
export interface DeployTargetsDto extends DeployTargetsBaseDto {
  pipelineId: string;
  /** The pipeline already has a registry row (no deploy through a runner). */
  alreadyDeployed: boolean;
  /** The pipeline's active deploy, if any (resume it instead of starting one). */
  activeRequestId: string | null;
}

/**
 * `GET /pipelines/deploy-targets?project=…[&pipelineName=…]`: the targets of a
 * pipeline NOT CREATED YET (the create form's "Deploy with"), for the
 * CodePipeline name it will get under the caller's organization identity.
 */
export interface NewPipelineDeployTargetsDto extends DeployTargetsBaseDto {
  /** The CodePipeline name the runners' prefix allowlists were checked against. */
  pipelineName: string;
}

/** `POST /pipelines/:pipelineId/deploys` body. */
export interface DeployStartBody {
  runnerId?: string;
  region?: string;
}

/** The 202 of `POST /pipelines/:pipelineId/deploys`. `reused`: the pipeline's active deploy on the same runner was returned instead of a new one. */
export interface QueuedDeployDto {
  requestId: string;
  status: ActiveDeployStatus;
  runnerLabel: string;
  region: string;
  reused: boolean;
}

/** `GET /pipelines/:pipelineId/deploys/latest` and `GET /pipelines/:pipelineId/deploys/:requestId`. */
export interface DeployRequestDto {
  requestId: string;
  pipelineId: string;
  status: DeployRequestStatus;
  stage: DeployStage;
  runnerId: string;
  runnerLabel: string;
  region: string;
  /** Set on a failed / expired / cancelled request. */
  errorCode: DeployErrorCode | null;
  failureClass: DeployFailureClass | null;
  /** Whether Retry / Change runner is offered ({@link deployFailureOf}); false while not failed. */
  retryable: boolean;
  requestedAt: string;
  /** When the runner answered `deploying`. */
  acceptedAt: string | null;
  finishedAt: string | null;
  deadlineAt: string | null;
  /** Where the build logs are in the runner's account ({@link deployLogHint}); null before the runner accepted. */
  logHint: DeployLogHint | null;
}

/** `POST …/deploys/:requestId/session` body. */
export interface DeploySessionBody {
  grant: string;
}

/** The 200 of `POST …/deploys/:requestId/session` (`Cache-Control: no-store`). */
export interface DeploySessionDto {
  /** {@link DEPLOY_SESSION_PATTERN}; sent back as `Authorization: Bearer`. */
  sessionToken: string;
  expiresAt: string;
  requestId: string;
  pipelineId: string;
  region: string;
  pipelineName: string;
  stackName: string;
  toolchainRelease: string;
  protocol: number;
}

/** `POST …/deploys/:requestId/progress` body. */
export interface DeployProgressBody {
  stage: DeployStage;
}

/** `POST …/deploys/:requestId/result` body. */
export interface DeployResultBody {
  code: DeployJobResultCode;
  /** The stage it ended in. */
  stage?: DeployStage;
}

/**
 * `POST …/deploys/:requestId/registry` body. The org, pipeline id and runner
 * come from the session; the names and region must be the deploy's own.
 */
export interface DeployRegistryBody {
  pipelineName: string;
  stackName: string;
  region: string;
  /** The synth's step manifest (pipeline-core `StepManifestEntry[]`), as `POST /pipelines/registry` takes it. */
  steps?: Array<Record<string, unknown>>;
}
