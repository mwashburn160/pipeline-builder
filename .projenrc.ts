// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @stylistic/max-len */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { Eslint, NodePackageManager, NpmAccess, UpdateSnapshot } from 'projen/lib/javascript';
import { TextFile } from 'projen';
import { TypeScriptProject } from 'projen/lib/typescript';
import { TS_JEST_DEP, TS_NATIVE_DEP } from './projenrc/shared-config';
import { pnpmWorkspaceYamlOptions, setWorkspacePackages } from './projenrc/pnpm';
import { VscodeSettings } from './projenrc/vscode';
import { Nx } from './projenrc/nx';
import { PLAYWRIGHT_VERSION, Workflow } from './projenrc/workflow';
import { ManagerProject } from './projenrc/manager';
import { FrontEndProject } from './projenrc/frontend';
import { FunctionProject } from './projenrc/function';
import { PackageProject } from './projenrc/package';

// =============================================================================
// Version Constants
// =============================================================================

const branch = 'main';
const pnpmVersion = '12.25.1';
const constructsVersion = '10.8.1';
// The `constructs` range pipeline-core declares as a PEER dep. Kept equal to
// aws-cdk-lib's own `constructs` peer range so a consumer that satisfies
// aws-cdk-lib always satisfies pipeline-core too  no second copy can appear.
const constructsPeerRange = '10.5.0';
// TypeScript 7 (native Go compiler) via the dual-package pattern. `typescript@7`
// is ESM-only and its package root exports ONLY `{ version, versionMajorMinor }`
// (lib/version.cjs) — the classic JS compiler API is gone, replaced by the
// separate `./sync`, `./async` and `./ast` entry points (7.0 shipped these under
// an `./unstable/` prefix; 7.1 promoted them to the package root). Every tool here that drives the
// compiler programmatically needs the classic API: ts-jest's ConfigSet
// (peer `typescript: ">=4.3 <7"`), `@typescript-eslint/parser` (peer
// `typescript: ">=4.8.4 <6.1.0"`), and this very file (`ts.isInterfaceDeclaration`
// & co. in the barrel drift-check below). So `typescript` is aliased to Microsoft's
// own compat package `@typescript/typescript6` (main: lib/typescript.js — the
// classic API) and the real TS7 compiler is installed alongside as
// `@typescript/native` (see the shared devDeps), which is what `tsc` runs.
// This is not a stopgap for a lagging tool: it is how TS 7 is consumed until the
// ecosystem moves to the `unstable` API.
//
// The native compiler tracks the 7.1 BETA (`TS_NATIVE_DEP`), pinned exactly. The
// compat alias below stays on 6.x: it exists to serve the classic API to ts-jest
// and typescript-eslint, whose peer ranges cap below 7 — moving it in step with
// the compiler would defeat the split.
const typescriptVersion = 'npm:@typescript/typescript6@^6.0.2';
const cdkVersion = '2.278.0';
// The AWS SDK v3 clients, as ONE constant. These used to be hardcoded at every
// call site (15 of them), which is why they drifted behind the rest of the
// toolchain: a bump meant finding every copy.
const awsSdkVersion = '3.1183.0';
const expressVersion = '5.3.0';
// @stylistic/eslint-plugin, the current major, for every project with ESLint
// (projen's Eslint component would otherwise pin ^2).
const stylisticDep = '@stylistic/eslint-plugin@6.0.1';

// jest version, applied to every project. There is no `@types/jest` ceiling to
// work around here: every package is ESM and imports its test globals from
// `@jest/globals`, which is self-typed, so nothing depends on `@types/jest` and
// projen never has to pin it. See `configureEsmJest` in projenrc/shared-config.ts.
const jestVersion = '30.5.2';

// @types/node for EVERY project — ONE constant, tracking the runtime.
//
// Now ^26 across the board, because the fleet is finally uniform: the container
// images run node `nodeRuntimeVersion` (26.14, LTS Lithium) and AWS Lambda runs `nodejs26.x`.
//
// That Lambda runtime is a PUBLIC PREVIEW one (announced 2026-08). AWS does not
// cover preview runtimes under the Lambda SLA or Support plans and advises
// against production workloads on them; Lambda will not GA Node.js 26 until it
// reaches Active LTS. The identifier does not change at GA, so nothing here has
// to move again when that happens.
//
// This constant held at ^24 while Lambda was on nodejs24.x, and the reason is
// worth keeping: it had once been pinned separately at 26.x in nine places, so
// the type-checker accepted Node 26 APIs that crashed on the Node 24 the Lambda
// actually ran. The rule that prevents a repeat is not "use 24" — it is that
// this constant must never be AHEAD of the oldest runtime in the fleet. If the
// Lambda is ever rolled back to nodejs24.x, this comes back to ^24 with it.
const typesNode = '@types/node@^26';

// Node, as TWO constants with one rule (held by test/deploy-contracts:
// node-version-contract + toolchain-drift-contract):
//
// - `minNodeVersion` is the engines FLOOR, and it is a MAJOR.MINOR rule:
//   `>= 26.14.0`, so ANY 26.14 patch is accepted. It is made binding by
//   `engine-strict=true` (.npmrc: pnpm install refuses an older Node), stated
//   for version managers in `.nvmrc` / `.node-version` (the bare MAJOR.MINOR,
//   so they pick the newest patch of the line), and checked again by
//   jest-env-guard.js, which reads `.nvmrc`.
// - `nodeRuntimeVersion` is the EXACT Node the images ship and CI tests on. It
//   must sit on the floor's MAJOR.MINOR line and never below it.
const nodeRuntimeVersion = '26.14.0';

// Internal package versions  `workspace:*` so pnpm always resolves from
// the local workspace. Using a pinned npm version causes pnpm to install
// the published package from the registry, which means schema/API changes
// in one workspace package don't propagate to its consumers in CI until
// after a release. nx release rewrites these to a concrete version at
// publish time, so consumers on npm still get an exact version.
const ws = 'workspace:*';
const pkg = {
  aiCore: ws,
  apiCore: ws,
  apiServer: ws,
  pipelineData: ws,
  pipelineCore: ws,
  pipelineEvents: ws
};

// =============================================================================
// Root Project
// =============================================================================

const root = new TypeScriptProject({
  name: 'root',
  defaultReleaseBranch: branch,
  projenVersion: '0.105.19',
  // The FLOOR: `engines.node` for every package (`>= 26.14.0`, i.e. any 26.14
  // patch). The whole fleet is on node 26 now — images on `nodeRuntimeVersion`,
  // Lambda on the nodejs26.x preview — so the floor moves with it. It tracks the
  // OLDEST runtime, not the newest; see `typesNode` and `nodeRuntimeVersion`.
  minNodeVersion: '26.14.0',
  minMajorVersion: 4,
  packageManager: NodePackageManager.PNPM,
  // projen emits pnpm-workspace.yaml itself; our workspace settings (package
  // paths + the pnpm install policy) go through it. See projenrc/pnpm.ts.
  pnpmOptions: { workspaceYamlOptions: pnpmWorkspaceYamlOptions },
  projenCommand: 'pnpm dlx projen',
  depsUpgradeOptions: { workflow: false },
  depsUpgrade: true,
  typescriptVersion: typescriptVersion,
  gitignore: ['.DS_Store', '.nx', '.lock', '.next', '.vscode', 'dist', 'test-reports', 'db-data', 'pgadmin-data', 'registry-data', '.aws-sam', 'deploy/**/.env', 'image.tar', '.image-hash', 'plugin.zip', '.docker-build/',
    // A stray clone of THIS repo lived here and was committed as a GITLINK (mode
    // 160000) with no .gitmodules to match it, so every
    // `git submodule update --init --recursive` died with
    //   fatal: No url found for submodule path 'deploy/pipeline-builder' in .gitmodules
    // which is what broke the pages-build-deployment workflow. The gitlink is gone;
    // this keeps a local clone left in that directory from ever being committed again.
    'deploy/pipeline-builder/'],
  licensed: true,
  projenrcTs: true,
  jest: false,
  eslint: false,
  buildWorkflow: false,
  release: false,
  sampleCode: false,
  srcdir: 'projenrc',
  devDeps: [
    '@swc-node/core@1.15.0',
    '@swc-node/register@1.12.1',
    `constructs@${constructsVersion}`,
    'npm-check-updates@23.1.1',
    // The root's own `compile` task runs `tsc --build`, and `typescript` here is
    // the TS6 compat alias, which ships `tsc6`, not `tsc`. Every package gets the
    // TS7 compiler (and its `tsc`) via TS_NATIVE_DEP; the root needs it too or
    // `pnpm build` dies with "tsc: command not found".
    TS_NATIVE_DEP,
  ],
});
root.addScripts({ 'npm-check': 'npx npm-check-updates' });
// projen's own pull-request-lint workflow refers to its action by TAG
// (projen >= 0.105); every workflow here pins actions to a commit SHA
// (test/deploy-contracts hardening-contract), so pin it: v6.1.4.
root.github?.actions.set('amannn/action-semantic-pull-request', 'amannn/action-semantic-pull-request@66e72920af32222769c386d81f89656ebcb6d6d5');

// Keep the `packageManager` field and `devEngines.packageManager` in lockstep on
// the pinned workspace pnpm version. projen defaults `packageManager` to its
// bundled pnpm (10.x) and emits a `>=10` devEngines range, so the two "differ"
// and pnpm warns + ignores `packageManager`. Pin both to `pnpmVersion`.
root.package.addField('packageManager', `pnpm@${pnpmVersion}`);
root.package.addField('devEngines', { packageManager: { name: 'pnpm', version: pnpmVersion, onFail: 'ignore' } });

// The workspace root (`root@0.0.0`) is a container, never an npm package. Mark it
// private so `pnpm publish` (which falls back to the CWD package when no --filter
// matches) can never try to publish it — the E403 the release workflow hit.
root.package.addField('private', true);

// All internal packages publish to npmjs.org under @pipeline-builder scope
root.npmrc.addConfig('@pipeline-builder:registry', 'https://registry.npmjs.org/');

// Run pnpm workspace recursive operations (install, build, test) one at a
// time. Higher concurrency overlaps docker buildx, registry pushes, and
// per-tier buildkitd warmup in ways that race on shared resources (the same
// Redis DB, the local docker daemon, the same per-org KMS keys); serializing
// trades wall-clock for reliability.
root.npmrc.addConfig('workspace-concurrency', '1');
// Make `engines.node` (the `minNodeVersion` floor) binding: without this pnpm
// only WARNS on an older Node and installs anyway.
root.npmrc.addConfig('engine-strict', 'true');
// Nested lockfiles never belong in the tree: this is ONE workspace with ONE
// shared lockfile at the root, and CI's `--frozen-lockfile` install reads only
// that one. A `pnpm install` run inside a package without the workspace in view
// writes its own, which then drifts silently (packages/api-core carried one from
// the initial commit). test/deploy-contracts lockfile-contract holds this.
root.gitignore.exclude('/*/pnpm-lock.yaml', '/*/*/pnpm-lock.yaml');
// Claude Code agent worktrees: local git checkouts, never committed (they land
// as gitlinks with no .gitmodules entry and break submodule checkouts). Declared
// here because .gitignore is projen-generated — a hand edit is lost on synth.
root.gitignore.exclude('.claude/worktrees/');
// The floor for version managers (nvm, fnm, asdf): the bare MAJOR.MINOR of
// `minNodeVersion`, so they install the newest patch of the line.
const nodeMajorMinor = root.minNodeVersion!.split('.').slice(0, 2).join('.');
for (const file of ['.nvmrc', '.node-version']) {
  new TextFile(root, file, { lines: [nodeMajorMinor, ''] });
}
// NOTE: pnpm's `verifyDepsBeforeRun` is disabled in pnpm-workspace.yaml
// (projenrc/pnpm.ts) — `.npmrc` is not consulted for it.

// =============================================================================
// Shared Defaults & Helpers
// =============================================================================

const baseDefaults = {
  defaultReleaseBranch: branch,
  packageManager: root.package.packageManager,
  projenCommand: root.projenCommand,
  minNodeVersion: root.minNodeVersion,
  typescriptVersion,
  // Inherited by every subproject; see the `jestVersion` declaration above
  // for the trap this closes. Per-project `jestOptions` overrides must spread
  // this in or they lose the pin.
  //
  // `UpdateSnapshot.NEVER`: `test` runs `jest --ci` — a snapshot that no longer
  // matches FAILS instead of being silently rewritten (projen's default passes
  // `--updateSnapshot`, which made every snapshot assertion in CI a no-op).
  // Refresh snapshots deliberately with the generated `test:update` task.
  jestOptions: { jestVersion, updateSnapshot: UpdateSnapshot.NEVER },
};

/** esbuild command that bundles a Lambda entry into one self-contained ESM file
 *  (the Lambda Node runtime provides `@aws-sdk/*`). */
const LAMBDA_BUNDLE = (entry: string, outfile: string): string =>
  `esbuild ${entry} --bundle --platform=node --format=esm --target=node26 --external:@aws-sdk/* --log-level=warning --outfile=${outfile}`;

const pkgDefaults = {
...baseDefaults,
  repository: 'git+https://github.com/Pipeline-Builder-Holdings/pipeline-builder.git',
  releaseToNpm: false,
  npmAccess: NpmAccess.RESTRICTED,
};

/**
 * Selectors for a hand-written object-literal module factory:
 * `jest.unstable_mockModule('<pkg>', () => ({ … }))` and the block form
 * `() => { …; return { … }; }`. `unstable_mockModule` replaces the WHOLE
 * namespace, so any export the literal forgot linked as `undefined` (or failed
 * outright with "does not provide an export named X") the moment production code
 * reached for it — the api-core, api-server, pipeline-data and pipeline-core
 * literals all broke the build this way. `specifierMatch` is an esquery
 * attribute test on the specifier (`='drizzle-orm'` or a `=/regex/`).
 *
 * Deliberately narrow: only the LITERAL factory is matched, so
 * `() => drizzleMock({ … })`, `() => apiCoreMock({ … })` and
 * `() => stubModule('@pipeline-builder/x', { … })` (and any other
 * factory-call form) pass.
 */
const inlineModuleMockSelectors = (specifierMatch: string) => {
  const call = `CallExpression[callee.property.name='unstable_mockModule'][arguments.0.value${specifierMatch}]`;
  return [
    `${call} > ArrowFunctionExpression[body.type='ObjectExpression']`,
    `${call} > ArrowFunctionExpression > BlockStatement > ReturnStatement[argument.type='ObjectExpression']`,
  ];
};

/** The restricted-syntax entries banning an inline literal mock of the matched specifier(s). */
const noInlineModuleMock = (specifierMatch: string, what: string, useInstead: string) =>
  inlineModuleMockSelectors(specifierMatch).map((selector) => ({
    selector,
    message: `Don't hand-roll the ${what} module mock: it replaces the whole namespace, so any export it omits links as undefined and breaks the moment production code reaches for it. ${useInstead} (see docs/testing.md).`,
  }));

/**
 * BANNED: inline literal mocks of `drizzle-orm` and of EVERY
 * `@pipeline-builder/*` module. api-core has its per-project `apiCoreMock`
 * (the real module spread, plus defaults); every other workspace package —
 * including the framework/DB boundaries (api-server, pipeline-data) a unit test
 * legitimately replaces wholesale — goes through `stubModule(specifier, { … })`,
 * which returns EVERY export in the package's build-time manifest
 * (lib/testing/exports.json) as a loud stub unless overridden. That keeps the
 * wholesale replacement those suites need without dragging in the real
 * Express/Postgres wiring, and without the literal's drift. (`\x2f` is `/`:
 * esquery's regex literal cannot contain a bare slash.)
 */
