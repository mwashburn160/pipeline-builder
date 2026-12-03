// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GitHub Actions Release Workflow Configuration
 *
 * This module generates a comprehensive GitHub Actions workflow for:
 * - Detecting affected projects (using Nx)
 * - Building changed packages and services
 * - Publishing library packages to npm
 * - Building and pushing Docker images to GitHub Container Registry
 * - Semantic versioning with conventional commits
 *
 * Workflow Architecture:
 * 1. **init**: Determines which projects are affected by changes
 * 2. **build**: Builds affected projects, versions them, and publishes libraries
 * 3. **publish**: Builds and pushes Docker images for affected services
 *
 * Project Categories:
 * - **Image Projects**: Services built as Docker images (frontend, platform, quota, pipeline, plugin)
 * - **Library Projects**: npm packages consumed by other projects (api-core, api-server, etc.)
 *
 * Key Features:
 * - Nx affected detection for incremental builds
 * - Parallel Docker image builds (up to 4 concurrent)
 * - Automatic semantic versioning
 * - Independent changelog generation per project
 * - Build artifact caching between jobs
 * - Automatic tag pruning (15+ days old)
 * - Every third-party action pinned to a full commit SHA (ACTIONS below)
 *
 * @see https://docs.github.com/en/actions
 * @see https://nx.dev/ci/intro/ci-with-nx
 */

import { Component } from 'projen';
import { GithubWorkflow } from 'projen/lib/github';
import { JobPermission, JobStep } from 'projen/lib/github/workflows-model';
import { TypeScriptProject } from 'projen/lib/typescript';

/**
 * Every action the generated workflows use, pinned to a full COMMIT SHA (the
 * tag it tracked is in the comment). A tag is mutable — whoever controls the
 * action's repo can move `v6` to new code that then runs with this repo's
 * GHRC_TOKEN / NPM token / id-token. A SHA cannot move. Bump deliberately:
 * `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`.
 */
/**
 * The frontend's `@playwright/test` pin, and the official Playwright image of
 * the SAME version the frontend e2e job runs in (pinned by its multi-arch
 * index digest, like the actions above). The screenshot baselines are renders
 * from this image (frontend/e2e/README.md), so the two move together: bump
 * the version, re-pin the digest (`docker buildx imagetools inspect
 * mcr.microsoft.com/playwright:v<version>-noble`) and regenerate baselines.
 */
export const PLAYWRIGHT_VERSION = '1.65.2';
const PLAYWRIGHT_IMAGE = `mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5`;

/**
 * `docker create` flags for the jobs in {@link PLAYWRIGHT_IMAGE}: `--ipc=host`
 * gives Chromium a /dev/shm larger than Docker's 64 MB default (it crashes
 * renderers on heavy pages without it), as Playwright's Docker docs require.
 */
const PLAYWRIGHT_CONTAINER_OPTIONS = '--ipc=host';

/** The frontend e2e suite's CI shards (`playwright test --shard=<n>/<count>`). */
const FRONTEND_E2E_SHARDS = 2;

const ACTIONS = {
    checkout: 'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803', // v6
    setupPnpm: 'pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86', // v6
    setupNode: 'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38', // v6
    uploadArtifact: 'actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a', // v7
    downloadArtifact: 'actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c', // v8
    cache: 'actions/cache@caa296126883cff596d87d8935842f9db880ef25', // v5 (v5.1.0)
    dockerLogin: 'docker/login-action@dbcb813823bdd20940b903addbd779551569679f', // v4
    setupQemu: 'docker/setup-qemu-action@99012661954931238ded8c8b007157a8430204e1', // v4
    setupBuildx: 'docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069', // v4
} as const;

export interface WorkflowOptions {
    /** PNPM version to use in CI/CD workflows. */
    readonly pnpmVersion: string;
    /**
     * The exact Node every generated workflow's setup-node pins: the runtime the
     * images ship (`nodeRuntimeVersion` in .projenrc.ts), not the engines floor.
     */
    readonly nodeVersion: string;
    /**
     * Projects built as Docker images and pushed to the registry — derived in
     * .projenrc.ts from the projects that get docker scripts.
     */
    readonly imageProjects: readonly string[];
    /**
     * Projects published to npm (bare names, no scope) — derived in .projenrc.ts
     * from the projects given a publishConfig. The release runs `pnpm publish`
     * only when one of them is affected. It includes `ai-core` and
     * `pipeline-events` because the published CLI hard-depends on the first and
     * `setup-events` installs the second at runtime, so both ship in lockstep.
     */
    readonly libraryProjects: readonly string[];
}

/**
 * GitHub Actions workflow component for automated releases.
 *
 * Generates a multi-stage workflow that builds, versions, and publishes
 * both library packages and Docker images based on affected projects.
 *
 * @example
 * ```typescript
 * // In .projenrc.ts
 * new Workflow(root, { pnpmVersion: '10.25.0', nodeVersion: '26.13.1', imageProjects, libraryProjects });
 * ```
 */
export class Workflow extends Component {
    /** PNPM version to use in CI/CD workflow */
    private readonly pnpmVersion: string;
    private readonly nodeVersion: string;
    private readonly imageProjects: readonly string[];
    private readonly libraryProjects: readonly string[];

    /**
     * Creates the release workflow configuration.
     *
     * @param root - The root TypeScript project
     * @param options - PNPM version and the image / library project lists
     */
    constructor(root: TypeScriptProject, options: WorkflowOptions) {
        super(root);
        this.pnpmVersion = options.pnpmVersion;
        this.nodeVersion = options.nodeVersion;
        this.imageProjects = options.imageProjects;
        this.libraryProjects = options.libraryProjects;

        // Create the release workflow file
        const workflow = new GithubWorkflow(root.github!, 'release');

        // Trigger: Manual workflow dispatch only (no automatic triggers).
        //
        // `rebuild_all` forces EVERY image through the release, not just the
        // nx-affected ones. Affected detection only sees this repo's diff, so a
        // service nobody touched keeps shipping the base image and OS packages
        // it was built with — and the vulnerabilities published against them
        // since. The nightly image-rescan workflow is what notices (it rescans
        // every digest pinned in docker-compose.yml with --only-fixed); a red
        // image-rescan run is the signal to dispatch this with rebuild_all=true.
        // The unchanged images get a PATCH bump (a fresh, immutable version tag)
        // rather than an overwrite of the tag already deployed.
        workflow.on({
            workflowDispatch: {
                inputs: {
                    rebuild_all: {
                        description: 'Rebuild, rescan and republish EVERY image (patch-bumping the unchanged ones) — use when image-rescan reports fixable vulnerabilities',
                        type: 'boolean',
                        required: false,
                    },
                },
            },
        });
        // projen types `default` as a string; a boolean input wants a boolean.
        workflow.file!.addOverride('on.workflow_dispatch.inputs.rebuild_all.default', false);

        // Define the release workflow stages
        workflow.addJobs({
            init: this.createInitJob(),                  // Stage 1: Detect affected projects
            build: this.createBuildJob(),                // Stage 2: Build, test-gate, and publish libraries
            publish: this.createPublishJob(),              // Stage 3: Build and push Docker images
            verify_release: this.createVerifyReleaseJob(), // Stage 4: Fail if a published npm dep / deploy image tag isn't actually published
            record_build: this.createRecordBuildJob(),     // Stage 5: Advance .nx_base ONLY after a fully-successful publish+verify
        });

        // Separate PR/push merge gate: run affected tests on every pull request
        // (and on pushes to main). `buildWorkflow: false` disables projen's default
        // PR build, so without this nothing runs the 500+ test files before a merge
        // — which is how source/test drift (e.g. accessModifier→visibility, missing
        // mock exports) reached main. Kept out of the manual, dispatch-only release
        // workflow so it actually gates day-to-day changes.
        //
        // PATHS-IGNORE: this gate compiles and tests every affected project, which
        // is minutes of runner time, and it was firing on commits that cannot
        // affect a single test — a CNAME edit from the GitHub web UI, a docs
        // rewrite, a README tweak. Those runs are pure burn, and they also bury
        // the runs that matter in the Actions list.
        //
        // The list is deliberately narrow: `docs/**` and `*.md` only, NOT
        // `deploy/**`. Deploy config IS tested here — deploy-contracts reads
        // `deploy/**` and `.github/workflows/*` (see the Nx inputs) — so ignoring
        // it would skip the guard that catches alert-rule and manifest drift.
        //
        // NOTE: `paths-ignore` cannot be used on `pull_request` here without
        // changing merge semantics — a required check that never runs on a
        // docs-only PR blocks the merge instead of passing it. So it is applied
        // to `push` only, where nothing is waiting on the result.
        const testWorkflow = new GithubWorkflow(root.github!, 'test');
        testWorkflow.on({
            pullRequest: {},
            push: { branches: ['main'] },
            workflowDispatch: {},
        });
        // `paths-ignore` via a raw override: projen's PushOptions exposes
        // `branches`/`tags`/`paths` but not `paths-ignore`. The typed alternative
        // would be `paths` — an ALLOW-list — and that inverts the failure mode
        // into the dangerous direction: forget one entry and the merge gate
        // silently stops running for it. A deny-list fails safe, so it is worth
        // the override.
        testWorkflow.file!.addOverride('on.push.paths-ignore', [
            'CNAME', '_config.yml', 'docs/**', '**/*.md', '_includes/**', '_layouts/**',
        ]);
        testWorkflow.addJobs({
            test: this.createTestGateJob(),
            deploy_contracts: this.createDeployContractsJob(),
            docker_smoke: this.createDockerSmokeJob(),
        });
        // Its own addJobs call (not folded into the map above) so it renders as a
        // separate block at the END of test.yml.
        testWorkflow.addJobs({ frontend_e2e: this.createFrontendE2eJob() });
        testWorkflow.addJobs({ frontend_lighthouse: this.createFrontendLighthouseJob() });
        testWorkflow.addJobs({ frontend_catalog: this.createFrontendCatalogJob() });
        // `container.options` is ONE string of `docker create` flags in GitHub's
        // schema, but projen types it `string[]` and renders a YAML sequence —
        // which makes the whole workflow file invalid (actionlint: "expected
        // scalar node … found sequence node"), so no job in it would run.
        for (const job of ['frontend_e2e', 'frontend_lighthouse']) {
            testWorkflow.file!.addOverride(`jobs.${job}.container.options`, PLAYWRIGHT_CONTAINER_OPTIONS);
        }

        // Nightly compose smoke. test.yml only VALIDATES docker-compose.yml
        // (`compose config`); nothing ever booted the stack and pointed the
        // built CLI at it. Too slow for a merge gate (the managed toolchain
        // release is built from source on the runner), so it runs once a day and
        // on demand, and its red reads as "main no longer comes up + signs in +
        // synthesizes", not as a per-PR verdict.
        const nightlyWorkflow = new GithubWorkflow(root.github!, 'nightly-smoke');
        nightlyWorkflow.on({
            schedule: [{ cron: '17 5 * * *' }],
            workflowDispatch: {
                inputs: {
                    skip_synth: {
                        description: 'Skip init-platform (the toolchain build) and the synth: boot + device-flow login + status only',
                        type: 'boolean',
                        required: false,
                    },
                },
            },
        });
        // projen types `default` as a string; a boolean input wants a boolean.
        nightlyWorkflow.file!.addOverride('on.workflow_dispatch.inputs.skip_synth.default', false);
        // One smoke at a time: a dispatch during the nightly queues behind it.
        nightlyWorkflow.file!.addOverride('concurrency', { 'group': 'nightly-smoke', 'cancel-in-progress': false });
        nightlyWorkflow.addJobs({ nightly_smoke: this.createNightlySmokeJob() });
    }

