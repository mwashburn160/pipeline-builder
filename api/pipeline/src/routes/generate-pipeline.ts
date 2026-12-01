// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_ROUTE_TIMEOUT_MS, getAvailableProviders } from '@pipeline-builder/ai-core';
import {
  audited,
  clientAbortSignal,
  createLogger,
  errorMessage,
  handleAIError,
  initSSEStream,
  issueAiDraftId,
  requireFeature,
  requireOrgAIEnabled,
  sendBadRequest,
  sendError,
  sendSuccess,
  validateBody,
  AIGenerateBodySchema,
  AIOutputInvalidError,
  AIGenerateFromUrlBodySchema,
  AnalyzeFromUrlBodySchema,
  ErrorCode,
  gitBranchProblem,
  requirePermission,
  subdirectoryProblem,
} from '@pipeline-builder/api-core';
import type { QuotaService, RepositoryReadMode, SseStream } from '@pipeline-builder/api-core';
import { INSPECT_CONNECTION_DEADLINE_MS, INSPECT_REPO_PATTERN, inspectConnectionRepositoryProblem, SOURCE_OWNER_PATTERN } from '@pipeline-builder/api-core/pipeline-runners';
import { createAuthenticatedWithOrgRoute, extendRequestTimeout, withRoute, rateLimitByOrg, withAiCallReservation } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { pipelineOrganizationOf } from '../helpers/pipeline-organization.js';
import { connectionReadMessage, ConnectionReadError, connectionReadRoute, inspectThroughConnection, snapshotGitHubReader } from '../runners/connection-inspect.js';
import { runnerDeps } from '../runners/deps.js';
import { runnerGitHubReader, storedTokenMessage, storedTokenRoute, StoredTokenUnavailableError } from '../runners/repository-inspect.js';
import { asRunnerRouteError } from '../runners/routing.js';
import { GenerationRun, type GenerationRoute } from '../services/ai-generation-run.js';
import {
  generatePipelineConfig,
  streamPipelineConfig,
  type GenerationRequest,
  type GenerationResult,
  type GenerationUsage,
  type StreamingGenerationResult,
} from '../services/ai-generation-service.js';
import { createPlaceholderPlugins, planMissingPlugins } from '../services/auto-plugin-service.js';
import { applyRepositorySource, RepositoryMovedError, RepositoryNotAccessibleError, RepositoryRateLimitedError, type AnalysisTarget, type ParsedGitUrl, type RepoAnalysis } from '../services/git-analysis/analysis-core.js';
import { parseGitUrl, analyzeRepository, buildEnhancedPrompt, type AnalysisReadOptions } from '../services/git-analysis-service.js';
import { getFilteredPlugins } from '../services/plugin-catalog.js';

const logger = createLogger('generate-pipeline');

/**
 * Body of `POST /generate/missing-plugins`: the placeholder names the user
 * confirmed from a `missing-plugins` event. Bounded — a generated config has a
 * handful of stage plugins, never hundreds.
 */
const ConfirmPlaceholderPluginsSchema = z.object({
  plugins: z.array(z.string().min(1).max(100)).min(1).max(25),
});

/**
 * The client-facing summary of a repository analysis — what the from-URL routes
 * return (streamed as the `analyzed` event, or inline in the JSON response).
 */
function summarizeAnalysis(analysis: RepoAnalysis) {
  return {
    owner: analysis.owner,
    repo: analysis.repo,
    provider: analysis.provider,
    defaultBranch: analysis.defaultBranch,
    branch: analysis.branch,
    subdirectory: analysis.subdirectory,
    inspected: analysis.inspected,
    visibility: analysis.visibility,
    // Which files' contents the prompt was given — paths only, never the contents.
    filesRead: analysis.files.map((f) => f.path),
    projectType: analysis.projectType,
    languages: analysis.languages,
    frameworks: analysis.frameworks,
    packageManager: analysis.packageManager,
    hasDockerfile: analysis.hasDockerfile,
    hasCdkJson: analysis.hasCdkJson,
    description: analysis.description,
  };
}

type ExpressResponse = import('express').Response;

/**
 * What a from-URL request analyzes: the body's branch / subdirectory (already
 * validated by the schema), else the URL's browse ref / directory — checked here
 * with the same rules, since they come straight from a request-supplied URL and
 * reach provider API paths and the prompt. A string is the 400 to answer.
 */
function analysisTargetOf(parsed: ParsedGitUrl, body: { repoToken?: string; branch?: string; subdirectory?: string }): AnalysisTarget | string {
  if (body.branch === undefined && parsed.ref !== undefined) {
    const problem = gitBranchProblem(parsed.ref);
    if (problem) return `The URL's branch: ${problem}`;
  }
  if (body.subdirectory === undefined && parsed.subpath) {
    const problem = subdirectoryProblem(parsed.subpath);
    if (problem) return `The URL's directory: ${problem}`;
  }
  return {
    ...(body.repoToken ? { token: body.repoToken } : {}),
    ...(body.branch !== undefined ? { branch: body.branch } : {}),
    ...(body.subdirectory !== undefined ? { subdirectory: body.subdirectory } : {}),
  };
}

