// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { audited, requireAssurance, requireInternalService, requireOrgAdminAssurance, requirePermission, requireSystemOrgPermission, requireServicePrincipal, requireStepUp, STRONG_STEP_UP_METHODS } from '@pipeline-builder/api-core';
import { Router } from 'express';
import { AUTH_RATE_LIMITS } from '../config/rate-limits.js';
import {
  getMyOrganization,
  createOrganization,
  getOrgAIConfig,
  updateOrgAIConfig,
  getOrganizationById,
  getOrganizationDescendants,
  getOrganizationNames,
  getOrganizationParent,
  getOrganizationPipelineOrganization,
  updateOrganization,
  updateOrganizationIdentity,
  updateOrganizationTier,
  updateOrganizationSeatLimit,
  getOrganizationSeatUsage,
  getOrganizationFeatureEntitlements,
  getOrganizationSupportUsage,
  getOrganizationMembers,
  checkOrganizationMembership,
  getOrganizationTeams,
  getMemberTeams,
  addMemberToOrganization,
  bulkAddMemberToTeams,
  removeMemberFromOrganization,
  transferOrganizationOwnership,
  deactivateMember,
  activateMember,
  deleteOrganization,
  restoreOrganization,
  listDeletedTeams,
  deleteTeam,
  moveOrganization,
  exportOrganization,
  getOrganizationRoles,
  createOrganizationRole,
  updateOrganizationRole,
  deleteOrganizationRole,
  addRoleMember,
  removeRoleMember,
  getOrganizationServiceAccounts,
  getOrganizationServiceAccount,
  createOrganizationServiceAccount,
  updateOrganizationServiceAccount,
  deleteOrganizationServiceAccount,
  createOrganizationServiceAccountKey,
  revokeOrganizationServiceAccountKey,
  provisionOrganizationServiceAccountKey,
  listOrgDomains,
  addOrgDomain,
  verifyOrgDomain,
  setOrgDomainMode,
  setOrgDomainSharing,
  deleteOrgDomain,
  listOrgJoinRequests,
  decideOrgJoinRequest,
  resetOrgJoinRequest,
} from '../controllers/index.js';
import {
  approveMfaReset,
  denyMfaReset,
  listMfaResets,
  requestMfaReset,
} from '../controllers/mfa-reset.js';
import {
  createOrgIdpGroupMapping,
  deleteOrgIdpGroupMapping,
  listOrgIdpGroupMappings,
  updateOrgIdpGroupMapping,
} from '../controllers/org-idp-mappings.js';
import {
  getOwnOrgIdpConfig,
  putOwnOrgIdpConfig,
  patchOwnOrgIdpConfig,
  deleteOwnOrgIdpConfig,
  getOwnOrgIdpSpInfo,
  importOwnOrgIdpMetadata,
} from '../controllers/org-idp-self.js';
import {
  getImpersonationPolicy,
  updateImpersonationPolicy,
} from '../controllers/org-impersonation-policy.js';
import {
  getMfaPolicy,
  updateMfaPolicy,
} from '../controllers/org-mfa-policy.js';
import {
  getAuthenticatorPolicy,
  getPasswordPolicy,
  getSessionPolicy,
  updateAuthenticatorPolicy,
  updatePasswordPolicy,
  updateSessionPolicy,
} from '../controllers/org-security-policy.js';
import {
  getSetupGuide,
  updateSetupGuide,
} from '../controllers/org-setup-guide.js';
import { completeSsoTest, startSsoTest } from '../controllers/sso-test.js';
import { isBootstrapSetupRequest, resolveBootstrapSetupWindow } from '../helpers/bootstrap-admin.js';
import { requireAuth } from '../middleware/index.js';
import { createLimiter, userOrIpKey } from '../middleware/rate-limiter.js';
import { serviceOrUserGates } from '../middleware/service-or-user-gates.js';

const router: Router = Router();

/**
 * The org policy "administrative actions require MFA" (`adminActionsRequireMfa`,
 * carried as the `org_admin_aal` claim). With it off this is a no-op. Every route
 * it guards here is legitimately machine-callable — automation that manages
 * members, roles and group mappings — so machine credentials pass (the policy is
 * about how strongly a PERSON's session was opened); people need `aal: 2`.
 */
const adminMfa = requireOrgAdminAssurance({ machines: 'allow' });