    /**
     * Boot deploy/local/docker on the runner and drive the BUILT CLI against it:
     * `auth login` through the real device flow (the script approves the code
     * as a throwaway user), `status`, `pipeline create` of a sample props file
     * and `pipeline synth` into a cloud assembly. Every phase is one step of
     * packages/pipeline-manager/test/e2e/compose-smoke.sh, so a local run is the
     * same commands (packages/pipeline-manager/README.md → Testing).
     *
     * Needs NO secrets: the service images are public on ghcr.io and every
     * credential (.env secrets, TLS, signing keys, the smoke user) is generated
     * on the runner. Logs (compose, each service, each CLI step) upload on
     * failure; the stack is always torn down.
     */
    private createNightlySmokeJob() {
        const smoke = 'bash packages/pipeline-manager/test/e2e/compose-smoke.sh';
        return {
            name: 'compose smoke (boot + CLI login/status/synth)',
            runsOn: ['ubuntu-latest'],
            timeoutMinutes: 150,
            permissions: {
                contents: JobPermission.READ,
                packages: JobPermission.READ,
            },
            env: {
                // No inputs on the schedule → 'false': the full smoke.
                SMOKE_SKIP_SYNTH: "${{ inputs.skip_synth && 'true' || 'false' }}",
            },
            steps: [
                ...this.ciSetupSteps(),
                {
                    // `runner.temp` is not available in job-level env.
                    name: 'Smoke work dir',
                    run: 'echo "SMOKE_DIR=$RUNNER_TEMP/compose-smoke" >> "$GITHUB_ENV"',
                },
                {
                    name: 'Build the CLI',
                    run: 'pnpm nx run @pipeline-builder/pipeline-manager:post-compile',
                },
                {
                    name: 'Boot deploy/local/docker',
                    run: `${smoke} up`,
                },
                {
                    name: 'Initialize the platform (admin + managed toolchain release)',
                    if: "env.SMOKE_SKIP_SYNTH != 'true'",
                    run: `${smoke} init`,
                },
                {
                    name: 'CLI smoke (device-flow login, status, pipeline create + synth)',
                    run: `${smoke} run`,
                },
                {
                    name: 'Collect logs',
                    if: 'failure()',
                    run: `${smoke} logs`,
                },
                {
                    name: 'Upload logs',
                    if: 'failure()',
                    uses: ACTIONS.uploadArtifact,
                    with: { 'name': 'compose-smoke-logs', 'path': '${{ env.SMOKE_DIR }}/logs', 'retention-days': 7 },
                },
                {
                    name: 'Tear down',
                    if: 'always()',
                    run: `${smoke} down`,
                },
            ],
        };
    }

    /**
     * Frontend e2e: Playwright against `next dev` with every `/api/**` request
     * answered by route stubs inside the test (no platform, no services, no
     * secrets) — the user journeys, axe scans of every nav page and the main
     * modals (failing on serious/critical violations), and the screenshot
     * baselines (frontend/e2e/README.md).
     *
     * Runs INSIDE the official Playwright image of the frontend's pinned
     * version: its browsers and fonts are what the Linux baselines were
     * rendered with. Sharded across {@link FRONTEND_E2E_SHARDS} jobs (each with
     * two workers); a failing shard uploads its HTML report and the
     * test-results directory (traces, and the actual/expected/diff images of a
     * screenshot mismatch).
     */
    private createFrontendE2eJob() {
        const shards = Array.from({ length: FRONTEND_E2E_SHARDS }, (_, i) => i + 1);
        return {
            name: 'frontend e2e (playwright + axe + screenshots) ${{ matrix.shard }}/' + FRONTEND_E2E_SHARDS,
            runsOn: ['ubuntu-latest'],
            container: { image: PLAYWRIGHT_IMAGE },
            // In a container job GitHub's default `run` shell is `sh -e`, which has no
            // `pipefail` — and the shared "Configure npm registry" step needs it.
            defaults: { run: { shell: 'bash' } },
            timeoutMinutes: 30,
            strategy: { failFast: false, matrix: { domain: { shard: shards.map(String) } } },
            permissions: {
                contents: JobPermission.READ,
                packages: JobPermission.READ,
            },
            steps: [
                ...this.ciSetupSteps(),
                {
                    // The workspace packages the UI imports resolve to their built lib/.
                    name: 'Build frontend workspace dependencies',
                    run: 'pnpm nx run-many -t compile --projects=@pipeline-builder/api-core,@pipeline-builder/pipeline-core',
                },
                {
                    // The image ships the browsers; this only proves the pins agree.
                    name: 'Check the Playwright image matches the pinned version',
                    run: `cd frontend && test "$(node -p "require('@playwright/test/package.json').version")" = "${PLAYWRIGHT_VERSION}"`,
                },
                {
                    name: 'Run e2e',
                    run: `cd frontend && npx playwright test --shard=\${{ matrix.shard }}/${FRONTEND_E2E_SHARDS}`,
                    env: { CI: 'true' },
                },
                {
                    name: 'Upload Playwright report and diffs',
                    if: 'failure()',
                    uses: ACTIONS.uploadArtifact,
                    with: {
                        'name': 'playwright-report-${{ matrix.shard }}',
                        'path': 'frontend/playwright-report\nfrontend/test-results',
                        'retention-days': 7,
                    },
                },
            ],
        };
    }

    /**
     * Frontend component catalogue (Storybook, frontend/CATALOG.md):
     * `catalog:build` type-checks the stories (tsconfig.catalog.json) and builds
     * the static catalogue, so a story that no longer compiles or bundles against
     * the primitives fails the PR. Runs whatever the affected set, like the e2e
     * and Lighthouse jobs. The build output is not uploaded; it is a check, not
     * a deliverable.
     */
    private createFrontendCatalogJob() {
        return {
            name: 'frontend catalog (storybook build)',
            runsOn: ['ubuntu-latest'],
            timeoutMinutes: 20,
            permissions: {
                contents: JobPermission.READ,
                packages: JobPermission.READ,
            },
            steps: [
                ...this.ciSetupSteps(),
                {
                    // The workspace packages the UI imports resolve to their built lib/.
                    name: 'Build frontend workspace dependencies',
                    run: 'pnpm nx run-many -t compile --projects=@pipeline-builder/api-core,@pipeline-builder/pipeline-core',
                },
                {
                    name: 'Build the component catalogue',
                    run: 'cd frontend && pnpm exec projen catalog:build',
                },
            ],
        };
    }

    /**
     * Frontend Lighthouse CI (`test:lighthouse`, frontend/lighthouse/): the
     * PRODUCTION build of ten key pages behind the e2e stub platform, three
     * runs each, asserting on the median run — accessibility ≥ 0.95,
     * best-practices ≥ 0.9, and LCP / TBT / CLS budgets.
     *
     * Builds the frontend itself (`frontend:compile` = `next build`, after its
     * workspace deps), so it runs whatever the affected set. In the same
     * Playwright image as the e2e job: its Chromium is the browser Lighthouse
     * drives, and `--ipc=host` gives Chromium a /dev/shm larger than Docker's
     * 64 MB default. The reports upload whether or not the budgets held.
     */
    private createFrontendLighthouseJob() {
        return {
            name: 'frontend lighthouse (a11y + best practices + web vitals)',
            runsOn: ['ubuntu-latest'],
            container: { image: PLAYWRIGHT_IMAGE },
            // In a container job GitHub's default `run` shell is `sh -e`, which has no
            // `pipefail` — and the shared "Configure npm registry" step needs it.
            defaults: { run: { shell: 'bash' } },
            timeoutMinutes: 30,
            permissions: {
                contents: JobPermission.READ,
                packages: JobPermission.READ,
            },
            steps: [
                ...this.ciSetupSteps(),
                {
                    name: 'Build the frontend',
                    run: 'pnpm nx run frontend:compile',
                },
                {
                    name: 'Run Lighthouse CI',
                    run: 'cd frontend && pnpm exec projen test:lighthouse',
                },
                {
                    name: 'Upload Lighthouse reports',
                    if: 'always()',
                    uses: ACTIONS.uploadArtifact,
                    with: {
                        'name': 'lighthouse-reports',
                        'path': 'frontend/lighthouse-reports\nfrontend/.lighthouseci',
                        'include-hidden-files': true,
                        'if-no-files-found': 'ignore',
                        'retention-days': 14,
                    },
                },
            ],
        };
    }

    /**
     * Creates the initialization job that determines affected projects.
     *
     * This job:
     * 1. Checks out the repository with full git history
     * 2. Sets up Node.js and PNPM
     * 3. Installs dependencies (frozen lockfile)
     * 4. Uses Nx to determine which projects are affected
     * 5. Separates affected projects into images and libraries
     * 6. Exports outputs for downstream jobs
     *
     * Outputs:
     * - NX_BASE: The base SHA for Nx comparison
     * - AFFECTED_IMAGES: JSON array of image projects to build
     * - AFFECTED_PROJECTS: JSON array of all affected projects
     * - PUBLISH_IMAGE: Boolean indicating if any images need publishing
     *
     * @returns Job configuration object
     */
    private createInitJob() {
        return {
            name: 'init',
            runsOn: ['ubuntu-latest'],
            permissions: {
                actions: JobPermission.READ,
                contents: JobPermission.WRITE,
                packages: JobPermission.READ,
            },
            outputs: {
                NX_BASE: { stepId: 'nx_base', outputName: 'NX_BASE' },
                NX_HEAD: { stepId: 'nx_head', outputName: 'NX_HEAD' },
                AFFECTED_IMAGES: { stepId: 'affected', outputName: 'AFFECTED_IMAGES' },
                AFFECTED_PROJECTS: { stepId: 'affected', outputName: 'AFFECTED_PROJECTS' },
                FORCED_IMAGES: { stepId: 'affected', outputName: 'FORCED_IMAGES' },
            },
            steps: [
                ...this.bootstrapSteps(),
                {
                    id: 'nx_base',
                    name: 'Set NX_BASE',
                    run: 'if [ -f .nx_base ] && [ -s .nx_base ]; then echo NX_BASE=$(cat .nx_base) >> $GITHUB_OUTPUT; else echo NX_BASE=$(git rev-parse HEAD~1) >> $GITHUB_OUTPUT; fi',
                },
                {
                    id: 'nx_head',
                    name: 'Set NX_HEAD',
                    run: 'echo NX_HEAD=$(git rev-parse HEAD) >> $GITHUB_OUTPUT',
                },
                {
                    id: 'affected',
                    name: 'Affected projects and images',
                    env: {
                        IMAGE_PROJECTS: JSON.stringify(this.imageProjects),
                        REBUILD_ALL: '${{ inputs.rebuild_all }}',
                    },
                    // AFFECTED_IMAGES = nx's transitively-affected set ∩ image
                    // projects. This covers BOTH triggers we want:
                    //   1. Direct service-dir change (e.g. api/billing/src/*) →
                    //      that service's image rebuilds.
                    //   2. Library change (e.g. packages/api-core/*) → only the
                    //      service images whose dep graph touches that library
                    //      rebuild. Unrelated services don't.
                    //
                    // Unrelated changes (.projenrc.ts, deploy/*, docs) don't end
                    // up in nx's affected set, so they trigger zero image builds.
                    // jq set-intersection on the JSON array nx emits (one-line
                    // `["plugin","@pipeline-builder/pipeline-core",...]`). The
                    // previous `comm -12 | sort` approach compared the entire
                    // JSON string to one-per-line names → always empty → no
                    // publishes since 3.4.42.
                    //
                    // rebuild_all: AFFECTED_IMAGES becomes every image project, and
                    // FORCED_IMAGES the ones that were NOT affected — exactly the
                    // set `build` must patch-bump, since nx release's conventional
                    // commits will not version a project nothing changed in.
                    run: [
                        'set -euo pipefail',
                        'AFFECTED=$(pnpm nx show projects --affected --json --base ${{ steps.nx_base.outputs.NX_BASE }} --head ${{ steps.nx_head.outputs.NX_HEAD }})',
                        'IMAGES=$(jq -nc --argjson a "$AFFECTED" --argjson l "$IMAGE_PROJECTS" \'[$a[] | select(IN($l[]))]\')',
                        'FORCED=\'[]\'',
                        'if [ "$REBUILD_ALL" = "true" ]; then FORCED=$(jq -nc --argjson i "$IMAGES" --argjson l "$IMAGE_PROJECTS" \'$l - $i\'); IMAGES="$IMAGE_PROJECTS"; fi',
                        'echo "AFFECTED_PROJECTS=$AFFECTED" >> $GITHUB_OUTPUT',
                        'echo "AFFECTED_IMAGES=$(jq -c . <<< "$IMAGES")" >> $GITHUB_OUTPUT',
                        'echo "FORCED_IMAGES=$(jq -c . <<< "$FORCED")" >> $GITHUB_OUTPUT',
                    ].join('\n'),
                },
                {
                    name: 'Affected details',
                    run: 'echo AFFECTED_PROJECTS=${{ steps.affected.outputs.AFFECTED_PROJECTS }} && echo AFFECTED_IMAGES=${{ steps.affected.outputs.AFFECTED_IMAGES }} && echo FORCED_IMAGES=${{ steps.affected.outputs.FORCED_IMAGES }}',
                },
            ],
        };
    }

