// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { assertRepoReadable, buildAnalysis, resolveTarget } from './analysis-core.js';
import type { AnalysisTarget, ParsedGitUrl, RepoAnalysis } from './analysis-core.js';
import { fetchWithTimeout } from './http.js';
import { encodePath, filesToRead, MAX_FILE_RESPONSE_BYTES, readRepoFiles, requireTarget, WORKFLOWS_DIR, type DirEntry } from './repo-files.js';

const GITHUB_API_BASE_URL = CoreConstants.GITHUB_API_BASE_URL;

/** A `/contents/` entry or file. */
interface ContentsItem { name: string; type: string; encoding?: string; content?: string }

/**
 * Analyze a GitHub repository via the GitHub REST API: metadata, languages,
 * the analyzed directory's listing (the subdirectory, else the root) on the
 * chosen branch, and the contents of its build/CI files (`repo-files.ts`).
 *
 * @param parsed - Parsed Git URL with owner/repo
 * @param target - Token, branch and subdirectory to read
 * @returns Repository analysis
 */
export async function analyzeGitHubRepo(parsed: ParsedGitUrl, target: AnalysisTarget = {}): Promise<RepoAnalysis> {
  const { token } = target;
  const headers: Record<string, string> = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'pipeline-builder',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const baseUrl = GITHUB_API_BASE_URL;

  // Encode each path segment — an SSH URL like `git@github.com:../../x/y` parses
  // to owner/repo segments containing `..`/`/`; without encoding they would
  // path-traverse within api.github.com to an arbitrary endpoint.
  const owner = encodeURIComponent(parsed.owner);
  const repo = encodeURIComponent(parsed.repo);
  const repoBase = `${baseUrl}/repos/${owner}/${repo}`;

  const [repoRes, langRes] = await Promise.all([
    fetchWithTimeout(repoBase, { headers }),
    fetchWithTimeout(`${repoBase}/languages`, { headers }),
  ]);
  assertRepoReadable(repoRes, 'GitHub', token);

  const repoData = repoRes.json<Record<string, unknown>>();
  const languages = langRes.ok ? langRes.json<Record<string, number>>() : {};
  const defaultBranch = (repoData.default_branch as string) || 'main';
  const { branch, subdirectory } = resolveTarget(parsed, target, defaultBranch);
  const ref = `?ref=${encodeURIComponent(branch)}`;
  const contentsUrl = (path: string) => `${repoBase}/contents/${path ? encodePath(path) : ''}${ref}`;

  /** A directory's entries, files and dirs only; null when it is not there (404), else fail-soft: none. */
  const list = async (path: string): Promise<DirEntry[] | null> => {
    const res = await fetchWithTimeout(contentsUrl(path), { headers }).catch(() => null);
    if (res?.status === 404) return null;
    if (!res?.ok) return [];
    const body = res.json<unknown>();
    if (!Array.isArray(body)) return [];
    return (body as ContentsItem[])
      .filter((c) => c.type === 'file' || c.type === 'dir')
      .map((c) => ({ name: c.name, type: c.type as 'file' | 'dir' }));
  };

  const { rootEntries, dirEntries } = requireTarget(await list(''), subdirectory ? await list(subdirectory) : undefined, { branch, defaultBranch, subdirectory });
  const hasGithubDir = rootEntries.some((e) => e.type === 'dir' && e.name === '.github');
  const workflowEntries = hasGithubDir ? (await list(WORKFLOWS_DIR) ?? []) : [];

  const files = await readRepoFiles(filesToRead({ subdirectory, dirEntries, rootEntries, workflowEntries }), async (path) => {
    const res = await fetchWithTimeout(contentsUrl(path), { headers, maxResponseBytes: MAX_FILE_RESPONSE_BYTES });
    if (!res.ok) return null;
    const item = res.json<ContentsItem>();
    if (item.type !== 'file' || item.encoding !== 'base64' || typeof item.content !== 'string') return null;
    return Buffer.from(item.content, 'base64').toString('utf8');
  });

  const detectedFiles = dirEntries.map((c) => c.name);
  if (workflowEntries.length > 0) detectedFiles.push(WORKFLOWS_DIR);

  return buildAnalysis(parsed, {
    defaultBranch,
    branch,
    subdirectory,
    description: (repoData.description as string) || '',
    topics: (repoData.topics as string[]) || [],
    languages,
    detectedFiles,
    files,
  });
}
