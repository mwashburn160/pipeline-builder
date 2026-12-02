// GENERATED FROM docs/developer-guide.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 75b34b82e31f238d03705e760492902800ea2fa8043a750d078e2f3d7bac1f94
// SPDX-License-Identifier: Apache-2.0
import { Code2 } from 'lucide-react';
import type { HelpTopic } from '../types';

export const developerGuideTopic: HelpTopic = {
  "icon": Code2,
  "id": "developer-guide",
  "title": "Developer Guide",
  "description": "Practical benefits and workflows for developers using Pipeline Builder",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Practical workflows for developers building pipelines, with copy-paste blocks for common stacks."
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
            "Every build step is a reusable, containerized plugin that runs as an isolated container inside AWS CodePipeline.",
            "A pipeline becomes a short list of selections instead of hand-written CodeBuild, IAM and Docker plumbing.",
            "Five ways in, one result. Dashboard, AI prompt, CLI, REST API and CDK construct all produce the same native AWS resources.",
            "Pin your plugin versions with a filter. It is what makes a pipeline reproducible.",
            "failureBehavior: warn is how you add an advisory check without blocking the build.",
            "Compute is per step. Override it for the heavy stages rather than sizing the whole pipeline up.",
            "The catalog blocks below are meant to be copied, then trimmed — every one is a working stage."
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
          "content": "This guide is for developers building CI/CD pipelines with Pipeline Builder. It shows what the platform replaces, the five ways to create a pipeline, and copy-paste plugin blocks for common language stacks and patterns."
        },
        {
          "type": "text",
          "content": "For the rationale rather than the mechanics, see Organization Benefits; for the CDK route specifically, CDK Usage."
        }
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Choose a creation method — dashboard, AI prompt, CLI, REST API, or the CDK construct.",
            "Select plugins for each stage from the catalog — language, test, lint, security, deploy, and so on.",
            "Assemble stages — copy a language or common pattern block and add steps such as Docker build, Terraform, manual approval or notifications.",
            "Tune step behaviour — plugin env knobs in metadata, preCommands / postCommands, failureBehavior, timeout (minutes), and compute size.",
            "Deploy — pipeline-manager pipeline create then pipeline deploy. Each plugin runs as an isolated container in AWS CodePipeline."
          ]
        }
      ]
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Pick your interface from Five ways to create a pipeline. The CLI is the one that works unattended.",
            "Start from a block, not a blank file. Plugin catalog — cut and paste has a working stage per language; Common patterns covers Docker, Terraform, approvals and notifications.",
            "Pin every plugin reference with a filter (version, visibility, isActive, isDefault) so the resolved version is explicit.",
            "Declare the metadata your steps need — see Metadata Keys, and Template Syntax if one spec must serve several environments.",
            "Create the secrets your plugins declare, at pipeline-builder/{orgId}/{secretName}.",
            "Deploy and check the result against Complete pipeline example."
          ]
        }
      ]
    },
    {
      "id": "what-pipeline-builder-replaces",
      "title": "What Pipeline Builder Replaces",
      "blocks": [
        {
          "type": "text",
          "content": "Without Pipeline Builder, creating a CI/CD pipeline for an AWS project means:"
        },
        {
          "type": "code",
          "content": "1. Write CDK or CloudFormation templates (200-500 lines)\n2. Configure CodeBuild projects with custom buildspec.yml files\n3. Build and maintain Docker images for each build tool\n4. Set up IAM roles with correct permissions\n5. Wire up source connections (GitHub, CodeCommit)\n6. Add security scanners (research, configure, test each one)\n7. Handle artifact passing between stages\n8. Debug \"works on my machine\" differences between local and CI"
        },
        {
          "type": "text",
          "content": "With Pipeline Builder:"
        },
        {
          "type": "code",
          "content": "1. Select plugins from the catalog\n2. Deploy"
        }
      ]
    },
    {
      "id": "five-ways-to-create-a-pipeline",
      "title": "Five Ways to Create a Pipeline",
      "blocks": [
        {
          "type": "text",
          "content": "1. Dashboard (Visual Builder)"
        },
        {
          "type": "text",
          "content": "Open the dashboard, select your project, pick plugins for each stage, click deploy. No code required."
        },
        {
          "type": "text",
          "content": "2. AI Prompt"
        },
        {
          "type": "text",
          "content": "Paste a Git repository URL. Pipeline Builder analyzes the repo (language, framework, test tools, Dockerfiles) and generates a complete pipeline definition with appropriate plugins. GitHub, GitLab and Bitbucket repositories are inspected: the analysis reads the root (or a subdirectory) on the chosen branch and a few build files (package.json scripts, buildspec.yml, Dockerfile, CI workflows) — the review lists which. A self-hosted URL is accepted but not read directly: the first draft is generated from the URL alone, and the tab then asks \"This server can't be read directly. How should it be read?\" — read it through a CodeConnections connection, or keep the URL-only draft. A URL with credentials in it (https://user:token@host/…) is refused as it is typed — on the dashboard card and in the tab — and is never sent: paste a token when asked instead, or use the stored GitHub token. A public repository goes straight through. When a repository can't be read without credentials (GitHub, GitLab and Bitbucket answer a private repository and a missing one alike), the tab asks \"This repository is private (or doesn't exist). How should it be read?\" — or, when the host's limit on anonymous reads is used up, \"The Git host's limit on anonymous reads is used up. How should it be read?\" with the host's reset time — and you Generate again with the answer (a repository that was renamed or moved is refused with REPOSITORY_MOVED and its message says to use the current URL):"
        },
        {
          "type": "list",
          "items": [
            "Use the stored GitHub token (read in your AWS account) — github.com only, offered when a pipeline runner can read with it: the runner reads the repository with the token stored by pipeline-manager infra store-github-token (the owner's secret when it exists, else the organization's) inside its own account, and the token never reaches the platform;",
            "Read through a CodeConnections connection (about a minute) — any provider (GitHub, GitLab, Bitbucket and their self-managed servers), offered when the account has an AVAILABLE connection for the repository's host (the list comes from the same runner as the Source connection picker, through the \"Deploy with\" runner when one is chosen). A pipeline runner starts a short CodeBuild job in its own account that clones the branch through the connection (depth 1) and collects exactly what an analysis reads — the listings, the build files (at most 128 KiB each), bytes per language — into its results bucket, where it expires after a day. The tab shows Reading the repository through the connection… (about a minute) with the clone's progress and Cancel; cancelling, leaving, or the platform giving up stops the build. The connection must be in the runner stack's own region, and it also becomes the generated pipeline's source. It's the default answer for GitLab, Bitbucket and self-hosted servers (the stored GitHub token comes first on github.com when a runner can read with it). Each read is one small CodeBuild build (billed by the minute, about a minute each). A read that fails says why (REPOSITORY_CONNECTION_READ_FAILED): the connection isn't available or is for another host, the clone failed (the connection's app isn't installed on the owner, or the branch isn't there), the runner is busy, or the read took too long;",
            "Paste a token for this one inspection — used for this read only: never stored, never used to deploy;",
            "Generate without inspecting (less accurate) — from the URL alone; the review says Not inspected — generated from the URL alone; check the plugins."
          ]
        },
        {
          "type": "text",
          "content": "Through the Ask agent only the pasted token is offered (no stored token, connection or URL-only read). The analysis card shows Private repository when the host says it is (GitHub private / visibility, GitLab visibility, Bitbucket is_private; GitHub's and GitLab's internal count as private)."
        },
        {
          "type": "text",
          "content": "Before you create it, the review asks for:"
        },
        {
          "type": "list",
          "items": [
            "Source connection — how the pipeline reads the repository, chosen from what the deploy account actually has. The pipeline runner picked under Deploy with (preselected in the runner-choice order: the pipeline's last deploy connector, your organization's default connector, the only one that can, the one you last deployed through) lists that account's AWS CodeConnections connections for the repository's host, in the chosen region (GET /pipelines/source-options):",
            "a connection — a pending one (handshake not finished) or one in error is shown but can't be chosen; a pending one links to its own page in the AWS console, where its handshake is finished. A connection reads only the repositories its GitHub App installation (or GitLab / Bitbucket authorization) covers, and AWS can't say which those are, so make sure it covers the repository's owner;",
            "Stored GitHub token (github.com only) — a token-less GitHub source that reads the token stored with pipeline-manager infra store-github-token (the owner's secret pipeline-builder/<orgId>/github-token/<owner> when it exists, else the organization's). It is the way to deploy a public repository you don't own, since you can't install a connection's GitHub App on someone else's account. With no token stored, the option is disabled and the command that stores one for the owner is shown;",
            "Paste a connection ARN… — always available (arn:aws:codeconnections:<region>:<account>:connection/<id>), with a warning when the ARN is in another account or region than the runner deploys to."
          ]
        },
        {
          "type": "text",
          "content": "The choice is made for you, in order: the stored token when a secret exists for this repository's owner; the connection your organization last used for this provider; the token when no connection is usable; the only usable connection when there is no token to weigh it against. With a connection and an organization token both available, nothing is chosen — except for a private repository, where the one usable connection is chosen over the organization token (an organization-wide token is the likeliest to lack access to it). Choosing the stored token for a private repository says that the stored token must be able to read it: the token pasted for inspection isn't stored or used to deploy. When the runner can't list (none set up, several can and none is chosen under Deploy with, it can't be reached, its deploys aren't shared with your team, or too many lookups), the field is the paste field and says why. The pipeline service refuses a codestar source without a valid connection (400 PIPELINE_SOURCE_INVALID). The same picker edits a stored pipeline's CodeStar connection; the Wizard and templates keep the plain ARN field."
        },
        {
          "type": "list",
          "items": [
            "Branch, Subdirectory and Run on push (on by default: a run starts on every push to the branch). A /tree/<branch>/<dir> URL fills the first two. Branch and Run on push change the draft in place; a new subdirectory or branch offers Regenerate with these, which reads it.",
            "Review Plugins — swap any generated plugin, or drop what you don't want: every step and every stage has a Remove button (the synth plugin has none — every pipeline needs one). Removing a stage's last step removes the stage. A notice names what went (\"Removed step ruff from Quality\") with Undo, which puts the draft back exactly as it was; it lasts 8 seconds, until the next removal, or until the draft changes another way (a plugin swap, Refine, a regeneration). The Check, the preview and what Create submits all follow the removal."
          ]
        },
        {
          "type": "text",
          "content": "A Check runs by itself whenever the draft settles or you edit it (POST /pipelines/validate, nothing is written): it lists what would refuse the create (source, plugin contracts, compliance rules, quota), warnings (including the generator's own), the stages and plugins it builds, and whether the project already has a pipeline (Open it / Use a different project name). The footer reads ⋯ More · Cancel · Create only ▾. Create only is the main action, so nothing deploys unless you pick it on purpose; its ▾ menu holds Create and deploy, disabled with the reason (for example Deploying needs MFA or No runner can deploy it yet) until Deploy with has a runner. Both wait while the Check says the create would be refused, or while the draft references plugins your organization doesn't have yet. ⋯ More holds Preview JSON and Save as template. Edit JSON moves the draft into the Upload tab's editor; Refine changes it by an instruction (one AI call), keeping your source choices. Above the footer, once a runner is chosen, one line names the deploy: Deploys to account … · region through runner …, reading GitHub through connection … (or with the stored GitHub token). Save as template (under ⋯ More, with templates:write) opens the template form on the draft: its repository, branch and connection become template inputs ({{ vars.repo }}, {{ vars.branch }}, {{ vars.connectionArn }}), defaulting to the draft's values, so the template can be instantiated for another repository. Switching tabs keeps every draft, and closing the dialog with one asks first."
        },
        {
          "type": "text",
          "content": "3. CLI"
        },
        {
          "type": "code",
          "content": "pipeline-manager auth login --url https://your-instance --no-verify-ssl\n\npipeline-manager pipeline create --file pipeline.json --no-verify-ssl\n\npipeline-manager pipeline deploy --id <pipeline-id> --no-verify-ssl --store-tokens",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "4. REST API"
        },
        {
          "type": "code",
          "content": "curl -X POST https://your-instance/api/pipelines \\\n  -H \"Authorization: Bearer $TOKEN\" \\\n  -H \"Content-Type: application/json\" \\\n  -d @pipeline.json\n\ncurl https://your-instance/api/pipelines \\\n  -H \"Authorization: Bearer $TOKEN\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "5. CDK Construct (Infrastructure as Code)"
        },
        {
          "type": "code",
          "content": "import { PipelineBuilder } from '@pipeline-builder/pipeline-core/cdk';\n\nnew PipelineBuilder(stack, 'MyPipeline', {\n  project: 'my-app',\n  organization: 'acme', // your org's identity (its slug) when the platform deploys it\n  synth: {\n    source: { type: 'github', options: { repo: 'org/repo', branch: 'main' } },\n    plugin: { name: 'cdk-synth' },\n  },\n  stages: [\n    { stageName: 'Test', steps: [{ plugin: { name: 'jest' } }] },\n    { stageName: 'Security', steps: [{ plugin: { name: 'trivy' } }] },\n  ],\n});",
          "language": "typescript"
        }
      ]
    },
    {
      "id": "plugin-catalog-cut-and-paste",
      "title": "Plugin Catalog — Cut and Paste",
      "blocks": [
        {
          "type": "text",
          "content": "Every plugin is a reusable, containerized build step. Copy the plugin block into your pipeline definition."
        },
        {
          "type": "text",
          "content": "A step runs the plugin's own commands. There is no step-level commands field — the API refuses one with a 400. To change what a step does, set one of the plugin's env knobs in the step's metadata (non-namespaced metadata keys become environment variables, e.g. GRADLE_TASK below), add preCommands / postCommands around the plugin's commands, or replace them outright with the aws:cdk:pipelines:codebuildstep:commands metadata key. Each plugin's knobs are listed in its catalog page."
        },
        {
          "type": "text",
          "content": "Java (Spring Boot)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"java-corretto\" },\n        \"metadata\": { \"GRADLE_TASK\": \"assemble\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"java-corretto\" },\n        \"metadata\": { \"GRADLE_TASK\": \"test\" }\n      }]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"checkstyle\" } },\n        { \"plugin\": { \"name\": \"spotbugs\" }, \"failureBehavior\": \"warn\" }\n      ]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"snyk-java\" } },\n        { \"plugin\": { \"name\": \"trivy\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Node.js (React/Next.js)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"nodejs\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"jest\" } },\n        { \"plugin\": { \"name\": \"cypress\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"eslint\" } },\n        { \"plugin\": { \"name\": \"prettier\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"snyk-nodejs\" } },\n        { \"plugin\": { \"name\": \"trivy\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Python (Django/FastAPI)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"python\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"python-pytest\" } },\n        { \"plugin\": { \"name\": \"coverage-py\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"ruff\" } },\n        { \"plugin\": { \"name\": \"mypy\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"bandit\" } },\n        { \"plugin\": { \"name\": \"snyk-python\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Go (Gin/Echo)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"go\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"go-test\" }\n      }]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"golangci-lint\" }\n      }]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"gosec\" } },\n        { \"plugin\": { \"name\": \"govulncheck\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Rust (Axum/Actix)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"rust\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"cargo-test\" }\n      }]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"clippy\" } },\n        { \"plugin\": { \"name\": \"rustfmt\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"cargo-audit\" } },\n        { \"plugin\": { \"name\": \"snyk-rust\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": ".NET (ASP.NET Core)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"dotnet\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"dotnet-test\" }\n      }]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"dotnet-format\" } },\n        { \"plugin\": { \"name\": \"roslyn-analyzers\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"snyk-dotnet\" } },\n        { \"plugin\": { \"name\": \"trivy\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Ruby (Rails)"
        },
        {
          "type": "code",
          "content": "{\n  \"stages\": [\n    {\n      \"stageName\": \"Build\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"ruby\" }\n      }]\n    },\n    {\n      \"stageName\": \"Test\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"rails-test\" } },\n        { \"plugin\": { \"name\": \"minitest-coverage\" } }\n      ]\n    },\n    {\n      \"stageName\": \"Lint\",\n      \"steps\": [{\n        \"plugin\": { \"name\": \"rubocop\" }\n      }]\n    },\n    {\n      \"stageName\": \"Security\",\n      \"steps\": [\n        { \"plugin\": { \"name\": \"brakeman\" } },\n        { \"plugin\": { \"name\": \"bundler-audit\" } }\n      ]\n    }\n  ]\n}",
          "language": "json"
        }
      ]
    },
    {
      "id": "common-patterns",
      "title": "Common Patterns",
      "blocks": [
        {
          "type": "text",
          "content": "Adding Docker Build + Push"
        },
        {
          "type": "text",
          "content": "Append to any pipeline's stages:"
        },
        {
          "type": "code",
          "content": "{\n  \"stageName\": \"Publish\",\n  \"steps\": [{\n    \"plugin\": { \"name\": \"docker-build\" },\n    \"metadata\": {\n      \"ECR_REGISTRY\": \"123456789012.dkr.ecr.us-east-1.amazonaws.com\",\n      \"IMAGE_NAME\": \"123456789012.dkr.ecr.us-east-1.amazonaws.com/your-app\",\n      \"IMAGE_TAG\": \"latest\"\n    }\n  }]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Adding Terraform Deploy"
        },
        {
          "type": "code",
          "content": "{\n  \"stageName\": \"Deploy\",\n  \"steps\": [{\n    \"plugin\": { \"name\": \"terraform\" },\n    \"metadata\": { \"TF_ACTION\": \"apply\", \"TF_AUTO_APPROVE\": \"true\" }\n  }]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Adding Manual Approval Before Production"
        },
        {
          "type": "code",
          "content": "{\n  \"stageName\": \"Approval\",\n  \"steps\": [{\n    \"plugin\": { \"name\": \"manual-approval\" },\n    \"metadata\": { \"APPROVAL_COMMENT\": \"Approve deployment to production?\" }\n  }]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Adding Slack Notifications"
        },
        {
          "type": "code",
          "content": "{\n  \"stageName\": \"Notify\",\n  \"steps\": [{\n    \"plugin\": { \"name\": \"slack-notify\" },\n    \"metadata\": { \"SLACK_CHANNEL\": \"#deployments\" }\n  }]\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "The webhook URL is the plugin's required SLACK_WEBHOOK_URL secret — create it at pipeline-builder/{orgId}/SLACK_WEBHOOK_URL rather than putting it in the definition."
        },
        {
          "type": "text",
          "content": "Failure Behavior Options"
        },
        {
          "type": "code",
          "content": "// Fail the pipeline (default)\n{ \"plugin\": { \"name\": \"spotbugs\" } }\n\n// Log warning, continue pipeline\n{ \"plugin\": { \"name\": \"spotbugs\" }, \"failureBehavior\": \"warn\" }\n\n// Ignore failures silently\n{ \"plugin\": { \"name\": \"spotbugs\" }, \"failureBehavior\": \"ignore\" }",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Custom Compute Size"
        },
        {
          "type": "code",
          "content": "{\n  \"plugin\": { \"name\": \"java-corretto\" },\n  \"metadata\": {\n    \"aws:cdk:codebuild:buildenvironment:computetype\": \"LARGE\"\n  }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Options: SMALL (3GB, 2 vCPU), MEDIUM (7GB, 4 vCPU), LARGE (15GB, 8 vCPU), X2_LARGE (145GB, 72 vCPU)"
        }
      ]
    },
    {
      "id": "pipeline-naming",
      "title": "Pipeline naming",
      "blocks": [
        {
          "type": "text",
          "content": "A pipeline's names come from two values, and the platform owns one of them:"
        },
        {
          "type": "list",
          "items": [
            "organization is your org's identity, never chosen: a top-level org's"
          ]
        },
        {
          "type": "text",
          "content": "slug (acme), a team's <root-slug>-<team-slug> (acme-frontend). A slug is 2–20 lowercase letters and digits starting with a letter, with no hyphens, set when the org is created and never changed. Every create path (the dashboard, upload, templates, the CLI, Ask) may omit it; a different one is refused (400 PIPELINE_ORGANIZATION_MISMATCH). GET /pipelines/identity answers yours."
        },
        {
          "type": "list",
          "items": [
            "project is yours: a letter or digit, then letters, digits, -, _ and"
          ]
        },
        {
          "type": "text",
          "content": "., short enough that the CodePipeline name fits AWS's 100 characters (400 PIPELINE_NAME_INVALID says the maximum for your identity). Two projects that differ only in punctuation (spring-boot, spring_boot) share a slot, so the second is refused (409 PIPELINE_PROJECT_COLLISION)."
        },
        {
          "type": "text",
          "content": "They derive the CodePipeline <organization>-<project>-pipeline (acme-frontend-web-pipeline) and the stack <project>-<organization>, both lowercase, with a short hash when a name holds other characters — see Pipeline stack names. Because a slug has no hyphen, a runner's default prefix (acme- for the org, acme-frontend- for a team's own runner) can't match another org's or team's pipelines."
        },
        {
          "type": "text",
          "content": "The project and organization never change on update (400 PIPELINE_PROJECT_IMMUTABLE, 400 PIPELINE_ORGANIZATION_MISMATCH), and once a pipeline is registered as deployed, or while a pipeline runner is deploying it, nothing that changes its CodePipeline or stack name may change either (409 PIPELINE_IDENTITY_FROZEN): the new names would deploy a second stack and orphan the first. The registry records the names a pipeline actually deployed as and flags any that differ from these (identityMismatch); the pipeline page then warns that pipeline runners can't operate it."
        }
      ]
    },
    {
      "id": "complete-pipeline-example",
      "title": "Complete Pipeline Example",
      "blocks": [
        {
          "type": "text",
          "content": "A full pipeline definition for a Spring Boot application (organization is omitted: the platform sets your org's identity):"
        },
        {
          "type": "code",
          "content": "{\n  \"project\": \"my-api\",\n  \"visibility\": \"public\",\n  \"props\": {\n    \"project\": \"my-api\",\n    \"synth\": {\n      \"source\": {\n        \"type\": \"github\",\n        \"options\": { \"repo\": \"my-org/my-api\", \"branch\": \"main\", \"trigger\": \"AUTO\" }\n      },\n      \"plugin\": { \"name\": \"cdk-synth\" }\n    },\n    \"stages\": [\n      {\n        \"stageName\": \"Build\",\n        \"steps\": [{\n          \"plugin\": { \"name\": \"java-corretto\" },\n          \"metadata\": { \"GRADLE_TASK\": \"assemble\" },\n          \"timeout\": 30\n        }]\n      },\n      {\n        \"stageName\": \"Test\",\n        \"steps\": [{\n          \"plugin\": { \"name\": \"java-corretto\" },\n          \"metadata\": { \"GRADLE_TASK\": \"test\" },\n          \"timeout\": 45\n        }]\n      },\n      {\n        \"stageName\": \"Security\",\n        \"steps\": [\n          { \"plugin\": { \"name\": \"semgrep\" } },\n          { \"plugin\": { \"name\": \"trivy\" } }\n        ]\n      },\n      {\n        \"stageName\": \"Approval\",\n        \"steps\": [{\n          \"plugin\": { \"name\": \"manual-approval\" },\n          \"metadata\": { \"APPROVAL_COMMENT\": \"Deploy to production?\" }\n        }]\n      },\n      {\n        \"stageName\": \"Deploy\",\n        \"steps\": [{\n          \"plugin\": { \"name\": \"cdk-deploy\" }\n        }]\n      }\n    ]\n  }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Save as pipeline.json and deploy:"
        },
        {
          "type": "code",
          "content": "pipeline-manager pipeline create --file pipeline.json --no-verify-ssl\npipeline-manager pipeline deploy --id <returned-id> --no-verify-ssl --store-tokens",
          "language": "bash"
        }
      ]
    },
    {
      "id": "plugin-reference",
      "title": "Plugin Reference",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline Builder ships with 118 plugins across 10 categories. Every plugin runs as an isolated container step inside AWS CodePipeline, so build environments are reproducible and secrets never leak into image layers. See the Plugin Catalog Overview for the full index."
        },
        {
          "type": "text",
          "content": "Full plugin documentation by category:"
        },
        {
          "type": "list",
          "items": [
            "Language Plugins — Base build environments for each language",
            "Security Plugins — Vulnerability scanners and SAST/DAST tools",
            "Quality Plugins — Linters, formatters, code analysis",
            "Testing Plugins — Test runners, coverage, load testing",
            "Artifact Plugins — Docker builds, package publishing",
            "Deploy Plugins — Terraform, CloudFormation, Kubernetes, Helm",
            "Infrastructure Plugins — CDK synth, manual approval (built-in and custom), S3 cache, shell",
            "Notification Plugins — Slack, Teams, PagerDuty, email",
            "Monitoring Plugins — Datadog, New Relic, Sentry",
            "AI Plugins — AI-powered Dockerfile generation (Anthropic, OpenAI, Google, xAI, Bedrock)"
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/developer-guide.md"
};
