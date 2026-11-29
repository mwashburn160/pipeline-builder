import dynamic from 'next/dynamic';
import { useCallback, useState, useMemo } from 'react';
import { useEventCallback } from '@/hooks/useLatest';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { UserPlus, Users, Building2, Mail } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { hasPermission } from '@/lib/auth-helpers';
import { useAuth } from '@/hooks/useAuth';
import { useFetch } from '@/hooks/useFetch';
import { useOrgHierarchy } from '@/hooks/useOrgHierarchy';
import { useListPage } from '@/hooks/useListPage';
import { useDelete } from '@/hooks/useDelete';
import { useMemberRoles } from '@/hooks/useMemberRoles';
import { useMemberTeams } from '@/hooks/useMemberTeams';
import { useMemberTeamsPanel } from '@/hooks/internal/useMemberTeamsPanel';
import { OrgReauthDialog } from '@/components/ui/OrgReauthDialog';
import { useToast } from '@/components/ui/Toast';
import { SearchInput } from '@/components/ui/SearchInput';
import { LoadingPage, PanelLoading } from '@/components/ui/Loading';
import { TabbedLayout as DashboardLayout } from '@/components/ui/TabbedPage';
import { Callout } from '@/components/ui/Callout';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { RoleBanner } from '@/components/ui/RoleBanner';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataTable } from '@/components/ui/DataTable';
import { Pagination } from '@/components/ui/Pagination';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { ActionBar } from '@/components/ui/ActionBar';
import { ManageTeamsModal } from '@/components/members/ManageTeamsModal';
import { AddToTeamModal } from '@/components/members/AddToTeamModal';
import { ManageRolesModal } from '@/components/members/ManageRolesModal';
import { buildMemberColumns } from '@/components/members/memberColumns';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { MfaResetPanel } from '@/components/members/MfaResetPanel';
import { POOLING_TITLE, poolingExplanation } from '@/components/quotas/constants';
import api from '@/lib/api';
import { invalidate, queryTags } from '@/lib/api-cache';
import { tierAllowsTeams, seatRemedy } from '@pipeline-builder/api-core/tier-limits';
import { seatRemedyLabel, seatsAtCapacity } from '@/lib/tiers';
import type { OrganizationMember } from '@/types';
import { formatError } from '@/lib/constants';
import { BILLING_HREF, INVITATIONS_HREF } from '@/lib/tabbed-pages';

// Loaded on first render, as its own chunk.
const TeamsCard = dynamic(() => import('@/components/teams/TeamsCard').then((mod) => mod.TeamsCard), { loading: PanelLoading });
const TeamMemberAccess = dynamic(() => import('@/components/members/TeamMemberAccess').then((mod) => mod.TeamMemberAccess), { loading: PanelLoading });
const AddMemberModal = dynamic(() => import('@/components/members/AddMemberModal').then((mod) => mod.AddMemberModal), { ssr: false, loading: () => null });
const CreateOrgModal = dynamic(() => import('@/components/members/CreateOrgModal').then((mod) => mod.CreateOrgModal), { ssr: false, loading: () => null });
const RequestMfaResetModal = dynamic(() => import('@/components/members/RequestMfaResetModal').then((mod) => mod.RequestMfaResetModal), { ssr: false, loading: () => null });

/** Ties the disabled Create Team button to the sentence that says why. */
const CREATE_TEAM_REASON_ID = 'create-team-blocked-reason';

/**
 * The Members page's two `members:manage` tabs: the roster (`members`) and the
 * org's teams (`teams`). One component because both read the same roster,
 * team list and seat state; `view` picks which half renders.
 */
