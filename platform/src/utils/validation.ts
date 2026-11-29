// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { DEFAULT_TIER, SEED_BUNDLE_IDS, STANDARD_TIERS, TOKEN_SCOPES, sendError, type PlanTier, type SeedBundleId } from '@pipeline-builder/api-core';
import { ORG_ROLES } from '@pipeline-builder/api-core/wire-vocabulary';
import type { Response } from 'express';
import { z } from 'zod';
import { EMAIL_PATTERN } from './email-address.js';
import { parseExpiresInSeconds } from './expires-in.js';
import { config } from '../config/index.js';
import { GRANTABLE_ORG_ROLES } from '../constants/member-roles.js';
import { ORG_SLUG_MAX, ORG_SLUG_MIN, ORG_SLUG_PATTERN, ORG_SLUG_PATTERN_MESSAGE } from '../constants/org-slug.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_RULES } from '../constants/password.js';
import { DOMAIN_JOIN_MODES, IMPERSONATION_POLICIES, INVITATION_TYPES } from '../constants/vocabulary.js';
import { MAX_ALLOWED_AAGUIDS } from '../helpers/authenticator-policy.js';
import { MAX_MFA_GRACE_DAYS, MFA_RESET_GRACE_MAX_HOURS } from '../helpers/mfa-policy.js';
import { SESSION_IDLE_TIMEOUT_MIN_MINUTES, SESSION_POLICY_MAX_DAYS, platformSessionLimits } from '../helpers/session-policy.js';
import { OAUTH_PROVIDER_NAMES } from '../types/oauth-provider.js';

/**
 * Validate data against a Zod schema.
 * Returns parsed value or null (sends 400 response on failure).
 *
 * Note: the "side-effect-on-fail + return null" pattern (writing the 400
 * directly to `res` and signaling failure with `null`) is unusual — most
 * validation helpers throw and let an error middleware translate. We keep
 * it because every controller in this service uses the
 *   `const body = validateBody(...); if (!body) return;`
 * idiom; switching to throws would touch every consumer for no real win.
 * If/when controllers move to a centralized error wrapper, swap this for
 * `validateBodyOrThrow`.
 */
export function validateBody<T>(
  schema: z.ZodType<T>,
  body: unknown,
  res: Response,
  /** Error code per top-level field, for a route whose clients branch on it
   *  (default `VALIDATION_ERROR`). */
  codes?: Record<string, string>,
): T | null {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const firstIssue = result.error.issues[0];
  const message = firstIssue
    ? `${firstIssue.path.join('.')}: ${firstIssue.message}`
    : 'Validation failed';
  const code = (firstIssue && codes?.[String(firstIssue.path[0])]) || 'VALIDATION_ERROR';
  sendError(res, 400, message, code);
  return null;
}

/**
 * Relaxed email rule: requires local@domain but does NOT require a TLD, so both
 * "user@internal" and "user@internal.com" are accepted. The pattern itself lives
 * in `utils/email-address.ts` — a dependency-free module — so a caller that
 * only needs to check an address doesn't pull this file's model graph in behind
 * it. Bounded at 320 characters (the reset-request schema's bound): the pattern
 * alone admitted a stored sign-in address of any size.
 */
export const emailSchema = z.string().max(320).regex(EMAIL_PATTERN, 'Invalid email address');

/**
 * Password schema: enforces minimum length and every rule in `PASSWORD_RULES`
 * (uppercase, lowercase, digit). Rules are sourced from `models/user.ts` so
 * the Mongoose pre-save hook and the Zod-based request validators stay in
 * lockstep; adding a rule there propagates here automatically.
 */
const passwordSchema = PASSWORD_RULES.reduce(
  (schema, rule) => schema.regex(rule.test, rule.message),
  z.string().min(config.auth.passwordMinLength).max(PASSWORD_MAX_LENGTH),
);

// Auth Schemas

