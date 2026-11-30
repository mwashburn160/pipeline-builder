// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Plugin image supply chain: SBOM, signature, verification.
 *
 * After every push (built or uploaded) the worker, still holding the push
 * credential, runs {@link attachSupplyChain}:
 *   1. `syft` scans the pushed image BY DIGEST → SPDX JSON SBOM
 *   2. image-registry (`POST /internal/plugin-signatures`) signs that digest and
 *      attaches the SBOM as a signed in-toto attestation.
 * A failure in either step fails the build — an image that can't be signed
 * never reaches the catalog. For a BuildKit build the pushed digest is an image
 * index that also holds BuildKit's SLSA provenance, so the one signature covers
 * the image and its provenance together.
 *
 * WHY the signing happens in image-registry, not here: this pod's network
 * namespace is shared with the buildkitd sidecar, which runs untrusted tenant
 * Dockerfile `RUN` steps. Any AWS credential endpoint (Pod Identity agent, IMDS)
 * this pod could reach, a tenant build could reach too — and use to `kms:Sign`
 * arbitrary images with the platform key. So the private key (file or KMS)
 * lives only in image-registry, and this service holds just the PUBLIC key.
 *
 * `/plugins/lookup` — the endpoint synth resolves plugins through — runs
 * {@link verifyImageSignature} before returning an image-producing plugin, and
 * synth pins CodeBuild to the verified digest. The registry has no immutable
 * tags and a CodeBuild credential can push to its org's namespace, so without
 * the digest pin a re-pushed `name:version` would run unverified.
 *
 * Signing is key-based with the transparency log OFF (image-registry signs with
 * `--tlog-upload=false`, verification here uses `--insecure-ignore-tlog`): the
 * public Rekor log would publish every org id and plugin name, and the verifier
 * pins the key, which is what the tlog would otherwise vouch for. Signatures
 * live in the registry as cosign's `sha256-<digest>.sig` / `.att` tags.
 */

import * as fs from 'fs';
import * as os from 'os';
import path from 'path';

import {
  buildContractPath,
  callInternal,
  createLogger,
  errorMessage,
  extractPredicate,
  getServiceAuthHeader,
  IMAGE_REGISTRY_INTERNAL,
  InternalHttpClient,
  PLUGIN_SIGNATURE_HEADERS,
  SPDX_PREDICATE_TYPE,
  SYSTEM_ORG_ID,
} from '@pipeline-builder/api-core';
import { observe } from '@pipeline-builder/api-server';
import { Config } from '@pipeline-builder/pipeline-core';

import { BuildProcessError, run } from './build-process.js';
import type { BuildStreamOptions } from './build-process.js';
import { imageRepository, writeAuthConfig } from './registry-auth.js';
import type { RegistryInfo } from './registry-auth.js';

const logger = createLogger('supply-chain');

/** `sha256:` + 64 lowercase hex — the only digest shape the platform stores. */
export const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * Supply-chain steps after the push, each bounded by `pushTimeoutMs`: the SBOM
 * scan and the signing call. The push credential's TTL budgets for them.
 */
export const SUPPLY_CHAIN_STEPS = 2;

/** A verified digest is re-checked after this long (the signature tag can be deleted). */
const VERIFY_CACHE_TTL_MS = 10 * 60_000;
const VERIFY_CACHE_MAX = 2000;

/**
 * The image's signature (or signed SBOM) did not verify. Distinct from an
 * infrastructure failure so the lookup route can answer 409
 * `IMAGE_VERIFICATION_FAILED` and synth can refuse the plugin outright.
 */
export class ImageVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageVerificationError';
  }
}

function getBuildCfg() {
  return Config.get('dockerConfig');
}

function verificationKey(): string {
  const keyFile = getBuildCfg().signingPublicKeyFile;
  if (!fs.existsSync(keyFile)) {
    throw new Error(`Plugin signing public key not found at ${keyFile} (see deploy/bin/plugin-signing-keys.sh)`);
  }
  return keyFile;
}

