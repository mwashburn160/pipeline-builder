// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

export { ErrorCode, getStatusForErrorCode } from './error-codes.js';
export {
  isValidQuotaType,
  type TokenScope,
  TOKEN_SCOPES,
  type PrincipalType,
  PRINCIPAL_TYPES,
  type TokenUse,
  type AuthMethod,
  type AssuranceLevel,
  type QuotaType,
  VALID_QUOTA_TYPES,
  QUOTA_TYPE_LABELS,
  QUOTA_UPGRADE_PATH,
  type QuotaCheckResult,
  type QuotaInfo,
  type ApiResponse,
  type JwtPayload,
  type HealthCheckResponse,
} from './common.js';
export * from './pipeline.js';
export {
  type Lifecycle,
  type Criticality,
  type OwnerType,
  type EntityLink,
  type EntityLabels,
} from './catalog-metadata.js';
export {
  type TemplateInput,
} from './pipeline-template.js';
export * from './visibility.js';
export * from './reserved-tags.js';
export * from './reserved-secrets.js';
export * from './plugin-secret-files.js';
// What each quota type is called and how its number renders — the one source the
// browser also imports directly via `@pipeline-builder/api-core/quota-catalog`.
export * from './quota-catalog.js';
export * from './wire-vocabulary.js';
export * from './pipeline-runners.js';
export { type ComplianceExemptionRequest } from './compliance-exemption.js';
export {
  PLUGIN_SUMMARY_MAX,
  PLUGIN_README_MAX_BYTES,
  PLUGIN_CHANGELOG_MAX_BYTES,
  PLUGIN_CATEGORIES,
  type PluginCatalogCategory,
  PLUGIN_CATALOG_FIELDS,
  type PluginCatalogField,
  PLUGIN_CATALOG_LINK_FIELDS,
  METADATA_SOURCES,
  type MetadataSource,
  type MetadataSources,
  MANAGED_TOOLCHAIN,
  TOOLCHAIN_RESOLVED_VIA,
  type ToolchainResolvedVia,
  TOOLCHAIN_RELEASE_STATUSES,
  type ToolchainReleaseStatus,
  TOOLCHAIN_METADATA_PREFIX,
  MANAGED_TOOLCHAIN_PLUGINS,
  type ManagedToolchainPlugin,
  isManagedToolchainPlugin,
  managedToolchainRefName,
  managedRefPinsVersion,
  toolchainReleasePin,
  BUILD_IMAGE_STEP_KEY,
  BUILD_IMAGE_MANIFEST_STAGE,
  BUILD_IMAGE_MANIFEST_ACTION,
  PLUGIN_LOOKUP_NOT_FOUND_STATES,
  type PluginLookupNotFoundState,
} from './plugin-catalog.js';
export {
  type HttpRequest,
} from './http.js';
export {
  tierAllowsTeams,
  isBillingEnabled,
  isValidTier,
  getTierLimits,
  type PlanTier,
  type PlanTierLimits,
  PLAN_TIERS,
  VALID_TIERS,
  STANDARD_TIERS,
  TEAM_CAPABLE_TIERS,
  SEAT_PACK_TIERS,
  seatRemedy,
  type SeatRemedy,
  DEFAULT_TIER,
  QUOTA_RESET_DAYS,
  CPU_CREDITS_PERIOD_DAYS,
  quotaPeriodDays,
  nextQuotaResetDate,
  AUTOMATION_CALLS_SIZING,
  automationCallsFor,
  quotaGracePct,
  enforcedQuotaLimit,
} from './plan-tiers.js';
// The build class/size catalog: ids, labels, credit multipliers, tier floors
// and per-class slot defaults. Dependency-free, so the browser imports it
// through the `./build-catalog` subpath instead of mirroring it.
export * from './build-catalog.js';
// Where a quota counter is HEADED. Dependency-free and browser-imported
// through `./usage-projection`, so the quota card's forecast, the threshold
// notice and the usage profile's trajectory signal share ONE formula.
export * from './usage-projection.js';
export * from './feature-flags.js';
export {
  permissionLabel,
  isValidPermission,
  isSystemOrgOnlyPermission,
  isOrgAssignablePermission,
  normalizePermissionSubset,
  intersectPermissions,
  resolveUserPermissions,
  confinePermissionsToOrg,
  hasPermission,
  type Permission,
  ALL_PERMISSIONS,
  ROLE_TEMPLATES,
  type RoleTemplate,
  PERMISSION_ACTIONS,
  PERMISSION_ID_SHAPE,
  PERMISSION_GATES,
  PERMISSION_CATALOG,
  SUPERADMIN_ONLY_PERMISSIONS,
  SYSTEM_ORG_ONLY_PERMISSIONS,
  ORG_ASSIGNABLE_PERMISSIONS,
  ORG_ASSIGNABLE_CATEGORIES,
  READ_ONLY_PERMISSIONS,
  ROLE_PERMISSIONS,
  ECOSYSTEM_MANAGER_PERMISSIONS,
  PUBLISHER_VERIFIER_PERMISSIONS,
  PLATFORM_OPERATOR_PERMISSIONS,
  ACCOUNT_MANAGER_PERMISSIONS,
  CONSOLE_ADMIN_PERMISSIONS,
  PLATFORM_OBSERVER_PERMISSIONS,
  SUPPORT_AGENT_PERMISSIONS,
  SUPPORT_LEAD_PERMISSIONS,
  SEED_BUNDLES,
  SEED_BUNDLE_IDS,
  SYSTEM_ORG_JOB_BUNDLES,
  ORG_AUTOMATION_BUNDLES,
  AUTOMATION_ACCOUNT_BUNDLES,
  type SeedBundleId,
  REGISTRY_OPERATOR_PERMISSIONS,
  TEAM_LEAD_PERMISSIONS,
  PIPELINE_AUTOMATION_PERMISSIONS,
  PIPELINE_REGISTRATION_PERMISSIONS,
} from './permissions.js';
export {
  METADATA_KEY_CATALOG,
  MetadataKeys,
  type MetadataKey,
  type MetadataKeyOption,
  METADATA_KEY_GROUPS,
} from './metadata-keys.js';
export {
  type AuditEvent,
} from './audit-events.js';
export {
  REMOTE_AUDIT_ACTIONS,
  isRemoteAuditAction,
  type RemoteAuditAction,
} from './remote-audit-actions.js';
export {
  ASK_AGENT_PROPOSER,
  ASK_PROPOSED_BY_HEADER,
  PROPOSED_BY_DETAIL_KEY,
  askProposalAuditDetails,
  readProposerClaim,
  withProposalProvenance,
  ASK_PROPOSAL_PERMISSION,
  ORG_SETTING_PROPOSAL_ALLOWLIST,
  ORG_SETTING_PROPOSAL_EXCLUSIONS,
  ORG_SETTING_PROPOSAL_KEYS,
  isProposableOrgSetting,
  isValidOrgSettingValue,
  orgSettingSpec,
  pickAllowed,
  diffOrgSettings,
  orgSettingRequests,
  type AskProposalKind,
  type AskProposalProvenance,
  type ProposerClaim,
  type OrgSettingChange,
  type OrgSettingKey,
  type OrgSettingPatch,
  type OrgSettingRequest,
  type OrgSettingShape,
  type OrgSettingSpec,
  type OrgSettingSurface,
  type OrgSettingValue,
  type PickAllowedResult,
} from './ask-proposals.js';
export {
  isEcosystemNotificationEvent,
  MAX_RECIPIENT_RULES,
  parseEcosystemNotifyRequest,
  nextEcosystemDigestTime,
  renderEcosystemManagerChange,
  renderEcosystemDigest,
  type EcosystemNotificationEventId,
  type EcosystemNotificationChannel,
  ECOSYSTEM_EMAIL_PREFERENCE_FIELDS,
  type EcosystemEmailPreferenceField,
  ECOSYSTEM_EMAIL_PREFERENCE_FIELD_NAMES,
  ECOSYSTEM_NOTIFICATION_EVENTS,
  type EcosystemRecipientSpec,
  type EcosystemNotifyRequest,
} from './ecosystem-notifications.js';
export {
  publisherTermsVersion,
  publisherHandleProblem,
  PUBLISHER_HANDLE_PATTERN,
  isOfficialAutoApprovalEnabled,
  isPluginPublishingEnabled,
  isAnonymousSubmissionsEnabled,
  isPluginReviewsEnabled,
  OFFICIAL_CATALOG_LOADER_ACCOUNT,
  DEFAULT_PUBLISHER_TERMS_VERSION,
  BUILTIN_RESERVED_HANDLES,
  TENANT_REQUEST_KINDS,
  PUBLISH_PERMISSION_REQUEST_KINDS,
  VERIFY_REQUEST_KINDS,
  STEP_UP_REQUEST_KINDS,
  REQUEST_SLA_HOURS,
} from './ecosystem.js';
export {
  ageScore,
  vulnScore,
  computeHealthScore,
  publisherHealthScore,
  publisherSuccessRate,
  healthBand,
  HEALTH_COMPONENTS,
  HEALTH_WEIGHTS,
  type HealthBreakdown,
  type HealthComponentScore,
  type HealthResult,
  type HealthInputs,
  type HealthBand,
} from './plugin-health.js';
export {
  applyVulnWaivers,
  asScanFlag,
  describeFindings,
  exceedsVulnFloor,
  failOnLabel,
  gatedFindingCount,
  summaryContradicts,
  summaryDescribes,
  gatedFixableCount,
  isGatedFinding,
  newScanFindings,
  parseVulnWaivers,
  parseVulnWaiversVerbose,
  pluginVulnFailOn,
  pluginVulnGateKev,
  pluginVulnMaxFindings,
  SCAN_FLAG_TOP_FINDINGS,
  SCAN_SUMMARY_MAX_BINARIES,
  SCAN_SUMMARY_MAX_FINDINGS,
  scanFindingKey,
  vulnFlaggedMessage,
  vulnFlaggedWarning,
  vulnWaiverLabels,
  type PluginScanFinding,
  type PluginScanFindingLocation,
  type PluginScanFlag,
  type PluginVulnFailOn,
  type PluginScanSummary,
  type VulnFlaggedWarning,
  type VulnWaiver,
  type VulnWaiverParse,
  type VulnWaiverProblem,
  type WaiverOutcome,
} from './plugin-scan.js';
// Nightly plugin CVE remediation vocabulary (also re-exported by ./plugin-scan.js for the browser subpath).
export * from './plugin-remediation.js';
// Nightly toolchain fixes, propose-only (also re-exported by ./plugin-scan.js).
export * from './toolchain-remediation.js';
export {
  type CommonFilter,
  type ImageSource,
  type PluginContractValueType,
  type PluginFilter,
  type PluginIcon,
  type PluginLifecycle,
  type PluginRecord,
  type PluginSecret,
  type PluginSmokeTest,
  type PluginUploadedIcon,
} from './plugin-wire.js';
export * from './pipeline-naming.js';
export * from './pipeline-source.js';
