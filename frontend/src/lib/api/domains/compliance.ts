// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ApiCore } from '../core';
import { buildQuery, type ProposedByOptions } from '../util';
import type { ApiResponse, BuilderProps } from '@/types';
import type { CompliancePolicy, ComplianceRule, ComplianceRuleHistoryEntry, ComplianceCheckResult, ComplianceRuleCreate, ComplianceRuleUpdate, ComplianceAuditEntry, ComplianceRuleSubscription, PublishedRuleCatalogEntry, ComplianceExemption, ComplianceScan, RuleTemplate, ExemptionCreate, ScanSchedule } from '@/types/compliance';

export function complianceApi(core: ApiCore) {
  return {
    // ==========================================================================
    // Compliance notification preferences (per-org; read for members, write for admins)
    // ==========================================================================

    /** Read the calling org's compliance notification preference (defaults when unset). */
    getComplianceNotificationPreference: async () => {
      return core.request<ApiResponse<{ preference: import('@/types/compliance-notifications').ComplianceNotificationPreference }>>(
        '/api/compliance/notification-preferences',
      );
    },

    /** Upsert the calling org's preference (org-admin server-side gate). Omit
     *  `webhookSecret` to keep the existing secret. */
    updateComplianceNotificationPreference: async (body: import('@/types/compliance-notifications').ComplianceNotificationPreferenceWrite, opts?: ProposedByOptions) => {
      return core.request<ApiResponse<{ preference: import('@/types/compliance-notifications').ComplianceNotificationPreference }>>(
        '/api/compliance/notification-preferences',
        { method: 'PUT', body: JSON.stringify(body), headers: core.proposedByHeader(opts) },
      );
    },

    // ============================================
    // Compliance
    // ============================================

    /** List compliance rules with optional filters */
    getComplianceRules: async (params?: { target?: string; severity?: string; policyId?: string; scope?: string; tag?: string; limit?: number; offset?: number; sortBy?: string; sortOrder?: string }, opts?: { signal?: AbortSignal }) => {
      return core.request<ApiResponse<{ rules: ComplianceRule[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/rules${buildQuery(params)}`, { signal: opts?.signal });
    },

    /** Get rule change history */
    getComplianceRuleHistory: async (id: string) => {
      return core.request<ApiResponse<{ history: ComplianceRuleHistoryEntry[] }>>(`/api/compliance/rules/${encodeURIComponent(id)}/history`);
    },

    /** Create a compliance rule */
    createComplianceRule: async (data: ComplianceRuleCreate) => {
      return core.request<ApiResponse<{ rule: ComplianceRule }>>('/api/compliance/rules', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },

    /** Get a compliance rule by id. */
    getComplianceRule: async (id: string) => {
      return core.request<ApiResponse<{ rule: ComplianceRule }>>(`/api/compliance/rules/${encodeURIComponent(id)}`);
    },

    /** Update a compliance rule. `data.expectedUpdatedAt` (the `updatedAt` the
     *  edit was based on) makes it a conditional write: 412 PRECONDITION_FAILED
     *  when the rule changed since. Absent: last write wins. */
    updateComplianceRule: async (id: string, data: ComplianceRuleUpdate) => {
      return core.request<ApiResponse<{ rule: ComplianceRule }>>(`/api/compliance/rules/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },

    /** Delete a compliance rule */
    deleteComplianceRule: async (id: string) => {
      return core.request<ApiResponse<{ message: string }>>(`/api/compliance/rules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    /** List the org's soft-deleted compliance rules (tombstones), most-recent
     *  first — restorable until the retention sweep purges them. Powers the
     *  RecentlyDeletedPanel. */
    listDeletedComplianceRules: async (params?: Record<string, string>) => {
      return core.request<ApiResponse<{ rules: ComplianceRule[] }>>(`/api/compliance/rules/deleted${buildQuery(params)}`);
    },

    /** Restore a soft-deleted compliance rule (undo delete within the retention
     *  window). Step-up gated (reverses a destructive action): pass the token
     *  from StepUpModal; the api forwards it as the `X-Step-Up-Token` header. */
    restoreComplianceRule: async (id: string, stepUpToken?: string) => {
      return core.request<ApiResponse<undefined>>(`/api/compliance/rules/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        headers: core.stepUpHeader(stepUpToken),
      });
    },

    /** Permanently hard-delete a soft-deleted rule tombstone (bypasses the retention
     *  window). Irreversible + step-up gated like restore: pass the re-verified token. */
    purgeComplianceRule: async (id: string, stepUpToken?: string) => {
      return core.request<ApiResponse<undefined>>(`/api/compliance/rules/${encodeURIComponent(id)}/purge`, {
        method: 'POST',
        headers: core.stepUpHeader(stepUpToken),
      });
    },

    /** Validate plugin attributes against compliance rules (dry-run) */
    dryRunPluginCompliance: async (attributes: Record<string, unknown>) => {
      return core.request<ApiResponse<ComplianceCheckResult>>('/api/compliance/validate/plugin/dry-run', {
        method: 'POST',
        body: JSON.stringify({ attributes }),
      });
    },

    /**
     * Dry-run raw pipeline ATTRIBUTES as typed into the Rule Editor's tester, sent
     * unchanged. Not `dryRunPipelineCompliance`, which wraps a pipeline's
     * BuilderProps into the creation-time shape ({ project, organization,
     * pipelineName, props }) — re-wrapping a rule tester's attributes would test
     * the rule against something the author never typed.
     */
    dryRunPipelineComplianceAttributes: async (attributes: Record<string, unknown>) => {
      return core.request<ApiResponse<ComplianceCheckResult>>('/api/compliance/validate/pipeline/dry-run', {
        method: 'POST',
        body: JSON.stringify({ attributes }),
      });
    },

    /** Validate pipeline attributes against compliance rules (dry-run) */
    dryRunPipelineCompliance: async (props: BuilderProps, opts?: { signal?: AbortSignal }) => {
      const { project, organization, pipelineName } = props;
      const attributes = { project, organization, pipelineName, props };
      return core.request<ApiResponse<ComplianceCheckResult>>('/api/compliance/validate/pipeline/dry-run', {
        method: 'POST',
        body: JSON.stringify({ attributes }),
        signal: opts?.signal,
      });
    },

    /** Get compliance audit log */
    getComplianceAuditLog: async (params?: { target?: string; result?: string; scanId?: string; dateFrom?: string; dateTo?: string; limit?: number; offset?: number }, opts?: { signal?: AbortSignal }) => {
      return core.request<ApiResponse<{ entries: ComplianceAuditEntry[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/audit${buildQuery(params)}`, { signal: opts?.signal });
    },

    // ============================================
    // Compliance Policies
    // ============================================

    /** List compliance policies with optional filters */
    getCompliancePolicies: async (params?: { name?: string; isTemplate?: boolean; limit?: number; offset?: number }) => {
      return core.request<ApiResponse<{ policies: CompliancePolicy[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/policies${buildQuery(params)}`);
    },

    /** Create a compliance policy. `rules` names the rules to link to it (the
     *  server's field; anything else is stripped). */
    createCompliancePolicy: async (data: { name: string; description?: string; version?: string; rules?: string[] }) => {
      return core.request<ApiResponse<{ policy: CompliancePolicy }>>('/api/compliance/policies', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },

    /** Update a compliance policy */
    /** Update a compliance policy. `expectedUpdatedAt` (the `updatedAt` the edit
     *  was based on) makes it a conditional write: 412 PRECONDITION_FAILED when
     *  the policy changed since. Absent: last write wins. */
    updateCompliancePolicy: async (id: string, data: { name?: string; description?: string; version?: string; isActive?: boolean; expectedUpdatedAt?: string }) => {
      return core.request<ApiResponse<{ policy: CompliancePolicy }>>(`/api/compliance/policies/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },

    /** Delete a compliance policy */
    deleteCompliancePolicy: async (id: string) => {
      return core.request<ApiResponse<{ message: string }>>(`/api/compliance/policies/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    /** List the org's soft-deleted compliance policies (tombstones), most-recent
     *  first — restorable until the retention sweep purges them. Powers the
     *  RecentlyDeletedPanel. */
    listDeletedCompliancePolicies: async (params?: Record<string, string>) => {
      return core.request<ApiResponse<{ policies: CompliancePolicy[] }>>(`/api/compliance/policies/deleted${buildQuery(params)}`);
    },

    /** Restore a soft-deleted compliance policy (undo delete within the retention
     *  window). Step-up gated (reverses a destructive action): pass the token
     *  from StepUpModal; the api forwards it as the `X-Step-Up-Token` header. */
    restoreCompliancePolicy: async (id: string, stepUpToken?: string) => {
      return core.request<ApiResponse<undefined>>(`/api/compliance/policies/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        headers: core.stepUpHeader(stepUpToken),
      });
    },

    /** Permanently hard-delete a soft-deleted policy tombstone (bypasses the retention
     *  window). Irreversible + step-up gated like restore: pass the re-verified token. */
    purgeCompliancePolicy: async (id: string, stepUpToken?: string) => {
      return core.request<ApiResponse<undefined>>(`/api/compliance/policies/${encodeURIComponent(id)}/purge`, {
        method: 'POST',
        headers: core.stepUpHeader(stepUpToken),
      });
    },

    // ============================================
    // Published Rules & Subscriptions
    // ============================================

    /** Browse published rules catalog */
    getPublishedRules: async (params?: { target?: string; severity?: string; tag?: string; limit?: number; offset?: number }) => {
      return core.request<ApiResponse<{ rules: PublishedRuleCatalogEntry[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/published-rules${buildQuery(params)}`);
    },

    /** List org's subscriptions (active + inactive) */
    getComplianceSubscriptions: async (params?: { limit?: number; offset?: number }) => {
      return core.request<ApiResponse<{ subscriptions: (ComplianceRuleSubscription & { rule: ComplianceRule | null })[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/subscriptions${buildQuery(params)}`);
    },

    /** Subscribe to a published rule (starts inactive) */
    subscribeToRule: async (ruleId: string) => {
      return core.request<ApiResponse<{ subscription: ComplianceRuleSubscription }>>('/api/compliance/subscriptions', {
        method: 'POST',
        body: JSON.stringify({ ruleId }),
      });
    },

    /** Activate or deactivate a subscribed rule */
    setSubscriptionActive: async (ruleId: string, isActive: boolean) => {
      return core.request<ApiResponse<{ subscription: ComplianceRuleSubscription }>>(`/api/compliance/subscriptions/${encodeURIComponent(ruleId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      });
    },

    /** Unsubscribe from a published rule */
    unsubscribeFromRule: async (ruleId: string) => {
      return core.request<ApiResponse<{ message: string }>>(`/api/compliance/subscriptions/${encodeURIComponent(ruleId)}`, {
        method: 'DELETE',
      });
    },

    /** Bulk activate/deactivate subscriptions */
    bulkSetSubscriptionActive: async (ruleIds: string[], isActive: boolean) => {
      return core.request<ApiResponse<{ requested: number; updated: number }>>('/api/compliance/subscriptions/bulk', {
        method: 'POST',
        body: JSON.stringify({ ruleIds, isActive }),
      });
    },

    /** Clone a published rule into org scope (one-shot copy, no upstream tracking). */
    cloneRule: async (ruleId: string) => {
      return core.request<ApiResponse<{ rule: ComplianceRule }>>('/api/compliance/subscriptions/clone', {
        method: 'POST',
        body: JSON.stringify({ ruleId }),
      });
    },

    /** Get all enforced rules (org + active subscribed) */
    getEnforcedRules: async (params?: { target?: string }) => {
      return core.request<ApiResponse<{ rules: ComplianceRule[]; total: number }>>(`/api/compliance/subscriptions/enforced${buildQuery(params)}`);
    },

    /** Pin subscription to current rule version */
    pinSubscription: async (ruleId: string) => {
      return core.request<ApiResponse<{ subscription: ComplianceRuleSubscription }>>(`/api/compliance/subscriptions/${encodeURIComponent(ruleId)}/pin`, {
        method: 'POST',
      });
    },

    /** Unpin subscription (use latest rule version) */
    unpinSubscription: async (ruleId: string) => {
      return core.request<ApiResponse<{ subscription: ComplianceRuleSubscription }>>(`/api/compliance/subscriptions/${encodeURIComponent(ruleId)}/pin`, {
        method: 'DELETE',
      });
    },

    /** Preview impact of activating a rule against caller-supplied sample attributes (what-if). */
    previewSubscription: async (ruleId: string, sampleAttributes?: Record<string, unknown>) => {
      return core.request<ApiResponse<{ preview?: ComplianceCheckResult; rule?: ComplianceRule }>>('/api/compliance/subscriptions/preview', {
        method: 'POST',
        body: JSON.stringify({ ruleId, sampleAttributes }),
      });
    },

    /**
     * Preview a rule's impact against the caller's existing entities — answers
     * "if I subscribed to this rule today, how many of my plugins/pipelines
     * would fail it right now?". Returns aggregate counts + up to 10 failure samples.
     */
    previewRuleImpact: async (ruleId: string) => {
      return core.request<ApiResponse<{
        ruleId: string;
        ruleName: string;
        target: 'plugin' | 'pipeline';
        total: number;
        wouldPass: number;
        wouldFail: number;
        notEvaluated: number;
        fieldAbsent: number;
        samples: Array<{ entityType: string; entityId: string; entityName: string | null; messages: string[] }>;
        /** True when the org has more entities than the preview evaluates: `total` is the first N. */
        truncated: boolean;
      }>>('/api/compliance/subscriptions/preview/impact', {
        method: 'POST',
        body: JSON.stringify({ ruleId }),
      });
    },

    // ============================================
    // Exemptions
    // ============================================

    /** List exemptions */
    getExemptions: async (params?: { ruleId?: string; entityType?: string; entityId?: string; status?: string; limit?: number; offset?: number }) => {
      return core.request<ApiResponse<{ exemptions: ComplianceExemption[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/exemptions${buildQuery(params)}`);
    },

    /**
     * Request an exemption. Takes `opts` so an Ask proposal can declare itself:
     * this row is DECIDED by someone else holding `compliance:write`, and that
     * approver is exactly who needs to know an assistant drafted it.
     */
    createExemption: async (data: ExemptionCreate, opts?: ProposedByOptions) => {
      return core.request<ApiResponse<{ exemption: ComplianceExemption }>>('/api/compliance/exemptions', {
        method: 'POST',
        body: JSON.stringify(data),
        headers: core.proposedByHeader(opts),
      });
    },

    /** Bulk-create exemptions in one request (caps at 500). */
    bulkCreateExemptions: async (exemptions: ExemptionCreate[]) => {
      return core.request<ApiResponse<{ created: number; skipped: number; ids: string[] }>>('/api/compliance/exemptions/bulk', {
        method: 'POST',
        body: JSON.stringify({ exemptions }),
      });
    },

    /** Approve or reject an exemption */
    reviewExemption: async (id: string, status: 'approved' | 'rejected', rejectionReason?: string) => {
      return core.request<ApiResponse<{ exemption: ComplianceExemption }>>(`/api/compliance/exemptions/${encodeURIComponent(id)}/review`, {
        method: 'PUT',
        body: JSON.stringify({ status, rejectionReason }),
      });
    },

    /** Extend an APPROVED exemption's expiry before it lapses (`compliance:write`).
     *  `expiresAt` is an ISO instant later than both now and the current expiry.
     *  The requester cannot extend their own (approval's two-person rule). */
    extendExemptionExpiry: async (id: string, expiresAt: string) => {
      return core.request<ApiResponse<{ exemption: ComplianceExemption }>>(`/api/compliance/exemptions/${encodeURIComponent(id)}/expiry`, {
        method: 'PUT',
        body: JSON.stringify({ expiresAt }),
      });
    },

    /** Delete an exemption */
    deleteExemption: async (id: string) => {
      return core.request<ApiResponse<{ message: string }>>(`/api/compliance/exemptions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    // ============================================
    // Scans
    // ============================================

    /** List compliance scans */
    getScans: async (params?: { target?: string; status?: string; limit?: number; offset?: number }) => {
      return core.request<ApiResponse<{ scans: ComplianceScan[]; pagination?: { total: number; limit: number; offset: number; hasMore: boolean } }>>(`/api/compliance/scans${buildQuery(params)}`);
    },

    /** Get scan by ID */
    getScan: async (id: string) => {
      return core.request<ApiResponse<{ scan: ComplianceScan }>>(`/api/compliance/scans/${encodeURIComponent(id)}`);
    },

    /** Trigger a compliance scan */
    /**
     * Start an org-wide scan of `target`. `dryRun` evaluates every entity against
     * the current rules WITHOUT blocking or notifying (recorded as
     * `triggeredBy: 'rule-dry-run'`) — a preview of what a real scan would do.
     */
    triggerScan: async (target: 'plugin' | 'pipeline' | 'all', opts?: { dryRun?: boolean }) => {
      return core.request<ApiResponse<{ scan: ComplianceScan }>>('/api/compliance/scans', {
        method: 'POST',
        body: JSON.stringify(opts?.dryRun ? { target, dryRun: true } : { target }),
      });
    },

    /** Cancel a running scan */
    cancelScan: async (id: string) => {
      return core.request<ApiResponse<{ scan: ComplianceScan }>>(`/api/compliance/scans/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
      });
    },

    // ============================================
    // Scan Schedules
    // ============================================

    /** List scan schedules */
    getScanSchedules: async (params?: Record<string, string>) => {
      return core.request<ApiResponse<{ schedules: ScanSchedule[] }>>(`/api/compliance/scan-schedules${buildQuery(params)}`);
    },

    /** Create a scan schedule */
    createScanSchedule: async (data: { target: string; cronExpression: string }) => {
      return core.request<ApiResponse<{ schedule: ScanSchedule }>>('/api/compliance/scan-schedules', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },

    /** Update a scan schedule */
    updateScanSchedule: async (id: string, data: { target?: string; cronExpression?: string }) => {
      return core.request<ApiResponse<{ schedule: ScanSchedule }>>(`/api/compliance/scan-schedules/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },

    /** Toggle scan schedule active state */
    toggleScanScheduleActive: async (id: string, isActive: boolean) => {
      return core.request<ApiResponse<{ schedule: ScanSchedule }>>(`/api/compliance/scan-schedules/${encodeURIComponent(id)}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      });
    },

    /** Delete a scan schedule */
    deleteScanSchedule: async (id: string) => {
      return core.request<ApiResponse<void>>(`/api/compliance/scan-schedules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    // ============================================
    // Rule Templates
    // ============================================

    /** List available rule templates */
    getRuleTemplates: async () => {
      return core.request<ApiResponse<{ templates: RuleTemplate[] }>>('/api/compliance/templates');
    },

    /**
     * Apply selected templates to org. `created` counts the rules minted;
     * `skipped` lists each template whose rule could not be created, with the
     * server's reason (e.g. a rule of that name already exists).
     */
    applyRuleTemplates: async (templateIds: string[]) => {
      return core.request<ApiResponse<{ created: number; skipped: Array<{ id: string; reason: string }>; ruleIds: string[] }>>('/api/compliance/templates/apply', {
        method: 'POST',
        body: JSON.stringify({ templateIds }),
      });
    },
  };
}