/** Who asks: the org, its parent (an ancestor's shared runner) and the user. */
interface Asker { orgId: string; parentOrgId?: string; userId: string }

function askerOf(req: Request, orgId: string, userId: string): Asker {
  const parent = (req as Request & { user?: { parentOrganizationId?: string } }).user?.parentOrganizationId;
  return { orgId, ...(parent ? { parentOrgId: parent } : {}), userId };
}

/** A from-URL failure the routes answer: its HTTP status (JSON), message, code and details. */
interface RouteFailure { status: number; message: string; code: string; details?: Record<string, unknown> }

/**
 * How the repository is read (`repoRead`): anonymously or with the pasted token
 * (absent), not at all (`skip`), with the org's stored GitHub token through a
 * pipeline runner (`stored_token`, github.com only), or through a CodeConnections
 * connection (`connection`, any provider — {@link connectionReadPlan}). A
 * failure here is answered before any aiCalls slot is reserved.
 */
async function readPlanOf(
  parsed: ParsedGitUrl, target: AnalysisTarget, body: { repoRead?: RepositoryReadMode; runnerId?: string; region?: string; connectionArn?: string }, asker: Asker,
): Promise<{ opts: AnalysisReadOptions } | RouteFailure> {
  if (body.repoRead === 'skip') return { opts: { skip: true } };
  if (body.repoRead === 'connection') return connectionReadPlan(parsed, target, body, asker);
  if (body.repoRead !== 'stored_token') return { opts: {} };
  if (parsed.provider !== 'github' || !SOURCE_OWNER_PATTERN.test(parsed.owner) || !INSPECT_REPO_PATTERN.test(parsed.repo)) {
    return { status: 400, message: 'The stored GitHub token reads github.com repositories only (https://github.com/<owner>/<repo>).', code: ErrorCode.VALIDATION_ERROR };
  }
  const deps = runnerDeps();
  let route;
  try {
    route = await storedTokenRoute(deps, { ...asker, ...(body.runnerId ? { runnerId: body.runnerId } : {}), ...(body.region ? { region: body.region } : {}) });
  } catch (err) {
    // A runner refusal (a region the runner doesn't allow) is answered with its
    // own status and details; anything else (the store down) is a server error,
    // never a 409 carrying an internal message.
    const refusal = asRunnerRouteError(err);
    if (!refusal) throw err;
    return { status: refusal.status, message: refusal.message, code: refusal.code, ...(refusal.details ? { details: refusal.details as Record<string, unknown> } : {}) };
  }
  if (!route.available) {
    return {
      status: 409,
      message: storedTokenMessage(route.reason),
      code: ErrorCode.REPOSITORY_STORED_TOKEN_UNAVAILABLE,
      details: { reason: route.reason, ...(route.updateCommand ? { updateCommand: route.updateCommand } : {}) },
    };
  }
  return { opts: { githubReader: runnerGitHubReader(deps, route, { orgId: asker.orgId, userId: asker.userId, owner: parsed.owner, repo: parsed.repo }) } };
}

/**
 * A read through the CodeConnections connection `connectionArn` (the schema
 * requires it): the runner that can (the one named, else the usable one) clones
 * the repository on the branch / directory this request analyzes, once the
 * analysis starts. The repository's host and `owner/…/repo` path become the
 * clone URL on the runner, so a path it would refuse is a 400 here.
 */
async function connectionReadPlan(
  parsed: ParsedGitUrl, target: AnalysisTarget, body: { runnerId?: string; connectionArn?: string }, asker: Asker,
): Promise<{ opts: AnalysisReadOptions } | RouteFailure> {
  const connectionArn = body.connectionArn!;
  const repository = { host: parsed.host.toLowerCase(), path: `${parsed.owner}/${parsed.repo}` };
  if (inspectConnectionRepositoryProblem(repository)) {
    return { status: 400, message: 'This repository URL can\'t be read through a connection: use https://<host>/<owner>/<repo>.', code: ErrorCode.VALIDATION_ERROR };
  }
  const deps = runnerDeps();
  const route = await connectionReadRoute(deps, { ...asker, ...(body.runnerId ? { runnerId: body.runnerId } : {}), connectionArn });
  if (!route.available) {
    return {
      status: 409,
      message: connectionReadMessage(route.reason),
      code: ErrorCode.REPOSITORY_CONNECTION_READ_FAILED,
      details: { reason: route.reason, ...(route.updateCommand ? { updateCommand: route.updateCommand } : {}) },
    };
  }
  // The same branch and directory the analyzer resolves (the default branch when neither names one).
  const branch = target.branch ?? parsed.ref ?? '';
  const subdirectory = target.subdirectory ?? parsed.subpath ?? '';
  return {
    opts: {
      snapshotReader: async ({ onProgress, signal }) => snapshotGitHubReader(await inspectThroughConnection(
        deps, route, { userId: asker.userId, connectionArn, repository, branch, subdirectory }, { ...(onProgress ? { onProgress } : {}), ...(signal ? { signal } : {}) },
      )),
    },
  };
}