/** Registration request body schema. */
export const registerSchema = z.object({
  username: z.string().min(2).max(30).regex(/^[a-z0-9_-]+$/i, 'Username must contain only letters, numbers, hyphens, and underscores'),
  email: emailSchema,
  password: passwordSchema,
  organizationName: z.string().min(2).max(100).optional(),
  planId: z.string().optional(),
  /** Registering to accept an invitation: the inviting org's password policy
   *  applies to the new password (see helpers/password-policy.ts). */
  invitationToken: z.string().min(1).max(256).optional(),
});

/** First-run onboarding completion (social-signup users): name the auto-created
 *  org and optionally pick a plan. Both optional — an empty body just clears the
 *  onboarding flag. */
export const completeOnboardingSchema = z.object({
  organizationName: z.string().min(2).max(100).optional(),
  planId: z.string().optional(),
});

/** Register a domain for an org (domain-based join). A DNS hostname. */
export const addDomainSchema = z.object({
  domain: z.string().trim().toLowerCase().min(3).max(253)
    .regex(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/, 'Must be a valid domain (e.g. acme.com)'),
});

/** Set a domain's discovery mode. */
export const setDomainModeSchema = z.object({
  autoJoin: z.enum(DOMAIN_JOIN_MODES),
});

/** Share (or stop sharing) a root domain with the account's teams. */
export const setDomainSharingSchema = z.object({
  sharedWithTeams: z.boolean(),
}).strict();

/** Onboarding: join a domain-discovered org. */
export const joinOrgSchema = z.object({
  orgId: z.string().min(1),
});

/** Login request body schema (identifier can be username or email). */
export const loginSchema = z.object({
  identifier: z.string().min(1),
  password: z.string().min(1),
});

// OAuth Schemas

/** OAuth callback request body schema (authorization code + CSRF state).
 *  Also reused verbatim by the SSO/OIDC callback (controllers/sso.ts). */
export const oauthCallbackSchema = z.object({
  code: z.string().min(1, 'Authorization code is required'),
  state: z.string().min(1, 'State parameter is required'),
});

/** SSO discovery request: is this email forced through SSO? */
export const ssoDiscoverSchema = z.object({
  email: z.string().min(3).max(320),
});

// User Schemas

/** User profile update schema (at least one field required). */
export const updateProfileSchema = z.object({
  username: z.string().min(2).max(30).regex(/^[a-z0-9_-]+$/i).optional(),
  email: emailSchema.optional(),
}).refine(data => data.username || data.email, {
  message: 'At least one field (username or email) is required',
});

/** POST /auth/password/reset-request — the address to send a reset link to. */
export const passwordResetRequestSchema = z.object({
  email: z.string().min(3).max(320),
}).strict();

/** POST /auth/password/reset — the emailed token plus the new password (platform
 *  rules here; the org minimum and the breach check run in the service). */
export const passwordResetSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/, 'Invalid reset token'),
  newPassword: passwordSchema,
}).strict();

/** Password change request schema. */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

/** Admin user update (PUT /users/:id). Every field optional — server
 *  treats unset fields as no-ops. `organizationId: null` means "clear
 *  org assignment" (system-admin only; the controller enforces that gate).
 *  Password reuses the strict policy schema. */
export const adminUpdateUserSchema = z.object({
  username: z.string().min(2).max(30).regex(/^[a-z0-9_-]+$/i).optional(),
  email: emailSchema.optional(),
  role: z.enum(ORG_ROLES).optional(),
  organizationId: z.union([z.string().min(1), z.null()]).optional(),
  password: passwordSchema.optional(),
}).strict();

/** Admin user creation (POST /users, system-admin only). Username/email/password
 *  reuse the same rules as registration (register + the User model pre-save hook)
 *  so an admin-created account is subject to the identical constraints. `role`
 *  only applies when `organizationId` is supplied. `.strict()` rejects unknown
 *  fields so nothing extra (e.g. tokenVersion) can be slipped in. */
