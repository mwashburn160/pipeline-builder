---
layout: default
title: Developer Guide
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Developer Guide

Practical workflows for developers building pipelines, with copy-paste blocks for common stacks.

## Highlights

- **Every build step is a reusable, containerized plugin** that runs as an isolated container inside AWS CodePipeline.
- **A pipeline becomes a short list of selections** instead of hand-written CodeBuild, IAM and Docker plumbing.
- **Five ways in, one result.** Dashboard, AI prompt, CLI, REST API and CDK construct all produce the same native AWS resources.
- **Pin your plugin versions with a `filter`.** It is what makes a pipeline reproducible.
- **`failureBehavior: warn`** is how you add an advisory check without blocking the build.
- **Compute is per step.** Override it for the heavy stages rather than sizing the whole pipeline up.
- **The catalog blocks below are meant to be copied**, then trimmed — every one is a working stage.

## Overview

This guide is for developers building CI/CD pipelines with Pipeline Builder. It shows what the platform replaces, the five ways to create a pipeline, and copy-paste plugin blocks for common language stacks and patterns.

For the rationale rather than the mechanics, see [Organization Benefits](organization-benefits.md); for the CDK route specifically, [CDK Usage](cdk-usage.md).

## How it works

1. **Choose a creation method** — [dashboard](#1-dashboard-visual-builder), [AI prompt](#2-ai-prompt), [CLI](#3-cli), [REST API](#4-rest-api), or the [CDK construct](#5-cdk-construct-infrastructure-as-code).
2. **Select plugins** for each stage from the catalog — language, test, lint, security, deploy, and so on.
3. **Assemble stages** — copy a language or [common pattern](#common-patterns) block and add steps such as Docker build, Terraform, manual approval or notifications.
4. **Tune step behaviour** — plugin env knobs in `metadata`, `preCommands` / `postCommands`, `failureBehavior`, `timeout` (minutes), and compute size.
5. **Deploy** — `pipeline-manager pipeline create` then `pipeline deploy`. Each plugin runs as an isolated container in AWS CodePipeline.

## Configuration

1. **Pick your interface** from [Five ways to create a pipeline](#five-ways-to-create-a-pipeline). The CLI is the one that works unattended.
2. **Start from a block, not a blank file.** [Plugin catalog — cut and paste](#plugin-catalog--cut-and-paste) has a working stage per language; [Common patterns](#common-patterns) covers Docker, Terraform, approvals and notifications.
3. **Pin every plugin reference** with a `filter` (`version`, `visibility`, `isActive`, `isDefault`) so the resolved version is explicit.
4. **Declare the metadata your steps need** — see [Metadata Keys](metadata-keys.md), and [Template Syntax](templates.md) if one spec must serve several environments.
5. **Create the secrets your plugins declare**, at `pipeline-builder/{orgId}/{secretName}`.
6. **Deploy and check the result** against [Complete pipeline example](#complete-pipeline-example).

## What Pipeline Builder Replaces

Without Pipeline Builder, creating a CI/CD pipeline for an AWS project means:

```
1. Write CDK or CloudFormation templates (200-500 lines)
2. Configure CodeBuild projects with custom buildspec.yml files
3. Build and maintain Docker images for each build tool
4. Set up IAM roles with correct permissions
5. Wire up source connections (GitHub, CodeCommit)
6. Add security scanners (research, configure, test each one)
7. Handle artifact passing between stages
8. Debug "works on my machine" differences between local and CI
```

With Pipeline Builder:

```
1. Select plugins from the catalog
2. Deploy
```

---

## Five Ways to Create a Pipeline

### 1. Dashboard (Visual Builder)

Open the dashboard, select your project, pick plugins for each stage, click deploy. No code required.

### 2. AI Prompt

Paste a Git repository URL. Pipeline Builder analyzes the repo (language, framework, test tools, Dockerfiles) and generates a complete pipeline definition with appropriate plugins. GitHub, GitLab and Bitbucket repositories are inspected: the analysis reads the root (or a subdirectory) on the chosen branch and a few build files (`package.json` scripts, `buildspec.yml`, `Dockerfile`, CI workflows) — the review lists which. A self-hosted URL is accepted but not read directly: the first draft is generated from the URL alone, and the tab then asks **"This server can't be read directly. How should it be read?"** — read it through a CodeConnections connection, or keep the URL-only draft. A URL with credentials in it (`https://user:token@host/…`) is refused as it is typed — on the dashboard card and in the tab — and is never sent: paste a token when asked instead, or use the stored GitHub token. A public repository goes straight through. When a repository can't be read without credentials (GitHub, GitLab and Bitbucket answer a private repository and a missing one alike), the tab asks **"This repository is private (or doesn't exist). How should it be read?"** — or, when the host's limit on anonymous reads is used up, **"The Git host's limit on anonymous reads is used up. How should it be read?"** with the host's reset time — and you Generate again with the answer (a repository that was renamed or moved is refused with `REPOSITORY_MOVED` and its message says to use the current URL):
  - **Use the stored GitHub token (read in your AWS account)** — github.com only, offered when a pipeline runner can read with it: the runner reads the repository with the token stored by `pipeline-manager infra store-github-token` (the owner's secret when it exists, else the organization's) inside its own account, and the token never reaches the platform;
  - **Read through a CodeConnections connection (about a minute)** — any provider (GitHub, GitLab, Bitbucket and their self-managed servers), offered when the account has an AVAILABLE connection for the repository's host (the list comes from the same runner as the Source connection picker, through the "Deploy with" runner when one is chosen). A pipeline runner starts a short CodeBuild job in its own account that clones the branch through the connection (depth 1) and collects exactly what an analysis reads — the listings, the build files (at most 128 KiB each), bytes per language — into its results bucket, where it expires after a day. The tab shows *Reading the repository through the connection… (about a minute)* with the clone's progress and **Cancel**; cancelling, leaving, or the platform giving up stops the build. The connection must be in the runner stack's own region, and it also becomes the generated pipeline's source. It's the default answer for GitLab, Bitbucket and self-hosted servers (the stored GitHub token comes first on github.com when a runner can read with it). Each read is one small CodeBuild build (billed by the minute, about a minute each). A read that fails says why (`REPOSITORY_CONNECTION_READ_FAILED`): the connection isn't available or is for another host, the clone failed (the connection's app isn't installed on the owner, or the branch isn't there), the runner is busy, or the read took too long;
  - **Paste a token for this one inspection** — used for this read only: never stored, never used to deploy;
  - **Generate without inspecting (less accurate)** — from the URL alone; the review says *Not inspected — generated from the URL alone; check the plugins.*

  Through the Ask agent only the pasted token is offered (no stored token, connection or URL-only read). The analysis card shows **Private repository** when the host says it is (GitHub `private` / `visibility`, GitLab `visibility`, Bitbucket `is_private`; GitHub's and GitLab's `internal` count as private).

Before you create it, the review asks for:

- **Source connection** — how the pipeline reads the repository, chosen from what the deploy account actually has. The pipeline runner picked under **Deploy with** (preselected in the [runner-choice order](aws-deployment.md#the-default-connector): the pipeline's last deploy connector, your organization's default connector, the only one that can, the one you last deployed through) lists that account's AWS CodeConnections connections for the repository's host, in the chosen region (`GET /pipelines/source-options`):
  - **a connection** — a pending one (handshake not finished) or one in error is shown but can't be chosen; a pending one links to its own page in the AWS console, where its handshake is finished. A connection reads only the repositories its GitHub App installation (or GitLab / Bitbucket authorization) covers, and AWS can't say which those are, so make sure it covers the repository's owner;
  - **Stored GitHub token** (github.com only) — a token-less GitHub source that reads the token stored with `pipeline-manager infra store-github-token` (the owner's secret `pipeline-builder/<orgId>/github-token/<owner>` when it exists, else the organization's). It is the way to deploy a public repository you don't own, since you can't install a connection's GitHub App on someone else's account. With no token stored, the option is disabled and the command that stores one for the owner is shown;
  - **Paste a connection ARN…** — always available (`arn:aws:codeconnections:<region>:<account>:connection/<id>`), with a warning when the ARN is in another account or region than the runner deploys to.

  The choice is made for you, in order: the stored token when a secret exists for this repository's owner; the connection your organization last used for this provider; the token when no connection is usable; the only usable connection when there is no token to weigh it against. With a connection and an organization token both available, nothing is chosen — except for a **private** repository, where the one usable connection is chosen over the organization token (an organization-wide token is the likeliest to lack access to it). Choosing the stored token for a private repository says that the stored token must be able to read it: the token pasted for inspection isn't stored or used to deploy. When the runner can't list (none set up, several can and none is chosen under **Deploy with**, it can't be reached, its deploys aren't shared with your team, or too many lookups), the field is the paste field and says why. The pipeline service refuses a codestar source without a valid connection (400 `PIPELINE_SOURCE_INVALID`). The same picker edits a stored pipeline's CodeStar connection; the Wizard and templates keep the plain ARN field.
- **Branch**, **Subdirectory** and **Run on push** (on by default: a run starts on every push to the branch). A `/tree/<branch>/<dir>` URL fills the first two. Branch and Run on push change the draft in place; a new subdirectory or branch offers **Regenerate with these**, which reads it.
- **Review Plugins** — swap any generated plugin, or drop what you don't want: every step and every stage has a **Remove** button (the synth plugin has none — every pipeline needs one). Removing a stage's last step removes the stage. A notice names what went ("Removed step ruff from Quality") with **Undo**, which puts the draft back exactly as it was; it lasts 8 seconds, until the next removal, or until the draft changes another way (a plugin swap, Refine, a regeneration). The Check, the preview and what Create submits all follow the removal.

A **Check** runs by itself whenever the draft settles or you edit it (`POST /pipelines/validate`, nothing is written): it lists what would refuse the create (source, plugin contracts, compliance rules, quota), warnings (including the generator's own), the stages and plugins it builds, and whether the project already has a pipeline (**Open it** / **Use a different project name**). The footer reads **⋯ More** · **Cancel** · **Create only ▾**. **Create only** is the main action, so nothing deploys unless you pick it on purpose; its **▾** menu holds **Create and deploy**, disabled with the reason (for example *Deploying needs MFA* or *No runner can deploy it yet*) until **Deploy with** has a runner. Both wait while the Check says the create would be refused, or while the draft references plugins your organization doesn't have yet. **⋯ More** holds **Preview JSON** and **Save as template**. **Edit JSON** moves the draft into the Upload tab's editor; **Refine** changes it by an instruction (one AI call), keeping your source choices. Above the footer, once a runner is chosen, one line names the deploy: *Deploys to account … · region through runner …, reading GitHub through connection …* (or *with the stored GitHub token*). **Save as template** (under **⋯ More**, with `templates:write`) opens the template form on the draft: its repository, branch and connection become template inputs (`{{ vars.repo }}`, `{{ vars.branch }}`, `{{ vars.connectionArn }}`), defaulting to the draft's values, so the template can be instantiated for another repository. Switching tabs keeps every draft, and closing the dialog with one asks first.

### 3. CLI

```bash
# Sign in (prints a code, approve it in your browser)
pipeline-manager auth login --url https://your-instance --no-verify-ssl

# Create from a JSON definition
pipeline-manager pipeline create --file pipeline.json --no-verify-ssl

# Deploy to AWS
pipeline-manager pipeline deploy --id <pipeline-id> --no-verify-ssl --store-tokens
```

### 4. REST API

```bash
# Create pipeline
curl -X POST https://your-instance/api/pipelines \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d @pipeline.json

# List pipelines
curl https://your-instance/api/pipelines \
  -H "Authorization: Bearer $TOKEN"
```

### 5. CDK Construct (Infrastructure as Code)

```typescript
import { PipelineBuilder } from '@pipeline-builder/pipeline-core/cdk';

new PipelineBuilder(stack, 'MyPipeline', {
  project: 'my-app',
  organization: 'acme', // your org's identity (its slug) when the platform deploys it
  synth: {
    source: { type: 'github', options: { repo: 'org/repo', branch: 'main' } },
    plugin: { name: 'cdk-synth' },
  },
  stages: [
    { stageName: 'Test', steps: [{ plugin: { name: 'jest' } }] },
    { stageName: 'Security', steps: [{ plugin: { name: 'trivy' } }] },
  ],
});
```

---

## Plugin Catalog — Cut and Paste

Every plugin is a reusable, containerized build step. Copy the `plugin` block into your pipeline definition.

A step runs the **plugin's own commands**. There is no step-level `commands` field — the API refuses one with a 400. To change what a step does, set one of the plugin's env knobs in the step's `metadata` (non-namespaced metadata keys become environment variables, e.g. `GRADLE_TASK` below), add `preCommands` / `postCommands` around the plugin's commands, or replace them outright with the `aws:cdk:pipelines:codebuildstep:commands` metadata key. Each plugin's knobs are listed in its [catalog page](plugins/README.md).

### Java (Spring Boot)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "java-corretto" },
        "metadata": { "GRADLE_TASK": "assemble" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [{
        "plugin": { "name": "java-corretto" },
        "metadata": { "GRADLE_TASK": "test" }
      }]
    },
    {
      "stageName": "Lint",
      "steps": [
        { "plugin": { "name": "checkstyle" } },
        { "plugin": { "name": "spotbugs" }, "failureBehavior": "warn" }
      ]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "snyk-java" } },
        { "plugin": { "name": "trivy" } }
      ]
    }
  ]
}
```

### Node.js (React/Next.js)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "nodejs" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [
        { "plugin": { "name": "jest" } },
        { "plugin": { "name": "cypress" } }
      ]
    },
    {
      "stageName": "Lint",
      "steps": [
        { "plugin": { "name": "eslint" } },
        { "plugin": { "name": "prettier" } }
      ]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "snyk-nodejs" } },
        { "plugin": { "name": "trivy" } }
      ]
    }
  ]
}
```

### Python (Django/FastAPI)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "python" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [
        { "plugin": { "name": "python-pytest" } },
        { "plugin": { "name": "coverage-py" } }
      ]
    },
    {
      "stageName": "Lint",
      "steps": [
        { "plugin": { "name": "ruff" } },
        { "plugin": { "name": "mypy" } }
      ]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "bandit" } },
        { "plugin": { "name": "snyk-python" } }
      ]
    }
  ]
}
```

### Go (Gin/Echo)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "go" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [{
        "plugin": { "name": "go-test" }
      }]
    },
    {
      "stageName": "Lint",
      "steps": [{
        "plugin": { "name": "golangci-lint" }
      }]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "gosec" } },
        { "plugin": { "name": "govulncheck" } }
      ]
    }
  ]
}
```

