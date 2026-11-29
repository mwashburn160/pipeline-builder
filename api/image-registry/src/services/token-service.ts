// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createPublicKey, randomUUID } from 'crypto';
import { createLogger, createQuotaService, emitCounter, enforcedQuotaLimit, formatQuotaAmount, getServiceAuthHeader, registerPreviousSecretProbe, SYSTEM_ORG_ID, errorMessage } from '@pipeline-builder/api-core';
import jwt from 'jsonwebtoken';
import type { Identity } from './auth-resolver.js';
import { pushFreezeActive } from './blob-gc-window.js';
import { inLibraryNamespace, inPublicNamespace, inQuarantineNamespace, inRegistryMetaNamespace, inSystemNamespace, isRepositoryName, QUARANTINE_PREFIX } from './namespaces.js';
import { parentPublicPlugins } from './parent-public-plugins.js';
import type { RegistryScope } from './scope.js';
import { readOrgStorageUsage } from './storage-snapshot.js';
import { config } from '../config/index.js';
import { tunables } from '../config/tunables.js';

const logger = createLogger('token-service');

/**
 * A parsed scope from the registry's challenge — one resource + actions.
 * Alias of the shared {@link RegistryScope}; the granted-actions subset later
 * becomes the JWT's `access` claim (per the Distribution token spec).
 */
export type RequestedScope = RegistryScope;

/**
 * Parse a `scope` query parameter from the registry's auth challenge.
 * Format: `<type>:<name>:<actions>` where actions is comma-separated.
 *
 * repository:foo:pull → { type: 'repository', name: 'foo', actions: ['pull'] }
 * repository:org/bar:pull,push → { type: 'repository', name: 'org/bar', actions: ['pull', 'push'] }
 *
 * Multiple scopes can appear in a single request (`?scope=...&scope=...`);
 * each is parsed independently. A `repository` scope must name a repository
 * Distribution could store ({@link isRepositoryName}): every namespace rule in
 * {@link authorizeScope} is a prefix test, and a name like `./quarantine/x`
 * would reach none of them.
 */
export function parseScope(raw: string): RequestedScope | null {
  // Repository names may contain `/`; split into exactly 3 parts: type,
  // everything-up-to-last-colon, last-colon-onwards. Don't naively split on `:`.
  const lastColon = raw.lastIndexOf(':');
  if (lastColon === -1) return null;
  const firstColon = raw.indexOf(':');
  if (firstColon === lastColon) return null;
  const type = raw.slice(0, firstColon);
  const name = raw.slice(firstColon + 1, lastColon);
  const actions = raw.slice(lastColon + 1).split(',').filter(Boolean);
  if (!type || !name || actions.length === 0) return null;
  if (type === 'repository' && !isRepositoryName(name)) return null;
  return { type, name, actions };
}

const ORG_NAMESPACE_PREFIX = 'org-';

/*
 * Token policy per namespace (the namespaces themselves: namespaces.ts):
 *
 * - `system/*` is owned by the SYSTEM org: system sample plugins are built
 * and pushed under that org id and land in `system/<name>` rather than
 * `org-<id>/<name>` (api/plugin docker-build.ts `resolveImage` — this MUST
 * stay in lock-step with that mapping). A token scoped to the system org may
 * push there, exactly as a tenant org pushes to its `org-{id}/*`.
 * - `library/*` is treated like `system/*`: Docker's convention for
 * unqualified base images (`FROM ubuntu` → `docker.io/library/ubuntu`) is
 * redirected by the buildkit mirror to `registry:5000/library/<name>`, so
 * plugin Dockerfiles using bare `FROM plugin-base:26.10` request a
 * `library/...` pull token. Any authenticated identity pulls; PUSH is the
 * deploy's `deploy-bootstrap` service principal holding `plugins:write`
 * (auth-resolver `mayPushBaseImages`) or a platform superadmin's person token.
 * - `public/*` (listed plugin versions, copied on approval and signed fresh
 * with their trust tier) is append-only: every authenticated identity may
 * pull; nobody but this service's own management identity writes, and only
 * through the `/internal/plugin-publications*` routes. Not even a superadmin
 * gets push — nobody may overwrite or delete a version other orgs'
 * pipelines pull by digest on every run.
 * - `registry-meta/*` (the `public/<handle>` → publisher-org records) is
 * management-only: no external identity may pull or push, superadmins included.
 * - `quarantine/<submissionId>` (an anonymous submission's build, from the
 * isolated quarantine buildkitd): PUSH belongs to that submission's own
 * quarantine build credential (image-registry-minted, one repository only);
 * PULL to it and to the plugin SERVICE principal (its per-service-key-signed
 * token — the name cannot be forged). Every other identity, a superadmin
 * included, gets nothing — an unmoderated image must never be pullable by a
 * tenant pipeline or browsable in the UI.
 */

