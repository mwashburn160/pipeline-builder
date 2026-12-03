---
title: Template Syntax
layout: default
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

{% raw %}
# Template Syntax (synth-time scripting)

A minimal `{{ path.to.value }}` syntax in both **pipeline configs** (`pipeline.json`) and **plugin specs** (`plugin-spec.yaml`).

## Highlights

- **Resolved once, at synthesis time, against a fixed scope.** No runtime evaluation and no code execution — ever.
- **Opt-in.** A plugin or pipeline that uses no `{{ ... }}` tokens behaves exactly as it did before.
- **One plugin, many environments.** Parameterize namespaces, regions and cluster names through `pipeline.metadata.*`.
- **A whole-field template produces native types**; mix it with literal text and it stays a string, with the filter ignored.
- **Plugins can declare a contract.** `requiredMetadata` is checked at pipeline create *and* again at synth, so a missing key fails early rather than mid-build.
- **One engine everywhere.** The API, the synth, the CLI and the dashboard editor all use pipeline-core's tokenizer, so they accept and reject exactly the same text.
- **What is deliberately unsupported is listed**, so you can stop looking for loops and conditionals.

## Overview

This reference documents the grammar, the scopes, filters, the plugin contract, the CLI and editor tooling, and the error catalog. It is for plugin and pipeline authors who want a single spec to serve many environments.

Two uses drive the design: one plugin serving many environments, and one pipeline template serving many deployments via self-references.

## How it works

