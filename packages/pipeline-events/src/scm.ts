// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { githubOwnerProblem, githubTokenSecretName } from '@pipeline-builder/api-core/pipeline-source';
import { getAuthToken } from './auth.js';
import { loadEventsConfig } from './config.js';
import { BoundedMap, CACHE_MAX_ENTRIES, fetchWithTimeout, loadSdk, log } from './util.js';

// In-account commit-range resolution.
// For a source/deploy event carrying a commitSha we resolve the commit timestamp
// (and how many commits shipped) for the range since the last resolved sha of the
// same pipeline — entirely IN-ACCOUNT, per source type:
//   • CodeCommit  → AWS SDK GetCommit (walk first-parents back to the boundary).
//   • GitHub/CodeConnections-GitHub → GitHub REST compare/commits API. Authenticated
//     with the org's `pipeline-builder/{orgId}/github-token` secret when present
//     (derived from PLATFORM_SECRET_NAME), otherwise best-effort unauthenticated.
//   • Bitbucket   → Bitbucket REST commit API (single-commit; range walk omitted).
// The oldest unshipped commit's timestamp → `commitTimestamp`; the number of commits
// in the range → `commitCount`. Everything here is BEST-EFFORT: on any failure the
// fields are simply omitted (reporting falls back to `unknown`). It must NEVER fail
// the batch.
//
// IAM required by this path (document only — granted on the events stack):
//   • codecommit:GetCommit            (CodeCommit sources)
//   • secretsmanager:GetSecretValue on `pipeline-builder/*/github-token` and
//     `pipeline-builder/*/github-token/<owner>` (token SCM sources)

type SourceProvider = 'github' | 'bitbucket' | 'codecommit' | 'unknown';
export interface SourceRef {
  sha: string;
  provider: SourceProvider;
  owner?: string;
  repo?: string;
  repositoryName?: string;
}
export interface CommitInfo { commitTimestamp?: string; commitCount?: number }

// Per-(pipeline,sha) resolved result — computed once, reused across the many events
// (PIPELINE/STAGE/ACTION) that share a source revision and across redeliveries.
// Only RESOLVED results are cached — an empty `{}` (SCM cooldown, a timeout, a
// 404 from a repo whose token was just added) must not pin "no commit info" for
// that sha for the container's lifetime.
const commitResultCache = new BoundedMap<string, CommitInfo>(CACHE_MAX_ENTRIES);
// Last sha a SUCCESSFUL DEPLOY shipped per pipeline — the exclusive lower bound for
// the next range ("commits since the last deploy"). Advanced only by a successful
// deploy event (see `ResolveOptions.successfulDeploy`), never by a source event, a
// failed deploy or a non-deploy stage: those did not ship their sha, and letting
// them move the bound made the next deploy's range (and so its lead time and
// commitCount) start from a commit that never reached an environment. In-memory, so
// a cold start empties it; `fetchLastDeployedSha` then reads the bound back from
// the reporting API, because resolving as a single commit made lead time and
// commitCount far too small on every fresh container — which is most of them.
const lastShaByPipeline = new BoundedMap<string, string>(CACHE_MAX_ENTRIES);
// Pipelines whose bound we already asked the reporting API for and it had none.
// Without this, a pipeline that genuinely has never deployed re-asks on every
// event for the life of the container. BOUNDED (oldest evicted first): a fleet
// container sees an open-ended set of pipelines, and an evicted entry only costs
// one more lookup.
export const NO_RECORDED_DEPLOY_MAX = 1000;
const noRecordedDeploy = new BoundedMap<string, true>(NO_RECORDED_DEPLOY_MAX);
// Per-sha CodeCommit metadata cache (date + first-parent) for range walks.
const commitMetaCache = new BoundedMap<string, { date?: string; parents?: string[] }>(CACHE_MAX_ENTRIES);
// SCM rate-limit cooldown: after a 403/429 we stop calling the SCM for SCM_COOLDOWN_MS (config.ts).
let scmCooldownUntil = 0;
// Cap the CodeCommit first-parent walk so a long range can't blow the Lambda timeout.
const MAX_COMMIT_WALK = 50;

