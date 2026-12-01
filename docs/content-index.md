---
layout: default
title: Content Index
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Content Index

A back-of-book **topic index** for the docs: find *where* a subject is covered, by keyword, including common synonyms.

## Highlights

- **This is an index, not a guide.** Each entry points at a specific doc **and section**.
- **Search it, don't read it.** `Ctrl/Cmd-F` on this page jumps straight to a keyword.
- **Synonyms are included on purpose** — look up "mTLS", "secret naming", "buildArgs" or "SSO" and you land in the right place.
- **For a guided table of contents** use [docs/README.md](README.md) instead.
- **It is curated, not generated.** Adding a doc or a major section means adding a line here.

## Overview

Scan for the term you would search for. Entries are grouped A–Z by the word you are most likely to reach for, with cross-references where a subject has more than one common name.

For the narrative table of contents see [docs/README.md](README.md); for the full grammar or reference of a feature, follow the links below into that feature's own page.

## How it works

1. **Find your term** in the alphabetical sections below.
2. **Each line names the subject**, then links to the doc and the exact section that covers it.
3. **A "see" line is a synonym redirect** — follow it to the canonical entry.
4. **Several links on one line** mean the subject is genuinely split across docs, listed in the order most people need them.

## Configuration

Nothing here is configured — this page is a lookup surface. The maintenance rules:

1. **When you add a doc, or a major section to an existing one, add a line here**, so the subject stays findable.
2. **Point at the section, not just the file.** An entry that lands someone at the top of a 1,000-line reference has not done its job.
3. **Add the synonyms you would have searched for**, not only the term the doc happens to use.

## A

