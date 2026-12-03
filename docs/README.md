---
layout: default
title: Documentation
permalink: /docs/
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Documentation

Setup, usage and reference for Pipeline Builder.

## Highlights

- **New here?** Follow [Start Here](#start-here) — deploy, onboard, build.
- **Evaluating for a team?** Skip to [Architecture](#architecture) and [Organizations](#organizations).
- **Looking for a specific term?** The [Content Index](content-index.md) is an A–Z of every subject and where it is documented.
- **The recommended installer is [`infra provision`](pipeline-manager.md#installing-the-platform-infra-provision)**, which does far more than deploy.
- **Pipelines deploy into *your* AWS account** as native CodePipeline + CodeBuild, so there is no proprietary runtime to be locked into.
- **The organization is the isolation boundary** for everything — pipelines, plugins, rules, quotas, secrets and billing.
- **Every doc here follows the same shape**: Highlights, Overview, How it works, Configuration, then reference.

## Overview

Pipeline Builder is a self-hosted platform for deploying and running **software factories** on AWS: complete DevSecOps environments where secure delivery pipelines, supply-chain controls, compliance evidence and multi-tenant governance arrive together. Pipelines are assembled from reusable, containerized plugins and deploy as native AWS CodePipeline and CodeBuild in your own account.

This page is the documentation index. It links every setup, usage and reference guide, grouped by task.

## How it works

The shortest accurate description of the whole system:

1. **You define a pipeline** through the dashboard, an AI prompt, the CLI, the REST API or the CDK construct.
2. **Each step references a plugin** — a container image with a declarative spec.
3. **Compliance validates it before anything is created**, so policy is enforced at the gate.
4. **Synthesis turns the definition into CloudFormation** via AWS CDK.
5. **It deploys as native CodePipeline + CodeBuild** in your own AWS account.
6. **Execution events stream back** for analytics, DORA metrics and reports.

[Architecture Flow](architecture-flow.md) draws each of those steps in detail.

## Configuration

The path from nothing to a working pipeline:

1. **Deploy the platform** — [Local](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/deploy/local/docker) or [Minikube](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/deploy/local/minikube) to evaluate, [EC2 / EKS](aws-deployment.md) for real use. The recommended installer is [`infra provision`](pipeline-manager.md#installing-the-platform-infra-provision).
2. **Onboard your organization** — [Onboarding](onboarding.md) walks the full flow: initial admin login, create org, invite members, create an access key, store the service tokens, set up event reporting, first pipeline.
3. **Set your guardrails** — [Compliance](compliance.md) rules and [Roles & Permissions](permissions.md).
4. **Build pipelines** — dashboard, AI prompt, CLI, REST API or CDK; see [Build](#build) below.
5. **Operate it** — [Deploy Operations](deploy-operations.md), and wire a backup before you need one.

## Start Here

**The path from zero to a working pipeline:**

1. **Deploy the platform** — [Local](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/deploy/local/docker) / [Minikube](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/deploy/local/minikube) for eval, or [EC2 / EKS](aws-deployment.md) for real use. The recommended installer is [`infra provision`](pipeline-manager.md#installing-the-platform-infra-provision).
2. **Onboard your organization** — [**Onboarding a New Organization**](onboarding.md) walks the full flow: initial admin login → create org → invite members → create an access key → store the service token → set up event reporting → first pipeline.
3. **Build pipelines** — dashboard, AI prompt, CLI, REST API, or CDK (see [Build](#build) below).

| Guide | For |
|-------|-----|
| [**Onboarding a New Organization**](onboarding.md) | First admin: login, org, members, access key, service-account keys (`store-token`), `setup-account`, first pipeline |
| [AWS Deployment](aws-deployment.md) | Deploy to EC2 / EKS — modes, post-deploy setup, reporting, teardown |
| [Pipeline Manager (CLI)](pipeline-manager.md) | The `pipeline-manager` CLI — `infra provision`, build/deploy pipelines, audits |
| [Deploy Operations](deploy-operations.md) | Ops runbook — preflight, secrets rotation, backups, teardown |
| [Secret Rotation](runbooks/secret-rotation.md) | Rotating every secret with zero downtime — JWT, refresh, at-rest key, alert relay, registry signing key |
| [Access Keys and Machine Credentials](runbooks/access-key-cutover.md) | Issuing personal access keys and provisioning the three stored machine credentials |
| [Ecosystem Moderation](runbooks/ecosystem-moderation.md) | For Ecosystem Managers: the publish-request queue, two-person approval, separation of duties, auto-approval rules, takedowns, re-sign jobs, the bootstrap exception |
| [Support](support.md) | Support cases: named contacts, the three response targets, severity, and how first response is measured |
| [Postgres Failover](runbooks/postgres-failover.md) | Promoting the streaming standby when the primary is gone — and why not to reach for the nightly dump first |
| [Postgres Scaling](runbooks/postgres-scaling.md) | The resource ladder, read replicas, lag, and the replication slot that can stop the write path |

---

## Key Concepts

- **Pipeline** — CI/CD definition composed of stages, each referencing plugins. Synthesized into AWS CDK stacks at deploy time.
- **Plugin** — Reusable build step packaged as a Dockerfile + plugin-spec.yaml. Runs as an isolated CodeBuild action inside CodePipeline. Supports `build_image` (build at upload), `prebuilt` (pre-built image.tar bundled in zip), or `metadata_only` (no image — runs on CodeBuild's default).
- **Organization** (also **org**, and **tenant** in API docs) — the isolation boundary. All resources (pipelines, plugins, rules, quotas, secrets, billing) are scoped to an org with RBAC access control.
- **Account** — the **root** organization of an org → team tree. Billing, seats and pooled quota live here, so billing docs say "account" where the rest of the docs say "root org".
- **Team** — an organization optionally nested one level under a parent org (the org → team hierarchy). Opt-in: every org is a flat root by default. A team has its own members, quotas, and secrets, but its parent-org admins can manage it and visibility/quotas/compliance/analytics roll across the parent ↔ team relationship.
- **Compliance Rule** — Configurable constraint that validates plugins and pipelines before creation. Supports 18 operators, computed fields, and cross-field checks.
- **Metadata Keys** — Typed configuration keys controlling CodePipeline and CodeBuild behavior (IAM, networking, compute). See [Metadata Keys](metadata-keys.md).
- **Secrets** — Plugin credentials stored in AWS Secrets Manager under `pipeline-builder/{orgId}/{secretName}`. Injected at build time, never stored in images.

---

## Guides by task

### Build

Author and ship pipelines and plugins.

| Document | Description |
|----------|-------------|
| [Developer Guide](developer-guide.md) | Five ways to create a pipeline + cut-and-paste plugin patterns for 7 languages |
| [CDK Usage](cdk-usage.md) | `PipelineBuilder` construct, sources, stages, VPC, IAM, secrets |
| [Template Syntax](templates.md) | `{{ ... }}` synth-time interpolation for pipeline configs + plugin specs, and golden-path templates |
| [Metadata Keys](metadata-keys.md) | Typed CodePipeline / CodeBuild / networking / IAM configuration keys |
| [Plugin Catalog](plugins/README.md) | 118 pre-built plugins across 10 categories, and how to author your own |
| [Installing Plugins](plugin-installing.md) | Trust tiers, installs and version policies, the per-org consumption policy, reviews and reporting |
| [Publishing Plugins](plugin-publishing.md) | Publisher profiles, publish requests and moderation, catalog metadata, pausing a plugin |
| [Developer Portal](developer-portal.md) | Catalog ownership & My Services, golden-path templates, per-pipeline maturity scorecards |
| [Samples](samples.md) | Ready-to-load pipeline templates for 7 languages + CDK patterns |
| [Testing Conventions](testing.md) | Shared mock factories, real authz gates in tests, coverage ratchets, the permission contract, and the traps that cost people a day |

### Govern

Organizations, access, policy, and billing.

| Document | Description |
|----------|-------------|
| [Organizations & Teams](#organizations) | Isolation boundary, org creation, the org → team hierarchy |
| [Roles & Permissions](permissions.md) | Permission catalog, built-in Roles, enforcement, session invalidation |
| [Permission Contract](permission-contract.md) | The hand-maintained route-to-permission table — a diff here is a permission change and is reviewed as one |
| [Compliance](compliance.md) | Per-org rule engine — 18 operators, computed fields, enforcement, audit trail |
| [Authentication & SSO](authentication.md) | OAuth social login + per-org enterprise SSO (OIDC or SAML 2.0), just-in-time membership and SCIM 2.0 directory provisioning |
| [Audit Events](audit-events.md) | Tamper-evident hash-chained trail, `/audit/verify`, action catalog |
| [Logs](observability-logs.md) | Per-organization application logs: search syntax, entry detail, raw view, download, masking |
| [Billing Providers](billing-providers.md) | Setup walkthroughs for Stripe + AWS Marketplace (keys, webhooks, entitlements, metering) |
| [Billing Add-on Bundles](billing-bundles.md) | Stackable add-ons that raise pooled caps (seats, pipelines, plugins, storage) |
| [Billing Discounts](billing-discounts.md) | Coupon codes + usage credits — one-time/recurring/credit, grant or self-serve |
| [API Quotas](quotas.md) | How calls are metered (apiCalls vs automationCalls), the exempt list, and what a 429 `QUOTA_EXCEEDED` looks like |

### Operate

Run, secure, and observe the platform.

| Document | Description |
|----------|-------------|
| [AWS Deployment](aws-deployment.md) | EC2 / EKS deploy, post-deploy setup, reporting infra, drift detection |
| [Deploy Operations](deploy-operations.md) | Runbook — preflight, secrets rotation, backups & DR, teardown |
| [Secret Rotation](runbooks/secret-rotation.md) | Per-secret rotation runbooks — overlap windows, restart order, verification, rollback, the lingering-rotation alert |
| [Access Keys and Machine Credentials](runbooks/access-key-cutover.md) | Issuing personal keys, provisioning the `platform-automation` / `registry-push` / `reporting-ingest` service accounts, what to watch |
| [Postgres Failover](runbooks/postgres-failover.md) | Deciding to promote, recording the asynchronous loss window, stopping the old primary, repointing the write path, re-seeding |
| [Postgres Scaling](runbooks/postgres-scaling.md) | Three resource rungs, KEDA read replicas, why memory is the dangerous axis, the slot that threatens writes |
| [Service Mesh](service-mesh.md) | Istio ambient — STRICT mTLS + identity-based L4 authZ, plus per-internal-route L7 policies via a waypoint (local, EC2, EKS) |
| [Environment Variables](environment-variables.md) | Every configuration variable, by subsystem |
| [DORA Metrics](dora-metrics.md) | Deploy frequency, change-failure rate, MTTR, measured lead time, build health (Enterprise / Advanced Reporting) |
| [Stakeholder Reports](stakeholder-reports.md) | Scheduled manager-facing reports — frozen period snapshots, review and publish, recipients, share links (Pro+ add-on) |
| [Release Notes](release-notes.md) | Changes that move a number you already watch — the November 2026 reporting-accuracy changes and what you will see |
| [Incident Webhook](incidents-webhook.md) | Point PagerDuty/Datadog/Alertmanager at the platform (native Alertmanager adapter, self-serve token, per-org window, admin UI) for automated post-deploy CFR + real MTTR |
| [Notifications](notifications.md) | Email, Slack, webhooks and the in-app inbox — the operator switches (`EMAIL_ENABLED`, SES, `SLACK_*`, the alert relay) and the per-org settings that ride on them |
| [On-call Paging](oncall-paging.md) | PagerDuty paging for support criticals and alert-delivery meta-alerts — off by default (`ONCALL_ENABLED`) |

### Reference

Look things up.

| Document | Description |
|----------|-------------|
| [Content Index](content-index.md) | A–Z keyword/topic index — find where any subject is documented |
| [API Reference](api-reference.md) | REST endpoints for pipelines, plugins, compliance, reporting, AI |
| [Template Syntax](templates.md) | Full `{{ ... }}` grammar, scopes, filters, error catalog |
| [Metadata Keys](metadata-keys.md) | The complete typed metadata-key reference |
| [Error Handling](error-handling.md) | Error-to-HTTP convention — throw typed `AppError`s |
| [Architecture Flow](architecture-flow.md) | End-to-end flows: plugin build, pipeline create, synth, execution |

---

## Creating Pipelines

### Dashboard and AI

The web UI at `https://localhost:8443` provides visual pipeline and plugin management. The AI builder analyzes a Git repository (or a natural-language prompt) and generates the right stages and plugins automatically, streaming results over SSE. It works across five providers — Anthropic, OpenAI, Google, xAI, and Amazon Bedrock — and can fall back to a secondary provider if the primary one is unavailable. The create dialogs default to **Local model**, your self-hosted model: while the Ask agent serves the self-hosted model and answers its availability check, the draft goes through the Ask assistant's tools (grounded in the platform docs), otherwise straight to the local OpenAI-compatible provider; pick another provider to call its generator instead.

**Default credentials** (created by `init-platform.sh docker` on a fresh install):

| Field | Value |
|---|---|
| Identifier | `admin@internal` |
| Password | `Pipeline-Builder-Dev-2026!` |

`init-platform.sh` reads `PLATFORM_IDENTIFIER` and `PLATFORM_PASSWORD` (or `PLATFORM_PASSWORD_FILE`) from the environment and falls back to the defaults above when unset. The dev password is accepted only on the local `docker` and `minikube` targets: on `ec2` / `eks` the script **refuses to run** with it, and the scripted EC2/EKS auto-init injects a random password. Change the password from the dashboard immediately after first login on anything reachable beyond your laptop.

### CLI

```bash
npm install -g @pipeline-builder/pipeline-manager
pipeline-manager auth login          # browser sign-in; stores the session locally
# (in CI instead: export PLATFORM_TOKEN=<access key from "auth pat">)

pipeline-manager plugin upload --file ./node-build.zip   # name + version come from plugin-spec.yaml
pipeline-manager pipeline create --file ./pipeline-props.json --project my-app --organization my-org
pipeline-manager pipeline deploy --id <pipeline-id> --profile production
```

### REST API

```bash
# Create a pipeline
curl -X POST https://localhost:8443/api/pipelines \
  -H "Authorization: Bearer $TOKEN" -H "x-org-id: $ORG_ID" \
  -H "Content-Type: application/json" \
  -d '{
    "project": "my-app",
    "organization": "my-org",
    "pipelineName": "my-app-pipeline",
    "visibility": "private",
    "props": {
      "project": "my-app",
      "organization": "my-org",
      "synth": {
        "source": { "type": "github", "options": { "repo": "my-org/my-app", "branch": "main" } },
        "plugin": { "name": "cdk-synth", "filter": { "version": "1.0.0" } }
      }
    }
  }'

# AI-generate a pipeline
curl -X POST https://localhost:8443/api/pipelines/generate \
  -H "Authorization: Bearer $TOKEN" -H "x-org-id: $ORG_ID" \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Build a Node.js app from GitHub, run tests, and deploy with CDK", "provider": "anthropic", "model": "claude-sonnet-5-5"}'
```

See the [API Reference](api-reference.md) for the full endpoint list.

### CDK Construct

```typescript
import { App, Stack } from 'aws-cdk-lib';
import { PipelineBuilder } from '@pipeline-builder/pipeline-core/cdk';

const app = new App();
const stack = new Stack(app, 'MyPipelineStack', {
  env: { account: '123456789012', region: 'us-east-1' },
});

new PipelineBuilder(stack, 'MyPipeline', {
  project: 'my-app',
  organization: 'my-org',
  synth: {
    source: {
      type: 'github',
      options: { repo: 'my-org/my-app', branch: 'main',
        connectionArn: 'arn:aws:codestar-connections:us-east-1:...:connection/...' },
    },
    plugin: { name: 'cdk-synth', filter: { version: '1.0.0' } },
  },
  stages: [
    { stageName: 'Test', steps: [{ name: 'unit-tests', plugin: { name: 'jest', filter: { version: '1.0.0' } } }] },
    { stageName: 'Deploy', steps: [{ name: 'deploy-prod', plugin: { name: 'cdk-deploy', filter: { version: '1.0.0' } }, env: { ENVIRONMENT: 'production' } }] },
  ],
});
```

See [Samples](samples.md) for more CDK patterns.

---

## Start / Stop

### Local (Docker Compose)

```bash
cd deploy/local/docker && ./bin/setup.sh        # Start
cd deploy/local/docker && docker compose down     # Stop
cd deploy/local/docker && docker compose down -v  # Stop + remove volumes
```

### Minikube

```bash
bash deploy/local/minikube/bin/setup.sh        # Start
bash deploy/local/minikube/bin/shutdown.sh       # Stop
kubectl get pods -n pipeline-builder       # Check
```

### AWS EC2

```bash
sudo bash /opt/pipeline/pipeline-builder/deploy/aws/ec2/bin/startup.sh    # Start
sudo bash /opt/pipeline/pipeline-builder/deploy/aws/ec2/bin/shutdown.sh   # Stop
sudo -u minikube kubectl get pods -n pipeline-builder             # Check
```

### AWS EKS

```bash
cd deploy/aws/eks
bash bin/setup.sh --domain app.example.com --hosted-zone-id Z123 --region us-east-1     # Deploy
bash bin/shutdown.sh --cluster-name pipeline-builder --region us-east-1 --yes           # Teardown
```

See [AWS Deployment](aws-deployment.md) for full instructions and post-deploy setup.

### Post-Deploy: Initialize Platform

`init-platform.sh` registers the admin user and loads plugins. **The AWS deploys self-init by default** (the `infra provision` default `--init auto`) — **EC2** on first boot, **EKS** in `setup.sh`'s final phase (over a `kubectl` port-forward); on **local/minikube** `infra provision` runs it for you. You only run it by hand when you deployed with `--init manual`:

```bash
# Local / Minikube — interactive
./deploy/bin/init-platform.sh docker
./deploy/bin/init-platform.sh minikube

# EC2 (only if --init manual) — requires the minikube user context, on the box
sudo -u minikube PLATFORM_BASE_URL=https://your-ip LOAD_PLUGINS=y LOAD_COMPLIANCE=y LOAD_TEMPLATES=y bash /opt/pipeline/pipeline-builder/deploy/bin/init-platform.sh ec2

# EKS (only if --no-auto-init / --init manual) — run with kubectl access; it port-forwards to svc/nginx
env -u PLATFORM_BASE_URL LOAD_PLUGINS=y LOAD_COMPLIANCE=y LOAD_TEMPLATES=y ./deploy/bin/init-platform.sh eks

# Non-interactive with prebuilt images and controlled parallelism
PLUGIN_BUILD_STRATEGY=prebuilt PARALLEL_JOBS=2 ./deploy/bin/init-platform.sh docker
```

> **The `LOAD_*` gates are not optional on a non-interactive run.** `LOAD_PLUGINS`, `LOAD_TEMPLATES` and `LOAD_COMPLIANCE` each default to **`n`**. Without them `init-platform.sh` registers the admin user and the two service accounts (`setup` and the Official catalog loader), installs the managed toolchain release (`pipeline-bootstrap` + `cdk-synth`, which every run builds and sets as the platform default), and then exits having loaded **nothing** else — no catalog plugins, no templates, no compliance rules. On a TTY they prompt (`Load plugins? [y/N]`), and the default is still no. This is what `setup.sh`'s own auto-init passes, so a hand re-run must pass it too.

Key env vars: `PLUGIN_BUILD_STRATEGY` (`build_image`/`prebuilt`), `PLUGIN_CATEGORY` (comma-separated filter), `PARALLEL_JOBS` (upload concurrency, auto-lowered to 1 for prebuilt), `FORCE_REBUILD` (rebuild existing image.tar files).

Flags: `--cleanup` (remove `plugin.zip`/`image.tar` after upload), `--continue-on-build-failure` (proceed past per-plugin build failures), `--force` (rebuild the base images and the non-managed plugin images from scratch, ignoring the docker-cache / registry-tag skips — use after changing a base `Dockerfile`; the managed toolchain images are immutable per version and never rebuilt in place), `--accept-initial-vulnerabilities "<reason>"` (set the initial toolchain default despite the fixable-Critical floor; audited).

**Admin credentials** — `init-platform.sh` is non-interactive and reads them from the environment, falling back to defaults when unset:

| Env var | Default (used if unset) |
|---|---|
| `PLATFORM_IDENTIFIER` | `admin@internal` |
| `PLATFORM_PASSWORD` | `Pipeline-Builder-Dev-2026!` |
| `PLATFORM_TOTP_CODE` | _unset_ — only needed when re-running init for an admin who has an authenticator app (see [Authentication](authentication.md#setup-automation-uses-one)) |

The dev-password default is refused on `ec2` / `eks`; export real values there (and on any shared `minikube`) before running.

> **Fresh-install super-admin bootstrap.** `init-platform.sh` registers the admin into the reserved `system` organization, and that org can **only** be created by an email listed in the platform's `BOOTSTRAP_SUPERADMIN_EMAILS` (the controlled first-super-admin path). So on a fresh install, **`PLATFORM_IDENTIFIER` must be listed in `BOOTSTRAP_SUPERADMIN_EMAILS`.** The stock defaults align (both `admin@internal`); if you set a custom `PLATFORM_IDENTIFIER`, add it to `BOOTSTRAP_SUPERADMIN_EMAILS` and restart the platform before running init — otherwise the `system` registration is rejected (`403`) and no super-admin is bootstrapped.

---

## Organizations

Organizations are the isolation boundary — each one is a self-contained workspace. Every resource — pipelines, plugins, compliance rules, quotas, secrets, and billing — is scoped to an organization. Organizations can optionally nest **teams** (see [Teams](#teams-org--team-hierarchy) below). This section covers admin tasks; new evaluators can skip ahead to [Architecture](#architecture).

### Creating an Organization

Register an account, then create one or more organizations. The creator becomes the **owner**.

**From the dashboard** — open the **Organizations** page and click **Create Organization**. (Teams — organizations nested under a parent — are created from the **Members** page with **Create Team**; see [Teams](#teams-org--team-hierarchy).)

**From the API:**

```bash
curl -X POST https://localhost:8443/api/organization \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"acme-platform","description":"Acme Platform Team"}'
```

### Roles

| Built-in Role (seeded permission bundle) | What its permissions cover |
|------|-------------|
| **Admin** | Manage plugins, pipelines, compliance rules, quotas, Roles, and invite members |
| **Member** | Create and manage their own pipelines and plugins |
| **Pipeline Automation** / **Pipeline Registration** | Machine Roles held by the service accounts `pipeline-manager infra store-token` provisions; they confer no admin over the org |

The org creator is joined as the membership **owner** and holds the Admin and Member Roles.

The coarse `owner`/`admin`/`member` label on a *membership* is for display and ownership transfer only — it grants nothing. Permissions come only from the Roles assigned to a user; see [Permissions](permissions.md).

Invite members via email from the dashboard or API. A user can belong to multiple organizations.

### Permissions

Access is granted through **Roles** — a Role is a named set of fine-grained `resource:action` permissions (e.g. `pipelines:write`, `plugins:publish`, `members:manage`, `roles:manage`, `compliance:write`, `billing:manage`, `reports:rollup`, `org_settings:write`). A user's **effective permissions** are the **union of the Roles assigned to them** — there is no separate role-based baseline. Every org seeds built-in Roles (**Admin**, **Member**, and the machine Roles **Pipeline Automation** / **Pipeline Registration**; the system org also gets **Super Admin** and its job Roles), and admins with `roles:manage` can add custom Roles (e.g. "Billing Manager"); Super Admins hold all. Endpoints enforce writes via `requirePermission(...)`, and `:read` permissions are enforced too (withholding e.g. `reports:read` blocks that read). `registry:*` are never grantable to a custom Role: `registry:read` and `registry:write` are system-org-only (carried by the Platform Observer/Operator and Registry Operator Roles) and `registry:purge` is Super-Admin-only.

Full catalog, built-in bundles, enforcement, and session-invalidation: see **[Roles & Permissions](permissions.md)**.

Manage Roles from the dashboard, or via the API:

```bash
GET|POST    /api/organization/:id/roles                       # list / create Roles
PUT|DELETE  /api/organization/:id/roles/:roleId               # update / delete a Role
POST        /api/organization/:id/roles/:roleId/members       # add a Role member ({ userId } or { email })
DELETE      /api/organization/:id/roles/:roleId/members/:uid  # remove a Role member
```

### Teams (Org → Team Hierarchy)

A **team** is an organization nested one level under a parent (root) organization. Nesting is **opt-in** — every organization is a flat root until you create a team under it, and teams can't have their own sub-teams (the hierarchy is one level deep). A team is a full organization: it has its own members, roles, quotas, secrets, and billing.

What the parent ↔ team relationship adds on top of plain organizations:

- **Effective RBAC** — a parent-org **admin/owner** can administer its teams (manage members, rules, quotas) without a separate membership; team-local roles still apply within the team.
- **Inherited plugin visibility** — a team sees its parent's private plugins in addition to its own and the public catalog.
- **Compliance propagation** — a parent rule marked *apply to child teams* is enforced on its teams.
- **Shared quota cap** — a parent's limit can be shared across the subtree (the root cap is checked before each team's own atomic increment).
- **Rolled-up analytics** — a parent admin can include child-team data in execution reports.

A user can belong to several organizations and teams at once and acts within one at a time (switch with the org switcher). A parent-org admin can also **open** any of its teams from the switcher without being on the team — the session runs as `admin` there on the authority inherited from the parent, with no roster entry and no seat (see [Authentication](authentication.md#switching-organizations-and-parent-admin-access-to-teams)). A parent admin can delete one of its teams (restorable during the retention window from the parent's recently-deleted list); a sysadmin can move a team to another eligible root, split it out as a standalone org, or bring a team-less root in as a team.

**Creating / managing teams** — on the dashboard **Members** page, an admin of a root org uses **Create Team** to nest a new team and **Manage teams** (per member) to add or remove a member across the org's teams in one step. Via the API, `POST /api/organization` accepts a `parentOrgId`, and `POST /api/organization/:id/members/bulk-add` adds a user to several teams at once. Team-only UI (the Teams list, **Manage teams**, the "Include child teams" rollup toggles on Reports and Executions, and the per-team usage and cost-by-team breakdowns on Billing) appears only once an org actually has a team. `GET /api/user/organizations` reports each membership's `childOrgCount` for this purpose; **Create Team** itself is always shown on an eligible root org.

### Feature Tiers

| Feature | Developer | Pro | Team | Business | Enterprise |
|---------|-----------|-----|------|----------|------------|
| Pipeline / plugin CRUD | yes | yes | yes | yes | yes |
| AI pipeline generation | trial (20 AI calls) | yes | yes | yes | yes |
| AI plugin generation | trial (20 AI calls) | yes | yes | yes | yes |
| Bulk operations | - | yes | yes | yes | yes |
| SSO | - | - | yes | yes | yes |
| Teams (org → team nesting) | - | - | yes | yes | yes |
| Advanced Reporting (DORA) | add-on | add-on | add-on | yes | yes |
| Team Usage Analytics | - | - | add-on | add-on | yes |
| Custom integrations | - | - | - | - | yes |
| Support (standard / priority / premium) | add-on | add-on | add-on | add-on | add-on |
| Plugins | 10 | 25 | 50 | 100 | 150 |
| Pipelines | 2 | 5 | 10 | 20 | 30 |
| Seats (members) | 1 | 1 | 3 | 8 | 15 |
| Price / month | $0 | $39 | $79 | $249 | $899 |

The **audit trail is not tier-gated** — it is available on every plan to organization admins.

**Unlimited** — a fifth tier with every quota uncapped and all features on. It is the **default tier when billing is disabled** (`BILLING_ENABLED=false`), so a self-hosted install with no billing runs everything uncapped out of the box. When billing is **enabled** it is never shown, selectable, or purchasable — it is filtered out of the plans list and tier pickers.

System org users always have access to all features. Base limits are raised by [add-on bundles](billing-bundles.md) and are env-overridable (`PLAN_TIER_<TIER>_<LIMIT>`, `BILLING_PLAN_<TIER>_MONTHLY`).

This table shows only the caps most people compare. The **full per-tier limit table** — API and AI calls, registry storage, dashboards, alert rules and destinations, IdP configs, and how the quota period relates to the monthly price — is in [Organization Benefits → Billing](organization-benefits.md#billing).

**Add-on bundles** — an account can stack purchasable add-ons on top of its tier to raise pooled caps (extra seats, pipelines, plugins, API/AI calls, storage) or unlock features (Advanced Reporting, Team Usage Analytics, Stakeholder Reports, curated compliance libraries, support — SSO is a Team-tier feature, not an add-on). Effective limits = tier base + add-ons, shared across the account's teams. See [Billing Add-on Bundles](billing-bundles.md).

### What Each Org Controls

- **Plugins** — upload private plugins or use shared public ones; control which versions are available
- **Compliance rules** — enforce security standards, naming conventions, resource limits
- **Quotas** — per-org limits on pipelines, plugins, API/AI calls, storage, and more (twelve tracked resource types), plus member **seats**; a parent's caps can be pooled across its teams
- **Billing** — per-account subscription tier (Developer / Pro / Team / Business / Enterprise; plus a hidden **Unlimited** tier used as the default when billing is disabled) plus stackable [add-on bundles](billing-bundles.md) that raise pooled caps
- **Secrets** — stored in AWS Secrets Manager, injected at build time

---

## Architecture

```mermaid
flowchart TB
    UI[Dashboard / CLI / API] --> NGINX[Nginx<br/>TLS + routing by path]
    NGINX --> PLAT[Platform<br/>identity, orgs, audit]
    NGINX --> PIPE[Pipeline]
    NGINX --> PLUG[Plugin]
    NGINX --> OTHER[Compliance, Reporting, Quota, Billing,<br/>Message, Ops Center, Image Registry, Ask Agent]
    PIPE & PLUG -->|validate| COMP[Compliance]
    PIPE & PLUG -->|reserve slot| QUOTA[Quota]
    PIPE & PLUG & OTHER -.->|verify JWT via JWKS| PLAT
    PLAT & PIPE & PLUG & OTHER --> DB[(PostgreSQL / MongoDB / Redis)]
```

Nginx routes each `/api/...` prefix straight to its owning service; every service verifies the caller's token against the platform's published JWKS.

| Service | Purpose |
|---------|---------|
| **Platform** | Auth, orgs, users, JWT, RBAC |
| **Pipeline** | Pipeline CRUD, AI generation, CDK synthesis |
| **Plugin** | Plugin CRUD, Docker image builds, AI generation |
| **Compliance** | Per-org rule enforcement, policy management, audit trail |
| **Reporting** | Execution analytics via EventBridge ingestion |
| **Quota** | Resource limits per organization |
| **Billing** | Subscriptions and usage billing |
| **Message** | Org announcements, conversations and support cases |
| **Ops Center** | Dashboards, org alert rules and destinations, the Alertmanager relay, on-call paging |
| **Image Registry** | Registry bearer tokens, plugin image signing and publication, image GC |
| **Ask Agent** | The Ask assistant (tool-using chat over the platform APIs) |

For end-to-end request → build → deploy flow diagrams, see [Architecture Flow](architecture-flow.md). For the case for adopting Pipeline Builder org-wide, see [Organization Benefits](organization-benefits.md).

---

## Plugin Categories

118 plugins across 10 categories. See the [Plugin Catalog](plugins/README.md) for the full list.

| Category | Count | Details |
|----------|-------|---------|
| [Language](plugins/language.md) | 11 | Java, Python, Node.js, Go, Rust, .NET |
| [Security](plugins/security.md) | 34 | Snyk, SonarCloud, Trivy, Veracode, Semgrep |
| [Quality](plugins/quality.md) | 17 | ESLint, Prettier, Checkstyle, Clippy, Ruff |
| [Testing](plugins/testing.md) | 14 | Jest, Pytest, Cypress, Playwright, k6 |
| [Artifact](plugins/artifact.md) | 16 | Docker, ECR, GHCR, npm, PyPI, Maven |
| [Deploy](plugins/deploy.md) | 13 | Terraform, CloudFormation, Kubernetes, Helm, CDK |
| [Infrastructure](plugins/infrastructure.md) | 4 | Manual approval (standard and custom), S3 cache, shell |
| [Monitoring](plugins/monitoring.md) | 3 | Datadog, New Relic, Sentry |
| [Notification](plugins/notification.md) | 5 | Slack, Teams, PagerDuty, email |
| [AI](plugins/ai.md) | 1 | Dockerfile generation (multi-provider) |

---

## Plans

Design notes for work that is proposed but not built. Each states what it would
change, what it deliberately would not, and any decision it is waiting on.

No plans are in progress.

---

## Next Steps

- **First time?** Deploy [Local](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/deploy/local/docker) and walk through [Creating Pipelines](#creating-pipelines).
- **Setting up for your team?** Read [Organization Benefits](organization-benefits.md), then [Organizations](#organizations) above.
- **Wiring CI from code?** [CDK Usage](cdk-usage.md) → [Samples](samples.md) → [Template Syntax](templates.md).
- **Going to production on AWS?** [AWS Deployment](aws-deployment.md) covers EC2, EKS, drift detection, and event reporting.
