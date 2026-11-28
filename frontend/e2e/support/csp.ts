// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Content-Security-Policy violations, surfaced to the test.
 *
 * The app enforces a nonce-based policy (src/lib/csp.ts, proxy.ts). A script,
 * style, image or request it blocks fails silently in the page: the feature
 * just doesn't work, or works differently. So every journey watches for the
 * browser's `securitypolicyviolation` event and fails on one.
 *
 * `stubBackend` installs {@link failOnCspViolations} on every page, so every
 * spec gets the check without opting in. Violations are recorded as SOFT
 * failures: the journey runs to the end and the test then fails listing each
 * one.
 */

import { expect, type Page } from '@playwright/test';

export interface CspViolation {
  documentURI: string;
  effectiveDirective: string;
  blockedURI: string;
  sourceFile: string;
  lineNumber: number;
  sample: string;
  disposition: string;
}

const BINDING = '__pbCspViolation';
const watched = new WeakMap<Page, CspViolation[]>();

/**
 * Start recording every CSP violation on this page (and the documents it
 * navigates to). Returns the live list. Idempotent per page.
 */
export async function watchCspViolations(page: Page, onViolation?: (v: CspViolation) => void): Promise<CspViolation[]> {
  const existing = watched.get(page);
  if (existing) return existing;
  const violations: CspViolation[] = [];
  watched.set(page, violations);
  await page.exposeBinding(BINDING, (_source, v: CspViolation) => {
    violations.push(v);
    onViolation?.(v);
  });
  await page.addInitScript((binding) => {
    // Capture on window: the event fires at the blocked element, the document
    // or the global, and bubbles; capture sees all three.
    window.addEventListener('securitypolicyviolation', (e) => {
      const report = (window as unknown as Record<string, (v: unknown) => void>)[binding];
      report?.({
        documentURI: e.documentURI,
        effectiveDirective: e.effectiveDirective,
        blockedURI: e.blockedURI,
        sourceFile: e.sourceFile,
        lineNumber: e.lineNumber,
        sample: e.sample,
        disposition: e.disposition,
      });
    }, true);
  }, BINDING);
  return violations;
}

/** Fail the running test (softly) on any CSP violation on this page. */
export async function failOnCspViolations(page: Page): Promise<void> {
  await watchCspViolations(page, (v) => {
    expect.soft(v, `CSP violation: ${v.effectiveDirective} blocked ${v.blockedURI || '(inline)'} `
      + `on ${v.documentURI}${v.sourceFile ? ` (${v.sourceFile}:${v.lineNumber})` : ''}`).toBeUndefined();
  });
}
