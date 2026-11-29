// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Agent } from 'https';
import type { Readable } from 'stream';
import { createLogger, ValidationError } from '@pipeline-builder/api-core';
import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import { isRepositoryName } from './namespaces.js';
import type { RegistryScope } from './scope.js';
import { authorizeAndIssue } from './token-service.js';
import { TtlCache } from './ttl-cache.js';
import { config } from '../config/index.js';
import { tunables } from '../config/tunables.js';

const logger = createLogger('registry-client');

/** Read timeout for blob streaming — short to fail fast on stuck upstream
 * connections. Override via `REGISTRY_BLOB_STREAM_TIMEOUT_MS`. */
const BLOB_STREAM_TIMEOUT_MS = tunables.registryHttp.blobStreamTimeoutMs;

/**
 * Request timeout (ms) for management calls against the upstream OCI registry
 * (env: `REGISTRY_HTTP_TIMEOUT_MS`).
 *
 * Deliberately LONGER than the global `HTTP_CLIENT_TIMEOUT_MS` (5s): catalog
 * listings, manifest reads and blob operations against the registry are slow
 * by nature (large layers, cold object storage), so the service-to-service
 * budget would abort healthy work.
 */
const REGISTRY_HTTP_TIMEOUT_MS = tunables.registryHttp.timeoutMs;

const protocol = config.registry.http ? 'http': 'https';
const baseURL = `${protocol}://${config.registry.host}:${config.registry.port}`;

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$|^sha512:[0-9a-f]{128}$/;
/** A Distribution tag: what a manifest reference is when it is not a digest. */
const TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/**
 * Validate a blob/manifest digest against the OCI distribution form
 * (`sha256:<64-hex>` or `sha512:<128-hex>`). Used to reject untrusted
 * inputs before issuing registry calls — a malformed digest could
 * otherwise be smuggled into the upstream URL path.
 */
function isValidDigest(digest: string): boolean {
  return DIGEST_PATTERN.test(digest);
}

/**
 * A repository name for a URL path, or a {@link ValidationError} (400 — the
 * name is the caller's input) when it is not one Distribution could store
 * ({@link isRepositoryName}). The grammar admits no `.` / `..` segment, empty
 * segment or leading/trailing `/`: the URL parser would resolve those AFTER
 * the caller's namespace was authorized (`./quarantine/x` → `/v2/quarantine/x`).
 * Each segment is encoded individually, preserving the slashes the registry
 * routes on.
 */
function encodeRepoName(name: string): string {
  if (!isRepositoryName(name)) throw new ValidationError(`Invalid repository name: ${name}`);
  return name.split('/').map(encodeURIComponent).join('/');
}

/** A manifest reference (tag or digest) for a URL path; anything else is a 400 (`..` would leave `/manifests/`). */
function encodeReference(reference: string): string {
  if (!isValidDigest(reference) && !TAG_PATTERN.test(reference)) {
    throw new ValidationError(`Invalid manifest reference: ${reference}`);
  }
  return encodeURIComponent(reference);
}

/** A blob or manifest DIGEST for a URL path; anything else is a 400. */
function encodeDigest(digest: string): string {
  if (!isValidDigest(digest)) throw new ValidationError(`Invalid digest format: ${digest}`);
  return encodeURIComponent(digest);
}

/**
 * The TLS agent every registry call shares. The registry answers 401 + Bearer
 * challenge (token-auth mode), so management calls follow the same flow
 * customers do: a `management` identity is constructed in-process and a token
 * minted via `token-service`, scoped to exactly the repository + actions the
 * call needs (see {@link authedClient}).
 */
const registryHttpsAgent = new Agent({ rejectUnauthorized: !config.registry.insecure });

/**
 * Stable cache key for a scope set. Sorting actions (and the scopes
 * themselves) makes `['pull','push']` and `['push','pull']` — and any scope
 * ordering — hit the same cache entry. The empty scope list keys the
 * catalog token.
 */