    /**
     * Creates the build job that builds affected projects and publishes libraries.
     *
     * This job:
     * 1. Waits for the init job to complete
     * 2. Checks out the repository
     * 3. Sets up Node.js and PNPM
     * 4. Installs dependencies
     * 5. Runs `nx affected --target build` to build changed projects
     * 6. Generates semantic versions using conventional commits
     * 7. Publishes library packages to npm (if any libraries affected)
     * 8. Uploads the frontend standalone bundle for the publish job
     * 9. Pushes version tags to the repository
     *
     * Conditional Execution:
     * - Only runs if there are affected projects or images
     * - Library publishing only happens if library projects are affected
     *
     * Artifacts:
     * - Uploads lib/ and dist/ directories for reuse in publish job
     *
     * @returns Job configuration object
     */
    private createBuildJob() {
        return {
            name: 'build',
            needs: ['init'],
            runsOn: ['ubuntu-latest'],
            // JOB-level, not per step: the Mongo integration gate FAILS on a GitHub
            // Actions runner when this is unset rather than skipping silently
            // (platform/test/helpers/integration-gate.ts), so ANY step here that
            // reaches `nx build`/`nx test` must carry it. Setting it once on the job
            // means a step added later cannot miss it — which is precisely the
            // "a new workflow forgets it" failure the gate was written to catch.
            // The real-Redis gate works the same way (see TEST_TIER).
            env: { ...Workflow.TEST_TIER.env },
            services: Workflow.TEST_TIER.services,
            permissions: {
                actions: JobPermission.READ,
                contents: JobPermission.WRITE,
                packages: JobPermission.READ,
                // `pnpm publish` attempts npm OIDC ("trusted publishing") and needs an
                // id-token; without this it warns (ERR_PNPM_ID_TOKEN_GITHUB_WORKFLOW_INCORRECT_PERMISSIONS)
                // before falling back to NPM_TOKEN.
                idToken: JobPermission.WRITE,
            },
            outputs: {
                RELEASED_SHA: { stepId: 'released_sha', outputName: 'RELEASED_SHA' },
            },
            if: '${{ needs.init.outputs.AFFECTED_PROJECTS != \'[]\' || needs.init.outputs.AFFECTED_IMAGES != \'[]\' }}',
            steps: [
                ...this.bootstrapSteps(),
                {
                    name: 'Set NX:BASE, NX:HEAD',
                    run: 'echo NX_BASE=${{ needs.init.outputs.NX_BASE }} >> $GITHUB_ENV && echo NX_HEAD=${{ needs.init.outputs.NX_HEAD }}  >> $GITHUB_ENV',
                },
                {
                    name: 'Details NX_BASE, NX_HEAD',
                    run: 'echo "NX_BASE: ${{ env.NX_BASE }}, NX_HEAD: ${{ env.NX_HEAD }}"',
                },
                this.nxCacheStep(),
                {
                    // Release gate. Every project's `build` task runs `test`
                    // (typecheck:tests + jest + eslint) after compiling, so this ONE
                    // step both builds and tests the affected projects against their
                    // just-built upstream libs BEFORE anything is versioned or
                    // published. A failure fails the build job, which skips `publish`
                    // (needs: build) and `record_build` (which advances .nx_base) — so
                    // a broken commit can neither ship an image nor move the affected
                    // base forward. (A separate `nx affected -t test` step used to run
                    // every suite a second time.)
                    name: 'Run build target',
                    run: 'pnpm nx affected --target build --base ${{ env.NX_BASE }} --head ${{ env.NX_HEAD }} --verbose',
                    env: { GITHUB_TOKEN: '${{ secrets.GHRC_TOKEN }}' },
                },
                {
                    name: 'Semantic version',
                    run: 'pnpm nx release --first-release --skip-publish --verbose',
                    env: {
                        GITHUB_TOKEN: '${{ secrets.GHRC_TOKEN }}',
                    },
                },
                {
                    // rebuild_all only: patch-bump the image projects nothing
                    // changed in, so their rebuilt images ship under a NEW
                    // immutable version instead of overwriting the tag that is
                    // already deployed (sync-image-tags.sh then re-pins deploy/**
                    // to it like any other release). An explicit specifier
                    // overrides conventional commits for just these projects; the
                    // affected ones were already versioned by the step above, so
                    // nothing is bumped twice. This makes a SECOND version commit,
                    // which the tag-push step below carries across a rebase.
                    name: 'Patch-bump the unchanged images (rebuild_all)',
                    if: '${{ needs.init.outputs.FORCED_IMAGES != \'[]\' && needs.init.outputs.FORCED_IMAGES != \'\' }}',
                    env: {
                        GITHUB_TOKEN: '${{ secrets.GHRC_TOKEN }}',
                        FORCED_IMAGES: '${{ needs.init.outputs.FORCED_IMAGES }}',
                    },
                    run: 'set -euo pipefail && PROJECTS=$(jq -r \'join(",")\' <<< "$FORCED_IMAGES") && echo "patch-bumping: $PROJECTS" && pnpm nx release patch --projects="$PROJECTS" --first-release --skip-publish --verbose',
                },
                {
                    id: 'check',
                    name: 'Compute affected library packages',
                    env: {
                        LIBRARY_PROJECTS: JSON.stringify(this.libraryProjects),
                    },
                    // nx emits scoped names (`@pipeline-builder/pipeline-core`)
                    // while LIBRARY_PROJECTS uses bare names — strip the scope
                    // before intersecting, otherwise the result is empty even
                    // when libraries are affected.
                    run: 'AFFECTED=$(pnpm nx show projects --affected --json --base ${{ env.NX_BASE }} --head ${{ env.NX_HEAD }}) && echo AFFECTED_LIBS=$(jq -nc --argjson a "$AFFECTED" --argjson l "$LIBRARY_PROJECTS" \'[$a[] | sub("^@pipeline-builder/"; "") | select(IN($l[]))]\') >> $GITHUB_OUTPUT',
                },
                {
                    name: 'Publish npm packages',
                    // Skip on both the empty-array `[]` and the empty-string case:
                    // if `nx show projects --json` emits nothing (or a warning that
                    // corrupts the JSON), AFFECTED_LIBS is '' (not '[]'), which would
                    // otherwise pass this guard and run `pnpm publish` with no filter —
                    // publishing the private root package (E403).
                    if: '${{ steps.check.outputs.AFFECTED_LIBS != \'[]\' && steps.check.outputs.AFFECTED_LIBS != \'\' }}',
                    // Belt-and-suspenders: if FILTERS resolves empty, skip rather than
                    // let `pnpm publish` fall back to the current (root) package.
                    // Default loglevel: `--loglevel debug` dumped full registry
                    // request/response traces (headers included) into the public
                    // job log. To diagnose a failed publish, re-run the job with
                    // debug logging enabled rather than shipping it always-on.
                    // (Do NOT use `--verbose`: pnpm 12 dropped it and exits 2.)
                    //
                    // PROVENANCE: every package carries publishConfig.provenance
                    // (.projenrc.ts publishToNpm), and NPM_CONFIG_PROVENANCE says
                    // the same thing to the CLI, so each tarball is published with
                    // a Sigstore-signed SLSA provenance statement tying it to this
                    // workflow run. That needs the job's `id-token: write`, which
                    // is also what npm TRUSTED PUBLISHING (OIDC) exchanges for a
                    // short-lived publish token — once a trusted publisher is
                    // configured for each package on npmjs.com (repo
                    // Pipeline-Builder-Holdings/pipeline-builder, workflow release.yml) the
                    // long-lived NPM_TOKEN set in "Configure npm registry" is only
                    // a fallback and can be deleted.
                    run: 'npm config set @pipeline-builder:registry=https://registry.npmjs.org/ && FILTERS=$(echo \'${{ steps.check.outputs.AFFECTED_LIBS }}\' | jq -r \'[.[] | "--filter @pipeline-builder/" + .] | join(" ")\') && if [ -z "$FILTERS" ]; then echo "No affected @pipeline-builder libraries to publish."; else pnpm publish --access public $FILTERS --no-git-checks; fi',
                    env: { NPM_CONFIG_PROVENANCE: 'true' },
                },
                {
                    // Source / npm dependency SBOM (CycloneDX) for the whole
                    // workspace as released — every package pnpm-lock.yaml pins,
                    // dev and prod. The image SBOMs (attested in `publish`) only
                    // cover what ships in each image; this is the one that answers
                    // "were we exposed to <advisory> in release X" for the npm
                    // packages too. Kept 90 days as a run artifact (the release
                    // makes git TAGS, not GitHub Releases, so there is no release
                    // page to attach it to). Same pinned syft as `publish`.
                    name: 'Generate source dependency SBOM (CycloneDX)',
                    run: [
                        'set -euo pipefail',
                        ...Workflow.INSTALL_SYFT,
                        'syft scan dir:. --exclude "./**/node_modules/**" --exclude "./.git/**" -o cyclonedx-json=sbom-source.cdx.json',
                        'jq -e \'.components | length > 0\' sbom-source.cdx.json >/dev/null',
                    ].join(' && '),
                    env: Workflow.SYFT_ENV,
                },
                {
                    name: 'Upload source SBOM',
                    uses: ACTIONS.uploadArtifact,
                    with: {
                        name: 'sbom-source',
                        path: './sbom-source.cdx.json',
                        'if-no-files-found': 'error',
                        'retention-days': 90,
                    },
                },
                {
                    // `nx affected` only builds frontend when it's in the affected set,
                    // so `.next/standalone` is often absent on a given run. hashFiles()
                    // THROWS ("Fail to hash files under directory") when its globbed
                    // directory doesn't exist — it does NOT return '' — which fails
                    // template evaluation. Gate on a plain directory test instead, which
                    // never throws.
                    name: 'Check for frontend standalone bundle',
                    id: 'fe_bundle',
                    run: 'if [ -d ./frontend/.next/standalone ]; then echo "exists=true" >> "$GITHUB_OUTPUT"; else echo "exists=false" >> "$GITHUB_OUTPUT"; fi',
                },
                {
                    // actions/upload-artifact dereferences symlinks, which breaks the
                    // Next.js standalone bundle (its node_modules uses pnpm-style symlinks
                    // — e.g. frontend/node_modules/next → ../../node_modules/.pnpm/next@…
                    // — and Node resolves @swc/helpers via the symlink target's .pnpm
                    // peers). Tar manually with --dereference NOT set so symlinks survive.
                    name: 'Package frontend bundle (preserves symlinks)',
                    if: 'steps.fe_bundle.outputs.exists == \'true\'',
                    run: 'tar -czf frontend-bundle.tar.gz -C ./frontend .next/standalone .next/static',
                },
                {
                    // Only the frontend image consumes a build-job artifact: its
                    // symlink-preserving standalone tarball. Every image's docker:publish
                    // rebuilds its own lib/ from source (`nx run-many -t build --with-deps`
                    // + `pnpm deploy`), so shipping the workspace's lib/ and dist/ trees
                    // here was dead weight that the publish job overwrote anyway.
                    name: 'Upload artifact',
                    if: 'steps.fe_bundle.outputs.exists == \'true\'',
                    uses: ACTIONS.uploadArtifact,
                    with: {
                        name: 'artifacts',
                        path: './frontend-bundle.tar.gz',
                        'if-no-files-found': 'error',
                    },
                },
                {
                    // THE RACE THIS SOLVES. The job checks out `main` at the top,
                    // then builds, tests, versions and publishes to npm before it
                    // reaches here — tens of minutes in which anything pushed to
                    // main (a docs edit, a CNAME change from the web UI) makes this
                    // a non-fast-forward. A bare `git push` then fails AFTER the
                    // tags and the npm packages have already gone out, leaving npm
                    // and the tags on the new versions while main's package.json
                    // still carries the old ones. That happened, and reconciling it
                    // by hand needed a merge to bring the orphaned bump commit back
                    // onto the branch so the already-pushed tags pointed at it.
                    //
                    // WHY NOT JUST `git pull --rebase`: `nx release` creates its
                    // tags ON the version-bump commit. A rebase gives that commit a
                    // new hash and leaves every tag pointing at the old, now
                    // unreachable one — and `--follow-tags` pushes only annotated
                    // tags REACHABLE from what is being pushed, so the tags would
                    // silently stop going out. These tags are annotated (`git
                    // cat-file -t` reports `tag`), so they are re-pointed with
                    // `-f -m` to preserve the annotation rather than degraded to
                    // lightweight tags, which --follow-tags would then ignore.
                    //
                    // EVERY unpushed commit, not just HEAD: a rebuild_all release
                    // makes two version commits (conventional + forced patch), each
                    // carrying its own tags, and re-pointing only HEAD's would
                    // strand the first commit's tags on an unreachable hash. A
                    // rebase maps the unpushed commits 1:1 in order, so the old and
                    // new lists are paired line by line; if the count changed (a
                    // commit was dropped as already-upstream) the mapping is
                    // ambiguous and the step refuses rather than mis-tagging.
                    name: 'Push new tag to the repository',
                    run: [
                        'set -euo pipefail',
                        'for attempt in 1 2 3; do',
                        '  before=$(git rev-list --reverse origin/main..HEAD)',
                        '  git pull --rebase --autostash origin main',
                        '  after=$(git rev-list --reverse origin/main..HEAD)',
                        '  if [ "$(printf "%s" "$before" | grep -c . || true)" != "$(printf "%s" "$after" | grep -c . || true)" ]; then',
                        '    echo "rebase changed the number of unpushed commits; refusing to guess where the tags belong" >&2',
                        '    exit 1',
                        '  fi',
                        '  while read -r old new; do',
                        '    [ -n "$old" ] && [ "$old" != "$new" ] || continue',
                        // No `tr` to flatten the newlines: TypeScript would eat the
                        // \n before the shell saw it, and unquoted word splitting in
                        // the `for` below already splits on newlines.
                        '    for tag in $(git tag --points-at "$old"); do',
                        '      msg=$(git tag -l --format="%(contents)" "$tag")',
                        '      git tag -f -a "$tag" -m "$msg" "$new"',
                        '    done',
                        '  done < <(paste -d" " <(printf "%s\\n" "$before") <(printf "%s\\n" "$after"))',
                        '  if git push --follow-tags; then exit 0; fi',
                        '  echo "push rejected on attempt $attempt; main moved again, retrying" >&2',
                        '  sleep $((attempt * 5))',
                        'done',
                        'echo "could not push after 3 attempts" >&2',
                        'exit 1',
                    ].join('\n'),
                },
                {
                    // The version-bump commit `nx release` just made and tagged —
                    // exactly what this run built and shipped. `record_build`
                    // records THIS, not main's tip: commits that land on main while
                    // the release runs were never built, and recording the tip would
                    // drop them from the next run's affected set.
                    id: 'released_sha',
                    name: 'Record released commit',
                    run: 'echo RELEASED_SHA=$(git rev-parse HEAD) >> $GITHUB_OUTPUT',
                },
                // NOTE: `.nx_base` is intentionally NOT advanced here. It is
                // committed by the downstream `record_build` job, which runs only
                // after `publish` (images) and `verify_release` succeed — so a
                // failed image publish can no longer be silently forgotten by an
                // already-advanced base (those images would never be rebuilt).
            ],
        };
    }

