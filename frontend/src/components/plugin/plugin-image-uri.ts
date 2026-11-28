// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Parse a Plugin URI of shape `<repo-path>:<tag>` (optionally prefixed with
 * a registry host like `registry.example.com/...`) into the repo path and
 * tag the registry browser uses. Strips a leading host segment if present.
 */
function parsePluginUri(uri: string | undefined): { repo: string; tag: string } | null {
  if (!uri) return null;
  const lastColon = uri.lastIndexOf(':');
  if (lastColon < 1) return null;
  let repo = uri.slice(0, lastColon);
  const tag = uri.slice(lastColon + 1);
  // Strip leading host (anything before the first `/` that contains a `.` or `:`).
  const firstSlash = repo.indexOf('/');
  if (firstSlash > 0) {
    const head = repo.slice(0, firstSlash);
    if (head.includes('.') || head.includes(':')) repo = repo.slice(firstSlash + 1);
  }
  if (!repo || !tag) return null;
  return { repo, tag };
}

/** Registry-browser deep link for a plugin image, or null when the URI doesn't parse. */
export function registryHrefFor(uri: string | undefined): string | null {
  const parsed = parsePluginUri(uri);
  return parsed
    ? `/dashboard/registry?repo=${encodeURIComponent(parsed.repo)}&tag=${encodeURIComponent(parsed.tag)}`
    : null;
}