/**
 * The only service principal that may PULL `quarantine/*` (its scans and
 * image inspection run in the plugin pod). Nobody pushes there with a platform
 * token: the build pushes with its own quarantine credential.
 */
export const QUARANTINE_SERVICE_PRINCIPAL = 'plugin';

/** Per-issuance facts {@link authorizeScope} needs beyond the identity itself. */
export interface ScopeContext {
  /**
   * The names of the team's PARENT org's `public` plugins (fetched from the
   * plugin service for this request). Absent = none are known, so no parent
   * repository is pullable.
   */
  parentPublicPlugins?: ReadonlySet<string>;
}

/**
 * Authorize a single requested scope for the given identity. Returns the
 * subset of actions that are granted (may be empty, in which case the spec
 * permits issuing a token with no `access` entries — the registry will
 * deny the operation).
 *
 * Policy:
 * - **management** (internal only): anything; in-process self-issue
 * - **quarantine** (a submission's build credential): pull,push on its own
 * `quarantine/<submissionId>`; pull on `library/*` and `system/*`; nothing else
 * - **jwt** (org user / team / service account / api/plugin service token):
 * pull on `public/*` (never push/delete — not even a super-admin); nothing on
 * `registry-meta/*`; pull on `quarantine/*` for the plugin SERVICE principal
 * only (nothing for anyone else); pull on `system/*`;
 * pull (push with plugins:write) on `org-{orgId}/*`; pull on a team's parent
 * org's PUBLIC plugin repositories; pull,push on `system/*` ONLY for the system
 * org with plugins:write (it owns that namespace); pull,push on `library/*` for
 * the `deploy-bootstrap` service with `plugins:write` (the base-image push);
 * only super-admins (a platform sysadmin's person token) push on any other
 * namespace (e.g. cross-org)
 */
