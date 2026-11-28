// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A plugin version's lifecycle state and the actions it offers — the rules the
 * plugin list's columns and the lifecycle dialog (`PluginLifecycleModal`, loaded
 * on demand) share.
 */
import { isManagedToolchainPlugin } from '@pipeline-builder/api-core/plugin-catalog';
import type { PluginSummary } from '@/lib/api/domains/plugins';

/** Which version-lifecycle action the dialog confirms. */
export type PluginLifecycleAction = 'deprecate' | 'undeprecate' | 'yank' | 'unyank';

/** Whether a version is yanked (the timestamp is authoritative). */
export function isYanked(p: Pick<PluginSummary, 'yankedAt'>): boolean {
  return Boolean(p.yankedAt);
}

/** Whether a version is deprecated (the timestamp is authoritative). */
export function isDeprecated(p: Pick<PluginSummary, 'deprecatedAt'>): boolean {
  return Boolean(p.deprecatedAt);
}

/** Whether a version belongs to the managed toolchain (no generic lifecycle controls). */
export function isManagedToolchainVersion(p: { name?: string | null }): boolean {
  return isManagedToolchainPlugin(p.name);
}

/**
 * The actions a writer may take on a version's lifecycle: a managed toolchain
 * version is the Toolchain console's, so it offers none; a yanked version
 * offers only unyank (its deprecation is kept through the yank and comes back
 * with it); otherwise deprecate or clear it, and yank.
 */
export function lifecycleActionsFor(p: Pick<PluginSummary, 'yankedAt' | 'deprecatedAt'> & { name?: string | null }): PluginLifecycleAction[] {
  if (isManagedToolchainVersion(p)) return [];
  if (isYanked(p)) return ['unyank'];
  return [isDeprecated(p) ? 'undeprecate' : 'deprecate', 'yank'];
}
