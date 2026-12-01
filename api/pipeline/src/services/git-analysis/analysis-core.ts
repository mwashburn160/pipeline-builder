// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { GitProvider } from '@pipeline-builder/api-core';
import type { RepoVisibility } from '@pipeline-builder/api-core/pipeline-source';

// Types

/** Result of parsing a Git URL. */
export interface ParsedGitUrl {
  /** Hostname (e.g. "github.com", "gitlab.com", "git.company.com"). */
  host: string;
  /** Repository owner or group (e.g. "facebook", "mygroup/subgroup"). */
  owner: string;
  /** Repository name without .git suffix. */
  repo: string;
  /** Detected Git hosting provider. */
  provider: GitProvider;
  /**
   * The ref a browse URL named (`/tree/<ref>/…`, GitLab `/-/tree/<ref>/…`,
   * Bitbucket `/src/<ref>/…`) — its FIRST path segment, so a branch with a `/`
   * needs the explicit `branch` field. Undefined for a plain repository URL.
   */
  ref?: string;
  /** The directory a browse URL pointed into (after the ref), '' when none. */
  subpath?: string;
}

/** Which branch and directory of a repository an analysis reads. */
export interface AnalysisTarget {
  /** The access token for a private repository (never logged). */
  token?: string;
  /** The branch to read; when absent, the URL's ref, else the default branch. */
  branch?: string;
  /** The directory to analyze ('' = the root); when absent, the URL's subpath. */
  subdirectory?: string;
}

/** A file whose (bounded, summarized) contents were read for the prompt. */
export interface RepoFile {
  /** Repository-relative path (e.g. `services/api/package.json`). */
  path: string;
  /** The summarized, capped contents — repository-owner text: untrusted DATA. */
  content: string;
}

/** Aggregated repository analysis result. */
export interface RepoAnalysis {
  /** Repository owner. */
  owner: string;
  /** Repository name. */
  repo: string;
  /** Git host. */
  host: string;
  /** Detected Git provider. */
  provider: GitProvider;
  /** Default branch name (e.g. "main", "master"). */
  defaultBranch: string;
  /** The branch the analysis read (and the generated source tracks). */
  branch: string;
  /** The directory the analysis read ('' = the repository root). */
  subdirectory: string;
  /** False when the repository wasn't read (a self-hosted host, or `repoRead: 'skip'`): answered from the URL alone. */
  inspected: boolean;
  /** Public, private, or unknown (see {@link RepoVisibility}). */
  visibility: RepoVisibility;
  /** The CI/build files whose contents were read, summarized and capped. */
  files: RepoFile[];
  /** Repository description. */
  description: string;
  /** Repository topics/tags. */
  topics: string[];
  /** Each language's share in percent, summing to ~100 (e.g. { "TypeScript": 60, "JavaScript": 30 }) — see languageShares. */
  languages: Record<string, number>;
  /** Notable entries of the analyzed directory (the subdirectory, else the root). */
  detectedFiles: string[];
  /** Inferred project type (e.g. "nodejs", "python", "go"). */
  projectType: string;
  /** Whether a Dockerfile exists. */
  hasDockerfile: boolean;
  /** Whether cdk.json exists. */
  hasCdkJson: boolean;
  /** Detected package manager. */
  packageManager: string;
  /** Detected frameworks (e.g. ["Next.js", "React"]). */
  frameworks: string[];
}

// Project Type Inference

/** Map of filenames to project type indicators. */
const PROJECT_TYPE_FILES: Record<string, string> = {
  'package.json': 'nodejs',
  'requirements.txt': 'python',
  'setup.py': 'python',
  'pyproject.toml': 'python',
  'Pipfile': 'python',
  'go.mod': 'go',
  'Cargo.toml': 'rust',
  'pom.xml': 'java',
  'build.gradle': 'java',
  'build.gradle.kts': 'kotlin',
  'Gemfile': 'ruby',
  'composer.json': 'php',
  'mix.exs': 'elixir',
  'pubspec.yaml': 'dart',
  'CMakeLists.txt': 'cpp',
  'Makefile': 'generic',
};

/** Map of filenames to package managers. */
const PACKAGE_MANAGER_FILES: Record<string, string> = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'package-lock.json': 'npm',
  'bun.lockb': 'bun',
  'Pipfile.lock': 'pipenv',
  'poetry.lock': 'poetry',
  'requirements.txt': 'pip',
  'go.sum': 'go',
  'Cargo.lock': 'cargo',
};

/** Map of filenames to frameworks. */
const FRAMEWORK_FILES: Record<string, string> = {
  'next.config.js': 'Next.js',
  'next.config.ts': 'Next.js',
  'next.config.mjs': 'Next.js',
  'nuxt.config.ts': 'Nuxt',
  'nuxt.config.js': 'Nuxt',
  'angular.json': 'Angular',
  'svelte.config.js': 'SvelteKit',
  'astro.config.mjs': 'Astro',
  'remix.config.js': 'Remix',
  'vite.config.ts': 'Vite',
  'vite.config.js': 'Vite',
  'webpack.config.js': 'Webpack',
  'cdk.json': 'AWS CDK',
  'serverless.yml': 'Serverless Framework',
  'terraform.tf': 'Terraform',
  'Dockerfile': 'Docker',
  'docker-compose.yml': 'Docker Compose',
  'docker-compose.yaml': 'Docker Compose',
  '.github/workflows': 'GitHub Actions',
  '.gitlab-ci.yml': 'GitLab CI',
  'Jenkinsfile': 'Jenkins',
};