    /**
     * Creates the publish job that builds and pushes Docker images.
     *
     * This job:
     * 1. Waits for both init and build jobs to complete
     * 2. Uses a matrix strategy to build multiple images in parallel
     * 3. Downloads build artifacts from the build job
     * 4. Logs into GitHub Container Registry (ghcr.io)
     * 5. Sets up Docker Buildx for advanced build features
     * 6. Builds Docker images with version tags
     * 7. Tags images for the registry
     * 8. Pushes images to ghcr.io/mwashburn160
     *
     * Matrix Strategy:
     * - Runs up to 4 image builds in parallel
     * - Continues even if one build fails (failFast: false)
     * - Matrix populated with affected image projects from init job
     *
     * Conditional Execution:
     * - Only runs if PUBLISH_IMAGE output from init is 'true'
     *
     * Docker Registry:
     * - Registry: ghcr.io/mwashburn160
     * - Image naming: {project-name}:{version}
     *
     * @returns Job configuration object
     */
    private createPublishJob() {
        return {
            name: 'publish image',
            needs: ['init', 'build'],
            runsOn: ['ubuntu-latest'],
            // `nx run <project>:docker:publish` resolves that project's task graph,
            // which reaches `build` — and `build` runs each project's tests. So this
            // job DOES execute platform's Mongo integration tier even though it looks
            // like a pure packaging step, and without this it dies on the gate that
            // refuses to skip silently on a runner. Job-level so every step here has
            // it, including `docker:verify` and anything added later. Same for the
            // real-Redis tier (see TEST_TIER).
            env: { ...Workflow.TEST_TIER.env },
            services: Workflow.TEST_TIER.services,
            permissions: {
                actions: JobPermission.READ,
                contents: JobPermission.WRITE,
                // WRITE so cosign can push the signature + SBOM attestation as OCI
                // referrers alongside the image on GHCR (was READ — enough to pull).
                packages: JobPermission.WRITE,
                // Keyless cosign: the OIDC token is exchanged with Sigstore Fulcio
                // for an ephemeral signing cert (no long-lived key to manage/leak).
                idToken: JobPermission.WRITE,
            },
            if: '${{ needs.init.outputs.AFFECTED_IMAGES != \'[]\' }}',
            strategy: {
                failFast: false,
                maxParallel: 4,
                matrix: {
                    domain: {
                        project_name: '${{ fromJson(needs.init.outputs.AFFECTED_IMAGES) }}',
                    },
                },
            },
            steps: [
                ...this.bootstrapSteps(),
                {
                    id: 'dnload_artifact',
                    name: 'Download artifact',
                    // The artifact holds only the frontend bundle, and exists only when
                    // the build job built the frontend — other images never need it.
                    if: '${{ matrix.project_name == \'frontend\' }}',
                    uses: ACTIONS.downloadArtifact,
                    with: {
                        name: 'artifacts',
                        path: 'dnload',
                    },
                },
                {
                    name: 'Copy artifacts to destination',
                    if: '${{ matrix.project_name == \'frontend\' }}',
                    run: 'cp -rv dnload/* ./',
                },
                {
                    // Restore the symlink-preserving frontend bundle from the tarball
                    // packaged in the build job. Symlinks are required for the Next.js
                    // standalone runtime to resolve transitive deps like @swc/helpers.
                    // Only runs for the frontend matrix entry — the tarball is in the
                    // shared artifact and would be present (but irrelevant) for every
                    // other image's build context.
                    // --overwrite is needed because pnpm's nested symlink layout
                    // (`.pnpm/node_modules/<x>` → `.pnpm/<x>@<ver>/node_modules/<x>`)
                    // resolves to paths tar has already extracted; without it, GNU tar
                    // aborts the whole extract with "Cannot open: File exists".
                    name: 'Extract frontend bundle',
                    if: '${{ matrix.project_name == \'frontend\' }}',
                    run: 'tar --overwrite -xzf frontend-bundle.tar.gz -C ./frontend && rm frontend-bundle.tar.gz',
                },
                {
                    name: 'Login into container registry',
                    uses: ACTIONS.dockerLogin,
                    with: {
                        registry: 'ghcr.io',
                        username: '${{ github.actor }}',
                        password: '${{ secrets.GHRC_TOKEN }}',
                    },
                },
                {
                    // QEMU registers binfmt handlers so the amd64 runner can
                    // build the non-native (arm64) leg of the multi-arch image.
                    name: 'Setup QEMU',
                    uses: ACTIONS.setupQemu,
                },
                {
                    name: 'Setup buildx',
                    uses: ACTIONS.setupBuildx,
                    with: {
                        cleanup: true,
                        'cache-binary': false,
                    },
                },
                {
                    // GATE BEFORE PUBLISH. The image is built and pushed to a
                    // PRIVATE staging repository (ghcr.io/<owner>/release-staging/
                    // <project>), scanned per platform there, and only a digest that
                    // passed is copied into the public ghcr.io/<owner>/<project>
                    // repository and signed. Previously the release pushed to the
                    // public tag, signed it, and only THEN scanned — so a failing
                    // scan left a signed, pullable image behind it.
                    //
                    // Why a staging push rather than build → scan → push: a
                    // multi-arch manifest list cannot be `--load`ed into the runner's
                    // docker daemon, and exporting an OCI tarball then rebuilding
                    // with --push would scan one artifact and ship another. Pushing
                    // once to staging and PROMOTING that exact digest
                    // (imagetools create from a single index copies it verbatim —
                    // asserted below) means what was scanned is byte-for-byte what
                    // ships. Multi-arch build + push in one step; --push (not
                    // --load) is mandatory for a manifest list. Platforms come from
                    // DOCKER_PLATFORMS (default linux/amd64,linux/arm64 in the
                    // docker:publish task).
                    name: 'Build + push multi-arch image to the staging repository',
                    run: 'pnpm nx run ${PROJECT_NAME}:docker:publish --verbose',
                    env: {
                        REGISTRY: Workflow.STAGING_REGISTRY,
                        PROJECT_NAME: '${{ matrix.project_name }}',
                        // Enables the GHA-backed buildx layer cache (--cache-to/from
                        // type=gha) so the emulated arm64 leg reuses layers across runs.
                        DOCKER_CACHE: '1',
                    },
                },
                {
                    // Fail the release if the staged tag is not a multi-arch
                    // manifest list (guards against a silent single-arch regression).
                    name: 'Verify multi-arch manifest (staging)',
                    run: 'pnpm nx run ${PROJECT_NAME}:docker:verify --verbose',
                    env: {
                        REGISTRY: Workflow.STAGING_REGISTRY,
                        PROJECT_NAME: '${{ matrix.project_name }}',
                    },
                },
                {
                    // Supply-chain provenance: cryptographically sign the pushed image
                    // and attach an SBOM so a deploy can verify (a) the image is the one
                    // CI built and (b) exactly what's inside it. Keyless (Sigstore
                    // Fulcio/Rekor) — no key material to manage. Signatures/attestations
                    // attach as OCI REFERRERS, so they don't add a platform entry to the
                    // manifest index and `docker:verify` stays happy (unlike
                    // buildx's native --provenance, which is why that stays disabled).
                    //
                    // Installed directly rather than via sigstore/cosign-installer: the
                    // action's bootstrap `curl -fsL` has no retry, so a single transient
                    // GitHub Releases error failed whole publish jobs. Pinned binary
                    // + hardcoded SHA256 (from the release's cosign_checksums.txt) —
                    // bump both together, and keep deploy/bin/verify-image-signatures.sh
                    // (which VERIFIES what this signs) on the same version.
                    //
                    // v3 keeps its own defaults here on purpose: the keyless flow wants
                    // the TUF signing config, and new-bundle-format=true is exactly the
                    // OCI-referrers attachment this job already relies on. Only the
                    // in-cluster plugin-signing path pins the legacy flags back
                    // (api/image-registry/src/services/plugin-signing.ts).
                    name: 'Install cosign',
                    run: [
                        'set -euo pipefail',
                        'curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/cosign https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/cosign-linux-amd64',
                        'echo "${COSIGN_SHA256}  /tmp/cosign" | sha256sum -c -',
                        'sudo install -m 0755 /tmp/cosign /usr/local/bin/cosign',
                        'cosign version',
                    ].join(' && '),
                    env: {
                        COSIGN_VERSION: 'v3.1.6',
                        COSIGN_SHA256: '318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6',
                    },
                },
                {
                    name: 'Install syft + grype',
                    run: ['set -euo pipefail', ...Workflow.INSTALL_SYFT, ...Workflow.INSTALL_GRYPE].join(' && '),
                    env: { ...Workflow.SYFT_ENV, ...Workflow.GRYPE_ENV },
                },
                {
                    // `printf "%s"` is load-bearing: given a BARE `{{ .Manifest.Digest }}`
                    // some buildx builds ignore the template and print the whole
                    // manifest block, exit 0 (see deploy/bin/sync-image-tags.sh).
                    id: 'staged',
                    name: 'Resolve the staged digest',
                    run: [
                        'set -euo pipefail',
                        'PROJ_DIR=$(pnpm nx show project ${PROJECT_NAME} --json | jq -r .root)',
                        'VERSION=$(jq -r .version "$PROJ_DIR/package.json")',
                        'STAGING_REPO="${STAGING_REGISTRY}/${PROJECT_NAME}"',
                        'DIGEST=$(docker buildx imagetools inspect "${STAGING_REPO}:${VERSION}" --format \'{{ printf "%s" .Manifest.Digest }}\')',
                        'case "$DIGEST" in sha256:*) [ ${#DIGEST} -eq 71 ] ;; *) echo "not a digest: $DIGEST" >&2; exit 1 ;; esac',
                        'echo "version=$VERSION" >> "$GITHUB_OUTPUT"',
                        'echo "digest=$DIGEST" >> "$GITHUB_OUTPUT"',
                        'echo "staging_repo=$STAGING_REPO" >> "$GITHUB_OUTPUT"',
                        'echo "staged ${STAGING_REPO}:${VERSION}@${DIGEST}"',
                    ].join(' && '),
                    env: {
                        PROJECT_NAME: '${{ matrix.project_name }}',
                        STAGING_REGISTRY: Workflow.STAGING_REGISTRY,
                    },
                },
                {
                    // Vulnerability gate, EVERY platform: an SBOM per platform
                    // manifest (by its own digest, so the arm64 leg is scanned as
                    // arm64 rather than whatever the runner's arch resolves to), and
                    // grype FAILS on any finding at or above GRYPE_FAIL_ON (default
                    // Critical) that has a fix available. Findings below it, and
                    // unfixable ones, are reported but not blocking — a release
                    // can't be held for a patch that doesn't exist. All platforms are
                    // scanned before the verdict, so one run shows every finding.
                    // syft's JSON (not SPDX) keeps the distro identity grype matches
                    // OS packages against. Same pinned grype as api/plugin's
                    // Dockerfile (test/deploy-contracts holds them equal).
                    name: 'Vulnerability gate — scan every platform (grype, fixable at/above GRYPE_FAIL_ON)',
                    run: [
                        'set -euo pipefail',
                        Workflow.CHECK_GRYPE_FAIL_ON,
                        'failed=""',
                        'PLATFORMS=$(docker buildx imagetools inspect "${STAGING_REPO}@${DIGEST}" --raw | jq -r \'.manifests[] | select(.platform.os != "unknown") | "\\(.platform.os)/\\(.platform.architecture) \\(.digest)"\')',
                        'test -n "$PLATFORMS"',
                        'while read -r plat pdigest; do',
                        '  arch=${plat#*/}',
                        '  echo "::group::grype $plat ($pdigest)"',
                        '  syft scan "registry:${STAGING_REPO}@${pdigest}" -o "json=sbom-${arch}.syft.json"',
                        '  if ! grype "sbom:sbom-${arch}.syft.json" --only-fixed --fail-on "$GRYPE_FAIL_ON"; then failed="$failed $plat"; fi',
                        '  echo "::endgroup::"',
                        'done <<< "$PLATFORMS"',
                        'if [ -n "$failed" ]; then echo "::error::fixable vulnerabilities at/above $GRYPE_FAIL_ON in:$failed — nothing was published to the release repository"; exit 1; fi',
                    ].join('\n'),
                    env: {
                        STAGING_REPO: '${{ steps.staged.outputs.staging_repo }}',
                        DIGEST: '${{ steps.staged.outputs.digest }}',
                        ...Workflow.GRYPE_FAIL_ON_ENV,
                    },
                },
                {
                    // Promote the gated digest. A single-index source with no
                    // annotations is copied verbatim, so the release repository gets
                    // the SAME digest that was scanned; the comparison below makes
                    // that a checked fact rather than an assumption, and fails the
                    // release before anything is signed if it ever stops being true.
                    name: 'Promote the scanned digest to the release repository',
                    run: [
                        'set -euo pipefail',
                        'REF="ghcr.io/mwashburn160/${PROJECT_NAME}:${VERSION}"',
                        'docker buildx imagetools create --tag "$REF" "${STAGING_REPO}@${DIGEST}"',
                        'GOT=$(docker buildx imagetools inspect "$REF" --format \'{{ printf "%s" .Manifest.Digest }}\')',
                        'if [ "$GOT" != "$DIGEST" ]; then echo "::error::promoted $REF resolves to $GOT, not the scanned $DIGEST" >&2; exit 1; fi',
                        'echo "promoted $REF@$DIGEST"',
                    ].join(' && '),
                    env: {
                        PROJECT_NAME: '${{ matrix.project_name }}',
                        VERSION: '${{ steps.staged.outputs.version }}',
                        STAGING_REPO: '${{ steps.staged.outputs.staging_repo }}',
                        DIGEST: '${{ steps.staged.outputs.digest }}',
                    },
                },
                {
                    // Fail the release if the published tag is not a multi-arch
                    // manifest list (guards against a silent single-arch regression).
                    name: 'Verify multi-arch manifest',
                    run: 'pnpm nx run ${PROJECT_NAME}:docker:verify --verbose',
                    env: {
                        REGISTRY: 'ghcr.io/mwashburn160',
                        PROJECT_NAME: '${{ matrix.project_name }}',
                    },
                },
                {
                    // Sign + attest by DIGEST (not the mutable tag) — the digest that
                    // passed the gate above. Enforced (set -e): an unsigned release is
                    // a supply-chain gap, so a signing failure fails the release
                    // rather than shipping unsigned.
                    name: 'Sign image + attach SBOM (keyless)',
                    run: [
                        'set -euo pipefail',
                        'IMG="ghcr.io/mwashburn160/${PROJECT_NAME}@${DIGEST}"',
                        'echo "Signing $IMG"',
                        'cosign sign --yes "$IMG"',
                        'syft scan "registry:$IMG" -o spdx-json=sbom.spdx.json',
                        'cosign attest --yes --predicate sbom.spdx.json --type spdxjson "$IMG"',
                    ].join(' && '),
                    env: {
                        PROJECT_NAME: '${{ matrix.project_name }}',
                        DIGEST: '${{ steps.staged.outputs.digest }}',
                        COSIGN_YES: 'true',
                    },
                },
                {
                    // The staging copy is never deployed from; delete it whether the
                    // gate passed (it now lives in the release repository) or failed
                    // (it must not linger as a pullable ungated image, private or
                    // not). Deletes the tagged index AND the untagged per-platform
                    // manifests GHCR lists beside it. Needs GHRC_TOKEN to carry
                    // `delete:packages`; without it this WARNS rather than failing a
                    // release whose images are already correctly published.
                    name: 'Delete the staging image',
                    if: 'always()',
                    run: [
                        'set -uo pipefail',
                        'PROJ_DIR=$(pnpm nx show project ${PROJECT_NAME} --json | jq -r .root)',
                        'VERSION=$(jq -r .version "$PROJ_DIR/package.json")',
                        'PKG="release-staging%2F${PROJECT_NAME}"',
                        'IDS=$(gh api "/user/packages/container/${PKG}/versions?per_page=100" --jq "[.[] | select(((.metadata.container.tags // []) | index(\\"${VERSION}\\")) or ((.metadata.container.tags // []) | length == 0)) | .id] | .[]" 2>/dev/null) || { echo "::warning::could not list release-staging/${PROJECT_NAME} versions (GHRC_TOKEN needs read:packages + delete:packages); staging copy left in place"; exit 0; }',
                        'for id in $IDS; do gh api -X DELETE "/user/packages/container/${PKG}/versions/${id}" >/dev/null || echo "::warning::could not delete release-staging/${PROJECT_NAME} version ${id}"; done',
                        'echo "deleted $(echo "$IDS" | grep -c . || true) staging version(s)"',
                    ].join('\n'),
                    env: {
                        PROJECT_NAME: '${{ matrix.project_name }}',
                        GH_TOKEN: '${{ secrets.GHRC_TOKEN }}',
                    },
                },
            ],
        };
    }