### Rust (Axum/Actix)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "rust" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [{
        "plugin": { "name": "cargo-test" }
      }]
    },
    {
      "stageName": "Lint",
      "steps": [
        { "plugin": { "name": "clippy" } },
        { "plugin": { "name": "rustfmt" } }
      ]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "cargo-audit" } },
        { "plugin": { "name": "snyk-rust" } }
      ]
    }
  ]
}
```

### .NET (ASP.NET Core)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "dotnet" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [{
        "plugin": { "name": "dotnet-test" }
      }]
    },
    {
      "stageName": "Lint",
      "steps": [
        { "plugin": { "name": "dotnet-format" } },
        { "plugin": { "name": "roslyn-analyzers" } }
      ]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "snyk-dotnet" } },
        { "plugin": { "name": "trivy" } }
      ]
    }
  ]
}
```

### Ruby (Rails)

```json
{
  "stages": [
    {
      "stageName": "Build",
      "steps": [{
        "plugin": { "name": "ruby" }
      }]
    },
    {
      "stageName": "Test",
      "steps": [
        { "plugin": { "name": "rails-test" } },
        { "plugin": { "name": "minitest-coverage" } }
      ]
    },
    {
      "stageName": "Lint",
      "steps": [{
        "plugin": { "name": "rubocop" }
      }]
    },
    {
      "stageName": "Security",
      "steps": [
        { "plugin": { "name": "brakeman" } },
        { "plugin": { "name": "bundler-audit" } }
      ]
    }
  ]
}
```

