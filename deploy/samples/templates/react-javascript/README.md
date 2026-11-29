# React JavaScript Template

**Repository:** [sitek94/vite-deploy-demo](https://github.com/sitek94/vite-deploy-demo)
**Language:** JavaScript / TypeScript
**Build Tool:** Vite / npm

## Overview

A golden-path template for a minimal React (Vite, JavaScript) hello-world app. The
pipeline it produces builds the application with npm and runs a security scan — a
compact starting point you can extend with test, coverage, quality, and
container-packaging stages.

## Prerequisites

This template uses a **GitHub (v1/OAuth) source**. AWS CodePipeline authenticates
that source with an OAuth token stored in AWS Secrets Manager — **even for public
repositories** (there is no anonymous GitHub source). If the token secret is
missing, the deploy fails at pipeline-creation time with:

> Secrets Manager can't find the specified secret. (ResourceNotFoundException)

The template resolves the secret **per org** using [synth-time templating](../../../../docs/templates.md):
the source `token` references `secretsmanager:pipeline-builder/{{ pipeline.vars.orgId }}/github-token`,
following the house naming standard `pipeline-builder/{orgId}/{name}`.

`orgId` is the template's one **declared input** — you supply it when you
instantiate, and it lands in the generated pipeline's `props.vars.orgId`. Nothing
in the template body needs editing.

**Store the token secret** at the matching path, once per account/region — the command resolves your org id, checks the token with GitHub and writes `pipeline-builder/<orgId>/github-token` (it never echoes the token):

```bash
gh auth token | pipeline-manager infra store-github-token --region <your-region>
# or run it without a pipe to type the token at a hidden prompt
```

Use a GitHub personal access token with `repo` + `admin:repo_hook` scopes (for a
public repo, `public_repo` + `admin:repo_hook` is sufficient). `<orgId>` must match
the `orgId` input you pass at instantiate time — at synth the token resolves to
`secretsmanager:pipeline-builder/<orgId>/github-token`.

> **Simpler alternative:** drop the `token` line from `props.synth.source.options`:
> a GitHub source without a token reads the same per-org `pipeline-builder/<orgId>/github-token`
> secret (there is no bare `github-token` fallback). DORA lead time reads that secret too.
> **Recommended alternative:** use a **CodeStar / CodeConnections** source
> (`"type": "codestar"` with a `connectionArn`) — see
> [docs/cdk-usage.md](../../../../docs/cdk-usage.md) — which avoids storing a PAT
> entirely.

**Per-owner tokens.** A fine-grained GitHub token is issued for one owner (user or organization), so an org whose repositories span owners can store one per owner: `pipeline-manager infra store-github-token --region <region> --owner <github-owner>` writes `pipeline-builder/<orgId>/github-token/<owner>` (owner lowercased). With the `token` line dropped, the GitHub source uses — and DORA lead time always uses — the repository owner's secret when it exists, else the org default `pipeline-builder/<orgId>/github-token`. The runner deploy makes that choice and the deployed pipeline references the chosen secret, so an owner secret added later takes effect on the pipeline's next deploy.

## Using This Template

Templates are not pipelines — they are parameterized starting points. Instantiate
one into concrete pipeline `props`, then create the pipeline from those props (the
normal create path, so compliance and quota still apply):

```bash
# 1. Render the template into concrete pipeline props (creates nothing)
pipeline-manager template instantiate \
  --name react-javascript \
  --project react --organization AcmeCorp \
  --input orgId=<your-org-id> \
  --output pipeline-props.json

# 2. Create (and optionally deploy) the pipeline from those props
pipeline-manager pipeline create --file pipeline-props.json --deploy --region us-east-1
```

Or pick the template from the dashboard's golden-path catalog and fill in the
inputs there.

## Stages

| Stage | Plugins | Purpose |
|-------|---------|---------|
| **BuildAndPackage** | `nodejs-bundle` | Build the application with npm on Node.js |
| **SecurityScan** | `npm-audit`, `git-secrets` | Dependency audit and secret scanning |

## Pipeline Flow

```
Source -> Synth -> BuildAndPackage -> SecurityScan
```

## Key Configuration

- **npm build** via the `nodejs-bundle` plugin (`BUILD_SCRIPT` `build`; the Node
  version is pinned by the plugin's base image) as a **`pre`** step with a
  **20-minute** timeout
- **`npm-audit`** runs as a **`pre`** step at `AUDIT_LEVEL` **high** with **`warn`**
  failure behavior (advisory-only vulnerabilities do not block the pipeline)
- **`git-secrets`** runs as a **`post`** step, also with **`warn`** failure behavior
- Source trigger is **`NONE`** (deploy/run the pipeline manually rather than on push)

## Extending This Template

This template intentionally ships with just a build and a security stage. Common
next steps — edit `props.stages` in your own copy, or in the generated props:

- **Tests + coverage** — add a stage with a Jest (or Vitest) plugin and coverage thresholds
- **Code quality** — ESLint / Prettier for style enforcement and static analysis
- **Container image** — a `docker-build` stage that packages the built bundle behind a
  web server (e.g. nginx)
