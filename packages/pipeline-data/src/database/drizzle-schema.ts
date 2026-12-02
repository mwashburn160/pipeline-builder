// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

//
// Barrel for the Drizzle schema. The table/type definitions live in per-domain
// files under `./schema/*`; this module re-exports every one of them so the
// public API is byte-identical to the previous single-file schema. Existing
// `import { ... } from '.../drizzle-schema'` sites and the aggregate `schema`
// object below both continue to resolve exactly as before.
//

export * from './schema/plugin.js';
export * from './schema/pipeline.js';
export * from './schema/pipeline-template.js';
export * from './schema/message.js';
export * from './schema/message-attachment.js';
export * from './schema/support.js';
export * from './schema/compliance.js';
export * from './schema/dashboard.js';
export * from './schema/reporting-analytics.js';
export * from './schema/reporting-stakeholder.js';
export * from './schema/alert.js';
export * from './schema/ecosystem.js';
export * from './schema/toolchain.js';
export * from './schema/runner.js';
export * from './schema/plugin-remediation.js';

import { alertDestinationStatus, orgAlertDestination, orgAlertRule } from './schema/alert.js';
import {
  compliancePolicy,
  complianceRule,
  complianceRuleHistory,
  complianceAuditLog,
  complianceExemption,
  complianceRuleSubscription,
  complianceScan,
  complianceScanSchedule,
  complianceNotificationPreference,
  complianceNotificationLog,
} from './schema/compliance.js';
import { dashboard, dashboardPanel } from './schema/dashboard.js';
import {
  publisher,
  pluginListing,
  pluginListingVersion,
  pluginAdvisory,
  ecosystemAutoApprovalRule,
  pluginPublishRequest,
  ecosystemReservedName,
  ecosystemSetting,
  pluginReview,
  pluginReviewReply,
  pluginReviewReport,
  pluginReviewVote,
  pluginReviewHistory,
  pluginStats,
  pluginSubmission,
  ecosystemSearchMiss,
  ecosystemNotificationQueue,
  pluginRetirement,
  pipelineStepManifest,
  pluginInstall,
  pluginInstallPolicy,
  pluginAdvisoryDelivery,
  pluginSecurityNotificationPref,
} from './schema/ecosystem.js';
import { messageAttachment } from './schema/message-attachment.js';
import { message } from './schema/message.js';
import { pipelineTemplate } from './schema/pipeline-template.js';
import { pipeline, pipelineRegistry, pipelineEvent, deploymentOutcome, ingestHealth, incident, doraSettings } from './schema/pipeline.js';
import { pipelineRemediationUpgrade, pluginRemediation, pluginRemediationSetting, pluginSourceOrphan } from './schema/plugin-remediation.js';
import { plugin, pluginKeptSetupImage, pluginRetentionSetting, pluginVulnRescanRun } from './schema/plugin.js';
import { doraDeployment, executionDailyRollup, pipelinePluginResolution, pipelineSecurityReport, pipelineStepLookup, pluginVulnExposure } from './schema/reporting-analytics.js';
import { reportDefinition, reportRun, reportShareLink, reportRecipient } from './schema/reporting-stakeholder.js';
import { pipelineRunRequest, pipelineRunner, pipelineRunnerDefault, pipelineRunnerDeploy, pipelineRunnerKeySettings, pipelineRunnerPlatformSettings, pipelineRunnerSigningKey } from './schema/runner.js';
import { supportCase, supportCaseCounter, supportContact, supportCaseNote, supportCannedResponse } from './schema/support.js';
import {
  toolchainRelease,
  toolchainPlatformDefault,
  toolchainDefaultHistory,
  toolchainRollout,
  orgToolchainDefault,
  orgToolchainDefaultHistory,
} from './schema/toolchain.js';

/**
 * Complete Drizzle schema export
 */