---

## Common Patterns

### Adding Docker Build + Push

Append to any pipeline's stages:

```json
{
  "stageName": "Publish",
  "steps": [{
    "plugin": { "name": "docker-build" },
    "metadata": {
      "ECR_REGISTRY": "123456789012.dkr.ecr.us-east-1.amazonaws.com",
      "IMAGE_NAME": "123456789012.dkr.ecr.us-east-1.amazonaws.com/your-app",
      "IMAGE_TAG": "latest"
    }
  }]
}
```

### Adding Terraform Deploy

```json
{
  "stageName": "Deploy",
  "steps": [{
    "plugin": { "name": "terraform" },
    "metadata": { "TF_ACTION": "apply", "TF_AUTO_APPROVE": "true" }
  }]
}
```

### Adding Manual Approval Before Production

```json
{
  "stageName": "Approval",
  "steps": [{
    "plugin": { "name": "manual-approval" },
    "metadata": { "APPROVAL_COMMENT": "Approve deployment to production?" }
  }]
}
```

### Adding Slack Notifications

```json
{
  "stageName": "Notify",
  "steps": [{
    "plugin": { "name": "slack-notify" },
    "metadata": { "SLACK_CHANNEL": "#deployments" }
  }]
}
```

The webhook URL is the plugin's required `SLACK_WEBHOOK_URL` secret — create it at `pipeline-builder/{orgId}/SLACK_WEBHOOK_URL` rather than putting it in the definition.