export function authorizeScope(identity: Identity, requested: RequestedScope, ctx: ScopeContext = {}): string[] {
  // Internal management identity bypasses scope-type filtering — it needs
  // both `repository:*` (manifests/blobs) and `registry:catalog:*` access
  // for the underlying registry's management API.
  if (identity.type === 'management') {
    return requested.actions;
  }

  if (requested.type !== 'repository') {
    // Distribution defines `repository` and `registry` types; other types
    // are extension. External callers only get `repository` scopes.
    return [];
  }

  // An anonymous submission's build credential: push/pull on its OWN
  // `quarantine/<submissionId>`, pull on the base-image namespaces a
  // Dockerfile's `FROM` reaches (`library/*`, `system/*`), nothing else.
  if (identity.type === 'quarantine') {
    if (requested.name === `${QUARANTINE_PREFIX}${identity.submissionId}`) {
      return requested.actions.filter((a) => a === 'pull' || a === 'push');
    }
    if (inLibraryNamespace(requested.name) || inSystemNamespace(requested.name)) {
      return requested.actions.filter((a) => a === 'pull');
    }
    return [];
  }

  const orgPrefix = `${ORG_NAMESPACE_PREFIX}${identity.orgId}/`;

  // `public/*` is pull-open and append-only; `registry-meta/*` is closed. Both
  // are evaluated BEFORE the superadmin rule so a sysadmin token can't push
  // into (or read the bookkeeping of) the public namespace — writes there are
  // the management identity's alone (handled above), via the internal routes.
  if (inPublicNamespace(requested.name)) {
    return requested.actions.filter((a) => a === 'pull');
  }
  if (inRegistryMetaNamespace(requested.name)) {
    return [];
  }
  // `quarantine/*` (anonymous submissions): PULL for the plugin service
  // principal only — evaluated before the superadmin rule, so no human token
  // reaches it. The build's push rides the quarantine credential above.
  if (inQuarantineNamespace(requested.name)) {
    if (identity.serviceName !== QUARANTINE_SERVICE_PRINCIPAL) return [];
    return requested.actions.filter((a) => a === 'pull');
  }

  // SUPER-admins (a platform sysadmin's PERSON token — never a service token,
  // whose superadmin claim is stripped at verification) get pull+push on every
  // repo outside the public / registry-meta / quarantine namespaces above.
  // Evaluated before the tenant rules because the namespace rules below would otherwise
  // downgrade a cross-namespace push to system/* or library/* into pull-only,
  // which breaks operator-driven system seeding. Gated on the USER-level
  // `isSuperAdmin` claim, NOT the org-level `isAdmin` (owner/admin role):
  // an org admin must not be able to push into another org's namespace or
  // overwrite system/library base images. Org admins still get pull+push on
  // their OWN `org-{orgId}/*` via the namespace rule below.
  if (identity.isSuperAdmin) {
    return requested.actions.filter((a) => ['pull', 'push'].includes(a));
  }

  // The system org OWNS the `system/*` namespace — the un-prefixed analog of
  // `org-{orgId}/*`. A token scoped to the system org may pull there always, and
  // PUSH only with plugins:write (or admin, who holds it implicitly) — mirroring
  // the org-namespace rule below so a plain system-org member can't overwrite a
  // published system image. The sample-plugin build token is the plugin
  // service's, minted with `plugins:write` (api/plugin registry-auth.ts) →
  // canWritePlugins, so it keeps push. Evaluated before the generic `system/*` pull-only rule so an authorized
  // push isn't downgraded. NOT a cross-org grant: a tenant token carries its real
  // orgId, so it never matches here and still only owns its own `org-{id}/*`.
  if (identity.orgId === SYSTEM_ORG_ID && inSystemNamespace(requested.name)) {
    const allowed = identity.canWritePlugins ? ['pull', 'push'] : ['pull'];
    return requested.actions.filter((a) => allowed.includes(a));
  }

  // Anyone authenticated can pull system images
  if (inSystemNamespace(requested.name)) {
    return requested.actions.filter((a) => a === 'pull');
  }

  // Same for library/* — base images that plugin Dockerfiles depend on
  // via bare `FROM <name>` references. The one non-superadmin PUSH grant here is
  // the deploy's base-image push: the `deploy-bootstrap` service principal with
  // an explicit `plugins:write` (auth-resolver `mayPushBaseImages`), and ONLY
  // into `library/*` — it gets no other namespace beyond the pulls above.
  if (inLibraryNamespace(requested.name)) {
    const allowed = identity.mayPushBaseImages === true ? ['pull', 'push'] : ['pull'];
    return requested.actions.filter((a) => allowed.includes(a));
  }

  // Org-prefixed repo: the matching org can always pull; PUSH additionally requires
  // plugins:write (or admin) — otherwise any member with a valid token could
  // `docker push` and overwrite an existing plugin image, poisoning pipelines that
  // resolve it. `plugins:write` gates the plugin *record*; this gates the raw image.
  if (requested.name.startsWith(orgPrefix)) {
    const allowed = identity.canWritePlugins ? ['pull', 'push'] : ['pull'];
    return requested.actions.filter((a) => allowed.includes(a));
  }

  // A TEAM resolves its direct parent org's `public` plugins (api/plugin
  // read-plugins.ts: `visibility='public' AND org_id=P`), so its pipelines must
  // be able to PULL those images — otherwise the plugin resolves at lookup and
  // then fails at CodeBuild image pull. Pull only, and only those PUBLIC
  // plugins' repositories: the parent's org-only and private plugins stay
  // the parent's. The parent id comes from the signed token claim, never from
  // the request; the public set from the plugin service.
  const parentPrefix = identity.parentOrgId ? `${ORG_NAMESPACE_PREFIX}${identity.parentOrgId}/` : null;
  if (parentPrefix && requested.name.startsWith(parentPrefix)) {
    const name = requested.name.slice(parentPrefix.length);
    if (!ctx.parentPublicPlugins?.has(name)) return [];
    return requested.actions.filter((a) => a === 'pull');
  }

  return [];
}