function scopeCacheKey(scopes: RegistryScope[]): string {
  if (scopes.length === 0) return 'registry:catalog:*';
  return scopes
    .map((s) => `${s.type}:${s.name}:${[...s.actions].sort().join(',')}`)
    .sort()
    .join('|');
}

/**
 * How long a minted token (and the axios instance carrying it) may be reused.
 * Refresh at 80% of the JWT lifetime, minus a 30s safety buffer so a long
 * request started near expiry can't race the cutover. Floored at 0 so an
 * absurdly-short configured TTL doesn't go negative; effective minimum sane
 * TTL is ~60s.
 */
function tokenReuseWindowMs(): number {
  return Math.max(0, config.tokenSigning.expiresInSeconds * 1000 * 0.8 - 30_000);
}

/**
 * Cache of authed axios instances keyed by scope set. Each entry bundles a
 * pre-authed axios instance (fixed `Authorization` header) with the token's
 * reuse deadline. Reusing the instance means we re-sign an RS256 JWT and
 * `axios.create(...)` at most once per scope per reuse window — so a storage
 * rollup that issues N `HEAD`s against the same repo signs once, not N times.
 *
 * The `Authorization` header is baked into the instance at mint time (never
 * mutated on the shared instance), so concurrent requests sharing an entry
 * are race-free.
 *
 * The registry validates JWT `access` claims against the actual HTTP
 * request — a token scoped to `registry:catalog:*` works for `/v2/_catalog`
 * but is rejected by `/v2/<repo>/tags/list`, which needs
 * `repository:<repo>:pull`. Keying by the exact scope set keeps each op's
 * token correctly scoped while still sharing across identical calls.
 */
const authedClientCache = new TtlCache<AxiosInstance>(500, 60_000);

/** Mint a management-identity bearer token scoped to `scopes` (catalog when empty). */
async function mintManagementToken(scopes: RegistryScope[]): Promise<string> {
  const effective: RegistryScope[] =
    scopes.length === 0 ? [{ type: 'registry', name: 'catalog', actions: ['*'] }] : scopes;
  const { token } = await authorizeAndIssue(
    { type: 'management' as const },
    effective,
    'pipeline-image-registry-management',
  );
  return token;
}

/**
 * A management bearer token for pull+push on ONE repository — handed to cosign
 * (as a Docker-config `registrytoken`) when this service signs a plugin image.
 * Never cached or reused beyond the one signing operation.
 */
export function mintRepositoryPushToken(repository: string): Promise<string> {
  encodeRepoName(repository); // same shape guard every registry call applies
  return mintManagementToken([{ type: 'repository', name: repository, actions: ['pull', 'push'] }]);
}

/**
 * A management bearer token for PULL only on ONE repository — handed to cosign
 * for read-only verification (`cosign verify` / `verify-attestation`). Never
 * cached or reused beyond the one operation.
 */
export function mintRepositoryPullToken(repository: string): Promise<string> {
  encodeRepoName(repository);
  return mintManagementToken([{ type: 'repository', name: repository, actions: ['pull'] }]);
}

/**
 * Return an axios instance pre-authed with a bearer token scoped to the given
 * repo + actions, reusing a cached instance (and its token) until the reuse
 * window elapses. See {@link authedClientCache}.
 */
async function authedClient(scopes: RegistryScope[] = []): Promise<AxiosInstance> {
  const key = scopeCacheKey(scopes);
  const cached = authedClientCache.get(key);
  if (cached) return cached;

  const token = await mintManagementToken(scopes);
  const instance = axios.create({
    baseURL,
    timeout: REGISTRY_HTTP_TIMEOUT_MS,
    httpsAgent: registryHttpsAgent,
    headers: { Authorization: `Bearer ${token}` },
  });
  authedClientCache.set(key, instance, tokenReuseWindowMs());
  return instance;
}

export interface CatalogResponse {
  repositories: string[];
  next?: string;
}

