// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { PipelineBuildImage } from './api/pipeline-security-types';

/**
 * The run that carries the "toolchain X → Y" marker: the FIRST execution that
 * started at or after the deploy that changed the release. Null when nothing
 * changed, or no run has started since. Order-independent.
 */
export function toolchainChangeRunId(
  executions: ReadonlyArray<{ execution_id: string; started_at: string | null }> | null | undefined,
  change: PipelineBuildImage['change'] | null | undefined,
): string | null {
  if (!change || !executions) return null;
  const at = Date.parse(change.changedAt);
  if (Number.isNaN(at)) return null;
  let first: { id: string; t: number } | null = null;
  for (const ex of executions) {
    const t = ex.started_at ? Date.parse(ex.started_at) : Number.NaN;
    if (Number.isNaN(t) || t < at) continue;
    if (!first || t < first.t) first = { id: ex.execution_id, t };
  }
  return first?.id ?? null;
}