// The forwarder is a fleet Lambda: one warm container resolves events for MANY
// orgs, so the GitHub token MUST be keyed by the event's resolved org (not a single
// container-global token) and by the repository's OWNER: an org may store one
// token per GitHub owner (`<prefix>/<orgId>/github-token/<owner>`, e.g. a
// fine-grained token) next to its default (`<prefix>/<orgId>/github-token`) —
// the owner's is read first, as the synth's deploy-time choice does. The prefix
// comes from PLATFORM_SECRET_NAME (`<prefix>/<containerOrg>/platform`).
// Only a token that was READ is cached for the container's life. A miss (neither
// secret, empty ones, or a GetSecretValue error — throttling, a network blip, an
// IAM change still propagating) is negative-cached for GITHUB_TOKEN_MISS_TTL_MS
// only: caching it forever pinned an org to unauthenticated (60 req/h)
// resolution until the container recycled because of one transient error.
const githubTokenByOrg = new BoundedMap<string, string>(CACHE_MAX_ENTRIES);
const githubTokenMissUntil = new BoundedMap<string, number>(CACHE_MAX_ENTRIES);
export const GITHUB_TOKEN_MISS_TTL_MS = 60_000;

/**
 * The github-token secrets to try for an org and owner, owner's first. The org
 * is `orgId`, else (the pipeline carried no OrgId tag) the container's own.
 * Empty when PLATFORM_SECRET_NAME isn't the expected `.../platform` shape.
 */
function githubTokenSecretNames(orgId: string | null, owner: string | undefined): string[] {
  const name = loadEventsConfig().platformSecretName;
  if (!name || !name.endsWith('/platform')) return [];
  const base = name.slice(0, -'/platform'.length); // <prefix>/<containerOrg>
  const slash = base.lastIndexOf('/');
  if (slash <= 0) return [];
  const prefix = base.slice(0, slash);
  const org = orgId ?? base.slice(slash + 1);
  const orgDefault = githubTokenSecretName(org, undefined, prefix);
  return owner && !githubOwnerProblem(owner)
    ? [githubTokenSecretName(org, owner, prefix), orgDefault]
    : [orgDefault];
}

/** One secret's raw token, or null (missing, empty, or unreadable — logged by NAME, never by value). */
async function readTokenSecret(secretName: string, orgId: string | null): Promise<string | null> {
  try {
    const client = new SecretsManagerClient({});
    const res = await client.send(new GetSecretValueCommand({ SecretId: secretName }));
    // A github-token secret is a RAW token string (not JSON — CDK resolves it via
    // the default SecretString with no key).
    return res.SecretString && res.SecretString.length > 0 ? res.SecretString.trim() || null : null;
  } catch (err) {
    const error = (err as { name?: string })?.name;
    if (error !== 'ResourceNotFoundException') log.warn('github-token secret could not be read', { orgId, secretName, error });
    return null;
  }
}

/** Read (and cache, per org + owner) the GitHub token: the owner's, else the org default; null → unauthenticated. */
async function getGitHubToken(orgId: string | null, owner?: string): Promise<string | null> {
  const ownerKey = owner?.toLowerCase();
  const key = `${orgId ?? ''}|${ownerKey ?? ''}`;
  const cached = githubTokenByOrg.get(key);
  if (cached !== undefined) return cached;
  const missUntil = githubTokenMissUntil.get(key);
  if (missUntil !== undefined && Date.now() < missUntil) return null;
  // No `.../platform` PLATFORM_SECRET_NAME: a config fact for the container's life,
  // not a lookup result — nothing to retry.
  const names = githubTokenSecretNames(orgId, ownerKey);
  if (names.length === 0) return null;
  let token: string | null = null;
  for (const secretName of names) {
    token = await readTokenSecret(secretName, orgId);
    if (token) break;
  }
  if (token) {
    githubTokenByOrg.set(key, token);
    githubTokenMissUntil.delete(key);
  } else {
    log.warn('No github-token secret (owner or org default) — GitHub commit resolution will be unauthenticated', { orgId, secretNames: names });
    githubTokenMissUntil.set(key, Date.now() + GITHUB_TOKEN_MISS_TTL_MS);
  }
  return token;
}

/** Normalize a commit date to ISO 8601. Accepts ISO strings and CodeCommit's
 *  "<epoch-seconds> +ZZZZ" form. Returns undefined when unparseable. */