export const adminCreateUserSchema = z.object({
  username: z.string().min(2).max(30).regex(/^[a-z0-9_-]+$/i, 'Username must contain only letters, numbers, hyphens, and underscores'),
  email: emailSchema,
  password: passwordSchema,
  isSuperAdmin: z.boolean().optional(),
  organizationId: z.string().min(1).optional(),
  // Never `owner`: the org already has one, and ownership only moves via the
  // transfer route (the same rule PUT /users/:id enforces).
  role: z.enum(GRANTABLE_ORG_ROLES).optional(),
  // Roles are org-scoped, so any role assignment requires an organizationId
  // (enforced by the refine below + again in the service).
  roleIds: z.array(z.string()).max(50).optional(),
}).strict().refine(
  d => !(d.roleIds?.length) || !!d.organizationId,
  { message: 'organizationId is required when assigning roles', path: ['roleIds'] },
);

// Invitation Schemas

/** Addresses accepted in ONE invite request. Bounds the request, not the org —
 *  the per-org pending ceiling is `INVITATION_MAX_PENDING_PER_ORG` and is
 *  enforced per send, so a batch cannot vault over it. */
export const MAX_BULK_INVITES = 100;

/** Invitation send request schema. */
export const sendInvitationSchema = z.object({
  /**
   * ALWAYS a list, even for one address.
   *
   * It took a single `email` and the composer — which has always accepted
   * pasted addresses — looped one request per address in the BROWSER: fifty
   * round trips, each independently re-reading the per-org pending cap and
   * racing the others past it. One address is just a list of one, so there is
   * no second endpoint and no second shape to keep in step.
   */
  emails: z.array(emailSchema).min(1).max(MAX_BULK_INVITES),
  role: z.enum(GRANTABLE_ORG_ROLES).optional().default('member'),
  /**
   * Roles to assign when the invitation is accepted — the same shape
   * `adminCreateUserSchema` above has always had, which is the asymmetry this
   * closes: an admin CREATING a user could hand them Roles, an admin INVITING
   * one could not. So every Role template had no onboarding path.
   *
   * Bounded by the inviter's own ceiling (`assertActorMayAssignRole`, the same
   * guard Role assignment uses) and refused outright for a Role carrying a
   * system-org-only permission unless the actor is a platform superadmin.
   */
  roleIds: z.array(z.string()).max(50).optional(),
  invitationType: z.enum(INVITATION_TYPES).optional().default('any'),
  allowedOAuthProviders: z.array(z.enum(OAUTH_PROVIDER_NAMES)).optional(),
  // Invite straight into a TEAM beneath the actor's org. Without it, onboarding
  // one person to one team meant switching org first, then inviting, then
  // granting team membership from a third page. The controller verifies the
  // target is the actor's own org or a descendant of it — the schema cannot.
  targetOrgId: z.string().min(1).optional(),
});

// Organization Schemas

/** Create organization schema (name required, tier defaults to the configured DEFAULT_PLAN_TIER). */
export const createOrganizationSchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(500).optional(),
  // Self-serve org creation may only pick a STANDARD (billing-selectable) tier —
  // NOT `unlimited` (the uncapped billing-off default), which would be a billing
  // bypass / privilege escalation. When billing is off, an omitted tier still
  // falls through to DEFAULT_TIER (= `unlimited`) via the default below.
  tier: z.enum([...STANDARD_TIERS] as [PlanTier, ...PlanTier[]]).optional().default(DEFAULT_TIER),
  // Org → team hierarchy: when set, create this org as a team nested under
  // `parentOrgId`. The caller must be an admin/owner of the parent (or an
  // ancestor); the parent must itself be a root org (one level of nesting).
  parentOrgId: z.string().min(1).optional(),
});

/** Reusable org slug rule (constants/org-slug.ts) — the same rule the
 *  Organization model's auto-generator produces, so a generated slug always
 *  saves back unchanged. */
const orgSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(ORG_SLUG_MIN, `Slug must be at least ${ORG_SLUG_MIN} characters`)
  .max(ORG_SLUG_MAX, `Slug must be at most ${ORG_SLUG_MAX} characters`)
  .regex(ORG_SLUG_PATTERN, ORG_SLUG_PATTERN_MESSAGE);

/** Sysadmin organization update (`PUT /organization/:id`): name and/or
 *  description. A `slug` is accepted only as the stored one — the service
 *  refuses any other with 400 ORG_SLUG_IMMUTABLE (a slug is set at creation). The superset of the self-serve identity edit — description is
 *  only editable here. An empty body is refused rather than silently no-op'ing. */
