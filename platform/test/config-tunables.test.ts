// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Operational tunables that used to be module literals and now come from the
 * config object (read once at load) or envLite (read on access): each is read
 * from its env var, defaults to the old literal, and is validated — integers
 * through api-core's `envInt` with a floor, multipliers through `envFloat`,
 * mode switches through `envOneOf`. A value a reader cannot honour as written
 * (garbage, out of range, not an allowed mode) falls back AND is recorded, and
 * startServer's `assertEnvValid` refuses the boot naming every such variable.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals';

type ConfigModule = typeof import('../src/config/index.js');
type EnvLiteModule = typeof import('../src/config/env-lite.js');
let config: ConfigModule['config'];
type ApiCore = typeof import('@pipeline-builder/api-core');
let assertEnvValid: ApiCore['assertEnvValid'];
let envProblems: ApiCore['envProblems'];
let resetEnvProblems: ApiCore['resetEnvProblems'];
let envLite: EnvLiteModule['envLite'];

const SET = {
  MONGO_CONNECT_RETRY_BASE_MS: '2500',
  MONGO_CONNECT_RETRY_MAX_MS: '7', // below the 100ms floor -> clamps
  INVITATION_REAP_BATCH_SIZE: '42',
  ORG_PURGE_AUDIT_ARCHIVE_BATCH_SIZE: 'lots', // garbage -> default, refuses boot
  ORG_EXPORT_AUDIT_CAP: '1234',
  RUNNER_KEY_REENCRYPT_TIMEOUT_MS: '300000',
  OAUTH_PROVIDER_FETCH_TIMEOUT_MS: '4000',
  FIDO_MDS_RETRY_AFTER_FAILURE_MS: '60000',
  PASSWORD_CHANGE_CHALLENGE_TTL_MS: '900000',
  ORG_MAX_SERVICE_ACCOUNTS: '200',
  KMS_VERIFY_INTERVAL_MS: '30000',
  KMS_VERIFY_BATCH_SIZE: '0', // below the floor of 1 -> clamps
  AWS_KMS_ENDPOINT: 'https://kms.vpce.example',
  EMAIL_PROVIDER: 'SES', // case-insensitive
  TOKEN_SIGNING_MODE: '',
  PASSWORD_BREACH_CHECK: 'Off',
  LIMITER_MULT_PRO: '12.5',
  LIMITER_MULT_TEAM: '25abc', // garbage -> tier default, refuses boot
  LIMITER_MULT_BUSINESS: '-1', // below the floor of 0 -> clamps, refuses boot
} as const;
const UNSET = ['KMS_VERIFY_LEASE_MS'] as const;
const ALL = [...Object.keys(SET), ...UNSET];
const saved = Object.fromEntries(ALL.map((k) => [k, process.env[k]]));
function restore(k: string): void {
  if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
}
afterAll(() => { for (const k of ALL) restore(k); });

/** A FRESH evaluation of the config module (a distinct URL is a distinct ESM instance). */
async function freshConfig(tag: string): Promise<ConfigModule> {
  return await import(`../src/config/index.js?${tag}`) as ConfigModule;
}

