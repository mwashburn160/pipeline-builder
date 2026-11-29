// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Org → team hierarchy lookups over HTTP against the platform service.
 *
 * The Mongoose-based traversal in {@link ./org-hierarchy} is for services that
 * own the org table (platform, quota). Everyone else reads the hierarchy over
 * the wire from platform's authoritative `/organization/:id/*` endpoints. This
 * module centralizes the transport for those reads — URL construction, the
 * signed service-token auth header, and timeout+retry via the shared
 * {@link InternalHttpClient} — so compliance, reporting, and any future caller
 * share ONE mechanism instead of each hand-rolling a `fetch`/client with its
 * own auth and failure semantics.
 *
 * These functions deliberately do NOT swallow transport errors: a connection
 * failure/timeout propagates so each caller keeps its own fallback policy (log
 * level, degrade-to-self vs. return-undefined). A non-2xx response is treated
 * as "no data" (returns undefined), unless a parent/descendants caller sets
 * `throwOnHttpError`.
 */

import { getServiceAuthHeader } from '../middleware/service-tokens.js';
import { SYSTEM_ORG_ID } from '../middleware/system-org.js';
import { InternalHttpClient } from '../services/http-client.js';
import { serviceIdentity } from '../services/service-keys.js';
import type { ServiceConfig } from '../types/common.js';
import { serviceEndpoint } from '../utils/service-registry.js';

/** Options shared by the platform org-hierarchy HTTP lookups. */
export interface OrgHierarchyHttpOptions {
  /** Platform service host/port (+ optional default timeout). Defaults to the
   *  registry's platform endpoint. */
  service?: ServiceConfig;
  /** Service name minted into the service-auth JWT `sub`. Defaults to this
   *  process's own identity (`SERVICE_NAME`). */
  serviceName?: string;
  /**
   * Org id embedded in the signed service token's org context. Defaults to the
   * queried `orgId`; pass a system org id for a system-scoped lookup.
   */
  authOrgId?: string;
  /** Role carried by the service token (default 'member' — least privilege). */
  role?: 'owner' | 'admin' | 'member';
  /** Extra request headers merged after `Authorization` (e.g. `x-org-id`). */
  headers?: Record<string, string>;
  /** Per-request timeout override in ms (falls back to the client default). */
  timeout?: number;
  /**
   * When true, a non-2xx response (and, for descendants, a 200 without an
   * `orgIds` array) THROWS instead of resolving to `undefined`.
   * Default false (a 4xx/5xx maps to `undefined`, the fail-soft policy the
   * message/reporting root-resolution callers rely on). A caller for whom a
   * failed lookup must fail-CLOSED — e.g. a compliance scan, where treating a
   * team org as parent-less would silently skip inherited blocking rules — sets
   * this so it can distinguish "root org" (`undefined`) from "lookup failed".
   */
  throwOnHttpError?: boolean;
}

/** The platform client + signed service-auth headers for one lookup. */
function platformRequest(
  opts: OrgHierarchyHttpOptions,
  authOrgId: string,
): { client: InternalHttpClient; headers: Record<string, string> } {
  const client = new InternalHttpClient(opts.service ?? serviceEndpoint('platform'));
  const headers: Record<string, string> = {
    Authorization: getServiceAuthHeader({
      serviceName: opts.serviceName ?? serviceIdentity(),
      orgId: opts.authOrgId ?? authOrgId,
      role: opts.role ?? 'member',
    }),
    ...opts.headers,
  };
  return { client, headers };
}

function buildRequest(
  orgId: string,
  suffix: 'parent' | 'descendants',
  opts: OrgHierarchyHttpOptions,
): { client: InternalHttpClient; path: string; headers: Record<string, string> } {
  return { ...platformRequest(opts, orgId), path: `/organization/${encodeURIComponent(orgId)}/${suffix}` };
}

/**
 * Resolve an org's direct parent id via platform's
 * `GET /organization/:id/parent`. Returns `undefined` for a root org. A non-2xx
 * response resolves to `undefined` by default, or THROWS when
 * `throwOnHttpError` is set. Always throws on a transport failure
 * (connection/timeout) so the caller can apply its own fallback.
 */
export async function fetchParentOrgId(orgId: string, opts: OrgHierarchyHttpOptions = {}): Promise<string | undefined> {
  const { client, path, headers } = buildRequest(orgId, 'parent', opts);
  const res = await client.get<{ data?: { parentOrgId?: string | null } }>(path, { headers, timeout: opts.timeout });
  if (res.statusCode >= 400) {
    if (opts.throwOnHttpError) {
      throw new Error(`parent-org lookup failed for ${orgId}: HTTP ${res.statusCode}`);
    }
    return undefined;
  }
  return res.body?.data?.parentOrgId ?? undefined;
}

/**
 * Resolve `[self, ...descendantOrgIds]` for an org via platform's
 * `GET /organization/:id/descendants`. Returns the id list only when it is
 * larger than the org itself (a real subtree), else `undefined`. A non-2xx
 * response resolves to `undefined` by default, or THROWS when
 * `throwOnHttpError` is set. Always throws on a transport failure so the
 * caller can apply its own fallback.
 *
 * This is a trust boundary: the response is validated element-by-element rather
 * than cast — every entry must be a string, and any non-string is dropped — so
 * a malformed payload can never smuggle a non-string into the returned
 * `string[]`.
 */