/** GET /v2/_catalog with optional pagination. */
export async function listRepositories(opts: { n?: number; last?: string } = {}): Promise<CatalogResponse> {
  const c = await authedClient();
  const { data, headers } = await c.get<{ repositories: string[] }>('/v2/_catalog', {
    params: { ...(opts.n && { n: opts.n }), ...(opts.last && { last: opts.last }) },
  });

  // The registry signals more pages via a Link header (RFC 5988) like
  // `Link: </v2/_catalog?n=10&last=foo>; rel="next"`
  // We extract the `last` parameter so callers can paginate naturally.
  const linkHeader = headers.link as string | undefined;
  const nextMatch = linkHeader?.match(/last=([^&>]+)/);
  return {
    repositories: data.repositories,
    ...(nextMatch && { next: decodeURIComponent(nextMatch[1]) }),
  };
}

/**
 * Walk the FULL paginated `/v2/_catalog` and return every repository whose name
 * starts with `prefix`. The single source of the catalog-pagination loop —
 * registry-gc, storage-usage, and the gc-scheduler sweep all build on it (the
 * scheduler then transforms the result into org namespaces).
 */
export async function listRepositoriesUnderPrefix(prefix: string): Promise<string[]> {
  const repos: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await listRepositories({ n: 100, last: cursor });
    for (const r of page.repositories) if (r.startsWith(prefix)) repos.push(r);
    cursor = page.next;
  } while (cursor);
  return repos;
}

/** GET /v2/<name>/tags/list */
export async function listTags(name: string): Promise<{ name: string; tags: string[] }> {
  const c = await authedClient([{ type: 'repository', name, actions: ['pull'] }]);
  const { data } = await c.get<{ name: string; tags: string[] | null }>( `/v2/${encodeRepoName(name)}/tags/list`,
  );
  return { name: data.name, tags: data.tags ?? [] };
}

/** Manifest media types we accept: Distribution v2 + OCI, single-arch and multi-arch. */
const MANIFEST_ACCEPT = [
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.oci.image.index.v1+json',
].join(', ');

/** A fetched manifest: the parsed body plus the exact bytes the registry served. */
export interface FetchedManifest {
  /** Parsed JSON — for inspection only (walking layers/children). */
  body: unknown;
  /**
   * The manifest bytes exactly as served. A manifest's digest is the sha256 of
   * these bytes, so anything that re-PUTs a manifest (tag-copy) must send `raw`,
   * never a re-serialization of `body` — `JSON.stringify` normalizes whitespace
   * and can reorder keys, which changes the digest (and a PUT by digest is
   * rejected outright with DIGEST_INVALID).
   */
  raw: Buffer;
  digest: string;
  mediaType: string;
}

/**
 * GET /v2/<name>/manifests/<reference>. Fetched as raw bytes (not axios-parsed
 * JSON) so {@link FetchedManifest.raw} is byte-identical to the stored manifest.
 */
export async function getManifest( name: string,
  reference: string,
): Promise<FetchedManifest> {
  const c = await authedClient([{ type: 'repository', name, actions: ['pull'] }]);
  const { data, headers } = await c.get<ArrayBuffer>( `/v2/${encodeRepoName(name)}/manifests/${encodeReference(reference)}`,
    { responseType: 'arraybuffer', headers: { Accept: MANIFEST_ACCEPT } },
  );

  const raw = Buffer.from(data);
  const digest = headers['docker-content-digest'] as string;
  const mediaType = headers['content-type'] as string;
  return { body: JSON.parse(raw.toString('utf-8')) as unknown, raw, digest, mediaType };
}

/** DELETE /v2/<name>/manifests/<digest>. Reference must be a digest, not a tag. */
export async function deleteManifest(name: string, digest: string): Promise<void> {
  const c = await authedClient([{ type: 'repository', name, actions: ['delete'] }]);
  await c.delete(`/v2/${encodeRepoName(name)}/manifests/${encodeDigest(digest)}`);
}

/**
 * Tag-copy: PUT a fetched manifest under a new reference. Distribution
 * accepts a manifest PUT for any reference; this is how `docker tag` +
 * `docker push <new-tag>` is implemented under the hood.
 *
 * `raw` must be the manifest's original bytes ({@link FetchedManifest.raw}) and
 * `mediaType` its original Content-Type — both go on the wire verbatim so the
 * target's digest equals the source's.
 */
