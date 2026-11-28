// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sessionApi } from './api/session-client';
import { organizationsApi } from './api/domains/organizations';
import { adminApi } from './api/domains/admin';
import { billingApi } from './api/domains/billing';
import { pluginsApi } from './api/domains/plugins';
import { pipelinesApi } from './api/domains/pipelines';
import { pipelineTemplatesApi } from './api/domains/pipeline-templates';
import { registryApi } from './api/domains/registry';
import { observabilityApi } from './api/domains/observability';
import { messagesApi } from './api/domains/messages';
import { reportingApi } from './api/domains/reporting';
import { reportingSecurityApi } from './api/domains/reporting-security';
import { reportingInsightsApi } from './api/domains/reporting-insights';
import { reportingFlowApi } from './api/domains/reporting-flow';
import { reportingBenchmarkApi } from './api/domains/reporting-benchmark';
import { reportingDeliveryApi } from './api/domains/reporting-delivery';
import { stakeholderReportsApi } from './api/domains/stakeholder-reports';
import { complianceApi } from './api/domains/compliance';
import { askApi } from './api/domains/ask';
import { ecosystemApi } from './api/domains/ecosystem';
import { pluginInstallsApi } from './api/domains/plugin-installs';
import { pluginReviewsApi } from './api/domains/plugin-reviews';
import { toolchainApi } from './api/domains/toolchain';
import { pluginRetentionApi } from './api/domains/plugin-retention';

/**
 * The whole api client: the session client (core + auth + the shell's calls)
 * with every other domain added to the SAME instance, so there is one session.
 */
const core = sessionApi;

export const api = Object.assign(
  core,
  organizationsApi(core),
  adminApi(core),
  billingApi(core),
  pluginsApi(core),
  pipelinesApi(core),
  pipelineTemplatesApi(core),
  registryApi(core),
  observabilityApi(core),
  messagesApi(core),
  reportingApi(core),
  reportingSecurityApi(core),
  reportingInsightsApi(core),
  reportingFlowApi(core),
  reportingBenchmarkApi(core),
  reportingDeliveryApi(core),
  stakeholderReportsApi(core),
  complianceApi(core),
  askApi(core),
  ecosystemApi(core),
  pluginInstallsApi(core),
  pluginReviewsApi(core),
  toolchainApi(core),
  pluginRetentionApi(core),
) as typeof sessionApi
  & ReturnType<typeof organizationsApi>
  & ReturnType<typeof adminApi>
  & ReturnType<typeof billingApi>
  & ReturnType<typeof pluginsApi>
  & ReturnType<typeof pipelinesApi>
  & ReturnType<typeof pipelineTemplatesApi>
  & ReturnType<typeof registryApi>
  & ReturnType<typeof observabilityApi>
  & ReturnType<typeof messagesApi>
  & ReturnType<typeof reportingApi>
  & ReturnType<typeof reportingSecurityApi>
  & ReturnType<typeof reportingInsightsApi>
  & ReturnType<typeof reportingFlowApi>
  & ReturnType<typeof reportingBenchmarkApi>
  & ReturnType<typeof reportingDeliveryApi>
  & ReturnType<typeof stakeholderReportsApi>
  & ReturnType<typeof complianceApi>
  & ReturnType<typeof askApi>
  & ReturnType<typeof ecosystemApi>
  & ReturnType<typeof pluginInstallsApi>
  & ReturnType<typeof pluginReviewsApi>
  & ReturnType<typeof toolchainApi>
  & ReturnType<typeof pluginRetentionApi>;

export default api;

export { ApiError, ConflictError } from './api/errors';
