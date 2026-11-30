// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * SubscriptionManager catalog gating: a published rule tagged into a paid
 * content set (`set:standard` / `set:advanced`) the org does NOT hold must show
 * a locked "Requires <Set>" affordance deep-linking to billing instead of a
 * Subscribe button (server gates subscribe/activate, so we avoid a 403 round
 * trip). A set badge renders on any set-tagged row; a held set stays Subscribe.
 * There is no bulk auto-subscribe control: that route is platform-internal (a
 * member can't mint subscriptions around the add-on gate), so the UI never
 * offers it. The sub-view lives in `?subs=` (deep-linkable).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SubscriptionManager from '../src/components/compliance/SubscriptionManager';
import type { PublishedRuleCatalogEntry } from '../src/types/compliance';
import { at } from './helpers/at';

// Per-test toggle for the org's held compliance features.
let mockEnabled = new Set<string>();
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({
    isEnabled: (f: string) => mockEnabled.has(f),
    features: [...mockEnabled],
    isLoaded: true,
    supportAlias: 'support@pipeline-builder',
    supportAliases: ['support@pipeline-builder'],
  }),
}));

const toastSuccess = jest.fn<AnyFn>();
const toastError = jest.fn<AnyFn>();
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: toastSuccess, error: toastError, warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() })));

// useUrlTab reads/writes the query string; a replace() updates it in place.
const mockRouter = {
  query: {} as Record<string, string>,
  pathname: '/dashboard/compliance',
  isReady: true,
  replace: jest.fn<AnyFn>((url: { query: Record<string, string> }) => { mockRouter.query = url.query; return Promise.resolve(true); }),
};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

// next/link → plain anchor so we can assert the href.
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

const getComplianceSubscriptions = jest.fn<AnyFn>();
const getPublishedRules = jest.fn<AnyFn>();
const subscribeToRule = jest.fn<AnyFn>();
const unsubscribeFromRule = jest.fn<AnyFn>();
const previewSubscription = jest.fn<AnyFn>();
const previewRuleImpact = jest.fn<AnyFn>();
const setSubscriptionActive = jest.fn<AnyFn>();
const bulkSetSubscriptionActive = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    unsubscribeFromRule: (...a: unknown[]) => unsubscribeFromRule(...a),
    getComplianceSubscriptions: (...a: unknown[]) => getComplianceSubscriptions(...a),
    getPublishedRules: (...a: unknown[]) => getPublishedRules(...a),
    subscribeToRule: (...a: unknown[]) => subscribeToRule(...a),
    previewSubscription: (...a: unknown[]) => previewSubscription(...a),
    previewRuleImpact: (...a: unknown[]) => previewRuleImpact(...a),
    setSubscriptionActive: (...a: unknown[]) => setSubscriptionActive(...a),
    bulkSetSubscriptionActive: (...a: unknown[]) => bulkSetSubscriptionActive(...a),
  },
}));

function rule(over: Partial<PublishedRuleCatalogEntry>): PublishedRuleCatalogEntry {
  return {
    id: 'r1', orgId: 'system', name: 'Rule', priority: 0, target: 'plugin',
    severity: 'warning', tags: [], scope: 'published', suppressNotification: false,
    isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01', createdBy: 'sys',
    subscribed: false, ...over,
  };
}

function mockCatalog(rules: PublishedRuleCatalogEntry[]) {
  getPublishedRules.mockResolvedValue({
    success: true,
    data: { rules, pagination: { total: rules.length, limit: 10, offset: 0, hasMore: false } },
  });
}

async function openCatalog() {
  render(<SubscriptionManager />);
  // Let the subscriptions read (fired on mount) settle before switching tabs,
  // then let the catalog read settle — otherwise one of them lands after the
  // test body has finished.
  await waitFor(() => expect(screen.queryByLabelText('Loading catalog')).not.toBeInTheDocument());
  fireEvent.click(await screen.findByRole('tab', { name: /browse catalog/i }));
  await waitFor(() => expect(screen.queryByLabelText('Loading catalog')).not.toBeInTheDocument());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEnabled = new Set();
  mockRouter.query = {};
  getComplianceSubscriptions.mockResolvedValue({
    success: true,
    data: { subscriptions: [], pagination: { total: 0, limit: 10, offset: 0, hasMore: false } },
  });
});