export const schema = {
  plugin,
  pluginKeptSetupImage,
  pluginVulnRescanRun,
  pipeline,
  pipelineTemplate,
  message,
  messageAttachment,
  supportCase,
  supportCaseCounter,
  supportContact,
  supportCaseNote,
  supportCannedResponse,
  pipelineRegistry,
  // Cross-account pipeline runners + their signed run requests (pipeline service)
  pipelineRunner,
  pipelineRunRequest,
  // The deploy half of a deploy / undeploy run request (job grant, session, build)
  pipelineRunnerDeploy,
  // Per-org run-request signing keys, each org's key mode, and the platform pause toggle
  pipelineRunnerSigningKey,
  pipelineRunnerKeySettings,
  pipelineRunnerPlatformSettings,
  // Each org's default account connector
  pipelineRunnerDefault,
  pipelineEvent,
  // DORA post-deploy outcome markers + per-org ingestion health
  deploymentOutcome,
  ingestHealth,
  // Production incidents (webhook-ingested) → automated post-deploy CFR + MTTR
  incident,
  // Per-org DORA overrides (incident correlation window)
  doraSettings,
  // Observability dashboards (user-editable replacement for code-defined dashboards)
  dashboard,
  dashboardPanel,
  // Per-org alert notification destinations (multi-tenant alerting)
  orgAlertDestination,
  alertDestinationStatus,
  // per-org operator-authored alert rules  materialized into Prom YAML.
  orgAlertRule,
  // Compliance tables
  compliancePolicy,
  complianceRule,
  complianceRuleHistory,
  complianceAuditLog,
  complianceExemption,
  complianceRuleSubscription,
  complianceScan,
  complianceScanSchedule,
  complianceNotificationPreference,
  complianceNotificationLog,
  // Stakeholder reports — scheduled manager-facing reports (org-scoped, RLS)
  reportDefinition,
  reportRun,
  reportShareLink,
  reportRecipient,
  // Analytics layer: the rollups and per-deploy rows every report section reads
  // instead of raw events (see schema/reporting-analytics.ts).
  doraDeployment,
  executionDailyRollup,
  pipelinePluginResolution,
  pluginVulnExposure,
  pipelineStepLookup,
  pipelineSecurityReport,
  // Plugin ecosystem — instance-wide directory (no org_id; service-layer gated)
  publisher,
  pluginListing,
  pluginListingVersion,
  pluginAdvisory,
  ecosystemAutoApprovalRule,
  pluginPublishRequest,
  ecosystemReservedName,
  ecosystemSetting,
  pluginReview,
  pluginReviewReply,
  pluginReviewReport,
  pluginReviewVote,
  pluginReviewHistory,
  pluginStats,
  pluginSubmission,
  ecosystemSearchMiss,
  ecosystemNotificationQueue,
  // The system org's superseded-version retirements (no org_id; plugin service only)
  pluginRetirement,
  // Plugin ecosystem — org-scoped (org_id + RLS; in the org cascade)
  pipelineStepManifest,
  pluginInstall,
  pluginInstallPolicy,
  pluginAdvisoryDelivery,
  pluginSecurityNotificationPref,
  // Managed toolchain releases (dedicated RLS: system-org only, plus the
  // own-org override and its history — see schema/toolchain.ts)
  toolchainRelease,
  toolchainPlatformDefault,
  toolchainDefaultHistory,
  toolchainRollout,
  orgToolchainDefault,
  orgToolchainDefaultHistory,
  // Nightly plugin CVE remediation (own-org RLS; see schema/plugin-remediation.ts)
  pluginRemediation,
  pluginSourceOrphan,
  pluginRemediationSetting,
  pipelineRemediationUpgrade,
  // Automatic plugin version tidying settings (own-org RLS; see schema/plugin.ts)
  pluginRetentionSetting,
  // (The public_listings / public_listed_versions views are exported from
  // ./schema/ecosystem but are not tables, so they are not listed here.)
} as const;