/**
 * Whether the org's stored GitHub token could read this github.com repository
 * (the "Use the stored GitHub token" choice after REPOSITORY_NOT_ACCESSIBLE):
 * a runner that can, or why none can. Never throws.
 */
async function storedTokenChoice(asker: Asker): Promise<Record<string, unknown>> {
  try {
    const route = await storedTokenRoute(runnerDeps(), asker);
    return route.available ? { available: true } : { available: false, reason: route.reason, ...(route.updateCommand ? { updateCommand: route.updateCommand } : {}) };
  } catch {
    return { available: false, reason: 'runner_unreachable' };
  }
}

/**
 * The client-facing answer to a failed analysis: REPOSITORY_NOT_ACCESSIBLE for a
 * private / missing repository, RATE_LIMIT_EXCEEDED (429) when the provider's
 * request limit is used up — both, on github.com read without the stored token,
 * with whether the stored token could read it (`details.storedToken`) — and
 * REPOSITORY_STORED_TOKEN_UNAVAILABLE when the stored-token read couldn't run, and
 * a plain 400 naming the fix for a renamed or moved repository (a redirect).
 */
async function analysisFailure(error: unknown, parsed: ParsedGitUrl, repoRead: RepositoryReadMode | undefined, asker: Asker): Promise<RouteFailure> {
  const offer = async () => (parsed.provider === 'github' && repoRead === undefined ? { details: { storedToken: await storedTokenChoice(asker) } } : {});
  if (error instanceof ConnectionReadError) {
    return {
      status: 409,
      message: error.message,
      code: ErrorCode.REPOSITORY_CONNECTION_READ_FAILED,
      details: { reason: error.reason, ...(error.refusal ? { refusal: error.refusal } : {}), ...(error.updateCommand ? { updateCommand: error.updateCommand } : {}) },
    };
  }
  if (error instanceof StoredTokenUnavailableError) {
    return {
      status: 409,
      message: error.message,
      code: ErrorCode.REPOSITORY_STORED_TOKEN_UNAVAILABLE,
      details: { reason: error.reason, ...(error.updateCommand ? { updateCommand: error.updateCommand } : {}) },
    };
  }
  if (error instanceof RepositoryMovedError) {
    return { status: 400, message: error.message, code: ErrorCode.VALIDATION_ERROR };
  }
  if (error instanceof RepositoryRateLimitedError) {
    return { status: 429, message: error.message, code: ErrorCode.RATE_LIMIT_EXCEEDED, ...(await offer()) };
  }
  if (error instanceof RepositoryNotAccessibleError) {
    return { status: 400, message: error.message, code: ErrorCode.REPOSITORY_NOT_ACCESSIBLE, ...(await offer()) };
  }
  return { status: 400, message: `Repository analysis failed: ${errorMessage(error)}`, code: ErrorCode.VALIDATION_ERROR };
}

/** Answer a failure as JSON: a plain 400 keeps sendBadRequest's shape; anything else carries its status and details. */
function sendFailure(res: ExpressResponse, f: RouteFailure): void {
  if (f.status === 400 && f.code === ErrorCode.VALIDATION_ERROR && !f.details) {
    sendBadRequest(res, f.message, f.code);
    return;
  }
  sendError(res, f.status, f.message, f.code, f.details);
}

/** What a from-URL body names: the repository and how to read it. */
interface FromUrlBody {
  gitUrl: string;
  repoToken?: string;
  branch?: string;
  subdirectory?: string;
  repoRead?: RepositoryReadMode;
  runnerId?: string;
  region?: string;
  connectionArn?: string;
}

/** A from-URL request ready to analyze. */
interface FromUrlRequest {
  parsed: ParsedGitUrl;
  target: AnalysisTarget;
  asker: Asker;
  read: AnalysisReadOptions;
  repoRead?: RepositoryReadMode;
}

const INVALID_GIT_URL = 'Invalid Git URL. Supported: https://host/owner/repo, git@host:owner/repo and ssh://git@host/owner/repo — without a user or token in the URL.';

/**
 * The checks every from-URL route makes before anything is reserved or read:
 * the URL parses (and carries no credentials), its branch / directory are
 * safe, and the read plan is possible. Null when a failure was already answered.
 */
async function prepareFromUrl(res: ExpressResponse, asker: Asker, body: FromUrlBody): Promise<FromUrlRequest | null> {
  const parsed = parseGitUrl(body.gitUrl);
  if (!parsed) {
    sendBadRequest(res, INVALID_GIT_URL);
    return null;
  }
  const target = analysisTargetOf(parsed, body);
  if (typeof target === 'string') {
    sendBadRequest(res, target, ErrorCode.VALIDATION_ERROR);
    return null;
  }
  const plan = await readPlanOf(parsed, target, body, asker);
  if (!('opts' in plan)) {
    sendFailure(res, plan);
    return null;
  }
  return { parsed, target, asker, read: plan.opts, ...(body.repoRead ? { repoRead: body.repoRead } : {}) };
}

