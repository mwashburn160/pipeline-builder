// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AiDraftOutcome } from '@pipeline-builder/api-core';

/**
 * The quota service's own half of the AI usage report's catalogs. The draft,
 * feature, caller-type and interval catalogs are api-core's
 * (`types/ai-catalog.ts`, browser-safe), shared with ask-agent and the frontend.
 */

/**
 * The report field each stored outcome is tallied into (wire names are
 * camelCase, stored outcomes snake_case). Keyed by every outcome, so a new one
 * cannot ship without a place in the report.
 */
export const AI_DRAFT_OUTCOME_TALLY_FIELDS = {
  accepted: 'accepted',
  edited_accepted: 'editedAccepted',
  discarded: 'discarded',
} as const satisfies Record<AiDraftOutcome, string>;
export type AiDraftTallyField = (typeof AI_DRAFT_OUTCOME_TALLY_FIELDS)[AiDraftOutcome];
