import { useState, useMemo, useCallback, useEffect, useEffectEvent, useId } from 'react';
import { useRouter } from 'next/router';
import { formatError, settledFailureMessage } from '@/lib/constants';
import { settleEach } from '@/lib/settle-each';
import { Mail } from 'lucide-react';
import Link from 'next/link';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { buildInvitationColumns, type InvitationListItem } from '@/components/invitations/invitationColumns';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useListPage } from '@/hooks/useListPage';
import { LoadingPage } from '@/components/ui/Loading';
import { SearchInput } from '@/components/ui/SearchInput';
import { TabbedLayout as DashboardLayout } from '@/components/ui/TabbedPage';
import { RoleBanner } from '@/components/ui/RoleBanner';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Pagination } from '@/components/ui/Pagination';
import { useRowSelection, allSelected } from '@/components/dashboard/BulkActionBar';
import { BulkSelectionBanner, BulkResultSummary } from '@/components/dashboard/BulkSelectionBanner';
import { useToast } from '@/components/ui/Toast';
import { InviteFollowUpNotice } from '@/components/invitations/InviteFollowUpNotice';
import { InviteRolePicker } from '@/components/invitations/InviteRolePicker';
import { Callout } from '@/components/ui/Callout';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import { seatRemedy } from '@pipeline-builder/api-core/tier-limits';
import { seatRemedyLabel, seatsAtCapacity, type AccountSeatUsage } from '@/lib/tiers';
import { useOrgHierarchy } from '@/hooks/useOrgHierarchy';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';
import api from '@/lib/api';
import { hasPermission } from '@/lib/auth-helpers';