/**
 * Build the JWT `x5c` header value from the signing certificate PEM: a JSON array of
 * base64 (standard, not base64url) DER certs, leaf first. Docker Distribution v3
 * verifies a token by chaining the JWT's `x5c` leaf cert to a cert in its
 * `rootcertbundle` (this same self-signed cert); it dropped the older libtrust `kid`
 * scheme. Each PEM CERTIFICATE block's body is already the base64 DER, so we split on
 * the blocks (a rotation bundle may hold several) and strip markers + whitespace from
 * each. Throws if the PEM carries no certificate — a bare public key or empty secret
 * fails fast at startup instead of silently shipping a malformed x5c that the registry
 * rejects on every token. Computed once at startup.
 */
function certsToX5c(pem: string): string[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (!blocks?.length) {
    throw new Error(
      'REGISTRY_TOKEN_CERTIFICATE must be an x509 certificate PEM (no CERTIFICATE block found) — '
        + 'registry v3 verifies the token via its x5c cert chain, not a bare public key.',
    );
  }
  return blocks.map((b) => b.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, ''));
}
const x5c = certsToX5c(config.tokenSigning.certificatePem);

/**
 * Fail startup unless `REGISTRY_TOKEN_PRIVATE_KEY` is the key of the LEAF
 * certificate in `REGISTRY_TOKEN_CERTIFICATE` (its first block).
 *
 * This is the signing-key rotation guard. A rotation runs with a two-cert
 * bundle — new first, outgoing second — so the registry trusts both while
 * tokens minted under either are still alive. If the operator swaps the key
 * without putting the matching cert first, every issued token carries an `x5c`
 * leaf whose public key can't verify its own signature, and the registry
 * rejects 100% of pulls and pushes with an opaque error. Loud at boot beats
 * that.
 */
function assertSigningKeyMatchesLeaf(): void {
  const leaf = config.tokenSigning.certificatePem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0];
  if (!leaf) return; // certsToX5c already threw for a cert-less PEM.
  // createPublicKey reads a certificate PEM as well as a private key, so one
  // SPKI comparison covers both sides.
  const spki = (pem: string) => createPublicKey(pem).export({ format: 'pem', type: 'spki' }).toString();
  if (spki(leaf) !== spki(config.tokenSigning.privateKeyPem)) {
    throw new Error(
      'REGISTRY_TOKEN_PRIVATE_KEY does not match the FIRST certificate in REGISTRY_TOKEN_CERTIFICATE. '
        + 'During a signing-key rotation the bundle must list the NEW certificate first (see docs/runbooks/secret-rotation.md); '
        + 'every token would otherwise carry an x5c leaf that cannot verify its own signature.',
    );
  }
}
assertSigningKeyMatchesLeaf();

// Rotation visibility: a multi-cert bundle IS the registry signing key's
// "previous value still accepted" state — the outgoing cert stays trusted by
// the registry until the operator trims the bundle back to one.
registerPreviousSecretProbe('REGISTRY_TOKEN_CERTIFICATE', () => x5c.length > 1);

