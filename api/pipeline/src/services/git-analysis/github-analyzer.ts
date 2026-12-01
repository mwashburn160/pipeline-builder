// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { RepoVisibility } from '@pipeline-builder/api-core/pipeline-source';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { assertRepoReadable, buildAnalysis, metadataRead, resolveTarget } from './analysis-core.js';
import type { AnalysisTarget, ParsedGitUrl, RepoAnalysis } from './analysis-core.js';
import { fetchWithTimeout } from './http.js';
import { encodePath, MAX_FILE_RESPONSE_BYTES, readRepoContents, type DirEntry } from './repo-files.js';

const GITHUB_API_BASE_URL = CoreConstants.GITHUB_API_BASE_URL;

/** A `/contents/` entry or file. */
interface ContentsItem { name: string; type: string; encoding?: string; content?: string }

/** One GitHub API answer, as the analyzer reads it. */
export interface GitHubResponse {
  ok: boolean;
  status: number;
  statusText: string;
  /** Response headers (the direct read's; a runner's answer carries none). */
  headers?: Record<string, string>;
  json<T>(): T;
}

/**
 * The three GitHub reads an analysis makes, wherever they run: from this
 * service ({@link directGitHubReader}, anonymous or with a pasted token), or
 * inside the target AWS account by a pipeline runner with the org's stored
 * token (`runners/repository-inspect.ts`). Same analysis either way.
 */
export interface GitHubReader {
  /** Whether the reads carry a token (a refused repository then means "the token can't read it"). */
  readonly authenticated: boolean;
  repo(): Promise<GitHubResponse>;
  languages(): Promise<GitHubResponse>;
  /** `path`'s contents on `ref` ('' = the root); `file` caps the response at the per-file limit. */
  contents(path: string, ref: string, opts?: { file?: boolean }): Promise<GitHubResponse>;
}

/** The reads through the SSRF-safe `fetchWithTimeout`, with `token` as a Bearer header when given. */
function directGitHubReader(parsed: ParsedGitUrl, token?: string): GitHubReader {
  const headers: Record<string, string> = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'pipeline-builder',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Encode each path segment — an SSH URL like `git@github.com:../../x/y` parses
  // to owner/repo segments containing `..`/`/`; without encoding they would
  // path-traverse within api.github.com to an arbitrary endpoint.
  const repoBase = `${GITHUB_API_BASE_URL}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  return {
    authenticated: !!token,
    repo: () => fetchWithTimeout(repoBase, { headers }),
    languages: () => fetchWithTimeout(`${repoBase}/languages`, { headers }),
    contents: (path, ref, opts = {}) => fetchWithTimeout(
      `${repoBase}/contents/${path ? encodePath(path) : ''}?ref=${encodeURIComponent(ref)}`,
      { headers, ...(opts.file ? { maxResponseBytes: MAX_FILE_RESPONSE_BYTES } : {}) },
    ),
  };
}

/** GitHub's own flag: `internal` (an enterprise's) counts as private. */
function visibilityOf(repoData: Record<string, unknown>): RepoVisibility {
  if (repoData.visibility === 'private' || repoData.visibility === 'internal' || repoData.private === true) return 'private';
  if (repoData.visibility === 'public' || repoData.private === false) return 'public';
  return 'unknown';
}

/**
 * Analyze a GitHub repository via the GitHub REST API: metadata, languages,
 * the analyzed directory's listing (the subdirectory, else the root) on the
 * chosen branch, and the contents of its build/CI files (`repo-files.ts`).
 *
 * @param parsed - Parsed Git URL with owner/repo
 * @param target - Token, branch and subdirectory to read
 * @param reader - Where the reads run (default: from this service)
 * @returns Repository analysis
 */
export async function analyzeGitHubRepo(
  parsed: ParsedGitUrl,
  target: AnalysisTarget = {},
  reader: GitHubReader = directGitHubReader(parsed, target.token),
): Promise<RepoAnalysis> {
  // The languages read is optional: a failed one leaves the shares empty.
  const [repoRes, langRes] = await Promise.all([metadataRead(reader.repo()), reader.languages().catch(() => null)]);
  assertRepoReadable(repoRes, 'GitHub', reader.authenticated ? 'token' : undefined);

  const repoData = repoRes.json<Record<string, unknown>>();
  // BYTES per language; buildAnalysis turns them into percentages.
  const languages = langRes?.ok ? langRes.json<Record<string, number>>() : {};
  const defaultBranch = (repoData.default_branch as string) || 'main';
  const { branch, subdirectory } = resolveTarget(parsed, target, defaultBranch);

  /** A directory's entries, files and dirs only; null when it is not there (404), else fail-soft: none. */
  const list = async (path: string): Promise<DirEntry[] | null> => {
    const res = await reader.contents(path, branch).catch(() => null);
    if (res?.status === 404) return null;
    if (!res?.ok) return [];
    const body = res.json<unknown>();
    if (!Array.isArray(body)) return [];
    return (body as ContentsItem[])
      .filter((c) => c.type === 'file' || c.type === 'dir')
      .map((c) => ({ name: c.name, type: c.type as 'file' | 'dir' }));
  };

  /** A file's text; null when it cannot be read. */
  const read = async (path: string): Promise<string | null> => {
    const res = await reader.contents(path, branch, { file: true });
    if (!res.ok) return null;
    const item = res.json<ContentsItem>();
    if (item.type !== 'file' || item.encoding !== 'base64' || typeof item.content !== 'string') return null;
    return Buffer.from(item.content, 'base64').toString('utf8');
  };
  const { detectedFiles, files } = await readRepoContents({ branch, defaultBranch, subdirectory, list, read });

  return buildAnalysis(parsed, {
    defaultBranch,
    branch,
    subdirectory,
    visibility: visibilityOf(repoData),
    description: (repoData.description as string) || '',
    topics: (repoData.topics as string[]) || [],
    languages,
    detectedFiles,
    files,
  });
}