- **Access control / visibility (private vs org vs public)** — [Permissions](permissions.md#the-model), [CDK: IAM Roles](cdk-usage.md#iam-roles)
- **Access key (`pb_pat_…`, the CLI/automation credential)** — [Onboarding: Create an access key](onboarding.md#step-4--create-an-access-key), [Authentication: Access keys](authentication.md#access-keys-opaque-verified-by-exchange), [Pipeline Manager: auth](pipeline-manager.md#auth--infrastructure)
- **Account connector (`setup-account` / `remove-account`, runner + reporting + key renewal per AWS account)** — [AWS: Cross-account pipeline runner](aws-deployment.md#cross-account-pipeline-runner), [AWS: Set up the account connector](aws-deployment.md#3-set-up-the-account-connector-reporting), [Onboarding: Install a pipeline runner](onboarding.md#step-6b--install-a-pipeline-runner-before-your-first-run), [CLI: Run pipelines through a runner](pipeline-manager.md#run-pipelines-through-a-runner)
- **Admin consoles (pgAdmin, Mongo Express, Grafana, Kiali, RustFS)** — [Env vars: Admin consoles](environment-variables.md#admin-consoles-infrastructure), [Deploy Operations: Operator consoles](deploy-operations.md#operator-consoles-all-five)
- **AI pipeline generation (prompt → pipeline)** — [Developer Guide: AI Prompt](developer-guide.md#2-ai-prompt), [API: AI Generation](api-reference.md#ai-generation), [AI Plugins](plugins/ai.md)
- **Ambient mesh** — see **Service mesh** → [Service Mesh](service-mesh.md#why-ambient-not-sidecars)
- **API reference (REST endpoints)** — [API Reference](api-reference.md#endpoints)
- **Architecture / system diagram / data flow** — [Architecture Flow](architecture-flow.md#system-architecture), [Service topology](service-mesh.md#architecture)
- **Artifact passing between steps** — [CDK: Artifact Passing](cdk-usage.md#artifact-passing-between-steps), [Artifact & Registry Plugins](plugins/artifact.md)
- **Audit events / audit log / tamper-evidence** — [Audit Events](audit-events.md), [Integrity](audit-events.md#integrity--tamper-evidence), [Action catalog](audit-events.md#action-catalog)
- **Application logs / log search / log download** — [Logs](observability-logs.md), [Search syntax](observability-logs.md#searching), [Downloading](observability-logs.md#downloading), [Masking](observability-logs.md#what-gets-masked)
- **Authentication (login, JWT, OAuth)** — [Authentication & SSO](authentication.md), [Env vars: Authentication](environment-variables.md#authentication)
- **Sessions, devices and machine credentials** — [Authentication: Sessions, devices and machine credentials](authentication.md#sessions-devices-and-machine-credentials), [Authentication: Token claims](authentication.md#token-claims-what-a-request-proves), [API: Account & Sessions](api-reference.md#account--sessions)
- **AWS deployment** — [AWS Deployment](aws-deployment.md), [EC2](aws-deployment.md#ec2), [EKS](aws-deployment.md#eks)
- **AWS Marketplace (setup walkthrough)** — [Billing Providers: AWS Marketplace](billing-providers.md#aws-marketplace)
- **AWS Marketplace (metering, private offers)** — [Billing Discounts: Marketplace](billing-discounts.md#aws-marketplace--private-offers-handled-in-aws-not-in-app), [Env vars: Marketplace metering](environment-variables.md#aws-marketplace-metering--credit-realization)

## B

- **Backups & disaster recovery** — [Deploy Operations: Backups & DR](deploy-operations.md#backup-and-restore-are-one-implementation), [RPO and RTO](deploy-operations.md#rpo-and-rto), [What is NOT backed up](deploy-operations.md#what-is-not-backed-up)
- **Billing (plans, usage, credits)** — [Organization Benefits: Billing](organization-benefits.md#organizations-teams--billing), [Env vars: Billing](environment-variables.md#billing)
- **Billing providers (Stripe / AWS Marketplace setup)** — [Billing Providers](billing-providers.md)
- **Business hours / response clock / holidays** — [Support: The response clock](support.md#the-response-clock), [Env vars: SUPPORT_BUSINESS_HOURS_*](environment-variables.md)
- **Build health (per-pipeline stage success rate + timing percentiles)** — [DORA Metrics: Build health](dora-metrics.md#build-health)
- **Build queue (BullMQ / KEDA scaling)** — [Env vars: Build Queue](environment-variables.md#build-queue), [Mesh: Queues, KEDA & buildkit](service-mesh.md#queues-keda--buildkit)
- **Build types (Dockerfile vs shared base)** — [Architecture: Build Types](architecture-flow.md#build-types), [Plugins: Build Types](plugins/README.md#build-types)
- **buildArgs (Docker build args, templatable)** — [Templates: build plugin with buildArgs](templates.md#example-build-plugin-with-buildargs)
- **BuilderProps (pipeline JSON shape)** — [CDK: BuilderProps Reference](cdk-usage.md#builderprops-reference), [Architecture: BuilderProps Structure](architecture-flow.md#builderprops-structure-stored-as-json-in-props-column)
- **BuildKit (rootless) / why rootless** — [Env vars: Why rootless BuildKit](environment-variables.md#why-rootless-buildkit)
- **Bundles / add-on packs (seats, pipelines, API)** — [Billing Add-on Bundles](billing-bundles.md)

## C

- **Caching (server-side)** — [Env vars: Caching](environment-variables.md#caching)
- **CDK construct / Infrastructure-as-Code** — [CDK Usage Guide](cdk-usage.md), [Infrastructure Plugins](plugins/infrastructure.md)
- **CLI (pipeline-manager)** — [Pipeline Manager (CLI)](pipeline-manager.md), [Command reference](pipeline-manager.md#command-reference)
- **CodeBuild step configuration** — [Metadata Keys: CodeBuild Step](metadata-keys.md#codebuild-step-configuration)
- **CodeCommit source** — [CDK: CodeCommit](cdk-usage.md#codecommit)
- **CodeConnections inspection (read a private repository through a connection, via CodeBuild)** — [Developer Guide: AI Prompt](developer-guide.md#2-ai-prompt), [Repository codes](error-handling.md#pipeline-source-and-repository-codes)
- **CodePipeline configuration** — [Metadata Keys: CodePipeline](metadata-keys.md#codepipeline-configuration)
- **CodeStar connection (GitHub/Bitbucket/GitLab)** — [CDK: CodeStar Connection](cdk-usage.md#codestar-connection-github-bitbucket-gitlab)
- **Compliance / policy-as-code / rules** — [Compliance Service](compliance.md), [Rule Schema](compliance.md#rule-schema), [Enforcement](compliance.md#enforcement)
- **Compute size (LARGE/MEDIUM)** — [Developer Guide: Custom Compute Size](developer-guide.md#custom-compute-size), [Metadata Keys: Build Environment](metadata-keys.md#build-environment)
- **Cross-account deployment** — [CDK: Cross-Account Deployments](cdk-usage.md#cross-account-deployments)
- **Cron / scheduled operator audits, drift** — [Pipeline Manager: Schedule drift detection](pipeline-manager.md#schedule-drift-detection-cron)

## D

- **Databases (Postgres, Mongo, Redis config)** — [Env vars: Databases](environment-variables.md#databases)
- **Deploy plugins (cloud, k8s, serverless)** — [Deploy Plugins](plugins/deploy.md)
- **Deployment modes (public vs private)** — [AWS Deployment: Deployment modes](aws-deployment.md#deployment-modes-public-vs-private)
- **Deploy operations runbook** — [Deploy Operations](deploy-operations.md)
- **Disaster recovery (RPO, what is NOT backed up)** — [Deploy Operations: What the data tier actually is](deploy-operations.md#what-the-data-tier-actually-is), [RPO and RTO](deploy-operations.md#rpo-and-rto), [What is NOT backed up](deploy-operations.md#what-is-not-backed-up), [Enabling the EKS backup CronJob](deploy-operations.md#eks--enabling-the-nightly-cronjob)
- **Developer guide / getting started (dev)** — [Developer Guide](developer-guide.md), [Five ways to create a pipeline](developer-guide.md#five-ways-to-create-a-pipeline)
- **Developer portal (catalog ownership, scorecards)** — [Developer Portal](developer-portal.md)
- **Discounts / promo codes / referrals** — [Billing Discounts](billing-discounts.md), [Promotions](billing-discounts.md#promotions)
- **Docker registry (config, tags)** — [Env vars: Docker Registry](environment-variables.md#docker-registry), [Registry audit events](audit-events.md#registry-structured-log-events)
- **Delivery report for a manager (scheduled, frozen snapshot)** — [Stakeholder Reports](stakeholder-reports.md)
- **DORA metrics (deploy freq, lead time, MTTR, CFR)** — [DORA Metrics](dora-metrics.md), [Performance levels](dora-metrics.md#performance-levels)
- **Drift detection (CloudFormation stacks)** — [AWS Deployment: Drift Detection](aws-deployment.md#drift-detection-audit-stacks)

## E

- **EBS volume / expanding storage** — [AWS Deployment: Expanding EBS Volume](aws-deployment.md#expanding-ebs-volume)
- **EC2 deployment** — [AWS Deployment: EC2](aws-deployment.md#ec2)
- **EKS deployment** — [AWS Deployment: EKS](aws-deployment.md#eks), [EKS vs other k8s targets](aws-deployment.md#eks-vs-the-other-k8s-targets)
- **Egress (external, allow-any)** — [Service Mesh: External egress](service-mesh.md#external-egress)
- **Email / SES (sending, bounces, sandbox)** — [Notifications: Platform outbound email](notifications.md#platform-outbound-email), [SES on the AWS targets](notifications.md#ses-on-the-aws-targets), [AWS Deployment: Email (SES)](aws-deployment.md#email-ses), [Env vars: Email](environment-variables.md#email)
- **`EMAIL_ENABLED` is off (invitations, verification, submissions silently do nothing)** — [Notifications: Symptoms](notifications.md#symptoms)
- **Event reporting / `setup-account` (EventBridge → SQS → Lambda, regional forwarders, reporting health)** — [Onboarding: Set up event reporting](onboarding.md#step-6--set-up-event-reporting-aws-targets), [AWS: EventBridge Reporting](aws-deployment.md#3-set-up-the-account-connector-reporting)
- **Encryption (per-team secret, KMS)** — [Metadata Keys: Encryption](metadata-keys.md#encryption), [Env vars: Multi-team secret encryption](environment-variables.md#multi-team-secret-encryption)
- **Environment variables (full reference)** — [Environment Variables](environment-variables.md)
- **Error handling / typed errors / error catalog** — [Error Handling Convention](error-handling.md), [Template error catalog](templates.md#error-catalog)
- **Exemptions (compliance waivers)** — [Compliance: Exemptions](compliance.md#exemptions)

## F

- **Failure behavior (fail / warn / ignore)** — [Developer Guide: Failure Behavior Options](developer-guide.md#failure-behavior-options)
- **Flaky stages (failed, then passed on retry)** — [DORA Metrics: Pipeline failure insights](dora-metrics.md#pipeline-failure-insights)
- **Feature tiers (developer/pro/team/business/enterprise)** — [Docs: Feature Tiers](README.md#feature-tiers), [Organization Benefits](organization-benefits.md)
- **Filters (template `| default`, `| number`, `| bool`, `| json`)** — [Templates: Filters](templates.md#filters)

## G

- **Generate from Git (Git URL → pipeline, source connection, private repositories)** — [Developer Guide: AI Prompt](developer-guide.md#2-ai-prompt), [AI generation codes](error-handling.md#ai-generation-codes)
- **GitHub source / token** — [CDK: GitHub](cdk-usage.md#github), [Samples: GitHub source token](samples.md#2-create-the-github-source-token)
- **Golden-path templates (reusable starters)** — [Developer Portal: Golden-path templates](developer-portal.md#golden-path-templates), [Templates: Golden pipeline templates](templates.md#golden-pipeline-templates)
- **Grafana (operator dashboards)** — [Deploy Operations: Operator consoles](deploy-operations.md#operator-consoles-all-five), [Provisioned dashboards](deploy-operations.md#provisioned-dashboards), [Platform health](deploy-operations.md#the-platform-health-dashboard), [Product health](deploy-operations.md#the-product-health-dashboard)
- **Grammar (template syntax)** — [Templates: Grammar](templates.md#grammar)

## I

- **IAM roles (pipeline / step / action, OIDC)** — [CDK: IAM Roles](cdk-usage.md#iam-roles), [Metadata Keys: IAM Role](metadata-keys.md#iam-role-configuration), [Samples: IAM Role Levels](samples.md#the-three-iam-role-levels)
- **Impersonation (sysadmin view-as-user, read-only)** — [Permissions: Impersonation](permissions.md#impersonation-view-as-user), [Audit: admin.impersonate.start](audit-events.md#action-catalog)
- **Impersonation policy (consent, open, emergencies only)** — [Permissions: Administrator access policy](permissions.md#administrator-access-policy)
- **Image signing (plugin images, cosign, digest pinning)** — [Plugins: Supply Chain](plugins/README.md#supply-chain-sbom-signature-provenance), [Architecture: Plugin Upload & Build](architecture-flow.md#flow-1-plugin-upload--build), [Env vars: Plugin-image signing](environment-variables.md#plugin-image-signing-cosign--image-registry-signs-plugin-verifies), [Runbook: Plugin-signing key](runbooks/secret-rotation.md#plugin-signing-key)
- **Incident reporting setup (admin UI, self-serve token, per-org window)** — [Admin UI](incidents-webhook.md#admin-ui), [Getting a token](incidents-webhook.md#getting-a-token-self-serve), [Per-org window](incidents-webhook.md#per-org-correlation-window)
- **Incident webhook — Alertmanager adapter (native payload)** — [Alertmanager adapter](incidents-webhook.md#alertmanager-adapter-native)
- **Incident webhook (PagerDuty/Datadog/Alertmanager → automated CFR + MTTR)** — [Incident Webhook](incidents-webhook.md), [Correlation window](incidents-webhook.md#correlation-window)
- **Infrastructure plugins (CDK synth, multi-region)** — [Infrastructure Plugins](plugins/infrastructure.md)
- **Initialize platform (post-deploy)** — [AWS Deployment: Initialize the Platform](aws-deployment.md#1-initialize-the-platform), [Docs: Post-Deploy](README.md#post-deploy-initialize-platform)
- **Interpolation (mixed literal + `{{ }}`)** — [Templates: Grammar](templates.md#grammar), [plugin `pipeline.*` interpolation](templates.md#example-plugin-spec-with-pipeline-interpolation)
- **Isolation (multi-team / per-org)** — [Architecture: Multi-Team Isolation](architecture-flow.md#multi-team-isolation), [Plugins: Multi-Organization Isolation](plugins/README.md#multi-organization-isolation)
- **Istio** — see **Service mesh** → [Service Mesh (Istio Ambient)](service-mesh.md)

## K

- **KEDA (autoscaling the build queue)** — [Service Mesh: Queues, KEDA & buildkit](service-mesh.md#queues-keda--buildkit)
- **Kiali (Istio mesh console)** — [Service Mesh: Kiali](service-mesh.md#kiali-mesh-console)
- **Kubernetes deploy plugins** — [Deploy Plugins: Kubernetes](plugins/deploy.md#kubernetes)

## L

- **Language plugins / version managers** — [Language Plugins](plugins/language.md)
- **Lead notes on a report (the summary a manager reads first)** — [Stakeholder Reports: Why it is not just "the dashboard, emailed"](stakeholder-reports.md#why-it-is-not-just-the-dashboard-emailed)
- **Lead time (DORA)** — [DORA Metrics: How each metric is defined](dora-metrics.md#how-each-metric-is-defined)
- **Lead time unknown (why, and the fix)** — [DORA Metrics: Why lead time is unknown](dora-metrics.md#why-lead-time-is-unknown)
- **LEAN mode (trim footprint — minikube & ec2)** — [Service Mesh: LEAN mode](service-mesh.md#lean-mode-trimming-the-footprint)
- **Log tenancy (per-org isolation, `_infra`)** — [Logs: what you can see](observability-logs.md#what-you-can-see), [Operating](observability-logs.md#configuration)

## M

- **Metadata keys (all scopes)** — [Metadata Keys](metadata-keys.md), [Scope Levels](metadata-keys.md#scope-levels)
- **Monitoring plugins** — [Monitoring Plugins](plugins/monitoring.md)
- **mTLS (mutual TLS between services)** — [Service Mesh: mTLS posture](service-mesh.md#mtls-posture)
- **Multi-region strategies (sequential/parallel/canary)** — [Infrastructure Plugins: Multi-Region](plugins/infrastructure.md#multi-region-strategies)
- **Multi-team / RLS context** — [Env vars: Multi-team RLS context](environment-variables.md#multi-team-rls-context)

## N

- **Network / VPC configuration** — [CDK: VPC and Network](cdk-usage.md#vpc-and-network-configuration), [Metadata Keys: Network](metadata-keys.md#network-configuration)
- **Notifications (email, Slack, webhooks, in-app)** — [Notifications](notifications.md), [Platform: outbound email](notifications.md#platform-outbound-email), [Alertmanager and ops-team Slack](notifications.md#platform-alertmanager-and-ops-team-slack), [Alert destinations](notifications.md#organization-alert-destinations), [Symptoms](notifications.md#symptoms), [Compliance: Notifications](compliance.md#notifications), [Notification Plugins](plugins/notification.md), [Developer Guide: Slack Notifications](developer-guide.md#adding-slack-notifications)
- **Notification preferences (per user, ecosystem email opt-outs)** — [Notifications: Per-user preferences](notifications.md#per-user-preferences)

## O

- **OAuth / social login** — [Authentication: OAuth social login](authentication.md#oauth-social-login-platform-wide), [Env vars: OAuth](environment-variables.md#oauth--social-login-optional)
- **OIDC (enterprise SSO, IAM role trust)** — [Authentication: Per-org SSO](authentication.md#per-org-enterprise-sso), [CDK: Role Types](cdk-usage.md#role-types)
- **Onboarding a new organization (initial login → PAT → events)** — [Onboarding](onboarding.md)
- **On-call paging (PagerDuty, support criticals)** — [On-call Paging](oncall-paging.md)
- **Organizations / teams / hierarchy** — [Docs: Organizations](README.md#organizations), [Organization Benefits](organization-benefits.md), [Permissions: Teams](permissions.md#teams)

## P

- **Pagination & limits** — [Env vars: Pagination & Limits](environment-variables.md#pagination--limits), [API: Common Query Parameters](api-reference.md#common-query-parameters)
- **Permissions / RBAC / roles** — [Roles & Permissions](permissions.md), [Permission catalog](permissions.md#permission-catalog)
- **Permission contract (route → permission table)** — [Permission Contract](permission-contract.md), [Review rule](permission-contract.md#review-rule), [Testing: The permission contract](testing.md#the-permission-contract)
- **Pipeline creation (5 ways)** — [Developer Guide: Five Ways](developer-guide.md#five-ways-to-create-a-pipeline), [Docs: Creating Pipelines](README.md#creating-pipelines)
- **Pipeline runner** — see *Account connector*; [AWS: Linking pipelines to runners](aws-deployment.md#linking-pipelines-to-runners), [Runner metrics and alerts](aws-deployment.md#runner-metrics-and-alerts)
- **Plugins (catalog, categories, structure)** — [Plugin Catalog](plugins/README.md), [Categories](plugins/README.md#categories), by type: [AI](plugins/ai.md) · [Artifact](plugins/artifact.md) · [Deploy](plugins/deploy.md) · [Infrastructure](plugins/infrastructure.md) · [Language](plugins/language.md) · [Monitoring](plugins/monitoring.md) · [Notification](plugins/notification.md) · [Quality](plugins/quality.md) · [Security](plugins/security.md) · [Testing](plugins/testing.md)
- **Plugin ecosystem — publishing (publishers, listings, publish requests, trust tiers, Verified)** — [Plugin Publishing](plugin-publishing.md), [Plugins: Publishing to the ecosystem](plugins/README.md#publishing-to-the-ecosystem), [Architecture: Publishing](architecture-flow.md#flow-1b-publishing-to-the-plugin-ecosystem), [Runbook: Ecosystem moderation](runbooks/ecosystem-moderation.md)
- **Plugin installs / consumption policy / trust tiers / version policies** — [Installing Plugins](plugin-installing.md), [Installs](plugin-installing.md#installs), [Consumption policy](plugin-installing.md#consumption-policy), [Trust tiers](plugin-installing.md#trust-tiers), [Resolution order](plugin-installing.md#resolution-order)
- **Plugin contract (requiredMetadata / requiredVars / metadataTypes)** — [Templates: Plugin contract](templates.md#plugin-contract-declare-your-requirements)
- **Policies (compliance)** — [Compliance: Policies](compliance.md#policies)
- **Private repositories (stored GitHub token, pasted token, CodeConnections, generate without inspecting)** — [Developer Guide: AI Prompt](developer-guide.md#2-ai-prompt), [`REPOSITORY_*` codes](error-handling.md#pipeline-source-and-repository-codes)
- **Provenance (SLSA, BuildKit `mode=min`)** — [Plugins: Supply Chain](plugins/README.md#supply-chain-sbom-signature-provenance)
- **Postgres failover / promoting the standby / primary is gone** — [Runbook: Postgres Failover](runbooks/postgres-failover.md), [Deploy Operations: What the data tier actually is](deploy-operations.md#what-the-data-tier-actually-is), [RPO and RTO](deploy-operations.md#rpo-and-rto). Promotion is MANUAL and there is a streaming standby on every target — do not restore from the nightly dump first.
- **Postgres scaling / read replicas / replication lag / replication slots** — [Runbook: Postgres Scaling](runbooks/postgres-scaling.md), [Env vars: PG_READ_REPLICA_MIN / MAX](environment-variables.md)
- **Private vs public deployment** — [AWS Deployment: Deployment modes](aws-deployment.md#deployment-modes-public-vs-private)
- **Product metrics (deliveries, sign-ins, scanning, quota, AI spend)** — [Deploy Operations: The `Product health` dashboard](deploy-operations.md#the-product-health-dashboard)
- **Promotions / referrals** — [Billing Discounts: Promotions](billing-discounts.md#promotions)

## Q

- **Quality plugins (lint, format, coverage)** — [Code Quality Plugins](plugins/quality.md)
- **Quotas & rate limiting** — [Env vars: Quotas & Rate Limiting](environment-variables.md#quotas--rate-limiting)
- **Quota metering / apiCalls / automationCalls / 429 QUOTA_EXCEEDED / exempt polling routes** — [API Quotas](quotas.md), [Billing Add-on Bundles: Pooling](billing-bundles.md#pooling-across-teams)

## R

- **Redis (config, sentinel, HA)** — [Env vars: Redis](environment-variables.md#redis)
- **Registry (Docker image registry, tag copy/delete)** — [Env vars: Docker Registry](environment-variables.md#docker-registry), [Registry audit events](audit-events.md#registry-structured-log-events)
- **Reporting (execution & plugin reports)** — [AWS Deployment: Report API](aws-deployment.md#report-api-endpoints), [API: Reporting Endpoints](api-reference.md#reporting-endpoints)
- **Roles — RBAC (org permissions)** — [Roles & Permissions](permissions.md); **Roles — IAM (AWS)** — [CDK: IAM Roles](cdk-usage.md#iam-roles)
- **Rule schema (operators, computed fields)** — [Compliance: Rule Schema](compliance.md#rule-schema)
- **Runner signing keys (per org, Ed25519)** — [Secret rotation: Runner signing keys](runbooks/secret-rotation.md#runner-signing-keys-per-org-ed25519)

## S

- **SAML 2.0 (enterprise SSO)** — [Authentication: SAML 2.0](authentication.md#saml-20), [Runbook: rotating the IdP signing certificate](runbooks/secret-rotation.md#idp-saml-signing-certificates-per-org)
- **SBOM (plugin image SPDX, signed attestation, download)** — [Plugins: Supply Chain](plugins/README.md#supply-chain-sbom-signature-provenance), [API: Plugin Service](api-reference.md#plugin-service)
- **Samples (pipeline templates + CDK examples)** — [Samples](samples.md), [Loading Samples](samples.md#1-load-the-templates)
- **Scheduled pipelines (cron/EventBridge)** — [CDK: Scheduled Pipelines](cdk-usage.md#scheduled-pipelines)
- **SCIM (directory provisioning, Okta / Entra)** — [Authentication: SCIM 2.0 provisioning](authentication.md#scim-20-provisioning), [API: SCIM 2.0](api-reference.md#scim-20-apiscimv2), [Permissions: SCIM is a scope, not a permission](permissions.md#scim-apiscimv2--a-capability-scope-not-a-permission), [Audit: SCIM provisioning](audit-events.md#action-catalog)
- **Scopes (compliance / metadata scope levels)** — [Compliance: Scopes](compliance.md#scopes), [Metadata: Scope Levels](metadata-keys.md#scope-levels)
- **Secrets — usage & injection** — [CDK: Secrets Management](cdk-usage.md#secrets-management), [Plugins: How Secrets Work](plugins/README.md#how-secrets-work), [Env vars](environment-variables.md#authentication)
- **Secret naming convention (`pipeline-builder/{orgId}/{name}`)** — [Plugins: Naming Convention](plugins/README.md#naming-convention)
- **Secrets — rotation runbook** — [Secret Rotation](runbooks/secret-rotation.md) (per-secret: JWT, refresh, at-rest master key + re-encryption tool, alert relay, registry signing key, plugin-signing key), [Deploy Operations: Secret rotation](deploy-operations.md#secret-rotation) (databases, Mongo keyfile)
- **Slack alert delivery (ops-team channels)** — [Notifications: Alertmanager and ops-team Slack](notifications.md#platform-alertmanager-and-ops-team-slack), [Env vars: Ops-team Slack alert delivery](environment-variables.md#ops-team-slack-alert-delivery) (`SLACK_CRITICAL_WEBHOOK_URL` / `SLACK_WARNING_WEBHOOK_URL`; the deploy refuses to start on a placeholder)
- **Security notifications for plugins (N30 / N31, external address, webhook)** — [Notifications: Plugin security notifications](notifications.md#organization-plugin-security-notifications)
- **Security plugins (SAST, SCA, secret detection)** — [Security Plugins](plugins/security.md)
- **Self-references (pipeline.json cross-refs)** — [Templates: pipeline-level self-references](templates.md#example-pipeline-level-self-references)
- **Service mesh (Istio ambient, mTLS, AuthZ)** — [Service Mesh](service-mesh.md), also [AWS](aws-deployment.md#service-mesh-istio-ambient) / [Ops](deploy-operations.md#service-mesh-istio-ambient)
- **Service token (`store-token`, JWT in Secrets Manager)** — [Onboarding: Store the service-account keys](onboarding.md#step-5--store-the-service-account-keys-aws-targets), [AWS: Store Service Credentials](aws-deployment.md#2-store-service-credentials)
- **Session invalidation (token revocation)** — [Permissions: Session invalidation](permissions.md#session-invalidation)
- **Source connection (picker in the create review: connection, stored GitHub token or pasted ARN)** — [Developer Guide: AI Prompt](developer-guide.md#2-ai-prompt), [CDK: CodeStar Connection](cdk-usage.md#codestar-connection-github-bitbucket-gitlab)
- **SSE / Server-Sent Events** — [Env vars: Server-Sent Events](environment-variables.md#server-sent-events)
- **SSO (single sign-on)** — see **OAuth** / **OIDC** / **SAML 2.0** / **SCIM** → [Authentication & SSO](authentication.md)
- **Stages and steps** — [CDK: Stages and Steps](cdk-usage.md#stages-and-steps)
- **Storage requirements (disk sizing)** — [AWS Deployment: Storage (EC2)](aws-deployment.md#storage-requirements), [Storage (EKS)](aws-deployment.md#storage-requirements)
- **Stripe (billing provider setup)** — [Billing Providers: Stripe](billing-providers.md#stripe), [Env vars: Stripe](environment-variables.md#stripe-billing_providerstripe)
- **Support cases / support contacts / response target / first response / CSAT** — [Support](support.md), [Billing Add-on Bundles](billing-bundles.md#the-bundles), [On-call Paging](oncall-paging.md)
- **Synth-time templating** — see **Templates** → [Templates: How it works](templates.md#how-it-works)

## T

- **Teams (org → team hierarchy, seats)** — [Docs: Teams](README.md#teams-org--team-hierarchy), [Permissions: Teams](permissions.md#teams)
- **Teardown (destroy a deployment)** — [AWS: EC2 Teardown](aws-deployment.md#teardown), [Deploy Operations: Teardown](deploy-operations.md#teardown)
- **Templates — syntax (`{{ }}`, vars, scopes)** — [Template Syntax](templates.md), [Scope reference](templates.md#scope-reference)
- **Templates — golden pipeline (starters)** — [Templates: Golden pipeline templates](templates.md#golden-pipeline-templates)
- **Testing plugins (unit, e2e, load, smoke)** — [Testing Plugins](plugins/testing.md)
- **Testing conventions (mock factories, coverage, parity tests)** — [Testing Conventions](testing.md), [Running the tests](testing.md#running-the-tests)
- **Timeouts (build, upload chain)** — [Env vars: Timeouts](environment-variables.md#timeouts)
- **TLS (certs, renewal)** — [AWS: EC2 TLS](aws-deployment.md#tls), [EKS TLS Renewal](aws-deployment.md#tls-renewal)
- **Troubleshooting** — [AWS Deployment](aws-deployment.md#troubleshooting), [Service Mesh](service-mesh.md#troubleshooting), [Templates](templates.md#troubleshooting)

## V

- **Variables / `vars` (pipeline-level template variables)** — [Templates: Scope reference](templates.md#scope-reference), [pipeline-level self-references](templates.md#example-pipeline-level-self-references)
- **Version management (plugin versions)** — [Plugins: Version Management](plugins/README.md#version-management)
- **VPC / network** — [CDK: VPC and Network](cdk-usage.md#vpc-and-network-configuration)

---

## Documents at a glance

| Document | Covers |
|---|---|
| [README](README.md) | Narrative TOC — getting started, guides, key concepts |
| [api-reference](api-reference.md) | REST endpoints per service, query params, response format |
| [architecture-flow](architecture-flow.md) | End-to-end flows: plugin build, pipeline create, synth, execution |
| [audit-events](audit-events.md) | Audit action catalog, integrity, sensitive-data scrubbing |
| [authentication](authentication.md) | OAuth social login, per-org enterprise SSO (OIDC or SAML 2.0), JIT + SCIM provisioning |
| [aws-deployment](aws-deployment.md) | EC2 & EKS deploy, public/private modes, SES, reporting |
| [billing-bundles](billing-bundles.md) | Stackable add-on packs raising pooled caps |
| [billing-discounts](billing-discounts.md) | Discount codes, promotions, referrals, Marketplace offers |
| [billing-providers](billing-providers.md) | Stripe + AWS Marketplace setup walkthroughs (keys, webhooks, entitlements, metering) |
| [quotas](quotas.md) | Which routes meter/check apiCalls vs automationCalls, exempt routes, 429 handling |
| [cdk-usage](cdk-usage.md) | BuilderProps, sources, IAM, VPC, secrets, cross-account |
| [compliance](compliance.md) | Policy-as-code rules, scans, enforcement, exemptions |
| [content-index](content-index.md) | *This page — keyword/topic index* |
| [deploy-operations](deploy-operations.md) | Ops runbook: preflight, secrets rotation, backups, teardown |
| [runbooks/secret-rotation](runbooks/secret-rotation.md) | Per-secret rotation runbooks + the `secret_rotation_previous_set` metric and alert |
| [runbooks/access-key-cutover](runbooks/access-key-cutover.md) | Issuing personal access keys and provisioning the three machine credentials an AWS install needs |
| [developer-guide](developer-guide.md) | Five ways to create a pipeline, plugin cut-and-paste patterns |
| [developer-portal](developer-portal.md) | Catalog ownership, golden-path templates, scorecards |
| [plugin-publishing](plugin-publishing.md) | Publisher profile, listings limits, publish requests, accept-or-edit metadata, review and auto-approval, pause |
| [plugin-installing](plugin-installing.md) | Trust tiers, installs and version policies, consumption policy, reviews |
| [runbooks/ecosystem-moderation](runbooks/ecosystem-moderation.md) | Ecosystem Manager runbook: queue, SLAs, two-person approval, rules, takedown, re-sign |
| [support](support.md) | Support cases, named contacts, the three response targets, the business calendar, fair use |
| [runbooks/postgres-failover](runbooks/postgres-failover.md) | Promoting the streaming standby: deciding to, the async loss window, stopping the old primary, repointing the write path, re-seeding |
| [runbooks/postgres-scaling](runbooks/postgres-scaling.md) | The three resource rungs, KEDA read replicas, lag as a shed-reads signal, the replication slot that threatens writes |
| [dora-metrics](dora-metrics.md) | Deploy freq, lead time, MTTR, change-fail rate, build health |
| [stakeholder-reports](stakeholder-reports.md) | Scheduled manager-facing reports: frozen snapshots, review/publish, recipients, share links |
| [release-notes](release-notes.md) | What changed in the reports and why your numbers moved |
| [incidents-webhook](incidents-webhook.md) | Incident webhook → automated post-deploy CFR + real MTTR |
| [environment-variables](environment-variables.md) | Every env var by subsystem |
| [error-handling](error-handling.md) | Typed `AppError` convention |
| [metadata-keys](metadata-keys.md) | All `aws:cdk:*` and step/pipeline metadata keys |
| [notifications](notifications.md) | Email, Slack, webhooks and the in-app inbox — operator switches, org settings, symptom table |
| [observability-logs](observability-logs.md) | Per-org application logs: search syntax, raw view, download, masking |
| [oncall-paging](oncall-paging.md) | PagerDuty paging for support criticals and alert-delivery meta-alerts |
| [onboarding](onboarding.md) | New-org walkthrough: initial login → org → members → access key → store-token → setup-account → first pipeline |
| [organization-benefits](organization-benefits.md) | Value story, orgs/teams/billing, impact by role |
| [permissions](permissions.md) | RBAC model, permission catalog, enforcement, sessions |
| [permission-contract](permission-contract.md) | The hand-maintained route-to-permission table and its review rule |
| [pipeline-manager](pipeline-manager.md) | CLI install, commands, workflows |
| [plugins/README](plugins/README.md) | Plugin catalog, secrets, structure, versioning |
| [samples](samples.md) | Language pipeline templates + CDK examples |
| [service-mesh](service-mesh.md) | Istio ambient, mTLS, L4 authorization, egress |
| [templates](templates.md) | `{{ }}` synth-time templating, scopes, filters, golden templates |
| [testing](testing.md) | Test conventions: mock factories, real authz gates, coverage ratchets, parity tests |
