// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate from Git reading a private GitLab repository through a
 * CodeConnections connection, against the stubbed backend: the question offers
 * the account's connection (chosen for the person), Generate again sends
 * `repoRead: 'connection'` with it, and the draft is reviewed as inspected.
 * (The clone's progress line and Cancel are covered by git-url-tab.test.tsx:
 * the stubbed stream answers too fast to see them here.)
 */

import { test, expect, type Route } from '@playwright/test';
import { OWNER, signedInPage } from './support/backend';

const ok = (data: unknown) => ({ json: { success: true, data } });
const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
const ARN = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/0a1b2c3d-4e5f-6789-abcd-ef0123456789';
const ANALYZED = {
  repo: 'web', owner: 'acme', provider: 'gitlab', defaultBranch: 'main', branch: 'main', subdirectory: '', filesRead: ['package.json'],
  projectType: 'nodejs', packageManager: 'pnpm', languages: { TypeScript: 100 }, frameworks: [], hasDockerfile: false, hasCdkJson: false, description: '',
  inspected: true, visibility: 'unknown',
};
const DONE = { type: 'done', data: { props: { project: 'web', organization: 'acme', synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } }, description: 'd', keywords: [] } };

test('a private GitLab repository: read through the account\'s connection', async ({ page }) => {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  api.on('GET /api/pipelines/deploy-targets', ok({ available: false, unavailableReason: 'no_runner', runners: [], autoRunnerId: null, lastUsedRunnerId: null, pipelineName: 'acme-web-pipeline' }));
  api.on('GET /api/pipelines/source-options', ok({
    available: true, runnerId: 'r1', region: 'eu-west-2', runnerAccountId: '123456789012',
    connections: [{ arn: ARN, name: 'acme-gitlab', providerType: 'GitLab', status: 'AVAILABLE' }], githubToken: null, truncated: false, lastUsedConnectionArn: null,
  }));
  api.on('POST /api/pipelines/validate', ok({ valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } }));
  const bodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/pipelines/generate/from-url/stream', (route: Route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    const events = body.repoRead === 'connection'
      ? [{ type: 'analyzing' }, { type: 'inspecting', data: { state: 'starting' } }, { type: 'inspecting', data: { state: 'running' } }, { type: 'analyzed', data: ANALYZED }, DONE]
      : [{ type: 'error', code: 'REPOSITORY_NOT_ACCESSIBLE', message: "This repository is private or doesn't exist — add an access token and Generate again." }];
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse(events) });
  });

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://gitlab.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  const question = dialog.getByRole('radiogroup', { name: "This repository is private (or doesn't exist). How should it be read?" });
  await expect(question).toBeVisible();
  await expect(question.getByRole('radio', { name: 'Read through a CodeConnections connection (about a minute)' })).toBeChecked();
  await expect(question.getByRole('combobox', { name: 'Connection to read through' })).toHaveValue(ARN);

  await dialog.getByRole('button', { name: /Generate from URL/ }).click();
  await expect(question).toBeHidden();
  await expect(dialog.getByText('Python', { exact: false }).or(dialog.getByText('TypeScript', { exact: false })).first()).toBeVisible();
  expect(bodies.at(-1)).toMatchObject({ gitUrl: 'https://gitlab.com/acme/web', repoRead: 'connection', connectionArn: ARN });
  expect(bodies.at(-1)).not.toHaveProperty('repoToken');
  expect(api.pageErrors).toEqual([]);
});