    /**
     * Release gate: every published artifact's pinned versions must actually
     * resolve, catching "published-ahead-of-its-dependency" gaps at release time
     * instead of at install/deploy.
     *  - npm: each published `@pipeline-builder/*` package's internal dep versions
     *    must exist on the registry (the gap that 404'd `pipeline-core@<ver>` /
     *    `ai-core@<ver>` on `npm i`). Runs after `build` (which `pnpm publish`es).
     *  - images: every `ghcr.io/mwashburn160/<svc>:<version>` referenced under
     *    deploy/** must exist on GHCR (the gap that left `compliance:3.4.78`
     *    dangling). Runs after `publish` (the image push).
     *
     * It also SYNCS deploy/** to the versions just released and commits the
     * result, in the order sync-image-tags.sh and verify-image-tags.sh were
     * written to run: sync re-pins every `ghcr.io/<owner>/<svc>` ref to the
     * released version + its signature-verified digest AND moves each
     * workload's `version` pod label with it, then the existing verify step
     * proves what sync just wrote is publicly pullable, and only then is it
     * committed. Verifying BEFORE the commit is the point — a tree pinned to a
     * digest nobody can pull is worse than an unsynced one, because it looks
     * deliberate.
     *
     * Without this the release published images whose versions deploy/** never
     * learned, so every deploy target stayed one release behind until someone
     * ran the script by hand.
     *
     * @returns Job configuration object
     */
    private createVerifyReleaseJob() {
        return {
            name: 'verify release',
            needs: ['init', 'build', 'publish'],
            runsOn: ['ubuntu-latest'],
            permissions: {
                // WRITE because this job now commits the synced manifests.
                contents: JobPermission.WRITE,
                packages: JobPermission.READ,
            },
            // Run after build + publish whether they succeeded OR were skipped
            // (nothing affected) — stale refs are still caught. Skip only if an
            // upstream job failed or was cancelled.
            if: '${{ always() && needs.init.result == \'success\' && needs.build.result != \'failure\' && needs.build.result != \'cancelled\' && needs.publish.result != \'failure\' && needs.publish.result != \'cancelled\' }}',
            steps: [
                {
                    name: 'Checkout repository',
                    uses: ACTIONS.checkout,
                    // `build` bumps versions via `nx release` and pushes that commit
                    // mid-run, so the dispatch SHA is already stale by the time this
                    // job starts. Pin `main` (as every other release job does) so the
                    // gate verifies the tree the release actually produced.
                    with: {
                        ref: 'main',
                        'fetch-depth': 0,
                    },
                },
                {
                    // `docker buildx imagetools inspect` resolves each published
                    // manifest-list digest for the sync below. No `docker login`:
                    // the ghcr.io/<owner>/* images are PUBLIC and the script warns
                    // that a stale credential makes a published image answer 403
                    // rather than falling back to anonymous — so no credential is
                    // the reliable state here, exactly as verify-image-tags.sh
                    // already probes anonymously.
                    name: 'Set up Docker Buildx',
                    uses: ACTIONS.setupBuildx,
                },
                {
                    // Before the tree is dirtied, so a fast-forward is still
                    // possible. `build` pushes its version commit mid-run and this
                    // job checks out `main` after it, so this is normally a no-op;
                    // it costs nothing and removes the window where sync rewrites a
                    // file that main has already moved.
                    name: 'Set git user and fast-forward main',
                    run: 'git config user.name "ci" && git config user.email "mwashburn160@gmail.com" && git pull --ff-only origin main',
                },
                {
                    name: 'Verify published npm package deps resolve',
                    run: 'bash deploy/bin/verify-npm-deps.sh',
                },
                {
                    // Re-pins every ghcr ref under deploy/** to the version in its
                    // service's package.json plus the digest that version resolves
                    // to, after cosign-verifying that digest's signature, and moves
                    // each workload's `version` pod label to match. The script
                    // aborts the whole sync if any single image fails to resolve or
                    // verify — a half-pinned deploy tree is worse than an unchanged
                    // one — so a failure here fails the release rather than
                    // committing something partial.
                    name: 'Sync deploy image tags and version labels to the released versions',
                    run: 'bash deploy/bin/sync-image-tags.sh',
                },
                {
                    name: 'Verify deploy image tags are publicly pullable from ghcr.io',
                    run: 'bash deploy/bin/verify-image-tags.sh',
                    // The verdict comes from an ANONYMOUS probe — deploy/ pulls these
                    // images with no registry login, so "exists" is not the contract,
                    // "public" is. The token below only CLASSIFIES a failure ("private"
                    // vs "never published"); it cannot make a private image pass.
                    env: {
                        GHCR_TOKEN: '${{ secrets.GHRC_TOKEN }}',
                        GHCR_USER: '${{ github.actor }}',
                    },
                },
                {
                    // Commit what sync produced, now that it has been verified
                    // pullable. Scoped to `deploy` because that is the only tree
                    // sync-image-tags.sh writes (the three k8s trees, the compose
                    // file and eks/.env.example); a bare `git add -A` would sweep
                    // up anything else a previous step happened to leave behind.
                    //
                    // An EMPTY diff is the normal outcome of a release where
                    // nothing image-affected changed, and `git commit` exits
                    // non-zero on nothing-to-commit — so it is skipped explicitly
                    // rather than allowed to fail or masked with `|| true`. That
                    // distinction matters: a real sync failure already failed the
                    // step above, so the only thing reaching here with no diff is
                    // a genuine no-op.
                    //
                    // No retry on a lost race: if main moved between the
                    // fast-forward and here, `git push` fails and the release goes
                    // red, which is the right outcome — the synced tree was built
                    // against a main that no longer exists.
                    name: 'Commit the synced deploy manifests',
                    run: [
                        'set -euo pipefail',
                        'if git diff --quiet -- deploy; then',
                        '  echo "deploy/ already matches the released versions — nothing to commit"',
                        '  exit 0',
                        'fi',
                        'git add -- deploy',
                        'git commit -m "chore: synced deploy image tags and version labels to the released versions"',
                        'git push',
                    ].join('\n'),
                },
            ],
        };
    }

