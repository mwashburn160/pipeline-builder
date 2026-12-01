// GENERATED FROM docs/cdk-usage.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: e57c8b45da29ec5ca83cb640c0214933256e13c847843352fb4845a7531b1079
// SPDX-License-Identifier: Apache-2.0
import { Boxes } from 'lucide-react';
import type { HelpTopic } from '../types';

export const cdkUsageTopic: HelpTopic = {
  "icon": Boxes,
  "id": "cdk-usage",
  "title": "CDK Usage",
  "description": "Define pipelines as infrastructure-as-code with the PipelineBuilder CDK construct",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Define pipelines as infrastructure-as-code with the PipelineBuilder construct. They deploy as native AWS CodePipeline + CodeBuild in your own account."
        },
        {
          "type": "code",
          "content": "npm install @pipeline-builder/pipeline-core",
          "language": "bash"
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
            "You declare a synth source and a set of stages; the construct synthesizes the AWS resources.",
            "Each step is a containerized plugin, drawn from a catalog of 119.",
            "Fine-grained behaviour layers on through typed props and metadata keys — VPC, IAM roles, secrets, cross-account, scheduling, artifacts.",
            "Three levels of IAM control: the pipeline role, the step's build project role, and the step's action role.",
            "Secrets resolve per org from pipeline-builder/{orgId}/{secretName} and are injected as SECRETS_MANAGER build variables, never baked into an image.",
            "A CodeStar/CodeConnections source avoids GitHub tokens entirely — the recommended source type. A GitHub source without a token reads pipeline-builder/{orgId}/github-token (store it with pipeline-manager infra store-github-token --region <region>).",
            "cdk packages are peer dependencies. Only pipeline-manager pins them, and two copies of constructs produce a confusing crash."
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
          "content": "This guide is for developers defining pipelines as infrastructure-as-code with the PipelineBuilder construct from @pipeline-builder/pipeline-core."
        },
        {
          "type": "text",
          "content": "For the other four ways to create a pipeline see the Developer Guide; for ready-made stacks, Samples."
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
            "Install @pipeline-builder/pipeline-core.",
            "Declare a synth source — where the code comes from, and the plugin that synthesizes it.",
            "Declare stages, each a named group of steps that reference catalog plugins.",
            "Layer configuration on through typed props (network, role, security group) and metadata keys, which follow prop > metadata > env precedence.",
            "cdk deploy — the construct emits native CodePipeline and CodeBuild resources into your account.",
            "Register it with the platform so it appears in the catalog and reports executions; pipeline-manager pipeline create --deploy does both in one step."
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
            "Install the package and add it to your CDK app.",
            "Choose a source type — see Source types. Prefer CodeStar/CodeConnections over a GitHub OAuth token.",
            "Set orgId on BuilderProps if any plugin declares secrets, or they cannot resolve.",
            "Define stages and steps, pinning each plugin with a filter.",
            "Add networking if builds must run in a VPC — VPC and network configuration.",
            "Decide the IAM posture — IAM roles covers all three levels.",
            "Deploy, then confirm the stack and the platform registration. In your own CDK app you name the Stack; pipeline-manager pipeline synth / deploy name it from project and organization — plain <project>-<organization> (lowercased) only when the organization has no hyphen and the name meets CloudFormation's rules, otherwise a sanitized base plus -<8-hex digest> (Pipeline stack names). Through the platform, organization is always your org's identity: its slug, or for a team <root-slug>-<team-slug>."
          ]
        }
      ]
    },
    {
      "id": "quick-start",
      "title": "Quick Start",
      "blocks": [
        {
          "type": "code",
          "content": "import { App, Stack } from 'aws-cdk-lib';\nimport { PipelineBuilder } from '@pipeline-builder/pipeline-core/cdk';\n\nconst app = new App();\nconst stack = new Stack(app, 'MyPipelineStack', {\n  env: { account: '123456789012', region: 'us-east-1' },\n});\n\nnew PipelineBuilder(stack, 'MyPipeline', {\n  project: 'my-app',\n  organization: 'my-org',\n  synth: {\n    source: { type: 'github', options: { repo: 'my-org/my-app', branch: 'main' } },\n    plugin: { name: 'cdk-synth', filter: { version: '1.0.0' } },\n  },\n  stages: [\n    {\n      stageName: 'Test',\n      steps: [{ plugin: { name: 'jest', filter: { version: '1.0.0' } } }],\n    },\n    {\n      stageName: 'Deploy',\n      steps: [{ plugin: { name: 'cdk-deploy', filter: { version: '1.0.0' } }, env: { ENVIRONMENT: 'production' } }],\n    },\n  ],\n});",
          "language": "typescript"
        },
        {
          "type": "note",
          "content": "Prerequisite for cdk synth / cdk deploy: the AWS CDK CLI on PATH. Nothing is bundled at synth, and every plugin must arrive pre-resolved in resolvedPlugins (an unresolved plugin fails the synth). See Pipeline Manager → local deploy prerequisites."
        }
      ]
    },
    {
      "id": "builderprops-reference",
      "title": "BuilderProps Reference",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Property",
            "Type",
            "Required",
            "Description"
          ],
          "rows": [
            [
              "project",
              "string",
              "Yes",
              "Project identifier (sanitized for resource names: non-alphanumerics → _, lowercased)"
            ],
            [
              "organization",
              "string",
              "Yes",
              "Organization identifier (sanitized the same way)"
            ],
            [
              "environment",
              "string",
              "No",
              "Deploy environment (e.g. production) for a single-environment pipeline: marks the deploy stage in the pb.deploys tag for DORA metrics. Multi-environment pipelines set environment per stage instead"
            ],
            [
              "orgId",
              "string",
              "No",
              "Tenant ID for resolving per-org secrets from Secrets Manager"
            ],
            [
              "pipelineId",
              "string",
              "No",
              "The platform's pipeline record id, injected as PIPELINE_ID for the autonomous synth (set by pipeline-manager)"
            ],
            [
              "pipelineName",
              "string",
              "No",
              "Custom name (a CodePipeline name, at most 100 characters). Default: {organization}-{project}-pipeline, lowercased — the project's non-alphanumerics → _, the organization keeping its hyphens (acme-frontend / web → acme-frontend-web-pipeline) — plus -<8-hex hash> of the raw pair when either name holds anything but letters, digits and - (so spring_boot and spring-boot never share a pipeline). The platform refuses a project too long for this name to fit (PIPELINE_NAME_INVALID)"
            ],
            [
              "synth",
              "SynthOptions",
              "Yes",
              "Synthesis step configuration (source + plugin)"
            ],
            [
              "stages",
              "StageOptions[]",
              "No",
              "Pipeline stages, each with one or more build steps"
            ],
            [
              "global",
              "MetaDataType",
              "No",
              "Metadata inherited by all steps"
            ],
            [
              "vars",
              "Record<string, unknown>",
              "No",
              "Pipeline-level template variables, exposed as {{ pipeline.vars.* }} (Template Syntax)"
            ],
            [
              "defaults",
              "CodeBuildDefaults",
              "No",
              "Pipeline-level CodeBuild defaults (VPC, env vars)"
            ],
            [
              "role",
              "RoleConfig",
              "No",
              "IAM role for the CodePipeline (omit for auto-creation)"
            ],
            [
              "schedule",
              "string",
              "No",
              "Cron/rate expression for scheduled execution"
            ],
            [
              "tags",
              "Record<string, string>",
              "No",
              "Tags applied to all pipeline resources"
            ],
            [
              "resolvedPlugins",
              "Record<string, ResolvedPlugin>",
              "No",
              "Plugins pre-resolved from the platform, keyed by artifact alias. pipeline-manager pipeline synth fills it; a plugin missing from it fails the synth"
            ],
            [
              "toolchain",
              "{ release: string }",
              "No",
              "Pin the whole managed toolchain release (pipeline-bootstrap + cdk-synth, e.g. { \"release\": \"1.4.2\" }). Omit to follow your organization's default, its canary or the platform default. Must name an eligible release when it changes (TOOLCHAIN_RELEASE_NOT_ELIGIBLE); a pin whose release is later yanked keeps resolving, with a warning. Templates never carry it. See Pipeline Manager → The toolchain release"
            ]
          ]
        }
      ]
    },
    {
      "id": "source-types",
      "title": "Source Types",
      "blocks": [
        {
          "type": "text",
          "content": "GitHub"
        },
        {
          "type": "code",
          "content": "synth: {\n  source: {\n    type: 'github',\n    options: {\n      repo: 'my-org/my-app',       // Required: owner/repo\n      branch: 'main',               // Default: 'main'\n      trigger: TriggerType.AUTO,     // AUTO = poll for changes, NONE = manual, SCHEDULE = cron\n    },\n  },\n  plugin: { name: 'cdk-synth' },\n}",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Without a token, a GitHub source authenticates with the org's Secrets Manager secret pipeline-builder/<orgId>/github-token (the PipelineBuilder orgId prop; DORA lead time reads the same secret). Store it once per account/region with pipeline-manager infra store-github-token --region <region> — it reads the token from stdin or a hidden prompt, checks it with GitHub and never echoes it. A synth with no orgId refuses a token-less GitHub source; there is no fallback to CDK's bare github-token secret. The runner deploy job checks the secret is there before CloudFormation runs (ACCOUNT_SECRETS_MISSING, naming this command)."
        },
        {
          "type": "text",
          "content": "Per-owner tokens. A fine-grained GitHub token is issued for one owner (user or organization), so an org whose repositories span owners can store one per owner: pipeline-manager infra store-github-token --region <region> --owner <github-owner> writes pipeline-builder/<orgId>/github-token/<owner> (owner lowercased). A token-less GitHub source and DORA lead time use the repository owner's secret when it exists, else the org default pipeline-builder/<orgId>/github-token. The runner deploy makes that choice and the deployed pipeline references the chosen secret, so an owner secret added later takes effect on the pipeline's next deploy."
        },
        {
          "type": "text",
          "content": "CodeStar Connection (GitHub, Bitbucket, GitLab)"
        },
        {
          "type": "code",
          "content": "source: {\n  type: 'codestar',\n  options: {\n    repo: 'my-org/my-app',\n    branch: 'main',\n    connectionArn: 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc-123',\n    codeBuildCloneOutput: true,   // Enable full git history in CodeBuild\n    trigger: TriggerType.AUTO,    // AUTO = push-based webhook (no polling), NONE = manual\n  },\n}",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Creating the connection"
        },
        {
          "type": "text",
          "content": "The connectionArn above refers to an AWS CodeConnections (formerly CodeStar Connections) resource you create once per Git provider, then reuse across pipelines. A brand-new connection is created in a PENDING state and only works after you finish the handshake in the console:"
        },
        {
          "type": "list",
          "items": [
            "AWS Console → Developer Tools → Settings → Connections → Create connection (or CLI: aws codeconnections create-connection --provider-type GitHub --connection-name my-app).",
            "Pick the provider — GitHub, GitHub Enterprise Server, Bitbucket, or GitLab — name it, and click Connect.",
            "Install / authorize the AWS Connector app for your Git org when prompted (GitHub: \"Install a new app\" → choose the org → select repos), then Connect to finish. This flips the connection from Pending to Available.",
            "Copy the connection ARN (arn:aws:codeconnections:<region>:<account>:connection/<uuid>; an ARN with AWS's former codestar-connections service prefix also works) into connectionArn.",
            "Ensure the pipeline/deploy role can use it — allow codeconnections:UseConnection (and codestar-connections:UseConnection) on that ARN."
          ]
        },
        {
          "type": "note",
          "content": "A connection left in Pending (its app was never authorized) makes the Source stage fail with an access error. Authorizing the connector is a one-time, console-only step — it can't be completed from CDK."
        },
        {
          "type": "text",
          "content": "S3"
        },
        {
          "type": "code",
          "content": "source: {\n  type: 's3',\n  options: {\n    bucketName: 'my-source-bucket',\n    objectKey: 'source.zip',       // Default: 'source.zip'\n    trigger: TriggerType.AUTO,     // Start on S3 object-change events\n  },\n}",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "CodeCommit"
        },
        {
          "type": "code",
          "content": "source: {\n  type: 'codecommit',\n  options: {\n    repositoryName: 'my-repo',\n    branch: 'main',\n  },\n}",
          "language": "typescript"
        }
      ]
    },
    {
      "id": "stages-and-steps",
      "title": "Stages and Steps",
      "blocks": [
        {
          "type": "text",
          "content": "Each stage contains one or more steps. Each step references a plugin."
        },
        {
          "type": "code",
          "content": "stages: [\n  {\n    stageName: 'Quality',\n    steps: [\n      {\n        plugin: { name: 'eslint', filter: { version: '1.0.0' } },\n        failureBehavior: 'warn',              // Don't block pipeline on lint failures\n      },\n      {\n        plugin: { name: 'prettier', filter: { version: '1.0.0' } },\n        failureBehavior: 'warn',\n      },\n    ],\n  },\n  {\n    stageName: 'Test',\n    steps: [\n      {\n        plugin: { name: 'jest', filter: { version: '1.0.0' } },\n        timeout: 30,                           // Minutes\n        env: { NODE_ENV: 'test' },\n      },\n    ],\n  },\n  {\n    stageName: 'Deploy',\n    steps: [\n      {\n        plugin: { name: 'cdk-deploy', filter: { version: '1.0.0' } },\n        position: 'post',                     // Run after stage deployment\n        env: { ENVIRONMENT: 'production' },\n      },\n    ],\n  },\n],",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Step Options"
        },
        {
          "type": "table",
          "headers": [
            "Property",
            "Type",
            "Description"
          ],
          "rows": [
            [
              "plugin",
              "PluginOptions",
              "Plugin to run (name, version, filter)"
            ],
            [
              "env",
              "Record<string, string>",
              "Environment variables"
            ],
            [
              "timeout",
              "number",
              "Max execution time in minutes"
            ],
            [
              "position",
              "`'pre' \\",
              "'post'`",
              "Before or after stage deployment (default: 'pre')"
            ],
            [
              "failureBehavior",
              "`'fail' \\",
              "'warn' \\",
              "'ignore'`",
              "Override plugin default"
            ],
            [
              "metadata",
              "MetaDataType",
              "Step-level metadata"
            ],
            [
              "network",
              "NetworkConfig",
              "Step-level VPC/subnet config"
            ],
            [
              "preInstallCommands",
              "string[]",
              "Run before plugin install commands"
            ],
            [
              "postInstallCommands",
              "string[]",
              "Run after plugin install commands"
            ],
            [
              "preCommands",
              "string[]",
              "Run before plugin build commands"
            ],
            [
              "postCommands",
              "string[]",
              "Run after plugin build commands"
            ],
            [
              "inputArtifact",
              "ArtifactKey",
              "Input from a previous step's output"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Options"
        },
        {
          "type": "code",
          "content": "plugin: {\n  name: 'jest',                    // Required: registered plugin name\n  alias: 'jest-unit',             // Alias for multiple uses of same plugin\n  filter: {                        // Optional lookup filter\n    version: '^1.2',               // Pin or range the version: 1.2.3, ^1, ~1.2, 1.x, latest\n  },                               // (omit it to use the plugin's default version)\n  metadata: {                      // Plugin-level metadata overrides\n    'aws:cdk:codebuild:buildenvironment:computetype': 'BUILD_GENERAL1_MEDIUM',\n  },\n}",
          "language": "typescript"
        }
      ]
    },
    {
      "id": "vpc-and-network-configuration",
      "title": "VPC and Network Configuration",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline-Level (applies to all CodeBuild actions)"
        },
        {
          "type": "code",
          "content": "new PipelineBuilder(stack, 'Pipeline', {\n  project: 'my-app',\n  organization: 'my-org',\n  defaults: {\n    network: {\n      type: 'vpcId',\n      options: { vpcId: 'vpc-abc123', subnetType: 'PRIVATE_WITH_EGRESS' },\n    },\n  },\n  synth: { ... },\n  stages: [ ... ],\n});",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Step-Level Override"
        },
        {
          "type": "code",
          "content": "stages: [{\n  stageName: 'Deploy',\n  steps: [{\n    plugin: { name: 'cdk-deploy' },\n    network: {\n      type: 'subnetIds',\n      options: {\n        vpcId: 'vpc-abc123',\n        subnetIds: ['subnet-111', 'subnet-222'],\n        securityGroupIds: ['sg-abc'],\n      },\n    },\n  }],\n}],",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Network Types"
        },
        {
          "type": "table",
          "headers": [
            "Type",
            "Description"
          ],
          "rows": [
            [
              "subnetIds",
              "Explicit VPC ID + subnet IDs + optional security group IDs"
            ],
            [
              "vpcId",
              "Look up VPC by ID, select subnets by type (PRIVATE_WITH_EGRESS, PUBLIC, etc.)"
            ],
            [
              "vpcLookup",
              "Look up VPC by tags, select subnets by type"
            ]
          ]
        }
      ]
    },
    {
      "id": "iam-roles",
      "title": "IAM Roles",
      "blocks": [
        {
          "type": "text",
          "content": "Three levels of IAM role control:"
        },
        {
          "type": "text",
          "content": "Pipeline Role"
        },
        {
          "type": "text",
          "content": "The pipeline-level role uses codepipeline.amazonaws.com as trust principal."
        },
        {
          "type": "code",
          "content": "new PipelineBuilder(stack, 'Pipeline', {\n  role: {\n    type: 'roleArn',\n    options: { roleArn: 'arn:aws:iam::123456789012:role/MyPipelineRole', mutable: false },\n  },\n  // ...\n});",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Step Project Role (CodeBuild)"
        },
        {
          "type": "text",
          "content": "Control the CodeBuild project's IAM role via metadata:"
        },
        {
          "type": "code",
          "content": "steps: [{\n  plugin: { name: 'cdk-deploy' },\n  metadata: {\n    'aws:cdk:pipelines:codebuildstep:role': JSON.stringify({\n      type: 'roleArn',\n      roleArn: 'arn:aws:iam::123456789012:role/MyCodeBuildRole',\n    }),\n  },\n}],",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Step Action Role (CodePipeline Action)"
        },
        {
          "type": "code",
          "content": "metadata: {\n  'aws:cdk:pipelines:codebuildstep:actionrole': JSON.stringify({\n    type: 'roleArn',\n    roleArn: 'arn:aws:iam::123456789012:role/MyActionRole',\n  }),\n}",
          "language": "typescript"
        },
        {
          "type": "table",
          "headers": [
            "Level",
            "Config",
            "Trust Principal"
          ],
          "rows": [
            [
              "Pipeline",
              "BuilderProps.role",
              "codepipeline.amazonaws.com"
            ],
            [
              "Step project",
              "codebuildstep:role metadata",
              "codebuild.amazonaws.com"
            ],
            [
              "Step action",
              "codebuildstep:actionrole metadata",
              "Pipeline's role"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Role Types"
        },
        {
          "type": "table",
          "headers": [
            "Type",
            "Description"
          ],
          "rows": [
            [
              "roleArn",
              "Import existing role by ARN"
            ],
            [
              "roleName",
              "Import existing role by name"
            ],
            [
              "oidc",
              "Create new role with OIDC federated trust"
            ],
            [
              "codeBuildDefault",
              "Create new role with codebuild.amazonaws.com trust (steps only)"
            ]
          ]
        }
      ]
    },
    {
      "id": "secrets-management",
      "title": "Secrets Management",
      "blocks": [
        {
          "type": "text",
          "content": "Secrets are resolved from AWS Secrets Manager at build time using the org-scoped naming convention."
        },
        {
          "type": "code",
          "content": "new PipelineBuilder(stack, 'Pipeline', {\n  project: 'my-app',\n  organization: 'acme',\n  orgId: 'org-abc123',        // Enables per-org secret resolution\n  synth: { ... },\n  stages: [{\n    stageName: 'Security',\n    steps: [{\n      plugin: {\n        name: 'snyk-nodejs',    // Plugin declares: secrets: [{ name: 'SNYK_TOKEN', required: true }]\n        filter: { version: '1.0.0' },\n      },\n    }],\n  }],\n});",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Resolution path: pipeline-builder/{orgId}/SNYK_TOKEN in Secrets Manager."
        },
        {
          "type": "text",
          "content": "Secrets are injected as SECRETS_MANAGER-type CodeBuild environment variables — never stored in images or logs."
        }
      ]
    },
    {
      "id": "cross-account-deployments",
      "title": "Cross-Account Deployments",
      "blocks": [
        {
          "type": "code",
          "content": "new PipelineBuilder(stack, 'Pipeline', {\n  project: 'my-app',\n  organization: 'acme',\n  global: {\n    'aws:cdk:pipelines:codepipeline:crossaccountkeys': 'true',\n  },\n  synth: {\n    source: {\n      type: 'codestar',\n      options: {\n        repo: 'acme/my-app',\n        connectionArn: 'arn:aws:codestar-connections:us-east-1:111111111111:connection/...',\n      },\n    },\n    plugin: { name: 'cdk-synth' },\n  },\n  stages: [{\n    stageName: 'Deploy-Staging',\n    steps: [{\n      plugin: { name: 'cdk-deploy' },\n      env: {\n        CDK_DEPLOY_ACCOUNT: '222222222222',\n        CDK_DEPLOY_REGION: 'us-west-2',\n      },\n    }],\n  }],\n});",
          "language": "typescript"
        }
      ]
    },
    {
      "id": "scheduled-pipelines",
      "title": "Scheduled Pipelines",
      "blocks": [
        {
          "type": "code",
          "content": "new PipelineBuilder(stack, 'Pipeline', {\n  project: 'nightly-tests',\n  organization: 'acme',\n  schedule: 'cron(0 2 * * ? *)',    // Run at 2 AM UTC daily\n  synth: { ... },\n  stages: [ ... ],\n});",
          "language": "typescript"
        },
        {
          "type": "text",
          "content": "Or use source-level schedule trigger:"
        },
        {
          "type": "code",
          "content": "source: {\n  type: 's3',\n  options: {\n    bucketName: 'my-bucket',\n    trigger: TriggerType.SCHEDULE,\n    schedule: 'rate(1 day)',\n  },\n}",
          "language": "typescript"
        }
      ]
    },
    {
      "id": "artifact-passing-between-steps",
      "title": "Artifact Passing Between Steps",
      "blocks": [
        {
          "type": "text",
          "content": "Pass output from one step as input to another:"
        },
        {
          "type": "code",
          "content": "stages: [\n  {\n    stageName: 'Build',\n    steps: [{\n      plugin: { name: 'nodejs', alias: 'build-app' },\n      // Output goes to primaryOutputDirectory (e.g., 'dist')\n    }],\n  },\n  {\n    stageName: 'Deploy',\n    steps: [{\n      plugin: { name: 'cdk-deploy' },\n      inputArtifact: {\n        stageName: 'Build',\n        stageAlias: 'Build',\n        pluginName: 'nodejs',\n        pluginAlias: 'build-app',\n        outputDirectory: 'dist',\n      },\n    }],\n  },\n],",
          "language": "typescript"
        }
      ]
    },
    {
      "id": "metadata-keys",
      "title": "Metadata Keys",
      "blocks": [
        {
          "type": "text",
          "content": "Metadata controls fine-grained CDK behavior. Set at global, defaults, or step level."
        },
        {
          "type": "text",
          "content": "Common Keys"
        },
        {
          "type": "table",
          "headers": [
            "Key",
            "Values",
            "Description"
          ],
          "rows": [
            [
              "codepipeline:selfmutation",
              "'true'/'false'",
              "Pipeline self-update on code changes"
            ],
            [
              "codepipeline:dockerenabledforsynth",
              "'true'/'false'",
              "Docker available during synth"
            ],
            [
              "codepipeline:crossaccountkeys",
              "'true'/'false'",
              "KMS keys for cross-account"
            ],
            [
              "codebuildstep:timeout",
              "'30'",
              "Step timeout in minutes"
            ],
            [
              "buildenvironment:privileged",
              "'true'/'false'",
              "Docker-in-Docker mode"
            ],
            [
              "buildenvironment:computetype",
              "'BUILD_GENERAL1_SMALL' etc.",
              "Instance size"
            ],
            [
              "network:vpcid",
              "VPC ID",
              "VPC for builds"
            ],
            [
              "network:subnetids",
              "Comma list (or array) of subnet IDs",
              "Subnet placement"
            ],
            [
              "notifications:topic:arn",
              "SNS topic ARN",
              "Pipeline event notifications"
            ]
          ]
        },
        {
          "type": "text",
          "content": "See Metadata Keys for the complete list of 81 keys."
        }
      ]
    },
    {
      "id": "cdk-examples",
      "title": "CDK Examples",
      "blocks": [
        {
          "type": "text",
          "content": "Self-contained stack classes in deploy/samples/cdk/:"
        },
        {
          "type": "table",
          "headers": [
            "Sample",
            "Pattern"
          ],
          "rows": [
            [
              "basic-pipeline-ts",
              "Simplest usage — GitHub source, 4 stages"
            ],
            [
              "vpc-isolated-pipeline-ts",
              "VPC networking with step-level overrides"
            ],
            [
              "multi-account-pipeline-ts",
              "Cross-account with CodeStar, ManualApproval"
            ],
            [
              "monorepo-pipeline-ts",
              "Monorepo with factory functions, per-service Docker"
            ],
            [
              "custom-iam-roles-ts",
              "Three levels of IAM role control"
            ],
            [
              "secrets-management-ts",
              "Secrets Manager with orgId-scoped resolution"
            ]
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/cdk-usage.md"
};
