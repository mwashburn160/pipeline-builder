// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import { envProblems, resetEnvProblems, VALID_TIERS } from '@pipeline-builder/api-core';
import { loadBillingConfig, assertBundleRequiresValid, assertCombosValid, DEFAULT_BUNDLE_DIMENSION_MAP } from '../src/config/billing-config.js';
import type { BundleConfig, ComboDiscountConfig } from '../src/config/billing-types.js';

/** Minimal BundleConfig factory for the requires-graph assertion tests. */
function mkBundle(id: string, overrides: Partial<BundleConfig> = {}): BundleConfig {
  return {
    id,
    name: id,
    description: id,
    grants: {},
    prices: { monthly: 1000, annual: 10000 },
    stackable: false,
    availableForTiers: ['pro'],
    isActive: true,
    sortOrder: 0,
    ...overrides,
  };
}

/** Minimal ComboDiscountConfig factory for the combo-member assertion tests. */
function mkCombo(id: string, bundleIds: string[], overrides: Partial<ComboDiscountConfig> = {}): ComboDiscountConfig {
  return {
    id,
    name: id,
    bundleIds,
    prices: { monthly: 1000, annual: 10000 },
    sortOrder: 0,
    isActive: true,
    ...overrides,
  };
}

describe('loadBillingConfig', () => {
  it('provides a plan for every PlanTier', () => {
    const { plans } = loadBillingConfig();
    // The plan set is compile-bound to PlanTier (Record<PlanTier, …>), so this
    // guards the runtime shape: exactly one plan per tier, none missing/extra.
    const tiersWithPlans = plans.map((p) => p.tier).sort();
    expect(tiersWithPlans).toEqual([...VALID_TIERS].sort());
    for (const tier of VALID_TIERS) {
      expect(plans.filter((p) => p.tier === tier)).toHaveLength(1);
    }
  });

  it('emits plans in canonical tier order', () => {
    const { plans } = loadBillingConfig();
    expect(plans.map((p) => p.tier)).toEqual([...VALID_TIERS]);
  });

  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    resetEnvProblems();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('returns all plans with correct defaults', () => {
    const config = loadBillingConfig();
    // Five selectable tiers + `unlimited` (billing-disabled default; seeded but
    // filtered out of the purchasable list by the billing read-plans route).
    expect(config.plans).toHaveLength(6);

    const [developer, pro, team, , enterprise, unlimited] = config.plans;

    expect(developer).toMatchObject({
      id: 'developer',
      name: 'Developer',
      tier: 'developer',
      prices: { monthly: 0, annual: 0 },
      isDefault: true,
      sortOrder: 0,
    });

    expect(pro).toMatchObject({
      id: 'pro',
      name: 'Pro',
      tier: 'pro',
      prices: { monthly: 3900, annual: 39000 },
      isDefault: false,
      sortOrder: 1,
    });

    expect(team).toMatchObject({
      id: 'team',
      name: 'Team',
      tier: 'team',
      prices: { monthly: 7900, annual: 79000 },
      isDefault: false,
      sortOrder: 2,
    });

    expect(enterprise).toMatchObject({
      id: 'enterprise',
      name: 'Enterprise',
      tier: 'enterprise',
      // 4, not 3: Business sits between Team and Enterprise.
      prices: { monthly: 89900, annual: 899000 },
      isDefault: false,
      sortOrder: 4,
    });

    expect(unlimited).toMatchObject({
      id: 'unlimited',
      name: 'Unlimited',
      tier: 'unlimited',
      prices: { monthly: 0, annual: 0 },
      isDefault: false,
      // 5, the last rung. This read 4 — the same value as `enterprise` — from
      // when `business` was inserted at 3 and only the enterprise block was
      // renumbered. The assertion below is what makes that unrepeatable.
      sortOrder: 5,
    });
  });

  it('gives every plan a UNIQUE sortOrder, equal to its index in the ladder', () => {
    // The literals above are a readable spot-check; this is the invariant.
    // `sortOrder` is public, and two plans sharing one leaves any consumer that
    // sorts by it with an arbitrary order between them — which is exactly what
    // shipped when the hand-numbered blocks drifted. Deriving it from
    // VALID_TIERS means a tier inserted mid-ladder renumbers the whole tail.
    const plans = loadBillingConfig().plans;
    expect(plans.map((p) => p.sortOrder)).toEqual(VALID_TIERS.map((_, i) => i));
    expect(new Set(plans.map((p) => p.sortOrder)).size).toBe(plans.length);
  });

  it('marks exactly one plan as the signup default', () => {
    // Derived from PLAN_SEED, deliberately NOT from DEFAULT_TIER, which is
    // conditional (`unlimited` when billing is disabled) — so a billing-disabled
    // deployment must still present Developer as the plan new accounts land on.
    const defaults = loadBillingConfig().plans.filter((p) => p.isDefault);
    expect(defaults.map((p) => p.tier)).toEqual(['developer']);
  });

  it('overrides prices from environment variables', () => {
    process.env.BILLING_PLAN_PRO_MONTHLY = '999';
    process.env.BILLING_PLAN_PRO_ANNUAL = '9999';

    const config = loadBillingConfig();
    const pro = config.plans.find((p) => p.id === 'pro');

    // Overrides pass through the same whole-dollar-or-.99 snap as the literals —
    // `BILLING_PLAN_PRO_MONTHLY=950` is a plausible thing to type and would
    // otherwise put $9.50 on an invoice.
    expect(pro?.prices).toEqual({ monthly: 999, annual: 9999 });
  });

  it('overrides description from environment variable', () => {
    process.env.BILLING_PLAN_DEVELOPER_DESCRIPTION = 'Custom description';

    const config = loadBillingConfig();
    const developer = config.plans.find((p) => p.id === 'developer');

    expect(developer?.description).toBe('Custom description');
  });

  it('overrides features from JSON environment variable', () => {
    process.env.BILLING_PLAN_ENTERPRISE_FEATURES = '["Feature A","Feature B"]';

    const config = loadBillingConfig();
    const enterprise = config.plans.find((p) => p.id === 'enterprise');

    expect(enterprise?.features).toEqual(['Feature A', 'Feature B']);
  });

  it('falls back to default features on invalid JSON, recorded so the boot refuses it', () => {
    process.env.BILLING_PLAN_DEVELOPER_FEATURES = 'not-valid-json';

    const config = loadBillingConfig();
    const developer = config.plans.find((p) => p.id === 'developer');
    expect(envProblems().get('BILLING_PLAN_DEVELOPER_FEATURES')).toBe('BILLING_PLAN_DEVELOPER_FEATURES is not valid JSON');

    // Rate dimensions NAME the window; only `seats` is a stock. An unlabelled
    // cap beside a monthly price reads as monthly and understates the tier 10x.
    expect(developer?.features).toContain('Up to 10 plugin builds every 3 days');
    expect(developer?.features).toContain('Up to 1 seat');
  });

  it('falls back to default features when JSON is not an array of strings, recorded', () => {
    process.env.BILLING_PLAN_PRO_FEATURES = '{"key": "value"}';
    process.env.BILLING_PLAN_TEAM_FEATURES = '["ok", 2]';

    const config = loadBillingConfig();
    const pro = config.plans.find((p) => p.id === 'pro');
    expect(envProblems().get('BILLING_PLAN_PRO_FEATURES')).toBe('BILLING_PLAN_PRO_FEATURES must be a JSON array of strings');
    expect(envProblems().has('BILLING_PLAN_TEAM_FEATURES')).toBe(true);

    expect(pro?.features).toContain('Up to 25 plugin builds every 3 days');
    expect(pro?.features).toContain('Up to 100,000 API calls every 3 days');
  });

  it('includes default features for each plan', () => {
    const config = loadBillingConfig();
    const [developer, pro, team, business, enterprise] = config.plans;

    expect(developer.features).toContain('Community support');
    expect(pro.features).toContain('Reporting dashboard');
    // Feature-flag-backed perks are derived from FEATURE_METADATA labels.
    expect(team.features).toContain('SSO / IdP');
    // No flag-backed perk the API doesn't enforce (the old `audit_log` flag gated nothing).
    expect(team.features).not.toContain('Audit Log');
    expect(enterprise.features).toContain('Custom Integrations');
    // Business markets DORA because TIER_FEATURES.business includes it, and does
    // NOT market the Enterprise-only differentiators.
    expect(business.features).toContain('Advanced Reporting');
    expect(business.features).not.toContain('Custom Integrations');
    // No tier markets support any more. Support is an add-on at EVERY tier and
    // included in none — the `priority_support` tier perk was retired because it
    // promised "faster response times" while no support product existed to be
    // faster. So Pro advertises neither the old free-tier 'Community support'
    // copy NOR a bundled support level: either would give away in plan copy the
    // thing the add-on charges for.
    expect(pro.features).not.toContain('Priority Support');
    expect(pro.features).not.toContain('Community support');
    expect(pro.features).not.toContain('Standard Support');
    // SSO is INCLUDED in Team (TIER_FEATURES.team grants `sso`), so Team markets it
    // (derived from FEATURE_METADATA.sso.label). The Pro tier does NOT — and, since
    // the Pro-only SSO add-on was withdrawn, there is now no way for Pro to get it
    // at all short of upgrading. See the bundle-catalog test below.
    expect(team.features).toContain('SSO / IdP');
    expect(pro.features).not.toContain('SSO / IdP');
  });

  it('labels Developer\'s AI as a TRIAL (its 20 aiCalls per period are the trial cap) — and only Developer\'s', () => {
    const config = loadBillingConfig();
    const [developer, pro] = config.plans;
    expect(developer.features).toContain('Up to 20 AI calls every 3 days (trial)');
    expect(developer.features).toContain('AI Generation (trial)');
    expect(pro.features).toContain('AI Generation');
    expect(pro.features.some((f) => f.includes('(trial)'))).toBe(false);
  });

  it('derives seat lines from tier limits', () => {
    const config = loadBillingConfig();
    const [developer, , team, business, enterprise] = config.plans;

    expect(developer.features).toContain('Up to 1 seat');
    expect(team.features).toContain('Up to 3 seats');
    expect(business.features).toContain('Up to 8 seats');
    expect(enterprise.features).toContain('Up to 15 seats');
  });

  describe('add-on bundles', () => {
    it('returns the default catalog with default prices + grants', () => {
      const { bundles } = loadBillingConfig();
      const seat = bundles.find((x) => x.id === 'seat');
      expect(seat).toMatchObject({
        id: 'seat',
        // Multi-dimension on purpose: every paid tier holds 100k API calls and
        // 200 AI calls PER SEAT, so a seats-only grant made a bought seat worth
        // a fraction of a tier seat.
        grants: { seats: 1, apiCalls: 100_000, aiCalls: 200 },
        // Annual is 10x monthly, then snapped: 10 x $49.99 is $499.90, which the
        // whole-dollar-or-.99 rule lifts to $499.99.
        prices: { monthly: 4999, annual: 49999 },
        stackable: true,
        volumeTiers: [
          { minQuantity: 5, discountPercent: 10 },
          { minQuantity: 15, discountPercent: 20 },
          { minQuantity: 40, discountPercent: 30 },
        ],
      });
      // Feature bundles carry a flag and no numeric grant.
      // Advanced Reporting (DORA) — a feature bundle for every non-Enterprise tier
      // (Enterprise gets it via TIER_FEATURES).
      const advReporting = bundles.find((x) => x.id === 'advanced_reporting');
      expect(advReporting).toMatchObject({
        id: 'advanced_reporting',
        grants: {},
        features: ['advanced_reporting'],
        prices: { monthly: 3000, annual: 30000 },
        stackable: false,
        availableForTiers: ['developer', 'pro', 'team'],
      });
    });

    it('sells no SSO add-on — `sso` is a Team-and-above TIER feature only', () => {
      // The withdrawn `sso` bundle was $40/mo on Pro only: Pro ($39) + add-on came
      // to exactly the Team price, and Team includes SSO anyway. It was also
      // unusable below Team — SSO needs a DNS-verified domain and domain
      // registration is itself a Team+ tier check, so a Pro buyer's non-Google IdP
      // failed at callback. Neither the id NOR the flag may come back as a SKU:
      // checking only the id would let a differently-named bundle re-sell it.
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'sso')).toBeUndefined();
      expect(bundles.filter((b) => (b.features ?? []).includes('sso'))).toEqual([]);
      // …and no bundle may depend on it either, which would be permanently
      // unsatisfiable below Team.
      expect(bundles.filter((b) => (b.requires ?? []).includes('sso'))).toEqual([]);
      expect(bundles.filter((b) => (b.requiresFeatures ?? []).includes('sso'))).toEqual([]);
    });

    it('lists no combo whose members are not all in the catalog', () => {
      // The real guard against a withdrawn bundle leaving a dangling combo.
      const { bundles, comboDiscounts } = loadBillingConfig();
      const ids = new Set(bundles.filter((b) => b.isActive).map((b) => b.id));
      for (const combo of comboDiscounts) {
        expect(combo.bundleIds.filter((id) => !ids.has(id))).toEqual([]);
      }
    });

    it('caps the retention packs at their maxQuantity (730-day retention ceiling)', () => {
      const { bundles } = loadBillingConfig();
      // Standard Retention Pack: 30 + 7×90 = 660 ≤ 730.
      expect(bundles.find((x) => x.id === 'retention_pack')?.maxQuantity).toBe(7);
      // DORA History Pack: 180 + 1×365 = 545 ≤ 730.
      expect(bundles.find((x) => x.id === 'dora_history_pack')?.maxQuantity).toBe(1);
      // Bundles without a cap leave maxQuantity absent (unbounded).
      expect(bundles.find((x) => x.id === 'seat')?.maxQuantity).toBeUndefined();
      expect(bundles.find((x) => x.id === 'pipeline_pack')?.maxQuantity).toBeUndefined();
    });

    it('overrides a bundle price from the environment', () => {
      process.env.BILLING_BUNDLE_SEAT_MONTHLY = '3000';
      process.env.BILLING_BUNDLE_SEAT_ANNUAL = '30000';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'seat')?.prices).toEqual({ monthly: 3000, annual: 30000 });
    });

    it('overrides ONE dimension of a grant from the environment', () => {
      process.env.BILLING_BUNDLE_PLUGIN_PACK_GRANT_PLUGINS = '50';
      const { bundles } = loadBillingConfig();
      // The dimension named is retuned; the others keep their catalogue value.
      expect(bundles.find((x) => x.id === 'plugin_pack')?.grants).toEqual({ plugins: 50, cpuCredits: 4_500 });
    });

    it('overrides SEVERAL dimensions of one grant independently', () => {
      // The reason the single `BILLING_BUNDLE_<ID>_GRANT` had to go: it could
      // only ever address a one-dimension pack, and declined silently on the
      // rest. `plugin_pack` became multi-dimension when `cpuCredits` arrived —
      // credits are DERIVED from plugin-build volume, so a pack granting builds
      // must grant the minutes to run them — and an operator retuning the build
      // grant has to be able to retune the minutes with it, or the 45-credits-
      // per-build invariant breaks the moment the knob is used.
      process.env.BILLING_BUNDLE_PLUGIN_PACK_GRANT_PLUGINS = '20';
      process.env.BILLING_BUNDLE_PLUGIN_PACK_GRANT_CPU_CREDITS = '9000';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'plugin_pack')?.grants).toEqual({ plugins: 20, cpuCredits: 9000 });
    });

    it('retunes the tier differentiators too, which the old single knob could not', () => {
      // `seat` holds the 100k API / 200 AI per-seat share and `pipeline_pack`
      // the 5:1 plugins:pipelines ratio, so both are multi-dimension — and under
      // the old contract both silently ignored the knob. Asserted rather than
      // assumed, because losing an operator knob quietly is exactly how the old
      // behaviour went unnoticed.
      process.env.BILLING_BUNDLE_SEAT_GRANT_API_CALLS = '150000';
      process.env.BILLING_BUNDLE_PIPELINE_PACK_GRANT_PIPELINES = '9';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'seat')?.grants).toEqual({ seats: 1, apiCalls: 150_000, aiCalls: 200 });
      expect(bundles.find((x) => x.id === 'pipeline_pack')?.grants).toEqual({ pipelines: 9, plugins: 25, cpuCredits: 11_250 });
    });

    it('ignores an override for a dimension the bundle does not grant', () => {
      // An override retunes an amount; it does not invent an entitlement. A
      // storage grant on a plugin pack would be a new capability smuggled in
      // through a knob.
      process.env.BILLING_BUNDLE_PLUGIN_PACK_GRANT_STORAGE_BYTES = '999';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'plugin_pack')?.grants).toEqual({ plugins: 10, cpuCredits: 4_500 });
    });

    it('overrides seat volume tiers from BILLING_BUNDLE_SEAT_VOLUME_TIERS (sorted ascending)', () => {
      process.env.BILLING_BUNDLE_SEAT_VOLUME_TIERS = '[{"minQuantity":20,"discountPercent":25},{"minQuantity":8,"discountPercent":12}]';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'seat')?.volumeTiers).toEqual([
        { minQuantity: 8, discountPercent: 12 },
        { minQuantity: 20, discountPercent: 25 },
      ]);
    });

    it('falls back to the default volume tiers on a malformed / non-monotonic override', () => {
      const cases = [
        'not-json',
        '[]',
        '[{"minQuantity":1.5,"discountPercent":10}]', // fractional minQuantity
        '[{"minQuantity":5,"discountPercent":30},{"minQuantity":15,"discountPercent":20}]', // descending pct
        '[{"minQuantity":5,"discountPercent":10},{"minQuantity":5,"discountPercent":20}]', // duplicate minQuantity
      ];
      const dflt = [
        { minQuantity: 5, discountPercent: 10 },
        { minQuantity: 15, discountPercent: 20 },
        { minQuantity: 40, discountPercent: 30 },
      ];
      for (const c of cases) {
        process.env.BILLING_BUNDLE_SEAT_VOLUME_TIERS = c;
        resetEnvProblems();
        const { bundles } = loadBillingConfig();
        expect(bundles.find((x) => x.id === 'seat')?.volumeTiers).toEqual(dflt);
        expect(envProblems().has('BILLING_BUNDLE_SEAT_VOLUME_TIERS')).toBe(true);
      }
    });

    it('ignores a malformed or negative grant override, per dimension', () => {
      process.env.BILLING_BUNDLE_PIPELINE_PACK_GRANT_PIPELINES = 'abc';
      process.env.BILLING_BUNDLE_PLUGIN_PACK_GRANT_PLUGINS = '-5';
      // A bad value on ONE dimension must not discard a good value on another:
      // the override is applied per key, so this leaves plugins alone and takes
      // the credits.
      process.env.BILLING_BUNDLE_PLUGIN_PACK_GRANT_CPU_CREDITS = '5000';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'pipeline_pack')?.grants).toEqual({ pipelines: 5, plugins: 25, cpuCredits: 11_250 });
      expect(bundles.find((x) => x.id === 'plugin_pack')?.grants).toEqual({ plugins: 10, cpuCredits: 5000 });
    });

    it('ignores a grant override on a feature-only (empty-grant) bundle', () => {
      process.env.BILLING_BUNDLE_ADVANCED_REPORTING_GRANT = '99';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'advanced_reporting')?.grants).toEqual({});
    });

    it('offers Team Usage Analytics only on the team-capable tiers that lack it', () => {
      // Developer and Pro cannot nest teams, so there would be nothing to break
      // down; Enterprise INCLUDES the feature, so it has nothing to buy. That
      // leaves exactly the tiers that can nest teams but do not get it free.
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'team_usage_analytics')?.availableForTiers)
        .toEqual(['team', 'business']);
    });

    it('describes Advanced Reporting lead time as measured, not a proxy', () => {
      const { bundles } = loadBillingConfig();
      const desc = bundles.find((x) => x.id === 'advanced_reporting')?.description ?? '';
      expect(desc).not.toMatch(/proxy/i);
      expect(desc).toMatch(/lead time \(commit → deploy\)/);
    });

    it('makes the DORA History Pack require the advanced_reporting feature', () => {
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'dora_history_pack')?.requiresFeatures).toEqual(['advanced_reporting']);
    });

    it('keeps the throughput packs off the free tier, and the differentiators off Developer/Pro', () => {
      const { bundles } = loadBillingConfig();
      // Throughput packs are PAID-tier only: a $0 account that can buy capacity
      // has no reason to upgrade for capacity, and the grants are large next to
      // a free tier's own rate. See api/billing/test/bundle-sizing.test.ts.
      for (const id of ['plugin_pack', 'cpu_credits_pack', 'api_pack', 'automation_pack', 'ai_pack', 'listing_pack']) {
        expect({ id, tiers: bundles.find((x) => x.id === id)?.availableForTiers })
          .toEqual({ id, tiers: ['pro', 'team', 'business', 'enterprise'] });
      }
      // storage_pack is the exception: at +10 GB it cannot cross a tier boundary
      // (Developer 2 GB + 10 GB is under Pro's 25 GB), so it stays all-tier.
      expect(bundles.find((x) => x.id === 'storage_pack')?.availableForTiers).toEqual(
        ['developer', 'pro', 'team', 'business', 'enterprise'],
      );
      // `seat` and `pipeline_pack` are the tier differentiators — Team and up, so a
      // single-seat Developer/Pro can't cheaply stack them to undercut Team.
      expect(bundles.find((x) => x.id === 'seat')?.availableForTiers).toEqual(['team', 'business', 'enterprise']);
      expect(bundles.find((x) => x.id === 'pipeline_pack')?.availableForTiers).toEqual(['team', 'business', 'enterprise']);
    });

    it('gives the Listing Pack away free (+5 listings), stackable without a ceiling', () => {
      // Ecosystem publishing is deliberately not monetized — installing is free
      // everywhere and Verified is earned by review, not bought. The pack is
      // also UNCAPPED by product decision: a paid tier can self-serve any
      // amount of publishing capacity, so `maxQuantity` must stay ABSENT (the
      // routes and entitlement maths read absent as unbounded). Developer is
      // the tier the `listings` ladder still binds, and it cannot buy this.
      const { bundles } = loadBillingConfig();
      const pack = bundles.find((x) => x.id === 'listing_pack');
      expect(pack).toMatchObject({
        grants: { listings: 5 },
        prices: { monthly: 0, annual: 0 },
        stackable: true,
        availableForTiers: ['pro', 'team', 'business', 'enterprise'],
      });
      // Absent, not 0 or Infinity: `quantity ≤ maxQuantity` is only skipped
      // when the field is undefined.
      expect(pack?.maxQuantity).toBeUndefined();
      expect(pack?.features).toBeUndefined();
    });

    it('overrides purchasable tiers from BILLING_BUNDLE_<ID>_TIERS', () => {
      process.env.BILLING_BUNDLE_SEAT_TIERS = '["pro","enterprise"]';
      const { bundles } = loadBillingConfig();
      expect(bundles.find((x) => x.id === 'seat')?.availableForTiers).toEqual(['pro', 'enterprise']);
    });

    it('ignores a tiers override that is malformed, empty, or names an unknown tier', () => {
      process.env.BILLING_BUNDLE_PLUGIN_PACK_TIERS = 'not-json';
      process.env.BILLING_BUNDLE_API_PACK_TIERS = '[]';
      process.env.BILLING_BUNDLE_SEAT_TIERS = '["pro","bogus"]';
      const { bundles } = loadBillingConfig();
      // Each falls back to its OWN default, not to a shared list: the throughput
      // packs to the paid tiers, seat to Team+.
      const paid = ['pro', 'team', 'business', 'enterprise'];
      expect(bundles.find((x) => x.id === 'plugin_pack')?.availableForTiers).toEqual(paid);
      expect(bundles.find((x) => x.id === 'api_pack')?.availableForTiers).toEqual(paid);
      expect(bundles.find((x) => x.id === 'seat')?.availableForTiers).toEqual(['team', 'business', 'enterprise']);
      // Each is recorded, so the service refuses to boot on it.
      expect(envProblems().get('BILLING_BUNDLE_PLUGIN_PACK_TIERS')).toBe('BILLING_BUNDLE_PLUGIN_PACK_TIERS is not valid JSON');
      expect(envProblems().has('BILLING_BUNDLE_API_PACK_TIERS')).toBe(true);
      expect(envProblems().get('BILLING_BUNDLE_SEAT_TIERS')).toMatch(/^BILLING_BUNDLE_SEAT_TIERS must be a non-empty JSON array of tier ids/);
    });

    it('defines the Analytics Suite combo (DORA + Team Usage + Stakeholder Reports) at $63/$630 (~30% off)', () => {
      const { comboDiscounts } = loadBillingConfig();
      const suite = comboDiscounts.find((c) => c.id === 'analytics_suite');
      expect(suite).toMatchObject({
        id: 'analytics_suite',
        // Stakeholder Reports joined the suite: a customer who wants delivery analytics
        // AND a way to show them to managers is buying one thing.
        bundleIds: ['advanced_reporting', 'team_usage_analytics', 'stakeholder_reports'],
        prices: { monthly: 6300, annual: 63000 },
        isActive: true,
      });
    });

    it('prices the Analytics Suite at a real ~30% discount off its members', () => {
      const { bundles, comboDiscounts } = loadBillingConfig();
      const suite = comboDiscounts.find((c) => c.id === 'analytics_suite')!;
      const basket = suite.bundleIds
        .map((id) => bundles.find((b) => b.id === id)!.prices.monthly)
        .reduce((a, b) => a + b, 0);
      // Asserted as a RATIO rather than a literal, so repricing a member cannot leave the
      // combo quietly at a 3% "discount" while the literal above still passes.
      expect(basket).toBe(9000);
      expect(suite.prices.monthly / basket).toBeCloseTo(0.7, 2);
      // Annual is ten months — the repo's two-months-free convention.
      expect(suite.prices.annual).toBe(suite.prices.monthly * 10);
    });

    it('overrides a combo price from the environment', () => {
      process.env.BILLING_COMBO_ANALYTICS_SUITE_MONTHLY = '3500';
      process.env.BILLING_COMBO_ANALYTICS_SUITE_ANNUAL = '35000';
      const { comboDiscounts } = loadBillingConfig();
      expect(comboDiscounts.find((c) => c.id === 'analytics_suite')?.prices).toEqual({ monthly: 3500, annual: 35000 });
    });

    it('defines the Team Growth combo (≥5 Seats + Team Usage Analytics) at $195.99/$1,959.99 (30% off)', () => {
      const { comboDiscounts } = loadBillingConfig();
      const tg = comboDiscounts.find((c) => c.id === 'team_growth');
      expect(tg).toMatchObject({
        id: 'team_growth',
        bundleIds: ['seat', 'team_usage_analytics'],
        minQuantities: { seat: 5 },
        // Moves with the seat price: the credit is `Σ member × minQty − combined`,
        // so a stale combined price turns a 30% combo into a 67% one silently.
        // 5 x $49.99 + $30 = $279.95 basket -> $195.97 is exactly 30% off.
        prices: { monthly: 19599, annual: 195999 },
        sortOrder: 1,
        isActive: true,
      });
    });

    it('defines the Scale Bundle combo (API Pack + Storage Pack) at $22.99/$229.99 (~28% off)', () => {
      const { comboDiscounts } = loadBillingConfig();
      const sb = comboDiscounts.find((c) => c.id === 'scale_bundle');
      expect(sb).toMatchObject({
        id: 'scale_bundle',
        bundleIds: ['api_pack', 'storage_pack'],
        prices: { monthly: 2299, annual: 22999 },
        sortOrder: 3,
        isActive: true,
      });
    });

    it('defines the compliance content add-ons + Suite combo (Advanced requires Standard)', () => {
      const { bundles, comboDiscounts } = loadBillingConfig();
      // Standard — feature bundle, Dev/Pro/Team, no prerequisite.
      expect(bundles.find((x) => x.id === 'compliance_standard')).toMatchObject({
        id: 'compliance_standard',
        features: ['compliance_standard'],
        grants: {},
        stackable: false,
        availableForTiers: ['developer', 'pro', 'team', 'business'],
        prices: { monthly: 2999, annual: 29999 },
      });
      expect(bundles.find((x) => x.id === 'compliance_standard')?.requires).toBeUndefined();
      // Advanced — feature bundle, REQUIRES Standard.
      expect(bundles.find((x) => x.id === 'compliance_advanced')).toMatchObject({
        id: 'compliance_advanced',
        features: ['compliance_advanced'],
        stackable: false,
        availableForTiers: ['developer', 'pro', 'team', 'business'],
        prices: { monthly: 9999, annual: 99999 },
        requires: ['compliance_standard'],
      });
      // Suite combo — both at 30% off ($908.60/yr vs $1,298 list).
      expect(comboDiscounts.find((c) => c.id === 'compliance_suite')).toMatchObject({
        id: 'compliance_suite',
        bundleIds: ['compliance_standard', 'compliance_advanced'],
        // Basket $129.98 ($29.99 + $99.99) -> $90.99 is 30% off, snapped up. The
        // annual is 10x that, snapped again: $909.90 -> $909.99.
        prices: { monthly: 9099, annual: 90999 },
        isActive: true,
      });
    });

    it('warns when a combo is configured with no actual discount (combined ≥ basket)', () => {
      // Force the Team Growth combined price above its $55 member basket.
      process.env.BILLING_COMBO_TEAM_GROWTH_MONTHLY = '999999';
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      loadBillingConfig();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('team_growth'));
      warn.mockRestore();
    });
  });

  describe('requires validity + cycle assertion', () => {
    it('accepts the real catalog (loadBillingConfig does not throw)', () => {
      expect(() => loadBillingConfig()).not.toThrow();
    });

    it('accepts a valid requires chain', () => {
      const bundles = [
        mkBundle('base'),
        mkBundle('mid', { requires: ['base'] }),
        mkBundle('top', { requires: ['mid'] }),
      ];
      expect(() => assertBundleRequiresValid(bundles)).not.toThrow();
    });

    it('throws when a requires id does not resolve to a bundle (dangling)', () => {
      const bundles = [mkBundle('advanced', { requires: ['nonexistent'] })];
      expect(() => assertBundleRequiresValid(bundles))
        .toThrow(/requires "nonexistent".*not an active bundle/);
    });

    it('throws when a requires id names an inactive bundle', () => {
      const bundles = [
        mkBundle('base', { isActive: false }),
        mkBundle('advanced', { requires: ['base'] }),
      ];
      expect(() => assertBundleRequiresValid(bundles))
        .toThrow(/requires "base".*not an active bundle/);
    });

    it('throws on a direct self-requires cycle', () => {
      const bundles = [mkBundle('loop', { requires: ['loop'] })];
      expect(() => assertBundleRequiresValid(bundles)).toThrow(/cycle detected/);
    });

    it('accepts a feature prerequisite a tier includes or can buy', () => {
      const bundles = [
        // pro buys `advanced_reporting` via the grant bundle; enterprise includes it.
        mkBundle('grant', { features: ['advanced_reporting'], availableForTiers: ['pro'] }),
        mkBundle('dependent', { requiresFeatures: ['advanced_reporting'], availableForTiers: ['pro', 'enterprise'] }),
      ];
      expect(() => assertBundleRequiresValid(bundles)).not.toThrow();
    });

    it('throws when requiresFeatures names an unknown feature flag', () => {
      const bundles = [mkBundle('dependent', { requiresFeatures: ['not_a_flag'] })];
      expect(() => assertBundleRequiresValid(bundles)).toThrow(/requiresFeatures "not_a_flag".*not a feature flag/);
    });

    it('throws when a sold-to tier can neither include nor buy the required feature', () => {
      // developer has no tier features and nothing here grants advanced_reporting.
      const bundles = [mkBundle('dependent', { requiresFeatures: ['advanced_reporting'], availableForTiers: ['developer'] })];
      expect(() => assertBundleRequiresValid(bundles)).toThrow(/developer tier neither includes nor can buy/);
    });

    it('throws when a combo names a bundle that is not in the catalog', () => {
      // This is what withdrawing a bundle would leave behind if a combo still
      // listed it: the member resolves to nothing, the basket is priced as if it
      // were free, and the combo silently grants a credit for a SKU nobody holds.
      const bundles = [mkBundle('api_pack')];
      expect(() => assertCombosValid([mkCombo('gone', ['api_pack', 'sso'])], bundles))
        .toThrow(/references bundle "sso", which is not an active bundle/);
    });

    it('throws when a combo names an INACTIVE bundle', () => {
      const bundles = [mkBundle('api_pack'), mkBundle('retired', { isActive: false })];
      expect(() => assertCombosValid([mkCombo('stale', ['api_pack', 'retired'])], bundles))
        .toThrow(/references bundle "retired", which is not an active bundle/);
    });

    it('throws on a multi-node requires cycle', () => {
      const bundles = [
        mkBundle('a', { requires: ['b'] }),
        mkBundle('b', { requires: ['c'] }),
        mkBundle('c', { requires: ['a'] }),
      ];
      expect(() => assertBundleRequiresValid(bundles)).toThrow(/cycle detected/);
    });
  });
});

describe('Marketplace dimension map covers the catalog', () => {
  // A bundle missing from DEFAULT_BUNDLE_DIMENSION_MAP is granted to the customer
  // and then never metered on Marketplace — it is given away, silently, on any
  // install that does not set AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP.
  // `stakeholder_reports` shipped like that, which is why this test exists.
  it('has a dimension for every sellable bundle', () => {
    const missing = loadBillingConfig().bundles
      .filter((b) => b.isActive)
      .map((b) => b.id)
      .filter((id) => !DEFAULT_BUNDLE_DIMENSION_MAP[id]);
    expect(missing).toEqual([]);
  });

  // The reverse: a dimension for a bundle that no longer exists meters nothing and
  // hides a rename, so the listing keeps a dimension the product has dropped.
  it('has no dimension for a bundle that no longer exists', () => {
    const ids = new Set(loadBillingConfig().bundles.map((b) => b.id));
    expect(Object.keys(DEFAULT_BUNDLE_DIMENSION_MAP).filter((id) => !ids.has(id))).toEqual([]);
  });
});
