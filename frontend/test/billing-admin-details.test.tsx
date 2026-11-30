// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Billing-admin detail views + promotion revoke:
 *  - `?id=` on the Discounts / Promotions pages opens a detail drawer that reads
 *    the record through GET /billing/admin/{discounts,promotions}/:id.
 *  - A row's Details action writes `?id=` (deep-linkable); closing drops it.
 *  - Revoking a promotion goes through DELETE (audited as
 *    `billing.promotion.revoke`), not a PUT isActive flip.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';
import DiscountsPage from '../pages/dashboard/discounts';
import PromotionsPage from '../pages/dashboard/promotions';
import BillingAdminPage from '../pages/dashboard/admin/billing';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/billing/BillingAdminTabs', () => ({ __esModule: true, BillingAdminTabs: () => null }));

const mockRouter = {
  query: {} as Record<string, string>,
  pathname: '/dashboard/discounts',
  isReady: true,
  replace: jest.fn<AnyFn>((url: { query: Record<string, string> }) => { mockRouter.query = url.query; return Promise.resolve(true); }),
  push: jest.fn<AnyFn>(),
};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const listPage = {
  data: [] as unknown[],
  filters: { active: 'all' } as Record<string, string>,
  error: null,
  isLoading: false,
  pagination: { total: 1, offset: 0, limit: 25 },
  refresh: jest.fn<AnyFn>(),
  setError: jest.fn<AnyFn>(),
  updateFilter: jest.fn<AnyFn>(),
  handlePageChange: jest.fn<AnyFn>(),
  handlePageSizeChange: jest.fn<AnyFn>(),
};
jest.mock('@/hooks/useListPage', () => ({ __esModule: true, useListPage: () => listPage }));

const apiMock = {
  getDiscount: jest.fn<AnyFn>(),
  issueDiscountToken: jest.fn<AnyFn>(),
  getPromotion: jest.fn<AnyFn>(),
  revokePromotion: jest.fn<AnyFn>(),
  updatePromotion: jest.fn<AnyFn>(),
  getPlans: jest.fn<AnyFn>(),
  getAdminBillingSummary: jest.fn<AnyFn>(),
  deleteSubscriptionByOrg: jest.fn<AnyFn>(),
};
// Confirms on click with a fixed step-up token, so a test can assert the token
// reaches the API call the modal guards.
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed }: { onConfirmed: (token: string) => void }) =>
    require('react').createElement('button', { onClick: () => onConfirmed('step-up-tok') }, 'Confirm step-up'),
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  get default() { return apiMock; },
  ApiError: jest.requireActual<typeof import('@/lib/api/errors')>('@/lib/api/errors').ApiError,
}));

const discount = { id: 'd1', value: 2500, unit: 'dollar', kind: 'recurring', campaign: 'spring', timesRedeemed: 3, maxRedemptions: 10, isActive: true };
const promotion = {
  id: 'p1', name: 'Summer credit', value: 5000, unit: 'dollar', kind: 'onetime',
  trigger: { event: 'subscription_created' }, budgetCents: 100000, spentCents: 2000, grantsCount: 4, isActive: true,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.query = {};
  mockAuthGuard({ isSuperAdmin: true });
  apiMock.getDiscount.mockResolvedValue({ success: true, data: { discount } });
  apiMock.getPromotion.mockResolvedValue({ success: true, data: { promotion } });
  apiMock.getPlans.mockResolvedValue({ success: true, data: { plans: [] } });
  apiMock.revokePromotion.mockResolvedValue({ success: true, data: { promotion: { ...promotion, isActive: false } } });
});