const restrictedModuleMocks = [
  ...noInlineModuleMock("='drizzle-orm'", "'drizzle-orm'", "Use drizzleMock({ … }) from '@pipeline-builder/api-core/testing'"),
  ...noInlineModuleMock("='@pipeline-builder/api-core'", "'@pipeline-builder/api-core'", "Use your project's apiCoreMock({ … }) from test/helpers/mock-api-core.ts"),
  ...noInlineModuleMock(
    '=/^@pipeline-builder\\x2f(?!api-core$)/',
    "'@pipeline-builder/*'",
    "Use stubModule('<specifier>', { … }) from '@pipeline-builder/api-core/testing' — it stubs every export in the package's lib/testing/exports.json",
  ),
];

/**
 * api-core's test helpers are their own package entry,
 * `@pipeline-builder/api-core/testing`. The built files still sit under
 * `lib/testing/` (and the workspace-only test mapping can reach lib/), so ban
 * reaching them that way — one import path, not two.
 */
const restrictedImports = {
  patterns: [{
    group: ['@pipeline-builder/api-core/lib/testing', '@pipeline-builder/api-core/lib/testing/*'],
    message: "Import test helpers from '@pipeline-builder/api-core/testing' (its own package entry), not the built lib/testing path.",
  }],
};

/**
 * One set of field names for a logged failure. The stored log line is the
 * service's whole JSON record and the log view leads with `error` / `status` /
 * `code` / `requestId`, so a reason logged as `err:` or `errorMessage:` is one
 * nobody finds. Logger calls use `...logFields.failure(err, { status, code })`
 * (api-core). Matches the metadata object of `<x>.info|warn|error|debug(msg, {…})`
 * on any receiver named `logger`/`log`.
 */
const STRAY_FAILURE_KEYS = 'err|errorMessage|errMsg|errorMsg|exception|errorText';
const restrictedLogFields = [{
  selector: `CallExpression[callee.property.name=/^(info|warn|error|debug)$/][callee.object.name=/^(logger|log)$/] > ObjectExpression > Property[key.name=/^(${STRAY_FAILURE_KEYS})$/]`,
  message: "Log a failure as `...logFields.failure(err, { status, code })` from '@pipeline-builder/api-core' — the field is `error`, which the log view shows first; `err`/`errorMessage` are not filtered on.",
}];

const rules: Record<string, unknown> = {
  '@stylistic/max-len': 'off',
  'import/no-extraneous-dependencies': 'off',
  '@typescript-eslint/member-ordering': 'off',
  'no-restricted-syntax': ['error', ...restrictedModuleMocks, ...restrictedLogFields],
  'no-restricted-imports': ['error', restrictedImports],
};

// Shared npm keywords applied to every @pipeline-builder/* package. Ordered by
// search intent, and the order IS the positioning: what the platform is (a
// software factory / DevSecOps environment), then the supply-chain controls that
// make it secure, then the delivery pipelines it produces, the AWS stack beneath
// them, and the governance that lets one installation run many factories. CI/CD
// terms are kept but deliberately NOT first — they describe one component, and
// leading with them is what made this read as another pipeline tool.
const keywords = [
  // Category & positioning (highest-intent search terms)
  'software-factory', 'devsecops', 'secure-software-delivery', 'software-supply-chain',
  'platform-engineering', 'internal-developer-platform',
  // Supply-chain security — the controls that make the factory "secure".
  // Each is a shipped capability: cosign signing, SBOM generation, grype/trivy gates.
  'sbom', 'supply-chain-security', 'sigstore', 'cosign', 'vulnerability-scanning',
  // The delivery pipelines it produces
  'ci-cd', 'cicd', 'continuous-delivery', 'devops', 'self-service',
  'pipeline', 'pipeline-as-code', 'infrastructure-as-code',
  // AWS CodePipeline / CDK stack it generates
  'aws', 'aws-cdk', 'cdk', 'codepipeline', 'codebuild', 'cloudformation',
  // Governance & multi-tenancy (what makes running MANY factories practical)
  'compliance', 'policy-as-code', 'governance', 'golden-paths', 'multi-tenant', 'rbac', 'audit-trail',
  // AI pipeline generation
  'ai', 'ai-pipeline-generation', 'bedrock',
  // Plugin catalog & containerized builds
  'plugins', 'plugin-marketplace', 'containerized',
];
const homepage = 'https://docs.pipeline-builder.io/';
const bugs = { url: 'https://github.com/Pipeline-Builder-Holdings/pipeline-builder/issues' };

/**
 * Apply the common npm metadata (keywords, homepage, bugs, license) to a
 * projen package.
 *
 * Pass `{ private: true }` to mark the package as workspace-only  adds
 * `"private": true` to package.json so `pnpm publish` skips it regardless
 * of how filters resolved. Use for packages that consumers depend on via
 * the workspace but should never appear on the npm registry (e.g. internal
 * SDK wrappers, build-time-only helpers).
 */
function addPackageMetadata(  p: { package: { addField: (k: string, v: unknown) => void } },
  description: string,
  opts: { private?: boolean } = {},
) {
  p.package.addField('description', description);
  p.package.addField('keywords', keywords);
  p.package.addField('homepage', homepage);
  p.package.addField('bugs', bugs);
  if (opts.private) p.package.addField('private', true);
}

// Per-image package descriptions surfaced on the registry (GHCR) package page.
// SINGLE source of truth: emitted as the index-level org.opencontainers.image.description
// annotation in docker:publish (below). A Dockerfile LABEL only sets the per-arch image
// config, which GHCR doesn't surface for a manifest list, so those were removed. Keyed by
// project name.
const IMAGE_DESCRIPTIONS: Record<string, string> = {
  platform: 'Pipeline Builder platform service — authentication, organizations, users, and admin APIs.',
  frontend: 'Pipeline Builder web UI.',
  quota: 'Pipeline Builder quota service — per-org usage quotas and metering.',
  billing: 'Pipeline Builder billing service — subscriptions, usage metering, and Stripe/marketplace billing.',
  plugin: 'Pipeline Builder plugin service — plugin upload, BuildKit image builds, and registry publishing.',
  pipeline: 'Pipeline Builder pipeline service — pipeline CRUD and CDK pipeline synthesis.',
  message: 'Pipeline Builder message service — in-app notifications and messaging.',
  reporting: 'Pipeline Builder reporting service — dashboards, metrics, and reporting.',
  compliance: 'Pipeline Builder compliance service — policy rules, plugin/pipeline validation, exemptions, and scans.',
  'ops-center': 'Pipeline Builder ops-center — observability proxy, dashboards, alerting, on-call and storage/Postgres auto-scaling.',
  'image-registry': 'Pipeline Builder image-registry service — Docker registry token authorization for plugin images.',
  'ask-agent': 'Pipeline Builder ask-agent service — the documentation-grounded assistant and its proposal agent.',
};

/**
 * Give an image project its `package.json` description from the SAME map the
 * OCI annotation uses.
 *
 * The services, platform and frontend had no description at all — so `npm pkg
 * get description` was empty for eleven of the twenty projects while their
 * registry pages carried a perfectly good one. Reading both from
 * {@link IMAGE_DESCRIPTIONS} means a service is described once; writing them
 * separately is how the two would drift.
 */
function addImageDescription(project: { package: { addField: (k: string, v: unknown) => void } }, name: string): void {
  const description = IMAGE_DESCRIPTIONS[name];
  if (description) project.package.addField('description', description);
}

/**
 * Projects shipped as Docker images / published to npm. Filled as the projects
 * are defined (dockerScripts / publishToNpm) and handed to the release workflow
 * and each deploy target's services.txt, so neither keeps its own hand-written
 * list.
 */
const imageProjects: string[] = [];
const libraryProjects: string[] = [];

