// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Page-level read gates — the deep-link counterpart to the sidebar's gating.
 *
 * The sidebar and command palette hide a link the viewer can't use
 * (`NavItem.requiredPermission` / `adminOnly` / `systemAdminOnly`), but hiding a
 * link is not a gate: a bookmark, a shared URL or a post-login redirect lands on
 * the page anyway. Those pages then rendered the full chrome and 403'd panel by
 * panel — one broken widget per fetch, with nothing saying why.
 *
 * `resolvePageGate(pathname)` answers "what does this ROUTE require?" from the
 * SAME declaration the nav reads, so the two can't drift: for a page that has a
 * nav entry the gate IS that nav item's gate. Pages with no nav entry of their
 * own (detail routes, sub-routes) are listed explicitly below.
 * `useAuthGuard` applies the result automatically, so a page needs no options.
 *
 * NOT included here: `NavItem.requiredFeature` (tier entitlements). A missing
 * entitlement is not "you can't see this page" — it's "this isn't on your plan",
 * which the page renders in place with an upsell (see `useFeatureGate` /
 * `FeatureLock`). Mixing the two would replace an honest upsell with a dead end.
 */
import { NAV_SECTIONS, type NavItem } from './nav';
import { TABBED_PAGES, findTab } from './tabbed-pages';
import type { Permission } from '@pipeline-builder/api-core/permissions';

/** What a dashboard route requires of the viewer before it renders anything. */
export interface PageGate {
  /** Fine-grained permission (RBAC) the viewer must hold. Superadmins bypass. */
  permission?: Permission;
  /** Org admin (or system admin) required. */
  adminOnly?: boolean;
  /** System admin required. */
  systemAdminOnly?: boolean;
  /** At least ONE of these (superadmins bypass the permission). A tabbed page
   *  whose tabs are each gated opens for a viewer who passes any tab's gate, and shows only those tabs (`tabbed-pages.ts`). A
   *  `requiresBillingEnabled` entry counts only while the billing service is
   *  on, so a billing-only viewer is refused on an install without billing
   *  instead of landing on an empty page. */
  anyOf?: readonly { permission: Permission; requiresBillingEnabled?: boolean }[];
}

/** Shared frozen "any authenticated user" gate, so callers can compare by shape. */
const OPEN: PageGate = Object.freeze({});

/** Every nav item, flattened once. */
const NAV_ITEMS: NavItem[] = NAV_SECTIONS.flatMap((s) => s.items);

/** Reduce a nav item to the subset of gating a PAGE can enforce. */
function gateOf(item: NavItem): PageGate {
  const gate: PageGate = {};
  if (item.requiredPermission) gate.permission = item.requiredPermission;
  if (item.adminOnly) gate.adminOnly = true;
  if (item.systemAdminOnly) gate.systemAdminOnly = true;
  return gate;
}

/**
 * pathname → gate, derived from the nav item's own `href` ONLY.
 *
 * Two nav entries MAY share an href (e.g. Members and the palette-only Teams
 * entry, which open the same page from different words). When they do they must
 * declare the SAME gate — `frontend/test/nav-read-gates.test.ts` asserts it, so
 * a second entry can never quietly redefine the first one's page gate here.
 *
 * `extraActivePaths` is deliberately NOT followed: it says "keep this nav item
 * highlighted while the user is over there", which is a highlighting concern,
 * not a shared-gate claim — a consolidated entry can legitimately cover pages
 * with different requirements. Those sibling routes are declared below instead.
 */
/**
 * A nav `href` may carry a query string or fragment — tab state lives in the URL
 * (`useUrlTab`), so an item can point at one TAB of a page
 * (`/dashboard/organizations?tab=sso`). The gate belongs to the PAGE, so the key
 * is the pathname alone. Without this the entry registered a gate under a
 * pathname no page has, and `resolvePageGate` found nothing for the real route.
 */
