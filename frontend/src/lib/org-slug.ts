// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Why an org slug is shown read-only. The platform fixes the slug when the org
 * is created and refuses a change (400 ORG_SLUG_IMMUTABLE): it is the org's
 * pipeline identity (a team's is `<root slug>-<team slug>`), so it names every
 * pipeline, stack and runner prefix. Slugs hold no hyphen (api-core
 * ORG_SLUG_PATTERN), so every `-` in an identity is a level boundary.
 */
export const ORG_SLUG_FIXED_HINT =
  "The slug can't be changed after the organization is created: it names the organization's pipelines, their stacks "
  + "and its runner pipeline-name prefixes (a team's pipelines are named <root slug>-<team slug>). "
  + 'Slugs are lowercase letters and digits, no hyphens.';
