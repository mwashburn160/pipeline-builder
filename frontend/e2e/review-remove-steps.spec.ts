// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Removing generated steps and stages in the create review, against the
 * stubbed backend: a removed step leaves the preview, Undo puts it back, a
 * removed stage leaves the automatic Check's draft, and Create submits the
 * draft without it.
 */

import { test, expect } from '@playwright/test';
import { fakeJwt, OWNER, signedInPage } from './support/backend';
import { PIPELINE_ID, RUNNER_PROD, TARGETS, stubDeployablePipeline } from './support/fixtures/deploys';

const ok = (data: unknown) => ({ json: { success: true, data } });
const ACCOUNT = '123456789012';
const CONNECTION = `arn:aws:codeconnections:us-east-1:${ACCOUNT}:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333`;
const PROD = TARGETS.runners.find((r) => r.id === RUNNER_PROD)!;
const VALID = { valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } };

const stageNames = (props: unknown) => ((props as { stages?: Array<{ stageName: string; steps: Array<{ plugin: { name: string } }> }> }).stages ?? [])
  .map((s) => `${s.stageName}:${s.steps.map((x) => x.plugin.name).join(',')}`);

test('remove a step, Undo it, remove a stage, and create without it', async ({ page }) => {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  await page.route('**/api/pipelines/generate/from-url/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: [
      { type: 'analyzed', data: { repo: 'web', owner: 'acme', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: true, filesRead: ['pyproject.toml'], projectType: 'python', packageManager: 'pip', languages: { Python: 100 }, frameworks: [], hasDockerfile: false, hasCdkJson: false, description: '' } },
      { type: 'done', data: { props: {
        project: 'web',
        organization: 'acme',
        synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
        stages: [
          { stageName: 'Build', steps: [{ plugin: { name: 'python' } }] },
          { stageName: 'Quality', steps: [{ plugin: { name: 'ruff' } }, { plugin: { name: 'mypy' } }] },
        ],
      }, description: 'Checks the web app', keywords: [] } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  api.on('GET /api/pipelines/deploy-targets', ok({ ...TARGETS, runners: [PROD], preferred: { runnerId: RUNNER_PROD, region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null, pipelineName: 'acme-web-pipeline' }));
  api.on('GET /api/pipelines/source-options', ok({
    available: true, runnerId: RUNNER_PROD, region: 'us-east-1', runnerAccountId: ACCOUNT, truncated: false, lastUsedConnectionArn: null,
    connections: [{ arn: CONNECTION, name: 'acme-github', providerType: 'GitHub', status: 'AVAILABLE' }],
    githubToken: null,
  }));
  api.on('POST /api/pipelines/validate', ok(VALID));
  api.on('POST /api/pipelines', { status: 201, json: { success: true, data: { inserted: true, pipeline: { id: PIPELINE_ID } } } });
  stubDeployablePipeline(api);

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  const preview = dialog.getByLabel('Generated configuration');
  await expect(preview).toContainText('"ruff"');

  // The synth plugin can't be removed: every pipeline needs one.
  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(5);

  // Remove a step: gone from the preview, announced with Undo.
  await dialog.getByRole('button', { name: 'Remove step ruff from Quality' }).click();
  await expect(preview).not.toContainText('"ruff"');
  const notice = dialog.getByRole('status').filter({ hasText: 'Removed step ruff from Quality' });
  await expect(notice).toBeVisible();

  // Undo puts it back exactly where it was.
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(preview).toContainText('"ruff"');
  await expect(dialog.getByRole('button', { name: 'Remove step ruff from Quality' })).toBeVisible();

  // Remove a whole stage: the automatic Check now checks the draft without it.
  await dialog.getByRole('button', { name: 'Remove stage Build' }).click();
  await expect(dialog.getByText('Removed stage Build')).toBeVisible();
  await expect(preview).not.toContainText('"python"');
  await expect.poll(() => stageNames((api.calls('POST /api/pipelines/validate').at(-1)?.json as { props?: unknown } | undefined)?.props ?? {}))
    .toEqual(['Quality:ruff,mypy']);

  // Create submits the draft without it.
  await dialog.getByRole('button', { name: 'Create only' }).click();
  await expect.poll(() => api.calls('POST /api/pipelines').length).toBe(1);
  expect(stageNames((api.call('POST /api/pipelines').json as { props: unknown }).props)).toEqual(['Quality:ruff,mypy']);
  expect(api.pageErrors).toEqual([]);
});