/** Publish a library to npm (public, in lockstep with the release). */
function publishToNpm(project: TypeScriptProject): void {
  // provenance: every publish carries a Sigstore-signed SLSA provenance
  // statement linking the tarball to the release.yml run that built it (needs
  // the job's id-token: write — already granted for npm trusted publishing).
  // Merged, not replaced: setPublicSurface may already have added `exports`.
  project.package.addField('publishConfig', {
    ...(project.package.manifest.publishConfig ?? {}),
    access: 'public', registry: 'https://registry.npmjs.org/', provenance: true,
  });
  libraryProjects.push(project.package.packageName.replace(/^@pipeline-builder\//, ''));
}

/** One `exports` target: a built entry file under lib/ (or dist/), with its declarations. */
type ExportTarget = { types: string; default: string } | string;

/** `{ types, default }` for a compiled entry `lib/<path>.js` + `lib/<path>.d.ts`. */
const entry = (libPath: string): ExportTarget => ({ types: `./${libPath}.d.ts`, default: `./${libPath}.js` });

/**
 * Declare a published package's ENTIRE public surface: its `exports` map.
 *
 * Every package lists its entry points explicitly — no `./lib/*` wildcard —
 * so a module is importable from outside the package only because it is named
 * here, and the barrel each entry points at is the allow-list beneath it. Every
 * map carries `./package.json` (api-core's `stubModule` resolves
 * `<pkg>/package.json` to find each package's lib/testing/exports.json).
 *
 * `workspaceOnly` entries resolve inside this monorepo but are dropped from the
 * PUBLISHED manifest: `pnpm publish` / `pnpm pack` apply `publishConfig.exports`
 * in place of `exports`. That is how the test-helper entries (`./testing`) stay
 * a workspace import while their files are stripped from the tarball by the
 * npmignore — the packed map never points at a file the tarball does not ship.
 *
 * Unit tests that need a package INTERNAL (to bypass a mocked barrel, or reach
 * a symbol the barrel narrows away) deep-import `@pipeline-builder/<pkg>/lib/…`;
 * that resolves only through the workspace jest moduleNameMapper and
 * test/tsconfig.json `paths` (projenrc/shared-config.ts), never through
 * `exports`. test/package-surface.test.ts enforces both halves.
 */
function setPublicSurface(project: TypeScriptProject, exportsMap: Record<string, ExportTarget>, opts: { workspaceOnly?: string[] } = {}): void {
  const full = { ...exportsMap, './package.json': './package.json' };
  project.package.addField('exports', full);
  const workspaceOnly = opts.workspaceOnly ?? [];
  if (workspaceOnly.length > 0) {
    const published = Object.fromEntries(Object.entries(full).filter(([k]) => !workspaceOnly.includes(k)));
    project.package.addField('publishConfig', { ...(project.package.manifest.publishConfig ?? {}), exports: published });
  }
}

function dockerScripts(name: string) {
  imageProjects.push(name);
  const version = '$(jq -r .version package.json)';

  // Shared build-context staging. CRITICAL: `nx run-many -t build --with-deps`
  // recompiles every workspace dep (api-core, api-server, pipeline-core,
  // pipeline-data) BEFORE `pnpm deploy` stages the self-contained tree at
  // ./.docker-build/. Without it, pnpm deploy copies whatever stale lib/ is on
  // disk and the image silently diverges from source. The Dockerfile copies
  // that tree as-is (no in-Docker npm install to drift on caret ranges). The
  // --legacy flag deep-copies workspace internal deps; --prod skips devDeps.
  // Nx caches the no-op case so unchanged builds stay fast.
  const stage = [
    // GUARD: `pnpm deploy` under the wrong pnpm major silently symlinks the
    // @pipeline-builder/* workspace deps to the SOURCE checkout instead of
    // materializing real copies in the bundle. Those absolute symlinks dangle
    // inside the container → every service CrashLoops with
    // `ERR_MODULE_NOT_FOUND: Cannot find package '@pipeline-builder/api-server'`.
    // (pnpm 11 broke this, which is why the pin sat on 10.x at the time; it is
    // now whatever `pnpmVersion` says.) Assert the active pnpm matches
    // this package's `packageManager` pin before staging so a mismatched host
    // fails loudly here instead of shipping a broken image. Reads the local
    // package.json (docker:build runs from the service dir).
    'PB_EXPECTED_PNPM=$(jq -r .packageManager package.json | sed "s/^pnpm@//")',
    'PB_ACTUAL_PNPM=$(pnpm --version)',
    '[ "$PB_EXPECTED_PNPM" = "$PB_ACTUAL_PNPM" ] || { echo "ERROR: pnpm $PB_ACTUAL_PNPM is active but package.json pins pnpm@$PB_EXPECTED_PNPM. Run: corepack prepare pnpm@$PB_EXPECTED_PNPM --activate" >&2; exit 1; }',
    `pnpm nx run-many -t build --projects=${name} --with-deps`,
    'rm -rf .docker-build',
    `pnpm deploy --filter ${name} --prod --legacy .docker-build`,
    // VALIDATE: every @pipeline-builder/* dep in the staged bundle must be a
    // REAL materialized package, not a dangling workspace symlink. `-e .../package.json`
    // follows the symlink, so an escaped/dangling link fails the build here
    // rather than at container startup. Belt-and-suspenders behind the guard.
    'for d in .docker-build/node_modules/@pipeline-builder/*; do test -e "$d/package.json" || { echo "ERROR: staged bundle dep $d is a dangling workspace symlink (wrong pnpm version staged the bundle). See the docker:build pnpm guard." >&2; exit 1; }; done',
  ];
  // Common buildx flags; each task appends the ` .` build-context path. The
  // `status=$?; rm -rf .docker-build; exit $status` tail keeps the cleanup
  // running on buildx failure while propagating buildx's real exit code (a
  // `;`-joined `rm` would otherwise mask docker errors as success).
  //
  // --pull (not --no-cache): the staged ./.docker-build tree is content-hashed
  // by buildx, so layer cache stays correct while --pull keeps the base image
  // fresh — dropping --no-cache lets the (slow, emulated) arm64 leg reuse
  // layers. --provenance=false keeps the pushed manifest a clean 2-entry list
  // (default buildx provenance adds an `unknown/unknown` attestation entry).
  const buildxCommon = `--pull --provenance=false --build-arg WORKSPACE=\${WORKSPACE:-./} --secret id=npmrc,src=$(npm get userconfig)`;
  // Registry-backed layer cache, enabled only when DOCKER_CACHE is set (CI), so
  // a local `docker:publish` doesn't fail on the GHA-only cache backend. Scoped
  // per-project so images don't collide in the shared cache.
  const cacheFlags = `\${DOCKER_CACHE:+--cache-from type=gha,scope=\${PROJECT_NAME:-${name}} --cache-to type=gha,mode=max,scope=\${PROJECT_NAME:-${name}}}`;
  const localTag = `\${PROJECT_NAME:-${name}}:${version}`;
  const registryRef = `\${REGISTRY:-ghcr.io/mwashburn160}/\${PROJECT_NAME:-${name}}:${version}`;
  const cleanup = ['status=$?', 'rm -rf .docker-build', 'exit $status'];

  // GHCR shows the package "Description" from the `org.opencontainers.image.description`
  // annotation on the pushed image INDEX (the manifest list). A Dockerfile LABEL only
  // sets the per-arch image *config*, which GHCR does NOT surface for a manifest list —
  // which is why the labelled images still read "No description provided". Emit it as an
  // index-level buildx annotation on docker:publish so the description lands on the page.
  const description = IMAGE_DESCRIPTIONS[name];
  const descAnnotation = description
    ? `--annotation "index:org.opencontainers.image.description=${description}" `
    : '';

  return {
    // --import preloads the otel bootstrap for dev parity with the Dockerfile CMD
    // (a no-op unless OTEL_TRACING_ENABLED=true). Frontend's start is vestigial (Next).
    'start': 'node --import @pipeline-builder/api-server/otel-bootstrap lib/index.js',
    // Local SINGLE-ARCH build → loads into the local docker daemon for fast dev
    // iteration (builds for the host arch). Multi-arch can't use --load (the
    // daemon has no manifest-list store); CI uses docker:publish instead.
    'docker:build': [
      ...stage,
      `docker buildx build ${buildxCommon} --load -t ${localTag} .`,
      ...cleanup,
    ].join('; '),
    'docker:tag': `docker image tag ${localTag} ${registryRef}`,
    'docker:push': `docker push ${registryRef}`,
    // MULTI-ARCH publish (CI): build a manifest list for all DOCKER_PLATFORMS and
    // push it in ONE step. --push (not --load) is mandatory — buildx assembles +
    // uploads the OCI index directly. Each non-native arch is an emulated (QEMU)
    // build leg, so CI must set up QEMU (see release.yml). Override
    // DOCKER_PLATFORMS to narrow to one arch or add more.
    'docker:publish': [
      ...stage,
      `docker buildx build ${buildxCommon} ${descAnnotation}${cacheFlags} --platform \${DOCKER_PLATFORMS:-linux/amd64,linux/arm64} -t ${registryRef} --push .`,
      ...cleanup,
    ].join('; '),
    // REAL multi-arch gate: assert the published tag is a manifest list that
    // contains BOTH amd64 and arm64. Use `--raw` (the raw index/manifest JSON,
    // lowercase keys) rather than a Go `--format` template — `{{json .Manifest.manifests}}`
    // fails to evaluate `.manifests` on the template's interface{} value. jq does
    // all the work: `(.manifests // [])` is [] for a single-arch image, so it
    // fails cleanly (exit non-zero) instead of erroring. `jq -e` exits non-zero
    // when the result is false/null. DOCKER_PLATFORMS-narrowed builds should
    // override this check.
    'docker:verify': `docker buildx imagetools inspect ${registryRef} --raw | jq -e '[(.manifests // [])[].platform.architecture] as $a | (($a | index("amd64")) and ($a | index("arm64")))'`,
  };
}

// Common deps shared by all FunctionProject API services
const commonServiceDeps = [
  `@pipeline-builder/api-core@${pkg.apiCore}`,
  `@pipeline-builder/api-server@${pkg.apiServer}`,
  `@pipeline-builder/pipeline-core@${pkg.pipelineCore}`,
  `express@${expressVersion}`,
];
const commonServiceDevDeps = [
  '@types/express@5.0.6',
  typesNode,
];

// =============================================================================
// Packages
// =============================================================================

// -- API Core --
const apiCore = new PackageProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/api-core',
  outdir: './packages/api-core',
  deps: [
    `express@${expressVersion}`,
    'jsonwebtoken@9.0.3', 'winston@3.19.0', 'zod@4.6.7',
    '@asteasolutions/zod-to-openapi@9.1.0',
    // AWS-KMS KeyProvider  bundled as a regular dep so the
    // KmsKeyProvider class can be imported without operator-side install
    // steps. Lazy-loaded at first use; envs that stick with the
    // EnvKeyProvider don't construct a KMS client.
    `@aws-sdk/client-kms@${awsSdkVersion}`,
    // NOTE: `@aws-sdk/client-sts` + `@aws-sdk/credential-providers` were removed here.
    // They were declared for a "per-org IAM role assumption helper" that does not exist in
    // this package — no assumeRole, no STSClient, no credential chain, static or lazy. The
    // one real user of the credential chain is ai-core (Bedrock's keyless auth), which
    // declares it itself.
    // Redis client for the env-based token-revocation READER
    // (createEnvRedisTokenRevocationStore). Loaded via a guarded dynamic require
    // only when a service configures REDIS_URL/REDIS_SENTINELS, so it stays optional
    // at runtime; declared here so the require resolves in every consumer.
    'ioredis@6.1.1',
    // @aws-sdk/client-s3: the shared S3/MinIO client behind the `./s3` subpath.
    `@aws-sdk/client-s3@${awsSdkVersion}`,
  ],
  devDeps: [
    '@types/express@5.0.6', '@types/jsonwebtoken@9.0.10',
    typesNode, `typescript@${typescriptVersion}`,
  ],
});
apiCore.eslint?.addRules({...rules, '@typescript-eslint/no-shadow': 'off' });
publishToNpm(apiCore);
// Entry points. The root pulls in the server graph (express, jwt, ioredis);
// `./permissions` (permission catalog + labels + picker grouping),
// `./metadata-keys` (the pipeline metadata-key catalog that also backs
// pipeline-core's `MetadataKeys`), `./feature-flags` (feature-flag catalog +
// display metadata) and `./plugin-catalog` (plugin category / catalog-field
// vocabulary) and `./ask-proposals` (the ask agent's propose/confirm contract:
// audit provenance + the org-settings allowlist) and `./ai-catalog` (the AI provider +
// model catalog the model pickers render) and `./plugin-scan` (the scan-gate
// vocabulary: which severities a deployment gates on, the gated-finding count
// and the floor — so the dashboard's badges read the SAME rule the gate does
// instead of hardcoding "Critical") and `./quota-catalog` (what each quota type
// is called and how its number renders, so the five frontend label/unit maps
// stop being five) and `./build-catalog` (what a build's class and size are
// called, what they cost in credits, which tier may ask for them, and how many
// of each an org may run at once — one keyed catalog in place of two id lists in
// wire-vocabulary.ts, two tier tables in plan-tiers.ts, and a frontend mirror
// of all four guarded by a test that parsed this package's SOURCE) and
// `./tier-limits` (the limits SHAPE and the code-default number for every tier x
// quota type, in place of a hand-synced frontend copy whose own comment said
// "keep in sync" and whose drift would have prefilled the quota-admin editor
// with numbers that are no longer the product's) and `./wire-vocabulary` (the
// closed string vocabularies that cross the wire — each tuple the frontend's
// keyed label catalogs derive their order and list from) and `./pipeline-runners`
// (the cross-account runner contract: error codes + metadata, statuses, actions,
// outcomes, the signed-request claims — also inlined into the runner Lambda) and
// `./pipeline-naming` (the limits a pipeline's project and names must fit, which
// the create form validates as it is typed) and `./pipeline-source` (what a
// pipeline's synth.source must be to deploy — the create review checks its
// "Source connection" with the same rule the service refuses writes by) are
// dependency-free and imported by the BROWSER — the frontend
// consumes them directly instead of keeping hand-maintained mirrors. `./testing` is the test-helper entry (src/testing):
// never part of the root barrel, and dropped from the packed package below so
// no service image ships it. `./s3` is the shared S3/MinIO client +
// bucket-ensure: deliberately OUT of the root barrel, because only the two
// blob-storage services (message attachments, plugin build contexts) need it
// and the S3 SDK is a large eager import the other services must not pay for at
// boot. There is no `./lib/*`: internals are reachable only by relative import
// inside api-core, and by unit tests through the workspace-only mapping (see
// setPublicSurface). `./testing` is workspace-only: its files are stripped from
// the tarball (it imports the @jest/globals devDependency and mints test
// tokens, neither of which belongs in a service image), so the published map
// drops it too rather than point at a file that is not there.
setPublicSurface(apiCore, {
  '.': entry('lib/index'),
  './permissions': entry('lib/types/permissions'),
  './metadata-keys': entry('lib/types/metadata-keys'),
  './feature-flags': entry('lib/types/feature-flags'),
  './plugin-catalog': entry('lib/types/plugin-catalog'),
  './ask-proposals': entry('lib/types/ask-proposals'),
  './ai-catalog': entry('lib/types/ai-catalog'),
  './plugin-scan': entry('lib/types/plugin-scan'),
  './quota-catalog': entry('lib/types/quota-catalog'),
  './build-catalog': entry('lib/types/build-catalog'),
  './usage-projection': entry('lib/types/usage-projection'),
  './tier-limits': entry('lib/types/tier-limits'),
  './wire-vocabulary': entry('lib/types/wire-vocabulary'),
  './pipeline-runners': entry('lib/types/pipeline-runners'),
  './pipeline-naming': entry('lib/types/pipeline-naming'),
  './pipeline-source': entry('lib/types/pipeline-source'),
  './testing': entry('lib/testing/index'),
  './s3': entry('lib/services/s3-client'),
  // The env readers (envInt/envBool/envStr) as a LEAF: utils/env.ts has no
  // imports, so dependency-free modules (platform's SCIM / impersonation
  // tunables) read env with the shared strictness without loading the barrel —
  // and without a suite's partial `@pipeline-builder/api-core` mock making
  // `envInt` throw.
  './env': entry('lib/utils/env'),
}, { workspaceOnly: ['./testing'] });
// The frontend's jest tsconfig resolves modules with node10, which ignores
// `exports` — typesVersions is what points it at the subpath's declarations.
apiCore.package.addField('typesVersions', {
  '*': {
    permissions: ['lib/types/permissions.d.ts'],
    'metadata-keys': ['lib/types/metadata-keys.d.ts'],
    'feature-flags': ['lib/types/feature-flags.d.ts'],
    'plugin-catalog': ['lib/types/plugin-catalog.d.ts'],
    'ask-proposals': ['lib/types/ask-proposals.d.ts'],
    'ai-catalog': ['lib/types/ai-catalog.d.ts'],
    'plugin-scan': ['lib/types/plugin-scan.d.ts'],
    'quota-catalog': ['lib/types/quota-catalog.d.ts'],
    'build-catalog': ['lib/types/build-catalog.d.ts'],
    'usage-projection': ['lib/types/usage-projection.d.ts'],
    'tier-limits': ['lib/types/tier-limits.d.ts'],
    'wire-vocabulary': ['lib/types/wire-vocabulary.d.ts'],
    'pipeline-runners': ['lib/types/pipeline-runners.d.ts'],
    'pipeline-naming': ['lib/types/pipeline-naming.d.ts'],
    'pipeline-source': ['lib/types/pipeline-source.d.ts'],
  },
});
// Test helpers are workspace-only: `pnpm deploy --prod` (every service image)
// packs by the npmignore, so this keeps lib/testing out of production.
apiCore.addPackageIgnore('/lib/testing/');
addPackageMetadata(apiCore, 'Auth, permissions, responses and quota helpers shared by every Pipeline Builder service.');

// -- Pipeline Data --
const pipelineData = new PackageProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/pipeline-data',
  outdir: './packages/pipeline-data',
  deps: [`@pipeline-builder/api-core@${pkg.apiCore}`, 'pg@8.23.1', 'drizzle-orm@0.45.4'],
  // PGlite: in-process Postgres (WASM) for the RLS integration suite, which
  // applies the real postgres-init.sql — no Docker needed in CI.
  devDeps: [typesNode, '@types/pg@8.23.1', 'drizzle-kit@0.31.11', `typescript@${typescriptVersion}`, '@electric-sql/pglite@0.6.1'],
});
pipelineData.eslint?.addRules(rules);
publishToNpm(pipelineData);
// Entry points. `./testing` (src/testing) is the REAL-database test entry: it boots
// PGlite with the shipped postgres-init.sql and installs it as the package's `db`,
// so a consumer's suite runs the production `withTenantTx` / CrudService code under
// RLS instead of a mocked transaction. Never part of the root barrel and dropped from
// the packed package (it imports the PGlite devDependency and reads the init script
// out of the repo's deploy/ tree, so it is workspace-only by construction) — the
// same arrangement as api-core's `./testing` (workspace-only: absent from the
// published map). No `./lib/*`: modules the barrel narrows away (e.g.
// `lib/database/pg-result.js`) are reachable only by unit tests, through the
// workspace-only mapping (see setPublicSurface).
setPublicSurface(pipelineData, {
  '.': entry('lib/index'),
  './testing': entry('lib/testing/index'),
}, { workspaceOnly: ['./testing'] });
pipelineData.addPackageIgnore('/lib/testing/');
addPackageMetadata(pipelineData, 'Drizzle ORM schemas and organization-scoped data access for Pipeline Builder.');

// -- Pipeline Core --
const pipelineCore = new PackageProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/pipeline-core',
  outdir: './packages/pipeline-core',
  // No pipeline-data: core only needed its plugin WIRE types (`PluginFilter`,
  // the plugin row shape), which api-core owns (`types/plugin-wire.ts`). Keeping
  // the data layer (drizzle, pg) out of core keeps it out of every service and
  // the CLI that only want core.
  deps: [
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    'axios@1.21.1',
  ],
  // `aws-cdk-lib` / `constructs` are PEER deps, not regular deps  the standard
  // shape for a published CDK construct library. As regular deps they were a
  // correctness bug: pipeline-core pinned `constructs` exactly, so any consumer
  // resolving a different 10.x (npm satisfies aws-cdk-lib's own `constructs:
  // ^10.5.0` peer by hoisting the latest) got a SECOND nested copy. A construct
  // built by core's copy then blew up when passed as scope to a construct built
  // by aws-cdk-lib's copy (`scope.node._scopes is not iterable`). As peers, core
  // never brings its own copy  it always uses the consumer's, so duplication is
  // structurally impossible rather than a matter of keeping pins in lockstep.
  // The `constructs` range deliberately MIRRORS aws-cdk-lib's own peer range, so
  // anything satisfying aws-cdk-lib necessarily satisfies core.
  peerDeps: [`constructs@^${constructsPeerRange}`, `aws-cdk-lib@^${cdkVersion}`],
  // Don't let projen auto-pin the peers as devDeps at the range minimum  we
  // build and test against the exact versions the apps ship.
  peerDependencyOptions: { pinnedDevDependency: false },
  devDeps: [
    `constructs@${constructsVersion}`, `aws-cdk-lib@${cdkVersion}`,
    typesNode, '@types/aws-lambda@8.10.164', '@types/jsonwebtoken@9.0.10',
    `@aws-sdk/client-secrets-manager@${awsSdkVersion}`,
  ],
});
pipelineCore.eslint?.addRules(rules);
publishToNpm(pipelineCore);
// Entry points. The root is free of `aws-cdk-lib` (config, domain types, template
// engine) so the API services that import it never load the CDK; `/cdk` carries the
// constructs and the synth-time authoring types; `/template` is the dependency-free
// template tokenizer the BROWSER shares for inline `{{ … }}` validation;
// `/runtime` is the Lambda-runtime entry (src/runtime.ts) — platform-credential,
// audit-correlation, platform-TLS and synth-failure helpers, all leaves, which the
// pipeline-events and token-renew Lambdas bundle without dragging in the root
// barrel's config layer. No `./lib/*` (see setPublicSurface).
setPublicSurface(pipelineCore, {
  '.': entry('lib/index'),
  './cdk': entry('lib/cdk'),
  './template': entry('lib/template/tokenizer'),
  './runtime': entry('lib/runtime'),
});
// Same node10 caveat as api-core: typesVersions points the frontend's jest
// tsconfig at the browser subpath's declarations.
pipelineCore.package.addField('typesVersions', {
  '*': {
    template: ['lib/template/tokenizer.d.ts'],
    runtime: ['lib/runtime.d.ts'],
  },
});
addPackageMetadata(pipelineCore, 'AWS CDK constructs that turn a Pipeline Builder spec into a CodePipeline stack.');
if (pipelineCore.jest) pipelineCore.jest.config.maxWorkers = 1;

