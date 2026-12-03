// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { BILLING_PROVIDERS, DEFAULT_BILLING_PROVIDER, envBool, envFloat, envInt, envOneOf, envParsed, envStr, PLAN_TIERS, type PlanTier, type PlanTierLimits, VALID_TIERS, QUOTA_RESET_DAYS } from '@pipeline-builder/api-core';
import { assertWebAuthnConfig, resolveWebAuthnConfig } from './webauthn-validate.js';
import type { OAuthProviderName } from '../types/oauth-provider.js';

const isDev = (process.env.NODE_ENV || 'development') === 'development';

/** Default platform URL used as fallback for PLATFORM_BASE_URL, CORS, OAuth callbacks, and service URLs. */
const DEFAULT_PLATFORM_URL = 'https://localhost:8443';

/**
 * Read an absolute http(s) URL. Unset / blank → `def`. Anything else — a
 * relative path, another scheme, garbage — falls back to `def` AND is recorded,
 * so startServer's `assertEnvValid` refuses the boot naming it (a typo'd OAuth
 * token endpoint used to be accepted as written and only failed at the first
 * sign-in). A `base` URL has its trailing slashes trimmed because callers append
 * paths to it; an endpoint is kept exactly as written (the breach-check range
 * prefix ends in `/` on purpose, Microsoft's carry a `{tenant}` placeholder).
 */