beforeAll(async () => {
  process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
  process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
  for (const [k, v] of Object.entries(SET)) process.env[k] = v;
  for (const k of UNSET) delete process.env[k];
  ({ assertEnvValid, envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core'));
  resetEnvProblems();
  ({ config } = await import('../src/config/index.js'));
  ({ envLite } = await import('../src/config/env-lite.js'));
});

describe('config tunables', () => {
  it('reads each override', () => {
    expect(config.mongodb.connectRetryBaseMs).toBe(2500);
    expect(config.invitation.reapBatchSize).toBe(42);
    expect(config.organization.exportAuditCap).toBe(1234);
    expect(config.pipeline.runnerKeyReencryptTimeoutMs).toBe(300_000);
    expect(config.oauth.providerFetchTimeoutMs).toBe(4000);
    expect(config.auth.webauthn.mds.retryAfterFailureMs).toBe(60_000);
    expect(config.auth.passwordChangeChallengeTtlMs).toBe(900_000);
    expect(config.organization.maxServiceAccounts).toBe(200);
    expect(config.organization.kmsVerify.intervalMs).toBe(30_000);
    expect(config.auth.jwt.signing.kmsEndpoint).toBe('https://kms.vpce.example');
  });

  it('keeps the old literal as the default when unset or garbage', () => {
    expect(config.organization.kmsVerify.leaseMs).toBe(5 * 60_000);
    expect(config.organization.purgeAuditArchiveBatchSize).toBe(1000);
  });

  it('clamps a value below its floor', () => {
    expect(config.mongodb.connectRetryMaxMs).toBe(100);
    expect(config.organization.kmsVerify.batchSize).toBe(1);
  });

  it('reads enumerated modes case-insensitively, blank meaning the default', () => {
    expect(config.email.provider).toBe('ses');
    expect(config.auth.jwt.signing.mode).toBe('local');
    expect(config.auth.passwordBreachCheck.mode).toBe('off');
  });

  it('reads LIMITER_MULT_<TIER> as a float with a floor of 0, defaulting per tier', () => {
    const m = config.rateLimit.tierMultipliers;
    expect(m.pro).toBe(12.5);
    expect(m.team).toBe(25); // garbage -> the tier's code default
    expect(m.business).toBe(0); // clamped to the floor
    expect(m.enterprise).toBe(50);
  });

  it('records every value it could not honour, and the boot check refuses them all', () => {
    expect([...envProblems().keys()].sort()).toEqual([
      'KMS_VERIFY_BATCH_SIZE',
      'LIMITER_MULT_BUSINESS',
      'LIMITER_MULT_TEAM',
      'MONGO_CONNECT_RETRY_MAX_MS',
      'ORG_PURGE_AUDIT_ARCHIVE_BATCH_SIZE',
    ]);
    expect(() => assertEnvValid()).toThrow(/Invalid environment configuration:[\s\S]*ORG_PURGE_AUDIT_ARCHIVE_BATCH_SIZE="lots" is not an integer/);
    resetEnvProblems();
  });
});

describe('mode switches refuse garbage at boot', () => {
  const KEYS = ['EMAIL_PROVIDER', 'TOKEN_SIGNING_MODE', 'PASSWORD_BREACH_CHECK', 'AUDIT_HEAD_EXPORT_LOCK_MODE', 'ASK_UI_MODE',
    'EMAIL_ENABLED', 'SMTP_SECURE', 'ADMIN_CONSOLES_ENABLED', 'CORS_CREDENTIALS', 'CORS_ORIGIN'] as const;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of KEYS) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
    resetEnvProblems();
  });

  it('falls back to the default mode, records the variable and its choices, and assertEnvValid throws', async () => {
    process.env.EMAIL_PROVIDER = 'sse';
    process.env.TOKEN_SIGNING_MODE = 'hsm';
    process.env.PASSWORD_BREACH_CHECK = 'maybe';
    resetEnvProblems();
    const { config: fresh } = await freshConfig('mode-garbage');
    expect(fresh.email.provider).toBe('smtp');
    expect(envProblems().get('EMAIL_PROVIDER')).toBe('EMAIL_PROVIDER="sse" must be one of smtp, ses');
    expect(envProblems().get('TOKEN_SIGNING_MODE')).toBe('TOKEN_SIGNING_MODE="hsm" must be one of local, kms');
    expect(envProblems().has('PASSWORD_BREACH_CHECK')).toBe(true);
    expect(() => assertEnvValid()).toThrow('EMAIL_PROVIDER="sse" must be one of smtp, ses');
  });

  it('reads the remaining switches through the shared readers: garbage recorded, valid values honoured', async () => {
    Object.assign(process.env, {
      AUDIT_HEAD_EXPORT_LOCK_MODE: 'worm',
      ASK_UI_MODE: 'help',
      EMAIL_ENABLED: 'maybe',
      SMTP_SECURE: 'sometimes',
      ADMIN_CONSOLES_ENABLED: 'nope',
      CORS_CREDENTIALS: 'x',
    });
    resetEnvProblems();
    const { config: bad } = await freshConfig('switch-garbage');
    expect(bad.askUiMode).toBe('ask-agent');
    expect(bad.email.enabled).toBe(false);
    for (const k of ['AUDIT_HEAD_EXPORT_LOCK_MODE', 'ASK_UI_MODE', 'EMAIL_ENABLED', 'SMTP_SECURE', 'ADMIN_CONSOLES_ENABLED', 'CORS_CREDENTIALS']) {
      expect(envProblems().has(k)).toBe(true);
    }

    Object.assign(process.env, {
      AUDIT_HEAD_EXPORT_LOCK_MODE: 'NONE',
      ASK_UI_MODE: 'Help-Topics',
      EMAIL_ENABLED: 'yes',
      SMTP_SECURE: 'on',
      ADMIN_CONSOLES_ENABLED: 'off',
      CORS_CREDENTIALS: '0',
      CORS_ORIGIN: ' https://a.example , ,https://b.example',
    });
    resetEnvProblems();
    const { config: ok } = await freshConfig('switch-valid');
    expect(ok.askUiMode).toBe('help-topics');
    expect(ok.email.enabled).toBe(true);
    expect(ok.email.smtp.secure).toBe(true);
    expect(ok.adminConsolesEnabled).toBe(false);
    expect(ok.cors).toMatchObject({ credentials: false, origin: ['https://a.example', 'https://b.example'] });
    for (const k of ['AUDIT_HEAD_EXPORT_LOCK_MODE', 'ASK_UI_MODE', 'EMAIL_ENABLED', 'SMTP_SECURE', 'ADMIN_CONSOLES_ENABLED', 'CORS_CREDENTIALS']) {
      expect(envProblems().has(k)).toBe(false);
    }
  });
});