    /**
     * Records a successful release by advancing `.nx_base` to the released commit.
     *
     * This is deliberately a SEPARATE, final job rather than a step in `build`.
     * The affected-detection base (`.nx_base`) may only move forward once every
     * artifact that was affected actually shipped:
     *  - `build` succeeded (libs built + npm published),
     *  - `publish` did not fail/cancel (images pushed — or legitimately skipped
     *    when nothing image-affected), and
     *  - `verify_release` confirmed the published npm/image refs resolve.
     *
     * Previously the base was committed at the end of `build`, before the
     * downstream image `publish`. A failed publish then left the base advanced,
     * so the next release computed `nx affected` from the advanced base and never
     * rebuilt those images — the failed publish was silently forgotten.
     *
     * @returns Job configuration object
     */
    private createRecordBuildJob() {
        return {
            name: 'record build',
            needs: ['init', 'build', 'publish', 'verify_release'],
            runsOn: ['ubuntu-latest'],
            permissions: {
                contents: JobPermission.WRITE,
            },
            // Advance the base only on a fully-successful release. `always()` so a
            // legitimately SKIPPED publish (nothing image-affected) still records,
            // but any failure/cancel upstream — build, publish, or verify — holds
            // the base where it is so the affected set is recomputed next run.
            if: '${{ always() && needs.build.result == \'success\' && needs.publish.result != \'failure\' && needs.publish.result != \'cancelled\' && needs.verify_release.result == \'success\' }}',
            steps: [
                {
                    name: 'Checkout repository',
                    uses: ACTIONS.checkout,
                    with: {
                        ref: 'main',
                        'fetch-depth': 0,
                    },
                },
                {
                    name: 'Set git user',
                    run: 'git config user.name "ci" && git config user.email "mwashburn160@gmail.com"',
                },
                {
                    // Record the commit this release built (build's RELEASED_SHA),
                    // NOT main's tip: anything pushed to main while the release ran
                    // was never built, and recording the tip would silently drop it
                    // from the next run's affected set. The ancestor check refuses a
                    // SHA that isn't on main (e.g. a version commit whose push lost).
                    name: 'Advance .nx_base to the released commit',
                    env: {
                        RELEASED_SHA: '${{ needs.build.outputs.RELEASED_SHA }}',
                    },
                    run: 'git pull --ff-only origin main && test -n "$RELEASED_SHA" && git merge-base --is-ancestor "$RELEASED_SHA" HEAD && echo "$RELEASED_SHA" > .nx_base && git add .nx_base && git commit -m "chore: updated last successfully built commit" && git push',
                },
            ],
        };
    }

    /**
     * The diff base every merge-gate job compares against, as a shell prelude
     * that sets `$BASE` (empty = "no usable base: check everything"):
     *   - pull_request → the PR's target branch (`origin/<base_ref>`);
     *   - push         → `github.event.before`, the commit the push moved main
     *                    FROM — so a push of several commits checks all of them,
     *                    not just the last one against its parent;
     *   - dispatch, a new branch (before = 000…0) or an unreachable SHA → empty.
     */
    private static readonly DIFF_BASE = [
        'case "$GITHUB_EVENT_NAME" in pull_request) BASE="origin/$GITHUB_BASE_REF" ;; push) BASE="$PUSH_BEFORE" ;; *) BASE="" ;; esac',
        'case "$BASE" in 0000000000000000000000000000000000000000) BASE="" ;; esac',
        'if [ -n "$BASE" ] && ! git rev-parse --verify --quiet "${BASE}^{commit}" >/dev/null; then BASE=""; fi',
        'echo "diff base: ${BASE:-<none: checking everything>}"',
    ].join('; ');

    /**
     * Private staging repository root the release pushes to BEFORE the
     * vulnerability gate; only a digest that passed is promoted to
     * ghcr.io/mwashburn160/<project> (see createPublishJob).
     */
    private static readonly STAGING_REGISTRY = 'ghcr.io/mwashburn160/release-staging';

    /**
     * Pinned syft / grype, installed the same way as cosign: a retrying download
     * of a pinned release + hardcoded SHA256 (from the release's
     * <tool>_<ver>_checksums.txt) instead of the anchore actions, whose
     * bootstrap has no retry. ONE definition for every workflow job that scans
     * (release publish, release source SBOM, the PR docker smoke scan), and the
     * SAME versions as api/plugin's Dockerfile, which runs them in-cluster —
     * test/deploy-contracts (toolchain-drift-contract) holds them equal. Bump
     * version and SHA together.
     */
    private static readonly SYFT_ENV = {
        SYFT_VERSION: '1.57.2',
        SYFT_SHA256: 'ad92bd3ec1b94a3df01d4d0aec199afa9c42b72e86da436ff5f837914d32706b',
    };
    private static readonly GRYPE_ENV = {
        GRYPE_VERSION: '0.122.1',
        GRYPE_SHA256: 'f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538',
    };
    /**
     * The severity at which every grype gate in CI fails (fixable findings only:
     * each call also passes --only-fixed). Default `critical`; set the repo
     * variable GRYPE_FAIL_ON (negligible|low|medium|high|critical) to change it
     * for the release gate and the PR smoke scan at once. The hand-authored
     * image-rescan and plugin-base-freshness workflows read the same variable
     * with the same default.
     */
    private static readonly GRYPE_FAIL_ON_ENV = { GRYPE_FAIL_ON: "${{ vars.GRYPE_FAIL_ON || 'critical' }}" };
    /** Reject a mistyped threshold up front instead of reporting it as a vulnerable image. */
    private static readonly CHECK_GRYPE_FAIL_ON = 'case "$GRYPE_FAIL_ON" in negligible|low|medium|high|critical) ;; *) echo "::error::GRYPE_FAIL_ON must be negligible|low|medium|high|critical (got \'$GRYPE_FAIL_ON\')"; exit 1 ;; esac';
    private static readonly INSTALL_SYFT = [
        'curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/syft.tar.gz https://github.com/anchore/syft/releases/download/v${SYFT_VERSION}/syft_${SYFT_VERSION}_linux_amd64.tar.gz',
        'echo "${SYFT_SHA256}  /tmp/syft.tar.gz" | sha256sum -c -',
        'tar -xzf /tmp/syft.tar.gz -C /tmp syft',
        'sudo install -m 0755 /tmp/syft /usr/local/bin/syft',
        'syft version',
    ];
    private static readonly INSTALL_GRYPE = [
        'curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o /tmp/grype.tar.gz https://github.com/anchore/grype/releases/download/v${GRYPE_VERSION}/grype_${GRYPE_VERSION}_linux_amd64.tar.gz',
        'echo "${GRYPE_SHA256}  /tmp/grype.tar.gz" | sha256sum -c -',
        'tar -xzf /tmp/grype.tar.gz -C /tmp grype',
        'sudo install -m 0755 /tmp/grype /usr/local/bin/grype',
        'grype version',
    ];

