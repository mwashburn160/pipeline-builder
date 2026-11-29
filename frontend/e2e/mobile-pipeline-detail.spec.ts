// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline page at phone width (390 px): nothing is cut off. The "Not
 * deployed yet" banner (whose CLI alternative names a whole pipeline id) and
 * the header actions ("Save as template" the longest) used to run past the
 * right edge. Checked on what the browser lays out, so it holds on any OS (the
 * screenshot set has the Linux render of the same page).
 */

import { test, expect, type Locator } from '@playwright/test';
import { signedInPage } from './support/backend';
import { PIPELINE_ID, stubDeployablePipeline, TARGETS } from './support/fixtures/deploys';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

/** The element's box is inside the viewport and its own content is not clipped. */
async function fitsWidth(el: Locator): Promise<void> {
  const box = await el.boundingBox();
  expect(box, 'element is laid out').not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  const clipped = await el.evaluate((node) => {
    const all = [node, ...node.querySelectorAll('*')] as HTMLElement[];
    return all.filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'auto' && getComputedStyle(n).overflowX !== 'scroll')
      .map((n) => `${n.tagName.toLowerCase()}: ${n.textContent?.trim().slice(0, 40)}`);
  });
  expect(clipped).toEqual([]);
}

for (const [name, targets] of [
  ['no runner can deploy (the banner spells out the CLI alternative)', { ...TARGETS, runners: [], autoRunnerId: null }],
  ['a runner can deploy (the short banner)', TARGETS],
] as const) {
  test(`pipeline page at 390 px, ${name}: banner and header actions fit`, async ({ page }) => {
    const api = await signedInPage(page);
    stubDeployablePipeline(api);
    api.on(`GET /api/pipelines/${PIPELINE_ID}/deploy-targets`, { json: { success: true, data: { ...targets, lastUsedRunnerId: null } } });

    await page.goto(`/dashboard/pipelines/${PIPELINE_ID}`);
    const banner = page.getByRole('status').filter({ hasText: 'Not deployed yet' });
    await expect(banner).toBeVisible();
    await expect(page.getByTestId('deploy-pipeline-panel')).toBeVisible();
    await fitsWidth(banner);
    await fitsWidth(page.getByTestId('deploy-pipeline-panel'));
    for (const action of ['Run pipeline', 'Edit', 'Save as template', 'Delete']) {
      await fitsWidth(page.getByRole('button', { name: action, exact: true }));
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(api.pageErrors).toEqual([]);
  });
}