export const updateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    slug: orgSlugSchema.optional(),
    description: z.string().max(500).optional(),
  })
  .refine((d) => d.name !== undefined || d.slug !== undefined || d.description !== undefined, {
    message: 'Provide a name, slug or description to update',
  });

/**
 * Update an org's impersonation policy. Either field alone is allowed; an empty
 * body is refused so a no-op PATCH can't be mistaken for a successful change.
 */
export const updateImpersonationPolicySchema = z
  .object({
    impersonationPolicy: z.enum(IMPERSONATION_POLICIES).optional(),
    allowSelfApproval: z.boolean().optional(),
  })
  .strict()
  .refine((d) => d.impersonationPolicy !== undefined || d.allowSelfApproval !== undefined, {
    message: 'Provide impersonationPolicy or allowSelfApproval to update',
  });

/**
 * `PATCH /organization/:id/mfa-policy`.
 *
 * `graceDays` is only meaningful while TURNING the requirement on — it is what
 * the deadline is computed from, server-side, so a client can never post a
 * deadline of its own choosing (or one in the past). Omitting it takes the
 * default; `0` makes the requirement bite immediately. `adminActionsRequireMfa`
 * is the separate "administrative actions require MFA" policy.
 */
export const updateMfaPolicySchema = z
  .object({
    requireMfa: z.boolean().optional(),
    graceDays: z.number().int().min(0).max(MAX_MFA_GRACE_DAYS).optional(),
    idpEnforcesMfa: z.boolean().optional(),
    adminActionsRequireMfa: z.boolean().optional(),
  })
  .strict()
  .refine((d) => d.requireMfa !== undefined || d.idpEnforcesMfa !== undefined || d.adminActionsRequireMfa !== undefined, {
    message: 'Provide requireMfa, idpEnforcesMfa or adminActionsRequireMfa to update',
  });

/**
 * `PATCH /organization/:id/setup-guide`. `true` dismisses the org's one-time
 * setup guide (idempotent), `false` re-arms it.
 */
export const updateSetupGuideSchema = z
  .object({
    dismissed: z.boolean(),
  })
  .strict();

/**
 * Second leg of a sign-in whose password no longer meets the org policy: the
 * challenge handle plus the NEW password (platform rules here; the org minimum
 * and the breach check run in the controller).
 */
export const requiredPasswordChangeSchema = z.object({
  challengeId: z.string().min(1).max(256),
  newPassword: passwordSchema,
}).strict();

/**
 * PATCH /organization/:id/password-policy. `minLength: null` clears the org's
 * own minimum (back to the platform floor, or an ancestor's). The floor is the
 * platform minimum, the ceiling the platform maximum.
 */
export const updatePasswordPolicySchema = z.object({
  minLength: z.number().int().min(config.auth.passwordMinLength).max(PASSWORD_MAX_LENGTH).nullable(),
}).strict();

/**
 * PATCH /organization/:id/session-policy. Each field is the org's OWN bound;
 * `null` clears it (back to the platform ceiling, or an ancestor's). Absent =
 * unchanged.
 *   - `maxAgeDays`: whole days, 1–365. A value above the platform ceiling is
 *     accepted but has no effect — the effective bound is always the stricter.
 *   - `idleTimeoutMinutes`: whole minutes, from 5 up to the PLATFORM ceiling
 *     (`SESSION_IDLE_TIMEOUT_MINUTES`) — an org can only shorten it, so a
 *     longer value is refused rather than silently ignored.
 */
export const updateSessionPolicySchema = z.object({
  maxAgeDays: z.number().int().min(1).max(SESSION_POLICY_MAX_DAYS).nullable().optional(),
  idleTimeoutMinutes: z.number().int().min(SESSION_IDLE_TIMEOUT_MIN_MINUTES).nullable().optional(),
}).strict().superRefine((b, ctx) => {
  if (b.maxAgeDays === undefined && b.idleTimeoutMinutes === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Set maxAgeDays and/or idleTimeoutMinutes' });
  }
  // Read per request: the ceiling is env-configured.
  const ceiling = platformSessionLimits().idleTimeoutMinutes;
  if (typeof b.idleTimeoutMinutes === 'number' && b.idleTimeoutMinutes > ceiling) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['idleTimeoutMinutes'],
      message: `idleTimeoutMinutes may not exceed the platform ceiling of ${ceiling} minutes`,
    });
  }
});

