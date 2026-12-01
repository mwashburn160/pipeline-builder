// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import { VisibilitySchema } from './common-schemas.js';
import { PLUGIN_NAME_PATTERN, PLUGIN_VERSION_PATTERN } from './plugin-spec-schema.js';
import { apiCoreConfig } from '../config.js';
import { BUILD_CLASSES, BUILD_SIZES } from '../types/build-catalog.js';
import { AWS_REGION_PATTERN } from '../types/pipeline-runners.js';
import { CONNECTION_ARN_MESSAGE, GIT_URL_CREDENTIALS_MESSAGE, gitBranchProblem, gitUrlCredentialProblem, isConnectionArn, subdirectoryProblem } from '../types/pipeline-source.js';

const MAX_PROMPT_LENGTH = apiCoreConfig.limits.maxPromptLength;

/**
 * Largest `previousConfig` (serialized JSON, chars) an iterative refinement may
 * send back. It rides in the model's prompt on every refinement, so an
 * unbounded one turned a single `aiCalls` unit into an arbitrarily large input
 * bill; a real generated pipeline config is a few KB.
 */
const MAX_PREVIOUS_CONFIG_CHARS = 64_000;

/** Longest plugin name (the CLI's `new-plugin` bound; api/plugin's `pluginIdentityProblem`). */
const PLUGIN_NAME_MAX = 64;
/** Longest plugin version string (api/plugin's `pluginIdentityProblem`). */
const PLUGIN_VERSION_MAX = 50;

// AI Generation Request

/**
 * Schema for AI generation request body.
 * Used by both POST /pipelines/generate and POST /plugins/generate.
 */
export const AIGenerateBodySchema = z.object({
  /** Natural language description of what to generate. */
  prompt: z
    .string()
    .min(1, 'A prompt with a natural language description is required')
    .max(MAX_PROMPT_LENGTH, `Prompt must be ${MAX_PROMPT_LENGTH} characters or fewer`),

  /** AI provider identifier (e.g. "anthropic", "openai", "google"). */
  provider: z.string().min(1, 'A provider is required (e.g., "anthropic", "openai", "google")'),

  /** AI model identifier (e.g. "claude-sonnet-5-5", "gpt-5.6-sol"). */
  model: z.string().min(1, 'A model is required (e.g., "claude-sonnet-5-5", "gpt-5.6-sol")'),

  /** Optional custom API key to override the server/org key for this request. */
  apiKey: z.string().min(1).optional(),

  /** Previous pipeline config for iterative refinement. */
  previousConfig: z.record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= MAX_PREVIOUS_CONFIG_CHARS, `previousConfig must serialize to ${MAX_PREVIOUS_CONFIG_CHARS} characters or fewer`)
    .optional(),

  /** Fallback AI providers if primary fails (e.g., ["openai", "google"]). */
  fallbackProviders: z.array(z.string()).optional(),
});

// Plugin Deploy-Generated Request

/**
 * Schema for POST /plugins/deploy-generated request body.
 * Validates the AI-generated plugin configuration before Docker build.
 */
export const PluginDeployGeneratedSchema = z.object({
  /** Plugin name (lowercase, alphanumeric with hyphens). It becomes a registry
   *  repository name and a URL segment, so the shape is enforced here — the same
   *  rule api/plugin applies server-side (`pluginIdentityProblem`). */
  name: z.string()
    .min(1, 'Plugin name is required')
    .max(PLUGIN_NAME_MAX, `Plugin name must be ${PLUGIN_NAME_MAX} characters or fewer`)
    .regex(PLUGIN_NAME_PATTERN, 'Plugin name may contain only lowercase letters, digits and hyphens'),

  /** Human-readable description. */
  description: z.string().optional(),

  /** Semantic version (e.g. "1.0.0"); becomes an image tag. */
  version: z.string()
    .min(1, 'Version is required')
    .max(PLUGIN_VERSION_MAX, `Version must be ${PLUGIN_VERSION_MAX} characters or fewer`)
    .regex(PLUGIN_VERSION_PATTERN, 'Version must be semver (e.g. "1.0.0")'),

  /** Plugin execution type. */
  pluginType: z.enum(['CodeBuildStep', 'ShellStep', 'ManualApprovalStep']).default('CodeBuildStep'),

  /** AWS CodeBuild compute size. */
  computeType: z.enum(['SMALL', 'MEDIUM', 'LARGE', 'X2_LARGE']).default('MEDIUM'),

  /** Keywords for categorization. */
  keywords: z.array(z.string()).optional().default([]),

  /** Primary output directory path. */
  primaryOutputDirectory: z.string().nullable().optional(),

  /** Commands to install dependencies. */
  installCommands: z.array(z.string()).optional().default([]),

  /** Build/execution commands. */
  commands: z.array(z.string()).min(1, 'At least one build command is required'),

  /** Environment variables. */
  env: z.record(z.string(), z.string()).optional(),

  /** Docker build arguments passed via --build-arg at image build time. */
  buildArgs: z.record(z.string(), z.string()).optional(),

  /** Complete Dockerfile content for the build environment. */
  dockerfile: z.string().min(1, 'Dockerfile content is required'),

  /** Access visibility. */
  visibility: VisibilitySchema.default('private'),

  /** Scheduling class for the image build; see `PluginUploadBodySchema`. */
  buildClass: z.enum(BUILD_CLASSES).optional(),

  /** Machine size for the image build; refused above the tier's ceiling. */
  buildSize: z.enum(BUILD_SIZES).optional(),
});