function envHttpUrl(name: string, def: string, opts: { base?: boolean } = {}): string {
  return envParsed(name, def, (raw) => {
    let url: URL;
    try { url = new URL(raw); } catch { throw new Error('must be an absolute http(s) URL'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('must be an absolute http(s) URL');
    return opts.base ? raw.replace(/\/+$/, '') : raw;
  });
}

/** Where the console is served; the default for CORS, WebAuthn and OAuth callbacks. */
const FRONTEND_URL = envHttpUrl('PLATFORM_FRONTEND_URL', DEFAULT_PLATFORM_URL, { base: true });

/** The targets the deploy trees set as `DEPLOY_TARGET`; `local` is the dev default. */
export const DEPLOY_TARGETS = ['local', 'docker', 'minikube', 'aws-ec2', 'aws-eks'] as const;
export type DeployTarget = (typeof DEPLOY_TARGETS)[number];

/**
 * Each social sign-in provider as DATA: its env-var prefix and default
 * endpoints. `config.oauth.<provider>` is built from it, so a provider is its
 * client id/secret (`OAUTH_<PREFIX>_CLIENT_ID` / `_SECRET`) plus three
 * overridable endpoints (`<PREFIX>_AUTHORIZE_URL` / `_TOKEN_URL` /
 * `_USERINFO_URL`), and adding one to `OAUTH_PROVIDERS` without an entry here
 * is a compile error. GitLab's endpoints default to blank: they derive from
 * its base URL at provider construction.
 */
const OAUTH_PROVIDER_ENDPOINTS = {
  google: {
    prefix: 'GOOGLE',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
  },
  github: {
    prefix: 'GITHUB',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userinfoUrl: 'https://api.github.com/user',
  },
  // Facebook Login is OAuth2 (NOT standards-OIDC): authorize on facebook.com,
  // token + Graph userinfo on graph.facebook.com. The Graph version is pinned
  // and overridable so a Facebook API deprecation is a config change, not a deploy.
  facebook: {
    prefix: 'FACEBOOK',
    authorizeUrl: 'https://www.facebook.com/v19.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v19.0/oauth/access_token',
    userinfoUrl: 'https://graph.facebook.com/v19.0/me',
  },
  // Entra/Azure AD v2 (OIDC). The authorize/token URLs interpolate the tenant at
  // provider-construction time; userinfo is the tenant-agnostic Graph endpoint.
  microsoft: {
    prefix: 'MICROSOFT',
    authorizeUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    userinfoUrl: 'https://graph.microsoft.com/oidc/userinfo',
  },
  gitlab: { prefix: 'GITLAB', authorizeUrl: '', tokenUrl: '', userinfoUrl: '' },
  // "Sign in with LinkedIn using OpenID Connect" (OIDC).
  linkedin: {
    prefix: 'LINKEDIN',
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    userinfoUrl: 'https://api.linkedin.com/v2/userinfo',
  },
} as const satisfies Record<OAuthProviderName, { prefix: string; authorizeUrl: string; tokenUrl: string; userinfoUrl: string }>;

/** One provider's config, from {@link OAUTH_PROVIDER_ENDPOINTS}. Enabled iff it has a client id. */
function oauthProviderConfig(name: OAuthProviderName) {
  const { prefix, authorizeUrl, tokenUrl, userinfoUrl } = OAUTH_PROVIDER_ENDPOINTS[name];
  const clientId = process.env[`OAUTH_${prefix}_CLIENT_ID`] || '';
  return {
    clientId,
    clientSecret: process.env[`OAUTH_${prefix}_CLIENT_SECRET`] || '',
    enabled: !!clientId,
    authorizeUrl: envHttpUrl(`${prefix}_AUTHORIZE_URL`, authorizeUrl),
    tokenUrl: envHttpUrl(`${prefix}_TOKEN_URL`, tokenUrl),
    userinfoUrl: envHttpUrl(`${prefix}_USERINFO_URL`, userinfoUrl),
  };
}

/**
 * Per-tier rate-limit multipliers on `rateLimit.max`, as DATA: the code default
 * for each tier, each overridable via `LIMITER_MULT_<TIER>`.
 *
 * `Record<PlanTier, number>` rather than a partial map, so adding a tier
 * without a multiplier is a compile error — which is exactly what the six
 * hand-written `parseFloat(process.env.LIMITER_MULT_*)` lines bought, and all
 * they bought.
 */
const LIMITER_TIER_MULTIPLIERS: Record<PlanTier, number> = {
  developer: 1,
  pro: 10,
  team: 25,
  business: 35,
  enterprise: 50,
  unlimited: 100,
};

/**
 * {@link LIMITER_TIER_MULTIPLIERS} with `LIMITER_MULT_<TIER>` applied, keyed off
 * `VALID_TIERS` so a new tier needs no second edit here.
 *
 * Read through api-core's `envFloat` (floor 0), the one number parser in the
 * fleet: a malformed `LIMITER_MULT_ENTERPRISE=10abc` or a negative value is
 * recorded and refuses the boot (startServer's `assertEnvValid`) instead of
 * silently running some other multiplier. `0` is honoured as written; the
 * consumer's `|| 1` floors it at the baseline.
 */
function tierMultipliers(): Record<PlanTier, number> {
  return Object.fromEntries(VALID_TIERS.map((tier) => [
    tier,
    envFloat(`LIMITER_MULT_${tier.toUpperCase()}`, LIMITER_TIER_MULTIPLIERS[tier], { min: 0 }),
  ])) as Record<PlanTier, number>;
}

/**
 * Validate that `SECRET_ENCRYPTION_KEY` is set. AI provider keys and IdP
 * client secrets are encrypted at rest and the read paths have no clear-text
 * fallback. Refuse to boot in production when this env is
 * missing so a misconfig surfaces immediately instead of crashing on the
 * first decrypt. In dev, fall back to a deterministic placeholder so
 * single-machine runs don't require any setup.
 */
function requireEncryptionKey(): string {
  const value = process.env.SECRET_ENCRYPTION_KEY;
  if (value) return value;
  if (isDev) {
    // 32-byte deterministic dev key (hex). Operators MUST set the env in
    // any deploy that handles real customer keys — this dev value is
    // documented as insecure in deploy/*.env.example.
    return '0000000000000000000000000000000000000000000000000000000000000000';
  }
  throw new Error(
    'SECRET_ENCRYPTION_KEY is required in production. '
    + 'Generate with: head -c 32 /dev/urandom | base64',
  );
}

/** Object-lock mode for exported chain heads. `none` = the target has no
 *  object-lock support (the export still runs, just without WORM retention). */
function auditHeadLockMode(): 'COMPLIANCE' | 'GOVERNANCE' | 'none' {
  // Case-insensitive; anything else is recorded and refuses the boot.
  return envOneOf('AUDIT_HEAD_EXPORT_LOCK_MODE', ['COMPLIANCE', 'GOVERNANCE', 'none'] as const, 'COMPLIANCE');
}

/**
 * Application configuration object.
 * All values are loaded from environment variables with defaults.
 */
// Boot-time required-env validation. Calling requireEncryptionKey()
// during module load means a misconfigured production deploy throws
// here, before any HTTP handler can hit the encryption code path.
// The returned value isn't used (secret-encryption reads process.env
// directly).
requireEncryptionKey();

export const config = {
  app: {
    port: envInt('PORT', 3000),
    frontendUrl: FRONTEND_URL,
  },

  // Deployment target (aws-ec2 | aws-eks | local | docker | minikube), surfaced by
  // the public /config endpoint so the frontend can gate target-specific UI.
  deployTarget: envOneOf('DEPLOY_TARGET', DEPLOY_TARGETS, 'local'),
  // Whether the gateway serves the five operator consoles at all. The AWS nginx
  // trees swap in a 404 stub when this is false, so the dashboard must not offer
  // a tile that cannot work — reported through /config for the same reason
  // `deployTarget` is: one prebuilt frontend image serves every deploy.
  //
  // The local targets have no such switch (their consoles are always served,
  // ungated), so `true` is the right answer there as well as the AWS default.
  adminConsolesEnabled: envBool('ADMIN_CONSOLES_ENABLED', true),

  // Which assistant surface the dashboard offers: the Ask agent (default) or
  // help topics alone. Served by the public /config endpoint, because the
  // frontend ships as ONE prebuilt image across every target and a
  // NEXT_PUBLIC_* inline could not differ per deployment.
  //
  // `help-topics` is for a deployment that does not want to run the assistant at
  // all — no GPU node, no provider key, or a policy against sending questions to
  // a model. It is NOT the switch for the business-hours window: that is
  // ASK_SCHEDULE_* on the ask-agent service, and the panel falls back to help topics on
  // its own via GET /ask-agent/availability.
  //
  // Case-insensitive; any other value falls back to the Ask agent and is
  // recorded, so the boot refuses it like every other mistyped setting.
  askUiMode: envOneOf('ASK_UI_MODE', ['ask-agent', 'help-topics'] as const, 'ask-agent'),

  // The CLI the onboarding step tells a new org to install, and where to read
  // about it. Served by the public /config endpoint for the same reason as
  // `deployTarget` and `askUiMode`: the frontend is ONE prebuilt image across
  // every target, so a build-time inline could not be set from a deployment's
  // .env at all. An air-gapped or white-labelled install republishes the CLI
  // under its own name and registry, and both the install command and the link
  // have to follow or the step tells people to install a package they cannot
  // reach.
  //
  // `cliNpmUrl` DERIVES from the package name when unset, so renaming the
  // package alone keeps the link correct. It is rendered into an href, so a
  // non-http(s) scheme is rejected in favour of the default rather than being
  // passed to the browser — operator-supplied config, but a `javascript:` URL
  // in an anchor is not a cost worth carrying for one env var.
  cli: (() => {
    const npmPackage = process.env.CLI_NPM_PACKAGE?.trim() || '@pipeline-builder/pipeline-manager';
    const fallbackUrl = `https://www.npmjs.com/package/${npmPackage}`;
    return { npmPackage, npmUrl: envHttpUrl('CLI_NPM_URL', fallbackUrl) };
  })(),

  server: {
    trustProxy: envInt('TRUST_PROXY', 1),
    /** How often the readiness monitor re-checks Mongo after boot. */
    readinessMonitorIntervalMs: envInt('READINESS_MONITOR_INTERVAL_MS', 15_000),
    /** Force-exit deadline for a graceful shutdown. */
    shutdownTimeoutMs: envInt('SHUTDOWN_TIMEOUT_MS', 15_000),
  },

  cors: {
    credentials: envBool('CORS_CREDENTIALS', true),
    // Each entry must be an http(s) ORIGIN (scheme://host[:port]), stored in its
    // canonical form: a trailing slash or a path never matches a browser's
    // Origin header, so such a value used to fail silently as blocked requests.
    origin: envParsed('CORS_ORIGIN', [new URL(FRONTEND_URL).origin], (raw) => {
      const origins = raw.split(',').map((entry) => entry.trim()).filter(Boolean);
      if (origins.length === 0) throw new Error('must list at least one origin');
      return origins.map((entry) => {
        let url: URL;
        try { url = new URL(entry); } catch { throw new Error(`"${entry}" is not an absolute http(s) origin`); }
        if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.pathname !== '/' || url.search || url.hash) {
          throw new Error(`"${entry}" is not an http(s) origin (scheme://host[:port], no path)`);
        }
        return url.origin;
      });
    }),
  },

  rateLimit: {
    max: envInt('LIMITER_MAX', 100),
    windowMs: envInt('LIMITER_WINDOW_MS', 900000), // 15 min
    /**
     * Per-tier multipliers on top of `rateLimit.max`. A premium-plan org
     * gets its baseline budget multiplied; free/unauthenticated callers
     * stay at the baseline. The JWT carries `tier` (set at issuance time
     * from the org's `planId`), so dispatch is request-local with no
     * extra DB lookup. Sysadmins bypass entirely via the `skip` predicate.
     */
    tierMultipliers: tierMultipliers(),
    /**
     * Per-IP FAILED credential presentations (`signInLimiter`) — and, as a
     * separate bucket of the same size, per-IP sign-ups (`registerLimiter`).
     * See middleware/auth-limiters.ts for which routes spend it.
     */
    auth: {
      max: envInt('AUTH_LIMITER_MAX', 20),
      windowMs: envInt('AUTH_LIMITER_WINDOW_MS', 900000), // 15 min
    },
    /**
     * Per-IP pre-auth reads and flow starts a sign-in page makes on its own
     * (provider list, passkey autofill challenge, SSO discovery). Generous:
     * they reveal nothing, and one office NAT loads the page many times.
     */
    authDiscovery: {
      max: envInt('AUTH_DISCOVERY_LIMITER_MAX', 60),
      windowMs: envInt('AUTH_DISCOVERY_LIMITER_WINDOW_MS', 60000), // 1 min
    },
    /** Per-USER authenticated writes to one's own factors and account. */
    accountSecurity: {
      max: envInt('ACCOUNT_SECURITY_LIMITER_MAX', 30),
      windowMs: envInt('ACCOUNT_SECURITY_LIMITER_WINDOW_MS', 900000), // 15 min
    },
  },
  auth: {
    passwordMinLength: envInt('PASSWORD_MIN_LENGTH', 8),
    /**
     * bcrypt cost factor for password hashing. Lives under `auth`, not
     * `auth.jwt` — it has nothing to do with JWT signing; the previous
     * placement was a copy-paste artifact.
     */
    passwordSaltRounds: envInt('BCRYPT_SALT_ROUNDS', 12),
    jwt: {
      /**
       * ES256 user-token signing. `mode: 'kms'` keeps the private
       * key inside AWS KMS (asymmetric `ECC_NIST_P256`, sign-only); `mode:
       * 'local'` reads a PEM from disk — a bind mount under compose, a mounted
       * Kubernetes Secret on minikube. Rotation is by `kid`: the *_PREVIOUS
       * key is PUBLISHED in the JWKS but never signs, so tokens it minted keep
       * verifying for one overlap window.
       *
       * Prefer a KMS ALIAS over an ARN — an alias carries no AWS account id.
       */
      signing: {
        mode: envOneOf('TOKEN_SIGNING_MODE', ['local', 'kms'] as const, 'local'),
        keyFile: process.env.TOKEN_SIGNING_KEY_FILE || undefined,
        previousKeyFile: process.env.TOKEN_SIGNING_KEY_PREVIOUS_FILE || undefined,
        kmsKeyId: process.env.TOKEN_SIGNING_KMS_KEY_ID || undefined,
        kmsPreviousKeyId: process.env.TOKEN_SIGNING_KMS_KEY_PREVIOUS_ID || undefined,
        /** KMS endpoint override (VPC interface endpoint / local stand-in) — the
         *  same fleet-wide variable api-core's secret-encryption client reads.
         *  Region comes from the SDK's own chain (`AWS_REGION`). */
        kmsEndpoint: process.env.AWS_KMS_ENDPOINT || undefined,
      },
      // Short access-token TTL (15 min). The frontend silently refreshes off the
      // token's expiry (see frontend/src/lib/api/core.ts), so a short lifetime is
      // transparent to users. It also bounds the WORST-CASE revocation window: on
      // a privilege change we publish the user's new tokenVersion to Redis so the
      // stateless services reject stale tokens immediately, but if that publish
      // (or Redis) is unavailable, a stale token can only outlive the change by at
      // most this TTL before natural expiry forces a refresh.
      // 60 s – 24 h: outside it the boot is refused (the only signer owns the bound).
      expiresIn: envInt('JWT_EXPIRES_IN', 900, { min: 60, max: 86_400 }), // 15 min
      /** Pinned on every token platform signs and checked on every token it verifies,
       *  when set. Must match what api-core's requireAuth expects. */
      issuer: process.env.JWT_ISSUER || undefined,
      audience: process.env.JWT_AUDIENCE || undefined,
      /**
       * Per-tier access-token TTL overrides (seconds). When a tier's
       * override is unset, falls back to `expiresIn`. Enterprise/
       * compliance-driven customers typically want SHORTER TTLs (e.g.
       * 30 minutes) so a stolen token's blast window is smaller;
       * developer tier keeps the default for convenience. The actual
       * lookup happens at token issuance — see `resolveTokenExpiresIn`.
       */
      // Built from VALID_TIERS so adding a tier in api-core surfaces a
      // compile error here.
      tierExpiresIn: Object.fromEntries(
        VALID_TIERS.map((tier) => {
          const name = `JWT_EXPIRES_IN_${tier.toUpperCase()}`;
          // Sentinel-free "unset stays unset": envInt cannot express undefined,
          // so probe first, then parse through the shared reader. A SET value is
          // returned as-is (an explicit 0 stays 0) — only "absent" is undefined.
          return [tier, process.env[name]?.trim() ? envInt(name, 0, { min: 60, max: 86_400 }) : undefined];
        }),
      ) as Record<PlanTier, number | undefined>,
    },
    refreshToken: {
      // No secret of its own any more: a refresh token is a user token, so it is
      // signed with the SAME ES256 key (and rotated by the same `kid`) as every
      // other credential that speaks for a person. `REFRESH_TOKEN_SECRET` and
      // `REFRESH_TOKEN_SECRET_PREVIOUS` are gone.
      //
      // Also the Max-Age of the browser's refresh cookie, which reads this same
      // variable directly — see helpers/session-cookie.ts.
      expiresIn: envInt('REFRESH_TOKEN_EXPIRES_IN', 2592000), // 30 days
    },
    /**
     * Platform ceiling on INTERACTIVE session lifetime (helpers/session-policy.ts).
     * `maxAgeDays`: from the sign-in that opened the session, however active it
     * is. `idleTimeoutMinutes`: since the session's last real ACTIVITY (a
     * refresh the client marks `activity: 'user'`, or switch-org — never a
     * background poll); default 15, minimum 5. An org can only tighten either
     * (`Organization.sessionPolicy`). Machine credentials keep their own fixed
     * end and are not idle-timed.
     */
    session: {
      maxAgeDays: envInt('SESSION_MAX_AGE_DAYS', 30, { min: 1 }),
      idleTimeoutMinutes: envInt('SESSION_IDLE_TIMEOUT_MINUTES', 15, { min: 5 }),
    },
    /**
     * Email-verification token lifetime (ms). 24 h default; tokens are
     * single-use and tied to the user record so a short TTL is mostly a
     * UX trade-off (users following a stale link have to re-request).
     */
    verificationTokenTtlMs: envInt('AUTH_VERIFICATION_TOKEN_TTL_MS', 86400000),
    /**
     * Forgot-password link lifetime (ms). 1 h default — much shorter than the
     * verification link, because this one sets a credential: a reset email left
     * sitting in a mailbox is an account takeover waiting for whoever reads it.
     */
    passwordResetTokenTtlMs: envInt('AUTH_PASSWORD_RESET_TOKEN_TTL_MS', 3600000),
    /**
     * Lifetime of the forced-password-change handle a sign-in returns instead of
     * a session when the account must change its password
     * (services/password-change-challenge.ts). Long enough to think of a new
     * password; short enough that a captured handle is worthless.
     */
    passwordChangeChallengeTtlMs: envInt('PASSWORD_CHANGE_CHALLENGE_TTL_MS', 600_000, { min: 60_000 }), // 10 min
    /**
     * TTL (seconds) for a published session-revocation entry (Redis key
     * `authrev:tv:<userId>`). This is a CEILING/floor: the effective TTL used at
     * publish time is `max(this, jwt.expiresIn, …jwt.tierExpiresIn)` — see
     * helpers/session-revocation.ts — so a revocation entry NEVER lapses while an
     * access token minted before it could still be alive (which would let a
     * revoked token slip through the services' fail-open read). Defaults to a
     * safe 1-hour ceiling well above the 15-min base access-token lifetime.
     */
    sessionRevocationTtlSeconds: envInt('SESSION_REVOCATION_TTL_SECONDS', 3600),
    /**
     * OAuth 2.0 device authorization grant (RFC 8628) — how `pipeline-manager
     * auth login` signs in without ever holding a password.
     *
     * The defaults are the RFC's own guidance: a 10-minute code lifetime (long
     * enough to walk to a browser, short enough that an unclaimed code is
     * worthless) and a 5-second minimum poll interval. `maxPolls` is a
     * runaway/abuse ceiling on ONE device code — a well-behaved client at the
     * advertised interval spends ~120 polls over the full TTL.
     */
    device: {
      ttlMs: envInt('DEVICE_CODE_TTL_MS', 600_000), // 10 min
      intervalSeconds: envInt('DEVICE_CODE_INTERVAL_SECONDS', 5),
      maxPolls: envInt('DEVICE_CODE_MAX_POLLS', 200),
      /** Cap on the in-memory pending-state fallback (Redis-less deployments). */
      maxPending: envInt('DEVICE_MAX_PENDING', 1000),
      /** How long an approval's step-up proof stays good for the session the
       *  CLI collects on its next poll (one poll interval plus slack). */
      approvalGraceMs: envInt('DEVICE_APPROVAL_GRACE_MS', 300_000), // 5 min
    },

    /**
     * Passkeys (WebAuthn). The relying-party identity comes from
     * `PLATFORM_FRONTEND_URL` — never from the request — and is validated at
     * boot by `assertWebAuthnConfig` (see config/webauthn-validate.ts).
     *
     * A registered passkey is bound to `rpID` permanently: changing it orphans
     * every credential, so the overrides exist for deployments whose frontend
     * URL is not the origin users actually browse to (a CDN alias, a split
     * app/api hostname), not as a routine knob.
     *
     * The challenge TTL is the window between "/…/options" and "/…/verify" —
     * long enough to pick a finger/PIN, short enough that a captured challenge
     * is worthless. Ceremony state lives in the shared Redis pending-state store
     * and is consumed once.
     */
    webauthn: {
      ...resolveWebAuthnConfig(process.env, FRONTEND_URL),
      challengeTtlMs: envInt('WEBAUTHN_CHALLENGE_TTL_MS', 120_000), // 2 min
      /** Cap on the in-memory challenge fallback (Redis-less deployments). */
      maxPendingCeremonies: envInt('WEBAUTHN_MAX_PENDING_CEREMONIES', 1000),
      /**
       * FIDO Metadata Service (MDS3) — only consulted when an org sets an
       * authenticator (AAGUID) allowlist. Registration into such an org requests
       * DIRECT attestation and verifies it against MDS; without a loaded MDS
       * blob that registration is REFUSED (the policy asked for provenance we
       * could not check).
       *
       * Source order: `FIDO_MDS_BLOB_PATH` (a downloaded blob JWT on disk — the
       * air-gapped path) wins; otherwise the blob is fetched from `FIDO_MDS_URL`
       * (default the FIDO Alliance's MDS3 endpoint — platform already calls the
       * public internet for OAuth / OIDC / breach checks). `FIDO_MDS_URL=off`
       * disables fetching. Either way the blob's signature chain is verified
       * against the FIDO root before a single statement is trusted, and it is
       * cached in memory for `FIDO_MDS_REFRESH_MS`.
       */
      mds: {
        blobPath: process.env.FIDO_MDS_BLOB_PATH || undefined,
        url: (process.env.FIDO_MDS_URL ?? '').trim().toLowerCase() === 'off'
          ? undefined
          : envHttpUrl('FIDO_MDS_URL', 'https://mds.fidoalliance.org/'),
        fetchTimeoutMs: envInt('FIDO_MDS_FETCH_TIMEOUT_MS', 10_000),
        refreshMs: envInt('FIDO_MDS_REFRESH_MS', 86_400_000), // 24 h
        /** After a FAILED load, loads are not retried for this long — an
         *  unreachable MDS costs one timeout per window, not one per request. */
        retryAfterFailureMs: envInt('FIDO_MDS_RETRY_AFTER_FAILURE_MS', 300_000, { min: 1000 }), // 5 min
      },
    },

    /**
     * Breached-password check (HIBP "Pwned Passwords" k-anonymity range API).
     * Only the first 5 hex chars of the password's SHA-1 leave the process; the
     * response is ~800 suffixes the comparison happens against locally (and is
     * padded, so its size says nothing either).
     *
     * `PASSWORD_BREACH_CHECK=hibp` (default) checks at registration, password
     * change and admin reset; `off` disables it (air-gapped installs).
     *
     * FAIL-OPEN, deliberately: an unreachable/slow range API lets the password
     * through (metered as `outcome="unavailable"`, alertable) rather than making
     * registration and password changes depend on a third party's uptime. The
     * check is defence-in-depth on top of the length/complexity rules and the
     * login throttle, not the only line — while a password reset that fails
     * during an HIBP outage would strand a locked-out person entirely.
     */
    passwordBreachCheck: {
      mode: envOneOf('PASSWORD_BREACH_CHECK', ['hibp', 'off'] as const, 'hibp'),
      rangeUrl: envHttpUrl('PASSWORD_BREACH_CHECK_URL', 'https://api.pwnedpasswords.com/range/'),
      timeoutMs: envInt('PASSWORD_BREACH_CHECK_TIMEOUT_MS', 2_000),
    },

    /**
     * Password sign-in throttling. `/auth/*` is already behind the per-IP auth
     * limiter (`AUTH_LIMITER_*`); this adds a PER-ACCOUNT bucket on
     * `/auth/login`, keyed by a hash of the normalized identifier, that counts
     * only FAILED attempts — so a credential-stuffing run spread across many IPs
     * still stalls on the account, while the owner's successful sign-ins never
     * consume it.
     */
    loginThrottle: {
      perAccountMax: envInt('LOGIN_ACCOUNT_LIMITER_MAX', 10),
      perAccountWindowMs: envInt('LOGIN_ACCOUNT_LIMITER_WINDOW_MS', 900_000), // 15 min
    },

    /**
     * DURABLE per-account password lockout (helpers/password-lockout.ts) — the
     * Mongo-backed backstop for the Redis bucket above, which fails open on a
     * store error. After `maxFailures` failed passwords for a real account
     * within `windowMs`, password sign-in for it is refused for `lockoutMs`
     * whatever the password. Defaults MATCH the Redis bucket, so while Redis is
     * healthy the bucket (which answers every identifier alike) trips first and
     * this never adds an "account exists" signal of its own.
     */
    passwordLockout: {
      maxFailures: envInt('LOGIN_ACCOUNT_LOCKOUT_MAX_FAILURES', envInt('LOGIN_ACCOUNT_LIMITER_MAX', 10)),
      windowMs: envInt('LOGIN_ACCOUNT_LOCKOUT_WINDOW_MS', envInt('LOGIN_ACCOUNT_LIMITER_WINDOW_MS', 900_000)),
      lockoutMs: envInt('LOGIN_ACCOUNT_LOCKOUT_MS', envInt('LOGIN_ACCOUNT_LIMITER_WINDOW_MS', 900_000)),
    },

    /**
     * Authenticator-app codes (TOTP, RFC 6238). The algorithm parameters are NOT
     * configurable — SHA-1 / 6 digits / 30 s is the only combination every
     * authenticator reads reliably (see utils/totp.ts); a knob here would only
     * let an operator produce enrolments that scan and then never verify.
     *
     * What IS tunable is the abuse envelope. A 6-digit code is ~20 bits, so the
     * lockout — not the code — is what makes online guessing hopeless: after
     * `maxFailures` consecutive wrong codes the account's TOTP verification is
     * refused for `lockoutMs` whatever the next code is, on the sign-in path and
     * the step-up path alike.
     */
    totp: {
      /** Shown by the authenticator above the code, and baked into the enrolment
       *  QR. A deployment-identifying label, not a secret. */
      issuer: process.env.TOTP_ISSUER || 'Pipeline Builder',
      /** Consecutive failures before the account's TOTP is locked out. */
      maxFailures: envInt('TOTP_MAX_FAILURES', 5),
      /** How long that lockout lasts. */
      lockoutMs: envInt('TOTP_LOCKOUT_MS', 900_000), // 15 min
      /**
       * Lifetime of the sign-in MFA challenge — the handle a password sign-in
       * returns INSTEAD of a session when the account has TOTP. Long enough to
       * unlock a phone and read a code, short enough that a captured handle is
       * worthless. Held in the shared Redis pending-state store.
       */
      challengeTtlMs: envInt('TOTP_LOGIN_CHALLENGE_TTL_MS', 300_000), // 5 min
      /** Cap on the in-memory challenge fallback (Redis-less deployments). */
      maxPendingChallenges: envInt('TOTP_MAX_PENDING_CHALLENGES', 1000),
    },
  },

  mongodb: {
    // MONGODB_URI must be set via environment; no credentials in source code.
    // Example: mongodb://mongo:<password>@mongodb:27017/platform?replicaSet=rs0&authSource=admin
    uri: (() => {
      const uri = process.env.MONGODB_URI;
      if (!uri) throw new Error('MONGODB_URI environment variable is required');
      return uri;
    })(),
    // Pool sizing: bound the connection ceiling so multiple replicas don't
    // exhaust Mongo's default cap.
    maxPoolSize: envInt('MONGO_MAX_POOL', 20),
    minPoolSize: envInt('MONGO_MIN_POOL', 2),
    serverSelectionTimeoutMs: envInt('MONGO_SERVER_SELECTION_MS', 5000),
    // Boot-time connect retry: capped exponential backoff instead of a crash
    // loop while Mongo comes up (index.ts `initDependencies`).
    connectRetryBaseMs: envInt('MONGO_CONNECT_RETRY_BASE_MS', 1000, { min: 100 }),
    connectRetryMaxMs: envInt('MONGO_CONNECT_RETRY_MAX_MS', 10_000, { min: 100 }),
  },

  email: {
    enabled: envBool('EMAIL_ENABLED', false),
    from: process.env.EMAIL_FROM || 'noreply@example.com',
    fromName: process.env.EMAIL_FROM_NAME || 'Platform',
    provider: envOneOf('EMAIL_PROVIDER', ['smtp', 'ses'] as const, 'smtp'),
    /**
     * Upper bound on one send, per transport phase. Sends are awaited INLINE on
     * request paths (forgot-password, verification email, internal notify), and
     * the library defaults are minutes (nodemailer: 2 min connect, 10 min
     * socket; the AWS SDK: none) — a stalled mail server would hold the request,
     * and its connection, that long. Bounded, a send fails fast and `send()`
     * returns false (counted on `platform_email_send_total{outcome="failure"}`).
     */
    timeoutMs: envInt('EMAIL_SEND_TIMEOUT_MS', 10_000),
    smtp: {
      host: process.env.SMTP_HOST || 'localhost',
      port: envInt('SMTP_PORT', 587),
      secure: envBool('SMTP_SECURE', false),
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
    },
    ses: {
      region: process.env.SES_REGION || process.env.AWS_REGION || 'us-east-1',
      accessKeyId: process.env.SES_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.SES_SECRET_ACCESS_KEY || '',
      /**
       * SES configuration set applied to every send. The AWS deploy provisions
       * it (`--email`) wired to an SNS topic that tracks bounces/complaints —
       * SES enforces reputation at the account level, so this is how operators
       * see and alert on it. Empty => no config set (sends still work).
       */
      configurationSet: process.env.SES_CONFIGURATION_SET || '',
    },
  },

  invitation: {
    expirationDays: envInt('INVITATION_EXPIRATION_DAYS', 7),
    maxPendingPerOrg: envInt('INVITATION_MAX_PENDING_PER_ORG', 50),
    // How often the reaper flips stale `pending` invites (past `expiresAt`) to
    // `expired`. The capacity/roster queries already exclude stale rows at read
    // time, so this sweep is durability/hygiene — default hourly.
    sweepIntervalMs: envInt('INVITATION_SWEEP_INTERVAL_MS', 3600000),
    // Invitations the reaper expires per pass — bounds the per-row audit
    // fan-out; a backlog drains over successive sweeps.
    reapBatchSize: envInt('INVITATION_REAP_BATCH_SIZE', 500, { min: 1 }),
  },

  organization: {
    // Org SOFT-DELETE retention window. `DELETE /organization/:id` does not
    // hard-delete: it soft-deletes (sets `deletedAt`/`purgeAfter`), snapshots
    // the org durably, and cuts access at the token chokepoint. The purge sweep
    // then runs the destructive cascade for any org whose `purgeAfter` has
    // lapsed. Default 7-day grace so an accidental delete can be restored.
    //
    // FLOOR: the effective deadline is `max(this, SOFT_DELETE_RETENTION_DAYS)`
    // — see `orgPurgeRetentionMs` in services/org-cascade-service.ts. The org
    // must outlive the rows it owns, which the cascade tombstones under the
    // shared 30-day row window; purging the org first orphaned those rows for
    // the remainder. Raising this above the row window takes effect as written.
    deletionRetentionDays: envInt('ORG_DELETION_RETENTION_DAYS', 7),
    // How often the purge sweep scans for expired soft-deleted orgs and runs the
    // fail-closed cascade. Default hourly; the sweep is idempotent and never
    // throws (log + continue), so a transient failure retries next tick.
    purgeSweepIntervalMs: envInt('ORG_PURGE_SWEEP_INTERVAL_MS', 3600000),
    // Per-call timeout for a cascade-outbox delivery to a downstream service.
    cascadeHttpTimeoutMs: envInt('ORG_CASCADE_HTTP_TIMEOUT_MS', 5000),
    // The registry leg walks every repo's tags and deletes per manifest, so it
    // is slower in kind than the other cascade calls — a correct purge of a
    // large namespace must not fail on the shared 5s budget.
    registryCascadeHttpTimeoutMs: envInt('ORG_CASCADE_REGISTRY_HTTP_TIMEOUT_MS', 120_000),
    // Audit events the purge archives per bulkWrite (bounds peak memory so a
    // tenant at the retention ceiling cannot OOM the pod mid-purge), and the
    // hard cap on audit events one org export artifact carries (it materializes
    // as one JSON object, so it truncates newest-first and says so).
    purgeAuditArchiveBatchSize: envInt('ORG_PURGE_AUDIT_ARCHIVE_BATCH_SIZE', 1000, { min: 1 }),
    exportAuditCap: envInt('ORG_EXPORT_AUDIT_CAP', 50_000, { min: 1 }),
    // The durable cascade outbox (services/cascade-outbox.ts): every downstream
    // leg of an org purge / user erasure, delivered by one leader-locked
    // dispatcher with exponential backoff until a 2xx or the attempt ceiling.
    // Defaults: a 30s tick; backoff 30s doubling to a 6h cap; dead after 12
    // attempts (~21h of retries). The lease keeps a leg from being delivered
    // twice concurrently — it must exceed the slowest leg's timeout.
    cascadeOutbox: {
      intervalMs: envInt('CASCADE_OUTBOX_INTERVAL_MS', 30_000, { min: 1000 }),
      batchSize: envInt('CASCADE_OUTBOX_BATCH_SIZE', 50, { min: 1 }),
      maxAttempts: envInt('CASCADE_OUTBOX_MAX_ATTEMPTS', 12, { min: 1 }),
      backoffBaseMs: envInt('CASCADE_OUTBOX_BACKOFF_BASE_MS', 30_000, { min: 1 }),
      backoffMaxMs: envInt('CASCADE_OUTBOX_BACKOFF_MAX_MS', 6 * 60 * 60 * 1000, { min: 1 }),
      leaseMs: envInt('CASCADE_OUTBOX_LEASE_MS', 10 * 60 * 1000, { min: 1000 }),
    },
    // Domain-based join: how often the re-verification sweep runs (0 disables it)
    // and how long since the last successful DNS check before a domain is re-checked.
    domainReverifyIntervalMs: envInt('DOMAIN_REVERIFY_INTERVAL_MS', 24 * 60 * 60 * 1000),
    domainReverifyStaleMs: envInt('DOMAIN_REVERIFY_STALE_MS', 7 * 24 * 60 * 60 * 1000),
    // Most service accounts one org may hold (services/service-account-service.ts).
    // Bounds the blast radius of a compromised admin session and the per-org
    // listing cost; reported to the console as `maxAccounts`.
    maxServiceAccounts: envInt('ORG_MAX_SERVICE_ACCOUNTS', 50, { min: 1 }),
    // The post-change per-org KMS verification (services/kms-config-verify.ts):
    // sweep cadence, orgs checked per pass (oldest due first; a backlog drains
    // over passes), and the claim lease — a claimer that dies leaves a marker
    // that comes due again after it.
    kmsVerify: {
      intervalMs: envInt('KMS_VERIFY_INTERVAL_MS', 60_000, { min: 1000 }),
      batchSize: envInt('KMS_VERIFY_BATCH_SIZE', 50, { min: 1 }),
      leaseMs: envInt('KMS_VERIFY_LEASE_MS', 5 * 60_000, { min: 10_000 }),
    },
  },

  oauth: {
    /** Base URL for OAuth callback redirects (e.g. https://yourdomain.com) */
    callbackBaseUrl: envHttpUrl('OAUTH_CALLBACK_BASE_URL', FRONTEND_URL, { base: true }),
    /** How long any one call to an OAuth provider (token exchange, user info)
     *  may take — headers AND body — before it is abandoned as a provider failure. */
    providerFetchTimeoutMs: envInt('OAUTH_PROVIDER_FETCH_TIMEOUT_MS', 10_000, { min: 1000 }),
    stateTtlMs: envInt('OAUTH_STATE_TTL_MS', 600000), // 10 min
    cleanupIntervalMs: envInt('OAUTH_CLEANUP_INTERVAL_MS', 60000), // 1 min
    /** Cap on the in-memory pending-state fallback shared by the social OAuth
     *  and SSO flows (used only when Redis is not configured). */
    maxPendingStates: envInt('OAUTH_MAX_PENDING_STATES', 1000),
    /** OIDC discovery/JWKS cache TTL. Kept short so IdP key rotation is picked
     *  up quickly; a `kid` miss also forces a live JWKS refetch regardless. */
    oidcDocCacheTtlMs: envInt('OIDC_DOC_CACHE_TTL_MS', 60 * 60 * 1000),
    /** Clock skew tolerated on a SAML assertion's NotBefore / NotOnOrAfter.
     *  Small on purpose — this is the allowance for ordinary NTP drift between
     *  the IdP and this deployment, not a way to accept stale assertions. */
    samlClockSkewMs: envInt('SAML_CLOCK_SKEW_MS', 60 * 1000),
    /** How long an unanswered SAML AuthnRequest id stays valid, i.e. how long a
     *  user has to finish signing in at their IdP. */
    samlRequestTtlMs: envInt('SAML_REQUEST_TTL_MS', 10 * 60 * 1000),
    /** Floor on how long a SPENT assertion id is remembered for replay refusal.
     *  The real window is the assertion's own NotOnOrAfter when that is longer. */
    samlAssertionReplayTtlMs: envInt('SAML_ASSERTION_REPLAY_TTL_MS', 10 * 60 * 1000),
    /** How long the one-time handoff minted by the ACS stays redeemable — the
     *  few seconds it takes the browser to follow one redirect. */
    samlHandoffTtlMs: envInt('SAML_HANDOFF_TTL_MS', 2 * 60 * 1000),
    /** An IdP-initiated SAML logout revokes the matching sessions in batches of
     *  this many, and at most `samlSloMaxSessions` per message: one replayed
     *  LogoutRequest must not pull unbounded rows or hold the request open. Over
     *  the cap is reported (audit detail + metric), never silent. */
    samlSloRevokeBatchSize: envInt('SAML_SLO_REVOKE_BATCH_SIZE', 100, { min: 1 }),
    samlSloMaxSessions: envInt('SAML_SLO_MAX_SESSIONS', 1000, { min: 1 }),
    google: oauthProviderConfig('google'),
    github: oauthProviderConfig('github'),
    facebook: oauthProviderConfig('facebook'),
    microsoft: {
      ...oauthProviderConfig('microsoft'),
      // `common` (any Microsoft account — default), `organizations`,
      // `consumers`, or a specific tenant id/domain.
      tenant: process.env.OAUTH_MICROSOFT_TENANT || 'common',
    },
    gitlab: {
      ...oauthProviderConfig('gitlab'),
      // gitlab.com by default, or a self-hosted instance; the endpoints derive
      // from it unless overridden individually.
      baseUrl: envHttpUrl('OAUTH_GITLAB_BASE_URL', 'https://gitlab.com', { base: true }),
    },
    linkedin: oauthProviderConfig('linkedin'),
  },

  observability: {
    /** How often each replica samples the org/user count gauges. Anything under
     *  30s isn't useful since Prometheus polls every 15s. (The Prometheus / Loki /
     *  Alertmanager proxy and the alerting/on-call settings moved to ops-center.) */
    scraperIntervalMs: envInt('PLATFORM_SCRAPER_INTERVAL_MS', 60_000),
  },
  audit: {
    // How many days to retain audit events. Enforced by the retention prune
    // (services/audit-retention.ts), which watermarks each chain before deleting.
    retentionDays: envInt('AUDIT_RETENTION_DAYS', 90),
    // How often the retention prune runs. Hourly: an event outlives the window
    // by at most this long.
    retentionPruneIntervalMs: envInt('AUDIT_RETENTION_PRUNE_INTERVAL_MS', 3_600_000, { min: 60_000 }),
    // Platform-local audit() writes that fail are spooled (Redis) and
    // re-appended on this interval instead of being dropped.
    spoolDrainIntervalMs: envInt('AUDIT_SPOOL_DRAIN_INTERVAL_MS', 30_000),
    // Periodic HMAC-signed chain-head export to WRITE-ONCE object storage
    // (S3/MinIO bucket with Object Lock). `/audit/verify` checks each chain
    // against its published head, which is what makes TAIL truncation (deleting
    // the newest rows + rewinding the in-DB head) detectable. Disabled when the
    // endpoint/bucket/credentials are unset.
    headExport: {
      endpoint: envHttpUrl('AUDIT_HEAD_EXPORT_S3_ENDPOINT', '', { base: true }),
      bucket: process.env.AUDIT_HEAD_EXPORT_S3_BUCKET || 'audit-heads',
      region: process.env.AUDIT_HEAD_EXPORT_S3_REGION || 'us-east-1',
      accessKeyId: process.env.AUDIT_HEAD_EXPORT_S3_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.AUDIT_HEAD_EXPORT_S3_SECRET_ACCESS_KEY || '',
      prefix: process.env.AUDIT_HEAD_EXPORT_PREFIX || 'audit-heads',
      lockMode: auditHeadLockMode(),
      // Object-lock retain-until = export time + this many days. Defaults well
      // past the event TTL so a head outlives the rows it vouches for.
      retentionDays: envInt('AUDIT_HEAD_EXPORT_RETENTION_DAYS', 400, { min: 1 }),
      intervalMs: envInt('AUDIT_HEAD_EXPORT_INTERVAL_MS', 300_000, { min: 10_000 }),
      // Deadline for one chain-head PUT/GET (utils/s3-sigv4.ts). The export runs
      // in a leader-locked job, where an untimed request would hold the lock and
      // silently stop the anchor being published. 0 (or a negative) means the
      // default, as the original `Number(...) || 10_000` read did.
      s3TimeoutMs: envInt('AUDIT_HEAD_EXPORT_S3_TIMEOUT_MS', 10_000, { min: 0 }) || 10_000,
    },
  },

  impersonation: {
    // How often the reaper flips lapsed `pending` / `approved` impersonation
    // requests to `expired` (services/impersonation-reaper.ts). Status is
    // otherwise only corrected lazily, so this bounds how stale it can be; keep
    // it well under IMPERSONATION_REQUEST_TTL_MS. The request/session TTLs
    // themselves stay in constants/impersonation.ts, which must import nothing.
    reaperIntervalMs: envInt('IMPERSONATION_REAPER_INTERVAL_MS', 5 * 60 * 1000, { min: 1000 }),
  },

  scim: {
    // `documentationUri` served in the SCIM ServiceProviderConfig — the human
    // docs an IdP links to. Overridable for installs that republish the docs
    // internally (air-gapped installs cannot reach the public site). The paging
    // and rate-limit knobs stay in constants/scim.ts, which must import nothing.
    documentationUrl: envStr('SCIM_DOCUMENTATION_URL', 'https://docs.pipeline-builder.io/docs/authentication.html'),
  },

  quota: {
    // Quota microservice connection
    serviceHost: process.env.QUOTA_SERVICE_HOST || 'quota',
    servicePort: envInt('QUOTA_SERVICE_PORT', 3000),
    serviceTimeoutMs: envInt('QUOTA_SERVICE_TIMEOUT_MS', 5000), // 5s
    // The usage-counter period, shared with the quota service (api-core's single
    // definition). A service account's OWN token-exchange budget rolls over on it
    // too, so its window matches every other quota in the deployment.
    resetDays: QUOTA_RESET_DAYS,
    // Plan tier presets (each tier's limits). Consumed by Organization model
    // schema defaults.
    // Keyed off `VALID_TIERS`, so `config.quota.tier[tier]` is indexable by every
    // PlanTier — including `unlimited`, the billing-disabled default, which a
    // hand-written list had to remember to carry. Copies rather than the catalog's
    // own objects: this config is handed to Mongoose as schema defaults.
    tier: Object.fromEntries(
      VALID_TIERS.map((tier) => [tier, { ...PLAN_TIERS[tier].limits }]),
    ) as Record<PlanTier, PlanTierLimits>,
  },

  billing: {
    enabled: (process.env.BILLING_ENABLED || 'true').toLowerCase() !== 'false',
    // The SAME `BILLING_PROVIDER` the billing service charges through (shared
    // catalog, refuses boot on an unknown value). On `aws-marketplace` signup
    // provisions nothing — entitlements come from AWS — and a pending marker is
    // cleared without calling billing.
    provider: envOneOf('BILLING_PROVIDER', BILLING_PROVIDERS, DEFAULT_BILLING_PROVIDER),
    serviceHost: process.env.BILLING_SERVICE_HOST || 'billing',
    servicePort: envInt('BILLING_SERVICE_PORT', 3000),
    serviceTimeoutMs: envInt('BILLING_SERVICE_TIMEOUT_MS', 5000), // 5s
    // Paid-signup provisioning: retry the billing subscription POST a couple of
    // times with short backoff before persisting the durable pending marker.
    provisionRetryAttempts: envInt('BILLING_PROVISION_RETRY_ATTEMPTS', 3),
    provisionRetryBaseMs: envInt('BILLING_PROVISION_RETRY_BASE_MS', 200),
    // Reconcile cadence for orgs whose signup billing bootstrap failed
    // (pendingBillingPlanId marker). The pass also runs once at start, under the
    // same leader lock. 0 disables reconcile entirely (markers then stay until
    // it is re-enabled — BillingReconcileStuck will say so).
    reconcileIntervalMs: envInt('BILLING_RECONCILE_INTERVAL_MS', 300000), // 5 min
    // How long a 404 "plan not found" keeps being retried, from the marker's
    // first attempt, before it counts as a refusal. Covers a fresh install
    // whose plan catalog is still seeding, and a plan being renamed.
    planNotFoundRetryMs: envInt('BILLING_PLAN_NOT_FOUND_RETRY_MS', 24 * 60 * 60 * 1000, { min: 60_000 }),
    // Max orgs a single reconcile pass processes (oldest-marked first). Bounds
    // pass duration so it can't overlap the next interval; leftovers roll to the
    // following pass. The interval itself IS the retry loop.
    reconcileBatchSize: envInt('BILLING_RECONCILE_BATCH_SIZE', 50),
    // Max random per-org jitter (ms) inside a reconcile pass, so a fleet-wide
    // billing outage doesn't produce a synchronized retry thundering-herd.
    reconcileJitterMs: envInt('BILLING_RECONCILE_JITTER_MS', 250),
  },

  compliance: {
    enabled: (process.env.COMPLIANCE_ENABLED || 'true').toLowerCase() !== 'false',
    serviceHost: process.env.COMPLIANCE_SERVICE_HOST || 'compliance',
    servicePort: envInt('COMPLIANCE_SERVICE_PORT', 3000),
    serviceTimeoutMs: envInt('COMPLIANCE_SERVICE_TIMEOUT_MS', 5000), // 5s
  },

  // Message service — used for service-to-service in-app notifications
  // (domain-join requests). Disabled → in-app notifications are silently skipped (email
  // still sent). Mirrors the other downstream-service blocks.
  message: {
    enabled: (process.env.MESSAGE_ENABLED || 'true').toLowerCase() !== 'false',
    serviceHost: process.env.MESSAGE_SERVICE_HOST || 'message',
    servicePort: envInt('MESSAGE_SERVICE_PORT', 3000),
    serviceTimeoutMs: envInt('MESSAGE_SERVICE_TIMEOUT_MS', 5000), // 5s
  },
  // Reached by ONE caller: the org-delete cascade's private-namespace purge
  // (`DELETE /internal/org-namespace/:orgId`). Platform holds no registry
  // client otherwise.
  imageRegistry: {
    serviceHost: process.env.IMAGE_REGISTRY_SERVICE_HOST || 'image-registry',
    servicePort: envInt('IMAGE_REGISTRY_SERVICE_PORT', 3000),
  },
  // Reached by the cascade outbox's org-purge leg
  // (`POST /pipelines/internal/orgs/:orgId/purge`) and the runner-key re-encryption.
  pipeline: {
    serviceHost: process.env.PIPELINE_SERVICE_HOST || 'pipeline',
    servicePort: envInt('PIPELINE_SERVICE_PORT', 3000),
    // The runner-signing-key re-encryption call after a secret-key or per-org
    // KMS change (services/runner-key-reencrypt.ts): it rewrites every
    // non-retired key row, one transaction each, so it gets far more than the
    // shared 5s budget.
    runnerKeyReencryptTimeoutMs: envInt('RUNNER_KEY_REENCRYPT_TIMEOUT_MS', 120_000, { min: 1000 }),
  },
  // Reached by the cascade outbox's org-purge and user-erasure legs
  // (`/internal/plugins/orgs/:orgId/purge`, `/internal/plugins/users/:userId/erase`).
  plugin: {
    serviceHost: process.env.PLUGIN_SERVICE_HOST || 'plugin',
    servicePort: envInt('PLUGIN_SERVICE_PORT', 3000),
  },
  // Reached by ONE caller: the cascade outbox's org-purge leg
  // (`POST /ops/internal/orgs/:orgId/purge`) — dashboards, alert rules/destinations.
  opsCenter: {
    serviceHost: process.env.OPS_CENTER_SERVICE_HOST || 'ops-center',
    servicePort: envInt('OPS_CENTER_SERVICE_PORT', 3000),
  },
  reporting: {
    // Reached for exactly one thing: telling reporting that a member left, so the
    // stakeholder reports they OWNED stop (see services/report-ownership.ts). Short
    // timeout because it rides a member-deactivation request the admin is waiting
    // on, and the scheduler re-checks owners anyway.
    serviceHost: process.env.REPORTING_SERVICE_HOST || 'reporting',
    servicePort: envInt('REPORTING_SERVICE_PORT', 3000),
    serviceTimeoutMs: envInt('REPORTING_SERVICE_TIMEOUT_MS', 5000), // 5s
  },
} as const;

// Boot-time relying-party validation (see config/webauthn-validate.ts). Done
// HERE, at module load, for the same reason as `requireEncryptionKey()` above: a
// bad RP ID must stop the process, not surface as an unexplained SecurityError
// in the first person's passkey ceremony — and, worse, orphan any credential
// registered under a value that later has to be corrected.
assertWebAuthnConfig(config.auth.webauthn);

export type Config = typeof config;
