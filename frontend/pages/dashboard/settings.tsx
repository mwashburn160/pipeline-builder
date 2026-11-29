import dynamic from 'next/dynamic';
import { useEffect, useEffectEvent, useState } from 'react';
import { formatError } from '@/lib/constants';
import { CheckCircle, MailWarning, User, Building2, Trash2, Clock } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { hasPermission } from '@/lib/auth-helpers';
import { useFetch } from '@/hooks/useFetch';
import { useFormState } from '@/hooks/useFormState';
import { LoadingPage, PanelLoading } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { TabBar, tabPanelProps } from '@/components/ui/TabBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { FormSection } from '@/components/ui/FormSection';
import { FormField } from '@/components/ui/FormField';
import { Callout } from '@/components/ui/Callout';
import { RetryError } from '@/components/ui/RetryError';
import { Button } from '@/components/ui/Button';
import { ReadOnlyNotice } from '@/components/ui/ReadOnlyNotice';
import { Input } from '@/components/ui/Input';
import { PersonalDataExport } from '@/components/settings/PersonalDataExport';
import { AccountDeletionDetails, deletionBlockedReason } from '@/components/settings/AccountDeletionDetails';
import type { AccountDeletionPlan } from '@/lib/api/domains/auth';
import { DOMAIN_SETTINGS_ANCHOR } from '@/components/sso/VerifiedDomainPicker';
import { OrgSettingsPagesCard } from '@/components/settings/OrgSettingsPagesCard';
import { PIPELINE_RUNNERS_ANCHOR } from '@/lib/pipeline-runners';
import { ORG_SETTINGS_SECTIONS, PLUGIN_SECURITY_ANCHOR, type OrgSettingsSectionId } from '@/lib/org-settings-sections';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { RelativeTime } from '@/components/ui/RelativeTime';
import Link from 'next/link';
import api from '@/lib/api';
import { continueAfterStepUp } from '@/lib/api/errors';
import { invalidate } from '@/lib/api-cache';
import { decodeJwt } from '@/lib/jwt';
import { useUrlTab } from '@/hooks/useUrlTab';
import { SESSIONS_HREF } from '@/lib/security-links';
import { ErrorAlert } from '@/components/ui/ErrorAlert';

// Inactive tabs and on-demand dialogs load as their own chunks, on first render.
const DomainJoinSettings = dynamic(() => import('@/components/settings/DomainJoinSettings').then((mod) => mod.DomainJoinSettings), { loading: PanelLoading });
const SupportContactSettings = dynamic(() => import('@/components/settings/SupportContactSettings').then((mod) => mod.SupportContactSettings), { loading: PanelLoading });
const MfaPolicySettings = dynamic(() => import('@/components/settings/MfaPolicySettings').then((mod) => mod.MfaPolicySettings), { loading: PanelLoading });
const PasswordPolicySettings = dynamic(() => import('@/components/settings/PasswordPolicySettings').then((mod) => mod.PasswordPolicySettings), { loading: PanelLoading });
const AuthenticatorPolicySettings = dynamic(() => import('@/components/settings/AuthenticatorPolicySettings').then((mod) => mod.AuthenticatorPolicySettings), { loading: PanelLoading });
const SessionPolicySettings = dynamic(() => import('@/components/settings/SessionPolicySettings').then((mod) => mod.SessionPolicySettings), { loading: PanelLoading });
const ImpersonationPolicySettings = dynamic(() => import('@/components/settings/ImpersonationPolicySettings').then((mod) => mod.ImpersonationPolicySettings), { loading: PanelLoading });
const PipelineRunnersSettings = dynamic(() => import('@/components/settings/PipelineRunnersSettings').then((mod) => mod.PipelineRunnersSettings), { loading: PanelLoading });
const PipelineToolchainSettings = dynamic(() => import('@/components/settings/PipelineToolchainSettings').then((mod) => mod.PipelineToolchainSettings), { loading: PanelLoading });
const PluginSecurityNotificationSettings = dynamic(() => import('@/components/settings/PluginSecurityNotificationSettings').then((mod) => mod.PluginSecurityNotificationSettings), { loading: PanelLoading });
const AIProviderConfig = dynamic(() => import('@/components/settings/AIProviderConfig').then((mod) => mod.AIProviderConfig), { loading: PanelLoading });
const OrgDataExport = dynamic(() => import('@/components/settings/OrgDataExport').then((mod) => mod.OrgDataExport), { loading: PanelLoading });

