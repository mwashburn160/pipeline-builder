// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import readline from 'readline';
import { errorMessage, githubOwnerProblem, githubTokenSecretName as sharedGithubTokenSecretName } from '@pipeline-builder/api-core';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Command } from 'commander';
import { auditLog } from '../utils/audit-log.js';
import { resolveAwsRegion } from '../utils/aws-env.js';
import { upsertSecret } from '../utils/aws-secrets.js';
import { createAuthenticatedClientAsync, printCommandHeader, printSslWarning, withProfileOption, withRegionOption, withSslOptions } from '../utils/command-utils.js';
import { ERROR_CODES, handleError } from '../utils/error-handler.js';
import { printInfo, printSuccess } from '../utils/output-utils.js';
import { ensurePlatformToken } from '../utils/platform-secret.js';
import { resolveOrganizationId } from '../utils/service-account.js';

/**
 * `infra store-github-token` — store a GitHub token under the name the
 * platform reads it by: the org default `pipeline-builder/<orgId>/github-token`,
 * or with `--owner <owner>` that owner's `pipeline-builder/<orgId>/github-token/<owner>`
 * (a fine-grained token is scoped to one owner). A GitHub source without its
 * own `token` authenticates with the owner's secret when it exists, else the
 * default (chosen at deploy), and DORA lead time reads them in the same order.
 * Stored as a RAW string — both read the value as is.
 *
 * The token is read from stdin (piped) or a hidden prompt, never from argv, so
 * it never lands in shell history or a process listing, and it is never printed.
 */

/** How long the optional GitHub check may take. */
const VERIFY_TIMEOUT_MS = 5_000;

/** Scopes a classic token needs for a CodePipeline GitHub source (read the repo, manage its webhook). */
const REQUIRED_CLASSIC_SCOPES = ['repo', 'admin:repo_hook'] as const;

/** `pipeline-builder/<orgId>/github-token[/<owner>]` under this CLI's secrets prefix (api-core `githubTokenSecretName`). */
export function githubTokenSecretName(orgId: string, owner?: string): string {
  return sharedGithubTokenSecretName(orgId, owner, CoreConstants.SECRETS_PATH_PREFIX);
}

/**
 * The token: piped stdin when stdin is not a terminal, else a hidden prompt.
 * Trimmed; an empty one is refused.
 */
export async function readGithubToken(io: { isTTY: boolean; readStdin: () => Promise<string>; prompt: () => Promise<string> }): Promise<string> {
  const token = (io.isTTY ? await io.prompt() : await io.readStdin()).trim();
  if (!token) throw new Error('No GitHub token given: pipe it on stdin (e.g. `gh auth token | …`) or type it at the prompt.');
  return token;
}

/**
 * The classic-token scopes the GitHub source needs that GitHub's
 * `X-OAuth-Scopes` header does not list; null when the header is absent
 * (a fine-grained token: GitHub does not say).
 */
export function missingGithubScopes(header: string | undefined | null): string[] | null {
  if (header === undefined || header === null) return null;
  const granted = new Set(header.split(',').map((s) => s.trim()).filter(Boolean));
  return REQUIRED_CLASSIC_SCOPES.filter((s) => !granted.has(s));
}

/** What the GitHub check found. */
export type GithubTokenCheck =
  | { ok: true; login: string; missingScopes: string[] | null; ownerVisible?: boolean }
  | { ok: false; reason: string };

/**
 * `GET https://api.github.com/user` with the token, under a short timeout; with
 * an `owner`, also whether the token can see it (`/orgs/<owner>`, else
 * `/users/<owner>`).
 */
export async function verifyGithubToken(token: string, owner?: string, fetchImpl: typeof fetch = fetch): Promise<GithubTokenCheck> {
  const get = (path: string) => fetchImpl(`https://api.github.com${path}`, {
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json', 'User-Agent': 'pipeline-manager' },
    signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
  });
  try {
    const res = await get('/user');
    if (res.status === 401) return { ok: false, reason: 'GitHub rejected the token (401): it is invalid, expired or revoked.' };
    if (!res.ok) return { ok: false, reason: `GitHub answered ${res.status} for the token check.` };
    const body = await res.json() as { login?: string };
    const check = { ok: true as const, login: body.login ?? 'unknown', missingScopes: missingGithubScopes(res.headers.get('x-oauth-scopes')) };
    if (owner === undefined) return check;
    const path = encodeURIComponent(owner);
    const ownerVisible = (await get(`/orgs/${path}`)).ok || (await get(`/users/${path}`)).ok;
    return { ...check, ownerVisible };
  } catch (err) {
    return { ok: false, reason: `Could not reach GitHub to check the token (${errorMessage(err)}). Re-run with --no-verify to store it unchecked.` };
  }
}