/**
 * PATCH /organization/:id/authenticator-policy. An empty list clears the
 * allowlist (any passkey model). Entries are AAGUIDs; normalization and the
 * all-zero refusal happen in the controller (`normalizeAaguid`).
 */
export const updateAuthenticatorPolicySchema = z.object({
  allowedAaguids: z.array(z.string().trim().min(1).max(64)).max(MAX_ALLOWED_AAGUIDS),
}).strict();

/** Owner/admin self-serve org identity update (the name; a `slug` other than
 *  the stored one is refused by the service with 400 ORG_SLUG_IMMUTABLE). At least one
 *  field must be present so an empty PATCH is rejected rather than silently
 *  no-op'ing. Reuses the sysadmin name bounds; adds the slug rule. */
export const updateOrgIdentitySchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    slug: orgSlugSchema.optional(),
  })
  .refine((d) => d.name !== undefined || d.slug !== undefined, {
    message: 'Provide a name or slug to update',
  });

/** Add member schema (either userId or email required, with optional role).
 *  `owner` is intentionally excluded — ownership only moves via
 *  transferOwnership (a second `role:'owner'` insert trips the partial-unique
 *  owner index and surfaces as an unmapped 500). */
export const addMemberSchema = z.object({
  userId: z.string().optional(),
  email: emailSchema.optional(),
  role: z.enum(GRANTABLE_ORG_ROLES).optional().default('member'),
}).refine(data => data.userId || data.email, {
  message: 'Either userId or email is required',
});

/** Bulk-add schema: add one user (by id or email) to several teams at once.
 *  `orgIds` are the target team ids; the controller/service constrain them to
 *  the context org's subtree. Capped to keep the per-request transaction bounded.
 *  `owner` excluded — see addMemberSchema. */
export const bulkAddMemberSchema = z.object({
  userId: z.string().optional(),
  email: emailSchema.optional(),
  orgIds: z.array(z.string().min(1)).min(1, 'At least one team is required').max(50),
  role: z.enum(GRANTABLE_ORG_ROLES).optional().default('member'),
}).refine(data => data.userId || data.email, {
  message: 'Either userId or email is required',
});

/** Add an existing org member to a permission role (by id or email). */
export const addRoleMemberSchema = z.object({
  userId: z.string().optional(),
  email: emailSchema.optional(),
}).refine(data => data.userId || data.email, {
  message: 'Either userId or email is required',
});

/** Create a custom permission role (name + optional description + permission set). */
export const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.string()).max(100).optional(),
});

/** Update a custom role. All fields optional (partial update). */
export const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.string()).max(100).optional(),
});

// Service accounts

/** A service-account name is a machine identifier: lowercase, URL-safe, stable. */
const serviceAccountNameSchema = z.string().trim().toLowerCase().regex(
  /^[a-z0-9][a-z0-9_-]{1,63}$/,
  'name must be 2-64 characters of lowercase letters, digits, hyphen or underscore',
);

/** Create an org service account. `roleIds` are subject to the creator's ceiling. */
export const createServiceAccountSchema = z.object({
  name: serviceAccountNameSchema,
  description: z.string().trim().max(256).optional(),
  roleIds: z.array(z.string()).max(20).optional(),
  /** Token-exchange budget per quota period; -1 = unlimited. */
  tokenBudget: z.union([z.number().int().min(1), z.literal(-1)]).optional(),
});

/** Update a service account. `roleIds` REPLACES the Role set when present. */
export const updateServiceAccountSchema = z.object({
  description: z.string().trim().max(256).nullable().optional(),
  roleIds: z.array(z.string()).max(20).optional(),
  tokenBudget: z.union([z.number().int().min(1), z.literal(-1)]).optional(),
  disabled: z.boolean().optional(),
});