function toIso(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const epoch = /^(\d{9,})\b/.exec(value.trim());
  if (epoch) {
    const d = new Date(Number(epoch[1]) * 1000);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Classify a source-revision URL into a provider + repo coordinates. */
export function classifySource(url: string | undefined): Omit<SourceRef, 'sha'> {
  if (!url) return { provider: 'unknown' };
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === 'github.com' || host.endsWith('.github.com')) {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) return { provider: 'github', owner: parts[0], repo: parts[1].replace(/\.git$/, '') };
    }
    if (host === 'bitbucket.org') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) return { provider: 'bitbucket', owner: parts[0], repo: parts[1].replace(/\.git$/, '') };
    }
    if (u.pathname.toLowerCase().includes('codecommit') || u.hash.toLowerCase().includes('codecommit') || u.pathname.includes('/repositories/')) {
      const m = /repositor(?:y|ies)\/([^/#?]+)/.exec(u.pathname + u.hash);
      if (m) return { provider: 'codecommit', repositoryName: decodeURIComponent(m[1]) };
    }
  } catch {
    // not a URL → unknown
  }
  return { provider: 'unknown' };
}

let codecommitClientsByRegion: Map<string, { send(command: unknown): Promise<unknown> }> | undefined;
interface CodeCommitModule {
  CodeCommitClient: new (config: { region: string }) => { send(command: unknown): Promise<unknown> };
  GetCommitCommand: new (input: { repositoryName: string; commitId: string }) => unknown;
}
let codecommitMod: CodeCommitModule | undefined;
async function codeCommitClient(region: string): Promise<{ send(command: unknown): Promise<unknown> }> {
  if (!codecommitMod) codecommitMod = await loadSdk<CodeCommitModule>('@aws-sdk/client-codecommit');
  if (!codecommitClientsByRegion) codecommitClientsByRegion = new Map();
  let client = codecommitClientsByRegion.get(region);
  if (!client) {
    client = new codecommitMod.CodeCommitClient({ region });
    codecommitClientsByRegion.set(region, client);
  }
  return client;
}

/** Fetch (cached) a single CodeCommit commit's date + first parents via GetCommit. */
async function codeCommitMeta(region: string, repositoryName: string, commitId: string): Promise<{ date?: string; parents?: string[] } | undefined> {
  const cached = commitMetaCache.get(commitId);
  if (cached) return cached;
  if (!codecommitMod) codecommitMod = await loadSdk<CodeCommitModule>('@aws-sdk/client-codecommit');
  const client = await codeCommitClient(region);
  const out = await client.send(new codecommitMod.GetCommitCommand({ repositoryName, commitId })) as {
    commit?: { committer?: { date?: string }; author?: { date?: string }; parents?: string[] };
  };
  const commit = out.commit;
  const meta = { date: toIso(commit?.committer?.date ?? commit?.author?.date), parents: commit?.parents };
  commitMetaCache.set(commitId, meta);
  return meta;
}

async function resolveCodeCommit(region: string, repositoryName: string, sha: string, sinceSha?: string): Promise<CommitInfo> {
  let cur: string | undefined = sha;
  let count = 0;
  let oldest: string | undefined;
  let truncated = false;
  for (let i = 0; ; i++) {
    if (!cur) break; // reached history root — the whole range is covered
    if (sinceSha && cur === sinceSha) break; // reached the exclusive lower bound
    if (i >= MAX_COMMIT_WALK) { truncated = true; break; } // hit the cap before the boundary
    const meta = await codeCommitMeta(region, repositoryName, cur);
    if (!meta?.date) break;
    count++;
    oldest = meta.date;
    if (!sinceSha) break; // no range → single commit
    cur = meta.parents?.[0];
  }
  // A truncated walk yields a commit NEWER than the true oldest-unshipped commit,
  // which would UNDERSTATE lead time — omit the fields entirely rather than report a
  // wrong (too-small) value. Reporting falls back to `unknown`.
  if (truncated) return {};
  return oldest ? { commitTimestamp: oldest, commitCount: count } : {};
}

