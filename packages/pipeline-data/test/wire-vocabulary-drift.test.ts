// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ecosystem, runner-key and deploy-job vocabularies are spelled twice: once
 * as api-core catalogs (what the services write, validate and render) and once
 * as CHECK constraints in postgres-init.sql (and the Drizzle mirror). This guard
 * reads the INSTALLED constraints back from real SQL (PGlite) and pins each list
 * to its catalog, so a value added to one side only fails here instead of as a
 * runtime CHECK violation. The remediation vocabulary has its own guard
 * (plugin-remediation-catalog-drift.test.ts).
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import {
  ADVISORY_SEVERITIES,
  ADVISORY_SOURCES,
  ADVISORY_STATES,
  BLOCK_ON_ADVISORY_LEVELS,
  DEPLOY_STAGES,
  INSTALL_STATUSES,
  INSTALL_VERSION_POLICIES,
  LISTING_STATES,
  OFFICIAL_INSTALLS_MODES,
  PLUGIN_SECURITY_DIGEST_MODES,
  PLUGIN_SECURITY_RECIPIENT_MODES,
  PUBLISH_REQUEST_LANES,
  PUBLISH_REQUEST_STATUSES,
  PUBLISHER_TIERS,
  REVIEW_HOLD_REASONS,
  REVIEW_REPORT_CATEGORIES,
  REVIEW_STATUSES,
  RUNNER_KEY_MODES,
  RUNNER_KEY_RETIRED_REASONS,
  RUNNER_KEY_STATES,
  RUNNER_KEY_TRANSITION_KINDS,
  SUBMISSION_STATUSES,
  TOOLCHAIN_RESOLVED_VIA,
} from '@pipeline-builder/api-core';
import { bootTenantDb, type TenantTestDb } from '../src/testing/index.js';

let tdb: TenantTestDb;

beforeAll(async () => {
  tdb = await bootTenantDb();
}, 120_000);
afterAll(async () => { await tdb?.close(); });

/** Every distinct quoted literal in a constraint definition, sorted. */
const literals = (def: string): string[] => [...new Set([...def.matchAll(/'([^']*)'/g)].map((m) => m[1]!))].sort();
const sorted = (xs: readonly string[]): string[] => [...xs].sort();

async function checkDef(name: string): Promise<string> {
  const r = await tdb.asOwner((q) => q.query<{ def: string }>(
    'SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1', [name]));
  expect(r.rows).toHaveLength(1);
  return r.rows[0]!.def;
}

describe('postgres-init.sql vocabularies match the api-core wire catalogs', () => {
  it.each([
    ['publishers_tier_check', PUBLISHER_TIERS],
    ['plugin_install_policy_tiers_check', PUBLISHER_TIERS],
    ['plugin_listings_state_check', LISTING_STATES],
    ['plugin_advisories_severity_check', ADVISORY_SEVERITIES],
    ['plugin_advisories_state_check', ADVISORY_STATES],
    ['plugin_advisories_source_check', ADVISORY_SOURCES],
    ['plugin_publish_requests_status_check', PUBLISH_REQUEST_STATUSES],
    ['plugin_publish_requests_lane_check', PUBLISH_REQUEST_LANES],
    ['plugin_reviews_status_check', REVIEW_STATUSES],
    ['plugin_reviews_hold_reason_check', REVIEW_HOLD_REASONS],
    ['plugin_review_reports_category_check', REVIEW_REPORT_CATEGORIES],
    ['plugin_submissions_status_check', SUBMISSION_STATUSES],
    ['pipeline_step_manifests_resolved_via_check', TOOLCHAIN_RESOLVED_VIA],
    ['plugin_installs_version_policy_check', INSTALL_VERSION_POLICIES],
    ['plugin_installs_status_check', INSTALL_STATUSES],
    ['plugin_install_policies_block_on_advisory_check', BLOCK_ON_ADVISORY_LEVELS],
    ['plugin_install_policies_official_installs_check', OFFICIAL_INSTALLS_MODES],
    ['plugin_security_notification_prefs_recipient_mode_check', PLUGIN_SECURITY_RECIPIENT_MODES],
    ['plugin_security_notification_prefs_digest_mode_check', PLUGIN_SECURITY_DIGEST_MODES],
    ['pipeline_runner_deploys_stage_check', DEPLOY_STAGES],
    ['pipeline_runner_signing_keys_state_check', RUNNER_KEY_STATES],
    ['pipeline_runner_signing_keys_retired_reason_check', RUNNER_KEY_RETIRED_REASONS],
    ['pipeline_runner_key_settings_mode_check', RUNNER_KEY_MODES],
    ['pipeline_runner_key_settings_transition_check', RUNNER_KEY_TRANSITION_KINDS],
  ] as const)('%s', async (name, catalog) => {
    expect(literals(await checkDef(name))).toEqual(sorted(catalog));
  });
});
