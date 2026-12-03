// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Standardized error codes used across all API microservices.
 * Use these codes in error responses for consistent client handling.
 *
 * Each HTTP status category has one primary code. Use the `details`
 * field in error responses for sub-type information (e.g. which quota
 * was exceeded, which field failed validation).
 */
export enum ErrorCode {
  // Authentication errors (401)
  UNAUTHORIZED = 'UNAUTHORIZED',
  // The four TOKEN_* codes say the ACCESS TOKEN is no good — and they are the
  // only 401s a client answers with a token refresh and a retry. Every 401
  // about the session's access token must carry one of them.
  TOKEN_EXPIRED = 'TOKEN_EXPIRED',
  TOKEN_INVALID = 'TOKEN_INVALID',
  TOKEN_MISSING = 'TOKEN_MISSING',
  TOKEN_REVOKED = 'TOKEN_REVOKED',
  /** A credential the request PRESENTED was refused — a wrong password, or a
   *  passkey or second-factor sign-in that did not verify. Deliberately opaque
   *  (it never says which part was wrong), and never an access-token problem:
   *  the client shows the refusal and must not refresh and re-send it, which
   *  would count the same wrong credential twice toward the lockout. */
  INVALID_CREDENTIALS = 'INVALID_CREDENTIALS',
  /** The session is not MFA-grade (`aal` below the route's `minAssurance`).
   *  The client sends the person to enrol / sign in again with a second
   *  factor — it must NOT sign them out or retry a token refresh, since a
   *  refresh can never raise the assurance level. */
  MFA_REQUIRED = 'MFA_REQUIRED',
  /** The session is MFA-grade but its `auth_time` is older than the route's
   *  `maxAge` — the person must authenticate again (not merely refresh). */
  REAUTH_REQUIRED = 'REAUTH_REQUIRED',
  /** A step-up-gated route was called without an `X-Step-Up-Token`. */
  STEP_UP_REQUIRED = 'STEP_UP_REQUIRED',
  /** The step-up token failed verification (forged, expired, wrong shape). */
  STEP_UP_INVALID = 'STEP_UP_INVALID',
  /** The step-up token was issued to a different user than the session's. */
  STEP_UP_MISMATCH = 'STEP_UP_MISMATCH',
  /** The step-up token's `jti` was already spent (single-use). */
  STEP_UP_REPLAY = 'STEP_UP_REPLAY',
  /** The step-up was earned by a factor the route does not accept
   *  (`details.methods` names the ones it does). */
  STEP_UP_METHOD_REQUIRED = 'STEP_UP_METHOD_REQUIRED',

  // Authorization errors (403)
  INSUFFICIENT_PERMISSIONS = 'INSUFFICIENT_PERMISSIONS',
  /** A machine credential (service principal, org service account, or an
   *  exchanged access key) reached a route that requires a person. */
  HUMAN_SESSION_REQUIRED = 'HUMAN_SESSION_REQUIRED',
  /** A bootstrap-admin enrolment session (`mfaEnrollmentPending`) reached a
   *  route outside the enrolment / sign-out / setup allowlist. */
  MFA_ENROLLMENT_REQUIRED = 'MFA_ENROLLMENT_REQUIRED',
  /** An org service account reached a step-up-gated route — there is no person
   *  behind it to re-verify, so it can never pass. */
  STEP_UP_NOT_AVAILABLE = 'STEP_UP_NOT_AVAILABLE',
  /** A read-only impersonation token (`impersonationReadOnly`) attempted a
   *  state-changing request (anything but GET/HEAD/OPTIONS). */
  IMPERSONATION_READ_ONLY = 'IMPERSONATION_READ_ONLY',
  /** A plugin-ecosystem governance route (docs/runbooks/ecosystem-moderation.md)
   *  was called from an active org other than the system org — a token minted in
   *  a tenant org is refused even for the same user. Switch to the system org. */
  SYSTEM_ORG_REQUIRED = 'SYSTEM_ORG_REQUIRED',
  /** A non-system org tried to create a plugin under a managed toolchain name
   *  (`MANAGED_TOOLCHAIN_PLUGINS`: `pipeline-bootstrap`, `cdk-synth`). A custom
   *  synth environment is published under another name. */
  PLUGIN_MANAGED_NAME_RESERVED = 'PLUGIN_MANAGED_NAME_RESERVED',
  /** The publisher hasn't accepted the CURRENT publisher terms version, so it
   *  can't submit new requests (existing listings are unaffected). */
  PUBLISHER_TERMS_REQUIRED = 'PUBLISHER_TERMS_REQUIRED',
  /** Publishing is done from the ROOT org; a team org can't own a publisher or
   *  submit requests. */
  PUBLISHER_ROOT_ORG_REQUIRED = 'PUBLISHER_ROOT_ORG_REQUIRED',
  /** The publisher is suspended by the system org. */
  PUBLISHER_SUSPENDED = 'PUBLISHER_SUSPENDED',
  /** The organization's administrators switched AI features off (`aiEnabled: false`
   *  on the org's AI configuration). Every AI entry point refuses with it. */
  AI_DISABLED = 'AI_DISABLED',
  /** Tenant publishing is switched off on this instance (`PLUGIN_PUBLISHING_ENABLED`). */
  PLUGIN_PUBLISHING_DISABLED = 'PLUGIN_PUBLISHING_DISABLED',
  /** Review writes are switched off on this instance (`PLUGIN_REVIEWS_ENABLED`):
   *  reviews stay readable, nothing new is written. */
  PLUGIN_REVIEWS_DISABLED = 'PLUGIN_REVIEWS_DISABLED',
  /** A member of the publisher's own organization tried to review (or vote on a
   *  review of) one of its listings (self-promotion). */
  REVIEW_SELF_PROMOTION = 'REVIEW_SELF_PROMOTION',
  /** Separation of duties: the caller may not decide this request —
   *  it came from an org they belong to, they uploaded the version, or they
   *  gave the first of two approvals. */
  SEPARATION_OF_DUTIES = 'SEPARATION_OF_DUTIES',
  ORG_MISMATCH = 'ORG_MISMATCH',
  COMPLIANCE_VIOLATION = 'COMPLIANCE_VIOLATION',