const pagePathOf = (href: string): string => href.split(/[?#]/)[0] ?? href;

/**
 * A TAB link names one view of a page, so it says what that tab needs — not what
 * the page needs. The page's own (bare-href) entry therefore wins; a tab link
 * supplies the gate only for a page that has no bare entry. Letting the last
 * entry win instead made the palette-only "SSO roster" (`?tab=sso`,
 * `org_idp:write`) the gate of the whole Organizations page: it locked out the
 * `orgs:read` Roles the page exists for and let a tenant SSO admin in.
 */
const isTabLink = (item: NavItem): boolean => pagePathOf(item.href) !== item.href;
const NAV_GATES: Record<string, PageGate> = Object.fromEntries(
  [...NAV_ITEMS.filter(isTabLink), ...NAV_ITEMS.filter((item) => !isTabLink(item))]
    .map((item) => [pagePathOf(item.href), gateOf(item)]),
);

/**
 * Pages the nav never links directly. Each needs an explicit gate because there
 * is no nav item to inherit from; the permission is the one the page's own reads
 * require (see `frontend/test/route-permissions.test.tsx`, which checks these
 * against the generated route tables).
 *
 * Matching is EXACT on the Next.js `router.pathname` (dynamic segments included),
 * never by prefix — a prefix rule would silently hand a new sub-route whatever
 * its parent happened to require.
 */
const EXTRA_PAGE_GATES: Record<string, PageGate> = {
  // First-run onboarding: reachable before the user has an org role at all.
  '/dashboard/onboarding': OPEN,
  // Pipeline detail reads GET /pipelines/:id.
  '/dashboard/pipelines/[id]': { permission: 'pipelines:read' },
  // Custom dashboards read GET /dashboards[/:id] (`dashboards:read`). The alert
  // views, audit activity, triage, discounts and promotions have palette-only
  // nav entries (`NavItem.paletteOnly`), so their gates derive from nav above.
  '/dashboard/observability/new': { permission: 'dashboards:read' },
  '/dashboard/observability/[id]': { permission: 'dashboards:read' },
  '/dashboard/observability/[id]/edit': { permission: 'dashboards:read' },
  // Sysadmin per-org drill-down.
  '/dashboard/admin/orgs/[orgId]': { systemAdminOnly: true },
};

/**
 * Pages made of tabs (`tabbed-pages.ts`): open to anyone who may see one tab.
 * Derived from the tab table rather than the nav, because no single nav item
 * can say "any of these" as a page gate, and the gates belong to the tabs.
 * A tabbed page with an ungated tab is open.
 */
const TABBED_PAGE_GATES: Record<string, PageGate> = Object.fromEntries(
  Object.entries(TABBED_PAGES).map(([path, tabs]) => {
    if (tabs.some((t) => !t.permission)) return [path, OPEN];
    return [path, {
      anyOf: tabs.map((t) => ({ permission: t.permission!, ...(t.requiresBillingEnabled ? { requiresBillingEnabled: true } : {}) })),
    }];
  }),
);

/**
 * The gate for a dashboard route, by Next.js `router.pathname`.
 *
 * Returns {@link OPEN} (no requirements beyond being signed in) for a pathname
 * with no declared gate. That is deliberate — an unlisted page must not black
 * itself out — and `frontend/test/page-access.test.ts` asserts every page under
 * `pages/dashboard/` is declared, so "unlisted" can't happen by accident.
 */
export function resolvePageGate(pathname: string): PageGate {
  // Tolerant of a caller passing a full `asPath` with its query/fragment.
  const path = pagePathOf(pathname);
  return TABBED_PAGE_GATES[path] ?? NAV_GATES[path] ?? EXTRA_PAGE_GATES[path] ?? OPEN;
}

/**
 * The gate of the VIEW an href names: for a tab of a tabbed page
 * (`/dashboard/members?tab=roles`) that tab's own requirement, otherwise the
 * page's. This is what a link to one tab needs of the person following it.
 */
export function resolveViewGate(href: string): PageGate {
  const path = pagePathOf(href);
  const [beforeHash = ''] = href.split('#');
  const tabId = new URLSearchParams(beforeHash.split('?')[1] ?? '').get('tab') ?? undefined;
  const tab = findTab(path, tabId);
  if (!tab) return resolvePageGate(path);
  return tab.permission ? { permission: tab.permission } : OPEN;
}

/** True when a gate asks for nothing beyond authentication. */
export function isOpenGate(gate: PageGate): boolean {
  return !gate.permission && !gate.adminOnly && !gate.systemAdminOnly && !gate.anyOf?.length;
}

/**
 * Would this route refuse this viewer? Returns the unmet requirement, or null.
 *
 * WHY IT EXISTS. Permissions are per-organization, so the answer changes when
 * the active org changes. Switching organizations re-issues the token and then
 * re-renders the SAME path (`OrgSwitcher`), which means a successful switch can
 * land the person on `<AccessDenied>` — a refusal produced by their own
 * working click. The switcher calls this with the post-switch identity and
 * redirects instead.
 *
 * The viewer is passed as three predicates rather than a user object so this
 * module stays free of the auth hooks (`page-access` is imported BY the guard).
 * `useAuthGuard` evaluates the same three requirements in the same order;
 * `frontend/test/page-access-refusal.test.ts` asserts the two agree for every
 * declared page, so they cannot drift.
 */
export function pageGateRefuses(
  pathname: string,
  viewer: {
    isSuperAdmin: boolean;
    isOrgAdmin: boolean;
    hasPermission: (permission: Permission) => boolean;
    /** The billing service's state; `undefined` (still probing) counts as on. */
    billingEnabled?: boolean;
  },
): 'systemAdmin' | 'admin' | 'permission' | null {
  const gate = resolvePageGate(pathname);
  if (gate.systemAdminOnly && !viewer.isSuperAdmin) return 'systemAdmin';
  if (gate.adminOnly && !(viewer.isOrgAdmin || viewer.isSuperAdmin)) return 'admin';
  if (gate.permission && !viewer.hasPermission(gate.permission)) return 'permission';
  if (gate.anyOf?.length && !gate.anyOf.some((g) => viewer.hasPermission(g.permission)
    && (!g.requiresBillingEnabled || viewer.billingEnabled !== false))) return 'permission';
  return null;
}

/** Every declared pathname (nav-derived + explicit) — used by the coverage test. */
export function declaredPagePaths(): string[] {
  return [...new Set([
    ...Object.keys(NAV_GATES), ...Object.keys(EXTRA_PAGE_GATES), ...Object.keys(TABBED_PAGE_GATES),
  ])].sort();
}
