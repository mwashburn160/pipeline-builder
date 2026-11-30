// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The calling service token's org (lowercased), or '' when the token names none —
 * what every `/internal/*` org binding (the token's own org, the system org)
 * compares against. Registry namespaces are lowercase, so the comparison is too.
 */
export function callerOrg(user: { organizationId?: string } | undefined): string {
  return user?.organizationId?.toLowerCase() ?? '';
}