### Failure Behavior Options

```json
// Fail the pipeline (default)
{ "plugin": { "name": "spotbugs" } }

// Log warning, continue pipeline
{ "plugin": { "name": "spotbugs" }, "failureBehavior": "warn" }

// Ignore failures silently
{ "plugin": { "name": "spotbugs" }, "failureBehavior": "ignore" }
```

### Custom Compute Size

```json
{
  "plugin": { "name": "java-corretto" },
  "metadata": {
    "aws:cdk:codebuild:buildenvironment:computetype": "LARGE"
  }
}
```

Options: `SMALL` (3GB, 2 vCPU), `MEDIUM` (7GB, 4 vCPU), `LARGE` (15GB, 8 vCPU), `X2_LARGE` (145GB, 72 vCPU)

---

## Pipeline naming

A pipeline's names come from two values, and the platform owns one of them:

- **`organization`** is your org's **identity**, never chosen: a top-level org's
  slug (`acme`), a team's `<root-slug>-<team-slug>` (`acme-frontend`). A slug is
  2–20 lowercase letters and digits starting with a letter, with no hyphens,
  set when the org is created and never changed. Every create path (the
  dashboard, upload, templates, the CLI, Ask) may omit it; a different one is
  refused (`400 PIPELINE_ORGANIZATION_MISMATCH`). `GET /pipelines/identity`
  answers yours.
