// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The registry's repository namespaces, as one set of typed predicates. Who may
 * read or write each one is decided elsewhere (repo-access.ts for the images
 * API, token-service.ts for registry tokens); this module only says which
 * namespace a repository is in and whether its name is well-formed.
 *
 * - `org-<orgId>/…` — an org's own images (plugin builds included);
 * - `system/…` — the system org's images (base images, Official plugin builds);
 * - `library/…` — shared base images;
 * - `public/<publisherHandle>/<name>` — listed plugin versions (append-only);
 * - `quarantine/<submissionId>` — an anonymous submission's build;
 * - `registry-meta/…` — this service's own bookkeeping.
 */

import { REGISTRY_ORG_ID_RE, REGISTRY_ORG_ID_SOURCE, REGISTRY_TAG_RE, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';

/** Every org namespace starts with this (`org-<orgId>/…`); see {@link orgNamespace}. */
export const ORG_PREFIX = 'org-';
export const PUBLIC_PREFIX = 'public/';
export const QUARANTINE_PREFIX = 'quarantine/';
export const REGISTRY_META_PREFIX = 'registry-meta/';
export const SYSTEM_PREFIX = 'system/';
export const LIBRARY_PREFIX = 'library/';

/** In the `public/*` namespace (by prefix; see {@link isPublicRepository} for the full shape). */
export const inPublicNamespace = (repo: string): boolean => repo.startsWith(PUBLIC_PREFIX);
/** In the `quarantine/*` namespace (by prefix; see {@link isQuarantineRepository} for the full shape). */
export const inQuarantineNamespace = (repo: string): boolean => repo.startsWith(QUARANTINE_PREFIX);
export const inRegistryMetaNamespace = (repo: string): boolean => repo.startsWith(REGISTRY_META_PREFIX);
export const inSystemNamespace = (repo: string): boolean => repo.startsWith(SYSTEM_PREFIX);
export const inLibraryNamespace = (repo: string): boolean => repo.startsWith(LIBRARY_PREFIX);

/** `org-<orgId>/` at the start of a repository; the org id grammar is api-core's. */
const ORG_REPO_PREFIX = new RegExp(`^${ORG_PREFIX}(${REGISTRY_ORG_ID_SOURCE})/`);

/** The namespace prefix of `orgId`'s own repositories: `org-<orgId>/`. */
export function orgNamespace(orgId: string): string {
  return `${ORG_PREFIX}${orgId}/`;
}

/** Whether `id` can name an org namespace (`org-<id>/…`). */
export function isOrgId(id: string): boolean {
  return REGISTRY_ORG_ID_RE.test(id);
}

/** Whether `tag` is a tag Distribution could store. */
export function isTagName(tag: string): boolean {
  return REGISTRY_TAG_RE.test(tag);
}

/** The owning org id of an `org-<id>/...` repo, or null for shared namespaces. */
export function repoTenant(repo: string): string | null {
  const m = repo.match(ORG_REPO_PREFIX);
  return m ? m[1] : null;
}

/**
 * The org that OWNS `repo` — the org id of an `org-<id>/...` repo, the system org
 * for `system/...` and for `quarantine/...` (moderation is the system org's
 * decision, so only a system-org service token may sign or publish from it) —
 * or undefined for org-less shared namespaces (`library/...`, anything
 * unrecognized). Used as the audit `affectedOrgId`.
 */
export function repoOwnerOrgId(repo: string): string | undefined {
  const tenant = repoTenant(repo);
  if (tenant !== null) return tenant;
  return inSystemNamespace(repo) || inQuarantineNamespace(repo) ? SYSTEM_ORG_ID : undefined;
}

/**
 * Distribution's repository-name grammar: lowercase alphanumeric path
 * components (separated inside by `.`, `_`, `__` or a run of `-`) joined by
 * single `/`, at most 255 characters. Nothing outside it can name a stored
 * repository, so a name that fails it is refused before it reaches an
 * authorization decision or a registry URL — in particular a `.` / `..`
 * segment, which a URL parser normalizes away AFTER the namespace was judged.
 */
const REPOSITORY_NAME_RE = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;

export function isRepositoryName(name: string): boolean {
  return name.length <= 255 && REPOSITORY_NAME_RE.test(name);
}
