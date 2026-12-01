// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Create pipeline → Git URL at phone width (390 px): nothing runs past the
 * right edge — before generating, after a generation that failed, and in the
 * review. The dialog used to scroll sideways, cutting off "Generate from URL",
 * the failed run's Regenerate, the footer and the paragraphs. Checked
 * on what the browser lays out, so it holds on any OS.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import { OWNER, signedInPage } from './support/backend';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const WIDTH = 390;
const ok = (data: unknown) => ({ json: { success: true, data } });

const ANALYZED = {
  owner: 'dbarnett', repo: 'python-helloworld', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '',
  inspected: true, filesRead: ['setup.py'], projectType: 'python', packageManager: 'pip', languages: { Python: 100 },
  frameworks: [], hasDockerfile: false, hasCdkJson: false, description: 'A hello world in Python',
};
const GENERATED = {
  project: 'python-helloworld', organization: 'acme',
  synth: { source: { type: 'codestar', options: { repo: 'dbarnett/python-helloworld', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
  // A real command line: the generated JSON's longest line is far wider than a phone.
  stages: [{ stageName: 'Build', steps: [{ plugin: { name: 'python' }, preCommands: ['pip install -r requirements.txt && python -m pytest --junitxml=reports/junit.xml'] }] }],
};

/** The element's box is inside the viewport and its own content is not clipped. */
async function fitsWidth(el: Locator): Promise<void> {
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  expect(box, 'element is laid out').not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(WIDTH);
  const clipped = await el.evaluate((node) => {
    const all = [node, ...node.querySelectorAll('*')] as HTMLElement[];
    return all.filter((n) => n.scrollWidth > n.clientWidth + 1 && !['auto', 'scroll'].includes(getComputedStyle(n).overflowX))
      .map((n) => `${n.tagName.toLowerCase()}: ${n.textContent?.trim().slice(0, 40)}`);
  });
  expect(clipped).toEqual([]);
}

/** Nothing in the page or the dialog scrolls sideways, and no element reaches past the right edge. */
async function noHorizontalScroll(page: Page, dialog: Locator): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
  const overflowing = await dialog.evaluate((root, width) => {
    const all = [root, ...root.querySelectorAll('*')] as HTMLElement[];
    const scrollers = all.filter((n) => n.scrollWidth > n.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(n).overflowX)
      // A code / JSON block may scroll on its own; the layout around it may not.
      && !n.matches('pre, pre *, textarea, [data-allow-x-scroll], [data-allow-x-scroll] *'));
    const past = all.filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.right > width + 1 && !n.closest('pre, [data-allow-x-scroll]');
    });
    return [...scrollers, ...past].map((n) => `${n.tagName.toLowerCase()}.${String(n.className).slice(0, 60)}: ${n.textContent?.trim().slice(0, 40)}`);
  }, WIDTH);
  expect(overflowing).toEqual([]);
}

async function openGitUrlTab(page: Page, stream?: Array<Record<string, unknown>>) {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  // As the deployment the defect was seen on: the self-hosted model (the "Local
  // model" default) beside a hosted one. The Ask agent's model is not answering,
  // so Local model goes straight to the local provider: the from-URL stream.
  const local = { id: 'openai-compatible', name: 'Local model (OpenAI-compatible)', models: [{ id: 'qwen2.5:7b-instruct-ctx8k', name: 'Qwen 2.5 7B Instruct' }] };
  api.on('GET /api/pipelines/providers', ok({ providers: [local, { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] }] }));
  api.on('GET /api/ask-agent/providers', ok({ providers: [local] }));
  api.on('GET /api/ask-agent/availability', ok({ available: false, message: 'The self-hosted model is not responding.' }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  if (stream) {
    await page.route('**/api/pipelines/generate/from-url/stream', (route) => route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: stream.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
    }));
  }
  await page.goto('/dashboard/pipelines');
  await page.getByRole('button', { name: 'Create pipeline' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  await expect(dialog.getByLabel('Git repository URL')).toBeVisible();
  return { api, dialog };
}

async function generate(dialog: Locator) {
  await dialog.getByLabel('Git repository URL').fill('https://github.com/dbarnett/python-helloworld');
  await dialog.getByRole('button', { name: /Generate from URL/ }).click();
}

/** The button's label is laid out on one line (not squeezed into two beside its neighbours). */
async function oneLine(button: Locator): Promise<void> {
  const lines = await button.evaluate((b) => {
    const tops = new Set<number>();
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top));
    }
    return tops.size;
  });
  expect(lines).toBe(1);
}

