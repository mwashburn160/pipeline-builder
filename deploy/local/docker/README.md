# Local Deployment (Docker Compose)

Local development deployment using Docker Compose with all services, PostgreSQL, MongoDB, and Nginx reverse proxy.

## Quick Start

```bash
# 1. Provision: seeds .env, generates the TLS/JWT/signing keys and starts the stack
./bin/setup.sh

# 2. Initialize platform (register admin, load plugins/pipelines)
../../bin/init-platform.sh docker
```

Run `bin/setup.sh`, not a bare `docker compose up`: the stack bind-mounts key
files that must EXIST first (gateway TLS, the registry token keypair, the
user-token signing key, the per-service signing keys). Docker creates a missing
bind-mount source as an empty directory, and the containers then crash-loop
reading a PEM that is a directory. `setup.sh` generates them idempotently, seeds
`.env` from `.env.example` with real secrets, and runs `docker compose up -d`.
Day-to-day `docker compose` commands are fine once it has run once.

## AI Providers

To use AI-powered generation, set API keys in `.env`:

```bash
ANTHROPIC_API_KEY=your-key
OPENAI_API_KEY=your-key
GOOGLE_GENERATIVE_AI_API_KEY=your-key
XAI_API_KEY=your-key
```

### Self-hosted model (no cloud key)

The Ask assistant needs *some* provider — with no key above and no base URL, every
turn fails with *"AI is not configured"*. An opt-in Ollama container can be that
provider:

```bash
docker compose --profile ask-model up -d
```

Then uncomment both lines in `.env` and restart `ask-agent` so it picks them up:

```bash
OPENAI_COMPATIBLE_BASE_URL=http://ask-model:11434/v1
OPENAI_COMPATIBLE_MODELS=qwen2.5:1.5b-instruct-ctx16k|Qwen 2.5 1.5B Instruct

docker compose up -d ask-agent
```

The default model is the 1.5B Instruct model (`qwen2.5:1.5b-instruct`, the same one the
minikube and ec2 targets run, and the Instruct family eks runs at 32B): the first start downloads ~1GB, it needs ~1.5-2GiB of RAM
with its 16k context window, and it runs on any machine that runs this stack. The
container stays **unhealthy** until the model is actually present — that is
deliberate, so `ask-agent` is never pointed at a server whose catalogue is still
empty.

The container serves the model under a derived name, `<OLLAMA_MODEL>-ctx16k`, which
pins a 16k context window (ollama's default window is smaller than the Ask prompt, and
an overflowing prompt silently loses its system prompt). `OPENAI_COMPATIBLE_MODELS`
must name that served id. For a larger model on a bigger machine, set both — e.g.
`OLLAMA_MODEL=qwen2.5:7b-instruct` with
`OPENAI_COMPATIBLE_MODELS=qwen2.5:7b-instruct-ctx16k|Qwen 2.5 7B Instruct` (~6-8Gi of
RAM, a ~4.7GB pull) — and raise the `ask-model` memory limit in `docker-compose.yml`.

Watch the pull with `docker compose logs -f ask-model`.

If you drive the stack through `bin/setup.sh`, enable the profile with the
environment variable instead — `--profile` is a top-level flag and `setup.sh`
appends its arguments after `up`, so it cannot be passed through:

```bash
COMPOSE_PROFILES=ask-model ./bin/setup.sh
```

Set it on **every** subsequent run: `setup.sh` calls `up -d --remove-orphans`, and
without the profile active `ask-model` counts as an orphan and is removed. (The
`ask-model-models` volume survives, so re-enabling it does not re-download.)

## RustFS console (object store)

The S3-compatible store behind message attachments, the registry, Loki, Thanos,
plugin build contexts and the audit chain heads. Reached at
**http://localhost:9001/rustfs/console/** — bound to loopback, and the only
console here on its own **port** rather than a subpath.

That is not a style choice. Its UI resolves the S3/admin API from
`window.location` and then calls ROOT paths (`GET /` for ListBuckets, `/<bucket>/...`
for objects, and `/rustfs/admin/v3/*` for the admin API), so it only works on an origin whose whole path space
belongs to RustFS. Grafana (`GF_SERVER_SERVE_FROM_SUB_PATH`) and Kiali
(`server.web_root`) rewrite their own API URLs; RustFS has no equivalent, and
`RUSTFS_CONSOLE_PREFIX=/rustfs` is refused at startup (`overlaps a reserved server
route` — `/rustfs/*` is its internode RPC namespace). Port **9000** is the S3 data
plane and serves no UI at all.