/**
 * cosign keeps a TUF cache under $HOME, which is read-only in the plugin
 * container; point it at scratch. Nothing here talks to public Sigstore
 * (key-based, tlog off), but the cache dir must still be writable.
 */
function cosignEnv(): Record<string, string> {
  return { TUF_ROOT: path.join(os.tmpdir(), 'pb-sigstore') };
}

function cosignRegistryFlags(registry: RegistryInfo): string[] {
  return registry.http ? ['--allow-insecure-registry', '--allow-http-registry'] : [];
}

/**
 * cosign v3 verification flags, the mirror of image-registry's
 * `COSIGN_SIGN_FLAGS` (api/image-registry/src/services/plugin-signing.ts):
 *
 * - `--new-bundle-format=false` — v3 defaults to reading a Sigstore bundle over
 *   the OCI referrers API; image-registry signs into the legacy
 *   `sha256-<digest>.sig` / `.att` tags the in-cluster registry:3 serves.
 * - `--insecure-ignore-tlog=true` — those signatures are deliberately never
 *   uploaded to Rekor (it would publish every org id and plugin name); the
 *   verifier pins the public key instead, which is what the tlog would vouch for.
 *
 * Both are deprecated upstream, so a cosign bump has to re-check them together
 * with the signing side.
 */
const COSIGN_VERIFY_FLAGS = ['--new-bundle-format=false', '--insecure-ignore-tlog=true'];

/** Namespace-relative repository (`system/<name>` / `org-<id>/<name>`) of a full one. */
function relativeRepository(repository: string, registry: RegistryInfo): string {
  const prefix = `${registry.host}:${registry.port}/`;
  if (!repository.startsWith(prefix)) throw new Error(`Repository ${repository} is not on registry ${prefix}`);
  return repository.slice(prefix.length);
}

// -----------------------------------------------------------------------------
// Attach (build side)
// -----------------------------------------------------------------------------

export interface AttachSupplyChainParams {
  /** `<host>:<port>/<ns>/<name>` — no tag. */
  repository: string;
  /** Pushed digest (`sha256:…`). */
  digest: string;
  registry: RegistryInfo;
  /** Owning org of the image (the service token that requests the signature carries it). */
  orgId: string;
  /** A `$DOCKER_CONFIG` dir holding a credential that can PULL the repository. */
  dockerConfigDir: string;
  /** Platform to scan when the digest is a multi-platform index (BuildKit builds). */
  platform?: string;
}