export async function putManifest( name: string,
  reference: string,
  raw: Buffer,
  mediaType: string,
): Promise<{ digest: string }> {
  const c = await authedClient([{ type: 'repository', name, actions: ['push', 'pull'] }]);
  const { headers } = await c.put<unknown>( `/v2/${encodeRepoName(name)}/manifests/${encodeReference(reference)}`,
    raw,
    { headers: { 'Content-Type': mediaType } },
  );
  return { digest: headers['docker-content-digest'] as string };
}

/**
 * DELETE a TAG (`/v2/<name>/manifests/<tag>`), leaving the manifest it pointed
 * at — and every blob — in place. Distribution v3 (OCI distribution-spec 1.1)
 * supports deleting a tag reference; v2 answered 400/405 UNSUPPORTED. Used by
 * the public-namespace yank: pipelines pin plugin images BY DIGEST, so the
 * content must stay pullable after the version tag goes.
 */
export async function deleteTag(name: string, tag: string): Promise<void> {
  if (isValidDigest(tag)) throw new Error(`deleteTag takes a tag, not a digest: ${tag}`);
  const c = await authedClient([{ type: 'repository', name, actions: ['delete'] }]);
  await c.delete(`/v2/${encodeRepoName(name)}/manifests/${encodeReference(tag)}`);
}

/**
 * Upload a small blob (monolithic: POST to open an upload session, then one PUT
 * with the bytes + digest). Skipped when the blob is already in the repository.
 * For tiny metadata blobs only — layers go through the normal push path.
 */
