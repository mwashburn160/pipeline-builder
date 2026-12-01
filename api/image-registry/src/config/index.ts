// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { DEFAULT_IMAGE_REGISTRY_HTTP, envBool, envInt, envOneOf, envStr, serviceEndpoint } from '@pipeline-builder/api-core';
import { tunables, type RegistryTunables } from './tunables.js';

/**
 * Resolve an env-supplied secret material to its raw value. The convention
 * across our services is `_FILE` suffixed env vars point at a path on disk
 * (Docker/K8s secrets); the bare env var is the literal value. Either is
 * acceptable; both cannot be set.
 */
function resolveSecretValue(name: string, required = true): string {
  const direct = envStr(name, '');
  const filePath = envStr(`${name}_FILE`, '');

  if (direct && filePath) {
    throw new Error(`${name} and ${name}_FILE both set — pick one`);
  }
  if (filePath) {
    return readFileSync(filePath, 'utf-8').trimEnd();
  }
  if (direct) {
    return direct;
  }
  if (required) {
    throw new Error(`${name} (or ${name}_FILE) must be set`);
  }
  return '';
}

const PLUGIN_SIGNING_MODES = ['local', 'kms'] as const;
type PluginSigningMode = (typeof PLUGIN_SIGNING_MODES)[number];

/**
 * `PLUGIN_SIGNING_MODE` (default `local`). An unknown mode is recorded by
 * `envOneOf`, so the service refuses to boot (api-core `assertEnvValid`) rather
 * than sign with whatever key file is mounted; `kms` without an alias key id
 * throws here.
 */
function pluginSigningMode(kmsKeyId: string): PluginSigningMode {
  const mode = envOneOf('PLUGIN_SIGNING_MODE', PLUGIN_SIGNING_MODES, 'local');
  if (mode === 'kms' && !kmsKeyId.startsWith('alias/')) {
    throw new Error('PLUGIN_SIGNING_MODE=kms requires PLUGIN_SIGNING_KMS_KEY_ID as a KMS alias (alias/<name>); a key ARN embeds the AWS account id');
  }
  return mode;
}

export interface AppConfig {
  /** HTTP listen port (env: `PORT`). */
  readonly port: number;

  /** Underlying Docker registry the service proxies to. */
  readonly registry: {
    readonly host: string;
    readonly port: number;
    /** Use http:// instead of https:// (env: `IMAGE_REGISTRY_HTTP`, default true — the in-cluster registry). */
    readonly http: boolean;
    /** Skip TLS cert verification (self-signed registries; env: `IMAGE_REGISTRY_INSECURE`). */
    readonly insecure: boolean;
  };

  /**
   * RS256 signing key for issued registry tokens. The corresponding x509
   * cert is what the registry verifies against (mounted at the registry's
   * `REGISTRY_AUTH_TOKEN_ROOTCERTBUNDLE`).
   */
  readonly tokenSigning: {
    readonly privateKeyPem: string;
    /** Certificate the registry trusts; base64-DER'd into the JWT `x5c` header so registry v3 verifies the token against its rootcertbundle. */
    readonly certificatePem: string;
    /** `iss` claim on issued tokens. Must match the registry's `REGISTRY_AUTH_TOKEN_ISSUER`. */
    readonly issuer: string;
    /** `aud`/`service` value. Must match the registry's `REGISTRY_AUTH_TOKEN_SERVICE`. */
    readonly service: string;
    /** Token lifetime in seconds. */
    readonly expiresInSeconds: number;
  };

  // Platform JWTs presented as the Basic-auth password (customer CodeBuild)
  // are verified against platform's PUBLISHED ES256 keys
  // via api-core's JWKS cache — see `services/auth-resolver.ts`. There is no
  // verification material to configure here any more. Internal SERVICE tokens
  // are verified against the per-service public bundle — this service
  // holds only its OWN signing key, and no key here can mint a platform token.

  /**
   * Platform service, reached IN-CLUSTER for the `docker login` flow
   * (auth-resolver Path 2): Basic auth whose password isn't a JWT is forwarded
   * to platform's `/auth/login`. Resolved through api-core's `serviceEndpoint`,
   * so it is the same `PLATFORM_SERVICE_HOST`/`_PORT` every other service uses to
   * call platform (billing, message, remote audit) — NOT the public
   * `PLATFORM_BASE_URL`, which is the ingress URL (with an `/api` prefix that the
   * platform service itself doesn't serve).
   */
  readonly platformService: {
    readonly host: string;
    readonly port: number;
  };

