// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which of an org's plugins are `public` — the only parent repositories a TEAM
 * may pull. A team resolves its parent's public plugins at lookup
 * (api/plugin read-plugins.ts), so its pipelines need those images; nothing else
 * in the parent's `org-<id>/*` namespace is theirs to pull.
 *
 * The plugin service owns plugin visibility, so the set comes from its internal
 * route `GET /internal/plugins/public-names?orgId=`. Cached per org for a
 * minute (bounded; `REGISTRY_PARENT_PUBLIC_CACHE_*`); a failed read yields an EMPTY set (fail closed: the pull
 * is refused, and a retry after the short failure TTL tries again).
 */

import { callInternal, createLogger, errorMessage, getServiceAuthHeader, InternalHttpClient, PLUGIN_INTERNAL, serviceEndpoint, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import { TtlCache } from './ttl-cache.js';
import { tunables } from '../config/tunables.js';

const logger = createLogger('parent-public-plugins');

const TTL_MS = tunables.parentPublicPlugins.cacheTtlMs;
const FAILURE_TTL_MS = tunables.parentPublicPlugins.failureTtlMs;
const MAX_ENTRIES = tunables.parentPublicPlugins.maxEntries;

type Fetcher = (orgId: string) => Promise<string[]>;

const cache = new TtlCache<ReadonlySet<string>>(MAX_ENTRIES, TTL_MS);

const liveFetcher: Fetcher = async (orgId) => {
  const client = new InternalHttpClient(serviceEndpoint('plugin'));
  const res = await callInternal(client, PLUGIN_INTERNAL.publicPluginNames, {
    query: { orgId },
    options: { headers: { Authorization: getServiceAuthHeader({ serviceName: 'image-registry', orgId: SYSTEM_ORG_ID, role: 'member' }) } },
  });
  if (res.ok) return res.data.names;
  if (res.reason === 'invalid-response') throw new Error('plugin service answered without a names list');
  throw new Error(`plugin service answered HTTP ${res.reason === 'status' ? res.status : 'unreachable'}`);
};

let fetcher: Fetcher = liveFetcher;

/** Test hook: replace the plugin-service read (pass nothing to restore it) and clear the cache. */
export function setParentPublicPluginsFetcherForTests(f?: Fetcher): void {
  fetcher = f ?? liveFetcher;
  cache.clear();
}

/** The names of `orgId`'s live `public` plugins (empty when they can't be read). */
export async function parentPublicPlugins(orgId: string): Promise<ReadonlySet<string>> {
  const hit = cache.get(orgId);
  if (hit) return hit;
  let names: ReadonlySet<string>;
  let ttl = TTL_MS;
  try {
    names = new Set(await fetcher(orgId));
  } catch (err) {
    logger.warn('Parent public-plugin set unavailable; refusing parent pulls', { orgId, error: errorMessage(err) });
    names = new Set();
    ttl = FAILURE_TTL_MS;
  }
  cache.set(orgId, names, ttl);
  return names;
}