// ⋯ More · Cancel · [Create only ▾] — Preview JSON and Create and deploy live in the two menus.
const FOOTER = ['More', 'Cancel', 'Create only', 'More create options'];

/** The footer's controls share one row at this width (it used to wrap onto two). */
async function footerOneRow(dialog: Locator) {
  const tops = new Set<number>();
  for (const name of FOOTER) {
    const box = await dialog.getByRole('button', { name, exact: true }).boundingBox();
    expect(box).not.toBeNull();
    tops.add(Math.round(box!.y + box!.height / 2));
  }
  expect(tops.size).toBe(1);
}

test('Git URL tab at 390 px, idle: the form and the footer fit', async ({ page }) => {
  const { api, dialog } = await openGitUrlTab(page);
  await noHorizontalScroll(page, dialog);
  await fitsWidth(dialog.getByRole('button', { name: /Generate from URL/ }));
  // It moves under the AI-calls hint rather than squeezing to two lines beside it.
  await oneLine(dialog.getByRole('button', { name: /Generate from URL/ }));
  for (const name of FOOTER) await fitsWidth(dialog.getByRole('button', { name, exact: true }));
  await footerOneRow(dialog);
  expect(api.pageErrors).toEqual([]);
});

test('Git URL tab at 390 px, a generation that failed: one error with Regenerate, and it fits', async ({ page }) => {
  const { api, dialog } = await openGitUrlTab(page, [
    { type: 'analyzing' },
    { type: 'analyzed', data: ANALYZED },
    { type: 'error', message: "The answer from the AI model (qwen2.5:7b-instruct-ctx8k) didn't match the pipeline format. Choose a larger or more capable model and try again.", code: 'AI_OUTPUT_INVALID', status: 502 },
  ]);
  await generate(dialog);
  const error = dialog.getByRole('alert').filter({ hasText: "didn't match the pipeline format" });
  await expect(error).toBeVisible();
  await expect(dialog.getByText(/Generation didn.t finish/)).toHaveCount(0);
  await expect(dialog.getByText('Python 100%')).toBeVisible();
  await noHorizontalScroll(page, dialog);
  await fitsWidth(error);
  await fitsWidth(error.getByRole('button', { name: 'Regenerate' }));
  await fitsWidth(dialog.getByRole('button', { name: /Generate from URL/ }));
  for (const name of FOOTER) await fitsWidth(dialog.getByRole('button', { name, exact: true }));
  await footerOneRow(dialog);
  expect(api.pageErrors).toEqual([]);
});

test('Git URL tab at 390 px, the review: the generated draft and the footer fit', async ({ page }) => {
  const { api, dialog } = await openGitUrlTab(page, [
    { type: 'analyzing' },
    { type: 'analyzed', data: ANALYZED },
    { type: 'done', data: { props: GENERATED, description: 'Builds the hello world', keywords: ['python'] } },
  ]);
  await generate(dialog);
  await expect(dialog.getByLabel('Branch')).toHaveValue('main');
  await noHorizontalScroll(page, dialog);
  await fitsWidth(dialog.getByTestId('review-source'));
  await fitsWidth(dialog.getByRole('button', { name: /Generate from URL/ }));
  for (const name of FOOTER) await fitsWidth(dialog.getByRole('button', { name, exact: true }));
  await footerOneRow(dialog);
  expect(api.pageErrors).toEqual([]);
});
