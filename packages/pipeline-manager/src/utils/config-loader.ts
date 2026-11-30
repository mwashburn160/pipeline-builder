// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import { fileURLToPath } from 'node:url';
import * as os from 'os';
import * as path from 'path';
import { errorMessage } from '@pipeline-builder/api-core';
import { envIntStrict, envStr } from '@pipeline-builder/api-core/env';
import { platformTlsVerify } from '@pipeline-builder/pipeline-core';
import * as yaml from 'yaml';
import { activePlatform, isSessionUsable, loadSession } from './credential-store.js';
import { AuthenticationError } from './error-handler.js';
import { printDebug, printError, printWarning } from './output-utils.js';
import { assertSslDisableAllowed, isProductionEnv } from './tls.js';
import { cliEnv } from '../config/cli.constants.js';
import { type Config } from '../types/index.js';

// ESM has no __dirname; derive it from this module's URL.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type { Config };

/** Default per-request platform HTTP timeout (ms) when config.yml sets no `api.timeout`. */
export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

/**
 * Default configuration — API endpoint paths and connection settings.
 */
const defaultConfig: Omit<Config, 'auth'> = {
  api: {
    baseUrl: 'https://localhost:8443',
    timeout: DEFAULT_HTTP_TIMEOUT_MS,
    pipelineUrl: '/api/pipelines',
    pipelineTemplateUrl: '/api/pipeline-templates',
    pluginUrl: '/api/plugins',
    pluginUploadUrl: '/api/plugins/upload',
    rejectUnauthorized: true,
  },
};

/** User config file path: ~/.pipeline-manager/config.yml */
const USER_CONFIG_PATH = path.join(os.homedir(), '.pipeline-manager', 'config.yml');

/**
 * Load a YAML config file and merge its `api` section into the config.
 * Returns the merged config or the original if file doesn't exist or fails.
 */
function loadConfigFile(filePath: string, config: Omit<Config, 'auth'>): Omit<Config, 'auth'> {
  if (!fs.existsSync(filePath)) return config;

  try {
    printDebug('Loading configuration', { path: filePath });
    const parsed = yaml.parse(fs.readFileSync(filePath, 'utf-8'));
    if (parsed?.auth) {
      printWarning('Auth section in config file is ignored — use PLATFORM_TOKEN env var');
    }
    return { api: { ...config.api, ...parsed?.api } };
  } catch (error) {
    printWarning('Failed to load config file, using defaults', {
      path: filePath,
      error: errorMessage(error),
    });
    return config;
  }
}

/**
 * Resolve the API/connection config (base URL, SSL, timeouts) from files and
 * environment WITHOUT requiring `PLATFORM_TOKEN`.
 *
 * Priority (last wins):
 * 1. Built-in defaults
 * 2. User config file: ~/.pipeline-manager/config.yml
 * 3. Project config file: CLI_CONFIG_PATH or ./config.yml
 * 4. The platform the last `auth login` signed in to (base URL only)
 * 5. Environment variables
 *
 * This is the token-optional slice of {@link getConfig}. The pre-auth login step
 * (`ensurePlatformToken`) needs the resolved base URL to POST `/api/auth/login`
 * *before* any token exists — calling `getConfig()` there would throw on the
 * missing token and make inline-login dead-on-arrival.
 */