  /**
   * The plugin-signing key. This service is the ONLY holder: the plugin build
   * worker asks it to sign every pushed plugin image (`/internal/plugin-signatures`)
   * rather than hold the key itself, because the plugin pod shares its network
   * namespace with untrusted tenant builds (see api/plugin supply-chain.ts).
   *
   * - `local` — EC P-256 PKCS PEM on disk (env: `PLUGIN_SIGNING_KEY_FILE`).
   * - `kms` — an AWS KMS `ECC_NIST_P256` `SIGN_VERIFY` key, BY ALIAS
   *             (env: `PLUGIN_SIGNING_KMS_KEY_ID`); an ARN embeds the account id.
   */
  readonly pluginSigning: {
    readonly mode: PluginSigningMode;
    readonly keyFile: string;
    readonly kmsKeyId: string;
    /** Upper bound on one cosign invocation (env: `PLUGIN_SIGNING_TIMEOUT_MS`). */
    readonly timeoutMs: number;
    /** Signing operations allowed AT ONCE in this process — the bound that keeps
     *  a build storm from OOMKilling the service (env:
     *  `REGISTRY_SIGN_MAX_CONCURRENT`). */
    readonly maxConcurrentSigns: number;
  };

  /**
   * Operational tunables (timeouts, caches, rate limits, concurrency, scheduler
   * cadences). Lives in `./tunables.ts` so modules that need only these can
   * import it without this loader's required-variable checks.
   */
  readonly tunables: RegistryTunables;
}

export function loadConfig(): AppConfig {
  const host = envStr('IMAGE_REGISTRY_HOST', '');
  if (!host) {
    throw new Error('IMAGE_REGISTRY_HOST environment variable is required');
  }

  const kmsKeyId = envStr('PLUGIN_SIGNING_KMS_KEY_ID', '');
  return {
    port: envInt('PORT', 3000, { min: 1, max: 65535 }),

    registry: {
      host,
      port: envInt('IMAGE_REGISTRY_PORT', 5000, { min: 1, max: 65535 }),
      http: envBool('IMAGE_REGISTRY_HTTP', DEFAULT_IMAGE_REGISTRY_HTTP),
      insecure: envBool('IMAGE_REGISTRY_INSECURE', false),
    },

    tokenSigning: {
      privateKeyPem: resolveSecretValue('REGISTRY_TOKEN_PRIVATE_KEY'),
      certificatePem: resolveSecretValue('REGISTRY_TOKEN_CERTIFICATE'),
      issuer: envStr('REGISTRY_TOKEN_ISSUER', 'platform'),
      service: envStr('REGISTRY_TOKEN_SERVICE', 'pipeline-image-registry'),
      expiresInSeconds: envInt('REGISTRY_TOKEN_EXPIRES_IN', 300, { min: 1 }),
    },

    platformService: serviceEndpoint('platform'),

    pluginSigning: {
      mode: pluginSigningMode(kmsKeyId),
      keyFile: envStr('PLUGIN_SIGNING_KEY_FILE', '/etc/pipeline-builder/plugin-signing/plugin-signing.key'),
      kmsKeyId,
      timeoutMs: envInt('PLUGIN_SIGNING_TIMEOUT_MS', 120_000, { min: 1 }),
      /**
       * How many signing operations run AT ONCE in this process.
       *
       * This service's memory is the binding constraint on the whole build
       * fan-in, and nothing used to bound it: every concurrent build asks for a
       * signature, each attest hands cosign a 7-17 MiB SBOM, and 32 at once
       * peaked at 1019 MiB against a 1 GiB limit and was OOMKilled. That takes
       * pushes down too — the registry login is this service's `/token` — so one
       * number here decides whether a build storm survives.
       *
       * 4 is deliberately below what 1 GiB measured out at (~31 MiB per
       * in-flight sign, so ~32 was the cliff). Raise it only together with the
       * container's memory limit.
       */
      maxConcurrentSigns: envInt('REGISTRY_SIGN_MAX_CONCURRENT', 4, { min: 1 }),
    },

    tunables,
  };
}

export const config: AppConfig = loadConfig();