    /**
     * "Configure npm registry". The secret reaches the shell through `env:`,
     * never by `${{ }}` interpolation into the script text, and the DECODED
     * token is registered with `::add-mask::` before anything can print it
     * (GitHub only masks the secret's literal — base64 — value). The token is
     * written to the npm userconfig with the `printf` builtin so it never
     * appears in a process argv.
     */
    private static configureNpmStep(): JobStep {
        return {
            name: 'Configure npm registry',
            env: { NPM_TOKEN_ENCODED: '${{ secrets.NPM_TOKEN_ENCODED }}' },
            run: [
                'set -euo pipefail',
                'NPM_TOKEN="$(printf "%s" "$NPM_TOKEN_ENCODED" | base64 -d)"',
                'if [ -n "$NPM_TOKEN" ]; then',
                '  echo "::add-mask::$NPM_TOKEN"',
                '  NPMRC="$(npm config get userconfig)"',
                '  touch "$NPMRC" && chmod 600 "$NPMRC"',
                '  printf "//registry.npmjs.org/:_authToken=%s\\n" "$NPM_TOKEN" >> "$NPMRC"',
                'else',
                '  echo "NPM_TOKEN_ENCODED is not available; continuing without npm auth"',
                'fi',
                'npm config set @pipeline-builder:registry=https://registry.npmjs.org/',
            ].join('\n'),
        };
    }

    /**
     * JOB-level env + service containers for every job whose steps reach
     * `nx build` / `nx test` (each project's `build` runs its tests).
     *
     * - `RUN_MONGO_INTEGRATION`: the Mongo integration tier (mongodb-memory-server,
     *   in-process — no service). Its gate FAILS on a runner when unset
     *   (platform/test/helpers/integration-gate.ts and the per-service copies).
     * - `API_CORE_TEST_REDIS_URL` + a `redis:7-alpine` service: api-core's
     *   real-Redis suites (durable event bus XPENDING/XRANGE shapes, the SSE
     *   ticket Lua script, `incrWindow` TTL healing). Their gate
     *   (packages/api-core/test/helpers/redis-gate.ts) likewise FAILS on a runner
     *   when the URL is missing, so dropping either half of this turns CI red.
     *
     * The port is published as a fixed `6379:6379` mapping so the URL can be a
     * plain job-level literal: the `job.services.*.ports` context that would
     * resolve an ephemeral host port is not available in `jobs.<id>.env`.
     * projen types `ports` as `number[]` but emits it verbatim, hence the cast
     * (a bare `6379` would publish to a random host port).
     */
    private static readonly TEST_TIER = {
        env: {
            RUN_MONGO_INTEGRATION: 'true',
            API_CORE_TEST_REDIS_URL: 'redis://127.0.0.1:6379',
        },
        services: {
            redis: {
                image: 'redis:7-alpine',
                ports: ['6379:6379'] as unknown as number[],
                // GitHub's `services.<id>.options` is ONE string of `docker create`
                // flags; projen types it `string[]` and emits a YAML list, which is
                // not the documented shape — so it is joined and cast like `ports`.
                // The health check makes the runner wait for PONG before any step.
                options: [
                    '--health-cmd "redis-cli ping"',
                    '--health-interval 5s',
                    '--health-timeout 3s',
                    '--health-retries 10',
                ].join(' ') as unknown as string[],
            },
        },
    };

    /** `env` every DIFF_BASE step needs (the push `before` SHA). */
    private static readonly DIFF_BASE_ENV = { PUSH_BEFORE: '${{ github.event.before }}' };

    /** Checkout + toolchain + frozen install — the side-effect-free CI prelude. */
    private ciSetupSteps(): JobStep[] {
        return [
            {
                name: 'Disable Nx telemetry and daemon',
                run: 'echo NX_TELEMETRY_DISABLED=1 >> $GITHUB_ENV && echo NX_DAEMON=false >> $GITHUB_ENV',
            },
            {
                // Full history so the diff base (DIFF_BASE) is reachable.
                name: 'Checkout repository',
                uses: ACTIONS.checkout,
                with: {
                    'fetch-depth': 0,
                },
            },
            {
                name: 'Setup pnpm',
                uses: ACTIONS.setupPnpm,
                with: {
                    version: this.pnpmVersion,
                },
            },
            {
                name: 'Setup node',
                uses: ACTIONS.setupNode,
                with: {
                    cache: 'pnpm',
                    'node-version': this.nodeVersion,
                    'package-manager-cache': 'pnpm',
                },
            },
            Workflow.configureNpmStep(),
            {
                name: 'Install dependencies',
                run: 'pnpm install --frozen-lockfile',
            },
        ];
    }

    /**
     * Per-PR / push-to-main merge gate: the affected projects' BUILD target.
     *
     * `build` (not `test`) because it is the whole contract — tsc compile, jest,
     * eslint — and tests alone do not type-check (ts-jest transpiles only; the
     * 2026-09-16 incident let nine tsc errors reach main behind a green test
     * run). Upstream libs build first (`dependsOn: ['^build']`).
     *
     * SIDE-EFFECT-FREE: no tag pruning, no publish, no cache deletion, no pushes.
     *
     * @returns Job configuration object
     */
    private createTestGateJob() {
        return {
            name: 'build (compile + test + lint)',
            runsOn: ['ubuntu-latest'],
            // JOB-level, not per step: the Mongo integration gate FAILS on a GitHub
            // Actions runner when this is unset rather than skipping silently
            // (platform/test/helpers/integration-gate.ts), so ANY step here that
            // reaches `nx build`/`nx test` must carry it. Setting it once on the job
            // means a step added later cannot miss it — which is precisely the
            // "a new workflow forgets it" failure the gate was written to catch.
            // The real-Redis gate works the same way (see TEST_TIER).
            env: { ...Workflow.TEST_TIER.env },
            services: Workflow.TEST_TIER.services,
            permissions: {
                contents: JobPermission.READ,
                packages: JobPermission.READ,
            },
            steps: [
                ...this.ciSetupSteps(),
                this.nxCacheStep(),
                {
                    name: 'Build affected projects',
                    run: `${Workflow.DIFF_BASE}; if [ -n "$BASE" ]; then pnpm nx affected -t build --base "$BASE" --head HEAD --verbose; else pnpm nx run-many -t build --all --verbose; fi`,
                    // Run the DB-backed integration suites too. They self-skip unless
                    // this is set and use mongodb-memory-server (an ephemeral in-process
                    // mongod — no external service), so CI is the right place to run
                    // them; local `pnpm test` stays fast (env unset). The pipeline-manager
                    // integration test needs a LIVE platform (PLATFORM_URL) and correctly
                    // stays skipped here.
                    env: { ...Workflow.DIFF_BASE_ENV },
                },
            ],
        };
    }

    /**
     * Deploy gate — the ONE CI job for the deploy/ tree. Runs when anything
     * under deploy/ (or the contract suites, the generators, the workflows, or
     * the masking patterns promtail is generated from) changed:
     *   - the deploy-contracts suites (manifests, compose, env, shell tooling,
     *     per-target config copies);
     *   - every k8s target rendered with kustomize, and compose config;
     *   - the generated files (promtail masking, index.md) against their
     *     generators;
     *   - the observability configs against their pinned images
     *     (validate-configs.sh: loki / amtool / promtool incl. rule tests);
     *   - shellcheck over every deploy script.
     *
     * @returns Job configuration object
     */
    private createDeployContractsJob() {
        const changed = "steps.changes.outputs.deploy == 'true'";
        return {
            name: 'deploy contracts',
            runsOn: ['ubuntu-latest'],
            permissions: {
                contents: JobPermission.READ,
                packages: JobPermission.READ,
            },
            steps: [
                ...this.ciSetupSteps(),
                {
                    id: 'changes',
                    name: 'Detect deploy changes',
                    run: `${Workflow.DIFF_BASE}; if [ -z "$BASE" ] || ! git diff --quiet "$BASE" HEAD -- deploy/ test/deploy-contracts/ scripts/ .github/workflows/ README.md index.md packages/api-core/src/utils/sensitive-patterns.ts projenrc/ .projenrc.ts package.json renovate.json SECURITY.md platform/Dockerfile frontend/Dockerfile \':(glob)api/*/Dockerfile\'; then echo deploy=true >> $GITHUB_OUTPUT; else echo deploy=false >> $GITHUB_OUTPUT; fi`,
                    env: Workflow.DIFF_BASE_ENV,
                },
                {
                    name: 'Deploy contract tests',
                    if: changed,
                    run: 'cd test/deploy-contracts && NODE_OPTIONS=--experimental-vm-modules npx jest --coverage=false --ci',
                },
                {
                    // Rendering proves the kustomization BUILDS. kubeconform then
                    // proves what it built is a valid API object — a typo in a field
                    // name, a wrong apiVersion or a misspelled enum renders perfectly
                    // and is rejected (or silently ignored) by the API server.
                    //
                    // The CRD catalog matters more than the built-in schemas here:
                    // without it 175 of 783 objects are SKIPPED, and they are the
                    // ones carrying the security posture — every Istio
                    // AuthorizationPolicy, the KEDA ScaledObjects, the EKS NodeClass.
                    // No -ignore-missing-schemas: a schema that cannot be fetched
                    // must fail, not quietly downgrade to "skipped".
                    //
                    // kubeconform itself is pinned by version AND digest (it was
                    // `:latest`): a CI gate that pulls whatever the tag points at
                    // today can change its verdict — or its code — without a diff
                    // here. Renovate (renovate.json) proposes the bumps.
                    name: 'Render and schema-check every k8s target',
                    if: changed,
                    run: [
                        // Rendered as the deploy scripts apply it — kustomize, THEN the
                        // deploy-time token substitution, with representative values.
                        // Validating the raw kustomize output sent `${TOKEN}`s to the
                        // schema as strings (`suspend: ${ASK_SCHEDULE_SUSPEND}` is not a
                        // boolean), failing every deploy change. See the script header.
                        'for t in deploy/local/minikube deploy/aws/ec2 deploy/aws/eks; do',
                        '  echo "render $t"',
                        '  bash deploy/bin/render-for-schema-check.sh "$t" > "/tmp/$(basename "$t").yaml"',
                        'done',
                        "docker run --rm -v /tmp:/t:ro ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e -strict -summary -schema-location default -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' /t/minikube.yaml /t/ec2.yaml /t/eks.yaml",
                    ].join('\n'),
                },
                {
                    name: 'Validate docker-compose',
                    if: changed,
                    run: 'cp deploy/local/docker/.env.example "$RUNNER_TEMP/pb.env" && docker compose --env-file "$RUNNER_TEMP/pb.env" -f deploy/local/docker/docker-compose.yml config -q',
                },
                {
                    // gen-alloy-masking reads api-core's BUILT patterns.
                    name: 'Generated files are current',
                    if: changed,
                    run: 'node scripts/gen-readme-index.mjs --check && npx nx run @pipeline-builder/api-core:post-compile && node scripts/gen-alloy-masking.mjs --check',
                },
                {
                    name: 'Validate observability configs',
                    if: changed,
                    run: 'deploy/bin/validate-configs.sh',
                },
                {
                    // The ec2 target is 68 CloudFormation resources and nothing
                    // validated them: a bad Ref or a malformed policy surfaced as a
                    // failed stack mid-deploy, after the cluster was half-built.
                    name: 'Validate the CloudFormation template',
                    if: changed,
                    run: 'pipx run cfn-lint deploy/aws/ec2/template.yaml',
                },
                {
                    // -S warning, not -S error. The corpus was clean of errors the
                    // whole time this ran at -S error, so the level caught nothing;
                    // the real findings (a masked attach-role-policy failure, an
                    // unused documented output) were all warnings and sailed through.
                    name: 'Shellcheck deploy scripts',
                    if: changed,
                    // `git ls-files`, not `find`: deploy/ also holds gitignored local
                    // artifacts (deploy/pipeline-builder/ is the sparse clone the
                    // targets make), and `find` lints whatever happens to be on the
                    // runner. This lints exactly what is committed.
                    run: "git ls-files -z 'deploy/**/*.sh' | xargs -0 shellcheck -x -S warning",
                },
            ],
        };
    }

