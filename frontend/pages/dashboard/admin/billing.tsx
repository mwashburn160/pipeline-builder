// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { localDayEndIso, localDayStartIso } from '@/lib/local-day';
import { useMemo, useState, useId } from 'react';
import { useEventCallback } from '@/hooks/useLatest';
import { formatError } from '@/lib/constants';
import { CreditCard, Pencil, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useListPage } from '@/hooks/useListPage';
import { useFormState } from '@/hooks/useFormState';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { BillingAdminTabs } from '@/components/billing/BillingAdminTabs';
import { Modal } from '@/components/ui/Modal';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { SupportFloorModal } from '@/components/billing/SupportFloorModal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { RetryError } from '@/components/ui/RetryError';
import { useQuery } from '@/hooks/useQuery';
import { useFetch } from '@/hooks/useFetch';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { useToast } from '@/components/ui/Toast';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Pagination } from '@/components/ui/Pagination';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { formatCents } from '@/lib/format';
import api from '@/lib/api';
import { queries } from '@/lib/api-cache';
import { ApiError } from '@/lib/api/errors';
import { SUBSCRIPTION_STATUS_IDS, SUBSCRIPTION_STATUS_META, subscriptionStatusColor, subscriptionStatusLabel } from '@/lib/subscription-status';
import type { AdminBillingSummary, AdminSubscriptionUpdate } from '@/lib/api/domains/billing';
import type { Plan, Subscription, SubscriptionStatus, BillingInterval } from '@/types';

/** Every subscription status, all admin-settable (AdminSubscriptionUpdateSchema). */
const STATUS_OPTIONS = SUBSCRIPTION_STATUS_IDS;
const INTERVAL_OPTIONS: BillingInterval[] = ['monthly', 'annual'];

type ByOrgRow = AdminBillingSummary['byOrg'][number];

/** Zero totals shown for a window with no invoices. */
const EMPTY_TOTALS: AdminBillingSummary['totalsByCurrency'][number] = {
  currency: 'usd', grossBilledCents: 0, discountsCents: 0, creditsCents: 0, taxCents: 0, netBilledCents: 0, amountPaidCents: 0, invoiceCount: 0,
};

const BY_ORG_COLUMNS: Column<ByOrgRow>[] = [
  { id: 'account', header: 'Account', cellClassName: 'font-mono text-xs text-fg break-all', render: (o) => o.orgId },
  { id: 'gross', header: 'Gross', headerClassName: 'text-right', cellClassName: 'text-right text-fg-muted', render: (o) => formatCents(o.grossBilledCents, o.currency) },
  { id: 'discounts', header: 'Discounts', headerClassName: 'text-right', cellClassName: 'text-right text-fg-muted', render: (o) => formatCents(o.discountsCents, o.currency) },
  { id: 'credits', header: 'Credits', headerClassName: 'text-right', cellClassName: 'text-right text-fg-muted', render: (o) => formatCents(o.creditsCents, o.currency) },
  { id: 'net', header: 'Net', headerClassName: 'text-right', cellClassName: 'text-right font-medium text-fg', render: (o) => formatCents(o.netBilledCents, o.currency) },
  { id: 'invoices', header: 'Invoices', headerClassName: 'text-right', cellClassName: 'text-right text-fg-muted', render: (o) => o.invoiceCount },
];

/**
 * Billing Admin (system admin only). A fleet-wide view over every org's
 * subscription with per-row override + purge, a platform finance summary
 * (totals + per-org impact). Every endpoint requires a system-org-only
 * permission — `subscriptions:read` to view, `subscriptions:manage` to change a
 * plan, `billing:operate` for discounts and promotions — so the page works for
 * an **Account Manager** Role and not only for a superadmin. When the billing
 * service is disabled they 404 and we fall back to a "not enabled" empty state
 * rather than an error banner.
 */