async function resolveGitHub(owner: string, repo: string, sha: string, sinceSha: string | undefined, orgId: string | null): Promise<CommitInfo> {
  const token = await getGitHubToken(orgId, owner);
  const headers: Record<string, string> = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'pipeline-builder-forwarder',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const rateLimited = (r: Response) => r.status === 403 || r.status === 429;
  // Every segment comes from the event or the reporting API: encode each so a
  // `?`, `#` or `/` in one cannot rewrite the request the token is sent with.
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  if (sinceSha) {
    const r = await fetchWithTimeout(`${base}/compare/${encodeURIComponent(sinceSha)}...${encodeURIComponent(sha)}`, { headers }, loadEventsConfig().scmFetchTimeoutMs);
    if (rateLimited(r)) { scmCooldownUntil = Date.now() + loadEventsConfig().scmCooldownMs; return {}; }
    if (r.ok) {
      const j = await r.json() as {
        total_commits?: number;
        commits?: Array<{ commit?: { committer?: { date?: string }; author?: { date?: string } } }>;
      };
      const commits = Array.isArray(j.commits) ? j.commits : [];
      // GitHub caps the compare's `commits` page (250 by default) while
      // `total_commits` counts the whole range. A truncated page cannot name the
      // oldest unshipped commit or the true count, so — exactly like a truncated
      // CodeCommit walk — omit both rather than report a too-small lead time and
      // count. Not a fall-through to the single commit: that understates too.
      if (typeof j.total_commits === 'number' && j.total_commits > commits.length) return {};
      if (commits.length > 0) {
        const oldest = toIso(commits[0]?.commit?.committer?.date ?? commits[0]?.commit?.author?.date);
        if (oldest) return { commitTimestamp: oldest, commitCount: commits.length };
      }
    }
    // fall through to single-commit resolution
  }
  const r2 = await fetchWithTimeout(`${base}/commits/${encodeURIComponent(sha)}`, { headers }, loadEventsConfig().scmFetchTimeoutMs);
  if (rateLimited(r2)) { scmCooldownUntil = Date.now() + loadEventsConfig().scmCooldownMs; return {}; }
  if (r2.ok) {
    const j = await r2.json() as { commit?: { committer?: { date?: string }; author?: { date?: string } } };
    const d = toIso(j.commit?.committer?.date ?? j.commit?.author?.date);
    if (d) return { commitTimestamp: d, commitCount: 1 };
  }
  return {};
}

async function resolveBitbucket(owner: string, repo: string, sha: string): Promise<CommitInfo> {
  const r = await fetchWithTimeout(`https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${encodeURIComponent(sha)}`, {
    headers: { 'User-Agent': 'pipeline-builder-forwarder', 'Accept': 'application/json' },
  }, loadEventsConfig().scmFetchTimeoutMs);
  if (r.status === 429) { scmCooldownUntil = Date.now() + loadEventsConfig().scmCooldownMs; return {}; }
  if (r.ok) {
    const j = await r.json() as { date?: string };
    const d = toIso(j.date);
    if (d) return { commitTimestamp: d, commitCount: 1 };
  }
  return {};
}

/** How the event being resolved relates to a deploy. */
export interface ResolveOptions {
  /**
   * True only for a SUCCESSFUL DEPLOY event — a STAGE event whose stage is in the
   * pipeline's `pb.deploys` map, in a succeeded state (the same predicate the
   * reporting deploy rollup uses for `dora_deployments.succeeded`). Only such an
   * event advances the pipeline's range boundary to `src.sha`.
   */
  successfulDeploy?: boolean;
}

/**
 * Resolve `commitTimestamp` + `commitCount` for a source/deploy event, in-account,
 * best-effort. Computed once per (pipelineId, sha); the pipeline's range boundary
 * advances to this sha only when `opts.successfulDeploy` (the sha has shipped —
 * whether or not its commit metadata resolved). Never throws — returns {} on any
 * failure.
 */