logger.info('Initialized token service', { issuer: config.tokenSigning.issuer, certsInBundle: x5c.length });

/**
 * Mint a registry token for the given identity + granted access claims. Signed with
 * the configured private key; the header carries the `x5c` cert chain so Docker
 * Distribution v3 verifies it against its `rootcertbundle`.
 */
function issueRegistryToken( identity: Identity,
  access: RegistryScope[],
  account: string,
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: config.tokenSigning.issuer,
    sub: identity.type === 'management'
      ? 'management'
      : identity.type === 'quarantine'
        ? `quarantine:${identity.submissionId}`
        : `${identity.orgId}:${identity.userId}`,
    aud: config.tokenSigning.service,
    exp: now + config.tokenSigning.expiresInSeconds,
    nbf: now,
    iat: now,
    jti: randomUUID(),
    access,
    account,
  };

  return jwt.sign(payload, config.tokenSigning.privateKeyPem, {
    algorithm: 'RS256',
    header: { x5c, typ: 'JWT', alg: 'RS256' },
  });
}

/**
 * Lazily-constructed quota service client. Pointed at the platform-wide
 * quota service so push-gate enforcement can read each org's
 * `storageBytes` cap before issuing a token that includes `push` scope.
 * The gate fails CLOSED when the cap cannot be verified (see
 * {@link isStorageOverBudget}).
 */
const quotaService = createQuotaService();

/**
 * Authorize all requested scopes and issue a registry token. The granted
 * scopes may be a subset of requested (or empty); per the Distribution
 * token spec, the caller will get the appropriate 403 when they retry the
 * registry call with a token that doesn't grant the operation.
 *
 * Any granted `push` action on `org-{orgId}/*` is gated on the org's
 * `storageBytes` quota — if measured usage reaches the enforced limit (nominal
 * plus the grace band), push is stripped from that scope's actions (pull stays
 * so existing images remain reachable). Only `jwt` identities are gated. The
 * weekly blob-GC push freeze strips `push` from EVERY identity's scopes.
 */
export async function authorizeAndIssue( identity: Identity,
  requestedScopes: RequestedScope[],
  account: string,
): Promise<{ token: string; accessCount: number; access: RegistryScope[]; storageGate: StorageGateDecision | null; pushFrozen: boolean }> {
  const access: RegistryScope[] = [];
  let storageGate: StorageGateDecision | null = null;
  // The weekly blob-GC push freeze (blob-gc-window.ts) applies to EVERY
  // identity, management included: a manifest this service PUTs during the
  // mark-and-sweep is as exposed as a tenant's.
  const frozen = pushFreezeActive(config.tokenSigning.expiresInSeconds);
  let pushFrozen = false;
  // A team pulling from its parent's namespace: which of the parent's plugins
  // are public (one plugin-service read per issuance, cached briefly).
  const parentPrefix = identity.type === 'jwt' && identity.parentOrgId ? `${ORG_NAMESPACE_PREFIX}${identity.parentOrgId}/` : null;
  const ctx: ScopeContext = {};
  if (parentPrefix && identity.type === 'jwt' && requestedScopes.some((s) => s.type === 'repository' && s.name.startsWith(parentPrefix))) {
    ctx.parentPublicPlugins = await parentPublicPlugins(identity.parentOrgId!);
  }
  for (const scope of requestedScopes) {
    let granted = authorizeScope(identity, scope, ctx);

    // Storage budget gate. Only relevant when:
    // 1. We've granted `push` (no point checking on pull-only),
    // 2. The scope is an `org-X/*` repo (system images are platform-managed),
    // 3. The identity is a JWT identity (management bypasses the cap).
    // The decision is computed at most once per token-issuance call.
    // NOTE: gated on `type === 'jwt'` alone — non-jwt management/service tokens
    // already bypass here. Do NOT also exempt `identity.isAdmin`: an org
    // owner/admin is a normal tenant for storage purposes and must not be able to
    // push past their org's storageBytes quota.
    if ( granted.includes('push') &&
      identity.type === 'jwt' &&
      scope.name.startsWith(`${ORG_NAMESPACE_PREFIX}${identity.orgId}/`)
    ) {
      if (storageGate === null) storageGate = await isStorageOverBudget(identity.orgId);
      if (storageGate.overBudget) {
        granted = granted.filter((a) => a !== 'push');
      }
    }

    if (frozen && granted.includes('push')) {
      granted = granted.filter((a) => a !== 'push');
      pushFrozen = true;
    }

    if (granted.length > 0) {
      access.push({ type: scope.type, name: scope.name, actions: granted });
    }
  }
  return {
    token: issueRegistryToken(identity, access, account),
    accessCount: access.length,
    // What was GRANTED (after scope authorization and the storage push-gate) —
    // the route audits this, not what was asked for.
    access,
    // Why `push` is missing, when the storage gate is what removed it. `null`
    // when the gate never ran (pull-only, a non-tenant identity, no org scope).
    // The route carries it into the audit detail: granted access alone cannot
    // distinguish "did not ask to push" from "was refused at the storage cap".
    storageGate,
    // True when `push` was asked for and withheld by the blob-GC freeze.
    pushFrozen,
  };
}

