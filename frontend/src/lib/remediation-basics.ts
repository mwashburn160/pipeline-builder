// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The remediation bits that surfaces outside the plugins console need — a deep
 * link and the operator-off notice — in their own module, so the inbox, the
 * build queue and the usage page do not load the remediation vocabulary in
 * `./plugin-remediation` (and api-core's scan catalog behind it).
 */

/** The plugins page deep link that opens a remediation (the Remediations tab, scrolled to the row). */
export function remediationHref(remediationId: string): string {
  return `/dashboard/plugins?tab=security&section=remediations&remediation=${encodeURIComponent(remediationId)}`;
}

/** The one sentence every surface shows while the deployment knob (`PLUGIN_REMEDIATION_ENABLED=false`) is off. */
export const REMEDIATION_OPERATOR_OFF_TITLE = 'Remediation is turned off by the operator';
export const REMEDIATION_OPERATOR_OFF_MESSAGE = 'This deployment does not build, publish or roll out plugin security fixes right now. '
  + 'Flagged versions are still reported and your settings are kept; they take effect once the operator turns remediation back on.';