/** Always `aal: 2`: the action mints a durable machine credential or hands
 *  the org to someone else, whatever the org's policy says. */
const mfaGrade = requireAssurance({ minAssurance: 2 });

/** `mfaGrade` for the two service-account writes a FRESH INSTALL has to make
 *  before anyone can enrol a factor — same requirement for everybody else, with
 *  the bootstrap-administrator window named as the one exemption (step-up still
 *  required, reach still limited to the allowlist). See
 *  {@link isBootstrapSetupRequest}. */
const setupMfaGrade = requireAssurance({
  minAssurance: 2,
  exempt: { reason: 'bootstrap-setup', when: isBootstrapSetupRequest },
});

/** Per-user limiter for domain verification — each call triggers an outbound DNS
 *  TXT lookup, so bound it tighter than the global limiter (keyed per-user;
 *  requireAuth runs first). */
const domainVerifyLimiter = createLimiter({
  name: 'domain-verify',
  windowMs: AUTH_RATE_LIMITS.domainVerify.windowMs,
  max: AUTH_RATE_LIMITS.domainVerify.max,
  keyGenerator: userOrIpKey,
  message: 'Too many verification attempts. Please wait a minute and try again.',
});

/*
 * Current User's Organization
 */

/** GET /organization - Get current user's organization */
router.get('/', requireAuth, getMyOrganization);

/** POST /organization - Create a new organization (admin or owner only).
 *  Note: self-serve org creation for brand-new users goes through
 *  /auth/register (which creates a paired user+org), NOT this endpoint.
 *  This route is for already-org-bound admins/owners adding *additional*
 *  orgs to their account. */
router.post('/', requireAuth, requirePermission('org_settings:write'), audited('org.create'), createOrganization);

/** POST /organization/names — internal batch id→name resolver (service principal
 *  only). Used by the message service to label conversation rows with the
 *  counterparty org's name. The gate rides the ROUTE so the generated route
 *  table advertises `servicePrincipal` — the controller kept its own identical
 *  check for years, which enforced correctly but left every reader of the table
 *  (and the UI-parity guard) believing any authenticated caller could resolve
 *  org names across tenants. Literal path, so it's declared before the `/:id`
 *  routes and never shadowed by the id matcher. */
router.post('/names', requireAuth, requireServicePrincipal, getOrganizationNames);

/*
 * AI Provider Configuration (must be before /:id routes)
 */

/** GET /organization/ai-config - Get org AI provider config */
router.get('/ai-config', requireAuth, getOrgAIConfig);

/** PUT /organization/ai-config - Update org AI provider keys (admin only).
 *  Step-up-gated: it persists per-org provider SECRETS, like the KMS-config and
 *  IdP routes. The frontend (AIProviderConfig) mirrors OrgKmsConfigModal — it
 *  acquires a step-up token via StepUpModal and forwards it as `X-Step-Up-Token`. */
router.put('/ai-config', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('admin.org.ai-config.update'), updateOrgAIConfig);

/*
 * Organization CRUD (system admin can access any org)
 */

/** GET /organization/:id - Get organization by ID */
router.get('/:id', requireAuth, getOrganizationById);

/** GET /:id/descendants - org→team subtree ids (self + descendants) */
router.get('/:id/descendants', requireAuth, getOrganizationDescendants);

/** GET /:id/parent — internal: direct parent id (service principal or org-admin,
 *  checked in the controller). Compliance's detached scheduled scans use it to
 *  evaluate parent `propagateToChildren` rules. */
router.get('/:id/parent', requireAuth, getOrganizationParent);

/** GET /:id/pipeline-organization — internal (service principal only): the
 *  organization identity the org's pipelines are named after (its slug; a
 *  team's `<root-slug>-<team-slug>`). The pipeline service sets it on every
 *  pipeline it creates. */
router.get('/:id/pipeline-organization', requireAuth, requireServicePrincipal, getOrganizationPipelineOrganization);

/** PUT /organization/:id - Update organization (platform operators only).
 *  The system-org `orgs:manage` gate mirrors the controller's own check at the
 *  route layer so org admins/owners are rejected here, not deeper in. Step-up
 *  gated like the sibling platform mutations (`PATCH /:id/tier`, `DELETE /:id`). */
