// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { RegistryIdentityMismatch } from '@/lib/api/domains/pipelines';

/**
 * What a deployment recorded under other names means: runners address the
 * pipeline by the names it derives, so a stack deployed as something else is
 * out of their reach. Stack names are named only when they differ too.
 */
export function identityMismatchText(m: RegistryIdentityMismatch): string {
  const stack = m.actual.stackName !== m.expected.stackName
    ? ` (stack ${m.actual.stackName}, expected ${m.expected.stackName})`
    : '';
  return `Deployed as ${m.actual.pipelineName}, expected ${m.expected.pipelineName}${stack}: pipeline runners can't operate it. `
    + 'Recreate it under your org\'s identity, or deploy it again from the platform.';
}