/**
 * Each language's share of the repository as a percentage (one decimal, summing
 * to ~100) — whatever the host measured. GitHub's `/languages` answers BYTES per
 * language (a one-file repo read "Python 1272%"), GitLab's percentages,
 * Bitbucket's analyzer sets its one language to 100; normalised here so
 * `RepoAnalysis.languages` means percentages for every host (the review panel
 * and the prompt both print it with a `%`). A share that rounds to 0 is left
 * out; a non-finite or non-positive measure is ignored.
 */
export function languageShares(measured: Record<string, number>): Record<string, number> {
  const entries = Object.entries(measured).filter(([, v]) => Number.isFinite(v) && v > 0);
  const total = entries.reduce((sum, [, v]) => sum + v, 0);
  const shares: Record<string, number> = {};
  for (const [language, v] of entries) {
    const pct = Math.round((v / total) * 1000) / 10;
    if (pct > 0) shares[language] = pct;
  }
  return shares;
}

/**
 * Infer the primary project type from detected files and languages.
 *
 * @param files - List of filenames in the repository root
 * @param languages - Language percentages
 * @returns Project type string (e.g. "nodejs", "python")
 */
export function inferProjectType(files: string[], languages: Record<string, number>): string {
  for (const file of files) {
    if (PROJECT_TYPE_FILES[file]) return PROJECT_TYPE_FILES[file];
  }
  // Fallback: use dominant language
  const sorted = Object.entries(languages).sort(([, a], [, b]) => b - a);
  if (sorted.length > 0) {
    const lang = sorted[0][0].toLowerCase();
    if (lang.includes('typescript') || lang.includes('javascript')) return 'nodejs';
    if (lang.includes('python')) return 'python';
    if (lang.includes('go')) return 'go';
    if (lang.includes('java') || lang.includes('kotlin')) return 'java';
    if (lang.includes('rust')) return 'rust';
    if (lang.includes('ruby')) return 'ruby';
    return lang;
  }
  return 'unknown';
}

/**
 * Infer the package manager from detected files.
 *
 * @param files - List of filenames in the repository root
 * @returns Package manager name or "unknown"
 */
export function inferPackageManager(files: string[]): string {
  for (const file of files) {
    if (PACKAGE_MANAGER_FILES[file]) return PACKAGE_MANAGER_FILES[file];
  }
  return 'unknown';
}

/**
 * Infer frameworks from detected files.
 *
 * @param files - List of filenames in the repository root
 * @returns Array of detected framework names
 */
export function inferFrameworks(files: string[]): string[] {
  const frameworks: string[] = [];
  for (const file of files) {
    const fw = FRAMEWORK_FILES[file];
    if (fw && !frameworks.includes(fw)) frameworks.push(fw);
  }
  return frameworks;
}

/**
 * Build a full RepoAnalysis from parsed URL + raw API data.
 *
 * @param parsed - Parsed Git URL
 * @param raw - Raw data from the provider API
 * @returns Complete repository analysis
 */
export function buildAnalysis(
  parsed: ParsedGitUrl,
  raw: {
    defaultBranch: string;
    branch: string;
    subdirectory: string;
    description: string;
    topics: string[];
    languages: Record<string, number>;
    detectedFiles: string[];
    files: RepoFile[];
    inspected?: boolean;
    visibility?: RepoVisibility;
  },
): RepoAnalysis {
  const languages = languageShares(raw.languages);
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    host: parsed.host,
    provider: parsed.provider,
    defaultBranch: raw.defaultBranch,
    branch: raw.branch,
    subdirectory: raw.subdirectory,
    inspected: raw.inspected ?? true,
    visibility: raw.visibility ?? 'unknown',
    files: raw.files,
    description: raw.description,
    topics: raw.topics,
    languages,
    detectedFiles: raw.detectedFiles,
    projectType: inferProjectType(raw.detectedFiles, languages),
    hasDockerfile: raw.detectedFiles.some((f) => f === 'Dockerfile'),
    hasCdkJson: raw.detectedFiles.some((f) => f === 'cdk.json'),
    packageManager: inferPackageManager(raw.detectedFiles),
    frameworks: inferFrameworks(raw.detectedFiles),
  };
}

// Errors

/**
 * The provider answered 401 / 403 / 404 for the repository itself: it is
 * private (no token, or one that cannot read it) or does not exist — the two
 * are indistinguishable by design on every provider. The routes answer it as
 * REPOSITORY_NOT_ACCESSIBLE so the console can open the token field.
 */