  // Not found errors (404)
  NOT_FOUND = 'NOT_FOUND',
  ORG_NOT_FOUND = 'ORG_NOT_FOUND',
  /** The email given to "add member" has no account. Distinct from NOT_FOUND
   *  because it is ACTIONABLE: the caller's intent is satisfiable by sending an
   *  invitation, and a bare 404 named no way forward. */
  USER_NOT_REGISTERED = 'USER_NOT_REGISTERED',
  /** The anonymous plugin submission API is off on this instance
   *  (`ANONYMOUS_SUBMISSIONS_ENABLED`, or outbound email isn't configured) —
   *  answered as a plain 404 (docs/plugin-publishing.md). */
  SUBMISSIONS_DISABLED = 'SUBMISSIONS_DISABLED',

  // Validation errors (400)
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  MISSING_REQUIRED_FIELD = 'MISSING_REQUIRED_FIELD',
  /** A proof-of-work answer is missing, malformed, expired, too easy, wrong,
   *  or was already used (anonymous submissions). */
  PROOF_OF_WORK_INVALID = 'PROOF_OF_WORK_INVALID',
  TEMPLATE_UNKNOWN_PATH = 'TEMPLATE_UNKNOWN_PATH',
  TEMPLATE_CYCLE = 'TEMPLATE_CYCLE',
  TEMPLATE_PARSE_ERROR = 'TEMPLATE_PARSE_ERROR',
  TEMPLATE_TYPE_MISMATCH = 'TEMPLATE_TYPE_MISMATCH',
  TEMPLATE_SECRETS_RESERVED = 'TEMPLATE_SECRETS_RESERVED',
  TEMPLATE_CONTRACT_VIOLATION = 'TEMPLATE_CONTRACT_VIOLATION',
  TEMPLATE_SIZE_EXCEEDED = 'TEMPLATE_SIZE_EXCEEDED',
  TEMPLATE_VALIDATION_FAILED = 'TEMPLATE_VALIDATION_FAILED',
  /** A managed toolchain name in a publish, submission, listing or install path:
   *  managed releases are never listed in the ecosystem. */
  PLUGIN_MANAGED_NOT_LISTABLE = 'PLUGIN_MANAGED_NOT_LISTABLE',
  /** An upload of a prerelease (`-dev.N`) version of a managed toolchain name:
   *  a release version is always a plain semver. */
  PLUGIN_MANAGED_PRERELEASE = 'PLUGIN_MANAGED_PRERELEASE',
  /** A generic plugin route (update, deprecate/yank, delete, purge) was called on
   *  a managed toolchain name — for the system org too. Release lifecycle lives
   *  only in the Toolchain console, which acts on both halves at once. */
  TOOLCHAIN_USE_CONSOLE = 'TOOLCHAIN_USE_CONSOLE',
  // Pipeline toolchain releases.
  /** The CLI could not resolve the bootstrap image (there is no fallback image) — unreachable platform,
   *  no default, a deleted pin, a signature failure, or a local-spec deploy
   *  without `--toolchain-file`. Never falls back. */
  BOOTSTRAP_IMAGE_UNRESOLVED = 'BOOTSTRAP_IMAGE_UNRESOLVED',
  /** No platform default release exists. Never "highest version". */
  TOOLCHAIN_NO_DEFAULT = 'TOOLCHAIN_NO_DEFAULT',
  /** The resolver found halves with different release versions — a bug, never served. */
  TOOLCHAIN_PAIR_MISMATCH = 'TOOLCHAIN_PAIR_MISMATCH',
  /** A pin or org default names a release that is not eligible at set time. */
  TOOLCHAIN_RELEASE_NOT_ELIGIBLE = 'TOOLCHAIN_RELEASE_NOT_ELIGIBLE',
  /** A managed `cdk-synth` step carries its own version; pin the release instead. */
  TOOLCHAIN_PIN_VIA_RELEASE = 'TOOLCHAIN_PIN_VIA_RELEASE',
  /** Yanking the platform default with no live previous default to restore. */
  TOOLCHAIN_DEFAULT_REQUIRED = 'TOOLCHAIN_DEFAULT_REQUIRED',
  /** `expectedCurrentDefault` did not match the current platform default. */
  TOOLCHAIN_DEFAULT_CHANGED = 'TOOLCHAIN_DEFAULT_CHANGED',
  /** A second fresh-install initial-default call. */
  TOOLCHAIN_INITIAL_ALREADY_SET = 'TOOLCHAIN_INITIAL_ALREADY_SET',
  /** Guards on setting the platform default — one code per guard. */
  TOOLCHAIN_GUARD_UNSCANNED = 'TOOLCHAIN_GUARD_UNSCANNED',
  TOOLCHAIN_GUARD_VULN_FLOOR = 'TOOLCHAIN_GUARD_VULN_FLOOR',
  TOOLCHAIN_GUARD_METADATA = 'TOOLCHAIN_GUARD_METADATA',
  TOOLCHAIN_GUARD_PAIR_INCOMPLETE = 'TOOLCHAIN_GUARD_PAIR_INCOMPLETE',
  TOOLCHAIN_GUARD_CANARY_GATE = 'TOOLCHAIN_GUARD_CANARY_GATE',