/** Issue a key for a service account (max 365 days; optional IP allowlist). */
export const createServiceAccountKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  /** Lifetime in seconds. Capped at 365 days by the service. */
  expiresIn: z.number().int().min(60).max(365 * 24 * 60 * 60).optional(),
  ipAllowlist: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  /**
   * Narrow capability scope. A scoped key exchanges to a least-privilege
   * token — the account's Roles are dropped in favour of this one capability —
   * so a key that only has to ingest events or push images cannot do anything
   * else with the account's authority. Validated against api-core's closed
   * {@link TOKEN_SCOPES} catalog.
   */
  scope: z.enum(TOKEN_SCOPES as unknown as [string, ...string[]]).optional(),
});

/**
 * Provision a service-account key in ONE step-up (find-or-create the account,
 * issue a key, retire the oldest at the active-key cap) — the body
 * `pipeline-manager infra store-token` sends. Each field carries exactly the
 * rule of the individual route it stands in for: `accountName` / `description`
 * from create, `scope` / `key.*` from key issue (here `expiresIn` is required —
 * a stored credential's lifetime is the caller's decision, not a default).
 * `role` names an api-core seed bundle; it resolves to the org's built-in Role
 * and is granted ONLY to a newly created account.
 */
export const provisionServiceAccountKeySchema = z.object({
  accountName: serviceAccountNameSchema,
  description: z.string().trim().max(256).optional(),
  role: z.enum(SEED_BUNDLE_IDS as unknown as [SeedBundleId, ...SeedBundleId[]]).optional(),
  scope: createServiceAccountKeySchema.shape.scope,
  key: z.object({
    name: createServiceAccountKeySchema.shape.name,
    expiresIn: z.number().int().min(60).max(365 * 24 * 60 * 60),
  }).strict(),
}).strict();

/** Organization ownership transfer schema. */
export const transferOwnershipSchema = z.object({
  newOwnerId: z.string().min(1, 'New owner ID is required'),
});


// Org KMS Config Schema

/** Per-org KMS config PUT body: CMK id/alias + the KMS-wrapped master key
 *  (base64).
 *
 *  `keyId` accepts ONLY a bare KMS key UUID (`^[0-9a-f-]{36}$`) or an
 *  `alias/<name>` reference — a full `arn:aws:kms:...` is REJECTED. A KMS ARN
 *  embeds the 12-digit AWS account id, which would then be persisted to Mongo,
 *  written into the audit chain (`admin.org.kms-config.upsert` details), echoed
 *  in API responses, and logged. Storing the account id anywhere is a hard
 *  constraint; the ARN carries no information the provider needs (the KMS
 *  Decrypt call already knows its region), so a bare id / alias is sufficient.
 *  The regex is a cheap shape guard; the SDK does real validation on the next
 *  Decrypt. */
export const orgKmsConfigSchema = z.object({
  keyId: z.string()
    .min(1, 'keyId is required (KMS CMK key UUID or alias/<name>)')
    .refine(
      (v) => /^[0-9a-f-]{36}$/.test(v) || v.startsWith('alias/'),
      'keyId must be a bare KMS key UUID or an alias/<name> — a full ARN is rejected because it embeds the AWS account id',
    ),
  ciphertextBase64: z.string()
    .min(1, 'ciphertextBase64 is required (KMS-wrapped 32-byte master)')
    .regex(/^[A-Za-z0-9+/=]+$/, 'ciphertextBase64 must be valid base64'),
});


// Second factors: authenticator app, passkeys, MFA reset

/**
 * A code, generated or recovery, as typed. Loose on purpose — the service is
 * what decides whether six digits or a `XXXXX-XXXXX` recovery code verifies, and
 * a stricter schema here would leak WHICH kind was expected through the
 * validation error.
 */
export const totpCodeSchema = z.object({ code: z.string().trim().min(6).max(32) });

/** The sign-in second leg: the challenge handle plus the code. */
export const mfaVerifySchema = totpCodeSchema.extend({ challengeId: z.string().min(1).max(256) });

