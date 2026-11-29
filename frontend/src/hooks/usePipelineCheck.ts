// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef } from 'react';
import { useDebounce } from '@/hooks/useDebounce';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import type { BuilderProps } from '@/types';
import type { PipelineCheckBody, PipelineValidationReport } from '@/types/pipeline-validation';

/** A tab's current draft, as the modal's Check reads it. */
export interface CheckDraft {
  props: BuilderProps;
  description?: string;
  keywords?: string[];
  /** The generator's own warnings, shown with the Check's. */
  generatorWarnings?: string[];
  /** Problems only the tab knows of; they block Create like a refused check. */
  tabProblems?: string[];
}

/** Report `draft` to `onChange` whenever its content changes (null: no draft). */
export function useReportCheckDraft(onChange: ((d: CheckDraft | null) => void) | undefined, draft: CheckDraft | null): void {
  const key = draft ? JSON.stringify(draft) : '';
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; });
  useEffect(() => {
    onChangeRef.current?.(key ? JSON.parse(key) as CheckDraft : null);
  }, [key]);
}

/** How long a draft must stay unchanged before it is checked (edits are debounced). */
const PIPELINE_CHECK_SETTLE_MS = 600;

/** The state of the create modal's automatic Check. */
export interface PipelineCheckState {
  /** The server's report for the CURRENT draft; null while checking, without a draft, or when the check could not run. */
  report: PipelineValidationReport | null;
  /** A draft is waiting for (or in) its check. */
  checking: boolean;
  /** Why the check could not run (the create still checks everything), else null. */
  unavailable: string | null;
  /** Check the current draft again (e.g. after a refused create). */
  recheck: () => void;
}

/** No draft to check (a tab rendered outside the create modal). */
export const IDLE_PIPELINE_CHECK: PipelineCheckState = { report: null, checking: false, unavailable: null, recheck: () => undefined };

/**
 * Run `POST /pipelines/validate` on `body` once it has stayed the same for
 * {@link PIPELINE_CHECK_SETTLE_MS} — when a generation settles and after each
 * edit. A report belongs to the draft it was read for: an edit hides it until
 * the new draft's check answers.
 *
 * A check that cannot run (network, 5xx, an answer without a report) is
 * `unavailable` — never a pass and never a refusal: the create re-runs every
 * check and is authoritative.
 */
export function usePipelineCheck(body: PipelineCheckBody | null): PipelineCheckState {
  const key = body ? JSON.stringify(body) : '';
  const settled = useDebounce(key, PIPELINE_CHECK_SETTLE_MS);
  const q = useFetch<PipelineValidationReport | null>(async (signal) => {
    const res = await api.validatePipeline(JSON.parse(settled) as PipelineCheckBody, { signal });
    if (!res?.data || typeof res.data.valid !== 'boolean') throw new Error('The check returned no report');
    return res.data;
  }, [settled], { enabled: settled !== '' });

  const current = key !== '' && settled === key;
  return {
    report: current ? q.data : null,
    checking: key !== '' && (!current || q.loading),
    unavailable: current && q.error ? formatError(q.error, 'The check could not run') : null,
    recheck: () => { void q.refetch(); },
  };
}