/** SBOM → signature + SBOM attestation, for one pushed digest. Throws on any failure. */
export async function attachSupplyChain(params: AttachSupplyChainParams, opts?: BuildStreamOptions): Promise<void> {
  const { repository, digest, registry, orgId, dockerConfigDir, platform } = params;
  if (!DIGEST_RE.test(digest)) throw new Error(`Refusing to sign malformed digest "${digest}"`);
  const cfg = getBuildCfg();
  const ref = `${repository}@${digest}`;

  // The SBOM lands beside the build scratch (the data volume sized for builds);
  // syft's layer extraction goes there too via TMPDIR, not the container's /tmp.
  const workDir = fs.mkdtempSync(path.join(cfg.tempRoot, 'pb-sbom-'));
  const sbomFile = path.join(workDir, 'sbom.spdx.json');
  let sbom: Buffer;
  let sbomBytes = 0;
  try {
    opts?.onLine?.(`Generating SBOM for ${ref}`, 'stdout');
    await run('syft', [
      'scan', `registry:${ref}`,
      ...(platform ? ['--platform', platform] : []),
      '-o', `spdx-json=${sbomFile}`,
      '-q',
    ], cfg.pushTimeoutMs, {
      DOCKER_CONFIG: dockerConfigDir,
      TMPDIR: workDir,
      SYFT_CHECK_FOR_APP_UPDATE: 'false',
      ...(registry.http ? { SYFT_REGISTRY_INSECURE_USE_HTTP: 'true' } : {}),
    }, opts);
    // MEASURED before anything consumes it, because the size is the thing that
    // decides whether this can be signed at all and it was recorded nowhere.
    // `gar-push` installs `google-cloud-cli`, whose vendored Python tree made an
    // SPDX document larger than the registry's signing-request ceiling — and the
    // refusal arrived as a bare 413, so nobody could tell how close any other
    // plugin was. An operator raising that ceiling was guessing.
    sbomBytes = fs.statSync(sbomFile).size;
    observe('plugin_sbom_bytes', { repository }, sbomBytes);
    opts?.onLine?.(`SBOM is ${Math.round(sbomBytes / 1024)} KiB`, 'stdout');
    // Read as BYTES, not parsed. The document's only destination is a file on
    // the registry side (cosign's `--predicate`), so parsing it here only to
    // have the HTTP client `JSON.stringify` it straight back was two full
    // copies of a multi-megabyte string for nothing.
    sbom = fs.readFileSync(sbomFile);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  opts?.onLine?.(`Signing ${ref} and attaching its SBOM`, 'stdout');
  const services = Config.get('server').services;
  const client = new InternalHttpClient({
    host: services.imageRegistryHost,
    port: services.imageRegistryPort,
    timeout: cfg.pushTimeoutMs,
  });
  // No retries: a signature request that timed out may still have landed, and a
  // retry would just append a second signature — the build retry covers it.
  // The SBOM is the BODY and the metadata rides in headers, so the registry can
  // validate the repository and digest before reading a byte of the document —
  // and can stream it straight to the file cosign needs instead of buffering a
  // JSON envelope around it. Same method and path, so no route contract moves.
  // The raw SPDX bytes are the body, so this one call goes through the client
  // directly rather than `callInternal` (which sends a validated JSON body);
  // the path and header names still come from the contract.
  const res = await client.post<{ message?: string }>(buildContractPath(IMAGE_REGISTRY_INTERNAL.signPluginImage), sbom, {
    headers: {
      Authorization: getServiceAuthHeader({ serviceName: 'plugin', orgId, role: 'member' }),
      [PLUGIN_SIGNATURE_HEADERS.repository]: relativeRepository(repository, registry),
      [PLUGIN_SIGNATURE_HEADERS.digest]: digest,
    },
    maxRetries: 0,
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    // The SIZE rides along in the error, so a ceiling refusal names the figure
    // that hit it rather than leaving the operator to guess which plugin is big.
    throw new Error(
      `image-registry refused to sign ${ref} (HTTP ${res.statusCode}, SBOM ${Math.round(sbomBytes / 1024)} KiB): `
      + `${res.body?.message ?? 'no detail'}`,
    );
  }
  logger.info('Plugin image signed with SBOM attestation', { ref, sbomBytes });
}

// -----------------------------------------------------------------------------
// Discard (a build the gates refused)
// -----------------------------------------------------------------------------

/** Why a refused image is being discarded, for image-registry's `registry.image.delete` row. */
export interface DiscardContext {
  /** The refusal (`PLUGIN_VULN_GATE`, `COMPLIANCE_VIOLATION`, …). */
  refusalCode?: string;
  pluginVersion?: string;
  jobId?: string;
  requestId?: string;
  /** The user whose upload/build this was — the delete's originating user. */
  userId?: string;
  /** What is being discarded: a refused build (default) or a lapsed/superseded kept setup image. */
  scope?: 'refused-build' | 'kept-setup-image';
  /** Why a kept setup image goes (`expired` | `superseded`). */
  reason?: string;
  keptSetupImageId?: string;
}

/**
 * Remove a pushed-and-signed image the scan gates or compliance then REFUSED.
 *
 * The push and signature happen before the gates can run (the gates read the
 * SIGNED SBOM), so a refused build used to leave a manifest in the org's
 * namespace carrying a perfectly valid platform signature — pullable by digest,
 * verifiable by cosign, and indistinguishable from an image that passed.
 * image-registry deletes the manifest (and the `name:version` tag pointing at
 * it) plus its cosign `.sig` / `.att` companions; this service holds no delete
 * credential.
 *
 * The caller must already have established that NO persisted version references
 * this digest — a byte-identical rebuild of a live version pushes the same
 * digest, and deleting it would break every pipeline pinned to it.
 *
 * Throws on any failure; the caller treats it as best-effort.
 */
export async function discardPluginImage(params: { repository: string; digest: string; registry: RegistryInfo; orgId: string; context?: DiscardContext }): Promise<{ deleted: number }> {
  const { repository, digest, registry, orgId, context } = params;
  if (!DIGEST_RE.test(digest)) throw new Error(`Refusing to discard malformed digest "${digest}"`);
  const services = Config.get('server').services;
  const client = new InternalHttpClient({
    host: services.imageRegistryHost,
    port: services.imageRegistryPort,
    timeout: getBuildCfg().pushTimeoutMs,
  });
  const res = await callInternal(client, IMAGE_REGISTRY_INTERNAL.discardPluginImage, {
    body: {
      repository: relativeRepository(repository, registry),
      digest,
      ...(context && { context }),
    },
    options: {
      headers: { Authorization: getServiceAuthHeader({ serviceName: 'plugin', orgId, role: 'member' }) },
      maxRetries: 1,
    },
  });
  if (res.ok) return { deleted: res.data.deleted };
  if (res.reason === 'status') {
    const message = (res.body as { message?: string } | undefined)?.message;
    throw new Error(`image-registry refused to discard ${repository}@${digest} (HTTP ${res.status}): ${message ?? 'no detail'}`);
  }
  // A 2xx the contract cannot read: the discard happened, the count is unknown.
  return { deleted: 0 };
}

// -----------------------------------------------------------------------------
// Verify (lookup side)
// -----------------------------------------------------------------------------

/** What identifies a plugin image to verify. */
export interface PluginImageRef {
  /** The owning org — its pull credential reads the image (unused for `public/*`). */
  orgId: string;
  name: string;
  imageDigest: string | null;
  /**
   * Namespace-relative repository the image lives at, as lookup resolved it:
   * `org-<id>/<name>` / `system/<name>` for the org's own row,
   * `public/<publisher>/<name>` for a listed version. Absent for a row the
   * service handles as its own (build, rescan): its owner's namespace.
   */
  imageRepository?: string | null;
}

/** digest-ref → verified-until (epoch ms). Only successes are cached. */
const verified = new Map<string, number>();
/** Concurrent lookups of one image share one cosign run. */
const inFlight = new Map<string, Promise<void>>();

/** @internal Reset the verify cache (tests only). */
export function _resetSupplyChainState(): void {
  verified.clear();
  inFlight.clear();
}

const isPublicRepository = (repo: string | null | undefined): boolean => !!repo && repo.startsWith('public/');

function refFor(plugin: PluginImageRef, registry: RegistryInfo): string {
  if (!plugin.imageDigest || !DIGEST_RE.test(plugin.imageDigest)) {
    throw new ImageVerificationError(
      `Plugin "${plugin.name}" has no signed image digest — rebuild it so the platform can sign it`);
  }
  const repository = plugin.imageRepository
    ? `${registry.host}:${registry.port}/${plugin.imageRepository}`
    : imageRepository(plugin.name, registry, plugin.orgId);
  return `${repository}@${plugin.imageDigest}`;
}

/**
 * Run a read-only cosign verification with a short-lived PULL credential: the
 * plugin's owning org's, or — for `public/*`, which every platform identity may
 * pull — the system org's.
 */
async function withPullCredential<T>(plugin: PluginImageRef, registry: RegistryInfo, fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const cfg = getBuildCfg();
  const credentialOrg = isPublicRepository(plugin.imageRepository) ? SYSTEM_ORG_ID : plugin.orgId;
  const dockerConfigDir = writeAuthConfig(registry, credentialOrg, Math.ceil(cfg.pushTimeoutMs / 1000), 'pull');
  try {
    return await fn({ DOCKER_CONFIG: dockerConfigDir, ...cosignEnv() });
  } finally {
    fs.rmSync(dockerConfigDir, { recursive: true, force: true });
  }
}

/**
 * A non-zero cosign EXIT is a verification failure. A spawn error, a missing
 * key, a timeout, or a process killed before it answered (no exit code: the
 * timeout / output-cap SIGKILL) is infrastructure, not a bad signature.
 */
function isCosignRejection(err: unknown): boolean {
  return err instanceof BuildProcessError && !err.timedOut && err.exitCode !== null && err.exitCode !== 0;
}

/**
 * Verify the plugin image's cosign signature against the plugin-signing key.
 * Throws {@link ImageVerificationError} when it doesn't verify (or the plugin
 * has no digest); rethrows infrastructure failures as-is.
 */
export async function verifyImageSignature(plugin: PluginImageRef, registry: RegistryInfo): Promise<void> {
  const ref = refFor(plugin, registry);
  const until = verified.get(ref);
  if (until && until > Date.now()) return;

  const pending = inFlight.get(ref);
  if (pending) return pending;

  const key = verificationKey();
  const check = withPullCredential(plugin, registry, async (env) => {
    try {
      await run('cosign', [
        'verify', '--key', key, ...COSIGN_VERIFY_FLAGS,
        ...cosignRegistryFlags(registry),
        ref,
      ], getBuildCfg().pushTimeoutMs, env, { captureStdout: true });
    } catch (err) {
      if (isCosignRejection(err)) {
        logger.warn('Plugin image signature did not verify', { ref, error: errorMessage(err) });
        throw new ImageVerificationError(`Plugin "${plugin.name}" image ${plugin.imageDigest} failed signature verification`);
      }
      throw err;
    }
    if (verified.size >= VERIFY_CACHE_MAX) verified.clear();
    verified.set(ref, Date.now() + VERIFY_CACHE_TTL_MS);
  }).finally(() => { inFlight.delete(ref); });

  inFlight.set(ref, check);
  return check;
}

/**
 * Fetch the plugin image's SBOM (SPDX JSON) — from the signed attestation, so
 * what is returned is exactly what the platform generated and signed. Throws
 * {@link ImageVerificationError} when no attestation verifies.
 */
export async function fetchImageSbom(plugin: PluginImageRef, registry: RegistryInfo): Promise<Record<string, unknown>> {
  const ref = refFor(plugin, registry);
  const key = verificationKey();
  const out = await withPullCredential(plugin, registry, async (env) => {
    try {
      return await run('cosign', [
        'verify-attestation', '--key', key, '--type', 'spdxjson', ...COSIGN_VERIFY_FLAGS,
        ...cosignRegistryFlags(registry),
        ref,
      ], getBuildCfg().pushTimeoutMs, env, { captureStdout: true });
    } catch (err) {
      if (isCosignRejection(err)) {
        throw new ImageVerificationError(`Plugin "${plugin.name}" has no verified SBOM attestation`);
      }
      throw err;
    }
  });
  return extractSpdxPredicate(out, plugin.name);
}

/** `public/<publisherHandle>/<name>` — the public plugin namespace (same shape as image-registry's plugin-signing). */
const PUBLIC_REPOSITORY_RE = /^public\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*\/[a-z0-9][a-z0-9._-]*$/;

/** SBOMs are content-addressed by digest, so a verified one never goes stale. */
const PUBLIC_SBOM_CACHE_MAX = 200;
/** cosign runs the anonymous directory may have going at once (each is a process + registry pulls). */
const PUBLIC_SBOM_MAX_CONCURRENT = 2;
const publicSboms = new Map<string, Record<string, unknown>>();
const publicSbomInFlight = new Map<string, Promise<Record<string, unknown>>>();

/** Too many anonymous SBOM verifications are already running; the caller should retry. */
export class SbomBusyError extends Error {
  constructor() {
    super('SBOM verification is busy, retry shortly');
    this.name = 'SbomBusyError';
  }
}

/** @internal Reset the public SBOM cache (tests only). */
export function _resetPublicSbomCache(): void {
  publicSboms.clear();
  publicSbomInFlight.clear();
}

/**
 * The SBOM of a PUBLISHED plugin image (`public/<handle>/<name>@<digest>`), for
 * the anonymous directory. Read from the signed
 * attestation like {@link fetchImageSbom}. `public/*` is pull-open to every
 * platform identity, so the pull credential carries the system org and no
 * permission. Verified SBOMs are cached by digest, concurrent requests for one
 * image share one cosign run, and at most {@link PUBLIC_SBOM_MAX_CONCURRENT}
 * distinct runs go at once — beyond that {@link SbomBusyError}, so anonymous
 * traffic can't fan out cosign processes.
 */
export async function fetchPublicImageSbom(
  publicRepository: string, digest: string, registry: RegistryInfo,
): Promise<Record<string, unknown>> {
  if (!PUBLIC_REPOSITORY_RE.test(publicRepository) || !DIGEST_RE.test(digest)) {
    throw new ImageVerificationError(`"${publicRepository}@${digest}" is not a published plugin image`);
  }
  const ref = `${registry.host}:${registry.port}/${publicRepository}@${digest}`;
  const cached = publicSboms.get(ref);
  if (cached) return cached;
  const pending = publicSbomInFlight.get(ref);
  if (pending) return pending;
  if (publicSbomInFlight.size >= PUBLIC_SBOM_MAX_CONCURRENT) throw new SbomBusyError();

  const name = publicRepository.split('/').pop() as string;
  const key = verificationKey();
  const cfg = getBuildCfg();
  const fetchSbom = (async () => {
    const dockerConfigDir = writeAuthConfig(registry, SYSTEM_ORG_ID, Math.ceil(cfg.pushTimeoutMs / 1000), 'pull');
    let out: string;
    try {
      out = await run('cosign', [
        'verify-attestation', '--key', key, '--type', 'spdxjson', ...COSIGN_VERIFY_FLAGS,
        ...cosignRegistryFlags(registry),
        ref,
      ], cfg.pushTimeoutMs, { DOCKER_CONFIG: dockerConfigDir, ...cosignEnv() }, { captureStdout: true });
    } catch (err) {
      if (isCosignRejection(err)) throw new ImageVerificationError(`Plugin "${name}" has no verified SBOM attestation`);
      throw err;
    } finally {
      fs.rmSync(dockerConfigDir, { recursive: true, force: true });
    }
    const sbom = extractSpdxPredicate(out, name);
    if (publicSboms.size >= PUBLIC_SBOM_CACHE_MAX) publicSboms.delete(publicSboms.keys().next().value as string);
    publicSboms.set(ref, sbom);
    return sbom;
  })().finally(() => { publicSbomInFlight.delete(ref); });

  publicSbomInFlight.set(ref, fetchSbom);
  return fetchSbom;
}

/**
 * The SPDX predicate of the LAST verified attestation in cosign's output.
 *
 * The parse itself is api-core's shared `extractPredicate` (one implementation
 * for both services that read cosign attestations). Only the NOT-FOUND POLICY
 * is plugin's own: a missing SBOM is an image-verification FAILURE here, so
 * this throws rather than returning null.
 */
export function extractSpdxPredicate(stdout: string, pluginName: string): Record<string, unknown> {
  const predicate = extractPredicate(stdout, SPDX_PREDICATE_TYPE);
  if (!predicate) throw new ImageVerificationError(`Plugin "${pluginName}" has no SPDX SBOM attestation`);
  return predicate;
}