describe('envLite tunables (read on access)', () => {
  const KEYS = ['IMPERSONATION_REAP_BATCH_SIZE', 'ORG_MAX_DOMAINS', 'DOMAIN_DNS_TIMEOUT_MS', 'ORG_MEMBER_SEARCH_MAX_TIME_MS', 'SAML_METADATA_FETCH_TIMEOUT_MS'] as const;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of KEYS) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
  });

  it('defaults to the old literals', () => {
    for (const k of KEYS) delete process.env[k];
    expect(envLite.impersonationReapBatchSize).toBe(500);
    expect(envLite.orgMaxDomains).toBe(20);
    expect(envLite.domainDnsTimeoutMs).toBe(4000);
    expect(envLite.memberSearchMaxTimeMs).toBe(5000);
    expect(envLite.samlMetadataFetchTimeoutMs).toBe(5000);
  });

  afterAll(() => resetEnvProblems());

  it('honours an override, falls back on garbage, and clamps to the floor (each recorded)', () => {
    process.env.ORG_MAX_DOMAINS = '75';
    process.env.IMPERSONATION_REAP_BATCH_SIZE = '12abc';
    process.env.DOMAIN_DNS_TIMEOUT_MS = '10';
    process.env.ORG_MEMBER_SEARCH_MAX_TIME_MS = '8000';
    process.env.SAML_METADATA_FETCH_TIMEOUT_MS = '2500';
    expect(envLite.orgMaxDomains).toBe(75);
    expect(envLite.impersonationReapBatchSize).toBe(500);
    expect(envLite.domainDnsTimeoutMs).toBe(500);
    expect(envLite.memberSearchMaxTimeMs).toBe(8000);
    expect(envLite.samlMetadataFetchTimeoutMs).toBe(2500);
    expect(envProblems().has('IMPERSONATION_REAP_BATCH_SIZE')).toBe(true);
    expect(envProblems().has('DOMAIN_DNS_TIMEOUT_MS')).toBe(true);
  });

  it('reads BOOTSTRAP_SUPERADMIN_EMAILS as a trimmed, lowercased list', () => {
    const prev = process.env.BOOTSTRAP_SUPERADMIN_EMAILS;
    process.env.BOOTSTRAP_SUPERADMIN_EMAILS = ' Boot@Internal , ,ops@x.io';
    expect([...envLite.bootstrapSuperAdminEmails]).toEqual(['boot@internal', 'ops@x.io']);
    if (prev === undefined) delete process.env.BOOTSTRAP_SUPERADMIN_EMAILS; else process.env.BOOTSTRAP_SUPERADMIN_EMAILS = prev;
  });
});