describe('SubscriptionManager catalog set-gating', () => {
  it('shows a locked "Requires Standard" deep-link (not Subscribe) for an unheld set rule', async () => {
    mockCatalog([rule({ id: 'std-1', name: 'SOC2 rule', tags: ['set:standard'] })]);
    await openCatalog();

    const link = await screen.findByRole('link', { name: /requires standard/i });
    expect(link).toHaveAttribute('href', '/dashboard/usage?tab=billing&highlight=compliance_standard');
    expect(screen.queryByRole('button', { name: /^subscribe$/i })).not.toBeInTheDocument();
  });

  it('renders the set badge (Standard / Advanced) on set-tagged rows', async () => {
    mockCatalog([
      rule({ id: 'std-1', name: 'Std rule', tags: ['set:standard'] }),
      rule({ id: 'adv-1', name: 'Adv rule', tags: ['set:advanced'] }),
    ]);
    await openCatalog();

    await screen.findByText('Std rule');
    // Badge label + the "Requires <set>" affordance both carry the word; assert ≥1 each.
    expect(screen.getAllByText('Standard').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Advanced').length).toBeGreaterThan(0);
  });

  it('shows Subscribe (no lock) when the org HOLDS the gating feature', async () => {
    mockEnabled = new Set(['compliance_standard']);
    mockCatalog([rule({ id: 'std-1', name: 'Std rule', tags: ['set:standard'] })]);
    await openCatalog();

    expect(await screen.findByRole('button', { name: /subscribe/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /requires standard/i })).not.toBeInTheDocument();
    // Badge still renders on the row.
    expect(screen.getByText('Standard')).toBeInTheDocument();
  });

  it('shows Subscribe for an un-tagged (baseline) rule', async () => {
    mockCatalog([rule({ id: 'base-1', name: 'Baseline rule', tags: [] })]);
    await openCatalog();

    expect(await screen.findByRole('button', { name: /subscribe/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /requires/i })).not.toBeInTheDocument();
  });

  it('offers no bulk auto-subscribe; the empty state points at the catalog instead', async () => {
    mockCatalog([rule({ id: 'base-1', name: 'Baseline rule', tags: [] })]);
    render(<SubscriptionManager />);
    fireEvent.click(await screen.findByRole('button', { name: /browse the catalog/i }));
    expect(screen.queryByRole('button', { name: /auto-subscribe/i })).not.toBeInTheDocument();
    expect(await screen.findByText('Baseline rule')).toBeInTheDocument();
    expect(mockRouter.query.subs).toBe('catalog');
  });

  it('opens straight on the catalog from a ?subs=catalog deep link', async () => {
    mockRouter.query = { subs: 'catalog' };
    mockCatalog([rule({ id: 'base-1', name: 'Baseline rule', tags: [] })]);
    render(<SubscriptionManager />);
    expect(await screen.findByText('Baseline rule')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /browse catalog/i })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('SubscriptionManager write gating (compliance:write)', () => {
  // ComplianceDashboard passes readOnly={!canManage}, where canManage is
  // can('compliance:write') — false without the permission and in a read-only
  // impersonation session. Unsubscribe (DELETE /compliance/subscriptions/:ruleId)
  // is server-gated on compliance:write, so it must be gated exactly like Deactivate.
  const subscription = {
    id: 's1', orgId: 'org-1', ruleId: 'rule-1', isActive: true, subscribedAt: '2026-01-01', subscribedBy: 'me',
    rule: { id: 'rule-1', orgId: 'system', name: 'Pinned images', severity: 'warning', target: 'plugin', priority: 0,
      tags: [], scope: 'published', suppressNotification: false, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01', createdBy: 'sys' },
  };

  beforeEach(() => {
    getComplianceSubscriptions.mockResolvedValue({
      success: true,
      data: { subscriptions: [subscription], pagination: { total: 1, limit: 10, offset: 0, hasMore: false } },
    });
    unsubscribeFromRule.mockResolvedValue({ success: true });
  });

  it('offers no Unsubscribe (or Deactivate) without write access', async () => {
    render(<SubscriptionManager readOnly />);
    await screen.findByText('Pinned images');
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });

  it('unsubscribes with write access', async () => {
    render(<SubscriptionManager />);
    expect(await screen.findByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }));
    await waitFor(() => expect(unsubscribeFromRule).toHaveBeenCalledWith('rule-1'));
  });
});

describe('SubscriptionManager preview race', () => {
  const sub = (ruleId: string, name: string) => ({
    id: `s-${ruleId}`, orgId: 'org-1', ruleId, isActive: true, subscribedAt: '2026-01-01', subscribedBy: 'me',
    rule: { id: ruleId, orgId: 'system', name, severity: 'warning', target: 'plugin', priority: 0,
      tags: [], scope: 'published', suppressNotification: false, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01', createdBy: 'sys' },
  });
  const preview = (rulesEvaluated: number) => ({
    success: true, data: { preview: { passed: true, rulesEvaluated, violations: [], warnings: [], blocked: false } },
  });

  it("drops a slower preview for a rule the person has moved off", async () => {
    getComplianceSubscriptions.mockResolvedValue({
      success: true,
      data: { subscriptions: [sub('rule-a', 'Rule A'), sub('rule-b', 'Rule B')], pagination: { total: 2, limit: 10, offset: 0, hasMore: false } },
    });
    let resolveA!: (v: unknown) => void;
    previewSubscription.mockImplementation((id: unknown) => (id === 'rule-a'
      ? new Promise((r) => { resolveA = r; })
      : Promise.resolve(preview(7))));
    previewRuleImpact.mockResolvedValue({ success: false });

    render(<SubscriptionManager />);
    await screen.findByText('Rule A');
    const previews = screen.getAllByRole('button', { name: 'Preview impact' });
    const [previewA, previewB] = [at(previews, 0), at(previews, 1)];
    fireEvent.click(previewA);
    fireEvent.click(previewB);
    expect(await screen.findByText('7 rules evaluated')).toBeInTheDocument();

    resolveA(preview(99));
    await waitFor(() => expect(previewSubscription).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('99 rules evaluated')).not.toBeInTheDocument();
    expect(screen.getByText('7 rules evaluated')).toBeInTheDocument();
  });

  it('says when the impact preview evaluated only the first entities (the server cap)', async () => {
    getComplianceSubscriptions.mockResolvedValue({
      success: true,
      data: { subscriptions: [sub('rule-a', 'Rule A')], pagination: { total: 1, limit: 10, offset: 0, hasMore: false } },
    });
    previewSubscription.mockResolvedValue(preview(1));
    previewRuleImpact.mockResolvedValue({
      success: true,
      data: { ruleId: 'rule-a', ruleName: 'Rule A', target: 'plugin', total: 1000, wouldPass: 990, wouldFail: 10, notEvaluated: 0, fieldAbsent: 0, samples: [], truncated: true },
    });

    render(<SubscriptionManager />);
    await screen.findByText('Rule A');
    fireEvent.click(screen.getByRole('button', { name: 'Preview impact' }));
    expect(await screen.findByText(/Only the first 1,000 entities were evaluated/)).toBeInTheDocument();
  });
});

describe('SubscriptionManager read-only session', () => {
  // Subscribing is member-level opt-in (`compliance:read`), so it stays offered
  // without `compliance:write` — but a read-only impersonation session has every
  // POST refused by api-core, so the button must not be live there.
  it('disables Subscribe in a read-only session', async () => {
    mockCatalog([rule({ id: 'base-1', name: 'Baseline rule', tags: [] })]);
    mockRouter.query = { subs: 'catalog' };
    render(<SubscriptionManager readOnly sessionReadOnly />);
    const btn = await screen.findByRole('button', { name: /^subscribe$/i });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(btn);
    expect(subscribeToRule).not.toHaveBeenCalled();
  });

  it('keeps Subscribe live for a compliance:read member in a normal session', async () => {
    mockCatalog([rule({ id: 'base-1', name: 'Baseline rule', tags: [] })]);
    subscribeToRule.mockResolvedValue({ success: true });
    mockRouter.query = { subs: 'catalog' };
    render(<SubscriptionManager readOnly />);
    fireEvent.click(await screen.findByRole('button', { name: /^subscribe$/i }));
    await waitFor(() => expect(subscribeToRule).toHaveBeenCalledWith('base-1'));
  });
});

describe('SubscriptionManager load failure', () => {
  // A failed read used to fall through to the empty state, telling the person
  // they have no subscriptions when the list simply did not load.
  it('shows an error with Retry, not "No subscriptions yet", when the list fails to load', async () => {
    getComplianceSubscriptions.mockRejectedValueOnce(new Error('boom'));
    render(<SubscriptionManager />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('No subscriptions yet.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('No subscriptions yet.')).toBeInTheDocument();
    expect(getComplianceSubscriptions).toHaveBeenCalledTimes(2);
  });

  it('shows an error, not "No published rules available", when the catalog fails to load', async () => {
    mockRouter.query = { subs: 'catalog' };
    getPublishedRules.mockResolvedValueOnce({ success: false, message: 'nope' });
    render(<SubscriptionManager />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('No published rules available.')).not.toBeInTheDocument();
  });
});

describe('SubscriptionManager activate vs deactivate gating', () => {
  // The server splits the toggle: ACTIVATING (PATCH /:ruleId isActive:true,
  // POST /bulk activate) is member-level `compliance:read` opt-in; only
  // DEACTIVATING weakens posture and needs `compliance:write`. The UI used to
  // hide both behind `readOnly`, so a read member could never opt a rule in.
  const sub = (ruleId: string, name: string, isActive: boolean) => ({
    id: `s-${ruleId}`, orgId: 'org-1', ruleId, isActive, subscribedAt: '2026-01-01', subscribedBy: 'me',
    rule: { id: ruleId, orgId: 'system', name, severity: 'warning', target: 'plugin', priority: 0,
      tags: [], scope: 'published', suppressNotification: false, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01', createdBy: 'sys' },
  });

  beforeEach(() => {
    getComplianceSubscriptions.mockResolvedValue({
      success: true,
      data: {
        subscriptions: [sub('rule-off', 'Inactive rule', false), sub('rule-on', 'Active rule', true)],
        pagination: { total: 2, limit: 10, offset: 0, hasMore: false },
      },
    });
    setSubscriptionActive.mockResolvedValue({ success: true });
    bulkSetSubscriptionActive.mockResolvedValue({ success: true });
  });

  it('a compliance:read member sees an enabled Activate and no Deactivate', async () => {
    render(<SubscriptionManager readOnly />);
    const activate = await screen.findByRole('button', { name: 'Activate' });
    expect(activate).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
    // Pin / Clone / Unsubscribe still need write.
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clone to org rule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pin to current version/i })).not.toBeInTheDocument();
    fireEvent.click(activate);
    await waitFor(() => expect(setSubscriptionActive).toHaveBeenCalledWith('rule-off', true));
  });

  it('a compliance:read member can bulk Activate but not bulk Deactivate', async () => {
    render(<SubscriptionManager readOnly />);
    await screen.findByText('Inactive rule');
    fireEvent.click(at(screen.getAllByRole('checkbox'), 0));
    fireEvent.click(await screen.findByRole('button', { name: /^activate all$/i }));
    await waitFor(() => expect(bulkSetSubscriptionActive).toHaveBeenCalledWith(['rule-off'], true));
    fireEvent.click(at(screen.getAllByRole('checkbox'), 0));
    expect(screen.queryByRole('button', { name: /^deactivate all$/i })).not.toBeInTheDocument();
  });

  it('a compliance:write member sees both Activate and Deactivate (and bulk both)', async () => {
    render(<SubscriptionManager />);
    expect(await screen.findByRole('button', { name: 'Activate' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeEnabled();
    fireEvent.click(at(screen.getAllByRole('checkbox'), 0));
    expect(screen.getByRole('button', { name: /^activate all$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^deactivate all$/i })).toBeInTheDocument();
  });

  it('a read-only session disables both Activate and Deactivate', async () => {
    render(<SubscriptionManager sessionReadOnly />);
    const activate = await screen.findByRole('button', { name: 'Activate' });
    const deactivate = screen.getByRole('button', { name: 'Deactivate' });
    expect(activate).toBeDisabled();
    expect(deactivate).toBeDisabled();
    fireEvent.click(activate);
    fireEvent.click(deactivate);
    expect(setSubscriptionActive).not.toHaveBeenCalled();
    // No bulk selection either — every bulk verb is a write.
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('a read-only session without write disables Activate and offers no Deactivate', async () => {
    // What ComplianceDashboard actually passes in a session: canManage is false there too.
    render(<SubscriptionManager readOnly sessionReadOnly />);
    expect(await screen.findByRole('button', { name: 'Activate' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });
});