/**
 * The storage push-gate's verdict WITH its numbers, so a refusal can be
 * explained rather than just applied.
 *
 * A stripped `push` scope reaches the client as a bare 403 from the
 * Distribution protocol, which names nothing — so `docker push` failing at the
 * storage cap reads as a permissions problem. The protocol constrains what can
 * be returned at issuance, but it does not constrain what the PLATFORM records:
 * carrying the reason and the byte figures into the audit trail and the log is
 * what lets an operator answer "why can't this org push?" with "storage 26.1 GB
 * of 25 GB" instead of a guess.
 */
export interface StorageGateDecision {
  /** True when `push` must be stripped. */
  overBudget: boolean;
  reason: StorageGateReason;
  /** Measured bytes, or `null` when the usage read did not answer. */
  usageBytes: number | null;
  /** The org's NOMINAL cap (-1 unlimited, `null` unknown). */
  limitBytes: number | null;
  /** The cap enforcement binds on — nominal plus the grace band. */
  enforcedBytes: number | null;
}

/**
 * Every storage-gate reason, keyed: whether it is a FAIL-CLOSED verdict (the cap
 * could not be verified, so push is stripped unless QUOTA_STORAGE_FAIL_OPEN) and
 * the sentence that explains it. The reason union derives from the keys, so a
 * new reason cannot go unexplained.
 */
const STORAGE_GATE_REASONS = {
  over_budget: {
    unverified: false,
    text: (d: StorageGateDecision) => `push stripped: storage ${usedOf(d)} of ${capOf(d)}`
      + (d.enforcedBytes !== null && d.limitBytes !== null && d.enforcedBytes > d.limitBytes
        ? ` (including a grace band to ${formatQuotaAmount('storageBytes', d.enforcedBytes)})` : ''),
  },
  quota_unreachable: { unverified: true, text: () => 'the storage quota could not be read' },
  usage_incomplete: {
    unverified: true,
    text: (d: StorageGateDecision) => `the storage usage scan was incomplete, so ${usedOf(d)} of ${capOf(d)} under-counts`,
  },
  gate_error: { unverified: true, text: () => 'the storage gate failed' },
  unlimited: { unverified: false, text: () => 'storage is unlimited for this organization' },
  under_budget: { unverified: false, text: (d: StorageGateDecision) => `storage ${usedOf(d)} of ${capOf(d)}` },
} as const satisfies Record<string, { unverified: boolean; text: (d: StorageGateDecision) => string }>;

/** Why the storage gate decided as it did. */
export type StorageGateReason = keyof typeof STORAGE_GATE_REASONS;

