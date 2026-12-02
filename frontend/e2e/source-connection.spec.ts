// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Source connection picker against the stubbed backend:
 *  - the create review lists the deploy account's connections for the "Deploy
 *    with" runner and region, chooses the only usable one, links a pending one
 *    to its console page, names the whole deploy above the buttons, and creates
 *    with the chosen connection;
 *  - the edit page reads the stored pipeline's options, and choosing the stored
 *    GitHub token switches the source to GitHub.
 */

import { test, expect } from '@playwright/test';
import { fakeJwt, OWNER, signedInPage } from './support/backend';
import { PIPELINE, PIPELINE_ID, RUNNER_PROD, TARGETS, stubDeployablePipeline } from './support/fixtures/deploys';

const ok = (data: unknown) => ({ json: { success: true, data } });
const ACCOUNT = '123456789012';
const CONNECTION = `arn:aws:codeconnections:us-east-1:${ACCOUNT}:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333`;
const PENDING = `arn:aws:codeconnections:us-east-1:${ACCOUNT}:connection/9f8e7d6c-aaaa-bbbb-cccc-444455556666`;
const PROD = TARGETS.runners.find((r) => r.id === RUNNER_PROD)!;
const OPTIONS = {
  available: true, runnerId: RUNNER_PROD, region: 'us-east-1', runnerAccountId: ACCOUNT, truncated: false, lastUsedConnectionArn: null,
  connections: [
    { arn: CONNECTION, name: 'acme-github', providerType: 'GitHub', status: 'AVAILABLE' },
    { arn: PENDING, name: 'acme-new', providerType: 'GitHub', status: 'PENDING' },
  ],
  githubToken: null,
};
const VALID = { valid: true, problems: [], warnings: [], slot: { taken: false }, preview: { stages: [], plugins: [], iam: { roleType: 'default', callerSupplied: false } } };

test('the create review picks the account\'s connection, names the deploy, and creates with it', async ({ page }) => {
  const api = await signedInPage(page, { ...OWNER, features: ['ai_generation'] });
  api.on('POST /api/auth/refresh', ok({ accessToken: fakeJwt({ aal: 2 }), expiresIn: 3600 }));
  api.on('GET /api/pipelines/identity', ok({ organization: 'acme' }));
  api.on('GET /api/pipelines/providers', ok({ providers: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude', name: 'Claude' }] }] }));
  api.on('GET /api/organization/ai-config', ok({ aiEnabled: true, providers: { anthropic: { configured: true } } }));
  await page.route('**/api/pipelines/generate/from-url/stream', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: [
      { type: 'analyzed', data: { repo: 'web', owner: 'acme', provider: 'github', defaultBranch: 'main', branch: 'main', subdirectory: '', inspected: true, filesRead: ['package.json'], projectType: 'nodejs', packageManager: 'pnpm', languages: { TypeScript: 100 }, frameworks: [], hasDockerfile: false, hasCdkJson: false, description: '' } },
      { type: 'done', data: { props: { project: 'web', organization: 'acme', synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO' } }, plugin: { name: 'cdk-synth' } } }, description: 'Ships the web app', keywords: [] } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
  }));
  api.on('GET /api/pipelines/deploy-targets', ok({ ...TARGETS, runners: [PROD], preferred: { runnerId: RUNNER_PROD, region: 'us-east-1', via: 'only_usable' }, defaultSkipped: null, pipelineName: 'acme-web-pipeline' }));
  api.on('GET /api/pipelines/source-options', ok(OPTIONS));
  api.on('POST /api/pipelines/validate', ok(VALID));
  api.on('POST /api/pipelines', { status: 201, json: { success: true, data: { inserted: true, pipeline: { id: PIPELINE_ID } } } });
  stubDeployablePipeline(api);

  await page.goto('/dashboard');
  await page.getByPlaceholder('https://github.com/owner/repo').fill('https://github.com/acme/web');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create pipeline' });

  // The only usable connection is chosen; the pending one can't be, and links to its console page.
  const source = dialog.getByRole('combobox', { name: /Source connection/ });
  await expect(source).toHaveValue(CONNECTION);
  await expect(dialog.getByRole('option', { name: /acme-new .*handshake not finished/ })).toBeDisabled();
  await expect(dialog.getByRole('link', { name: /finish it in the AWS console/ }))
    .toHaveAttribute('href', `https://us-east-1.console.aws.amazon.com/codesuite/settings/${ACCOUNT}/us-east-1/codestar-connections/connections/9f8e7d6c-aaaa-bbbb-cccc-444455556666?region=us-east-1`);
  // No token stored: the command that stores one for this owner.
  await expect(dialog.getByTestId('github-token-store')).toContainText('pipeline-manager infra store-github-token --region us-east-1 --owner acme');
  // Listed again once "Deploy with" settles, for its runner and region.
  await expect.poll(() => Object.fromEntries(api.calls('GET /api/pipelines/source-options').at(-1)!.query))
    .toEqual({ gitUrl: 'https://github.com/acme/web', runnerId: RUNNER_PROD, region: 'us-east-1' });

  await expect(dialog.getByTestId('deploy-summary'))
    .toHaveText('Deploys to us-east-1 through prod, reading GitHub through connection acme-github.');

  await dialog.getByRole('button', { name: 'Create only' }).click();
  await expect.poll(() => api.calls('POST /api/pipelines').length).toBe(1);
  expect(api.call('POST /api/pipelines').json).toMatchObject({
    props: { synth: { source: { type: 'codestar', options: { repo: 'acme/web', connectionArn: CONNECTION } } } },
  });
  expect(api.pageErrors).toEqual([]);
});

test('the edit page reads the stored pipeline\'s options; the stored GitHub token switches the source to GitHub', async ({ page }) => {
  const api = await signedInPage(page);
  stubDeployablePipeline(api);
  const stored = {
    ...PIPELINE,
    props: { project: 'web', organization: 'acme', synth: { source: { type: 'codestar', options: { repo: 'acme/web', branch: 'main', trigger: 'AUTO', connectionArn: CONNECTION } }, plugin: { name: 'cdk-synth' } } },
  };
  api.on(`GET /api/pipelines/${PIPELINE_ID}`, ok({ pipeline: stored, registration: { registered: false, hasEvents: false, lastDeployed: null, stackName: null, region: null } }));
  api.on(`GET /api/pipelines/${PIPELINE_ID}/source-options`, ok({
    ...OPTIONS, githubToken: { secretName: 'pipeline-builder/org-1/github-token', scope: 'org', lastChangedDate: '2026-11-01T12:00:00Z' },
  }));

  await page.goto(`/dashboard/pipelines/${PIPELINE_ID}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Next' }) });
  await dialog.getByRole('button', { name: 'Next' }).click();

  const source = dialog.getByRole('combobox', { name: /Source connection/ });
  await expect(source).toHaveValue(CONNECTION);
  expect(Object.fromEntries(api.call(`GET /api/pipelines/${PIPELINE_ID}/source-options`).query)).toEqual({ gitUrl: 'https://github.com/acme/web' });
  await source.selectOption({ label: 'Stored GitHub token (organization default)' });
  await expect(dialog.getByLabel('Source type')).toHaveValue('github');
  await expect(dialog.getByLabel('Repository *')).toHaveValue('acme/web');
  await expect(dialog.getByLabel('Token (PAT)')).toHaveValue('');
  expect(api.pageErrors).toEqual([]);
});