  // Client too old (426)
  /** The pipeline-manager CLI is older than the platform's
   *  `PIPELINE_MANAGER_MIN_VERSION`; the fix is `pipeline-manager --upgrade`. */
  CLIENT_UPGRADE_REQUIRED = 'CLIENT_UPGRADE_REQUIRED',

  // Quota/Rate limit errors (429)
  QUOTA_EXCEEDED = 'QUOTA_EXCEEDED',
  /** The caller's per-member share of the org's `aiCalls` (org setting
   *  `aiCallsPerMemberPct`) is spent for this period — the org itself may have headroom. */
  AI_MEMBER_SHARE_EXCEEDED = 'AI_MEMBER_SHARE_EXCEEDED',
  /** The org's per-period AI token budget (org setting `aiTokenBudget`) is spent. */
  AI_TOKEN_BUDGET_EXCEEDED = 'AI_TOKEN_BUDGET_EXCEEDED',
  RATE_LIMIT_EXCEEDED = 'RATE_LIMIT_EXCEEDED',
  /** An anonymous submitter (per verified email, or per client IP) is at the
   *  rolling 24-hour submission cap. */
  SUBMISSION_LIMIT = 'SUBMISSION_LIMIT',

  // Payload errors (413)
  PAYLOAD_TOO_LARGE = 'PAYLOAD_TOO_LARGE',

  // Precondition errors (412)
  /** An optimistic-concurrency write lost: the row changed since the caller
   *  read it (its `updatedAt` no longer matches the expected one). Re-read and retry. */
  PRECONDITION_FAILED = 'PRECONDITION_FAILED',

