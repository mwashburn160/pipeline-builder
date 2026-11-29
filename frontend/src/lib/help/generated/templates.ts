// GENERATED FROM docs/templates.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 88827c454527891b56d57080a7c390d7eaa97087ed6b94f3e87f81c263fc3534
// SPDX-License-Identifier: Apache-2.0
import { Braces } from 'lucide-react';
import type { HelpTopic } from '../types';

export const templatesTopic: HelpTopic = {
  "icon": Braces,
  "id": "templates",
  "title": "Templates",
  "description": "Synth-time {{ … }} templating for pipelines and plugins",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "A minimal {{ path.to.value }} syntax in both pipeline configs (pipeline.json) and plugin specs (plugin-spec.yaml)."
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
            "Resolved once, at synthesis time, against a fixed scope. No runtime evaluation and no code execution — ever.",
            "Opt-in. A plugin or pipeline that uses no {{ ... }} tokens behaves exactly as it did before.",
            "One plugin, many environments. Parameterize namespaces, regions and cluster names through pipeline.metadata.*.",
            "A whole-field template produces native types; mix it with literal text and it stays a string, with the filter ignored.",
            "Plugins can declare a contract. requiredMetadata is checked at pipeline create and again at synth, so a missing key fails early rather than mid-build.",
            "One engine everywhere. The API, the synth, the CLI and the dashboard editor all use pipeline-core's tokenizer, so they accept and reject exactly the same text.",
            "What is deliberately unsupported is listed, so you can stop looking for loops and conditionals."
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
          "content": "This reference documents the grammar, the scopes, filters, the plugin contract, the CLI and editor tooling, and the error catalog. It is for plugin and pipeline authors who want a single spec to serve many environments."
        },
        {
          "type": "text",
          "content": "Two uses drive the design: one plugin serving many environments, and one pipeline template serving many deployments via self-references."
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
            "You write {{ ... }} tokens in a pipeline config or plugin spec.",
            "The scope is assembled from the pipeline: pipeline.metadata is global, then defaults.metadata, then synth.metadata (last wins), and pipeline.vars is vars. Step- and plugin-reference metadata are not part of the template scope.",
            "At synth, every plugin-spec token (and the GitHub source token). The pipeline's own self-references (project, metadata, vars) are expanded first, by the same resolver as ?resolve=true resolves once against that fixed scope. Nothing is evaluated later, and nothing executes.",
            "A declared contract is enforced. A plugin's requiredMetadata is checked when the pipeline is created and again at synth.",
            "Unresolvable tokens fail with a named error rather than rendering empty — see the error catalog."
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
            "Declare your plugin's contract so consumers get a clear failure instead of a puzzling one: requiredMetadata plus metadataTypes. See Plugin contract.",
            "Set the values the contract asks for in the pipeline's global, defaults.metadata or synth.metadata (the layers pipeline.metadata is built from), or in vars.",
            "Preview before deploying — resolve a pipeline without a CDK deploy, and validate a local spec before upload. See CLI tools.",
            "Use ?resolve=true when you want the API to hand back the resolved form; see API.",
            "Read the error catalog when something fails — each error names the token and the scope it looked in.",
            "Migrating an existing plugin? Migrating an existing plugin is the ordered checklist."
          ]
        }
      ]
    },
    {
      "id": "grammar",
      "title": "Grammar",
      "blocks": [
        {
          "type": "code",
          "content": "Template   := (Literal | Expr)*\nExpr       := \"{{\" ws Path (ws Filter)? ws \"}}\"\nPath       := Identifier (\".\" Identifier)*\nIdentifier := [a-zA-Z_][a-zA-Z0-9_]{0,63}\nFilter     := \"|\" ws \"default\" ws \":\" ws Quoted\nQuoted     := \"'...'\"  |  \"\\\"...\\\"\""
        },
        {
          "type": "list",
          "items": [
            "Escape a literal {{ as {{{{ (doubled). The }} that closes it is then literal"
          ]
        },
        {
          "type": "text",
          "content": "too, so a Go / Helm / GitHub-style template passes through untouched: docker inspect -f '{{{{.State.Status}}' runs as docker inspect -f '{{.State.Status}}'. An unmatched }} is still rejected."
        },
        {
          "type": "list",
          "items": [
            "Max path depth: 5 identifiers.",
            "Max templated-field size: 4 KiB.",
            "Supported filters: | default: '...', | number, | bool, | json.",
            "default may appear once; at most one coercion filter per expression."
          ]
        }
      ]
    },
    {
      "id": "scope-reference",
      "title": "Scope reference",
      "blocks": [
        {
          "type": "text",
          "content": "Different docs see different scopes."
        },
        {
          "type": "text",
          "content": "In a pipeline config (pipeline.json)"
        },
        {
          "type": "text",
          "content": "Pipeline templates can only self-reference — one metadata key can interpolate another, or reference a vars key."
        },
        {
          "type": "table",
          "headers": [
            "Scope root",
            "Available inside"
          ],
          "rows": [
            [
              "metadata.*",
              "Any other metadata key in the same pipeline"
            ],
            [
              "vars.*",
              "Any vars key in the same pipeline"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Templatable fields in a pipeline config: project, the metadata string values (from global, defaults.metadata and synth.metadata, merged in that order), and vars.* string values. Everything else (organization, pipelineName, stages, plugin references) is literal. synth.source fields other than token are the repository identity: a pipeline must not contain {{ … }} there (refused, TEMPLATE_VALIDATION_FAILED); a pipeline template may parameterize them with {{ vars.* }}, and instantiate fills them in."
        },
        {
          "type": "text",
          "content": "Self-references are checked at create and update (parse errors, unknown roots, cycles). They are expanded at synth, before plugin templates read the pipeline scope, by the same resolver behind GET /api/pipelines/{id}?resolve=true (see API) and --show-resolved, so a plugin template sees the expanded values."
        },
        {
          "type": "text",
          "content": "Exception — the GitHub source token. synth.source.options.token is templatable against the pipeline scope (pipeline.*, the same scope plugin specs see), so a secret reference can be parameterized per org:"
        },
        {
          "type": "code",
          "content": "\"synth\": {\n  \"source\": {\n    \"type\": \"github\",\n    \"options\": {\n      \"repo\": \"owner/repo\",\n      \"branch\": \"main\",\n      \"token\": \"secretsmanager:pipeline-builder/{{ pipeline.vars.orgId }}/github-token\"\n    }\n  }\n},\n\"vars\": { \"orgId\": \"<your-org-id>\" }",
          "language": "json"
        },
        {
          "type": "text",
          "content": "It resolves at synth time to secretsmanager:pipeline-builder/<your-org-id>/github-token, which CodePipeline reads as the OAuth secret reference (only the reference — never the token value — lands in the template). A source with no token at all reads the same per-org secret, so there is one secret name for the GitHub source and DORA lead time; store it with pipeline-manager infra store-github-token --region <region>."
        },
        {
          "type": "text",
          "content": "Per-owner tokens. A fine-grained GitHub token is issued for one owner (user or organization), so an org whose repositories span owners can store one per owner: pipeline-manager infra store-github-token --region <region> --owner <github-owner> writes pipeline-builder/<orgId>/github-token/<owner> (owner lowercased). A token-less GitHub source and DORA lead time use the repository owner's secret when it exists, else the org default pipeline-builder/<orgId>/github-token. The runner deploy makes that choice and the deployed pipeline references the chosen secret, so an owner secret added later takes effect on the pipeline's next deploy. Other source fields (repo, branch, etc.) are not resolved at synth; in a template they are filled in at instantiate (see Golden pipeline templates)."
        },
        {
          "type": "text",
          "content": "In a plugin spec (plugin-spec.yaml)"
        },
        {
          "type": "text",
          "content": "Plugin templates see a richer scope assembled per-synth from the pipeline invoking the plugin."
        },
        {
          "type": "table",
          "headers": [
            "Scope root",
            "Available inside"
          ],
          "rows": [
            [
              "pipeline.projectName / pipeline.project",
              "String — the pipeline's project, sanitized (lowercase, non-alphanumerics → _)"
            ],
            [
              "pipeline.orgId / pipeline.organization",
              "String — the pipeline's organization: your org's identity (its slug; a team's <root-slug>-<team-slug>), not the org UUID"
            ],
            [
              "pipeline.pipelineName",
              "String — the CodePipeline name (pipelineName, else the default derived from organization and project)"
            ],
            [
              "pipeline.metadata.*",
              "Any key set on the pipeline's metadata object"
            ],
            [
              "pipeline.vars.*",
              "Any key set on the pipeline's vars object"
            ],
            [
              "plugin.name / plugin.version",
              "Plugin record fields"
            ],
            [
              "env.FOO",
              "Any key declared in the same plugin's env: map. env values may reference each other (B: '{{ env.A }}-svc'); they resolve in dependency order, and a cycle is an error."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Templatable fields in a plugin spec: description, commands[], installCommands[], env.* values, buildArgs.* values. Identity/security fields (name, version, pluginType, computeType, timeout, secrets, failureBehavior) are not templatable."
        },
        {
          "type": "text",
          "content": "Reserved paths"
        },
        {
          "type": "list",
          "items": [
            "secrets.* is reserved — use the plugin's secrets: yaml field instead of templating.",
            "Host env vars (process.env) are not in scope — they will never leak into a template."
          ]
        }
      ]
    },
    {
      "id": "plugin-contract-declare-your-requirements",
      "title": "Plugin contract: declare your requirements",
      "blocks": [
        {
          "type": "text",
          "content": "When a plugin spec references pipeline.metadata.X or pipeline.vars.Y, it must declare that dependency so pipelines using the plugin are rejected if they don't supply the key."
        },
        {
          "type": "code",
          "content": "name: kubectl-deploy\nversion: 2.0.0\npluginType: CodeBuildStep\ncomputeType: SMALL\n\nrequiredMetadata: [env, namespace, clusterName, region]\nrequiredVars: []\n\nenv:\n  KUBECONFIG: /tmp/{{ pipeline.metadata.env }}-kubeconfig\ninstallCommands:\n  - \"aws eks update-kubeconfig --name {{ pipeline.metadata.clusterName }} --region {{ pipeline.metadata.region }}\"\ncommands:\n  - \"kubectl apply -f k8s/{{ pipeline.metadata.env }}/ -n {{ pipeline.metadata.namespace }}\"",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "If a template uses | default: '...', the key is treated as optional and can be omitted from requiredMetadata / requiredVars."
        },
        {
          "type": "text",
          "content": "How the contract is enforced on pipelines"
        },
        {
          "type": "text",
          "content": "The contract is stored with each plugin version, and every pipeline create and update (single and bulk) is checked against it:"
        },
        {
          "type": "list",
          "items": [
            "Each plugin step (synth.plugin and every stages[].steps[].plugin) is resolved the same way synth resolves it (see Plugin references below). Listed versions from the ecosystem are checked too.",
            "pipeline.metadata is global, then defaults.metadata, then synth.metadata (the last one wins). Every key in requiredMetadata must be present there, and every key in requiredVars must be present in vars. Absent, null and \"\" all count as missing.",
            "A supplied key with a declared type in metadataTypes / varsTypes must coerce the way its filter would: number is numeric, bool is one of true/false/1/0/yes/no, and json is a JSON string. Objects and arrays are never valid, because they can't be interpolated. A value that is still a {{ … }} template isn't type-checked, since it's resolved later.",
            "A pipeline that fails is refused with 400 TEMPLATE_CONTRACT_VIOLATION. steps[] lists every failing step (path, step, plugin, version, missing[], invalid[]).",
            "An unqualified reference that doesn't resolve isn't a contract error: synth reports an unknown plugin itself. A qualified reference (with publisher) that isn't installed, is blocked by the org's consumption policy or can't resolve is refused at create and update with 400 and the per-step reasons.",
            "Synth runs the same check on each resolved plugin, so a props file that never went through the API fails at synth with the same list."
          ]
        },
        {
          "type": "text",
          "content": "Plugin references: publisher and version ranges"
        },
        {
          "type": "text",
          "content": "A step's plugin names the plugin, and optionally its publisher and a version range:"
        },
        {
          "type": "code",
          "content": "plugin: { name: trivy }                                                     # unqualified\nplugin: { name: trivy, filter: { version: '^1' } }                          # unqualified, 1.x\nplugin: { publisher: acme, name: terraform-plan, filter: { version: '^1' } } # qualified: acme's listing\nplugin: { publisher: pipeline-builder, name: trivy }                        # the Official listing, by name",
          "language": "yaml"
        },
        {
          "type": "list",
          "items": [
            "Unqualified references resolve your own org's plugin first, then (for a team) the parent org's shared plugin, then the Official listing through the org's install (explicit, else implicit). An own-org plugin with the same name as an Official listing wins; lookup warns PLUGIN_SHADOWS_LISTING.",
            "Qualified references resolve only that publisher's listing, and only through an install. Own-org plugins are never considered.",
            "Version ranges go in filter.version: an exact version, ^1, ~1.4, 1.x, 1.2 or latest. A version key beside name is refused. Without one, an own-org plugin resolves its default version.",
            "For a listing, the range is the install's version policy, narrowed by filter.version. A range outside the install fails with PLUGIN_NOT_INSTALLED (reason version_outside_install). For an implicit Official install, filter.version replaces the implicit <major>.x range.",
            "Yanked listing versions never resolve; versions blocked by the org's advisory policy are skipped."
          ]
        },
        {
          "type": "text",
          "content": "publisher, name and filter are identity fields and aren't templatable. See Plugin Installing."
        }
      ]
    },
    {
      "id": "example-pipeline-level-self-references",
      "title": "Example: pipeline-level self-references",
      "blocks": [
        {
          "type": "code",
          "content": "{\n  \"project\": \"{{ vars.service }}-{{ metadata.env }}\",\n  \"organization\": \"acmecorp\",\n  \"global\": {\n    \"env\": \"prod\",\n    \"region\": \"us-east-1\",\n    \"clusterName\": \"acme-eks-{{ metadata.env }}\",\n    \"namespace\": \"{{ vars.service }}-{{ metadata.env }}\"\n  },\n  \"vars\": {\n    \"service\": \"checkout\",\n    \"branch\": \"main\",\n    \"slackChannel\": \"#deploys-{{ metadata.env }}\"\n  }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "(synth and stages are omitted; they are not templatable.)"
        },
        {
          "type": "text",
          "content": "After pass-1 resolution (?resolve=true), the pipeline looks like:"
        },
        {
          "type": "code",
          "content": "{\n  \"project\": \"checkout-prod\",\n  \"organization\": \"acmecorp\",\n  \"global\": {\n    \"env\": \"prod\",\n    \"region\": \"us-east-1\",\n    \"clusterName\": \"acme-eks-prod\",\n    \"namespace\": \"checkout-prod\"\n  },\n  \"vars\": {\n    \"service\": \"checkout\",\n    \"branch\": \"main\",\n    \"slackChannel\": \"#deploys-prod\"\n  }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Cycles are detected and rejected at upload time:"
        },
        {
          "type": "code",
          "content": "POST /api/pipelines  →  400 TEMPLATE_VALIDATION_FAILED\n\nPipeline has circular template references:\n  • Template cycle detected: metadata.a -> metadata.b -> metadata.a"
        }
      ]
    },
    {
      "id": "example-plugin-spec-with-pipeline-interpolation",
      "title": "Example: plugin spec with pipeline.* interpolation",
      "blocks": [
        {
          "type": "text",
          "content": "Before templates — hardcoded per environment:"
        },
        {
          "type": "code",
          "content": "name: kubectl-deploy-prod\ncommands:\n  - \"kubectl apply -f k8s/prod/ -n checkout-prod\"\n  - \"kubectl scale deployment checkout --replicas=3 -n checkout-prod\"",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "After templates — one plugin serves N environments:"
        },
        {
          "type": "code",
          "content": "name: kubectl-deploy\nversion: 2.0.0\npluginType: CodeBuildStep\ncomputeType: SMALL\n\nrequiredMetadata: [env, namespace, replicas]\nrequiredVars: []\n\nenv:\n  NAMESPACE: \"{{ pipeline.metadata.namespace }}\"\ninstallCommands:\n  - \"kubectl config use-context {{ pipeline.metadata.env }}\"\ncommands:\n  - \"kubectl apply -f k8s/{{ pipeline.metadata.env }}/ -n {{ env.NAMESPACE }}\"\n  - \"kubectl scale deployment {{ pipeline.projectName }} --replicas={{ pipeline.metadata.replicas | default: '1' }} -n {{ env.NAMESPACE }}\"",
          "language": "yaml"
        }
      ]
    },
    {
      "id": "example-notification-plugin",
      "title": "Example: notification plugin",
      "blocks": [
        {
          "type": "code",
          "content": "name: slack-notify\nversion: 2.0.0\npluginType: CodeBuildStep\ncomputeType: SMALL\n\nrequiredMetadata: [env]\nrequiredVars: [slackChannel]\n\nsecrets:\n  - name: SLACK_WEBHOOK_URL\n    required: true\n\ncommands:\n  - |\n    curl -X POST \"$SLACK_WEBHOOK_URL\" \\\n      -H 'Content-Type: application/json' \\\n      -d '{\n        \"channel\": \"{{ pipeline.vars.slackChannel }}\",\n        \"text\": \"✅ {{ pipeline.projectName }} deployed to {{ pipeline.metadata.env }} from {{ pipeline.vars.branch | default: 'unknown' }}\"\n      }'",
          "language": "yaml"
        }
      ]
    },
    {
      "id": "example-build-plugin-with-buildargs",
      "title": "Example: build plugin with buildArgs",
      "blocks": [
        {
          "type": "code",
          "content": "name: docker-build-push\nversion: 2.0.0\npluginType: CodeBuildStep\ncomputeType: MEDIUM\n\nrequiredMetadata: [region, ecrRepoName]\nrequiredVars: []\n\nbuildArgs:\n  BUILD_ENV: \"{{ pipeline.metadata.env | default: 'staging' }}\"\n  COMMIT_SHA: \"$CODEBUILD_RESOLVED_SOURCE_VERSION\"   # literal — runtime var\n\ncommands:\n  - \"aws ecr get-login-password --region {{ pipeline.metadata.region }} | docker login --password-stdin {{ pipeline.orgId }}.dkr.ecr.{{ pipeline.metadata.region }}.amazonaws.com\"\n  - \"docker build --build-arg BUILD_ENV=$BUILD_ENV -t {{ pipeline.metadata.ecrRepoName }}:$COMMIT_SHA .\"\n  - \"docker push {{ pipeline.metadata.ecrRepoName }}:$COMMIT_SHA\"",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "Note the mix: {{ ... }} is resolved at synth time, while $CODEBUILD_* variables stay literal and are evaluated at runtime by the shell."
        }
      ]
    },
    {
      "id": "filters",
      "title": "Filters",
      "blocks": [
        {
          "type": "text",
          "content": "| default: '...' — fallback value"
        },
        {
          "type": "text",
          "content": "Use | default: '...' to supply a fallback when a scope path is undefined or empty:"
        },
        {
          "type": "code",
          "content": "commands:\n  - \"kubectl scale deployment {{ pipeline.projectName }} --replicas={{ pipeline.metadata.replicas | default: '1' }}\"\n  - \"curl -s https://api.example.com/{{ pipeline.metadata.endpoint | default: 'v1/health' }}\"",
          "language": "yaml"
        },
        {
          "type": "list",
          "items": [
            "Default value must be a single- or double-quoted string.",
            "Backslash-escape \\\\, \\', \\\" are supported inside the quoted default.",
            "When the template uses | default:, the referenced key does not need to appear in requiredMetadata / requiredVars."
          ]
        },
        {
          "type": "text",
          "content": "| number, | bool, | json — type coercion"
        },
        {
          "type": "text",
          "content": "Coercion filters turn the resolved text into a native value, but only when the template is the entire field (no surrounding literal text):"
        },
        {
          "type": "code",
          "content": "metadata:\n  replicas:  \"{{ vars.count | number }}\"        # → 3 (number)\n  isProd:    \"{{ vars.env | bool }}\"             # → true\n  features:  \"{{ vars.featureJson | json }}\"     # → parsed JSON\n\nenv:\n  MSG: \"count={{ vars.count | number }}\"         # → \"count=3\" (string)",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "Coercion rules:"
        },
        {
          "type": "table",
          "headers": [
            "Filter",
            "Accepts",
            "Produces"
          ],
          "rows": [
            [
              "`\\",
              "number`",
              "Any string Number() parses to a finite number",
              "number"
            ],
            [
              "`\\",
              "bool`",
              "true / false / 1 / 0 / yes / no / \"\" (case-insensitive)",
              "boolean"
            ],
            [
              "`\\",
              "json`",
              "Any valid JSON string",
              "`string \\",
              "number \\",
              "bool \\",
              "null \\",
              "object \\",
              "array`"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Coercion filters can chain with default:"
        },
        {
          "type": "code",
          "content": "replicas: \"{{ vars.replicas | default: '1' | number }}\"   # → 1 (number) if vars.replicas missing",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "Unparseable values (e.g. \"abc\" | number) throw TEMPLATE_TYPE_MISMATCH at synth time."
        }
      ]
    },
    {
      "id": "cli-tools",
      "title": "CLI tools",
      "blocks": [
        {
          "type": "text",
          "content": "Preview resolved output"
        },
        {
          "type": "code",
          "content": "pipeline-manager pipeline deploy --id <uuid> --show-resolved\npipeline-manager pipeline synth  --id <uuid> --show-resolved",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Validate templates without uploading"
        },
        {
          "type": "code",
          "content": "pipeline-manager template validate --file ./plugin-spec.yaml\n\npipeline-manager template validate --pipeline <uuid>\n\npipeline-manager template validate --plugin kubectl-deploy:2.0.0",
          "language": "bash"
        }
      ]
    },
    {
      "id": "frontend-editor-integration",
      "title": "Frontend editor integration",
      "blocks": [
        {
          "type": "text",
          "content": "The dashboard editor understands {{ ... }} tokens:"
        },
        {
          "type": "list",
          "items": [
            "Metadata value fields show a template-count hint below the input while you type:"
          ]
        },
        {
          "type": "text",
          "content": "_\"Contains 2 template tokens — resolved at synth time\"_"
        },
        {
          "type": "list",
          "items": [
            "Parse errors surface inline under the field with the source position:"
          ]
        },
        {
          "type": "text",
          "content": "_\"Expected '}}' at line 1, col 10\"_"
        },
        {
          "type": "list",
          "items": [
            "useTemplateValidation(source, scope?) hook powers this feedback. It returns { valid, tokens, hasTemplate, error, errorPos, resolved, resolveError }, so any custom editor can parse for diagnostics and (when a scope is supplied) preview the resolved value live."
          ]
        },
        {
          "type": "text",
          "content": "No rich editor, no auto-escape — what you type is saved verbatim. Template resolution is a server-side concern; the client only parses for diagnostics + preview."
        }
      ]
    },
    {
      "id": "api-resolve-true",
      "title": "API: ?resolve=true",
      "blocks": [
        {
          "type": "text",
          "content": "Pipeline read endpoints return the source by default (with {{ ... }} intact) so editors can round-trip. Pass ?resolve=true to get the resolved form."
        },
        {
          "type": "code",
          "content": "GET /api/pipelines/{id}            # source form (for editing)\nGET /api/pipelines/{id}?resolve=true  # resolved form (for preview/inspection)",
          "language": "http"
        }
      ]
    },
    {
      "id": "error-catalog",
      "title": "Error catalog",
      "blocks": [
        {
          "type": "text",
          "content": "The template engine classifies each problem with one of these codes (all map to HTTP 400):"
        },
        {
          "type": "table",
          "headers": [
            "Code",
            "Meaning"
          ],
          "rows": [
            [
              "TEMPLATE_PARSE_ERROR",
              "Malformed {{ ... }} — bad syntax, missing }}, unknown filter, a stray }}"
            ],
            [
              "TEMPLATE_SIZE_EXCEEDED",
              "A field over 4 KiB, a path deeper than 5 segments, or an identifier longer than 64 characters"
            ],
            [
              "TEMPLATE_UNKNOWN_PATH",
              "Path references an unknown scope root (e.g. {{ foo.bar }}), or (at resolution) a path that is missing or empty and has no `\\",
              "default:`"
            ],
            [
              "TEMPLATE_CYCLE",
              "Self-referencing pipeline has a cycle across metadata/vars fields"
            ],
            [
              "TEMPLATE_TYPE_MISMATCH",
              "Path resolved to an object or array where a scalar was expected, or a `\\",
              "number / \\",
              "bool / \\",
              "json` filter couldn't coerce the value"
            ],
            [
              "TEMPLATE_SECRETS_RESERVED",
              "Reserved secrets.* path — use the plugin's secrets: yaml field instead"
            ],
            [
              "TEMPLATE_CONTRACT_VIOLATION",
              "Pipeline create/update: a plugin step's required metadata/vars key is missing, or a supplied value doesn't match metadataTypes/varsTypes. steps[] lists each failing step's missing[] and invalid[]"
            ],
            [
              "TEMPLATE_VALIDATION_FAILED",
              "Batched umbrella — one or more of the above present in a single doc"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Where you see them:"
        },
        {
          "type": "list",
          "items": [
            "Pipeline API (create, update, bulk, template authoring, instantiate, ?resolve=true): 400 TEMPLATE_VALIDATION_FAILED, whose message lists each problem as [field:line:col] message; or 400 TEMPLATE_CONTRACT_VIOLATION with details.steps.",
            "Plugin upload: 400 with the problems grouped as Template validation failed, Plugin spec uses template paths not declared in contract and …type mismatches….",
            "pipeline-manager template validate: one line per problem, [field] message (code).",
            "Synth: the first resolution error fails the step, naming the plugin and field."
          ]
        }
      ]
    },
    {
      "id": "what-s-not-supported-by-design",
      "title": "What's not supported (by design)",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Conditionals / if-else — prefer separate plugins or a thin shell wrapper",
            "Loops — use a single plugin spec that iterates at runtime in its commands:",
            "Math / string manipulation filters — keep composition in shell, not templates",
            "Runtime templating — {{ ... }} is resolved once at synth time, never again",
            "Dockerfile templating — Dockerfiles are COPY'd verbatim; parameterize via buildArgs:",
            "Templating secrets:, name:, version:, pluginType: — identity/security-sensitive fields are literal-only",
            "Recursive resolution — resolved values are never re-scanned for {{ ... }} tokens (prevents template-injection through user-supplied metadata)"
          ]
        }
      ]
    },
    {
      "id": "migrating-an-existing-plugin",
      "title": "Migrating an existing plugin",
      "blocks": [
        {
          "type": "text",
          "content": "Adopting templates on an existing plugin changes nothing for current callers when you use | default::"
        },
        {
          "type": "text",
          "content": "1. Add the contract block"
        },
        {
          "type": "code",
          "content": "requiredMetadata: []   # pipeline.metadata keys you require (empty if all optional)\nrequiredVars: []\nmetadataTypes:         # type hints enable coercion safety\n  replicas: number\n  isProd: bool\nvarsTypes:\n  branch: string",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "2. Replace hardcoded env defaults with templates"
        },
        {
          "type": "text",
          "content": "Before:"
        },
        {
          "type": "code",
          "content": "env:\n  KUBE_NAMESPACE: default\n  ROLLOUT_TIMEOUT: \"300s\"",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "After:"
        },
        {
          "type": "code",
          "content": "env:\n  KUBE_NAMESPACE: \"{{ pipeline.metadata.namespace | default: 'default' }}\"\n  ROLLOUT_TIMEOUT: \"{{ pipeline.metadata.rolloutTimeoutSeconds | default: '300' }}s\"",
          "language": "yaml"
        },
        {
          "type": "text",
          "content": "3. Bump the plugin version"
        },
        {
          "type": "text",
          "content": "Minor bump (e.g. 1.0.0 → 1.1.0) so pipelines can pin the pre-template version if needed."
        },
        {
          "type": "text",
          "content": "Reference conversions in this repo"
        },
        {
          "type": "text",
          "content": "Five production plugins now show the pattern:"
        },
        {
          "type": "table",
          "headers": [
            "Plugin",
            "Metadata keys used"
          ],
          "rows": [
            [
              "notification/slack-notify",
              "env, vars.branch, vars.slackChannel, projectName"
            ],
            [
              "notification/teams-notify",
              "env, vars.branch, projectName"
            ],
            [
              "deploy/kubectl-deploy",
              "context, namespace, manifestPath, rolloutTimeoutSeconds"
            ],
            [
              "deploy/helm-deploy",
              "namespace, helmRelease, helmChart, helmTimeoutSeconds"
            ],
            [
              "deploy/ecs-deploy",
              "ecsCluster, ecsService, imageUri, ecsTaskFamily, ecsWait"
            ]
          ]
        },
        {
          "type": "text",
          "content": "All pipelines continue to work unchanged; when they start supplying metadata keys, the plugin auto-populates the env vars."
        }
      ]
    },
    {
      "id": "troubleshooting",
      "title": "Troubleshooting",
      "blocks": [
        {
          "type": "text",
          "content": "\"Template references unknown scope root 'foo'\" → Only pipeline, plugin, env (for plugins) and metadata, vars (for pipelines) are accepted scope roots."
        },
        {
          "type": "text",
          "content": "\"'secrets' is a reserved scope\" → Move secret references into the plugin's top-level secrets: yaml field. Secrets Manager handles the injection as env vars."
        },
        {
          "type": "text",
          "content": "\"Plugin spec uses template paths not declared in contract\" → Add the missing key to your plugin's requiredMetadata: or requiredVars: list, or use | default: '...' to make it optional."
        },
        {
          "type": "text",
          "content": "\"Template cycle detected\" → One of your metadata.* or vars.* fields references another that references back to the first. The error message includes the full cycle chain."
        }
      ]
    },
    {
      "id": "golden-pipeline-templates",
      "title": "Golden pipeline templates",
      "blocks": [
        {
          "type": "text",
          "content": "A golden pipeline template is a reusable, governed pipeline config — a BuilderProps with {{ vars.* }} placeholders — plus a set of declared inputs. Teams instantiate it (filling the inputs) to spin up a real pipeline in a few fields instead of hand-building one. It's the same {{ … }} engine documented above: each declared input becomes a vars.<name> value, set at instantiate time."
        },
        {
          "type": "text",
          "content": "Create one from an existing pipeline — Save as template (a pipeline's detail page) or Templates → New template — or Import a template JSON on the Templates page. Declare inputs (e.g. repo, branch); each input's Replaces value is swapped for {{ vars.<name> }} everywhere it appears in the source pipeline's props (\"Parameterize repository\" detects the source's repository — synth.source.options.repo, or repositoryName for CodeCommit — and adds a repo input for it). Saving refuses a {{ vars.X }} in project, metadata (global / defaults.metadata / synth.metadata), vars or the synth.source fields that no input, existing vars key or | default: backs (400 TEMPLATE_VALIDATION_FAILED)."
        },
        {
          "type": "text",
          "content": "Only the templatable fields resolve: project, metadata and vars values (at synth), plugin-spec fields that read {{ pipeline.vars.* }}, the GitHub source token, and the synth.source repository fields, which instantiate fills in from the inputs so the new pipeline names a real repository. A placeholder anywhere else (a stage field) is stored and synthesized as literal text."
        },
        {
          "type": "text",
          "content": "Example — a Node build → test → deploy starter with a deploy-notification channel"
        },
        {
          "type": "text",
          "content": "project comes from the Use-template form and organization from your organization; slackChannel / branch are declared inputs, which slack-notify reads as {{ pipeline.vars.slackChannel }} / {{ pipeline.vars.branch }}:"
        },
        {
          "type": "code",
          "content": "{\n  \"name\": \"node-service\",\n  \"category\": \"backend\",\n  \"description\": \"Golden path: Node build -> tests -> CDK deploy -> Slack notice.\",\n  \"inputs\": [\n    { \"name\": \"slackChannel\", \"label\": \"Slack channel\", \"type\": \"string\", \"required\": true },\n    { \"name\": \"branch\",       \"label\": \"Branch\",        \"type\": \"string\", \"default\": \"main\" }\n  ],\n  \"props\": {\n    \"synth\": {\n      \"plugin\": { \"name\": \"cdk-synth\" },\n      \"source\": { \"type\": \"github\", \"options\": { \"repo\": \"acme/checkout\", \"branch\": \"main\" } }\n    },\n    \"stages\": [\n      { \"stageName\": \"build\",  \"steps\": [{ \"plugin\": { \"name\": \"nodejs\" } }] },\n      { \"stageName\": \"test\",   \"steps\": [{ \"plugin\": { \"name\": \"jest\" } }] },\n      { \"stageName\": \"deploy\", \"steps\": [{ \"plugin\": { \"name\": \"cdk-deploy\" } }, { \"plugin\": { \"name\": \"slack-notify\" } }] }\n    ]\n  }\n}",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Use it — Templates → Use template → enter Project (and optionally Pipeline name and Pipeline visibility) plus each declared input → Create pipeline. The dashboard makes two calls. Instantiate checks the inputs (required, options, type), merges them into props.vars and returns the props with every {{ … }} left intact, plus any pluginWarnings; it creates nothing. The dashboard then submits those props to POST /api/pipelines, so compliance, quota and template validation apply as for any create:"
        },
        {
          "type": "code",
          "content": "POST /api/pipeline-templates/<id>/instantiate\n{\n  \"project\": \"checkout\",\n  \"organization\": \"acme\",\n  \"inputs\": { \"slackChannel\": \"#deploys\" }\n}\n// -> props.vars == { \"slackChannel\": \"#deploys\", \"branch\": \"main\" }",
          "language": "json"
        },
        {
          "type": "text",
          "content": "Visibility — templates use the same three-rung ladder every catalog entity uses (Permissions → the visibility ladder); templates differ only in that they default to private:"
        },
        {
          "type": "table",
          "headers": [
            "Rung",
            "Who can see it",
            "Who can edit it"
          ],
          "rows": [
            [
              "private (default)",
              "Only you — a personal draft",
              "Only you"
            ],
            [
              "org",
              "Everyone in your organization",
              "Anyone with templates:write"
            ],
            [
              "public",
              "Your org and its teams; from the system org, every org",
              "templates:publish"
            ]
          ]
        },
        {
          "type": "text",
          "content": "New templates start private, so you can iterate before sharing. Moving one to public needs templates:publish — a caller without it is clamped to org rather than silently dropped back to a draft. The shared system catalog across all orgs is a superadmin action from the system org."
        },
        {
          "type": "text",
          "content": "Related docs: Metadata Keys | CDK Usage | Plugin Catalog | API Reference"
        }
      ]
    }
  ],
  "sourceDoc": "docs/templates.md"
};
