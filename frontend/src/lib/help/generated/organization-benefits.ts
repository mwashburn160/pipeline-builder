// GENERATED FROM docs/organization-benefits.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: b6776b30169c71da3bf73aef8dfe7f608acd676da74c17f274cc51b43470c1b3
// SPDX-License-Identifier: Apache-2.0
import { Building2 } from 'lucide-react';
import type { HelpTopic } from '../types';

export const organizationBenefitsTopic: HelpTopic = {
  "icon": Building2,
  "id": "organization-benefits",
  "title": "Organization Benefits",
  "description": "How Pipeline Builder transforms CI/CD for engineering organizations",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Why Pipeline Builder exists, and what an engineering organization gets from it."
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
            "Developers ship pipelines without AWS expertise. Five interfaces — dashboard, AI prompt, CLI, REST API, CDK construct — all produce the same native AWS resources.",
            "Security is enforced at the gate, not discovered in audit. Compliance rules block creation at error or critical severity, so scanning is mandatory rather than opt-in.",
            "Zero vendor lock-in. Pipelines deploy as native CodePipeline + CodeBuild in your AWS account. Stop using Pipeline Builder tomorrow and every deployed pipeline keeps running.",
            "118 pre-built plugins across 10 categories, so no team maintains its own build images.",
            "The organization is the tenancy boundary. Teams nest one level under it, share one account, and pool their quotas at the root.",
            "The pooled cap is the only cap. A team's own limits are unlimited by design, so enforcement reads the root's cap — and briefly refuses rather than waving requests through unmetered if it can't resolve.",
            "Service accounts take no seat. They are machine principals with their own token-exchange budget, so automation is bounded on its own allowance rather than the people's."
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
          "content": "This page is written for engineering leaders, platform teams and developers evaluating or adopting the platform. It covers the CI/CD problems it targets, the six ways it addresses them, and the organization → team → billing model that ties tenancy, quota pooling and subscription tiers together."
        },
        {
          "type": "text",
          "content": "If you want the full caps model rather than the rationale, skip to Organizations, Teams & Billing. If you want to see it working, Getting started is three commands."
        }
      ]
    },
    {
      "id": "the-problem",
      "title": "The problem",
      "blocks": [
        {
          "type": "text",
          "content": "Most organizations struggle with the same CI/CD challenges as they scale:"
        },
        {
          "type": "list",
          "items": [
            "Every team builds pipelines differently. No consistency in testing, scanning or deployment patterns. Knowledge is siloed — when someone leaves, their pipeline becomes unmaintainable.",
            "Security is opt-in. Teams skip vulnerability scanning because it's hard to configure. There's no enforcement mechanism until something breaks in production.",
            "AWS expertise is a bottleneck. Setting up CodePipeline, CodeBuild, IAM roles and Docker images requires deep AWS knowledge. Most developers don't have it and shouldn't need it.",
            "No visibility across teams. Leadership can't answer basic questions: How many pipelines do we have? What's the failure rate? Which teams have security scanning? What does CI/CD cost per team?",
            "Vendor lock-in. Third-party CI/CD platforms own the execution environment. Migrating away means rebuilding everything."
          ]
        }
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "text",
          "content": "Six mechanisms, each aimed at one of those problems."
        },
        {
          "type": "text",
          "content": "1. Self-service pipeline creation"
        },
        {
          "type": "text",
          "content": "Developers create production-ready pipelines without writing CDK, CloudFormation or buildspec files."
        },
        {
          "type": "table",
          "headers": [
            "Interface",
            "Use case"
          ],
          "rows": [
            [
              "Dashboard",
              "Visual builder — select plugins, configure stages, deploy"
            ],
            [
              "AI prompt",
              "Paste a Git URL, get a complete pipeline generated from repo analysis"
            ],
            [
              "CLI",
              "pipeline-manager pipeline create for scripted workflows"
            ],
            [
              "REST API",
              "Programmatic control for platform teams"
            ],
            [
              "CDK construct",
              "PipelineBuilder for infrastructure-as-code"
            ]
          ]
        },
        {
          "type": "text",
          "content": "A Java team gets build, test, lint, security scan and deploy stages in minutes — not days."
        },
        {
          "type": "text",
          "content": "2. Shared plugin catalog"
        },
        {
          "type": "text",
          "content": "118 pre-built, containerized plugins covering the full CI/CD lifecycle:"
        },
        {
          "type": "table",
          "headers": [
            "Category",
            "What it covers"
          ],
          "rows": [
            [
              "Language (11)",
              "Java (Corretto/Oracle), Python, Node.js, Go, Rust, .NET, C++, PHP, Ruby"
            ],
            [
              "Security (34)",
              "Snyk, SonarCloud, Trivy, Semgrep, Veracode, Checkmarx, Fortify"
            ],
            [
              "Quality (17)",
              "ESLint, Prettier, Checkstyle, Clippy, Ruff, ShellCheck"
            ],
            [
              "Testing (14)",
              "Jest, Pytest, Cypress, Playwright, k6, Postman, Artillery"
            ],
            [
              "Artifact (16)",
              "Docker, ECR, GHCR, npm, PyPI, Maven, NuGet, Cargo"
            ],
            [
              "Deploy (13)",
              "Terraform, CloudFormation, Kubernetes, Helm, Pulumi, ECS, Lambda"
            ],
            [
              "Notification (5)",
              "Slack, Microsoft Teams, email, PagerDuty, GitHub status"
            ],
            [
              "Infrastructure (5)",
              "CDK synth, S3 cache, manual approval, shell"
            ],
            [
              "Monitoring (3)",
              "Datadog, New Relic, Sentry"
            ],
            [
              "AI (1)",
              "Multi-provider Dockerfile generation"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Every plugin is versioned, tested and shared across the organization. Teams use the same tools instead of maintaining their own Docker images and build scripts."
        },
        {
          "type": "text",
          "content": "3. Compliance enforcement"
        },
        {
          "type": "text",
          "content": "The compliance engine validates every pipeline and plugin before creation, not after deployment."
        },
        {
          "type": "text",
          "content": "How it works:"
        },
        {
          "type": "list",
          "items": [
            "Platform teams define rules — \"all pipelines must include a security scan stage\", \"plugins must not use privileged containers\", \"pipeline timeout must not exceed 60 minutes\".",
            "Rules evaluate against 18 operators: equality, contains, regex, numeric comparison, set membership, existence checks, not-empty, array and string length.",
            "Rules can combine multiple conditions (all / any mode), and specific plugins or pipelines can be granted scoped exemptions with an audit trail.",
            "Violations at error or critical severity block creation (HTTP 403).",
            "Violations at warning severity log and allow."
          ]
        },
        {
          "type": "text",
          "content": "What that means for the organization:"
        },
        {
          "type": "list",
          "items": [
            "Security scanning is mandatory, not optional.",
            "Compliance is enforced at the gate, not discovered in audit.",
            "Platform teams set policy once — every team follows it automatically.",
            "The audit trail captures every compliance decision."
          ]
        },
        {
          "type": "text",
          "content": "4. Multi-team isolation"
        },
        {
          "type": "text",
          "content": "Every resource is scoped to an organization with role-based access control:"
        },
        {
          "type": "table",
          "headers": [
            "Resource",
            "Isolation"
          ],
          "rows": [
            [
              "Pipelines",
              "Scoped to (project, organization, orgId)"
            ],
            [
              "Plugins",
              "Scoped by orgId + visibility (private/org/public)"
            ],
            [
              "Secrets",
              "AWS Secrets Manager path: {prefix}/{orgId}/{secretName}"
            ],
            [
              "Quotas",
              "Per-org limits on plugins, pipelines, API calls, AI calls, storage, and more"
            ],
            [
              "Compliance",
              "Per-org rules and policies"
            ],
            [
              "Billing",
              "Per-org subscription tiers and usage tracking"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Teams can't see or modify each other's resources. Public plugins are shared; private plugins are org-only. Organizations can also nest teams that share one account and pool their quotas — see Organizations, Teams & Billing."
        },
        {
          "type": "text",
          "content": "5. Zero vendor lock-in"
        },
        {
          "type": "text",
          "content": "Pipelines deploy as native AWS CodePipeline + CodeBuild in the customer's own AWS account."
        },
        {
          "type": "list",
          "items": [
            "No proprietary build runtime: every build runs on CodeBuild.",
            "No SaaS dependency at execution time.",
            "If the organization stops using Pipeline Builder, every deployed pipeline keeps running.",
            "Standard CloudFormation stacks, manageable with normal AWS tools.",
            "The optional account connector (pipeline-manager infra setup-account) is one small stack in the account: it lets the platform deploy pipelines there, read private repositories and report CodePipeline events. It never runs builds, and pipelines don't need it to keep running.",
            "EventBridge events flow to the organization's own monitoring."
          ]
        },
        {
          "type": "text",
          "content": "6. Execution analytics"
        },
        {
          "type": "text",
          "content": "EventBridge captures every CodePipeline and CodeBuild state change. Reports include:"
        },
        {
          "type": "list",
          "items": [
            "Execution counts and success rates per team and project.",
            "Duration statistics — average, min, max and p95 per pipeline.",
            "Stage failure heatmaps: which stages fail most across the org.",
            "Error categorization, grouping failures by message to surface recurring causes.",
            "Plugin build success rates and durations across the catalog."
          ]
        }
      ]
    },
    {
      "id": "getting-started",
      "title": "Getting started",
      "blocks": [
        {
          "type": "code",
          "content": "git clone <repo-url> pipeline-builder && cd pipeline-builder\npnpm install && pnpm build\ncd deploy/local/docker && chmod +x bin/setup.sh && ./bin/setup.sh",
          "language": "bash"
        },
        {
          "type": "list",
          "items": [
            "Clone and build the repo.",
            "Bring up the local stack with the docker target's setup.sh.",
            "Open https://localhost:8443 — register, create an org, and start building pipelines."
          ]
        },
        {
          "type": "text",
          "content": "For a real deployment rather than an evaluation, see AWS Deployment; for the full first-admin flow, Onboarding."
        }
      ]
    },
    {
      "id": "organizations-teams-billing",
      "title": "Organizations, Teams & Billing",
      "blocks": [
        {
          "type": "text",
          "content": "Every resource lives inside an organization, organizations can optionally nest teams, and each account carries a billing subscription that sets its caps. The three work together: the organization is the boundary, teams share a boundary's resources under one account, and billing decides how much that account can do."
        },
        {
          "type": "text",
          "content": "Organizations"
        },
        {
          "type": "text",
          "content": "An organization is a self-contained, isolated workspace — your company, a business unit, or a single squad. It is the tenancy boundary: every pipeline, plugin, compliance rule, quota, secret, subscription and analytics record belongs to exactly one organization, and organizations cannot see or modify each other's resources. A user can belong to several organizations and acts within one at a time, switching with the org switcher."
        },
        {
          "type": "text",
          "content": "Roles (RBAC), enforced at the API layer:"
        },
        {
          "type": "table",
          "headers": [
            "Built-in Role (seeded permission bundle)",
            "What its permissions cover"
          ],
          "rows": [
            [
              "Admin",
              "Every org-assignable permission — plugins, pipelines, compliance rules, quotas, Roles; invite and manage members"
            ],
            [
              "Member",
              "Create and manage their own pipelines and plugins"
            ],
            [
              "Pipeline Automation / Pipeline Registration",
              "Machine Roles for the service accounts pipeline-manager infra store-token provisions; no admin over the org"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The org creator joins as the membership owner (exactly one per org) and holds the Admin and Member Roles."
        },
        {
          "type": "text",
          "content": "The coarse owner / admin / member label on a membership is for display and ownership transfer only — it grants nothing. Permissions come only from the Roles assigned to a user (Permissions)."
        },
        {
          "type": "text",
          "content": "Access is granted through Roles, each a named set of fine-grained resource:action permissions. A user's effective permissions are the union of the Roles assigned to them; there is no separate role-based baseline. New orgs seed default Roles (Admin, Member and the two machine Roles); the system org also gets Super Admin and its job Roles; a platform Super Admin implicitly holds every permission. Admins with roles:manage can author custom Roles, bounded by their own permissions — a permission ceiling."
        },
        {
          "type": "text",
          "content": "Scoped to the org: pipelines (by project + orgId), plugins (by orgId + the visibility ladder: private / org / public), compliance rules and exemptions, quotas and seats, secrets (pipeline-builder/{orgId}/{secretName}), the billing subscription, and execution analytics."
        },
        {
          "type": "text",
          "content": "The shared system organization publishes a recommended plugin catalog and compliance-rule catalog that any organization can pull from or subscribe to — a common baseline without giving up isolation."
        },
        {
          "type": "text",
          "content": "Membership is per-organization. Inviting a user into one org grants no access to another."
        },
        {
          "type": "text",
          "content": "Teams"
        },
        {
          "type": "text",
          "content": "A team is an organization nested one level under a parent (root) organization. Nesting is opt-in: by default every organization is a flat, top-level root with no teams. A team is a full organization — its own members, roles and secrets — but it shares its parent's account, so the parent can govern it and quotas, billing, visibility, compliance and analytics roll across the parent ↔ team relationship."
        },
        {
          "type": "list",
          "items": [
            "One level deep, and tier-gated. Teams can't have sub-teams. A parent can only nest teams on the Team, Business or Enterprise tier (or Unlimited when billing is off).",
            "One shared account. A team inherits the parent's tier and feature entitlements, and its own quotas are set to unlimited so that only the root's pooled caps bind — the whole subtree draws from one shared pool rather than each team carrying separate limits.",
            "Effective RBAC. A parent-org admin/owner administers its teams (manage members, rules, quotas) without a separate membership; team-local roles still apply within each team. Members get no implied authority over sibling or parent orgs.",
            "Inherited plugin visibility. A team sees its parent's private plugins in addition to its own and the public catalog.",
            "Compliance propagation. A parent rule marked apply to child teams is enforced on every team in the subtree, on both live validation and scheduled scans.",
            "Pooled quotas and seats. Count quotas (plugins, pipelines, …) sum each team's usage against the root's cap; seats are counted as distinct active members plus pending invites across the whole subtree and checked at invite time. Registry storage is measured live across the subtree.",
            "The pooled cap is the only cap. Because a team's own limits are unlimited by design, the root's cap is what enforcement reads — so if it cannot be resolved for a moment, a team's requests are briefly refused (\"quota is temporarily unenforceable, retry shortly\") rather than waved through unmetered. The last-known cap covers a short blip, so this is rare and self-healing.",
            "Moves are serialized. Reparenting an organization re-checks the whole structure inside its transaction and only commits against the parent it read, so two administrators moving organizations at the same time can never interleave into a cycle; the later one is asked to reload and retry.",
            "Service accounts take no seat. An org's service accounts are machine principals, not members — they create no membership row, so however many an org runs, the seat count is unchanged. Each carries its own per-period token-exchange budget instead, so automation is bounded on its own allowance rather than the people's.",
            "Rolled-up analytics. A parent admin can include child-team execution data in reports.",
            "Safe downgrades. Downgrading a root that has teams to a tier that forbids teams (Developer/Pro) is blocked until the teams are resolved, so a tier change can't silently strand them."
          ]
        },
        {
          "type": "text",
          "content": "Pipeline toolchain default"
        },
        {
          "type": "text",
          "content": "Every pipeline synthesizes on a managed toolchain release — the pipeline-bootstrap build image and the cdk-synth step, published together by the system org under one version (Pipeline Manager → The toolchain release). By default an organization follows the platform default: its pipelines move to each newly promoted release on their next run. Settings → Organization → Pipelines → Pipeline toolchain lets an organization hold its own release instead."
        },
        {
          "type": "list",
          "items": [
            "Who. Anyone with pipelines:read sees the card: the release the org's unpinned pipelines resolve to now and why (org-default, canary or default), whether the org is in a canary, the platform default, and how many pipelines pin a release or build on one older than the platform default. Changing it needs toolchain:manage (in the Admin Role; grantable to a custom Role) and a step-up on every write, whatever the org's MFA policy.",
            "What you can choose. \"Follow platform default\", or an eligible release: live (not yanked, deprecated or inactive), both halves present, and either a current or former platform default or your organization's own canary. Anything else is refused with TOOLCHAIN_RELEASE_NOT_ELIGIBLE. A release that picked up a vulnerability after promotion is still eligible; setting it answers with a TOOLCHAIN_RELEASE_VULNERABLE warning.",
            "Precedence. A pipeline's own toolchain.release pin wins; then the nearest org default (the team's, else its root's); then the org's canary; then the platform default. An org default beats any canary.",
            "Teams. A team sets its own default the same way. Without one it inherits its root organization's, and the card says so. Nothing a team does touches the root's default, and no organization ever sees or affects another's.",
            "Rollback. Every change is kept in the org's history (GET /plugins/toolchain/org-default/history, newest first; a clear is a row with no release). \"Revert to previous\" sets the last release again; \"Follow platform default\" deletes the row.",
            "Notices (N34). The org's toolchain:manage holders are told when its default release is yanked or deprecated, picks up a KEV-listed or fixable Critical finding, or falls more than three promoted releases behind the platform default. When a release is yanked, the pipeline writers of every org with pipelines pinned to it are told too, with those pipelines named. They also hear when the platform default moves (\"updating to X\" while the org follows it; \"a newer platform toolchain is available\" while it has its own default) and when the org is added to a canary; pipeline writers are told which pipeline-manager pipeline deploy --id <id> to run when a pipeline's synth failed on a release and it cannot update itself."
          ]
        },
        {
          "type": "table",
          "headers": [
            "Route",
            "Gate"
          ],
          "rows": [
            [
              "GET /plugins/toolchain/org-default",
              "pipelines:read"
            ],
            [
              "PUT /plugins/toolchain/org-default { releaseVersion, reason? }",
              "toolchain:manage + step-up; audited toolchain.org_default.set"
            ],
            [
              "DELETE /plugins/toolchain/org-default",
              "toolchain:manage + step-up; audited toolchain.org_default.clear"
            ],
            [
              "GET /plugins/toolchain/org-default/history",
              "pipelines:read"
            ],
            [
              "GET /plugins/toolchain/eligible",
              "pipelines:read — only the releases your org may pin or set"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Billing"
        },
        {
          "type": "text",
          "content": "Each account — the root organization — carries a subscription tier that sets its baseline capabilities and caps, and can stack add-on bundles to raise specific caps or unlock features without changing tier. Teams don't have separate bills: they share the root account's subscription, and the effective limits are pooled across them."
        },
        {
          "type": "text",
          "content": "Tiers — Developer, Pro, Team, Business and Enterprise. Higher tiers raise every cap and unlock gated features."
        },
        {
          "type": "table",
          "headers": [
            "",
            "Developer",
            "Pro",
            "Team",
            "Business",
            "Enterprise"
          ],
          "rows": [
            [
              "Price / month",
              "$0",
              "$39",
              "$79",
              "$249",
              "$899"
            ],
            [
              "Plugins",
              "10",
              "25",
              "50",
              "100",
              "150"
            ],
            [
              "Pipelines",
              "2",
              "5",
              "10",
              "20",
              "30"
            ],
            [
              "Member seats",
              "1",
              "1",
              "3",
              "8",
              "15"
            ],
            [
              "API calls / period",
              "25,000",
              "100,000",
              "300,000",
              "800,000",
              "1,500,000"
            ],
            [
              "AI calls / period",
              "20",
              "200",
              "600",
              "1,600",
              "3,000"
            ],
            [
              "Registry storage",
              "2 GB",
              "25 GB",
              "60 GB",
              "120 GB",
              "250 GB"
            ],
            [
              "Dashboards",
              "20",
              "200",
              "unlimited",
              "unlimited",
              "unlimited"
            ],
            [
              "Alert rules / destinations",
              "50 / 10",
              "500 / 50",
              "unlimited",
              "unlimited",
              "unlimited"
            ],
            [
              "IdP configs",
              "1",
              "5",
              "5",
              "10",
              "unlimited"
            ],
            [
              "Public ecosystem listings",
              "3",
              "10",
              "25",
              "50",
              "100"
            ],
            [
              "AI generation (pipelines & plugins)",
              "trial (the 20 AI calls)",
              "✅",
              "✅",
              "✅",
              "✅"
            ],
            [
              "Bulk operations",
              "—",
              "✅",
              "✅",
              "✅",
              "✅"
            ],
            [
              "SSO",
              "—",
              "—",
              "✅",
              "✅",
              "✅"
            ],
            [
              "Teams (org → team nesting)",
              "—",
              "—",
              "✅",
              "✅",
              "✅"
            ],
            [
              "Verified publisher eligibility",
              "—",
              "—",
              "✅",
              "✅",
              "✅"
            ],
            [
              "Advanced Reporting (DORA)",
              "add-on",
              "add-on",
              "add-on",
              "✅",
              "✅"
            ],
            [
              "Team Usage Analytics",
              "—",
              "—",
              "add-on",
              "add-on",
              "✅"
            ],
            [
              "Custom integrations",
              "—",
              "—",
              "—",
              "—",
              "✅"
            ],
            [
              "Support (standard / priority / premium)",
              "add-on",
              "add-on",
              "add-on",
              "add-on",
              "add-on"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The audit trail is on every plan — it is gated on being an organization admin, not on tier."
        },
        {
          "type": "text",
          "content": "<a id=\"per-period-is-not-per-month\"></a> \"Per period\" is not per month. Every counted quota rolls over on one shared window, QUOTA_RESET_DAYS (default 3 days), while the price is per month — so the API and AI figures above are each tier's allowance per 3 days, not per month. The window is a deployment setting, so lowering it tightens every tier at once."
        },
        {
          "type": "text",
          "content": "How the numbers are sized. Plugin caps are 5 plugins per pipeline on every tier — the same ratio the Pipeline Pack embodies, which is why that pack grants +5 pipelines and +25 plugins together. From Pro up, every paid tier gives the same per-seat allowance: 100,000 API calls and 200 AI calls per seat, per period. So the ladder is a headcount ladder — dividing any tier by its seats gives the same figure — and a step up buys more people rather than a better rate."
        },
        {
          "type": "text",
          "content": "AI allowances are far smaller than API allowances because an AI call carries an external per-call dollar cost while an API call costs us almost nothing. One AI call is an agent turn (its reasoning, which may be several model round-trips); a generating tool the agent invokes consumes another. -1 in the code means unlimited. System-org users always have every feature. Every limit and price is env-overridable (PLAN_TIER_<TIER>_<LIMIT>, BILLING_PLAN_<TIER>_MONTHLY)."
        },
        {
          "type": "text",
          "content": "Unlimited tier. Beyond the five subscription tiers there is an Unlimited tier where every quota above is -1 and every gated feature is on. It exists for billing-disabled deployments: when BILLING_ENABLED=false there is nothing to meter or sell, so newly created orgs default to Unlimited and run everything uncapped. When billing is enabled, Unlimited is a valid stored tier but is never displayed, selectable or purchasable — it is excluded from the plans list and every tier picker, so only Developer/Pro/Team/Business/Enterprise are ever offered."
        },
        {
          "type": "text",
          "content": "Add-on bundles — stackable packs that adjust one dimension: per-Seat (with volume discounts, Team+), Pipeline Pack (+5 pipelines with +25 plugins, Team+), Plugin Pack (+10), CPU Credits Pack (+500), API Pack (+25k calls), Automation Pack (+25k automation calls), AI Pack (+100 calls), Storage Pack (+10 GB), Listing Pack (+5 plugin-ecosystem listings, free), Standard Retention Pack (+90 days) and DORA History Pack (+365 days), plus the Scale Bundle combo, the feature bundles (Advanced Reporting, Team Usage Analytics, Standard/Advanced Compliance, Stakeholder Reports) and the per-contact support bundles (Standard, Priority, Premium upgrade). SSO is not an add-on — it comes with the Team tier and up."
        },
        {
          "type": "text",
          "content": "Effective limit = tier base + Σ(bundle grant × quantity), and the result pools across the account's teams. This lets an account that needs a little more headroom buy the pack instead of jumping a whole tier. See Billing Add-on Bundles for the full catalog, prices and pooling rules."
        },
        {
          "type": "text",
          "content": "Enforcement. Billing computes the effective entitlement and syncs it to the enforcing services — quota limits to the quota service, seats and purchased features to the platform service — always against the account root. Removing a bundle can't drop a cap below current pooled usage."
        }
      ]
    },
    {
      "id": "impact-by-role",
      "title": "Impact by role",
      "blocks": [
        {
          "type": "text",
          "content": "Developers"
        },
        {
          "type": "text",
          "content": "Before: Spend days configuring CI/CD. Copy buildspecs from other repos. Debug IAM permissions. Manage Docker images for build tools."
        },
        {
          "type": "text",
          "content": "After: Select plugins from a catalog. Deploy from the dashboard or CLI. Focus on application code, not infrastructure."
        },
        {
          "type": "text",
          "content": "Platform engineers"
        },
        {
          "type": "text",
          "content": "Before: Maintain shared CI/CD templates. Handle template drift across teams. Respond to \"my pipeline broke\" tickets."
        },
        {
          "type": "text",
          "content": "After: Manage the plugin catalog. Define compliance rules. Monitor execution analytics. The platform enforces standards automatically."
        },
        {
          "type": "text",
          "content": "Security teams"
        },
        {
          "type": "text",
          "content": "Before: Audit pipelines manually. Chase teams to add scanners. Discover gaps after incidents."
        },
        {
          "type": "text",
          "content": "After: Define compliance rules that mandate security scanning. Every pipeline is checked at creation time. The audit trail provides evidence for compliance reviews."
        },
        {
          "type": "text",
          "content": "Engineering leadership"
        },
        {
          "type": "text",
          "content": "Before: No visibility into CI/CD health, costs or adoption. Can't answer \"are we secure?\" with data."
        },
        {
          "type": "text",
          "content": "After: Dashboards show pipeline health across the organization. Per-org billing tracks subscription and usage. Compliance reports prove security posture."
        }
      ]
    },
    {
      "id": "deployment-flexibility",
      "title": "Deployment flexibility",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Target",
            "Best for",
            "Infrastructure"
          ],
          "rows": [
            [
              "Local (Docker Compose)",
              "Development, demos",
              "Single machine, all services in containers"
            ],
            [
              "Minikube (K8s)",
              "Testing, small teams",
              "Single node Kubernetes, KEDA auto-scaling"
            ],
            [
              "EC2 (Minikube on EC2)",
              "Small-medium production",
              "m5.4xlarge default (see InstanceType), persistent storage, Let's Encrypt"
            ],
            [
              "EKS (Auto Mode)",
              "Large-scale production",
              "Managed Kubernetes, Karpenter autoscaling, EBS/EFS-backed PostgreSQL/MongoDB/Redis"
            ]
          ]
        },
        {
          "type": "text",
          "content": "All deployment targets run the same services with the same configuration — .env files and K8s manifests are consistent across targets."
        }
      ]
    },
    {
      "id": "quantified-benefits",
      "title": "Quantified benefits",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Metric",
            "Without Pipeline Builder",
            "With Pipeline Builder"
          ],
          "rows": [
            [
              "Time to first pipeline",
              "2–5 days",
              "5–15 minutes"
            ],
            [
              "Pipelines with security scanning",
              "~30% (opt-in)",
              "100% (enforced)"
            ],
            [
              "Unique CI/CD configurations",
              "N (one per team)",
              "1 (shared plugin catalog)"
            ],
            [
              "Docker images to maintain",
              "N (per team)",
              "0 (pre-built plugins)"
            ],
            [
              "AWS expertise required",
              "Deep (CDK/CFN/IAM)",
              "None (dashboard/CLI)"
            ],
            [
              "Visibility into CI/CD health",
              "Manual/none",
              "Real-time dashboards"
            ],
            [
              "Vendor lock-in",
              "Yes (SaaS CI/CD)",
              "None (native AWS resources)"
            ]
          ]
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
            "Architecture Flow — detailed system diagrams",
            "Onboarding — the first admin's full setup path",
            "Permissions — the Role model in detail",
            "Compliance — the rule engine behind gate-time enforcement",
            "Billing Add-on Bundles — the full add-on catalog and pooling rules"
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/organization-benefits.md"
};