export default function InvitationsTab() {
  const uid = useId();
  // The read gate (`invitations:manage`) comes from the nav entry via page-access.
  const { accessDenied, user, isReady, isAuthenticated, isSuperAdmin, isReadOnly, can } = useAuthGuard();
  const toast = useToast();
  // Role admins/owners (via bundle) and custom-group members granted it.
  // `can()` is read-only-aware: it gates the WRITE controls. The READS (the
  // list, seats, teams) use the raw permission, so a read-only "view-as"
  // session still SEES the org's invitations — the backend permits GETs under
  // impersonation, and gating them on `can()` left an empty table.
  const canManageInvitations = can('invitations:manage');
  const canViewInvitations = canManageInvitations || hasPermission(user, 'invitations:manage');
  // Drives the team wording in the invite follow-up notice: an org with teams
  // has somewhere to place the invitee AFTER acceptance; a flat org doesn't yet.
  const { hasChildOrgs } = useOrgHierarchy();

  // Pooled seat usage for the account. At capacity the send form is disabled
  // and says how to free a seat, instead of letting every address come back
  // "No seat available". The endpoint is org-admin only, so for anyone else
  // this is null and the form stays enabled — the server still refuses per
  // address. Re-read after each send (pending invites reserve seats).
  const seatQ = useFetch(async (signal) => {
    if (!user?.organizationId || !canViewInvitations) return null;
    return (await api.getOrganizationSeatUsage(user.organizationId, { signal })).data ?? null;
  }, [user?.organizationId, canViewInvitations]);
  const seatUsage: AccountSeatUsage | null = seatQ.data ?? null;

  // The org's teams (its whole subtree), so a team's invitations can be listed
  // and revoked / re-sent from here. Read only when the org has teams.
  const teamsQ = useFetch(async (signal) => {
    if (!user?.organizationId || !canViewInvitations || !hasChildOrgs) return [];
    return (await api.getOrganizationTeams(user.organizationId, { signal })).data?.teams ?? [];
  }, [user?.organizationId, canViewInvitations, hasChildOrgs]);
  const teams = teamsQ.data ?? [];
  const atCapacity = seatsAtCapacity(seatUsage);
  const seatRemedyText = seatRemedyLabel(seatRemedy(seatUsage?.tier));

  const list = useListPage<InvitationListItem>({
    fields: [
      { key: 'search', type: 'text', defaultValue: '', primary: true },
      { key: 'status', type: 'select', defaultValue: 'all' },
      { key: 'invitationType', type: 'select', defaultValue: 'all' },
      { key: 'role', type: 'select', defaultValue: 'all' },
      // '' = the active org itself; otherwise a team id in its subtree.
      { key: 'team', type: 'select', defaultValue: '' },
    ],
    fetcher: async (params) => {
      const response = await api.listInvitations({
        ...(params.team && { targetOrgId: params.team }),
        ...(params.search && { search: params.search }),
        ...(params.status && params.status !== 'all' && { status: params.status }),
        ...(params.invitationType && params.invitationType !== 'all' && { invitationType: params.invitationType }),
        ...(params.role && params.role !== 'all' && { role: params.role as 'admin' | 'member' }),
        offset: Number(params.offset || 0),
        limit: Number(params.limit || 25),
      });
      const data = response.data;
      return {
        items: (data?.invitations || []),
        pagination: data?.pagination,
      };
    },
    enabled: isAuthenticated && canViewInvitations,
  });

  // Send modal state — supports single + bulk send. The input is always
  // a textarea so bulk send is just "paste in a CSV column". Each line
  // (or each comma-separated value) becomes one invitation.
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendEmail, setSendEmail] = useState('');
  // `?email=` arrives from "Add member", which cannot serve an address with no
  // account and links here instead. Opening the composer prefilled is the whole
  // point of that link — landing on the list and making them retype it would
  // leave the handoff half-done.
  const router = useRouter();
  const prefillEmail = Array.isArray(router.query.email) ? router.query.email[0] : router.query.email;
  // Fires on the `?email=` value only; the router (new identity per navigation)
  // is read as it is now, via an Effect Event.
  const openPrefilled = useEffectEvent((email: string) => {
    setSendEmail(email);
    setSendModalOpen(true);
    setSendError(null);
    // Drop the param so a reload (or a later visit via Back) doesn't reopen it.
    const { email: _dropped, ...rest } = router.query;
    void router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true });
  });
  useEffect(() => {
    if (router.isReady && prefillEmail) openPrefilled(prefillEmail);
  }, [router.isReady, prefillEmail]);
  const [sendRole, setSendRole] = useState<'admin' | 'member'>('member');
  /** Roles the invitation grants on acceptance (optional, org-scoped). */
  const [sendRoleIds, setSendRoleIds] = useState<string[]>([]);
  const [sendInvitationType, setSendInvitationType] = useState('any');
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<{ sent: number; failed: number; errors: string[]; undelivered?: Array<{ email: string; acceptUrl?: string }> } | null>(null);
  const sendClose = useAutoCloseTimer();
  const finishCleanSend = () => {
    setSendModalOpen(false);
    setSendEmail('');
    setSendRole('member');
    // The Roles too: carried over, they would be granted to whoever the
    // next batch invites, ticked in a picker nobody re-read.
    setSendRoleIds([]);
    setSendInvitationType('any');
    setSendResult(null);
  };

  // Revoke state
  const [revokeTarget, setRevokeTarget] = useState<InvitationListItem | null>(null);

  // Resend state
  const [resendLoadingId, setResendLoadingId] = useState<string | null>(null);
  // A resend mints a NEW token (only its hash is stored) and kills the old link.
  // When no email went out, the API hands the new link back ONCE: show it here,
  // or the invitation is unreachable.
  const [resendLink, setResendLink] = useState<{ email: string; acceptUrl: string } | null>(null);

  // Bulk-revoke multi-select. Only pending invites are selectable (the others
  // can't be revoked). Mirrors the users-page bulk-delete UX: a Set of ids, a
  // header select-all over the visible pending rows, and a confirm before firing.
  const { selectedIds, toggle: toggleSelected, toggleAll, clear: clearSelection, replace: replaceSelection } = useRowSelection();
  const [pendingBulkRevoke, setPendingBulkRevoke] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ revoked: number; failed: number; errors: string[] } | null>(null);

  const pendingVisibleIds = useMemo(
    () => list.data.filter((inv) => inv.status === 'pending').map((inv) => inv.id),
    [list.data],
  );
  const allPendingSelected = allSelected(selectedIds, pendingVisibleIds);
  const toggleSelectAllPending = useCallback(() => toggleAll(pendingVisibleIds), [toggleAll, pendingVisibleIds]);

  // Each write below is a `useMutation`: its lock is synchronous, so a double
  // click sends one batch / one revoke (a state flag disables the button only a
  // render later).
  const bulkRevoke = useMutation({
    fn: async (ids: string[]) => {
      setBulkResult(null);
      const results = await settleEach(ids, (id) => api.revokeInvitation(id));
      const failedIds: string[] = [];
      const errors: string[] = [];
      let revoked = 0;
      for (const { item: id, result: r } of results) {
        if (r.status === 'fulfilled' && r.value.success) {
          revoked++;
        } else {
          failedIds.push(id);
          errors.push(`${id}: ${settledFailureMessage(r, 'revoke failed')}`);
        }
      }
      setPendingBulkRevoke(false);
      setBulkResult({ revoked, failed: errors.length, errors: errors.slice(0, 10) });
      // Keep only the ones that failed selected, so a retry hits just those.
      replaceSelection(failedIds);
      if (revoked > 0) list.refresh();
    },
  });
  const bulkRevokeLoading = bulkRevoke.pending;
  const handleBulkRevoke = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    await bulkRevoke.run(ids);
  };

  /** Split a textarea of pasted emails on any of newline / comma / semicolon /
   *  whitespace, lowercased + deduped. Rejects anything without an `@`. */
  function parseEmailList(input: string): string[] {
    const tokens = input.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const valid = tokens.filter((t) => /.+@.+/.test(t));
    return Array.from(new Set(valid));
  }

  const sendBatch = useMutation({
    fn: async (emails: string[]) => {
      setSendError(null);
      setSendResult(null);

      // ONE request. This used to be `Promise.allSettled` over N sends, so fifty
      // pasted addresses opened fifty connections that each re-read the per-org
      // pending cap and raced one another past it. The server now walks them in
      // order and reports each outcome.
      const errors: string[] = [];
      let sent = 0;
      let undelivered: Array<{ email: string; acceptUrl?: string }> = [];
      try {
        const res = await api.sendInvitations({
          emails,
          role: sendRole,
          invitationType: sendInvitationType,
          ...(sendRoleIds.length > 0 && { roleIds: sendRoleIds }),
        });
        sent = res.data?.sent.length ?? 0;
        for (const f of res.data?.failed ?? []) errors.push(`${f.email}: ${f.reason}`);
        // An invitation whose mail was never sent is NOT a success to report
        // silently: nothing reaches the invitee and the link is not retrievable
        // later, so the one-time URL is surfaced here or it is lost.
        undelivered = (res.data?.sent ?? [])
          .filter((r) => r.delivery !== 'sent')
          .map((r) => ({ email: r.email, acceptUrl: r.acceptUrl }));
      } catch (err) {
        errors.push(formatError(err, 'Failed to send invitations'));
      }

      setSendResult({ sent, failed: errors.length, errors: errors.slice(0, 10), undelivered });

      if (sent > 0) {
        list.refresh();
        // Each new pending invite reserves a seat — re-read so the form can
        // show it is now full before the next send.
        void seatQ.refetch();
        // Hold the modal open when anything went undelivered: the one-time accept
        // link is shown there and cannot be recovered once it closes.
        if (errors.length === 0 && undelivered.length === 0) {
          // Clean exit — close shortly so users see the success message.
          sendClose.schedule(finishCleanSend, 1200);
        }
      }
    },
  });
  const sendLoading = sendBatch.pending;
  const handleSendInvitation = async () => {
    const emails = parseEmailList(sendEmail);
    if (emails.length === 0) {
      setSendError('Enter at least one valid email address');
      return;
    }
    await sendBatch.run(emails);
  };

  // Closing by hand inside that window finishes the clean exit NOW (and drops
  // the timer), so it can neither be skipped — leaving the last batch's Roles
  // ticked for the next one — nor fire later over a composer reopened since.
  const closeSendModal = () => {
    if (sendClose.cancel()) finishCleanSend();
    else setSendModalOpen(false);
  };

  const revoke = useMutation({
    fn: (target: InvitationListItem) => api.revokeInvitation(target.id),
    errorFallback: 'Failed to revoke invitation',
    onSuccess: (_res, target) => {
      toast.success(`Invitation to ${target.email} revoked`);
      setRevokeTarget(null);
      list.refresh();
    },
    onError: (_err, message) => {
      list.setError(message);
      setRevokeTarget(null);
    },
  });
  const revokeLoading = revoke.pending;
  const handleRevoke = async () => {
    if (!revokeTarget) return;
    await revoke.run(revokeTarget);
  };

  // Destructured so the memo below depends on the two STABLE members of `list`
  // rather than the object it returns fresh on every render.
  const { refresh: refreshList, setError: setListError } = list;
  const handleResend = useCallback(async (invitation: InvitationListItem) => {
    setResendLoadingId(invitation.id);
    try {
      const res = await api.resendInvitation(invitation.id);
      setResendLink(res.data?.acceptUrl ? { email: invitation.email, acceptUrl: res.data.acceptUrl } : null);
      if (res.data?.delivery === 'not-configured') {
        toast.warning(`Invitation to ${invitation.email} renewed, but no email was sent — this deployment has no mail transport`);
      } else if (res.data?.delivery === 'failed') {
        toast.warning(`Invitation to ${invitation.email} renewed, but the email could not be sent — share the link below`);
      } else {
        toast.success(`Invitation to ${invitation.email} resent`);
      }
      refreshList();
    } catch (err) {
      setListError(formatError(err, 'Failed to resend invitation'));
    } finally {
      setResendLoadingId(null);
    }
  }, [refreshList, setListError, toast]);

  // The row and bulk actions share the header button's gate: Resend, Revoke, the
  // checkboxes and bulk Revoke must not render for someone who can only READ the
  // page — most visibly a sysadmin in a read-only impersonation, for whom every
  // one of them would be a live control the backend then 403s.
  const columns: Column<InvitationListItem>[] = useMemo(() => buildInvitationColumns({
    canManageInvitations,
    resendLoadingId,
    selectedIds,
    allPendingSelected,
    toggleSelected,
    toggleSelectAllPending,
    onResend: handleResend,
    onRevoke: setRevokeTarget,
  }), [canManageInvitations, resendLoadingId, selectedIds, allPendingSelected, toggleSelected, toggleSelectAllPending, handleResend]);

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout
      title="Invitations"
      subtitle="Pending and sent invites"
      actions={
        // Locked, not hidden, in a read-only session: the viewer holds the
        // permission, the session is what refuses the write.
        canViewInvitations ? (
          <Button readOnly={isReadOnly} onClick={() => { setSendModalOpen(true); setSendError(null); }}>
            Send Invitation
          </Button>
        ) : undefined
      }
    >
      <RoleBanner isSuperAdmin={isSuperAdmin} resourceName="invitations" />

      <ErrorAlert message={list.error} onRetry={list.refresh} onDismiss={() => list.setError(null)} />

      {resendLink && (
        <Callout variant="warning" icon={Mail} className="mb-3">
          <p className="text-xs">
            No email went out for the resent invitation to <span className="font-medium">{resendLink.email}</span>, and
            the old link no longer works. Copy the new link to them yourself — <strong>it is shown once</strong> and
            cannot be retrieved after you dismiss this.
          </p>
          <input
            readOnly
            value={resendLink.acceptUrl}
            onFocus={(e) => e.currentTarget.select()}
            aria-label={`Invitation link for ${resendLink.email}`}
            className="mt-1 w-full rounded border border-default bg-surface px-2 py-1 font-mono text-2xs text-fg"
          />
          <button type="button" className="action-link mt-1 text-xs" onClick={() => setResendLink(null)}>Dismiss</button>
        </Callout>
      )}

      {canManageInvitations && <BulkSelectionBanner
        count={selectedIds.size}
        noun="invitation"
        actionLabel="Revoke"
        onClear={clearSelection}
        onAction={() => setPendingBulkRevoke(true)}
      />}

      {bulkResult && (
        <BulkResultSummary failed={bulkResult.failed} errors={bulkResult.errors}>
          Bulk revoke finished — <strong>{bulkResult.revoked}</strong> revoked, <strong>{bulkResult.failed}</strong> failed.
        </BulkResultSummary>
      )}

      {/* Filter */}
      <div className="filter-bar">
        <div className="flex flex-col sm:flex-row gap-4">
          <SearchInput
            containerClassName="flex-1 min-w-0"
            placeholder="Search by email..."
            value={list.filters.search ?? ''}
            onChange={(v) => list.updateFilter('search', v)}
            className="w-full"
            aria-label="Search invitations by email"
          />
          <FilterSelect
            value={list.filters.status}
            onChange={(e) => list.updateFilter('status', e.target.value)}
            aria-label="Filter by status"
          >
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="accepted">Accepted</option>
            <option value="expired">Expired</option>
            <option value="revoked">Revoked</option>
          </FilterSelect>
          <FilterSelect
            value={list.filters.invitationType}
            onChange={(e) => list.updateFilter('invitationType', e.target.value)}
            aria-label="Filter by invitation type"
          >
            <option value="all">All types</option>
            <option value="email">Email</option>
            <option value="oauth">OAuth</option>
          </FilterSelect>
          <FilterSelect
            value={list.filters.role}
            onChange={(e) => list.updateFilter('role', e.target.value)}
            aria-label="Filter by role"
          >
            <option value="all">All roles</option>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </FilterSelect>
          {hasChildOrgs && (
            <FilterSelect
              value={list.filters.team}
              onChange={(e) => list.updateFilter('team', e.target.value)}
              aria-label="Filter by team"
            >
              <option value="">This organization</option>
              {teams.map((t) => <option key={t.orgId} value={t.orgId}>{t.orgName}</option>)}
            </FilterSelect>
          )}
        </div>
      </div>

      <DataTable
        data={list.data}
        columns={columns}
        isLoading={list.isLoading}
        loadFailed={!!list.error}
        onRetry={list.refresh}
        emptyState={{
          icon: Mail,
          title: 'No invitations found',
          description: list.hasActiveFilters ? 'Try adjusting your filter.' : 'Send an invitation to add team members.',
          // Same gate as the header button: without `invitations:manage` the
          // send would 403, so the empty state must not offer it either.
          action: list.hasActiveFilters || !canManageInvitations ? undefined : (
            <Button onClick={() => { setSendModalOpen(true); setSendError(null); }}>
              <Mail className="w-4 h-4 mr-1.5" /> Send invitation
            </Button>
          ),
        }}
        getRowKey={(inv) => inv.id}
      />

      {!list.isLoading && list.pagination.total > 0 && (
        <Pagination pagination={list.pagination} onPageChange={list.handlePageChange} onPageSizeChange={list.handlePageSizeChange} />
      )}

      {/* Bulk-revoke confirmation */}
      {pendingBulkRevoke && (
        <DeleteConfirmModal
          title="Revoke invitations"
          itemName={`${selectedIds.size} invitation${selectedIds.size === 1 ? '' : 's'}`}
          loading={bulkRevokeLoading}
          onConfirm={handleBulkRevoke}
          onCancel={() => setPendingBulkRevoke(false)}
        />
      )}

      {/* Revoke confirmation */}
      {revokeTarget && (
        <DeleteConfirmModal
          title="Revoke invitation"
          itemName={revokeTarget.email}
          loading={revokeLoading}
          onConfirm={handleRevoke}
          onCancel={() => setRevokeTarget(null)}
        />
      )}

      {/* Send Invitation Modal */}
      {sendModalOpen && (
        <Modal
          title="Send invitations"
          onClose={() => !sendLoading && closeSendModal()}
          maxWidth="max-w-md"
          footer={
            <ModalFooter
              onCancel={closeSendModal}
              onConfirm={handleSendInvitation}
              confirmLabel="Send"
              loading={sendLoading}
              confirmDisabled={atCapacity}
            />
          }
        >
          <p className="text-xs text-fg-muted mb-3">
            Paste one or many emails — separated by newlines, commas, or spaces. Each email gets its own invitation.
          </p>

          {atCapacity && seatUsage && (
            <Callout variant="warning" icon={Mail} className="mb-3">
              All {seatUsage.limit} account {seatUsage.limit === 1 ? 'seat is' : 'seats are'} in use (members and pending invitations).
              {' '}Remove a member or revoke a pending invitation{seatRemedyText ? <>, or{' '}
                <Link href="/dashboard/usage?tab=billing" className="action-link font-medium underline">{seatRemedyText}</Link></> : ''}
              {' '}to invite more.
            </Callout>
          )}

          <ErrorAlert message={sendError} />

          {sendResult && (() => {
            const undelivered = sendResult.undelivered ?? [];
            // "Created" rather than "Sent" when any mail did not go out — the
            // old wording claimed delivery for invitations nobody received.
            const clean = sendResult.failed === 0 && undelivered.length === 0;
            return (
              <div className={`rounded-lg px-3 py-2 text-sm mb-2 ${clean
                ? 'bg-success-bg text-success-strong'
                : 'bg-warning-bg text-warning-strong'}`}
              >
                {clean ? <>Sent <strong>{sendResult.sent}</strong>.</> : (
                  <>Created <strong>{sendResult.sent}</strong>, failed <strong>{sendResult.failed}</strong>.</>
                )}
                {sendResult.errors.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-xs">
                    {sendResult.errors.map((e) => <li key={e}><code>{e}</code></li>)}
                  </ul>
                )}
                {undelivered.length > 0 && (
                  <div className="mt-2">
                    <p className="text-xs">
                      No invitation email went out ({undelivered.length === 1 ? 'this address' : 'these addresses'}).
                      Copy the link to each person yourself — <strong>it is shown once</strong> and cannot be
                      retrieved after this dialog closes.
                    </p>
                    <ul className="mt-1 space-y-1">
                      {undelivered.map((u) => (
                        <li key={u.email} className="text-xs">
                          <span className="font-medium">{u.email}</span>
                          {u.acceptUrl && (
                            <input
                              readOnly
                              value={u.acceptUrl}
                              onFocus={(e) => e.currentTarget.select()}
                              aria-label={`Invitation link for ${u.email}`}
                              className="mt-0.5 w-full rounded border border-default bg-surface px-2 py-1 font-mono text-2xs text-fg"
                            />
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="space-y-4">
            <div>
              <label className="label" htmlFor={`${uid}-email-s`}>Email(s)</label>
              <Textarea
                id={`${uid}-email-s`}
                value={sendEmail}
                onChange={(e) => setSendEmail(e.target.value)}
                placeholder={'user@example.com\nteam@example.com, lead@example.com'}
                className="min-h-[6rem] font-mono text-sm"
                disabled={sendLoading || atCapacity}
              />
              {sendEmail.trim() && (
                <p className="mt-1 text-xs text-fg-muted">
                  Will send to <strong>{parseEmailList(sendEmail).length}</strong> address{parseEmailList(sendEmail).length === 1 ? '' : 'es'}.
                </p>
              )}
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-role`}>Role</label>
              <Select id={`${uid}-role`} value={sendRole} onChange={(e) => setSendRole(e.target.value as 'admin' | 'member')} disabled={sendLoading || atCapacity}>
                <option value="member">Member — build pipelines, no administration</option>
                <option value="admin">Admin — full administration of this organization</option>
              </Select>
              {/* The coarse role is only the first of three layers (role → Roles →
                  teams), and an org-wide MFA requirement can stop the invitee at
                  first sign-in. Say so here rather than letting them find out. */}
              {/* Roles ON the invitation, so a job no longer means "invite as
                  admin, then demote". Bounded server-side by the inviter's own
                  ceiling and re-checked at acceptance. */}
              <InviteRolePicker
                orgId={user?.organizationId}
                value={sendRoleIds}
                onChange={setSendRoleIds}
                disabled={sendLoading || atCapacity}
              />
              <div className="mt-2">
                <InviteFollowUpNotice orgId={user?.organizationId} role={sendRole} hasTeams={hasChildOrgs} rolesChosen={sendRoleIds.length} />
              </div>
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-invitation-type`}>Invitation type</label>
              <Select id={`${uid}-invitation-type`} value={sendInvitationType} onChange={(e) => setSendInvitationType(e.target.value)} disabled={sendLoading || atCapacity}>
                <option value="any">Any (Email or OAuth)</option>
                <option value="email">Email only</option>
                <option value="oauth">OAuth Only</option>
              </Select>
            </div>
          </div>
        </Modal>
      )}
    </DashboardLayout>
  );
}
