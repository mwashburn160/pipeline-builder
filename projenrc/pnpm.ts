// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * PNPM Workspace Configuration
 *
 * This module supplies the contents of the `pnpm-workspace.yaml` file that
 * defines which directories are part of the PNPM workspace.
 *
 * PNPM workspaces enable:
 * - Shared dependency management across packages
 * - Workspace protocol for linking internal packages (workspace:*)
 * - Centralized lockfile for consistent installs
 * - Efficient disk space usage with content-addressable storage
 *
 * projen owns the FILE: `NodePackage` gives every pnpm project a
 * `PnpmWorkspaceYaml` component (carrying its `onlyBuiltDependencies`
 * allowlist), so creating a second file at that path throws "There is already a
 * file under pnpm-workspace.yaml". These settings are therefore passed INTO
 * projen's component via the root project's `pnpmOptions.workspaceYamlOptions`.
 * That is the only seam that works: `file.addOverride` is silently dropped for
 * an otherwise-empty `omitEmpty` file (ObjectFile.synthesizeContent merges
 * overrides only into an already non-empty object) and the file is then deleted.
 *
 * @see https://pnpm.io/workspaces
 */

import path from 'path';
import { Project } from 'projen';
import { PnpmWorkspaceYamlSchemaVerifyDepsBeforeRun, type PnpmWorkspaceYamlOptions } from 'projen/lib/javascript';

/**
 * Workspace package paths. Filled by {@link setWorkspacePackages} once the
 * subprojects exist — the SAME array instance is handed to projen below, and
 * its contents are read at synthesis time, so the later write is picked up.
 */
const workspacePackages: string[] = [];

/**
 * `pnpm-workspace.yaml` contents for the root project's `pnpmOptions`, typed by
 * projen's own pnpm-workspace schema. The pnpm version itself is pinned by the
 * root package.json `packageManager` field.
 */