export async function fetchOrgDescendants(orgId: string, opts: OrgHierarchyHttpOptions = {}): Promise<string[] | undefined> {
  const { client, path, headers } = buildRequest(orgId, 'descendants', opts);
  const res = await client.get<{ data?: { orgIds?: unknown } }>(path, { headers, timeout: opts.timeout });
  if (res.statusCode >= 400) {
    if (opts.throwOnHttpError) {
      throw new Error(`descendant-org lookup failed for ${orgId}: HTTP ${res.statusCode}`);
    }
    return undefined;
  }
  const ids = res.body?.data?.orgIds;
  if (!Array.isArray(ids)) {
    // A strict caller must not read a malformed answer as "no descendants".
    if (opts.throwOnHttpError) throw new Error(`descendant-org lookup failed for ${orgId}: malformed body`);
    return undefined;
  }
  const orgIds = ids.filter((id): id is string => typeof id === 'string');
  // Only meaningful when the (validated) subtree is larger than the org itself.
  return orgIds.length > 1 ? orgIds : undefined;
}

/**
 * Batch-resolve org id → display NAME via platform's `POST /organization/names`.
 * Returns a lowercased `{ [orgId]: name }` map — ids the platform doesn't know
 * are simply absent (caller falls back to the raw id).
 *
 * Best-effort by design: a non-2xx response (e.g. the caller isn't a service
 * principal) or a malformed body yields `{}`, and it throws ONLY on a transport
 * failure (connection/timeout) — matching the fail-soft policy of the other
 * lookups here so a name-enrichment read never fails the caller's request. The
 * response is validated entry-by-entry (only string→string pairs survive), so a
 * malformed payload can't smuggle a non-string into the returned map.
 */
export async function fetchOrgNames(
  orgIds: string[],
  opts: OrgHierarchyHttpOptions = {},
): Promise<Record<string, string>> {
  if (orgIds.length === 0) return {};
  // A cross-org registry read, not a tenant-scoped op — default to the system
  // org context when the caller doesn't pin one.
  const { client, headers } = platformRequest(opts, SYSTEM_ORG_ID);
  const res = await client.post<{ data?: { names?: unknown } }>(
    '/organization/names',
    { orgIds },
    { headers, timeout: opts.timeout },
  );
  if (res.statusCode >= 400) return {};
  const names = res.body?.data?.names;
  if (!names || typeof names !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [id, name] of Object.entries(names as Record<string, unknown>)) {
    if (typeof name === 'string') out[id.toLowerCase()] = name;
  }
  return out;
}

/**
 * Check whether `userId` is an ACTIVE member of `orgId` via platform's
 * `GET /organization/:id/members/:userId/exists`. Returns the boolean the
 * platform reports.
 *
 * Returns `undefined` (— "couldn't determine") on a non-2xx response, and
 * throws only on a transport failure (connection/timeout) — so the caller
 * distinguishes a definitive not-a-member (`false`) from an indeterminate
 * lookup (`undefined`) and applies its own fail-open/closed policy.
 */
export async function fetchOrgMembership(
  orgId: string,
  userId: string,
  opts: OrgHierarchyHttpOptions = {},
): Promise<boolean | undefined> {
  const { client, headers } = platformRequest(opts, orgId);
  const path = `/organization/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}/exists`;
  const res = await client.get<{ data?: { isMember?: unknown } }>(path, { headers, timeout: opts.timeout });
  if (res.statusCode >= 400) return undefined;
  const isMember = res.body?.data?.isMember;
  return typeof isMember === 'boolean' ? isMember : undefined;
}

/** An org's pipeline organization identity, as platform reports it. */
export interface PipelineOrganization {
  /** The org's own (immutable) slug. */
  slug: string;
  /** The root ancestor's slug for a team; null for a top-level org. */
  rootSlug: string | null;
  /** `pipelineOrganizationIdentity(slug, rootSlug)` — what its pipelines are named after. */
  organization: string;
}

/**
 * Resolve the organization IDENTITY an org's pipelines carry via platform's
 * `GET /organization/:id/pipeline-organization` (service principal only): a
 * top-level org's slug, a team's `<root-slug>-<team-slug>`. FAIL-CLOSED: a
 * non-2xx answer, a malformed body or a transport failure THROWS — a pipeline
 * must never be named after a guess.
 */
export async function fetchPipelineOrganization(orgId: string, opts: OrgHierarchyHttpOptions = {}): Promise<PipelineOrganization> {
  const { client, headers } = platformRequest(opts, orgId);
  const path = `/organization/${encodeURIComponent(orgId)}/pipeline-organization`;
  const res = await client.get<{ data?: { slug?: unknown; rootSlug?: unknown; organization?: unknown } }>(path, { headers, timeout: opts.timeout });
  if (res.statusCode >= 400) throw new Error(`pipeline-organization lookup failed for ${orgId}: HTTP ${res.statusCode}`);
  const data = res.body?.data;
  if (!data || typeof data.slug !== 'string' || !data.slug || typeof data.organization !== 'string' || !data.organization
    || (data.rootSlug !== null && typeof data.rootSlug !== 'string')) {
    throw new Error(`pipeline-organization lookup failed for ${orgId}: malformed body`);
  }
  return { slug: data.slug, rootSlug: (data.rootSlug as string | null) ?? null, organization: data.organization };
}