export default function MembersTab({ view = 'members' }: { view?: 'members' | 'teams' }) {
  // The read gate (`members:manage`) is the tab's own (`src/lib/tabbed-pages.ts`).
  const { accessDenied, user, isReady, isAuthenticated, isSuperAdmin, isAdmin, isReadOnly, can } = useAuthGuard();
  // Capability to manage members — role admins/owners hold it via their bundle,
  // and so do custom-role members granted `members:manage`. `can()` is
  // read-only-aware (false under read-only impersonation) — use it for the WRITE
  // controls. For READ visibility (the roster fetch) use the raw permission so a
  // read-only "view-as" session can still SEE the roster (the backend permits
  // GETs under impersonation); gating the fetch on the mutation-aware `can()`
  // left the page permanently empty during an investigation.
  const canManageMembers = can('members:manage');
  // Separate permission from `members:manage`: someone may hold one and not the
  // other, so the invite route is offered only to whoever can actually walk it.
  const canInvite = can('invitations:manage');
  const canViewMembers = hasPermission(user, 'members:manage');
  // Team lifecycle + settings. Creating, exporting, deleting and restoring a team
  // all ride `org_settings:write` at the API (POST /organization, /export,
  // DELETE /teams/:teamId, /restore); the Manage drawer shows whichever of a
  // team's settings this viewer may edit.
  const canOrgSettings = can('org_settings:write');
  // The Manage opener reads the raw grants, not `can()`: a read-only session may
  // open the drawer to VIEW a team's settings (the drawer locks every write).
  const canManageTeamSettings = hasPermission(user, 'org_settings:write')
    || hasPermission(user, 'org_impersonation:write') || hasPermission(user, 'org_idp:write');
  const { refreshUser } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const orgId = user?.organizationId;

  // Server-paginated, server-filtered roster. Search + role + status filters and
  // the sort are pushed to the backend (never an in-memory scan of a whole
  // roster), and each member arrives with its assigned Role names embedded — so
  // role chips render without fetching all roles and running an O(members×roles)
  // membership scan.
  const list = useListPage<OrganizationMember>({
    fields: [
      { key: 'search', type: 'text', defaultValue: '', primary: true },
      { key: 'role', type: 'select', defaultValue: 'all' },
      { key: 'status', type: 'select', defaultValue: 'all' },
    ],
    // Server-side sort — the roster spans pages, so ordering must happen on the
    // backend (a client sort would only order the visible page). Defaults to the
    // username column shown selected in the table.
    initialSort: { sortBy: 'username', sortOrder: 'asc' },
    fetcher: async (params, signal) => {
      if (!orgId) return { items: [] };
      const res = await api.getOrganizationMembers(orgId, {
        ...(params.search ? { search: params.search } : {}),
        ...(params.role && params.role !== 'all' ? { role: params.role as 'admin' | 'member' } : {}),
        ...(params.status && params.status !== 'all' ? { status: params.status as 'active' | 'inactive' } : {}),
        ...(params.sortBy ? { sortBy: params.sortBy } : {}),
        ...(params.sortOrder ? { sortOrder: params.sortOrder as 'asc' | 'desc' } : {}),
        offset: Number(params.offset || 0),
        limit: Number(params.limit || 25),
      }, { signal });
      return { items: res.data?.members || [], pagination: res.data?.pagination };
    },
    enabled: isAuthenticated && canViewMembers && !!orgId,
    // `invalidate.orgMembers(orgId)` from any surface (invite accepted, a
    // team's roster edit, a role change) re-reads the roster.
    tags: [queryTags.orgMembers(orgId)],
  });
  // Maps a sortable DataTable column id to the backend `sortBy` whitelist key.
  // `username`/`role`/`status` map through; the "Joined" column orders by the
  // membership `joinedAt`.
  const MEMBER_SORT_MAP: Record<string, string> = { username: 'username', role: 'role', status: 'status', joined: 'joinedAt' };
  const members = list.data;

  /**
   * Reload the roster after a write.
   *
   * This page's own list is uncached (a filtered, paged view must never serve a
   * stale window), but the SHARED member reads — the dashboard home's count
   * probe, the org-admin card, the compliance recipient picker, the pipeline
   * detail's owner-name map — are, so a write here has to drop them too.
   */
  const { refresh: refreshList } = list;
  const refreshRoster = useCallback(() => {
    invalidate.orgMembers(orgId);
    refreshList();
  }, [orgId, refreshList]);

  // Add member — the modal owns the email, the team picker and the write; the
  // page only says whether it is open.
  const [addModalOpen, setAddModalOpen] = useState(false);

  // Roles (org permission-set assignments). A member's access is the union of
  // their assigned Roles; the coarse owner/admin/member `role` is derived from
  // them by the backend and shown as a read-only badge. Editing access = adding
  // or removing Roles, which maps to the role-assignment API under the hood.
  // Gated on `roles:manage`: both the Roles column and the manage action show
  // only to a holder, so a members-only admin is never offered an assignment
  // that would 403.
  const canManageRoles = can('roles:manage');
  const memberRoles = useMemberRoles({
    orgId,
    canManageRoles,
    isAuthenticated,
    onRolesChanged: () => refreshRoster(),
  });

  // Create team — the modal owns the name and the write.
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  // The team just created here, if any — drives the "what now?" banner.
  const [newTeam, setNewTeam] = useState<{ orgId: string; orgName: string } | null>(null);
  // Teams nest one level: only a root org can parent a team, so the "Create
  // Team" action only appears when the active org is itself a root.
  const { activeOrg, isChildOrg, hasChildOrgs } = useOrgHierarchy();
  const activeOrgIsRoot = !!activeOrg && !isChildOrg;
  // Can this viewer buy capacity? Seat packs are purchased at the root (pooled
  // billing), so only offer the "add a seat pack" link to a root-org admin (or a
  // custom group granted `billing:manage`). A plain member sees the text, not a link.
  const canManageBilling = (isAdmin || can('billing:manage')) && activeOrgIsRoot;
  // Teams are a paid feature: the backend only lets a root on a team-capable
  // tier parent a team (organizationService.checkParentEligible). `tierAllowsTeams`
  // mirrors its tier list — including `unlimited`, the billing-off default, so
  // "Create team" shows on a billing-disabled deployment. (A team always inherits the parent's
  // tier, so the create modal never needed a tier picker.)
  const activeOrgCanHaveTeams = activeOrgIsRoot && tierAllowsTeams(activeOrg?.tier);
  // The Teams panel — both team lists, their reload, switching into a team and
  // adding someone straight to one.
  const {
    teams, teamsLoadWarning, childTeamCount, deletedTeams, refreshTeams, switchTeam, reauthFor, clearReauth,
    addToTeam, setAddToTeam, teamMemberEmail, setTeamMemberEmail, teamAddForm, teamAddInviteEmail, handleAddToTeam,
  } = useMemberTeamsPanel({
    orgId: orgId ?? '',
    canViewTeams: canViewMembers,
    canViewDeletedTeams: hasPermission(user, 'org_settings:write'),
    activeOrgIsRoot,
    hasChildOrgs,
  });

  // Pooled seat usage for the whole account (distinct members + pending invites
  // across the subtree vs the root's seat limit). Endpoint resolves to root, so
  // this is account-wide even when viewing a team. Best-effort; admins only.
  // Re-checked on any membership change (total shifts on add/remove/reactivate).
  const seatQ = useFetch(async (signal) => {
    if (!user?.organizationId || !canManageMembers) return null;
    return (await api.getOrganizationSeatUsage(user.organizationId, { signal })).data ?? null;
  }, [user?.organizationId, canManageMembers, list.pagination.total], { keepPreviousData: true, tags: [queryTags.orgMembers()] });
  const seatUsage = seatQ.data;
  const seatLoadWarning = !!seatQ.error;

  // Manage teams (org → team hierarchy: a member can belong to multiple teams).
  // Only meaningful when the active org is a root that parents teams.
  // Saving memberships is `POST /organization/:id/members/bulk-add`, which
  // needs `members:manage` — read-only-aware, so a view-as session gets no
  // dialog whose save can only 403.
  const canManageTeams = hasChildOrgs && childTeamCount > 0 && canManageMembers;
  const memberTeams = useMemberTeams({ orgId });

  // Transfer ownership. Destructive (the current owner is demoted and loses
  // owner-only controls) AND step-up gated, so it is ONE dialog that states
  // what is lost and takes the factor — the rule settings.tsx documents for
  // "Delete your account" — never a confirm modal and THEN the step-up
  // modal asking the same person the same question.
  // Only offered on non-owner, non-self rows.
  const [pendingTransfer, setPendingTransfer] = useState<OrganizationMember | null>(null);

  const executeTransfer = async (stepUpToken: string) => {
    if (!orgId || !pendingTransfer) return;
    const target = pendingTransfer;
    try {
      const res = await api.transferOrgOwnership(orgId, target.id, stepUpToken);
      if (!res.success) throw new Error(res.message || 'Transfer failed');
      toast.success(`Ownership transferred to ${target.username}`);
      // The current user is no longer owner — refresh their role + the roster.
      await refreshUser();
      refreshRoster();
    } catch (err) {
      list.setError(formatError(err, 'Failed to transfer ownership'));
    } finally {
      setPendingTransfer(null);
    }
  };

  // Remove member
  const removeMember = useDelete<OrganizationMember>(
    async (m) => {
      if (!orgId) return; // same guard the other handlers use — avoid sending `undefined` as the org id
      await api.removeMemberFromOrganization(orgId, m.id);
      refreshRoster();
    },
    undefined,
    () => list.setError('Failed to remove member'),
  );

  const openAddModal = () => setAddModalOpen(true);

  // Deactivating a member revokes their access, so it's confirmed first;
  // reactivation is harmless and applies immediately. Both paths toast.
  // Two-person MFA reset: only an owner/admin (or a sysadmin) may file or decide
  // one — the server checks `canAdministerOrg` on top of `members:manage`.
  const canResetMfa = can('members:manage') && (isAdmin || isSuperAdmin);
  // The pending-resets LIST is a read (`GET …/mfa-resets`), so it rides the raw
  // permission and stays visible under read-only impersonation; the panel's
  // `readOnly` disables its decisions. Same split as `canViewMembers`.
  const canSeeMfaResets = hasPermission(user, 'members:manage') && (isAdmin || isSuperAdmin);
  const [resetMfaTarget, setResetMfaTarget] = useState<OrganizationMember | null>(null);
  const [mfaResetsVersion, setMfaResetsVersion] = useState(0);

  const [deactivateTarget, setDeactivateTarget] = useState<OrganizationMember | null>(null);
  const [deactivateLoading, setDeactivateLoading] = useState(false);

  const performToggleActive = async (member: OrganizationMember) => {
    if (!orgId) return;
    try {
      if (member.isActive) {
        await api.deactivateMember(orgId, member.id);
      } else {
        await api.activateMember(orgId, member.id);
      }
      toast.success(`${member.username} ${member.isActive ? 'deactivated' : 'activated'}`);
      refreshRoster();
    } catch (err) {
      // The server's reason (e.g. the owner cannot be deactivated) beats a generic line.
      list.setError(formatError(err, `Failed to ${member.isActive ? 'deactivate' : 'activate'} member`));
    }
  };

  // Stable identity (the memoised columns hold it), always the current closure.
  const handleToggleActive = useEventCallback(async (member: OrganizationMember) => {
    if (member.isActive) { setDeactivateTarget(member); return; }
    await performToggleActive(member);
  });

  const confirmDeactivate = async () => {
    if (!deactivateTarget) return;
    setDeactivateLoading(true);
    await performToggleActive(deactivateTarget);
    setDeactivateLoading(false);
    setDeactivateTarget(null);
  };

  // The create-team entry point: shown to a root-org admin whether or not the
  // org has any teams yet (an org with none is precisely the one that needs to
  // find it), and disabled — with the reason in view, not only in a tooltip —
  // when the root's tier can't parent teams.
  const canCreateTeamHere = activeOrgIsRoot && canOrgSettings;
  const openCreateTeam = () => setCreateOrgOpen(true);
  const createTeamBlockedReason = activeOrgCanHaveTeams ? undefined : 'Teams need a Team or Enterprise plan.';

  const columns = useMemo(() => buildMemberColumns({
    currentUserId: user?.id,
    // Under read-only impersonation `user.role` is the TARGET's, so the owner
    // check alone would offer the transfer to an operator viewing an owner.
    canTransferOwnership: canOrgSettings && (user?.role === 'owner' || isSuperAdmin),
    canManageMembers,
    canManageTeams,
    canManageRoles,
    rolesForMember: memberRoles.rolesForMember,
    onManageTeams: memberTeams.openManageTeams,
    onTransfer: (m) => setPendingTransfer(m),
    onManageRoles: memberRoles.openManageRoles,
    onToggleActive: handleToggleActive,
    onRemove: removeMember.open,
    ...(canResetMfa ? { onResetMfa: (m: OrganizationMember) => setResetMfaTarget(m) } : {}),
  }),
    [user, isSuperAdmin, canOrgSettings, canManageMembers, canManageTeams, memberTeams.openManageTeams, canManageRoles, memberRoles.rolesForMember, memberRoles.openManageRoles, canResetMfa, handleToggleActive, removeMember.open]);

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout
      title={view === 'teams' ? 'Teams' : 'Members'}
      subtitle={view === 'teams' ? 'Teams nested under this organization' : 'Manage organization members and roles'}
      maxWidth="4xl"
      actions={
        <div className="flex gap-2 items-start">
          {/* Teams nest one level under a root org, so only show this on a root
              org (a team can't parent sub-teams). Top-level orgs are created by
              a system admin from the Organizations page. Disabled (not hidden) on
              ineligible tiers so the feature is discoverable as an upsell — and
              this is the entry point an org with NO teams has, so it stays put
              while the team LIST stays hidden until there is something to list. */}
          {view === 'teams' && canCreateTeamHere && (
            <div className="flex flex-col items-end gap-1">
              <Button
                variant="secondary"
                onClick={openCreateTeam}
                disabled={!activeOrgCanHaveTeams}
                aria-describedby={createTeamBlockedReason ? CREATE_TEAM_REASON_ID : undefined}
                className="disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Building2 className="w-4 h-4 mr-1.5" /> Create Team
              </Button>
              {/* The reason is not ONLY a `title` (invisible on touch, unread
                  by most screen readers, with nowhere to go about it). Rendered as text next to the control (the pattern
                  TokenPermissionPicker uses for a permission you don't hold),
                  with the upgrade link only for someone who can open Billing. */}
              {createTeamBlockedReason && (
                <p id={CREATE_TEAM_REASON_ID} className="text-2xs text-fg-muted text-right max-w-[16rem]">
                  {createTeamBlockedReason}{' '}
                  {canManageBilling ? (
                    <Link href={BILLING_HREF} className="action-link underline">Upgrade this organization</Link>
                  ) : 'Ask an owner to upgrade this organization'}{' '}to create teams.
                </p>
              )}
            </div>
          )}
          {/* "Add member" only accepts someone who ALREADY has an account, so
              this page is a dead end for a new hire — the one place an admin
              naturally looks to add a person. Inviting lives on its own page
              behind its own permission, so it is linked from here rather than
              left to be found in the nav. */}
          {view === 'members' && canInvite && (
            <Button variant="secondary" onClick={() => void router.push(INVITATIONS_HREF)}>
              <Mail className="w-4 h-4 mr-1.5" /> Invite User
            </Button>
          )}
          {view === 'members' && canManageMembers && (
            <Button onClick={openAddModal}>
              <UserPlus className="w-4 h-4 mr-1.5" /> Add Member
            </Button>
          )}
        </div>
      }
    >
      <RoleBanner isSuperAdmin={isSuperAdmin} resourceName={view === 'teams' ? 'teams' : 'team members'} size="sm" />

      {view === 'members' && seatUsage && (() => {
        const unlimited = seatUsage.limit === -1;
        const atCap = seatsAtCapacity(seatUsage);
        // The remedy depends on the ACCOUNT's tier: seat packs are sold on Team
        // and above only, so a Developer/Pro account is told to upgrade.
        const remedy = seatRemedyLabel(seatRemedy(seatUsage.tier));
        return (
          <Callout variant={atCap ? 'warning' : 'neutral'} icon={UserPlus} className="mb-4">
            <strong>{seatUsage.used}</strong>{unlimited ? '' : ` of ${seatUsage.limit}`} account {seatUsage.limit === 1 ? 'seat' : 'seats'} used
            {unlimited ? ' (unlimited)' : atCap ? (
              remedy ? (
                <> — at capacity; remove a member or{' '}
                  {canManageBilling ? (
                    <Link href={BILLING_HREF} className="action-link font-medium underline">{remedy}</Link>
                  ) : remedy}{' '}to invite more</>
              ) : <> — at capacity; remove a member to invite more</>
            ) : ''}
            {/* Buying seats is decided HERE, so what pooling means for that
                purchase is stated here rather than hidden in a tooltip — one
                wording shared with the quota surfaces (`poolingExplanation`). */}
            {(isChildOrg || hasChildOrgs) && (
              <span className="block mt-1 text-xs">
                <strong>{POOLING_TITLE}.</strong>{' '}
                {poolingExplanation(activeOrgIsRoot ? 'root' : 'team')}
              </span>
            )}
          </Callout>
        );
      })()}

      {isChildOrg && (
        <Callout variant="neutral" icon={Building2} className="mb-4">
          This organization is a <strong>team</strong> nested under a parent organization. Its members are managed here;
          quotas, seats and billing are set on the root organization.
        </Callout>
      )}

      {/* "You made a team — now what?" Both next steps are real buttons on the
          handlers the Teams list already uses, so the admin never has to go
          hunting for the org switcher. Dismissible; the Teams list below keeps
          both actions permanently. */}
      {view === 'teams' && newTeam && (
        <Callout variant="success" title={`Team "${newTeam.orgName}" is ready`} onDismiss={() => setNewTeam(null)} className="mb-4">
          <p className="text-sm">
            It starts empty. Add the people who belong to it, or switch into it to create pipelines and plugins there.
            Existing pipelines stay with the organization that created them — set their owning team from a pipeline&apos;s
            Edit → Access &amp; Status instead.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {canManageMembers && (
              <Button
                variant="secondary"
                onClick={() => { setTeamMemberEmail(''); teamAddForm.reset(); setAddToTeam(newTeam); }}
              >
                Add members
              </Button>
            )}
            <Button onClick={() => { const t = newTeam; setNewTeam(null); void switchTeam(t); }}>
              Switch to {newTeam.orgName}
            </Button>
          </div>
        </Callout>
      )}

      {/* Teams list — the org's teams, each openable, manageable in place and
          deletable; plus the recently-deleted teams still restorable. Shown
          while there are deleted teams even when no live team remains. */}
      {view === 'teams' && orgId && ((hasChildOrgs && teams.length > 0) || (canOrgSettings && deletedTeams.length > 0)) && (
        <TeamsCard
          parentOrgId={orgId}
          parentOrgName={activeOrg?.name}
          teams={teams}
          deletedTeams={deletedTeams}
          canManageMembers={canManageMembers}
          canOrgSettings={canOrgSettings}
          canManageSettings={canManageTeamSettings}
          onOpen={(t) => void switchTeam(t)}
          onAddMember={(t) => { setTeamMemberEmail(''); teamAddForm.reset(); setAddToTeam(t); }}
          onChanged={refreshTeams}
          {...(canCreateTeamHere ? { onCreateTeam: openCreateTeam } : {})}
          {...(createTeamBlockedReason ? { createTeamDisabledReason: createTeamBlockedReason } : {})}
        />
      )}

      {view === 'teams' && !teamsLoadWarning && orgId && !((hasChildOrgs && teams.length > 0) || (canOrgSettings && deletedTeams.length > 0)) && (
        <Card>
          <EmptyState
            icon={Building2}
            title="No teams yet"
            description={canCreateTeamHere
              ? 'A team is an organization nested under this one, with its own members, pipelines and plugins.'
              : 'Teams nest one level under a root organization. An owner or admin of the root creates them.'}
            action={canCreateTeamHere && activeOrgCanHaveTeams ? (
              <Button onClick={openCreateTeam}><Building2 className="w-4 h-4 mr-1.5" /> Create Team</Button>
            ) : undefined}
          />
        </Card>
      )}

      {((view === 'teams' && teamsLoadWarning) || (view === 'members' && seatLoadWarning)) && (
        <Callout variant="neutral" className="mb-3">
          Couldn&apos;t load {view === 'teams' ? 'the teams list' : 'seat usage'} — that section is hidden. Everything else works normally.
        </Callout>
      )}

      {view === 'members' && (<>
      {/* Two-person MFA resets waiting on a second owner/admin (hidden when there
          are none). Covers this org and its teams. */}
      {orgId && canSeeMfaResets && (
        <div className="mb-4">
          <MfaResetPanel orgId={orgId} currentUserId={user.id} readOnly={isReadOnly} refreshKey={mfaResetsVersion} />
        </div>
      )}

      <ErrorAlert message={list.error} onRetry={list.refresh} onDismiss={() => list.setError(null)} />

      <div className="filter-bar">
        <ActionBar
          left={
            <SearchInput placeholder="Search by name or email..." value={list.filters.search ?? ''} onChange={(v) => list.updateFilter('search', v)} aria-label="Search members by name or email" />
          }
          right={
            <div className="flex gap-2">
              <FilterSelect value={list.filters.status} onChange={(e) => list.updateFilter('status', e.target.value)} aria-label="Filter by status">
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </FilterSelect>
              <FilterSelect value={list.filters.role} onChange={(e) => list.updateFilter('role', e.target.value)} aria-label="Filter by role">
                <option value="all">All roles</option>
                <option value="member">Members</option>
                <option value="admin">Admins</option>
              </FilterSelect>
            </div>
          }
        />
      </div>

      <DataTable<OrganizationMember>
        data={members}
        columns={columns}
        getRowKey={(m) => m.id}
        isLoading={list.isLoading}
        loadFailed={!!list.error}
        onRetry={list.refresh}
        emptyState={{
          icon: Users,
          title: 'No team members found',
          description: list.hasActiveFilters ? 'Try adjusting your search or filter.' : 'Add members to your organization to get started.',
          // Same gate as the header button: without `members:manage` the modal's
          // submit 403s, so the empty state must not offer the action either.
          action: list.hasActiveFilters || !canManageMembers ? undefined : (
            <Button onClick={openAddModal}>
              <UserPlus className="w-4 h-4 mr-1.5" /> Add Member
            </Button>
          ),
        }}
        defaultSortColumn="username"
        serverSort
        onSortChange={(columnId, direction) => {
          const field = MEMBER_SORT_MAP[columnId];
          if (field) list.setSort(field, direction);
        }}
      />

      {!list.isLoading && list.pagination.total > 0 && (
        <Pagination pagination={list.pagination} onPageChange={list.handlePageChange} onPageSizeChange={list.handlePageSizeChange} />
      )}
      </>)}

      {/* View a TEAM member's account from the parent org. A separate panel, not a
          button on the roster above: that roster is this org's own members, whom a
          parent admin can't view (same org). Admins of a root org with teams only —
          the server re-checks authority on every request.
          `team_access:open` as well as the admin label: the permission is in the
          admin and owner bundles, so this is unchanged for an ordinary admin, but
          an org can now withhold it with a custom Role and the panel goes with
          it rather than offering a control the route refuses. */}
      {view === 'teams' && isAdmin && can('team_access:open') && hasChildOrgs && teams.length > 0 && user && (
        <div className="mt-6">
          <TeamMemberAccess teams={teams} currentUserId={user.id} readOnly={isReadOnly} />
        </div>
      )}

      {/* Add member modal */}
      {addModalOpen && orgId && (
        <AddMemberModal
          orgId={orgId}
          offerTeams={canManageTeams}
          canInvite={canInvite}
          onAdded={refreshRoster}
          onClose={() => setAddModalOpen(false)}
        />
      )}

      {/* Manage Roles — assign/remove the org's Roles for one member. Editing
          access happens here; the coarse Role badge is derived from the result. */}
      <ManageRolesModal
        target={memberRoles.rolesTarget}
        roles={memberRoles.roles}
        rolesListError={memberRoles.rolesListError}
        selectedRoleIds={memberRoles.selectedRoleIds}
        saving={memberRoles.rolesSaving}
        error={memberRoles.rolesError}
        onToggleRole={memberRoles.toggleRoleSelection}
        onRetry={memberRoles.fetchRoles}
        onSubmit={memberRoles.handleSaveRoles}
        onClose={memberRoles.closeRoles}
      />

      {/* Create team modal */}
      {createOrgOpen && (
        <CreateOrgModal
          parentOrg={activeOrg}
          // Create Team only renders on a root org, so the new team always nests
          // under the active (root) org.
          parentOrgId={user?.organizationId}
          onCreated={(team) => {
            // Pulls the new org into the switcher and bumps `childOrgCount`, which
            // reveals the Teams list + Manage-teams action (re-running the teams read).
            void refreshTeams();
            // A team with no members and nothing in it is a dead end, and telling the
            // user to "switch from the organization switcher (bottom-left)" is an
            // instruction where a button belongs. Stage the new team so the banner
            // below offers the two things that actually move it forward.
            setNewTeam(team);
          }}
          onClose={() => setCreateOrgOpen(false)}
        />
      )}

      {/* Manage teams modal — a member can belong to multiple teams */}
      <ManageTeamsModal
        target={memberTeams.manageTeamsTarget}
        roster={memberTeams.teamRoster}
        loading={memberTeams.teamsLoading}
        saving={memberTeams.teamsSaving}
        error={memberTeams.teamsError}
        selectedTeamIds={memberTeams.selectedTeamIds}
        onToggleTeam={memberTeams.toggleTeam}
        onSubmit={memberTeams.handleSaveTeams}
        onClose={memberTeams.closeManageTeams}
      />

      {/* Add a member straight to one team (no context switch) */}
      <AddToTeamModal
        target={addToTeam}
        email={teamMemberEmail}
        onEmailChange={setTeamMemberEmail}
        form={teamAddForm}
        onSubmit={handleAddToTeam}
        onClose={() => setAddToTeam(null)}
        canInvite={canInvite}
        inviteEmail={teamAddInviteEmail}
      />

      {/* Transfer ownership — ONE dialog: what it costs, and the factor. */}
      {pendingTransfer && (
        <StepUpModal
          title="Transfer ownership?"
          action={`Transfer ownership of this organization to ${pendingTransfer.username}`}
          details={(
            <>
              <p>
                <strong className="text-fg">{pendingTransfer.username}</strong> becomes the owner of this organization.
              </p>
              <p className="mt-2">
                You are demoted to admin and lose owner-only controls, including the ability to transfer ownership back.
              </p>
            </>
          )}
          onConfirmed={executeTransfer}
          onClose={() => setPendingTransfer(null)}
        />
      )}

      {/* Remove confirmation */}
      {removeMember.target && (
        <DeleteConfirmModal
          title="Remove member"
          itemName={removeMember.target.username}
          loading={removeMember.loading}
          onConfirm={removeMember.confirm}
          onCancel={removeMember.close}
        />
      )}

      {resetMfaTarget && orgId && (
        <RequestMfaResetModal
          orgId={orgId}
          member={resetMfaTarget}
          onClose={() => setResetMfaTarget(null)}
          onRequested={() => setMfaResetsVersion((v) => v + 1)}
        />
      )}

      {/* Deactivate confirmation — deactivation revokes access, so confirm it. */}
      {deactivateTarget && (
        <ConfirmDialog
          title="Deactivate member?"
          confirmLabel="Deactivate"
          tone="danger"
          loading={deactivateLoading}
          onConfirm={confirmDeactivate}
          onCancel={() => setDeactivateTarget(null)}
        >
          <p>
            <span className="font-medium">{deactivateTarget.username}</span> will lose access to this organization until
            reactivated.
          </p>
        </ConfirmDialog>
      )}
      {reauthFor && (
        <OrgReauthDialog orgName={reauthFor} currentOrgName={activeOrg?.name} onClose={clearReauth} />
      )}
    </DashboardLayout>
  );
}
