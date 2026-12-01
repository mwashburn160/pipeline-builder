// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's `inspect_repository` — Generate from Git reading a PRIVATE
 * github.com repository with the org's stored GitHub token, without the token
 * ever leaving the account:
 *
 *  1. the token secret is chosen by the deploy job's own rule (api-core
 *     `chooseGitHubTokenSecret`: the repository owner's secret when it exists,
 *     else the org default) — DescribeSecret, then GetSecretValue on that one;
 *  2. each read the claim names (the repository's metadata, its languages, one
 *     path's contents on one ref — already checked by the verifier) becomes ONE
 *     GET to `https://api.github.com/repos/<owner>/<repo>…`, a URL built here from
 *     validated segments, never taken from the claim;
 *  3. each answer is reduced to exactly the fields the platform's analyzer
 *     reads (api-core `parseRepositoryReadBody`) — a body of any other shape is
 *     a failed read (502), a response over {@link INSPECT_MAX_READ_BYTES} is
 *     413, and once the reply would pass {@link INSPECT_MAX_REPLY_BYTES} every
 *     further read is 413 too.
 *
 * The token is sent only to api.github.com, and redirects are never followed; it is never
 * returned and never logged. The reads are the repository owner's text: the
 * platform fences them in the prompt as untrusted data.
 */

import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import {
  INSPECT_MAX_READ_BYTES, INSPECT_MAX_REPLY_BYTES,
  type RepositoryRead, type RunInspectClaim,
} from '@pipeline-builder/api-core/pipeline-runners';
import {
  chooseGitHubTokenSecret, DEFAULT_SECRETS_PATH_PREFIX, parseRepositoryReadBody, type RepositoryReadResult,
} from '@pipeline-builder/api-core/pipeline-source';
import type { Sender } from './pipeline-tag.js';
import { describeSecretLookup } from './runner-sources.js';

/** The GitHub REST API — the only host the token is ever sent to. */
const GITHUB_API = 'https://api.github.com';
/** One GitHub read's time budget: the platform waits 10 s for the whole reply. */
const GITHUB_TIMEOUT_MS = 6_000;

/**
 * One authenticated GET to the GitHub API: the status, and the body text —
 * null when it was larger than {@link INSPECT_MAX_READ_BYTES} (never buffered
 * past it).
 */
export type GitHubGet = (url: string, token: string) => Promise<{ status: number; text: string | null }>;

/** What inspect_repository uses. */
export interface InspectDeps {
  secrets(region: string): Sender;
  github: GitHubGet;
}

/** A body read up to `cap` bytes; null past it (the rest is never read). */
async function readCapped(res: Response, cap: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The real GitHub GET: a timeout, the body capped, and redirects NEVER
 * followed — the token must not reach another URL. A redirect (GitHub answers a
 * renamed repository with 301) is returned as its own status, a failed read the
 * analyzer reports, rather than a network error.
 */
export const githubGet: GitHubGet = async (url, token) => {
  const res = await fetch(url, {
    headers: {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'pipeline-builder-runner',
      'X-GitHub-Api-Version': '2022-11-28',
      'Authorization': `Bearer ${token}`,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    return { status: res.status, text: '' };
  }
  return { status: res.status, text: await readCapped(res, INSPECT_MAX_READ_BYTES) };
};

/** The URL of one read, from validated segments. */
function readUrl(repository: RunInspectClaim['repository'], read: RepositoryRead): string {
  const base = `${GITHUB_API}/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}`;
  if (read.kind === 'repo') return base;
  if (read.kind === 'languages') return `${base}/languages`;
  const path = read.path ? read.path.split('/').map(encodeURIComponent).join('/') : '';
  return `${base}/contents/${path}?ref=${encodeURIComponent(read.ref)}`;
}

/** One read's answer: a non-2xx status alone, a 2xx with its projected body, 413 too large, 502 unusable, 504 unreachable. */
async function answer(deps: InspectDeps, claim: RunInspectClaim, read: RepositoryRead, token: string): Promise<RepositoryReadResult> {
  let got: { status: number; text: string | null };
  try {
    got = await deps.github(readUrl(claim.repository, read), token);
  } catch {
    return { status: 504 };
  }
  if (got.status < 200 || got.status >= 300) return { status: got.status };
  if (got.text === null) return { status: 413 };
  let json: unknown;
  try {
    json = JSON.parse(got.text);
  } catch {
    return { status: 502 };
  }
  const body = parseRepositoryReadBody(read, json);
  return body === null ? { status: 502 } : { status: got.status, body };
}

/**
 * inspect_repository: the reads, in order, or GITHUB_TOKEN_MISSING when neither
 * the owner's nor the org's token secret holds a token in the claim's region.
 */
export async function inspectRepository(claim: RunInspectClaim, deps: InspectDeps): Promise<{ results: RepositoryReadResult[] } | 'GITHUB_TOKEN_MISSING'> {
  const choice = await chooseGitHubTokenSecret(
    { orgId: claim.orgId, owner: claim.repository.owner, prefix: DEFAULT_SECRETS_PATH_PREFIX },
    describeSecretLookup(deps, claim.region),
  );
  if (!choice.found) return 'GITHUB_TOKEN_MISSING';
  const out = await deps.secrets(claim.region).send(new GetSecretValueCommand({ SecretId: choice.secret })) as { SecretString?: string };
  const token = typeof out.SecretString === 'string' ? out.SecretString.trim() : '';
  if (!token) return 'GITHUB_TOKEN_MISSING';

  const answers = await Promise.all(claim.reads.map((read) => answer(deps, claim, read, token)));
  // The whole reply stays under the platform's cap: past it, a read is 413.
  let total = 0;
  const results = answers.map((a) => {
    if (a.body === undefined) return a;
    // Bytes, as the platform measures the reply — a description can be multi-byte.
    total += Buffer.byteLength(JSON.stringify(a.body));
    return total > INSPECT_MAX_REPLY_BYTES ? { status: 413 } : a;
  });
  return { results };
}