export function getApiConfig(): Omit<Config, 'auth'> {
  const projectConfigPath = cliEnv('CLI_CONFIG_PATH') ?? path.join(__dirname, '../config.yml');

  // Layer 1: defaults → Layer 2: user config → Layer 3: project config.
  // `api` is copied too: a shallow `{ ...defaultConfig }` shares the SAME `api`
  // object, so the `PLATFORM_BASE_URL` assignment below mutated the module-level
  // defaults and leaked one caller's base URL into every later resolution.
  let config = loadConfigFile(USER_CONFIG_PATH, { api: { ...defaultConfig.api } });
  config = loadConfigFile(projectConfigPath, config);

  // A config file's `api.timeout` is used verbatim by every platform client, so
  // garbage is refused here rather than reaching axios (where a string or a
  // negative number silently means "no timeout").
  const timeout: unknown = config.api.timeout;
  if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout <= 0) {
    throw new Error(`api.timeout in config.yml must be a positive whole number of milliseconds (got ${JSON.stringify(timeout)})`);
  }

  // A config file's `api.rejectUnauthorized: false` is refused in production
  // exactly like the env-var relaxation below — otherwise a stray dev config.yml
  // silently disables verification for a production run.
  if (config.api.rejectUnauthorized === false && isProductionEnv()) {
    config.api.rejectUnauthorized = true;
    printWarning('Ignoring api.rejectUnauthorized: false from the config file in production — SSL verification remains enabled');
  }

  // Layer 4: the platform the last `auth login` signed in to. `auth login --url X`
  // stores its session under X, so the commands after it must talk to X — had the
  // config files won here, every command would look for the session under a
  // different URL and report "Not signed in" right after a successful sign-in.
  const signedInTo = activePlatform();
  if (signedInTo) {
    config.api.baseUrl = signedInTo;
    printDebug('Using the platform from "auth login"', { baseUrl: signedInTo });
  }

  // Layer 5: environment variable overrides
  const envBaseUrl = cliEnv('PLATFORM_BASE_URL');
  if (envBaseUrl) {
    config.api.baseUrl = envBaseUrl;
    printDebug('Using PLATFORM_BASE_URL from environment', { baseUrl: config.api.baseUrl });
  }

  // `PLATFORM_TLS_VERIFY` (pipeline-core's platform-tls) is the one knob:
  // `false` turns verification off for a dev platform on a self-signed
  // certificate. `NODE_TLS_REJECT_UNAUTHORIZED=0` counts as `false` — it is how
  // a dev synth's relaxation reaches the CodeBuild synth (pipeline-core
  // propagates it into every step) — so no build has to pass `--no-verify-ssl`.
  // Both stay refused in production.
  if (!platformTlsVerify()) {
    if (isProductionEnv()) {
      printWarning('Ignoring PLATFORM_TLS_VERIFY=false / NODE_TLS_REJECT_UNAUTHORIZED=0 in production — SSL verification remains enabled');
    } else {
      config.api.rejectUnauthorized = false;
      printWarning('SSL certificate validation disabled via PLATFORM_TLS_VERIFY=false / NODE_TLS_REJECT_UNAUTHORIZED=0');
    }
  }

  // Garbage is refused rather than replaced by the default: a typo would
  // otherwise only show up as a large upload timing out at the default.
  const uploadTimeout = envStr('UPLOAD_TIMEOUT_MS', '').trim() === ''
    ? undefined
    : envIntStrict('UPLOAD_TIMEOUT_MS', 1, { min: 1 });
  if (uploadTimeout !== undefined) {
    config.api.uploadTimeout = uploadTimeout;
    printDebug('Using UPLOAD_TIMEOUT_MS from environment', { uploadTimeout: `${uploadTimeout}ms` });
  }

  return config;
}

/**
 * The per-request platform HTTP timeout (ms): config.yml's `api.timeout`, else
 * {@link DEFAULT_HTTP_TIMEOUT_MS}. Every platform client that does not go through
 * `ApiClient` (sign-in, sign-out, PAT, org export, step-up, deploy session) reads
 * it here so one setting governs them all.
 */
export function httpTimeoutMs(): number {
  return getApiConfig().api.timeout;
}

/**
 * {@link getApiConfig} plus the credential: PLATFORM_TOKEN, else the stored
 * `auth login` session — never a config file. Throws {@link AuthenticationError}
 * when there is none.
 */
export function getConfig(): Config {
  const config = getApiConfig();

  // PLATFORM_TOKEN wins (an access key in CI, or an explicit export); otherwise
  // fall back to the session `auth login` stored for THIS platform. A stored
  // session that has already expired is ignored rather than sent and rejected —
  // the async path (`resolveToken`) refreshes it, and everything else tells the
  // user to sign in again.
  const stored = loadSession(config.api.baseUrl);
  const token = cliEnv('PLATFORM_TOKEN') || (isSessionUsable(stored) ? stored.accessToken : undefined);

  if (!token) {
    printError('Not signed in: no PLATFORM_TOKEN, and no valid stored session for this platform');
    throw new AuthenticationError('Run "pipeline-manager auth login", or set PLATFORM_TOKEN to an access key');
  }

  if (token.trim().length === 0) {
    throw new Error('PLATFORM_TOKEN must be a non-empty string');
  }

  if (token.includes(' ')) {
    printWarning('PLATFORM_TOKEN contains whitespace — this may cause issues');
  }

  printDebug('Configuration loaded successfully');

  return {
    ...config,
    auth: { token },
  };
}

/**
 * Return a copy of `config` with SSL verification disabled. Module-private — the
 * only caller is `getConfigWithOptions` below.
 */
function withSSLDisabled(config: Config): Config {
  return {
    ...config,
    api: { ...config.api, rejectUnauthorized: false },
  };
}

/**
 * Load configuration, optionally disabling SSL based on command options.
 * Replaces the repeated pattern:
 *   `options.verifySsl === false ? withSSLDisabled(getConfig()) : getConfig()`
 */
export function getConfigWithOptions(options: { verifySsl?: boolean }): Config {
  const config = getConfig();
  if (options.verifySsl === false) {
    // Every authenticated command flows its token through here — refuse to
    // disable cert verification in production (mirrors the login/renewal guards)
    // so a MITM can't harvest the Bearer JWT. No-op in non-production.
    assertSslDisableAllowed('authenticated API client (--no-verify-ssl)');
    return withSSLDisabled(config);
  }
  return config;
}
