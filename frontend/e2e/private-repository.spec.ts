// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate from Git on a repository that can't be read anonymously, against
 * the stubbed backend: the tab asks how to read it — the stored GitHub token
 * (offered because a runner can read with it), a pasted token, or not at all —
 * and generates again with that choice. A stored-token read reports a private
 * repository; a draft made without reading it says so.
 */

import { test, expect, type Route } from '@playwright/test';
import { OWNER, signedInPage } from './support/backend';

const ok = (data: unknown) => ({ json: { success: true, data } });
const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
const ANALYZED = {
  repo: 'web', owner: 'acme', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', filesRead: [],
  projectType: 'nodejs', packageManager: 'pnpm', languages: { TypeScript: 100 }, frameworks: [], hasDockerfile: false, hasCdkJson: false, description: '',
};
const DONE = { type: 'done', data: { props: { project: 'web', organization: 'acme', synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } } }, description: 'd', keywords: [] } };
const NOT_ACCESSIBLE = {
  type: 'error', code: 'REPOSITORY_NOT_ACCESSIBLE', message: "This repository is private or doesn't exist — add an access token and Generate again.",
  details: { storedToken: { available: true } },
};

async function setUp(page: import('@playwright/test').Page) {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  api.on('GET /api/pipelines/deploy-targets', ok({ available: false, unavailableReason: 'no_runner', runners: [], autoRunnerId: null, lastUsedRunnerId: null, pipelineName: 'acme-web-pipeline' }));
  api.on('GET /api/pipelines/source-options', ok({ available: false, reason: 'no_runner' }));
  api.on('POST /api/pipelines/validate', ok({ valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } }));
  const bodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/pipelines/generate/from-url/stream', (route: Route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    const events = body.repoRead === 'stored_token'
      ? [{ type: 'analyzed', data: { ...ANALYZED, inspected: true, visibility: 'private' } }, DONE]
      : body.repoRead === 'skip'
        ? [{ type: 'analyzed', data: { ...ANALYZED, inspected: false, visibility: 'unknown', projectType: 'unknown', packageManager: 'unknown', languages: {} } }, DONE]
        : [NOT_ACCESSIBLE];
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse(events) });
  });
  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  return { api, bodies, dialog };
}

test('a private repository: read with the stored token, and the review says it is private', async ({ page }) => {
  const { api, bodies, dialog } = await setUp(page);
  const question = dialog.getByRole('radiogroup', { name: "This repository is private (or doesn't exist). How should it be read?" });
  await expect(question).toBeVisible();
  await expect(question.getByRole('radio', { name: 'Use the stored GitHub token (read in your AWS account)' })).toBeChecked();

  await dialog.getByRole('button', { name: /Generate from URL/ }).click();
  await expect(dialog.getByText('Private repository')).toBeVisible();
  await expect(question).toBeHidden();
  expect(bodies.at(-1)).toMatchObject({ gitUrl: 'https://github.com/acme/web', repoRead: 'stored_token' });
  expect(bodies.at(-1)).not.toHaveProperty('repoToken');
  expect(api.pageErrors).toEqual([]);
});

test('a private repository: generate without inspecting, labelled as such', async ({ page }) => {
  const { api, bodies, dialog } = await setUp(page);
  await dialog.getByRole('radio', { name: 'Generate without inspecting (less accurate)' }).check();
  await dialog.getByRole('button', { name: /Generate from URL/ }).click();
  await expect(dialog.getByText('Not inspected — generated from the URL alone; check the plugins.')).toBeVisible();
  expect(bodies.at(-1)).toMatchObject({ repoRead: 'skip' });
  expect(api.pageErrors).toEqual([]);
});