router.put('/:id', requireAuth, ...requireSystemOrgPermission('orgs:manage'), requireStepUp, audited('org.update'), updateOrganization);

/** PATCH /organization/:id/identity - Self-serve org identity edit (name/slug).
 *  Owner/admin reachable (NOT sysadmin-only): `requirePermission('org_settings:write')`
 *  is the capability gate (admin/owner bundle) and the controller's
 *  `canManageOrgScope` is the tenancy gate (own org or a managed team). Mirrors
 *  the export route's gating. */
router.patch('/:id/identity', requireAuth, requirePermission('org_settings:write'), audited('org.update'), updateOrganizationIdentity);

/** GET/PATCH /organization/:id/impersonation-policy — whether platform operators
 *  may view as this org's members, and on what terms.
 *
 *  Gated by its OWN capability, `org_impersonation:write`, not `org_settings:write` — split
 *  out for the same reason as `org_idp:write`/`org_kms:write`: a custom role that manages
 *  general settings must not thereby control who can view the org's data.
 *  `canManageOrgScope` remains the tenancy gate (own org or a managed team).
 *
 *  The WRITE additionally requires step-up. Loosening this policy widens who can
 *  see the org's data. Reading the current policy needs no re-auth. */
router.get('/:id/impersonation-policy', requireAuth, requirePermission('org_impersonation:write'), getImpersonationPolicy);
router.patch('/:id/impersonation-policy', requireAuth, requirePermission('org_impersonation:write'), requireStepUp, audited('org.impersonation_policy.update'), updateImpersonationPolicy);

/** GET/PATCH /organization/:id/mfa-policy — whether this org requires two-factor
 *  authentication of its members, with the grace period that follows
 *  turning it on, and whether the org's own IdP enforces MFA (which is what
 *  makes an SSO sign-in count as MFA-grade).
 *
 *  Gated on `org_settings:write` — unlike impersonation and IdP/KMS, this is an
 *  ordinary org-security setting an admin manages, not a separate authority. The
 *  WRITE additionally requires step-up: turning the requirement OFF removes a
 *  control for everyone in the org, so it must not be reachable from a session
 *  alone. LOOSENING (requirement off, admin-actions policy off, "our IdP
 *  enforces MFA" on) additionally needs an `aal: 2` session — checked in the
 *  controller because tightening must stay open to an admin without MFA. The
 *  same holds for the impersonation policy above. Tenancy is `canManageOrgScope`
 *  in the controller, as on the siblings. */