Log in with `RUSTFS_ROOT_ACCESS_KEY` / `RUSTFS_ROOT_SECRET_KEY` from `.env`. Like
the other consoles on this target nginx applies no auth of its own — and this one
can **delete** objects any of those services depend on, so treat it as the most
destructive console in the stack. (On the AWS targets the same port sits behind
platform's superadmin `auth_request`, gated by `ADMIN_CONSOLES_ENABLED`.)

## Grafana

Dashboards over the Prometheus/Loki/Jaeger already in this stack. Reached
through nginx at **https://localhost:8443/grafana/** — the same subpath pattern
as pgAdmin.

It has its **own login** (`GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` in
`.env`, generated on first provision) because nginx applies no auth to that
route, and Grafana queries Prometheus with **no org scoping** — anyone who gets
in sees every tenant's metrics. That is also why it is admin-only and not linked
from any tenant-facing page. Datasources are provisioned from
`config/grafana/provisioning/`, so a rebuilt container comes back wired.

Datasources match the kubernetes targets: **Thanos** is the default (it fans out
to the Prometheus sidecar *and* the RustFS-archived blocks, so it answers long
ranges Prometheus alone drops after 7 days), with raw Prometheus, Loki and
Jaeger alongside it.

**No Kiali on this target.** Kiali visualises an Istio mesh, and docker-compose
runs none — it would render an empty graph. It ships on the three kubernetes
targets instead.

## Services

| Service | Port | Description |
|---------|------|-------------|
| nginx | 8443 (HTTPS), 8080 (HTTP) | Reverse proxy (exposed) |
| frontend | 3000 (internal) | Next.js dashboard (via nginx) |
| platform | 3000 (internal) | Auth + user management |
| pipeline | 3000 (internal) | Pipeline CRUD + AI generation |
| plugin | 3000 (internal) | Plugin CRUD + builds |
| buildkitd | 1234 (internal, TCP) | Rootless BuildKit daemon for tenant plugin builds |
| buildkitd-quarantine | 1234 (quarantine-network) | Isolated BuildKit for anonymous submissions |
| ask-agent | 3000 (internal) | AI assistant |
| image-registry | 3000 (internal) | Registry token-auth issuer + image management API |
| pgbouncer | 6432 (internal) | Connection pooler — every service's `DB_HOST` |
| rustfs | 9000 (internal) | S3-compatible object storage (attachments, registry, loki, thanos, plugin build contexts) |
| jaeger | 16686 (127.0.0.1 only) | Trace UI; OTLP receivers on 4317/4318 (internal) |
| quota | 3000 (internal) | Quota enforcement |
| billing | 3000 (internal) | Subscription management |
| message | 3000 (internal) | Message routing + WebSocket |
| compliance | 3000 (internal) | Per-org compliance rule enforcement |
| reporting | 3000 (internal) | Execution analytics |
| ops-center | 3000 (internal) | Operations control plane: `/api/observability/*` + `/api/dashboards*`, alert relay + on-call paging, storage / Postgres auto-scaling webhooks (Alertmanager receivers) |
| postgres | 5432 (internal) | PostgreSQL database |
| mongodb | 27017 (internal) | MongoDB (platform, quota, billing) |
| redis | 6379 (internal) | Job queue (BullMQ) for plugin builds + compliance events |
| pgadmin | 5480 (127.0.0.1 only) | PostgreSQL admin UI |
| mongo-express | 27081 (127.0.0.1 only) | MongoDB admin UI |
| grafana | via nginx `/grafana/` | Dashboards over prometheus/loki/jaeger (own login) |
| registry | 5000 (127.0.0.1 only) | Docker image registry |
| prometheus | 9090 (internal) | Metrics scrape target for the native Observability dashboards |
| loki | 3100 (internal) | Log store for the native Audit Activity dashboard |

Registry browser: open `https://localhost:8443/dashboard/registry` (system-admin only) — there is no separate registry-UI container.

Observability: open `https://localhost:8443/dashboard/observability` (system-admin only) — native dashboards (Plugin Builds, Audit Activity) over Prometheus + Loki. These are the tenant-facing, org-scoped surface. The standalone Grafana above is a separate, admin-only console, not linked from any tenant page.

## Upgrading the pipeline toolchain

The managed toolchain (`pipeline-bootstrap` + `cdk-synth`, one release) is
installed by `init-platform.sh`, which also sets the initial platform default.
A newer release (a `deploy/toolchain/*/plugin-spec.yaml` bumped by
`deploy/bin/sync-image-tags.sh`) goes in with:

```bash
DEPLOY_TARGET=docker ../../bin/upgrade-toolchain.sh
```

It builds and uploads the release and **never promotes it**: the release shows
as `available` in the Toolchain console (`/dashboard/toolchain`, system org,
`toolchain:operate`) and reaches no pipeline until you put orgs in its canary
and set it as the platform default there. Rollback is "Set previous as default"
on the same page. `../../bin/post-provision-smoke.sh docker` checks that a
platform default is set and both halves resolve.

## Troubleshooting

The service images on `ghcr.io/mwashburn160/...` are **public**, so `docker compose up` pulls them with no registry login.

**Browser console shows `net::ERR_CERT_AUTHORITY_INVALID` for JS chunks (`turbopack-*.js`, `_buildManifest.js`, …) and the page renders blank/unstyled:**
The UI is served over HTTPS on `:8443`. Clicking "Proceed anyway" only whitelists the top-level page, not the script/module sub-resources, so the app's JS fails to load. Fix it one of these ways (easiest first):

- **Install [mkcert](https://github.com/FiloSottile/mkcert) and regenerate** — `setup.sh` then issues a browser-trusted cert, so there are no warnings at all:
  ```bash
  brew install mkcert            # macOS (or your platform's package manager)
  rm certs/nginx-tls.crt certs/nginx-tls.key   # drop the old untrusted cert
  ./bin/setup.sh               # regenerates via mkcert + installs its local CA
  ```
- **Instant bypass (Chrome/Edge)** — on the "Your connection is not private" page, click anywhere and type `thisisunsafe` (there's no input box). This bypasses the cert for the whole origin, including the JS chunks.
- **Trust the self-signed cert (macOS)** — then **fully quit and reopen** the browser:
  ```bash
  sudo security add-trusted-cert -d -r trustRoot \
    -k /Library/Keychains/System.keychain certs/nginx-tls.crt
  ```

Always reach the UI at `https://localhost:8443` (the cert covers `localhost` and `127.0.0.1`; `:8080` just redirects to `:8443`).