  // Conflict errors (409)
  CONFLICT = 'CONFLICT',
  DUPLICATE_ENTRY = 'DUPLICATE_ENTRY',
  /** A request with the same Idempotency-Key is still being processed. Retry
   *  shortly: the original's answer is then replayed. Never a business conflict. */
  IDEMPOTENCY_IN_PROGRESS = 'IDEMPOTENCY_IN_PROGRESS',
  /** A plugin image's cosign signature (or its signed SBOM attestation) did
   *  not verify against the platform's plugin-signing key — the registry
   *  content no longer matches what the platform built and signed. */
  IMAGE_VERIFICATION_FAILED = 'IMAGE_VERIFICATION_FAILED',
  /** The plugin version is immutable — a publish request references it
   *  (`frozen_at` set) or it is published to a listing — so it can be neither
   *  re-uploaded, edited nor deleted (docs/plugin-publishing.md). */
  PLUGIN_VERSION_FROZEN = 'PLUGIN_VERSION_FROZEN',
  /** The plugin version is referenced by one of the org's pipelines, or published
   *  to an ecosystem listing; deleting it needs `?force=true` plus a step-up. */
  PLUGIN_VERSION_IN_USE = 'PLUGIN_VERSION_IN_USE',
  /** A freeze named an image digest that is not the version's stored digest
   *  (fail closed: what was requested is not what would be published). */
  PLUGIN_DIGEST_MISMATCH = 'PLUGIN_DIGEST_MISMATCH',
  /** A re-upload of an existing (name, version) of a managed toolchain name:
   *  a release is immutable — build a new version instead. */
  PLUGIN_VERSION_IMMUTABLE = 'PLUGIN_VERSION_IMMUTABLE',
  /** A publish request needs the org's publisher profile, which doesn't exist
   *  yet (docs/plugin-publishing.md). Claim a handle first. */
  PUBLISHER_REQUIRED = 'PUBLISHER_REQUIRED',
  /** The requested publisher handle is reserved (Official/Verified
   *  reservations, confusables). Submit a `claim` request instead. */
  PUBLISHER_HANDLE_RESERVED = 'PUBLISHER_HANDLE_RESERVED',
  /** A publish request failed a submit gate (public visibility, SPDX license,
   *  README, signature, scan, vulnerability gate …); `details.gates` lists them. */
  PUBLISH_GATE_FAILED = 'PUBLISH_GATE_FAILED',
  /** A Verified-publisher application (or its decision) from an org whose plan
   *  lacks the `verified_publisher` feature (Team+, docs/plugin-publishing.md). */
  VERIFIED_PLAN_REQUIRED = 'VERIFIED_PLAN_REQUIRED',
  /** A Verified-publisher application from an org with no DNS-verified domain. */
  VERIFIED_DOMAIN_REQUIRED = 'VERIFIED_DOMAIN_REQUIRED',
  /** A Verified-publisher application from an org whose owner has no second
   *  factor (passkey or authenticator app). */
  VERIFIED_OWNER_MFA_REQUIRED = 'VERIFIED_OWNER_MFA_REQUIRED',
  /** A plugin reference names an ecosystem listing the org hasn't installed (or
   *  whose install is pending, denied, or doesn't cover the version asked for;
   *  `details.reason`) — docs/plugin-publishing.md */
  PLUGIN_NOT_INSTALLED = 'PLUGIN_NOT_INSTALLED',
  /** The org's consumption policy refuses the listing: its tier isn't allowed,
   *  the listing is blocked, or an advisory blocks the version (`details.reason`). */
  PLUGIN_BLOCKED_BY_POLICY = 'PLUGIN_BLOCKED_BY_POLICY',
  /** The listing or version can't be used: yanked, suspended, or paused for new
   *  installs (`details.reason`). */
  PLUGIN_UNAVAILABLE = 'PLUGIN_UNAVAILABLE',
  /** An auto-created placeholder plugin can't take the name of a listed plugin
   * — install the listing instead. */
  PLUGIN_NAME_LISTED = 'PLUGIN_NAME_LISTED',
  /** An anonymous submission names a community listing another submitter owns,
   *  a reserved name, an Official/Verified listing's name, or one confusable
   *  with a top listing; `details.reason` says which. */
  NAME_TAKEN = 'NAME_TAKEN',
  /** An UNQUALIFIED reference names a plugin the org DELETED: refused rather
   *  than silently falling through to a same-named listing, which would swap the
   *  image a pipeline runs without anyone choosing it (`details.state: 'deleted'`). */
  PLUGIN_DELETED = 'PLUGIN_DELETED',
  /** approve / reject / retry on a remediation not in a stage that allows it
   *  (`details.stage`). */
  REMEDIATION_STAGE_CONFLICT = 'REMEDIATION_STAGE_CONFLICT',
  /** approve / retry of a plugin remediation while the org's
   *  pluginRemediation.mode is `off` (nothing would run for it). */
  PLUGIN_REMEDIATION_MODE_OFF = 'PLUGIN_REMEDIATION_MODE_OFF',
  /** A pipeline elected `apply` for plugin security fixes while its root org
   *  disallows pipeline apply (pluginRemediation.allowPipelineApply = false)
   *  and the org default is not `apply`. */
  PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED = 'PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED',
  /** A remediation proposal was applied while plugin security fixes are off
   *  for the pipeline (its effective rollout — pipeline, team, root — is `off`). */
  PIPELINE_REMEDIATION_OFF = 'PIPELINE_REMEDIATION_OFF',
  /** An org slug change: a slug is set once, at creation — it names the
   *  org's pipelines (their organization identity) and runner prefixes. */
  ORG_SLUG_IMMUTABLE = 'ORG_SLUG_IMMUTABLE',
  /** A pipeline write named an organization other than its identity: a
   *  create's must be the caller's org identity (its slug; a team's
   *  `<root-slug>-<team-slug>`), an update's the stored one
   *  (`details.expected`). */
  PIPELINE_ORGANIZATION_MISMATCH = 'PIPELINE_ORGANIZATION_MISMATCH',
  /** A project or pipeline name the derived AWS names cannot carry: a
   *  character outside the allowed set, or too long for CodePipeline's
   *  100-character name (`details.field`, `details.maxLength`). */
  PIPELINE_NAME_INVALID = 'PIPELINE_NAME_INVALID',
  /** An update changed a pipeline's project: it is fixed at create (it is the
   *  pipeline's slot). */
  PIPELINE_PROJECT_IMMUTABLE = 'PIPELINE_PROJECT_IMMUTABLE',
  /** A write would change the CodePipeline or stack name of a pipeline that is
   *  already registered as deployed: the new names would deploy a second stack
   *  and orphan the first (`details.current`, `details.next`). */
  PIPELINE_IDENTITY_FROZEN = 'PIPELINE_IDENTITY_FROZEN',
  /** A create's project maps to the same (sanitized) slot as an existing
   *  pipeline's different project (`spring-boot` vs `spring_boot`;
   *  `details.existingProject`). */
  PIPELINE_PROJECT_COLLISION = 'PIPELINE_PROJECT_COLLISION',
  /** A create's (project, organization) slot already holds a pipeline
   *  (`details.pipelineId`, `details.pipelineName`, `details.normalized`). */
  PIPELINE_ALREADY_EXISTS = 'PIPELINE_ALREADY_EXISTS',
  /** A pipeline write's `synth.source` is missing or unusable — e.g. a
   *  `codestar` source without a valid CodeConnections `connectionArn`
   *  (`details.field`). */
  PIPELINE_SOURCE_INVALID = 'PIPELINE_SOURCE_INVALID',
  /** The Git provider answered 401/403/404 for a repository: it is private
   *  (no token, or one that cannot read it) or does not exist. */
  REPOSITORY_NOT_ACCESSIBLE = 'REPOSITORY_NOT_ACCESSIBLE',
  /** The Git provider answered the repository's metadata read with a redirect:
   *  it was renamed or moved, and the person must use its current URL. */
  REPOSITORY_MOVED = 'REPOSITORY_MOVED',
  /** The Git provider's limit on repository reads is used up (GitHub's 403 with
   *  no requests remaining, or a 429) — not the platform's own limiter.
   *  `details.resetAt` (ISO) when the provider said when it resets; a token raises it. */
  REPOSITORY_RATE_LIMITED = 'REPOSITORY_RATE_LIMITED',
  /** Generate from Git was asked to read a repository with the org's stored
   *  GitHub token, and no pipeline runner can (none usable, one that needs an
   *  update, or one that can't be reached) or no token is stored — `details.reason`. */
  REPOSITORY_STORED_TOKEN_UNAVAILABLE = 'REPOSITORY_STORED_TOKEN_UNAVAILABLE',
  /** A from-URL generation / analysis asked to read the repository through a
   *  CodeConnections connection (`repoRead: 'connection'`) and it didn't happen:
   *  no runner can, the runner refused the connection, the clone failed, or it
   *  took too long — `details.reason` (and `refusal` / `updateCommand`). */
  REPOSITORY_CONNECTION_READ_FAILED = 'REPOSITORY_CONNECTION_READ_FAILED',
  /** Plugin security fixes are turned off on this deployment by its operator
   *  (`PLUGIN_REMEDIATION_ENABLED=false`). */
  PLUGIN_REMEDIATION_DISABLED = 'PLUGIN_REMEDIATION_DISABLED',
  /** A by-name delete / restore / purge holds the name's lock: uploads and
   *  builds of the name are refused until it finishes. */
  PLUGIN_NAME_LOCKED = 'PLUGIN_NAME_LOCKED',