1. **You write `{{ ... }}` tokens** in a pipeline config or plugin spec.
2. **The scope is assembled** from the pipeline: `pipeline.metadata` is `global`, then `defaults.metadata`, then `synth.metadata` (last wins), and `pipeline.vars` is `vars`. Step- and plugin-reference `metadata` are not part of the template scope.
3. **At synth, every plugin-spec token (and the GitHub source token). The pipeline's own self-references (`project`, metadata, `vars`) are expanded first, by the same resolver as `?resolve=true` resolves once** against that fixed scope. Nothing is evaluated later, and nothing executes.
4. **A declared contract is enforced.** A plugin's `requiredMetadata` is checked when the pipeline is created and again at synth.
5. **Unresolvable tokens fail with a named error** rather than rendering empty — see the [error catalog](#error-catalog).

## Configuration

1. **Declare your plugin's contract** so consumers get a clear failure instead of a puzzling one: `requiredMetadata` plus `metadataTypes`. See [Plugin contract](#plugin-contract-declare-your-requirements).
2. **Set the values** the contract asks for in the pipeline's `global`, `defaults.metadata` or `synth.metadata` (the layers `pipeline.metadata` is built from), or in `vars`.
3. **Preview before deploying** — resolve a pipeline without a CDK deploy, and validate a local spec before upload. See [CLI tools](#cli-tools).
4. **Use `?resolve=true`** when you want the API to hand back the resolved form; see [API](#api-resolvetrue).
5. **Read the [error catalog](#error-catalog)** when something fails — each error names the token and the scope it looked in.
6. **Migrating an existing plugin?** [Migrating an existing plugin](#migrating-an-existing-plugin) is the ordered checklist.

## Grammar

```
Template   := (Literal | Expr)*
Expr       := "{{" ws Path (ws Filter)? ws "}}"
Path       := Identifier ("." Identifier)*
Identifier := [a-zA-Z_][a-zA-Z0-9_]{0,63}
Filter     := "|" ws "default" ws ":" ws Quoted
Quoted     := "'...'"  |  "\"...\""
```

- Escape a literal `{{` as `{{{{` (doubled). The `}}` that closes it is then literal
  too, so a Go / Helm / GitHub-style template passes through untouched:
  `docker inspect -f '{{{{.State.Status}}'` runs as `docker inspect -f '{{.State.Status}}'`.
  An unmatched `}}` is still rejected.
- Max path depth: 5 identifiers.
- Max templated-field size: 4 KiB.
- Supported filters: `| default: '...'`, `| number`, `| bool`, `| json`.
- `default` may appear once; at most one coercion filter per expression.

---

## Scope reference

Different docs see different scopes.

### In a pipeline config (`pipeline.json`)

Pipeline templates can only **self-reference** — one metadata key can interpolate another, or reference a `vars` key.

| Scope root | Available inside |
|---|---|
| `metadata.*` | Any other metadata key in the same pipeline |
| `vars.*` | Any `vars` key in the same pipeline |

Templatable fields in a pipeline config: `project`, the metadata string values (from `global`, `defaults.metadata` and `synth.metadata`, merged in that order), and `vars.*` string values. Everything else (`organization`, `pipelineName`, `stages`, plugin references) is literal. `synth.source` fields other than `token` are the repository identity: a pipeline must not contain `{{ … }}` there (refused, `TEMPLATE_VALIDATION_FAILED`); a pipeline *template* may parameterize them with `{{ vars.* }}`, and instantiate fills them in.

Self-references are checked at create and update (parse errors, unknown roots, cycles). They are expanded at synth, before plugin templates read the pipeline scope, by the same resolver behind `GET /api/pipelines/{id}?resolve=true` (see [API](#api-resolvetrue)) and `--show-resolved`, so a plugin template sees the expanded values.

**Exception — the GitHub source token.** `synth.source.options.token` is templatable against the **pipeline scope** (`pipeline.*`, the same scope plugin specs see), so a secret reference can be parameterized per org:

```json
"synth": {
  "source": {
    "type": "github",
    "options": {
      "repo": "owner/repo",
      "branch": "main",
      "token": "secretsmanager:pipeline-builder/{{ pipeline.vars.orgId }}/github-token"
    }
  }
},
"vars": { "orgId": "<your-org-id>" }
```

It resolves at synth time to `secretsmanager:pipeline-builder/<your-org-id>/github-token`, which CodePipeline reads as the OAuth secret reference (only the reference — never the token value — lands in the template). A source with no `token` at all reads the same per-org secret, so there is one secret name for the GitHub source and DORA lead time; store it with `pipeline-manager infra store-github-token --region <region>`.

**Per-owner tokens.** A fine-grained GitHub token is issued for one owner (user or organization), so an org whose repositories span owners can store one per owner: `pipeline-manager infra store-github-token --region <region> --owner <github-owner>` writes `pipeline-builder/<orgId>/github-token/<owner>` (owner lowercased). A token-less GitHub source and DORA lead time use the repository owner's secret when it exists, else the org default `pipeline-builder/<orgId>/github-token`. The runner deploy makes that choice and the deployed pipeline references the chosen secret, so an owner secret added later takes effect on the pipeline's next deploy. Other source fields (`repo`, `branch`, etc.) are not resolved at synth; in a template they are filled in at instantiate (see [Golden pipeline templates](#golden-pipeline-templates)).

### In a plugin spec (`plugin-spec.yaml`)

Plugin templates see a richer scope assembled per-synth from the pipeline invoking the plugin.

| Scope root | Available inside |
|---|---|
| `pipeline.projectName` / `pipeline.project` | String — the pipeline's project, sanitized (lowercase, non-alphanumerics → `_`) |
| `pipeline.orgId` / `pipeline.organization` | String — the pipeline's `organization`: your org's identity (its slug; a team's `<root-slug>-<team-slug>`), not the org UUID |
| `pipeline.pipelineName` | String — the CodePipeline name (`pipelineName`, else the default derived from organization and project) |
| `pipeline.metadata.*` | Any key set on the pipeline's `metadata` object |
| `pipeline.vars.*` | Any key set on the pipeline's `vars` object |
| `plugin.name` / `plugin.version` | Plugin record fields |
| `env.FOO` | Any key declared in the same plugin's `env:` map. `env` values may reference each other (`B: '{{ env.A }}-svc'`); they resolve in dependency order, and a cycle is an error. |

Templatable fields in a plugin spec: `description`, `commands[]`, `installCommands[]`, `env.*` values, `buildArgs.*` values. Identity/security fields (`name`, `version`, `pluginType`, `computeType`, `timeout`, `secrets`, `failureBehavior`) are **not** templatable.

### Reserved paths

- `secrets.*` is **reserved** — use the plugin's `secrets:` yaml field instead of templating.
- Host env vars (`process.env`) are **not** in scope — they will never leak into a template.

---

## Plugin contract: declare your requirements

When a plugin spec references `pipeline.metadata.X` or `pipeline.vars.Y`, it **must declare that dependency** so pipelines using the plugin are rejected if they don't supply the key.

```yaml
name: kubectl-deploy
version: 2.0.0
pluginType: CodeBuildStep
computeType: SMALL

# Contract — pipelines using this plugin must set these metadata keys
requiredMetadata: [env, namespace, clusterName, region]
requiredVars: []

env:
  KUBECONFIG: /tmp/{{ pipeline.metadata.env }}-kubeconfig
installCommands:
  - "aws eks update-kubeconfig --name {{ pipeline.metadata.clusterName }} --region {{ pipeline.metadata.region }}"
commands:
  - "kubectl apply -f k8s/{{ pipeline.metadata.env }}/ -n {{ pipeline.metadata.namespace }}"
```

If a template uses `| default: '...'`, the key is treated as **optional** and can be omitted from `requiredMetadata` / `requiredVars`.

### How the contract is enforced on pipelines

The contract is stored with each plugin version, and every pipeline create and update (single and bulk) is checked against it:

- Each plugin step (`synth.plugin` and every `stages[].steps[].plugin`) is resolved the same way synth resolves it (see [Plugin references](#plugin-references-publisher-and-version-ranges) below). Listed versions from the ecosystem are checked too.
- `pipeline.metadata` is `global`, then `defaults.metadata`, then `synth.metadata` (the last one wins). Every key in `requiredMetadata` must be present there, and every key in `requiredVars` must be present in `vars`. Absent, `null` and `""` all count as missing.
- A supplied key with a declared type in `metadataTypes` / `varsTypes` must coerce the way its filter would: `number` is numeric, `bool` is one of `true/false/1/0/yes/no`, and `json` is a JSON string. Objects and arrays are never valid, because they can't be interpolated. A value that is still a `{{ … }}` template isn't type-checked, since it's resolved later.
- A pipeline that fails is refused with `400 TEMPLATE_CONTRACT_VIOLATION`. `steps[]` lists every failing step (`path`, `step`, `plugin`, `version`, `missing[]`, `invalid[]`).
- An unqualified reference that doesn't resolve isn't a contract error: synth reports an unknown plugin itself. A **qualified** reference (with `publisher`) that isn't installed, is blocked by the org's consumption policy or can't resolve is refused at create and update with `400` and the per-step reasons.
- Synth runs the same check on each resolved plugin, so a props file that never went through the API fails at synth with the same list.

### Plugin references: `publisher` and version ranges

A step's `plugin` names the plugin, and optionally its publisher and a version range:

```yaml
plugin: { name: trivy }                                                     # unqualified
plugin: { name: trivy, filter: { version: '^1' } }                          # unqualified, 1.x
plugin: { publisher: acme, name: terraform-plan, filter: { version: '^1' } } # qualified: acme's listing
plugin: { publisher: pipeline-builder, name: trivy }                        # the Official listing, by name
```

- **Unqualified** references resolve your own org's plugin first, then (for a team) the parent org's shared plugin, then the Official listing through the org's install (explicit, else implicit). An own-org plugin with the same name as an Official listing wins; lookup warns `PLUGIN_SHADOWS_LISTING`.
- **Qualified** references resolve only that publisher's listing, and only through an install. Own-org plugins are never considered.
- **Version ranges** go in `filter.version`: an exact version, `^1`, `~1.4`, `1.x`, `1.2` or `latest`. A `version` key beside `name` is refused. Without one, an own-org plugin resolves its default version.
- For a listing, the range is the install's version policy, narrowed by `filter.version`. A range outside the install fails with `PLUGIN_NOT_INSTALLED` (reason `version_outside_install`). For an implicit Official install, `filter.version` replaces the implicit `<major>.x` range.
- Yanked listing versions never resolve; versions blocked by the org's advisory policy are skipped.

`publisher`, `name` and `filter` are identity fields and aren't templatable. See [Plugin Installing](plugin-installing.md).

---

## Example: pipeline-level self-references

```json
{
  "project": "{{ vars.service }}-{{ metadata.env }}",
  "organization": "acmecorp",
  "global": {
    "env": "prod",
    "region": "us-east-1",
    "clusterName": "acme-eks-{{ metadata.env }}",
    "namespace": "{{ vars.service }}-{{ metadata.env }}"
  },
  "vars": {
    "service": "checkout",
    "branch": "main",
    "slackChannel": "#deploys-{{ metadata.env }}"
  }
}
```

(`synth` and `stages` are omitted; they are not templatable.)

After pass-1 resolution (`?resolve=true`), the pipeline looks like:

```json
{
  "project": "checkout-prod",
  "organization": "acmecorp",
  "global": {
    "env": "prod",
    "region": "us-east-1",
    "clusterName": "acme-eks-prod",
    "namespace": "checkout-prod"
  },
  "vars": {
    "service": "checkout",
    "branch": "main",
    "slackChannel": "#deploys-prod"
  }
}
```

Cycles are detected and rejected at upload time:

```
POST /api/pipelines  →  400 TEMPLATE_VALIDATION_FAILED

Pipeline has circular template references:
  • Template cycle detected: metadata.a -> metadata.b -> metadata.a
```

---

## Example: plugin spec with `pipeline.*` interpolation

Before templates — hardcoded per environment:

```yaml
# plugins/deploy/kubectl-deploy-prod/plugin-spec.yaml
name: kubectl-deploy-prod
commands:
  - "kubectl apply -f k8s/prod/ -n checkout-prod"
  - "kubectl scale deployment checkout --replicas=3 -n checkout-prod"
```

After templates — one plugin serves N environments:

```yaml
# plugins/deploy/kubectl-deploy/plugin-spec.yaml
name: kubectl-deploy
version: 2.0.0
pluginType: CodeBuildStep
computeType: SMALL

requiredMetadata: [env, namespace, replicas]
requiredVars: []

env:
  NAMESPACE: "{{ pipeline.metadata.namespace }}"
installCommands:
  - "kubectl config use-context {{ pipeline.metadata.env }}"
commands:
  - "kubectl apply -f k8s/{{ pipeline.metadata.env }}/ -n {{ env.NAMESPACE }}"
  - "kubectl scale deployment {{ pipeline.projectName }} --replicas={{ pipeline.metadata.replicas | default: '1' }} -n {{ env.NAMESPACE }}"
```

---

## Example: notification plugin

```yaml
# plugins/notification/slack-notify/plugin-spec.yaml
name: slack-notify
version: 2.0.0
pluginType: CodeBuildStep
computeType: SMALL

requiredMetadata: [env]
requiredVars: [slackChannel]

secrets:
  - name: SLACK_WEBHOOK_URL
    required: true

commands:
  - |
    curl -X POST "$SLACK_WEBHOOK_URL" \
      -H 'Content-Type: application/json' \
      -d '{
        "channel": "{{ pipeline.vars.slackChannel }}",
        "text": "✅ {{ pipeline.projectName }} deployed to {{ pipeline.metadata.env }} from {{ pipeline.vars.branch | default: 'unknown' }}"
      }'
```

---

## Example: build plugin with buildArgs

```yaml
# plugins/artifact/docker-build-push/plugin-spec.yaml
name: docker-build-push
version: 2.0.0
pluginType: CodeBuildStep
computeType: MEDIUM

requiredMetadata: [region, ecrRepoName]
requiredVars: []

buildArgs:
  BUILD_ENV: "{{ pipeline.metadata.env | default: 'staging' }}"
  COMMIT_SHA: "$CODEBUILD_RESOLVED_SOURCE_VERSION"   # literal — runtime var

commands:
  - "aws ecr get-login-password --region {{ pipeline.metadata.region }} | docker login --password-stdin {{ pipeline.orgId }}.dkr.ecr.{{ pipeline.metadata.region }}.amazonaws.com"
  - "docker build --build-arg BUILD_ENV=$BUILD_ENV -t {{ pipeline.metadata.ecrRepoName }}:$COMMIT_SHA ."
  - "docker push {{ pipeline.metadata.ecrRepoName }}:$COMMIT_SHA"
```

Note the mix: `{{ ... }}` is resolved **at synth time**, while `$CODEBUILD_*` variables stay literal and are evaluated **at runtime** by the shell.

---

## Filters

### `| default: '...'` — fallback value

Use `| default: '...'` to supply a fallback when a scope path is undefined or empty:

```yaml
commands:
  - "kubectl scale deployment {{ pipeline.projectName }} --replicas={{ pipeline.metadata.replicas | default: '1' }}"
  - "curl -s https://api.example.com/{{ pipeline.metadata.endpoint | default: 'v1/health' }}"
```

- Default value must be a **single-** or **double-quoted string**.
- Backslash-escape `\\`, `\'`, `\"` are supported inside the quoted default.
- When the template uses `| default:`, the referenced key does **not** need to appear in `requiredMetadata` / `requiredVars`.

### `| number`, `| bool`, `| json` — type coercion

Coercion filters turn the resolved text into a native value, but **only when the template is the entire field** (no surrounding literal text):

```yaml
# Whole-field template — produces native types
metadata:
  replicas:  "{{ vars.count | number }}"        # → 3 (number)
  isProd:    "{{ vars.env | bool }}"             # → true
  features:  "{{ vars.featureJson | json }}"     # → parsed JSON

# Mixed with literal text — stays a string (the filter is ignored)
env:
  MSG: "count={{ vars.count | number }}"         # → "count=3" (string)
```

Coercion rules:

| Filter | Accepts | Produces |
|---|---|---|
| `\| number` | Any string `Number()` parses to a finite number | `number` |
| `\| bool` | `true / false / 1 / 0 / yes / no / ""` (case-insensitive) | `boolean` |
| `\| json` | Any valid JSON string | `string \| number \| bool \| null \| object \| array` |

Coercion filters can chain with `default`:

```yaml
replicas: "{{ vars.replicas | default: '1' | number }}"   # → 1 (number) if vars.replicas missing
```

Unparseable values (e.g. `"abc" | number`) throw `TEMPLATE_TYPE_MISMATCH` at synth time.

---

## CLI tools

### Preview resolved output

```bash
# Print the props as synth sees them (self-references expanded); no CDK run
pipeline-manager pipeline deploy --id <uuid> --show-resolved
pipeline-manager pipeline synth  --id <uuid> --show-resolved
```

### Validate templates without uploading

```bash
# Validate a local plugin-spec.yaml, or a pipeline properties JSON (BuilderProps), before upload
pipeline-manager template validate --file ./plugin-spec.yaml

# Validate a pipeline by ID against the platform
pipeline-manager template validate --pipeline <uuid>

# Validate a published plugin
pipeline-manager template validate --plugin kubectl-deploy:2.0.0
```

---

## Frontend editor integration

The dashboard editor understands `{{ ... }}` tokens:

- **Metadata value fields** show a template-count hint below the input while you type:  
  _"Contains 2 template tokens — resolved at synth time"_
- **Parse errors** surface inline under the field with the source position:  
  _"Expected '}}' at line 1, col 10"_
- **`useTemplateValidation(source, scope?)` hook** powers this feedback. It returns `{ valid, tokens, hasTemplate, error, errorPos, resolved, resolveError }`, so any custom editor can parse for diagnostics and (when a scope is supplied) preview the resolved value live.

No rich editor, no auto-escape — what you type is saved verbatim. Template resolution is a server-side concern; the client only parses for diagnostics + preview.

---

## API: `?resolve=true`

Pipeline read endpoints return the **source** by default (with `{{ ... }}` intact) so editors can round-trip. Pass `?resolve=true` to get the resolved form.

```http
GET /api/pipelines/{id}            # source form (for editing)
GET /api/pipelines/{id}?resolve=true  # resolved form (for preview/inspection)
```

---

## Error catalog

The template engine classifies each problem with one of these codes (all map to HTTP `400`):

| Code | Meaning |
|---|---|
| `TEMPLATE_PARSE_ERROR` | Malformed `{{ ... }}` — bad syntax, missing `}}`, unknown filter, a stray `}}` |
| `TEMPLATE_SIZE_EXCEEDED` | A field over 4 KiB, a path deeper than 5 segments, or an identifier longer than 64 characters |
| `TEMPLATE_UNKNOWN_PATH` | Path references an unknown scope root (e.g. `{{ foo.bar }}`), or (at resolution) a path that is missing or empty and has no `\| default:` |
| `TEMPLATE_CYCLE` | Self-referencing pipeline has a cycle across metadata/vars fields |
| `TEMPLATE_TYPE_MISMATCH` | Path resolved to an object or array where a scalar was expected, or a `\| number` / `\| bool` / `\| json` filter couldn't coerce the value |
| `TEMPLATE_SECRETS_RESERVED` | Reserved `secrets.*` path — use the plugin's `secrets:` yaml field instead |
| `TEMPLATE_CONTRACT_VIOLATION` | Pipeline create/update: a plugin step's required `metadata`/`vars` key is missing, or a supplied value doesn't match `metadataTypes`/`varsTypes`. `steps[]` lists each failing step's `missing[]` and `invalid[]` |
| `TEMPLATE_VALIDATION_FAILED` | Batched umbrella — one or more of the above present in a single doc |


Where you see them:

- **Pipeline API** (create, update, bulk, template authoring, instantiate, `?resolve=true`): `400 TEMPLATE_VALIDATION_FAILED`, whose message lists each problem as `[field:line:col] message`; or `400 TEMPLATE_CONTRACT_VIOLATION` with `details.steps`.
- **Plugin upload**: `400` with the problems grouped as *Template validation failed*, *Plugin spec uses template paths not declared in contract* and *…type mismatches…*.
- **`pipeline-manager template validate`**: one line per problem, `[field] message (code)`.
- **Synth**: the first resolution error fails the step, naming the plugin and field.

---

## What's **not** supported (by design)

- **Conditionals** / `if-else` — prefer separate plugins or a thin shell wrapper
- **Loops** — use a single plugin spec that iterates at runtime in its `commands:`
- **Math / string manipulation filters** — keep composition in shell, not templates
- **Runtime templating** — `{{ ... }}` is resolved once at synth time, never again
- **Dockerfile templating** — Dockerfiles are COPY'd verbatim; parameterize via `buildArgs:`
- **Templating `secrets:`, `name:`, `version:`, `pluginType:`** — identity/security-sensitive fields are literal-only
- **Recursive resolution** — resolved values are never re-scanned for `{{ ... }}` tokens (prevents template-injection through user-supplied metadata)

---

## Migrating an existing plugin

Adopting templates on an existing plugin changes nothing for current callers when you use `| default:`:

### 1. Add the contract block

```yaml
# plugin-spec.yaml
requiredMetadata: []   # pipeline.metadata keys you require (empty if all optional)
requiredVars: []
metadataTypes:         # type hints enable coercion safety
  replicas: number
  isProd: bool
varsTypes:
  branch: string
```

### 2. Replace hardcoded env defaults with templates

Before:
```yaml
env:
  KUBE_NAMESPACE: default
  ROLLOUT_TIMEOUT: "300s"
```

After:
```yaml
env:
  KUBE_NAMESPACE: "{{ pipeline.metadata.namespace | default: 'default' }}"
  ROLLOUT_TIMEOUT: "{{ pipeline.metadata.rolloutTimeoutSeconds | default: '300' }}s"
```

### 3. Bump the plugin version

Minor bump (e.g. `1.0.0 → 1.1.0`) so pipelines can pin the pre-template version if needed.

### Reference conversions in this repo

Five production plugins now show the pattern:

| Plugin | Metadata keys used |
|---|---|
| [notification/slack-notify](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/blob/main/deploy/plugins/notification/slack-notify/plugin-spec.yaml) | `env`, `vars.branch`, `vars.slackChannel`, `projectName` |
| [notification/teams-notify](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/blob/main/deploy/plugins/notification/teams-notify/plugin-spec.yaml) | `env`, `vars.branch`, `projectName` |
| [deploy/kubectl-deploy](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/blob/main/deploy/plugins/deploy/kubectl-deploy/plugin-spec.yaml) | `context`, `namespace`, `manifestPath`, `rolloutTimeoutSeconds` |
| [deploy/helm-deploy](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/blob/main/deploy/plugins/deploy/helm-deploy/plugin-spec.yaml) | `namespace`, `helmRelease`, `helmChart`, `helmTimeoutSeconds` |
| [deploy/ecs-deploy](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/blob/main/deploy/plugins/deploy/ecs-deploy/plugin-spec.yaml) | `ecsCluster`, `ecsService`, `imageUri`, `ecsTaskFamily`, `ecsWait` |

All pipelines continue to work unchanged; when they start supplying metadata keys, the plugin auto-populates the env vars.

---

## Troubleshooting

**"Template references unknown scope root 'foo'"**  
→ Only `pipeline`, `plugin`, `env` (for plugins) and `metadata`, `vars` (for pipelines) are accepted scope roots.

**"'secrets' is a reserved scope"**  
→ Move secret references into the plugin's top-level `secrets:` yaml field. Secrets Manager handles the injection as env vars.

**"Plugin spec uses template paths not declared in contract"**  
→ Add the missing key to your plugin's `requiredMetadata:` or `requiredVars:` list, or use `| default: '...'` to make it optional.

**"Template cycle detected"**  
→ One of your `metadata.*` or `vars.*` fields references another that references back to the first. The error message includes the full cycle chain.

---

## Golden pipeline templates

A **golden pipeline template** is a reusable, governed pipeline config — a `BuilderProps` with `{{ vars.* }}` placeholders — plus a set of **declared inputs**. Teams instantiate it (filling the inputs) to spin up a real pipeline in a few fields instead of hand-building one. It's the same `{{ … }}` engine documented above: each declared input becomes a `vars.<name>` value, set at instantiate time.

**Create one** from an existing pipeline — *Save as template* (a pipeline's detail page) or *Templates → New template* — or **Import** a template JSON on the Templates page. Declare inputs (e.g. `repo`, `branch`); each input's **Replaces** value is swapped for `{{ vars.<name> }}` everywhere it appears in the source pipeline's props ("Parameterize repository" detects the source's repository — `synth.source.options.repo`, or `repositoryName` for CodeCommit — and adds a `repo` input for it). Saving refuses a `{{ vars.X }}` in `project`, metadata (`global` / `defaults.metadata` / `synth.metadata`), `vars` or the `synth.source` fields that no input, existing `vars` key or `| default:` backs (`400 TEMPLATE_VALIDATION_FAILED`).

Only the templatable fields resolve: `project`, metadata and `vars` values (at synth), plugin-spec fields that read `{{ pipeline.vars.* }}`, the GitHub source `token`, and the `synth.source` repository fields, which instantiate fills in from the inputs so the new pipeline names a real repository. A placeholder anywhere else (a stage field) is stored and synthesized as literal text.

### Example — a Node build → test → deploy starter with a deploy-notification channel

`project` comes from the Use-template form and `organization` from your organization; `slackChannel` / `branch` are declared inputs, which `slack-notify` reads as `{{ pipeline.vars.slackChannel }}` / `{{ pipeline.vars.branch }}`:

```json
{
  "name": "node-service",
  "category": "backend",
  "description": "Golden path: Node build -> tests -> CDK deploy -> Slack notice.",
  "inputs": [
    { "name": "slackChannel", "label": "Slack channel", "type": "string", "required": true },
    { "name": "branch",       "label": "Branch",        "type": "string", "default": "main" }
  ],
  "props": {
    "synth": {
      "plugin": { "name": "cdk-synth" },
      "source": { "type": "github", "options": { "repo": "acme/checkout", "branch": "main" } }
    },
    "stages": [
      { "stageName": "build",  "steps": [{ "plugin": { "name": "nodejs" } }] },
      { "stageName": "test",   "steps": [{ "plugin": { "name": "jest" } }] },
      { "stageName": "deploy", "steps": [{ "plugin": { "name": "cdk-deploy" } }, { "plugin": { "name": "slack-notify" } }] }
    ]
  }
}
```

**Use it** — *Templates → Use template* → enter **Project** (and optionally **Pipeline name** and **Pipeline visibility**) plus each declared input → **Create pipeline**. The dashboard makes two calls. Instantiate checks the inputs (required, `options`, type), merges them into `props.vars` and returns the props with every `{{ … }}` left intact, plus any `pluginWarnings`; it creates nothing. The dashboard then submits those props to `POST /api/pipelines`, so compliance, quota and template validation apply as for any create:

```json
POST /api/pipeline-templates/<id>/instantiate
{
  "project": "checkout",
  "organization": "acme",
  "inputs": { "slackChannel": "#deploys" }
}
// -> props.vars == { "slackChannel": "#deploys", "branch": "main" }
```

**Visibility** — templates use the same three-rung ladder every catalog entity uses ([Permissions → the visibility ladder](permissions.md#the-visibility-ladder)); templates differ only in that they default to `private`:

| Rung | Who can see it | Who can edit it |
| --- | --- | --- |
| `private` *(default)* | Only you — a personal draft | Only you |
| `org` | Everyone in your organization | Anyone with `templates:write` |
| `public` | Your org **and its teams**; from the system org, every org | `templates:publish` |

New templates start `private`, so you can iterate before sharing. Moving one to `public` needs `templates:publish` — a caller without it is clamped to `org` rather than silently dropped back to a draft. The shared **system catalog** across all orgs is a superadmin action from the system org.

---

**Related docs:** [Metadata Keys](metadata-keys.md) | [CDK Usage](cdk-usage.md) | [Plugin Catalog](plugins/README.md) | [API Reference](api-reference.md)
{% endraw %}