// -- API Server --
const apiServer = new PackageProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/api-server',
  outdir: './packages/api-server',
  deps: [
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    `@pipeline-builder/pipeline-data@${pkg.pipelineData}`,
    `@pipeline-builder/pipeline-core@${pkg.pipelineCore}`,
    `express@${expressVersion}`,
    'express-rate-limit@8.7.5', 'helmet@8.3.0', 'cors@2.8.6', 'compression@1.8.2',
    'uuid@14.0.3', '@prometheus-io/client@0.16.1',
    'swagger-ui-express@5.0.1', 'rate-limit-redis@6.0.2',
    '@opentelemetry/sdk-node@0.301.2', '@opentelemetry/exporter-trace-otlp-http@0.301.2',
    '@opentelemetry/resources@3.1.1', '@opentelemetry/auto-instrumentations-node@0.83.1',
    // Direct dep so the ESM loader hook (hook.mjs) is resolvable from the
    // otel-bootstrap preload (it patches `import`ed modules; the CJS
    // require-in-the-middle path doesn't cover ESM services).
    '@opentelemetry/instrumentation@0.301.2',
    '@opentelemetry/api@1.10.0',
    // Server-side untrusted-markdown renderer (the `./markdown` entry, plugin
    // READMEs / advisories / reviews).
    // ESM-only; reached through the subpath, never the package root.
    'unified@11.0.5', 'remark-parse@11.0.0', 'remark-gfm@4.0.1', 'remark-rehype@11.1.2',
    'rehype-sanitize@6.0.0', 'rehype-stringify@10.0.1',
  ],
  devDeps: [
    '@types/hast@3.0.5',
    '@types/express@5.0.6', '@types/express-serve-static-core@5.1.3',
    '@types/compression@1.8.1', '@types/cors@2.8.19', 'jsonwebtoken@9.0.3', '@types/jsonwebtoken@9.0.10',
    '@types/swagger-ui-express@4.1.8', typesNode, `typescript@${typescriptVersion}`,
  ],
});
apiServer.eslint?.addRules({...rules, 'import/no-unresolved': 'off' });
publishToNpm(apiServer);
// Entry points. `./markdown` is the untrusted-markdown renderer (src/markdown.ts):
// its own entry, never the root, because the unified/remark/rehype stack is
// ESM-only and only the services that render markdown should load it.
// `./otel-bootstrap` is the OpenTelemetry `--import` preload every service image
// starts with (`node --import @pipeline-builder/api-server/otel-bootstrap`); it
// must stay out of the root barrel, which loads express before the SDK starts.
setPublicSurface(apiServer, {
  '.': entry('lib/index'),
  './markdown': entry('lib/markdown'),
  './otel-bootstrap': entry('lib/otel-bootstrap'),
});
addPackageMetadata(apiServer, 'Express app factory, middleware and route wrappers for Pipeline Builder services.');
if (apiServer.jest) apiServer.jest.config.maxWorkers = 1;

// -- AI Core --
const aiCore = new PackageProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/ai-core',
  outdir: './packages/ai-core',
  deps: [
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    'ai@7.0.187',
    '@ai-sdk/anthropic@4.0.113', '@ai-sdk/openai@4.0.127', '@ai-sdk/google@4.0.130',
    '@ai-sdk/xai@5.0.54', '@ai-sdk/amazon-bedrock@5.0.152', '@ai-sdk/openai-compatible@3.0.98',
    // Bedrock is the one KEYLESS provider: it authenticates with the runtime's
    // IAM role (EKS Pod Identity / IRSA / EC2 instance profile). The ai-sdk
    // provider only reads static keys unless it is handed a credential provider,
    // so the AWS default chain has to be passed in explicitly.
    `@aws-sdk/credential-providers@${awsSdkVersion}`,
  ],
  devDeps: [typesNode, `typescript@${typescriptVersion}`],
});
aiCore.eslint?.addRules(rules);
// Published to npm: the released pipeline-manager CLI hard-depends on ai-core
// (its AI-provider registry), so it MUST ship in lockstep — otherwise consumers
// of pipeline-manager can't resolve `@pipeline-builder/ai-core@<version>`.
// publishToNpm registers it with the release workflow.
publishToNpm(aiCore);
setPublicSurface(aiCore, { '.': entry('lib/index') });
addPackageMetadata(aiCore, 'One AI provider registry for Pipeline Builder — Anthropic, OpenAI, Google, xAI and Bedrock.');

// -- Pipeline Events (CodePipeline → Reporting Lambda) --
const pipelineEvents = new PackageProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/pipeline-events',
  outdir: './packages/pipeline-events',
  deps: [],
  devDeps: [
    typesNode, '@types/aws-lambda@8.10.164',
    `@aws-sdk/client-secrets-manager@${awsSdkVersion}`,
    // devDep only: the handler dynamic-imports the CodePipeline client at runtime
    // (AWS Lambda provides @aws-sdk v3); pinned to the same version as the other
    // @aws-sdk clients so it doesn't perturb the shared tree, and externalized
    // from the Lambda bundle.
    `@aws-sdk/client-codepipeline@${awsSdkVersion}`,
    `typescript@${typescriptVersion}`,
    // Bundled into lib/index.js (never a runtime dependency): the shared
    // platform-credential handling.
    `@pipeline-builder/pipeline-core@${pkg.pipelineCore}`,
    // Bundled too: the dependency-free `./pipeline-source` subpath names the
    // org's GitHub token secrets (default and per owner) exactly as the synth does.
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    'esbuild@0.28.2',
  ],
});
pipelineEvents.eslint?.addRules(rules);
// `infra setup-events` ships lib/index.js as the ONE file in the Lambda zip, so
// the build bundles the handler into it (the Lambda runtime provides @aws-sdk).
pipelineEvents.postCompileTask.exec(LAMBDA_BUNDLE('src/index.ts', 'lib/index.js'));
// The handler imports @aws-sdk/client-sqs (DLQ self-healing redrive) and
// @aws-sdk/client-codecommit (commit-timestamp resolution) and
// @aws-sdk/client-cloudwatch (the DLQ's oldest-message age); the tests stub all three
// so no real AWS call is made. These map entries MUST live here (not just in the
// generated package.json) or projen synth drops them — which breaks the handler
// suite: CodeCommit GetCommit resolves `undefined` and the SQS/DLQ paths hang to
// the 5s jest timeout. Merge onto the shared uuid + JS-ext mappers, don't replace.
if (pipelineEvents.jest) {
  pipelineEvents.jest.config.moduleNameMapper = {
    ...pipelineEvents.jest.config.moduleNameMapper,
    '^@aws-sdk/client-sqs$': '<rootDir>/test/aws-sdk-stub.js',
    '^@aws-sdk/client-codecommit$': '<rootDir>/test/aws-sdk-stub.js',
    '^@aws-sdk/client-cloudwatch$': '<rootDir>/test/aws-sdk-stub.js',
    // The account connector's last-event stamp (src/health.ts stampLastEvent).
    '^@aws-sdk/client-ssm$': '<rootDir>/test/aws-sdk-stub.js',
  };
}
// Published to npm and version-synced with the release (publishToNpm). The
// account connector does NOT download it: pipeline-manager bundles this
// package's src/index.ts into its own dist/lambda/events-handler.js at build
// time, and `infra setup-account` uploads that file.
publishToNpm(pipelineEvents);
// The root entry IS the bundled Lambda handler (lib/index.js).
setPublicSurface(pipelineEvents, { '.': entry('lib/index') });
addPackageMetadata(pipelineEvents, 'Lambda that forwards CodePipeline state changes to Pipeline Builder reporting.');

// =============================================================================
// Pipeline Manager CLI
// =============================================================================

const manager = new ManagerProject({
...pkgDefaults, parent: root,
  name: '@pipeline-builder/pipeline-manager',
  outdir: './packages/pipeline-manager',
  bin: { 'pipeline-manager': './dist/cli.js' },
  deps: [
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    `@pipeline-builder/pipeline-core@${pkg.pipelineCore}`,
    `@pipeline-builder/ai-core@${pkg.aiCore}`,
    // The manager is the only package that imports `@pipeline-builder/pipeline-core/cdk`,
    // so it alone carries the cdk pins and is what satisfies pipeline-core's peer ranges.
    // `constructs` is pinned explicitly even though nothing here imports it directly:
    // left implicit, npm resolves aws-cdk-lib's `constructs: ^10.5.0` peer to the latest
    // 10.x, which is what produced the `scope.node._scopes is not iterable` crash.
    `typescript@${typescriptVersion}`, `aws-cdk-lib@${cdkVersion}`, `constructs@${constructsVersion}`,
    `@aws-sdk/client-cloudformation@${awsSdkVersion}`, `@aws-sdk/client-lambda@${awsSdkVersion}`,
    `@aws-sdk/client-secrets-manager@${awsSdkVersion}`, `@aws-sdk/client-sts@${awsSdkVersion}`,
    // `infra redrive-events` calls SQS StartMessageMoveTask (DLQ → main queue) —
    // the manual fallback for the events Lambda's self-healing redrive.
    `@aws-sdk/client-sqs@${awsSdkVersion}`,
    // `pipeline run` / `pipeline stop` call CodePipeline with the operator's own
    // credentials, and the cross-account runner Lambda (src/lambda/runner-handler.ts)
    // finds a pipeline by its `pb.pipeline-id` tag through the tagging API.
    `@aws-sdk/client-codepipeline@${awsSdkVersion}`,
    `@aws-sdk/client-resource-groups-tagging-api@${awsSdkVersion}`,
    // Deploys through a runner (`infra setup-runner --enable-deploy`): the runner
    // Lambda starts / reads / stops the runner stack's deploy CodeBuild project and
    // KMS-wraps the job grant; the deploy job (`pipeline deploy-job`, in that
    // project) unwraps it and reads the region's CDK bootstrap version from SSM.
    `@aws-sdk/client-codebuild@${awsSdkVersion}`, `@aws-sdk/client-kms@${awsSdkVersion}`, `@aws-sdk/client-ssm@${awsSdkVersion}`,
    // The runner's `list_sources` / `check_source`: the account's CodeConnections
    // connections and hosts, for the create review's Source connection picker
    // and the pre-deploy source check (src/lambda/runner-sources.ts).
    `@aws-sdk/client-codeconnections@${awsSdkVersion}`,
    // The runner's `inspect_connection_status`: the inspect build's snapshot,
    // read once from the runner stack's results bucket and deleted
    // (src/lambda/runner-inspect-connection.ts).
    `@aws-sdk/client-s3@${awsSdkVersion}`,
    'form-data@4.0.6', 'commander@15.1.0', 'figlet@1.13.0',
    'axios@1.21.1', 'progress@2.0.3', 'picocolors@1.1.1', 'yaml@2.9.1', 'ora@10.0.0',
    'zod@4.6.7',
  ],
  devDeps: ['@types/progress@2.0.7', 'copyfiles@2.4.1', 'esbuild@0.28.2'],
});
manager.eslint?.addRules({...rules, '@typescript-eslint/no-shadow': 'off' });
publishToNpm(manager);
// A CLI, not a library: `bin` is its interface and nothing imports it, so the
// only entry is `./package.json` (the CLI's own `upgrade`/version checks read it
// by path). An empty surface is explicit, not an accident of a missing `main`.
setPublicSurface(manager, {});
addPackageMetadata(manager, 'CLI for Pipeline Builder — deploy and run software factories on AWS.');
manager.addPackageIgnore('/dist/js/');
// `infra setup-account` uploads each of the account connector's Lambdas as the
// ONE file in its zip, so the build bundles them: the key renewal (shared
// platform-credential code), the runner, and the EventBridge events handler —
// bundled from pipeline-events' source into this release, so setup never
// downloads anything.
manager.postCompileTask.exec(LAMBDA_BUNDLE('src/lambda/token-renew-handler.ts', 'dist/lambda/token-renew-handler.js'));
manager.postCompileTask.exec(LAMBDA_BUNDLE('src/lambda/runner-handler.ts', 'dist/lambda/runner-handler.js'));
manager.postCompileTask.exec(LAMBDA_BUNDLE('../pipeline-events/src/index.ts', 'dist/lambda/events-handler.js'));
manager.postCompileTask.exec('copyfiles -f ./cdk.json dist/ --verbose --error');
manager.postCompileTask.exec('copyfiles -f ./config.yml dist/ --verbose --error');
manager.postCompileTask.exec('copyfiles -f ./src/templates/*.json dist/templates/ --verbose --error');
// The local equivalent of the scheduled `security-audit` workflow. Flags are kept
// IDENTICAL to `.github/workflows/security-audit.yml` so a clean local run means a
// clean CI run: `--prod` scopes to runtime dependencies (dev-only Low/Moderate noise
// is tolerated) and `--audit-level high` is what fails. pnpm audits the whole
// workspace lockfile regardless of which package the task is invoked from.
manager.addTask('audit', { exec: 'pnpm audit --prod --audit-level high', description: 'Check runtime dependencies for known High/Critical vulnerabilities (same command as the security-audit workflow)' });

// =============================================================================
// Platform Service
// =============================================================================

const platform = new FunctionProject({
...baseDefaults, parent: root,
  name: 'platform',
  outdir: './platform',
  deps: [
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    // api-server is pulled in for `currentTraceId` (read the active span's trace
    // id at audit-write time) AND for the shared `otel-bootstrap.js` preload
    // (node --import @pipeline-builder/api-server/otel-bootstrap — see
    // Dockerfile/start). The preload's OpenTelemetry deps resolve from
    // api-server, so platform needs no direct @opentelemetry/* deps.
    `@pipeline-builder/api-server@${pkg.apiServer}`,
    // Postgres data layer (drizzle schema + connection + tenant context).
    // Pulled in for the dashboards CRUD path (Postgres-backed); platform's
    // identity/auth/observability code remains Mongo-backed.
    `@pipeline-builder/pipeline-data@${pkg.pipelineData}`,
    `express@${expressVersion}`, 'express-rate-limit@8.7.5',
    'nodemailer@10.6.3', 'zod@4.6.7', `@aws-sdk/client-sesv2@${awsSdkVersion}`,
    // ES256 user-token signing with the private key held in KMS
    // (asymmetric ECC_NIST_P256, sign-only) on the AWS targets. Lazily
    // imported — a local-file-signer install never constructs a KMS client.
    `@aws-sdk/client-kms@${awsSdkVersion}`,
    'jsonwebtoken@9.0.3', 'slugify@1.6.9', 'bcryptjs@3.0.3',
    // WebAuthn/passkey ceremonies (registration, assertion, step-up). Dual
    // CJS/ESM, Node >= 20; the browser half is `@simplewebauthn/browser` in the
    // frontend and the two MUST stay on the same major (v14 response shapes).
    '@simplewebauthn/server@14.1.0',
    // SAML 2.0 sign-in (#4): XML-signature verification of IdP assertions.
    // Node's `crypto` cannot do this — XML-DSig needs canonicalization and
    // reference resolution — so a maintained library is the right call here.
    // CJS, but its named exports resolve cleanly from platform's ESM.
    '@node-saml/node-saml@5.2.0',
    'mongoose@9.13.1', 'helmet@8.3.0', 'cors@2.8.6',
    // `drizzle-orm` only, with no `pg`: platform uses the SCHEMA half
    // (`drizzle-orm/pg-core`) and never builds a Pool or a drizzle instance — every
    // connection comes from pipeline-data, which owns the driver. `ioredis` is gone for
    // the same reason: utils/redis-client.ts now delegates to api-core's
    // `createEnvRedisClient`, so the guarded dynamic require that once justified a direct
    // dependency here no longer exists.
    'drizzle-orm@0.45.4', 'yaml@2.9.1', '@prometheus-io/client@0.16.1',
  ],
  devDeps: [
    '@types/express@5.0.6', '@types/express-serve-static-core@5.1.3',
    '@types/nodemailer@8.0.2', '@types/jsonwebtoken@9.0.10', '@types/cors@2.8.19',
    typesNode, 'copyfiles@2.4.1',
    // Real-Mongo integration test (organization-id-storage.integration.test.ts).
    // The test self-skips unless RUN_MONGO_INTEGRATION=1, so the default suite
    // never spins up mongod; this dep is only exercised on the opt-in path.
    'mongodb-memory-server@11.4.0',
    // SAML test fixtures (#4): the suite SIGNS assertions with a throwaway key
    // generated per run, so the signature/audience/expiry/rotation cases are
    // real XML-DSig verifications rather than mocks — and no test key is checked
    // into the repo. Same version node-saml itself resolves, so the two agree on
    // canonicalization. Test-only; never imported by src/.
    'xml-crypto@6.4.0',
  ],
});
platform.postCompileTask.exec('copyfiles -f ./src/utils/email-templates/*.html ./src/utils/email-templates/*.txt lib/utils/email-templates/ --verbose --error');
platform.addScripts(dockerScripts('platform'));
addImageDescription(platform, 'platform');
platform.eslint?.addRules(rules);
// Recycle a jest worker once it holds more than 1GB after a test file. Platform
// is the largest suite (~270 files, many booting a real mongod replica set under
// RUN_MONGO_INTEGRATION), and an ESM (vm-modules) worker never gives back the
// module graphs of the files it ran, so on a memory-constrained host the workers
// grew until the kernel OOM-killed one mid-suite ("A jest worker process was
// terminated by another process: signal=SIGKILL") — a different suite each run.
if (platform.jest) platform.jest.config.workerIdleMemoryLimit = '1GB';

