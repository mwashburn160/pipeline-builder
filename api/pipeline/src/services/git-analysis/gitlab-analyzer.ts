// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { assertRepoReadable, buildAnalysis, metadataRead, resolveTarget } from './analysis-core.js';
import type { AnalysisTarget, ParsedGitUrl, RepoAnalysis } from './analysis-core.js';
import { fetchWithTimeout } from './http.js';
import { MAX_FILE_RESPONSE_BYTES, readRepoContents, type DirEntry } from './repo-files.js';

const GITLAB_API_BASE_URL = CoreConstants.GITLAB_API_BASE_URL;

/**
 * Analyze a GitLab repository via the GitLab REST API: metadata, languages,
 * the analyzed directory's tree on the chosen branch, and the contents of its
 * build/CI files (`repo-files.ts`).
 *
 * @param parsed - Parsed Git URL with owner/repo
 * @param target - Token, branch and subdirectory to read
 * @returns Repository analysis
 */
export async function analyzeGitLabRepo(parsed: ParsedGitUrl, target: AnalysisTarget = {}): Promise<RepoAnalysis> {
  const { token } = target;
  const headers: Record<string, string> = {};
  if (token) headers['PRIVATE-TOKEN'] = token;

  // `encodeURIComponent` over `owner/repo` is GitLab's own project-id encoding
  // and also stops a crafted segment path-traversing within the API host.
  const projectId = encodeURIComponent(`${parsed.owner}/${parsed.repo}`);
  // PINNED, never `parsed.host`: the host arrives in a request body. It was
  // interpolated from the parsed URL, which was safe only by the accident that
  // `GIT_PROVIDERS` (providerForHost) reaches this analyzer for `gitlab.com` alone — one new
  // self-hosted-GitLab branch in `parseGitUrl` and it became a request to an
  // attacker-chosen host from inside the cluster.
  const baseUrl = GITLAB_API_BASE_URL;
  const projectBase = `${baseUrl}/projects/${projectId}`;

  const [repoRes, langRes] = await Promise.all([
    metadataRead(fetchWithTimeout(projectBase, { headers })),
    // Optional: a failed languages read leaves the shares empty.
    fetchWithTimeout(`${projectBase}/languages`, { headers }).catch(() => null),
  ]);
  assertRepoReadable(repoRes, 'GitLab', token);

  const repoData = repoRes.json<Record<string, unknown>>();
  const languages = langRes?.ok ? langRes.json<Record<string, number>>() : {};
  const defaultBranch = (repoData.default_branch as string) || 'main';
  const { branch, subdirectory } = resolveTarget(parsed, target, defaultBranch);
  const ref = encodeURIComponent(branch);

  /** A directory's tree (blobs and trees); null when it is not there (404), else fail-soft: none. */
  const list = async (path: string): Promise<DirEntry[] | null> => {
    const pathParam = path ? `&path=${encodeURIComponent(path)}` : '';
    const res = await fetchWithTimeout(`${projectBase}/repository/tree?per_page=100&ref=${ref}${pathParam}`, { headers }).catch(() => null);
    if (res?.status === 404) return null;
    if (!res?.ok) return [];
    const body = res.json<unknown>();
    if (!Array.isArray(body)) return [];
    return (body as Array<{ name: string; type: string }>)
      .filter((t) => t.type === 'blob' || t.type === 'tree')
      .map((t) => ({ name: t.name, type: t.type === 'blob' ? 'file' as const : 'dir' as const }));
  };

  /** A file's text; null when it cannot be read. The raw-file endpoint takes the whole path as ONE encoded segment. */
  const read = async (path: string): Promise<string | null> => {
    const res = await fetchWithTimeout(`${projectBase}/repository/files/${encodeURIComponent(path)}/raw?ref=${ref}`, { headers, maxResponseBytes: MAX_FILE_RESPONSE_BYTES });
    return res.ok ? res.text() : null;
  };
  const { detectedFiles, files } = await readRepoContents({ branch, defaultBranch, subdirectory, list, read });

  const visibility = repoData.visibility === 'private' || repoData.visibility === 'internal'
    ? 'private'
    : repoData.visibility === 'public' ? 'public' : 'unknown';

  return buildAnalysis(parsed, {
    visibility,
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