  // Plugin build outcomes (422) — terminal build failures, reported on the build
  // stream and in the build's failure record, never answered on a request.
  /** The built image could not be vulnerability-scanned after every retry, so
   *  nothing was persisted (docs/plugin-publishing.md). */
  IMAGE_SCAN_UNAVAILABLE = 'IMAGE_SCAN_UNAVAILABLE',
  /** The built image has more fixable Critical findings than the platform
   *  floor `PLUGIN_VULN_MAX_FINDINGS`; the message lists them with their fixes. */
  PLUGIN_VULN_GATE = 'PLUGIN_VULN_GATE',
  /** An upload whose NAME would override a listing or the parent org's plugin,
   *  refused because the consumption policy says `shadowing: deny`. */
  PLUGIN_NAME_SHADOWS = 'PLUGIN_NAME_SHADOWS',

  // Billing errors
  PAYMENT_METHOD_REQUIRED = 'PAYMENT_METHOD_REQUIRED', // 402
  DISCOUNT_CEILING_EXCEEDED = 'DISCOUNT_CEILING_EXCEEDED', // 400
  DISCOUNT_NOT_FOUND = 'DISCOUNT_NOT_FOUND', // 404
  DISCOUNT_INACTIVE = 'DISCOUNT_INACTIVE', // 409
  PLAN_OVER_CAP = 'PLAN_OVER_CAP', // 409
  ADDON_OVER_CAP = 'ADDON_OVER_CAP', // 409