export async function resolveCommitInfo(
  pipelineId: string,
  orgId: string | null,
  region: string,
  src: SourceRef,
  opts: ResolveOptions = {},
): Promise<CommitInfo> {
  if (src.provider === 'unknown') return {};
  const rkey = `${pipelineId}|${src.sha}`;
  const cached = commitResultCache.get(rkey);
  if (cached) {
    if (opts.successfulDeploy) markDeployed(pipelineId, src.sha);
    return cached;
  }

  // Cold-start recovery: nothing in this container's memory, so ask the reporting
  // API what this pipeline last shipped. Without it the range below collapses to
  // the single newest commit.
  const prev = lastShaByPipeline.get(pipelineId) ?? await fetchLastDeployedSha(pipelineId);
  const sinceSha = prev && prev !== src.sha ? prev : undefined;

  let info: CommitInfo = {};
  try {
    if (src.provider === 'codecommit' && src.repositoryName) {
      info = await resolveCodeCommit(region, src.repositoryName, src.sha, sinceSha);
    } else if (src.provider === 'github' && src.owner && src.repo) {
      if (Date.now() >= scmCooldownUntil) info = await resolveGitHub(src.owner, src.repo, src.sha, sinceSha, orgId);
    } else if (src.provider === 'bitbucket' && src.owner && src.repo) {
      if (Date.now() >= scmCooldownUntil) info = await resolveBitbucket(src.owner, src.repo, src.sha);
    }
  } catch (err) {
    log.warn('Commit resolution failed (omitting commitTimestamp/commitCount)', { provider: src.provider, error: (err as { name?: string })?.name ?? String(err) });
    info = {};
  }

  if (info.commitTimestamp) commitResultCache.set(rkey, info);
  if (opts.successfulDeploy) markDeployed(pipelineId, src.sha);
  return info;
}

/** A successful deploy shipped `sha`: it is the next range's exclusive lower bound. */
function markDeployed(pipelineId: string, sha: string): void {
  lastShaByPipeline.set(pipelineId, sha);
  noRecordedDeploy.delete(pipelineId);
}

/**
 * The exclusive lower bound from durable storage, for a container whose memory is
 * empty. Best-effort: on ANY failure this returns undefined and the caller resolves
 * a single commit exactly as before, so a reporting-API blip degrades lead time
 * rather than failing the batch (which would redeliver already-forwarded events).
 *
 * No `environment` is sent: this runs while handling the SOURCE event, and the
 * execution has not reached a deploy stage yet, so the environment is not yet
 * known. The API then answers "last shipped anywhere", which is the correct bound
 * for an SCM range walk.
 */
async function fetchLastDeployedSha(pipelineId: string): Promise<string | undefined> {
  const baseUrl = loadEventsConfig().platformBaseUrl;
  if (!baseUrl || noRecordedDeploy.has(pipelineId)) return undefined;
  try {
    // The package's REPORTING budget, deliberately, not SCM_FETCH_TIMEOUT_MS: this is a
    // call to our own reporting service, and the tighter SCM deadline exists for
    // third-party forges we cannot reason about.
    const res = await fetchWithTimeout(
      `${baseUrl}/api/reports/events/last-deploy-commit?pipelineId=${encodeURIComponent(pipelineId)}`,
      { headers: { Authorization: `Bearer ${await getAuthToken()}`, Accept: 'application/json' } },
    );
    if (!res.ok) {
      log.warn('Last-deploy-commit lookup failed; resolving a single commit', { status: res.status });
      return undefined;
    }
    const body = await res.json() as { data?: { commitSha?: string | null } };
    const sha = body.data?.commitSha ?? undefined;
    if (!sha) {
      // A real "never deployed" answer — remember it so we ask once per container.
      noRecordedDeploy.set(pipelineId, true);
      return undefined;
    }
    lastShaByPipeline.set(pipelineId, sha);
    return sha;
  } catch (err) {
    log.warn('Last-deploy-commit lookup errored; resolving a single commit', {
      error: (err as { name?: string })?.name ?? String(err),
    });
    return undefined;
  }
}

/** @internal Test-only: forget resolved commits, SCM cooldown and cached tokens. */
export function _resetScmForTests(): void {
  commitResultCache.clear();
  lastShaByPipeline.clear();
  noRecordedDeploy.clear();
  commitMetaCache.clear();
  scmCooldownUntil = 0;
  githubTokenByOrg.clear();
  githubTokenMissUntil.clear();
}

/** @internal Test-only: the bounded caches' sizes and the current range bound. */
export function _scmStateForTests(pipelineId?: string): { noRecordedDeploy: number; lastSha: string | undefined } {
  return { noRecordedDeploy: noRecordedDeploy.size, lastSha: pipelineId ? lastShaByPipeline.get(pipelineId) : undefined };
}