function usedOf(d: StorageGateDecision): string {
  return d.usageBytes === null ? 'unknown' : formatQuotaAmount('storageBytes', d.usageBytes);
}

function capOf(d: StorageGateDecision): string {
  return d.limitBytes === null || d.limitBytes < 0 ? 'unlimited' : formatQuotaAmount('storageBytes', d.limitBytes);
}

/**
 * The gate decision as one human sentence, for the audit detail and the log.
 * Byte figures go through api-core's quota formatter so a refusal reads in the
 * same units the dashboard and the quota notice use.
 */
export function storageGateReason(d: StorageGateDecision): string {
  const entry = STORAGE_GATE_REASONS[d.reason];
  const text = entry.text(d);
  if (!entry.unverified) return text;
  // An unverifiable cap strips push (fail-closed) unless the escape hatch let it
  // through — the sentence must agree with the audit row's `pushStripped`.
  return d.overBudget ? `push stripped: ${text} (fail-closed)` : `push allowed (fail-open): ${text}`;
}

/**
 * When true, the storage push-gate reverts to the old fail-OPEN behavior (a
 * quota-service outage or an inconclusive usage scan allows the push). Default
 * is fail-CLOSED: an unverifiable cap must not silently let over-quota orgs
 * push. Mirrors the `QUOTA_RESERVE_FAIL_OPEN` escape hatch on the reserve path.
 */
const STORAGE_FAIL_OPEN = tunables.storageFailOpen;

/**
 * Compare an org's measured registry storage against its `storageBytes` quota.
 * The decision's `overBudget` is true when the push should be DENIED.
 *
 * Fails CLOSED (deny) when the cap cannot be verified — quota service
 * unreachable, or the usage scan was incomplete (under-counted). A genuine
 * `limit: -1` (unlimited) org is still allowed. Set `QUOTA_STORAGE_FAIL_OPEN=true`
 * to restore the permissive behavior.
 */
