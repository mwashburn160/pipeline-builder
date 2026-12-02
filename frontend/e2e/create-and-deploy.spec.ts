// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generate → Create and deploy → registered, from the dashboard's Generate,
 * against the stubbed backend: the review asks for the Source connection (a
 * Git URL draft is always a CodeConnections source), shows the analyzed Branch,
 * and the automatic Check validates the draft as it will be created (and holds
 * Create until the connection is there); the generated draft's "Deploy with" resolves to
 * the org's only deploy-capable runner (read-only); Create and deploy creates
 * the pipeline, asks ONCE to confirm it's you, starts the deploy on that runner
 * (the step-up token, runner and region on the start), follows it in place and
 * reports it deployed and registered.
 */

import { test, expect } from '@playwright/test';
import { fakeJwt, OWNER, signedInPage } from './support/backend';
import { PIPELINE_ID, RUNNER_PROD, TARGETS, deploy, stubDeployablePipeline } from './support/fixtures/deploys';

const GENERATED = {
  project: 'web', organization: 'acme',
  synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } },
};
const CONNECTION = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333';
const PROD = TARGETS.runners.find((r) => r.id === RUNNER_PROD)!;
const ok = (data: unknown) => ({ json: { success: true, data } });

test('generate from Git, create and deploy, and the pipeline ends deployed and registered', async ({ page }) => {
  // An org with AI generation (the Generate flow's entitlement).
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  // A two-factor session (`aal: 2`): deploying needs one, so "Deploy with" offers a runner only then.
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  // The generation stream (Server-Sent Events): the repo analysis, then the draft.
  await page.route('**/api/pipelines/generate/from-url/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: [
      { type: 'analyzing' },
      { type: 'analyzed', data: { repo: 'web', owner: 'acme', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: true, filesRead: ['package.json'], projectType: 'nodejs', packageManager: 'pnpm', languages: { TypeScript: 100 }, frameworks: [], hasDockerfile: false, hasCdkJson: false, description: '' } },
      { type: 'done', data: { props: GENERATED, description: 'Ships the web app', keywords: ['web'] } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  // "Deploy with" for the draft (not created yet): one runner can deploy it.
  api.on('GET /api/pipelines/deploy-targets', ok({ ...TARGETS, runners: [PROD], preferred: { runnerId: RUNNER_PROD, region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null, pipelineName: 'acme-web-pipeline' }));
  // The automatic Check: refused while the source has no connection, clean once it does.
  api.on('POST /api/pipelines/validate', (req) => {
    const connection = (req.json as { props?: { synth?: { source?: { options?: { connectionArn?: string } } } } }).props?.synth?.source?.options?.connectionArn;
    return ok(connection
      ? { valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } }
      : { valid: false, problems: [{ stage: 'source', message: 'Choose a source connection: a codestar source needs connectionArn.', details: { code: 'PIPELINE_SOURCE_INVALID', field: 'synth.source.options.connectionArn' } }], warnings: [], slot: { taken: false } });
  });
  api.on('POST /api/pipelines', { status: 201, json: { success: true, data: { inserted: true, pipeline: { id: PIPELINE_ID } } } });

  // The created pipeline's deploy: queued → deploying → deployed (registered by the deploy job).
  const srv = stubDeployablePipeline(api);
  api.on(`GET ${srv.path}/deploy-targets`, ok({ ...TARGETS, runners: [PROD], preferred: { runnerId: RUNNER_PROD, region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null }));
  srv.poll('rq-new');
  api.on(`POST ${srv.path}/deploys`, () => {
    srv.deploys.set('rq-new', deploy({ requestId: 'rq-new', status: 'deploying', stage: 'synthesizing', acceptedAt: '2026-11-27T10:00:05Z', deadlineAt: '2099-01-01T00:00:00Z' }));
    return { status: 202, json: { success: true, data: { requestId: 'rq-new', status: 'queued', runnerLabel: 'prod', region: 'us-east-1', reused: false } } };
  });

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });
  // The review: the analyzed branch, the files read, and the source connection it needs.
  await expect(dialog.getByLabel('Branch')).toHaveValue('main');
  await expect(dialog.getByText('Read: package.json')).toBeVisible();
  await expect(dialog.getByRole('switch', { name: 'Run on push' })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByText('1 problem to fix before creating')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create only' })).toBeDisabled();
  await dialog.getByLabel(/Source connection/).fill(CONNECTION);
  await expect(dialog.getByText('Ready to create')).toBeVisible();
  expect(api.calls('POST /api/pipelines/validate').at(-1)!.json).toMatchObject({
    project: 'web', props: { synth: { source: { type: 'codestar', options: { connectionArn: CONNECTION, branch: 'main', trigger: 'AUTO' } } } },
  });
  const deployWith = dialog.getByTestId('deploy-with');
  await expect(deployWith.getByTestId('deploy-with-runner')).toHaveText('prod (us-east-1)');
  expect(api.call('GET /api/pipelines/deploy-targets').query.get('project')).toBe('web');
  // Create and deploy sits in the create split button's ▾ menu; Create only is its main action.
  await dialog.getByRole('button', { name: 'More create options' }).click();
  await dialog.getByRole('menuitem', { name: 'Create and deploy' }).click();

  await expect.poll(() => api.calls('POST /api/pipelines').length).toBe(1);
  expect(api.call('POST /api/pipelines').json).toMatchObject({
    project: 'web', organization: 'acme',
    props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO', connectionArn: CONNECTION } } } },
  });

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
  // The heading follows the deploy: the same section now reads "Deployed", with a link to the runs.
  const deployed = created.getByRole('region', { name: 'Deployed' });
  await expect(deployed.getByText('Deployed to prod (us-east-1).')).toBeVisible({ timeout: 30_000 });
  await expect(deployed.getByText(/deployed and registered/)).toBeVisible();
  await expect(deployed.getByRole('link', { name: /See its runs/ })).toHaveAttribute('href', `/dashboard/pipelines/${PIPELINE_ID}?tab=runs`);
  expect(api.calls('POST /api/auth/step-up')).toHaveLength(1);
  expect(api.pageErrors).toEqual([]);
});