  // Server errors (500)
  INTERNAL_ERROR = 'INTERNAL_ERROR',
  DATABASE_ERROR = 'DATABASE_ERROR',

  // Not implemented (501) — the configured provider has no such capability
  NOT_IMPLEMENTED = 'NOT_IMPLEMENTED',

  // Bad gateway (502)
  /** The AI model answered, but its answer is not a usable structured result: it
   *  was cut off at the output limit, was not valid JSON, or did not match the
   *  requested format — or the prompt cannot fit the model's context window.
   *  `details.reason`: `truncated` \| `invalid-json` \| `schema-mismatch` \|
   *  `no-output` \| `context-overflow`. */
  AI_OUTPUT_INVALID = 'AI_OUTPUT_INVALID',

  // Service unavailable (503)
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
  COMPLIANCE_SERVICE_UNAVAILABLE = 'COMPLIANCE_SERVICE_UNAVAILABLE',
}

/**
 * Maps error codes to their default HTTP status codes.
 */
export const ErrorCodeStatus: Record<ErrorCode, number> = {
  [ErrorCode.UNAUTHORIZED]: 401,
  [ErrorCode.TOKEN_EXPIRED]: 401,
  [ErrorCode.TOKEN_INVALID]: 401,
  [ErrorCode.TOKEN_MISSING]: 401,
  [ErrorCode.TOKEN_REVOKED]: 401,
  [ErrorCode.INVALID_CREDENTIALS]: 401,
  [ErrorCode.MFA_REQUIRED]: 401,
  [ErrorCode.REAUTH_REQUIRED]: 401,
  [ErrorCode.STEP_UP_REQUIRED]: 401,
  [ErrorCode.STEP_UP_INVALID]: 401,
  [ErrorCode.STEP_UP_MISMATCH]: 401,
  [ErrorCode.STEP_UP_REPLAY]: 401,
  [ErrorCode.STEP_UP_METHOD_REQUIRED]: 401,
  [ErrorCode.INSUFFICIENT_PERMISSIONS]: 403,
  [ErrorCode.SYSTEM_ORG_REQUIRED]: 403,
  [ErrorCode.PLUGIN_MANAGED_NAME_RESERVED]: 403,
  [ErrorCode.PUBLISHER_TERMS_REQUIRED]: 403,
  [ErrorCode.PUBLISHER_ROOT_ORG_REQUIRED]: 403,
  [ErrorCode.PUBLISHER_SUSPENDED]: 403,
  [ErrorCode.PLUGIN_PUBLISHING_DISABLED]: 403,
  [ErrorCode.AI_DISABLED]: 403,
  [ErrorCode.PLUGIN_REVIEWS_DISABLED]: 403,
  [ErrorCode.REVIEW_SELF_PROMOTION]: 403,
  [ErrorCode.SEPARATION_OF_DUTIES]: 403,
  [ErrorCode.HUMAN_SESSION_REQUIRED]: 403,
  [ErrorCode.MFA_ENROLLMENT_REQUIRED]: 403,
  [ErrorCode.STEP_UP_NOT_AVAILABLE]: 403,
  [ErrorCode.IMPERSONATION_READ_ONLY]: 403,
  [ErrorCode.ORG_MISMATCH]: 403,
  [ErrorCode.COMPLIANCE_VIOLATION]: 403,
  [ErrorCode.NOT_FOUND]: 404,
  [ErrorCode.ORG_NOT_FOUND]: 404,
  [ErrorCode.USER_NOT_REGISTERED]: 404,
  [ErrorCode.SUBMISSIONS_DISABLED]: 404,
  [ErrorCode.VALIDATION_ERROR]: 400,
  [ErrorCode.MISSING_REQUIRED_FIELD]: 400,
  [ErrorCode.PROOF_OF_WORK_INVALID]: 400,
  [ErrorCode.TEMPLATE_UNKNOWN_PATH]: 400,
  [ErrorCode.TEMPLATE_CYCLE]: 400,
  [ErrorCode.TEMPLATE_PARSE_ERROR]: 400,
  [ErrorCode.TEMPLATE_TYPE_MISMATCH]: 400,
  [ErrorCode.TEMPLATE_SECRETS_RESERVED]: 400,
  [ErrorCode.TEMPLATE_CONTRACT_VIOLATION]: 400,
  [ErrorCode.TEMPLATE_SIZE_EXCEEDED]: 400,
  [ErrorCode.TEMPLATE_VALIDATION_FAILED]: 400,
  [ErrorCode.PLUGIN_MANAGED_NOT_LISTABLE]: 400,
  [ErrorCode.PLUGIN_MANAGED_PRERELEASE]: 400,
  [ErrorCode.TOOLCHAIN_USE_CONSOLE]: 400,
  [ErrorCode.TOOLCHAIN_RELEASE_NOT_ELIGIBLE]: 400,
  [ErrorCode.TOOLCHAIN_PIN_VIA_RELEASE]: 400,
  [ErrorCode.TOOLCHAIN_NO_DEFAULT]: 409,
  [ErrorCode.TOOLCHAIN_DEFAULT_REQUIRED]: 409,
  [ErrorCode.TOOLCHAIN_DEFAULT_CHANGED]: 409,
  [ErrorCode.TOOLCHAIN_INITIAL_ALREADY_SET]: 409,
  [ErrorCode.TOOLCHAIN_GUARD_UNSCANNED]: 409,
  [ErrorCode.TOOLCHAIN_GUARD_VULN_FLOOR]: 409,
  [ErrorCode.TOOLCHAIN_GUARD_METADATA]: 409,
  [ErrorCode.TOOLCHAIN_GUARD_PAIR_INCOMPLETE]: 409,
  [ErrorCode.TOOLCHAIN_GUARD_CANARY_GATE]: 409,
  [ErrorCode.TOOLCHAIN_PAIR_MISMATCH]: 500,
  // BOOTSTRAP_IMAGE_UNRESOLVED is raised by the CLI, never sent by a service.
  [ErrorCode.BOOTSTRAP_IMAGE_UNRESOLVED]: 500,
  [ErrorCode.CLIENT_UPGRADE_REQUIRED]: 426,
  [ErrorCode.QUOTA_EXCEEDED]: 429,
  [ErrorCode.AI_MEMBER_SHARE_EXCEEDED]: 429,
  [ErrorCode.AI_TOKEN_BUDGET_EXCEEDED]: 429,
  [ErrorCode.RATE_LIMIT_EXCEEDED]: 429,
  [ErrorCode.SUBMISSION_LIMIT]: 429,
  [ErrorCode.PAYLOAD_TOO_LARGE]: 413,
  [ErrorCode.PRECONDITION_FAILED]: 412,
  [ErrorCode.CONFLICT]: 409,
  [ErrorCode.DUPLICATE_ENTRY]: 409,
  [ErrorCode.IDEMPOTENCY_IN_PROGRESS]: 409,
  [ErrorCode.IMAGE_VERIFICATION_FAILED]: 409,
  [ErrorCode.PLUGIN_VERSION_FROZEN]: 409,
  [ErrorCode.PLUGIN_VERSION_IN_USE]: 409,
  [ErrorCode.PLUGIN_DIGEST_MISMATCH]: 409,
  [ErrorCode.PLUGIN_VERSION_IMMUTABLE]: 409,
  [ErrorCode.PUBLISHER_REQUIRED]: 409,
  [ErrorCode.PUBLISHER_HANDLE_RESERVED]: 409,
  [ErrorCode.PUBLISH_GATE_FAILED]: 409,
  [ErrorCode.VERIFIED_PLAN_REQUIRED]: 403,
  [ErrorCode.VERIFIED_DOMAIN_REQUIRED]: 409,
  [ErrorCode.VERIFIED_OWNER_MFA_REQUIRED]: 409,
  [ErrorCode.PLUGIN_NOT_INSTALLED]: 403,
  [ErrorCode.PLUGIN_BLOCKED_BY_POLICY]: 403,
  [ErrorCode.PLUGIN_UNAVAILABLE]: 409,
  [ErrorCode.PLUGIN_NAME_LISTED]: 409,
  [ErrorCode.NAME_TAKEN]: 409,
  [ErrorCode.PLUGIN_DELETED]: 410,
  [ErrorCode.REMEDIATION_STAGE_CONFLICT]: 409,
  [ErrorCode.PLUGIN_REMEDIATION_MODE_OFF]: 409,
  [ErrorCode.PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED]: 403,
  [ErrorCode.PIPELINE_REMEDIATION_OFF]: 409,
  [ErrorCode.ORG_SLUG_IMMUTABLE]: 400,
  [ErrorCode.PIPELINE_ORGANIZATION_MISMATCH]: 400,
  [ErrorCode.PIPELINE_NAME_INVALID]: 400,
  [ErrorCode.PIPELINE_PROJECT_IMMUTABLE]: 400,
  [ErrorCode.PIPELINE_IDENTITY_FROZEN]: 409,
  [ErrorCode.PIPELINE_PROJECT_COLLISION]: 409,
  [ErrorCode.PIPELINE_ALREADY_EXISTS]: 409,
  [ErrorCode.PIPELINE_SOURCE_INVALID]: 400,
  [ErrorCode.REPOSITORY_NOT_ACCESSIBLE]: 400,
  [ErrorCode.REPOSITORY_MOVED]: 400,
  [ErrorCode.REPOSITORY_RATE_LIMITED]: 429,
  [ErrorCode.REPOSITORY_STORED_TOKEN_UNAVAILABLE]: 409,
  [ErrorCode.REPOSITORY_CONNECTION_READ_FAILED]: 409,
  [ErrorCode.PLUGIN_REMEDIATION_DISABLED]: 503,
  [ErrorCode.PLUGIN_NAME_LOCKED]: 409,
  [ErrorCode.IMAGE_SCAN_UNAVAILABLE]: 422,
  [ErrorCode.PLUGIN_VULN_GATE]: 422,
  [ErrorCode.PLUGIN_NAME_SHADOWS]: 409,
  [ErrorCode.PAYMENT_METHOD_REQUIRED]: 402,
  [ErrorCode.DISCOUNT_CEILING_EXCEEDED]: 400,
  [ErrorCode.DISCOUNT_NOT_FOUND]: 404,
  [ErrorCode.DISCOUNT_INACTIVE]: 409,
  [ErrorCode.PLAN_OVER_CAP]: 409,
  [ErrorCode.ADDON_OVER_CAP]: 409,
  [ErrorCode.INTERNAL_ERROR]: 500,
  [ErrorCode.DATABASE_ERROR]: 500,
  [ErrorCode.NOT_IMPLEMENTED]: 501,
  [ErrorCode.AI_OUTPUT_INVALID]: 502,
  [ErrorCode.SERVICE_UNAVAILABLE]: 503,
  [ErrorCode.COMPLIANCE_SERVICE_UNAVAILABLE]: 503,
};

/**
 * Get the HTTP status code for an error code.
 */
export function getStatusForErrorCode(code: ErrorCode): number {
  return ErrorCodeStatus[code] ?? 500;
}
