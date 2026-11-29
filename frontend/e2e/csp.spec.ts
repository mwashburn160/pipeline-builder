// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Content-Security-Policy as the browser receives it (src/lib/csp.ts,
 * proxy.ts): a per-request nonce, stamped on every script the document ships,
 * no `'unsafe-inline'` for scripts, and actually enforced, so an injected
 * script without the nonce does not run and is reported.
 *
 * Every other spec fails on any violation during its journey (support/csp.ts,
 * installed by stubBackend); this one proves that watcher sees a real one.
 */

import { test, expect } from '@playwright/test';
import { stubBackend } from './support/backend';
import { watchCspViolations } from './support/csp';

const directive = (csp: string, name: string) =>
  csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? '';

test('a document carries a fresh nonce policy, stamped on every script it ships', async ({ page }) => {
  await stubBackend(page);
  const first = await page.goto('/login');
  const csp = first!.headers()['content-security-policy'] ?? '';
  const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(directive(csp, 'script-src'))?.[1];
  expect(nonce).toBeTruthy();
  expect(directive(csp, 'script-src')).toContain("'strict-dynamic'");
  expect(directive(csp, 'script-src')).not.toContain("'unsafe-inline'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain('report-to csp');
  expect(first!.headers()['reporting-endpoints']).toBe('csp="/client-errors"');

  // Every <script> the server rendered carries this response's nonce. Read from
  // the served HTML, not the live DOM: chunks the app loads at runtime are
  // trusted through 'strict-dynamic' and carry no nonce of their own.
  const html = await first!.text();
  const tags = html.match(/<script\b[^>]*>/g) ?? [];
  expect(tags.length).toBeGreaterThan(0);
  for (const tag of tags) expect(tag).toContain(`nonce="${nonce}"`);

  const again = await page.goto('/login');
  expect(again!.headers()['content-security-policy']).not.toBe(csp);
});

// The XSS shape the policy is for: markup injected through innerHTML (what a
// sanitizer miss in a README or advisory would be) carrying an inline handler.
// `'strict-dynamic'` deliberately trusts scripts created by script, so a
// createElement('script') is not the test: an inline handler has no nonce.
test('an injected inline handler does not run and is reported', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ json: { success: true } }));
  const violations = await watchCspViolations(page);
  await page.goto('/login');
  await page.evaluate(() => {
    const div = document.createElement('div');
    div.innerHTML = '<img src="/no-such-image.png" onerror="window.__pbInjected = true">';
    document.body.appendChild(div);
  });
  await expect.poll(() => violations.length).toBeGreaterThan(0);
  expect(violations.at(0)?.effectiveDirective).toBe('script-src-attr');
  expect(await page.evaluate(() => (window as unknown as { __pbInjected?: boolean }).__pbInjected)).toBeUndefined();
});

// The guard every journey runs under: a violation during a stubBackend page
// fails the test. `test.fail()` turns that expected failure into a pass, and a
// guard that stopped firing into a failure.
test('a violation during a journey fails the test', async ({ page }) => {
  test.fail();
  await stubBackend(page);
  await page.goto('/login');
  await page.evaluate(() => {
    const div = document.createElement('div');
    div.innerHTML = '<img src="/no-such-image.png" onerror="void 0">';
    document.body.appendChild(div);
  });
  // Let the report reach the binding before the test ends.
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('img[onerror]').length)).toBe(1);
  await page.waitForLoadState('networkidle');
});