export async function uploadSmallBlob(name: string, digest: string, bytes: Buffer): Promise<void> {
  const c = await authedClient([{ type: 'repository', name, actions: ['push', 'pull'] }]);
  try {
    await c.head<unknown>(`/v2/${encodeRepoName(name)}/blobs/${encodeDigest(digest)}`);
    return; // already present
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  const started = await c.post<unknown>(`/v2/${encodeRepoName(name)}/blobs/uploads/`, null, {
    validateStatus: (s) => s === 202,
  });
  const location = started.headers.location as string | undefined;
  if (!location) throw new Error(`Registry opened no upload session for ${name}`);
  // Location is absolute or registry-relative; either way resolve it against the
  // registry base (never follow a location to another host).
  const url = new URL(location, baseURL);
  if (url.origin !== new URL(baseURL).origin) throw new Error(`Upload location ${url.origin} is not the registry`);
  url.searchParams.set('digest', digest);
  await c.put<unknown>(`${url.pathname}${url.search}`, bytes, {
    headers: { 'Content-Type': 'application/octet-stream' },
    validateStatus: (s) => s === 201,
  });
}

/**
 * HEAD a manifest to learn its digest without downloading the body.
 * Used by the overwrite-guard on cross-repo copy. Returns null on 404.
 * Falls back to GET if the registry omits `Docker-Content-Digest` on HEAD
 * (older registries did this; modern distribution always sets it).
 */
export async function headManifest( name: string,
  reference: string,
): Promise<{ digest: string } | null> {
  const c = await authedClient([{ type: 'repository', name, actions: ['pull'] }]);
  try {
    const { headers } = await c.head<unknown>( `/v2/${encodeRepoName(name)}/manifests/${encodeReference(reference)}`,
      { headers: { Accept: MANIFEST_ACCEPT } },
    );
    const digest = headers['docker-content-digest'] as string | undefined;
    if (digest) return { digest };
    // Fall back to GET — the body is small (a manifest, not a layer).
    const m = await getManifest(name, reference);
    return { digest: m.digest };
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/**
 * HEAD a blob to read Content-Length without downloading the body.
 * Used by the blob-proxy to reject oversize blobs before opening the stream.
 */
export async function headBlob( name: string,
  digest: string,
): Promise<{ contentLength?: number }> {
  const c = await authedClient([{ type: 'repository', name, actions: ['pull'] }]);
  const { headers } = await c.head<unknown>( `/v2/${encodeRepoName(name)}/blobs/${encodeDigest(digest)}`,
  );
  const raw = headers['content-length'];
  const contentLength = typeof raw === 'string' ? parseInt(raw, 10): undefined;
  return { contentLength: Number.isFinite(contentLength) ? contentLength: undefined };
}

/**
 * GET a blob as a Readable stream. Caller is responsible for piping to the
 * response AND enforcing any byte-cap. Stream timeout is short
 * ({@link BLOB_STREAM_TIMEOUT_MS}) so stuck upstream connections fail fast.
 */
export async function getBlobStream( name: string,
  digest: string,
): Promise<{ stream: Readable; contentType: string; contentLength?: number }> {
  const c = await authedClient([{ type: 'repository', name, actions: ['pull'] }]);
  const response: AxiosResponse<Readable> = await c.get<Readable>( `/v2/${encodeRepoName(name)}/blobs/${encodeDigest(digest)}`,
    {
      responseType: 'stream',
      timeout: BLOB_STREAM_TIMEOUT_MS,
    },
  );
  const contentType = (response.headers['content-type'] as string) || 'application/octet-stream';
  const raw = response.headers['content-length'];
  const cl = typeof raw === 'string' ? parseInt(raw, 10): undefined;
  return {
    stream: response.data,
    contentType,
    contentLength: Number.isFinite(cl) ? cl: undefined,
  };
}

/**
 * GET a small blob (e.g. a config blob) as a parsed JSON object. Capped
 * at 1 MB to keep this path inappropriate for layer blobs. Callers should
 * use `getBlobStream` for anything larger.
 */
export async function getBlobJson<T = unknown>( name: string,
  digest: string,
): Promise<T> {
  const c = await authedClient([{ type: 'repository', name, actions: ['pull'] }]);
  const { data } = await c.get<T>( `/v2/${encodeRepoName(name)}/blobs/${encodeDigest(digest)}`,
    { maxContentLength: 1024 * 1024, responseType: 'json' },
  );
  return data;
}

/**
 * Cross-mount a blob from `fromRepo` into `toRepo`. The blob bytes are
 * never transferred — the registry just makes the digest reachable from
 * the target repo's view. Used by cross-repo tag-copy to avoid re-uploading
 * layers that already live on the same registry.
 *
 * 201 → mounted (or already present, which is a no-op).
 * 202 → registry fell back to a regular upload session. For our case
 * (same registry, blob known to exist in source) this is unexpected
 * and is treated as an error.
 */
export async function mountBlob( fromRepo: string,
  toRepo: string,
  digest: string,
): Promise<{ mounted: true }> {
  encodeDigest(digest);
  encodeRepoName(fromRepo); // rides the query string, but names a repository all the same
  const c = await authedClient([
    { type: 'repository', name: fromRepo, actions: ['pull'] },
    { type: 'repository', name: toRepo, actions: ['push', 'pull'] },
  ]);
  const response = await c.post<unknown>( `/v2/${encodeRepoName(toRepo)}/blobs/uploads/`,
    null,
    {
      params: { mount: digest, from: fromRepo },
      // Distribution returns 201/202; both are non-error in axios's eyes
      // when we widen the validator.
      validateStatus: (s) => s === 201 || s === 202,
    },
  );
  if (response.status !== 201) {
    throw new Error( `Cross-mount fell back to upload (status ${response.status}); blob ${digest} from ${fromRepo} did not mount into ${toRepo}.`,
    );
  }
  return { mounted: true };
}

/** Best-effort 404 detection for axios errors. */
export function isNotFound(err: unknown): boolean {
  return ( typeof err === 'object' &&
    err !== null &&
    'response' in err &&
    typeof (err as { response?: { status?: number } }).response?.status === 'number' &&
    (err as { response: { status: number } }).response.status === 404
  );
}

logger.info('Registry client initialized', {
  baseURL,
  insecure: config.registry.insecure,
});
