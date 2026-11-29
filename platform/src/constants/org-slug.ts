// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one org slug rule, shared by the Organization model's auto-generator
 * (helpers/org-slug.ts), the slug edit schema (`utils/validation.ts`) and the
 * per-org k8s namespace render (`controllers/org-namespace.ts`), so a
 * generated slug always saves back unchanged and always yields a valid
 * namespace name.
 *
 * The length and shape are api-core's pipeline-naming rule: a slug names the
 * org's pipelines (a top-level org's identity is its slug, a team's
 * `<root-slug>-<team-slug>`), so it is capped where that identity still leaves
 * a project room in a 100-character CodePipeline name. A slug is set once,
 * when the org is created, and never changes.
 */

import {
  ORG_SLUG_MAX_LENGTH,
  ORG_SLUG_MIN_LENGTH,
  ORG_SLUG_PATTERN as PIPELINE_ORG_SLUG_PATTERN,
  ORG_SLUG_PATTERN_MESSAGE as PIPELINE_ORG_SLUG_PATTERN_MESSAGE,
} from '@pipeline-builder/api-core';

/** Prefix of the per-org k8s namespace: `pb-org-<slug>`. */
export const ORG_NAMESPACE_PREFIX = 'pb-org-';

/** DNS-1123 label ceiling for a k8s namespace name. */
export const K8S_NAMESPACE_MAX = 63;

export const ORG_SLUG_MIN = ORG_SLUG_MIN_LENGTH;

/** The longest slug (20): well inside 63 − `pb-org-`.length, so its
 *  namespace is always a valid DNS-1123 label too. */
export const ORG_SLUG_MAX = ORG_SLUG_MAX_LENGTH;

/**
 * Lowercase letters and digits only, starting with a letter — NO hyphen or
 * underscore. `-` is the separator of every name a slug is part of (a team's
 * pipeline identity `<root>-<team>`, a runner prefix `<root>-`), and runner
 * prefixes match by `startsWith`: a hyphenated slug would let `acme-` admit
 * root `acme-corp`'s pipelines.
 */
export const ORG_SLUG_PATTERN = PIPELINE_ORG_SLUG_PATTERN;

/** Said when a slug breaks {@link ORG_SLUG_PATTERN}. */
export const ORG_SLUG_PATTERN_MESSAGE = PIPELINE_ORG_SLUG_PATTERN_MESSAGE;
