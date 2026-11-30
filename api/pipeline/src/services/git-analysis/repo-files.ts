// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { RepoFile } from './analysis-core.js';

/**
 * Which file CONTENTS an analysis reads for the prompt, and how much of each.
 *
 * The prompt used to tell the model to "use the commands from buildspec.yml"
 * without ever fetching it. These are the few files that actually say how a
 * repository builds — read through the analyzers' SSRF-safe
 * `fetchWithTimeout`, each response capped at {@link MAX_FILE_RESPONSE_BYTES},
 * at most {@link MAX_FILES} of them, and each summarized to
 * {@link MAX_FILE_CHARS} characters. Everything read is the repository owner's
 * text: the prompt fences it as untrusted data (`asPromptDataBlock`), and
 * nothing here logs it.
 */

/** Most files read per analysis (root + subdirectory + workflows together). */
export const MAX_FILES = 8;
/** Most GitHub Actions workflows read. */
export const MAX_WORKFLOWS = 3;
/** Cap on one file read's RESPONSE (bytes) — a larger file is skipped, never streamed in. */
export const MAX_FILE_RESPONSE_BYTES = 128 * 1024;
/** Characters of one file's summary that reach the prompt. */
export const MAX_FILE_CHARS = 6_000;

/** The files that say how a directory builds, in the order they are read. */
const BUILD_FILES = ['package.json', 'buildspec.yml', 'buildspec.yaml', 'Dockerfile', '.gitlab-ci.yml', 'bitbucket-pipelines.yml'] as const;

/** The workflows directory GitHub Actions reads. */
export const WORKFLOWS_DIR = '.github/workflows';

/** An entry of a directory listing. */
export interface DirEntry {
  name: string;
  type: 'file' | 'dir';
}

/** `dir/name`, or `name` at the root. */
export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** Whether a workflow file name is YAML. */
function isWorkflow(name: string): boolean {
  return /\.ya?ml$/i.test(name);
}

/**
 * The paths to read: the subdirectory's build files, then the root's (when a
 * subdirectory is analyzed), then up to {@link MAX_WORKFLOWS} workflows —
 * {@link MAX_FILES} in all.
 */
export function filesToRead(input: {
  subdirectory: string;
  dirEntries: DirEntry[];
  rootEntries: DirEntry[];
  workflowEntries: DirEntry[];
}): string[] {
  const out: string[] = [];
  const pick = (dir: string, entries: DirEntry[]) => {
    const names = new Set(entries.filter((e) => e.type === 'file').map((e) => e.name));
    for (const f of BUILD_FILES) if (names.has(f)) out.push(joinPath(dir, f));
  };
  pick(input.subdirectory, input.dirEntries);
  if (input.subdirectory) pick('', input.rootEntries);
  const workflows = input.workflowEntries.filter((e) => e.type === 'file' && isWorkflow(e.name)).slice(0, MAX_WORKFLOWS);
  for (const w of workflows) out.push(joinPath(WORKFLOWS_DIR, w.name));
  return [...new Set(out)].slice(0, MAX_FILES);
}

/**
 * The part of a file the prompt needs: a package.json's `scripts` only (its
 * dependency lists are noise and can be huge), any other file as text — both
 * capped at {@link MAX_FILE_CHARS}. Null when there is nothing usable.
 */
export function summarizeFile(path: string, text: string): string | null {
  if (!text.trim()) return null;
  if (path === 'package.json' || path.endsWith('/package.json')) {
    try {
      const pkg = JSON.parse(text) as { scripts?: unknown };
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts as Record<string, unknown> : {};
      const kept = Object.fromEntries(Object.entries(scripts).filter(([, v]) => typeof v === 'string').slice(0, 40));
      const json = JSON.stringify({ scripts: kept });
      return json.length > MAX_FILE_CHARS ? json.slice(0, MAX_FILE_CHARS) : json;
    } catch {
      return null;
    }
  }
  return text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n…[truncated]` : text;
}

/**
 * Read `paths` with `read` (fail-soft: a file that errors, is too large or is
 * empty is skipped) and summarize each.
 */
export async function readRepoFiles(paths: string[], read: (path: string) => Promise<string | null>): Promise<RepoFile[]> {
  const results = await Promise.all(paths.map(async (path) => {
    try {
      const text = await read(path);
      const content = text === null ? null : summarizeFile(path, text);
      return content === null ? null : { path, content };
    } catch {
      return null;
    }
  }));
  return results.filter((f): f is RepoFile => f !== null);
}

/**
 * Encode each segment of a repository path for a URL path. A `.` / `..` /
 * empty segment is refused outright — `encodeURIComponent` leaves dots alone,
 * so it would path-traverse within the provider's API host.
 */
export function encodePath(path: string): string {
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new Error('Refused repository path');
  return segments.map(encodeURIComponent).join('/');
}

/**
 * The root and analyzed-directory listings, or a clear error when the CHOSEN
 * branch or subdirectory is not there (a `null` listing is a 404). The default
 * branch's root 404 is an empty repository, not an error.
 */
export function requireTarget(
  root: DirEntry[] | null,
  dir: DirEntry[] | null | undefined,
  target: { branch: string; defaultBranch: string; subdirectory: string },
): { rootEntries: DirEntry[]; dirEntries: DirEntry[] } {
  if (root === null && target.branch !== target.defaultBranch) {
    throw new Error(`Branch "${target.branch}" was not found in the repository.`);
  }
  if (target.subdirectory && dir === null) {
    throw new Error(`Directory "${target.subdirectory}" was not found on branch "${target.branch}".`);
  }
  const rootEntries = root ?? [];
  return { rootEntries, dirEntries: target.subdirectory ? (dir ?? []) : rootEntries };
}

/**
 * Everything an analyzer reads below the repository metadata, on one
 * provider's `list` / `read`: the root and analyzed-directory listings
 * ({@link requireTarget}), the GitHub Actions workflows when the root has a
 * `.github` directory, and the build/CI files ({@link filesToRead},
 * {@link readRepoFiles}). `detectedFiles` is the analyzed directory's entry
 * names, plus {@link WORKFLOWS_DIR} when workflows were listed.
 */
export async function readRepoContents(opts: {
  branch: string;
  defaultBranch: string;
  subdirectory: string;
  /** A directory's entries; null when it is not there (404). */
  list: (path: string) => Promise<DirEntry[] | null>;
  /** A file's text; null when it cannot be read. */
  read: (path: string) => Promise<string | null>;
}): Promise<{ detectedFiles: string[]; files: RepoFile[] }> {
  const { branch, defaultBranch, subdirectory, list, read } = opts;
  const { rootEntries, dirEntries } = requireTarget(await list(''), subdirectory ? await list(subdirectory) : undefined, { branch, defaultBranch, subdirectory });
  const hasGithubDir = rootEntries.some((e) => e.type === 'dir' && e.name === '.github');
  const workflowEntries = hasGithubDir ? (await list(WORKFLOWS_DIR) ?? []) : [];
  const files = await readRepoFiles(filesToRead({ subdirectory, dirEntries, rootEntries, workflowEntries }), read);
  const detectedFiles = dirEntries.map((e) => e.name);
  if (workflowEntries.length > 0) detectedFiles.push(WORKFLOWS_DIR);
  return { detectedFiles, files };
}