// =============================================================================
// Frontend
// =============================================================================

const frontend = new FrontEndProject({
...baseDefaults, parent: root,
  name: 'frontend',
  outdir: './frontend',
  gitignore: ['.DS_Store', 'yarn.lock', '.next', '.vscode', 'dist'],
  jest: true,
  jestOptions: {
    // Inherit the workspace-wide jestVersion pin (see top of file).
...baseDefaults.jestOptions,
    jestConfig: {
      // jsdom enables RTL's render() and visibility/event hooks used by
      // the observability dashboard render tests. Existing pure-logic
      // tests don't care about the env so the switch is safe.
      testEnvironment: 'jsdom',
      testMatch: ['<rootDir>/test/**/*.test.ts', '<rootDir>/test/**/*.test.tsx'],
      // Pins TZ=America/Chicago before the workers start, so date-rendering
      // tests give the same answer on a laptop and in CI (which runs in UTC).
      globalSetup: '<rootDir>/test/jest.global-setup.js',
      // Auto-extends jest's expect() with `toBeInTheDocument`, `toHaveTextContent`,
      // etc. from @testing-library/jest-dom  so per-test imports aren't needed.
      setupFilesAfterEnv: ['<rootDir>/test/jest.setup.ts'],
      // 5s (jest's default) is not enough for a RENDER suite running alongside
      // 293 others. These tests mount a page, let its fetches settle and assert
      // on the result; each step is fast alone, but under full parallelism the
      // whole suite contends for the same cores, and several have failed on
      // time while passing in isolation — a false red that says nothing about
      // the code. The budget is per TEST, so a genuinely hung test still fails,
      // just after 30s instead of 5.
      testTimeout: 30_000,
    },
  },
  deps: [
    `@pipeline-builder/api-core@${pkg.apiCore}`,
    // No `api-server` here either. Nothing under frontend/ imports it: the only
    // reference was the vestigial `start` script's otel-bootstrap preload (the
    // image runs Next's standalone `server.js`, not `lib/index.js`), and that
    // script is replaced below. Carrying it made every `pnpm deploy` stage the
    // whole server package — and its transitive tree — into a bundle the
    // Dockerfile never copies.
    // pipeline-core only for its dependency-free `./template` subpath (the
    // `{{ … }}` tokenizer, so inline validation matches synth exactly); nothing
    // imports its root, which carries server/CDK-side code.
    `@pipeline-builder/pipeline-core@${pkg.pipelineCore}`,
    'react@19.3.1', 'react-dom@19.3.1',
    'lucide-react@1.86.0', 'tailwindcss@4.3.5',
    // Browser half of the WebAuthn/passkey ceremonies (registration, assertion,
    // conditional-UI autofill). Must stay on the same major as platform's
    // `@simplewebauthn/server` — v14 changed the JSON response shapes.
    '@simplewebauthn/browser@14.0.0',
    // QR encoding for the TOTP enrolment code (Reed-Solomon + masking is the one
    // part of that screen nobody should hand-roll). Chosen for having NO
    // transitive dependencies and shipping both CJS and ESM builds — `qrcode`,
    // the obvious alternative, drags yargs/pngjs/dijkstrajs into the browser
    // bundle for a CLI nobody here runs. Used through `encode()`, which returns
    // the raw module matrix so `TotpSection` renders real SVG elements instead
    // of injecting markup. Loaded only on the security tab (next/dynamic).
    'uqr@0.1.3',
    // drag-resize on the dashboard editor. Loaded only on the editor
    // page (next/dynamic) so non-editor traffic doesn't pay the ~120 KB cost.
    // `react-resizable` is a transitive dep of react-grid-layout but must be
    // declared directly so pnpm strict mode lets the editor import its CSS.
    'react-grid-layout@2.4.0', 'react-resizable@4.0.2',
    // Real-user monitoring: LCP, INP, CLS, FCP and TTFB from the browser,
    // reported by src/lib/telemetry/web-vitals.ts to ops-center. Dependency-free
    // (~2 KB gzip) and the reference implementation of the metrics' definitions.
    'web-vitals@6.2.3',
  ],
  devDeps: [
    typesNode, '@types/react@19.3.3', '@types/react-dom@19.3.0',
    // No autoprefixer: Tailwind 4's @tailwindcss/postcss does the vendor
    // prefixing itself (postcss.config.mjs loads nothing else).
    '@tailwindcss/postcss@4.3.5',
    'postcss@8.5.34', TS_JEST_DEP, `typescript@${typescriptVersion}`, TS_NATIVE_DEP,
    // No @types/react-grid-layout: v2 ships its own types (Layout = readonly LayoutItem[]).
    // RTL stack for component / page render tests.
    '@testing-library/react@16.3.3',
    '@testing-library/jest-dom@8.0.0',
    '@testing-library/user-event@14.6.14',
    // Test globals are imported from `@jest/globals` (self-typed), like every
    // other package — there is no `@types/jest`. Same pin as configureEsmJest.
    '@jest/globals@30.5.2',
    // Must track jestVersion EXACTLY: jest-runtime calls the jsdom env's
    // moduleMocker.clearMocksOnScope (added in jest-mock 30.4.x). An older jsdom
    // env builds its moduleMocker from an older jest-mock without it, crashing
    // every jsdom test. jest core and jest-environment-jsdom release together,
    // so keep this equal to jestVersion.
    'jest-environment-jsdom@30.5.2',
    // Browser suite (e2e/, `test:e2e`): journeys, axe scans and screenshot
    // baselines against `next dev` with every `/api/**` call answered by
    // Playwright route stubs — no services. Pinned exactly, to the SAME version
    // as the Playwright image CI runs it in (the baselines are its renders).
    `@playwright/test@${PLAYWRIGHT_VERSION}`,
    '@axe-core/playwright@4.14.1',
    // Lighthouse CI (`test:lighthouse`, lighthouse/): the production build of
    // key pages behind the same stubbed platform, scored and budgeted. LHCI
    // drives Chrome through puppeteer-core for the sign-in step; the browser
    // is Playwright's Chromium (`chromePath` in lighthouserc.cjs), so there is
    // no second browser download.
    '@lhci/cli@0.16.1',
    'puppeteer-core@26.0.0',
  ],
});
// Not part of `test`/`build`: it needs a browser (`npx playwright install
// chromium`) and boots `next dev`. CI runs it as its own job (frontend e2e).
// Off Linux the screenshot project skips itself; `test:e2e:screenshots` runs
// it in the Playwright Docker image (add `--update-snapshots` to rewrite the
// baselines). See frontend/e2e/README.md.
frontend.addTask('test:e2e', {
  description: 'Playwright journeys, axe scans and screenshots against next dev with the backend stubbed',
  exec: 'playwright test',
  receiveArgs: true,
});
frontend.addTask('test:e2e:screenshots', {
  description: 'Screenshot tests inside the Playwright Docker image (Linux baselines); pass --update-snapshots to rewrite them',
  exec: 'e2e/scripts/screenshots-docker.sh',
  receiveArgs: true,
});
frontend.gitignore.exclude('/test-results/', '/playwright-report/');
// Lighthouse CI over the production build: run `compile` (next build) first.
// Not part of `test`/`build` (it needs that build and a browser); CI runs it as
// its own job (frontend lighthouse). See frontend/lighthouse/lighthouserc.cjs.
frontend.addTask('test:lighthouse', {
  description: 'Lighthouse CI: key pages of the production build behind the e2e stub platform, scored against budgets',
  exec: 'lhci autorun --config=lighthouse/lighthouserc.cjs',
  receiveArgs: true,
});
frontend.gitignore.exclude('/.lighthouseci/', '/lighthouse-reports/');
// Regenerate the in-app help topics from docs/*.md (single source of truth).
frontend.addScripts({ 'generate:help': 'node scripts/generate-help.mjs' });
// Regenerate the route index in docs/api-reference.md from the route-table snapshots.
frontend.addScripts({ 'generate:api-reference': 'node scripts/generate-api-reference.mjs' });
// Curated plugin icons: deploy/plugins/_icons/*.svg are
// linted and copied into public/plugin-icons/ under content-hashed names, and the
// manifest src/generated/plugin-icons.ts is rewritten. Runs BEFORE `next build`
// on the host — the frontend image only copies public/, and deploy/plugins/ is
// outside its Docker context. The hashed copies are build output (gitignored);
// the manifest is committed and drift-tested.
frontend.addScripts({ 'generate:plugin-icons': 'node scripts/generate-plugin-icons.mjs' });
frontend.preCompileTask.exec('node scripts/generate-plugin-icons.mjs');
frontend.gitignore.exclude('/public/plugin-icons/');
// Per-route first-load JS budget (gzipped), checked against the `next build`
// output that `compile` just produced. In post-compile so every `build` — the
// CI build job runs it through nx — fails when a route outgrows its entry in
// bundle-budgets.json (or has none). Re-baseline after an intentional change:
// `node scripts/check-bundle-budget.mjs --update`.
frontend.postCompileTask.exec('node scripts/check-bundle-budget.mjs');
frontend.addScripts({ 'check:bundle-budget': 'node scripts/check-bundle-budget.mjs' });
// Type-check the test suites before running them. ts-jest only TRANSPILES, so
// nothing else ever checked them: tsconfig.test.json sat on the removed
// `moduleResolution: node10` (a fatal config error, so `tsc` never got as far as
// the code), and underneath it ~8.5k errors had accumulated unseen — tests still
// passing arguments helpers no longer take, fixtures missing fields their types
// had gained. Running it first keeps that from happening again.
const typecheckTests = frontend.addTask('typecheck:tests', {
  description: 'Type-check the frontend test suites (ts-jest only transpiles)',
  exec: 'tsc -p tsconfig.test.json --noEmit',
});
frontend.testTask.prependSpawn(typecheckTests);
// Component catalogue (Storybook, frontend/CATALOG.md): the shared UI
// primitives rendered in isolation, light and dark, desktop and phone, with
// the a11y (axe) panel. `@storybook/nextjs-vite` supplies next/link,
// next/router and next/dynamic, so the components render unmodified. Config in
// .storybook/, stories in stories/ — OUTSIDE src/ and outside tsconfig.json, so
// neither `next build` (its type-check and bundles) nor jest (and its coverage
// of src/**) ever sees them; tsconfig.catalog.json type-checks them instead.
// `catalog:build` runs in CI (test.yml → frontend catalog), so a broken story
// fails the PR. Output goes to storybook-static/ (gitignored, never packed).
frontend.addDevDeps(
  'storybook@11.0.1', '@storybook/nextjs-vite@11.0.1',
  '@storybook/addon-a11y@11.0.1', '@storybook/addon-themes@11.0.1',
  'vite@8.4.1',
);
const typecheckCatalog = frontend.addTask('typecheck:catalog', {
  description: 'Type-check the component catalogue (stories and .storybook config)',
  exec: 'tsc -p tsconfig.catalog.json --noEmit',
});
frontend.addTask('catalog', {
  description: 'Component catalogue (Storybook) dev server on http://localhost:6006',
  exec: 'storybook dev -p 6006 --no-open',
  receiveArgs: true,
});
const catalogBuild = frontend.addTask('catalog:build', {
  description: 'Type-check and build the static component catalogue into storybook-static/',
});
catalogBuild.spawn(typecheckCatalog);
catalogBuild.exec('storybook build --output-dir storybook-static --quiet', { receiveArgs: true });
frontend.gitignore.exclude('/storybook-static/');
frontend.addPackageIgnore('/storybook-static/');