// Account settings: who you are, and what your organization is configured to do.
// Each tab is deep-linkable via `?tab=`.
//
// SIGN-IN CREDENTIALS ARE NOT HERE. Password, passkeys, authenticator app,
// sessions and keys moved to /dashboard/security, which is one page for all of
// them instead of three that pointed at each other.
const SETTINGS_TABS = [
  { id: 'profile', label: 'Profile' },
  { id: 'organization', label: 'Organization' },
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number]['id'];
const SETTINGS_TAB_IDS = SETTINGS_TABS.map((t) => t.id) as readonly string[];

/** Card anchors on the Organization tab → the section that renders them. */
const ANCHOR_SECTIONS: Readonly<Record<string, OrgSettingsSectionId>> = {
  [DOMAIN_SETTINGS_ANCHOR]: 'general',
  [PIPELINE_RUNNERS_ANCHOR]: 'pipelines',
  [PLUGIN_SECURITY_ANCHOR]: 'pipelines',
};

/** User and organization settings page. Manages profile info, org identity and
 *  policy, AI provider API keys, and account deletion. */
export default function SettingsPage() {
  const { user, organizations, isReady, refreshUser, can, isSuperAdmin, isAdmin, isReadOnly } = useAuthGuard();
  // The active org's parent name (teams only): names the parent on the runner
  // signing-key card ("Inherit from …"), which the key DTO only carries in inherit mode.
  const parentOrgName = organizations?.find((o) => o.id === user?.organizationId)?.parentOrgName;
  // READ visibility for the org cards: the raw permission, which a read-only
  // impersonation still holds. `can()` stays the gate for WRITES (each card
  // takes `readOnly`). See the note on the Organization tab below.
  const canSeeOrgSettings = hasPermission(user, 'org_settings:write');
  const canSeeImpersonationPolicy = hasPermission(user, 'org_impersonation:write');
  // Plugin security notifications: readable with `plugins:read`, edited with `org_settings:write`.
  const canSeePluginSecurity = canSeeOrgSettings || hasPermission(user, 'plugins:read');
  // Pipeline toolchain: readable with `pipelines:read`, edited with `toolchain:manage`.
  const canSeeToolchain = hasPermission(user, 'pipelines:read');
  // The org settings with pages of their own, by those pages' gates: SSO rides
  // `org_idp:write`, incident reporting is org-admin.
  const canSeeSso = hasPermission(user, 'org_idp:write');
  const canSeeIncidents = isAdmin;

  const orgId = user?.organizationId;

  // Which Organization sections have at least one card this viewer can see.
  // Each entry is the OR of its cards' own mount conditions below — keep the two
  // in step, or a section shows empty (or hides a card the viewer may see).
  const sectionVisible: Record<OrgSettingsSectionId, boolean> = {
    general: canSeeOrgSettings,
    security: !!orgId && (canSeeOrgSettings || canSeeImpersonationPolicy),
    pipelines: canSeeToolchain || (!!orgId && (canSeeOrgSettings || canSeePluginSecurity)),
    ai: true,
    data: canSeeOrgSettings && !!orgId,
    integrations: canSeeSso || canSeeIncidents,
  };
  const orgSections = ORG_SETTINGS_SECTIONS.filter((s) => sectionVisible[s.id]);
  const orgSectionIds = orgSections.map((s) => s.id);

  // Tab state lives in `?tab=` (and the Organization section in `?section=`) so
  // the view is shareable, refresh-safe and back/forward-friendly. `useUrlTab`
  // owns the hydrate + shallow write-back. A card's anchor (`#email-domains`,
  // the SSO wizard's "verify a domain"; `#pipeline-runners`, the pipeline
  // page's runner errors; `#plugin-security`) is registered at BOTH levels, so
  // the fragment alone opens the tab and the section that render it, and
  // `useUrlTab` scrolls once the card has actually rendered.
  const [activeTab, changeTab] = useUrlTab<SettingsTab>(
    'tab',
    SETTINGS_TAB_IDS as readonly SettingsTab[],
    'profile',
    {
      hashTabs: Object.fromEntries(Object.keys(ANCHOR_SECTIONS).map((a) => [a, 'organization' as const])),
      clearOnSelect: ['section'],
    },
  );
  // Only the sections the viewer can see are valid, and the first of them is
  // the default — so a link naming a hidden section opens the first visible one.
  const [urlSection, changeSection] = useUrlTab<OrgSettingsSectionId>(
    'section',
    orgSectionIds,
    orgSectionIds[0] ?? 'ai',
    { hashTabs: ANCHOR_SECTIONS },
  );
  // `ai` is visible to everyone, so it is a real section to fall back to.
  const activeSection = orgSectionIds.includes(urlSection) ? urlSection : (orgSectionIds[0] ?? 'ai');
  const activeSectionMeta = orgSections.find((s) => s.id === activeSection);

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const profile = useFormState();
  // A profile save that CHANGES the email, held until StepUpModal confirms: the
  // server step-up gates that one edit (the email is where a password reset is
  // sent). Username-only saves go straight through.
  const [pendingProfile, setPendingProfile] = useState<{ username?: string; email?: string } | null>(null);

  // Email-verification resend (surfaced next to the Unverified state below).
  const verify = useFormState();
  const handleResendVerification = async () => {
    await verify.run(
      () => api.sendVerificationEmail(),
      { successMessage: 'Verification email sent — check your inbox for the link.' },
    );
  };

  // Superadmins can mark their email verified directly (no emailed link) — a
  // no-outbound-email operator convenience. The backend gates this to superadmin
  // ONLY (an admin/owner gate was insecure: every user owns their personal org,
  // so it reduced to "anyone can self-verify" — the domain-join trust hole).
  // `!isReadOnly` hides it under read-only impersonation (the POST would 403).
  const canMarkVerified = isSuperAdmin && !isReadOnly;
  const markVerify = useFormState();
  const handleMarkVerified = async () => {
    await markVerify.run(
      async () => {
        const res = await api.markEmailVerified();
        await refreshUser(); // flips the banner to the verified state
        return res;
      },
      { successMessage: 'Email marked verified.' },
    );
  };

  // Step-up gate state: when set, StepUpModal renders — it is BOTH the
  // confirmation and the gate — and on success deletes the account. It holds
  // the deletion PLAN (GET /user/account/deletion), read first so the one
  // dialog says which case applies: owned orgs that go with the account (no
  // other members), or the ones that block it (the confirm is then disabled).
  const [pendingDelete, setPendingDelete] = useState<AccountDeletionPlan | null>(null);
  const deletionPlan = useFormState();
  const openDelete = async () => {
    await deletionPlan.run(async () => {
      const res = await api.getAccountDeletionPlan();
      if (!res.data) throw new Error('Could not check what deleting your account would do');
      setPendingDelete(res.data);
      return res;
    });
  };

  // Seed the form once per signed-in user — NOT on every profile refresh, which
  // would overwrite whatever the user is typing. The seed reads the current
  // profile (an Effect Event); only a change of signed-in user triggers it.
  const seedProfileForm = useEffectEvent(() => {
    if (user) {
      setUsername(user.username);
      setEmail(user.email);
    }
  });
  const userId = user?.id;
  useEffect(() => {
    seedProfileForm();
  }, [userId]);

  const handleProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const updates: { username?: string; email?: string } = {};
    if (username !== user?.username) updates.username = username;
    if (email !== user?.email) updates.email = email;

    if (Object.keys(updates).length === 0) {
      profile.setError('No changes to save');
      return;
    }
    if (updates.email !== undefined) {
      setPendingProfile(updates);
      return;
    }
    await saveProfile(updates);
  };

  const saveProfile = async (updates: { username?: string; email?: string }, stepUpToken?: string) => {
    await profile.run(
      () => api.updateProfile(updates, stepUpToken),
      { successMessage: 'Profile updated successfully', onSuccess: () => { void refreshUser(); } },
    );
  };

  const executeProfile = async (stepUpToken: string) => {
    const updates = pendingProfile;
    setPendingProfile(null);
    if (updates) await saveProfile(updates, stepUpToken);
  };

  // Step-up gated, so StepUpModal IS the confirmation — there is no
  // DeleteConfirmModal triplet for `useDelete` to fold away. The replay still
  // matters: a refused-again token hands the refusal to the global dialog, and
  // the sign-out must follow the replay rather than an error the form shows.
  const executeDelete = async (stepUpToken: string) => {
    const done = () => { window.location.href = '/'; };
    try {
      await api.deleteAccount(stepUpToken);
    } catch (err) {
      if (continueAfterStepUp(err, done)) return;
      // Shown on the Delete card: a 400 USER_OWNER_HAS_ORGS (membership changed
      // since the plan was read) or a 502 (an org's recovery snapshot failed —
      // nothing was deleted) both say what happened in the message.
      deletionPlan.setError(formatError(err, 'Failed to delete account'));
      return;
    }
    done();
  };

  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout title="Settings" subtitle="Account preferences and defaults">
      <div className="space-y-6">
        <TabBar items={[...SETTINGS_TABS]} activeId={activeTab} onSelect={(id) => changeTab(id as SettingsTab)} />
        {/* Profile writes are the viewer's OWN account, which isn't
            capability-gated (so `can()` doesn't catch them) — gate on `isReadOnly`. */}
        <ReadOnlyNotice show={isReadOnly && activeTab === 'profile'} />

        {activeTab === 'profile' && (
        <div className="space-y-6">
        {/* Profile */}
        <FormSection
          icon={User}
          title="Profile"
          description="Your display name and sign-in email."
          error={profile.error}
          success={profile.success}
          onSubmit={handleProfileSubmit}
          submitLabel="Save changes"
          submitLoading={profile.loading}
          submitDisabled={isReadOnly}
        >
          <FormField label="Username">
            <Input type="text" value={username} onChange={(e) => setUsername(e.target.value)} disabled={profile.loading || isReadOnly} />
          </FormField>

          <FormField label="Email">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={profile.loading || isReadOnly} />
          </FormField>

          {user.isEmailVerified ? (
            <Callout variant="success" icon={CheckCircle}>Your email address is verified.</Callout>
          ) : (
            <Callout variant="warning" icon={MailWarning} title="Your email address is unverified">
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {canMarkVerified && (
                  <Button type="button" variant="secondary" size="sm" loading={markVerify.loading} onClick={handleMarkVerified}>
                    Mark as verified
                  </Button>
                )}
                <Button type="button" variant="secondary" size="sm" loading={verify.loading} onClick={handleResendVerification} readOnly={isReadOnly}>
                  Resend verification email
                </Button>
              </div>
            </Callout>
          )}
          <ErrorAlert message={verify.error} />
          {verify.success && <p className="text-xs text-success">{verify.success}</p>}
          <ErrorAlert message={markVerify.error} />
          {markVerify.success && <p className="text-xs text-success">{markVerify.success}</p>}

          <SessionStartedRow />
        </FormSection>

        {/* The viewer's own data (not the org's — that export is on the
            Organization tab). A read, so it stays during read-only sessions. */}
        <PersonalDataExport />

        {/* Danger Zone. It sits with the account it deletes, not with the
            sign-in factors — those are on the Security page now. */}
        <SectionCard
          icon={Trash2}
          title="Delete account"
          description="Permanently delete your account. An organization you are the only member of is deleted with it; one with other members must be handed on first."
          className="border-danger/40"
        >
          <div className="space-y-3">
            <ErrorAlert message={deletionPlan.error} />
            <Button variant="danger" onClick={() => void openDelete()} loading={deletionPlan.loading} readOnly={isReadOnly}>
              Delete account
            </Button>
          </div>
        </SectionCard>
        </div>
        )}

        {activeTab === 'organization' && (
          <div className="space-y-6">
            {/* The tab was one long column of thirteen cards; it is grouped into
                sections now, each shown only when the viewer can see one of its
                cards (see `sectionVisible`). */}
            <div className="space-y-2">
              <TabBar
                variant="pill"
                idPrefix="org-settings"
                ariaLabel="Organization sections"
                items={orgSections.map((s) => ({ id: s.id, label: s.label }))}
                activeId={activeSection}
                onSelect={(id) => changeSection(id as OrgSettingsSectionId)}
              />
              {activeSectionMeta && (
                <p className="text-sm text-fg-muted" data-testid="org-section-description">{activeSectionMeta.description}</p>
              )}
            </div>

            <div {...tabPanelProps('org-settings', activeSection)} className="space-y-6 focus:outline-none">
            {/* VISIBILITY rides the raw permission; `readOnly` disables the
                controls. These cards were gated on `can()`, which is false for any
                mutation permission under read-only impersonation — so a sysadmin
                investigating "why can't this user sign in" found the identity,
                domain, impersonation, MFA, password, authenticator and session policies
                simply GONE instead of shown disabled, and the `readOnly` props below
                could never be true. members.tsx already fixed this the same way. */}

            {activeSection === 'general' && (
              <>
                {/* Organization Identity (owner/admin self-serve) */}
                {canSeeOrgSettings && <OrgIdentitySettings onSaved={refreshUser} readOnly={isReadOnly} />}

                {/* Email domains: DNS verification (what single sign-on serves) +
                    domain-based join (owner/admin self-serve). The SSO wizard deep
                    links here — see DOMAIN_SETTINGS_ANCHOR. */}
                {canSeeOrgSettings && user.organizationId && (
                  <DomainJoinSettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}

                {/* Support contacts: who may raise and own a support case. Same
                    capability as the other org settings. Mounted here rather than on
                    a support page because it is an ORG setting about the org's own
                    people, and because an admin who just bought support has no other
                    place to look — and until somebody is designated, every support
                    send opens no case at all. */}
                {canSeeOrgSettings && user.organizationId && (
                  <SupportContactSettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}
              </>
            )}

            {activeSection === 'security' && (
              <>
                {/* Two-factor requirement. Same capability as the other org
                    security settings; the WRITE is step-up gated server-side because
                    turning it OFF removes a control for every member. */}
                {canSeeOrgSettings && user.organizationId && (
                  <MfaPolicySettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}

                {/* Security policy: password minimum + approved authenticator models.
                    Same capability as the two-factor requirement; both writes are
                    step-up gated server-side, and LOOSENING either also needs a
                    session opened with a second factor. */}
                {canSeeOrgSettings && user.organizationId && (
                  <PasswordPolicySettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}
                {canSeeOrgSettings && user.organizationId && (
                  <AuthenticatorPolicySettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}
                {/* Session lifetime (maximum age / idle timeout). Same capability and
                    step-up as the password minimum; LENGTHENING also needs a second
                    factor. It can only shorten the platform defaults. */}
                {canSeeOrgSettings && user.organizationId && (
                  <SessionPolicySettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}

                {/* Administrator access (impersonation policy). Mounted in the same
                    change that ENFORCES it — never shown while it controlled nothing.
                    Its own capability, `org_impersonation:write`, not org_settings:write, so a role
                    that manages general settings can't also open the org to impersonation. */}
                {canSeeImpersonationPolicy && user.organizationId && (
                  <ImpersonationPolicySettings orgId={user.organizationId} readOnly={isReadOnly} />
                )}
              </>
            )}

            {activeSection === 'pipelines' && (
              <>
                {/* Pipeline runners: the Lambdas in customer AWS accounts that every
                    pipeline run goes through, and the org's runner signing key.
                    Always shown to org admins (same capability as the other org
                    settings); every write is step-up gated and MFA-grade
                    server-side. Renders nothing only while runners are unavailable
                    (paused, or secret encryption not set up). The pipeline page's
                    Re-run / Stop errors deep link here (PIPELINE_RUNNERS_ANCHOR). */}
                {canSeeOrgSettings && user.organizationId && (
                  <PipelineRunnersSettings orgId={user.organizationId} readOnly={isReadOnly} parentOrgName={parentOrgName} />
                )}

                {/* Pipeline toolchain: which managed build-image + cdk-synth release
                    this org's unpinned pipelines run (teams: inherit the root's).
                    Read with `pipelines:read`; writes need `toolchain:manage` and
                    are step-up gated server-side. */}
                {canSeeToolchain && (
                  <PipelineToolchainSettings
                    canEdit={hasPermission(user, 'toolchain:manage')}
                    readOnly={isReadOnly}
                  />
                )}

                {/* Plugin security: who hears about plugin versions the scan gates
                    block, and about new findings from the nightly rescan. The
                    Notifications page links here (PLUGIN_SECURITY_ANCHOR). */}
                {canSeePluginSecurity && user.organizationId && (
                  <div id={PLUGIN_SECURITY_ANCHOR} tabIndex={-1} className="scroll-mt-6 outline-none">
                    <PluginSecurityNotificationSettings
                      orgId={user.organizationId}
                      canEdit={canSeeOrgSettings}
                      readOnly={isReadOnly}
                    />
                  </div>
                )}
              </>
            )}

            {/* AI Providers */}
            {activeSection === 'ai' && <AIProviderConfig canEdit={can('org_settings:write')} />}

            {/* Data portability: the org's own export (a read — shown during a
                read-only session too). Same capability as the endpoint. */}
            {activeSection === 'data' && canSeeOrgSettings && user.organizationId && (
              <OrgDataExport orgId={user.organizationId} orgName={user.organizationName} />
            )}

            {activeSection === 'integrations' && (
              <OrgSettingsPagesCard showSso={canSeeSso} showIncidents={canSeeIncidents} />
            )}
            </div>
          </div>
        )}

      </div>

      {pendingProfile?.email !== undefined && (
        <StepUpModal
          title="Change your sign-in email?"
          action={`Change this account's sign-in email to ${pendingProfile.email}`}
          details={<p>Password resets and account notices will go to the new address, and it must be verified again. Your current address is told about the change.</p>}
          onConfirmed={executeProfile}
          onClose={() => setPendingProfile(null)}
        />
      )}

      {/* Deleting the account is destructive AND step-up gated, so it is ONE
          dialog that states what goes and takes the factor — the rule the whole
          app now follows, rather than a confirm modal in front of a step-up. */}
      {pendingDelete && (
        <StepUpModal
          title="Delete your account?"
          action="Delete this account and everything in it"
          details={<AccountDeletionDetails plan={pendingDelete} />}
          confirmDisabledReason={deletionBlockedReason(pendingDelete)}
          onConfirmed={executeDelete}
          onClose={() => setPendingDelete(null)}
        />
      )}
    </DashboardLayout>
  );
}

/**
 * Organization identity (name + URL slug) editor for owners/admins.
 *
 * Shown when the caller holds `org_settings:write` (the same capability the backend
 * requires), and rendered with `readOnly` under read-only impersonation so it is
 * visible but not editable; the backend additionally enforces that the caller
 * administers the target org. Loads the current org via GET /organization, saves via
 * PATCH /organization/:id/identity, and refreshes the auth profile on success so
 * a renamed org is reflected across the shell.
 */
function OrgIdentitySettings({ onSaved, readOnly = false }: { onSaved: () => Promise<void>; readOnly?: boolean }) {
  const form = useFormState();
  const [orgId, setOrgId] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [initial, setInitial] = useState<{ name: string; slug: string }>({ name: '', slug: '' });

  // A failed read shows an explicit error + retry instead of a silently-blank
  // form the user would edit blindly (and only find out it failed on save).
  const org = useFetch(async (signal) => {
    const res = await api.getMyOrganization({ signal });
    if (!res.data?.organization) throw new Error('Could not load your organization settings.');
    return res.data.organization;
  }, []);
  const loaded = !!org.data;

  useEffect(() => {
    if (!org.data) return;
    setOrgId(org.data.id);
    setName(org.data.name ?? '');
    setSlug(org.data.slug ?? '');
    setInitial({ name: org.data.name ?? '', slug: org.data.slug ?? '' });
  }, [org.data]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const updates: { name?: string; slug?: string } = {};
    const trimmedName = name.trim();
    const trimmedSlug = slug.trim().toLowerCase();
    if (trimmedName !== initial.name) updates.name = trimmedName;
    if (trimmedSlug !== initial.slug) updates.slug = trimmedSlug;

    if (Object.keys(updates).length === 0) {
      form.setError('No changes to save');
      return;
    }
    if (updates.name !== undefined && updates.name.length < 2) {
      form.setError('Organization name must be at least 2 characters');
      return;
    }
    if (updates.slug !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(updates.slug)) {
      form.setError('Slug may contain only lowercase letters, numbers, and single hyphens');
      return;
    }

    await form.run(
      () => api.updateOrganizationIdentity(orgId, updates),
      {
        successMessage: 'Organization updated successfully',
        onSuccess: (result) => {
          const saved = result.data?.organization;
          if (saved) {
            setName(saved.name);
            setSlug(saved.slug);
            setInitial({ name: saved.name, slug: saved.slug });
          }
          // The org switcher and every org list read the name through the shared
          // cache, so they keep the old one until it is dropped.
          invalidate.organizations();
          void onSaved();
        },
      },
    );
  };

  if (org.error) {
    return (
      <SectionCard icon={Building2} title="Identity">
        <RetryError message={formatError(org.error, 'Could not load your organization settings.')} onRetry={org.refetch} />
      </SectionCard>
    );
  }

  return (
    <FormSection
      icon={Building2}
      title="Identity"
      description="The organization's display name and URL slug."
      error={form.error}
      success={form.success}
      onSubmit={handleSubmit}
      submitLabel="Save organization"
      submitLoading={form.loading}
      submitDisabled={!loaded || readOnly}
    >
      <FormField label="Organization name">
        <Input type="text" value={name} onChange={(e) => setName(e.target.value)} disabled={!loaded || form.loading || readOnly} />
      </FormField>
      <FormField label="URL slug" hint="Lowercase letters, numbers, and hyphens. Must be unique.">
        <Input type="text" value={slug} onChange={(e) => setSlug(e.target.value)} disabled={!loaded || form.loading || readOnly} placeholder="my-organization" />
      </FormField>
    </FormSection>
  );
}

/**
 * Surfaces "this session started X ago" + a link to the sessions panel.
 * Sourced from the current access token's `iat` claim — no backend
 * round trip needed, and the value matches what Security → Sessions shows
 * for the active token.
 */
function SessionStartedRow() {
  const accessToken = api.getAccessToken();
  if (!accessToken) return null;
  const decoded = decodeJwt(accessToken);
  const iat = decoded?.payload && typeof (decoded.payload as { iat?: number }).iat === 'number'
    ? (decoded.payload as { iat: number }).iat
    : null;
  if (iat === null) return null;
  const issuedAt = iat * 1000;
  return (
    <Callout variant="neutral" icon={Clock}>
      Current session started{' '}
      <strong className="text-fg">
        <RelativeTime value={issuedAt} live />
      </strong>
      . If this looks wrong, sign out everywhere from{' '}
      <Link href={SESSIONS_HREF} className="action-link">Security → Sessions</Link>.
    </Callout>
  );
}
