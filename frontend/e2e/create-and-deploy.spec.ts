// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate → Create and deploy → registered, from the dashboard's Generate,
 * against the stubbed backend: the generated draft's "Deploy with" resolves to
 * the org's only deploy-capable runner (read-only); Create and deploy creates
 * the pipeline, asks ONCE to confirm it's you, starts the deploy on that runner
 * (the step-up token, runner and region on the start), follows it in place and
 * reports it deployed and registered.
 */

import { test, expect } from '@playwright/test';
import { OWNER, signedInPage } from './support/backend';
import { PIPELINE_ID, RUNNER_PROD, TARGETS, deploy, stubDeployablePipeline } from './support/fixtures/deploys';

const GENERATED = {
  project: 'web', organization: 'acme',
  synth: { source: { type: 'github', options: { repo: 'acme/web', branch: 'main' } }, plugin: { name: 'cdk-synth' } },
};
const PROD = TARGETS.runners.find((r) => r.id === RUNNER_PROD)!;
const ok = (data: unknown) => ({ json: { success: true, data } });

test('generate from Git, create and deploy, and the pipeline ends deployed and registered', async ({ page }) => {
  // An org with AI generation (the Generate flow's entitlement).
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  // The generation stream (Server-Sent Events): the repo analysis, then the draft.
  await page.route('**/api/pipelines/generate/from-url/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: [
      { type: 'analyzing' },
      { type: 'analyzed', data: { repo: 'web', owner: 'acme', languages: ['TypeScript'], frameworks: [] } },
      { type: 'done', data: { props: GENERATED, description: 'Ships the web app', keywords: ['web'] } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  // "Deploy with" for the draft (not created yet): one runner can deploy it.
  api.on('GET /api/pipelines/deploy-targets', ok({ ...TARGETS, runners: [PROD], autoRunnerId: RUNNER_PROD, lastUsedRunnerId: null, pipelineName: 'acme-web-pipeline' }));
  api.on('POST /api/pipelines', { status: 201, json: { success: true, data: { inserted: true, pipeline: { id: PIPELINE_ID } } } });

  // The created pipeline's deploy: queued → deploying → deployed (registered by the deploy job).
  const srv = stubDeployablePipeline(api);
  api.on(`GET ${srv.path}/deploy-targets`, ok({ ...TARGETS, runners: [PROD], autoRunnerId: RUNNER_PROD, lastUsedRunnerId: null }));
  srv.poll('rq-new');
  api.on(`POST ${srv.path}/deploys`, () => {
    srv.deploys.set('rq-new', deploy({ requestId: 'rq-new', status: 'deploying', stage: 'synthesizing', acceptedAt: '2026-11-27T10:00:05Z', deadlineAt: '2099-01-01T00:00:00Z' }));
    return { status: 202, json: { success: true, data: { requestId: 'rq-new', status: 'queued', runnerLabel: 'prod', region: 'us-east-1', reused: false } } };
  });

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  await expect(dialog.getByText('Ready to submit')).toBeVisible();
  const deployWith = dialog.getByTestId('deploy-with');
  await expect(deployWith.getByTestId('deploy-with-runner')).toHaveText('prod (us-east-1)');
  expect(api.call('GET /api/pipelines/deploy-targets').query.get('project')).toBe('web');
  await dialog.getByRole('button', { name: 'Create and deploy' }).click();

  await expect.poll(() => api.calls('POST /api/pipelines').length).toBe(1);
  expect(api.call('POST /api/pipelines').json).toMatchObject({ project: 'web', organization: 'acme' });

  // ONE step-up: the deploy's own.
  const stepUp = page.getByRole('dialog', { name: 'Deploy to prod (us-east-1)?' });
  await expect(stepUp).toBeVisible();
  await stepUp.getByPlaceholder('Password').fill('correct horse battery');
  await stepUp.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => api.calls(`POST ${srv.path}/deploys`).length).toBe(1);
  const start = api.call(`POST ${srv.path}/deploys`);
  expect(start.json).toEqual({ runnerId: RUNNER_PROD, region: 'us-east-1' });
  expect(start.headers['x-step-up-token']).toBe('su-deploy');

  // Progress in place, then deployed and registered.
  const created = page.getByRole('dialog', { name: 'Pipeline created' });
  const deploying = created.getByRole('region', { name: 'Deploying it' });
  await expect(deploying.getByTestId('deploy-progress')).toBeVisible();
  srv.deploys.set('rq-new', deploy({ requestId: 'rq-new', status: 'deployed', stage: 'done', acceptedAt: '2026-11-27T10:00:05Z', finishedAt: '2026-11-27T10:04:00Z' }));
  await expect(deploying.getByText('Deployed to prod (us-east-1).')).toBeVisible({ timeout: 30_000 });
  await expect(deploying.getByText(/deployed and registered/)).toBeVisible();
  expect(api.calls('POST /api/auth/step-up')).toHaveLength(1);
  expect(api.pageErrors).toEqual([]);
});