describe('DiscountsPage detail', () => {
  it('opens the detail drawer from a ?id= deep link, reading the record by id', async () => {
    mockRouter.query = { id: 'd1' };
    render(<DiscountsPage />);
    expect(await screen.findByRole('dialog', { name: 'Discount details' })).toBeInTheDocument();
    expect(apiMock.getDiscount).toHaveBeenCalledWith('d1', expect.anything());
    expect(await screen.findByText('3 / 10')).toBeInTheDocument();
    expect(screen.getByText('spring')).toBeInTheDocument();
  });

  it('writes ?id= from the row action and drops it on close', async () => {
    listPage.data = [discount];
    const { rerender } = render(<DiscountsPage />);
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    expect(mockRouter.query.id).toBe('d1');
    rerender(<DiscountsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close details' }));
    expect(mockRouter.query.id).toBeUndefined();
    listPage.data = [];
  });
});

describe('DiscountsPage issue code', () => {
  it('disables every row\'s Issue code while one issue is in flight', async () => {
    listPage.data = [discount, { ...discount, id: 'd2', campaign: 'autumn' }];
    apiMock.issueDiscountToken.mockImplementation(() => new Promise(() => {}));
    render(<DiscountsPage />);
    const issueButtons = screen.getAllByRole('button', { name: /issue code/i });
    const first = at(issueButtons, 0);
    const second = at(issueButtons, 1);
    fireEvent.click(first);
    await waitFor(() => expect(second).toBeDisabled());
    fireEvent.click(second);
    expect(apiMock.issueDiscountToken).toHaveBeenCalledTimes(1);
    listPage.data = [];
  });
});

describe('PromotionsPage', () => {
  it('opens the promotion detail drawer from ?id=', async () => {
    mockRouter.query = { id: 'p1' };
    render(<PromotionsPage />);
    expect(await screen.findByRole('dialog', { name: 'Promotion details' })).toBeInTheDocument();
    expect(apiMock.getPromotion).toHaveBeenCalledWith('p1', expect.anything());
    expect(await screen.findByText('$20.00 spent of $1,000.00')).toBeInTheDocument();
  });

  it('revokes through the DELETE route (not a PUT isActive flip)', async () => {
    listPage.data = [promotion];
    render(<PromotionsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(Array.from(dialog.querySelectorAll('button')).reverse().find((b) => /revoke|delete|confirm/i.test(b.textContent ?? ''))!);
    await waitFor(() => expect(apiMock.revokePromotion).toHaveBeenCalledWith('p1'));
    expect(apiMock.updatePromotion).not.toHaveBeenCalled();
    listPage.data = [];
  });
});

describe('BillingAdminPage finance summary', () => {
  it('shows a retryable error on a failed summary, then re-reads on Retry', async () => {
    apiMock.getAdminBillingSummary.mockRejectedValueOnce(new Error('ledger down'));
    apiMock.getAdminBillingSummary.mockResolvedValue({ success: true, data: { totalsByCurrency: [], byOrg: [], invoiceCount: 0 } });
    render(<BillingAdminPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/0 invoices across 0 accounts/)).toBeInTheDocument();
    // An empty window still reads as zero, exactly as before.
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(0);
  });

  it('shows the finance totals per currency, and counts an account billed in two currencies once', async () => {
    const t = (currency: string, cents: number, invoiceCount: number) => ({ currency, grossBilledCents: cents, discountsCents: 0, creditsCents: 0, taxCents: 0, netBilledCents: cents, amountPaidCents: cents, invoiceCount });
    apiMock.getAdminBillingSummary.mockResolvedValue({ success: true, data: {
      totalsByCurrency: [t('eur', 3000, 1), t('usd', 4900, 1)],
      byOrg: [
        { orgId: 'org-1', currency: 'usd', grossBilledCents: 4900, creditsCents: 0, discountsCents: 0, netBilledCents: 4900, invoiceCount: 1 },
        { orgId: 'org-1', currency: 'eur', grossBilledCents: 3000, creditsCents: 0, discountsCents: 0, netBilledCents: 3000, invoiceCount: 1 },
      ],
      invoiceCount: 2,
    } });
    render(<BillingAdminPage />);
    expect(await screen.findByText(/2 invoices across 1 account\b/)).toBeInTheDocument();
    expect(screen.getAllByText('Gross billed')).toHaveLength(2);
    expect(screen.getAllByText('€30.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$49.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$79.00')).not.toBeInTheDocument();
  });

  it('only re-reads the summary for a new range when Apply is pressed', async () => {
    apiMock.getAdminBillingSummary.mockResolvedValue({ success: true, data: null });
    const { container } = render(<BillingAdminPage />);
    await waitFor(() => expect(apiMock.getAdminBillingSummary).toHaveBeenCalledTimes(1));
    const dates = Array.from(container.querySelectorAll('input[type="date"]'));
    fireEvent.change(at(dates, 0), { target: { value: '2026-01-01' } });
    fireEvent.change(at(dates, 1), { target: { value: '2026-01-31' } });
    expect(apiMock.getAdminBillingSummary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
    // An inclusive range of the viewer's LOCAL days: the whole "To" day counts.
    await waitFor(() => expect(apiMock.getAdminBillingSummary).toHaveBeenLastCalledWith(
      {
        from: new Date(2026, 0, 1).toISOString(),
        to: new Date(2026, 0, 31, 23, 59, 59, 999).toISOString(),
      },
      expect.anything(),
    ));
  });
});

describe('BillingAdminPage purge', () => {
  it('forwards the step-up token the modal obtained — the server verifies it', async () => {
    apiMock.getAdminBillingSummary.mockResolvedValue({ success: true, data: null });
    apiMock.deleteSubscriptionByOrg.mockResolvedValue({ success: true, data: { deleted: 1, events: 2 } });
    listPage.data = [{ id: 's1', orgId: 'org-9', planId: 'pro', status: 'active', interval: 'monthly', cancelAtPeriodEnd: false }];
    try {
      render(<BillingAdminPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Purge' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm step-up' }));
      await waitFor(() => expect(apiMock.deleteSubscriptionByOrg).toHaveBeenCalledWith('org-9', 'step-up-tok'));
    } finally {
      listPage.data = [];
    }
  });

  it('warns (not success) when the server KEPT subscriptions whose provider cancel failed', async () => {
    apiMock.getAdminBillingSummary.mockResolvedValue({ success: true, data: null });
    apiMock.deleteSubscriptionByOrg.mockResolvedValue({ success: true, data: { deleted: 0, events: 1, retained: 1 } });
    listPage.data = [{ id: 's1', orgId: 'org-9', planId: 'pro', status: 'active', interval: 'monthly', cancelAtPeriodEnd: false }];
    try {
      render(<BillingAdminPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Purge' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm step-up' }));
      await waitFor(() => expect(pageToast.warning).toHaveBeenCalledWith(expect.stringContaining('1 kept')));
    } finally {
      listPage.data = [];
    }
  });
});

