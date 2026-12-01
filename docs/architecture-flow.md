---
layout: default
title: Architecture Flow
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Architecture Flow

How a pipeline gets from a definition in the UI to a running CodePipeline, traced end to end.

## Highlights

- **Every hop runs over mTLS.** All service-to-service and service-to-datastore traffic goes through an [Istio ambient mesh](service-mesh.md) with STRICT mutual TLS and identity-based L4 authorization; the only plaintext edges are the TLS ingress and two PERMISSIVE carve-outs.
- **Pipelines are synthesized, not interpreted.** A definition becomes a CloudFormation template via AWS CDK, then native CodePipeline + CodeBuild resources in the customer's own account.
- **A plugin is a container, and a step is a CodeBuild action** running that container's image.
- **Three build types.** A plugin can build its image at upload, ship a prebuilt image, or carry no image at all and run on CodeBuild's default.
- **Every resource is org-scoped**, from the pipeline row to the Secrets Manager path — see [Multi-Team Isolation](#multi-team-isolation).
- **The four flows are independent.** Uploading a plugin, creating a pipeline, synthesizing it and executing it each have their own failure modes and their own trail.

## Overview

Pipeline Builder is a multi-team platform for creating AWS CodePipeline CI/CD pipelines out of reusable, containerized plugins. Users define pipelines through the UI, CLI, API or CDK, and the system synthesizes them into CloudFormation templates via AWS CDK.

It ships with 118 ready-to-use plugins spanning build, test, security, quality, monitoring and infrastructure, and can also generate new plugins and pipelines from natural-language prompts via pluggable AI providers — Anthropic, OpenAI, Google, xAI and Amazon Bedrock.

This page is for engineers who need the mechanism rather than the product story. For the latter, see [Organization Benefits](organization-benefits.md).

## How it works

Four flows, in the order a new user meets them:

| Flow | Starts with | Ends with |
|---|---|---|
| **1. [Plugin upload and build](#flow-1-plugin-upload--build)** | A plugin ZIP (Dockerfile + spec) | A built, scanned, digest-pinned image in the registry |
| **1b. [Publishing to the ecosystem](#flow-1b-publishing-to-the-plugin-ecosystem)** | A version the publisher wants listed | An approved public listing other orgs can install |
| **2. [Pipeline creation](#flow-2-pipeline-creation)** | A `BuilderProps` definition | A validated, quota-counted pipeline row |
| **3. [CDK synthesis](#flow-3-cdk-synthesis-pipeline-to-cloudformation)** | That stored definition | A CloudFormation template with CodePipeline and CodeBuild resources |
| **4. [CodePipeline execution](#flow-4-codepipeline-execution)** | A source commit or a manual run | Stage results, artifacts and events streamed back for analytics |

Each flow below is drawn as a sequence, then broken down into the structures it reads and writes.

## Configuration

Nothing on this page is configured here — it describes the mechanism the other pages configure. The entry points:

1. **Deploy the platform** — [AWS Deployment](aws-deployment.md) for EC2/EKS, or the local targets for evaluation.
2. **Load or author plugins** — [Plugin Catalog](plugins/README.md) and [Plugin Publishing](plugin-publishing.md).
3. **Define pipelines** — [Developer Guide](developer-guide.md) for the five interfaces, [CDK Usage](cdk-usage.md) for the construct, [Metadata Keys](metadata-keys.md) for the synth-time overrides.
4. **Wire the event path** so Flow 4's results reach reporting — [Onboarding Step 6](onboarding.md#step-6--set-up-event-reporting-aws-targets).
5. **Set the guardrails** — [Compliance](compliance.md) validates at Flow 2, before anything is created.

## System Architecture

> **Service mesh**: every service-to-service and service-to-datastore hop shown
> below runs over an [Istio ambient mesh](service-mesh.md) — STRICT mutual TLS +
> identity-based L4 authorization (via the per-node `ztunnel`). The only plaintext
> edges are the ALB/nginx TLS ingress and two PERMISSIVE carve-outs.

```mermaid
flowchart TB
    subgraph Clients
        FE[Frontend<br/>Next.js]
        CLI[CLI<br/>pipeline-manager]
        API_EXT[REST API]
    end

    subgraph Platform["Pipeline Builder Platform"]
        NGINX[Nginx<br/>Reverse Proxy]
        PLATFORM[Platform API<br/>Identity / Orgs / Audit]
        PIPELINE[Pipeline API]
        PLUGIN[Plugin API]
        COMPLIANCE[Compliance]
        QUOTA[Quota]
        BILLING[Billing]
        MESSAGE[Message]
        REPORTING[Reporting]
        OPS[Ops Center<br/>Dashboards / Alerting / On-call]
        IMGREG[Image Registry<br/>Token / Image API]
        ASK[Ask Agent]
    end

    subgraph Data
        MONGO[(MongoDB<br/>Users / Orgs / Quota / Billing)]
        PG[(PostgreSQL<br/>Pipelines / Plugins)]
        REDIS[(Redis<br/>BullMQ / Cache)]
    end

    subgraph Build
        BK[buildkitd Sidecar<br/>Rootless BuildKit]
        REG[Registry<br/>Plugin Images]
    end

    FE & CLI & API_EXT --> NGINX
    NGINX -->|route by path| PLATFORM & PIPELINE & PLUGIN & COMPLIANCE & QUOTA & BILLING & MESSAGE & REPORTING & OPS & IMGREG & ASK
    PIPELINE & PLUGIN & COMPLIANCE & QUOTA & BILLING & MESSAGE & REPORTING & OPS & IMGREG & ASK -.->|verify tokens via JWKS| PLATFORM
    PLUGIN & PIPELINE -->|validate| COMPLIANCE
    PLUGIN & PIPELINE -->|reserve slot| QUOTA
    PLATFORM & QUOTA & BILLING --> MONGO
    PIPELINE & PLUGIN & COMPLIANCE & MESSAGE & REPORTING & OPS --> PG
    PLATFORM & PIPELINE & PLUGIN & OPS & IMGREG --> REDIS
    PLUGIN -->|buildctl build_image| BK
    PLUGIN -->|crane push prebuilt| REG
    BK -->|push with scoped Bearer token| REG
    IMGREG -->|mint scoped token| REG
```

### Services

| Service | Owns | Data |
|---------|------|------|
| `platform` | The identity hub: users, sessions, orgs + teams, membership, Roles/RBAC, SSO/SAML/SCIM, JWT issuance (JWKS), the audit trail, the email relay, the org-purge / user-erasure cascade outbox | MongoDB (+ `support_contacts` in Postgres) |
| `ops-center` | The operations control plane, split out of platform: the Prometheus / Loki / Alertmanager proxy behind the dashboards, dashboards, org alert rules + destinations and their delivery health, the Alertmanager relay, on-call paging (PagerDuty), and the PVC / node-disk / Postgres-rung auto-scaling webhooks (the only workload with Kubernetes API rights) | PostgreSQL only — `dashboards`, `dashboard_panels`, `org_alert_rules`, `org_alert_destinations`, `alert_destination_status` |
| `pipeline`, `plugin`, `compliance`, `message`, `reporting`, `quota`, `billing`, `ask-agent`, `image-registry` | See each service's README | PostgreSQL / MongoDB per service |

**Why ops-center is separate.** Platform is the one service everyone depends on to sign in; it should hold no Kubernetes API rights, take no Alertmanager webhook traffic and run no upstream-proxy load. The split moved every `/observability/*` and `/dashboards*` route unchanged (nginx routes those prefixes to ops-center, so the browser and CLI call the same `/api/...` paths), together with the Roles bound for `postgres-rung` / `pvc-autoexpand`, the Alertmanager receivers and the ops metrics. What ops-center still needs from identity data goes through typed internal contracts served by platform (api-core `PLATFORM_INTERNAL`): `orgAccountRoot` (feature-quota reservations bind to the account root), `auditActivity` (the Audit Activity panels aggregate platform's Mongo audit trail), `liveOrgIds` (a sysadmin's `orgs=all` log view), and the `notifyEmail` relay (`alert` leg for email destinations, tenant leg for the failing-destination notice). An org purge reaches its tables through the cascade outbox's `ops-center` leg (`OPS_CENTER_INTERNAL.purgeOrg`).

---

## Flow 1: Plugin Upload & Build

Plugins are containerized build tools (e.g., `eslint`, `terraform`, `docker-build`) packaged as ZIP files containing a Dockerfile and plugin-spec.yaml.

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant API as Plugin API
    participant Queue as Build Queue<br/>(BullMQ)
    participant BK as buildkitd Sidecar
    participant Reg as Registry
    participant IR as image-registry<br/>(signer)
    participant DB as PostgreSQL

    Dev->>API: POST /plugins (multipart: plugin.zip)
    API->>API: Extract ZIP (spec, Dockerfile, config)
    API->>API: Reserve plugins quota slot
    API->>API: Compliance check (fail-closed: 403 blocked, 503 unavailable)
    API->>Queue: Enqueue build job
    API-->>Dev: 202 Accepted

    Queue->>BK: buildctl build --frontend dockerfile.v0<br/>attest:provenance=mode=min
    BK->>Reg: push image index (bearer-token auth)
    BK-->>Queue: pushed digest (--metadata-file)
    Queue->>Reg: syft scan <repo>@<digest> → SPDX SBOM
    Queue->>IR: POST /internal/plugin-signatures {repo, digest, sbom}
    IR->>Reg: cosign sign + cosign attest (sha256-<digest>.sig / .att)
    Queue->>DB: Store plugin (name, version, commands, env, imageDigest, imageSource)
    Queue-->>Dev: SSE: build complete
```

Every pushed image is signed by digest and carries a signed SPDX SBOM attestation
before the plugin row is written — a failure in either step fails the build. The
signing key lives only in **image-registry**: the plugin pod shares its network
namespace with the buildkitd sidecar running untrusted tenant `RUN` steps, so it
holds just the public key. For a `build_image` plugin the signed digest is an
image index that also carries BuildKit's SLSA provenance (`mode=min` — `max` would
publish build args); a `prebuilt` upload gets the SBOM and signature but no
provenance (`imageSource: uploaded`). See [Plugin supply chain](plugins/README.md#supply-chain-sbom-signature-provenance).

### Plugin ZIP Structure

```mermaid
flowchart LR
    ZIP[plugin.zip] --> Config[config.yaml<br/>buildType, dockerfile path]
    ZIP --> Spec[plugin-spec.yaml<br/>name, version, commands, env]
    ZIP --> DF[Dockerfile<br/>Container image]
    ZIP --> TAR[image.tar<br/>prebuilt only]
```

### Build Types

```mermaid
flowchart LR
    subgraph build_image
        DF2[Dockerfile] --> Build[buildctl build<br/>+ provenance] --> Push1[buildkit push] --> Sign1[SBOM + sign] --> R1[Registry]
    end

    subgraph prebuilt
        TAR2[image.tar] --> Push2[crane push] --> Sign2[SBOM + sign] --> R2[Registry]
    end

    subgraph metadata_only
        Spec2[plugin-spec.yaml] --> Direct[Deploy directly<br/>No Docker build]
    end
```

---

## Flow 1b: Publishing to the Plugin Ecosystem

A plugin reaches **other organizations** only through the plugin ecosystem:
the publisher requests a listing, the system organization approves it, and the
approved version is copied into a read-only `public/*` registry namespace.
`visibility: public` never crosses an org boundary on its own.

```mermaid
sequenceDiagram
    participant Pub as Publisher org
    participant Plugin as Plugin API
    participant Mod as Ecosystem Managers<br/>(system org)
    participant IR as Image Registry
    participant Reg as Registry

    Pub->>Plugin: POST /plugins/publish-requests (kind new_listing / new_version)
    Plugin->>Plugin: Gates (public, license, README, signed, scanned, vuln)<br/>Pin digest + freeze version
    alt bootstrap exception or auto-approval rule
        Plugin->>Plugin: Approve as system
    else manual review
        Plugin-->>Mod: N24 (queue)
        Mod->>Plugin: approve (and second-approve for Official / Verified)
    end
    Plugin->>IR: POST /internal/plugin-publications (pinned digest, tier)
    IR->>Reg: Copy org-ID/name@digest to public/PUBLISHER/name
    IR->>Reg: Sign fresh (pb.trust, pb.publisher) + attest SBOM + tag version
    Plugin->>Plugin: Record listing + listing version (immutable)
    Plugin-->>Pub: N25 (approved)
```

- **Official catalog.** The system org's plugins are listings under the
  `pipeline-builder` publisher, loaded by `load-plugins.sh` as the
  `official-catalog-loader` service account (`publishRequest=true`). The first
  load rides the one-time bootstrap exception; later gate-green patch/minor
  updates ride the seeded Official auto-approval rule.
- **Resolution through installs.** `/plugins/lookup` resolves a reference to
  a listing only through the org's install — an explicit `plugin_installs` row
  (its own or, for a team, its root org's), or the implicit install every org
  has of Official listings unless its consumption policy sets
  `officialInstalls: explicit`. The consumption policy is applied on every
  resolution (`packages/pipeline-data/src/api/plugin-resolution.ts`); see
  [Installing Plugins](plugin-installing.md).
- **Re-sign job.** A tier change, suspension, handle change or transfer
  re-signs every published image with the new annotations, then drops the
  lookup verify cache.

---

## Flow 2: Pipeline Creation

Users compose pipelines from plugins via the UI or API.

```mermaid
sequenceDiagram
    participant User as User (UI/API)
    participant Pipe as Pipeline API
    participant Quota as Quota
    participant Comp as Compliance
    participant DB as PostgreSQL

    User->>Pipe: POST /api/pipelines (project, org, props) via nginx
    Pipe->>Pipe: Auth + pipelines:write, validate body
    Pipe->>Quota: Reserve a pipelines slot (429 over limit)
    Pipe->>Comp: Validate pipeline props
    Comp-->>Pipe: Allowed / Blocked
    alt blocked or compliance unavailable
        Pipe->>Quota: Refund slot
        Pipe-->>User: 403 COMPLIANCE_VIOLATION / 503
    else allowed
        Pipe->>DB: Store pipeline (id, project, org, props JSON)
        Pipe-->>User: 201 Created
    end
```

### BuilderProps Structure (stored as JSON in `props` column)

```json
{
  "project": "my-app",
  "organization": "acme-corp",
  "pipelineName": "main-pipeline",
  "synth": {
    "source": { "repo": "owner/repo", "branch": "main" },
    "plugin": { "name": "cdk-synth" }
  },
  "stages": [
    {
      "stageName": "Test",
      "steps": [
        { "plugin": { "name": "jest" } },
        { "plugin": { "name": "eslint" } }
      ]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "snyk-nodejs" } },
        { "plugin": { "name": "trivy" } }
      ]
    },
    {
      "stageName": "Deploy",
      "steps": [
        { "plugin": { "name": "cdk-deploy" } }
      ]
    }
  ]
}
```

---

## Flow 3: CDK Synthesis (Pipeline to CloudFormation)

The pipeline definition is synthesized into an AWS CloudFormation template using CDK.

```mermaid
sequenceDiagram
    participant CLI as pipeline-manager
    participant CDK as CDK Constructs
    participant API as Plugin API

    CLI->>API: POST /api/plugins/lookup (every plugin)
    API-->>CLI: Plugin config (commands, env, computeType, imageDigest)
    Note over CLI: Any plugin that does not resolve fails the synth
    CLI->>CDK: cdk synth / cdk deploy (resolved props)
    CDK->>CDK: PipelineBuilder(props)
    CDK->>CDK: PluginLookup hands each step its resolved record

    CDK->>CDK: Create CodeBuildStep per stage/step
    CDK->>CDK: Assemble CodePipeline (Source → Synth → Stages)
    CDK-->>CLI: CloudFormation template
```

`pipeline-manager` pre-resolves every plugin through the same `POST /api/plugins/lookup`
before synth. For a plugin that runs on its own image, the plugin service first runs
`cosign verify` against the plugin-signing public key and answers **409
`IMAGE_VERIFICATION_FAILED`** if the signature doesn't verify (or the plugin has no
signed digest) — which aborts the synth. So does every other plugin that does
not resolve (not found, not installed, the platform unreachable): a step never
ships without its plugin. The synthesized
CodeBuild image is then pinned **by digest** (`<repo>@sha256:…`), never by the
mutable `name:version` tag.

The resolved props, with every plugin record, reach the CDK app as a JSON file
named in `PIPELINE_PROPS_FILE` (readable by the current user only, removed when
`cdk` returns), never as an environment variable's value: Linux refuses to start
a process with any one variable over 128 KiB.

**Deploying from the dashboard** runs the same synthesis inside the target account. The pipeline
service sends a signed deploy request to the account's **account connector** (installed with
`pipeline-manager infra setup-account --deploy`); its runner Lambda verifies the signature and starts
the connector's CodeBuild deploy project, which runs `pipeline-manager pipeline deploy-job` in the
pipeline's `cdk-synth` image: the same plugin lookup, synth and `cdk deploy`, with credentials that
never leave the account. Every reply echoes the connector id, the request id, the AWS account and the
home region, and the platform refuses one that doesn't match the connector it signed for.

### Generated CloudFormation Resources

```mermaid
flowchart TB
    CFN[CloudFormation Template]
    CFN --> CP[AWS::CodePipeline::Pipeline]
    CFN --> CB1[AWS::CodeBuild::Project x N]
    CFN --> IAM[AWS::IAM::Role<br/>Pipeline + CodeBuild]
    CFN --> S3[AWS::S3::Bucket<br/>Artifacts]

    CB1 --> BE[BuildEnvironment]
    BE --> IMG[Image: plugin or AWS default]
    BE --> CT[ComputeType: from plugin]
    BE --> ENV[EnvironmentVariables:<br/>plugin.env + metadata + secrets]
```

---

## Flow 4: CodePipeline Execution

When the generated pipeline runs (triggered by source change, schedule, or manual start).

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant CP as CodePipeline
    participant CB as CodeBuild
    participant IMG as Plugin Image

    GH->>CP: Push / webhook
    CP->>CP: Stage: Source (fetch code)

    CP->>CB: Stage: Synth
    CB->>IMG: Pull cdk-synth image
    CB->>CB: Run pipeline-manager pipeline synth
    CB-->>CP: Output: cdk.out/

    CP->>CP: Stage: UpdatePipeline (self-mutation, if changed)

    CP->>CB: Stage: Test
    CB->>IMG: Pull jest + eslint images
    CB->>CB: Run plugin commands

    CP->>CB: Stage: Security
    CB->>IMG: Pull snyk + trivy images
    CB->>CB: Run security scans

    CP->>CB: Stage: Deploy
    CB->>IMG: Pull cdk-deploy image
    CB->>CB: Run deployment

    CP->>CP: Pipeline Complete
```

The execution's state changes leave CodePipeline as EventBridge events. In the account connector's
reporting part, a rule filtered to the connector's allowlisted pipeline prefixes sends them to an
encrypted SQS queue (with a dead-letter queue); the events Lambda looks up the pipeline's
`pb.pipeline-id` tag and posts the execution, stage and action facts to reporting with the org's
`reporting:ingest` key. Other regions' events reach the home region through a forwarder stack.

### How Plugin Images Are Used at Runtime

```mermaid
flowchart LR
    subgraph Database
        Plugin[Plugin Record<br/>name: eslint<br/>version: 1.0.0<br/>imageDigest: sha256:…<br/>commands: npx eslint .<br/>computeType: SMALL]
    end

    subgraph "CDK Synth Time"
        CBS[CodeBuildStep<br/>Image: registry/org-acme/eslint@sha256:…<br/>ComputeType: BUILD_GENERAL1_SMALL<br/>BuildSpec: npx eslint .]
    end

    subgraph "CodePipeline Runtime"
        CB2[CodeBuild pulls image<br/>Runs install + build commands<br/>In plugin container]
    end

    Plugin --> CBS --> CB2
```

---

## Key Components

| Component | Purpose | Key Files |
|-----------|---------|-----------|
| **Frontend** | Pipeline/plugin management UI | `frontend/pages/dashboard/` |
| **Platform API** | Sign-in and token issuance (ES256, published as JWKS), user/org management, audit | `platform/src/controllers/` |
| **Pipeline API** | Pipeline CRUD, compliance | `api/pipeline/src/` |
| **Plugin API** | Plugin upload, build queue, AI generation, the plugin ecosystem (publishers, publish requests, the Ecosystem console) | `api/plugin/src/`, `api/plugin/src/services/ecosystem/` |
| **Image Registry** | Registry bearer-token minting, image management/GC | `api/image-registry/src/` |
| **pipeline-core** | CDK constructs, plugin lookup | `packages/pipeline-core/src/pipeline/` |
| **pipeline-data** | DB schemas (Drizzle ORM) | `packages/pipeline-data/src/database/` |
| **pipeline-manager** | CLI for cdk synth/deploy; also the account connector's stack templates and its runner, events and key-renewal Lambdas | `packages/pipeline-manager/` |
| **Account connector** | One stack per AWS account and org: the runner the platform deploys, runs and inspects through, EventBridge reporting, key renewal | `packages/pipeline-manager/src/templates/account-stack.json` |
| **buildkitd sidecar** | Rootless BuildKit daemon for plugin builds | K8s native sidecar / ECS sidecar / compose service |
| **Registry** | Docker image storage | Docker Registry v2 |

---

## Multi-Team Isolation

```mermaid
flowchart TB
    ROOT[Root Organization: acme-corp<br/>orgId: abc123]
    ROOT --> PLUG[Plugins<br/>scoped by orgId + visibility]
    ROOT --> PIPE[Pipelines<br/>scoped by project, org, orgId]
    ROOT --> SEC[Secrets<br/>AWS SM: pipeline-builder/abc123/secretName]
    ROOT --> QUO[Quotas + seats<br/>pooled at the root org]
    ROOT --> COMP[Compliance<br/>per-org policy rules]
    ROOT --> TEAM[Team: acme-mobile<br/>orgId: def456, parentOrgId: abc123]
    TEAM --> TMEM[Members + roles<br/>scoped to the team]
```

**Org → team hierarchy.** A **team** is a nested `Organization` (a doc with `parentOrgId` set, sharing the same schema/collection). Resource scoping is per org/team by `orgId` — but **seats, quotas, and billing pool at the root** organization (a person on several teams counts as one seat; usage sums across the subtree). **Roles (permission sets) and the derived per-org label are per org/team**; a user's effective permissions are the union of their assigned Roles, resolved in whichever org/team is active. A root-org admin can administer its child teams via the hierarchy (`canAdministerOrg`), while super-admins span everything.