    /**
     * Dockerfile smoke build — runs when a service Dockerfile changed. The
     * release is the only other place these are built, and it runs on demand,
     * so a broken FROM digest, a bad checksum pin or a typo would otherwise
     * surface mid-release. The build context is stubbed (an empty
     * `.docker-build` bundle / Next standalone tree): this proves the Dockerfile
     * and everything it fetches, not the app — `build` above proves the app.
     *
     * Each smoke-built image is also scanned with the release's pinned grype,
     * failing on fixable findings at/above GRYPE_FAIL_ON — the same bar the release gate applies,
     * so a base-image or apt change that would fail the release fails the PR
     * that introduced it instead. The app bundle is stubbed, so this covers the
     * base image and everything the Dockerfile installs (the npm graph is
     * covered by security-audit.yml).
     *
     * @returns Job configuration object
     */
    private createDockerSmokeJob() {
        return {
            name: 'dockerfile smoke build',
            runsOn: ['ubuntu-latest'],
            permissions: {
                contents: JobPermission.READ,
            },
            steps: [
                {
                    name: 'Checkout repository',
                    uses: ACTIONS.checkout,
                    with: {
                        'fetch-depth': 0,
                    },
                },
                {
                    name: 'Install grype',
                    run: ['set -euo pipefail', ...Workflow.INSTALL_GRYPE].join(' && '),
                    env: Workflow.GRYPE_ENV,
                },
                {
                    name: 'Smoke-build and scan changed Dockerfiles',
                    run: [
                        'set -euo pipefail',
                        Workflow.CHECK_GRYPE_FAIL_ON,
                        Workflow.DIFF_BASE,
                        // Service Dockerfiles only: plugin images (deploy/plugins) and the
                        // managed toolchain release (deploy/toolchain — cdk-synth builds FROM
                        // a bootstrap tag only plugin-catalog.yml builds) have their own pipeline.
                        'if [ -n "$BASE" ]; then FILES=$(git diff --name-only "$BASE" HEAD | grep -E \'(^|/)Dockerfile$\' | grep -vE \'^deploy/(plugins|toolchain)/\' || true); else FILES=$(git ls-files | grep -E \'(^|/)Dockerfile$\' | grep -vE \'^deploy/(plugins|toolchain)/\'); fi',
                        'if [ -z "$FILES" ]; then echo "No service Dockerfile changed."; exit 0; fi',
                        'failed=""',
                        'for f in $FILES; do [ -f "$f" ] || continue; d=$(dirname "$f"); echo "::group::docker build $f"; mkdir -p "$d/.docker-build/node_modules" "$d/.docker-build/lib" "$d/.next/standalone" "$d/.next/static" "$d/public"; if grep -qE \'^COPY[^#]* docs/ \' "$f" && [ ! -e "$d/docs" ]; then cp -R docs "$d/docs"; fi; [ -f "$d/.docker-build/package.json" ] || echo \'{}\' > "$d/.docker-build/package.json"; tag="pb-smoke:d-$(printf %s "$d" | tr -c \'a-zA-Z0-9\' \'-\')"; docker buildx build --platform linux/amd64 --load -t "$tag" -f "$f" "$d"; echo "::endgroup::"; echo "::group::grype $f"; grype "docker:$tag" --only-fixed --fail-on "$GRYPE_FAIL_ON" || failed="$failed $f"; echo "::endgroup::"; done',
                        'if [ -n "$failed" ]; then echo "::error::fixable vulnerabilities at/above $GRYPE_FAIL_ON in:$failed"; exit 1; fi',
                    ].join('; '),
                    env: { ...Workflow.DIFF_BASE_ENV, ...Workflow.GRYPE_FAIL_ON_ENV },
                },
            ],
        };
    }

    /**
     * Creates common bootstrap steps used across all jobs.
     *
     * These steps set up the environment for every job:
     * 1. **Checkout**: Clones repository with full git history (for Nx affected)
     * 2. **Setup PNPM**: Installs specified PNPM version
     * 3. **Setup Node.js**: Configures Node.js with PNPM caching
     * 4. **Configure .npmrc**: Sets up authentication for private packages
     * 5. **Install deps**: `pnpm install --frozen-lockfile` — a release builds
     *    exactly the dependency set the lockfile pins, or fails
     * 6. **Set git user**: Configures git for version commits
     * 7. **Prune tags**: Deletes git tags older than 15 days, always keeping
     *    each project's newest release/* tag (nx release reads it)
     *
     * Cache Strategy:
     * - Uses the PNPM content-addressable store (setup-node cache). There is no
     *   "Clear cache" step any more: it deleted EVERY Actions cache in the repo
     *   (including the GHA-backed buildx layer cache docker:publish relies on) at
     *   the start of every job, so each release ran cold, and it needed a write
     *   token for no build reason.
     *
     * Authentication:
     * - Uses GHRC_TOKEN secret for GitHub package registry
     * - Uses GHRC_TOKEN_ENCODED secret for npm authentication
     *
     * @returns Array of job steps common to all jobs
     */
    /**
     * Restore/save the Nx task cache (`.nx/cache` + its `.nx/workspace-data`
     * index) across runs. `nx affected -t build` also runs `^build` for every
     * UNCHANGED upstream library, and `build` includes that library's full test
     * suite, so without a persisted cache every run recompiled and retested
     * api-core & co. from scratch. With it, an upstream lib whose nx-hashed inputs
     * did not change is restored instead. Keyed by lockfile + commit; restore-keys
     * fall back to the newest cache for the same lockfile, then any. GitHub scopes
     * caches per branch, so a PR cannot seed main's.
     */
    private nxCacheStep(): JobStep {
        return {
            name: 'Restore Nx cache',
            uses: ACTIONS.cache,
            with: {
                path: '.nx/cache\n.nx/workspace-data',
                'key': "nx-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}-${{ github.sha }}",
                'restore-keys': "nx-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}-\nnx-${{ runner.os }}-",
            },
        };
    }

    private bootstrapSteps(): JobStep[] {

        return [
            {
                // Disable Nx telemetry prompt and daemon for non-interactive CI.
                // Without these the first nx invocation hangs on "Share usage data?"
                // and the daemon adds startup overhead + stale-state risk in
                // ephemeral runners. Set via $GITHUB_ENV so all subsequent steps
                // (and any tools they spawn) inherit the values.
                name: 'Disable Nx telemetry and daemon',
                run: 'echo NX_TELEMETRY_DISABLED=1 >> $GITHUB_ENV && echo NX_DAEMON=false >> $GITHUB_ENV',
            },
            {
                name: 'Checkout repository',
                uses: ACTIONS.checkout,
                with: {
                    ref: 'main',
                    'fetch-depth': 0,
                },
            },
            {
                name: 'Setup pnpm',
                uses: ACTIONS.setupPnpm,
                with: {
                    version: this.pnpmVersion,
                },
            },
            {
                name: 'Setup node',
                uses: ACTIONS.setupNode,
                with: {
                    cache: 'pnpm',
                    'node-version': this.nodeVersion,
                    'package-manager-cache': 'pnpm',
                },
            },
            Workflow.configureNpmStep(),
            {
                // Frozen: the release must build exactly what pnpm-lock.yaml pins.
                // `--no-frozen-lockfile` let CI silently resolve a DIFFERENT
                // dependency set than the one reviewed (and audited by
                // security-audit.yml) and then publish it. NOTE there is no
                // release-age quarantine behind this any more —
                // pnpm-workspace.yaml sets minimumReleaseAge: 0 (projenrc/pnpm.ts).
                name: 'Install dependencies',
                run: 'pnpm install --frozen-lockfile',
            },
            {
                name: 'Set git user',
                run: 'git config user.name "ci" && git config user.email "mwashburn160@gmail.com"',
            },
            {
                // Prune old tags, but NEVER a project's newest release tag.
                // `nx release` derives each project's current version from its
                // latest `release/{projectName}/{version}` tag; deleting every
                // tag older than 15 days removed that tag for any project not
                // released in the window, and the next release mis-detected
                // its version. So: release/* tags are grouped by project (the
                // tag minus its last `/version` segment) and the newest one
                // per project is always kept; only OLDER release tags and
                // other tags past the cutoff are deleted.
                name: 'Prune tags older than 15 days',
                run: [
                    'set -euo pipefail',
                    'CUTOFF_DATE="$(date -d "15 days ago" +%s)"',
                    'SEEN="|"',
                    'PRUNED=0',
                    'while read -r TAG DATE; do',
                    '  case "$TAG" in',
                    '    release/*)',
                    '      PROJECT="${TAG%/*}"',
                    '      case "$SEEN" in *"|$PROJECT|"*) ;; *) SEEN="$SEEN$PROJECT|"; continue ;; esac',
                    '      ;;',
                    '  esac',
                    '  if [ "$DATE" -lt "$CUTOFF_DATE" ]; then',
                    '    echo "Deleting tag $TAG created on $(date -d "@$DATE")"',
                    '    git tag -d "$TAG"',
                    '    PRUNED=$((PRUNED + 1))',
                    '  fi',
                    // Newest first, so the first release/* tag seen per project is its latest.
                    'done < <(git for-each-ref --sort=-creatordate --format="%(refname:short) %(creatordate:unix)" refs/tags)',
                    'if [ "$PRUNED" -gt 0 ]; then git push origin --tags --prune; fi',
                ].join('\n'),
            },
        ];
    }
}