async function isStorageOverBudget(orgId: string): Promise<StorageGateDecision> {
  const unknown = (reason: StorageGateReason): StorageGateDecision =>
    ({ overBudget: !STORAGE_FAIL_OPEN, reason, usageBytes: null, limitBytes: null, enforcedBytes: null });
  try {
    const authHeader = getServiceAuthHeader({
      serviceName: 'image-registry',
      orgId,
      orgName: orgId,
      role: 'member',
    });
    const status = await quotaService.check(orgId, 'storageBytes', authHeader);

    // Quota service unreachable / non-ok → the cap is unknown. Deny by default
    // (the `failOpen` sentinel is distinct from a real unlimited reading).
    if (status.failOpen) {
      logger.warn('PUSH_GATE_QUOTA_UNREACHABLE', { orgId, failOpen: STORAGE_FAIL_OPEN });
      emitCounter('registry_storage_gate_total', { outcome: 'quota_unreachable' });
      return unknown('quota_unreachable');
    }

    const limit = status.limit;
    // A malformed answer is an unverifiable cap, not an unlimited one.
    if (typeof limit !== 'number' || !Number.isFinite(limit)) {
      logger.warn('PUSH_GATE_QUOTA_MALFORMED', { orgId, limit });
      emitCounter('registry_storage_gate_total', { outcome: 'gate_error' });
      return unknown('gate_error');
    }
    // Genuine unlimited storage (-1) → no enforcement, allow.
    if (limit < 0) {
      emitCounter('registry_storage_gate_total', { outcome: 'unlimited' });
      return { overBudget: false, reason: 'unlimited', usageBytes: null, limitBytes: -1, enforcedBytes: -1 };
    }

    // The cap enforcement binds on: the nominal limit plus the soft band
    // (QUOTA_STORAGE_GRACE_PCT). Storage is a STOCK — it does not refill — so
    // without a band a downgrade or a cancelled pack flips an account from
    // working to refused with no buffer, which is the billing event most likely
    // to cause it. The band is enforced HERE because the registry is where
    // storage is enforced; the quota service still REPORTS the nominal limit, so
    // the dashboard shows above 100% while inside the band, exactly as
    // `automationCalls` does.
    const enforced = enforcedQuotaLimit('storageBytes', limit);

    // THE ACCOUNT BUDGET. The quota service's status carries the whole pool's
    // measured storage against the pooled cap, so the gate decides against the
    // ACCOUNT's total rather than this one namespace. Storage would otherwise be
    // the only quota without the joint-overshoot guarantee pooling exists to
    // give: a five-team Pro account could hold 5 × 25 GB against a headline
    // 25 GB, and a single Storage Pack would raise every namespace's ceiling.
    //
    // For a FLAT org (no teams) the account total is its own namespace. A
    // `used` of 0 is what a quota service that could not measure returns, so
    // it falls through to the namespace walk below rather than reading as empty.
    if (typeof status.used === 'number' && status.used > 0) {
      const decision: StorageGateDecision = {
        overBudget: status.used >= enforced,
        reason: status.used >= enforced ? 'over_budget' : 'under_budget',
        usageBytes: status.used,
        limitBytes: limit,
        enforcedBytes: enforced,
      };
      if (decision.overBudget) {
        logger.warn('PUSH_DENIED_OVER_ACCOUNT_BUDGET', {
          orgId, usageBytes: status.used, limitBytes: limit, enforcedBytes: enforced,
        });
      }
      emitCounter('registry_storage_gate_total', {
        outcome: decision.overBudget ? 'over_budget_account' : 'under_budget_account',
      });
      return decision;
    }

    // The org's own namespace plus the `public/*` repositories it publishes
    // — a publisher pays for its listed versions.
    // The background snapshot (storage-snapshot.ts): a key read, never a scan on
    // this token-issuance path. No snapshot / stale reads as incomplete below.
    const usage = await readOrgStorageUsage(orgId);
    // Under-counted scan → we can't prove the org is under budget. Inconclusive
    // → deny by default rather than allow a possibly-over-cap push.
    if (usage.incomplete) {
      logger.warn('PUSH_GATE_USAGE_INCOMPLETE', { orgId, usageBytes: usage.bytes, limitBytes: limit });
      emitCounter('registry_storage_gate_total', { outcome: 'usage_incomplete' });
      return { ...unknown('usage_incomplete'), usageBytes: usage.bytes, limitBytes: limit, enforcedBytes: enforced };
    }
    const decision: StorageGateDecision = {
      overBudget: usage.bytes >= enforced,
      reason: usage.bytes >= enforced ? 'over_budget' : 'under_budget',
      usageBytes: usage.bytes,
      limitBytes: limit,
      enforcedBytes: enforced,
    };
    if (decision.overBudget) {
      logger.warn('PUSH_DENIED_OVER_QUOTA', {
        orgId, usageBytes: usage.bytes, limitBytes: limit, enforcedBytes: enforced,
      });
    } else if (usage.bytes >= limit) {
      // Inside the band: the org is over its nominal cap and still pushing. Log
      // it, because it is the window in which it should be acting.
      logger.warn('PUSH_ALLOWED_IN_GRACE_BAND', {
        orgId, usageBytes: usage.bytes, limitBytes: limit, enforcedBytes: enforced,
      });
    }
    emitCounter('registry_storage_gate_total', {
      outcome: decision.overBudget ? 'over_budget' : usage.bytes >= limit ? 'grace_band' : 'under_budget',
    });
    return decision;
  } catch (err) {
    // Unexpected failure in the gate itself → fail closed by default.
    logger.warn('Storage-budget check failed', {
      orgId, failOpen: STORAGE_FAIL_OPEN, error: errorMessage(err),
    });
    emitCounter('registry_storage_gate_total', { outcome: 'gate_error' });
    return unknown('gate_error');
  }
}