/**
 * The read plan with the request's wait attached — only a read that WAITS (a
 * runner's clone through a connection) takes the caller's abort signal and a
 * progress listener; any other plan is passed on as it is.
 */
function withWait(read: AnalysisReadOptions, wait: { signal?: AbortSignal; onProgress?: (state: string) => void }): AnalysisReadOptions {
  return read.snapshotReader ? { ...read, ...wait } : read;
}

/** The repository fields a from-URL log line carries — never the raw `gitUrl`, which a client may have sent with credentials. */
function repositoryLogFields(parsed: ParsedGitUrl): Record<string, string> {
  return { host: parsed.host, owner: parsed.owner, repo: parsed.repo, gitProvider: parsed.provider };
}

/** The generation request for an analyzed repository: its prompt (refittable to a small window), plugins and org. */
async function repositoryGenerationRequest(orgId: string, analysis: RepoAnalysis): Promise<GenerationRequest & { plugins: Awaited<ReturnType<typeof pluginsForAnalysis>> }> {
  const [plugins, organization] = await Promise.all([pluginsForAnalysis(orgId, analysis), pipelineOrganizationOf(orgId)]);
  return {
    prompt: buildEnhancedPrompt(analysis),
    fitPrompt: (maxChars: number) => buildEnhancedPrompt(analysis, { maxChars }),
    plugins,
    orgId,
    organization,
  };
}

/** The generated config's source: the analyzed repository's CodeConnections source (see applyRepositorySource). */
function repositorySourceOf(analysis: RepoAnalysis, body: { runOnPush?: boolean; connectionArn?: string }) {
  return (props: Record<string, unknown>) => applyRepositorySource(props, {
    repo: `${analysis.owner}/${analysis.repo}`,
    branch: analysis.branch,
    runOnPush: body.runOnPush ?? true,
    ...(body.connectionArn ? { connectionArn: body.connectionArn } : {}),
  });
}

/** Stream partial objects from an AI generation result. */
async function streamPartials(stream: AsyncIterable<unknown>, sse: SseStream, requestId: string): Promise<void> {
  for await (const partialObject of stream) {
    if (sse.aborted()) break;
    try {
      sse.send({ type: 'partial', data: partialObject });
    } catch (serializeError) {
      logger.warn('Failed to serialize partial object', { requestId, error: errorMessage(serializeError) });
    }
  }
}

/**
 * Stream the provider's partials and then, unless the client left first, the
 * final `done` event. `completed: false` means the client aborted before the
 * final output. The `aiCalls` slot needs no handling here: it was marked
 * consumed when the request was sent (`GenerationRun`), so it is kept from then
 * on and refunded by the reservation helper only on a failure before the send.
 * `props` is null when the provider produced no final object.
 */
async function streamGeneration(
  result: StreamingGenerationResult,
  sse: SseStream,
  requestId: string,
  caller: DraftCaller,
  finalize?: (props: Record<string, unknown>) => void,
): Promise<{ completed: false } | { completed: true; props: Record<string, unknown> | null; usage: GenerationUsage }> {
  await streamPartials(result.partialOutputStream, sse, requestId);
  if (sse.aborted()) return { completed: false };

  const final = await result.final;
  const usage = await result.usage;
  if (!final) return { completed: true, props: null, usage };
  finalize?.(final.props);
  const draftId = await issueDraftId(caller);

  sse.send({
    type: 'done',
    data: {
      props: final.props,
      description: final.description,
      keywords: final.keywords,
      validationWarnings: final.validationWarnings,
      usage,
      servedBy: result.servedBy,
      promptVersion: result.promptVersion,
      ...(draftId ? { draftId } : {}),
    },
  });
  return { completed: true, props: final.props, usage };
}

/** Who a generated draft is for: its draft id is bound to this org + user. */
interface DraftCaller { orgId: string; userId: string }

/**
 * The single-use id the console reports this draft's outcome under
 * (`POST /ask-agent/draft-outcome`, feature `pipeline-generate`). Undefined
 * when it could not be issued — the draft is served either way.
 */
function issueDraftId(caller: DraftCaller): Promise<string | undefined> {
  return issueAiDraftId({ ...caller, feature: 'pipeline-generate' });
}

/** JSON body of a non-streaming generation (plus any route-specific extras). */
async function generationResponse(result: GenerationResult, caller: DraftCaller, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const draftId = await issueDraftId(caller);
  return {
    props: result.props,
    description: result.description,
    keywords: result.keywords,
    ...extra,
    usage: result.usage,
    servedBy: result.servedBy,
    promptVersion: result.promptVersion,
    validationWarnings: result.validationWarnings,
    ...(draftId ? { draftId } : {}),
  };
}

/**
 * Failure handler for a guarded generation: settle the run (metrics + audit),
 * log, then answer with the classified error. Takes the ERROR — the provider's
 * HTTP status decides the answer (429/503 with Retry-After, AI_DISABLED, …).
 */