export class RepositoryNotAccessibleError extends Error {
  constructor(readonly withToken: boolean) {
    super(withToken
      ? 'The repository wasn\'t found, or the access token can\'t read it — check the URL and the token\'s access.'
      : 'This repository is private or doesn\'t exist — add an access token and Generate again.');
    this.name = 'RepositoryNotAccessibleError';
  }
}

/**
 * The provider refused because its request limit is used up — NOT a private
 * repository. GitHub answers an exhausted limit with a 403 (`x-ratelimit-remaining:
 * 0`) that would otherwise read as "private or doesn't exist"; every provider may
 * answer 429. Answered as REPOSITORY_RATE_LIMITED (with `resetAt`): a token raises the limit.
 */
export class RepositoryRateLimitedError extends Error {
  constructor(readonly providerName: string, readonly resetAt?: Date) {
    const when = resetAt ? ` It resets at ${resetAt.toISOString().slice(0, 16).replace('T', ' ')} UTC.` : '';
    super(`${providerName}'s limit on repository reads is used up for now.${when} Add an access token (it raises the limit), or try again later.`);
    this.name = 'RepositoryRateLimitedError';
  }
}

/**
 * The provider answered the repository's metadata read with a redirect (3xx):
 * the repository was renamed or moved. Redirects are never followed (the
 * SSRF-safe fetch refuses them, and a runner returns them as-is), so the person
 * is told to use the current URL. A redirect on a listing or file read is just
 * a missing entry.
 */
export class RepositoryMovedError extends Error {
  constructor() {
    super('This repository was renamed or moved — use its current URL and Generate again.');
    this.name = 'RepositoryMovedError';
  }
}

/** A metadata read whose refused redirect means a moved repository ({@link RepositoryMovedError}); any other failure is rethrown. */
export async function metadataRead<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if ((err as { name?: unknown } | null)?.name === 'UpstreamRedirectError') throw new RepositoryMovedError();
    throw err;
  }
}

/** A header's value, whatever its case (undefined when absent). */
function header(res: { headers?: Record<string, string> }, name: string): string | undefined {
  const h = res.headers;
  if (!h) return undefined;
  const key = Object.keys(h).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : h[key];
}

/** When a rate-limited answer says the limit resets (GitHub's epoch seconds), if it does. */
function rateLimitReset(res: { headers?: Record<string, string> }): Date | undefined {
  const seconds = Number(header(res, 'x-ratelimit-reset'));
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : undefined;
}

/**
 * Throw for a failed repository-metadata read: {@link RepositoryMovedError} for
 * a redirect, {@link RepositoryRateLimitedError} for a used-up request limit
 * (429, or a 403 with no requests remaining), {@link RepositoryNotAccessibleError}
 * for any other 401/403/404.
 */
export function assertRepoReadable(
  res: { ok: boolean; status: number; statusText: string; headers?: Record<string, string> },
  providerName: string,
  token: string | undefined,
): void {
  if (res.ok) return;
  if (res.status >= 300 && res.status < 400) throw new RepositoryMovedError();
  if (res.status === 429 || (res.status === 403 && header(res, 'x-ratelimit-remaining') === '0')) {
    throw new RepositoryRateLimitedError(providerName, rateLimitReset(res));
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new RepositoryNotAccessibleError(!!token);
  throw new Error(`${providerName} API error: ${res.status} ${res.statusText}`);
}

/** The branch and directory an analysis reads: explicit target, else the URL's, else the default branch / root. */
export function resolveTarget(parsed: ParsedGitUrl, target: AnalysisTarget, defaultBranch: string): { branch: string; subdirectory: string } {
  return {
    branch: target.branch || parsed.ref || defaultBranch,
    subdirectory: target.subdirectory ?? parsed.subpath ?? '',
  };
}

// Generated source

/** What the from-URL generation's source tracks (the review's Branch / Run on push / Source connection). */
export interface RepositorySourceChoice {
  /** `owner/repo` (a GitLab group path kept whole). */
  repo: string;
  branch: string;
  /** Start a run on every push (CodeConnections trigger on push) — default true. */
  runOnPush: boolean;
  /** A validated CodeConnections ARN, when the caller already chose one. */
  connectionArn?: string;
}

/**
 * Set a generated config's `synth.source` to the repository's CodeConnections
 * source — for EVERY provider, whatever the model wrote. A `github` source would
 * need the org's `pipeline-builder/<orgId>/github-token` secret stored in the
 * deploy account first (`pipeline-manager infra store-github-token`), and the model has no
 * way to know the connection; the review step supplies the connection, and the
 * pipeline service refuses a codestar source without one (PIPELINE_SOURCE_INVALID).
 * Mutates `props`.
 */
export function applyRepositorySource(props: Record<string, unknown>, choice: RepositorySourceChoice): void {
  const synth = (props.synth && typeof props.synth === 'object' && !Array.isArray(props.synth))
    ? props.synth as Record<string, unknown>
    : {};
  synth.source = {
    type: 'codestar',
    options: {
      repo: choice.repo,
      branch: choice.branch,
      trigger: choice.runOnPush ? 'AUTO' : 'NONE',
      ...(choice.connectionArn ? { connectionArn: choice.connectionArn } : {}),
    },
  };
  props.synth = synth;
}
