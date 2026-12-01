// GENERATED FROM docs/onboarding.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 5000916b9ade7ddb8cc7d4af4de1681c9998cc2e5bf1ff7c60f1d7cbd5cad3e5
// SPDX-License-Identifier: Apache-2.0
import { Rocket } from 'lucide-react';
import type { HelpTopic } from '../types';

export const onboardingTopic: HelpTopic = {
  "icon": Rocket,
  "id": "onboarding",
  "title": "Onboarding an Organization",
  "description": "First admin: login, org, members, access keys, event reporting, first pipeline",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "The end-to-end path from a freshly deployed platform to a working organization with your first pipeline. Each step links to the deep reference."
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
            "infra provision is the recommended installer, and it does far more than deploy: it also registers the initial system admin, loads the catalogs, and wires event reporting on AWS.",
            "If you provisioned that way, skip to Step 2. Steps 1, 5 and 6 are the manual equivalents.",
            "--with-events covers only the org you provisioned with. For each additional organization, don't re-provision — run the standalone store-token and setup-account commands.",
            "Steps 5–6 are AWS-only. Local and Minikube have no CodePipeline to stream events back from.",
            "Set real admin credentials before onboarding anything shared. The default bootstrap identifier is not a real address.",
            "Issuing a key is step-up gated, so store-token needs your password even when you are already signed in.",
            "Each GitHub-source sample needs the org's pipeline-builder/<orgId>/github-token secret (store it with pipeline-manager infra store-github-token --region <region>); the deploy checks it is there before CloudFormation runs. Repositories under several GitHub owners (fine-grained tokens are per owner) can add one per owner with --owner <github-owner> (pipeline-builder/<orgId>/github-token/<owner>); the deploy uses the owner's secret when it exists, else the default, and an owner secret added later takes effect on the next deploy."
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
          "content": "Who this is for: the first admin standing up an organization."
        },
        {
          "type": "text",
          "content": "If the platform isn't deployed yet, start here — infra provision is the recommended installer and covers most of the setup below in one command. If you deployed by hand, or you are onboarding an additional organization onto a running platform, the numbered steps are the manual path."
        }
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "text",
          "content": "There are two routes to the same end state, and which one you took decides how many of the steps below you actually run."
        },
        {
          "type": "table",
          "headers": [
            "Route",
            "What it is",
            "What you still do by hand"
          ],
          "rows": [
            [
              "infra provision (recommended)",
              "One command deploys the target, registers the initial system admin, loads plugins/compliance/samples, and on AWS stores the service tokens and wires event reporting",
              "Steps 2, 3, 4 and 7 — the things only you can decide"
            ],
            [
              "Manual",
              "Raw bin/setup.sh + init-platform.sh",
              "All seven steps"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Either way the sequence is the same: an admin identity exists, an organization is created under it, members and roles are granted, a credential is issued for automation, the AWS-side event path is wired, and then the first pipeline is built."
        }
      ]
    },
    {
      "id": "the-recommended-path-infra-provision",
      "title": "The recommended path: infra provision",
      "blocks": [
        {
          "type": "text",
          "content": "pipeline-manager infra provision is the default, recommended way to stand up the platform — and it does far more than deploy. In one command it deploys the target, registers the initial system admin login, and (with the flags below) loads the plugin catalog, compliance rules, and sample pipeline templates, plus wires up event reporting on AWS:"
        },
        {
          "type": "code",
          "content": "pipeline-manager infra provision --target docker \\\n  --admin-email admin@acme.com --admin-password 's3cret!' --with-all\n\npipeline-manager infra provision --target eks --region us-east-1 \\\n  --domain pipeline.example.com --hosted-zone-id Z123 \\\n  --admin-email admin@acme.com --admin-password 's3cret!' --with-all --with-events",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "When you provision this way, the platform-bootstrap steps are already done — you don't run init-platform.sh, store-token, or setup-account by hand:"
        },
        {
          "type": "table",
          "headers": [
            "What infra provision completes",
            "Flag",
            "Covers"
          ],
          "rows": [
            [
              "Register the initial system admin login",
              "--admin-email / --admin-password",
              "Step 1"
            ],
            [
              "Load plugins + compliance + samples",
              "--with-all",
              "Step 1's catalog loads"
            ],
            [
              "Store the service token (AWS)",
              "--with-events",
              "Step 5"
            ],
            [
              "Set up event reporting (AWS)",
              "--with-events",
              "Step 6"
            ]
          ]
        },
        {
          "type": "note",
          "content": "--init auto is the default, so init happens automatically: on EC2 the instance self-inits on first boot, on EKS in setup.sh's final phase, and on local/minikube provision runs it for you. See What infra provision handles."
        },
        {
          "type": "note",
          "content": "Per organization: the store-token secrets are scoped per org (pipeline-builder/{orgId}/platform). --with-events covers only the org you provisioned with. For each new organization you onboard, don't re-provision — run the standalone pipeline-manager infra store-token and pipeline-manager infra setup-account commands (Steps 5–6) to provision and wire that org's keys."
        },
        {
          "type": "text",
          "content": "After provisioning, skip straight to Step 2 — Create your organization. Steps 1, 5, and 6 below are the manual equivalents — for when you deployed the platform by hand (raw bin/setup.sh + init-platform.sh) or are onboarding an additional organization."
        }
      ]
    },
    {
      "id": "configuration-at-a-glance",
      "title": "Configuration at a glance",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "#",
            "Step",
            "Automated by provision?",
            "Manual tool"
          ],
          "rows": [
            [
              "1",
              "Register the initial system admin (+ load plugins/compliance/samples)",
              "✅ --admin-email/-password + --with-all",
              "init-platform.sh"
            ],
            [
              "2",
              "Create your organization",
              "— you do this",
              "Dashboard / API"
            ],
            [
              "3",
              "Invite members & assign roles",
              "— you do this",
              "Dashboard / API"
            ],
            [
              "4",
              "Create an access key",
              "— you do this",
              "auth pat"
            ],
            [
              "5",
              "Store the service-account keys (AWS)",
              "✅ --with-events",
              "infra store-token (×4: platform, registry:push, pipeline_registry:write, reporting:ingest)"
            ],
            [
              "6",
              "Set up event reporting (AWS)",
              "✅ --with-events",
              "infra setup-account"
            ],
            [
              "6b",
              "Install a pipeline runner (before your first Run; one per AWS account)",
              "— run in that account",
              "infra setup-account"
            ],
            [
              "7",
              "Create your first pipeline",
              "— you do this",
              "Dashboard / CLI / CDK"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Steps 5–6 apply to the AWS targets (EC2/EKS), where pipelines run on CodePipeline and stream execution events back for analytics. Local/Minikube can skip them."
        }
      ]
    },
    {
      "id": "step-1-register-the-initial-system-admin-manual-installs-only",
      "title": "Step 1 — Register the initial system admin (manual installs only)",
      "blocks": [
        {
          "type": "text",
          "content": "Provisioned with infra provision? This is already done — skip to Step 2."
        },
        {
          "type": "text",
          "content": "For a manual install (you ran bin/setup.sh yourself), init-platform.sh registers the first admin into the reserved system organization and loads the plugin catalog, compliance rules, and samples. Run it by hand only when you deployed without provision (or provisioned with --init manual):"
        },
        {
          "type": "code",
          "content": "./deploy/bin/init-platform.sh docker\n\nPLATFORM_IDENTIFIER=admin@acme.com PLATFORM_PASSWORD='s3cret!' \\\n  ./deploy/bin/init-platform.sh minikube",
          "language": "bash"
        },
        {
          "type": "note",
          "content": "Super-admin bootstrap: the system org can only be created by an email listed in the platform's BOOTSTRAP_SUPERADMIN_EMAILS. On a fresh install, PLATFORM_IDENTIFIER must be in that list (the stock defaults admin@internal align). If you set a custom identifier, add it to BOOTSTRAP_SUPERADMIN_EMAILS and restart the platform first, or the registration is rejected (403). See Post-Deploy: Initialize Platform."
        },
        {
          "type": "text",
          "content": "Then log in — from the dashboard (browse to your platform URL), or from the CLI:"
        },
        {
          "type": "code",
          "content": "pipeline-manager auth login --url https://platform.example.com",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The CLI has no password flag: it signs in through the browser with the device authorization grant, so the same SSO and step-up rules apply to a terminal sign-in as to the dashboard."
        },
        {
          "type": "text",
          "content": "See Authentication & SSO to add social login or enterprise SSO."
        }
      ]
    },
    {
      "id": "step-2-create-your-organization",
      "title": "Step 2 — Create your organization",
      "blocks": [
        {
          "type": "text",
          "content": "infra provision sets up the system org and the shared catalog, but your tenant organization is still yours to create — this is where onboarding a new org really begins. Organizations are the isolation boundary — pipelines, plugins, compliance rules, quotas, secrets, and billing are all scoped to one. The creator becomes the owner."
        },
        {
          "type": "text",
          "content": "Dashboard: open the Organizations page → Create Organization."
        },
        {
          "type": "text",
          "content": "API:"
        },
        {
          "type": "code",
          "content": "curl -X POST \"$PLATFORM_BASE_URL/api/organization\" \\\n  -H \"Authorization: Bearer $PLATFORM_TOKEN\" -H \"Content-Type: application/json\" \\\n  -d '{\"name\":\"acme-platform\",\"description\":\"Acme Platform Team\"}'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The org's slug is generated from its name (Acme Platform → acmeplatform, a number appended on a collision) and never changes: it is the organization every pipeline of the org is named after, and a team's pipelines are named <root-slug>-<team-slug> (see Pipeline naming)."
        },
        {
          "type": "text",
          "content": "Nested teams (an org under a parent) are created from the Members page → Create Team. See Org → Team Hierarchy."
        }
      ]
    },
    {
      "id": "step-3-invite-members-assign-roles",
      "title": "Step 3 — Invite members & assign roles",
      "blocks": [
        {
          "type": "text",
          "content": "Invite by email from the dashboard (Members page) or the API. Access is granted through Roles — named sets of resource:action permissions; a user's effective permissions are the union of their assigned Roles. Every org seeds built-in Admin and Member Roles (plus the Pipeline Automation / Pipeline Registration machine Roles the Step 5 service accounts hold); admins with roles:manage can add custom Roles."
        },
        {
          "type": "text",
          "content": "See Roles & Permissions for the full model and the permission catalog, and Feature Tiers for what each tier/seat count unlocks."
        }
      ]
    },
    {
      "id": "step-4-create-an-access-key",
      "title": "Step 4 — Create an access key",
      "blocks": [
        {
          "type": "text",
          "content": "An access key is a long-lived credential for CLI/CI/automation — it is what CI should hold, since a session token expires in minutes. Creation is step-up-gated, and the CLI earns that step-up in the browser as part of the same device sign-in, so nothing sensitive is typed at the prompt:"
        },
        {
          "type": "code",
          "content": "pipeline-manager auth pat --name ci --expires-days 30 --org <orgId>",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The command prints an export PLATFORM_TOKEN=pb_pat_… line — capture it into your CI secret store now: only the key's hash is kept, so it is never shown again. Bind it to a specific org with --org, and use --quiet to print only the export line for eval."
        },
        {
          "type": "text",
          "content": "The key is opaque — it carries nothing you can read, and each service trades it at platform for a 5-minute token. That is what makes revoking it (Dashboard → API Tokens → Access keys) take effect everywhere within five minutes, and what keeps the page's \"last used\" accurate. Rotate before expiry; the page flags a key expiring within 14 days, and one that has never been used."
        }
      ]
    },
    {
      "id": "step-5-store-the-service-account-keys-aws-targets",
      "title": "Step 5 — Store the service-account keys (AWS targets)",
      "blocks": [
        {
          "type": "text",
          "content": "Provisioned with --with-events? This is already done — skip to Step 7."
        },
        {
          "type": "note",
          "content": "The in-app setup guide surfaces this same store-token → setup-account sequence, with a region field and a with/without-DORA toggle — on the AWS targets only (DEPLOY_TARGET=aws-ec2/aws-eks). Org admins see it once as a popup on the dashboard (until an admin chooses \"Done — don't show again\"; \"Remind me later\" holds it off for a day), and it stays on the Downloads page with live progress: which of the four keys below exist, and whether events are arriving."
        },
        {
          "type": "text",
          "content": "CodeBuild and the event-ingestion Lambda each read a service-account key from AWS Secrets Manager (under pipeline-builder/{orgId}/…) — a machine identity owned by the org, not your own token. If you didn't pass --with-events, provision them by hand:"
        },
        {
          "type": "code",
          "content": "export PLATFORM_BASE_URL=https://pipeline.example.com\npipeline-manager auth login      # or export an access key as PLATFORM_TOKEN\n\npipeline-manager infra store-token --expires-days 30 --region us-east-1\npipeline-manager infra store-token --scope registry:push --region us-east-1\npipeline-manager infra store-token --scope pipeline_registry:write --region us-east-1\npipeline-manager infra store-token --scope reporting:ingest --region us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Each run confirms it's you once (the platform issues the key in a single step-up-gated call), so a passwordless account approves four times in the browser — once per key."
        },
        {
          "type": "text",
          "content": "No terminal and no password (a script, an SSO-only account)? Issue the key in the web UI on the organization's Service accounts page, then hand it over without a password:"
        },
        {
          "type": "code",
          "content": "pipeline-manager infra store-token --scope reporting:ingest --from-key - --region us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Paste the key and press Ctrl-D. The CLI checks it is on the right account with the right scope, replaces it with a fresh key, and retires the pasted one — what ends up in Secrets Manager never passed through your clipboard."
        },
        {
          "type": "text",
          "content": "The account connector (infra setup-account, step 6) rotates every stored key daily so none lapses — the event Lambda depends on it. Without a connector, re-run store-token before expiry. Full detail: Store Service Credentials."
        },
        {
          "type": "note",
          "content": "The pipeline_registry:write key lets a deployed pipeline register itself (pipeline deploy --store-tokens); the platform key cannot, and event ingest attributes events to an org through that registry."
        },
        {
          "type": "note",
          "content": "The registry:push one is not optional on AWS: synth wires that secret into every build image's pull credentials, so a pipeline deployed without it cannot start its builds."
        },
        {
          "type": "note",
          "content": "After a fresh deploy, re-run store-token before publishing plugins/pipelines — a fresh install has no service accounts yet, and image pulls will 401."
        }
      ]
    },
    {
      "id": "step-6-set-up-event-reporting-aws-targets",
      "title": "Step 6 — Set up event reporting (AWS targets)",
      "blocks": [
        {
          "type": "text",
          "content": "Provisioned with --with-events? This is already done — skip to Step 7."
        },
        {
          "type": "text",
          "content": "Otherwise, deploy the EventBridge → SQS → Lambda pipeline that streams CodePipeline/CodeBuild execution events into the reporting service — this powers the Reports dashboard (success rates, stage performance, DORA):"
        },
        {
          "type": "code",
          "content": "export PLATFORM_BASE_URL=https://pipeline.example.com\npipeline-manager infra setup-account --region us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "It creates (or updates) the account's connector stack — pipeline-builder-runner-<connectorId>, or pipeline-builder-reporting-<orgId> with --no-runner — whose reporting part is an EventBridge rule + SQS + DLQ + Lambda. The Lambda authenticates with the reporting:ingest service-account key from Step 5 — which it exchanges for a short-lived token per batch — so run Step 5 first. --scope reporting:ingest is required: without it the Lambda reads the platform key, which carries no scope, and the reporting service refuses every batch with 403 (\"Token must carry the 'reporting:ingest' scope\")."
        },
        {
          "type": "note",
          "content": "Measured lead time (optional — --dora): add --dora to also resolve source commit timestamps in your AWS account, so the Reports page shows measured commit→deploy lead time (the fourth DORA metric). Why it's a separate opt-in: deployment frequency, change-failure rate, and MTTR all work without it — only lead time needs it, and it's off by default because it adds an SCM call + a pipeline-builder/<orgId>/github-token secret read on every deploy event (latency/cost). Enable it for orgs on the Advanced Reporting add-on; with it off, lead time simply reports unknown. Re-run setup-account --dora any time to toggle."
        },
        {
          "type": "note",
          "content": "Privacy: the Lambda runs inside your AWS account and forwards only execution telemetry (pipeline id, stage/action, status, timing, commit). Your AWS account number and the pipeline ARN are never forwarded — see What is (and isn't) forwarded."
        },
        {
          "type": "text",
          "content": "Full detail: Deploy EventBridge Reporting Infrastructure · DORA Metrics."
        }
      ]
    },
    {
      "id": "step-6b-install-a-pipeline-runner-before-your-first-run",
      "title": "Step 6b — Install a pipeline runner (before your first Run)",
      "blocks": [
        {
          "type": "text",
          "content": "Install a runner before you run your first pipeline. Runners are the only way the platform starts and stops pipelines: it never has pipelines in its own AWS account and holds no CodePipeline access, so Run on a pipeline whose account has no runner answers NO_RUNNER and links back here. provision does not install one, because the runner lives in the account your pipelines deploy to, with that account's credentials."
        },
        {
          "type": "text",
          "content": "A runner is a small Lambda in your account. The platform queues run requests and pushes them, signed, to the runner's Function URL; the runner finds the pipeline by its pb.pipeline-id tag and starts or stops it with its own role. The platform holds no AWS access to the account, no account number, and the runner holds no platform credential. One runner per AWS account per organization covers every region it lists; setup-account refuses a second one of your org in an account and warns when another org's runner is already there (a shared AWS account is a shared trust boundary: give each org distinct --allowed-prefixes values). Run this once per AWS account, with credentials for that account (an org admin with org_settings:write; it asks for a step-up):"
        },
        {
          "type": "code",
          "content": "export PLATFORM_BASE_URL=https://pipeline.example.com\npipeline-manager auth login\npipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2 --name \"Prod — US East\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "It registers the runner with the platform, deploys its stack and runs a test. Your organization's first runner also creates its runner signing key: every run request is signed with it, and only your org's runners trust it. View and rotate it on the Signing key card, or with pipeline-manager runner signing-key status|rotate|finish. A team uses its parent's shared runners and key with no setup; a team's first runner creates its top-level organization's key if that organization has none yet. Manage runners under Settings → Organization → Pipelines → Pipeline runners; remove one with pipeline-manager infra remove-account."
        },
        {
          "type": "text",
          "content": "Let the dashboard deploy new pipelines (optional). Add --deploy to setup-account (after infra store-token --scope registry:push --region <stack-region> and infra bootstrap in each allowlisted region, or pass --bootstrap) and the runner can also deploy a never-deployed pipeline into its account: the create form's Create and deploy (its Deploy with shows the runner) and a new pipeline's page then offer Deploy to runner (region) behind a step-up, with no AWS credentials on your machine. Deploying needs a two-factor session (sign in with a passkey or an authenticator app), and you get an inbox notification when the deploy finishes. No CLI at hand? A runner without deploys shows Enable deploys in AWS, which opens its stack's Update page in the CloudFormation console with EnableDeploy=true and the checklist to finish first. What a deploy may create is limited by the account's CDK bootstrap execution policy. Full detail: Deploying a pipeline through a runner."
        },
        {
          "type": "text",
          "content": "Prefer no inbound endpoint? Use pipeline-manager pipeline run --id <pipelineId> (and pipeline stop) with your own AWS credentials instead. Full detail: Cross-account pipeline runner."
        },
        {
          "type": "note",
          "content": "Runners are available to every org; there is no feature to request and nothing for the platform operator to configure."
        }
      ]
    },
    {
      "id": "step-7-create-your-first-pipeline",
      "title": "Step 7 — Create your first pipeline",
      "blocks": [
        {
          "type": "text",
          "content": "Five ways in — pick whichever fits (Developer Guide → Five Ways):"
        },
        {
          "type": "list",
          "items": [
            "Dashboard visual builder, or AI prompt (\"build a Node service pipeline for …\").",
            "Golden-path template — instantiate a governed starter by filling a few inputs (Templates).",
            "CLI — pipeline-manager pipeline create then pipeline synth / pipeline deploy (needs local deploy prerequisites)."
          ]
        },
        {
          "type": "text",
          "content": "A pipeline created in the dashboard is a config until it is deployed. With a deploy-enabled runner (Step 6b) the create flow deploys it for you; otherwise deploy it with pipeline-manager pipeline deploy --id <pipelineId>. A pipeline generated from a Git URL reads the repository through an AWS CodeConnections connection: create one for your Git provider in the AWS console (Developer Tools → Settings → Connections) before you start, and paste its ARN into the review's Source connection. For a GitHub repository, DORA lead time (setup-account --dora) still reads a GitHub token from pipeline-builder/<orgId>/github-token in the deploy account — the connection does not cover commit lookups (DORA Metrics). The review's automatic Check says what would refuse the create before you click it (Developer Guide → AI Prompt)."
        },
        {
          "type": "list",
          "items": [
            "CDK construct (CDK Usage) or REST API (API Reference)."
          ]
        },
        {
          "type": "text",
          "content": "If you provisioned with --with-all, the language Samples are already loaded as a starting point — remember each GitHub-source sample needs the org's pipeline-builder/<orgId>/github-token secret (pipeline-manager infra store-github-token --region <region>; sample prerequisites)."
        }
      ]
    },
    {
      "id": "verify",
      "title": "Verify",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Login works — dashboard loads; pipeline-manager status is green.",
            "Catalog loaded — plugins, compliance rules, and samples appear (from provision --with-all or init-platform.sh).",
            "Org is active — it appears on the Organizations page; you're the owner.",
            "Token stored (AWS) — pipeline-manager audit tokens shows the platform token, not expiring soon.",
            "Events flowing (AWS) — after a pipeline runs, the Reports page shows executions, and the connector's reporting line on the Pipeline runners page shows a recent last event with 0 failed."
          ]
        }
      ]
    },
    {
      "id": "next-steps",
      "title": "Next steps",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Didn't load the catalog at provision time? infra provision --with-all or init-platform.sh loads plugins/compliance/samples.",
            "Enforce standards before pipelines are created: Compliance.",
            "Add add-on bundles / discounts to raise pooled caps.",
            "Operate it: Deploy Operations runbook."
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/onboarding.md"
};