function onGenerationError(run: GenerationRun, requestId: string, logMessage: string, clientMessage: string, res: ExpressResponse) {
  return (error: unknown): void => {
    run.fail({ error });
    // An unusable answer logs what makes it diagnosable — provider, model, finish
    // reason, output length, the failing schema paths and codes — never the
    // model's text, the prompt or a value (they can carry repository content).
    logger.error(logMessage, {
      requestId,
      error: errorMessage(error),
      ...(error instanceof AIOutputInvalidError ? error.diagnostics : {}),
    });
    handleAIError(res, error, clientMessage);
  };
}

/** Plugin selection for a repo-analysis prompt. */
function pluginsForAnalysis(orgId: string, analysis: RepoAnalysis) {
  return getFilteredPlugins(orgId, {
    languages: Object.keys(analysis.languages),
    frameworks: analysis.frameworks,
    projectType: analysis.projectType,
  });
}

/** The caller's tier, for the token metric's label. */
function tierOf(req: Request): string | undefined {
  return (req.user as { tier?: string } | undefined)?.tier;
}

/**
 * Create and register AI pipeline generation routes.
 *
 * Every generation:
 *  - is refused outright for an org whose administrators switched AI off
 *    (`requireOrgAIEnabled`, mounted BEFORE the quota reservation so a disabled
 *    org is never charged);
 *  - runs on the model `resolveOrgModelSelection` picks — the caller's own key
 *    (`apiKey`), else the org's configured key, else the platform's — with
 *    platform-key failover (`fallbackProviders`, else the platform chain);
 *  - resolves that model BEFORE reserving, then consumes its `aiCalls` slot
 *    ({@link withAiCallReservation}: the model's weight in units, or nothing for
 *    a BYOK key / impersonation session / weight-0 model), KEPT once the request
 *    is sent to the provider and refunded only on a failure before the send;
 *  - is bounded by the shared per-call policy (timeout + the client's disconnect,
 *    output cap, retries) and recorded as one `pipeline.ai.generate` audit row.
 *
 * @returns Express Router with AI generation endpoints
 */
