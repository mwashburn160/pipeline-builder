// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The organization IDENTITY a pipeline of an org carries: a top-level org's
 * slug, a team's `<root-slug>-<team-slug>` (api-core
 * `pipelineOrganizationIdentity`). It names the pipeline's CodePipeline and
 * stack, so it is never chosen by a caller: every create path sets it from the
 * caller's org, read from platform (`fetchPipelineOrganization`).
 *
 * Slugs are immutable and an org's parent does not change, so an answer is
 * reused for {@link IDENTITY_CACHE_MS}. A failed lookup is not cached and
 * answers 503: a pipeline is never named after a guess.
 */

import { AppError, ErrorCode, errorMessage, fetchPipelineOrganization } from '@pipeline-builder/api-core';

/** How long one org's identity is reused (10 min). */
export const IDENTITY_CACHE_MS = 10 * 60_000;

type Fetch = (orgId: string) => Promise<{ organization: string }>;

let fetcher: Fetch = (orgId) => fetchPipelineOrganization(orgId);
const cache = new Map<string, { organization: string; at: number }>();

/** Test seam: replace the platform lookup and clear the cache. */
export function setPipelineOrganizationFetch(fetch: Fetch | null): void {
  fetcher = fetch ?? ((orgId) => fetchPipelineOrganization(orgId));
  cache.clear();
}

/** The organization identity `orgId`'s pipelines carry. Throws a 503 AppError when platform cannot answer. */
export async function pipelineOrganizationOf(orgId: string): Promise<string> {
  const key = orgId.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < IDENTITY_CACHE_MS) return hit.organization;
  let organization: string;
  try {
    ({ organization } = await fetcher(key));
  } catch (err) {
    throw new AppError(503, ErrorCode.SERVICE_UNAVAILABLE,
      `Could not read your organization's pipeline identity from the platform (${errorMessage(err).slice(0, 120)}). Retry shortly.`);
  }
  cache.set(key, { organization, at: Date.now() });
  return organization;
}

/**
 * The 400 for a submitted organization that is not the pipeline's identity,
 * or null when it matches (or none was submitted). Compared case-insensitively:
 * every derived name is lowercase.
 */
export function organizationMismatch(
  submitted: ReadonlyArray<string | undefined>,
  expected: string,
  context: 'create' | 'update',
): { status: number; code: string; message: string; details: Record<string, unknown> } | null {
  const wrong = submitted.find((s) => s !== undefined && s.trim().toLowerCase() !== expected.toLowerCase());
  if (wrong === undefined) return null;
  const why = context === 'create'
    ? `A pipeline belongs to your organization, whose pipeline identity is "${expected}" (its slug; a team's is <root-slug>-<team-slug>).`
    : `A pipeline's organization is fixed: this pipeline's is "${expected}".`;
  return {
    status: 400,
    code: ErrorCode.PIPELINE_ORGANIZATION_MISMATCH,
    message: `Organization "${wrong}" is not allowed. ${why} Omit organization, or send "${expected}".`,
    details: { expected, submitted: wrong },
  };
}
