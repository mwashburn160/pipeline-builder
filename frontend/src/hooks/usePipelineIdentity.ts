// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useQuery } from '@/hooks/useQuery';
import { queries } from '@/lib/api-cache';

/**
 * The `organization` the caller's pipelines are created with — the org's
 * immutable slug, or `<root-slug>-<team-slug>` for a team — read from the
 * pipeline service (`GET /pipelines/identity`). The create forms show it
 * read-only and validate the project against it (the derived pipeline name
 * `<organization>-<project>-pipeline` must fit CodePipeline's limit).
 * `organization` is null until it has loaded (or when it could not be read).
 */
export function usePipelineIdentity(): { organization: string | null; loading: boolean; error: Error | null } {
  const { data, loading, error } = useQuery(queries.pipelineIdentity());
  return { organization: data ?? null, loading, error };
}