describe('BillingAdminPage subscriptions table', () => {
  it('shows the server-supplied plan name (falling back to planId) and sorts the Plan column by it', async () => {
    // The admin subscription views now carry planName from the server; the
    // table must show it, not the raw planId, and order by what it shows.
    apiMock.getAdminBillingSummary.mockResolvedValue({ success: true, data: null });
    listPage.data = [
      { id: 's1', orgId: 'org-1', planId: 'zeta', planName: 'Alpha Plan', status: 'active', interval: 'monthly', cancelAtPeriodEnd: false },
      { id: 's2', orgId: 'org-2', planId: 'alpha', planName: 'Zulu Plan', status: 'active', interval: 'monthly', cancelAtPeriodEnd: false },
      { id: 's3', orgId: 'org-3', planId: 'mid-plan', status: 'active', interval: 'monthly', cancelAtPeriodEnd: false },
    ];
    try {
      render(<BillingAdminPage />);
      expect(await screen.findByText('Alpha Plan')).toBeInTheDocument();
      expect(screen.getByText('Zulu Plan')).toBeInTheDocument();
      expect(screen.getByText('mid-plan')).toBeInTheDocument();
      expect(screen.queryByText('zeta')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^Plan/ }));
      const shown = Array.from(document.querySelectorAll('td span.font-mono'))
        .map((el) => el.textContent)
        .filter((t) => ['Alpha Plan', 'Zulu Plan', 'mid-plan'].includes(t ?? ''));
      // By name: Alpha Plan < mid-plan < Zulu Plan (by planId it would be Zulu, mid, Alpha).
      expect(shown).toEqual(['Alpha Plan', 'mid-plan', 'Zulu Plan']);
    } finally {
      listPage.data = [];
    }
  });
});
