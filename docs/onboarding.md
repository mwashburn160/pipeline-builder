---
layout: default
title: Onboarding
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Onboarding a New Organization

The end-to-end path from a freshly deployed platform to a working organization with your first pipeline. Each step links to the deep reference.

## Highlights

- **`infra provision` is the recommended installer**, and it does far more than deploy: it also registers the initial `system` admin, loads the catalogs, and wires event reporting on AWS.
- **If you provisioned that way, skip to [Step 2](#step-2--create-your-organization).** Steps 1, 5 and 6 are the manual equivalents.
- **`--with-events` covers only the org you provisioned with.** For each *additional* organization, don't re-provision — run the standalone `store-token` and `setup-account` commands.
- **Steps 5–6 are AWS-only.** Local and Minikube have no CodePipeline to stream events back from.
- **Set real admin credentials before onboarding anything shared.** The default bootstrap identifier is not a real address.
- **Issuing a key is step-up gated**, so `store-token` needs your password even when you are already signed in.
- **Each GitHub-source sample needs the org's `pipeline-builder/<orgId>/github-token` secret** (store it with `pipeline-manager infra store-github-token --region <region>`); the deploy checks it is there before CloudFormation runs. Repositories under several GitHub owners (fine-grained tokens are per owner) can add one per owner with `--owner <github-owner>` (`pipeline-builder/<orgId>/github-token/<owner>`); the deploy uses the owner's secret when it exists, else the default, and an owner secret added later takes effect on the next deploy.

## Overview

**Who this is for:** the first admin standing up an organization.

If the platform isn't deployed yet, start here — [`infra provision`](pipeline-manager.md#installing-the-platform-infra-provision) is the recommended installer and covers most of the setup below in one command. If you deployed by hand, or you are onboarding an *additional* organization onto a running platform, the numbered steps are the manual path.

## How it works

There are two routes to the same end state, and which one you took decides how many of the steps below you actually run.

| Route | What it is | What you still do by hand |
|---|---|---|
| **`infra provision`** (recommended) | One command deploys the target, registers the initial `system` admin, loads plugins/compliance/samples, and on AWS stores the service tokens and wires event reporting | Steps 2, 3, 4 and 7 — the things only you can decide |
| **Manual** | Raw `bin/setup.sh` + `init-platform.sh` | All seven steps |

Either way the sequence is the same: an admin identity exists, an organization is created under it, members and roles are granted, a credential is issued for automation, the AWS-side event path is wired, and then the first pipeline is built.

## The recommended path: `infra provision`

**[`pipeline-manager infra provision`](pipeline-manager.md#installing-the-platform-infra-provision)
is the default, recommended way to stand up the platform** — and it does far more
than deploy. In one command it deploys the target, **registers the initial `system`
admin login**, and (with the flags below) **loads the plugin catalog, compliance
rules, and sample pipeline templates**, plus wires up **event reporting** on AWS:

```bash
# Local / Minikube — deploy + register system admin + load plugins/compliance/samples
pipeline-manager infra provision --target docker \
  --admin-email admin@acme.com --admin-password 's3cret!' --with-all

# AWS (EC2/EKS) — same, plus the event-reporting bundle (store-token + setup-account)
pipeline-manager infra provision --target eks --region us-east-1 \
  --domain pipeline.example.com --hosted-zone-id Z123 \
  --admin-email admin@acme.com --admin-password 's3cret!' --with-all --with-events
```

When you provision this way, the platform-bootstrap steps are **already done** — you
don't run `init-platform.sh`, `store-token`, or `setup-account` by hand:

| What `infra provision` completes | Flag | Covers |
|---|---|---|
| Register the initial **`system` admin** login | `--admin-email` / `--admin-password` | **Step 1** |
| Load **plugins + compliance + samples** | `--with-all` | Step 1's catalog loads |
| **Store the service token** *(AWS)* | `--with-events` | **Step 5** |
| **Set up event reporting** *(AWS)* | `--with-events` | **Step 6** |

> `--init auto` is the default, so init happens automatically: on **EC2** the instance
> self-inits on first boot, on **EKS** in `setup.sh`'s final phase, and on
> **local/minikube** `provision` runs it for you. See
> [What `infra provision` handles](pipeline-manager.md#what-infra-provision-handles).

> **Per organization:** the `store-token` secrets are scoped per org
> (`pipeline-builder/{orgId}/platform`). `--with-events` covers only the org you provisioned
> with. For **each new organization** you onboard, don't re-provision — run the standalone
> [`pipeline-manager infra store-token`](#step-5--store-the-service-account-keys-aws-targets) and
> [`pipeline-manager infra setup-account`](#step-6--set-up-event-reporting-aws-targets)
> commands (Steps 5–6) to provision and wire that org's keys.

**After provisioning, skip straight to [Step 2 — Create your organization](#step-2--create-your-organization).**
Steps 1, 5, and 6 below are the **manual equivalents** — for when you deployed the
platform by hand (raw `bin/setup.sh` + `init-platform.sh`) or are onboarding an
additional organization.

---

## Configuration at a glance

| # | Step | Automated by `provision`? | Manual tool |
|---|------|---------------------------|-------------|
| 1 | Register the initial `system` admin (+ load plugins/compliance/samples) | ✅ `--admin-email/-password` + `--with-all` | `init-platform.sh` |
| 2 | Create **your** organization | — you do this | Dashboard / API |
| 3 | Invite members & assign roles | — you do this | Dashboard / API |
| 4 | Create an access key | — you do this | `auth pat` |
| 5 | Store the service-account keys *(AWS)* | ✅ `--with-events` | `infra store-token` (×4: platform, `registry:push`, `pipeline_registry:write`, `reporting:ingest`) |
| 6 | Set up event reporting *(AWS)* | ✅ `--with-events` | `infra setup-account` |
| 6b | Install a pipeline runner *(before your first Run; one per AWS account)* | — run in that account | `infra setup-account` |
| 7 | Create your first pipeline | — you do this | Dashboard / CLI / CDK |

Steps 5–6 apply to the AWS targets (EC2/EKS), where pipelines run on CodePipeline
and stream execution events back for analytics. Local/Minikube can skip them.

---

## Step 1 — Register the initial `system` admin *(manual installs only)*

**Provisioned with `infra provision`?** This is already done — skip to
[Step 2](#step-2--create-your-organization).

For a **manual install** (you ran `bin/setup.sh` yourself), `init-platform.sh`
registers the first admin into the reserved `system` organization and loads the
plugin catalog, compliance rules, and samples. Run it by hand only when you deployed
without `provision` (or provisioned with `--init manual`):

```bash
# Local / Minikube
./deploy/bin/init-platform.sh docker

# Set REAL admin credentials first on any shared/production target
PLATFORM_IDENTIFIER=admin@acme.com PLATFORM_PASSWORD='s3cret!' \
  ./deploy/bin/init-platform.sh minikube
```

> **Super-admin bootstrap:** the `system` org can only be created by an email listed in
> the platform's `BOOTSTRAP_SUPERADMIN_EMAILS`. On a fresh install, `PLATFORM_IDENTIFIER`
> **must** be in that list (the stock defaults `admin@internal` align). If you set a custom
> identifier, add it to `BOOTSTRAP_SUPERADMIN_EMAILS` and restart the platform first, or the
> registration is rejected (`403`). See [Post-Deploy: Initialize Platform](README.md#post-deploy-initialize-platform).

**Then log in** — from the dashboard (browse to your platform URL), or from the CLI:

```bash
# Prints a short code and opens your browser to approve it. The session is
# stored in ~/.pipeline-manager/credentials.json, so later commands just work.
pipeline-manager auth login --url https://platform.example.com
```

The CLI has no password flag: it signs in through the browser with the
[device authorization grant](authentication.md#cli-sign-in-by-device-authorization-rfc-8628),
so the same SSO and step-up rules apply to a terminal sign-in as to the dashboard.

See [Authentication & SSO](authentication.md) to add social login or enterprise SSO.

---

## Step 2 — Create your organization

`infra provision` sets up the `system` org and the shared catalog, but **your** tenant
organization is still yours to create — this is where onboarding a new org really begins.
Organizations are the isolation boundary — pipelines, plugins, compliance rules, quotas,
secrets, and billing are all scoped to one. The creator becomes the **owner**.

**Dashboard:** open the **Organizations** page → **Create Organization**.

**API:**

```bash
curl -X POST "$PLATFORM_BASE_URL/api/organization" \
  -H "Authorization: Bearer $PLATFORM_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"acme-platform","description":"Acme Platform Team"}'
```

The org's **slug** is generated from its name (`Acme Platform` → `acmeplatform`, a
number appended on a collision) and never changes: it is the organization every
pipeline of the org is named after, and a team's pipelines are named
`<root-slug>-<team-slug>` (see [Pipeline naming](developer-guide.md#pipeline-naming)).

Nested **teams** (an org under a parent) are created from the **Members** page →
**Create Team**. See [Org → Team Hierarchy](README.md#teams-org--team-hierarchy).

---

## Step 3 — Invite members & assign roles

Invite by email from the dashboard (**Members** page) or the API. Access is granted
through **Roles** — named sets of `resource:action` permissions; a user's effective
permissions are the union of their assigned Roles. Every org seeds built-in **Admin**
and **Member** Roles (plus the **Pipeline Automation** / **Pipeline Registration** machine
Roles the Step 5 service accounts hold); admins with `roles:manage` can add custom Roles.

See [Roles & Permissions](permissions.md) for the full model and the permission catalog,
and [Feature Tiers](README.md#feature-tiers) for what each tier/seat count unlocks.

---

## Step 4 — Create an access key

An [access key](authentication.md#access-keys-opaque-verified-by-exchange) is a
long-lived credential for CLI/CI/automation — it is what CI should hold, since a
session token expires in minutes. Creation is
[step-up](authentication.md#step-up-re-authentication-every-account)-gated, and the
CLI earns that step-up in the **browser** as part of the same device sign-in, so
nothing sensitive is typed at the prompt:

```bash
pipeline-manager auth pat --name ci --expires-days 30 --org <orgId>
```

The command prints an `export PLATFORM_TOKEN=pb_pat_…` line — capture it into your CI
secret store **now**: only the key's hash is kept, so it is never shown again. Bind it
to a specific org with `--org`, and use `--quiet` to print only the export line for
`eval`.

The key is opaque — it carries nothing you can read, and each service trades it at
platform for a 5-minute token. That is what makes revoking it (Dashboard → API
Tokens → Access keys) take effect everywhere within five minutes, and what keeps the
page's "last used" accurate. Rotate before expiry; the page flags a key expiring
within 14 days, and one that has never been used.

---

## Step 5 — Store the service-account keys *(AWS targets)*

**Provisioned with `--with-events`?** This is already done — skip to
[Step 7](#step-7--create-your-first-pipeline).

> The in-app **setup guide** surfaces this same `store-token` → `setup-account`
> sequence, with a region field and a with/without-DORA toggle — on the AWS targets
> only (`DEPLOY_TARGET=aws-ec2`/`aws-eks`). Org admins see it once as a popup on the
> dashboard (until an admin chooses "Done — don't show again"; "Remind me later"
> holds it off for a day), and it stays on the **Downloads** page with live progress:
> which of the four keys below exist, and whether events are arriving.

CodeBuild and the event-ingestion Lambda each read a
**service-account key** from AWS Secrets Manager (under `pipeline-builder/{orgId}/…`)
— a machine identity owned by the org, not your own token. If you didn't pass
`--with-events`, provision them by hand:

```bash
export PLATFORM_BASE_URL=https://pipeline.example.com
pipeline-manager auth login      # or export an access key as PLATFORM_TOKEN
# Issuing a key is step-up gated. In a terminal, store-token asks you to approve in
# the browser (passkey, SSO, Google/GitHub or password); in CI, export
# PLATFORM_PASSWORD. --step-up totp prompts for an authenticator code instead.

pipeline-manager infra store-token --expires-days 30 --region us-east-1
pipeline-manager infra store-token --scope registry:push --region us-east-1
pipeline-manager infra store-token --scope pipeline_registry:write --region us-east-1
pipeline-manager infra store-token --scope reporting:ingest --region us-east-1
```

Each run confirms it's you **once** (the platform issues the key in a single
step-up-gated call), so a passwordless account approves four times in the browser —
once per key.

> **No terminal and no password** (a script, an SSO-only account)? Issue the key in
> the web UI on the organization's **Service accounts** page, then hand it over
> without a password:
>
> ```bash
> pipeline-manager infra store-token --scope reporting:ingest --from-key - --region us-east-1
> ```
>
> Paste the key and press Ctrl-D. The CLI checks it is on the right account with the
> right scope, replaces it with a fresh key, and retires the pasted one — what ends up
> in Secrets Manager never passed through your clipboard.

The **account connector** (`infra setup-account`, step 6) rotates every stored key
daily so none lapses — the event Lambda depends on it. Without a connector, re-run
`store-token` before expiry. Full detail: [Store Service Credentials](aws-deployment.md#2-store-service-credentials).

> The `pipeline_registry:write` key lets a deployed pipeline register itself
> (`pipeline deploy --store-tokens`); the platform key cannot, and event ingest
> attributes events to an org through that registry.

> The `registry:push` one is not optional on AWS: synth wires that secret into
> every build image's pull credentials, so a pipeline deployed without it cannot
> start its builds.

> After a fresh deploy, re-run `store-token` before publishing plugins/pipelines —
> a fresh install has no service accounts yet, and image pulls will `401`.

---

## Step 6 — Set up event reporting *(AWS targets)*

**Provisioned with `--with-events`?** This is already done — skip to
[Step 7](#step-7--create-your-first-pipeline).

Otherwise, deploy the EventBridge → SQS → Lambda pipeline that streams
CodePipeline/CodeBuild execution events into the reporting service — this powers the
**Reports** dashboard (success rates, stage performance, DORA):

```bash
export PLATFORM_BASE_URL=https://pipeline.example.com
pipeline-manager infra setup-account --region us-east-1
```

It creates (or updates) the account's connector stack — `pipeline-builder-runner-<connectorId>`, or `pipeline-builder-reporting-<orgId>` with `--no-runner` — whose reporting part is an EventBridge rule + SQS + DLQ + Lambda.
The Lambda authenticates with the `reporting:ingest` service-account key from Step 5 — which it exchanges for a short-lived token per batch — so run Step 5 first. **`--scope reporting:ingest` is required:** without it the Lambda reads the platform key, which carries no scope, and the reporting service refuses every batch with 403 ("Token must carry the 'reporting:ingest' scope").

> **Measured lead time (optional — `--dora`):** add `--dora` to also resolve
> source commit timestamps in your AWS account, so the Reports page shows **measured**
> commit→deploy lead time (the fourth DORA metric). **Why it's a separate opt-in:**
> deployment frequency, change-failure rate, and MTTR all work without it — only lead
> time needs it, and it's off by default because it adds an SCM call + a
> `pipeline-builder/<orgId>/github-token` secret read on every deploy event (latency/cost). Enable it for orgs on the
> **Advanced Reporting** add-on; with it off, lead time simply reports `unknown`. Re-run
> `setup-account --dora` any time to toggle.

> **Privacy:** the Lambda runs inside your AWS account and forwards only execution
> telemetry (pipeline id, stage/action, status, timing, commit). Your **AWS account
> number and the pipeline ARN are never forwarded** — see
> [What is (and isn't) forwarded](aws-deployment.md#what-is-and-isnt-forwarded-to-the-platform).

Full detail: [Deploy EventBridge Reporting Infrastructure](aws-deployment.md#3-set-up-the-account-connector-reporting) · [DORA Metrics](dora-metrics.md).

---

## Step 6b — Install a pipeline runner *(before your first Run)*

**Install a runner before you run your first pipeline.** Runners are the only
way the platform starts and stops pipelines: it never has pipelines in its own
AWS account and holds no CodePipeline access, so Run on a pipeline whose
account has no runner answers `NO_RUNNER` and links back here. `provision` does
not install one, because the runner lives in the account your pipelines deploy
to, with that account's credentials.

A runner is a small Lambda in **your** account. The platform queues run
requests and pushes them, signed, to the runner's Function URL; the runner finds
the pipeline by its `pb.pipeline-id` tag and starts or stops it with its own
role. The platform holds no AWS access to the account, no account number, and
the runner holds no platform credential. **One runner per AWS account per
organization** covers every region it lists; `setup-account` refuses a second one
of your org in an account and warns when another org's runner is already there
(a shared AWS account is a shared trust boundary: give each org distinct
`--allowed-prefixes` values). Run this once per AWS account, with
credentials for that account (an org admin with `org_settings:write`; it asks
for a step-up):

```bash
export PLATFORM_BASE_URL=https://pipeline.example.com
pipeline-manager auth login
pipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2 --name "Prod — US East"
```

It registers the runner with the platform, deploys its stack and runs a test.
Your organization's first runner also creates its **runner signing key**: every
run request is signed with it, and only your org's runners trust it. View and
rotate it on the **Signing key** card, or with
`pipeline-manager runner signing-key status|rotate|finish`. A team uses its
parent's shared runners and key with no setup; a team's first runner creates
its top-level organization's key if that organization has none yet. Manage runners under **Settings → Organization → Pipelines → Pipeline runners**;
remove one with `pipeline-manager infra remove-account`.

**Let the dashboard deploy new pipelines (optional).** Add `--deploy` to
`setup-account` (after `infra store-token --scope registry:push --region <stack-region>`
and `infra bootstrap` in each allowlisted region, or pass `--bootstrap`) and the runner can also deploy a
never-deployed pipeline into its account: the create form's **Create and deploy**
(its **Deploy with** shows the runner) and a new pipeline's page then offer
**Deploy to *runner* (*region*)** behind a step-up, with no AWS credentials on
your machine. Deploying needs a two-factor session (sign in with a passkey or an
authenticator app), and you get an inbox notification when the deploy finishes. No CLI at hand? A runner without deploys shows **Enable deploys in
AWS**, which opens its stack's Update page in the CloudFormation console with
`EnableDeploy=true` and the checklist to finish first. What a deploy may
create is limited by the account's CDK bootstrap execution policy. Full detail:
[Deploying a pipeline through a runner](aws-deployment.md#deploying-a-pipeline-through-a-runner).

Prefer no
inbound endpoint? Use `pipeline-manager pipeline run --id <pipelineId>` (and
`pipeline stop`) with your own AWS credentials instead. Full detail:
[Cross-account pipeline runner](aws-deployment.md#cross-account-pipeline-runner).

> Runners are available to every org; there is no feature to request and
> nothing for the platform operator to configure.

---

## Step 7 — Create your first pipeline

Five ways in — pick whichever fits ([Developer Guide → Five Ways](developer-guide.md#five-ways-to-create-a-pipeline)):

- **Dashboard** visual builder, or **AI prompt** ("build a Node service pipeline for …").
- **Golden-path template** — instantiate a governed starter by filling a few inputs ([Templates](templates.md#golden-pipeline-templates)).
- **CLI** — `pipeline-manager pipeline create` then `pipeline synth` / `pipeline deploy` (needs [local deploy prerequisites](pipeline-manager.md#prerequisites-for-local-pipeline-deploys)).

A pipeline created in the dashboard is a config until it is deployed. With a
deploy-enabled runner (Step 6b) the create flow deploys it for you; otherwise
deploy it with `pipeline-manager pipeline deploy --id <pipelineId>`. A pipeline
generated from a Git URL reads the repository through an **AWS CodeConnections
connection**: create one for your Git provider in the AWS console (Developer
Tools → Settings → Connections) before you start, and paste its ARN into the
review's **Source connection**. For a GitHub repository, DORA lead time
(`setup-account --dora`) still reads a GitHub token from
`pipeline-builder/<orgId>/github-token` in the deploy account — the connection
does not cover commit lookups ([DORA Metrics](dora-metrics.md#3-turn-on-lead-time-if-you-want-it)).
The review's automatic **Check** says what would
refuse the create before you click it ([Developer Guide → AI Prompt](developer-guide.md#2-ai-prompt)).
- **CDK** construct ([CDK Usage](cdk-usage.md)) or **REST API** ([API Reference](api-reference.md)).

If you provisioned with `--with-all`, the language [Samples](samples.md) are already
loaded as a starting point — remember each GitHub-source sample needs the org's
`pipeline-builder/<orgId>/github-token` secret (`pipeline-manager infra store-github-token --region <region>`;
[sample prerequisites](samples.md#2-create-the-github-source-token)).

---

## Verify

- **Login works** — dashboard loads; `pipeline-manager status` is green.
- **Catalog loaded** — plugins, compliance rules, and samples appear (from `provision --with-all` or `init-platform.sh`).
- **Org is active** — it appears on the Organizations page; you're the owner.
- **Token stored** *(AWS)* — `pipeline-manager audit tokens` shows the platform token, not expiring soon.
- **Events flowing** *(AWS)* — after a pipeline runs, the **Reports** page shows executions, and the connector's reporting line on the **Pipeline runners** page shows a recent last event with 0 failed.

## Next steps

- Didn't load the catalog at provision time? [`infra provision --with-all`](pipeline-manager.md#what-infra-provision-handles) or `init-platform.sh` loads plugins/compliance/samples.
- Enforce standards before pipelines are created: [Compliance](compliance.md).
- Add [add-on bundles](billing-bundles.md) / [discounts](billing-discounts.md) to raise pooled caps.
- Operate it: [Deploy Operations runbook](deploy-operations.md).