export default function BillingAdminPage() {
  const uid = useId();
  // The page gate comes from the "Billing admin" nav entry (page-access.ts).
  // Reads are gated on `subscriptions:read` rather than the superadmin flag: a
  // superadmin holds it implicitly, so nothing an operator could do stops
  // working, and an Account Manager stops seeing an empty page.
  const { accessDenied, user, isReady, isAuthenticated, can } = useAuthGuard();
  const canReadSubscriptions = can('subscriptions:read');
  // Edit and Purge write through `subscriptions:manage`, which the page's own
  // gate (`billing:operate`) does not imply — offering them without it is a 403.
  const canManageSubscriptions = can('subscriptions:manage');
  const toast = useToast();

  const [notEnabled, setNotEnabled] = useState(false);

  // ── Subscriptions list ─────────────────────────────────
  const list = useListPage<Subscription>({
    fields: [
      { key: 'status', type: 'select', defaultValue: 'all', primary: true },
    ],
    fetcher: async (params) => {
      const statusParam = String(params.status || 'all');
      try {
        const res = await api.listAdminSubscriptions({
          ...(statusParam !== 'all' && { status: statusParam }),
          offset: Number(params.offset || 0),
          limit: Number(params.limit || 25),
        });
        setNotEnabled(false);
        const data = res.data;
        return {
          items: data?.subscriptions || [],
          pagination: { total: data?.total ?? 0, offset: data?.offset ?? 0, limit: data?.limit ?? 25 },
        };
      } catch (err) {
        if (err instanceof ApiError && err.statusCode === 404) {
          setNotEnabled(true);
          return { items: [], pagination: { total: 0, offset: 0 } };
        }
        throw err;
      }
    },
    enabled: isAuthenticated && canReadSubscriptions,
  });

  // ── Plans (for the edit modal's plan picker) ────────────
  // Shared, cached catalog. A failure just leaves the picker on the current plan.
  const plansQ = useQuery(isAuthenticated && canReadSubscriptions ? queries.plans() : null);
  const plans: Plan[] = plansQ.data?.data?.plans ?? [];

  // ── Platform finance summary ────────────────────────────
  // `from`/`to` are the inputs; `range` is what Apply committed, so typing a date
  // doesn't refetch on every keystroke.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const summaryQ = useFetch(async (signal): Promise<AdminBillingSummary | null> => {
    if (!isAuthenticated || !canReadSubscriptions) return null;
    try {
      const res = await api.getAdminBillingSummary({
        // Date-input days are the viewer's local days, and "To" is inclusive.
        ...(range.from && { from: localDayStartIso(range.from) }),
        ...(range.to && { to: localDayEndIso(range.to) }),
      }, { signal });
      return res.data ?? null;
    } catch (err) {
      // A 404 means billing isn't enabled — stay soft (the subscriptions table is
      // the primary surface). Any other error is a real load failure: surface it
      // as a retryable error rather than a misleading empty state.
      if (err instanceof ApiError && err.statusCode === 404) return null;
      throw err;
    }
  }, [isAuthenticated, canReadSubscriptions, range.from, range.to]);
  const summary = summaryQ.data;
  // byOrg holds a row per (account, currency): an account billed in two currencies is still one account.
  const accountCount = new Set((summary?.byOrg ?? []).map((o) => o.orgId)).size;
  const summaryLoading = summaryQ.loading;
  const summaryError = summaryQ.error ? formatError(summaryQ.error, 'Failed to load billing summary') : null;
  const applyRange = () => {
    const next = { from: from.trim(), to: to.trim() };
    // Re-applying the same range is an explicit refresh.
    if (next.from === range.from && next.to === range.to) void summaryQ.refetch();
    else setRange(next);
  };
  const loadSummary = summaryQ.refetch;

  // ── Edit subscription ───────────────────────────────────
  const [editSub, setEditSub] = useState<Subscription | null>(null);
  const [editPlanId, setEditPlanId] = useState('');
  const [editStatus, setEditStatus] = useState<SubscriptionStatus>('active');
  const [editInterval, setEditInterval] = useState<BillingInterval>('monthly');
  const [editCancelAtPeriodEnd, setEditCancelAtPeriodEnd] = useState(false);
  const editForm = useFormState();
  // The validated change, held while the step-up dialog is open. The edit modal
  // is hidden meanwhile (one dialog at a time) and keeps its field values.
  const [pendingEdit, setPendingEdit] = useState<AdminSubscriptionUpdate | null>(null);

  // Stable identity (the memoised columns hold it), always the current closure.
  const openEdit = useEventCallback((sub: Subscription) => {
    setEditSub(sub);
    setEditPlanId(sub.planId);
    setEditStatus(sub.status);
    setEditInterval(sub.interval);
    setEditCancelAtPeriodEnd(sub.cancelAtPeriodEnd);
    editForm.reset();
  });

  const handleEdit = async () => {
    if (!editSub) return;
    // Send only what changed — planId in particular triggers a provider price
    // push + tier resync server-side, so don't send it when untouched.
    const body: AdminSubscriptionUpdate = {};
    if (editPlanId && editPlanId !== editSub.planId) body.planId = editPlanId;
    if (editStatus !== editSub.status) body.status = editStatus;
    if (editInterval !== editSub.interval) body.interval = editInterval;
    if (editCancelAtPeriodEnd !== editSub.cancelAtPeriodEnd) body.cancelAtPeriodEnd = editCancelAtPeriodEnd;

    if (Object.keys(body).length === 0) {
      editForm.setError('No changes to save.');
      return;
    }
    // The override is step-up gated: confirm first, then send with the token.
    // (Sent bare, the refusal went to the global dialog, whose replay saved the
    // change while this modal stayed open showing a failure.)
    setPendingEdit(body);
  };

  /** Runs once the step-up confirms; the edit modal comes back on a failure. */
  const executeEdit = async (stepUpToken: string) => {
    const body = pendingEdit;
    if (!editSub || !body) return;
    await editForm.run(() => api.updateAdminSubscription(editSub.id, body, stepUpToken), {
      onSuccess: () => {
        setEditSub(null);
        list.refresh();
        void loadSummary();
        toast.success('Subscription updated');
      },
    });
    setPendingEdit(null);
  };

  // ── Purge an org's subscription(s) ──────────────────────
  // Fleet-level destructive op (cancels every subscription at the provider +
  // deletes all rows/events) → gated behind a step-up password re-verify rather
  // than a plain two-button confirm. `purgeSub` holds the target while the
  // StepUpModal is open; the purge runs only after step-up succeeds, and sends
  // the modal's token — the endpoint verifies it for a user caller.
  const [purgeSub, setPurgeSub] = useState<Subscription | null>(null);
  // The negotiated support floor editor (its own step-up).
  const [floorSub, setFloorSub] = useState<Subscription | null>(null);

  const handlePurge = async (stepUpToken: string) => {
    if (!purgeSub) return;
    try {
      const res = await api.deleteSubscriptionByOrg(purgeSub.orgId, stepUpToken);
      if (!res.success) throw new Error(res.message || 'Purge failed');
      const retained = res.data?.retained ?? 0;
      if (retained > 0) {
        // The provider cancel failed for these, so they were kept (dropping
        // them would leave the provider charging, untracked). Purge again to retry.
        toast.warning(`Purged ${res.data?.deleted ?? 0} subscription(s); ${retained} kept because the payment provider did not cancel them — purge again to retry`);
      } else {
        toast.success(`Purged ${res.data?.deleted ?? 0} subscription(s) and ${res.data?.events ?? 0} event(s)`);
      }
      list.refresh();
      void loadSummary();
    } catch (err) {
      list.setError(formatError(err, 'Failed to purge org subscription'));
    }
  };



  const columns: Column<Subscription>[] = useMemo(() => [
    {
      id: 'org',
      header: 'Organization',
      sortValue: (s) => s.orgId,
      render: (s) => (
        <div>
          <div className="font-mono text-xs text-fg break-all">{s.orgId}</div>
          {s.cancelAtPeriodEnd && <Badge color="yellow">Cancels at period end</Badge>}
        </div>
      ),
    },
    {
      id: 'plan',
      header: 'Plan',
      cellClassName: 'text-sm text-fg-muted',
      sortValue: (s) => s.planName ?? s.planId,
      render: (s) => <span className="font-mono text-xs">{s.planName ?? s.planId}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      sortValue: (s) => s.status,
      render: (s) => <Badge color={subscriptionStatusColor(s.status)}>{subscriptionStatusLabel(s.status)}</Badge>,
    },
    {
      id: 'interval',
      header: 'Interval',
      cellClassName: 'text-sm text-fg-muted',
      sortValue: (s) => s.interval,
      render: (s) => <span className="capitalize">{s.interval}</span>,
    },
    {
      id: 'periodEnd',
      header: 'Period end',
      cellClassName: 'text-sm text-fg-muted',
      sortValue: (s) => s.currentPeriodEnd ? new Date(s.currentPeriodEnd) : null,
      render: (s) => <RelativeTime value={s.currentPeriodEnd} />,
    },
    ...(canManageSubscriptions ? [{
      id: 'actions',
      header: 'Actions',
      headerClassName: 'text-right',
      cellClassName: 'text-right text-sm font-medium',
      render: (s: Subscription) => (
        <div className="flex justify-end gap-3">
          <button
            onClick={() => openEdit(s)}
            className="action-link inline-flex items-center gap-1"
            title="Override plan / status / interval"
          >
            <Pencil className="w-3.5 h-3.5" /> Edit
          </button>
          <button onClick={() => setFloorSub(s)} className="action-link" title="Set or clear a negotiated support floor">
            Support floor
          </button>
          <button onClick={() => setPurgeSub(s)} className="action-link-danger">Purge</button>
        </div>
      ),
    } as Column<Subscription>] : []),
  ], [canManageSubscriptions, openEdit]);

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout
      title="Billing admin"
      subtitle="Fleet-wide subscriptions, platform finance, and ledger ops"
      titleExtra={<Badge color="red">System Admin</Badge>}
    >
      <BillingAdminTabs active="admin" />
      <ErrorAlert message={list.error} onRetry={list.refresh} onDismiss={() => list.setError(null)} />

      {notEnabled ? (
        <Card className="flex flex-col items-center text-center py-14">
          <div className="w-16 h-16 rounded-2xl bg-surface-muted/50 flex items-center justify-center">
            <ShieldAlert className="w-9 h-9 text-fg-subtle" />
          </div>
          <h3 className="mt-4 text-base font-semibold text-fg">Billing is not enabled</h3>
          <p className="mt-1.5 text-sm text-fg-muted max-w-sm">
            The billing service is disabled in this deployment, so there is nothing to administer here.
          </p>
        </Card>
      ) : (
        <div className="space-y-8">
          {/* ── Platform finance summary ──────────────────── */}
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-fg">Platform Finance</h3>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <label className="block text-2xs font-medium text-fg-muted" htmlFor={`${uid}-from`}>From</label>
                  <Input id={`${uid}-from`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="text-sm" />
                </div>
                <div className="space-y-1">
                  <label className="block text-2xs font-medium text-fg-muted" htmlFor={`${uid}-to`}>To</label>
                  <Input id={`${uid}-to`} type="date" value={to} onChange={(e) => setTo(e.target.value)} className="text-sm" />
                </div>
                <Button variant="secondary" onClick={applyRange} loading={summaryLoading}>
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Apply
                </Button>
              </div>
            </div>

            {summary ? (
              <>
                {/* One row of totals per currency — never summed across currencies. An
                    empty window still reads as zero, in the default currency. */}
                {(summary.totalsByCurrency.length > 0 ? summary.totalsByCurrency : [EMPTY_TOTALS]).map((t) => (
                  <div key={t.currency} className="mt-4">
                    {summary.totalsByCurrency.length > 1 && <p className="mb-1 text-xs font-semibold text-fg-muted">{t.currency.toUpperCase()}</p>}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                      <SummaryStat label="Gross billed" value={formatCents(t.grossBilledCents, t.currency)} />
                      <SummaryStat label="Discounts" value={`-${formatCents(t.discountsCents, t.currency)}`} />
                      <SummaryStat label="Credits" value={`-${formatCents(t.creditsCents, t.currency)}`} />
                      <SummaryStat label="Net billed" value={formatCents(t.netBilledCents, t.currency)} accent />
                      <SummaryStat label="Amount paid" value={formatCents(t.amountPaidCents, t.currency)} />
                    </div>
                  </div>
                ))}
                <p className="mt-2 text-xs text-fg-muted">
                  {summary.invoiceCount} invoice{summary.invoiceCount !== 1 ? 's' : ''} across {accountCount} account{accountCount !== 1 ? 's' : ''}.
                </p>

                {summary.byOrg.length > 0 && (
                  <div className="mt-4 overflow-x-auto">
                    <DataTable
                      data={summary.byOrg}
                      columns={BY_ORG_COLUMNS}
                      isLoading={false}
                      animated={false}
                      getRowKey={(o) => `${o.orgId}|${o.currency}`}
                      emptyState={{ icon: CreditCard, title: 'No accounts', description: 'No billing activity for any account.' }}
                    />
                  </div>
                )}
              </>
            ) : summaryError ? (
              <RetryError className="mt-4" message={summaryError} onRetry={loadSummary} />
            ) : (
              <p className="mt-4 text-sm text-fg-muted">
                {summaryLoading ? 'Loading summary…' : 'No billing ledger data for this window.'}
              </p>
            )}
          </Card>

          {/* ── Subscriptions table ───────────────────────── */}
          <div>
            <div className="filter-bar flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 flex-wrap" role="group" aria-label="Filter by status">
                {(['all', ...STATUS_OPTIONS] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => list.updateFilter('status', value)}
                    aria-pressed={String(list.filters.status) === value}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border capitalize transition-colors ${String(list.filters.status) === value
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-surface text-fg-muted border-default hover:bg-surface-muted'}`}
                  >
                    {value === 'all' ? 'All' : SUBSCRIPTION_STATUS_META[value].label}
                  </button>
                ))}
              </div>
            </div>

            <DataTable
              data={list.data}
              columns={columns}
              isLoading={list.isLoading}
              emptyState={{ icon: CreditCard, title: 'No subscriptions', description: 'No subscriptions match this filter.' }}
              getRowKey={(s) => s.id}
              defaultSortColumn="org"
            />

            {!list.isLoading && list.pagination.total > 0 && (
              <Pagination pagination={list.pagination} onPageChange={list.handlePageChange} onPageSizeChange={list.handlePageSizeChange} />
            )}
          </div>
        </div>
      )}

      {/* Edit subscription */}
      {editSub && !pendingEdit && (
        <Modal
          title="Override subscription"
          onClose={() => setEditSub(null)}
          footer={
            <ModalFooter
              onCancel={() => setEditSub(null)}
              onConfirm={handleEdit}
              confirmLabel="Save Changes"
              loading={editForm.loading}
            />
          }
        >
          <p className="text-sm text-fg-muted mb-4">
            Admin override for <span className="font-mono text-xs text-fg-muted">{editSub.orgId}</span>.
            A plan or status change resyncs the org’s tier/entitlements. A status change into a terminal state does
            <strong> not</strong> stop provider billing — use the normal cancel flow for that.
          </p>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-plan`}>Plan</label>
              <Select id={`${uid}-plan`}
                value={editPlanId}
                onChange={(e) => setEditPlanId(e.target.value)}
                className="text-sm"
                disabled={editForm.loading}
              >
                {/* Keep the current planId selectable even if it's not in the active catalog. */}
                {plans.length === 0 && <option value={editSub.planId}>{editSub.planName ?? editSub.planId}</option>}
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
                ))}
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-status`}>Status</label>
                <Select id={`${uid}-status`}
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as SubscriptionStatus)}
                  className="text-sm capitalize"
                  disabled={editForm.loading}
                >
                  {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{SUBSCRIPTION_STATUS_META[s].label}</option>)}
                </Select>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-fg-muted" htmlFor={`${uid}-interval`}>Interval</label>
                <Select id={`${uid}-interval`}
                  value={editInterval}
                  onChange={(e) => setEditInterval(e.target.value as BillingInterval)}
                  className="text-sm capitalize"
                  disabled={editForm.loading}
                >
                  {INTERVAL_OPTIONS.map((i) => <option key={i} value={i}>{i}</option>)}
                </Select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-fg-muted pt-1">
              <Checkbox
                checked={editCancelAtPeriodEnd}
                onChange={(e) => setEditCancelAtPeriodEnd(e.target.checked)}
                disabled={editForm.loading}
              />
              <span>Cancel at period end</span>
            </label>
          </div>
          {editForm.error && <p className="text-sm text-danger mt-3">{editForm.error}</p>}
        </Modal>
      )}

      {editSub && pendingEdit && (
        <StepUpModal
          title="Override this subscription?"
          action={`Override the subscription for ${editSub.orgId}`}
          details={<p>A plan or status change resyncs the organization&apos;s tier and entitlements.</p>}
          onConfirmed={executeEdit}
          onClose={() => { if (!editForm.loading) setPendingEdit(null); }}
        />
      )}

      {floorSub && (
        <SupportFloorModal subscription={floorSub} onClose={() => setFloorSub(null)} onSaved={() => { list.refresh(); void loadSummary(); }} />
      )}

      {/* Purge confirm — step-up gated (fleet-level destructive). The purge runs
          from onConfirmed after the re-verify and forwards the step-up token,
          which the endpoint requires of a user caller. */}
      {purgeSub && (
        <StepUpModal
          action={`Purge all subscriptions and billing events for ${purgeSub.orgId} (cancels every subscription at the provider — cannot be undone)`}
          onConfirmed={handlePurge}
          onClose={() => setPurgeSub(null)}
        />
      )}

    </DashboardLayout>
  );
}

/** A single labelled figure in the platform-finance stat row. */
function SummaryStat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-lg border border-default bg-white/60 dark:bg-gray-800/40 px-3 py-2.5">
      <div className="text-2xs font-medium text-fg-muted">{label}</div>
      <div className={`mt-0.5 text-sm font-semibold ${accent ? 'text-brand' : 'text-fg'}`}>{value}</div>
    </div>
  );
}