// ESLint for the frontend — it had none at all (NextJsProject brings no linter),
// so nothing enforced hooks rules or accessibility. Same projen Eslint component
// and shared `rules` as every other package, plus the React layer:
//   - react (recommended + the new JSX runtime),
//   - react-hooks: the two classic rules only (v7's `recommended` also turns on
//     the React-Compiler rule family, which is a separate migration),
//   - jsx-a11y (recommended), with `label-has-associated-control` as an ERROR:
//     an unassociated <label> is invisible to screen readers and breaks
//     click-to-focus (static twin: test/label-association.test.ts).
// Spawned by `test` (and so `build`), without --fix like everywhere else.
const frontendEslint = new Eslint(frontend, {
  dirs: ['src', 'pages'],
  devdirs: ['test'],
  fileExtensions: ['.ts', '.tsx'],
  // tsconfig.json covers src/, pages/ AND test/ (tsconfig.test.json omits pages/).
  tsconfigPath: './tsconfig.json',
  commandOptions: { fix: false },
});
// PIN `next` HERE, NOT IN `deps` ABOVE — projen's own NextJsProject adds `next`
// as an UNVERSIONED dependency inside super(), which lands after the `deps` option
// is processed and therefore overrides it. An unversioned projen dep renders in
// package.json as a caret on whatever is currently INSTALLED, so the frontend's
// Next version was never actually controlled from here: `next@16.3.5` in `deps`
// read like a pin while package.json floated to `^16.3.5` on its own. That is how
// GHSA-vcvr-r3jv-pc5j (critical, fixed in 16.3.6) survived a release-gate scan of
// the image. Added after construction, this is the last writer and wins.
// Verify after any projen bump: `grep '"next"' frontend/package.json` must match.
// react/react-dom get the SAME treatment as `next`, for the same reason:
// NextJsProject's super() adds all three as UNVERSIONED deps AFTER the `deps`
// option is processed, so `'react@19.3.1'` in `deps` read like a pin while
// package.json floated to `^19.3.0` on its own. That is the shape that let a
// critical `next` advisory survive a release-gate scan of the image — `next`
// was pinned here at the time and these two were missed.
// Tell-tale: an entry in frontend/.projen/deps.json carrying a name and type
// but NO version, while its neighbours have one.
frontend.addDeps('next@16.4.6', 'react@19.3.1', 'react-dom@19.3.1');
frontend.addDevDeps('eslint-plugin-react@7.37.5', 'eslint-plugin-react-hooks@7.1.1', 'eslint-plugin-jsx-a11y@6.10.2');
frontendEslint.addPlugins('react', 'react-hooks', 'jsx-a11y');
frontendEslint.addExtends('plugin:react/recommended', 'plugin:react/jsx-runtime', 'plugin:jsx-a11y/recommended');
frontendEslint.config.settings = { ...(frontendEslint.config.settings ?? {}), react: { version: 'detect' } };
frontendEslint.addRules({
  ...rules,
  // The frontend was never under the shared FORMATTING rules and follows its own
  // (Next/React) layout; enforcing them here would rewrite ~680 files for no
  // behavioural gain. This lint is for correctness: hooks, a11y, TS hazards.
  ...Object.fromEntries([
    'array-bracket-newline', 'array-bracket-spacing', 'brace-style', 'comma-dangle', 'comma-spacing',
    'indent', 'key-spacing', 'keyword-spacing', 'max-len', 'member-delimiter-style', 'no-multi-spaces',
    'no-multiple-empty-lines', 'no-trailing-spaces', 'object-curly-newline', 'object-curly-spacing',
    'object-property-newline', 'quote-props', 'quotes', 'semi', 'space-before-blocks',
  ].map((r) => [`@stylistic/${r}`, 'off'])),
  'import/order': 'off',
  'react-hooks/rules-of-hooks': 'error',
  // 'error', not 'warn': a warning never failed CI, so stale-closure bugs piled up unseen.
  'react-hooks/exhaustive-deps': 'error',
  // Props are typed by TypeScript, not PropTypes.
  'react/prop-types': 'off',
  // Focusing the first field of a just-opened dialog/step IS the accessible
  // behaviour (WAI-ARIA dialog pattern); the rule cannot tell that from a page
  // that steals focus on load.
  'jsx-a11y/no-autofocus': 'off',
  // `controlComponents`: our UI-kit wrappers that render a native <input>
  // (src/components/ui/Checkbox.tsx, FilterInput.tsx) — a <label> wrapping one
  // IS associated, the rule just cannot see through the component.
  'jsx-a11y/label-has-associated-control': ['error', { assert: 'either', depth: 3, controlComponents: ['Checkbox', 'FilterInput'] }],
  // `role` is also an ordinary PROP on our components (<InviteFollowUpNotice
  // role="member">); only a DOM element's role must be a valid ARIA role.
  'jsx-a11y/aria-role': ['error', { ignoreNonDOM: true }],
  // A scrollable `role="region"` (a wide table, a code block) MUST take focus
  // so the keyboard can scroll it (WCAG 2.1.1, axe scrollable-region-focusable);
  // `tabpanel` is the rule's own default.
  'jsx-a11y/no-noninteractive-tabindex': ['error', { tags: [], roles: ['tabpanel', 'region'], allowExpressionValues: true }],
});
// Test files mock with jest.requireActual / require() inside factories, and
// mount anonymous component factories.
frontendEslint.addOverride({ files: ['test/**'], rules: { '@typescript-eslint/no-require-imports': 'off', 'react/display-name': 'off' } });
// The component catalogue is linted with everything else. Its files live in
// tsconfig.catalog.json, not tsconfig.json (see `catalog:build`), so the
// type-aware parser is given both projects; `.storybook` is a dot-directory,
// which eslint skips unless un-ignored.
frontendEslint.addLintPattern('stories');
frontendEslint.addLintPattern('.storybook');
frontendEslint.addIgnorePattern('!.storybook');
frontendEslint.file.addOverride('parserOptions.project', ['./tsconfig.json', './tsconfig.catalog.json']);
// Heap for eslint in every project (see the no-`--fix` loop below): type-aware
// linting of the larger projects is OOM-killed (exit 137) at Node's default.
const ESLINT_NODE_OPTIONS = '--max-old-space-size=6144';
frontendEslint.eslintTask.env('NODE_OPTIONS', ESLINT_NODE_OPTIONS);
{
  const fixTask = frontend.addTask('lint:fix', {
    description: 'Run eslint with --fix (local only — CI runs `eslint` without it)',
    env: { ESLINT_USE_FLAT_CONFIG: 'false', NODE_NO_WARNINGS: '1', NODE_OPTIONS: ESLINT_NODE_OPTIONS },
  });
  const args = (frontendEslint.eslintTask.steps[0] as { execArgs?: string[] }).execArgs!;
  fixTask.execArgs([args[0], '--fix', ...args.slice(1)], { receiveArgs: true });
}
// Dead-code gate (knip, config in frontend/knip.json): unused files, exports,
// types and dependencies fail `test` — and so `build`, which every CI build of
// the frontend runs — instead of piling up. Entry points are declared in the
// config (Next pages, proxy, Storybook, e2e, jest, Lighthouse, scripts).
// Run after eslint so a lint failure still reports first.
frontend.addDevDeps('knip@6.50.0');
const knipTask = frontend.addTask('knip', {
  description: 'Fail on unused files, exports, types and dependencies (config: knip.json)',
  exec: 'knip --no-progress',
  receiveArgs: true,
});
frontend.testTask.spawn(knipTask);
if (frontend.jest) {
  frontend.jest.config.transform = { '^.+\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.test.json', diagnostics: { ignoreCodes: [151002] } }] };
  frontend.jest.config.moduleNameMapper = {
'^uuid$': '<rootDir>/../jest-uuid-stub.js',
    '^@/(.*)$': '<rootDir>/src/$1',
    // The shared permission catalog (api-core's dependency-free `./permissions`
    // subpath). The published file is ESM while these suites run as CommonJS, so
    // point jest at the TypeScript source and let ts-jest transpile it — the
    // frontend build itself resolves the subpath normally.
    '^@pipeline-builder/api-core/permissions$': '<rootDir>/../packages/api-core/src/types/permissions.ts',
    // Same treatment for the shared metadata-key catalog the pipeline form
    // builder's picker renders.
    '^@pipeline-builder/api-core/metadata-keys$': '<rootDir>/../packages/api-core/src/types/metadata-keys.ts',
    // …and the other browser-safe subpaths the UI imports values from.
    '^@pipeline-builder/api-core/feature-flags$': '<rootDir>/../packages/api-core/src/types/feature-flags.ts',
    '^@pipeline-builder/api-core/plugin-catalog$': '<rootDir>/../packages/api-core/src/types/plugin-catalog.ts',
    '^@pipeline-builder/api-core/ask-proposals$': '<rootDir>/../packages/api-core/src/types/ask-proposals.ts',
    '^@pipeline-builder/api-core/ai-catalog$': '<rootDir>/../packages/api-core/src/types/ai-catalog.ts',
    '^@pipeline-builder/api-core/plugin-scan$': '<rootDir>/../packages/api-core/src/types/plugin-scan.ts',
    '^@pipeline-builder/api-core/quota-catalog$': '<rootDir>/../packages/api-core/src/types/quota-catalog.ts',
    '^@pipeline-builder/api-core/build-catalog$': '<rootDir>/../packages/api-core/src/types/build-catalog.ts',
    '^@pipeline-builder/api-core/usage-projection$': '<rootDir>/../packages/api-core/src/types/usage-projection.ts',
    '^@pipeline-builder/api-core/tier-limits$': '<rootDir>/../packages/api-core/src/types/tier-limits.ts',
    '^@pipeline-builder/api-core/wire-vocabulary$': '<rootDir>/../packages/api-core/src/types/wire-vocabulary.ts',
    '^@pipeline-builder/api-core/pipeline-runners$': '<rootDir>/../packages/api-core/src/types/pipeline-runners.ts',
    '^@pipeline-builder/api-core/pipeline-naming$': '<rootDir>/../packages/api-core/src/types/pipeline-naming.ts',
    '^@pipeline-builder/api-core/pipeline-source$': '<rootDir>/../packages/api-core/src/types/pipeline-source.ts',
    // plugin-scan.ts is the one mapped subpath with RELATIVE imports — its two
    // dependency-free leaves, written with the `.js` extension the compiled lib
    // needs. Mapped to source, those specifiers name files that do not exist
    // beside the .ts, so they are pointed at the leaves' sources too. Exactly
    // these: a generic `.js` strip would also rewrite node_modules imports.
    // plugin-scan.ts also re-exports ./plugin-remediation.js, which imports
    // ../utils/semver.js.
    '^\\.\\./(middleware/system-org|utils/env)\\.js$': '<rootDir>/../packages/api-core/src/$1.ts',
    // ./toolchain-remediation.js (the nightly toolchain fixes' wire shapes) rides it too,
    // and ./wire-vocabulary.js (ask-proposals.ts imports its digest modes), and
    // ./pipeline-runners.js (pipeline-source.ts reads the region pattern and the
    // source-options reasons from the runner contract).
    '^\\./(plugin-remediation|toolchain-remediation|package-version-order|wire-vocabulary|pipeline-runners)\\.js$': '<rootDir>/../packages/api-core/src/types/$1.ts',
    '^\\.\\./utils/semver\\.js$': '<rootDir>/../packages/api-core/src/utils/semver.ts',
    '^@pipeline-builder/pipeline-core/template$': '<rootDir>/../packages/pipeline-core/src/template/tokenizer.ts',
  };
  // Next.js's standalone build copies frontend/package.json into
  // .next/standalone/, which collides with the root in jest's haste map.
  // Ignoring `.next/` from both module and test resolution keeps the
  // haste index stable across `next build` runs.
  frontend.jest.config.modulePathIgnorePatterns = ['<rootDir>/.next/'];
  frontend.jest.config.testPathIgnorePatterns = ['/node_modules/', '<rootDir>/.next/'];
  // Frontend doesn't go through `configureEsmJest` (it's a Next/CJS project), so
  // the two hygiene settings that file applies are wired here as well:
  // `restoreMocks` (undo a `jest.spyOn` implementation after each test) and the
  // per-file `process.env` snapshot/restore. See jest-env-guard.js.
  frontend.jest.config.restoreMocks = true;
  frontend.jest.config.setupFilesAfterEnv = ['<rootDir>/test/jest.setup.ts', '<rootDir>/../jest-env-guard.js'];
}
frontend.addScripts(dockerScripts('frontend'));
addImageDescription(frontend, 'frontend');
// Override the shared `start`: the api-services variant preloads
// `@pipeline-builder/api-server/otel-bootstrap` and runs `lib/index.js`,
// neither of which exists for a Next app — the image runs the standalone
// `server.js`. Pointing it at `next start` makes the script mean something and
// lets the frontend drop its api-server dependency.
frontend.addScripts({ 'start': 'next start' });
// Exclude the pack-destination from the package itself. `build » package` runs
// `pnpm pack --pack-destination dist/js`, so without this each pack re-bundles
// every prior tarball in dist/js — the frontend snowballed 360M → 1.1G → 2.1G
// until `pnpm pack` hit Node's 2 GiB readFileSync limit. (Mirrors `manager`.)
frontend.addPackageIgnore('/dist/js/');
// No `main`: projen's NodeProject defaults it to lib/index.js, which a Next app
// never builds and nothing resolves (the image runs the standalone server.js).
frontend.package.file.addDeletionOverride('main');

// =============================================================================
// API Services (data-driven)
// =============================================================================

const services: Array<{ name: string; deps: string[]; devDeps?: string[] }> = [
  {
    name: 'quota',
    // HTTP middleware (cors/helmet/rate limit) and JWT/logging come from
    // api-server/api-core; a service lists only what its own code imports.
    deps: ['mongoose@9.13.1', 'zod@4.6.7'],
    // Real-Mongo integration suites (test/*.integration.test.ts), gated on
    // RUN_MONGO_INTEGRATION exactly like platform's — the default suite never
    // starts mongod. Same pin as platform.
    devDeps: ['mongodb-memory-server@11.4.0'],
  },
  {
    name: 'billing',
    // Real-Mongo integration suites (partial unique index, grace-period claim);
    // see quota above.
    devDeps: ['mongodb-memory-server@11.4.0'],
    deps: [
      `@pipeline-builder/pipeline-data@${pkg.pipelineData}`,
      'mongoose@9.13.1', 'zod@4.6.7',
      `@aws-sdk/client-marketplace-metering@${awsSdkVersion}`, `@aws-sdk/client-marketplace-entitlement-service@${awsSdkVersion}`,
      // stripe v22's CJS type entry (`export = StripeConstructor`) doesn't expose
      // the `Stripe.Subscription` namespace to NodeNext+CJS — but billing is ESM,
      // so it resolves stripe's ESM types and uses `Stripe.Subscription` natively.
      'stripe@23.2.0',
    ],
  },
  {
    name: 'plugin',
    // @aws-sdk/client-s3: S3-compatible blob storage for the uploaded build
    // context (MinIO everywhere). Staging the upload zip in object storage lets a
    // build run on a different plugin replica than the one that received it — so
    // the build scratch dir can be per-pod (no shared RWX EFS). Pinned to the
    // shared @aws-sdk version (matches the message service) to avoid perturbing
    // the dep tree.
    deps: [
      `@pipeline-builder/pipeline-data@${pkg.pipelineData}`,
      // `pg` removed: drizzle's schema/query-builder half only — pipeline-data owns the driver.
      'drizzle-orm@0.45.4', 'uuid@14.0.3', 'yaml@2.9.1',
      'adm-zip@0.6.1', 'yauzl@3.4.0', 'multer@2.5.0', `@pipeline-builder/ai-core@${pkg.aiCore}`, 'zod@4.6.7',
      'bullmq@6.7.10', 'ioredis@6.1.1', `@aws-sdk/client-s3@${awsSdkVersion}`,
    ],
    devDeps: ['jsonwebtoken@9.0.3', '@types/jsonwebtoken@9.0.10', '@types/pg@8.23.1', '@types/yauzl@3.4.0', '@types/multer@2.3.0'],
  },
  {
    name: 'pipeline',
    deps: [
      `@pipeline-builder/pipeline-data@${pkg.pipelineData}`,
      // `pg` removed: drizzle's schema/query-builder half only — pipeline-data owns the driver.
      'drizzle-orm@0.45.4',
      `@pipeline-builder/ai-core@${pkg.aiCore}`, 'zod@4.6.7',
      // Runner dispatch: the `runner-dispatch` BullMQ queue on the
      // service's Redis (same pins as the plugin build queue).
      'bullmq@6.7.10', 'ioredis@6.1.1',
    ],
    devDeps: ['@types/pg@8.23.1'],
  },
  {
    name: 'message',
    // multer: multipart attachment uploads (same pin as the plugin service).
    // @aws-sdk/client-s3: S3-compatible blob storage
    // (MinIO everywhere; a real-S3 swap is an endpoint env change). Pinned to
    // the shared @aws-sdk version so it doesn't perturb the dep tree.
    // jimp: PURE-JS image resize for attachment thumbnails — deliberately NOT
    // sharp, so the alpine (musl) service image needs no native libvips binary /
    // Dockerfile change (thumbnails are occasional + small, so perf is a non-issue).
    // ai-core is here for ONE thing: turning support-case TEXT into a single
    // derived frustration signal for expansion offers (helpers/offers-sentiment.ts).
    // It lives here rather than in billing because this is where the text lives —
    // ticket bodies are the most PII-dense material in the product, and only a
    // boolean plus a confidence ever crosses the service boundary.
    deps: [`@pipeline-builder/pipeline-data@${pkg.pipelineData}`, 'drizzle-orm@0.45.4', 'multer@2.5.0', `@aws-sdk/client-s3@${awsSdkVersion}`, 'jimp@2.2.2', `@pipeline-builder/ai-core@${pkg.aiCore}`, 'zod@4.6.7'],
    devDeps: ['@types/pg@8.23.1', '@types/multer@2.3.0'],
  },
  {
    // Reporting + the Stakeholder Reports add-on. `ai-core` is here for ONE thing: the
    // AI-drafted executive summary, which resolves a model and generates from the frozen
    // snapshot's NUMBERS only (services/report-ai-summary.ts). No grounding corpus and no
    // agent — the draft is verified against the snapshot arithmetically, not retrieved.
    name: 'reporting',
    deps: [
      `@pipeline-builder/pipeline-data@${pkg.pipelineData}`,
      `@pipeline-builder/ai-core@${pkg.aiCore}`,
      'zod@4.6.7',
      // Report PDFs. `puppeteer-core`, NOT `puppeteer`: the full package downloads its own
      // Chrome at install time, which would land in every developer's node_modules and in
      // the release image, and it has no musl build so the alpine service image could not
      // run it anyway. `-core` ships no browser — the image installs alpine's `chromium`
      // package (MEASURED: 308MB installed, which every reporting replica pulls; accepted
      // because a separate render service would buy a smaller image at the cost of another
      // deployment, another internal auth hop and another failure mode) and the service is
      // pointed at it
      // (REPORT_PDF_CHROMIUM_PATH). Imported lazily, so a reporting process that never
      // renders a PDF never loads it (services/report-pdf.ts).
      'puppeteer-core@26.0.0',
    ],
  },
  {
    // "Ask" agent: read-only conversational how-to grounded in docs/*.md (Phase 1),
    // plus (later) write tools that forward the user's token to pipeline/plugin.
    // Uses ai-core for model resolution + the grounding / answer-how-to core. No DB
    // (v1 conversation is client-held) and no pipeline-data, so no pg/drizzle. The
    // service image must bundle the repo's docs/*.md (grounding corpus; ASK_DOCS_DIR).
    name: 'ask-agent',
    deps: [`@pipeline-builder/ai-core@${pkg.aiCore}`, 'zod@4.6.7'],
    devDeps: [],
  },
  {
    name: 'compliance',
    deps: [`@pipeline-builder/pipeline-data@${pkg.pipelineData}`, 'drizzle-orm@0.45.4', 'zod@4.6.7'],
    devDeps: ['@types/pg@8.23.1'],
  },
  {
    // The operations control plane, split out of platform (the identity hub):
    // the Prometheus/Loki/Alertmanager proxy, dashboards, org alert rules and
    // destinations, the Alertmanager relay + on-call paging, and the storage /
    // Postgres auto-scaling webhooks. Postgres only (no Mongo); identity facts it
    // needs come from platform through typed internal contracts. `yaml` renders
    // the materialized alert-rules file.
    name: 'ops-center',
    // @aws-sdk/client-ec2 + client-ssm: automatic data-volume expansion on the
    // ec2 target (services/node-disk-autoexpand.ts) — DescribeVolumes/ModifyVolume
    // to grow the EBS volume, then SendCommand to run the ONE fixed SSM document
    // that resizes the filesystem. Both lazily imported — an eks or local install
    // never constructs either client. Same version as the other @aws-sdk clients.
    deps: [
      `@pipeline-builder/pipeline-data@${pkg.pipelineData}`, 'drizzle-orm@0.45.4', 'zod@4.6.7', 'yaml@2.9.1',
      `@aws-sdk/client-ec2@${awsSdkVersion}`, `@aws-sdk/client-ssm@${awsSdkVersion}`,
    ],
    devDeps: ['@types/pg@8.23.1'],
  },
  {
    // Docker Registry token-auth issuer + image management API.
    // Hosts /token (per Distribution token-auth spec) and /api/images/*
    // for catalog/get/delete/tag-copy ops. Validates inbound Basic auth
    // against platform JWTs, the build service account, or platform user
    // creds; signs outgoing registry tokens with RS256.
    name: 'image-registry',
    deps: ['jsonwebtoken@9.0.3', 'zod@4.6.7', 'axios@1.21.1'],
    devDeps: ['@types/jsonwebtoken@9.0.10'],
  },
];

