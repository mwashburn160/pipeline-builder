// GENERATED FROM docs/billing-providers.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 40a1388ece657c3fb1fe94a289ace9d55b6a4918508ce9d40902fd1d31a1fb4a
// SPDX-License-Identifier: Apache-2.0
import { CreditCard } from 'lucide-react';
import type { HelpTopic } from '../types';

export const billingProvidersTopic: HelpTopic = {
  "icon": CreditCard,
  "id": "billing-providers",
  "title": "Billing Providers",
  "description": "Stripe and AWS Marketplace setup — keys, webhooks, entitlements, metering",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Setup walkthroughs for the two real billing providers."
        }
      ]
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "One provider per deployment. BILLING_PROVIDER is global; you do not run Stripe and Marketplace side by side.",
            "Stripe owns the card, the invoice and the payment. The app owns the reduction logic — discounts are customer-balance credits, never Stripe coupons.",
            "Every Stripe state change arrives through a signed webhook. Miss the webhook and the app's view of a subscription silently stops matching reality.",
            "Marketplace entitlements flow the other way. They come from AWS, and add-on charges are reported back as metered usage.",
            "Start in Stripe test mode, and forward events with the Stripe CLI before pointing anything real at the gateway.",
            "Validate Marketplace metering in dry-run first. Metering is off by default and writes real usage records once on.",
            "STRIPE_SECRET_KEY is a secret — provision it via a sealed secret or SSM, never commit it.",
            "Billing must be on (BILLING_ENABLED=true, the default) for any provider to serve plans."
          ]
        }
      ]
    },
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline Builder charges through a pluggable billing provider, selected by BILLING_PROVIDER:"
        },
        {
          "type": "table",
          "headers": [
            "BILLING_PROVIDER",
            "Use it for",
            "Charging model"
          ],
          "rows": [
            [
              "stub (default)",
              "Local dev / demos",
              "No real charges — subscriptions are created in-app with no external provider"
            ],
            [
              "stripe",
              "Direct SaaS billing you own",
              "Stripe Customers + Subscriptions; the app owns plans/prices and reconciles via webhooks"
            ],
            [
              "aws-marketplace",
              "Selling through AWS Marketplace",
              "Entitlements flow from AWS; add-ons report as metered usage (BatchMeterUsage)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "This page is the setup walkthrough for the two real providers. For what billing does once configured, see Billing Add-on Bundles, Billing Discounts, and the Environment Variables → Billing reference."
        },
        {
          "type": "note",
          "content": "One provider per deployment. BILLING_PROVIDER is global. Pick the one that matches how the deployment is sold."
        }
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "text",
          "content": "Stripe — the app pushes, Stripe confirms:"
        },
        {
          "type": "list",
          "items": [
            "The app creates a Stripe Customer per organization and a Subscription per plan, using Price objects you created in Stripe.",
            "Stripe handles the card, the invoice and the payment.",
            "Every state change — payment succeeded, subscription updated, cancelled — flows back through a signed webhook, which is what keeps the app's entitlements in step.",
            "Reductions never leave the app: discounts and combo savings are realized as customer-balance credits.",
            "A clawed-back promotion credit (a cancel, refund or dispute inside the clawback window) is taken back on both sides: the app's credit mirror, and the Stripe customer balance, as a positive balance transaction for the part of the grant still unused (min(grant, remaining credit)). The debit is queued in the same write that removes the grant and posted under a per-grant idempotency key; a debit Stripe refuses stays queued and the lifecycle reconciler re-posts it, counting billing_promotion_clawback_debit_failed_total on each failure.",
            "A first invoice.payment_succeeded that arrives before its subscription's local row is bound — an in-app create still saving the Stripe id, or a Checkout subscription whose customer.subscription.created has not provisioned yet — answers 500 so Stripe redelivers once the row exists. An invoice for a subscription that will never have a row is acknowledged and logged.",
            "When a deleted organization is finally purged (after its restore window, never at the soft delete), every subscription that is not already canceled — incomplete included — is cancelled in Stripe immediately, not at period end, with no proration credit and no final invoice (so no automatic refund; cancelling an incomplete subscription voids its open first invoice). A subscription whose cancel fails is kept, with its events, and the purge retries it. The admin billing page's Purge does the same."
          ]
        },
        {
          "type": "text",
          "content": "AWS Marketplace — AWS pushes, the app follows:"
        },
        {
          "type": "list",
          "items": [
            "A buyer subscribes on your SaaS listing; AWS redirects them to your Fulfillment (registration) URL with a resolvable token.",
            "The app calls ResolveCustomer to turn that token into the agreement's license ARN, which is bound to the purchaser's org when they sign in.",
            "Entitlement changes and cancellations arrive as EventBridge license events, forwarded through an SNS topic to a subscribed endpoint.",
            "Add-on charges go the other way, reported as metered usage via BatchMeterUsage once metering is enabled.",
            "Because Marketplace has no customer-balance primitive, credits realize by withholding metered usage — see Billing Discounts.",
            "An org purge cannot cancel a Marketplace agreement: the buyer owns it and the seller has no API to end it. The purge drops the app's rows; the agreement runs until the buyer cancels it in AWS."
          ]
        },
        {
          "type": "text",
          "content": "What the provider owns, and what this app deliberately does not"
        },
        {
          "type": "text",
          "content": "Four things a billing system usually carries are not in this codebase, each on purpose. They are listed because their absence looks like an omission from the inside, and a reviewer who does not find them tends to file them as gaps."
        },
        {
          "type": "list",
          "items": [
            "Tax and VAT are the provider's. There is no tax logic anywhere in api/billing, and there should not be: Stripe Tax computes and remits on the Stripe path, and AWS Marketplace is the merchant of record on the Marketplace path, so it handles tax, invoicing and remittance for the buyer. Adding a second calculation here would put the app in disagreement with whichever one is authoritative. To use Stripe Tax, configure it account-side and set BILLING_AUTOMATIC_TAX=true: the app sets automatic_tax on each subscriptions.create and Checkout Session call, because the Dashboard toggle reaches neither.",
            "One currency per deployment. BILLING_CURRENCY must match the Stripe account's currency — Stripe rejects a balance transaction whose currency differs from the customer's, and the credit mechanism every discount depends on is a balance transaction. Regional pricing therefore means a separate deployment, not a per-org currency field. Responses that carry an authored amount name its currency in a currency field (lower-case ISO 4217, e.g. usd): plans, bundles and combos, every priceBreakdown, discount and promotion records, the subscription, and the plan-change and crossover previews. The usage rollup's cost.currency is the same value upper-cased (USD).",
            "No trial period. The trialing status is handled wherever Stripe reports it, so a trial configured account-side will not break anything, but the app never requests one. The $0 Developer tier is the on-ramp instead: it is a real tier with real limits rather than a countdown, so nothing expires and no card is needed to start.",
            "No overage billing — the invoice is the price you agreed. Every cap is a hard refusal at the limit rather than a meter that keeps counting and bills the excess, so a busy period cannot produce a surprise invoice and the monthly figure is the one on the plan card. An account that reaches a ceiling adds the capacity it needs (a pack, a bundle or a tier step) as a deliberate, priced choice. Metered billing remains open as a product decision rather than a missing foundation: BatchMeterUsage on the Marketplace path, usage records on the Stripe path, and the quota service's per-period counters are all already in place."
          ]
        }
      ]
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "text",
          "content": "Each provider's walkthrough below is a numbered sequence — follow one, not both."
        },
        {
          "type": "list",
          "items": [
            "Stripe: select the provider, add the secret key, create Products and Prices and map them, register the webhook, test with the Stripe CLI, go live. Start at Stripe.",
            "AWS Marketplace: create the SaaS listing and dimensions, select the provider and product, point the Fulfillment URL at the app, wire the license events, grant IAM, map dimensions, enable metering in dry-run, verify. Start at AWS Marketplace."
          ]
        },
        {
          "type": "text",
          "content": "Both sections end with their own environment-variable table, and the Endpoints reference lists the routes involved."
        }
      ]
    },
    {
      "id": "paid-signups",
      "title": "Paid signups",
      "blocks": [
        {
          "type": "text",
          "content": "A customer who picks a paid plan at signup gets that subscription created by platform, which calls billing (POST /billing/subscriptions) after the account is created. The signup itself never waits for or depends on billing: if billing cannot answer, the org starts on the free developer tier and the subscription follows."
        },
        {
          "type": "list",
          "items": [
            "At signup platform tries up to BILLING_PROVISION_RETRY_ATTEMPTS times, with a linear backoff. If billing is unavailable, platform saves a pending marker on the org (the plan, when it first tried and how many attempts it has made).",
            "The billing-reconcile sweep retries every marked org, oldest first: once when platform starts and then every BILLING_RECONCILE_INTERVAL_MS. It runs on one replica at a time, under a leader lock, including its first run at startup.",
            "Every attempt for one signup sends the same Idempotency-Key, built from the org, the plan and the first attempt time. Billing keeps the answer to a key for 24 hours, so a retry of a create that already succeeded gets the original answer instead of making a second subscription. A retry that arrives while the first is still running gets 409 IDEMPOTENCY_IN_PROGRESS and is retried later."
          ]
        },
        {
          "type": "text",
          "content": "How platform treats billing's answer:"
        },
        {
          "type": "table",
          "headers": [
            "Billing answers",
            "What happens"
          ],
          "rows": [
            [
              "Created, or 409 DUPLICATE_ENTRY (already subscribed)",
              "Done: the marker is cleared."
            ],
            [
              "No answer, 408, 429, 5xx or 409 IDEMPOTENCY_IN_PROGRESS",
              "Kept and retried by the sweep."
            ],
            [
              "401 / 403",
              "Platform's service credential is wrong (configuration, never the org's fault). The marker is kept and retried; BillingAuthMisconfigured fires."
            ],
            [
              "404 (plan not found)",
              "Retried until BILLING_PLAN_NOT_FOUND_RETRY_MS (24 h) after the first attempt, since a new install's plan catalog may still be loading; then refused."
            ],
            [
              "Any other 4xx",
              "Refused: not retried."
            ]
          ]
        },
        {
          "type": "text",
          "content": "When billing refuses, the org stays on the free developer tier, and:"
        },
        {
          "type": "list",
          "items": [
            "the refusal is saved on the org;",
            "its owners and admins get an in-app and email notice (\"Your plan couldn't be set up\");",
            "Usage & billing shows them a choose a plan prompt until a subscription exists."
          ]
        },
        {
          "type": "text",
          "content": "BillingProvisionRefused fires, and BillingReconcileStuck fires when a signup has waited more than a day. See Paid-signup billing alerts."
        },
        {
          "type": "text",
          "content": "Never provisioned this way:"
        },
        {
          "type": "list",
          "items": [
            "the system org;",
            "team orgs, whose billing belongs to their root org;",
            "every org on an AWS Marketplace deployment (BILLING_PROVIDER=aws-marketplace), where the subscription comes from AWS."
          ]
        },
        {
          "type": "text",
          "content": "For these, platform logs that it skipped them and clears any marker without calling billing. Platform reads the same BILLING_PROVIDER variable as billing and will not start with a value it does not know."
        }
      ]
    },
    {
      "id": "stripe",
      "title": "Stripe",
      "blocks": [
        {
          "type": "text",
          "content": "Stripe billing is direct: the app creates a Stripe Customer per organization and a Subscription per plan, using Price objects you create in Stripe. The app owns the reduction logic (discounts are customer-balance credits, never Stripe coupons — see Billing Discounts); Stripe owns the card, the invoice, and the payment. All state changes flow back through a signed webhook."
        },
        {
          "type": "text",
          "content": "What you need"
        },
        {
          "type": "list",
          "items": [
            "A Stripe account (start in test mode).",
            "Your plan catalog decided (developer / pro / team / business / enterprise) — the app's plan ids, from Environment Variables → Billing."
          ]
        },
        {
          "type": "text",
          "content": "Step 1 — Select the provider"
        },
        {
          "type": "code",
          "content": "BILLING_ENABLED=true\nBILLING_PROVIDER=stripe",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Step 2 — Add your Stripe secret key"
        },
        {
          "type": "text",
          "content": "Stripe Dashboard → Developers → API keys → copy the Secret key (sk_test_… in test mode, sk_live_… in production):"
        },
        {
          "type": "code",
          "content": "STRIPE_SECRET_KEY=sk_test_xxxxxxxxxxxxxxxxxxxxxxxx",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "STRIPE_SECRET_KEY is a secret — provision it via a sealed secret / SSM, never commit it."
        },
        {
          "type": "text",
          "content": "Step 3 — Create Products & Prices in Stripe, then map them"
        },
        {
          "type": "text",
          "content": "In Stripe, create a Product + a recurring Price for every paid plan and every add-on you sell, one Price per interval (monthly and/or annual). The amount you set in Stripe must match the app's configured price (Stripe is what actually charges the card). Copy each Price id (price_…)."
        },
        {
          "type": "text",
          "content": "Then wire them all up with STRIPE_PRICE_MAP — a single JSON object whose keys are <id>_<interval> (<id> is a plan id or a bundle id) and whose values are Stripe Price ids. interval is monthly or annual."
        },
        {
          "type": "text",
          "content": "Plan prices (from the five tiers)"
        },
        {
          "type": "table",
          "headers": [
            "Plan id",
            "Monthly",
            "Annual",
            "Map keys"
          ],
          "rows": [
            [
              "developer",
              "Free",
              "Free",
              "— (nothing charged)"
            ],
            [
              "pro",
              "$39",
              "$390",
              "pro_monthly, pro_annual"
            ],
            [
              "team",
              "$79",
              "$790",
              "team_monthly, team_annual"
            ],
            [
              "business",
              "$249",
              "$2,490",
              "business_monthly, business_annual"
            ],
            [
              "enterprise",
              "$899",
              "$8,990",
              "enterprise_monthly, enterprise_annual"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The free developer tier needs no Price; the hidden unlimited tier is never sold. If a customer picks a plan/interval whose key is missing, subscription creation fails fast with No Stripe Price ID configured for plan \"…\" with interval \"…\" — so map every paid combination."
        },
        {
          "type": "note",
          "content": "Provisioning helper. Stripe Prices are immutable, so a fresh install (or any price change) needs new Price objects. Run STRIPE_SECRET_KEY=… node api/billing/scripts/provision-stripe-prices.mjs (from api/billing; add --dry-run to preview) — it reads the effective billing config, creates a Price per interval for every paid plan and every chargeable bundle (below), and prints the ready-to-paste STRIPE_PRICE_MAP JSON. Combos are customer-balance credits, not line items, so they need no Price."
        },
        {
          "type": "text",
          "content": "Add-on prices (from the existing bundles)"
        },
        {
          "type": "text",
          "content": "Add-ons are charged as extra subscription line items on the same subscription, so each sellable bundle also needs a Stripe Price per interval, keyed <bundleId>_<interval> in the same STRIPE_PRICE_MAP. Annual is about 10× monthly, then rounded up to a whole dollar, .49 or .99 like every other price — so it is $499.99 rather than $499.90. Create the Price at the exact figure below:"
        },
        {
          "type": "table",
          "headers": [
            "Bundle id",
            "Monthly",
            "Annual",
            "Map keys"
          ],
          "rows": [
            [
              "seat",
              "$49.99",
              "$499.99",
              "seat_monthly, seat_annual"
            ],
            [
              "pipeline_pack",
              "$29.99",
              "$299.99",
              "pipeline_pack_monthly, pipeline_pack_annual"
            ],
            [
              "plugin_pack",
              "$11.99",
              "$119.99",
              "plugin_pack_monthly, plugin_pack_annual"
            ],
            [
              "cpu_credits_pack",
              "$2.49",
              "$24.99",
              "cpu_credits_pack_monthly, cpu_credits_pack_annual"
            ],
            [
              "api_pack",
              "$11.99",
              "$119.99",
              "api_pack_monthly, api_pack_annual"
            ],
            [
              "automation_pack",
              "$11.99",
              "$119.99",
              "automation_pack_monthly, automation_pack_annual"
            ],
            [
              "ai_pack",
              "$11.99",
              "$119.99",
              "ai_pack_monthly, ai_pack_annual"
            ],
            [
              "storage_pack",
              "$19.99",
              "$199.99",
              "storage_pack_monthly, storage_pack_annual"
            ],
            [
              "listing_pack",
              "free",
              "free",
              "none needed — see below"
            ],
            [
              "retention_pack",
              "$15",
              "$150",
              "retention_pack_monthly, retention_pack_annual"
            ],
            [
              "dora_history_pack",
              "$30",
              "$300",
              "dora_history_pack_monthly, dora_history_pack_annual"
            ],
            [
              "advanced_reporting",
              "$30",
              "$300",
              "advanced_reporting_monthly, advanced_reporting_annual"
            ],
            [
              "team_usage_analytics",
              "$30",
              "$300",
              "team_usage_analytics_monthly, team_usage_analytics_annual"
            ],
            [
              "compliance_standard",
              "$29.99",
              "$299.99",
              "compliance_standard_monthly, compliance_standard_annual"
            ],
            [
              "compliance_advanced",
              "$99.99",
              "$999.99",
              "compliance_advanced_monthly, compliance_advanced_annual"
            ],
            [
              "stakeholder_reports",
              "$30",
              "$300",
              "stakeholder_reports_monthly, stakeholder_reports_annual"
            ],
            [
              "support_standard",
              "$19.99",
              "$199.99",
              "support_standard_monthly, support_standard_annual — per contact"
            ],
            [
              "support_priority",
              "$49.99",
              "$499.99",
              "support_priority_monthly, support_priority_annual — per contact"
            ],
            [
              "support_premium",
              "$99.99",
              "$999.99",
              "support_premium_monthly, support_premium_annual — per upgraded contact"
            ]
          ]
        },
        {
          "type": "text",
          "content": "listing_pack is granted at no charge, so it needs no Stripe Price and none is looked up for it."
        },
        {
          "type": "note",
          "content": "If a purchased bundle's <bundleId>_<interval> key is absent from the map, its line item is silently skipped — the customer gets the entitlement but is never charged for it. Map every bundle you enable (see BILLING_BUNDLES_ENABLED), only for the intervals you sell."
        },
        {
          "type": "note",
          "content": "automation_pack needs its own Prices (the automationCalls top-up): automation_pack_monthly / automation_pack_annual. Without them billing boots with a price_map_incomplete warning naming both keys, and an org that buys the pack is granted the capacity but never charged."
        },
        {
          "type": "text",
          "content": "Complete example (all paid plans + every add-on)"
        },
        {
          "type": "text",
          "content": "Copy-paste and replace each price_REPLACE with the real price_… id from your Stripe dashboard (or let the provisioning helper above emit the whole map). Provide it as a single line — it's expanded here only for readability. The free developer tier is intentionally absent (nothing is charged); the hidden unlimited tier is never sold."
        },
        {
          "type": "code",
          "content": "STRIPE_PRICE_MAP='{\n  \"pro_monthly\":\"price_REPLACE\",\"pro_annual\":\"price_REPLACE\",\n  \"team_monthly\":\"price_REPLACE\",\"team_annual\":\"price_REPLACE\",\n  \"business_monthly\":\"price_REPLACE\",\"business_annual\":\"price_REPLACE\",\n  \"enterprise_monthly\":\"price_REPLACE\",\"enterprise_annual\":\"price_REPLACE\",\n\n  \"seat_monthly\":\"price_REPLACE\",\"seat_annual\":\"price_REPLACE\",\n  \"pipeline_pack_monthly\":\"price_REPLACE\",\"pipeline_pack_annual\":\"price_REPLACE\",\n  \"plugin_pack_monthly\":\"price_REPLACE\",\"plugin_pack_annual\":\"price_REPLACE\",\n  \"cpu_credits_pack_monthly\":\"price_REPLACE\",\"cpu_credits_pack_annual\":\"price_REPLACE\",\n  \"api_pack_monthly\":\"price_REPLACE\",\"api_pack_annual\":\"price_REPLACE\",\n  \"automation_pack_monthly\":\"price_REPLACE\",\"automation_pack_annual\":\"price_REPLACE\",\n  \"ai_pack_monthly\":\"price_REPLACE\",\"ai_pack_annual\":\"price_REPLACE\",\n  \"storage_pack_monthly\":\"price_REPLACE\",\"storage_pack_annual\":\"price_REPLACE\",\n  \"retention_pack_monthly\":\"price_REPLACE\",\"retention_pack_annual\":\"price_REPLACE\",\n  \"support_standard_monthly\":\"price_REPLACE\",\"support_standard_annual\":\"price_REPLACE\",\n  \"support_priority_monthly\":\"price_REPLACE\",\"support_priority_annual\":\"price_REPLACE\",\n  \"support_premium_monthly\":\"price_REPLACE\",\"support_premium_annual\":\"price_REPLACE\",\n  \"dora_history_pack_monthly\":\"price_REPLACE\",\"dora_history_pack_annual\":\"price_REPLACE\",\n  \"advanced_reporting_monthly\":\"price_REPLACE\",\"advanced_reporting_annual\":\"price_REPLACE\",\n  \"team_usage_analytics_monthly\":\"price_REPLACE\",\"team_usage_analytics_annual\":\"price_REPLACE\",\n  \"compliance_standard_monthly\":\"price_REPLACE\",\"compliance_standard_annual\":\"price_REPLACE\",\n  \"compliance_advanced_monthly\":\"price_REPLACE\",\"compliance_advanced_annual\":\"price_REPLACE\",\n\"stakeholder_reports_monthly\":\"price_REPLACE\",\"stakeholder_reports_annual\":\"price_REPLACE\"\n}'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "That's the full set: 4 paid plans + 18 priced add-ons, each with a _monthly and _annual key (44 keys). Drop any interval you don't sell (e.g. omit the _annual keys for monthly-only pricing), and drop any add-on you haven't enabled via BILLING_BUNDLES_ENABLED — an unmapped bundle's line item is silently skipped (entitlement granted, never charged), so only omit what you deliberately don't bill."
        },
        {
          "type": "text",
          "content": "Combination discounts and volume tiers — do not create Stripe Prices for these"
        },
        {
          "type": "text",
          "content": "The combos and the volume ladders are applied by the platform as credit lines on the invoice projection, computed from the add-ons an org holds. They are not products, they have no STRIPE_PRICE_MAP key, and creating Stripe Prices for them would double-count. Defaults:"
        },
        {
          "type": "table",
          "headers": [
            "Combo id",
            "Members",
            "Combined monthly",
            "Combined annual"
          ],
          "rows": [
            [
              "analytics_suite",
              "advanced_reporting + team_usage_analytics + stakeholder_reports",
              "$63",
              "$630"
            ],
            [
              "team_growth",
              "seat + team_usage_analytics",
              "$195.99",
              "$1,959.99"
            ],
            [
              "compliance_suite",
              "compliance_standard + compliance_advanced",
              "$90.99",
              "$909.99"
            ],
            [
              "insights_bundle",
              "team_usage_analytics + stakeholder_reports",
              "$42",
              "$420"
            ],
            [
              "throughput_bundle",
              "plugin_pack + api_pack + ai_pack",
              "$25.99",
              "$259.99"
            ],
            [
              "scale_bundle",
              "api_pack + storage_pack",
              "$22.99",
              "$229.99"
            ],
            [
              "assured_delivery",
              "compliance_standard + support_standard (only with SUPPORT_ENABLED)",
              "$34.99",
              "$349.99"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The credit is the difference between the members' list basket and the combined price, so compliance_suite ($29.99 + $99.99 = $129.98 list → $90.99) credits $38.99/mo. Override with BILLING_COMBO_<ID>_MONTHLY / _ANNUAL (cents)."
        },
        {
          "type": "text",
          "content": "seat also carries a volume ladder — 10% off from 5 seats, 20% from 15, 30% from 40 — applied as a separate credit line. Override with BILLING_BUNDLE_SEAT_VOLUME_TIERS. The other stackable packs and the support levels carry ladders of their own (see Billing Add-on Bundles), realized the same way."
        },
        {
          "type": "text",
          "content": "On Marketplace these credits are realized through metered drawdown, which is why every sellable dimension needs a price in AWS_MARKETPLACE_DIMENSION_PRICE_MAP: an unpriced dimension cannot be valued, so it is reported in full and the discount is lost."
        },
        {
          "type": "text",
          "content": "Step 4 — Register the webhook"
        },
        {
          "type": "text",
          "content": "The app reconciles all subscription and payment state from Stripe webhooks. Through the nginx gateway (which maps /api/billing/* to the billing service's /billing/*) the endpoint is:"
        },
        {
          "type": "code",
          "content": "POST https://<your-public-host>/api/billing/stripe/webhook"
        },
        {
          "type": "text",
          "content": "Stripe Dashboard → Developers → Webhooks → Add endpoint → enter that URL, then select the events the app consumes (or all events):"
        },
        {
          "type": "table",
          "headers": [
            "Event",
            "Effect in Pipeline Builder"
          ],
          "rows": [
            [
              "customer.subscription.created",
              "Records the subscription + grants the tier. A duplicate checkout (the org already holds a subscription bound to another Stripe subscription) is canceled at once and its first paid invoice refunded in full (idempotent on the invoice id); a duplicate whose first invoice settles only after the cancel is refunded when its invoice.payment_succeeded arrives. A failed refund counts billing_duplicate_stripe_refund_failed_total and fires BillingDuplicateRefundFailing — refund that invoice by hand"
            ],
            [
              "customer.subscription.updated",
              "Re-syncs status, plan and billing period (status mapped internally; unpaid ⇒ canceled after grace)"
            ],
            [
              "customer.subscription.deleted",
              "Cancels the subscription, downgrades tier"
            ],
            [
              "invoice.payment_succeeded",
              "Marks paid / clears past-due. Its per-invoice effects (billing-ledger actuals, usage-credit draw-down, recurring promotion and discount re-grant, referral credit) always run and are idempotent per invoice / period; only the status and period changes are skipped when the event is older than one already applied, because Stripe delivers events unordered"
            ],
            [
              "invoice.payment_failed",
              "Moves to past-due (grace period applies). The first failure of a lapse posts one in-app notice naming the date access ends; GET /billing/subscriptions carries dunning: { firstFailedAt, downgradeAt, downgraded, downgradedAt? } while past-due"
            ],
            [
              "invoice.upcoming",
              "Drives renewal reminders + recurring-credit re-grant"
            ],
            [
              "charge.refunded",
              "Reverses the matching subscription and the invoice's billing-ledger row. A refund that arrives before its invoice has been ingested is banked and applied when the invoice lands, so the ledger reads the same in either order"
            ],
            [
              "charge.dispute.created",
              "Reverses on dispute: the invoice's billing-ledger row moves to disputed and a full reversal claws back recent promotion credits, each tagged with the dispute id. The dispute is re-read first, so a delivery processed after the dispute was already won reverses nothing"
            ],
            [
              "charge.dispute.closed",
              "A won dispute undoes that reversal: the ledger row returns to paid with the disputed amount restored (or to refunded, its refund still counted, if the charge was partly refunded before the dispute), and the promotion credit that dispute clawed back is re-granted through the normal budget-guarded grant, at most once per dispute id. A lost dispute (or a closed inquiry) changes nothing"
            ],
            [
              "invoice.voided / invoice.marked_uncollectible",
              "Reversal handling"
            ]
          ]
        },
        {
          "type": "text",
          "content": "This table is the dispatch map in api/billing/src/routes/stripe-webhook.ts (STRIPE_WEBHOOK_EVENTS); a test fails if the two disagree."
        },
        {
          "type": "text",
          "content": "The service keeps the subscription complete itself. At startup, and again once a day, billing (one pod, leader-locked) finds the endpoint and adds any handled event its enabled_events lacks. An endpoint on all events (*) is left alone, and the update is additive: events other consumers of the same endpoint rely on are kept. That is what makes a newly handled event (for example charge.dispute.closed) or a later Dashboard edit that drops one safe. Without it, Stripe would never send that event, and nothing would say so."
        },
        {
          "type": "list",
          "items": [
            "Which endpoint. It uses STRIPE_WEBHOOK_ENDPOINT_ID (we_…) if set. Otherwise it uses the endpoint whose URL is PLATFORM_BASE_URL + /api/billing/stripe/webhook (the gateway URL above), ignoring a trailing slash, and prefers an enabled endpoint when several share that URL. For any other URL, such as a proxy in front of the gateway, set the id. Only endpoints in the key's own Stripe world (test vs live) are considered.",
            "Key permission. STRIPE_SECRET_KEY needs write access to Webhook Endpoints. A standard secret key has it. A restricted key (rk_…) must be granted Webhook Endpoints: Write. Without it the check still runs and reports, but cannot fix anything.",
            "When it cannot fix it. Startup never fails because of this check. If the endpoint cannot be found, read or updated (missing permission, network, wrong id or URL), billing logs the missing event names and sets billing_stripe_webhook_events_missing to how many handled events are not confirmed on the endpoint. If the endpoint could not be read at all, that is every handled event. It is also every handled event when Stripe has disabled the endpoint (it does this after days of failed deliveries, leaving its event list intact): billing reports endpoint_disabled and never re-enables it itself. Fix the delivery failures, then re-enable the endpoint in the Dashboard. BillingStripeWebhookEventsMissing fires while the gauge is above 0. Read the stripe-webhook-reconcile log line for the event names and the reason. Then grant the permission, set STRIPE_WEBHOOK_ENDPOINT_ID, or add the events in the Dashboard. The next daily pass, or a restart, clears it."
          ]
        },
        {
          "type": "text",
          "content": "Copy the endpoint's Signing secret (whsec_…) into:"
        },
        {
          "type": "code",
          "content": "STRIPE_WEBHOOK_SECRET=whsec_xxxxxxxxxxxxxxxxxxxxxxxx",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The webhook route verifies every delivery against this secret over the raw request body and de-dupes redeliveries — so the URL must be publicly reachable through the nginx gateway, and STRIPE_WEBHOOK_SECRET must match the endpoint exactly or deliveries are rejected."
        },
        {
          "type": "text",
          "content": "Step 5 — Test locally with the Stripe CLI"
        },
        {
          "type": "code",
          "content": "stripe login\nstripe listen --forward-to https://localhost:8443/api/billing/stripe/webhook\nstripe trigger customer.subscription.created\nstripe trigger invoice.payment_succeeded",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Confirm the subscription appears (GET /billing/subscriptions for the org) and the tier is granted."
        },
        {
          "type": "text",
          "content": "Step 6 — Go live"
        },
        {
          "type": "text",
          "content": "Swap test → live everywhere: STRIPE_SECRET_KEY=sk_live_…, a live-mode webhook endpoint with its own STRIPE_WEBHOOK_SECRET, and live Price ids in STRIPE_PRICE_MAP. Test-mode and live-mode objects never interoperate."
        },
        {
          "type": "text",
          "content": "How the platform implements this"
        },
        {
          "type": "text",
          "content": "Unlike AWS Marketplace (where the customer subscribes on AWS and the platform reconciles), Stripe is driven entirely in-app and is wired end to end — there is no external redirect and no missing UI piece:"
        },
        {
          "type": "list",
          "items": [
            "Provider selection — getPaymentProvider() constructs the StripeProvider when BILLING_PROVIDER=stripe and throws at startup if STRIPE_SECRET_KEY is unset (STRIPE_SECRET_KEY is required when BILLING_PROVIDER=stripe), so a misconfigured deployment fails fast rather than silently running stubbed.",
            "Subscribe — a paid plan goes through hosted Checkout: POST /billing/subscriptions/checkout returns a Stripe Checkout url, and the local subscription and entitlements are provisioned by the customer.subscription.created webhook when it completes. The direct POST /billing/subscriptions runs createCustomer → createSubscription on the provider. Both need billing:manage, an MFA-grade admin session and the account root, and look up the Stripe Price from STRIPE_PRICE_MAP[<planId>_<interval>], failing fast if that key is missing.",
            "Add-ons — purchased bundles call the add-on routes, which invoke syncAddons; each bundle's Stripe Price comes from STRIPE_PRICE_MAP[<bundleId>_<interval>], applied as an extra subscription line item (a missing key is skipped — granted but not charged).",
            "Billing periods — Stripe owns the dates. The app is pinned to one Stripe API version (STRIPE_API_VERSION in the provider), and at that version the period lives on the subscription items, so that is where it is read from (on create, on every .updated, and by the late-webhook reconciler). A paid invoice moves the period to the one its recurring line bills for. Proration lines are skipped, and a proration-only or one-off invoice leaves the period alone. Each period carries the UTC day it is anchored on. Only periods no provider keeps (the stub provider, and a Marketplace entitlement with no expiry) are renewed by the app, on that anchor day clamped to the month's length, so an anchor of the 31st runs Jan 31 → Feb 28 → Mar 31.",
            "Reconciliation — all state changes come back through the webhook (service path POST /billing/stripe/webhook), which verifies each delivery with stripe.webhooks.constructEvent(rawBody, signature, STRIPE_WEBHOOK_SECRET), returns 503 if the secret is unset (so Stripe retries rather than the app processing unsigned payloads), and de-dupes redeliveries by event.id. The consumed event set is the table in Step 4."
          ]
        },
        {
          "type": "text",
          "content": "Net: enabling Stripe is purely configuration (BILLING_PROVIDER, the two secrets, and STRIPE_PRICE_MAP) — the subscribe UI, add-on flow, and webhook reconciliation already ship."
        },
        {
          "type": "text",
          "content": "Stripe environment variables"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "STRIPE_SECRET_KEY",
              "—",
              "Secret. Stripe API secret key (sk_test_… / sk_live_…). Required when BILLING_PROVIDER=stripe"
            ],
            [
              "STRIPE_WEBHOOK_SECRET",
              "—",
              "Secret. Signing secret (whsec_…) for the endpoint at POST /billing/stripe/webhook; every delivery is signature-verified against it"
            ],
            [
              "STRIPE_WEBHOOK_ENDPOINT_ID",
              "—",
              "Id (we_…) of the webhook endpoint whose events billing keeps complete. Unset = the endpoint registered at PLATFORM_BASE_URL/api/billing/stripe/webhook. See Step 4"
            ],
            [
              "STRIPE_PRICE_MAP",
              "{}",
              "JSON map of <id>_<interval> → Stripe Price id, where <id> is a plan id or a bundle id (e.g. {\"pro_monthly\":\"price_…\",\"seat_annual\":\"price_…\"}). A plan/interval absent here cannot be subscribed; a bundle absent here is granted but not charged"
            ],
            [
              "BILLING_CURRENCY",
              "usd",
              "ISO currency every amount is authored and billed in. Must match the Stripe account's currency"
            ],
            [
              "BILLING_AUTOMATIC_TAX",
              "false",
              "Hand tax calculation to Stripe Tax on both subscription paths (direct create and Checkout)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The whole Stripe block, ready to paste"
        },
        {
          "type": "text",
          "content": "Every variable Stripe needs, at its code default. Replace the two secrets and the 44 price_REPLACE ids; everything else can ship as-is."
        },
        {
          "type": "code",
          "content": "BILLING_ENABLED=true\nBILLING_PROVIDER=stripe\n\nSTRIPE_SECRET_KEY=sk_test_REPLACE\nSTRIPE_WEBHOOK_SECRET=whsec_REPLACE\nSTRIPE_WEBHOOK_ENDPOINT_ID=\nBILLING_CURRENCY=usd\nBILLING_AUTOMATIC_TAX=false\n\nSTRIPE_PRICE_MAP='{\"pro_monthly\":\"price_REPLACE\",\"pro_annual\":\"price_REPLACE\",\"team_monthly\":\"price_REPLACE\",\"team_annual\":\"price_REPLACE\",\"business_monthly\":\"price_REPLACE\",\"business_annual\":\"price_REPLACE\",\"enterprise_monthly\":\"price_REPLACE\",\"enterprise_annual\":\"price_REPLACE\",\"seat_monthly\":\"price_REPLACE\",\"seat_annual\":\"price_REPLACE\",\"pipeline_pack_monthly\":\"price_REPLACE\",\"pipeline_pack_annual\":\"price_REPLACE\",\"plugin_pack_monthly\":\"price_REPLACE\",\"plugin_pack_annual\":\"price_REPLACE\",\"cpu_credits_pack_monthly\":\"price_REPLACE\",\"cpu_credits_pack_annual\":\"price_REPLACE\",\"api_pack_monthly\":\"price_REPLACE\",\"api_pack_annual\":\"price_REPLACE\",\"automation_pack_monthly\":\"price_REPLACE\",\"automation_pack_annual\":\"price_REPLACE\",\"ai_pack_monthly\":\"price_REPLACE\",\"ai_pack_annual\":\"price_REPLACE\",\"storage_pack_monthly\":\"price_REPLACE\",\"storage_pack_annual\":\"price_REPLACE\",\"retention_pack_monthly\":\"price_REPLACE\",\"retention_pack_annual\":\"price_REPLACE\",\"dora_history_pack_monthly\":\"price_REPLACE\",\"dora_history_pack_annual\":\"price_REPLACE\",\"advanced_reporting_monthly\":\"price_REPLACE\",\"advanced_reporting_annual\":\"price_REPLACE\",\"team_usage_analytics_monthly\":\"price_REPLACE\",\"team_usage_analytics_annual\":\"price_REPLACE\",\"compliance_standard_monthly\":\"price_REPLACE\",\"compliance_standard_annual\":\"price_REPLACE\",\"compliance_advanced_monthly\":\"price_REPLACE\",\"compliance_advanced_annual\":\"price_REPLACE\",\"stakeholder_reports_monthly\":\"price_REPLACE\",\"stakeholder_reports_annual\":\"price_REPLACE\",\"support_standard_monthly\":\"price_REPLACE\",\"support_standard_annual\":\"price_REPLACE\",\"support_priority_monthly\":\"price_REPLACE\",\"support_priority_annual\":\"price_REPLACE\",\"support_premium_monthly\":\"price_REPLACE\",\"support_premium_annual\":\"price_REPLACE\"}'\n\nBILLING_DISCOUNTS_ENABLED=true\nBILLING_DISCOUNT_MAX_PERCENT=50\nBILLING_DISCOUNT_MAX_CENTS=2000000\nBILLING_PROMOTIONS_ENABLED=true\nPAYMENT_GRACE_PERIOD_DAYS=7\nRENEWAL_REMINDER_DAYS=7",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Stripe subscription statuses are mapped to internal statuses by a fixed table in the app (no env var); notably unpaid ⇒ canceled (Stripe sets unpaid only after the grace period), and unknown statuses fall back to incomplete."
        }
      ]
    },
    {
      "id": "aws-marketplace",
      "title": "AWS Marketplace",
      "blocks": [
        {
          "type": "text",
          "content": "Under AWS Marketplace the customer subscribes on AWS, not in-app. AWS owns the contract and the bill; Pipeline Builder resolves the customer on redirect, reads entitlements to set the tier, listens for license events (EventBridge) for lifecycle changes, and reports add-on consumption as metered usage. Self-service in-app bundle purchase is disabled — entitlements flow from AWS."
        },
        {
          "type": "text",
          "content": "What you need"
        },
        {
          "type": "list",
          "items": [
            "An AWS Marketplace seller account and a SaaS product listing.",
            "The billing service running with an AWS identity (task role) that can call the Marketplace APIs (Step 5)."
          ]
        },
        {
          "type": "text",
          "content": "Step 1 — Create the SaaS listing & dimensions"
        },
        {
          "type": "text",
          "content": "In the AWS Marketplace Management Portal, create the SaaS product and define its dimensions:"
        },
        {
          "type": "list",
          "items": [
            "Tier dimensions — one per sellable plan (map to pro / team / business / enterprise).",
            "Metered add-on dimensions — one per add-on you meter (seat pack, pipeline pack, retention pack, etc.)."
          ]
        },
        {
          "type": "text",
          "content": "Note the product code AWS assigns."
        },
        {
          "type": "text",
          "content": "Step 2 — Select the provider & product"
        },
        {
          "type": "code",
          "content": "BILLING_ENABLED=true\nBILLING_PROVIDER=aws-marketplace\nAWS_MARKETPLACE_PRODUCT_CODE=<your-product-code>\nAWS_MARKETPLACE_REGION=us-east-1        # defaults to AWS_REGION, else us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Step 3 — Point the Fulfillment (registration) URL at the app"
        },
        {
          "type": "text",
          "content": "Set the product's Fulfillment URL to the built-in fulfillment page:"
        },
        {
          "type": "code",
          "content": "https://<your-public-host>/marketplace/register"
        },
        {
          "type": "text",
          "content": "AWS POSTs the x-amzn-marketplace-token here as a form field after a customer subscribes. Because the AWS purchaser is not yet a Pipeline Builder user at this point, registration is two-phase:"
        },
        {
          "type": "list",
          "items": [
            "Resolve (server-side, from the fulfillment page) — the /marketplace/register page receives AWS's POST and calls the billing service's POST /billing/marketplace/resolve over the cluster network (BILLING_INTERNAL_URL); the gateway answers 404 for /api/billing/marketplace/resolve, because each call spends a per-account-throttled AWS ResolveCustomer. Resolve runs ResolveCustomer on the token → GetEntitlements to determine the entitled tier (a dimension with no map entry falls back to developer) → banks a short-lived, single-use registrationRef (30 min TTL). It does not create a subscription yet — there's no org to bind to. If the customer is already linked, it returns alreadyRegistered instead."
          ]
        },
        {
          "type": "text",
          "content": "POST /billing/marketplace/resolve Body: { \"token\": \"<x-amzn-marketplace-token>\" } → { registrationRef, planName } | { alreadyRegistered: true }"
        },
        {
          "type": "list",
          "items": [
            "Claim (authenticated) — once the purchaser signs up / signs in, POST /billing/marketplace/claim (billing:manage, MFA-grade admin session) binds the registrationRef to their organization, creating the subscription (keyed on the real orgId; the AWS customer key is stored only in metadata, never the AWS account id) and syncing the tier to quota."
          ]
        },
        {
          "type": "text",
          "content": "The customer key is the license ARN. AWS Concurrent Agreements let one buyer account hold several agreements for the same product, each with its own license, so ResolveCustomer returns a LicenseArn (and no CustomerIdentifier) and the subscription stores it as metadata.awsLicenseArn. Entitlements are read with the LICENSE_ARN filter, and usage is metered with LicenseArn + CustomerAWSAccountId and no ProductCode, as AWS requires. The buyer's account id is read from the license's entitlement at metering time and never stored. A license ARN embeds AWS License Manager's account, not the buyer's.  POST /billing/marketplace/claim Body: { \"registrationRef\": \"<ref>\" }"
        },
        {
          "type": "text",
          "content": "The /marketplace/register page handles both: it resolves the token, then either shows a \"Link to my organization\" button (if already signed in) or sends the purchaser through sign-up/sign-in — carrying the registrationRef so it's claimed automatically when they reach the dashboard. Guards: a registrationRef binds once (single-use), an AWS customer can't bind to two orgs (409), and an org that already has a subscription is rejected (409). Every refusal is decided before the registrationRef is spent, so a refused claim leaves it claimable — the purchaser can retry from another org (or after resolving the conflict) within the 30-minute window instead of starting over from AWS. The ref is consumed only once the claim is going to succeed; a concurrent claim that loses the race puts it back."
        },
        {
          "type": "text",
          "content": "Step 4 — Wire the license events"
        },
        {
          "type": "text",
          "content": "AWS sends the subscription lifecycle as EventBridge events (source: aws.agreement-marketplace) to the seller account's default event bus in us-east-1. Billing acts on two of them:"
        },
        {
          "type": "table",
          "headers": [
            "Event",
            "Billing does"
          ],
          "rows": [
            [
              "License Updated - Manufacturer",
              "Re-reads the license's entitlements and moves the plan (and cadence) to match, for a subscription that is active, trialing or past due (the same statuses registration binds a license in)"
            ],
            [
              "License Deprovisioned - Manufacturer",
              "Cancels the subscription and downgrades the org to developer"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Agreement events need no handler: each one is followed by a License event for the same purchase, and only License events name the license. A buyer who comes back accepts a new agreement, which issues a new license and goes through registration (Step 3) again."
        },
        {
          "type": "text",
          "content": "An EventBridge rule forwards those two events to an SNS topic you own, and the app's signature-verified webhook subscribes to that topic:"
        },
        {
          "type": "code",
          "content": "EventBridge rule (this product's license events) → SNS topic → POST https://<your-public-host>/api/billing/marketplace/sns"
        },
        {
          "type": "text",
          "content": "The webhook accepts messages from exactly one topic, AWS_MARKETPLACE_EVENTS_TOPIC_ARN. Unset, it rejects everything (fail-closed). It confirms the SNS SubscriptionConfirmation handshake, verifies every message signature, and drops an event whose detail.product.code is not AWS_MARKETPLACE_PRODUCT_CODE."
        },
        {
          "type": "text",
          "content": "On EKS this is automated. bin/setup.sh Phase 5 creates the rule and the topic, both named <cluster>-marketplace-events. The rule matches the two events for this product only (detail.product.code), and the topic policy lets only that rule publish. Phase 4 gives billing the topic's ARN, and Phase 10 subscribes the webhook once billing answers, reporting PASS/WARN for the confirmation. shutdown.sh deletes both."
        },
        {
          "type": "text",
          "content": "On other targets, wire it once by hand (same names, so the commands match the EKS behaviour):"
        },
        {
          "type": "code",
          "content": "REGION=us-east-1; NAME=pipeline-builder-marketplace-events; CODE=<product-code>\nTOPIC=$(aws sns create-topic --region $REGION --name $NAME --query TopicArn --output text)\nRULE=$(aws events put-rule --region $REGION --name $NAME --query RuleArn --output text \\\n  --event-pattern \"{\\\"source\\\":[\\\"aws.agreement-marketplace\\\"],\\\"detail-type\\\":[\\\"License Updated - Manufacturer\\\",\\\"License Deprovisioned - Manufacturer\\\"],\\\"detail\\\":{\\\"product\\\":{\\\"code\\\":[\\\"$CODE\\\"]}}}\")\naws sns set-topic-attributes --region $REGION --topic-arn $TOPIC --attribute-name Policy --attribute-value \\\n  \"{\\\"Version\\\":\\\"2012-10-17\\\",\\\"Statement\\\":[{\\\"Effect\\\":\\\"Allow\\\",\\\"Principal\\\":{\\\"Service\\\":\\\"events.amazonaws.com\\\"},\\\"Action\\\":\\\"sns:Publish\\\",\\\"Resource\\\":\\\"$TOPIC\\\",\\\"Condition\\\":{\\\"ArnEquals\\\":{\\\"aws:SourceArn\\\":\\\"$RULE\\\"}}}]}\"\naws events put-targets --region $REGION --rule $NAME --targets \"Id=billing-sns,Arn=$TOPIC\"\naws sns subscribe --region $REGION --topic-arn $TOPIC --protocol https \\\n  --notification-endpoint https://<your-public-host>/api/billing/marketplace/sns",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Step 5 — Grant IAM permissions — automated, nothing to do"
        },
        {
          "type": "text",
          "content": "Setting BILLING_PROVIDER=aws-marketplace in .env is enough: the deploy attaches the grant for you. On EKS bin/setup.sh creates the billing Pod Identity association and its policy; on EC2 CloudFormation attaches InstanceRoleMarketplacePolicy from template.yaml. Both are conditional on that one variable, so selecting the provider and deploying is the whole step."
        },
        {
          "type": "text",
          "content": "The policy it attaches, for reference — or if you deploy outside setup.sh:"
        },
        {
          "type": "code",
          "content": "{\n  \"Effect\": \"Allow\",\n  \"Action\": [\n    \"aws-marketplace:ResolveCustomer\",\n    \"aws-marketplace:GetEntitlements\",\n    \"aws-marketplace:BatchMeterUsage\"\n  ],\n  \"Resource\": \"*\"\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Resource: \"*\" is not laziness — the Marketplace Metering and Entitlement APIs do not support resource-level permissions. The bound is the action list: three read/meter calls, no subscribe or modify."
        },
        {
          "type": "text",
          "content": "Still yours to do outside EKS: wire the license events (Step 4)."
        },
        {
          "type": "text",
          "content": "Step 6 — Map dimensions"
        },
        {
          "type": "text",
          "content": "Three JSON maps connect AWS dimensions to the app's plans, add-ons, and prices:"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Maps",
            "Purpose"
          ],
          "rows": [
            [
              "AWS_MARKETPLACE_DIMENSION_MAP",
              "identity",
              "Marketplace tier dimension → local plan id",
              "Resolve the entitled tier from GetEntitlements"
            ],
            [
              "AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP",
              "mostly identity — see note",
              "Add-on bundle id → metered dimension key",
              "Which dimension each add-on reports under"
            ],
            [
              "AWS_MARKETPLACE_DIMENSION_PRICE_MAP",
              "{}",
              "Metered dimension → cents per unit per cycle (fractional cents to 6 decimal places, e.g. an hourly 6.847945)",
              "Drives credit drawdown; an unpriced dimension is reported in full"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Tier dimensions (from the four paid plans)"
        },
        {
          "type": "text",
          "content": "Create one AWS entitlement dimension per paid tier. The free developer tier needs no dimension — an entitlement that resolves to nothing falls back to developer. If you name the AWS dimensions to match the plan ids, the identity default applies and you can omit AWS_MARKETPLACE_DIMENSION_MAP entirely; the explicit map is shown for clarity:"
        },
        {
          "type": "table",
          "headers": [
            "Plan id",
            "Monthly (default)",
            "Suggested AWS dimension",
            "Needs a dimension?"
          ],
          "rows": [
            [
              "developer",
              "Free",
              "—",
              "No — the fallback tier"
            ],
            [
              "pro",
              "$39",
              "pro",
              "Yes"
            ],
            [
              "team",
              "$79",
              "team",
              "Yes"
            ],
            [
              "business",
              "$249",
              "business",
              "Yes"
            ],
            [
              "enterprise",
              "$899",
              "enterprise",
              "Yes"
            ]
          ]
        },
        {
          "type": "code",
          "content": "AWS_MARKETPLACE_DIMENSION_MAP='{\"pro\":\"pro\",\"team\":\"team\",\"business\":\"business\",\"enterprise\":\"enterprise\"}'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Add-on dimensions (from the existing bundles)"
        },
        {
          "type": "text",
          "content": "Create one metered AWS dimension per add-on you sell. Map each bundle id → its AWS dimension name, and give each dimension its per-unit list price (cents) so credit drawdown values a withheld unit correctly. The rows below use every add-on that ships today, at its default monthly price:"
        },
        {
          "type": "table",
          "headers": [
            "Bundle id",
            "AWS dimension",
            "List price (default)",
            "Available tiers"
          ],
          "rows": [
            [
              "seat",
              "Seat",
              "$49.99 (4999)",
              "team, business, enterprise"
            ],
            [
              "pipeline_pack",
              "PipelinePack",
              "$29.99 (2999)",
              "team, business, enterprise"
            ],
            [
              "plugin_pack",
              "PluginPack",
              "$11.99 (1199)",
              "pro, team, business, enterprise"
            ],
            [
              "cpu_credits_pack",
              "CpuCreditsPack",
              "$2.49 (249)",
              "pro, team, business, enterprise"
            ],
            [
              "api_pack",
              "ApiPack",
              "$11.99 (1199)",
              "pro, team, business, enterprise"
            ],
            [
              "automation_pack",
              "AutomationPack",
              "$11.99 (1199)",
              "pro, team, business, enterprise"
            ],
            [
              "ai_pack",
              "AiPack",
              "$11.99 (1199)",
              "pro, team, business, enterprise"
            ],
            [
              "storage_pack",
              "StoragePack",
              "$19.99 (1999)",
              "all"
            ],
            [
              "listing_pack",
              "ListingPack",
              "free (0)",
              "pro, team, business, enterprise (unlimited quantity)"
            ],
            [
              "retention_pack",
              "RetentionPack",
              "$15 (1500)",
              "all (max 7)"
            ],
            [
              "dora_history_pack",
              "DoraHistoryPack",
              "$30 (3000)",
              "all (max 1)"
            ],
            [
              "advanced_reporting",
              "AdvancedReporting",
              "$30 (3000)",
              "developer, pro, team"
            ],
            [
              "team_usage_analytics",
              "TeamUsageAnalytics",
              "$30 (3000)",
              "team, business"
            ],
            [
              "compliance_standard",
              "ComplianceStandard",
              "$29.99 (2999)",
              "developer, pro, team, business"
            ],
            [
              "compliance_advanced",
              "ComplianceAdvanced",
              "$99.99 (9999)",
              "developer, pro, team, business"
            ],
            [
              "stakeholder_reports",
              "StakeholderReports",
              "$30 (3000)",
              "pro, team, business"
            ],
            [
              "support_standard",
              "SupportStandard",
              "$19.99 (1999)",
              "all — per contact"
            ],
            [
              "support_priority",
              "SupportPriority",
              "$49.99 (4999)",
              "all — per contact"
            ],
            [
              "support_premium",
              "SupportPremium",
              "$99.99 (9999)",
              "all — per contact"
            ]
          ]
        },
        {
          "type": "code",
          "content": "AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP='{\"seat\":\"Seat\",\"pipeline_pack\":\"PipelinePack\",\"plugin_pack\":\"PluginPack\",\"cpu_credits_pack\":\"CpuCreditsPack\",\"api_pack\":\"ApiPack\",\"automation_pack\":\"AutomationPack\",\"ai_pack\":\"AiPack\",\"storage_pack\":\"StoragePack\",\"listing_pack\":\"ListingPack\",\"retention_pack\":\"RetentionPack\",\"dora_history_pack\":\"DoraHistoryPack\",\"advanced_reporting\":\"AdvancedReporting\",\"team_usage_analytics\":\"TeamUsageAnalytics\",\"compliance_standard\":\"ComplianceStandard\",\"compliance_advanced\":\"ComplianceAdvanced\",\"stakeholder_reports\":\"StakeholderReports\",\"support_standard\":\"SupportStandard\",\"support_priority\":\"SupportPriority\",\"support_premium\":\"SupportPremium\"}'\n\nAWS_MARKETPLACE_DIMENSION_PRICE_MAP='{\"Seat\":4999,\"PipelinePack\":2999,\"PluginPack\":1199,\"CpuCreditsPack\":249,\"ApiPack\":1199,\"AutomationPack\":1199,\"AiPack\":1199,\"StoragePack\":1999,\"ListingPack\":0,\"RetentionPack\":1500,\"DoraHistoryPack\":3000,\"AdvancedReporting\":3000,\"TeamUsageAnalytics\":3000,\"ComplianceStandard\":2999,\"ComplianceAdvanced\":9999,\"StakeholderReports\":3000,\"SupportStandard\":1999,\"SupportPriority\":4999,\"SupportPremium\":9999}'",
          "language": "bash"
        },
        {
          "type": "note",
          "content": "The built-in default is not pure identity. With AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP unset, every bundle maps to a dimension named exactly like its id except retention_pack → RetentionPack and dora_history_pack → DoraHistoryPack. The default covers every sellable bundle, and a test (billing-config.test.ts) fails if a new add-on is ever added without one — a bundle missing from the map is granted and then never metered, i.e. given away. The block above still sets the map explicitly, because the identity names are rarely what a real listing's dimensions are called."
        },
        {
          "type": "text",
          "content": "Register an AutomationPack metered dimension (or whatever name your AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP maps automation_pack to — the built-in default is the identity name automation_pack) on the listing before selling it: a pack whose dimension the listing does not have is granted and its usage report is rejected by AWS, so it is never billed."
        },
        {
          "type": "text",
          "content": "Only list the add-ons you actually sell on Marketplace — a bundle with no dimension mapping isn't metered, and a dimension with no price in AWS_MARKETPLACE_DIMENSION_PRICE_MAP is reported in full (never drawn against for credit). Tier availability (the \"Available tiers\" column) is enforced separately by BILLING_BUNDLE_<ID>_TIERS."
        },
        {
          "type": "text",
          "content": "The price-map values are cents per metered unit per metering cycle (cycle = BILLING_METERING_INTERVAL_MS). The prices above are the monthly list defaults; if your metering cadence isn't monthly, scale each value to the cycle. Either way, mirror your AWS listing's dimension prices exactly — a wrong value directly mis-draws credit."
        },
        {
          "type": "text",
          "content": "Hourly listings use fractional cents. With the recommended 1-hour cadence, a Marketplace metered rate is the monthly price ÷ 730, which AWS stores to 8 decimal places of a dollar — a $49.99/month seat is listed at $0.06847945/hour. Put that rate × 100 in the map: \"Seat\":6.847945. Up to 6 decimal places of a cent are accepted and handled exactly: the drawdown runs in integer micro-cents, debits whole cents from the credit balance, and carries the sub-cent rest to the next cycle (metadata.drawdownResidueMicroCents on the subscription), so nothing is rounded away in either direction. A 0 marks a free dimension (never drawn against, not reported as malformed). A value with a 7th decimal, a string, or a negative number is refused and named in the billing startup warning; if no dimension is usable, BillingProviderConfigIncomplete{reason=\"dimension_price_map_empty\"} fires."
        },
        {
          "type": "text",
          "content": "To read the listing's rates (dollars; multiply by 100 for the map):"
        },
        {
          "type": "code",
          "content": "aws marketplace-catalog describe-entity --catalog AWSMarketplace --entity-id <offer-id> \\\n  --query 'DetailsDocument.Terms[?Type==`UsageBasedPricingTerm`].RateCards[0].RateCard[]'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Step 7 — Enable metering (validate in dry-run first)"
        },
        {
          "type": "text",
          "content": "Add-on charges and usage-credit realization run on the metering cycle. Turn it on, but shadow it first:"
        },
        {
          "type": "code",
          "content": "BILLING_METERING_ENABLED=true\nBILLING_METERING_INTERVAL_MS=3600000        # 1h; AWS BatchMeterUsage dedupes by (customer, dimension, hour)\nBILLING_METERING_DRAWDOWN_DRYRUN=true        # compute + log intended withholding, report FULL quantities, touch nothing",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Watch the logs for a cycle or two, confirm the intended dimensions/quantities match your listing, then set BILLING_METERING_DRAWDOWN_DRYRUN=false to go live."
        },
        {
          "type": "note",
          "content": "Metering is default-off, and usage-credit discounts on Marketplace require both BILLING_DISCOUNTS_ENABLED and BILLING_METERING_ENABLED — a credit would otherwise bank but never reduce the AWS bill, so it's rejected. See Billing Discounts → AWS Marketplace."
        },
        {
          "type": "text",
          "content": "Step 8 — Verify"
        },
        {
          "type": "list",
          "items": [
            "Subscribe a test customer on the listing → land on the fulfillment URL → confirm the subscription is created (GET /billing/marketplace/entitlements).",
            "Change the test agreement (or cancel it) and confirm the license event updates (or cancels) the subscription.",
            "With dry-run on, confirm the metering cycle logs the expected BatchMeterUsage dimensions before going live."
          ]
        },
        {
          "type": "text",
          "content": "AWS Marketplace environment variables"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "AWS_MARKETPLACE_PRODUCT_CODE",
              "—",
              "The Marketplace product code"
            ],
            [
              "AWS_MARKETPLACE_REGION",
              "AWS_REGION or us-east-1",
              "Region for the Metering/Entitlement clients"
            ],
            [
              "AWS_MARKETPLACE_EVENTS_TOPIC_ARN",
              "— (set by the EKS deploy)",
              "The SNS topic the EventBridge rule forwards license events to — the only topic the webhook accepts. Unset rejects every lifecycle event"
            ],
            [
              "AWS_MARKETPLACE_DIMENSION_MAP",
              "identity",
              "JSON map of Marketplace tier dimension → local plan id"
            ],
            [
              "AWS_MARKETPLACE_BUNDLE_DIMENSION_MAP",
              "mostly identity",
              "JSON map of add-on bundle id → metered dimension key. The default names each dimension after its bundle id EXCEPT retention_pack → RetentionPack and dora_history_pack → DoraHistoryPack"
            ],
            [
              "AWS_MARKETPLACE_DIMENSION_PRICE_MAP",
              "{}",
              "JSON map of metered dimension → local list price in cents per metered unit per cycle"
            ],
            [
              "BILLING_METERING_ENABLED",
              "false",
              "Run the metering cycle (report add-on usage + realize credits). Off = no metering, and Marketplace credits are rejected"
            ],
            [
              "BILLING_METERING_INTERVAL_MS",
              "3600000",
              "Metering cycle cadence (1 hour)"
            ],
            [
              "BILLING_METERING_DRAWDOWN_DRYRUN",
              "false",
              "Shadow mode — compute + log intended withholding but report full quantities and leave balances untouched"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The whole AWS Marketplace block, ready to paste"
        },
        {
          "type": "text",
          "content": "Every variable the provider needs, at its code default. Replace the product code (and, outside EKS, the events topic ARN); the dimension names below must match what you registered on the listing."
        },
        {
          "type": "code",
          "content": "BILLING_ENABLED=true\nBILLING_PROVIDER=aws-marketplace\n\nAWS_MARKETPLACE_PRODUCT_CODE=REPLACE\nAWS_MARKETPLACE_REGION=us-east-1\nAWS_MARKETPLACE_EVENTS_TOPIC_ARN=\n\nAWS_MARKETPLACE_DIMENSION_MAP='{\"pro\":\"pro\",\"team\":\"team\",\"business\":\"business\",\"enterprise\":\"enterprise\"}'\n\nAWS_MARKETPLACE_BUNDLE_DIMENSION_MAP='{\"seat\":\"Seat\",\"pipeline_pack\":\"PipelinePack\",\"plugin_pack\":\"PluginPack\",\"cpu_credits_pack\":\"CpuCreditsPack\",\"api_pack\":\"ApiPack\",\"automation_pack\":\"AutomationPack\",\"ai_pack\":\"AiPack\",\"storage_pack\":\"StoragePack\",\"listing_pack\":\"ListingPack\",\"retention_pack\":\"RetentionPack\",\"dora_history_pack\":\"DoraHistoryPack\",\"advanced_reporting\":\"AdvancedReporting\",\"team_usage_analytics\":\"TeamUsageAnalytics\",\"compliance_standard\":\"ComplianceStandard\",\"compliance_advanced\":\"ComplianceAdvanced\",\"stakeholder_reports\":\"StakeholderReports\",\"support_standard\":\"SupportStandard\",\"support_priority\":\"SupportPriority\",\"support_premium\":\"SupportPremium\"}'\n\nAWS_MARKETPLACE_DIMENSION_PRICE_MAP='{\"Seat\":4999,\"PipelinePack\":2999,\"PluginPack\":1199,\"CpuCreditsPack\":249,\"ApiPack\":1199,\"AutomationPack\":1199,\"AiPack\":1199,\"StoragePack\":1999,\"ListingPack\":0,\"RetentionPack\":1500,\"DoraHistoryPack\":3000,\"AdvancedReporting\":3000,\"TeamUsageAnalytics\":3000,\"ComplianceStandard\":2999,\"ComplianceAdvanced\":9999,\"StakeholderReports\":3000,\"SupportStandard\":1999,\"SupportPriority\":4999,\"SupportPremium\":9999}'\n\nBILLING_METERING_ENABLED=false\nBILLING_METERING_INTERVAL_MS=3600000\nBILLING_METERING_DRAWDOWN_DRYRUN=true\n\nBILLING_DISCOUNTS_ENABLED=true\nBILLING_PROMOTIONS_ENABLED=true\nPAYMENT_GRACE_PERIOD_DAYS=7\nRENEWAL_REMINDER_DAYS=7",
          "language": "bash"
        }
      ]
    },
    {
      "id": "endpoints-reference",
      "title": "Endpoints reference",
      "blocks": [
        {
          "type": "text",
          "content": "Paths are the billing service's; through the gateway each is reached under /api (/api/billing/...)."
        },
        {
          "type": "table",
          "headers": [
            "Endpoint",
            "Auth",
            "Provider",
            "Purpose"
          ],
          "rows": [
            [
              "POST /billing/stripe/webhook",
              "Signature",
              "Stripe",
              "Receives + verifies Stripe events (raw body)"
            ],
            [
              "POST /billing/marketplace/resolve",
              "None — cluster-internal only (the gateway 404s it; the fulfillment page calls it server-side)",
              "Marketplace",
              "Exchange a registration token for a single-use registrationRef (banks a pending registration; no subscription yet)"
            ],
            [
              "POST /billing/marketplace/claim",
              "Auth (billing:manage, MFA-grade admin)",
              "Marketplace",
              "Bind a registrationRef to the caller's org and create the subscription"
            ],
            [
              "POST /billing/marketplace/sns",
              "SNS signature + topic",
              "Marketplace",
              "License events (EventBridge → SNS): entitlement changes and cancellations"
            ],
            [
              "GET /billing/marketplace/entitlements",
              "Auth (billing:read)",
              "Marketplace",
              "Current entitlements and plan for the account ({ entitlements, currentPlanId }; the license ARN stays server-side)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The frontend fulfillment page lives at /marketplace/register (set this as the AWS Fulfillment URL)."
        }
      ]
    },
    {
      "id": "related",
      "title": "Related",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Environment Variables → Billing — every billing variable, including plan pricing",
            "Billing Add-on Bundles — stackable add-ons (metered on Marketplace)",
            "Billing Discounts — usage credits; Stripe in-app vs. Marketplace withholding"
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/billing-providers.md"
};
