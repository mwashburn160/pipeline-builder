// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The repository moved from github.com/mwashburn160/pipeline-builder to
 * github.com/Pipeline-Builder-Holdings/pipeline-builder. GitHub redirects the
 * old repo URL only until someone recreates it, the old GitHub Pages site
 * (mwashburn160.github.io/pipeline-builder) no longer resolves at all, and npm
 * provenance rejects a publish whose package.json `repository.url` names a
 * different repo than the one the workflow runs in.
 *
 * The release images still live under ghcr.io/mwashburn160 — moving them is a
 * separate step — so references to THAT owner are allowed; everything else that
 * names the old owner is drift.
 */

import { execFileSync } from 'child_process';
import { describe, it, expect } from '@jest/globals';
import { read, REPO_ROOT } from '../src/index.js';

const NEW_SLUG = 'Pipeline-Builder-Holdings/pipeline-builder';
const LEGACY_SLUG = 'mwashburn160/pipeline-builder';
const SELF = 'test/deploy-contracts/test/repo-transfer-contract.test.ts';
const SIGNATURE_VERIFIER = 'deploy/bin/verify-image-signatures.sh';

/** Old-owner uses that are still correct: the image namespace and the CI commit email. */
const ALLOWED: RegExp[] = [
  /ghcr\\?\.io(?:\\?\/v2)?\\?\/mwashburn160/gi, // image refs (also as an escaped regex literal)
  /repository%3Amwashburn160/gi, // a ghcr token scope for those images
  /mwashburn160@gmail\.com/gi, // CI commit identity
];
/** A bare owner name is allowed only as the ghcr image owner / registry login. */
const OWNER_CONTEXT = /GHCR_USER|ghcr_user|\bOWNER\b|\bowner\b/;
const BARE_OWNER = /mwashburn160(?![\w./-])/gi;

/** Every tracked line naming the old owner: [file, line, text]. */
function oldOwnerLines(): Array<[string, number, string]> {
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-n', '-I', '-i', 'mwashburn160'], {
      cwd: REPO_ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    if ((e as { status?: number }).status === 1) return []; // no matches
    throw e;
  }
  return out.split('\n').filter(Boolean).map((l) => {
    const m = /^([^:]+):(\d+):(.*)$/.exec(l)!;
    return [m[1], Number(m[2]), m[3]];
  });
}

describe('repo transfer to Pipeline-Builder-Holdings', () => {
  it('names the old owner only for the ghcr images, CI email and legacy signer', () => {
    const drift = oldOwnerLines()
      .filter(([file]) => file !== SELF)
      .filter(([file, , text]) => {
        let rest = text;
        for (const re of ALLOWED) rest = rest.replace(re, '');
        if (OWNER_CONTEXT.test(rest)) rest = rest.replace(BARE_OWNER, '');
        if (file === SIGNATURE_VERIFIER) rest = rest.split(LEGACY_SLUG).join('');
        if (file === '_config.yml') rest = rest.replace(/username:\s*mwashburn160/, '');
        return /mwashburn160/i.test(rest);
      })
      .map(([file, line, text]) => `${file}:${line}: ${text.trim().slice(0, 160)}`);
    expect(drift).toEqual([]);
  });

  it('never links the retired GitHub Pages site', () => {
    const retiredSite = 'mwashburn160.github.io';
    expect(oldOwnerLines().filter(([file, , text]) => file !== SELF && text.toLowerCase().includes(retiredSite))).toEqual([]);
  });

  it('verifies image signatures against the new repo first, the legacy repo only as a fallback', () => {
    const verify = read(SIGNATURE_VERIFIER);
    expect(verify).toContain(`REPO_SLUG="\${IMAGE_SIGNING_REPO:-${NEW_SLUG}}"`);
    expect(verify).toContain(`LEGACY_REPO_SLUG="\${IMAGE_SIGNING_LEGACY_REPO-${LEGACY_SLUG}}"`);
    expect(verify.indexOf('IDENTITIES=("https://github.com/${REPO_SLUG}/'))
      .toBeLessThan(verify.indexOf('IDENTITIES+=("https://github.com/${LEGACY_REPO_SLUG}/'));
  });

  it('points the CLI and published packages at the new repo', () => {
    expect(read('packages/pipeline-manager/src/agent/bootstrap.ts')).toContain(`https://github.com/${NEW_SLUG}.git`);
    expect(read('packages/pipeline-manager/src/commands/upgrade.ts')).toContain(`https://github.com/${NEW_SLUG}'`);
    expect(read('.projenrc.ts')).toContain(`repository: 'git+https://github.com/${NEW_SLUG}.git'`);
  });
});
