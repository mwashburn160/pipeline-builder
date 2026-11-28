// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Lighthouse CI: the production build of the key pages, served behind the e2e
 * stub platform (stub-server.ts), scored on the desktop preset.
 *
 *   pnpm run compile            # next build (once)
 *   pnpm run test:lighthouse    # lhci autorun with this file
 *
 * Every URL runs three times and every assertion reads the MEDIAN run: lab
 * numbers on a shared CI runner vary run to run, and one slow run must not
 * fail the build (nor one fast run pass it). The browser is Playwright's
 * Chromium — the one the e2e suite already installs (or, in CI, the
 * Playwright image ships). Reports land in lighthouse-reports/ (an HTML and a
 * JSON report per run, and manifest.json naming each URL's median run).
 *
 * Budgets: the categories are absolute floors. LCP, TBT and CLS are the
 * measured baseline of the slowest page (median of 3, the same in the
 * Playwright image and on a developer laptop, 2026-11-28) plus headroom for a
 * slower shared CI runner, and every one stays inside the "good" band:
 *   LCP  worst 1.19 s (members)        → budget 1.8 s
 *   TBT  0 ms on every page            → budget 150 ms
 *   CLS  worst 0.034 (sign-in)         → budget 0.08
 * Re-baseline (and say why in the commit) when a page legitimately changes.
 */

const { chromium } = require('@playwright/test');

const PORT = Number(process.env.LHCI_PORT ?? 3320);
const ORIGIN = `http://localhost:${PORT}`;
const PIPELINE_ID = '55555555-5555-4555-8555-555555555555'; // e2e/support/fixtures/deploys.ts

const PAGES = [
  '/', // sign-in, signed out
  '/dashboard',
  '/dashboard/pipelines',
  `/dashboard/pipelines/${PIPELINE_ID}`,
  '/dashboard/plugins',
  '/dashboard/inbox?tab=notifications',
  '/dashboard/members?tab=members',
  '/dashboard/usage?tab=quotas',
  '/dashboard/reports',
  '/dashboard/settings?tab=profile',
];

const median = (level, options) => [level, { ...options, aggregationMethod: 'median' }];

module.exports = {
  ci: {
    collect: {
      startServerCommand: 'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./lighthouse/ts-resolve.mjs lighthouse/stub-server.ts',
      startServerReadyPattern: 'lighthouse stub platform ready',
      startServerReadyTimeout: 90_000,
      url: PAGES.map((path) => `${ORIGIN}${path}`),
      numberOfRuns: 3,
      puppeteerScript: 'lighthouse/sign-in.cjs',
      chromePath: chromium.executablePath(),
      puppeteerLaunchOptions: {
        args: [
          // As the e2e axe scans do (a11y.spec.ts): the app honours
          // prefers-reduced-motion, so the audit never catches the shell
          // half-way through its entrance — a mid-fade label reads as a
          // contrast failure, and a mid-slide rail as undersized targets,
          // that no user sees at rest.
          '--force-prefers-reduced-motion',
          // Chromium refuses its sandbox as root, which is who runs a CI container.
          ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
        ],
      },
      settings: { preset: 'desktop' },
    },
    assert: {
      assertions: {
        'categories:accessibility': median('error', { minScore: 0.95 }),
        'categories:best-practices': median('error', { minScore: 0.9 }),
        'largest-contentful-paint': median('error', { maxNumericValue: 1_800 }),
        'total-blocking-time': median('error', { maxNumericValue: 150 }),
        'cumulative-layout-shift': median('error', { maxNumericValue: 0.08 }),
      },
    },
    upload: {
      target: 'filesystem',
      outputDir: 'lighthouse-reports',
    },
  },
};