export function createGeneratePipelineRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();

  // Guard chain for every /generate* route. The per-org burst cap on the
  // expensive LLM path (spend protection, on top of the aiCalls quota) is ONE
  // limiter instance shared by all variants, so a tenant can't fan a burst
  // across them — separate instances would each get their own in-memory bucket
  // when no Redis store is configured.
  const generateGuards = [
    ...createAuthenticatedWithOrgRoute(),
    requirePermission('pipelines:write'),
    requireFeature('ai_generation'),
    requireOrgAIEnabled,
    rateLimitByOrg({
      name: 'pipeline-generate',
      max: config.generate.rateLimitPerMin,
      windowMs: 60_000,
      message: 'Too many pipeline generation requests, please slow down.',
    }),
  ];

  /** A run for this request, labelled with its route. */
  const newRun = (req: Request, route: GenerationRoute, orgId: string, userId: string, promptLength: number, log: GenerationRunLog) =>
    new GenerationRun({ route, orgId, userId, tier: tierOf(req), promptLength, log });

  // -- GET /providers — list configured AI providers ------------------------
  /**
   * Returns the list of AI providers that have API keys configured via
   * environment variables on the pipeline service.
   */
  router.get( '/providers',
    ...createAuthenticatedWithOrgRoute(),
    requirePermission('pipelines:read'),
    requireFeature('ai_generation'),
    withRoute(async ({ res }) => {
      const providers = getAvailableProviders();
      return sendSuccess(res, 200, { providers });
    }),
  );

  // -- POST /generate — generate pipeline config from natural language ------
  /**
   * Accepts a natural language prompt and returns an AI-generated pipeline
   * configuration (BuilderProps), optional description, and keywords.
   *
   * Validated with {@link AIGenerateBodySchema}.
   */
  router.post( '/generate',
    ...generateGuards,
    // One JSON answer after a whole model call: the server's 25s default would
    // answer 503 while a slower (e.g. self-hosted) model is still working.
    extendRequestTimeout(AI_ROUTE_TIMEOUT_MS),
    audited('pipeline.ai.generate'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, AIGenerateBodySchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error);
      }
      const { prompt, previousConfig, ...modelRequest } = validation.value;
      const run = newRun(req, 'generate', orgId, userId, prompt.length, ctx.log);
      const signal = clientAbortSignal(res);

      await withAiCallReservation({ quotaService, orgId, res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'pipeline-generate', resolve: () => run.resolve(modelRequest) }, async (slot) => {
        run.bind(slot);
        ctx.log('INFO', 'AI pipeline generation requested', { promptLength: prompt.length, provider: modelRequest.provider, model: modelRequest.model });

        const plugins = await getFilteredPlugins(orgId, { prompt });
        const request: GenerationRequest = { prompt: prompt.trim(), plugins, orgId, organization: await pipelineOrganizationOf(orgId), ...(previousConfig ? { previousConfig } : {}) };
        const result = await run.run(modelRequest, (selection) =>
          generatePipelineConfig(request, { selection, signal, onProviderResponse: run.markResponded }));

        run.succeed(result.usage, { stageCount: stageCount(result.props) });
        ctx.log('COMPLETED', 'AI pipeline generation completed', { pluginCount: plugins.length, servedBy: result.servedBy, tokens: result.usage.totalTokens });
        sendSuccess(res, 200, await generationResponse(result, { orgId, userId }));
      }, onGenerationError(run, ctx.requestId, 'AI pipeline generation failed', 'Failed to generate pipeline configuration', res));
    }),
  );

  // -- POST /generate/stream — stream pipeline config as SSE events --------
  /**
   * Accepts a natural language prompt and streams AI-generated pipeline
   * configuration as SSE events. Each event contains a partial JSON object
   * that progressively builds toward the final configuration.
   *
   * Events: {type:"partial", data:{...}} → {type:"done", data:{props,...}} → [DONE]
   */
  router.post( '/generate/stream',
    ...generateGuards,
    audited('pipeline.ai.generate'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, AIGenerateBodySchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error);
      }
      const { prompt, previousConfig, ...modelRequest } = validation.value;
      const run = newRun(req, 'generate-stream', orgId, userId, prompt.length, ctx.log);

      await withAiCallReservation({ quotaService, orgId, res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'pipeline-generate', resolve: () => run.resolve(modelRequest) }, async (slot) => {
        run.bind(slot);
        ctx.log('INFO', 'AI pipeline streaming generation requested', { promptLength: prompt.length, provider: modelRequest.provider, model: modelRequest.model });

        const plugins = await getFilteredPlugins(orgId, { prompt });
        const request: GenerationRequest = { prompt: prompt.trim(), plugins, orgId, organization: await pipelineOrganizationOf(orgId), ...(previousConfig ? { previousConfig } : {}) };

        const sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS);
        // The whole stream runs inside the failover: a platform provider that
        // fails retryably BEFORE its first chunk is retried on the next one.
        const outcome = await run.run(modelRequest, (selection) =>
          streamGeneration(streamPipelineConfig(request, { selection, signal: sse.signal, onProviderResponse: run.markResponded }), sse, ctx.requestId, { orgId, userId }));

        if (outcome.completed) {
          run.succeed(outcome.usage, { stageCount: stageCount(outcome.props), emptyOutput: outcome.props === null });
          sse.done();
        } else {
          // The client left before the final output: refund — a no-op once the
          // request was sent (GenerationRun marked the slot consumed).
          slot.refund();
          run.fail({ aborted: true });
        }
        res.end();
      }, onGenerationError(run, ctx.requestId, 'AI pipeline streaming generation failed', 'Failed to stream pipeline configuration', res));
    }),
  );

  // -- POST /generate/from-url — analyze Git URL + generate (JSON) ---------
  /**
   * Non-streaming counterpart of `/generate/from-url/stream` for server-side
   * callers — the Ask agent's `propose_pipeline_from_repo` tool (its
   * `propose_plugin_from_repo` uses the AI-free `/analyze/from-url`). Analyzes the
   * repository and returns the generated config plus the analysis summary in
   * one JSON response. No side effects: its callers produce reviewable DRAFTS.
   *
   * Validated with {@link AIGenerateFromUrlBodySchema}.
   */
  router.post( '/generate/from-url',
    ...generateGuards,
    // One JSON answer after a whole model call: the server's 25s default would
    // answer 503 while a slower (e.g. self-hosted) model is still working — and
    // a read through a connection waits for the runner's clone first.
    extendRequestTimeout(AI_ROUTE_TIMEOUT_MS + INSPECT_CONNECTION_DEADLINE_MS),
    audited('pipeline.ai.generate'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, AIGenerateFromUrlBodySchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error);
      }
      const { gitUrl, repoToken, branch, subdirectory, runOnPush, connectionArn, repoRead, runnerId, region, ...modelRequest } = validation.value;
      const from = await prepareFromUrl(res, askerOf(req, orgId, userId), { gitUrl, repoToken, branch, subdirectory, repoRead, runnerId, region, connectionArn });
      if (!from) return;
      const { parsed } = from;
      const run = newRun(req, 'from-url', orgId, userId, 0, ctx.log);
      const signal = clientAbortSignal(res);

      await withAiCallReservation({ quotaService, orgId, res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'pipeline-generate', resolve: () => run.resolve(modelRequest) }, async (slot) => {
        run.bind(slot);
        ctx.log('INFO', 'AI pipeline generation from URL requested (JSON)', { ...repositoryLogFields(parsed), provider: modelRequest.provider, model: modelRequest.model });

        let analysis;
        try {
          analysis = await analyzeRepository(parsed, from.target, withWait(from.read, { signal }));
        } catch (analyzeError) {
          logger.warn('Repository analysis failed', { requestId: ctx.requestId, error: errorMessage(analyzeError) });
          // Failed before any LLM call — give the slot back.
          slot.refund();
          run.fail({ analysisFailed: true });
          sendFailure(res, await analysisFailure(analyzeError, parsed, from.repoRead, from.asker));
          return;
        }

        const request = await repositoryGenerationRequest(orgId, analysis);
        const result = await run.run(modelRequest, (selection) =>
          generatePipelineConfig(request, { selection, signal, onProviderResponse: run.markResponded }));
        repositorySourceOf(analysis, { runOnPush, connectionArn })(result.props);

        // The run started before the prompt existed: record the one that was built.
        run.succeed(result.usage, { gitProvider: parsed.provider, promptLength: request.prompt.length, stageCount: stageCount(result.props) });
        ctx.log('COMPLETED', 'AI pipeline generation from URL completed (JSON)', { pluginCount: request.plugins.length, servedBy: result.servedBy, tokens: result.usage.totalTokens });
        sendSuccess(res, 200, await generationResponse(result, { orgId, userId }, { analysis: summarizeAnalysis(analysis) }));
      }, onGenerationError(run, ctx.requestId, 'AI pipeline generation from URL failed', 'Failed to generate pipeline from URL', res));
    }),
  );

  // -- POST /analyze/from-url — repository analysis ONLY (no AI) -----------
  /**
   * The repository analysis the from-URL generators start with — languages,
   * frameworks, package manager, Dockerfile/CDK — WITHOUT a generation: no model
   * call, no `aiCalls` slot (the request is metered on apiCalls like any other,
   * and a call forwarded by the Ask agent carries its on-behalf marker). Exists
   * for the agent's `propose_plugin_from_repo`, which used to run a whole
   * pipeline generation only to keep its `analysis`.
   *
   * Same gate as the generators it feeds (`pipelines:write` + `ai_generation`) —
   * the summary is an input to an AI draft — with its own per-org burst cap
   * (it calls out to the Git provider).
   *
   * Validated with {@link AnalyzeFromUrlBodySchema}.
   */
  router.post( '/analyze/from-url',
    ...createAuthenticatedWithOrgRoute(),
    requirePermission('pipelines:write'),
    requireFeature('ai_generation'),
    // A read through a connection waits for the runner's clone (about a minute, at most the deadline).
    extendRequestTimeout(INSPECT_CONNECTION_DEADLINE_MS + 30_000),
    rateLimitByOrg({
      name: 'pipeline-analyze',
      max: config.generate.rateLimitPerMin,
      windowMs: 60_000,
      message: 'Too many repository analysis requests, please slow down.',
    }),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, AnalyzeFromUrlBodySchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error);
      }
      const from = await prepareFromUrl(res, askerOf(req, orgId, userId), validation.value);
      if (!from) return;
      try {
        const analysis = await analyzeRepository(from.parsed, from.target, withWait(from.read, { signal: clientAbortSignal(res) }));
        ctx.log('COMPLETED', 'Repository analyzed', repositoryLogFields(from.parsed));
        return sendSuccess(res, 200, { analysis: summarizeAnalysis(analysis) });
      } catch (analyzeError) {
        logger.warn('Repository analysis failed', { requestId: ctx.requestId, error: errorMessage(analyzeError) });
        return sendFailure(res, await analysisFailure(analyzeError, from.parsed, from.repoRead, from.asker));
      }
    }),
  );

  // -- POST /generate/from-url/stream — analyze Git URL + stream pipeline --
  /**
   * Accepts a Git URL, analyzes the repository via the appropriate provider API
   * (GitHub, GitLab, Bitbucket), then streams an AI-generated pipeline config
   * as SSE events.
   *
   * Events
   * - `{type:"analyzing"}` — fetching repo metadata
   * - `{type:"inspecting", data:{state}}` — with `repoRead: 'connection'`: the
   *   runner's clone, `starting` → `queued` → `running` → `succeeded`
   * - `{type:"analyzed", data:{...}}` — repo analysis summary
   * - `{type:"partial", data:{...}}` — streaming AI generation partial
   * - `{type:"done", data:{props,...}}` — final generated config
   * - `{type:"checking-plugins"}` → `{type:"missing-plugins", data:{existing, proposed, refused}}` —
   *   which referenced plugins the org lacks. NOTHING is created here: the user
   *   reviews `proposed` and confirms with `POST /generate/missing-plugins`.
   * - `{type:"error", message:"..."}` — error during processing
   *
   * Validated with {@link AIGenerateFromUrlBodySchema}.
   */
  router.post( '/generate/from-url/stream',
    ...generateGuards,
    audited('pipeline.ai.generate'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, AIGenerateFromUrlBodySchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error);
      }
      const { gitUrl, repoToken, branch, subdirectory, runOnPush, connectionArn, repoRead, runnerId, region, ...modelRequest } = validation.value;
      const from = await prepareFromUrl(res, askerOf(req, orgId, userId), { gitUrl, repoToken, branch, subdirectory, repoRead, runnerId, region, connectionArn });
      if (!from) return;
      const { parsed } = from;
      const run = newRun(req, 'from-url-stream', orgId, userId, 0, ctx.log);

      await withAiCallReservation({ quotaService, orgId, res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'pipeline-generate', resolve: () => run.resolve(modelRequest) }, async (slot) => {
        run.bind(slot);
        ctx.log('INFO', 'AI pipeline generation from URL requested', { ...repositoryLogFields(parsed), provider: modelRequest.provider, model: modelRequest.model });

        const sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS);

        // Step 1: analyze the repository (a read through a connection streams the clone's progress).
        sse.send({ type: 'analyzing' });

        let analysis;
        try {
          analysis = await analyzeRepository(parsed, from.target, withWait(from.read, {
            signal: sse.signal,
            onProgress: (state) => sse.send({ type: 'inspecting', data: { state } }),
          }));
        } catch (analyzeError) {
          logger.warn('Repository analysis failed', { requestId: ctx.requestId, error: errorMessage(analyzeError) });
          // Repo analysis failed before any LLM call — roll back the slot.
          slot.refund();
          run.fail({ analysisFailed: true });
          const failure = await analysisFailure(analyzeError, parsed, from.repoRead, from.asker);
          // A generic analysis failure carries no code on the stream (it never did).
          sse.send({
            type: 'error',
            message: failure.message,
            ...(failure.code !== ErrorCode.VALIDATION_ERROR ? { code: failure.code } : {}),
            ...(failure.details ? { details: failure.details } : {}),
          });
          res.end();
          return;
        }

        if (sse.aborted()) {
          slot.refund();
          run.fail({ aborted: true });
          res.end();
          return;
        }

        sse.send({ type: 'analyzed', data: summarizeAnalysis(analysis) });

        // Step 2: stream the generation from the analysis-enhanced prompt.
        const request = await repositoryGenerationRequest(orgId, analysis);
        const outcome = await run.run(modelRequest, (selection) =>
          streamGeneration(streamPipelineConfig(request, { selection, signal: sse.signal, onProviderResponse: run.markResponded }), sse, ctx.requestId, { orgId, userId }, repositorySourceOf(analysis, { runOnPush, connectionArn })));

        if (outcome.completed) {
          // Step 3: report the plugins the config references but the org lacks.
          // A model's output never creates anything by itself — the user confirms.
          let missing: Awaited<ReturnType<typeof planMissingPlugins>> | undefined;
          if (outcome.props && !sse.aborted()) {
            missing = await planMissingPlugins(outcome.props, orgId);
            if (missing.referenced.length > 0) {
              sse.send({ type: 'checking-plugins', data: { plugins: missing.referenced } });
              sse.send({ type: 'missing-plugins', data: { existing: missing.existing, proposed: missing.proposed, refused: missing.refused } });
            }
          }
          run.succeed(outcome.usage, {
            gitProvider: parsed.provider,
            // The run started before the prompt existed: record the one that was built.
            promptLength: request.prompt.length,
            stageCount: stageCount(outcome.props),
            emptyOutput: outcome.props === null,
            proposedPlugins: missing?.proposed.length ?? 0,
          });
          sse.done();
        } else {
          // The client left before the final output: refund — a no-op once the
          // request was sent (GenerationRun marked the slot consumed).
          slot.refund();
          run.fail({ aborted: true });
        }

        res.end();
      }, onGenerationError(run, ctx.requestId, 'AI pipeline generation from URL failed', 'Failed to generate pipeline from URL', res));
    }),
  );

  // -- POST /generate/missing-plugins — create CONFIRMED placeholder plugins --
  /**
   * The explicit follow-up to a from-URL generation's `missing-plugins` event:
   * creates placeholder plugins for the names the USER confirmed. The names are
   * re-checked server-side (exists / listed / unsafe are refused whatever the
   * client sent), and each is created through the plugin service AS THE USER —
   * so its own `plugins:write` gate and `plugin.deploy` audit apply. No AI call,
   * no `aiCalls` slot.
   */
  router.post( '/generate/missing-plugins',
    ...createAuthenticatedWithOrgRoute(),
    requirePermission('plugins:write'),
    requireFeature('ai_generation'),
    withRoute(async ({ req, res, ctx, orgId }) => {
      const validation = validateBody(req, ConfirmPlaceholderPluginsSchema);
      if (!validation.ok) {
        return sendBadRequest(res, validation.error);
      }
      const result = await createPlaceholderPlugins(validation.value.plugins, orgId, {
        authToken: req.headers.authorization || '',
        requestId: ctx.requestId,
      });
      ctx.log('COMPLETED', 'Confirmed placeholder plugins created', { created: result.created.length, refused: result.builds.filter((b) => b.error).length });
      return sendSuccess(res, 200, result);
    }),
  );

  return router;
}

type GenerationRunLog = (level: 'WARN', message: string, meta?: Record<string, unknown>) => void;

/** Stage count of a generated config, for the audit row. */
function stageCount(props: Record<string, unknown> | null): number {
  return Array.isArray(props?.stages) ? props.stages.length : 0;
}