- **`project`** is yours: a letter or digit, then letters, digits, `-`, `_` and
  `.`, short enough that the CodePipeline name fits AWS's 100 characters
  (`400 PIPELINE_NAME_INVALID` says the maximum for your identity). Two
  projects that differ only in punctuation (`spring-boot`, `spring_boot`) share
  a slot, so the second is refused (`409 PIPELINE_PROJECT_COLLISION`).

They derive the **CodePipeline** `<organization>-<project>-pipeline`
(`acme-frontend-web-pipeline`) and the **stack** `<project>-<organization>`, both
lowercase, with a short hash when a name holds other characters — see
[Pipeline stack names](pipeline-manager.md#pipeline-stack-names). Because a slug
has no hyphen, a runner's default prefix (`acme-` for the org, `acme-frontend-`
for a team's own runner) can't match another org's or team's pipelines.

The project and organization never change on update (`400
PIPELINE_PROJECT_IMMUTABLE`, `400 PIPELINE_ORGANIZATION_MISMATCH`), and once a
pipeline is registered as deployed, or while a pipeline runner is
deploying it, nothing that changes its CodePipeline or
stack name may change either (`409 PIPELINE_IDENTITY_FROZEN`): the new names
would deploy a second stack and orphan the first. The registry records the
names a pipeline actually deployed as and flags any that differ from these
(`identityMismatch`); the pipeline page then warns that pipeline runners can't
operate it.

## Complete Pipeline Example

A full pipeline definition for a Spring Boot application (`organization` is
omitted: the platform sets your org's identity):

```json
{
  "project": "my-api",
  "visibility": "public",
  "props": {
    "project": "my-api",
    "synth": {
      "source": {
        "type": "github",
        "options": { "repo": "my-org/my-api", "branch": "main", "trigger": "AUTO" }
      },
      "plugin": { "name": "cdk-synth" }
    },
    "stages": [
      {
        "stageName": "Build",
        "steps": [{
          "plugin": { "name": "java-corretto" },
          "metadata": { "GRADLE_TASK": "assemble" },
          "timeout": 30
        }]
      },
      {
        "stageName": "Test",
        "steps": [{
          "plugin": { "name": "java-corretto" },
          "metadata": { "GRADLE_TASK": "test" },
          "timeout": 45
        }]
      },
      {
        "stageName": "Security",
        "steps": [
          { "plugin": { "name": "semgrep" } },
          { "plugin": { "name": "trivy" } }
        ]
      },
      {
        "stageName": "Approval",
        "steps": [{
          "plugin": { "name": "manual-approval" },
          "metadata": { "APPROVAL_COMMENT": "Deploy to production?" }
        }]
      },
      {
        "stageName": "Deploy",
        "steps": [{
          "plugin": { "name": "cdk-deploy" }
        }]
      }
    ]
  }
}
```

Save as `pipeline.json` and deploy:

```bash
pipeline-manager pipeline create --file pipeline.json --no-verify-ssl
pipeline-manager pipeline deploy --id <returned-id> --no-verify-ssl --store-tokens
```

---

## Plugin Reference

Pipeline Builder ships with **118 plugins across 10 categories**. Every plugin runs as an isolated container step inside AWS CodePipeline, so build environments are reproducible and secrets never leak into image layers. See the [Plugin Catalog Overview](plugins/README.md) for the full index.

Full plugin documentation by category:

- [Language Plugins](plugins/language.md) — Base build environments for each language
- [Security Plugins](plugins/security.md) — Vulnerability scanners and SAST/DAST tools
- [Quality Plugins](plugins/quality.md) — Linters, formatters, code analysis
- [Testing Plugins](plugins/testing.md) — Test runners, coverage, load testing
- [Artifact Plugins](plugins/artifact.md) — Docker builds, package publishing
- [Deploy Plugins](plugins/deploy.md) — Terraform, CloudFormation, Kubernetes, Helm
- [Infrastructure Plugins](plugins/infrastructure.md) — CDK synth, manual approval (built-in and custom), S3 cache, shell
- [Notification Plugins](plugins/notification.md) — Slack, Teams, PagerDuty, email
- [Monitoring Plugins](plugins/monitoring.md) — Datadog, New Relic, Sentry
- [AI Plugins](plugins/ai.md) — AI-powered Dockerfile generation (Anthropic, OpenAI, Google, xAI, Bedrock)
