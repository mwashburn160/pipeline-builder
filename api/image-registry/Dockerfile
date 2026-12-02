# Base image pinned BY DIGEST (tag kept for readers): a re-pushed or
# compromised tag cannot change what a release image is built from. Bump both
# together (docker buildx imagetools inspect node:<ver>-alpine).
ARG NODE_IMAGE=node:26.14.0-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f
# Go toolchain that BUILDS cosign, pinned by digest like every other base
# (docker buildx imagetools inspect golang:<ver>-alpine). Upstream's own release
# binaries lag the Go security train — cosign v2.6.5's published binary carried 3
# Critical / 19 High from Go 1.26.4 alone — so we compile from source with a
# current toolchain instead of downloading a prebuilt asset.
ARG GO_IMAGE=golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280
# cosign signs plugin images with the plugin-signing key (this service is its
# only holder — see src/services/plugin-signing.ts). Built from the upstream tag,
# with the resolved commit pinned: the clone must land on COSIGN_COMMIT or the
# build fails, so a retagged v3.1.6 cannot change what gets the signing key.
# Module integrity comes from the repo's own go.sum (nothing here relaxes
# GONOSUMDB/GOFLAGS).
ARG COSIGN_VERSION=v3.1.6
ARG COSIGN_COMMIT=252f10a80ba871152a12e5ee324ad1e02c85d079

# Cross-compiles: the stage always runs on the BUILD platform and Go emits for
# $TARGETARCH, so the arm64 leg is never QEMU-emulated.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS cosign
ARG TARGETARCH
ARG COSIGN_VERSION
ARG COSIGN_COMMIT
ENV CGO_ENABLED=0 GOOS=linux GOTOOLCHAIN=local
RUN apk add --no-cache git
WORKDIR /src
RUN case "${TARGETARCH:-amd64}" in amd64|arm64) ;; *) echo "unsupported TARGETARCH ${TARGETARCH}" >&2; exit 1 ;; esac \
    && git clone --depth 1 --branch "${COSIGN_VERSION}" https://github.com/sigstore/cosign.git . \
    && got="$(git rev-parse HEAD)" \
    && if [ "${got}" != "${COSIGN_COMMIT}" ]; then \
         echo "cosign ${COSIGN_VERSION} resolved to ${got}, expected ${COSIGN_COMMIT}" >&2; exit 1; \
       fi
# Raise only what still carries a FIXABLE finding at this tag. Re-derived for
# cosign v3.1.6 from its go.mod (2026-12-02): the previous raises are GONE —
# they would now DOWNGRADE it — v3.1.6 ships go-jose v4.1.9, x/crypto
# 0.59.0, x/mod 0.43.0, x/text 0.44.0, chi v5.5.0 and x/net 0.62.0, all above the
# old pins (4.1.8 / 0.58.0 / 0.42.0 / 0.43.0). `go get pkg@vX` sets that EXACT
# version, and a downgrade fails `go build -mod=readonly` ("updates to go.mod
# needed"). x/crypto's GO-2026-5932 (openpgp unmaintained) has no fixed version
# anywhere, so it is carried. See api/plugin/Dockerfile for the full procedure.
# Builds still go through a go.mod COPY outside the worktree (-modfile), so the
# checkout stays clean and Go's VCS stamp reports the real `v3.1.6` — a dirty
# tree would stamp a v3.0.0-<pseudo> that grype then matches against v3.0.x
# advisories — and a future raise lands there.
#
# ONE raise: klauspost/compress CVE-2026-116591 (High, fixed 1.20.2) — v3.1.6
# ships v1.20.1 — raised to v1.20.3 (what syft and grype resolve), found by
# building cosign and scanning the binary with grype.
RUN cp go.mod /tmp/cosign.mod && cp go.sum /tmp/cosign.sum \
    && go get -modfile=/tmp/cosign.mod github.com/klauspost/compress@v1.20.3
# Warm the module cache, WITH RETRIES, before building — same reason as
# api/plugin/Dockerfile, which builds the same family of Go tools.
#
# proxy.golang.org intermittently aborts a module download mid-stream
# ("stream error: ...; INTERNAL_ERROR; received from peer"), failing the layer
# although every pin above is correct. GOPROXY's `,direct` fallback does not
# cover it: Go advances to the next entry only on 404/410, never on a transport
# error. Retrying the download is the only thing that helps, and doing it here
# leaves the build step below needing no network at all.
RUN set -eux; \
    ok=0; \
    for attempt in 1 2 3 4 5; do \
      if go mod download -modfile=/tmp/cosign.mod all; then ok=1; break; fi; \
      echo "go mod download cosign failed (attempt $attempt/5); retrying" >&2; \
      sleep $((attempt * 5)); \
    done; \
    [ "$ok" = 1 ] || { echo "go mod download cosign failed after 5 attempts" >&2; exit 1; }

# -trimpath + `-s -w` as upstream ships it, plus upstream's own version ldflags
# so `cosign version` still reports v3.1.6 and the commit it was built from.
RUN GOARCH="${TARGETARCH:-amd64}" go build -mod=readonly -modfile=/tmp/cosign.mod -trimpath \
      -ldflags "-s -w -buildid= \
        -X sigs.k8s.io/release-utils/version.gitVersion=${COSIGN_VERSION} \
        -X sigs.k8s.io/release-utils/version.gitCommit=${COSIGN_COMMIT} \
        -X sigs.k8s.io/release-utils/version.gitTreeState=clean" \
      -o /usr/local/bin/cosign ./cmd/cosign

# Production stage
# F-0.3: node_modules is built OUTSIDE Docker by the docker:build script
# (`pnpm deploy --filter <name> --prod --legacy .docker-build`) so the
# install runs against pnpm-lock.yaml. The .docker-build/ tree carries a
# lockfile-locked, prod-only dep set; this stage just copies it in.
# Closes the caret-range drift trap that bit jest in May 2026: a Docker
# rebuild can no longer pull a newer caret-compatible version of any
# dep behind the platform's back.
FROM ${NODE_IMAGE}
# Runtime hardening: pull the latest patched OS packages (the base digest can lag
# an openssl/musl/zlib fix) and drop the npm/corepack/yarn CLIs the image never runs —
# they ship their own dependency trees (tar, pacote, sigstore, minimatch …) that the
# release grype gate would otherwise flag.
RUN apk upgrade --no-cache \
    && apk add --no-cache curl \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
       /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
COPY --from=cosign /usr/local/bin/cosign /usr/local/bin/cosign

WORKDIR /app
COPY --chown=node:node .docker-build/node_modules ./node_modules
COPY --chown=node:node .docker-build/package.json .
COPY --chown=node:node .docker-build/lib/ /app

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health || exit 1

USER node
CMD ["node", "--import", "@pipeline-builder/api-server/otel-bootstrap", "index.js"]