/**
 * A WebAuthn authenticator's reply, forwarded verbatim from
 * `@simplewebauthn/browser`. Validated only for SHAPE — the library re-parses
 * and cryptographically verifies every field, so re-describing the WebAuthn
 * schema here would be a second source of truth that could only drift.
 */
export const webauthnCeremonySchema = z.object({
  ceremonyId: z.string().min(1).max(256),
  response: z.object({ id: z.string().min(1).max(512) }).passthrough(),
});

export const webauthnRegisterVerifySchema = webauthnCeremonySchema.extend({
  name: z.string().trim().min(1).max(64),
});

export const passkeyRenameSchema = z.object({ name: z.string().trim().min(1).max(64) });

const mfaResetUserId = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a user id');
const mfaResetReason = z.string().trim().min(10, 'give a reason of at least 10 characters').max(500);
const mfaResetGraceHours = z.number().int().min(1).max(MFA_RESET_GRACE_MAX_HOURS).optional();

/** Two-person MFA reset: the request, its approval / denial, and the sysadmin's direct reset. */
export const mfaResetRequestSchema = z.object({ userId: mfaResetUserId, reason: mfaResetReason }).strict();
export const mfaResetApproveSchema = z.object({ graceHours: mfaResetGraceHours }).strict();
export const mfaResetDenySchema = z.object({ note: z.string().trim().max(500).optional() }).strict();
export const mfaResetDirectSchema = z.object({ reason: mfaResetReason, graceHours: mfaResetGraceHours }).strict();

/** Step-up re-auth through a linked social provider or the org's SSO. */
export const stepUpReauthStartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('oauth'), provider: z.string().min(1).max(40) }),
  z.object({ type: z.literal('sso'), orgId: z.string().min(1).max(64) }),
]);

/** Completion of an SSO test connection (a dry run that opens no session). */
export const ssoTestCompleteSchema = z.object({
  state: z.string().min(1).max(512),
  code: z.string().min(1).max(4096).optional(),
  /** The IdP's `?error=` when it refused (OIDC). */
  error: z.string().max(256).optional(),
});

// Access keys (pre-auth: the key in the body IS the credential)

const presentedKey = z.string({ message: 'is required' }).trim().min(1, 'is required');

/** The field → error code the key routes answer with, which the CLI branches on. */
export const ACCESS_KEY_BODY_CODES = { key: 'INVALID_ACCESS_KEY', expiresIn: 'INVALID_EXPIRES_IN', keyId: 'INVALID_KEY_ID' };

/** POST /auth/token/exchange. */
export const tokenExchangeSchema = z.object({ key: presentedKey });

/** POST /auth/key/rotate — a service-account key mints its own replacement. */
export const keyRotateSchema = z.object({
  key: presentedKey,
  /** Blank means "keep the presented key's name". */
  name: z.unknown().optional().transform((v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined)),
  expiresIn: z.union([z.number(), z.string()]).optional()
    .transform((v) => (v === undefined ? undefined : parseExpiresInSeconds(v)))
    .refine((v) => v !== null, 'must be a positive integer (seconds)')
    .transform((v) => v ?? undefined),
});

/** POST /auth/key/revoke — retire a sibling key with the live one. */
export const keyRevokeSchema = z.object({
  key: presentedKey,
  keyId: z.string({ message: 'is required' }).trim().min(1, 'is required'),
});

// Internal notices

/**
 * The notify-email relay's leg bodies (tenant, quota, offer, report, alert) are part of
 * the endpoint's contract and live in api-core (`contracts/platform.ts`), where
 * its clients validate the same bodies before sending.
 */
export {
  notifyAlertEmailSchema,
  notifyEmailSchema,
  notifyOfferEmailSchema,
  notifyQuotaEmailSchema,
  notifyReportEmailSchema,
  REPORT_EMAIL_MAX_RECIPIENTS,
} from '@pipeline-builder/api-core';


/**
 * POST /admin/cascade/:id/redrive. `resetAttempts` defaults to true (a fresh
 * retry budget); `reason` is the operator's note, carried into the audit row.
 */
export const cascadeRedriveSchema = z.object({
  resetAttempts: z.boolean().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
}).strict();
