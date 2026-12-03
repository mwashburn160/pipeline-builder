// GENERATED FROM docs/environment-variables.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 9a3f620ea5e8b28f8c2ff266b1586d0cd6aed113469be3ee89f76b813968563e
// SPDX-License-Identifier: Apache-2.0
import { FileCode } from 'lucide-react';
import type { HelpTopic } from '../types';

export const envVariablesTopic: HelpTopic = {
  "icon": FileCode,
  "id": "env-variables",
  "title": "Environment Variables",
  "description": "Configuration reference for all services",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Complete reference for every environment variable across the Pipeline Builder services."
        }
      ]
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Start from your target's template, not from this page. Each deploy target ships its own .env.example; copy it and fill in the secrets.",
            "Set only what your target needs. Defaults here mirror the code, so an unset variable is a deliberate default, not a gap.",
            "Never commit a .env. Generate secrets with openssl rand -base64 32.",
            "Several switches interact. A master switch being off makes everything beneath it inert — EMAIL_ENABLED, BILLING_ENABLED, BILLING_DISCOUNTS_ENABLED, REPORT_SCHEDULER_ENABLED.",
            "Per-tier overrides follow a pattern: PLAN_TIER_<TIER>_<LIMIT>, BILLING_PLAN_<TIER>_MONTHLY, JWT_EXPIRES_IN_*.",
            "Secrets belong in a sealed secret or SSM, not in a ConfigMap. The k8s targets build app-env from the whole .env, so anything you put there is mounted.",
            "Some values must match something outside the app — EMAIL_FROM against the SES IAM condition, SES_REGION against the identity's region.",
            "A malformed or out-of-range value refuses to start, it is never silently replaced by the default. The api services check every variable at startup and exit naming each bad one; the CLI, the Lambdas and the CDK app refuse immediately; the frontend fails next build for a bad NEXT_PUBLIC_* value and checks its server-side values when the server starts. Booleans accept true/false, 1/0, yes/no and on/off (any case); an unset or blank variable takes its default."
          ]
        }
      ]
    },
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Every variable is grouped by concern — core, authentication, databases, plugin builds, quotas, compliance, email, billing, AWS and Lambda, timeouts, caching, and more — with its default and effect."
        },
        {
          "type": "text",
          "content": "This is for anyone deploying or operating the platform. Pair it with the per-target templates:"
        },
        {
          "type": "list",
          "items": [
            "deploy/local/docker/.env.example",
            "deploy/local/minikube/.env.example",
            "deploy/aws/ec2/.env.example",
            "deploy/aws/eks/.env.example"
          ]
        },
        {
          "type": "note",
          "content": "Security: generate JWT secrets with openssl rand -base64 32. Never commit .env files to version control."
        }
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "list",
          "items": [
            "A variable is read once, by the service that owns it. Most are not global — EMAIL_* is platform-only, COMPLIANCE_* is the compliance service, and so on.",
            "The deploy target decides how it arrives. Docker Compose passes named variables through; the k8s targets build the app-env ConfigMap from the whole .env, so a key present there reaches the pods whether or not the example file lists it.",
            "An unset variable takes the code's default, which is what this page documents.",
            "Master switches gate their sections. With EMAIL_ENABLED=false, every other EMAIL_* and SES_* value is inert; the same shape applies to billing, discounts and the report scheduler.",
            "Secrets should not travel as plain env. Provision them as sealed secrets or from SSM, and mount them."
          ]
        }
      ]
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Copy your target's .env.example to .env. Do not start from this page — the template has the right shape for your target.",
            "Fill in every CHANGE_ME. pb_gen_env_secrets fills the random ones on first bring-up and then asserts none is left in a required secret.",
            "Override only what you need. Everything else is documented here so you can confirm the default rather than restate it.",
            "Put real secrets in a sealed secret or SSM — STRIPE_SECRET_KEY, AUDIT_CHAIN_HMAC_KEY, BILLING_DISCOUNT_KEYS, SECRET_ENCRYPTION_KEY and the signing keys.",
            "On k8s, update the Secret and the ConfigMap, then kubectl rollout restart the affected Deployments. Editing .env alone changes nothing already running.",
            "Check the cross-system matches before you call it done — EMAIL_FROM against the SES policy condition, SES_REGION against the identity."
          ]
        },
        {
          "type": "text",
          "content": "Use the Table of Contents below to jump to a section."
        }
      ]
    },
    {
      "id": "table-of-contents",
      "title": "Table of Contents",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Core -- Server basics (port, logging, URLs)",
            "Authentication -- JWT, OAuth, passkeys, password policy",
            "Databases -- PostgreSQL, MongoDB, Redis",
            "Docker Registry -- Image registry for plugin builds",
            "Plugin Builds -- buildkit sidecar, queue config",
            "Quotas & Rate Limiting -- Per-org resource limits",
            "Plugin Ecosystem -- Public directory, publishing, reviews, submissions (flags)",
            "Service Discovery -- Inter-service hostnames and ports",
            "Compliance -- Compliance bypass and scan scheduling",
            "Email -- SMTP and SES configuration",
            "Billing -- Subscription billing provider",
            "Reporting & DORA -- Event reporting, DORA metrics, retention",
            "AWS CDK / CodeBuild -- CodeBuild compute",
            "Timeouts -- Request, build, and connection timeouts",
            "Caching -- Response and entity cache TTLs",
            "SSE -- Server-sent events configuration",
            "Admin consoles -- pgAdmin, Mongo Express credentials, and the gateway switch",
            "Pagination & Limits -- API response limits",
            "AI Providers -- API keys for AI-powered generation",
            "Frontend -- Build-time and runtime frontend settings",
            "CLI (pipeline-manager) -- Environment the CLI reads"
          ]
        }
      ]
    },
    {
      "id": "core",
      "title": "Core",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLATFORM_BASE_URL",
              "https://localhost:8443",
              "API gateway URL. Must be an absolute http(s) URL (a trailing / is trimmed); anything else refuses startup"
            ],
            [
              "PLATFORM_FRONTEND_URL",
              "https://localhost:8443",
              "Frontend URL (email links, OAuth redirects). Must be an absolute http(s) URL; anything else refuses startup"
            ],
            [
              "DEPLOY_TARGET",
              "local",
              "Deployment target (aws-ec2, aws-eks, local, docker, minikube). Served by the platform /config endpoint at runtime (the frontend is one shared prebuilt image, so this is NOT a NEXT_PUBLIC_* build-time inline); the onboarding CLI-setup step shows the AWS-only store-token/setup-account section only on the AWS targets. Any other value refuses startup"
            ],
            [
              "PORT",
              "3000",
              "Service listen port"
            ],
            [
              "TRUST_PROXY",
              "1",
              "Reverse-proxy hops Express trusts for req.ip. 1 on every target: nginx is the only hop a service sees, and it OVERWRITES X-Forwarded-For with the client address (on AWS that address comes from nginx real_ip, which trusts X-Forwarded-For only from the load balancer CIDRs the setup script derives — PB_TRUSTED_PROXY_CIDRS)."
            ],
            [
              "LOG_LEVEL",
              "info",
              "error, warn, info, http, verbose, debug or silly. Any other value refuses startup"
            ],
            [
              "LOG_FORMAT",
              "json",
              "json (structured) or text (human-readable). Any other value refuses startup"
            ],
            [
              "SERVICE_NAME",
              "api",
              "Service name in logs"
            ],
            [
              "CORS_CREDENTIALS",
              "true",
              "Allow credentials in CORS requests"
            ],
            [
              "CORS_ORIGIN",
              "PLATFORM_BASE_URL",
              "CORS allowed origins (optional), comma-separated; unset or blank allows PLATFORM_BASE_URL; a trailing / on each is trimmed. Each entry is normalised to its origin (scheme + host + port); an entry with a path or a non-http(s) scheme, or a list with no origin at all (for example only commas), refuses startup"
            ]
          ]
        }
      ]
    },
    {
      "id": "authentication",
      "title": "Authentication",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "SERVICE_SIGNING_KEY_FILE",
              "—",
              "Required. Path to THIS service's EC P-256 private key (PKCS#8 PEM) for INTERNAL service-to-service tokens. Different on every service — mounted read-only into that service alone, which is what stops a compromised workload signing as another. Generated by deploy/bin/service-signing-keys.sh; a service refuses to start without it."
            ],
            [
              "SERVICE_KEY_BUNDLE_FILE",
              "—",
              "Required. Path to the PUBLIC per-service key bundle ({\"services\": {\"<name>\": {\"keys\": [<jwk>…]}}}), used to verify peers' tokens. Identical on every service and public — it holds no private material. A token's kid selects the key AND names its owner, and the token's sub must agree, so one service can never speak for another. Re-read on change (mtime) and at least every 5 minutes, so a key rotation needs no restart."
            ],
            [
              "SERVICE_TOKEN_DENYLIST",
              "—",
              "Comma-separated service names (the <name> in sub: service:<name>) whose internal tokens every service rejects. Read at process start: cuts off a compromised service without rotating any key or invalidating other services' tokens"
            ],
            [
              "JWT_EXPIRES_IN",
              "900",
              "Access-token TTL in seconds (15 min) at the platform auth issuer — deliberately short so privilege changes take effect quickly (paired with tokenVersion revocation). Per-tier overrides take precedence. Platform is the only service that reads it (it alone signs user tokens). 60–86400; outside that range refuses startup."
            ],
            [
              "JWT_EXPIRES_IN_DEVELOPER",
              "(inherits JWT_EXPIRES_IN)",
              "Developer-tier access-token TTL override. Every tier override is 60–86400 when set; outside that range refuses startup"
            ],
            [
              "JWT_EXPIRES_IN_PRO",
              "(inherits JWT_EXPIRES_IN)",
              "Pro-tier override — commonly shorter for compliance"
            ],
            [
              "JWT_EXPIRES_IN_TEAM",
              "(inherits JWT_EXPIRES_IN)",
              "Team-tier override"
            ],
            [
              "JWT_EXPIRES_IN_BUSINESS",
              "(inherits JWT_EXPIRES_IN)",
              "Business-tier override"
            ],
            [
              "JWT_EXPIRES_IN_ENTERPRISE",
              "(inherits JWT_EXPIRES_IN)",
              "Enterprise-tier override (e.g. 1800 = 30 min)"
            ],
            [
              "JWT_EXPIRES_IN_UNLIMITED",
              "(inherits JWT_EXPIRES_IN)",
              "Unlimited-tier override (billing-disabled default tier)"
            ],
            [
              "JWT_ISSUER",
              "pipeline-builder-platform (deploy configs)",
              "Platform stamps it on every token it signs and every service rejects tokens without it. Applies to both chains. Set on all services at once. Required when NODE_ENV=production: a service refuses to boot without it (outside production, unset disables the check)."
            ],
            [
              "JWT_AUDIENCE",
              "pipeline-builder (deploy configs)",
              "Same as JWT_ISSUER, for the aud claim. Also required in production."
            ],
            [
              "BCRYPT_SALT_ROUNDS",
              "12",
              "bcrypt cost factor for password hashing (10-12 recommended)."
            ],
            [
              "REFRESH_TOKEN_EXPIRES_IN",
              "2592000",
              "Refresh token TTL (30d). Also the Max-Age of the browser's pb_refresh cookie."
            ],
            [
              "SESSION_MAX_AGE_DAYS",
              "30",
              "Platform ceiling on an INTERACTIVE session's age, counted from the sign-in that opened it (renewal never resets it). Past it /auth/refresh answers 401 SESSION_EXPIRED and the person signs in again; the refresh token never outlives it. An org may only shorten it (PATCH /organization/:id/session-policy). Machine credentials keep their own fixed end. Minimum 1. See Session validity."
            ],
            [
              "SESSION_IDLE_TIMEOUT_MINUTES",
              "15",
              "Platform ceiling (minutes) on how long an INTERACTIVE session may go without real activity before it is signed out. Only real activity counts: a /auth/refresh the client marks activity: \"user\" (input since its last refresh — pointer, key, touch, wheel; every CLI renewal), a switch-org, or the sign-in itself. A background poll's refresh (passive, or no signal) renews the token but never moves the idle clock, so an unattended open tab still times out; past the deadline /auth/refresh answers 401 SESSION_EXPIRED (details.reason: \"idle\"). The browser warns 2 minutes before the deadline and then signs every tab out. An org may only shorten it (PATCH /organization/:id/session-policy idleTimeoutMinutes). Not applied to machine credentials, which renew unattended. Minimum 5. See Session validity."
            ],
            [
              "AUTH_REFRESH_COOKIE_PATH",
              "/api/auth/refresh",
              "Path the browser's refresh cookie is scoped to, as the browser sees it (nginx strips /api before proxying, so this is the public path). Change only when the UI is served under a different public prefix."
            ],
            [
              "AUTH_COOKIE_SECURE",
              "true",
              "Secure on the refresh cookie. Every shipped target terminates TLS in front of the gateway and browsers accept Secure on http://localhost, so leave this on. Set false only for a plain-http deployment on a non-localhost hostname, where the browser would otherwise drop the cookie and no session could refresh."
            ],
            [
              "AUTH_LOGIN_BINDING_COOKIE_PATH",
              "/api",
              "Path on the short-lived login-binding cookie. It must stay a prefix of the routes that finish a login — widen it only if the platform is mounted somewhere other than /api, because a path the browser does not send the cookie back on fails the binding check and the login cannot complete"
            ],
            [
              "PASSWORD_MIN_LENGTH",
              "8",
              "Platform minimum password length — the floor every org's own minimum sits on (an org can raise it for its members, up to 128; see Org password policy)"
            ],
            [
              "PASSWORD_BREACH_CHECK",
              "hibp",
              "Breached-password check at registration, password change and admin reset. hibp queries the Have I Been Pwned \"Pwned Passwords\" range API with only the first 5 hex characters of the password's SHA-1 (k-anonymity, padded responses); off disables it (air-gapped installs). Any other value (any case) refuses startup. Fail-open: a timeout or error lets the password through and is metered as platform_password_breach_checks_total{outcome=\"unavailable\"}"
            ],
            [
              "PASSWORD_BREACH_CHECK_URL",
              "https://api.pwnedpasswords.com/range/",
              "Range API base (the 5-char prefix is appended). Point at an internal mirror to keep the check without public egress. Must be an absolute http(s) URL; anything else refuses startup"
            ],
            [
              "PASSWORD_BREACH_CHECK_TIMEOUT_MS",
              "2000",
              "Per-check timeout; past it the check fails open"
            ],
            [
              "PASSWORD_CHANGE_CHALLENGE_TTL_MS",
              "600000",
              "Lifetime (ms, at least 60000) of the forced-password-change handle a sign-in returns when the account must change its password before it gets a session. Platform"
            ],
            [
              "LOGIN_ACCOUNT_LIMITER_MAX",
              "10",
              "Per-account failed password sign-ins allowed per window on POST /auth/login (keyed on a SHA-256 of the normalized identifier; successful sign-ins are not counted). The per-IP limit is AUTH_LIMITER_*"
            ],
            [
              "LOGIN_ACCOUNT_LIMITER_WINDOW_MS",
              "900000",
              "Per-account sign-in throttle window (15 min)"
            ],
            [
              "LOGIN_ACCOUNT_LOCKOUT_MAX_FAILURES",
              "LOGIN_ACCOUNT_LIMITER_MAX",
              "Durable (Mongo-backed) per-account password lockout: failed passwords for a real account within the window before password sign-in is locked. The backstop for the Redis bucket above, which fails open on a store error. Keep it ≥ the bucket's max so the bucket trips first while Redis is healthy"
            ],
            [
              "LOGIN_ACCOUNT_LOCKOUT_WINDOW_MS",
              "LOGIN_ACCOUNT_LIMITER_WINDOW_MS",
              "Window those failures are counted in"
            ],
            [
              "LOGIN_ACCOUNT_LOCKOUT_MS",
              "LOGIN_ACCOUNT_LIMITER_WINDOW_MS",
              "How long the lockout lasts (a password reset lifts it early)"
            ],
            [
              "BOOTSTRAP_SUPERADMIN_EMAILS",
              "—",
              "Comma-separated user emails auto-promoted to isSuperAdmin=true at platform boot. Required for fresh installs — the first sysadmin can only be granted through this env or a direct DB update. Idempotent. Also names who the bootstrap-admin MFA exception applies to (#8): until one of these accounts enrols a passkey or an authenticator app, its password sign-in yields a limited session that can reach only enrolment, sign-out and the setup routes, and SSO enforcement never applies to it. Read live, so changing it needs no redeploy. See Assurance levels and required MFA."
            ],
            [
              "BOOTSTRAP_SETUP_WINDOW_MS",
              "86400000",
              "How long (ms, measured from the system org's creation — the install time) a password-only bootstrap-admin session may still mint the setup service account and its key through the MFA exception. Past it those two routes demand a real second factor; enrolment, sign-out and refresh stay open forever, so a late admin is never locked out. Raise it only for an install that legitimately takes longer than a day to finish; unset / non-positive = the 24h default"
            ],
            [
              "MFA_RECOVER_OPERATOR",
              "—",
              "Default --operator for the scripts/mfa-recover.js factor-reset command — who is running it, recorded as the audit actor. Only read by that command; the flag wins when both are given, and the command refuses to run with neither (an audit row for a factor reset is worth little without a name)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "User-token signing (ES256) — platform only"
        },
        {
          "type": "text",
          "content": "Every token that speaks for a person — access, refresh, step-up and the short-lived token an opaque access key is exchanged for — is signed by platform alone with an EC P-256 key and a kid, and verified by everyone else against the public keys platform publishes at /.well-known/jwks.json. No other service holds a key that can mint one."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "TOKEN_SIGNING_MODE",
              "local",
              "local reads a PEM from disk; kms keeps the private key inside AWS KMS (asymmetric ECC_NIST_P256, SIGN_VERIFY). Platform only. Case-insensitive; any other value refuses startup."
            ],
            [
              "TOKEN_SIGNING_KEY_FILE",
              "—",
              "Required in local mode. Path to the EC P-256 private key (PKCS#8 PEM), generated by deploy/bin/token-signing-keys.sh and mounted from the token-signing-key Kubernetes Secret. Platform refuses to start if it cannot be read."
            ],
            [
              "TOKEN_SIGNING_KEY_PREVIOUS_FILE",
              "—",
              "Rotation: the RETIRING key. It is PUBLISHED in the JWKS (so tokens it signed keep verifying) but never signs anything new. Clear it once every token signed with the old kid has expired — including refresh tokens, which live REFRESH_TOKEN_EXPIRES_IN."
            ],
            [
              "TOKEN_SIGNING_KMS_KEY_ID",
              "—",
              "Required in kms mode. The KMS key, by alias (alias/pipeline-builder-token-signing) — an ARN embeds the AWS account id and must not be used. Platform needs kms:Sign + kms:GetPublicKey."
            ],
            [
              "TOKEN_SIGNING_KMS_KEY_PREVIOUS_ID",
              "—",
              "Rotation counterpart of TOKEN_SIGNING_KEY_PREVIOUS_FILE, in kms mode."
            ],
            [
              "PLATFORM_JWKS_URL",
              "derived",
              "Absolute URL of the key set, for verifiers OUTSIDE the cluster (the pipeline-manager CLI, the pipeline-events Lambda). In-cluster services derive it from PLATFORM_SERVICE_HOST/PLATFORM_SERVICE_PORT; the CLI and the Lambda derive it from PLATFORM_BASE_URL."
            ],
            [
              "JWKS_FETCH_TIMEOUT_MS",
              "3000",
              "Timeout on one JWKS fetch. Verifiers keep serving a key set they already hold if a refresh fails, and FAIL CLOSED (503) if they never obtained one."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Multi-team secret encryption"
        },
        {
          "type": "text",
          "content": "AI provider keys and IdP client secrets are encrypted at rest. SECRET_ENCRYPTION_KEY is required at platform boot — the read paths do not fall back to clear text; a non-encrypted value throws on read. Rotating an org's KMS config re-encrypts that org's secrets under the new key (see the org KMS-config admin endpoint)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "SECRET_ENCRYPTION_KEY",
              "—",
              "Required. 32-byte master key (hex or base64). Generate with `head -c 32 /dev/urandom \\",
              "base64`. Platform aborts startup when this is unset in production."
            ],
            [
              "SECRET_ENCRYPTION_KEY_PREVIOUS",
              "—",
              "Rotation: decrypt-only fallback for rows still wrapped under the outgoing master key (never used to encrypt, and never applied to a per-org-KMS blob). Clear it after node scripts/reencrypt-secrets.js reports 0 failures inside a platform container — see Secret Rotation."
            ],
            [
              "SECRET_ENCRYPTION_PER_ORG_KMS",
              "false",
              "When true, each org's secrets are wrapped under its own KMS CMK (see Organization.kmsConfig, written through the step-up-gated /admin/orgs/:orgId/kms-config). Orgs without an entry fall through to the base master — which is the KMS-wrapped one when SECRET_ENCRYPTION_KMS_KEY_ID is set, and the plaintext SECRET_ENCRYPTION_KEY otherwise. The two modes are independent and compose. Recommended for SOC2 / compliance deploys. Every per-org CMK must be tagged pipeline-builder:secret-encryption=true, or its kms:Decrypt is denied."
            ],
            [
              "SECRET_ENCRYPTION_KMS_KEY_ID",
              "—",
              "(Single-master KMS mode) The CMK that wraps the shared master, as alias/<name> or a key UUID — never an ARN, which embeds the AWS account id. Setting this and _CIPHERTEXT switches the master off SECRET_ENCRYPTION_KEY: the service unwraps it with one kms:Decrypt at boot, so no plaintext master is in the environment. The CMK must be tagged pipeline-builder:secret-encryption=true — that tag is what the deploy's kms:Decrypt grant is scoped to."
            ],
            [
              "SECRET_ENCRYPTION_KMS_CIPHERTEXT",
              "—",
              "(Single-master KMS mode) Base64 KMS-wrapped 32-byte master: aws kms encrypt --key-id <id> --plaintext <base64-master> --output text --query CiphertextBlob. Required alongside _KEY_ID; setting one without the other aborts the deploy."
            ],
            [
              "AWS_KMS_ENDPOINT",
              "(AWS default)",
              "Override the KMS endpoint the secret-encryption client and platform's KMS token signer (TOKEN_SIGNING_MODE=kms) call — for a VPC interface endpoint, or a local KMS stand-in in development. Unset uses the SDK's regional endpoint"
            ],
            [
              "SECRET_ENCRYPTION_KMS_CIPHERTEXT_PREVIOUS",
              "—",
              "Rotation: decrypt-only fallback holding the OUTGOING wrapped master. The KMS counterpart of SECRET_ENCRYPTION_KEY_PREVIOUS; clear it once reencrypt-secrets reports 0 failures."
            ],
            [
              "SECRET_ENCRYPTION_KMS_KEY_ID_PREVIOUS",
              "SECRET_ENCRYPTION_KMS_KEY_ID",
              "Rotation: the CMK that wraps _CIPHERTEXT_PREVIOUS, when the KEY changed and not just the master. Defaults to the current CMK."
            ],
            [
              "KMS_VERIFY_INTERVAL_MS",
              "60000",
              "How often (ms, at least 1000) the platform sweep that checks each org's own KMS configuration runs (SECRET_ENCRYPTION_PER_ORG_KMS). Leader-locked"
            ],
            [
              "KMS_VERIFY_BATCH_SIZE",
              "50",
              "Orgs checked per KMS verification pass (at least 1)"
            ],
            [
              "KMS_VERIFY_LEASE_MS",
              "300000",
              "How long (ms, at least 10000) a claimed KMS check is held before it comes due again, so a crashed pass never loses an org"
            ],
            [
              "RUNNER_KEY_REENCRYPT_TIMEOUT_MS",
              "120000",
              "Timeout (ms, at least 1000) for platform's call asking the pipeline service to re-encrypt an org's runner signing keys after its KMS configuration changes"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Audit tamper evidence"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "AUDIT_CHAIN_HMAC_KEY",
              "—",
              "Required in production (platform refuses to boot without it; ≥ 32 chars). HMAC-SHA256 key of the audit hash chain. Lives outside the database on purpose — someone with Mongo write access but not this key cannot rebuild a consistent chain after editing or deleting events. Generated by deploy/bin/gen-env-secrets.sh (secret; k8s: app-secrets)."
            ],
            [
              "AUDIT_HEAD_EXPORT_S3_ENDPOINT",
              "—",
              "S3 endpoint for the signed chain-head export. http://rustfs:9000 on every target; unset = export off (/audit/verify then cannot detect tail truncation). When set, must be an absolute http(s) URL; anything else refuses startup."
            ],
            [
              "AUDIT_HEAD_EXPORT_S3_BUCKET",
              "audit-heads",
              "Bucket — created with Object Lock by the rustfs-init bootstrap Job on every target, verified live at bootstrap by a WORM smoke test."
            ],
            [
              "AUDIT_HEAD_EXPORT_S3_REGION",
              "us-east-1",
              "Region used for request signing."
            ],
            [
              "AUDIT_CHAIN_VERIFY_BATCH_SIZE",
              "500",
              "Platform. Events /audit/verify reads per cursor batch while it walks the chain (positive integer). Larger batches finish a long chain in fewer round trips at the cost of memory per batch"
            ],
            [
              "AUDIT_HEAD_EXPORT_S3_TIMEOUT_MS",
              "10000",
              "Deadline for one chain-head PUT/GET. The export runs in a leader-locked background job, which is where an untimed request hides: the job keeps its lock, the anchor silently stops being published, and the symptom is a head that is weeks old. A bounded request fails and the next tick retries."
            ],
            [
              "AUDIT_HEAD_EXPORT_S3_ACCESS_KEY_ID",
              "—",
              "Bucket-scoped user (audit-heads-svc): Put (with lock headers) / Get / List on audit-heads only — no delete, the same fine-grained IAM policy MinIO's mc admin policy used (RustFS's rc is mc renamed almost verbatim, same JSON policy syntax)."
            ],
            [
              "AUDIT_HEAD_EXPORT_S3_SECRET_ACCESS_KEY",
              "—",
              "Its secret; generated by gen-env-secrets.sh."
            ],
            [
              "AUDIT_HEAD_EXPORT_PREFIX",
              "audit-heads",
              "Key prefix inside the bucket."
            ],
            [
              "AUDIT_HEAD_EXPORT_LOCK_MODE",
              "COMPLIANCE",
              "COMPLIANCE, GOVERNANCE or none (only for storage without Object Lock)."
            ],
            [
              "AUDIT_HEAD_EXPORT_RETENTION_DAYS",
              "400",
              "Retention stamped on each exported head."
            ],
            [
              "AUDIT_HEAD_EXPORT_INTERVAL_MS",
              "300000",
              "Export period (min 10000)."
            ],
            [
              "AUDIT_SPOOL_DRAIN_INTERVAL_MS",
              "30000",
              "How often every service drains its durable Redis audit spool to the audit store (platform writes Mongo; the others forward to platform)."
            ],
            [
              "AUDIT_SPOOL_MAX_DEPTH",
              "10000",
              "Most audit events one service keeps spooled while the audit store is unreachable; past it the OLDEST are dropped (and counted). Every service"
            ],
            [
              "AUDIT_SPOOL_STALE_OWNER_MS",
              "600000",
              "Heartbeat age (ms) after which another replica reclaims a spooled batch whose drainer died mid-flush. Every service"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Multi-team RLS context"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "RLS_CONTEXT_MODE",
              "warn",
              "Behavior when withTenantTx is called outside any tenant scope. warn logs a stack-traced warning, strict throws, silent is no-op (tests / migration only). Any other value refuses startup. Recommended production rollout: warn for ≥7 days, then flip to strict after the logs show zero spurious warnings."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Multi-team alert webhook relay"
        },
        {
          "type": "text",
          "content": "Read by ops-center, which serves the relay (POST /observability/alert-webhook) and every other Alertmanager receiver. Platform reads none of the variables in this section."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "ALERT_WEBHOOK_INSTANCES",
              "—",
              "JSON array of { id, token, previousToken?, allowedOrgIds? } entries. previousToken is the rotation overlap: while non-empty, either bearer is accepted. Required to enable the relay; unset / empty returns 503 at the webhook endpoint. Each Alertmanager sends X-Alertmanager-Instance: <id> + Authorization: Bearer <token>. allowedOrgIds restricts which orgs that instance can relay alerts for. Malformed JSON, or any entry missing id/token, refuses startup."
            ],
            [
              "ALERT_WEBHOOK_INSTANCE_TOKEN",
              "—",
              "Deploy input: the bundled Alertmanager's relay token. Setup generates it, builds ops-center's ALERT_WEBHOOK_INSTANCES entry (id alertmanager) from it (k8s/ops-center.yaml / the compose ops-center service), and mounts it for Alertmanager."
            ],
            [
              "ONCALL_DEADMAN_URL",
              "—",
              "The dead-man switch: platform POSTs here on an interval, and its absence is the alert. Unset means no dead-man coverage. Separate from ONCALL_EVENTS_URL because PagerDuty has no native heartbeat — theirs is an Event Orchestration pattern, documented as AIOps-powered — so this may point at that orchestration endpoint, a purpose-built dead-man service, or an uptime monitor. This is the one piece of on-call deliberately built rather than bought: a dead-man switch is a clock, not a telecom problem. Deliberately not leader-locked — the beat is per-process, so silence means every replica stopped, where leader-locking would report the leader's health and make a Redis outage look like a total outage."
            ],
            [
              "ONCALL_DEADMAN_INTERVAL_MS",
              "60000",
              "Beat interval. The external service's expected window should be comfortably larger — a single missed beat during a deploy must not page."
            ],
            [
              "SLACK_ALERTS_ENABLED",
              "false",
              "Whether ops-team Slack delivery is declared on. Opt-in, matching ONCALL_ENABLED, so a deployment states what it wants rather than inheriting a channel it may not have. What it does and does not do. It cannot remove the Slack receivers — alertmanager.yml is asserted byte-identical across targets and Alertmanager has no templating — so with the knob off and the URLs empty Alertmanager still attempts delivery and alertmanager_notifications_failed_total climbs. What the knob does is make the decision explicit (empty URLs with the knob on read as an oversight), stop the deploy check demanding credentials for a channel nobody asked for, and drive alert_delivery_enabled{channel=\"slack\"}. AlertmanagerNotificationsFailing is routed to the meta-alerts receiver — ops-center's webhook, which accepts unconditionally — so it stays readable when the Slack path is the thing that is broken."
            ],
            [
              "SLACK_ALERTS_CONFIGURED",
              "false",
              "Derived at deploy time, not authored. pb_check_alert_delivery sets it from whether the Slack webhook URLs are non-empty, and re-running setup converges rather than appending. It exists because ops-center cannot inspect the URLs — a Slack webhook URL is a bearer credential read per notification from Alertmanager's Secret via api_url_file, and it never enters the ops-center process — so ops-center has to be told whether delivery is possible. This is what keeps AlertDeliveryDisabled keyed on reality rather than on the declaration: without it, that alert would fire on any deployment that left SLACK_ALERTS_ENABLED at its default while real URLs sat in its Secret and Slack worked fine. Overriding it by hand only lies to your own dashboard."
            ],
            [
              "ONCALL_ENABLED",
              "false",
              "Whether support criticals page a human via PagerDuty, on top of reaching the ops Slack channel. Opt-in, against this repo's usual opt-out grain (SUPPORT_ENABLED, BILLING_DISCOUNTS_ENABLED): like BILLING_METERING_ENABLED it needs an external credential, and a pager with no routing key would page nobody while reporting success. The Alertmanager route is always present — alertmanager.yml is asserted byte-identical across targets, so it cannot be toggled per deployment — and this flag is honoured at ops-center's /observability/oncall-webhook, which accepts and drops when off. Alertmanager therefore sees a 200 either way and a non-paging deployment collects no notification failures."
            ],
            [
              "PAGERDUTY_ROUTING_KEY",
              "—",
              "The per-service integration key (also called a routing key) used as routing_key in the Events v2 payload. Not a REST API key: an integration key can create events on one service and nothing else, where an API key would be account-wide over incidents, schedules and users. Required when ONCALL_ENABLED=true; enabled-with-empty is refused rather than treated as off, because somebody asked for paging and would not be getting it."
            ],
            [
              "ONCALL_EVENTS_URL",
              "https://events.pagerduty.com/v2/enqueue",
              "The Events v2 endpoint. Overridable for Opsgenie's compatible endpoint or a test double, which is what keeps the provider swappable without touching the four alertmanager.yml copies."
            ],
            [
              "ONCALL_EVENTS_TIMEOUT_MS",
              "5000",
              "Wall-clock cap on one paging call. Bounded because the caller is a webhook handler: a hung pager must not hold an Alertmanager connection open, and a page that arrives late is no better than one that failed."
            ],
            [
              "ONCALL_CASE_LEAD_MINUTES",
              "120",
              "How long before a premium case's response_due_at the per-case trigger starts paging. This is the trigger worth owning product-side: SupportPremiumFirstResponseAtRisk is a p90 over six hours, which can say the distribution drifted but never which case is about to breach — by then most of the eight-hour target is spent. 120 minutes is far enough out for a woken human to read the case and answer it, and still inside the margin the fleet alert leaves, so the precise trigger always fires before the coarse one rather than after it."
            ],
            [
              "ONCALL_SWEEP_INTERVAL_MS",
              "300000",
              "Cadence of the sweep in the message service (the service that owns support_cases). Every tick re-derives the whole set from the table and re-sends trigger on the key case:<id>, which PagerDuty collapses onto one incident — so a tick is idempotent, a repeat is not a second page, and a missed tick costs lead time and nothing else. That idempotence is why the sweep keeps no paged_at column and no ledger."
            ],
            [
              "ONCALL_SWEEP_BATCH_SIZE",
              "100",
              "Cases paged per tick. A tick that exceeds this is an incident rather than a backlog, and the fleet alert covers that shape; the cap exists so one tick cannot walk an unbounded table while holding the leader lock."
            ],
            [
              "ONCALL_SWEEP_STARTUP_DELAY_MS",
              "60000",
              "Settle before the first tick. Paging on a half-booted replica's first database read is how a deploy becomes a page."
            ],
            [
              "ONCALL_SWEEP_LOCK_TTL_MS",
              "120000",
              "Leader-lock TTL — a crash-recovery window only, since withLeaderLock heartbeats for as long as a tick runs. Without Redis the sweep runs on every replica, and that is deliberate: the tick is idempotent on case:<id>, so duplicates are harmless, where failing closed would let a cache outage silence the pager."
            ],
            [
              "ONCALL_PROVIDER",
              "pagerduty",
              "pagerduty \\",
              "custom. pagerduty pins the known Events v2 endpoint; custom means another implementation of the same wire format and requires ONCALL_EVENTS_URL — it does not fall back, because falling back is how a typo'd URL quietly pages the wrong account or pages nobody while reporting success. There is deliberately no opsgenie value: nothing documents Opsgenie accepting the Events v2 shape (its own API takes message/alias/priority, not summary/severity/dedup_key), so naming it would be a config option this client cannot actually talk to — discovered at 3am on the one call that had to work."
            ],
            [
              "PAGERDUTY_WEBHOOK_SECRET",
              "—",
              "Shared secret for inbound PagerDuty v3 webhook signatures: X-PagerDuty-Signature: v1=<hex>, an HMAC-SHA256 over the raw body, and the header may carry several comma-separated v1= values (that is how PagerDuty rotates a secret without downtime, so any match is accepted). Without it POST /observability/oncall-ack refuses every call — fail closed, because an unverified webhook that writes an audit record and a latency metric would let anyone who learns the URL assert that a page was handled. That is the one lie that makes this system report coverage it does not have. The route mounts express.raw for exactly this reason: verifying a re-serialized object fails every time."
            ],
            [
              "PAGERDUTY_API_TOKEN",
              "—",
              "REST token for reading the on-call rota, which answers \"is anyone scheduled over the next N hours\" — the absence check nothing else here can perform. Strictly more powerful than PAGERDUTY_ROUTING_KEY, and that is why it is separate: an integration key can only create events on one service, while a REST token reads incidents, schedules and users account-wide. Empty means no coverage check — the gauge is simply not published and OnCallScheduleGap cannot fire. Never inferred from the routing key."
            ],
            [
              "PAGERDUTY_API_URL",
              "https://api.pagerduty.com",
              "REST base URL. Overridable for a test double."
            ],
            [
              "PAGERDUTY_ESCALATION_POLICY_IDS",
              "—",
              "Comma-separated escalation policy ids to limit the coverage check to. Empty checks the whole account, which over-reports coverage when the same PagerDuty account also serves teams unrelated to this deployment."
            ],
            [
              "ONCALL_SCHEDULE_GAP_LOOKAHEAD_HOURS",
              "48",
              "How far ahead the coverage check looks. 48 hours catches a weekend hole on the Friday; the alert is only as useful as this window."
            ],
            [
              "ONCALL_ROTA_INTERVAL_MS",
              "900000",
              "How often the coverage gauge is refreshed. The answer cannot change faster than a human edits a schedule, and the API is rate-limited and billed per seat rather than per call."
            ],
            [
              "ALERT_WEBHOOK_INSTANCE_TOKEN_PREVIOUS",
              "—",
              "Deploy input: rotation overlap for the above. Rendered into the instance entry's previousToken, so ops-center accepts the outgoing bearer until Alertmanager has restarted with the new one."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Ops-team Slack alert delivery"
        },
        {
          "type": "text",
          "content": "Deploy inputs only — platform never reads these. They are the destinations for PLATFORM-WIDE alerts (severity=critical / warning), which is a different path from the per-org relay above: the relay fans out to each tenant's own configured destinations, these two are the operator's channels."
        },
        {
          "type": "text",
          "content": "Alertmanager does not expand environment variables in its config, so the deploy writes each URL into the alertmanager-slack Secret (k8s) / a compose secret (docker) and mounts it as a file that the target's config/alertmanager/alertmanager.yml reads with api_url_file. The URLs therefore never land in a ConfigMap, and rotating one is a Secret update plus a pod restart with no config change."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "SLACK_CRITICAL_WEBHOOK_URL",
              "—",
              "Slack incoming-webhook URL for the paging channel (#ops-pager in the shipped config). A credential — anyone holding it can post to that channel."
            ],
            [
              "SLACK_WARNING_WEBHOOK_URL",
              "—",
              "Slack incoming-webhook URL for the non-paging channel (#ops-warnings)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Every target's setup refuses to deploy while either is still CHANGE_ME (pb_check_alert_delivery in deploy/bin/gen-env-secrets.sh). Alerting that 404s into nothing is indistinguishable from healthy alerting, so this is a hard gate rather than a runtime warning. To run deliberately without ops-team Slack — local dev, or a site that only uses per-org destinations — set both to an empty value: setup then prints a banner saying platform-wide alerts will be visible only in Alertmanager's own UI/API, and continues. Setting one and not the other is refused."
        },
        {
          "type": "text",
          "content": "The same pre-flight also rejects alertmanager.yml if a webhook URL is ever pasted back into it inline."
        },
        {
          "type": "text",
          "content": "OAuth / social login (Optional)"
        },
        {
          "type": "text",
          "content": "Platform-wide \"Sign in with…\" providers. A provider is enabled iff its OAUTH_<P>_CLIENT_ID is set (fail-soft — an unconfigured provider is hidden, never an error); the login page renders its buttons data-driven from the enabled set. Credentials are global / one app registration per provider for the whole deployment. The redirect URI to register in each provider's console is <OAUTH_CALLBACK_BASE_URL>/auth/callback/<provider>. Per-org enterprise SSO (OIDC / Cognito) is configured in the app, not here — see Authentication & SSO."
        },
        {
          "type": "text",
          "content": "Shared:"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "OAUTH_CALLBACK_BASE_URL",
              "${PLATFORM_FRONTEND_URL}",
              "OAuth redirect origin (each handler appends /auth/callback/<provider>). Must be an absolute http(s) URL; anything else refuses startup"
            ],
            [
              "OAUTH_STATE_TTL_MS",
              "600000",
              "OAuth state (CSRF) token TTL (10 min)"
            ],
            [
              "OAUTH_CLEANUP_INTERVAL_MS",
              "60000",
              "Stale state cleanup interval"
            ],
            [
              "OAUTH_MAX_PENDING_STATES",
              "1000",
              "Cap on the in-memory pending-state fallback (used only when Redis is unset)"
            ],
            [
              "OIDC_DOC_CACHE_TTL_MS",
              "3600000",
              "OIDC discovery / JWKS document cache TTL"
            ],
            [
              "SAML_CLOCK_SKEW_MS",
              "60000",
              "Skew tolerated on a SAML assertion's NotBefore / NotOnOrAfter. Sized for ordinary NTP drift between the IdP and this deployment — raising it accepts staler assertions"
            ],
            [
              "SAML_REQUEST_TTL_MS",
              "600000",
              "How long an unanswered SAML AuthnRequest stays valid — i.e. how long a person has to finish signing in at their IdP"
            ],
            [
              "SAML_ASSERTION_REPLAY_TTL_MS",
              "600000",
              "Floor on how long a spent assertion id is remembered for replay refusal. The real window is the assertion's own NotOnOrAfter when that is longer (capped at 12 h)"
            ],
            [
              "SAML_HANDOFF_TTL_MS",
              "120000",
              "Lifetime of the one-time handoff the SAML ACS hands the browser — the few seconds it takes to follow one redirect"
            ],
            [
              "OAUTH_PROVIDER_FETCH_TIMEOUT_MS",
              "10000",
              "Timeout (ms, at least 1000) for one call to an OAuth provider (token exchange or user info). Platform"
            ],
            [
              "SAML_METADATA_FETCH_TIMEOUT_MS",
              "5000",
              "Timeout (ms, at least 500) for fetching an org's SAML IdP metadata URL during SSO self-setup. Platform"
            ],
            [
              "SAML_SLO_REVOKE_BATCH_SIZE",
              "100",
              "Sessions an IdP-initiated SAML logout revokes per batch (positive integer). Platform"
            ],
            [
              "SAML_SLO_MAX_SESSIONS",
              "1000",
              "Most sessions one SAML LogoutRequest revokes (positive integer); any beyond it are left signed in, audited and counted in a metric. Platform"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Device authorization (CLI sign-in)"
        },
        {
          "type": "text",
          "content": "pipeline-manager auth login uses the OAuth 2.0 device authorization grant, so the CLI never holds a password — see Authentication → CLI sign-in. Every value below has a working default; none needs to be set."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "DEVICE_CODE_TTL_MS",
              "600000",
              "How long a device code and its short user code stay valid (10 min)"
            ],
            [
              "DEVICE_CODE_INTERVAL_SECONDS",
              "5",
              "Minimum seconds between polls. A client polling faster gets slow_down and this flow's interval widens by 5 s"
            ],
            [
              "DEVICE_CODE_MAX_POLLS",
              "200",
              "Hard ceiling on polls per device code (a conforming client spends ~120 over the full TTL)"
            ],
            [
              "DEVICE_APPROVAL_GRACE_MS",
              "300000",
              "How long an approval's step-up proof remains good for the step-up token auth pat collects on its next poll"
            ],
            [
              "DEVICE_MAX_PENDING",
              "1000",
              "Cap on the in-memory pending-state fallback, used only when no Redis is configured"
            ]
          ]
        },
        {
          "type": "text",
          "content": "CLI version (pipeline-manager)"
        },
        {
          "type": "text",
          "content": "Every platform call from pipeline-manager 4.4.21+ carries X-Pb-Client-Version. See pipeline-manager → Upgrading."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PIPELINE_MANAGER_MIN_VERSION",
              "(empty: no gate)",
              "Oldest CLI the APIs accept. An older CLI gets 426 CLIENT_UPGRADE_REQUIRED with \"run: pipeline-manager --upgrade\". Requests without the header (browsers, older CLIs) pass. A value that isn't a semver stops the service from starting. Read by every api-server service and platform"
            ],
            [
              "PIPELINE_MANAGER_NO_UPDATE_CHECK",
              "(unset)",
              "CLI side. Any value turns off the daily \"update available\" check and notice. It is already off in CI and when stderr is not a terminal"
            ],
            [
              "PIPELINE_MANAGER_UPGRADE_SKIP_VERIFY",
              "(unset)",
              "CLI side. 1 lets --upgrade install without checking the registry signature, for a mirror that doesn't serve /-/npm/v1/keys. Leave it unset otherwise"
            ],
            [
              "PIPELINE_MANAGER_UPGRADE",
              "false",
              "Synth step (cdk-synth env). true runs pipeline-manager --upgrade before synthesizing; any value other than true/false fails the step. See Upgrading the CLI inside the synth step"
            ],
            [
              "PIPELINE_MANAGER_UPGRADE_VERSION",
              "latest",
              "Synth step (cdk-synth env). Version for that upgrade. latest or blank runs a bare --upgrade (latest release, never a downgrade); any other semver or npm dist-tag is installed as named"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Passkeys (WebAuthn)"
        },
        {
          "type": "text",
          "content": "The relying party is derived from PLATFORM_FRONTEND_URL and is never read from the request: the RP ID is its exact hostname (no scheme, no port) and the default origin is its scheme + host + port. Nothing below needs to be set."
        },
        {
          "type": "note",
          "content": "The RP ID is permanent. Every passkey is bound to the value in force when it was registered. Changing WEBAUTHN_RP_ID — or the hostname in PLATFORM_FRONTEND_URL — orphans every credential already enrolled: there is no migration, and affected users must enrol again. Platform refuses to boot when the RP ID is an IP address, when an origin is not the RP ID or a subdomain of it, or when an origin is plain http (http://localhost excepted)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "WEBAUTHN_RP_ID",
              "hostname of PLATFORM_FRONTEND_URL",
              "Relying-party id. Override only when the origin people browse to differs from the frontend URL (a CDN alias, a split app/api hostname). Permanent — see the warning above"
            ],
            [
              "WEBAUTHN_ORIGINS",
              "origin of PLATFORM_FRONTEND_URL",
              "Comma-separated origins a ceremony may come from (scheme + host + port). Each must be the RP ID or a subdomain of it"
            ],
            [
              "WEBAUTHN_RP_NAME",
              "Pipeline Builder",
              "Name shown in the device's passkey prompt"
            ],
            [
              "WEBAUTHN_CHALLENGE_TTL_MS",
              "120000",
              "How long a ceremony may take between /options and /verify (2 min). Challenges are single-use and held in the shared Redis"
            ],
            [
              "WEBAUTHN_MAX_PENDING_CEREMONIES",
              "1000",
              "Cap on the in-memory ceremony fallback, used only when no Redis is configured"
            ],
            [
              "FIDO_MDS_BLOB_PATH",
              "—",
              "Path to a downloaded FIDO Metadata Service (MDS3) blob JWT. Consulted only for orgs with an approved-authenticator (AAGUID) allowlist; wins over FIDO_MDS_URL (the air-gapped option). Its signature chain is verified against the FIDO root before any statement is trusted"
            ],
            [
              "FIDO_MDS_URL",
              "https://mds.fidoalliance.org/",
              "Where to fetch the MDS blob when no path is set; off disables fetching; any other value must be an absolute http(s) URL or startup is refused. With no metadata loaded, passkey registrations into an allowlisted org are refused (fail closed)"
            ],
            [
              "FIDO_MDS_FETCH_TIMEOUT_MS",
              "10000",
              "Blob fetch timeout. After a failed load, loads are not retried for FIDO_MDS_RETRY_AFTER_FAILURE_MS (a stale snapshot, if any, keeps serving)"
            ],
            [
              "FIDO_MDS_RETRY_AFTER_FAILURE_MS",
              "300000",
              "After a failed metadata load, how long (ms, at least 1000) before loading is tried again (5 min)"
            ],
            [
              "FIDO_MDS_REFRESH_MS",
              "86400000",
              "How long a loaded blob is cached before it is re-read (24 h)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The browser also needs publickey-credentials-get / publickey-credentials-create in Permissions-Policy; every shipped nginx config and frontend/next.config.js declares them explicitly."
        },
        {
          "type": "text",
          "content": "Authenticator app (TOTP)"
        },
        {
          "type": "text",
          "content": "Nothing below needs to be set. The algorithm parameters are deliberately not configurable — SHA-1 / 6 digits / 30 seconds is the only combination every authenticator reads reliably from an otpauth:// URI, and a knob there would only let an operator produce enrolments that scan cleanly and then never verify."
        },
        {
          "type": "text",
          "content": "Secrets are encrypted at rest under SECRET_ENCRYPTION_KEY, HKDF-bound to the owning user, so the master-key rotation notes above apply to them too."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "TOTP_ISSUER",
              "Pipeline Builder",
              "Name the authenticator app shows above the code, and the issuer baked into the enrolment QR. Purely a label — changing it does not invalidate existing enrolments, though already-scanned entries keep the old name"
            ],
            [
              "TOTP_MAX_FAILURES",
              "5",
              "Consecutive wrong codes before the account's TOTP verification is locked out. A 6-digit code is ~20 bits, so this — not the code — is what makes online guessing hopeless"
            ],
            [
              "TOTP_LOCKOUT_MS",
              "900000",
              "How long that lockout lasts (15 min). Applies to sign-in and step-up alike, and to recovery codes"
            ],
            [
              "TOTP_LOGIN_CHALLENGE_TTL_MS",
              "300000",
              "Lifetime of the sign-in MFA challenge — the handle a password sign-in returns instead of a session (5 min). Held in the shared Redis"
            ],
            [
              "TOTP_MAX_PENDING_CHALLENGES",
              "1000",
              "Cap on the in-memory challenge fallback, used only when no Redis is configured"
            ]
          ]
        },
        {
          "type": "note",
          "content": "Operator note. A person who loses both their authenticator and their recovery codes cannot self-serve back in: deleting their usertotps row (with database access) is the recovery, and it should be treated as the privileged, out-of-band action it is."
        },
        {
          "type": "text",
          "content": "Per provider (CLIENT_ID empty = disabled):"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "OAUTH_GOOGLE_CLIENT_ID",
              "—",
              "Google client ID (Google Cloud Console)"
            ],
            [
              "OAUTH_GOOGLE_CLIENT_SECRET",
              "—",
              "Google client secret"
            ],
            [
              "OAUTH_GITHUB_CLIENT_ID",
              "—",
              "GitHub client ID (GitHub OAuth Apps)"
            ],
            [
              "OAUTH_GITHUB_CLIENT_SECRET",
              "—",
              "GitHub client secret"
            ],
            [
              "OAUTH_FACEBOOK_CLIENT_ID",
              "—",
              "Facebook app ID (Meta for Developers)"
            ],
            [
              "OAUTH_FACEBOOK_CLIENT_SECRET",
              "—",
              "Facebook app secret"
            ],
            [
              "{PROVIDER}_AUTHORIZE_URL / _TOKEN_URL / _USERINFO_URL",
              "provider defaults",
              "Override a social provider's three OAuth endpoints, where {PROVIDER} is GOOGLE, GITHUB, GITLAB, MICROSOFT, FACEBOOK or LINKEDIN — e.g. GITLAB_AUTHORIZE_URL for a self-hosted GitLab. Note these carry no OAUTH_ prefix, unlike the client id/secret pair above. Unset uses the provider's public endpoints; set all three together when pointing at a self-hosted instance. Each must be an absolute http(s) URL; anything else refuses startup"
            ],
            [
              "OAUTH_MICROSOFT_CLIENT_ID",
              "—",
              "Microsoft/Entra client ID (Entra admin center → App registrations)"
            ],
            [
              "OAUTH_MICROSOFT_CLIENT_SECRET",
              "—",
              "Microsoft/Entra client secret"
            ],
            [
              "OAUTH_MICROSOFT_TENANT",
              "common",
              "Entra tenant: common (any account) or a specific tenant id/domain"
            ],
            [
              "OAUTH_GITLAB_CLIENT_ID",
              "—",
              "GitLab application ID (GitLab Applications)"
            ],
            [
              "OAUTH_GITLAB_CLIENT_SECRET",
              "—",
              "GitLab application secret"
            ],
            [
              "OAUTH_GITLAB_BASE_URL",
              "https://gitlab.com",
              "GitLab base URL (point at a self-hosted instance to use it). Must be an absolute http(s) URL; anything else refuses startup"
            ],
            [
              "OAUTH_LINKEDIN_CLIENT_ID",
              "—",
              "LinkedIn client ID (LinkedIn Developers, \"Sign in with LinkedIn using OpenID Connect\")"
            ],
            [
              "OAUTH_LINKEDIN_CLIENT_SECRET",
              "—",
              "LinkedIn client secret"
            ]
          ]
        }
      ]
    },
    {
      "id": "databases",
      "title": "Databases",
      "blocks": [
        {
          "type": "text",
          "content": "PostgreSQL"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "POSTGRES_USER",
              "postgres",
              "Superuser (container init)"
            ],
            [
              "POSTGRES_PASSWORD",
              "—",
              "Superuser password"
            ],
            [
              "POSTGRES_DB",
              "pipeline_builder",
              "Database name (container init)"
            ],
            [
              "DB_HOST",
              "pgbouncer",
              "Postgres host every service connects to. Clients always go through the pooler — only pgbouncer itself talks to postgres:5432 — so the default matches every shipped target."
            ],
            [
              "DB_PORT",
              "6432",
              "Its port (pgbouncer's). DB_READ_PORT falls back to it."
            ],
            [
              "DB_USER",
              "postgres",
              "User for services"
            ],
            [
              "DB_PASSWORD",
              "—",
              "Password for services"
            ],
            [
              "DB_READ_HOST",
              "—",
              "Read-replica host, and the switch that turns read-splitting on. A streaming standby is deployed on every target already; leaving this unset means every read is served by the primary, which is how all four targets ship and a fully supported state. Point it at the pooler (normally pgbouncer) to start offloading reads."
            ],
            [
              "DB_READ_PORT",
              "DB_PORT",
              "Read-replica port. Defaults to the primary's, since both normally sit behind pgbouncer."
            ],
            [
              "DB_READ_DATABASE",
              "pipeline_builder_read",
              "The pgbouncer database that fans out to the standbys — its [databases] entry names host=postgres-read, the Service in front of the replica members, while the write pool pipeline_builder names host=postgres. The database name is what routes a read to a replica, not the host: DB_READ_HOST is pgbouncer on every target, exactly like DB_HOST. Pointing this at pipeline_builder sends every read back to the primary through a second pool — all of the complexity, none of the offload, and nothing to indicate it."
            ],
            [
              "DB_READ_ENABLED",
              "true",
              "Kill switch. false forces every read back to the primary without a redeploy — for a replica that is up and reachable but serving stale or wrong data, which the unset-host fallback does not cover."
            ],
            [
              "DB_READ_MAX_POOL_SIZE",
              "10",
              "Read-pool size. Deliberately smaller than the primary's: read traffic must not be able to exhaust connections the write path needs, and the replica has its own max_connections budget rather than sharing the primary's."
            ],
            [
              "POSTGRES_RUNG_ENABLED",
              "false",
              "Turns on automatic vertical scaling of Postgres (ops-center's services/postgres-rung.ts, acting as the ops-center ServiceAccount through the ops-center-postgres-rung Role). Alertmanager routes the Postgres CPU/memory alerts to /observability/postgres-rung and the controller moves the workload one rung: pod requests/limits and the derived server config (shared_buffers, effective_cache_size) in one patch, because raising the pod without those flags buys page cache and almost nothing else. Off by the CODE default because a rung change restarts the container — shared_buffers is read at startup — which on the single primary is a brief write interruption. The aws/ec2 and aws/eks .env.example ship it true, since that blast radius is worth it where saturation is real; docker ships false because there is no Kubernetes API server to patch (the controller can only answer \"not running in a Kubernetes pod\"), and minikube ships false because restarting the database mid-session is not wanted on single-node dev."
            ],
            [
              "POSTGRES_RUNG_COOLDOWN_SECONDS",
              "1800",
              "How long to hold after a rung decision. Alertmanager re-sends on its repeat_interval, so without a cooldown a saturated primary would be restarted on every re-send. Enforced by a Redis SET NX EX lock, which is also the cross-replica mutual exclusion — no Redis means no scaling at all, deliberately, since two platform replicas receiving the same fan-out would otherwise both patch."
            ],
            [
              "POSTGRES_RUNG_MAX",
              "2",
              "Top rung index (0-based) this deployment may reach: 0 = 1000m/2Gi, 1 = 2000m/4Gi, 2 = 4000m/8Gi. The default is the ceiling, which is exactly the namespace LimitRange's container max of 4 CPU — a LimitRange is an admission gate, so going past it means raising that first or the pod cannot be created at all and there is no pod to debug. Lower this to pin a deployment below the ceiling."
            ],
            [
              "POSTGRES_RUNG_MAX_REPLICA",
              "1",
              "Top rung a standby may reach, capped below the primary's: rung 1 = 2000m/4Gi, so 2 CPU per read replica. Reads scale OUT before UP, and this multiplies by the replica count — at PG_READ_REPLICA_MAX=2 the read tier tops out at 4 CPU rather than the 8 POSTGRES_RUNG_MAX=2 would allow. The primary is held to this ceiling on the way up as well: a standby that cannot match the primary cannot be promoted, and once the standby has its own cap it can no longer catch up by scaling, so the controller refuses to raise the primary past it (above-replica-ceiling) instead of silently making every standby unpromotable."
            ],
            [
              "POSTGRES_RUNG_NAMESPACE",
              "pipeline-builder",
              "Namespace the controller patches."
            ],
            [
              "PG_READ_REPLICA_MIN",
              "1",
              "Floor for the read-replica StatefulSet, substituted into its KEDA ScaledObject. 1 on every target: a standby exists everywhere so the read path, the pg_basebackup seeding and the replication alerts are exercised rather than existing only in production."
            ],
            [
              "PG_READ_REPLICA_MAX",
              "2 AWS / 1 local",
              "Ceiling for the read-replica StatefulSet. This, not the StatefulSet's replicas field, is the knob — once KEDA owns the count it hands scaling to an HPA which overwrites replicas, so the AWS manifests omit that field and a redeploy cannot fight the autoscaler. Bounded on the manually-bound targets by the number of declared standby PVs (a contract test enforces it, so raising it past what storage can host fails the build rather than leaving a pod Pending), and bounded on every target by the primary's max_wal_senders headroom and max_slot_wal_keep_size. Scaling is out first, then up: KEDA adds standbys to this ceiling, and only at the ceiling does the vertical ladder move."
            ],
            [
              "DB_READ_MAX_LAG_SECONDS",
              "5",
              "How far behind a standby may be and still serve reads. Beyond it — or when lag is unknown — the lag circuit sends every read to the primary. Deliberately loose: this catches a standby that is broken or badly behind, not read-after-write, which is handled exactly by the write watermark instead. No lag threshold can provide read-your-writes at any value, because a replica 200ms behind still has not replayed a commit from 100ms ago."
            ],
            [
              "DB_READ_LAG_SAMPLE_MS",
              "5000",
              "How often replay lag is re-sampled. Sampling is debounced and fire-and-forget from the read path, so this is an upper bound on how stale the circuit's view can be in normal operation. A sample older than 3x this value is treated as no sample, which fails closed to the primary — that is what stops a sampler which has quietly stopped running from freezing the circuit at its last healthy reading."
            ],
            [
              "DB_READ_LAG_SAMPLE_TIMEOUT_MS",
              "5000",
              "How long one lag sample may take before it is abandoned. Not a performance knob — it is what makes the sampler recoverable. Nothing else bounds a running query on the read pool (connectionTimeoutMillis bounds acquiring a connection; idleTimeoutMillis evicts idle ones), so a wedged connection would leave the in-flight guard set forever and no further sample would be taken for the life of the process: the reading goes stale, the circuit opens, and every read falls back to the primary permanently — safe, but unrecoverable without a restart."
            ],
            [
              "DB_READ_WRITE_PIN_TTL_SECONDS",
              "10",
              "How long a write keeps its org's reads on the primary, across requests. This is the cross-request half of read-after-write: POST /pipelines then GET /pipelines is a different request with no memory of the write, so without the pin the GET can hit a replica that has not replayed the commit and the row the user just created is simply absent — no error, not reproducible. Keyed per org, not per user, because a user may read through a different session than the one that wrote. Set it comfortably above observed p99 replication lag: too short silently reintroduces the missing-row bug, too long only costs offload. Fail-closed — no Redis, or an unreachable one, means every read uses the primary."
            ],
            [
              "DB_REPLICATION_USER",
              "pb_replicator",
              "The read replicas' login, created by postgres-init.sql as LOGIN REPLICATION and nothing else. Must not equal DB_USER — init raises if it does. Replication streams WAL, which sits below row-level security, so a role that can replicate can read every org's rows; the application role is created NOREPLICATION for exactly that reason."
            ],
            [
              "DB_REPLICATION_PASSWORD",
              "—",
              "Password for DB_REPLICATION_USER. Unset = the replication role is not created and no standby can seed; the standby's seeding step then fails loudly rather than quietly initdb-ing a second, independent cluster that looks healthy and shares no data. Rotation has no overlap window — see Secret Rotation."
            ],
            [
              "DRIZZLE_MAX_POOL_SIZE",
              "20",
              "Connection pool size"
            ],
            [
              "DRIZZLE_IDLE_TIMEOUT_MS",
              "30000",
              "Idle connection timeout (ms)"
            ],
            [
              "DRIZZLE_CONNECTION_TIMEOUT_MS",
              "10000",
              "Connection timeout (ms)"
            ],
            [
              "DB_MAX_RETRIES",
              "3",
              "Connection retry attempts"
            ],
            [
              "DB_RETRY_DELAY_MS",
              "1000",
              "Retry delay (ms)"
            ],
            [
              "DATABASE",
              "pipeline_builder",
              "Database name for services"
            ],
            [
              "DB_CLOSE_TIMEOUT_MS",
              "5000",
              "Pool close timeout on shutdown (ms)"
            ],
            [
              "DB_STATEMENT_TIMEOUT_MS",
              "30000",
              "Per-transaction statement_timeout set with the RLS context; a runaway query is cancelled instead of pinning a pooled connection"
            ],
            [
              "DB_SSL",
              "—",
              "true/1/yes forces TLS to Postgres on, false/0/no off; anything else refuses startup. Unset → PGSSLMODE, else ON in production and OFF elsewhere"
            ],
            [
              "PGSSLMODE",
              "—",
              "Used when DB_SSL is unset: disable (TLS off), allow, prefer, require (TLS on, certificate not checked), verify-ca or verify-full (TLS on and the server certificate IS verified, as if DB_SSL_REJECT_UNAUTHORIZED=true). Any other value refuses startup"
            ],
            [
              "DB_SSL_REJECT_UNAUTHORIZED",
              "false",
              "With TLS on, verify the server certificate (true/false, 1/0, yes/no; anything else refuses startup). Set true once the RDS CA bundle is mounted; the channel is encrypted either way. PGSSLMODE=verify-ca/verify-full turns verification on too"
            ],
            [
              "SOFT_DELETE_RETENTION_DAYS",
              "30",
              "How long a soft-deleted pipeline/plugin/template stays restorable before the purge sweep hard-deletes it. The sweep keeps a pipeline that is still registered as deployed, or has a deploy through a runner in flight, until it is purged by hand (so its stack is never orphaned)"
            ],
            [
              "SOFT_DELETE_PURGE_ENABLED",
              "true",
              "Run the soft-delete purge sweep. false keeps tombstones indefinitely"
            ],
            [
              "SOFT_DELETE_PURGE_INTERVAL_HOURS",
              "6",
              "Interval between purge sweeps (min 1)"
            ],
            [
              "SOFT_DELETE_PURGE_STARTUP_DELAY_MS",
              "120000",
              "Delay before the first sweep after boot"
            ],
            [
              "SOFT_DELETE_PURGE_LOCK_TTL_MS",
              "120000",
              "Purge-sweep leader-lock TTL (the shared crash-recovery window); only one replica sweeps at a time"
            ],
            [
              "ECOSYSTEM_PUBLIC_READER_PASSWORD",
              "— (generated by gen-env-secrets.sh)",
              "Password of ecosystem_public_reader, the view-only login behind the anonymous public plugin directory (SELECT on the public_listings / public_listed_versions views, nothing else). Read by postgres-init.sql (creates the role), by pgbouncer (adds it to its userlist) and by the plugin service. Empty → the role isn't created and the directory stays off."
            ],
            [
              "PUBLIC_DIRECTORY_DB_NAME",
              "pipeline_builder_public",
              "pgbouncer database alias the plugin service's directory reads use: a separate pool_size=5 pool, and ecosystem_public_reader is capped at 5 server connections across every pool ([users] max_user_connections), so unauthenticated traffic can't exhaust the tenant pools"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Every Postgres client goes through pgbouncer (DB_HOST=pgbouncer, DB_PORT=6432 on every target). No service connects to Postgres directly, including the public directory's reader login. pgbouncer's userlist carries exactly two logins: the DB_USER application role and ecosystem_public_reader. The superuser is never reachable through the pooler."
        },
        {
          "type": "text",
          "content": "MongoDB"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "MONGO_INITDB_ROOT_USERNAME",
              "mongo",
              "Root username"
            ],
            [
              "MONGO_INITDB_ROOT_PASSWORD",
              "—",
              "Root password"
            ],
            [
              "MONGO_INITDB_DATABASE",
              "platform",
              "Initial database"
            ],
            [
              "MONGODB_URI",
              "—",
              "Full connection URI with replica set"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Redis"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "REDIS_URL",
              "—",
              "Standalone: redis://<host>:<port>[/db], or rediss:// for TLS"
            ],
            [
              "REDIS_PASSWORD",
              "—",
              "Data-node AUTH password (optional, either mode)"
            ],
            [
              "REDIS_SENTINELS",
              "—",
              "HA: comma-separated host:port Sentinel list. The app connects via Sentinel and follows the promoted primary after a failover. Also the shape a managed ElastiCache (cluster-mode-disabled) uses. See deploy/aws/*/k8s/redis-sentinel.yaml"
            ],
            [
              "REDIS_SENTINEL_MASTER",
              "mymaster",
              "Sentinel monitored-primary name (Sentinel mode)"
            ],
            [
              "REDIS_SENTINEL_PASSWORD",
              "—",
              "Sentinel AUTH password (Sentinel mode, optional)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Redis must use maxmemory-policy noeviction for BullMQ. allkeys-lru causes silent job data loss. HA: the AWS targets (ec2 and eks) ship Sentinel HA by default (redis-sentinel.yaml — 3 Redis + 3 Sentinel, reached via REDIS_SENTINELS). The docker and minikube targets run a single instance with no failover. For a managed path, point it at ElastiCache (Multi-AZ, cluster-mode-disabled)."
        },
        {
          "type": "text",
          "content": "Set exactly one of REDIS_URL or REDIS_SENTINELS. Setting both, or setting the retired REDIS_HOST, stops every service at startup with a configuration error, as does a malformed REDIS_URL or Sentinel entry. Neither set means Redis is off. REDIS_PORT is ignored — Kubernetes injects REDIS_PORT=tcp://… into pods next to a Service named redis."
        },
        {
          "type": "text",
          "content": "Every service resolves Redis the same way, including the platform. Configure Redis for platform as well as the other services: it uses Redis to publish session revocations and to share OAuth/SSO login state, step-up single-use, and the background-sweep lock across replicas. Without it those fall back to per-replica memory, which breaks once platform scales past one replica."
        },
        {
          "type": "text",
          "content": "Impersonation needs Redis on every service. A service that cannot read Redis rejects impersonation tokens, because it could not tell whether the session was ended. Ordinary sessions are unaffected."
        }
      ]
    },
    {
      "id": "docker-registry",
      "title": "Docker Registry",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "IMAGE_REGISTRY_HOST",
              "registry",
              "Registry hostname"
            ],
            [
              "IMAGE_REGISTRY_PORT",
              "5000",
              "Registry port (1–65535; anything else refuses startup)"
            ],
            [
              "IMAGE_REGISTRY_TOKEN",
              "—",
              "Registry password/token"
            ],
            [
              "REGISTRY_SBOM_MAX_BYTES",
              "268435456 (256 MiB)",
              "Ceiling on a signing request's SBOM, in bytes. A plugin that installs a vendored SDK produces a far larger SPDX document than a normal image — gar-push and gcloud-deploy install google-cloud-cli, whose bundled Python tree broke a previous hard-coded 32 MB and failed the build with a bare HTTP 413 carrying no reason. The body is now streamed to the file cosign attests from and never parsed into an object, so this is a disk bound rather than a memory one; it stays because an unbounded stream is a disk-exhaustion lever on a pod that also holds build scratch. Enforced on the bytes as they ARRIVE, not on Content-Length, which the sender controls. Past the ceiling the request is drained and refused with a message naming this variable — the remainder of one upload is wasted deliberately, because destroying the socket mid-stream means the 413 never reaches the build log. The plugin service logs and meters each SBOM's size (plugin_sbom_bytes), so this can be set from measurement rather than guesswork"
            ],
            [
              "IMAGE_REGISTRY_PULL_HOST",
              "host of PLATFORM_BASE_URL, else IMAGE_REGISTRY_HOST",
              "Registry host CodeBuild pulls plugin images from (must be publicly resolvable)"
            ],
            [
              "IMAGE_REGISTRY_PULL_PORT",
              "port of PLATFORM_BASE_URL, else IMAGE_REGISTRY_PORT",
              "Registry port for those pulls (1–65535; anything else refuses startup)"
            ],
            [
              "DOCKER_NETWORK",
              "—",
              "Docker network the plugin build containers join (docker-compose targets)"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_MAX",
              "60",
              "image-registry /token: requests per window per (source IP, username)"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_IP_MAX",
              "300",
              "image-registry /token: requests per window per source IP across all usernames (stops password spraying)"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_WINDOW_MS",
              "60000",
              "image-registry /token rate-limit window (ms)"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_MAX_BUCKETS",
              "10000",
              "Cap on distinct in-memory /token rate-limit buckets — only used on the no-Redis fallback path, so short-lived identities can't grow it unbounded"
            ],
            [
              "REGISTRY_TOKEN_EXPIRES_IN",
              "300",
              "Lifetime (seconds) of the registry bearer token /token issues (the expires_in in its response)"
            ],
            [
              "REGISTRY_BLOB_STREAM_TIMEOUT_MS",
              "30000",
              "Read timeout (ms) for image-registry's blob streaming from the upstream registry — short so a stuck upstream connection fails fast"
            ],
            [
              "REGISTRY_MAX_BLOB_PROXY_BYTES",
              "5242880",
              "Max blob size (bytes, 5 MiB) the registry UI's blob-preview proxy will serve; larger blobs (layers, attestations) get 413 so a multi-GB layer can't be buffered"
            ],
            [
              "REGISTRY_COPY_PARALLEL_CHILDREN",
              "3",
              "Cross-repo image copy: child manifests (of a multi-arch index) copied concurrently"
            ],
            [
              "REGISTRY_COPY_PARALLEL_BLOBS",
              "8",
              "Cross-repo image copy (and repo delete): blobs mounted/deleted concurrently per manifest — CHILDREN × BLOBS bounds in-flight registry calls (24 by default)"
            ],
            [
              "REGISTRY_STORAGE_CACHE_TTL_MS",
              "60000",
              "Namespace storage rollup and per-version breakdown cache (ms) — short enough that a cleanup shows freed bytes promptly, long enough that a dashboard auto-refresh doesn't walk the registry each time. Per-org totals come from the storage snapshot below"
            ],
            [
              "REGISTRY_STORAGE_BREAKDOWN_MAX_STALE_MS",
              "600000",
              "How long a complete per-version breakdown (the Storage page) is still served once past REGISTRY_STORAGE_CACHE_TTL_MS, while a refresh runs in the background. A breakdown walks the whole catalog and can outlast the page's 25s deadline, so recomputing on every view past the TTL meant the page never loaded. A prune or delete still evicts it at once"
            ],
            [
              "REGISTRY_STORAGE_SNAPSHOT_INTERVAL_MS",
              "600000",
              "Per-org storage snapshot cadence (ms, min 60000). Always on: one replica (leader lock) walks the catalog once and measures every org; the push gate and the quota service read the stored totals instead of scanning. A snapshot older than 2 × this + the last run's duration reads as unknown (the gate refuses, fail-closed). A delete or prune re-measures that org immediately; a new push is counted at the next run. A cycle that finds a run (on any replica) started within 90% of this skips, so the fleet walks the registry once per interval. RegistryStorageSnapshotStale fires at 1.5 × this (+5 min), before the gate's cut-off"
            ],
            [
              "REGISTRY_STORAGE_SNAPSHOT_STARTUP_DELAY_MS",
              "30000",
              "Delay (ms) before the first snapshot run after boot. Until a snapshot exists, capped orgs' pushes read as unknown (fail-closed); unlimited orgs are unaffected"
            ],
            [
              "REGISTRY_STORAGE_SNAPSHOT_LOCK_TTL_MS",
              "120000",
              "Snapshot leader-lock TTL (ms): the crash-recovery window — the lock is heartbeated while a run is in progress"
            ],
            [
              "REGISTRY_STORAGE_SCAN_CONCURRENCY",
              "8 (clamped 1–64)",
              "Registry calls a storage scan keeps in flight (tag lists, manifest fetches, blob HEADs). Bounds each phase of the on-demand rollups and breakdowns, and the WHOLE storage snapshot run (several orgs are scanned at once under one shared cap). Raise it when snapshot runs are slow and the registry has headroom; results do not depend on it"
            ],
            [
              "REGISTRY_PUBLICATION_CACHE_TTL_MS",
              "60000",
              "Cache (ms) of the public/* repository → billed-org publication-record rollup used for storage attribution and the push gate"
            ],
            [
              "REGISTRY_PUBLICATION_LOCK_TTL_MS",
              "60000",
              "TTL (ms, at least 1000) of the lock that serialises publishing into one public/* repository"
            ],
            [
              "REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS",
              "60000",
              "Cache (ms) of a parent org's public plugins, read when a team pulls one"
            ],
            [
              "REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS",
              "10000",
              "How long (ms) a FAILED parent public-plugin read is cached before it is retried"
            ],
            [
              "REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES",
              "1000",
              "Most entries in that cache (oldest dropped first)"
            ],
            [
              "REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS",
              "5",
              "Conditional-write retries (1–50) when a storage snapshot merges into the stored per-org readings"
            ],
            [
              "PUBLIC_VERIFY_CACHE_TTL_MS",
              "60000",
              "Per-pod cache (ms) of POSITIVE signature/trust-tier verification results for public plugin images. A resign/yank/GC (or POST …/verify-cache/invalidate) clears the pod it runs on; this TTL bounds how long another replica can serve stale annotations"
            ],
            [
              "REGISTRY_HTTP_SECRET",
              "—",
              "k8s targets: the registry replicas' shared upload-session signing secret (a chunked push must survive landing on another replica or a rollout). Generated by gen-env-secrets.sh; lives only in registry-token-secret, never app-secrets."
            ],
            [
              "IMAGE_REGISTRY_HTTP",
              "true",
              "Plugin builds and the image-registry service talk to the in-cluster registry over plain HTTP. Set false only if the registry is exposed via a TLS-terminating proxy with a publicly trusted cert. Not a boolean refuses startup."
            ],
            [
              "IMAGE_REGISTRY_TOKEN_REALM",
              "${PLATFORM_BASE_URL}/image-registry/token",
              "Bearer-token realm the plugin keys its registry credential under. Must match the registry's REGISTRY_AUTH_TOKEN_REALM (e.g. http://image-registry:3000/token in-cluster) — when the registry redirects a push to a different host than the push target, the plugin only sends Basic auth if it has a credential keyed under that realm host. Set on every target's plugin so pushes don't 401 / insufficient_scope."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Registry garbage collection"
        },
        {
          "type": "text",
          "content": "Image-registry's scheduled GC prunes old manifests from every org namespace. Off by default — an operator opts in."
        },
        {
          "type": "text",
          "content": "That sweep (like every other manifest delete) removes REFERENCES only. The bytes on disk are freed by the registry's own registry garbage-collect, which every deploy tree runs weekly as the registry-blob-gc job (Sunday 03:10 UTC, no --delete-untagged). Image-registry withholds push from every registry token from the token TTL (REGISTRY_TOKEN_EXPIRES_IN) + 60s before that until 03:40 UTC, so no push can land mid-sweep — see Deploy operations."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "REGISTRY_GC_ENABLED",
              "false",
              "Run the scheduled, destructive GC sweep (a non-boolean value refuses startup). One replica sweeps per window (leader lock — see REGISTRY_GC_LOCK_TTL_MS under Scaling & multi-replica)"
            ],
            [
              "REGISTRY_GC_INTERVAL_HOURS",
              "24",
              "Hours between full sweeps"
            ],
            [
              "REGISTRY_GC_MAX_AGE_DAYS",
              "30",
              "Manifests older than this many days are pruned"
            ],
            [
              "REGISTRY_GC_PROTECTED_TAGS",
              "latest,stable,main,master,release,prod,production,edge",
              "Comma-separated \"floating\" tag names (case-insensitive) whose digest the GC sweep never prunes, however old its build. Setting it REPLACES the default list (entries are trimmed; blank entries ignored). The structural protections (a digest with more than one tag, a live index's child, any digest a plugin row or pipeline references, cosign .sig/.att companions of a kept image) always apply"
            ],
            [
              "REGISTRY_TOKEN_ISSUER / REGISTRY_TOKEN_SERVICE",
              "platform / pipeline-image-registry",
              "The iss and service/aud the registry's bearer tokens are minted with and validated against. Both sides must agree — the registry rejects a token whose service is not its own, so changing one without the other locks every push and pull out"
            ],
            [
              "REGISTRY_GC_STARTUP_DELAY_MS",
              "300000",
              "Delay (ms, 5 min) before the first sweep after boot, so the registry settles first (0 = sweep immediately)"
            ],
            [
              "REGISTRY_QUARANTINE_GC_INTERVAL_MS",
              "21600000",
              "Cadence (ms, 60000–86400000) of the sweep that removes expired quarantine images (6 h)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin-image signing (cosign) — image-registry signs, plugin verifies"
        },
        {
          "type": "text",
          "content": "Every plugin image the plugin service pushes is signed with cosign (key-based, transparency log off) and gets a signed SPDX SBOM attestation; synth pins CodeBuild to the verified digest. The private key lives only in image-registry, which signs at POST /internal/plugin-signatures (service token; the caller must be plugin). The plugin service holds only the public key: its pod shares a network namespace with the buildkitd sidecar that runs untrusted tenant Dockerfile RUN steps, so it must never hold the private key or be able to reach AWS credentials. Keys come from deploy/bin/plugin-signing-keys.sh; rotation invalidates every existing signature — see Plugin-signing key."
        },
        {
          "type": "text",
          "content": "image-registry"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_SIGNING_MODE",
              "local",
              "local signs with a PEM from disk; kms keeps the private key inside AWS KMS (asymmetric ECC_NIST_P256, SIGN_VERIFY). Case-insensitive; any other value refuses startup, and kms refuses without PLUGIN_SIGNING_KMS_KEY_ID (an alias/ or key id)."
            ],
            [
              "PLUGIN_SIGNING_KEY_FILE",
              "/etc/pipeline-builder/plugin-signing/plugin-signing.key",
              "local mode: the EC P-256 private key (PKCS#8 PEM), mounted from the plugin-signing-key Kubernetes Secret (image-registry only). Imported into cosign's own format once per process, under a random in-memory password."
            ],
            [
              "PLUGIN_SIGNING_KMS_KEY_ID",
              "—",
              "Required in kms mode. The KMS key, by alias (alias/pipeline-builder-plugin-signing) — an ARN embeds the AWS account id and is refused. image-registry's role (not plugin's) needs kms:Sign + kms:GetPublicKey."
            ],
            [
              "PLUGIN_SIGNING_TIMEOUT_MS",
              "120000",
              "Upper bound on one cosign invocation (sign / attest)."
            ],
            [
              "REGISTRY_SIGN_MAX_CONCURRENT",
              "4",
              "Signing operations the image registry runs AT ONCE. This is the bound that keeps a build storm from OOMKilling the service: each attest hands cosign a 7–17 MiB SBOM, and the fan-in is however many builds the fleet is running (plugin replicas × the tier's PLUGIN_BUILD_CONCURRENCY_<TIER>), which this service neither sets nor sees. At 32 concurrent it peaked at 1019 MiB against a 1 GiB limit and was killed, taking every push with it. Over the limit callers queue rather than fail — the SBOM is already streamed to disk, so a waiting request costs a file handle, not 17 MiB of heap. Raise it only together with the container's memory limit"
            ],
            [
              "TMPDIR",
              "/tmp",
              "cosign writes its TUF cache, the imported key and each SBOM predicate under the temp dir — a writable scratch-tmp emptyDir on the k8s targets (the root filesystem is read-only)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "plugin"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_SIGNING_PUBLIC_KEY_FILE",
              "/etc/pipeline-builder/plugin-signing/plugin-signing.pub",
              "PEM public key plugin images are verified against (cosign verify), mounted from the plugin-signing-public-key Secret. In kms mode it is exported from KMS by the deploy script."
            ]
          ]
        }
      ]
    },
    {
      "id": "plugin-builds",
      "title": "Plugin Builds",
      "blocks": [
        {
          "type": "text",
          "content": "Every deploy target (EKS, EC2, minikube, local docker-compose) runs plugin builds against a rootless moby/buildkit sidecar (buildkitd). The plugin service's buildctl connects via the Unix socket exposed by the sidecar — there is no docker daemon, no privileged build sidecar, and no strategy switch."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BUILDKIT_HOST",
              "unix:///run/buildkit/buildkitd.sock",
              "buildctl --addr for the buildkitd sidecar"
            ],
            [
              "DOCKER_BUILD_TIMEOUT_MS",
              "900000",
              "Build timeout (15 min)"
            ],
            [
              "DOCKER_BUILD_TEMP_ROOT",
              "<cwd>/tmp",
              "Directory the local Docker build strategy stages its build contexts in. Point it at a volume with room for the largest context; the default follows the process's working directory, which on a container is usually the image's own filesystem"
            ],
            [
              "ALLOW_INCLUSTER_PULL_HOST",
              "false",
              "Permit a plugin image reference whose pull host is only resolvable INSIDE the cluster. Off, such a reference is refused at validation — it would resolve for the builder and fail for anything pulling from outside. true only when every consumer is in-cluster"
            ],
            [
              "DOCKER_PUSH_TIMEOUT_MS",
              "300000",
              "Push timeout (5 min)"
            ],
            [
              "PLUGIN_UPLOAD_TIMEOUT_MS",
              "900000",
              "Upload HTTP timeout (15 min) — overrides the 25 s default request timeout for the upload route. Kept equal to nginx's upload-route proxy timeouts and the loader's UPLOAD_TIMEOUT_SECONDS (see Plugin Upload Timeout Chain)"
            ],
            [
              "PLUGIN_UPLOAD_DIR",
              "/opt/pipeline/pipeline-data/plugins-data",
              "Where an uploaded plugin archive is staged before it goes to object storage and is extracted. Each upload is removed in a finally, so this needs room for concurrent uploads, not for the catalog"
            ],
            [
              "PLUGIN_MAX_UPLOAD_MB",
              "4096",
              "Max plugin ZIP upload size in MB (supports prebuilt image.tar)"
            ],
            [
              "PLUGIN_CRANE_TIMEOUT_MS",
              "30000",
              "Timeout (ms, at least 1000) of one crane registry call (base-image reads)"
            ],
            [
              "PLUGIN_STORAGE_RECLAIM_TIMEOUT_MS",
              "60000",
              "Timeout (ms, at least 1000) of the image-registry storage-breakdown and reclaim calls the plugin service makes"
            ],
            [
              "GRYPE_DB_CACHE_DIR",
              "$TMPDIR/grype-db (deploys set /var/cache/grype)",
              "grype's vulnerability DB for the build-time scan and the nightly rescan. Every deploy mounts a volume here — the plugin container's root filesystem is read-only. eks / ec2 / minikube: a per-pod 12 Gi emptyDir, refreshed in-process. (eks used one shared EFS copy written by a CronJob until 2026-11-25; grype reads the whole DB on every run, and those reads exhausted the bursting file system's credits.) compose: the grype-db named volume. The DB is ~3.3 GiB installed, and a refresh over an existing copy peaks around 7.3 GiB on disk"
            ],
            [
              "PLUGIN_GRYPE_DB_AUTO_UPDATE",
              "true",
              "Refresh the vulnerability DB (at most every PLUGIN_GRYPE_DB_UPDATE_INTERVAL_MS before a build scan, and always before the nightly rescan). false/0/no/off = an operator maintains the DB (air-gapped installs); an unrecognised value refuses startup"
            ],
            [
              "PLUGIN_GRYPE_DB_UPDATE_INTERVAL_MS",
              "3600000",
              "Minimum time between DB refreshes before a build scan (1 h)"
            ],
            [
              "PLUGIN_GRYPE_DB_UPDATE_TIMEOUT_MS",
              "600000",
              "Bound on one DB refresh (10 min)"
            ],
            [
              "PLUGIN_GRYPE_DB_STATUS_TIMEOUT_MS",
              "30000",
              "Timeout (ms, at least 1000) of the fallback grype db status call used to read the DB age"
            ],
            [
              "PLUGIN_VULN_SCAN_TIMEOUT_MS",
              "300000",
              "Bound on one grype scan of an image's SBOM (5 min)"
            ],
            [
              "PLUGIN_GRYPE_DB_CACHE_LIMIT_BYTES",
              "unset (0, no limit published)",
              "The grype-db volume's size limit, in bytes. Published as plugin_vuln_db_cache_limit_bytes next to the measured plugin_vuln_db_cache_bytes, so the PluginVulnDbCacheNearLimit alert can fire before the kubelet evicts the pod. Keep equal to the emptyDir sizeLimit (eks, ec2 and minikube set 12 Gi). Unset = no limit gauge, so the alert stays silent"
            ],
            [
              "PLUGIN_RESCAN_ENABLED",
              "true",
              "Scheduled vulnerability rescan of every non-deleted image plugin's (active or not) signed SBOM (leader-locked, one pass per slot fleet-wide). false/0/no/off switches it off; an unrecognised value refuses startup"
            ],
            [
              "PLUGIN_RESCAN_SCHEDULE",
              "0 1 * * *",
              "When rescan passes run: a five-field cron (minute hour day-of-month month day-of-week; names and @daily / @weekly accepted) read in PLUGIN_RESCAN_TIMEZONE — default daily at 01:00. Pods tick every minute and start a pass when the latest slot is newer than the last run's (plugin_vuln_rescan_runs). A slot missed while the pods were down is caught up once; a fresh install waits for its first slot; a failed pass retries its slot after 5, 15, then 60 minutes (then hourly) until the next slot. Refuses startup when it does not parse, never fires, or fires more often than once an hour"
            ],
            [
              "PLUGIN_RESCAN_TIMEZONE",
              "UTC",
              "IANA time zone PLUGIN_RESCAN_SCHEDULE is read in (e.g. America/Chicago; daylight-saving switches follow the zone). An unknown zone refuses startup"
            ],
            [
              "PLUGIN_RESCAN_LOCK_TTL_MS",
              "120000",
              "Rescan leader-lock crash-recovery window (the shared leader-lock default)"
            ],
            [
              "PLUGIN_RESCAN_PAGE_SIZE",
              "100",
              "Plugin versions read per page of the nightly rescan (1–1000)"
            ],
            [
              "PLUGIN_VULN_MAX_FINDINGS",
              "0",
              "The platform vulnerability floor: a build whose image has MORE fixable findings (grype reports a fixed version) at or above PLUGIN_VULN_FAIL_ON (default Critical) fails permanently with PLUGIN_VULN_GATE (the message lists the CVEs and their fixed versions) — every build path (upload, prebuilt, AI deploy, bulk, catalog loader) and the anonymous-submission quarantine gates. The nightly rescan flags a stored version that exceeds it. -1 disables the floor and the flag, for plugin builds and for managed toolchain releases alike (promotion, canary rollout and canary serving apply the same rule). Org compliance rules can still be stricter"
            ],
            [
              "PLUGIN_VULN_FAIL_ON",
              "critical",
              "The severity the floor gates on — the plugin service's grype --fail-on. critical: only Critical findings count against PLUGIN_VULN_MAX_FINDINGS; high: Critical AND High do (fixable, or KEV-listed under PLUGIN_VULN_GATE_KEV). Medium/Low are counted but never itemized, so they cannot be gated. Any other value refuses startup, so a typo can never loosen the gate. Also applies to the ecosystem listing gate (ECOSYSTEM_VULN_GATE_MAX_FINDINGS) and is recorded on a rescan flag"
            ],
            [
              "PLUGIN_VULN_GATE_KEV",
              "true",
              "A Critical that CISA lists as known exploited (KEV, from grype's knownExploited) counts against PLUGIN_VULN_MAX_FINDINGS even when it has no fix, at build and on rescan. Only an advisory-id PLUGIN_VULN_WAIVERS target exempts one — a package-name target never does. false: KEV findings gate like any other Critical (fixable only)"
            ],
            [
              "PLUGIN_VULN_WAIVERS",
              "unset",
              "Operator exemptions from the floor: ;-separated entries <plugin>[@<version>]:<YYYY-MM-DD>:<target>[,<target>…]. A target is a package name (chromium) or an advisory id (GO-2026-6612), matched case-insensitively against a gated finding's package or id. System org only — plugin names are unique per (name, version, orgId), not globally, so matching on the name alone would let any tenant inherit an exemption by naming their plugin the same. * as the plugin is fleet-wide, for one advisory that every bundler of a toolchain inherits; it takes advisory ids only (a package name under * is rejected, since it would waive that package in every present and future plugin) and cannot pin a version. An entry with no @version covers every version, including ones nobody has looked at — pin it unless the judgement really is version-independent. The date is an inclusive UTC expiry, after which the entry simply stops applying and the plugin fails again; that lapse is the intended prompt to revisit it. A malformed entry is dropped, never treated as a wildcard, so a typo leaves the gate blocking. A KEV-listed finding is exempted by an advisory-id target only (see PLUGIN_VULN_GATE_KEV). What was waived stays visible — audited plugin.vuln.waived and itemized in the build message, not removed from the count silently. plugin_vuln_waivers_invalid, plugin_vuln_waiver_unmatched and plugin_vuln_waiver_days_remaining back PluginVulnWaiverInvalid, PluginVulnWaiverUnmatched and PluginVulnWaiverExpiringSoon"
            ],
            [
              "PLUGIN_VULN_DB_MAX_AGE_HOURS",
              "36",
              "Oldest vulnerability DB a scan is trusted from, whoever refreshes it (PLUGIN_GRYPE_DB_AUTO_UPDATE true or false). Past it a scheduled rescan pass refuses to run (plugin_vuln_rescan_runs_total{outcome=\"stale_db\"}, no scannedAt stamped; the pass retries its slot on the failure backoff) and build scans stream a warning with the DB's age. The DB build time is exported as plugin_vuln_db_built_timestamp_seconds and recorded in every scan_summary and build audit record; PluginVulnDbStale alerts at 36 h"
            ],
            [
              "PLUGIN_VULN_VEX_DIR",
              "unset",
              "A directory of operator OpenVEX documents (*.json) mounted into the plugin container. Each is passed to grype as --vex, so a not_affected statement suppresses that finding in build scans and rescans alike. An unreadable directory is logged and scanned without VEX (VEX only ever suppresses). plugin_vuln_vex_documents counts what was loaded"
            ],
            [
              "PLUGIN_ALLOW_UNSCANNED",
              "false",
              "Operator escape hatch. By default a build whose image could not be vulnerability-scanned is retried (BullMQ attempts/backoff) and, on its last attempt, fails with IMAGE_SCAN_UNAVAILABLE — nothing is persisted and the quota slot is released. true persists the version unscanned instead (audited plugin.scan.skipped; the UI shows \"Unscanned\")"
            ],
            [
              "PLUGIN_RESOLUTION_REFRESH_MAX",
              "500",
              "Pipelines the plugin service re-resolves per publish / yank / unyank / delete / new default, when a declared range now resolves to a different version (pipeline_plugin_resolution + the declared exposures). Oldest computation first; the rest refresh on their next trigger or save. Plugin service"
            ],
            [
              "PLUGIN_RISK_ACCEPTANCE_MAX_DAYS",
              "90",
              "The longest a pipeline's risk acceptance of a plugin version's findings (POST /plugins/pipelines/:id/exposures/:exposureId/triage, action: accept) may run; 1–365 (a value outside is clamped and reported at startup). Plugin service"
            ],
            [
              "PLUGIN_SCAN_STALE_HOURS",
              "72",
              "A resolved version whose last scan (build, or the nightly rescan's scan_summary.scannedAt) is older than this resolves with a SCAN_STALE lookup warning — its clean result predates findings published since. Never a refusal. Keep it above the rescan schedule's period (PLUGIN_RESCAN_SCHEDULE; daily by default) so one missed pass does not mark the catalog stale; plugin service"
            ],
            [
              "PLUGIN_SECURITY_WEBHOOK_TIMEOUT_MS",
              "10000",
              "Delivery timeout (ms, 1000–60000) of an org's plugin security webhook. Plugin service"
            ],
            [
              "PLUGIN_KEPT_SETUP_IMAGE_TTL_DAYS",
              "30",
              "How long a gate-refused image from the setup catalog load (an upload with setupLoad=true from the system org) is kept, signed, for promotion (POST /plugins/kept-setup-images/:id/promote). An hourly job (its own leader lock) discards expired ones from the registry (plugin_kept_setup_image_sweep_total{reason,outcome}), whether or not the rescan is on; see Plugin Publishing"
            ],
            [
              "PLUGIN_RETENTION_ENABLED",
              "false",
              "Run the daily superseded-version retention pass over system-org plugins (leader-locked, one pod per pass). Off, the daily pass never runs; the dry run (GET /plugins/retention/plan) still answers, so the selection can be reviewed before it is switched on. See Deploy Operations. Plugin service"
            ],
            [
              "PLUGIN_RETENTION_KEEP",
              "3",
              "Versions kept per live major of each system plugin. The newest version of every live major is always kept, whatever this is set to, and so is anything pinned, installed, referenced by a pipeline or template, the default, or paused. Only versions that are not yanked, deprecated or deleted count toward it; prereleases never do. Plugin service"
            ],
            [
              "PLUGIN_RETENTION_NOTICE_DAYS",
              "30",
              "Days a retirable version stays deprecated (still resolving, with a warning) before the pass yanks and soft-deletes it. The rules are re-checked at the yank, so a version a pipeline picked up during the notice is kept and un-deprecated. Plugin service"
            ],
            [
              "PLUGIN_RETENTION_BATCH",
              "50",
              "Most versions one pass acts on (deprecate and yank together); the rest wait for the next day. Plugin service"
            ],
            [
              "PLUGIN_RETENTION_MAX_FRACTION",
              "0.5",
              "Safety limit: at most this fraction of one plugin's live versions (at least one) is newly deprecated per pass, oldest first; the rest are deferred to the next pass. A selection bug can therefore only deprecate part of a plugin, which is reversible, and nothing is yanked before the notice period. Must be in (0, 1]; anything else refuses startup. Plugin service"
            ],
            [
              "PLUGIN_AUTO_TIDY_ENABLED",
              "true",
              "Run the daily automatic plugin version tidying job over tenant orgs (leader-locked, one pod per day). Each org picks its own mode under Settings → Organization → Pipelines → Plugin security (pluginRetention.autoTidy: off, notify — the default, a weekly digest only — or on: deactivate a stale unused version 7 days after its warning, soft-delete it 30 days later). false/0/no/off (any case) stops the job for every org; an unrecognised value refuses startup. The per-org preview (GET /plugins/tidy/preview) answers either way. See Plugin publishing. Plugin service"
            ],
            [
              "PLUGIN_REMEDIATION_ENABLED",
              "true",
              "The operator switch for nightly CVE remediation (Plugin Publishing). A boolean: false/0/no/off (any case) turns it off; an unrecognised value, a typo included, refuses startup. Off: nothing is queued, built, published or rolled out and no remediation notice is sent; GET /plugins/remediations and /plugins/remediation-settings answer enabled: false and the dashboard says the operator turned it off. Org remediation settings stay editable, and source retention and Delete plugin are unaffected. Plugin and pipeline services (pipeline's Stage 3 rollout worker does nothing while it is off)"
            ],
            [
              "PLUGIN_REMEDIATION_SEVERITIES",
              "critical",
              "Which findings with a fixed version remediation targets: a comma list of critical and/or high (case and spaces ignored). KEV-listed findings are always targeted, whatever this says; one with no fix goes to the owner request. An unknown entry, or no valid entry, refuses startup, so a typo is never silent. Set critical,high to target High findings too. Waived and VEX-covered findings are never targeted. Plugin service"
            ],
            [
              "PLUGIN_REMEDIATION_CONCURRENCY",
              "2",
              "Remediation jobs running at once across the build queue's workers (at least 1). Remediation builds run on the org's build tier queue behind user builds, also hold one of the org's build slots, and spend no build credits; a job without a slot waits a minute and tries again. Plugin service"
            ],
            [
              "PLUGIN_REMEDIATION_BASE_CONCURRENCY",
              "4",
              "Shared platform base rebuilds running at once (a CVE in plugin-base reaches every plugin built on it). The first remediation that needs a base rebuilt, once per base and findings set, rebuilds it into the system namespace; the others on that base wait and build FROM it. Separate from PLUGIN_REMEDIATION_CONCURRENCY. Plugin service"
            ],
            [
              "PLUGIN_REMEDIATION_MAX_PER_ORG_PER_DAY",
              "20",
              "Remediations started per org per rolling 24 hours, retries included (a retry over it answers 429 QUOTA_EXCEEDED). Shown on the Quotas page as used today. Plugin service"
            ],
            [
              "PLUGIN_REMEDIATION_TOOLCHAINS",
              "propose",
              "Nightly toolchain fixes. propose: a managed toolchain release (pipeline-bootstrap + cdk-synth) flagged by the rescan gets ONE release candidate — the bootstrap rebuilt through the remediation engine (library upgrades capped at patch), cdk-synth built FROM it, verified (targeted findings gone, no new Critical/High, pipeline-manager / aws-cdk / cdk-assets / node unchanged, cdk synth of a fixture app passing) — which waits in the Toolchain console's Toolchain fixes card for a system-org plugins:write approval with step-up. It is never published automatically, whatever the org's remediation mode; orgs move only through their own toolchain default. off: the release gets the owner request (N39) only, as before. Any other value (apply included) refuses startup. Needs PLUGIN_REMEDIATION_ENABLED. Plugin service"
            ],
            [
              "TOOLCHAIN_FIX_RESUME_INTERVAL_MS",
              "120000",
              "How often (ms, at least 30000) the plugin service resumes an approved toolchain fix whose publish crashed part-way and whose 5-minute lease has passed — the same idempotent publish as Resume publish, under the same release version. Leader-locked (one replica per tick); not started while PLUGIN_REMEDIATION_ENABLED=false or PLUGIN_REMEDIATION_TOOLCHAINS=off. The nightly remediation pass also resumes them as a backstop. Counts toolchain_fix_resume_runs_total{outcome} (resumed, idle, skipped, error). Plugin service"
            ],
            [
              "PLUGIN_REMEDIATION_ROLLOUT_INTERVAL_MS",
              "60000",
              "Tick (ms, at least 1000) of the remediation rollout worker that moves pipelines onto fixed plugin versions. Pipeline service"
            ],
            [
              "PLUGIN_REMEDIATION_ROLLOUT_STARTUP_DELAY_MS",
              "15000",
              "Delay (ms) before the first rollout tick after boot. Pipeline service"
            ],
            [
              "PLUGIN_REMEDIATION_ROLLOUT_LOCK_TTL_MS",
              "300000",
              "Leader-lock crash-recovery TTL (ms, at least 1000) for the rollout worker. Pipeline service"
            ],
            [
              "PLUGIN_REMEDIATION_RUNNER_RETRY_MS",
              "3600000",
              "How often (ms, at least 60000) a move skipped because its runner was unhealthy is retried. Pipeline service"
            ],
            [
              "PLUGIN_REMEDIATION_RUNNER_RETRY_MAX_AGE_MS",
              "604800000",
              "How long (ms, at least 3600000) unhealthy-runner skips are retried before the move ends failed (7 days). Pipeline service"
            ],
            [
              "PLUGIN_REMEDIATION_REDEPLOY_RETRY_MS",
              "600000",
              "How often (ms, at least 60000) a redeploy that did not start is retried. Pipeline service"
            ],
            [
              "PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS",
              "6",
              "Redeploy attempts (1–50) per move before it ends failed. Pipeline service"
            ],
            [
              "PLUGIN_SOURCES_BUCKET",
              "plugin-sources",
              "Object-storage bucket each stored version's build-context ZIP is kept in (<orgId>/<pluginId>/<version>/<sha256>.zip, plus remediation patches under …/remediations/<id>/), so a version can be rebuilt and patched later. Created by the bootstrap Job unversioned, with SSE-S3 and no expiry rule (a purge deletes the version's prefix); counts toward the org's storage quota. Renaming it means creating the bucket and granting the plugin user yourself. Plugin service"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The plugin image is published with a single tag (plugin:<version>) — one builder, one path, no per-builder target suffixes."
        },
        {
          "type": "text",
          "content": "How the build runs"
        },
        {
          "type": "list",
          "items": [
            "Build from source (buildType: build_image): buildctl build --frontend dockerfile.v0 --local context=<dir> --local dockerfile=<dir> --output type=image,name=<image>,push=true[,registry.insecure=true]. buildkitd handles the Dockerfile parse, layer cache, registry push, and bearer-token negotiation.",
            "Prebuilt tarball (buildType: prebuilt): crane push <tar> <image>. buildctl can build but cannot push pre-existing docker save tarballs; the plugin image bundles crane for this path only."
          ]
        },
        {
          "type": "text",
          "content": "Why rootless BuildKit"
        },
        {
          "type": "list",
          "items": [
            "Rootless, no privileged containers: moby/buildkit:rootless runs as uid 1000 with no SYS_ADMIN and no privileged: true — it builds full OCI images from a Dockerfile without a Docker daemon and without a docker socket mount, removing the classic dind/socket attack surface.",
            "Builds and pushes directly: buildkitd parses the Dockerfile, runs the build with native layer caching, and pushes straight to the registry (--output type=image,push=true) — no intermediate docker save/docker push round-trip.",
            "No CA-trust workarounds: buildkitd carries the system CA bundle and follows realm-URL bearer challenges with the host's trust store — no per-container cert mounts, no update-ca-certificates shell wrappers.",
            "One code path everywhere: the same docker-build.ts runs on EKS, EC2, minikube, and local. Deploy target only changes the sidecar's hosting (k8s pod / compose service)."
          ]
        },
        {
          "type": "text",
          "content": "Build Queue"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_BUILD_CONCURRENCY_DEVELOPER",
              "1",
              "Concurrent builds per container on the developer tier's queue"
            ],
            [
              "PLUGIN_BUILD_CONCURRENCY_PRO",
              "2",
              "Concurrent builds per container on the pro tier's queue"
            ],
            [
              "PLUGIN_BUILD_CONCURRENCY_TEAM",
              "2",
              "Concurrent builds per container on the team tier's queue"
            ],
            [
              "PLUGIN_BUILD_CONCURRENCY_BUSINESS",
              "3",
              "Concurrent builds per container on the business tier's queue"
            ],
            [
              "PLUGIN_BUILD_CONCURRENCY_ENTERPRISE",
              "4",
              "Concurrent builds per container on the enterprise tier's queue"
            ],
            [
              "PLUGIN_BUILD_CONCURRENCY_UNLIMITED",
              "1",
              "Concurrent builds per container on the unlimited tier's queue — deliberately the lowest row: unlimited is the billing-disabled (usually single-node) tier and the system org's, which loads the whole sample catalogue at once"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The per-tier concurrencies are a ladder, not one figure, and each one bounds how many of that tier's builds run at once across every org on the tier — a Worker per tier, one queue each. That makes this ladder (not a quota) the aggregate bound, which is what lets a tier's cpuCredits cap stay reachable by a single tenant: the cap is deliverable, and the number of tenants reaching for it concurrently is limited here, where it can be tuned without touching the price list. There is no global PLUGIN_BUILD_CONCURRENCY knob: each tier carries its own figure."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_BUILDKIT_MILLI_VCPU",
              "1500",
              "vCPU (in milli-units, as Kubernetes spells it) that one build is assumed to occupy, used to price cpuCredits: a credit is a vCPU-minute, so a build costs wall-minutes x this / 1000, rounded up to the whole credit. Must track limits.cpu on the buildkitd sidecar in deploy/<target>/k8s/plugin.yaml — the whole credits ladder is derived from this figure (credits = builds x wall-minutes x vCPU), so changing one without the other reprices every tier silently"
            ],
            [
              "PLUGIN_ORG_BUILD_SLOTS_STANDARD",
              "5",
              "Baseline in-flight build slots an org gets on the standard class. The build catalog's tier ladder only ever RAISES it, so the effective cap is max(baseline, ladder) — 5 for developer through business, 8 for enterprise/unlimited. It is 5 rather than the ladder's lower rows (1/2/3) because three in flight is too tight for a real working set: an org pushing a batch spends most of its time queued, and past PLUGIN_ORG_SLOT_MAX_WAIT_MS the waiting builds fail terminally rather than late. A per-tier/class override wins outright, including a value BELOW this. The system org is exempt from the cap entirely. Not PLUGIN_MAX_BUILDS_PER_ORG: that name was dead for a time and left behind in several targets' examples, so reviving it would have silently applied a stale value — a fresh name can only have been set on purpose"
            ],
            [
              "PLUGIN_ORG_BUILD_SLOTS_FLEXIBLE",
              "8",
              "The same baseline for the flexible class, and deliberately HIGHER than standard's. A single shared baseline flattened the two classes below it — developer, pro and team got the same figure either way, so choosing the cheap class bought a later start and no extra slots. Per-class baselines keep \"flexible has more headroom\" true on every tier by construction"
            ],
            [
              "—",
              "—",
              "The per-org cap is a fairness device between tenants sharing a tier queue, not a throughput knob. PLUGIN_BUILD_CONCURRENCY_<TIER> is the pod's own capacity and the lower of the two binds — every concurrent build drives the same buildkitd sidecar. The worker logs both figures on start and WARNS when concurrency is the binding one, because a per-org cap that cannot be reached is exactly the shape of a setting that looks like it works"
            ],
            [
              "PLUGIN_MAX_BUILDS_<TIER>_<CLASS>",
              "per tier and class (below)",
              "Max in-flight builds one org may hold, per scheduling class, across all workers (Redis semaphore) — an org over the cap has its job re-delayed so another org's build takes the worker slot. <TIER> is one of DEVELOPER, PRO, TEAM, BUSINESS, ENTERPRISE, UNLIMITED; <CLASS> is STANDARD or FLEXIBLE. The system org uses PLUGIN_SYSTEM_ORG_MAX_BUILDS instead, and is exempt from the slot WAIT becoming terminal — see below"
            ],
            [
              "PLUGIN_SYSTEM_ORG_MAX_BUILDS",
              "12",
              "The system org's in-flight build cap, replacing the per-tier rows above for that one org. It is finite on purpose, and the wait is what is exempt, not the cap. The sample catalogue loads under the system org, so a queue hundreds deep is normal there: a cap of 3 plus a terminal PLUGIN_ORG_SLOT_MAX_WAIT_MS once failed 80 of 119 plugins for being merely LATE, and removing the cap entirely then let 8 replicas x 4 worker concurrency put 32 builds in flight and OOMKill the image registry (107 of 117 lost, pushes included — /token is served by the same process). So: a high cap that bounds the fan-out, and a system-org build that cannot get a slot waits as long as it takes"
            ],
            [
              "PLUGIN_MAX_BUILDS_PER_REPLICA",
              "the ladder's sum (13)",
              "Builds ONE replica runs at once, across every tier queue. A replica starts one BullMQ Worker per tier, each with its own PLUGIN_BUILD_CONCURRENCY_<TIER>, and all of them drive the same buildkitd sidecar — one container, one BUILDKIT_MEMORY_LIMIT. So a replica's real ceiling is the SUM of the ladder (13), and the fleet's is that times the plugin deployment's KEDA maxReplicaCount (8) = 104. Nothing declared that before: the figure everyone reasoned with, 8 x 4 = 32, was the single-tier case (a catalogue load is all system-org). Defaults to the shipped sum so it binds nothing today, and starts binding — with a warning on worker start — the moment a tier row is raised. Lower it when the sidecar's memory is the constraint; raise it only together with BUILDKIT_MEMORY_LIMIT, since the concurrent builds share that one cgroup"
            ],
            [
              "PLUGIN_BUILD_BORROW_MAX",
              "0",
              "How many builds may run above their tier's floor on one replica, letting a busy tier use slots the idle tiers are not asking for. A replica runs one worker per tier capped at its ladder row, and a worker only polls its own queue — so a single-tier backlog strands the rest of the budget. That is the normal case on a billing-disabled install, where every org is unlimited (floor 1 of 13) and the sample catalogue loads under it. 0 keeps today's behaviour exactly: a tier can never exceed its floor. The cost is not free capacity — builds are not preemptible, so a lent slot turns a tier's immediate floor into \"guaranteed once this many builds finish\". Shipped ON at 12 on the local targets (minikube, docker) and off on the AWS ones: locally billing is off, so every org sits on unlimited's floor of 1 of 13 and there is no other tier to protect. Keep it at 1–2 on a multi-tenant cluster. Expect roughly 2 → 12 builds in flight locally rather than 2 → 26 — once borrowing clears the tier floor, PLUGIN_SYSTEM_ORG_MAX_BUILDS (12) becomes the binding constraint on a catalogue load, and raising that is the path that once OOMKilled the image registry. PLUGIN_MAX_BUILDS_PER_REPLICA still binds on top. It also changes SCALING, in the direction that surprises people: this figure is published as plugin_build_tier_concurrency, which the autoscaler divides a backlog by — so raising it makes the fleet ask for FEWER replicas, buying density instead of pods (20 unlimited jobs want 2 dense replicas rather than 8 sparse ones). The cost is concentrated blast radius: a replica going away — scale-down, eviction, restart, Karpenter consolidation — aborts every build on it, so at 0 an unlimited replica loses one build and at 12 it loses up to 13, none of it recoverable. Raise it on a stable fleet, not a churning one. Watch plugin_build_idle_floor_slots (the waste) and plugin_build_borrowed_inflight"
            ],
            [
              "PLUGIN_ORG_SLOT_MAX_DELAY_MS",
              "60000",
              "Longest gap between slot retries. The interval BACKS OFF from PLUGIN_ORG_SLOT_DELAY_MS, doubling to this cap, because a fixed 10s poll is waste once an org is parked at its cap — 569 waiting jobs is ~57 Redis acquire attempts a second, every one known to fail, for builds that take minutes. At 60s the churn drops ~6x and the worst case is a minute of extra latency on a job already waiting an hour. The wait BUDGET is PLUGIN_ORG_SLOT_MAX_WAIT_MS measured as elapsed time, not as a count of attempts — with a backoff the two diverge"
            ],
            [
              "PLUGIN_BUILDKIT_ADDR_<TIER>",
              "(unset)",
              "buildkitd address for one tier's builds; unset means the shared sidecar. Shipped deploys never set it"
            ],
            [
              "PLUGIN_BUILDKIT_ADDR_SIZE_<SUFFIX>",
              "(unset)",
              "buildkitd address for one build machine: HALF, 1X, 2X, 4X, 8X (Small … X-Large). The pool that makes a machine mean anything, and a size with no pool is refused at submission rather than served off the shared daemon. Takes precedence over the per-tier address, because a tenant asking for Large wants the big daemon even when their tier has one of its own. The suffix comes from the build catalog, not from the id — 0.5x would produce the illegal ..._0.5X"
            ],
            [
              "PLUGIN_ORG_SLOT_DELAY_MS",
              "10000",
              "How long (ms) a job that couldn't get an org slot waits before retrying"
            ],
            [
              "PLUGIN_ORG_SLOT_TTL_SECONDS",
              "900",
              "Crash-recovery expiry (seconds) of a held org build slot, so a dead worker can't leak one forever. A running build heartbeats its own slot at a third of this, so the TTL is NOT a cap on build duration. Refreshed only on a GRANTED acquire: when denials refreshed it too, a starved org's own retries pushed back the recovery of the leaked slot that was starving it, so the window never elapsed"
            ],
            [
              "PLUGIN_ORG_SLOT_MAX_WAIT_MS",
              "1800000",
              "How long (ms) a build may wait for an org slot before failing terminally with a 503. A slot delay spends no BullMQ attempt, so this budget is what stops a starved job bouncing forever"
            ],
            [
              "PLUGIN_ORG_SLOT_SCRUB_MS",
              "PLUGIN_ORG_SLOT_TTL_SECONDS / 3",
              "How often leaked org build slots are reconciled against live BullMQ state"
            ],
            [
              "PLUGIN_TIER_CACHE_TTL_MS",
              "300000",
              "Per-pod cache (ms) of each org's tier, used to route a build to its tier queue; a stale entry only misroutes to a neighbouring queue until expiry"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Per-org build slots are per class as well as per tier. The catalog ladder (BUILD_CLASS_CATALOG[class].slotsByTier) only ever raises the per-class baseline, so the effective default is max(PLUGIN_ORG_BUILD_SLOTS_<CLASS>, ladder):"
        },
        {
          "type": "table",
          "headers": [
            "Tier",
            "Ladder STANDARD",
            "Ladder FLEXIBLE",
            "Effective STANDARD (baseline 5)",
            "Effective FLEXIBLE (baseline 8)"
          ],
          "rows": [
            [
              "developer",
              "1",
              "3",
              "5",
              "8"
            ],
            [
              "pro",
              "2",
              "4",
              "5",
              "8"
            ],
            [
              "team",
              "3",
              "6",
              "5",
              "8"
            ],
            [
              "business",
              "5",
              "10",
              "5",
              "10"
            ],
            [
              "enterprise",
              "8",
              "16",
              "8",
              "16"
            ],
            [
              "unlimited",
              "8",
              "16",
              "8",
              "16"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Two things in that table are deliberate. Flexible has more headroom than standard on every row, because the cheap class is where the room has to be for it to smooth anything — a row where flexible <= standard would make the class pointless to choose. And every tier has both classes, so a free account can still push one urgent fix through standard rather than queueing behind its own deferred work; the classes hold separate counters precisely so flexible saturation cannot take that slot away."
        },
        {
          "type": "text",
          "content": "The defaults live in the build catalog (BUILD_CLASS_CATALOG[class].slotsByTier) alongside the class labels and the machine floors, not in the tier-limit table: the catalog is browser-importable and therefore cannot read an env var, so it holds defaults and maxBuildsPerOrg applies the overlay."
        },
        {
          "type": "text",
          "content": "The baselines are PLUGIN_ORG_BUILD_SLOTS_STANDARD / _FLEXIBLE, which the ladder raises wherever it exceeds them, and a per-cell PLUGIN_MAX_BUILDS_<TIER>_<CLASS> override wins over both (including a value below the baseline). There is no single per-org figure (PLUGIN_MAX_BUILDS_PER_ORG is not read). A garbage override still falls back to the cell's default rather than reaching the acquire script as NaN: tonumber('NaN') is nil in Lua, and one fat-fingered variable would otherwise brick every plugin build, not just that tier's."
        },
        {
          "type": "text",
          "content": "Build machines need supply before they mean anything, and are refused without it. There is no per-build CPU option on buildctl — the CPU a build may use is the buildkitd pod's limit — so Medium is a build sent to a buildkitd with twice the limit, and it means nothing until an operator stands that daemon up and points PLUGIN_BUILDKIT_ADDR_SIZE_2X at it. A machine with no pool behind it is therefore refused at submission, because serving it off the shared daemon is wrong in both directions: above Standard the tenant pays the multiplier for Standard speed, and below it (Small) they get full speed at a fraction of the price, which is a blanket discount on every build. Standard needs no pool of its own — it is the shared daemon."
        },
        {
          "type": "text",
          "content": "Which machines a tier may ask for is a tier floor in the catalog (minTier: Medium from Team, Large from Business, X-Large from Enterprise), not an env var. Small is available on every tier, deliberately: it is a budget option rather than a restriction, and the arithmetic only runs one way — a CPU-bound build takes twice as long at half the vCPU and costs the same, while an I/O-bound one costs about half. So Small can never cost more than Standard."
        },
        {
          "type": "text",
          "content": "The deadline scales with the machine: a sub-Standard build gets DOCKER_BUILD_TIMEOUT_MS multiplied by the inverse of its multiplier, never divided for a bigger one. The timeout is a safety bound on a runaway build rather than a budget — at half the vCPU a ten-minute build becomes about twenty and would die on the 15-minute bound, while scaling it down at Large would break I/O-bound builds that gain nothing from the extra CPU."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_BUILD_QUEUE_NAME",
              "plugin-build",
              "BullMQ queue name"
            ],
            [
              "PLUGIN_BUILD_MAX_ATTEMPTS",
              "2",
              "Max build attempts before moving to DLQ"
            ],
            [
              "PLUGIN_BUILD_BACKOFF_DELAY_MS",
              "5000",
              "Backoff delay between retries (ms)"
            ],
            [
              "PLUGIN_BUILD_COMPLETED_RETENTION_SECS",
              "3600",
              "Completed job retention (1 hour)"
            ],
            [
              "PLUGIN_BUILD_FAILED_RETENTION_SECS",
              "86400",
              "Failed job retention (24 hours)"
            ],
            [
              "PLUGIN_BUILD_WORKER_TIMEOUT_MS",
              "10000",
              "Worker ready timeout (ms)"
            ],
            [
              "PLUGIN_DLQ_MAX_ATTEMPTS",
              "3",
              "Max DLQ retry attempts (exponential backoff)"
            ],
            [
              "PLUGIN_DLQ_BACKOFF_BASE_MS",
              "300000",
              "DLQ backoff base delay (5 min); each retry waits base × 3^(attempt−1) — 5m, 15m, 45m at the default"
            ],
            [
              "PLUGIN_DLQ_MAX_SIZE",
              "20",
              "Max DLQ jobs before oldest are purged"
            ],
            [
              "PLUGIN_DLQ_SCAN_INTERVAL_MS",
              "5000",
              "Minimum interval (ms) between DLQ max-size enforcement scans"
            ],
            [
              "PLUGIN_QUEUE_METRICS_INTERVAL_MS",
              "15000",
              "How often (ms) the build-queue job counts are scraped into Prometheus metrics"
            ],
            [
              "PLUGIN_QUEUE_MAX_PAGE_DEPTH",
              "5000",
              "Deepest row a caller may page to on the queue GET /failed and GET /dlq views (each page reads offset + limit entries from every queue, so this bounds the Redis range read)"
            ],
            [
              "PLUGIN_QUEUE_TENANT_SCAN_MAX_ROWS",
              "10000",
              "Deepest row a TENANT-scoped queue view (GET /failed, GET /dlq, GET /triage) scans per source (each tier's failed set, each DLQ state set). Those views keep the caller's own jobs before limiting, so other orgs' failures cannot push them off the page; the caller's jobs older than this depth are not listed"
            ],
            [
              "PLUGIN_TRIAGE_CACHE_TTL_MS",
              "5000",
              "Memo TTL (ms) for the queue GET /triage aggregate, collapsing a dashboard's repeated polls into one scan"
            ],
            [
              "PLUGIN_TRIAGE_CACHE_MAX_ENTRIES",
              "500",
              "Cap on distinct /triage memo keys (keyed per org), oldest evicted first"
            ],
            [
              "TEMP_DIR_MAX_AGE_MS",
              "14400000",
              "Stale temp dir cleanup threshold (4 hours)"
            ]
          ]
        }
      ]
    },
    {
      "id": "quotas-rate-limiting",
      "title": "Quotas & Rate Limiting",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "QUOTA_DEFAULT_PLUGINS",
              "developer-tier value (10)",
              "Fallback-read plugin cap (see note)"
            ],
            [
              "QUOTA_DEFAULT_PIPELINES",
              "developer-tier value (2)",
              "Fallback-read pipeline cap (see note)"
            ],
            [
              "QUOTA_DEFAULT_API_CALLS",
              "developer-tier value (25000)",
              "Fallback-read API-call cap (see note)"
            ],
            [
              "QUOTA_DEFAULT_AUTOMATION_CALLS",
              "developer-tier value (30000)",
              "Fallback-read automation-call cap — requests made with service-account or personal access keys (see note)"
            ],
            [
              "QUOTA_DEFAULT_AI_CALLS",
              "developer-tier value (20)",
              "Fallback-read AI-call cap, sized smaller than apiCalls because each call has external $ cost (see note)"
            ],
            [
              "QUOTA_DEFAULT_CPU_CREDITS",
              "developer-tier value (4500)",
              "Fallback-read build-compute cap in vCPU-minutes per month (see note)"
            ],
            [
              "QUOTA_RESET_DAYS",
              "3",
              "Reset period (days) for every quota type except cpuCredits, shared by the quota and platform services"
            ],
            [
              "QUOTA_CPU_CREDITS_PERIOD_DAYS",
              "30",
              "Reset period (days) for cpuCredits only. Build demand is bursty in a way API traffic is not — a full catalogue rebuild is a day's work arriving on one day — so a three-day window would refuse it while the account holds most of a month's budget unspent. This makes the usage period a per-type fact: read it through quotaPeriodDays(type) and never assume QUOTA_RESET_DAYS, because a reset date or a burn-rate forecast computed against the wrong window is wrong by a factor of ten"
            ],
            [
              "QUOTA_CHECK_TIMEOUT_MS",
              "300",
              "Budget for one apiCalls/automationCalls (and other counter) quota CHECK read, with no retry; past it the gate fails open (quota_fail_open_total). storageBytes checks keep the client's longer timeout — a measured read behind the registry's fail-closed push gate"
            ],
            [
              "QUOTA_CHECK_CACHE_TTL_MS",
              "5000",
              "Per-pod reuse of an ALLOWED quota check per (org, quota type), only while the pod has passed fewer requests than the reading's headroom. 0 disables the cache"
            ],
            [
              "QUOTA_CHECK_DENIED_CACHE_MS",
              "60000",
              "Longest a DENIED check is reused (never past the period reset) — an upgrade, bundle or operator reset is honoured within this window. 0 never caches a denial"
            ],
            [
              "QUOTA_CHECK_CACHE_MAX_ENTRIES",
              "10000",
              "Most cached quota-check readings, one per (org, quota type), kept per pod. Bounds the cache's memory; the oldest reading is dropped first. Floored at 1"
            ],
            [
              "QUOTA_INCREMENT_FLUSH_MS",
              "1000",
              "Per-pod metering batch interval: units are summed per (org, type, principal, key, route, pipeline) and sent as one metered increment per (org, type). The counter lags by up to this much. 0 sends every unit on its own (max 60000)"
            ],
            [
              "QUOTA_INCREMENT_BUFFER_MAX",
              "10000",
              "Most attribution groups buffered between flushes; reaching it flushes early, and a new group arriving while that flush is in flight is dropped (quota_increment_dropped_total)"
            ],
            [
              "QUOTA_INCREMENT_FLUSH_CONCURRENCY",
              "8",
              "Metered-increment POSTs one flush sends at once (at least 1). Every service"
            ],
            [
              "QUOTA_METERED_ATTEMPTS",
              "4",
              "Conditional writes (1–20) the quota service tries per metered increment before it reports a conflict"
            ],
            [
              "QUOTA_AUTOMATION_GRACE_PCT",
              "10",
              "Soft band above the automationCalls cap, in percent: the 100% notice fires at the limit, the 429 only past limit × (100 + pct) / 100. 0 makes it a hard cap like every other quota (max 100)"
            ],
            [
              "QUOTA_STORAGE_GRACE_PCT",
              "10",
              "Soft band above the storageBytes cap, in percent: the 100% notice fires at the limit, the registry strips push only past limit × (100 + pct) / 100. Storage is a stock, so this is a one-time buffer rather than a per-period one — it exists because a downgrade or a cancelled Storage Pack otherwise flips an account from working to refused with no room to prune or buy. 0 makes it a hard cap (max 100)"
            ],
            [
              "QUOTA_STORAGE_SWEEP_ENABLED",
              "true",
              "Run the storage threshold-notice sweep. It is the ONLY path that can send an 80% / 100% notice for storageBytes: storage is measured by the registry rather than incremented, so the notifier every other quota reaches on its increment is never reached for it. false leaves storage unwarned"
            ],
            [
              "QUOTA_STORAGE_SWEEP_INTERVAL_HOURS",
              "6",
              "How often the sweep runs. Hours, not minutes: each org costs one registry read and storage only moves when something is pushed — which the push gate already governs"
            ],
            [
              "QUOTA_STORAGE_SWEEP_STARTUP_DELAY_MS",
              "120000",
              "Delay before the first sweep after boot, so a rolling restart doesn't have every replica racing for the leader lock at once"
            ],
            [
              "QUOTA_STORAGE_SWEEP_LOCK_TTL_MS",
              "120000",
              "Leader-lock TTL for the sweep — a crash-recovery window, not a run-duration cover (the lock heartbeats while the pass runs)"
            ],
            [
              "QUOTA_STORAGE_SWEEP_MAX_ORGS",
              "200",
              "Cap on orgs examined per pass, so this stays a slow background job rather than a fleet-wide loop"
            ],
            [
              "QUOTA_STORAGE_NOTICE_REMINDER_DAYS",
              "7",
              "How often a persistently-full account is re-reminded. Storage is a stock, so it has no period to dedupe notices against: each band notifies at most once per this window, a new window re-reminds, and dropping below a band clears the claim so refilling notifies promptly"
            ],
            [
              "QUOTA_RESERVE_FAIL_OPEN",
              "false",
              "When a quota reservation can't be CONFIRMED (quota service unreachable, timed out, errored, or a non-quota 429), false denies the request; true lets it through. Both emit quota_fail_closed_total / quota_fail_open_total"
            ],
            [
              "QUOTA_SERVICE_HOST",
              "quota",
              "Quota service host"
            ],
            [
              "QUOTA_STORAGE_FAIL_OPEN",
              "false",
              "What a registry push does when the storage-quota lookup itself FAILS. Default fails CLOSED — the push is refused rather than admitted unmetered. Only true admits it, trading enforcement for availability; a non-boolean value refuses startup"
            ],
            [
              "QUOTA_SERVICE_PORT",
              "3000",
              "Quota service port"
            ],
            [
              "LIMITER_MAX",
              "100",
              "Global rate limit (requests/window)"
            ],
            [
              "LIMITER_WINDOW_MS",
              "900000",
              "Global rate limit window (15 min)"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_MAX",
              "60",
              "image-registry /token: requests per window per (source IP, username) — also listed under Docker Registry"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_IP_MAX",
              "300",
              "image-registry /token: requests per window per source IP across all usernames"
            ],
            [
              "REGISTRY_TOKEN_RATE_LIMIT_WINDOW_MS",
              "60000",
              "image-registry /token rate-limit window (ms)"
            ],
            [
              "AUTH_LIMITER_MAX",
              "20",
              "Per-IP failed credential presentations (sign-in, passkey, MFA, OAuth/SSO callbacks, step-up, password reset, access-key exchange) per window; a correct one is not counted. Also the size of the separate per-IP sign-up bucket on /auth/register, which counts every attempt. See Sign-in throttling"
            ],
            [
              "AUTH_LIMITER_WINDOW_MS",
              "900000",
              "Window for AUTH_LIMITER_MAX (15 min)"
            ],
            [
              "AUTH_DISCOVERY_LIMITER_MAX",
              "60",
              "Per-IP pre-auth reads and flow starts a sign-in page makes on its own (OAuth provider list, passkey autofill challenge, SSO discovery, building an OAuth/SSO redirect) per window"
            ],
            [
              "AUTH_DISCOVERY_LIMITER_WINDOW_MS",
              "60000",
              "Window for AUTH_DISCOVERY_LIMITER_MAX (1 min)"
            ],
            [
              "ACCOUNT_SECURITY_LIMITER_MAX",
              "30",
              "Per-user authenticated writes to one's own sign-in factors and account (enrol/rename/remove a passkey or authenticator app, regenerate recovery codes, send a verification email) per window"
            ],
            [
              "ACCOUNT_SECURITY_LIMITER_WINDOW_MS",
              "900000",
              "Window for ACCOUNT_SECURITY_LIMITER_MAX (15 min)"
            ],
            [
              "MESSAGE_SEND_RATE_MAX",
              "60",
              "Per-org message send + reply limit (post-auth; complements the global per-IP limiter). Verified service principals exempt"
            ],
            [
              "MESSAGE_SEND_RATE_WINDOW_MS",
              "60000",
              "Per-org message-send window (1 min)"
            ],
            [
              "MESSAGE_ATTACHMENT_RATE_MAX",
              "30",
              "Per-org attachment-upload limit (rejected before multipart buffering)"
            ],
            [
              "MESSAGE_ATTACHMENT_RATE_WINDOW_MS",
              "60000",
              "Per-org attachment-upload window (1 min)"
            ],
            [
              "SUPPORT_ENABLED",
              "true",
              "Whether this DEPLOYMENT sells support at all. The default assumes the vendor's own deployment, where support is the product. A deployment that does not staff support must set this false — notably a self-hosted install, which has no vendor behind it and would otherwise advertise a purchasable support SKU that routes nowhere. Independent of BILLING_ENABLED by design. Disabling marks the three support_* bundles isActive: false (unpurchasable) and withdraws the assured_delivery combo, rather than removing the rows — the Marketplace dimension map is validated in both directions, so dropping them would turn a deployment switch into a catalog contract break."
            ],
            [
              "OFFERS_ENABLED",
              "true",
              "Whether this DEPLOYMENT makes expansion offers — the automated process that reads an account's usage and offers it a pack, a basket or a tier move. Its own switch, independent of BILLING_ENABLED by design, exactly like SUPPORT_ENABLED above: the state an operator most often wants is billing ON with offers OFF, and deriving this from billing would make that unreachable. The dependency runs one way — offers need billing (there is nothing to grant without a catalogue), so BILLING_ENABLED=false makes offers inert whatever this says, while billing being on does not imply offers. Read once per cycle, not at boot, so turning it off stops the next cycle without a redeploy; a default-on process that spends a campaign budget has to be stoppable in the time it takes to change a value. Switching it off leaves the usage-profile store filling and the crossover comparison rendering — history cannot be backfilled, and the comparison is arithmetic over the account's own subscription rather than solicitation — but creates no offer, mints no discount and moves no campaign budget. Per-account opt-out is separate (offersEnabled on the account root, billing:manage)."
            ],
            [
              "OFFERS_PROFILE_INTERVAL_MS",
              "86400000",
              "How often the usage-PROFILE collector runs (24 h; floor 60 s). Its rows are the one thing in the offers feature that cannot be backfilled, so this keeps running when OFFERS_ENABLED=false — the switch gates the grant, not the observation. Daily is the natural cadence because a billing period is days long; running it faster writes rows the trajectory cannot distinguish, and the unique (orgId, period) index makes the extra passes no-ops."
            ],
            [
              "OFFERS_CYCLE_INTERVAL_MS",
              "86400000",
              "How often the offer-DECISION cycle runs (24 h; floor 60 s). It does not govern how often an account hears anything — the 45-day quiet period does that — only how promptly an account that just became eligible is noticed. Running it faster makes no more offers: the decision slot is keyed on the profile PERIOD, so extra passes re-read every profile to reach the same answer. Gated on OFFERS_ENABLED && BILLING_ENABLED, re-read each tick."
            ],
            [
              "SUPPORT_PREMIUM_ENABLED",
              "true",
              "Whether the 24×7 level (support_premium) is offered. Still gated on SUPPORT_ENABLED — \"premium only, no ladder\" is the one combination with nothing coherent behind it. Operational note: premium sells a first response within 8 hours on a clock that does not stop for nights or weekends, which is a staffing rota rather than a code path. Pair it with on-call paging (ONCALL_ENABLED, off by default) so the target has a pager behind it — the per-case sweep pages two hours ahead of each deadline, and OnCallCasesBreachingUnpaged reports the combination of premium sold with no pager configured. See On-call Paging and Support."
            ],
            [
              "SUPPORT_BUSINESS_HOURS_TZ",
              "America/New_York",
              "The single IANA zone the BUSINESS CALENDAR is read in — the one platform calendar, not the tenant's. Per-tenant zones would give the same case raised at the same instant a different deadline per customer, and the staff queue could not be ordered by \"most at risk\" without computing per-tenant business time for every row. A customer who cannot live with a business calendar at all is the premium customer, which is a cleaner upsell than silently running two dozen clocks. Must be an IANA zone, never a fixed abbreviation like EST: EST is permanently UTC−5, so it would put the desk an hour out for the eight months of the year that are EDT — the same reason ASK_SCHEDULE_TIMEZONE takes an IANA zone. An unrecognised value falls back to UTC rather than throwing, because a bad timezone must not stop a case being opened. Every stored timestamp stays UTC; the zone is applied only to derive a deadline."
            ],
            [
              "SUPPORT_BUSINESS_HOURS_DAYS",
              "1,2,3,4,5",
              "Working weekdays, 0=Sunday … 6=Saturday, comma-separated. Anything that is not a weekday index is ignored. An EMPTY working week yields no deadline at all rather than looping — again, a misconfigured calendar must not fail a case open."
            ],
            [
              "SUPPORT_BUSINESS_HOURS_END_HOUR",
              "17",
              "The hour (0–23, in SUPPORT_BUSINESS_HOURS_TZ) at which a working day CLOSES. Because the published targets are stated in business DAYS (\"2 business days\", \"next business day\") this is the only hour that matters — there is no within-day clock to start. That is what makes the calendar a deadline function rather than an accumulating timer."
            ],
            [
              "SUPPORT_BUSINESS_HOURS_HOLIDAYS",
              "(empty)",
              "Non-working dates as comma-separated YYYY-MM-DD, read in SUPPORT_BUSINESS_HOURS_TZ; anything else is ignored. Deliberately an explicit operator-maintained list and NOT a holiday library: a library pulls both a dependency and a holiday POLICY that cannot be explained to a customer disputing a deadline. A case's response_due_at is computed ONCE at open against the calendar in force at that moment and frozen, so adding a holiday later never moves a promise already made."
            ],
            [
              "SUPPORT_CASE_ALLOWANCE_PER_CONTACT",
              "5",
              "FAIR-USE cases per baseline contact per window. Soft — it never refuses: crossing it raises support_cases_total{action=\"over_allowance\"}, a WARN, and an overAllowance flag on the audit row. \"We have stopped answering you\" is not a sendable message, so acting on it is a commercial conversation rather than a 403. Why it exists: the per-contact price assumes contacts proxy for case volume, which holds at ten seats and fails at a hundred, where three named contacts become an internal help desk forwarding tickets — this is the only measurement that notices. Sized between typical usage (0.5–2 cases per contact per month) and the routing pattern (3–10). Measured against contacts bought, not designated: an account that paid for five is entitled to five contacts' worth. 0 disables the check. Deliberately NOT severity-weighted — cost tracks case duration, which is not instrumented at all, and severity is self-declared, so weighting it would read as rigorous while being gameable in both directions."
            ],
            [
              "SUPPORT_CASE_ALLOWANCE_WINDOW_DAYS",
              "30",
              "The rolling window the allowance is counted over. Deliberately NOT a quota-service type: QUOTA_RESET_DAYS makes every tracked quota a 3-day period and a support allowance is monthly-shaped, so five a month would have to round to something far too loose or useless. The support_cases table is the counter — one range scan on support_case_org_created_idx, no period mismatch, nothing to drift. Counts every case in the window including closed and soft-deleted ones, because the question is how much support was consumed; excluding closed cases would make the allowance evadable by closing promptly, which is the opposite of the behaviour to discourage."
            ],
            [
              "SUPPORT_ENTITLEMENT_TIMEOUT_MS",
              "3000",
              "Timeout for the message service's support-entitlement read from platform (GET /internal/support/entitlement/:orgId). Bounded so a hung platform cannot wedge a support send behind it; on timeout the send still succeeds and only the CASE RECORD is skipped."
            ],
            [
              "SUPPORT_INCIDENT_TIMEOUT_MS",
              "3000",
              "How long the message service waits on billing's atomic \"consume one incident\" before giving up. Reached only on the RARE path — an org with no contact seat trying to open a case — so an ordinary support send never touches it. It fails closed: unlike every other support read, a timeout here means NO case, because spending an incident is a purchase decision rather than a promise and assuming one was available would open a case the customer was never entitled to. The support MESSAGE still lands either way."
            ],
            [
              "SUPPORT_ENTITLEMENT_CACHE_TTL_SECONDS",
              "900",
              "How long a last-known-good support entitlement stays usable as a FALLBACK. Not a read-through cache — a healthy platform is consulted on every send, so buying or cancelling support takes effect immediately. This bounds only how long a platform OUTAGE can keep honouring a stale answer; past it, a support send creates no case (see SupportEntitlementDegraded)."
            ],
            [
              "MESSAGE_THUMBNAIL_MAX_DIM",
              "320",
              "Long-edge (px) of generated image thumbnails (pure-JS jimp; served via ?thumb=1, falls back to the original)"
            ],
            [
              "LIMITER_MULT_DEVELOPER",
              "1",
              "Developer-tier rate-limit multiplier (budget = LIMITER_MAX × mult)"
            ],
            [
              "LIMITER_MULT_PRO",
              "10",
              "Pro-tier rate-limit multiplier"
            ],
            [
              "LIMITER_MULT_TEAM",
              "25",
              "Team-tier rate-limit multiplier"
            ],
            [
              "LIMITER_MULT_BUSINESS",
              "35",
              "Business-tier rate-limit multiplier"
            ],
            [
              "LIMITER_MULT_ENTERPRISE",
              "50",
              "Enterprise-tier rate-limit multiplier"
            ],
            [
              "LIMITER_MULT_UNLIMITED",
              "100",
              "Unlimited-tier rate-limit multiplier (billing-disabled default tier)"
            ],
            [
              "ASK_RATE_LIMIT_PER_MIN",
              "30",
              "Per-org ceiling on the Ask agent's routes. These run an LLM per request, so the cap is about model spend and latency, not abuse"
            ],
            [
              "ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN",
              "20",
              "Per-USER ceiling (min 1) on POST /ask-agent/draft-outcome. The route sits outside the per-org ASK_RATE_LIMIT_PER_MIN and the apiCalls quota (an outcome is not an Ask), and each outcome must redeem the single-use draft id its generation issued; this cap bounds what is left. The limiter key stays inside the Ask service; the forwarded count is anonymous."
            ],
            [
              "ASK_HTTP_MAX_RESPONSE_BYTES",
              "4194304 (4 MiB)",
              "Largest response body the Ask agent accepts from a service it calls (pipeline, plugin, compliance, quota). A larger body is refused rather than buffered, so one oversized reply can't exhaust the Ask pod's memory."
            ],
            [
              "ASK_DOCS_DIR",
              "<cwd>/docs",
              "Directory the Ask service indexes as its answer corpus. The default follows the process's working directory, so a container that does not ship docs/ indexes nothing and answers from no sources"
            ],
            [
              "PIPELINE_GENERATE_RATE_LIMIT_PER_MIN",
              "20",
              "Per-org ceiling on AI pipeline generation (POST /pipelines/generate)"
            ],
            [
              "PLUGIN_GENERATE_RATE_LIMIT_PER_MIN",
              "20",
              "Per-org ceiling on AI plugin generation. POST /plugins/generate and /generate/stream share ONE limiter instance, so this is the combined allowance across both, not per route"
            ]
          ]
        },
        {
          "type": "note",
          "content": "SCIM paging, the member cap and the SCIM rate limit are env-tunable (rows below). They live in platform/src/constants/scim.ts, which reads them through api-core's envInt via the lib/* subpath rather than the barrel — that module is deliberately dependency-free so the response helper, the scope gate and the routes can all share it without dragging the config/model graph into a middleware. The schema URNs and the application/scim+json media type stay hard constants: those are the PROTOCOL, and a deployment that varies them is not speaking SCIM."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "SCIM_RATE_LIMIT_MAX",
              "600",
              "Per-ORG request ceiling on the whole /scim/v2/* surface, in its own bucket so one tenant's IdP cannot starve the general per-org limiter. Raise it for an initial import from a large directory (Okta/Entra push a few requests per second during a full sync) and lower it for steady-state delta syncs"
            ],
            [
              "SCIM_RATE_LIMIT_WINDOW_MS",
              "60000",
              "Window for the above (min 1000)"
            ],
            [
              "SCIM_DEFAULT_COUNT",
              "100",
              "SCIM page size when the client does not send count"
            ],
            [
              "SCIM_MAX_COUNT",
              "200",
              "Ceiling when a client asks for more. The right value is a function of directory size and pod memory — an unbounded count would let one request materialize an entire directory"
            ],
            [
              "SCIM_MAX_MEMBERS_PER_REQUEST",
              "500",
              "Most members one Groups write may carry. Okta and Entra both page well below this; each member costs a Role reconciliation"
            ],
            [
              "IMPERSONATION_SESSION_TTL_MS",
              "900000 (15 min)",
              "How long an issued impersonation session token lives. A policy knob: an org under a strict access-review regime wants minutes. Floored at 60000 — a window shorter than the sign-in it authorizes is unusable"
            ],
            [
              "IMPERSONATION_REQUEST_TTL_MS",
              "3600000 (1 h)",
              "How long an impersonation approval (or pending request) stays redeemable. Floored at 60000"
            ],
            [
              "IMPERSONATION_REAPER_INTERVAL_MS",
              "300000 (5 min)",
              "How often platform marks lapsed pending or approved impersonation requests expired. Keep it well under IMPERSONATION_REQUEST_TTL_MS. Floored at 1000"
            ],
            [
              "SCIM_DOCUMENTATION_URL",
              "https://docs.pipeline-builder.io/docs/authentication.html",
              "The documentationUri served in the SCIM ServiceProviderConfig — the first document an IdP fetches. Override it for an air-gapped install that republishes the docs internally"
            ]
          ]
        },
        {
          "type": "note",
          "content": "These are not the caps a new org gets. The platform service is the sole authority for org lifecycle: it seeds each org's stored limits from its tier (see PLAN_TIERS below) at creation time, and enforcement reserves against those stored values. The QUOTA_DEFAULT_* values govern only the fallback read for an org that has no document yet — so the dashboard renders something instead of erroring. Changing them does not raise or lower any real org's limit."
        },
        {
          "type": "text",
          "content": "Tier presets ship in @pipeline-builder/api-core (PLAN_TIERS in plan-tiers.ts):"
        },
        {
          "type": "table",
          "headers": [
            "Tier",
            "plugins",
            "pipelines",
            "apiCalls",
            "automationCalls",
            "aiCalls",
            "listings",
            "seats"
          ],
          "rows": [
            [
              "developer",
              "10",
              "2",
              "25,000",
              "30,000",
              "20",
              "3",
              "1"
            ],
            [
              "pro",
              "25",
              "5",
              "100,000",
              "60,000",
              "200",
              "10",
              "1"
            ],
            [
              "team",
              "50",
              "10",
              "300,000",
              "110,000",
              "600",
              "25",
              "3"
            ],
            [
              "business",
              "100",
              "20",
              "800,000",
              "210,000",
              "1,600",
              "50",
              "8"
            ],
            [
              "enterprise",
              "150",
              "30",
              "1,500,000",
              "310,000",
              "3,000",
              "100",
              "15"
            ],
            [
              "unlimited",
              "-1",
              "-1",
              "-1",
              "-1",
              "-1",
              "-1",
              "-1"
            ]
          ]
        },
        {
          "type": "text",
          "content": "automationCalls is the metered-API budget of non-interactive credentials — org service accounts (platform-automation, pipeline-register, reporting-ingest and registry-push keys) and personal access keys: a request authenticated by one spends automationCalls instead of apiCalls, so pipelines and CI scripts can't exhaust the console for the org's people. The defaults come from an itemized per-run count — 12 plugin lookups + synth + runtime check + security-report upload + registry register + ~12 ingest batches = 28 calls per run, × 24 runs/day × the 3-day period = 2,016 per active pipeline, × (4 × the tier's pipelines) active pipelines, + 4,320 ingest heartbeats per org, × 1.25 headroom, rounded up to 10,000 (automationCallsFor in plan-tiers.ts; API Quotas → Automation calls). The cap is soft by QUOTA_AUTOMATION_GRACE_PCT. The limits are per period: lengthening QUOTA_RESET_DAYS should scale PLAN_TIER_<TIER>_AUTOMATION_CALLS by the same factor."
        },
        {
          "type": "text",
          "content": "Any preset can be overridden per-environment via PLAN_TIER_<DEVELOPER|PRO|TEAM|BUSINESS|ENTERPRISE|UNLIMITED>_<LIMIT> (e.g. PLAN_TIER_TEAM_SEATS=20, PLAN_TIER_PRO_LISTINGS=15), and DEFAULT_PLAN_TIER sets the tier assigned to newly created orgs (developer by default). cpuCredits is vCPU-minutes of plugin-build compute per month, derived from the tier's plugins cap rather than guessed (plugins x 10 builds a month at a flat 30 wall-minutes and 1.5 vCPU, so credits = builds x 45: 4,500 / 11,250 / 22,500 / 45,000 / 67,500). It is the first dimension with genuine per-unit marginal cost — every other quota is a rate limit protecting shared infrastructure, this one is compute the platform pays for — and the only flow on a window other than QUOTA_RESET_DAYS. seats is a tier limit, not a tracked counter — it is enforced live at invite time against active org membership. supportContacts works the same way but is enforced at designation time, and its base is 0 on every tier (-1 on unlimited): support is an add-on at every tier and included in none, so an org with no support bundle has no contacts and cannot open a case — the support paywall is a quota check, not a feature flag."
        },
        {
          "type": "text",
          "content": "unlimited tier. Every limit is -1 (uncapped) and every gated feature is on. It is the automatic default when billing is disabled (BILLING_ENABLED=false) — DEFAULT_PLAN_TIER is ignored in that case and new orgs get unlimited. When billing is enabled it is never displayed, selectable, or purchasable (excluded from the plans list and tier pickers), and DEFAULT_PLAN_TIER must name a standard tier (developer, pro, team, business or enterprise): any other value, unlimited included, makes the quota service refuse to start. Its label is overridable via PLAN_TIER_UNLIMITED_LABEL (default Unlimited)."
        },
        {
          "type": "text",
          "content": "Quota counters roll over on a period that is per type. Every flow quota but one shares QUOTA_RESET_DAYS (default 3), read by both the quota service (which resets counters) and platform (which seeds a new org's counters); cpuCredits rolls on QUOTA_CPU_CREDITS_PERIOD_DAYS (default 30). Ask for a type's own window with quotaPeriodDays(type) rather than reading the global constant — the two differ by a factor of ten, and a forecast or a \"resets in N days\" line against the wrong one is simply wrong. Stocks (storageBytes and the resource counts) have no period at all; check quotaAccrual(type) before using one."
        },
        {
          "type": "text",
          "content": "The rollover is lazy — there is no scheduler or cron job. Each org's counter carries its own resetAt, and the period is evaluated at the moment it is used: a read reports an expired counter as 0, and the next increment zeroes it and sets the new resetAt in the same atomic update. So nothing resets at a fixed hour, every org rolls over on the anniversary of its own last reset, and an idle org's stored used stays stale until something touches it — which is correct, because both the read and the enforcement path already treat an expired counter as empty."
        },
        {
          "type": "text",
          "content": "Only usage.<type>.used is reset. A limit is never changed by a rollover, and a tier change does not reset usage — POST /quotas/:orgId/reset (system admin, step-up) is the only way to clear a counter early."
        },
        {
          "type": "text",
          "content": "Per-call increments to /quotas/:orgId/increment cap amount at 1000 — bounds the per-request blast radius from a buggy or malicious caller."
        }
      ]
    },
    {
      "id": "plugin-ecosystem",
      "title": "Plugin Ecosystem",
      "blocks": [
        {
          "type": "text",
          "content": "Feature flags and kill switches for the plugin ecosystem (kill switches). Read by the plugin service; set in .env (k8s: the app-env ConfigMap)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PUBLIC_DIRECTORY_ENABLED",
              "true",
              "Public, searchable plugin directory (/plugins, /api/public/plugins*). Needs ECOSYSTEM_PUBLIC_READER_PASSWORD. Off → both return 404"
            ],
            [
              "PLUGIN_PUBLISHING_ENABLED",
              "false in the shipped .env.example files; unset → on when billing is on (hosted), off when it is off (self-hosted)",
              "Tenant orgs may submit publish requests. Every listing and version is still approved by the system org's Ecosystem Managers. Off → tenant requests answer 403 PLUGIN_PUBLISHING_DISABLED; existing listings still resolve. The system org's Official catalog is never affected. The hosted hub sets it true"
            ],
            [
              "PLUGIN_REVIEWS_ENABLED",
              "true",
              "Ratings and reviews. Off → read-only"
            ],
            [
              "ANONYMOUS_SUBMISSIONS_ENABLED",
              "false",
              "Not-logged-in plugin submissions (quarantine → isolated build → moderation). Stays unavailable without outbound email (magic-link verification)"
            ],
            [
              "SUBMISSION_POW_SECRET",
              "CHANGE_ME (generated by gen-env-secrets.sh)",
              "HMAC key that signs the self-hosted proof-of-work challenges (GET /api/public/plugin-submissions/challenge). Required while ANONYMOUS_SUBMISSIONS_ENABLED=true — the service fails closed without it. k8s: lands in app-secrets"
            ],
            [
              "SUBMISSION_POW_DIFFICULTY",
              "20",
              "Leading zero bits a PoW solution must have (20 ≈ 1M SHA-256 hashes, about a second in a browser Web Worker). Raise during a flood"
            ],
            [
              "SUBMISSION_EMAIL_HASH_SECRET",
              "CHANGE_ME (generated)",
              "HMAC key the submitter's normalized email is hashed under (email_hash: per-email rate limit, update ownership, claim matching). Rotating it orphans existing submissions' ownership. k8s: app-secrets"
            ],
            [
              "SUBMISSION_BUILD_TIMEOUT_SECONDS",
              "900",
              "Wall-clock cap on one quarantine build on the isolated buildkitd"
            ],
            [
              "SUBMISSION_MAX_ZIP_BYTES",
              "52428800 (50 MiB)",
              "Largest accepted submission zip. nginx caps the POST body at 50m on /api/public/plugin-submissions and /inspect — keep the two in step"
            ],
            [
              "SUBMISSION_EXTRACT_DIR",
              "<os tmpdir>/pb-submission-extract",
              "Scratch directory the plugin service unpacks submission zips into for inspection (bounded, cleaned per submission)"
            ],
            [
              "SUBMISSION_MAX_CONCURRENT_EXTRACTS",
              "2",
              "How many submission zips may be extracted at once (1–64) — bounds the disk/CPU an anonymous flood can claim"
            ],
            [
              "S3_BUCKET (plugin service)",
              "plugins",
              "Object-storage bucket every plugin build context is stored in. The message service reads the same variable for its attachment bucket (default message-attachments), so set it per service"
            ],
            [
              "PLUGIN_QUARANTINE_BUCKET",
              "plugin-quarantine",
              "Object-storage bucket submission zips wait in (submissions/<id>.zip). Created by the bootstrap Job with a 30-day expiry; the plugin service's own bucket-scoped object-store user (PLUGIN_S3_*) is granted it"
            ],
            [
              "PLUGIN_QUARANTINE_BUILDKIT_ADDR",
              "tcp://buildkitd-quarantine:1234 (docker) / tcp://plugin-quarantine-builder:1234 (k8s)",
              "The isolated buildkitd quarantine builds run on: no credentials, its own network/NodePool, egress to package mirrors + the registry only. No fallback to the tenant BUILDKIT_HOST — unset means submissions fail closed"
            ],
            [
              "OFFICIAL_AUTO_APPROVAL_ENABLED",
              "true",
              "The seeded rule that auto-approves routine, gate-green patch/minor updates of existing Official listings submitted by the catalog loader. Off → every Official update waits for two-person approval"
            ],
            [
              "PUBLISHER_TERMS_VERSION",
              "2026-09-21",
              "The publisher terms version in force. Bumping it makes every publisher re-accept before its next request (PUBLISHER_TERMS_REQUIRED); existing listings are unaffected"
            ],
            [
              "PUBLISH_PLATFORM",
              "linux/amd64",
              "The platform a plugin BASE image is built and published for. Set it to linux/arm64 on an arm fleet; a mismatch surfaces late, as a plugin image that builds and then refuses to run on the node that pulls it"
            ],
            [
              "ECOSYSTEM_BOOTSTRAP_WINDOW_HOURS",
              "24",
              "How long the one-time bootstrap exception stays open after the first Official request of an empty instance, so the initial catalog load (whose builds finish in parallel) is approved automatically. It closes for good when it elapses or when any manager decides a request"
            ],
            [
              "ECOSYSTEM_VULN_GATE_MAX_FINDINGS",
              "0",
              "The vulnerability gate a version must pass to be requested (and an anonymous submission to reach moderation): at most this many fixable findings at or above PLUGIN_VULN_FAIL_ON (default Critical) (grype reports a fixed version) in its scan. Unfixable findings are shown but don't block"
            ],
            [
              "REVIEW_WRITE_RATE_LIMIT_PER_MIN",
              "30",
              "Plugin review writes per minute, per user"
            ],
            [
              "REVIEW_ORG_WRITE_RATE_LIMIT_PER_MIN",
              "120",
              "Plugin review writes per minute, per org"
            ],
            [
              "REVIEW_IP_DAILY_LIMIT",
              "20",
              "Plugin review writes per day, per source IP"
            ],
            [
              "REVIEW_ORG_DAILY_LIMIT",
              "20",
              "Reviews one org may post per day"
            ],
            [
              "REVIEW_AUTO_HOLD_REPORTS",
              "3",
              "Distinct abuse reports that automatically hold a review for moderation. Reports from the listing owner's own org never count"
            ],
            [
              "ECOSYSTEM_NOTIFY_INTERVAL_MS",
              "60000",
              "How often (ms, at least 1000) queued ecosystem notices are flushed to the notification relay"
            ],
            [
              "ECOSYSTEM_NOTIFY_BATCH",
              "200",
              "Queued notice rows claimed per flush (1–5000)"
            ],
            [
              "ECOSYSTEM_NOTIFY_MAX_ATTEMPTS",
              "8",
              "Send attempts (1–50) before a queued notice is dropped"
            ],
            [
              "ECOSYSTEM_STATS_INTERVAL_MS",
              "900000",
              "Interval (ms, at least 60000) of the public directory stats recompute"
            ],
            [
              "ECOSYSTEM_MAINTENANCE_INTERVAL_MS",
              "900000",
              "Interval (ms, at least 60000) of the ecosystem upkeep pass (Verified grace, re-sign jobs)"
            ],
            [
              "ECOSYSTEM_EXECUTION_INTERVAL_MS",
              "30000",
              "Sweep interval (ms, at least 5000) for approved publish requests due a retry"
            ],
            [
              "ECOSYSTEM_METRICS_INTERVAL_MS",
              "60000",
              "Ecosystem gauge sampling interval (ms, at least 5000)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Public directory API tuning (plugin service; all optional):"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PUBLIC_DIRECTORY_RATE_LIMIT_PER_MIN",
              "120",
              "Requests per minute per trusted client IP on /api/public/*. The frontend's server-rendered directory pages call the API from the frontend server, so they share that server's bucket; CDN caching of the pages absorbs most of it. Raise it for a busy self-hosted directory without a CDN"
            ],
            [
              "PUBLIC_DIRECTORY_POOL_SIZE",
              "4",
              "Connections per plugin replica in the view-only reader pool. Keep it below pgbouncer's per-user cap for ecosystem_public_reader (5)"
            ],
            [
              "PUBLIC_DIRECTORY_QUERY_TIMEOUT_MS",
              "5000",
              "Client-side bound on one directory query (pgbouncer's transaction mode can't carry statement_timeout)"
            ],
            [
              "PUBLIC_DIRECTORY_IDLE_TIMEOUT_MS",
              "30000",
              "Idle timeout (ms) of a connection in the view-only reader pool"
            ]
          ]
        }
      ]
    },
    {
      "id": "service-discovery",
      "title": "Service Discovery",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_SERVICE_HOST",
              "plugin",
              "Plugin service hostname"
            ],
            [
              "PLUGIN_SERVICE_PORT",
              "3000",
              "Plugin service port"
            ],
            [
              "PIPELINE_SERVICE_HOST",
              "pipeline",
              "Pipeline service hostname"
            ],
            [
              "PIPELINE_SERVICE_PORT",
              "3000",
              "Pipeline service port"
            ],
            [
              "MESSAGE_SERVICE_HOST",
              "message",
              "Message service hostname"
            ],
            [
              "MESSAGE_ENABLED",
              "true",
              "Whether platform dispatches to the message service at all. Opt-OUT (only the literal false disables it), so a deployment that never configures messaging still attempts delivery"
            ],
            [
              "MESSAGE_SERVICE_PORT",
              "3000",
              "Message service port"
            ],
            [
              "PLATFORM_SERVICE_HOST",
              "platform",
              "Platform service hostname (compliance → email delivery; every service → the access-key exchange)"
            ],
            [
              "PLATFORM_SERVICE_PORT",
              "3000",
              "Platform service port"
            ],
            [
              "API_KEY_EXCHANGE_TIMEOUT_MS",
              "3000",
              "Per-request timeout when a service trades an opaque access key for a short-lived token. A timeout answers 503 (never a pass) and increments api_key_exchange_failures_total{reason=\"unavailable\"}"
            ],
            [
              "API_KEY_EXCHANGE_CACHE_MAX",
              "1000",
              "Access-key → token exchanges cached per process (at least 1)"
            ],
            [
              "API_KEY_EXCHANGE_NEGATIVE_TTL_MS",
              "30000",
              "How long (ms) a REJECTED access key is remembered, so a bad key in a loop does not hit platform on every request. 0 disables"
            ],
            [
              "COMPLIANCE_SERVICE_HOST",
              "compliance",
              "Compliance service hostname (also billing → compliance entitlement sync)"
            ],
            [
              "COMPLIANCE_SERVICE_PORT",
              "3000",
              "Compliance service port"
            ],
            [
              "BILLING_SERVICE_HOST",
              "billing",
              "Billing service hostname"
            ],
            [
              "BILLING_SERVICE_PORT",
              "3000",
              "Billing service port"
            ],
            [
              "QUOTA_SERVICE_HOST",
              "quota",
              "Quota service hostname"
            ],
            [
              "QUOTA_SERVICE_PORT",
              "3000",
              "Quota service port"
            ],
            [
              "IMAGE_REGISTRY_SERVICE_HOST",
              "image-registry",
              "image-registry API hostname — the plugin worker asks it to sign pushed images (POST /internal/plugin-signatures). Not the registry itself (IMAGE_REGISTRY_HOST)."
            ],
            [
              "IMAGE_REGISTRY_SERVICE_PORT",
              "3000",
              "image-registry API port"
            ],
            [
              "REPORTING_SERVICE_HOST",
              "reporting",
              "Reporting service hostname"
            ],
            [
              "REPORTING_SERVICE_PORT",
              "3000",
              "Reporting service port"
            ],
            [
              "OPS_CENTER_SERVICE_HOST",
              "ops-center",
              "ops-center hostname (platform: the cascade outbox's org-purge leg)"
            ],
            [
              "OPS_CENTER_SERVICE_PORT",
              "3000",
              "ops-center port"
            ],
            [
              "ASK_AGENT_SERVICE_HOST",
              "in-cluster FQDN",
              "Where nginx proxies /api/ask-agent. Unlike the pairs above — which the api-core service clients read so one service can call another — nothing in the fleet calls Ask: the browser reaches it through nginx. So nginx is its only caller, and these are honoured there, rendered by pb_nginx_config into the upstream pb_ask_agent block nginx.conf includes. Unset = the address that used to be hard-coded, so leaving it alone changes nothing. Kubernetes targets only; on docker the host is the compose service name, fixed by the compose file."
            ],
            [
              "ASK_AGENT_SERVICE_PORT",
              "3000",
              "Port for the above. Rejected at deploy time if not numeric; a host that is not a bare hostname is rejected too, since both are rendered into nginx config."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Every <NAME>_SERVICE_HOST / <NAME>_SERVICE_PORT pair follows the same rule: the host defaults to the service name and the port to 3000. The pairs are consumer-side discovery — read by whichever service calls that one, through the api-core clients. A service does not read its own pair; it listens on PORT. ASK_* is the one exception, and the row above says why."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "GITHUB_API_BASE_URL",
              "https://api.github.com",
              "GitHub API base for repository analysis (point at a GitHub Enterprise Server /api/v3)"
            ],
            [
              "BITBUCKET_API_BASE_URL",
              "https://api.bitbucket.org/2.0",
              "Bitbucket API base for repository analysis"
            ],
            [
              "GITLAB_API_BASE_URL",
              "https://gitlab.com/api/v4",
              "GitLab API base for repository analysis (point at a self-managed GitLab). The analyzed repository URL is request data, so the host is never taken from it"
            ],
            [
              "PIPELINE_GIT_HTTP_TIMEOUT_MS",
              "5000",
              "Per-attempt timeout (ms, at least 500) of one Git provider API call from the pipeline service"
            ],
            [
              "PIPELINE_GIT_HTTP_RETRIES",
              "2",
              "Extra attempts (0–5) on a network error, timeout or 5xx from a Git provider"
            ]
          ]
        }
      ]
    },
    {
      "id": "messaging-attachments",
      "title": "Messaging & Attachments",
      "blocks": [
        {
          "type": "text",
          "content": "The message service backs in-app messaging: system announcements (broadcast to every org), org-to-org conversations, support threads, and per-user direct messages (a conversation targeted at a single user within the recipient org via recipientUserId — only that user, plus the sender org and system org, can see it). Messages may carry file/image attachments, stored in S3-compatible object storage (RustFS by default)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "SUPPORT_ALIASES",
              "support@pipeline-builder,help@pipeline-builder",
              "Comma-separated support inbox aliases. Any of them resolves to the system support org on send; the compose recipient picker lists all of them as suggestions (the first is the primary, prefilled default)."
            ],
            [
              "S3_ENDPOINT",
              "http://rustfs:9000",
              "S3-compatible endpoint for attachment storage. Empty ⇒ default AWS S3 (no custom endpoint)."
            ],
            [
              "S3_BUCKET",
              "message-attachments",
              "Bucket for attachment blobs (auto-created on first upload). The plugin service reads the same variable for its build-context bucket (default plugins)."
            ],
            [
              "S3_REGION",
              "us-east-1",
              "S3 region."
            ],
            [
              "S3_ACCESS_KEY_ID",
              "message-svc",
              "Required, no code default. Per-service, bucket-scoped access key (created by the bootstrap Job — not the object store's root creds). A service that touches object storage without it fails on first use instead of falling back to a default login."
            ],
            [
              "S3_SECRET_ACCESS_KEY",
              "message-svc-secret",
              "Required, no code default. Secret key. Change for any real deployment."
            ],
            [
              "S3_FORCE_PATH_STYLE",
              "true",
              "Path-style addressing (required by RustFS; harmless for real S3)."
            ],
            [
              "MESSAGE_ATTACHMENT_MAX_MB",
              "10",
              "Max attachment size (MiB). Uploads over this are rejected 413."
            ],
            [
              "MESSAGE_ATTACHMENT_PENDING_TTL_HOURS",
              "24",
              "Age after which a pending attachment (uploaded but never linked to a message) is reaped with its blob by the retention sweep. Minimum 1."
            ],
            [
              "MESSAGE_NOTIFICATION_RETENTION_DAYS",
              "365",
              "Age after which a SYSTEM notification (written by /internal/notify — report delivery, dunning, downgrade, quota and compliance notices) is hard-deleted by the retention sweep. Conversations, support cases and notifications someone replied to are never aged out. Minimum 7."
            ],
            [
              "MESSAGE_ATTACHMENT_DELETE_ATTEMPTS",
              "3",
              "Attempts (1–10) at an attachment bulk delete from object storage"
            ],
            [
              "MESSAGE_ATTACHMENT_DELETE_RETRY_DELAY_MS",
              "250",
              "Backoff base (ms, 0–10000) between those attempts"
            ],
            [
              "MESSAGE_SUPPORT_EXPORT_MAX_CASES",
              "5000",
              "Most support cases in one CSV export (1–50000)"
            ],
            [
              "SUPPORT_INCIDENT_CONSUME_ATTEMPTS",
              "3",
              "Attempts (1–10) the message service makes to consume one support incident event"
            ]
          ]
        },
        {
          "type": "note",
          "content": "The object store backs more than attachments now: the container registry (S3 storage driver), Loki (log chunks + index), and Thanos (Prometheus long-term blocks) each use their own bucket + a per-service, bucket-scoped key (registry-svc / loki-svc / thanos-svc), all created by the rustfs-init bootstrap Job. See Deploy Operations → Object storage (RustFS) for the bucket table + HA topology (distributed StatefulSet on EKS, single-node on ec2/minikube/docker)."
        },
        {
          "type": "text",
          "content": "Attachments are validated against a MIME allow-list (common images + documents; no executables/scripts/HTML). Downloads are auth-gated and inherit the parent message's visibility, so a per-user targeted message's attachment stays private to its target. Blobs are reclaimed when a message is hard-purged by the retention sweep."
        }
      ]
    },
    {
      "id": "compliance",
      "title": "Compliance",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "COMPLIANCE_BYPASS",
              "false",
              "Bypass compliance checks when service is unavailable (dev/DR only)"
            ],
            [
              "COMPLIANCE_ENABLED",
              "true",
              "Enable compliance enforcement"
            ],
            [
              "SCAN_SCHEDULER_INTERVAL_MS",
              "60000",
              "Compliance scan scheduler interval (ms, at least 1000)"
            ],
            [
              "SCAN_LOCK_TTL_MS",
              "120000",
              "Scan scheduler cross-pod leader-lock TTL (ms, at least 1000); only one replica sweeps per tick"
            ],
            [
              "COMPLIANCE_SCAN_SWEEP_BATCH_SIZE",
              "10",
              "Scans and schedules picked up per scheduler tick (1–1000)"
            ],
            [
              "COMPLIANCE_SCAN_STALE_TIMEOUT_MS",
              "7200000",
              "Mark a scan failed once it has been running this long (min 60000)"
            ],
            [
              "DIGEST_SCHEDULER_INTERVAL_MS",
              "3600000",
              "How often the notification digest scheduler checks for due daily/weekly digests (ms, at least 1000)"
            ],
            [
              "DIGEST_LOCK_TTL_MS",
              "120000",
              "Digest scheduler cross-pod leader-lock TTL (ms, at least 1000)"
            ],
            [
              "COMPLIANCE_DIGEST_PAGE_SIZE",
              "500",
              "Notifications in one digest (1–10000)"
            ],
            [
              "COMPLIANCE_DIGEST_MAX_PAGES_PER_FLUSH",
              "20",
              "Digests sent per org per flush (at least 1); the rest wait for the next flush"
            ]
          ]
        }
      ]
    },
    {
      "id": "email",
      "title": "Email",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "EMAIL_ENABLED",
              "false",
              "Enable email sending"
            ],
            [
              "EMAIL_FROM",
              "noreply@example.com",
              "Sender address"
            ],
            [
              "EMAIL_FROM_NAME",
              "Platform (deploys set pipeline-builder)",
              "Sender display name"
            ],
            [
              "EMAIL_PROVIDER",
              "smtp",
              "smtp or ses (any case); any other value refuses startup"
            ],
            [
              "EMAIL_SEND_TIMEOUT_MS",
              "10000",
              "Upper bound per send phase — SES connect/request, SMTP connect/greeting (socket idle is 1.5×). Sends are awaited inline on request paths; a timed-out send returns false and counts platform_email_send_total{outcome=\"failure\"}"
            ],
            [
              "SMTP_HOST",
              "localhost",
              "SMTP host"
            ],
            [
              "SMTP_PORT",
              "587",
              "SMTP port"
            ],
            [
              "SMTP_SECURE",
              "false",
              "Use TLS"
            ],
            [
              "SMTP_USER",
              "—",
              "SMTP username"
            ],
            [
              "SMTP_PASS",
              "—",
              "SMTP password"
            ]
          ]
        },
        {
          "type": "text",
          "content": "For AWS SES: set EMAIL_PROVIDER=ses with SES_REGION (and SES_CONFIGURATION_SET for bounce tracking). On the AWS targets leave SES_ACCESS_KEY_ID / SES_SECRET_ACCESS_KEY blank so the instance role or Pod Identity signs; set them only for static-credential SES elsewhere. See Notifications → SES on the AWS targets."
        }
      ]
    },
    {
      "id": "billing",
      "title": "Billing",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BILLING_ENABLED",
              "true",
              "Enable billing (opt-out — on unless set to false). When false, new orgs default to the uncapped unlimited tier and no plans/tiers are offered; when true, unlimited is hidden and orgs get DEFAULT_PLAN_TIER (default developer; matched case-insensitively, and a value that is not a standard tier refuses startup)."
            ],
            [
              "BILLING_SUPPORT_FLOOR_ENABLED",
              "true",
              "Whether support carries a seat-derived size floor on top of its per-contact price. false leaves support priced purely per contact — the fixed model. Why it exists: per-contact pricing assumes contacts proxy for case volume, which holds at ten seats and fails at a hundred, where three named contacts become an internal help desk forwarding tickets. A 100-person org holding 3 contacts and 1 premium upgrade pays $159.96/mo and generates a 100-person org's case volume, so the per-contact price buys the interface rather than the load. The floor is applied as contacts > 0 ? max(contactsPrice, floor × (1 − volume%)) : 0 — never charged to an org holding no support, and the volume discount carries through so the ramp cannot silently annihilate a credit the customer earned."
            ],
            [
              "BILLING_SUPPORT_FLOOR_PER_SEAT_CENTS",
              "499",
              "Cents per billable seat per month. Calibrated to PARTIAL cost recovery, not full: a 100-person org generating ~20 cases/month costs roughly $2,000 to serve and cannot be charged that against a $79 plan, so $425 recovers ~12% with plan revenue carrying the rest. The monthly figure is rounded up to the whole dollar after the level weight, so the number quoted is one a customer can reproduce."
            ],
            [
              "BILLING_SUPPORT_FLOOR_FREE_SEATS",
              "15",
              "Seats excluded before the ramp starts, so the floor is max(0, seats − this) × rate. Defaults to the enterprise tier's own seat base, which makes it a purchase boundary rather than an arbitrary number: seats beyond it can only exist if the account bought seat packs past the top tier, so the floor only ever reaches orgs that already paid to grow. It also makes the ramp continuous — at exactly this many seats the floor is $0, so there is no seat count at which the price jumps. That matters because seats pools at the account root: a hard threshold would be stepped over for free by splitting into a second account. In practice the floor starts binding at 27 seats for a three-contact account."
            ],
            [
              "BILLING_SUPPORT_FLOOR_WEIGHT_STANDARD",
              "100",
              "Percent multiplier on the floor while the account's baseline is Standard Support."
            ],
            [
              "BILLING_SUPPORT_FLOOR_WEIGHT_PRIORITY",
              "150",
              "Percent multiplier while the baseline is Priority Support."
            ],
            [
              "BILLING_SUPPORT_FLOOR_WEIGHT_PREMIUM",
              "250",
              "Percent multiplier once the account holds any premium upgrade. The floor would otherwise ignore which level is held — a 100-seat standard customer and a 100-seat premium customer facing the same $425 despite very different cost to serve, and it binds for both since 3 contacts plus an upgrade is only $159.96. One upgrade is enough to trigger it: the weight pays for the out-of-hours rota the account can call on, and that rota exists whether one person or ten may reach it. Weighting also closes most of the cheap-24×7 gap — one baseline contact plus one upgrade is $119.98 at any size, and at 25 seats the premium-weighted floor overtakes it."
            ],
            [
              "BILLING_PROVIDER",
              "stub",
              "stub, aws-marketplace, or stripe; any other value refuses startup. Read by billing (which provider it charges through) and platform: on aws-marketplace signup provisions no subscription, since entitlements come from AWS"
            ],
            [
              "BILLING_SERVICE_HOST",
              "billing",
              "Service hostname"
            ],
            [
              "BILLING_SERVICE_PORT",
              "3000",
              "Service port"
            ],
            [
              "BILLING_LIFECYCLE_CHECK_INTERVAL_MS",
              "3600000",
              "Subscription lifecycle check interval (1 hour)"
            ],
            [
              "BILLING_USAGE_FALLBACK_DAYS",
              "30",
              "Usage-rollup period for an org with no active subscription (free / unsubscribed): the window spans this many days either side of now, so usage still shows against the tier caps"
            ],
            [
              "PAYMENT_GRACE_PERIOD_DAYS",
              "7",
              "Grace period for overdue payments"
            ],
            [
              "RENEWAL_REMINDER_DAYS",
              "7",
              "Days before expiry to send renewal reminder"
            ],
            [
              "BILLING_BUNDLES_ENABLED",
              "true",
              "Master switch for purchasable add-on bundles — set false to hide the add-on catalog"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plan pricing (BILLING_PLAN_{TIER}_MONTHLY / BILLING_PLAN_{TIER}_ANNUAL, where {TIER} is DEVELOPER, PRO, TEAM, BUSINESS, or ENTERPRISE) is in cents. Defaults: Developer free, Pro $39/mo ($390/yr), Team $79/mo ($790/yr), Business $249/mo ($2,490/yr), Enterprise $899/mo ($8,990/yr). Per-plan _NAME (display name), _DESCRIPTION (string), and _FEATURES (JSON array) can also be overridden. A price that is not a whole number of cents, or is negative, refuses startup, as does malformed JSON."
        },
        {
          "type": "text",
          "content": "An UNLIMITED plan (free, BILLING_PLAN_UNLIMITED_NAME default Unlimited) is also seeded so the billing store has a row for orgs on the billing-disabled default tier, but it is filtered out of the customer-facing plans list — it is never sold or shown when billing is enabled."
        },
        {
          "type": "text",
          "content": "Add-on bundles are env-tunable (see Billing Add-on Bundles → Overrides): BILLING_BUNDLE_<ID>_MONTHLY / _ANNUAL (price, cents), BILLING_BUNDLE_<ID>_GRANT_<DIMENSION> (grant amount for one dimension, e.g. BILLING_BUNDLE_PLUGIN_PACK_GRANT_CPU_CREDITS; like every bundle and combo price, garbage or a negative value refuses startup), BILLING_BUNDLE_<ID>_TIERS (JSON array of purchasable tiers), and BILLING_BUNDLE_<ID>_VOLUME_TIERS (JSON array of {minQuantity, discountPercent} for a per-unit volume discount — used by SEAT, PLUGIN_PACK, CPU_CREDITS_PACK, API_PACK, AUTOMATION_PACK, AI_PACK, STORAGE_PACK, SUPPORT_STANDARD, SUPPORT_PRIORITY and SUPPORT_PREMIUM), where <ID> is the bundle id upper-cased (SEAT, PIPELINE_PACK, PLUGIN_PACK, CPU_CREDITS_PACK, API_PACK, AUTOMATION_PACK, AI_PACK, STORAGE_PACK, LISTING_PACK, ADVANCED_REPORTING, TEAM_USAGE_ANALYTICS, RETENTION_PACK, DORA_HISTORY_PACK, COMPLIANCE_STANDARD, COMPLIANCE_ADVANCED, STAKEHOLDER_REPORTS, SUPPORT_STANDARD, SUPPORT_PRIORITY, SUPPORT_PREMIUM). Combo prices are BILLING_COMBO_<COMBO>_MONTHLY / _ANNUAL where <COMBO> is ANALYTICS_SUITE, TEAM_GROWTH, COMPLIANCE_SUITE, SCALE_BUNDLE, INSIGHTS_BUNDLE, THROUGHPUT_BUNDLE, or ASSURED_DELIVERY. The retention packs default to $15/mo ($150/yr, RETENTION_PACK) and $30/mo ($300/yr, DORA_HISTORY_PACK); under AWS Marketplace they meter as the RetentionPack / DoraHistoryPack dimensions (see AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP)."
        },
        {
          "type": "text",
          "content": "The compliance content add-ons default to $29.90/mo ($299/yr, COMPLIANCE_STANDARD) and $99.90/mo ($999/yr, COMPLIANCE_ADVANCED, which requires Standard), with the COMPLIANCE_SUITE combo (both, 30% off) at $90.86/mo ($908.60/yr) — see Compliance → Curated content add-ons. On every entitlement change (purchase/cancel/renewal) billing pushes the org's entitled content sets to the compliance service (PUT /api/compliance/entitlements/:orgId, which auto-subscribes/activates on gain and deactivates on loss), reaching it via COMPLIANCE_SERVICE_HOST / COMPLIANCE_SERVICE_PORT (Service Discovery, above)."
        },
        {
          "type": "text",
          "content": "Stripe (BILLING_PROVIDER=stripe)"
        },
        {
          "type": "text",
          "content": "Direct SaaS billing through Stripe. For the full setup walkthrough (creating Products/Prices, registering the webhook, testing with the Stripe CLI, going live) see Billing Providers → Stripe."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "STRIPE_SECRET_KEY",
              "—",
              "Secret. Stripe API secret key (sk_test_… / sk_live_…). Required when BILLING_PROVIDER=stripe"
            ],
            [
              "STRIPE_WEBHOOK_SECRET",
              "—",
              "Secret. Signing secret (whsec_…) for POST /billing/stripe/webhook; every delivery is signature-verified against it over the raw body"
            ],
            [
              "STRIPE_WEBHOOK_ENDPOINT_ID",
              "—",
              "Id (we_…) of the Stripe webhook endpoint whose enabled_events billing keeps complete. At startup and daily, billing adds any handled event the endpoint lacks. It leaves * alone and keeps events other consumers rely on. Unset = the endpoint whose URL is PLATFORM_BASE_URL + /billing/stripe/webhook; set it when the endpoint is registered at any other URL. STRIPE_SECRET_KEY needs Webhook Endpoints write access. When the endpoint cannot be found or updated, startup still continues, the event names are logged and BillingStripeWebhookEventsMissing fires — see Billing Providers → Step 4"
            ],
            [
              "BILLING_STRIPE_WEBHOOK_RECONCILE_INTERVAL_MS",
              "86400000",
              "Cadence (ms, at least 60000) of the check that keeps that endpoint's enabled_events complete"
            ],
            [
              "STRIPE_PRICE_MAP",
              "{}",
              "JSON map of <id>_<interval> → Stripe Price id, where <id> is a plan id or an add-on bundle id, e.g. {\"pro_monthly\":\"price_…\",\"seat_annual\":\"price_…\"}. A plan/interval absent here cannot be subscribed (creation fails fast); a bundle absent here is granted but its line item is skipped (not charged). Provision every plan + bundle Price once (Stripe Prices are immutable) with STRIPE_SECRET_KEY=… node api/billing/scripts/provision-stripe-prices.mjs (add --dry-run to preview), then paste its JSON here"
            ],
            [
              "BILLING_STRIPE_TIMEOUT_MS",
              "12000",
              "Per-attempt timeout (ms, 1000–60000) of one Stripe API call"
            ],
            [
              "BILLING_STRIPE_MAX_NETWORK_RETRIES",
              "2",
              "Stripe SDK retries (0–3) on a network error or retryable response"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Stripe subscription statuses map to internal statuses via a fixed table (not env-configurable): unpaid ⇒ canceled (set only after the grace period), unknown ⇒ incomplete."
        },
        {
          "type": "text",
          "content": "Discounts"
        },
        {
          "type": "text",
          "content": "Discount codes + usage credits (docs/billing-discounts.md) — Stripe only, on by default."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BILLING_DISCOUNTS_ENABLED",
              "true",
              "Master switch — set false to 404 the discount routes. Also governs Marketplace metered-credit realization (same value for both providers)"
            ],
            [
              "BILLING_DISCOUNT_KEYS",
              "—",
              "Secret. AES-256-GCM signing keys for discount tokens, v1:<base64-32B>,v2:…; the highest version mints, older keys still decode (rotation). Required to issue Mode-B tokens"
            ],
            [
              "BILLING_CURRENCY",
              "usd",
              "ISO 4217 currency every amount is billed in — a 3-letter code of a 2-decimal currency; any other value refuses startup. Must match the Stripe account: Stripe rejects a customer balance transaction whose currency differs from the customer's, so a mismatch fails every usage credit — which is how combo discounts, promotions and refunds are realized. Prices are authored in ONE currency (the BILLING_PLAN_* cents values), so this reports which one rather than converting; the usage DTO echoes it upper-cased"
            ],
            [
              "BILLING_AUTOMATIC_TAX",
              "false",
              "Hand tax calculation to Stripe Tax on both subscription paths (Checkout Session and direct create). Off by default on purpose: enabling it changes what customers are charged and requires Stripe Tax to be configured in the account first (origin address, registrations), so turning it on blind produces failed payments or wrong charges. With it off no tax is collected on either path — that exposure is the operator's to own. It must be set per API call; the Dashboard toggle reaches neither API-created Checkout Sessions nor subscriptions.create"
            ],
            [
              "BILLING_DISCOUNT_MAX_PERCENT",
              "50",
              "Mint-time ceiling on a percent discount (1-100). Deliberately not 100: a 100% code zeroes an invoice, so that has to be opted into"
            ],
            [
              "BILLING_DISCOUNT_MAX_CENTS",
              "2000000",
              "Mint-time ceiling on a dollar/credit discount, in cents ($20,000)"
            ],
            [
              "BILLING_DISCOUNT_FLOOR_PERCENT",
              "40",
              "Aggregate floor — the minimum share of LIST an invoice must still charge once every reduction has been applied. The two ceilings above bound one coupon at mint time; this bounds the stack, because four reductions compose on the same list as additive credits: the annual interval (10× monthly, ~17% off), a volume curve (up to 30%), a combo credit (~30%), and a coupon (up to BILLING_DISCOUNT_MAX_PERCENT). A scoped coupon takes its percentage of the same base a volume curve already discounted, and neither knows about the other. At 40 the catalog's own maxima stay exactly reachable (a 30% combo plus a 30% volume curve is 60% off, landing on the floor) and a coupon on top of a maxed stack is refused at redemption with DISCOUNT_FLOOR_BREACHED — refused rather than clamped, so the outcome does not depend on redemption order. The floor is also applied every period, not only at redemption: an account that grows after redeeming a recurring discount would otherwise stack past it, so the per-period re-grant CLAMPS the standing recurring credit to the headroom the derived combo/volume credits leave (discount_floor_clamped billing event, billing_discount_floor_clamped_total). Clamped there rather than refused, because a standing discount that has outgrown the floor should shrink to what is allowed instead of vanishing from the invoice unannounced. Raising it tightens coupons first."
            ],
            [
              "BILLING_DISCOUNT_PROBE_RATE_LIMIT_PER_MIN",
              "10",
              "Per-identity limit on POST /billing/subscriptions/:id/discounts/preview. The probe answers whether a code exists, so this is what stops public promo aliases being enumerated"
            ],
            [
              "BILLING_DISCOUNT_REDEEM_RATE_LIMIT_PER_MIN",
              "5",
              "Per-identity limit on discount redemption attempts"
            ],
            [
              "BILLING_PROMOTIONS_ENABLED",
              "true",
              "Master switch for promotions (rule-driven auto-grant campaigns). Same opt-out default as BILLING_DISCOUNTS_ENABLED (on unless set to false). Additionally requires BILLING_DISCOUNTS_ENABLED (shared usage-credit machinery), so discounts off ⇒ promotions off; the routes 404 and the auto-grant engine no-ops when off"
            ],
            [
              "BILLING_PROMOTION_BACKFILL_INTERVAL_MS",
              "3600000",
              "Backfill-cron cadence (1h). Re-scans eligible-but-ungranted orgs so a transient failure or a late-activated campaign still lands. Leader-locked; idempotent"
            ],
            [
              "BILLING_PROMOTION_CLAWBACK_WINDOW_MS",
              "604800000",
              "Clawback window (7d). A promotion grant is reversed (ledger row pulled, balance reduced, budget released, the amount debited back from the provider balance) if the subscription cancels within this window of the grant — defuses signup-grab-churn"
            ]
          ]
        },
        {
          "type": "text",
          "content": "BILLING_DISCOUNT_KEYS is a secret — provision it via a sealed secret / SSM, never commit a real value. Losing it makes previously issued Mode-B tokens undecodable (already-applied discounts on subscriptions are unaffected)."
        },
        {
          "type": "text",
          "content": "AWS Marketplace metering & credit realization"
        },
        {
          "type": "text",
          "content": "For BILLING_PROVIDER=aws-marketplace: add-on charges are reported as metered usage, and usage-credit discounts realize by withholding metered units (see docs/billing-discounts.md). Metering is default-off and the two switches (BILLING_DISCOUNTS_ENABLED + BILLING_METERING_ENABLED) must both be on before a Marketplace credit is accepted — otherwise a credit would bank but never reduce the AWS bill. For the full listing/fulfillment/SNS/IAM setup walkthrough see Billing Providers → AWS Marketplace."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BILLING_METERING_ENABLED",
              "false",
              "Run the metering cycle (report add-on usage + realize credits). Off = no metering, and Marketplace credits are rejected"
            ],
            [
              "BILLING_METERING_INTERVAL_MS",
              "3600000",
              "Metering cycle cadence (1 hour). AWS BatchMeterUsage dedupes by (customer, dimension, hour)"
            ],
            [
              "BILLING_METERING_DRAWDOWN_DRYRUN",
              "false",
              "Shadow mode — compute + log the intended credit withholding but report FULL quantities and leave the balance untouched. Validate the price map before going live"
            ],
            [
              "AWS_MARKETPLACE_PRODUCT_CODE",
              "—",
              "The Marketplace product code"
            ],
            [
              "AWS_MARKETPLACE_REGION",
              "AWS_REGION or us-east-1",
              "Region for the Metering/Entitlement clients"
            ],
            [
              "AWS_MARKETPLACE_EVENTS_TOPIC_ARN",
              "— (set by the EKS deploy)",
              "The SNS topic the EventBridge rule forwards AWS Marketplace license events to — the only topic the webhook accepts. Unset rejects every lifecycle event"
            ],
            [
              "AWS_MARKETPLACE_DIMENSION_MAP",
              "identity",
              "JSON map of Marketplace dimension → local plan id"
            ],
            [
              "AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP",
              "identity",
              "JSON map of add-on bundle id → metered dimension key"
            ],
            [
              "AWS_MARKETPLACE_DIMENSION_PRICE_MAP",
              "{}",
              "JSON map of metered dimension → local list price in cents per metered unit per metering cycle (cycle = BILLING_METERING_INTERVAL_MS). Drives the credit drawdown; an unpriced dimension is never drawn against (reported in full). A wrong value directly mis-draws credit — mirror it to your AWS listing and cadence"
            ],
            [
              "BILLING_SNS_HTTP_TIMEOUT_MS",
              "5000",
              "Timeout (ms, 100–60000) for downloading an SNS signing certificate and confirming an SNS subscription"
            ]
          ]
        },
        {
          "type": "note",
          "content": "Money-movement caution: the credit drawdown is real billing behavior. Keep BILLING_METERING_ENABLED=false until AWS_MARKETPLACE_DIMENSION_PRICE_MAP is validated (use the dry-run), and note that withholding offsets metered add-on usage only — plan-level reductions belong to AWS Marketplace private offers."
        }
      ]
    },
    {
      "id": "reporting-dora",
      "title": "Reporting & DORA",
      "blocks": [
        {
          "type": "text",
          "content": "Event reporting (setup-account → the reporting service) and DORA metrics. All are optional — the platform runs on the defaults. DORA metrics sit behind the advanced_reporting entitlement; see DORA Metrics. Retention windows are tier-aware and bundle-extendable (effective window = tier baseline + Σ retention-pack grant, computed by billing and synced into dora_settings) and additionally per-organization overridable via the org's reporting settings; the REPORTING_* values below are the deployment-wide fallback used when neither a tier baseline nor an org override applies. The per-tier baselines are set by PLAN_TIER_<TIER>_EVENT_RETENTION_DAYS / PLAN_TIER_<TIER>_DORA_RETENTION_DAYS (see below)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLATFORM_ACCESS_KEY",
              "—",
              "Set on the event-ingestion Lambda (not a service var) to hand it the reporting:ingest service-account key directly, skipping the Secrets Manager read. Normally unset: setup-account points the Lambda at PLATFORM_SECRET_NAME instead, which is also the only form the key ROTATOR can replace — an env-provided key cannot change without a redeploy. A JWT here is refused at startup with the fix named."
            ],
            [
              "PLATFORM_SECRET_NAME",
              "—",
              "Set on the event-ingestion Lambda and the key-rotation Lambda (not a service var) to the Secrets Manager secret holding the service-account key in its password field (pipeline-builder/{orgId}/reporting-ingest). Written by pipeline-manager infra store-token; wired by infra setup-account."
            ],
            [
              "KEY_TTL_DAYS",
              "30",
              "Set on the key-rotation Lambda (not a service var) by its stack's KeyLifetimeDays parameter, from infra store-token --expires-days. The lifetime (1–365 days; blank means 30) of each key the rotator mints — not how often it rotates (the schedule is daily)."
            ],
            [
              "DORA_ENABLED",
              "false",
              "Set on the event-ingestion Lambda (not a service var) to enable DORA lead-time commit-range resolution in your AWS account (SCM calls + github-token read). Toggle via pipeline-manager infra setup-account --dora, not by hand. Must be true or false; anything else stops the Lambda. Off ⇒ standard reporting still works and DORA lead time reports unknown."
            ],
            [
              "DORA_INCIDENT_WINDOW_HOURS",
              "24",
              "Reporting service. Window in which a production incident correlates to the most recent deploy (feeds post-deploy CFR / MTTR). Per-org override via dora_settings. Must be a positive number; anything else refuses startup."
            ],
            [
              "REPORT_READERS_CAP",
              "500",
              "Platform (internal reporting API). Most reader ids one report-readers answer carries; the rest are reported as truncated (positive integer)"
            ],
            [
              "REPORT_READERS_RESOLVE_BATCH_SIZE",
              "25",
              "Platform. Memberships resolved per lookup batch when answering report readers (positive integer)"
            ],
            [
              "REPORT_ENTITLEMENT_ADMIN_CAP",
              "50",
              "Platform. Most admin memberships one org-entitlement answer checks (positive integer)"
            ],
            [
              "REPORTING_RETENTION_ENABLED",
              "true",
              "Master switch for the retention purge sweep. Set false to keep all reporting history forever — recommended for self-hosted / unlimited-tier deployments that want unbounded retention."
            ],
            [
              "REPORTING_EVENT_RETENTION_DAYS",
              "30",
              "Retention (days) for standard pipeline events (non-deploy STAGE / ACTION / build). Older rows are purged by the sweep. Per-org override via dora_settings."
            ],
            [
              "EVENT_DLQ_ARN",
              "set by the events stack",
              "The event consumer's dead-letter queue, which the health probe reads and redrives. Set by the account connector's stack (setup-account) to its EventDeadLetterQueue ARN; leave it alone. Unset falls back to <main-queue>-dlq derived from the SQS trigger ARN. A value that is not an SQS queue ARN (arn:<partition>:sqs:<region>:<account>:<name>) stops the Lambda"
            ],
            [
              "LAST_EVENT_PARAMETER",
              "set by the account connector",
              "The SSM parameter the events Lambda stamps (at most once per EVENT_LAST_STAMP_INTERVAL_MS, default a minute) with the time it last delivered events to the platform; the runner's health ping reports it as the connector's reporting health. Set by the account connector's stack (setup-account); unset = no stamp. Must be an SSM parameter path (/…); anything else stops the Lambda"
            ],
            [
              "SCM_FETCH_TIMEOUT_MS",
              "3000",
              "Event-ingestion Lambda. Deadline (ms, positive integer) for one GitHub or Bitbucket call during commit-range resolution"
            ],
            [
              "SCM_COOLDOWN_MS",
              "120000",
              "Event-ingestion Lambda. After a Git host answers 403 or 429, how long (ms, positive integer) the Lambda stops calling it"
            ],
            [
              "EVENT_LAST_STAMP_INTERVAL_MS",
              "60000",
              "Event-ingestion Lambda. Minimum gap (ms, positive integer) between the last-event stamps one container writes to LAST_EVENT_PARAMETER"
            ],
            [
              "EVENT_HEALTH_INTERVAL_MS",
              "60000",
              "Event-ingestion Lambda. Minimum gap (ms) between ingest-health posts to the reporting service"
            ],
            [
              "EVENT_DLQ_REDRIVE_INTERVAL_MS",
              "300000",
              "Event-ingestion Lambda. Minimum gap (ms) between DLQ → main-queue redrive attempts"
            ],
            [
              "EVENT_DLQ_REDRIVE_MAX_AGE_SEC",
              "21600",
              "Event-ingestion Lambda. Poison ceiling (seconds): the redrive is skipped while the DLQ's oldest message is older than this"
            ],
            [
              "EVENT_TAG_CACHE_TTL_MS",
              "900000",
              "Event-ingestion Lambda. How long (ms) a resolved pipeline's tag lookup is reused"
            ],
            [
              "EVENT_TAG_MISS_CACHE_TTL_MS",
              "300000",
              "Event-ingestion Lambda. How long (ms) an untagged-pipeline result is reused"
            ],
            [
              "REPORTING_DORA_RETENTION_DAYS",
              "180",
              "Retention (days) for DORA-source records (deploy-stage events + deployment outcomes + incidents) — ~2 quarters. Per-org override via dora_settings."
            ],
            [
              "REPORTING_RETENTION_INTERVAL_HOURS",
              "12",
              "How often the leader-locked retention sweep runs."
            ],
            [
              "REPORTING_ROLLUP_ENABLED",
              "true",
              "Master switch for the leader-locked daily rollup scheduler that populates execution_daily_rollups, which every analytics section reads. false stops it; the analytics sections then go stale."
            ],
            [
              "REPORTING_ROLLUP_INTERVAL_MINUTES",
              "60",
              "How often the daily rollup pass runs. Each pass rebuilds the last REPORTING_ROLLUP_BATCH_DAYS settled days. Minimum 1."
            ],
            [
              "REPORTING_ROLLUP_STARTUP_DELAY_MS",
              "60000",
              "Settle time before the first rollup pass after boot. Minimum 0."
            ],
            [
              "REPORTING_ROLLUP_LOCK_TTL_MS",
              "shared crash-recovery window",
              "Leader-lock TTL for the rollup pass (the lock heartbeats while a pass runs). Minimum 1000."
            ],
            [
              "REPORTING_ROLLUP_SETTLE_HOURS",
              "6",
              "How long after a UTC day closes before its rollup row in execution_daily_rollups is final. Each pass rebuilds the window ending at the day that contains now − settle, so the still-open day is also rebuilt for live analytics (partial, refreshed every pass); a day is final once the settle window has passed its end. Matches the report scheduler's own settle delay, so a scheduled report — which reads only closed periods — always reads a finished day."
            ],
            [
              "REPORTING_ROLLUP_BATCH_DAYS",
              "7",
              "How many recent settled days each rollup pass rebuilds. Rebuilding a window rather than only the newest day is what makes a dead-letter redrive self-healing: late events land on days already rolled up, and a job that only built \"yesterday\" would leave those permanently wrong."
            ],
            [
              "REPORT_SCHEDULER_ENABLED",
              "true",
              "Master switch for the stakeholder-report scheduler. false stops every scheduled run fleet-wide without a redeploy — definitions stay active and simply do not fire, so flipping it back resumes them (missed periods are caught up, bounded by REPORT_CATCHUP_MAX)."
            ],
            [
              "REPORT_SCHEDULER_INTERVAL_MS",
              "300000",
              "How often the leader-locked report scheduler looks for due definitions. Only one replica runs per window."
            ],
            [
              "REPORT_SCHEDULER_STARTUP_DELAY_MS",
              "60000",
              "Settle time before the first cycle, so a booting pod is not composing reports while its dependencies are still coming up."
            ],
            [
              "REPORT_SCHEDULER_LOCK_TTL_MS",
              "120000",
              "Crash-recovery window for the scheduler's leader lock — how long a dead pod parks the job. Not a run-duration cover: the lock heartbeats for as long as the sweep runs."
            ],
            [
              "REPORT_SCHEDULER_BATCH",
              "25",
              "Definitions claimed per cycle. Bounds how long one cycle can hold the lock."
            ],
            [
              "REPORT_SCHEDULER_CONCURRENCY",
              "3",
              "Report composes in flight at once. Bounds the database load one busy cycle puts on the pool the request path shares."
            ],
            [
              "REPORT_RUN_TIMEOUT_MS",
              "120000",
              "Per-run wall clock. A pathological org's compose is abandoned rather than holding the cycle."
            ],
            [
              "REPORT_SETTLE_HOURS",
              "6",
              "How long after a period ends before it is reported. The ingest redrives its dead-letter queue, so a report composed at 00:00 Monday can disagree with the same report composed at 06:00. Matches REPORTING_ROLLUP_SETTLE_HOURS — a report that ran ahead of the rollup would read a half-built day."
            ],
            [
              "REPORT_JITTER_MS",
              "1800000",
              "Maximum per-definition offset added to a report's due time, so the whole fleet's weekly reports do not compose at the same calendar instant. Derived from the definition id, not random, so a report lands in roughly the same slot every period."
            ],
            [
              "REPORT_CATCHUP_MAX",
              "4",
              "Missed periods a single definition will catch up in one cycle, oldest first. Caps a definition untouched for a year at four reports rather than fifty-two — and the oldest of those would be past the retention horizon anyway, which the run refuses with the reason."
            ],
            [
              "REPORT_PDF_ENABLED",
              "true",
              "Master switch for report PDF downloads. false turns both download routes into a clean 503 (\"not available on this instance\") without a redeploy of anything else — useful on a memory-constrained node, since a render is the only thing in this service that launches a browser."
            ],
            [
              "REPORT_PDF_CHROMIUM_PATH",
              "/usr/bin/chromium-browser",
              "The Chromium executable. The default is where the reporting image's apk add chromium puts it. The service checks it is EXECUTABLE (not merely present) and reports PDFs unavailable if not, so a bad mount answers 503 rather than 500 on a manager's download. A from-source install with no Chromium is the normal reason this is unset and unavailable."
            ],
            [
              "REPORT_PDF_TIMEOUT_MS",
              "20000",
              "Wall clock for one render — launch, layout and print together, not per step. Exceeding it SIGKILLs the browser rather than only rejecting the promise: an abandoned Chromium keeps its memory, which is the thing the cap exists to bound."
            ],
            [
              "REPORT_PDF_CONCURRENCY",
              "1",
              "Renders allowed at once. Chromium's peak is what sizes the pod, so N at once is N times the pod's memory limit and the OOM killer takes the whole service down rather than one download. Raise only together with the pod's memory limit."
            ],
            [
              "REPORT_PDF_QUEUE",
              "4",
              "How many renders may WAIT for a slot. Beyond this the answer is an immediate 429, because a refusal a person retries beats a request that queues behind twenty others and times out anyway."
            ],
            [
              "REPORT_PDF_QUEUE_WAIT_MS",
              "5000",
              "How long a queued render waits for a slot, separately from the render budget. Separate on purpose: sharing one budget makes total latency twice it, and makes \"busy\" versus \"timeout\" depend on which timer fires first."
            ],
            [
              "REPORT_PDF_HEAP_MB",
              "256",
              "Cap on one renderer's old-space heap (--max-old-space-size), so a pathological document fails its own render instead of the pod."
            ],
            [
              "REPORT_PDF_SCRATCH_DIR",
              "/tmp/report-pdf",
              "Chromium's user-data directory. The container root filesystem is read-only in every k8s deploy, so each mounts an emptyDir here. Chromium exits at startup if it cannot write this, so a wrong value does not degrade — PDFs simply never render."
            ],
            [
              "REPORT_DELIVERY_TIMEOUT_MS",
              "5000",
              "Per-destination delivery timeout (ms, at least 500) for a Slack, Teams or webhook report delivery"
            ],
            [
              "REPORT_DELIVERY_IN_APP_CONCURRENCY",
              "10",
              "In-app report notices posted at once (1–100)"
            ],
            [
              "REPORT_DELIVERY_STALE_MS",
              "900000",
              "How long (ms, at least 60000) a delivery record in delivering blocks a redelivery of the same run; past it the run may be delivered again"
            ],
            [
              "REPORT_EMAIL_STATUS_CACHE_MS",
              "60000",
              "How long (ms) the instance-wide email switch is cached"
            ],
            [
              "REPORT_PDF_AVAILABILITY_CACHE_MS",
              "60000",
              "How long (ms) the \"can this instance render a PDF?\" probe is cached"
            ],
            [
              "ORG_SCORECARD_MAX_PIPELINES",
              "50",
              "Pipeline service. Max pipelines graded in ONE page of the org-wide scorecard roll-up (GET /pipelines/scorecard) — the default and the ceiling of its ?limit=; further pages via ?offset= (rollup.pagination.nextOffset). Bounds the per-pipeline compliance + DORA cost of one request"
            ],
            [
              "ORG_SCORECARD_CONCURRENCY",
              "4",
              "Pipeline service. Per-pipeline scorecard computations run in parallel within one roll-up (bounds load on the compliance service)"
            ],
            [
              "ORG_SCORECARD_CACHE_SECONDS",
              "300",
              "Pipeline service. How long (seconds, at least 1) one page of the org scorecard roll-up is cached"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The retention window is a tier baseline that add-on retention packs extend. Each tier's baseline is overridable per-environment:"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLAN_TIER_<TIER>_EVENT_RETENTION_DAYS",
              "30 (paid tiers) / unlimited on unlimited",
              "Per-tier baseline retention (days) for standard pipeline events, where <TIER> is DEVELOPER, PRO, TEAM, BUSINESS, ENTERPRISE, or UNLIMITED. The unlimited tier derives -1 (unlimited — the sweep skips the org and keeps all history). The Standard Retention Pack add-on adds +90 days on top."
            ],
            [
              "PLAN_TIER_<TIER>_DORA_RETENTION_DAYS",
              "180 (paid tiers) / unlimited on unlimited",
              "Per-tier baseline retention (days) for DORA-source records. The unlimited tier derives -1. The DORA History Pack add-on adds +365 days on top (and widens the report-query window to match)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Billing computes the effective window (tierBase + Σ pack grant, -1 = unlimited passthrough) and pushes it to the reporting service (PUT /reports/internal/retention-sync/:orgId, writing dora_settings). The per-org report-query window tracks this effective retention (min(730, orgRetentionDays), absolute ceiling 730 days); an unlimited-tier org queries up to the 730-day ceiling."
        }
      ]
    },
    {
      "id": "aws-cdk-codebuild",
      "title": "AWS CDK / CodeBuild",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "CODEBUILD_COMPUTE_TYPE",
              "SMALL",
              "SMALL, MEDIUM, LARGE, X2_LARGE, or the full BUILD_GENERAL1_* name; anything else stops synth"
            ],
            [
              "PLATFORM_CA_BUNDLE",
              "—",
              "PEM text of a private CA the platform's certificate chains to. Trusted (on top of Node's roots) by every pipeline-manager call to the platform — the API client, auth login, auth pat, logout, the inline password login and session renewal — and propagated into every CodeBuild step, so the CodeBuild synth verifies TLS instead of disabling it."
            ],
            [
              "PLATFORM_TLS_VERIFY",
              "true",
              "Whether pipelines verify the platform's TLS certificate. Read at synth time. false (a dev platform on a self-signed certificate with no CA to distribute) adds --no-verify-ssl to the self-mutating synth and sets NODE_TLS_REJECT_UNAUTHORIZED=0 on every CodeBuild step; NODE_TLS_REJECT_UNAUTHORIZED=0 in the synth's environment is treated the same. The one name for this switch: pipeline-manager itself and the key-rotation Lambda read it too. Prefer PLATFORM_CA_BUNDLE, which keeps verification on. Credentialed unverified calls are still refused when NODE_ENV=production (the key-rotation Lambda always runs in production, so it always verifies)."
            ],
            [
              "LOG_GROUP_NAME",
              "/pipeline-builder/logs",
              "CloudWatch log group"
            ],
            [
              "SECRETS_PATH_PREFIX",
              "pipeline-builder",
              "AWS Secrets Manager path prefix"
            ],
            [
              "REPORTING_FETCH_TIMEOUT_MS",
              "5000",
              "Event-forwarder Lambda. Deadline for one outbound call to the reporting service (the batch POST, the ingest-health signal, the last-deploy-commit lookup). A Lambda has no supervisor to notice it is stuck: an untimed request holds the invocation until the FUNCTION timeout, burning the whole budget, returning no batch response, and letting SQS redeliver the same records to the same wedged endpoint. Third-party forge calls keep their own tighter deadline (SCM_FETCH_TIMEOUT_MS). Must be a positive whole number; anything else stops the Lambda."
            ]
          ]
        }
      ]
    },
    {
      "id": "scaling-multi-replica-optional",
      "title": "Scaling & multi-replica (Optional)",
      "blocks": [
        {
          "type": "text",
          "content": "All optional (defaults shown). They tune behavior that matters only under horizontal scaling (>1 replica) or high load."
        },
        {
          "type": "note",
          "content": "Redis is required for multi-replica correctness. OAuth/SSO login CSRF state + nonce, SSE build-log delivery, the message service's SSE notification tickets (minted on one pod, redeemed on another), keyed-mutation idempotency (e.g. POST /messages), step-up single-use tokens, and the background sweep leader locks (org-purge, invitation-reaper, billing-reconcile, registry GC) all use the shared Redis when running with more than one replica. Without Redis they degrade to per-pod behavior, which is correct only on a single replica — e.g. round-robin between replicas would fail OAuth/SSO logins (state/nonce minted on one pod, validated on another), reject valid message-notification SSE connections (ticket minted on pod A, redeemed on pod B), and drop live build-log lines."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PIPELINE_EXEC_IDEMPOTENCY_WINDOW_SECONDS",
              "10",
              "Window for the execution-trigger idempotency guard, per (org, pipeline), shared by every start path — a second POST /pipelines/:id/executions or plugin-upgrade apply with redeploy within it queues no second run request (a 409 / that pipeline's redeploy.error)"
            ],
            [
              "RUNNER_DISPATCH_CONCURRENCY",
              "16",
              "How many run requests one pipeline replica delivers to runners in parallel (the runner-dispatch queue's worker concurrency). Requests for the same pipeline are still delivered one at a time."
            ],
            [
              "RUNNER_PLATFORM_EGRESS_IPS",
              "—",
              "Comma-separated public egress IPs (or CIDRs) this platform sends run requests from, shown in the runner install instructions for an API Gateway runner's IP allowlist (--allow-ip). Empty = not shown."
            ],
            [
              "RUNNER_REQUEST_RETENTION_DAYS",
              "90",
              "Days a started or stopped run request is kept before the retention sweep deletes it."
            ],
            [
              "RUNNER_FAILED_REQUEST_RETENTION_DAYS",
              "30",
              "Days a failed or expired run request is kept before the retention sweep deletes it."
            ],
            [
              "RUN_REQUESTS_PER_MINUTE",
              "6",
              "User-initiated start/stop requests per pipeline per minute (minimum 1). Above it the caller gets 429."
            ],
            [
              "MAX_PENDING_PER_ORG",
              "500",
              "Pending (queued or delivering) user-initiated run requests per org (minimum 1). Above it a user gets 429 TOO_MANY_PENDING; system-initiated runs, such as the plugin-upgrade redeploy fan-out, still queue past it."
            ],
            [
              "MAX_IN_FLIGHT_PER_RUNNER",
              "8",
              "Deliveries in flight to one runner at a time (minimum 1)."
            ],
            [
              "RUNNER_HEALTH_PING_INTERVAL_SECONDS",
              "60",
              "How often the sweep sends a signed ping to every active runner (minimum 10)."
            ],
            [
              "RUNNER_UNHEALTHY_AFTER_PINGS",
              "2",
              "Consecutive failed pings that mark a runner unhealthy (minimum 1). A SIGNATURE_INVALID or RUNNER_REFUSED reply marks it at once. Going unhealthy sends an org notice, shows banners and raises pipeline_runners_unhealthy (alert RunnerUnreachable)."
            ],
            [
              "RUNNER_KEY_MAX_AGE_DAYS",
              "365",
              "Age at which an org's active runner signing key earns an org notice and a \"consider rotating\" badge on the Signing key card; a second notice follows 30 days later (minimum 1). Rotation stays manual. Counted in pipeline_runner_signing_keys_over_age."
            ],
            [
              "DEPLOY_REQUESTS_PER_HOUR",
              "20",
              "Deploys through a runner an org may start per hour (minimum 1). Above it the caller gets 429 DEPLOY_RATE_LIMITED."
            ],
            [
              "MAX_ACTIVE_DEPLOYS_PER_RUNNER",
              "2",
              "Active (queued, delivering or deploying) deploys one runner may hold (minimum 1). Above it the caller gets 429 TOO_MANY_DEPLOYS. The runner's CodeBuild ConcurrentBuildLimit (DeployConcurrency) is the backstop."
            ],
            [
              "RUNNER_DEPLOY_DEADLINE_MINUTES",
              "120",
              "How long an accepted deploy may run (minimum 15). Past it the platform sends a signed deploy_cancel and the deploy fails DEPLOY_TIMED_OUT; a deploy overdue for 10 minutes raises RunnerDeployStuck. The deploy session token is valid until this deadline."
            ],
            [
              "RUNNER_DEPLOY_STATUS_POLL_SECONDS",
              "30",
              "How often the sweep sends each deploying request's runner a signed deploy_status read of its build (minimum 10). The final status of a deploy comes from this poll."
            ],
            [
              "SOURCE_OPTIONS_REQUESTS_PER_MINUTE",
              "30",
              "Source connection listings (GET /pipelines/source-options, a signed list_sources to the runner) an org may start per minute (minimum 1). A cached listing doesn't count. Above it the picker answers rate_limited and falls back to pasting a connection ARN."
            ],
            [
              "SOURCE_OPTIONS_CACHE_SECONDS",
              "60",
              "How long one runner + region + repository listing is reused before the runner is asked again (minimum 5)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Each must be a whole number written in digits only (surrounding spaces are ignored). All ten fall back to the default shown when unset or blank, and — with a warning in the pipeline log, once per value — when anything else is set (a fraction such as 7.9, a sign, an exponent, hex, a unit) or the value is below their minimum."
        },
        {
          "type": "text",
          "content": "Runner signing keys need no deploy setting. Each org's Ed25519 key is generated by the pipeline service (with a top-level org's first runner, when a team switches to its own key, or from Settings → Organization → Pipelines → Pipeline runners), stored in Postgres encrypted under SECRET_ENCRYPTION_KEY — or the org's own KMS key with SECRET_ENCRYPTION_PER_ORG_KMS=true, resolved through platform's GET /internal/kms-config/:orgId — and never leaves the service. Each runner reads its public keys from GET /api/pipelines/runner/runners/<runnerId>/jwks.json. The pipeline service therefore needs SECRET_ENCRYPTION_KEY (and any KMS secret-encryption settings) exactly as platform does; every target hands them to it. Runners are on for every org and are the only execution path. See secret rotation."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BILLING_WEBHOOK_INPROGRESS_TTL_SECONDS",
              "900",
              "Webhook in-progress lock TTL — a crash mid-processing releases the claim after this so the provider's retry re-runs the event's side-effects (not dropped as a duplicate)"
            ],
            [
              "COMPLIANCE_VALIDATE_TIMEOUT_MS",
              "4000",
              "Per-attempt timeout for the fail-closed compliance validate call (now retried, so a transient blip doesn't reject a legit upload/create)"
            ],
            [
              "HTTP_CLIENT_MAX_SOCKETS",
              "64",
              "Max sockets per internal HTTP keep-alive agent (was unbounded)"
            ],
            [
              "HTTP_CLIENT_MAX_RESPONSE_BYTES",
              "10485760",
              "Cap on an internal HTTP response body (10 MiB); a larger body aborts the call instead of being buffered"
            ],
            [
              "IDEMPOTENCY_TTL_MS",
              "300000",
              "How long a completed Idempotency-Key response is replayed. Billing's POST /billing/subscriptions keeps its own 24 h, the window platform retries a paid signup in"
            ],
            [
              "IDEMPOTENCY_MAX_STORE_SIZE",
              "10000",
              "Max keys in the per-process (no-Redis) idempotency store"
            ],
            [
              "IDEMPOTENCY_CLEANUP_INTERVAL_MS",
              "60000",
              "Sweep interval for expired keys in the per-process idempotency store"
            ],
            [
              "IDEMPOTENCY_PENDING_TTL_MS",
              "120000",
              "How long an in-flight Idempotency-Key reservation holds the key if the process dies mid-request (retries get 409 IDEMPOTENCY_IN_PROGRESS until then). Must exceed the slowest handler; a client disconnect no longer releases the key — the handler's own result settles it"
            ],
            [
              "REGISTRY_GC_LOCK_TTL_MS",
              "120000 (api-core's default leader-lock TTL)",
              "Image-registry GC leader-lock TTL (ms); only one replica runs the destructive GC sweep at a time. This is the CRASH-RECOVERY window only — the holder heartbeats the lock for as long as a sweep runs, so it need not outlast one; keep it well under the sweep interval"
            ],
            [
              "LEADER_LOCK_DEFAULT_TTL_MS",
              "120000",
              "Leader-lock TTL (ms, at least 1000) when a job sets none — the default of every *_LOCK_TTL_MS on this page. Every service"
            ],
            [
              "LEADER_LOCK_READY_TIMEOUT_MS",
              "10000",
              "How long (ms) a locked job waits for Redis to connect before it skips that cycle. Every service"
            ],
            [
              "EVENT_BUS_STREAM_MAXLEN",
              "100000",
              "Approximate cap on each Redis event-bus stream (per topic); older entries are trimmed. Every service"
            ],
            [
              "EVENT_BUS_BATCH_SIZE",
              "16",
              "Entries one event-bus read (XREADGROUP) takes. Every service"
            ],
            [
              "EVENT_BUS_BLOCK_MS",
              "5000",
              "How long (ms) one event-bus read blocks waiting for entries. Every service"
            ],
            [
              "EVENT_BUS_MIN_IDLE_MS",
              "60000",
              "Idle time (ms) before a peer's unacknowledged entry is claimed by another consumer. Every service"
            ],
            [
              "EVENT_BUS_MAX_DELIVERIES",
              "10",
              "Deliveries of one entry before it is dead-lettered. Every service"
            ],
            [
              "EVENT_BUS_LAG_CHECK_INTERVAL_MS",
              "60000",
              "How often (ms) a consumer compares its lag with the stream cap and warns before entries would be trimmed unread. Every service"
            ]
          ]
        }
      ]
    },
    {
      "id": "timeouts",
      "title": "Timeouts",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_UPLOAD_TIMEOUT_MS",
              "900000",
              "Upload route timeout override (15 min)"
            ],
            [
              "DOCKER_BUILD_TIMEOUT_MS",
              "900000",
              "Docker build timeout (15 min)"
            ],
            [
              "DOCKER_PUSH_TIMEOUT_MS",
              "300000",
              "Docker push timeout (5 min)"
            ],
            [
              "HTTP_CLIENT_TIMEOUT_MS",
              "5000",
              "Internal HTTP client timeout — a TOTAL deadline for the whole exchange (connect, send, full body), not just socket idle. Also read by ops-center's platform client and the quota service's relay client"
            ],
            [
              "HTTP_CLIENT_MAX_RETRIES",
              "2",
              "Internal HTTP client retries"
            ],
            [
              "HTTP_CLIENT_RETRY_DELAY_MS",
              "200",
              "Internal HTTP client retry delay"
            ],
            [
              "HTTP_CLIENT_MAX_RATE_LIMIT_RETRIES",
              "4",
              "Internal HTTP client retries on a 429 from a peer (separate from HTTP_CLIENT_MAX_RETRIES)"
            ],
            [
              "HTTP_CLIENT_MAX_RETRY_AFTER_MS",
              "60000",
              "Longest Retry-After (ms) the internal HTTP client honours; a longer one fails the call instead of waiting"
            ],
            [
              "REQUEST_TIMEOUT_MS",
              "25000",
              "Request deadline (ms) every api service applies before answering 503. Keep it below the gateway's proxy read timeout; individual routes (plugin upload) override it"
            ],
            [
              "REDIS_REQUEST_READY_TIMEOUT_MS",
              "2000",
              "How long (ms) a request waits for a cold Redis connection before carrying on without it"
            ],
            [
              "HEALTH_POSTGRES_TIMEOUT_MS",
              "3000",
              "Budget (ms) of the /ready Postgres probe"
            ],
            [
              "HEALTH_REDIS_TIMEOUT_MS",
              "2000",
              "Budget (ms) of the /ready Redis PING"
            ],
            [
              "REPORTING_HTTP_TIMEOUT_MS",
              "3000",
              "Timeout (ms) for reporting's outbound org-hierarchy lookups to platform. Deliberately TIGHTER than HTTP_CLIENT_TIMEOUT_MS: a report that degrades fast beats a dashboard that hangs"
            ],
            [
              "REGISTRY_HTTP_TIMEOUT_MS",
              "30000",
              "Timeout (ms) for image-registry's management calls to the upstream OCI registry. Deliberately LONGER than HTTP_CLIENT_TIMEOUT_MS because catalog, manifest and blob operations are slow"
            ],
            [
              "QUOTA_SERVICE_TIMEOUT_MS",
              "5000",
              "Quota service call timeout"
            ],
            [
              "BILLING_SERVICE_TIMEOUT_MS",
              "5000",
              "Billing service call timeout"
            ],
            [
              "PIPELINE_PLUGIN_SERVICE_TIMEOUT_MS",
              "30000",
              "Timeout (ms) for the pipeline service's calls into the plugin service — long because a plugin upload response includes build-queue results"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Upload Timeout Chain"
        },
        {
          "type": "text",
          "content": "When uploading a large plugin ZIP (up to 4GB with prebuilt image.tar), the request passes through multiple timeout layers. Each layer must allow enough time for the upload to complete:"
        },
        {
          "type": "code",
          "content": "Client (curl)                    UPLOAD_TIMEOUT_SECONDS = 900s (15 min)\n  └─ nginx proxy_read_timeout    900s (shipped configs); nginx's own default is 60s\n      └─ Express route           PLUGIN_UPLOAD_TIMEOUT_MS = 900s (15 min)\n          └─ Express global      REQUEST_TIMEOUT_MS = 25s (overridden by route)\n              └─ Build queue     DOCKER_BUILD_TIMEOUT_MS = 900s (15 min, async)\n                  └─ Push        DOCKER_PUSH_TIMEOUT_MS = 300s (5 min, async)"
        },
        {
          "type": "text",
          "content": "The upload request returns 202 Accepted after the ZIP is parsed and the build job is enqueued. The Docker build and push happen asynchronously in the build queue — their timeouts do not affect the upload response."
        },
        {
          "type": "text",
          "content": "The first three layers must agree, because the shortest one cuts the upload: the shipped defaults are all 900 s, and a deploy-contracts test (upload-timeout-contract.test.ts) fails if the server default, any target's nginx upload-route timeouts or the loader's default drift apart."
        },
        {
          "type": "text",
          "content": "If uploads fail with 503 (timeout): Raise all three together: PLUGIN_UPLOAD_TIMEOUT_MS, nginx's proxy_send_timeout / proxy_read_timeout / send_timeout on location = /api/plugins/upload, and the loader's --timeout. The services' 25 s request timeout is fixed in code and is not a setting: it applies to every route, so a long route gets its own limit instead."
        },
        {
          "type": "text",
          "content": "Plugin Publication Timeout"
        },
        {
          "type": "text",
          "content": "Publishing a plugin version into public/* (an approval, an automatic approval, a re-sign) is a call from the plugin service to image-registry's /internal/plugin-publications* routes. It copies, verifies, signs and attests the whole image, which takes minutes for a large toolchain image, so those routes allow 10 minutes, and the plugin service's client waits exactly as long. Neither is a setting; a deploy-contracts test (publication-timeout-contract.test.ts) keeps them equal."
        },
        {
          "type": "text",
          "content": "No browser or loader request waits for that call. An approval returns once the publish finishes or after about 20 seconds, whichever is first; a longer publish carries on in the background and the request shows as publishing until it completes. A timeout or a 5xx from image-registry is retried with the approval kept; only a refusal (a conflict, a failed check, a missing image) hands the request back for a decision. registry_public_publish_duration_seconds{step} shows how long each step takes."
        }
      ]
    },
    {
      "id": "caching",
      "title": "Caching",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "CACHE_TTL_ENTITY_SECONDS",
              "60",
              "Entity cache TTL (seconds)"
            ],
            [
              "CACHE_TTL_MESSAGE_SECONDS",
              "300",
              "Message cache TTL (seconds)"
            ],
            [
              "CACHE_TTL_REPORT_INVENTORY_SECONDS",
              "300",
              "Report inventory cache TTL (seconds)"
            ],
            [
              "CACHE_TTL_REPORT_TIMESERIES_SECONDS",
              "120",
              "Report timeseries cache TTL (seconds)"
            ],
            [
              "CACHE_TTL_COMPLIANCE_RULES_SECONDS",
              "60",
              "Compliance rules cache TTL (seconds)"
            ],
            [
              "CACHE_TTL_BILLING_PLANS_SECONDS",
              "14400",
              "Billing plans cache TTL (4 hours)"
            ],
            [
              "CACHE_CONTROL_LIST",
              "private, max-age=30, stale-while-revalidate=60",
              "Cache-Control header on list responses"
            ],
            [
              "CACHE_CONTROL_DETAIL",
              "private, max-age=60, stale-while-revalidate=120",
              "Cache-Control header on single-entity responses"
            ],
            [
              "COMPRESSION_THRESHOLD_BYTES",
              "1024",
              "Responses smaller than this are sent uncompressed"
            ],
            [
              "MANAGED_TOOLCHAIN_PARENT_CACHE_TTL_MS",
              "30000",
              "How long (ms) a parent-org lookup is reused when resolving managed toolchains (every service that resolves them)"
            ],
            [
              "MANAGED_TOOLCHAIN_PARENT_CACHE_MAX",
              "5000",
              "Most parent-org lookups kept in that cache"
            ],
            [
              "MANAGED_TOOLCHAIN_PARENT_TIMEOUT_MS",
              "5000",
              "Deadline (ms) for one parent-org lookup"
            ]
          ]
        }
      ]
    },
    {
      "id": "server-sent-events",
      "title": "Server-Sent Events",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "SSE_MAX_CLIENTS_PER_REQUEST",
              "10",
              "Max SSE clients per request ID"
            ],
            [
              "SSE_CLIENT_TIMEOUT_MS",
              "1800000",
              "SSE client timeout (30 min)"
            ],
            [
              "SSE_CLEANUP_INTERVAL_MS",
              "300000",
              "SSE cleanup interval (5 min)"
            ],
            [
              "SSE_STREAM_TIMEOUT_MS",
              "300000",
              "SSE stream timeout (5 min)"
            ],
            [
              "SSE_BACKPRESSURE_THRESHOLD",
              "10",
              "SSE backpressure threshold"
            ],
            [
              "SSE_MAX_TOTAL_TICKETS",
              "1000",
              "Cap on live SSE tickets across all orgs, per ticket channel (message notifications, reporting execution status, build-log streams; Redis-backed when configured; abuse bound)"
            ],
            [
              "SSE_MAX_TICKETS_PER_ORG",
              "10",
              "Per-org cap on live SSE tickets, per ticket channel"
            ],
            [
              "SSE_MAX_TOTAL_CLIENTS",
              "1000",
              "Per-process cap on live SSE connections; new connections beyond it get 429"
            ],
            [
              "SSE_MAX_CLIENTS_PER_ORG",
              "50",
              "Per-process, per-org cap on live SSE connections, so one noisy org can't consume the whole pool"
            ],
            [
              "SSE_SUBSCRIBE_RETRY_MIN_MS",
              "500",
              "First retry delay (ms) when the SSE relay fails to SUBSCRIBE to Redis; doubles per attempt"
            ],
            [
              "SSE_SUBSCRIBE_RETRY_MAX_MS",
              "30000",
              "Cap (ms) on that retry delay"
            ],
            [
              "SSE_STREAM_OWNER_TTL_MS",
              "86400000",
              "TTL (ms, at least 60000) of a build-log stream's ownership record. Must cover the longest build plus its wait for a build slot"
            ]
          ]
        }
      ]
    },
    {
      "id": "observability-logs",
      "title": "Observability & Logs",
      "blocks": [
        {
          "type": "text",
          "content": "Read by ops-center (the /observability/* and /dashboards* routes moved there from platform; nginx paths are unchanged)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PROMETHEUS_URL",
              "http://prometheus:9090",
              "Metrics backend for the native dashboards"
            ],
            [
              "LOKI_URL",
              "http://loki:3100",
              "Log backend for Deliver → Logs. ops-center sends X-Scope-OrgID per request, derived from the caller's verified token"
            ],
            [
              "LOKI_BASE_SELECTOR",
              "service_name=~\".+\"",
              "Anchor matcher used when a log query constrains no label. Override on a deployment whose non-JSON producers people need to browse"
            ],
            [
              "METRICS_SCRAPE_TOKEN",
              "—",
              "When set, every service's /metrics requires Authorization: Bearer <token> (Prometheus bearer_token_file). Unset → /metrics is ungated"
            ],
            [
              "HTTP_METRICS_ORG_SAMPLE_RATE",
              "0",
              "Sample rate (a number 0–1; anything else refuses startup) for the per-org http_requests_by_org_total counter. Off by default: org_id is an unbounded, tenant-identifying label, so enable it deliberately and set METRICS_SCRAPE_TOKEN too"
            ],
            [
              "OTEL_TRACING_ENABLED",
              "false",
              "Export OpenTelemetry traces. A boolean: true/1/yes/on enable it"
            ],
            [
              "OTEL_EXPORTER_OTLP_ENDPOINT",
              "http://localhost:4318/v1/traces",
              "OTLP/HTTP trace collector endpoint"
            ],
            [
              "OTEL_SERVICE_NAME",
              "SERVICE_NAME, else api",
              "The service.name traces are attributed to. Every service already sets SERVICE_NAME in its deploy env, so this is only needed to report a span under a different name than the service runs as — a renamed service whose dashboards still key on the old one, for instance. Read only when OTEL_TRACING_ENABLED=true"
            ],
            [
              "PROMETHEUS_QUERY_TIMEOUT_MS",
              "15000",
              "Timeout (ms) of one Prometheus query from ops-center"
            ],
            [
              "LOKI_QUERY_TIMEOUT_MS",
              "30000",
              "Timeout (ms) of one Loki query from ops-center"
            ],
            [
              "LOG_EXPORT_MAX_BYTES",
              "104857600",
              "Byte cap (at least 1024) on one log export (100 MiB)"
            ],
            [
              "LOG_EXPORT_MAX_ENTRIES",
              "1000000",
              "Line cap on one log export"
            ],
            [
              "LOG_EXPORT_DEADLINE_MS",
              "60000",
              "Wall-clock deadline (ms, at least 1000) of one log export"
            ],
            [
              "LOG_EXPORT_PAGE_SIZE",
              "5000",
              "Lines read per Loki page during an export"
            ],
            [
              "K8S_REQUEST_TIMEOUT_MS",
              "10000",
              "Timeout (ms) of ops-center's in-cluster Kubernetes API calls (Postgres rung, PVC autoexpand)"
            ],
            [
              "KUBERNETES_SERVICE_HOST",
              "set by the kubelet",
              "In-cluster API server host, injected into every pod by Kubernetes; ops-center reads it to detect it runs in a cluster. Never set by hand"
            ],
            [
              "KUBERNETES_SERVICE_PORT",
              "443 (set by the kubelet)",
              "In-cluster API server port, injected alongside KUBERNETES_SERVICE_HOST. Never set by hand"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Loki itself runs with auth_enabled: true so each organization is a tenant — see Logs: Operating for the Loki-side settings that go with it."
        }
      ]
    },
    {
      "id": "admin-consoles-infrastructure",
      "title": "Admin consoles (Infrastructure)",
      "blocks": [
        {
          "type": "text",
          "content": "These variables configure infrastructure admin tools, not application code."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PGADMIN_DEFAULT_EMAIL",
              "admin@pipeline.dev",
              "pgAdmin login email"
            ],
            [
              "PGADMIN_DEFAULT_PASSWORD",
              "—",
              "pgAdmin login password"
            ],
            [
              "ME_CONFIG_BASICAUTH_USERNAME",
              "admin",
              "Mongo Express username"
            ],
            [
              "ME_CONFIG_BASICAUTH_PASSWORD",
              "—",
              "Mongo Express password"
            ],
            [
              "ADMIN_CONSOLES_ENABLED",
              "true",
              "AWS targets (eks, ec2) only — the local targets have no such switch and reach their consoles directly, ungated. Serve /pgadmin/, /mongo-express/, /grafana/, /kiali/ through the gateway, and the RustFS object-store console on its own port :9001 (it cannot be a path — see below). On by default, because these are gated routes rather than open ones; set false to make them 404 instead. When true, every request to them first passes an nginx auth_request to platform GET /admin/console-check (a live session holding that console's own permission — observability_console:open, database_console:open or objectstore_console:open — acting in the system org, at AAL2), with the token taken from the pb_admin_console cookie and stripped before the console sees the request. The same flag swaps rustfs-console.conf for its 404 stub, so one switch covers all five."
            ],
            [
              "RUSTFS_CONSOLE_ENABLE",
              "true",
              "Serve the RustFS object-store console on a second listener. Set in the deploy manifests, not usually in .env. With it off, :9001 still accepts connections but 403s every path."
            ],
            [
              "RUSTFS_CONSOLE_ADDRESS",
              ":9001",
              "Where that listener binds."
            ]
          ]
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PVC_AUTOEXPAND_ENABLED",
              "false",
              "eks only. Arms automatic PersistentVolumeClaim expansion: Alertmanager also POSTs PersistentVolumeFillingUp / PersistentVolumeCriticallyFull to ops-center, which raises the claim's requested size (as the ops-center ServiceAccount, through the ops-center-pvc-autoexpand Role). Off by default because expansion spends money and cannot be undone — neither EBS nor Kubernetes can shrink a volume. Only pb-ebs can be expanded at all; ec2 and minikube bind manual hostPath PVs and the handler refuses a claim with no storageClassName. Prefer true only on an unattended cluster — the alerts give hours of warning and the manual remedy is one kubectl patch, and arming it also introduces PvcAutoExpandTemplateDrift on the rustfs/redis StatefulSet claims."
            ],
            [
              "PVC_AUTOEXPAND_STEP_PERCENT",
              "50",
              "Growth per expansion, as a percentage of the current request, rounded up to a whole GiB (EBS allocates in whole GiB)."
            ],
            [
              "PVC_AUTOEXPAND_CEILING_MULTIPLE",
              "4",
              "Hard ceiling as a multiple of the original request, pinned in the pipeline-builder.io/autoexpand-original annotation on first expansion so it cannot compound. At the ceiling expansion stops and PvcAutoExpandAtCeiling fires."
            ],
            [
              "PVC_AUTOEXPAND_MAX_GI",
              "500",
              "Absolute ceiling in GiB, whatever the multiple works out to. Inert at the shipped sizes: every claim is 20 GiB, so the 4× multiple binds at 80 GiB first and this cap only starts to matter above a ~125 GiB base claim."
            ],
            [
              "PVC_AUTOEXPAND_COOLDOWN_SECONDS",
              "21600",
              "Minimum gap between decisions for one claim. 6 h because EBS refuses a second modification of the same volume inside roughly that window and Alertmanager re-sends on its repeat_interval. Held in Redis, which also provides the cross-replica lock — without Redis, expansion fails closed."
            ],
            [
              "PVC_AUTOEXPAND_NAMESPACE",
              "pipeline-builder",
              "Namespace of the StatefulSets (rustfs, redis, postgres-replica) whose claims the drift sweep compares with their volumeClaimTemplates."
            ],
            [
              "PVC_AUTOEXPAND_DRIFT_INTERVAL_MS",
              "600000",
              "How often pvc_autoexpand_template_drift is recomputed from the cluster (10 min). Runs on every ops-center replica, only when PVC_AUTOEXPAND_ENABLED=true."
            ],
            [
              "NODE_DISK_AUTOEXPAND_ENABLED",
              "false",
              "ec2 only. Arms automatic growth of the instance's data volume when NodeDiskFillingUp fires: ec2:ModifyVolume, then a fixed SSM document resizes the filesystem (root on the host is required, which is the only reason SSM is involved). Off by default — this is the single disk every hostPath mount shares, and EBS cannot shrink. Prefer true only on an unattended instance, and check the preflight in deploy/aws/ec2/.env.example first: the SSM half can fail on its own and leave a larger volume billing behind a still-full filesystem."
            ],
            [
              "NODE_DISK_AUTOEXPAND_SSM_DOCUMENT",
              "pipeline-builder-resize-data-fs",
              "The document CloudFormation creates, <stack>-resize-data-fs. It takes no parameters and resizes a fixed device, so the instance role's ssm:SendCommand grant permits that one resize and nothing else."
            ],
            [
              "NODE_DISK_AUTOEXPAND_STEP_PERCENT",
              "50",
              "Growth per expansion, as a percentage of the current size."
            ],
            [
              "NODE_DISK_AUTOEXPAND_CEILING_MULTIPLE",
              "4",
              "Hard ceiling as a multiple of the size first seen, recorded on the volume as a tag so it cannot compound."
            ],
            [
              "NODE_DISK_AUTOEXPAND_MAX_GI",
              "2000",
              "Absolute ceiling in GiB."
            ],
            [
              "NODE_DISK_AUTOEXPAND_COOLDOWN_SECONDS",
              "21600",
              "Minimum gap between decisions. 6 h, because EBS refuses a second modification of the same volume inside that window. Held in Redis, which is also the cross-replica lock — without Redis this fails closed."
            ]
          ]
        },
        {
          "type": "text",
          "content": "The RustFS console is the one console that is not a path on the gateway, and cannot be made into one: its UI resolves the S3/admin API from window.location and then calls ROOT paths (GET / for ListBuckets, /<bucket>/... for objects, and /rustfs/admin/v3/* for the admin API), so it only works on an origin whose whole path space belongs to RustFS. Grafana (GF_SERVER_SERVE_FROM_SUB_PATH) and Kiali (server.web_root) rewrite their own API URLs; RustFS has no equivalent, and RUSTFS_CONSOLE_PREFIX=/rustfs is refused at startup (overlaps a reserved server route — /rustfs/* is its internode RPC namespace). So nginx fronts it on :9001, where the console lives at /rustfs/console/."
        }
      ]
    },
    {
      "id": "pagination-limits",
      "title": "Pagination & Limits",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "MAX_PAGE_LIMIT",
              "1000",
              "Max page size"
            ],
            [
              "DEFAULT_PAGE_LIMIT",
              "100",
              "Default page size"
            ],
            [
              "MAX_PROMPT_LENGTH",
              "5000",
              "Max AI prompt length"
            ],
            [
              "MAX_BULK_ITEMS",
              "100",
              "Max items per bulk operation"
            ],
            [
              "MAX_EVENTS_PER_BATCH",
              "100",
              "Max events per batch ingestion"
            ],
            [
              "DEFAULT_PLUGIN_VERSION",
              "1.0.0",
              "Version assigned to a plugin uploaded without one"
            ],
            [
              "INVITATION_EXPIRATION_DAYS",
              "7",
              "Org invitation expiry"
            ],
            [
              "INVITATION_MAX_PENDING_PER_ORG",
              "50",
              "Max pending invitations per org"
            ]
          ]
        }
      ]
    },
    {
      "id": "ai-providers-optional",
      "title": "AI Providers (Optional)",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Variable",
            "Description"
          ],
          "rows": [
            [
              "ANTHROPIC_API_KEY",
              "Anthropic API key"
            ],
            [
              "OPENAI_API_KEY",
              "OpenAI API key"
            ],
            [
              "GOOGLE_GENERATIVE_AI_API_KEY",
              "Google AI API key"
            ],
            [
              "XAI_API_KEY",
              "xAI API key"
            ],
            [
              "AWS_REGION",
              "—",
              "The AWS region this deployment operates in, and the fallback every AWS client resolves through: the KMS region for secret encryption, AWS_MARKETPLACE_REGION's default, and a pipeline execution's region when its own record carries none. It is also half the condition that advertises Bedrock (see BEDROCK_ENABLED), so clearing it withdraws that provider even with credentials present. All four targets set it; on the local targets it additionally backs SES_REGION. When it is unset the platform's own code falls back to AWS_DEFAULT_REGION"
            ],
            [
              "AI_PROVIDER",
              "(CLI infra provision) Provider to use: anthropic (default), openai, google, xai, bedrock"
            ],
            [
              "BEDROCK_ENABLED",
              "false",
              "Opt AWS Bedrock in when nothing else in the environment reveals that AWS credentials exist. Bedrock is keyless — it authenticates with the runtime's IAM role — so it is advertised when a region is set (AWS_REGION or AWS_DEFAULT_REGION) and a credential source is detectable: any of AWS_ACCESS_KEY_ID, AWS_CONTAINER_CREDENTIALS_FULL_URI, AWS_CONTAINER_CREDENTIALS_RELATIVE_URI, AWS_WEB_IDENTITY_TOKEN_FILE, AWS_PROFILE — or this flag. It is therefore not the only way to enable Bedrock, and on its own it is not enough: the EC2 instance profile is the one source with no environment marker (its credentials come from IMDS at call time), which is exactly the case this exists for. Set it there, with a region"
            ],
            [
              "AI_MODEL",
              "(CLI infra provision) Model id override (defaults to the provider's first model)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "At least one provider key is required for AI-powered pipeline and plugin generation. The same keys (plus the optional AI_PROVIDER / AI_MODEL) enable the pipeline-manager infra provision advisor's natural-language goal parsing and failure diagnosis; without a key, infra provision falls back to its deterministic prereq-check + command-assembly path. See the AI plugins documentation for supported providers and models."
        },
        {
          "type": "text",
          "content": "Per-call limits, failover and org keys"
        },
        {
          "type": "text",
          "content": "Every AI call (Ask, the agent, report summaries, pipeline/plugin generation) runs under the same per-call policy from @pipeline-builder/ai-core."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "AI_REQUEST_TIMEOUT_MS",
              "120000",
              "Wall-clock bound on one AI call, SDK retries included. A stalled provider aborts with a timeout (answered 504) instead of holding the request — or a scheduled report run — open."
            ],
            [
              "AI_MAX_OUTPUT_TOKENS",
              "8192",
              "Platform ceiling on output tokens per model call. Callers may ask for less (Ask caps at ASK_MAX_OUTPUT_TOKENS, report summaries at 400), never more."
            ],
            [
              "PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS",
              "4096",
              "Pipeline service. Tokens a declared model context window (OPENAI_COMPATIBLE_CONTEXT_TOKENS) keeps free for the generated pipeline, at most a quarter of the window; the prompt is fitted to the rest. Integer; values below 256 are held at 256"
            ],
            [
              "AI_MAX_RETRIES",
              "2",
              "SDK same-provider retries per call (408/409/429/5xx, connection errors)."
            ],
            [
              "AI_FAILOVER_PROVIDERS",
              "(every configured provider)",
              "Comma-separated platform providers to fail over to, in order, when a provider fails retryably (5xx/529/timeout) before responding. Applies only to calls on the platform's keys — a bring-your-own or organization key is never retried on another provider."
            ],
            [
              "AI_MODEL_WEIGHTS",
              "(unset — every model weighs 1; openai-compatible weighs 0)",
              "Model-class weighting of aiCalls: a JSON object of key → integer weight (0–100), e.g. {\"opus\":3,\"sonnet\":1,\"haiku\":1}. A key equal to the provider id wins, else the longest key contained in the model id; no match weighs 1. Built in: the self-hosted OpenAI-compatible provider weighs 0 (no unit reserved, still recorded) — set {\"openai-compatible\":1} to meter it. A malformed value is ignored (logged). Read by every AI service (ask, pipeline, plugin, reporting). See API Quotas → AI calls."
            ],
            [
              "ORG_AI_ACCESS_TTL_MS",
              "30000",
              "How long a service reuses an org's AI switch + configured-provider list read from platform."
            ],
            [
              "ORG_AI_KEY_TTL_MS",
              "60000",
              "How long a decrypted organization provider key is held in process memory (max 300000; 0 disables). Never cached anywhere else, never logged."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Key precedence per request: the caller's bring-your-own key, then the organization's own key for that provider (Settings → AI providers), then the platform key. When the org configured a key that cannot be loaded, the request fails rather than falling back to the platform key. An org whose administrators set aiEnabled: false is refused (403 AI_DISABLED) by every AI entry point."
        },
        {
          "type": "text",
          "content": "Self-hosted / local model (OpenAI-compatible)"
        },
        {
          "type": "text",
          "content": "Point the provider registry at any OpenAI-compatible endpoint — a Docker model image (Ollama, Docker Model Runner, vLLM) or another self-hosted server — instead of, or in addition to, the cloud providers above. The provider id is openai-compatible; it registers only when a base URL is set, and its model list is deployment-defined (not part of the static catalog)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Description"
          ],
          "rows": [
            [
              "OPENAI_COMPATIBLE_BASE_URL",
              "Endpoint that speaks the OpenAI chat API, e.g. http://ask-model:11434/v1. Setting this enables the openai-compatible provider."
            ],
            [
              "OPENAI_COMPATIBLE_MODELS",
              "Comma-separated model list the endpoint serves, each `id[",
              "Display Name] (e.g. qwen2.5:1.5b-instruct-ctx16k",
              "Qwen 2.5 1.5B Instruct, llama3.1:8b). Defaults to local",
              "Local model` when unset."
            ],
            [
              "OPENAI_COMPATIBLE_NAME",
              "Display name for the provider (defaults to Local model (OpenAI-compatible)). Applies in the Ask panel; the create dialogs always show it as the combined Local model option."
            ],
            [
              "OPENAI_COMPATIBLE_API_KEY",
              "Optional. Most local servers ignore it; a placeholder is sent when unset."
            ],
            [
              "OPENAI_COMPATIBLE_CONTEXT_TOKENS",
              "Optional. The served model's context window in tokens. It must match the server's own window (Ollama num_ctx, e.g. OLLAMA_NUM_CTX=16384 with OPENAI_COMPATIBLE_CONTEXT_TOKENS=16384, as every shipped deploy target sets). When set, pipeline generation fits its prompt to the window, leaving PIPELINE_GENERATE_ANSWER_RESERVE_TOKENS (default 4096) tokens for the answer, at most a quarter of the window: it first shortens the repository file contents, then offers only the best-ranked plugins that fit, and it lists each shortening in the result's warnings. A request that still can't fit is refused before the model is called. An answer whose prompt filled the window is reported as AI_OUTPUT_INVALID with reason context-overflow, not as a format problem. Unset (or 0) means the window is unknown and the prompt is sent whole. This matters because Ollama doesn't refuse an over-long prompt: it keeps the end and silently drops the instructions at the start."
            ]
          ]
        },
        {
          "type": "text",
          "content": "The deploy targets ship an Ollama model container you can use instead of running your own endpoint. How it is enabled differs per target:"
        },
        {
          "type": "list",
          "items": [
            "aws/eks (deploy/aws/eks/k8s/ask-model.yaml) — deployed by default (listed in kustomization.yaml) on a dedicated GPU node, running Qwen 2.5 32B Instruct (qwen2.5:32b-instruct, Q4_K_M, a ~20GB pull) served as qwen2.5:32b-instruct-ctx16k with a 16k context window. OPENAI_COMPATIBLE_BASE_URL=http://ask-model:11434/v1, OPENAI_COMPATIBLE_MODELS=qwen2.5:32b-instruct-ctx16k|Qwen 2.5 32B Instruct and OPENAI_COMPATIBLE_CONTEXT_TOKENS=16384 are set on the ask-agent, pipeline and plugin Deployments. The 32B needs one GPU with ≥24GB (A10G or L4): ~18.5GiB of weights plus a ~2.1GiB 8-bit KV cache at 16k (OLLAMA_FLASH_ATTENTION=1, OLLAMA_KV_CACHE_TYPE=q8_0), so the ask-model-gpu NodePool requires eks.amazonaws.com/instance-gpu-memory above 20000 MiB, which excludes the 16GB T4 (g4dn). This manifest is the reference for running the 32B anywhere.",
            "aws/ec2 (deploy/aws/ec2/k8s/ask-model.yaml) — deployed by default, running Qwen 2.5 1.5B Instruct (qwen2.5:1.5b-instruct, a ~1GB pull) served as qwen2.5:1.5b-instruct-ctx16k, with the matching OPENAI_COMPATIBLE_* values on the same three Deployments — the same model, 1536Mi request / 3Gi limit and default timeouts as docker and minikube. The 32B is not an option on ec2's CPU. LEAN=1 drops the model along with the env that points at it.",
            "local/minikube — opt-in, because even a modest request will not schedule on a laptop-sized VM: ASK_MODEL=1 deploy/local/minikube/bin/setup.sh (or the same flag on startup.sh for an already-provisioned cluster) applies the manifest and wires OPENAI_COMPATIBLE_BASE_URL / _MODELS / _CONTEXT_TOKENS into the app-env ConfigMap. It runs the 1.5B Instruct model (qwen2.5:1.5b-instruct, served as qwen2.5:1.5b-instruct-ctx16k) at a 1536Mi request.",
            "local/docker (deploy/local/docker/docker-compose.yml) — behind the ask-model compose profile: docker compose --profile ask-model up -d, then uncomment OPENAI_COMPATIBLE_BASE_URL/OPENAI_COMPATIBLE_MODELS (and OPENAI_COMPATIBLE_CONTEXT_TOKENS) in .env and docker compose up -d ask-agent so the change reaches the service. Same 1.5B Instruct model and 16k window as minikube."
          ]
        },
        {
          "type": "text",
          "content": "Every copy serves a derived model whose name carries the window (<OLLAMA_MODEL>-ctx16k, created at startup with PARAMETER num_ctx 16384): ollama's own default window is smaller than the Ask agent's ~3.4k-token prompt, and an overflowing prompt keeps its tail — silently dropping the system prompt and tool definitions — while the OpenAI-compatible endpoint takes no per-request num_ctx. OPENAI_COMPATIBLE_MODELS must name the served (derived) id."
        },
        {
          "type": "text",
          "content": "On the AWS targets the slower self-hosted models also raise AI_REQUEST_TIMEOUT_MS and SSE_STREAM_TIMEOUT_MS on ask-agent, pipeline and plugin (explicit container env, which wins over app-env): eks 600000 / 840000 (sized for the 32B on an L4, ~9 tokens/s: a ~3k-token draft is ~330s), ec2 840000 / 880000 (the most nginx's 900s proxy_read_timeout allows). SSE_STREAM_TIMEOUT_MS is the socket's idle bound and must outlast a delegated generation, which ask-agent waits AI_REQUEST_TIMEOUT_MS + 30s for. LEAN=1 strips them with the model."
        },
        {
          "type": "text",
          "content": "Nightly database backup (aws/ec2, aws/eks)"
        },
        {
          "type": "text",
          "content": "One implementation on both AWS targets: k8s/backup-cronjob.yaml, applied by the normal deploy. There is no separate host timer on ec2."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BACKUP_SCHEDULE",
              "0 2 * * *",
              "Five-field cron, UTC. 02:00 is clear of business hours everywhere and of the 07:45 ask-model scale-up."
            ],
            [
              "BACKUP_ENABLED",
              "true",
              "false applies the CronJob suspended. Must be exactly true or false."
            ],
            [
              "BACKUP_IMAGE",
              "REPLACE_ME/backup:1.0.0",
              "The dump image. Needs pg_dump, mongodump, the aws CLI, rclone, openssl and curl, running non-root. Pin it by digest (<repo>:<version>@sha256:<digest>); the deploy warns when it is not."
            ],
            [
              "BACKUP_RETENTION_DAYS",
              "7",
              "How long dumps are kept. Applied as a bucket lifecycle rule by rustfs-init, not a client-side prune."
            ],
            [
              "BACKUP_S3_ACCESS_KEY",
              "db-backup-svc",
              "Bucket-scoped object-store user for the job."
            ],
            [
              "BACKUP_S3_SECRET_KEY",
              "generated",
              "Filled by gen-env-secrets.sh."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Optional knobs for the manual path (deploy/bin/backup.sh), all commented out in .env.example:"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BACKUP_MIN_BYTES",
              "65536",
              "Size floor a dump must clear. An empty database dumps to a valid, tiny gzip, so an integrity check alone cannot catch it."
            ],
            [
              "BACKUP_SECRETS_PATHS",
              "unset",
              "Space-separated secret material to archive beside the dumps. Requires BACKUP_ENCRYPTION_KEY — the run fails rather than uploading secrets in plaintext."
            ],
            [
              "BACKUP_PUSHGATEWAY_URL",
              "unset",
              "Where to push backup_last_success_timestamp_seconds. Without it a hand-run backup is invisible to DatabaseBackupStale, which keeps firing while someone is doing the work manually."
            ],
            [
              "BACKUP_ALERTMANAGER_URL",
              "unset",
              "Where to POST DatabaseBackupFailed when the manual path fails (matters when it runs from a host cron, where nobody is watching)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Retention is enforced by the bucket, not the job. rustfs-init creates db-backups with versioning, an expiry rule at BACKUP_RETENTION_DAYS and a matching noncurrent expiry, then attaches a policy with PutObject/GetObject/ListBucket and no delete verb. The job previously ran as the object store's root credential and pruned with aws s3 rm, which is exactly the capability an attacker wants: erase the backups, then the data. One caveat — rc bucket lifecycle rule add is additive, so changing BACKUP_RETENTION_DAYS does not rewrite an existing rule; remove the old one by hand and re-run, or the bucket keeps expiring on its first value."
        },
        {
          "type": "text",
          "content": "What a restored database still needs. The encrypted columns need SECRET_ENCRYPTION_KEY, which no backup path touched until BACKUP_SECRETS_PATHS existed — restore the database without it and the data comes back opaque. Set it to the deploy's .env and certs/, and store the passphrase somewhere that is not this backup."
        },
        {
          "type": "text",
          "content": "schedule and suspend are CronJob spec fields, so no ConfigMap or Secret can reach them: all four values are substituted into the manifest at apply time, after pb_backup_schedule_env validates them."
        },
        {
          "type": "text",
          "content": "Retention is by AGE, not by archive count. The job prunes objects older than BACKUP_RETENTION_DAYS, so the default daily schedule leaves roughly 7 dumps per database — the count is a consequence of the two settings, not a setting of its own. deploy/bin/backup.sh defaults to the same 7 for the manual path, so the scheduled and manual paths cannot disagree. RustFS has no lifecycle engine, so with 0 nothing expires on its own."
        },
        {
          "type": "text",
          "content": "BACKUP_ENABLED defaults to true, and the consequence is worth stating. Until BACKUP_IMAGE names an image that exists, the job fails every night on the image pull and CronJobRunFailed fires. That is the intended signal — a deploy with no working backup should be red, not quietly green — but a fresh install will alert until the image is built. Set BACKUP_ENABLED=false to suspend it on purpose; a suspended CronJob never pulls, and CronJobNotScheduled ignores suspended jobs by design."
        },
        {
          "type": "text",
          "content": "Meanwhile the manual path works with no image at all, on either target, because it runs on the host over kubectl port-forward:"
        },
        {
          "type": "code",
          "content": "deploy/aws/eks/bin/backup.sh        # or deploy/aws/ec2/bin/backup.sh",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Assistant surface (all targets)"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Description"
          ],
          "rows": [
            [
              "CLI_NPM_PACKAGE",
              "@pipeline-builder/pipeline-manager",
              "The CLI package name the onboarding step tells a new org to install. Served by the platform /config endpoint at RUNTIME, like DEPLOY_TARGET, because the frontend ships as one prebuilt image across every target — a build-time inline could not be set from a deployment's .env. Set it when you republish the CLI under your own name or to a private registry, or the step prints an install command for a package your users cannot reach"
            ],
            [
              "CLI_NPM_URL",
              "derived: https://www.npmjs.com/package/<CLI_NPM_PACKAGE>",
              "Where the onboarding step's \"View on npm\" button points. Derived from CLI_NPM_PACKAGE when unset, so renaming the package alone keeps the link correct; set it for a private registry's package page. Rendered into an href, so a value that is not an absolute http:// or https:// URL refuses startup rather than being handed to the browser"
            ],
            [
              "ASK_UI_MODE",
              "ask-agent (default) offers the Ask agent, with help topics one click away. help-topics offers the help topics only — no question box and no model calls. Any other value refuses startup."
            ]
          ]
        },
        {
          "type": "text",
          "content": "For a deployment that does not want to run the assistant at all: no GPU node, no provider key, or a policy against sending questions to a model. It is not the business-hours switch — that is ASK_SCHEDULE_* below, and the panel already falls back to help topics on its own while the model is scaled down."
        },
        {
          "type": "text",
          "content": "Read at runtime through the platform's /config endpoint rather than baked in with NEXT_PUBLIC_*, because one prebuilt frontend image serves every deploy target; a build-time inline could not differ between them."
        },
        {
          "type": "text",
          "content": "Business-hours window (aws/ec2, aws/eks)"
        },
        {
          "type": "text",
          "content": "The model is expensive to leave running: OLLAMA_KEEP_ALIVE=24h keeps the weights resident whether or not anyone is asking. Two CronJobs (deploy/aws/{ec2,eks}/k8s/ask-model-schedule.yaml) scale the ask-model Deployment to 1 at the start of a window and to 0 at the end."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Description"
          ],
          "rows": [
            [
              "ASK_SCHEDULE_ENABLED",
              "true runs the window; false applies both CronJobs suspended, leaving the model up permanently. Must be exactly true or false — any other value fails the deploy rather than being read as false and silently suspending the schedule. Defaults to true on eks, false on ec2."
            ],
            [
              "ASK_SCHEDULE_TIMEZONE",
              "The IANA zone both crons are read in, applied per CronJob via spec.timeZone. Default America/New_York. Use UTC for absolute times. Must be an IANA name (Area/Location) — an abbreviation like EST is a fixed offset, is rejected by Kubernetes, and is refused before the apply."
            ],
            [
              "ASK_SCHEDULE_UP",
              "Five-field cron for the scale-to-1 job. Default 45 7 * * 1-5 (Mon-Fri 07:45 local)."
            ],
            [
              "ASK_SCHEDULE_DOWN",
              "Five-field cron for the scale-to-0 job. Default 0 17 * * 1-5 (Mon-Fri 17:00 local)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "The two crons are read in ASK_SCHEDULE_TIMEZONE, not UTC. Both CronJobs carry spec.timeZone, so Kubernetes resolves them in that zone and daylight saving is handled for you: 07:45 stays 07:45 locally on both sides of the switch. The defaults are therefore a real 08:00-17:00 Eastern business day, Monday to Friday — the up-job leads by fifteen minutes (below). The day field is 1-5 (Mon-Fri); use * for every day."
        },
        {
          "type": "text",
          "content": "Use an IANA name, never an abbreviation. EST is a fixed -05:00 offset, so a window written with it runs an hour late for the eight months the US spends on EDT; Kubernetes rejects abbreviations outright and pb_ask_schedule_env refuses them before the apply. UTC is valid and restores absolute times."
        },
        {
          "type": "text",
          "content": "api/ask-agent reads the same variable, so the 503 and the availability check below name the window in that zone, using its current abbreviation — \"EDT\" in summer, \"EST\" in winter. A deployment that sets spec.timeZone without telling the service, or the reverse, would describe a window the cluster is not keeping."
        },
        {
          "type": "text",
          "content": "schedule, timeZone and suspend are CronJob spec fields, so no ConfigMap or Secret can reach them: the values are substituted into the manifests at apply time, after pb_ask_schedule_env (deploy/bin/k8s-resources.sh) validates them and inverts ENABLED into suspend. A malformed value therefore fails before the apply rather than as one rejected document partway through it."
        },
        {
          "type": "text",
          "content": "What the window is worth differs sharply by target:"
        },
        {
          "type": "list",
          "items": [
            "aws/eks — a real saving. ask-model owns a dedicated GPU node, so scaling to 0 lets Karpenter deprovision it: roughly $587/month of g6.xlarge at 24/7 down to about $162 for the default Mon-Fri 07:45-17:00 window (201 h/month against 730); ~$202 if Karpenter falls back to a g5.xlarge. Running every day instead of weekdays is ~$226 (g6). Estimates from us-east-1 on-demand prices — re-check before budgeting (deploy/aws/eks/cluster/nodepool.yaml has the table).",
            "aws/ec2 — no money saved. One always-on instance, the model on its CPU, no autoscaler; the bill is identical either way. What it does buy is several GiB of RAM on a box shared with the databases, the mesh and plugin builds, which matters on the smaller instance sizes and little on the larger ones. The default is true to match eks, so both AWS targets keep the same business-hours behaviour; set it to false for a 24/7 model."
          ]
        },
        {
          "type": "text",
          "content": "Two consequences worth knowing before enabling it. Outside the window ask-model has no replicas, so Ask's model calls fail — they do not queue, and nothing wakes the model on demand (ask-agent itself stays up and its non-model routes keep working). The failure is at least explained: the ask service reads these same three variables and answers 503 with \"The Ask assistant's self-hosted model runs 07:45-17:00 UTC and is switched off right now\", rather than surfacing the raw AI_APICallError: Cannot connect to API: other side closed it used to. That notice is deliberately narrow — it appears only when the self-hosted provider failed to connect and a schedule is configured, so a cloud provider's outage is never misattributed to the window, and a model that is unreachable inside its window is reported as \"scheduled to be running now ... may still be starting up\" instead."
        },
        {
          "type": "text",
          "content": "The dashboard does not wait for that failed turn to find out. Opening Ask calls GET /ask-agent/availability first — a configuration-only read that never opens a socket to the model — and when the answer is \"scheduled off\" (or no provider is configured at all) the panel opens straight into help topics, carrying the same sentence and the time the assistant returns. The check shares its window arithmetic with the 503 above, so the two cannot disagree. It fails open: a probe that errors leaves the assistant on offer, because a transient gateway error must not quietly replace it."
        },
        {
          "type": "text",
          "content": "And ask-model.yaml deliberately declares no replicas so that re-applying the tree does not reset the count; the flip side is that a model scaled to 0 stays at 0 through re-applies, so after disabling the schedule you may need kubectl -n pipeline-builder scale deploy/ask-model --replicas=1 once."
        },
        {
          "type": "text",
          "content": "A failed scale-up is not alerted: neither tree runs kube-state-metrics, so if the GPU cannot be provisioned (no capacity, a vCPU quota) Ask is unavailable for the day and the first signal is a user's question failing. kubectl -n pipeline-builder get job is the manual check; both CronJobs retain 3 failed jobs for it."
        },
        {
          "type": "text",
          "content": "Override the model with OLLAMA_MODEL (defaults: qwen2.5:32b-instruct on eks, qwen2.5:1.5b-instruct on ec2, docker and minikube) together with OLLAMA_SERVED_MODEL (the k8s manifests; docker derives it as <OLLAMA_MODEL>-ctx16k). OPENAI_COMPATIBLE_MODELS must name that served model — advertising one the container has not pulled sends the request to a server that has never heard of it, which closes the connection mid-stream (AI_APICallError: Cannot connect to API: other side closed). Guarding that is why the workload is held NotReady/unhealthy until ollama list actually shows the model (a startupProbe in k8s, a healthcheck on docker) rather than merely until the server is listening. Model weights persist on the ask-model-models volume/PVC."
        }
      ]
    },
    {
      "id": "frontend",
      "title": "Frontend",
      "blocks": [
        {
          "type": "text",
          "content": "Read by the Next.js frontend through its one configuration module (frontend/src/lib/config.ts). Two kinds:"
        },
        {
          "type": "list",
          "items": [
            "Build-time (NEXT_PUBLIC_*) values are inlined into the bundle at next build. Changing one needs a rebuild, and a malformed value fails the build. The shipped image is shared across deployments, so treat these as build defaults.",
            "Runtime values are read on the server only. The server checks them all when it starts (instrumentation.ts) and refuses to start, naming each bad variable, on a malformed one."
          ]
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "NEXT_PUBLIC_PLUGIN_BUILD_TIMEOUT_MS",
              "300000",
              "Build-time. Client-side abort (ms) for a plugin upload request, which builds the image before it answers. Must be a positive integer"
            ],
            [
              "NEXT_PUBLIC_API_REQUEST_TIMEOUT_MS",
              "30000",
              "Build-time. Abort (ms) for an ordinary API request. Positive integer"
            ],
            [
              "NEXT_PUBLIC_QUERY_CACHE_STALE_MS",
              "30000",
              "Build-time. Default freshness (ms) of reads cached in the tab. Positive integer"
            ],
            [
              "NEXT_PUBLIC_QUERY_CACHE_LONG_STALE_MS",
              "300000",
              "Build-time. The longer freshness window (ms) for plans, pipeline identity, the plugin picker and the catalog. Positive integer"
            ],
            [
              "NEXT_PUBLIC_DASHBOARD_REFRESH_MS",
              "60000",
              "Build-time. Background refresh (ms) of dashboard panels. Positive integer"
            ],
            [
              "NEXT_PUBLIC_MESSAGES_POLL_MS",
              "30000",
              "Build-time. Unread-count and inbox poll (ms) while the live message stream is down. Positive integer"
            ],
            [
              "NEXT_PUBLIC_BUILD_QUEUE_POLL_MS",
              "10000",
              "Build-time. Build-queue page auto-refresh (ms). Positive integer"
            ],
            [
              "NEXT_PUBLIC_OBSERVABILITY_REFRESH_MS",
              "60000",
              "Build-time. Logs and alerts refresh, and the registry health ping (ms). Positive integer"
            ],
            [
              "NEXT_PUBLIC_SUBMISSION_STATUS_POLL_MS",
              "15000",
              "Build-time. Status poll (ms) on a pending plugin submission's page. Positive integer"
            ],
            [
              "APP_SITE_URL",
              "https://localhost:8443",
              "Runtime. This deployment's public origin, for the absolute URLs social cards, the sitemap and robots.txt need. Absolute http(s) URL; trailing / trimmed"
            ],
            [
              "PLATFORM_BASE_URL",
              "https://localhost:8443",
              "Runtime. The gateway origin server-side rendering calls the API through (the browser uses relative URLs). Absolute http(s) URL; trailing / trimmed"
            ],
            [
              "BILLING_INTERNAL_URL",
              "—",
              "Runtime. In-cluster base URL of the billing service, for the AWS Marketplace registration-token exchange. Optional; when set, an absolute http(s) URL. Unset makes that exchange report a deployment fault"
            ],
            [
              "MARKETPLACE_RESOLVE_TIMEOUT_MS",
              "10000",
              "Runtime. Upper bound (ms) on the AWS Marketplace token exchange with billing. Positive integer"
            ],
            [
              "PUBLIC_DIRECTORY_TIMEOUT_MS",
              "8000",
              "Runtime. Upper bound (ms) on one public plugin-directory request made while rendering a directory page. Positive integer"
            ],
            [
              "ERROR_REPORT_URL",
              "—",
              "Runtime. Collector the /client-errors relay forwards browser error reports to. Optional; when set, an absolute http(s) URL. Unset drops reports"
            ],
            [
              "ERROR_REPORT_TIMEOUT_MS",
              "3000",
              "Runtime. Upper bound (ms) on one forward to ERROR_REPORT_URL. Positive integer"
            ],
            [
              "GOOGLE_SITE_VERIFICATION",
              "—",
              "Runtime. Search Console ownership token rendered as a <meta> tag on every page. Not a secret. Blank counts as unset (no tag)"
            ]
          ]
        }
      ]
    },
    {
      "id": "cli-pipeline-manager",
      "title": "CLI (pipeline-manager)",
      "blocks": [
        {
          "type": "text",
          "content": "Read by pipeline-manager on the machine it runs on (a workstation, CI, or the CodeBuild synth step), not by any service. A malformed value stops the command with a message naming the variable. See pipeline-manager → Configuration precedence."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLATFORM_TOKEN",
              "—",
              "Secret. Access key or token for the platform. Wins over the stored auth login session — set it in CI, leave it unset on a workstation"
            ],
            [
              "PLATFORM_BASE_URL",
              "the auth login platform, else config",
              "Base URL of the platform. Overrides the platform auth login signed in to and the config files"
            ],
            [
              "CLI_CONFIG_PATH",
              "the config.yml shipped in the CLI package",
              "Project config file path"
            ],
            [
              "DEBUG",
              "—",
              "true prints debug output"
            ],
            [
              "PLATFORM_IDENTIFIER",
              "—",
              "Login identifier for the commands that sign in inline (for example infra store-token, infra provision) instead of --identifier"
            ],
            [
              "PLATFORM_PASSWORD",
              "—",
              "Secret. Login and step-up password for those commands. Preferred over --password, which lands in shell history"
            ],
            [
              "UPLOAD_TIMEOUT_MS",
              "900000",
              "Plugin-upload request timeout (ms). Must be a positive whole number; anything else stops the command"
            ],
            [
              "PIPELINE_ID",
              "—",
              "pipeline synth pipeline id when --id is not given (set on the CodeBuild synth step)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The CLI's per-request platform HTTP timeout comes from config.yml, not the environment: api.timeout defaults to 30000 ms and must be a positive whole number of milliseconds (anything else stops the command). Every platform call uses it — auth login, auth logout, auth pat, org export, the store-token step-up and deploy sessions included. PLATFORM_TLS_VERIFY, AI_PROVIDER / AI_MODEL and PIPELINE_MANAGER_* are documented in their own sections above."
        }
      ]
    },
    {
      "id": "deploy-template-settings",
      "title": "Deploy-Template Settings",
      "blocks": [
        {
          "type": "text",
          "content": "These ship uncommented in every deploy//.env.example and had no entry here at all — an operator editing the template had only its inline comment to go on. Descriptions below are taken from those comments, which are the authoritative source for each. The _S3_* pairs are per-service, bucket-scoped object-store credentials that deploy/bin/k8s-resources.sh assembles into the rustfs-secret Secret; deploy/bin/gen-env-secrets.sh fills every CHANGE_ME with a fresh random value on first provision."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "NODE_ENV",
              "production",
              "Node runtime mode. MUST be production in every deploy target: a long list of security guards keys off it and SILENTLY degrades when unset — which is the images' own default, since they set no NODE_ENV. Unset, platform wraps AI provider keys under an all-zeros encryption key and resolves cookie settings as development"
            ],
            [
              "DOMAIN",
              "YOUR_DOMAIN_HERE",
              "Domain name for this deployment, set by bootstrap.sh from CloudFormation. Required on the AWS targets — TLS terminates at the ALB with an ACM cert issued for this name"
            ],
            [
              "LEAN",
              "0 (ec2)",
              "Deployment SHAPE, captured at provision time from the stack's LEAN parameter. 1 drops the optional observability + admin services, 0 runs the full set. Lives in .env because every later startup.sh reads it"
            ],
            [
              "DEPLOY_MODE",
              "private",
              "Whether the load balancer is public (internet-facing ALB) or private (internal only). Captured at provision time; the gateway's scheme is fixed by the stack, so this is not a runtime switch"
            ],
            [
              "PIPELINE_ROOT",
              "/opt/pipeline (ec2)",
              "Where the EBS data volume mounts. Holds the git checkout and the persistent service data beneath it"
            ],
            [
              "UV_THREADPOOL_SIZE",
              "64",
              "libuv threadpool size. Node runs getaddrinfo — every DNS lookup a service makes — plus fs and some crypto on ONE pool whose default is 4 threads, and a waiting lookup does not yield its thread. Boot is the worst moment, when every service dials Postgres, Mongo, Redis/Sentinel and the registry at once"
            ],
            [
              "PIPELINE_VPC_ID / PIPELINE_SUBNET_IDS",
              "(empty)",
              "VPC and comma-separated private subnets the generated CodeBuild projects join. Both are required together — loadPipelineNetworkConfig() throws when only one of PIPELINE_VPC_ID / PIPELINE_SUBNET_IDS is set, or security groups without them, so a half-configured network stops synth instead of running builds outside the VPC"
            ],
            [
              "PIPELINE_SECURITY_GROUP_IDS",
              "(empty)",
              "Security groups for the generated CodeBuild projects, alongside the documented PIPELINE_VPC_ID / PIPELINE_SUBNET_IDS. Only valid together with both of those; set without them it stops synth. Empty runs builds outside a VPC"
            ],
            [
              "BUILDKIT_MEMORY_LIMIT",
              "6144Mi (eks) / 3072Mi (ec2) / 3072M (docker)",
              "Memory limit for the rootless buildkitd sidecar — the cgroup a plugin's Dockerfile RUN steps execute in. Too low OOM-kills heavy builds (gradle/npm/dotnet) as buildkit-runc … container not running. Must stay ≤ 10Gi or the plugin pod hits the namespace LimitRange's container cap. Use M/G on docker (not Mi/Gi) so the value stays valid if minikube falls back to that file"
            ],
            [
              "IMAGE_REGISTRY_INSECURE",
              "false in code; every shipped target sets true",
              "Lets buildkit and crane talk to the in-cluster image registry over plain HTTP, paired with the documented IMAGE_REGISTRY_HTTP. A non-boolean value refuses startup"
            ],
            [
              "ERROR_REPORT_URL",
              "(empty)",
              "Server-side relay target for the frontend's client error reports, read at runtime. Empty disables reporting. When set it must be an absolute http(s) URL, or the frontend server refuses to start. See Frontend"
            ],
            [
              "KIALI_SIGNING_KEY",
              "CHANGE_ME",
              "Kiali session-signing key (auth.strategy=token). Must be exactly 16, 24 or 32 bytes or Kiali refuses to start; generated as 32 hex chars. Kiali reads it only from an override-secret FILE"
            ],
            [
              "GRAFANA_ADMIN_USER / GRAFANA_ADMIN_PASSWORD",
              "admin / CHANGE_ME",
              "Grafana's initial admin login, delivered as the grafana-secret Secret. Grafana persists the password on first boot, so changing it here later does NOT rotate it — reset it in Grafana"
            ],
            [
              "GHCR_USER / GHCR_TOKEN",
              "—",
              "Secret. GitHub PAT with read:packages, used to create the ghcr-secret image-pull Secret and to read image tags. Unset falls back to the GitHub Packages token in the operator's ~/.npmrc, and if neither exists the secret is skipped — pulls then go out anonymous and hit ghcr.io's rate limits"
            ],
            [
              "RUSTFS_ROOT_ACCESS_KEY / RUSTFS_ROOT_SECRET_KEY",
              "rustfsadmin / CHANGE_ME",
              "Object-store ROOT credential. Every per-service bucket credential below is minted under it, and pb_check_object_store refuses to provision while either half is empty"
            ],
            [
              "REGISTRY_S3_ACCESS_KEY / REGISTRY_S3_SECRET_KEY",
              "registry-svc / CHANGE_ME",
              "Object-store credential for the image registry's bucket"
            ],
            [
              "LOKI_S3_ACCESS_KEY / LOKI_S3_SECRET_KEY",
              "loki-svc / CHANGE_ME",
              "Object-store credential for Loki's chunk bucket"
            ],
            [
              "THANOS_S3_ACCESS_KEY / THANOS_S3_SECRET_KEY",
              "thanos-svc / CHANGE_ME",
              "Object-store credential for Thanos' metric blocks"
            ],
            [
              "MESSAGE_S3_ACCESS_KEY / MESSAGE_S3_SECRET_KEY",
              "message-svc / CHANGE_ME",
              "Object-store credential for message attachments"
            ],
            [
              "PLUGIN_S3_ACCESS_KEY_ID / PLUGIN_S3_SECRET_ACCESS_KEY",
              "plugin-svc / CHANGE_ME",
              "The plugin service's own object-store user, scoped by the bootstrap Job to exactly plugins (transient build ZIPs), plugin-quarantine (anonymous submissions) and plugin-sources (kept build sources). Deploy-only: mapped into the plugin container as S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY and never given to another service (the Kubernetes app-env split drops it; the plugin pod reads it from rustfs-secret)"
            ],
            [
              "RUSTFS_SSE_S3_MASTER_KEY",
              "CHANGE_ME (generated)",
              "RustFS's SSE-S3 master key, base64 of 32 bytes, read by the RustFS server only. plugin-sources is encrypted at rest with it, and without it RustFS refuses every write to that bucket (the bootstrap Job proves an encrypted write before it exits). Never rotate or lose it: objects written under it cannot be read without it. An rclone object-store mirror holds the decrypted bytes, so restoring from the mirror works under a new key; restoring the raw drives needs this one"
            ],
            [
              "ME_CONFIG_MONGODB_URL",
              "mongodb://…@mongodb:27017/platform?replicaSet=rs0&authSource=admin",
              "Mongo Express' connection string. Carries the Mongo password, so it is a secret"
            ],
            [
              "ME_CONFIG_MONGODB_ENABLE_ADMIN",
              "true",
              "Lets Mongo Express show the admin database"
            ],
            [
              "ME_CONFIG_SITE_BASEURL",
              "/mongo-express/",
              "Path Mongo Express is served under, behind the gateway"
            ]
          ]
        }
      ]
    },
    {
      "id": "operational-tuning",
      "title": "Operational Tuning",
      "blocks": [
        {
          "type": "text",
          "content": "Lower-level knobs read through api-core's shared env readers (envInt / envBool / envStr). Every one has a working default — set them only when you are deliberately tuning a deployment. A test (packages/api-core/test/env-documented.test.ts) fails the build if a variable is read through those readers and is not listed somewhere in this document, so this section cannot silently fall behind the code."
        },
        {
          "type": "text",
          "content": "Alerts & notifications"
        },
        {
          "type": "text",
          "content": "Read by ops-center — except PLATFORM_SCRAPER_INTERVAL_MS (platform) and the process-wide knobs below it (every service)."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "ALERTMANAGER_URL",
              "http://alertmanager:9093",
              "In-cluster Alertmanager base URL ops-center queries for live alerts"
            ],
            [
              "ALERTMANAGER_TIMEOUT_MS",
              "5000",
              "Per-request timeout for Alertmanager queries"
            ],
            [
              "ALERT_DELIVERY_TIMEOUT_MS",
              "5000",
              "Bounded timeout for one alert-destination delivery (and for a manual test send)"
            ],
            [
              "ALERT_EMAIL_DEDUPE_TTL_MS",
              "600000",
              "At-least-once dedupe window for alert email. Alertmanager retries its webhook, so an identical (alert, recipient) inside this window is suppressed"
            ],
            [
              "ALERT_DESTINATION_MAX_LABEL",
              "100",
              "Max characters in an alert destination's label"
            ],
            [
              "ALERT_DESTINATION_MAX_TARGET",
              "2048",
              "Max characters in an alert destination's target (webhook URL / email address)"
            ],
            [
              "ALERT_WEBHOOK_LIMITER_MAX",
              "3000",
              "Requests per window allowed on the Alertmanager relay endpoint. Sized for a burst fan-out, not for human traffic"
            ],
            [
              "ALERT_WEBHOOK_LIMITER_WINDOW_MS",
              "60000",
              "Rate-limit window for the Alertmanager relay endpoint"
            ],
            [
              "OBSERVABILITY_LIMITER_MAX",
              "120",
              "Requests per window on the observability query endpoints (PromQL, logs)"
            ],
            [
              "OBSERVABILITY_LIMITER_WINDOW_MS",
              "60000",
              "Rate-limit window for the observability query endpoints"
            ],
            [
              "ALERT_EMAIL_STATUS_TTL_MS",
              "300000",
              "How long (ms, at least 1000) the \"can this instance send email?\" answer is cached"
            ],
            [
              "ALERT_DELIVERY_FAILURE_NOTIFY_THRESHOLD",
              "3",
              "Consecutive delivery failures to one destination before the org's owners are emailed"
            ],
            [
              "ALERT_DELIVERY_HEALTH_WINDOW_MS",
              "3600000",
              "Window (ms, at least 60000) the delivery-health gauge covers"
            ],
            [
              "ALERT_DELIVERY_HEALTH_INTERVAL_MS",
              "300000",
              "How often (ms, at least 10000) that gauge is recomputed"
            ],
            [
              "ALERT_DELIVERY_STATUS_TTL_MS",
              "2592000000",
              "How long (ms, at least 3600000) an idle destination's delivery status is kept (30 days)"
            ],
            [
              "ALERT_DELIVERY_STATUS_RETENTION_INTERVAL_MS",
              "21600000",
              "Cadence (ms, at least 60000) of the delivery-status retention sweep"
            ],
            [
              "PLATFORM_SCRAPER_INTERVAL_MS",
              "60000",
              "Interval for platform's own metrics scrape loop (org/user counts from its Mongo store; stays on platform)"
            ],
            [
              "READINESS_MONITOR_INTERVAL_MS",
              "15000",
              "Interval at which a service re-probes its dependencies for the readiness endpoint"
            ],
            [
              "READINESS_RETRY_BASE_MS",
              "1000",
              "First delay (ms) before a failed dependency is retried during readiness checks; doubles per attempt"
            ],
            [
              "READINESS_RETRY_MAX_MS",
              "10000",
              "Cap (ms) on that retry delay"
            ],
            [
              "SHUTDOWN_TIMEOUT_MS",
              "15000",
              "Grace period for in-flight requests during coordinated shutdown before the process exits. Honoured by every service"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Auth, sessions & audit"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "AUTH_VERIFICATION_TOKEN_TTL_MS",
              "86400000",
              "Lifetime of an email-verification link (24h)"
            ],
            [
              "AUTH_PASSWORD_RESET_TOKEN_TTL_MS",
              "3600000",
              "Lifetime of a forgot-password link (1h). Single-use and stored only as a SHA-256; shorter than the verification link because it sets a credential. A reset ends every session and revokes every access key"
            ],
            [
              "SESSION_REVOCATION_TTL_SECONDS",
              "3600",
              "How long a published tokenVersion bump is retained in Redis. Must exceed the access-token lifetime or a revocation can lapse before the token it revokes"
            ],
            [
              "AUDIT_RETENTION_DAYS",
              "90",
              "Retention for platform audit events, enforced by the retention prune (which records each chain's signed watermark before deleting)"
            ],
            [
              "AUDIT_RETENTION_PRUNE_INTERVAL_MS",
              "3600000",
              "How often the audit retention prune runs (min 60000)"
            ],
            [
              "LOG_RETENTION_HOURS",
              "720 (30 days)",
              "How long Loki keeps logs, AND how far back a log query may reach — one variable for both, because they were two. loki-config.yml expands it into retention_period (-config.expand-env=true) and ops-center's log controller clamps queries to it. A clamp narrower than retention hides data that exists; a wider one returns an empty tail that reads as \"nothing happened\" rather than \"nothing is kept\", which is why toolchain-drift-contract asserts the two defaults match. Raising it costs object-store space: chunks and index live in the RustFS loki bucket on a 20Gi volume shared with the registry, Thanos blocks and plugin build contexts, so watch PersistentVolumeFillingUp. Hours, not days: h is the suffix proven to parse in that config, and a config Loki cannot read is a Loki that will not start"
            ],
            [
              "MONGO_MAX_POOL",
              "20",
              "Mongo connection-pool ceiling"
            ],
            [
              "MONGO_MIN_POOL",
              "2",
              "Mongo connection-pool floor"
            ],
            [
              "MONGO_SERVER_SELECTION_MS",
              "5000",
              "Mongo server-selection timeout"
            ],
            [
              "MONGO_CONNECT_RETRY_BASE_MS",
              "1000",
              "First backoff delay (ms, at least 100) for platform's boot-time Mongo connect retry; doubles per attempt"
            ],
            [
              "MONGO_CONNECT_RETRY_MAX_MS",
              "10000",
              "Backoff cap (ms, at least 100) for that retry"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Org lifecycle & invitations"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "INVITATION_SWEEP_INTERVAL_MS",
              "3600000",
              "Interval of the expired-invitation reaper (leader-locked)"
            ],
            [
              "INVITATION_REAP_BATCH_SIZE",
              "500",
              "Invitations the reaper expires per pass"
            ],
            [
              "IMPERSONATION_REAP_BATCH_SIZE",
              "500",
              "Impersonation requests the reaper expires per pass"
            ],
            [
              "ORG_DELETION_RETENTION_DAYS",
              "7",
              "Grace period between a soft-deleted org and its hard purge"
            ],
            [
              "ORG_PURGE_SWEEP_INTERVAL_MS",
              "3600000",
              "Interval of the org-purge sweep (leader-locked)"
            ],
            [
              "ORG_PURGE_AUDIT_ARCHIVE_BATCH_SIZE",
              "1000",
              "Audit events an org purge archives per bulk write"
            ],
            [
              "ORG_EXPORT_AUDIT_CAP",
              "50000",
              "Most audit events in one org export; past it the export keeps the newest and reports that it was truncated"
            ],
            [
              "ORG_MAX_SERVICE_ACCOUNTS",
              "50",
              "Most service accounts one org may hold (shown to the org as maxAccounts)"
            ],
            [
              "ORG_MEMBER_SEARCH_MAX_TIME_MS",
              "5000",
              "Mongo maxTimeMS (at least 500) on the member roster search"
            ],
            [
              "ORG_CASCADE_HTTP_TIMEOUT_MS",
              "5000",
              "Per-call timeout for a cascade-outbox delivery to a downstream service"
            ],
            [
              "CASCADE_OUTBOX_INTERVAL_MS",
              "30000",
              "Tick of the leader-locked cascade outbox dispatcher, which delivers every downstream leg of an org purge / user erasure (pipeline, plugin, compliance, message + blobs, reporting, quota, billing, registry) to the owning service's idempotent endpoint"
            ],
            [
              "CASCADE_OUTBOX_BATCH_SIZE",
              "50",
              "Due legs one dispatcher pass delivers"
            ],
            [
              "CASCADE_OUTBOX_MAX_ATTEMPTS",
              "12",
              "Deliveries before a leg is dead-lettered (platform_cascade_dead_total, alert PlatformCascadeLegDead, audit org.cascade.dead)"
            ],
            [
              "CASCADE_OUTBOX_BACKOFF_BASE_MS",
              "30000",
              "First retry delay; doubles per failed attempt"
            ],
            [
              "CASCADE_OUTBOX_BACKOFF_MAX_MS",
              "21600000",
              "Cap on the retry delay (6h)"
            ],
            [
              "CASCADE_OUTBOX_LEASE_MS",
              "600000",
              "How long a leg in delivery is leased before another pass may retry it; must exceed the slowest leg's timeout"
            ],
            [
              "PIPELINE_SERVICE_HOST / PIPELINE_SERVICE_PORT",
              "pipeline / 3000",
              "Where platform's cascade outbox reaches the pipeline service's org-purge leg"
            ],
            [
              "PLUGIN_SERVICE_HOST / PLUGIN_SERVICE_PORT",
              "plugin / 3000",
              "Where platform's cascade outbox reaches the plugin service's org-purge and user-erasure legs"
            ],
            [
              "ORG_CASCADE_REGISTRY_HTTP_TIMEOUT_MS",
              "120000",
              "Timeout for the org-delete cascade's registry leg, which purges the deleted org's private org-<id>/* images. Slower in kind than the other legs (it walks every repo's tags and deletes per manifest), so it gets its own budget rather than failing a correct purge on the shared one. Published public/* copies are never removed — other organizations install them"
            ],
            [
              "DOMAIN_REVERIFY_INTERVAL_MS",
              "86400000",
              "Interval of the domain-ownership re-verification sweep"
            ],
            [
              "DOMAIN_REVERIFY_STALE_MS",
              "604800000",
              "Age at which a verified domain is re-checked (7 days)"
            ],
            [
              "ORG_MAX_DOMAINS",
              "20",
              "Most domain-join domains one org may register"
            ],
            [
              "DOMAIN_DNS_TIMEOUT_MS",
              "4000",
              "Timeout (ms, at least 500) of the domain-ownership DNS TXT lookup"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Billing reconciliation"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "BILLING_PROVISION_RETRY_ATTEMPTS",
              "3",
              "Attempts platform makes, at signup, to create the subscription for a paid plan before marking the org for the reconcile sweep. Only retryable answers (5xx, 408, 429, unreachable) are retried"
            ],
            [
              "BILLING_PROVISION_RETRY_BASE_MS",
              "200",
              "Base backoff between those attempts (linear: base, 2×base, …)"
            ],
            [
              "BILLING_RECONCILE_INTERVAL_MS",
              "300000",
              "Interval of platform's leader-locked billing-reconcile sweep, which retries every org whose signup subscription is still pending; it also runs once at start. 0 disables the sweep entirely (markers then stay, and BillingReconcileStuck fires)"
            ],
            [
              "BILLING_RECONCILE_BATCH_SIZE",
              "50",
              "Pending orgs one sweep processes, oldest first; the rest roll to the next sweep"
            ],
            [
              "BILLING_RECONCILE_JITTER_MS",
              "250",
              "Random per-org delay inside a sweep, so a recovering billing service isn't hit all at once"
            ],
            [
              "BILLING_PLAN_NOT_FOUND_RETRY_MS",
              "86400000 (24 h)",
              "How long a 404 \"plan not found\" keeps being retried, from the org's first attempt, before it counts as a refusal (at least 60000). Covers a plan catalog still seeding on a fresh install, or a plan being renamed"
            ],
            [
              "BILLING_ENTITLEMENT_DRIFT_INTERVAL_MS",
              "86400000 (1 day)",
              "Interval of the billing service's own entitlement-drift sweep"
            ],
            [
              "BILLING_ENTITLEMENT_DRIFT_MAX_PER_TICK",
              "100",
              "Subscriptions examined per entitlement-drift tick"
            ],
            [
              "BILLING_ENTITLEMENT_DRIFT_RETRY_BASE_MS",
              "900000",
              "Base backoff (ms, at least 1000) before a failed drift check is retried; doubles per failure"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Compliance"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "COMPLIANCE_MAX_REGEX_LENGTH",
              "100",
              "Max length of a rule-authored regex pattern. Authoring hygiene — it is not the ReDoS bound"
            ],
            [
              "COMPLIANCE_REGEX_TIMEOUT_MS",
              "50",
              "Hard wall-clock deadline for one rule-authored regex match. A match that exceeds it is aborted and treated as a violation (fail-closed)"
            ],
            [
              "COMPLIANCE_NOTIFY_TIMEOUT_MS",
              "5000",
              "Per-channel timeout for a compliance notification delivery"
            ],
            [
              "COMPLIANCE_AUDIT_RETENTION_DAYS",
              "180",
              "Retention for compliance check-log rows, finished scans and notification-log rows"
            ],
            [
              "COMPLIANCE_AUDIT_PRUNE_INTERVAL_MS",
              "86400000",
              "Cadence (ms, at least 60000) of that retention prune"
            ],
            [
              "COMPLIANCE_AUDIT_PRUNE_STARTUP_DELAY_MS",
              "60000",
              "Delay (ms) before the first prune after boot"
            ],
            [
              "COMPLIANCE_EXEMPTION_EXPIRY_WARN_DAYS",
              "7",
              "Days ahead of an exemption's expiresAt the daily expiry sweep warns the org (1–90)"
            ],
            [
              "COMPLIANCE_EXEMPTION_EXPIRY_INTERVAL_MS",
              "86400000",
              "Cadence (ms, at least 60000) of the exemption expiry sweep"
            ],
            [
              "COMPLIANCE_EXEMPTION_EXPIRY_STARTUP_DELAY_MS",
              "90000",
              "Delay (ms) before the first expiry sweep after boot"
            ],
            [
              "COMPLIANCE_MAX_ATTRIBUTE_DEPTH",
              "10",
              "Max nesting depth of a validation request's attribute object"
            ],
            [
              "COMPLIANCE_MAX_ATTRIBUTE_KEYS",
              "100",
              "Max keys in a validation request's attribute object"
            ],
            [
              "COMPLIANCE_SCAN_CONCURRENCY",
              "10",
              "Entities evaluated in parallel during a compliance scan"
            ],
            [
              "COMPLIANCE_SCAN_ENTITY_PAGE_SIZE",
              "1000",
              "Rows read per page while enumerating scan targets"
            ],
            [
              "COMPLIANCE_SCAN_ENTITY_MAX_TOTAL",
              "100000",
              "Hard ceiling on entities examined by one scan"
            ],
            [
              "COMPLIANCE_SCAN_PROGRESS_BATCH_SIZE",
              "10",
              "Entities processed between scan-progress writes"
            ],
            [
              "COMPLIANCE_PREVIEW_ENTITY_CAP",
              "1000",
              "Most entities a rule-impact preview evaluates (1–100000); a larger set is reported as truncated"
            ],
            [
              "COMPLIANCE_PREVIEW_CONCURRENCY",
              "20",
              "Entities a preview evaluates in parallel (1–200)"
            ],
            [
              "COMPLIANCE_SERVICE_TIMEOUT_MS",
              "5000",
              "Platform's timeout when calling the compliance service"
            ],
            [
              "MESSAGE_SERVICE_TIMEOUT_MS",
              "5000",
              "Platform's timeout when calling the message service"
            ],
            [
              "REPORTING_SERVICE_TIMEOUT_MS",
              "5000",
              "Platform's timeout when telling reporting that a member left (so the stakeholder reports they owned stop)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Quotas"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLAN_TIER_DEVELOPER_LABEL",
              "Developer",
              "Display label for the developer tier"
            ],
            [
              "PLAN_TIER_PRO_LABEL",
              "Pro",
              "Display label for the pro tier"
            ],
            [
              "PLAN_TIER_TEAM_LABEL",
              "Team",
              "Display label for the team tier"
            ],
            [
              "PLAN_TIER_BUSINESS_LABEL",
              "Business",
              "Display label for the business tier"
            ],
            [
              "PLAN_TIER_ENTERPRISE_LABEL",
              "Enterprise",
              "Display label for the enterprise tier"
            ],
            [
              "QUOTA_DEFAULT_DASHBOARDS",
              "developer-tier value",
              "Dashboard limit for an org with no tier resolved"
            ],
            [
              "QUOTA_DEFAULT_ALERT_RULES",
              "developer-tier value",
              "Alert-rule limit for an org with no tier resolved"
            ],
            [
              "QUOTA_DEFAULT_ALERT_DESTINATIONS",
              "developer-tier value",
              "Alert-destination limit for an org with no tier resolved"
            ],
            [
              "QUOTA_DEFAULT_IDP_CONFIGS",
              "developer-tier value",
              "IdP-config limit for an org with no tier resolved"
            ],
            [
              "QUOTA_DEFAULT_LISTINGS",
              "developer-tier value",
              "Plugin-ecosystem listing limit for an org with no tier resolved"
            ],
            [
              "QUOTA_DEFAULT_STORAGE_BYTES",
              "developer-tier value",
              "Registry-storage limit for an org with no tier resolved"
            ],
            [
              "QUOTA_AT_RISK_CACHE_TTL_MS",
              "60000",
              "TTL of the \"orgs near their limit\" summary cache"
            ],
            [
              "QUOTA_POOL_FALLBACK_TTL_MS",
              "60000",
              "TTL of the cached pooled-root fallback used when the hierarchy lookup fails"
            ],
            [
              "QUOTA_USAGE_EVENT_RETENTION_DAYS",
              "90",
              "Days the quota usage ledger keeps its rows: the hourly buckets behind \"what used this\" and its CSV export (quota_usage_buckets, sized by distinct active principal × route × pipeline per hour — ~32 MB for 50 active combinations over 90 days) and the raw per-event rows kept for denials, overshoots and refunds (quota_usage_events). Mongo TTL indexes read at index-build time: on an existing install hour_1 and at_1 must be dropped and rebuilt for a change to apply"
            ],
            [
              "QUOTA_THRESHOLD_NOTICES_ENABLED",
              "true",
              "Deploy-wide switch for the 80% / 100% quota notices (org inbox + the account's quota.threshold webhook). Accounts opt out individually from their quota page"
            ],
            [
              "QUOTA_STORAGE_USAGE_CACHE_TTL_MS",
              "60000",
              "How long the quota service keeps a registry storage-usage reading (and a failed one) for the dashboard's storageBytes.used"
            ],
            [
              "QUOTA_CACHE_MAX_ENTRIES",
              "10000",
              "Size limit (at least 100) on each of the quota service's per-pod caches; the oldest entry is dropped first"
            ],
            [
              "QUOTA_AI_CONTROLS_CACHE_TTL_MS",
              "30000",
              "How long (ms) an org's AI controls are cached"
            ],
            [
              "QUOTA_NOTICE_SETTINGS_CACHE_TTL_MS",
              "60000",
              "How long (ms) an org's quota-notice settings are cached"
            ],
            [
              "QUOTA_STORAGE_USAGE_TIMEOUT_MS",
              "3000",
              "Timeout (ms) of the registry storage-usage read"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Dashboards"
        },
        {
          "type": "text",
          "content": "Read by ops-center, which owns dashboards since the split from platform."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "DASHBOARD_MAX_NAME",
              "150",
              "Max characters in a dashboard name"
            ],
            [
              "DASHBOARD_MAX_DESCRIPTION",
              "1000",
              "Max characters in a dashboard description"
            ],
            [
              "DASHBOARD_MAX_PANELS",
              "50",
              "Max panels in one dashboard"
            ],
            [
              "DASHBOARD_MAX_PANEL_TITLE",
              "200",
              "Max characters in a panel title"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin upload safety"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLUGIN_MAX_EXTRACT_ENTRIES",
              "10000",
              "Max entries extracted from an uploaded plugin archive (zip-bomb guard)"
            ],
            [
              "PLUGIN_MAX_EXTRACT_RATIO",
              "50",
              "Max uncompressed:compressed ratio allowed for an uploaded archive"
            ],
            [
              "PLUGIN_MAX_EXTRACT_BYTES",
              "upload cap × ratio",
              "Absolute ceiling on bytes extracted from one archive"
            ],
            [
              "PLUGIN_MAX_YAML_BYTES",
              "1048576",
              "Max size (bytes, 1 MiB) of a plugin's config.yaml / plugin-spec.yaml, checked before parsing (oversized-input / billion-laughs guard)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Reporting retention"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "REPORTING_RETENTION_STARTUP_DELAY_MS",
              "120000",
              "Delay before the first retention sweep after boot"
            ],
            [
              "REPORTING_RETENTION_LOCK_TTL_MS",
              "120000",
              "Leader-lock TTL held while a retention sweep runs"
            ],
            [
              "REPORTING_RETENTION_BATCH_SIZE",
              "1000",
              "Rows deleted per retention batch"
            ],
            [
              "REPORTING_RETENTION_MAX_BATCHES",
              "50",
              "Max batches per table per sweep, so one sweep can't run unbounded"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Service-to-service resilience"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "S2S_BREAKER_ENABLED",
              "true",
              "Enable the service-to-service circuit breaker"
            ],
            [
              "S2S_BREAKER_THRESHOLD",
              "5",
              "Consecutive failures before the breaker opens for a peer"
            ],
            [
              "S2S_BREAKER_COOLDOWN_MS",
              "10000",
              "How long the breaker stays open before a trial request"
            ],
            [
              "ASK_HTTP_TIMEOUT_MS",
              "30000",
              "Timeout for the ask agent's ordinary internal HTTP calls (reads, compliance dry-runs). A DELEGATED generation (/pipelines/generate, /plugins/generate, …) waits AI_REQUEST_TIMEOUT_MS + 30s instead (never less than this value), because the peer has already reserved an aiCalls slot for it. Every call is also cancelled when the client disconnects."
            ],
            [
              "ASK_MAX_OUTPUT_TOKENS",
              "2048",
              "Cap on the tokens one Ask model step may generate (min 64) — bounds the cost of the turn's own aiCalls slot"
            ],
            [
              "ASK_MAX_TURN_GENERATIONS",
              "2",
              "How many charged generations (propose_pipeline / propose_plugin / their from-repo forms / propose_template) one agent turn may START (1-10). Each draws its own aiCalls slot, and one model step can call several tools, so the step bound does not cap them; past this a generating tool declines. Refusals count ask_turn_generation_budget_refused_total."
            ],
            [
              "ASK_MODEL_PROBE_TIMEOUT_MS",
              "2500",
              "Timeout (min 200) for the live check GET /ask-agent/availability?probe=true makes against the self-hosted model (GET {OPENAI_COMPATIBLE_BASE_URL}/models). The AI create forms (Git URL, From prompt, plugin builder) wait on it to choose the Local model's route, so keep it short; a timeout counts as \"not responding\"."
            ],
            [
              "ASK_AVAILABILITY_RATE_LIMIT_PER_MIN",
              "30",
              "Per-user cap (min 1) on GET /ask-agent/availability, applied on top of the per-org ASK_RATE_LIMIT_PER_MIN. With ?probe=true that route reaches the self-hosted model server, so it gets a limit of its own."
            ],
            [
              "ASK_MODEL_PROBE_CACHE_MS",
              "15000",
              "How long one live-check answer (reachable or not) is reused before the model server is asked again (min 0). Concurrent callers also share one in-flight check, so opening forms cannot flood the model server."
            ],
            [
              "ASK_DRAFT_OUTCOME_TIMEOUT_MS",
              "3000",
              "Timeout (ms, at least 100) of the ask agent's draft-outcome write to the quota service"
            ],
            [
              "MAX_PAGE_OFFSET",
              "100000",
              "Hard ceiling on ?offset= across paginated endpoints — bounds a deep-paging scan"
            ]
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/environment-variables.md"
};
