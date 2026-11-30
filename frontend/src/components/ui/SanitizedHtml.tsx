// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Server-rendered, server-SANITIZED HTML (rehype-sanitize allowlist): a
 * listing README, an advisory's details, a review or reply body. Injected
 * as-is, so this is the one place the frontend renders markup from the API —
 * never pass it anything the server did not sanitize.
 */
export function SanitizedHtml({ html, testId, className = '' }: { html: string; testId?: string; className?: string }) {
  return <div className={['pb-readme', className].filter(Boolean).join(' ')} data-testid={testId} dangerouslySetInnerHTML={{ __html: html }} />;
}