router.get('/:id/mfa-policy', requireAuth, requirePermission('org_settings:write'), getMfaPolicy);
router.patch('/:id/mfa-policy', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.mfa_policy.update'), updateMfaPolicy);

/** GET/PATCH /organization/:id/setup-guide — whether an org admin has dismissed
 *  the one-time "finish setting up your org" guide the dashboard offers
 *  (`{ dismissed: boolean }`; `false` re-arms it).
 *
 *  Gated on `org_settings:write`, tenancy `canManageOrgScope` in the controller,
 *  like the policies around it. Deliberately NO step-up on the write: it is a UI
 *  preference, not a security control — dismissing it changes nothing about the
 *  org's protection, so it must not cost an admin a re-authentication. */
router.get('/:id/setup-guide', requireAuth, requirePermission('org_settings:write'), getSetupGuide);
router.patch('/:id/setup-guide', requireAuth, requirePermission('org_settings:write'), audited('org.setup_guide.update'), updateSetupGuide);

/** GET/PATCH /organization/:id/password-policy — the org's minimum password
 *  length (≥ the platform minimum, strictest wins down the org tree), and
 *  GET/PATCH /organization/:id/authenticator-policy — the passkey models
 *  (AAGUIDs) members may register and that count as MFA here. Same gating as
 *  the MFA policy: `org_settings:write`, step-up on the write, `canManageOrgScope` and
 *  an `aal: 2` session for LOOSENING in the controller. */
router.get('/:id/password-policy', requireAuth, requirePermission('org_settings:write'), getPasswordPolicy);
router.patch('/:id/password-policy', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.password_policy.update'), updatePasswordPolicy);
router.get('/:id/authenticator-policy', requireAuth, requirePermission('org_settings:write'), getAuthenticatorPolicy);
router.patch('/:id/authenticator-policy', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.authenticator_policy.update'), updateAuthenticatorPolicy);

/** GET/PATCH /organization/:id/session-policy — the org's interactive-session
 *  lifetime (maximum age from sign-in, idle timeout since last use), which may
 *  only TIGHTEN the platform ceiling (strictest wins down the org tree;
 *  enforced at every refresh — helpers/session-policy.ts). Same gating as the
 *  password policy: `org_settings:write`, step-up on the write,
 *  `canManageOrgScope` and an `aal: 2` session for LENGTHENING in the controller. */
router.get('/:id/session-policy', requireAuth, requirePermission('org_settings:write'), getSessionPolicy);
router.patch('/:id/session-policy', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.session_policy.update'), updateSessionPolicy);

// -- Domain-based join — `org_settings:write` holders manage verified domains + approve
//    join requests. Gated by `org_settings:write` (capability) + `canManageOrgScope`
//    (tenancy) in each controller, same as the identity route above.
router.get('/:id/domains', requireAuth, requirePermission('org_settings:write'), listOrgDomains);
router.post('/:id/domains', requireAuth, requirePermission('org_settings:write'), audited('org.domain.add'), addOrgDomain);
router.post('/:id/domains/:domainId/verify', requireAuth, requirePermission('org_settings:write'), domainVerifyLimiter, audited('org.domain.verify'), verifyOrgDomain);
router.patch('/:id/domains/:domainId', requireAuth, requirePermission('org_settings:write'), audited('org.domain.mode'), setOrgDomainMode);
// Sharing a ROOT domain with the account's teams delegates identity trust (their
// IdPs / SCIM may then vouch for addresses at it), so it takes a fresh step-up.
router.patch('/:id/domains/:domainId/team-sharing', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.domain.share'), setOrgDomainSharing);
router.delete('/:id/domains/:domainId', requireAuth, requirePermission('org_settings:write'), audited('org.domain.delete'), deleteOrgDomain);
router.get('/:id/join-requests', requireAuth, requirePermission('org_settings:write'), listOrgJoinRequests);
router.post('/:id/join-requests/:reqId/:decision', requireAuth, requirePermission('org_settings:write'), audited('org.join.approve', 'org.join.deny'), decideOrgJoinRequest);
router.delete('/:id/join-requests/:reqId', requireAuth, requirePermission('org_settings:write'), audited('org.join.reset'), resetOrgJoinRequest);

/** PATCH /organization/:id/tier - Change pricing tier (sysadmin only).
 *  Step-up gated because the change resizes quota limits and affects billing. */
router.patch('/:id/tier', requireAuth, ...requireSystemOrgPermission('orgs:manage'), requireStepUp, audited('admin.org.tier.update'), updateOrganizationTier);

/** DELETE /organization/:id - Soft-delete organization (sysadmin only).
 *  Enters a retention window (snapshot taken, sessions cut) instead of an
 *  immediate hard delete; the purge sweep runs the destructive cascade after
 *  the window. Restorable via POST /:id/restore until then. */
router.delete('/:id', requireAuth, ...requireSystemOrgPermission('orgs:manage'), requireStepUp, audited('org.soft_delete'), deleteOrganization);

/** POST /organization/:id/move - Reparent an org (sysadmin only): a team to
 *  another root, a team out as a standalone root (`parentOrgId: null`), or a
 *  root with no teams in under a root. Re-syncs tier, entitlements, quota
 *  seeding and seats; step-up gated like the other sysadmin org mutations. */
router.post('/:id/move', requireAuth, ...requireSystemOrgPermission('orgs:manage'), requireStepUp, audited('admin.org.move'), moveOrganization);

/** POST /organization/:id/restore - Restore a soft-deleted org within its
 *  retention window. `requirePermission('org_settings:write')` is the capability gate;
 *  the controller's `canManageOrgScope` is the tenancy gate (sysadmin, the
 *  caller's own org, or a team under it). Step-up gated like DELETE. */
router.post('/:id/restore', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.restore'), restoreOrganization);

/** GET /organization/:id/export - GDPR portability dump (org_settings:write holder or sysadmin).
 *  Controller gates with `canManageOrgScope` (target-org scope); `requirePermission`
 *  is the capability gate (org_settings:write, in the admin/owner bundle). Step-up
 *  gated: it is a bulk read of every row the org owns, which a stolen session must
 *  not take without a fresh factor (the same rule as the caller's own GET /user/export). */
router.get('/:id/export', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('admin.org.export'), exportOrganization);

/** Billing is the ONE service that syncs and reads an account's seat /
 *  entitlement window; any other service token is refused, exactly as on the
 *  `/internal/*` routes. */
const billingOnly = [requireInternalService({ callers: ['billing'] })];

/** PUT /organization/:id/seat-limit — seat/feature/tier entitlement sync.
 *  Two callers, two chains: the BILLING service (named-caller gate, NO step-up,
 *  so the sync needs no human MFA), or a platform operator overriding seats by
 *  hand, gated exactly like the sibling `PATCH /:id/tier` (system org +
 *  `orgs:manage` + aal2, then a step-up). */
router.put(
  '/:id/seat-limit',
  requireAuth,
  serviceOrUserGates(billingOnly, [...requireSystemOrgPermission('orgs:manage'), requireStepUp]),
  audited('admin.org.seatLimit.update'),
  updateOrganizationSeatLimit,
);

/** GET /organization/:id/seat-usage — pooled seat usage, for billing's over-cap
 *  gate (service tokens: billing only) or an admin reading their OWN account
 *  (`canAdministerOrg`, checked in the controller). */
router.get('/:id/seat-usage', requireAuth, serviceOrUserGates(billingOnly, []), getOrganizationSeatUsage);

/** GET /organization/:id/feature-entitlements — internal account feature-entitlement
 *  read for billing's entitlement-drift reconciler. Same gate as seat-usage:
 *  billing, or an organization admin of the account (checked in controller). */
router.get('/:id/feature-entitlements', requireAuth, serviceOrUserGates(billingOnly, []), getOrganizationFeatureEntitlements);

/** GET /organization/:id/support-usage — the account's support-contact caps and
 *  pooled active designations, for billing's over-cap gate and drift reconciler.
 *  Same gate as seat-usage. */
router.get('/:id/support-usage', requireAuth, serviceOrUserGates(billingOnly, []), getOrganizationSupportUsage);

/*
 * Per-org SSO / IdP self-service (customer org-admin manages THEIR OWN org's
 * SSO). `requirePermission('org_idp:write')` is the capability gate — the sensitive
 * SSO/IdP capability that was split OUT of `org_settings:write` so a custom role can
 * grant general settings WITHOUT the login-controlling IdP config (it stays in
 * the admin/owner bundles, so existing admins are unaffected; superadmins bypass
 * via `hasPermission`). The controllers add the tenancy gate (`requireOrgScope`:
 * own org / managed team) AND an `sso`-entitlement check. Secret-bearing writes
 * are step-up gated, just like the superadmin `/admin/org-idp/*` fleet routes.
 * The two-segment `/:id/idp` path never collides with the single-segment
 * `GET /:id` read above.
 */

/** GET /organization/:id/idp - Read own-org IdP config (config: null if unset) */
router.get('/:id/idp', requireAuth, requirePermission('org_idp:write'), getOwnOrgIdpConfig);

/*
 * ASSURANCE on every IdP WRITE, self-serve and fleet alike: whoever
 * controls an org's IdP can sign in as any of its members, so the session must
 * be MFA-grade (`minAssurance: 2`) and the confirmation must be earned by a
 * SECOND FACTOR (`STRONG_STEP_UP_METHODS`) rather than by re-entering the
 * password the session was opened with. Reading the config is unchanged.
 */

/** PUT /organization/:id/idp - Upsert own-org IdP config (step-up: secret-bearing) */
router.put('/:id/idp', requireAuth, requirePermission('org_idp:write'), requireAssurance({ minAssurance: 2 }), requireStepUp({ methods: STRONG_STEP_UP_METHODS }), audited('admin.org-idp.upsert'), putOwnOrgIdpConfig);

/** PATCH /organization/:id/idp - Partial update of own-org IdP config (step-up) */
router.patch('/:id/idp', requireAuth, requirePermission('org_idp:write'), requireAssurance({ minAssurance: 2 }), requireStepUp({ methods: STRONG_STEP_UP_METHODS }), audited('admin.org-idp.upsert'), patchOwnOrgIdpConfig);

/** DELETE /organization/:id/idp - Remove own-org IdP config (step-up) */
router.delete('/:id/idp', requireAuth, requirePermission('org_idp:write'), requireAssurance({ minAssurance: 2 }), requireStepUp({ methods: STRONG_STEP_UP_METHODS }), audited('admin.org-idp.delete'), deleteOwnOrgIdpConfig);

/*
 * SSO setup helpers (org_idp:write, own org / managed team, `sso`-entitled — checked
 * in the controllers). None of these WRITES the connection, so none needs the
 * step-up the writes above carry:
 *   - sp-info: the values to register at the IdP, computed from server config;
 *   - metadata/import: parse IdP metadata (XML, or an SSRF-guarded URL fetch)
 *     into form fields the admin then saves through PUT/PATCH above;
 *   - test + test/complete: a DRY-RUN round trip to the IdP that reports what a
 *     sign-in would do and never creates a session, user or membership.
 * "SSO required" itself is switched through PATCH /:id/idp (`ssoRequired`), so
 * it inherits that route's assurance + strong step-up.
 */
router.get('/:id/idp/sp-info', requireAuth, requirePermission('org_idp:write'), getOwnOrgIdpSpInfo);
router.post('/:id/idp/metadata/import', requireAuth, requirePermission('org_idp:write'), audited('org.idp.metadata.import'), importOwnOrgIdpMetadata);
router.post('/:id/idp/test', requireAuth, requirePermission('org_idp:write'), audited('sso.test'), startSsoTest);
router.post('/:id/idp/test/complete', requireAuth, requirePermission('org_idp:write'), audited('sso.test'), completeSsoTest);

/*
 * IdP group → Role mappings — what the IdP's groups are worth inside the
 * org. Gated on `roles:manage`, NOT `org_idp:write`: a mapping grants Roles, so it
 * belongs to whoever manages Roles, and an org can delegate the login connection
 * and the Role policy to different people. The controller adds the own-org /
 * managed-team scope and the `sso` entitlement; the service applies the Role
 * ceiling and refuses any Role conferring ownership or platform-admin.
 *
 * No step-up: this is the same class of action as adding a member to a Role
 * (`POST /:id/roles/:roleId/members`), which is not step-up gated either — it
 * mints no secret and grants nothing the actor doesn't already hold.
 */
router.get('/:id/idp/group-mappings', requireAuth, requirePermission('roles:manage'), listOrgIdpGroupMappings);
router.post('/:id/idp/group-mappings', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.idp.mapping.upsert'), createOrgIdpGroupMapping);
router.put('/:id/idp/group-mappings/:mappingId', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.idp.mapping.upsert'), updateOrgIdpGroupMapping);
router.delete('/:id/idp/group-mappings/:mappingId', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.idp.mapping.delete'), deleteOrgIdpGroupMapping);

/*
 * Organization Members (admin can manage any org). Every write is subject to
 * the org's "administrative actions require MFA" policy (`adminMfa`).
 */

/** GET /organization/:id/members - List organization members */
router.get('/:id/members', requireAuth, getOrganizationMembers);

/** GET /organization/:id/members/:userId/exists - Active-membership probe
 *  (service principal / org reader). Used by the message service to reject a
 *  per-user DM addressed to a non-member. */
router.get('/:id/members/:userId/exists', requireAuth, checkOrganizationMembership);

/** POST /organization/:id/members - Add member to organization (admin only) */
router.post('/:id/members', requireAuth, requirePermission('members:manage'), adminMfa, audited('org.member.add'), addMemberToOrganization);

/** POST /organization/:id/members/bulk-add - Add one user to several teams in
 *  the org's subtree at once (admin/parent-admin only). */
router.post('/:id/members/bulk-add', requireAuth, requirePermission('members:manage'), adminMfa, audited('org.member.add'), bulkAddMemberToTeams);

/** GET /organization/:id/teams - Descendant team roster (no member context). */
router.get('/:id/teams', requireAuth, getOrganizationTeams);

/** GET /organization/:id/teams/deleted - Soft-deleted teams of :id still inside
 *  their retention window (restorable via POST /:teamId/restore).
 *  `org_settings:write` is the capability gate; `canManageOrgScope(:id)` the tenancy gate. */
router.get('/:id/teams/deleted', requireAuth, requirePermission('org_settings:write'), listDeletedTeams);

/** DELETE /organization/:id/teams/:teamId - A parent admin soft-deletes one of
 *  its own teams (same retention window + snapshot as sysadmin DELETE /:id).
 *  Step-up gated like every org delete. 404 unless :teamId's parent is :id. */
router.delete('/:id/teams/:teamId', requireAuth, requirePermission('org_settings:write'), requireStepUp, audited('org.team.delete'), deleteTeam);

/** GET /organization/:id/member/:memberId/teams - Descendant teams annotated
 *  with the member's membership (manage-teams view). */
router.get('/:id/member/:memberId/teams', requireAuth, getMemberTeams);

/** DELETE /organization/:id/members/:userId - Remove member from organization (admin only) */
router.delete('/:id/members/:userId', requireAuth, requirePermission('members:manage'), adminMfa, audited('org.member.remove'), removeMemberFromOrganization);

/** PATCH /organization/:id/members/:userId/deactivate - Deactivate member (admin only) */
router.patch('/:id/members/:userId/deactivate', requireAuth, requirePermission('members:manage'), adminMfa, audited('org.member.deactivate'), deactivateMember);

/** PATCH /organization/:id/members/:userId/activate - Reactivate member (admin only) */
router.patch('/:id/members/:userId/activate', requireAuth, requirePermission('members:manage'), adminMfa, audited('org.member.activate'), activateMember);

/*
 * MFA recovery — the TWO-PERSON reset of a member's second factors. An
 * owner/admin REQUESTS it with a reason; a DIFFERENT owner/admin of the org or
 * of a parent org, or a sysadmin, APPROVES it. `members:manage` is the
 * capability; the controller adds `canAdministerOrg` (owner/admin of the org or
 * an ancestor) and the two-person rule.
 *
 * Both halves ALWAYS need an `aal: 2` session and a step-up — removing someone
 * else's factors must never be something a single-factor session can start, let
 * alone finish — and the APPROVAL's step-up must be earned with a second factor.
 * Denying (or withdrawing) only removes a pending action, so it needs neither.
 */
router.get('/:id/mfa-resets', requireAuth, requirePermission('members:manage'), listMfaResets);
router.post('/:id/mfa-resets', requireAuth, requirePermission('members:manage'), mfaGrade, requireStepUp, audited('auth.mfa.reset_requested'), requestMfaReset);
router.post(
  '/:id/mfa-resets/:requestId/approve',
  requireAuth,
  requirePermission('members:manage'),
  mfaGrade,
  requireStepUp({ methods: STRONG_STEP_UP_METHODS }),
  audited('auth.mfa.reset_approved'),
  approveMfaReset,
);
router.post('/:id/mfa-resets/:requestId/deny', requireAuth, requirePermission('members:manage'), audited('auth.mfa.reset_denied'), denyMfaReset);

/*
 * Permission Roles (first-class RBAC). Membership drives the cached
 * UserOrganization.role; Admin → org-admin, Super Admin (system org
 * only) → platform admin.
 */

/** GET /organization/:id/roles - List roles + members */
router.get('/:id/roles', requireAuth, getOrganizationRoles);

/** POST /organization/:id/roles - Create a custom permission role (admin only) */
router.post('/:id/roles', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.role.create'), createOrganizationRole);

/** PUT /organization/:id/roles/:roleId - Update a custom role (admin only) */
router.put('/:id/roles/:roleId', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.role.update'), updateOrganizationRole);

/** DELETE /organization/:id/roles/:roleId - Delete a custom role (admin only) */
router.delete('/:id/roles/:roleId', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.role.delete'), deleteOrganizationRole);

/** POST /organization/:id/roles/:roleId/members - Add member to a role (admin only) */
router.post('/:id/roles/:roleId/members', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.role.member.add'), addRoleMember);

/** DELETE /organization/:id/roles/:roleId/members/:userId - Remove member from a role (admin only) */
router.delete('/:id/roles/:roleId/members/:userId', requireAuth, requirePermission('roles:manage'), adminMfa, audited('org.role.member.remove'), removeRoleMember);

/*
 * Service accounts — org-scoped non-human principals and their `pb_sa_…`
 * keys. EVERY route, read included, requires `service_accounts:manage`: the
 * listing is an inventory of the org's machine credentials (which exist, what
 * they can do, when they were last used), and nothing in the product needs a
 * plain member to see it. Writes add step-up — creating an account or issuing a
 * key mints a durable machine credential, the same class of action PAT creation
 * is step-up gated for — and a service-account key can never satisfy step-up
 * itself, so one key can't be used to mint another.
 *
 * The two mints are also `aal: 2`, with ONE named exemption: the
 * bootstrap-administrator window, where the install's only admin has no factor to
 * be MFA-grade with yet and `init-platform.sh` must create the `setup` account to
 * do anything at all (`setupMfaGrade` / {@link isBootstrapSetupRequest}).
 */

/** GET /organization/:id/service-accounts - List accounts + their keys */
router.get('/:id/service-accounts', requireAuth, requirePermission('service_accounts:manage'), getOrganizationServiceAccounts);

/** GET /organization/:id/service-accounts/:accountId - One account + its keys */
router.get('/:id/service-accounts/:accountId', requireAuth, requirePermission('service_accounts:manage'), getOrganizationServiceAccount);

/** POST /organization/:id/service-accounts - Create a service account.
 *  Always `aal: 2`: it (and the key mint below) creates a durable machine
 *  credential, so the person minting it must have a second factor. */
router.post(
  '/:id/service-accounts',
  requireAuth,
  requirePermission('service_accounts:manage'),
  resolveBootstrapSetupWindow,
  setupMfaGrade,
  requireStepUp,
  audited('org.service-account.create'),
  createOrganizationServiceAccount,
);

/** POST /organization/:id/service-accounts/provision-key - Find-or-create an
 *  account by name, issue it a key, and retire its oldest key at the active-key
 *  cap — all behind ONE step-up (`pipeline-manager infra store-token`). Its gates
 *  are exactly the union of create-account and issue-key above (the same
 *  `setupMfaGrade` incl. its bootstrap exemption), and it declares the audit
 *  action of each step it may take. Registered before the `:accountId` routes so
 *  the literal segment is never read as an account id. */
router.post(
  '/:id/service-accounts/provision-key',
  requireAuth,
  requirePermission('service_accounts:manage'),
  resolveBootstrapSetupWindow,
  setupMfaGrade,
  requireStepUp,
  audited('org.service-account.create', 'org.service-account.key.create', 'org.service-account.key.revoke'),
  provisionOrganizationServiceAccountKey,
);

/** PATCH /organization/:id/service-accounts/:accountId - Update description/roles/budget/disabled */
router.patch(
  '/:id/service-accounts/:accountId',
  requireAuth,
  requirePermission('service_accounts:manage'),
  requireStepUp,
  audited('org.service-account.update'),
  updateOrganizationServiceAccount,
);

/** DELETE /organization/:id/service-accounts/:accountId - Delete the account + every key */
router.delete(
  '/:id/service-accounts/:accountId',
  requireAuth,
  requirePermission('service_accounts:manage'),
  requireStepUp,
  audited('org.service-account.delete'),
  deleteOrganizationServiceAccount,
);

/** POST /organization/:id/service-accounts/:accountId/keys - Issue a key (shown once) */
router.post(
  '/:id/service-accounts/:accountId/keys',
  requireAuth,
  requirePermission('service_accounts:manage'),
  resolveBootstrapSetupWindow,
  setupMfaGrade,
  requireStepUp,
  audited('org.service-account.key.create'),
  createOrganizationServiceAccountKey,
);

/** DELETE /organization/:id/service-accounts/:accountId/keys/:keyId - Revoke one key.
 *  NOT step-up gated: revocation is the safe direction (it only ever removes
 *  access), and a compromised-key response must never be blocked on a second
 *  factor — mirroring DELETE /user/keys/:id. */
router.delete(
  '/:id/service-accounts/:accountId/keys/:keyId',
  requireAuth,
  requirePermission('service_accounts:manage'),
  audited('org.service-account.key.revoke'),
  revokeOrganizationServiceAccountKey,
);

/*
 * Ownership Transfer
 */

/** PATCH /organization/:id/transfer-owner - Transfer organization ownership (admin only).
 *  Always `aal: 2`: handing the org to someone else is irreversible by the actor. */
router.patch('/:id/transfer-owner', requireAuth, requirePermission('org_settings:write'), mfaGrade, requireStepUp, audited('org.ownership.transfer'), transferOrganizationOwnership);

export default router;