// Repository target (branch / subdirectory)

/** The branch a from-URL analysis reads and the generated source tracks (overrides the URL's own ref). */
const GitBranchSchema = z.string().superRefine((v, ctx) => {
  const problem = gitBranchProblem(v);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** The repository directory a from-URL analysis reads ('' = the root; overrides the URL's own directory). */
const SubdirectorySchema = z.string().superRefine((v, ctx) => {
  const problem = subdirectoryProblem(v);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** Which branch and directory of the repository an analysis reads. */
const RepositoryTargetShape = {
  /** Branch to read; absent → the URL's `/tree/<branch>`, else the default branch. */
  branch: GitBranchSchema.optional(),
  /** Directory to read; absent → the URL's directory, else the root. */
  subdirectory: SubdirectorySchema.optional(),
};

/** How the repository is read: anonymously (absent), with `repoToken`, with the stored token, through a connection, or not at all. */
export const REPOSITORY_READ_MODES = ['stored_token', 'connection', 'skip'] as const;
export type RepositoryReadMode = (typeof REPOSITORY_READ_MODES)[number];

/**
 * How a from-URL request reads a repository that can't be read anonymously:
 *  - `stored_token` — the org's stored GitHub token, read inside the target AWS
 *    account by a pipeline runner (`inspect_repository`); `runnerId` / `region`
 *    pick it like the Source connection picker (else the usable runner);
 *  - `connection` — through the CodeConnections connection `connectionArn`, any
 *    provider: the runner clones it in a short CodeBuild job
 *    (`inspect_connection_*`); `runnerId` picks the runner, and the connection's
 *    own region is where it's read. That connection is also the generated
 *    source's;
 *  - `skip` — don't read it: generate from the URL alone.
 * Absent: anonymously, or with `repoToken` when one is sent.
 */
const RepositoryReadShape = {
  repoRead: z.enum(REPOSITORY_READ_MODES).optional(),
  runnerId: z.string().uuid('runnerId must be a runner id').optional(),
  region: z.string().regex(AWS_REGION_PATTERN, 'region must be an AWS region').optional(),
  /** The AWS CodeConnections connection the generated source uses — and, with `repoRead: 'connection'`, the one the repository is read through. */
  connectionArn: z.string().refine(isConnectionArn, CONNECTION_ARN_MESSAGE).optional(),
};

/**
 * A repository URL: 1–500 characters and no credentials in it
 * (`gitUrlCredentialProblem`) — the URL is logged, prompted and stored.
 */
const GitUrlSchema = z.string()
  .min(1, 'A Git repository URL is required')
  .max(500, 'URL must be 500 characters or fewer')
  .refine((url) => gitUrlCredentialProblem(url) === null, GIT_URL_CREDENTIALS_MESSAGE);

/** A pasted token IS the read mode: it can't ride along with another one. A read through a connection names it. */
function oneReadMode(body: { repoToken?: string; repoRead?: RepositoryReadMode; connectionArn?: string }, ctx: z.RefinementCtx): void {
  if (body.repoToken && body.repoRead) {
    ctx.addIssue({ code: 'custom', path: ['repoRead'], message: 'Send either repoToken or repoRead, not both.' });
  }
  if (body.repoRead === 'connection' && !body.connectionArn) {
    ctx.addIssue({ code: 'custom', path: ['connectionArn'], message: 'Reading through a connection needs connectionArn, the connection to read through.' });
  }
}

// AI Generate From URL Request

/**
 * Schema for POST /pipelines/generate/from-url/stream request body.
 * Validates Git URL + AI provider configuration for repo-based pipeline generation.
 */
export const AIGenerateFromUrlBodySchema = z.object({
  /** Git repository URL (HTTPS, SSH, or git@ format). */
  gitUrl: GitUrlSchema,

  /** AI provider identifier (e.g. "anthropic", "openai", "google"). */
  provider: z.string().min(1, 'A provider is required'),

  /** AI model identifier (e.g. "claude-sonnet-5-5", "gpt-5.6-sol"). */
  model: z.string().min(1, 'A model is required'),

  /** Optional custom API key to override the server config. */
  apiKey: z.string().min(1).optional(),

  /** Optional authentication token for accessing private repositories. */
  repoToken: z.string().min(1).optional(),

  ...RepositoryTargetShape,
  ...RepositoryReadShape,

  /** Start a run on every push to the branch (the source's trigger AUTO); default true. */
  runOnPush: z.boolean().optional(),
}).superRefine(oneReadMode);

// Repository Analysis Request

/**
 * Schema for POST /pipelines/analyze/from-url — repository analysis ONLY (no AI
 * call, no `aiCalls` slot): the Ask agent's `propose_plugin_from_repo` reads the
 * analysis summary from it before drafting through the plugin generator.
 */
export const AnalyzeFromUrlBodySchema = z.object({
  /** Git repository URL (HTTPS, SSH, or git@ format). */
  gitUrl: GitUrlSchema,

  /** Optional authentication token for accessing private repositories. */
  repoToken: z.string().min(1).optional(),

  ...RepositoryTargetShape,
  ...RepositoryReadShape,
}).superRefine(oneReadMode);