for (const svc of services) {
  const project = new FunctionProject({
...baseDefaults, parent: root,
    name: svc.name,
    deps: [...commonServiceDeps,...svc.deps],
    devDeps: [...commonServiceDevDeps,...(svc.devDeps ?? [])],
  });
  const scripts = dockerScripts(svc.name);
  addImageDescription(project, svc.name);
  if (svc.name === 'ask-agent') {
    // The ask-agent image bundles the docs grounding corpus. buildx's context is the
    // service dir, so stage the repo's docs/ into ./docs before the build (the
    // leading rm clears a stale copy; ./docs is gitignored). The Dockerfile then
    // `COPY docs/ /app/docs` and points ASK_DOCS_DIR at it.
    const stageDocs = 'rm -rf docs && cp -R ../../docs docs';
    project.addScripts({
      ...scripts,
      'docker:build': `${stageDocs}; ${scripts['docker:build']}`,
      'docker:publish': `${stageDocs}; ${scripts['docker:publish']}`,
    });
    project.addGitIgnore('/docs/');
  } else {
    project.addScripts(scripts);
  }
  project.eslint?.addRules(rules);
}

// =============================================================================
// Deploy contracts
// =============================================================================

/**
 * The deploy/ tree's contract tests (manifests, compose, env examples, shell
 * tooling, CI workflows) as their own Nx project. They read no service code, so
 * they belong to no service: parked in platform, they re-ran on every platform
 * change and a deploy/-only change needed a special input on platform to run
 * them at all. Here `deploy/**` is simply this project's input. Its `src/` holds
 * the shared readers the suites use (repo root, YAML docs, target lists).
 */
const deployContracts = new FunctionProject({
  ...baseDefaults, parent: root,
  name: 'deploy-contracts',
  outdir: './test/deploy-contracts',
  deps: [],
  devDeps: [typesNode, 'yaml@2.9.1'],
});
deployContracts.eslint?.addRules(rules);

// =============================================================================
// Coverage Thresholds
// =============================================================================

/**
 * Per-project coverage floors, pinned at the value MEASURED on the current tree
 * and rounded DOWN to a whole percent. This is a RATCHET, not a target: it exists
 * so coverage cannot quietly slide, and the whole-percent rounding is the
 * headroom that keeps unrelated work from tripping it.
 *
 * Raise a number when you raise coverage. NEVER lower one to make a red build
 * green — a drop means something stopped being covered, and that is the thing to
 * look at.
 *
 * The pool is EVERY source file (`collectCoverageFrom`, set below), not just the
 * files some suite happened to import — a module nobody tests counts as 0%
 * instead of silently vanishing from the report. Barrels and type-only modules
 * are excluded (noRuntimeCodeFiles), as is `src/testing/`. Re-pinned on that
 * basis 2026-09-21, with new suites for the files it exposed (pipeline-manager's
 * CLI + commands, api-server's boot helpers, billing's promotion backfill /
 * provider-config check, platform's soft-delete purge, …).
 *
 * `paths` holds the per-file floors for the security-critical and money-path
 * modules, pinned at today's value so they can only go UP.
 *
 * IMPORTANT, and not obvious: when `coverageThreshold` carries PATH-specific
 * keys, jest REMOVES those files from the `global` pool and checks them
 * separately. So a project's `global` figures below are measured over its
 * source MINUS its `paths` entries — pulling well-covered path files out of the
 * pool drags the remainder down. Do not copy a number out of a plain
 * `jest --coverage` summary into `global` here; re-measure with the path files
 * excluded, or the build fails with two figures that look irreconcilable.
 *
 * RE-MEASURED 2026-11-07, and the ratchet had stopped ratcheting. Every floor
 * was behind what the suites actually cover, by 2 to EIGHTEEN points —
 * reporting's functions floor read 78 against a measured 95.8, so a change
 * removing a fifth of its tested functions would have passed. A floor that far
 * behind is worse than a low one: it stops being a regression guard while still
 * looking like one.
 *
 * Re-pinned from the gate's own per-project coverage summary at
 * floor(measured) - 1, so each keeps about a point of headroom (coverage moves
 * slightly between runs, and a floor with none trips on unrelated work — see
 * below). Raise-only: no floor was lowered. Re-measure the same way after any
 * pass that adds suites, because nothing else will.
 *
 * Every number is additionally CAPPED AT 95. A measured 100 becomes a floor that
 * one new uncovered branch fails, which is the "unrelated work trips it" failure
 * this ratchet is supposed to avoid.
 */