export const pnpmWorkspaceYamlOptions: PnpmWorkspaceYamlOptions = {
  // Each subproject's path relative to the root (see setWorkspacePackages).
  packages: workspacePackages,
  // pnpm blocks dependency build/postinstall scripts unless each is explicitly
  // approved here (else `ERR_PNPM_IGNORED_BUILDS` fails install).
  // These have legitimate native/codegen build steps the toolchain relies on.
  allowBuilds: {
    // jest's optional native file watcher, via jest-haste-map — dev-only, and
    // reached by every project's test run. Surfaced by the pnpm 10 -> 12 bump:
    // nothing about the dependency changed, pnpm simply stopped tolerating an
    // unapproved build script that had been silently skipped.
    '@parcel/watcher': true,
    // DENIED, deliberately listed as `false` rather than omitted (an unlisted
    // build script fails install with ERR_PNPM_IGNORED_BUILDS). Scarf's
    // postinstall is install-time usage telemetry — a network call home from
    // every `pnpm install`, CI included — with nothing the toolchain needs.
    '@scarf/scarf': false,
    '@swc/core': true,
    esbuild: true,
    'mongodb-memory-server': true,
    'msgpackr-extract': true,
    nx: true,
    protobufjs: true,
    sharp: true,
    'unrs-resolver': true,
  },
  // Explicitly off: when on, pnpm installs before every `pnpm run/exec/nx`, and
  // in CI that pre-run install reconciles node_modules in prod mode — pruning
  // devDeps (incl. `nx`) → `Command "nx" not found` in the docker:verify job.
  // Deps are installed explicitly in the bootstrap step. (A pnpm-workspace.yaml
  // setting; `.npmrc` is not consulted for it.)
  verifyDepsBeforeRun: PnpmWorkspaceYamlSchemaVerifyDepsBeforeRun.fromBoolean(false),
  // Supply-chain quarantine: REMOVED (was `minimumReleaseAge: 1440`).
  //
  // It refused any registry version younger than 24h, on the reasoning that
  // most compromised-release and typosquat incidents are caught and yanked
  // within hours, so a cooling-off window kept a poisoned just-published
  // version out of the lockfile without anyone having to notice it.
  //
  // Removed by request so an upgrade can take a release the day it ships. The
  // trade is explicit: a package published minutes ago is now installable, and
  // that is precisely the window the policy covered. The exclusion list went
  // with it — it existed only to let specific scopes opt OUT of a rule that no
  // longer applies to anyone.
  //
  // pnpm 12 validated the whole LOCKFILE against this, not just resolution, so
  // this also means a `--frozen-lockfile` install no longer fails on a pinned
  // version that is merely "too new".
  //
  // IT MUST BE 0, NOT ABSENT. Deleting the key does not disable the policy —
  // pnpm 12 applies a 24h window by DEFAULT, so an absent setting still fails
  // the install with ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION and a cutoff
  // exactly one day back. Verified: removing the line entirely left 37 lockfile
  // entries rejected. 0 is the only way to turn it off.
  minimumReleaseAge: 0,
  // Force a transitive dep onto a fixed release, ONLY where no newer parent
  // takes the fix (every parent below is already at its latest). SCOPED BY
  // MAJOR (`name@7`), never bare, so a line no advisory touches is left alone.
  // Each clears `pnpm audit` (security-audit.yml); drop it once the parent
  // moves past the vulnerable range on its own.
  // - cross-spawn@7 → 7.1.2: GHSA-ghv9-86vm-4v8m (Critical), via eslint and
  //   foreground-child (test tooling).
  // - ws@8 → 8.23.1: GHSA-37g9-w4hg-h9qr (High), via jsdom
  //   (jest-environment-jsdom) and the reporting service's puppeteer-core.
  // - ip-address@10 → 10.7.7: GHSA-rxp7-6hxx-x8q5 (Moderate), via socks
  //   (puppeteer-core's proxy agent).
  // - glob@10, @13, @14 → 14.0.7: GHSA-3g3m-2fjr-6pw4 (fixed >=13.0.7) and
  //   GHSA-qxr8-q827-836c (fixed >=14.0.6), so 14.0.7 is the first release
  //   outside both; via jest-config, jest-runtime and test-exclude.
  // - minimatch@9, @10 → 11.0.10: GHSA-g3hv-75wg-m249 (fixed >=11.0.1) and
  //   GHSA-c859-jr93-m5j4 (fixed >=11.0.8), via glob and test-exclude.
  // - @esbuild-kit/core-utils>esbuild → 0.28.2: GHSA-67mh-4wv8-2f99 (Moderate,
  //   dev server), only under drizzle-kit's loader; scoped to that parent so the
  //   repo's own esbuild is untouched.
  overrides: {
    'cross-spawn@7': '7.1.2',
    'ws@8': '8.23.1',
    'ip-address@10': '10.7.7',
    'glob@10': '14.0.7',
    'glob@13': '14.0.7',
    'glob@14': '14.0.7',
    'minimatch@9': '11.0.10',
    'minimatch@10': '11.0.10',
    '@esbuild-kit/core-utils>esbuild': '0.28.2',
  },
  // There is NO release-age quarantine and no per-scope exclusion list (see
  // minimumReleaseAge above). What is left of supply-chain screening for the
  // npm graph is: the frozen lockfile (CI installs exactly what was reviewed),
  // the explicit allowBuilds list (no unreviewed install scripts), and
  // security-audit.yml (`pnpm audit` on every PR and weekly) — all of which
  // act on KNOWN advisories, none of which stops a malicious version published
  // minutes ago from being taken by the next upgrade.
};

/**
 * Record every subproject path in the workspace. Call AFTER the subprojects are
 * constructed — they are discovered from `root.subprojects`.
 *
 * @param root - The root project that contains all subprojects
 */
export function setWorkspacePackages(root: Project): void {
  workspacePackages.length = 0;
  workspacePackages.push(
    ...root.subprojects.map(project => path.relative(root.outdir, project.outdir)),
  );
}
