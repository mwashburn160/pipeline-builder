// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * URL-valued settings, the deployment target and the round-3 tunables.
 *
 * A URL setting must be an absolute http(s) URL: anything else falls back to the
 * default AND is recorded, so startServer's `assertEnvValid` refuses the boot
 * naming it — a typo'd OAuth token endpoint or frontend URL used to be accepted
 * as written and only failed at the first sign-in. DEPLOY_TARGET is one of the
 * targets the deploy trees set, and the sizing caps read their env vars with a
 * floor of 1.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';

type ConfigModule = typeof import('../src/config/index.js');
type ApiCore = typeof import('@pipeline-builder/api-core');
let config: ConfigModule['config'];
let envLite: typeof import('../src/config/env-lite.js')['envLite'];
let envProblems: ApiCore['envProblems'];

const SET = {
  PLATFORM_FRONTEND_URL: 'https://pb.example.test/', // trailing slash trimmed
  CORS_ORIGIN: 'https://a.example.test/, http://localhost:3000',
  OAUTH_CALLBACK_BASE_URL: '/relative/callback', // not absolute -> refused
  GITHUB_TOKEN_URL: 'ftp://github.example/token', // not http(s) -> refused
  GOOGLE_USERINFO_URL: 'https://idp.example.test/userinfo',
  PASSWORD_BREACH_CHECK_URL: 'not a url',
  AUDIT_HEAD_EXPORT_S3_ENDPOINT: 'minio:9000', // no scheme -> refused
  DEPLOY_TARGET: 'mars', // not a target -> refused
  CLI_NPM_PACKAGE: '@acme/cli',
  CLI_NPM_URL: 'javascript:alert(1)', // refused, derived from the package
  SAML_SLO_MAX_SESSIONS: '250',
  SAML_SLO_REVOKE_BATCH_SIZE: '0', // below the floor of 1 -> clamps
  AUDIT_CHAIN_VERIFY_BATCH_SIZE: '1000',
  REPORT_READERS_CAP: '900',
  REPORT_READERS_RESOLVE_BATCH_SIZE: '40',
  REPORT_ENTITLEMENT_ADMIN_CAP: '75',
} as const;
const saved = Object.fromEntries(Object.keys(SET).map((k) => [k, process.env[k]]));
afterAll(() => {
  for (const k of Object.keys(SET)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

beforeAll(async () => {
  process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
  process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
  for (const [k, v] of Object.entries(SET)) process.env[k] = v;
  const apiCore = await import('@pipeline-builder/api-core');
  apiCore.resetEnvProblems();
  envProblems = apiCore.envProblems;
  ({ config } = await import('../src/config/index.js'));
  ({ envLite } = await import('../src/config/env-lite.js'));
});

describe('URL settings', () => {
  it('reads a valid URL and trims a base URL\'s trailing slash', () => {
    expect(config.app.frontendUrl).toBe('https://pb.example.test');
    expect(config.oauth.google.userinfoUrl).toBe('https://idp.example.test/userinfo');
  });

  it('refuses a relative or non-http(s) URL, falling back to the default', () => {
    expect(config.oauth.callbackBaseUrl).toBe('https://pb.example.test');
    expect(config.oauth.github.tokenUrl).toBe('https://github.com/login/oauth/access_token');
    expect(config.auth.passwordBreachCheck.rangeUrl).toBe('https://api.pwnedpasswords.com/range/');
    expect(config.audit.headExport.endpoint).toBe('');
    const problems = envProblems();
    for (const name of ['OAUTH_CALLBACK_BASE_URL', 'GITHUB_TOKEN_URL', 'PASSWORD_BREACH_CHECK_URL', 'AUDIT_HEAD_EXPORT_S3_ENDPOINT']) {
      expect(problems.has(name)).toBe(true);
    }
    expect(problems.has('PLATFORM_FRONTEND_URL')).toBe(false);
    expect(problems.has('GOOGLE_USERINFO_URL')).toBe(false);
  });

  it('derives the CLI link from the package when CLI_NPM_URL is refused, and records it', () => {
    expect(config.cli.npmUrl).toBe('https://www.npmjs.com/package/@acme/cli');
    expect(envProblems().has('CLI_NPM_URL')).toBe(true);
  });
});

describe('CORS_ORIGIN', () => {
  it('normalises each entry to its origin (a trailing slash never matches a browser Origin)', () => {
    expect(config.cors.origin).toEqual(['https://a.example.test', 'http://localhost:3000']);
    expect(envProblems().has('CORS_ORIGIN')).toBe(false);
  });
});

describe('DEPLOY_TARGET', () => {
  it('refuses a value that is not a deploy target', () => {
    expect(config.deployTarget).toBe('local');
    expect(envProblems().has('DEPLOY_TARGET')).toBe(true);
  });
});

describe('sizing caps', () => {
  it('reads each cap, clamped to a floor of 1', () => {
    expect(config.oauth.samlSloMaxSessions).toBe(250);
    expect(config.oauth.samlSloRevokeBatchSize).toBe(1);
    expect(envLite.auditChainVerifyBatchSize).toBe(1000);
    expect(envLite.reportReadersCap).toBe(900);
    expect(envLite.reportReadersResolveBatchSize).toBe(40);
    expect(envLite.reportEntitlementAdminCap).toBe(75);
  });
});