/** What {@link runStoreGithubToken} needs from the outside world. */
export interface StoreGithubTokenDeps {
  orgId: () => Promise<string>;
  token: () => Promise<string>;
  verify: (token: string, owner?: string) => Promise<GithubTokenCheck>;
  upsert: (secretName: string, value: string, region: string) => Promise<'created' | 'updated'>;
  print: (line: string) => void;
}

/** Resolve the org, read and (optionally) check the token, write it to each region. Prints names, never the value. */
export async function runStoreGithubToken(
  opts: { regions: string[]; verify: boolean; owner?: string },
  deps: StoreGithubTokenDeps,
): Promise<{ secretName: string; regions: Array<{ region: string; outcome: 'created' | 'updated' }> }> {
  if (opts.owner !== undefined) {
    const problem = githubOwnerProblem(opts.owner);
    if (problem) throw new Error(`--owner "${opts.owner}": ${problem}`);
  }
  const owner = opts.owner?.toLowerCase();
  const secretName = githubTokenSecretName(await deps.orgId(), owner);
  const token = await deps.token();
  if (opts.verify) {
    const check = await deps.verify(token, owner);
    if (!check.ok) throw new Error(check.reason);
    deps.print(`GitHub accepted the token (user ${check.login}).`);
    if (owner !== undefined && check.ownerVisible === false) {
      deps.print(`The token cannot see the GitHub owner "${owner}" — check the token is issued for (or has access to) that owner's repositories.`);
    }
    if (check.missingScopes === null) {
      deps.print('GitHub does not list a fine-grained token\'s permissions: make sure it can read the repository (Contents) and manage its webhooks.');
    } else if (check.missingScopes.length > 0) {
      deps.print(`The token is missing the scopes ${check.missingScopes.join(', ')}: a GitHub source needs repo and admin:repo_hook.`);
    }
  }
  const regions: Array<{ region: string; outcome: 'created' | 'updated' }> = [];
  for (const region of opts.regions) {
    const outcome = await deps.upsert(secretName, token, region);
    regions.push({ region, outcome });
    deps.print(`${outcome === 'created' ? 'Created' : 'Updated'} ${secretName} in ${region}.`);
  }
  return { secretName, regions };
}

/** All of stdin, as text. */
async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/** One line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let asked = false;
    out._writeToOutput = (s: string) => {
      // Write the question once; mask everything typed after it.
      if (!asked) { out.output.write(s); asked = true; }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

/**
 * Register `infra store-github-token`.
 *
 * @example
 * gh auth token | pipeline-manager infra store-github-token --region us-east-1
 * gh auth token | pipeline-manager infra store-github-token --region us-east-1 --owner acme   # one owner's (fine-grained) token
 * pipeline-manager infra store-github-token --region us-east-1 --regions us-east-1,eu-west-2   # prompts, hidden
 */
export function storeGithubToken(program: Command): void {
  withSslOptions(
    withProfileOption(
      withRegionOption(program
        .command('store-github-token')
        .description('Store a GitHub token in AWS Secrets Manager as the org default pipeline-builder/<orgId>/github-token, or with --owner as pipeline-builder/<orgId>/github-token/<owner> (read by GitHub sources without a token — the owner\'s first — and by DORA lead time). The token is read from stdin or a hidden prompt, never an argument')
        .option('--owner <github-owner>', 'Store the token for one GitHub owner (user or organization) instead of the org default — e.g. a fine-grained token scoped to that owner')
        .option('--regions <csv>', 'Write the secret in each of these regions (default: --region)')
        .option('--no-verify', 'Do not check the token against GitHub before storing it')),
    ),
  )
    .action(async (options) => {
      const executionId = printCommandHeader('Store GitHub Token');
      try {
        printSslWarning(options.verifySsl);
        const region = resolveAwsRegion(options.region);
        const regions = options.regions
          ? String(options.regions).split(',').map((r) => r.trim()).filter(Boolean)
          : [region];
        await ensurePlatformToken(options);
        const client = await createAuthenticatedClientAsync(options);
        const result = await runStoreGithubToken({ regions, verify: options.verify !== false, ...(options.owner ? { owner: String(options.owner) } : {}) }, {
          orgId: () => resolveOrganizationId(client),
          token: () => readGithubToken({ isTTY: !!process.stdin.isTTY, readStdin: readAllStdin, prompt: () => promptHidden('GitHub token (input hidden): ') }),
          verify: (token, owner) => verifyGithubToken(token, owner),
          upsert: (name, value, r) => upsertSecret(name, value, 'GitHub token for Pipeline Builder (GitHub sources and DORA lead time)', { region: r, profile: options.profile }),
          print: (line) => printInfo(line),
        });
        auditLog('store-github-token', { executionId, secretName: result.secretName, regions: result.regions.map((r) => r.region) });
        printSuccess(`GitHub token stored as ${result.secretName}`);
      } catch (error) {
        handleError(error, ERROR_CODES.GENERAL, { exit: true, context: { command: 'store-github-token', executionId } });
      }
    });
}
