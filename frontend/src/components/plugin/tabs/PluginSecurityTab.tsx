// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugins page's Security tab: the panel of its selected sub-tab —
 * vulnerability search, remediations, the consumption policy, and (for an
 * approver) install approvals.
 */

import dynamic from 'next/dynamic';
import type { PluginsSection } from '@/lib/page-tabs/plugins';
import { PanelLoading } from '@/components/ui/Loading';

// Loaded on first render, as its own chunk.
const ApprovalsTab = dynamic(() => import('@/components/plugin-installs/ApprovalsTab').then((mod) => mod.ApprovalsTab), { loading: PanelLoading });
const PolicyTab = dynamic(() => import('@/components/plugin-installs/PolicyTab').then((mod) => mod.PolicyTab), { loading: PanelLoading });
const AdvisorySearchPanel = dynamic(() => import('@/components/plugin/AdvisorySearchPanel').then((mod) => mod.AdvisorySearchPanel), { loading: PanelLoading });
const RemediationsPanel = dynamic(() => import('@/components/plugin/RemediationsPanel').then((mod) => mod.RemediationsPanel), { loading: PanelLoading });

/** Sub-tabs of Security, in order. Approvals is an approver's surface (`plugin_installs:manage`). */
export const SECURITY_SECTIONS: readonly { id: PluginsSection; label: string }[] = [
  { id: 'vulnerabilities', label: 'Vulnerability search' },
  { id: 'remediations', label: 'Remediations' },
  { id: 'policy', label: 'Policy' },
  { id: 'approvals', label: 'Approvals' },
];

interface PluginSecurityTabProps {
  section: PluginsSection | null | undefined;
  canManageInstalls: boolean;
  canWrite: boolean;
  isSystemOrg: boolean;
  /** The remediation a deep link focuses (`?remediation=`). */
  focusRemediationId: string | undefined;
  onOpenPlugin: (id: string) => void | Promise<void>;
}

export function PluginSecurityTab({ section, canManageInstalls, canWrite, isSystemOrg, focusRemediationId, onOpenPlugin }: PluginSecurityTabProps) {
  return (
    <>
      {section === 'approvals' && canManageInstalls && <ApprovalsTab />}
      {section === 'policy' && <PolicyTab canManage={canManageInstalls} />}
      {section === 'vulnerabilities' && <AdvisorySearchPanel />}
      {section === 'remediations' && (
        <RemediationsPanel
          canWrite={canWrite}
          isSystemOrg={isSystemOrg}
          focusId={focusRemediationId}
          onOpenPlugin={onOpenPlugin}
        />
      )}
    </>
  );
}
