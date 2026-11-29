// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { assertRepoReadable, buildAnalysis, resolveTarget } from './analysis-core.js';
import type { AnalysisTarget, ParsedGitUrl, RepoAnalysis } from './analysis-core.js';
import { fetchWithTimeout } from './http.js';
import { encodePath, filesToRead, MAX_FILE_RESPONSE_BYTES, readRepoFiles, requireTarget, WORKFLOWS_DIR, type DirEntry } from './repo-files.js';

const BITBUCKET_API_BASE_URL = CoreConstants.BITBUCKET_API_BASE_URL;

/**
 * Analyze a Bitbucket repository via the Bitbucket REST API: metadata, the
 * analyzed directory's listing on the chosen branch, and the contents of its
 * build/CI files (`repo-files.ts`).
 *
 * The listing names the branch in the path (`/src/<branch>/<dir>/`): the bare
 * `/src/` answers with a redirect to the main branch's commit, which the
 * SSRF-safe fetch refuses.
 *
 * @param parsed - Parsed Git URL with owner/repo
 * @param target - Token, branch and subdirectory to read
 * @returns Repository analysis
 */
export async function analyzeBitbucketRepo(parsed: ParsedGitUrl, target: AnalysisTarget = {}): Promise<RepoAnalysis> {
  const { token } = target;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const baseUrl = BITBUCKET_API_BASE_URL;

  // Encode each path segment so owner/repo values (which for SSH URLs may embed
  // `..`/`/`) can't path-traverse within api.bitbucket.org.
  const owner = encodeURIComponent(parsed.owner);
  const repo = encodeURIComponent(parsed.repo);
  const repoBase = `${baseUrl}/repositories/${owner}/${repo}`;

  const repoRes = await fetchWithTimeout(repoBase, { headers });
  assertRepoReadable(repoRes, 'Bitbucket', token);

  const repoData = repoRes.json<Record<string, unknown>>();
  const mainBranch = repoData.mainbranch as Record<string, unknown> | undefined;
  const language = repoData.language as string | undefined;
  const defaultBranch = (mainBranch?.name as string) || 'main';
  const { branch, subdirectory } = resolveTarget(parsed, target, defaultBranch);
  const srcBase = `${repoBase}/src/${encodeURIComponent(branch)}`;

  /** A directory's entries (files and directories); null when it is not there (404), else fail-soft: none. */
  const list = async (path: string): Promise<DirEntry[] | null> => {
    const res = await fetchWithTimeout(`${srcBase}/${path ? `${encodePath(path)}/` : ''}?pagelen=100`, { headers }).catch(() => null);
    if (res?.status === 404) return null;
    if (!res?.ok) return [];
    const body = res.json<{ values?: Array<{ path: string; type: string }> }>();
    return (body.values ?? [])
      .filter((s) => s.type === 'commit_file' || s.type === 'commit_directory')
      // Entries carry their full path; the listing's own names are its last segment.
      .map((s) => ({ name: s.path.split('/').pop() ?? s.path, type: s.type === 'commit_file' ? 'file' as const : 'dir' as const }));
  };

  const { rootEntries, dirEntries } = requireTarget(await list(''), subdirectory ? await list(subdirectory) : undefined, { branch, defaultBranch, subdirectory });
  const hasGithubDir = rootEntries.some((e) => e.type === 'dir' && e.name === '.github');
  const workflowEntries = hasGithubDir ? (await list(WORKFLOWS_DIR) ?? []) : [];

  const files = await readRepoFiles(filesToRead({ subdirectory, dirEntries, rootEntries, workflowEntries }), async (path) => {
    const res = await fetchWithTimeout(`${srcBase}/${encodePath(path)}`, { headers, maxResponseBytes: MAX_FILE_RESPONSE_BYTES });
    return res.ok ? res.text() : null;
  });

  // Bitbucket doesn't have a languages endpoint like GitHub — use the top-level language field
  const languages: Record<string, number> = {};
  if (language) languages[language] = 100;

  const detectedFiles = dirEntries.map((e) => e.name);
  if (workflowEntries.length > 0) detectedFiles.push(WORKFLOWS_DIR);

  return buildAnalysis(parsed, {
    defaultBranch,
    branch,
    subdirectory,
    description: (repoData.description as string) || '',
    topics: [],
    languages,
    detectedFiles,
    files,
  });
}