const COVERAGE_THRESHOLDS: Record<string, {
  global: Record<string, number>;
  paths?: Record<string, Record<string, number>>;
}> = {
  '@pipeline-builder/api-core': {
    global: { statements: 95, branches: 91, functions: 92, lines: 95 },
    paths: {
      // logAuditEvent — fully covered by test/log-audit-event.test.ts.
      'src/utils/audit.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
  '@pipeline-builder/api-server': {
    global: { statements: 95, branches: 88, functions: 95, lines: 95 },
  },
  '@pipeline-builder/pipeline-core': {
    global: { statements: 95, branches: 86, functions: 95, lines: 95 },
  },
  '@pipeline-builder/pipeline-data': {
    global: { statements: 95, branches: 93, functions: 89, lines: 95 },
  },
  'billing': {
    global: { statements: 93, branches: 85, functions: 91, lines: 93 },
    paths: {
      // Money paths. Stripe invoice handling — test/stripe-invoice-handlers.test.ts.
      'src/helpers/stripe-invoice-handlers.ts': { statements: 95, branches: 90, functions: 95, lines: 95 },
      // The billing ledger (ingest, reversal, summaries) — billing-ledger.test.ts
      // + billing-ledger-branches.test.ts; 100/100/100/100.
      'src/helpers/billing-ledger.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Webhook front door — test/stripe-webhook-route.test.ts drives the route
      // itself (signature refusals, the two-phase idempotency claim, the whole
      // dispatch table); measures 100/100/100/100.
      'src/routes/stripe-webhook.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Refund / dispute / void reversals + clawback — stripe-reversals(-branches).test.ts.
      'src/helpers/stripe-reversals.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Promotion grants: budget reservation, idempotency, recurring re-grant,
      // referral — promotion-engine(-branches).test.ts; 100 / 94.4 / 100.
      'src/helpers/promotion-engine.ts': { statements: 95, branches: 94, functions: 95, lines: 95 },
      'src/helpers/signup-promotions.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Discount mint / issue / grant / redeem — discounts(-routes-branches).test.ts.
      'src/routes/discounts.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      'src/routes/billing-summary.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
  'compliance': {
    global: { statements: 87, branches: 87, functions: 80, lines: 87 },
  },
  'image-registry': {
    global: { statements: 91, branches: 89, functions: 91, lines: 91 },
    paths: {
      // Docker registry token issuer — covered by test/token-route.test.ts.
      'src/routes/token.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
  'message': {
    global: { statements: 94, branches: 88, functions: 77, lines: 94 },
  },
  'pipeline': {
    global: { statements: 90, branches: 85, functions: 86, lines: 90 },
  },
  'plugin': {
    global: { statements: 95, branches: 87, functions: 94, lines: 95 },
    paths: {
      // Anonymous-submission moderation — every fail-closed publish guard
      // (community publisher, digest pin, live listing, owner, duplicate
      // version, lost claim) in test/submission-moderation-guards.test.ts.
      'src/services/ecosystem/submission-moderation.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Platform reads answer null (never a guess) — test/platform-reads.test.ts.
      'src/services/ecosystem/platform-reads.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Terminal gate-run failure fails the submission closed —
      // test/submission-build-queue.test.ts.
      'src/queue/submission-build-queue.ts': { statements: 95, branches: 94, functions: 95, lines: 95 },
    },
  },
  'quota': {
    global: { statements: 95, branches: 91, functions: 95, lines: 95 },
  },
  'reporting': {
    global: { statements: 95, branches: 89, functions: 94, lines: 95 },
  },
  'ops-center': {
    // Split out of platform 2026-11-17 with its suites (plus new ones for the
    // relay, the autoscaling webhooks and the platform contracts). The alerting
    // CRUD paths now run against PGlite under RLS (alert-rules-/alert-
    // destinations-/dashboards-restore-pglite), with on-call, loki-client and
    // the EC2/PVC actuators unit-tested on stubbed clients. Measured
    // 94.9 / 91.5 / 94.8 / 94.9, pinned at floor - 1. What remains is mostly
    // src/index.ts (boot wiring, 0%) and the observability/log controllers'
    // export + batch paths.
    global: { statements: 93, branches: 90, functions: 93, lines: 93 },
  },
  'platform': {
    global: { statements: 87, branches: 85, functions: 83, lines: 87 },
    paths: {
      // SCIM provisioning (scim-filter/-render/-users/-groups/-discovery/-errors,
      // each file checked on its own) — test/scim-provisioning.test.ts covers the
      // policy (verified domains, owner/platform-admin protection, seats, the
      // removal-only downgrade, group membership) against an in-memory model
      // double; with the protocol + controller suites every file measures 100
      // statements / ≥ 95.8 branches / 100 functions.
      'src/services/scim-*.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Two-person MFA reset — test/mfa-recovery-service.test.ts; 100/100/100/100.
      'src/services/mfa-recovery.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // Opaque key → JWT exchange, plus self-rotation and sibling revoke —
      // test/token-exchange-controller.test.ts.
      'src/controllers/token-exchange.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
      // The key model behind all three: mint/list/revoke in
      // test/api-key-lifecycle.test.ts, resolution in
      // test/api-key-exchange-service.test.ts.
      'src/services/api-key-service.ts': { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
  'ask-agent': {
    // Re-measured 2026-11-07 and found WELL above these: 98.27 statements,
    // 86.57 branches, 96.87 functions. The old figures were not a coverage gap,
    // they were a stale floor — which is worse than a low one, because the
    // ratchet stops ratcheting and a real drop of several points still passes.
    //
    // ai-metrics.ts is what moved branches (37.5 -> 100): two of its four
    // emitters were never called by any test, and the suite added for them pins
    // the LABEL SETS rather than the lines — the module documents that a label
    // per cited doc "would multiply the series by the size of the corpus", and
    // nothing enforced it. Statements/functions/lines sit at the documented 95
    // cap; branches take the measured figure.
    global: { statements: 95, branches: 86, functions: 95, lines: 95 },
  },
  '@pipeline-builder/ai-core': {
    global: { statements: 95, branches: 93, functions: 95, lines: 95 },
  },
  '@pipeline-builder/pipeline-events': {
    // branches 78 -> 84 (2026-11-07), from two suites aimed at this package's
    // branch deficit — the worst in the repo at 95 statements against 78
    // branches, i.e. the lines ran and their refusal paths did not.
    //   auth.ts  -> 100% on all four. Its untested branches were every way the
    //              credential exchange can be refused, and reading them turned
    //              up a cache that could outlive the token it held.
    //   scm.ts   -> branches 73 -> 80, over the GitHub compare range: a
    //              rate-limited, non-2xx or empty compare each fall back
    //              differently, and getting that wrong ships a DORA lead time
    //              measured from the wrong commit without ever throwing.
    // Statements/functions/lines stay at the documented 95 cap.
    global: { statements: 95, branches: 84, functions: 95, lines: 95 },
  },
  '@pipeline-builder/pipeline-manager': {
    global: { statements: 80, branches: 84, functions: 83, lines: 80 },
  },
  'frontend': {
    // Re-pinned 2026-11-13 when the pool started measuring `pages/` and dropped
    // the domain API clients (see collectCoverageFrom below): measured
    // 86.5 / 78.1 / 67.2 / 86.5. Branches held at 78 by adding suites for the
    // untested key flows (pipeline create/edit, ExemptionManager, EditUserModal,
    // PlanGrid, campaigns, templates, users), not by lowering it.
    //
    // Re-measured 2026-11-17 after the pipeline-authoring suites (builder +
    // every section/editor, edit/template modals, Git URL tab, dashboard home,
    // marketplace fulfillment, verify-email): over the pool MINUS the `paths`
    // entries below it reads 91.2 / 79.3 / 70.1 — pinned at floor - 1.
    global: { statements: 90, branches: 78, functions: 69, lines: 90 },
    // DIRECTORY floors (a `./` key — see the emitter below): the directory is
    // checked as ONE aggregate, so a single thin file does not fail it but the
    // area as a whole cannot slide. Measured 2026-11-17, floor(measured) - 1:
    paths: {
      // The API client: token refresh, step-up replay, impersonation storage.
      // 91.5 / 77.6 / 88.9 when it was the one file `src/lib/api/core.ts`; its
      // layers now live in `src/lib/api/client/` (core.ts only composes them),
      // so the same floor is held by that directory as one aggregate.
      './src/lib/api/client/': { statements: 90, branches: 76, functions: 87, lines: 90 },
      // Billing UI (checkout return, plan/add-on change). 81.6 / 76.9 / 72.6.
      './src/components/billing/': { statements: 80, branches: 75, functions: 71, lines: 80 },
      // Pipeline authoring — builder, sections, editors, modals. 94.1 / 81.9 / 78.7.
      './src/components/pipeline/': { statements: 93, branches: 80, functions: 77, lines: 93 },
      // AWS Marketplace fulfillment (money path). 100 / 92.5 / 100 (95 cap).
      './pages/marketplace/': { statements: 95, branches: 91, functions: 95, lines: 95 },
      // Sign-in / sign-up / verify / reset / SSO callbacks. 92.5 / 75.2 / 82.9.
      './pages/auth/': { statements: 91, branches: 74, functions: 81, lines: 91 },
    },
  },
};

/**
 * Source files (relative to `projectDir`) with NO runtime code of their own:
 * pure barrels (every statement an `export … from`) and type-only modules
 * (interfaces, type aliases, `import type`). There is nothing in them to cover,
 * and a type-only module that no test happens to load would otherwise count
 * every line as uncovered. Decided from the AST, not by file name —
 * pipeline-events' Lambda handler, the service entrypoints and platform's config
 * are `index.ts` files with real logic.
 */
function noRuntimeCodeFiles(projectDir: string): string[] {
  const typeOnly = (st: ts.Statement): boolean =>
    ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)
    || (ts.isImportDeclaration(st) && !!st.importClause?.isTypeOnly)
    || (ts.isExportDeclaration(st) && st.isTypeOnly)
    || ts.isEmptyStatement(st);
  const reExport = (st: ts.Statement): boolean => ts.isExportDeclaration(st) && !!st.moduleSpecifier;
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.tsx?$/.test(e.name) || e.name.endsWith('.d.ts')) continue;
      const sf = ts.createSourceFile(p, fs.readFileSync(p, 'utf8'), ts.ScriptTarget.Latest, false);
      if (sf.statements.every((st) => typeOnly(st) || reExport(st))) out.push(path.relative(projectDir, p).split(path.sep).join('/'));
    }
  };
  walk(path.join(projectDir, 'src'));
  return out.sort();
}

/**
 * Apply the floors. jest keys a per-path threshold by a glob relative to the
 * project root, so each entry is emitted as `**\/<relative path>`.
 */
for (const project of root.subprojects) {
  const t = COVERAGE_THRESHOLDS[project.name];
  const jest = (project as { jest?: { config: Record<string, unknown> } }).jest;
  if (!t || !jest) continue;
  // Measure EVERY source file, not just the ones some test happened to import:
  // without this a module no suite loads is simply absent from the report and
  // the floors below say nothing about it. Barrels (pure re-exports) and the
  // test-helper tree are not production logic; nor are type-only modules
  // (see noRuntimeCodeFiles).
  //
  // Frontend: `pages/` is source too (the Next.js routes — create/edit flows,
  // the sysadmin consoles), and was never measured while 48 suites rendered it.
  // Its domain API clients (`src/lib/api/domains/**`) are left out: each method
  // is a one-line request wrapper that every suite stubs, so they contributed
  // ~420 uncovered functions that said nothing about the UI and hid the real
  // component gap under the function floor. That they are all CALLED is pinned
  // structurally instead (test/domain-client-callers.test.ts).
  jest.config.collectCoverageFrom = [
    ...(project.name === 'frontend'
      ? ['src/**/*.{ts,tsx}', 'pages/**/*.{ts,tsx}', '!src/lib/api/domains/**']
      : ['src/**/*.ts']),
    '!src/**/*.d.ts',
    '!src/testing/**',
    ...noRuntimeCodeFiles(project.outdir).map((f) => `!${f}`),
  ];
  jest.config.coverageThreshold = {
    global: t.global,
    // A key starting `./` is emitted as-is: jest treats a plain path as ONE
    // aggregated group (a directory's files summed), where `**/…` is a glob
    // checked file by file.
    ...Object.fromEntries(Object.entries(t.paths ?? {}).map(([p, v]) => [p.startsWith('./') ? p : `**/${p}`, v])),
  };
}

// =============================================================================
// Lint: no `--fix` in CI
// =============================================================================

/**
 * ESLint stays on 9.x with the eslintrc config projen emits (hence
 * `ESLINT_USE_FLAT_CONFIG: 'false'` on the tasks below). ESLint 10 drops
 * eslintrc, and three plugins this rule set is built on have NO 10-compatible
 * release — their LATEST published versions cap out at 9:
 *   eslint-plugin-import@2.32.0   peer eslint: … || ^9
 *   eslint-plugin-react@7.37.5    peer eslint: … || ^9.7
 *   eslint-plugin-jsx-a11y@6.10.2 peer eslint: … || ^9
 * projen's own `Eslint` component also pins `eslint@^9` and emits only
 * `.eslintrc.json`, so there is no flat-config path through projen either.
 * (`@stylistic/eslint-plugin` and `@typescript-eslint/*` already allow ^10.)
 */

/**
 * projen's `eslint` task runs `eslint --fix`, and `test` spawns it — so CI
 * REWROTE files instead of failing on them, and a lint error that autofix could
 * "resolve" never reached a reviewer. `eslint` (and therefore `test`/`build`)
 * now only checks; `lint:fix` is the explicit local fixer.
 */
for (const project of root.subprojects) {
  const eslint = (project as TypeScriptProject).eslint;
  if (!eslint) continue;
  const step = eslint.eslintTask.steps[0] as { execArgs?: string[] } | undefined;
  const args = step?.execArgs;
  if (!args) throw new Error(`${project.name}: unexpected eslint task shape`);
  const check = args.filter((a) => a !== '--fix');
  eslint.eslintTask.reset();
  eslint.eslintTask.execArgs(check, { receiveArgs: true });
  // Type-aware linting of the larger services (api/pipeline, platform) exceeds
  // Node's default heap and is OOM-killed (exit 137) mid-run.
  eslint.eslintTask.env('NODE_OPTIONS', ESLINT_NODE_OPTIONS);
  const fixTask = project.addTask('lint:fix', {
    description: 'Run eslint with --fix (local only — CI runs `eslint` without it)',
    env: { ESLINT_USE_FLAT_CONFIG: 'false', NODE_NO_WARNINGS: '1', NODE_OPTIONS: ESLINT_NODE_OPTIONS },
  });
  fixTask.execArgs([check[0], '--fix', ...check.slice(1)], { receiveArgs: true });
}

/**
 * Projects whose TESTS read files outside their own root. Nx only hashes a
 * project's own files by default, so a change to one of these left the project
 * cached/unaffected and its drift guard unrun. Each entry lists exactly what that
 * project's suites read — a broader glob would re-run them on unrelated edits.
 * Declared as extra build/test inputs (package.json `nx` field, which nx merges
 * over nx.json's targetDefaults).
 */
const REPO_FIXTURE_INPUTS: Record<string, string[]> = {
  // Every deploy contract, plus the CI workflows and generators they check.
  // The hardening + toolchain-drift suites also read the service Dockerfiles,
  // the projen sources (workflow pins, minNodeVersion, pnpmVersion), the root
  // package.json, renovate.json and SECURITY.md.
  'deploy-contracts': ['{workspaceRoot}/deploy/**/*', '{workspaceRoot}/.github/workflows/*', '{workspaceRoot}/scripts/*', '{workspaceRoot}/README.md', '{workspaceRoot}/index.md',
    '{workspaceRoot}/platform/Dockerfile', '{workspaceRoot}/frontend/Dockerfile', '{workspaceRoot}/api/*/Dockerfile',
    '{workspaceRoot}/projenrc/*', '{workspaceRoot}/.projenrc.ts', '{workspaceRoot}/package.json', '{workspaceRoot}/renovate.json', '{workspaceRoot}/SECURITY.md',
    // package-surface-contract.test.ts: every package's exports map and
    // .npmignore, and every import of a @pipeline-builder/* subpath anywhere.
    '{workspaceRoot}/packages/*/package.json', '{workspaceRoot}/packages/*/.npmignore', '{workspaceRoot}/packages/*/src/**/*', '{workspaceRoot}/packages/*/test/**/*',
    '{workspaceRoot}/api/*/package.json', '{workspaceRoot}/api/*/src/**/*', '{workspaceRoot}/api/*/test/**/*', '{workspaceRoot}/api/*/scripts/**/*',
    '{workspaceRoot}/platform/package.json', '{workspaceRoot}/platform/src/**/*', '{workspaceRoot}/platform/test/**/*',
    '{workspaceRoot}/frontend/src/**/*', '{workspaceRoot}/frontend/test/**/*',
    // node-version-contract: the floor files projen writes; lockfile-contract:
    // the one root lockfile and any nested one that should not exist.
    '{workspaceRoot}/.nvmrc', '{workspaceRoot}/.node-version', '{workspaceRoot}/.npmrc', '{workspaceRoot}/frontend/package.json',
    '{workspaceRoot}/pnpm-lock.yaml', '{workspaceRoot}/*/pnpm-lock.yaml', '{workspaceRoot}/*/*/pnpm-lock.yaml'],
  // org-namespace-template.test.ts: the served manifest vs the per-org templates.
  'platform': ['{workspaceRoot}/deploy/*/*/k8s/per-org/*'],
  // plugin-spec-smoke.test.ts: every catalog plugin spec, and the managed
  // toolchain release's two (deploy/toolchain — same upload API, own root).
  'plugin': ['{workspaceRoot}/deploy/plugins/**/*', '{workspaceRoot}/deploy/toolchain/**/*'],
  // The schema/RLS suites boot PGlite from the docker target's init script.
  '@pipeline-builder/pipeline-data': ['{workspaceRoot}/deploy/local/docker/postgres-init.sql'],
  // Target discovery, scaffolding and ports read most of the deploy tree.
  '@pipeline-builder/pipeline-manager': ['{workspaceRoot}/deploy/**/*'],
  // Help is generated from docs/ (help-generated-drift, permission-contract);
  // the plugin-icon suites read the curated icon set and every spec's icon key
  // (the catalog's and the managed toolchain root's).
  'frontend': ['{workspaceRoot}/docs/**/*', '{workspaceRoot}/deploy/plugins/_icons/*',
    '{workspaceRoot}/deploy/plugins/*/*/plugin-spec.yaml', '{workspaceRoot}/deploy/toolchain/*/plugin-spec.yaml'],
  // env-documented.test.ts: every env var the shared readers read is documented.
  '@pipeline-builder/api-core': ['{workspaceRoot}/docs/environment-variables.md'],
};
for (const project of root.subprojects) {
  const extra = REPO_FIXTURE_INPUTS[project.name];
  if (!extra) continue;
  const inputs = ['default', '^default', 'sharedGlobals', ...extra, '!{projectRoot}/lib/**/*', '!{projectRoot}/dist/**/*'];
  (project as TypeScriptProject).package.addField('nx', { targets: { build: { inputs }, test: { inputs } } });
}

/** A subproject's directory, relative to the repo root. */
function projectDir(name: string): string {
  const project = root.subprojects.find((p) => p.name === name);
  if (!project) throw new Error(`no subproject named ${name}`);
  return path.relative(root.outdir, project.outdir);
}

new Nx(root);
// Fills pnpmWorkspaceYamlOptions.packages — subprojects must already exist.
setWorkspacePackages(root);
new VscodeSettings(root);
new Workflow(root, { pnpmVersion, nodeVersion: nodeRuntimeVersion, imageProjects, libraryProjects });

// deploy/<target>/services.txt — the list the deploy scripts read
// (sync-image-tags.sh, service-signing-keys.sh, verify-npm-deps.sh):
//   <kind> <name> <dir>   kind = service (backend image) | frontend | library
//
// One copy per deploy target, like every other file a target needs: a target
// tree is standalone, so a script running for it resolves the list from that
// target and nothing outside it. The copies are generated from this one list
// and held byte-identical by test/deploy-contracts/test/bringup-contract.test.ts.
for (const target of ['deploy/local/docker', 'deploy/local/minikube', 'deploy/aws/ec2', 'deploy/aws/eks']) {
  new TextFile(root, `${target}/services.txt`, {
    lines: [
      '# ~~ Generated by projen from .projenrc.ts. <kind> <name> <dir>',
      ...imageProjects.map((name) => `${name === 'frontend' ? 'frontend' : 'service'} ${name} ${projectDir(name)}`),
      ...libraryProjects.map((name) => `library ${name} ${projectDir(`@pipeline-builder/${name}`)}`),
      '', // trailing newline: `while read` drops an unterminated last line
    ],
  });
}


/**
 * The version already on disk for a project, so a synth does not reset it.
 *
 * projen regenerates package.json wholesale and writes `"version": "0.0.0"`,
 * because it expects a release tool to stamp the real one. That is fine until
 * the reset is COMMITTED: the release runs `nx release --first-release`, and
 * `--first-release` makes nx ignore the git tags and take package.json as the
 * starting point — so a committed 0.0.0 is what gets published, and npm refuses
 * it with "Cannot publish over previously published version 0.0.0".
 *
 * This reads the version that is there before projen overwrites it and puts it
 * back, so synthing is safe to commit. A package with no version yet (or one
 * still at 0.0.0) is left alone for the release to stamp normally.
 */
function currentVersion(outdir: string): string | undefined {
  try {
    const raw = fs.readFileSync(path.join(outdir, 'package.json'), 'utf-8');
    const version = JSON.parse(raw).version;
    return typeof version === 'string' && version !== '0.0.0' ? version : undefined;
  } catch {
    return undefined; // no package.json yet — a brand-new project
  }
}

// Put each project's real version back before synth writes 0.0.0 over it.
for (const project of [root, ...root.subprojects]) {
  // `subprojects` is Project[]; only a NodeProject carries `package`.
  const pkg = (project as { package?: { addField: (k: string, v: unknown) => void } }).package;
  if (!pkg) continue;
  const version = currentVersion(project.outdir);
  if (version) pkg.addField('version', version);
  // EVERY package, not just the root. projen writes its own bundled pnpm (10.x)
  // into each subproject's `packageManager`, and the root override above does
  // not reach them — so after a pnpm bump the root said 12.x while all 19
  // subprojects still said 10.x. That is not cosmetic: each docker:publish
  // target reads its OWN package.json to guard the bundle
  //   PB_EXPECTED_PNPM=$(jq -r .packageManager package.json | sed "s/^pnpm@//")
  // and aborts when the active pnpm differs, so the image build failed for
  // every service with "pnpm 12.14.0 is active but package.json pins
  // pnpm@10.33.0" while the workspace itself was perfectly consistent.
  pkg.addField('packageManager', `pnpm@${pnpmVersion}`);
  pkg.addField('devEngines', { packageManager: { name: 'pnpm', version: pnpmVersion, onFail: 'ignore' } });
  // projen's Eslint component declares `@stylistic/eslint-plugin@^2`; take the
  // current major instead (it supports ESLint 9, and ESM-only plugins load
  // through ESLint 9's legacy config on Node 26's require(esm)).
  if (Eslint.of(project)) (project as unknown as { addDevDeps: (...d: string[]) => void }).addDevDeps(stylisticDep);
}

root.synth();
