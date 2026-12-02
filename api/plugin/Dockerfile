# Base image pinned BY DIGEST (tag kept for readers): a re-pushed or
# compromised tag cannot change what a release image is built from. Bump both
# together (docker buildx imagetools inspect node:<ver>-slim).
ARG NODE_IMAGE=node:26.14.0-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389
# Go toolchain that BUILDS every tool below, pinned by digest like the runtime
# base (docker buildx imagetools inspect golang:<ver>-alpine). Upstream release
# binaries lag the Go security train badly — the prebuilt cosign v2.6.5 carried 3
# Critical / 19 High and crane v0.20.2 (Go 1.21.12) 2 Critical — so every Go
# binary this image ships is compiled here from verified source instead.
ARG GO_IMAGE=golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280
# Every tool is pinned by BOTH its upstream release tag and the commit that tag
# must resolve to: the clone is checked against <TOOL>_COMMIT and the build fails
# on a mismatch, so a retagged release cannot change what gets the plugin-signing
# key or the registry push credential. Module integrity comes from each repo's own
# go.sum — nothing here relaxes GOFLAGS/GONOSUMDB.
#
# buildctl matches the buildkitd sidecar (moby/buildkit:v0.35.1-rootless in
# deploy/*/k8s/plugin.yaml) — attestation + --metadata-file support lives in
# both halves, so the client must not lag the daemon.
ARG BUILDKIT_VERSION=v0.35.1
ARG BUILDKIT_COMMIT=412cc86ad3c4252b82e929f9b1b1ad167376ded8
ARG CRANE_VERSION=v0.22.1
ARG CRANE_COMMIT=8a72a424fdecb4caa14f2d525e5d2503331442b5
# cosign v3: it keeps the `sha256-<digest>.sig/.att` tag layout the in-cluster
# registry:3 serves, but ONLY with the pinned flags in
# api/image-registry/src/services/plugin-signing.ts and src/helpers/supply-chain.ts
# (--new-bundle-format=false --use-signing-config=false --tlog-upload=false);
# v3's defaults would switch to Sigstore bundles over the OCI referrers API.
ARG COSIGN_VERSION=v3.1.6
ARG COSIGN_COMMIT=252f10a80ba871152a12e5ee324ad1e02c85d079
ARG SYFT_VERSION=1.57.2
ARG SYFT_COMMIT=1a72047fd46c72e0a12ee77e24b23d2316753d08
# grype matches syft 1.57 (same release train).
ARG GRYPE_VERSION=0.122.1
ARG GRYPE_COMMIT=8f3ddeddc4a4ed6314248aaf0a7c510f98db8882

# =============================================================================
# Plugin service image.
#
# Builds run against a rootless buildkitd sidecar; this image only carries the
# `buildctl` client. The single dockerd/podman/kaniko strategy switch is gone —
# every deploy target uses the same code path now.
# =============================================================================

# buildctl: connects to the rootless buildkitd sidecar to run the actual build.
# crane:    pushes prebuilt `docker save` tarballs (buildctl cannot do that).
# syft:     generates the SPDX SBOM of every pushed plugin image.
# cosign:   verifies plugin signatures and reads back the signed SBOM attestation.
# grype:    scans that SBOM for known vulnerabilities (build + nightly rescan).
#
# All five are built here from source at their pinned tag+commit. The stage runs
# on the BUILD platform and Go emits for $TARGETARCH, so the arm64 leg is a real
# cross-compile rather than a QEMU-emulated one. CGO is off, so the binaries are
# static and drop straight into the Debian runtime stage.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS tools
ARG TARGETARCH
ARG BUILDKIT_VERSION
ARG BUILDKIT_COMMIT
ARG CRANE_VERSION
ARG CRANE_COMMIT
ARG COSIGN_VERSION
ARG COSIGN_COMMIT
ARG SYFT_VERSION
ARG SYFT_COMMIT
ARG GRYPE_VERSION
ARG GRYPE_COMMIT
ENV CGO_ENABLED=0 GOOS=linux GOTOOLCHAIN=local
RUN apk add --no-cache git
# Clone each tool at its release tag and REFUSE to build unless the tag resolved
# to the pinned commit. `--branch <tag>` keeps the tag ref in the clone, which is
# what Go's VCS stamp reads: the binaries then report their true upstream module
# version (v3.1.6, v1.57.2 …) instead of a v0.0.0-<pseudo> that grype would match
# against every advisory ever filed for the project.
WORKDIR /src
RUN set -e; \
    case "${TARGETARCH:-amd64}" in amd64|arm64) ;; *) echo "unsupported TARGETARCH ${TARGETARCH}" >&2; exit 1 ;; esac; \
    for spec in \
      "buildkit https://github.com/moby/buildkit.git ${BUILDKIT_VERSION} ${BUILDKIT_COMMIT}" \
      "crane https://github.com/google/go-containerregistry.git ${CRANE_VERSION} ${CRANE_COMMIT}" \
      "cosign https://github.com/sigstore/cosign.git ${COSIGN_VERSION} ${COSIGN_COMMIT}" \
      "syft https://github.com/anchore/syft.git v${SYFT_VERSION} ${SYFT_COMMIT}" \
      "grype https://github.com/anchore/grype.git v${GRYPE_VERSION} ${GRYPE_COMMIT}" \
    ; do \
      set -- ${spec}; \
      git clone --depth 1 --branch "$3" "$2" "$1"; \
      got="$(git -C "$1" rev-parse HEAD)"; \
      if [ "${got}" != "$4" ]; then echo "$1 $3 resolved to ${got}, expected $4" >&2; exit 1; fi; \
    done

# Where a pinned dep still carries a fixable finding, raise ONLY that dep to its
# first fixed release, in a go.mod copy outside the worktree (-modfile) so each
# checkout stays clean and keeps its real VCS version stamp; -mod=readonly then
# builds from go.mod/go.sum (buildkit and crane vendor their deps, and a stale
# vendor/ tree must not silently win over a bumped go.mod).
#
#   2026-12-02, RE-DERIVED for buildkit v0.35.1, cosign v3.1.6, syft 1.57.2 and
#   grype 0.122.1 (crane stays v0.22.1) from each tag's go.mod, then by building
#   every tool and scanning the binaries with the grype built here. Every
#   previous raise is GONE — each would now be a DOWNGRADE:
#     buildkit  x/net 0.62.0, x/crypto 0.58.0, x/mod 0.42.0, x/text 0.43.0;
#               go-jose is no longer in its graph at all.
#     cosign    go-jose v4.1.9, x/crypto 0.59.0, x/mod 0.43.0, x/text 0.44.0,
#               chi v5.5.0, x/net 0.62.0 — the old raises (4.1.8, 0.58.0,
#               0.42.0, 0.43.0) are all BELOW these.
#     syft      x/net 0.62.0, brotli v1.2.8, go-jose v4.1.6 (the fixed release).
#     grype     the same as syft.
#   ONE raise remains: klauspost/compress CVE-2026-116591 (High, fixed 1.20.2)
#   — crane ships v1.19.2 and cosign v1.20.1 — raised to v1.20.3, what syft and
#   grype already resolve, on those two only.
#   CARRIED, not fixable: github.com/blakesmith/ar GHSA-8r27-mm5g-38ww (High, in
#   syft and grype) has no fixed version at any release.
#
#   READ BEFORE ADDING A RAISE — two traps that each cost a failed build:
#   1. `go get pkg@vX` sets that EXACT version and DOWNGRADES anything that
#      wanted newer; a downgrade fails `go build -mod=readonly` with "updates to
#      go.mod needed". Check `go list -m -modfile=/tmp/<tool>.mod <dep>` first and
#      raise only a tool whose graph is below the fix.
#   2. Raises must be mutually consistent (x/net@vX requires matching x/crypto
#      and x/text); pin the companions too, or raise x/net alone where the graph
#      already resolves them.
#
#   The stdlib criticals GO-2026-6612 / GO-2026-6604 come from the toolchain,
#   fixed by GO_IMAGE 1.27.4.
RUN for t in buildkit crane cosign syft grype; do cp "/src/$t/go.mod" "/tmp/$t.mod" && cp "/src/$t/go.sum" "/tmp/$t.sum"; done \
    && cd /src/crane && go get -modfile=/tmp/crane.mod github.com/klauspost/compress@v1.20.3 \
    && cd /src/cosign && go get -modfile=/tmp/cosign.mod github.com/klauspost/compress@v1.20.3

# Warm the module cache, WITH RETRIES, before building.
#
# proxy.golang.org intermittently aborts a module download mid-stream:
#   .../tea-utils@v1.4.5.zip": stream error: stream ID 309; INTERNAL_ERROR;
#   received from peer
# That kills the whole build layer even though every pin above is correct, and
# it is not reproducible — it is the proxy, not this Dockerfile.
#
# GOPROXY's `,direct` fallback does NOT cover it: Go advances to the next entry
# only on 404/410, not on a transport error, so a stream abort is terminal.
# Retrying the download is the only thing that helps.
#
# Doing it here rather than wrapping the build below means the build step needs
# no network at all, so a flake can only ever happen in this one place — and a
# retry costs seconds, because anything already fetched is cached.
RUN set -eux; \
    for t in buildkit crane cosign syft grype; do \
      mod=""; \
      [ -f "/tmp/$t.mod" ] && mod="-modfile=/tmp/$t.mod"; \
      ok=0; \
      for attempt in 1 2 3 4 5; do \
        if (cd "/src/$t" && go mod download $mod all); then ok=1; break; fi; \
        echo "go mod download $t failed (attempt $attempt/5); retrying" >&2; \
        sleep $((attempt * 5)); \
      done; \
      [ "$ok" = 1 ] || { echo "go mod download $t failed after 5 attempts" >&2; exit 1; }; \
    done

# -trimpath and `-s -w` as upstream strips them, plus each tool's own version
# ldflags so `--version` still reports the real release and commit.
RUN export GOARCH="${TARGETARCH:-amd64}" \
    && cd /src/buildkit && go build -mod=readonly -modfile=/tmp/buildkit.mod -trimpath \
         -ldflags "-s -w \
           -X github.com/moby/buildkit/version.Version=${BUILDKIT_VERSION} \
           -X github.com/moby/buildkit/version.Revision=${BUILDKIT_COMMIT} \
           -X github.com/moby/buildkit/version.Package=github.com/moby/buildkit" \
         -o /usr/local/bin/buildctl ./cmd/buildctl \
    && cd /src/crane && go build -mod=readonly -modfile=/tmp/crane.mod -trimpath \
         -ldflags "-s -w \
           -X github.com/google/go-containerregistry/cmd/crane/cmd.Version=${CRANE_VERSION} \
           -X github.com/google/go-containerregistry/pkg/v1/remote/transport.Version=${CRANE_VERSION}" \
         -o /usr/local/bin/crane ./cmd/crane \
    && cd /src/cosign && go build -mod=readonly -modfile=/tmp/cosign.mod -trimpath \
         -ldflags "-s -w -buildid= \
           -X sigs.k8s.io/release-utils/version.gitVersion=${COSIGN_VERSION} \
           -X sigs.k8s.io/release-utils/version.gitCommit=${COSIGN_COMMIT} \
           -X sigs.k8s.io/release-utils/version.gitTreeState=clean" \
         -o /usr/local/bin/cosign ./cmd/cosign \
    && cd /src/syft && go build -mod=readonly -modfile=/tmp/syft.mod -trimpath \
         -ldflags "-s -w -X main.version=${SYFT_VERSION} -X main.gitCommit=${SYFT_COMMIT} -X main.gitDescription=v${SYFT_VERSION}" \
         -o /usr/local/bin/syft ./cmd/syft \
    && cd /src/grype && go build -mod=readonly -modfile=/tmp/grype.mod -trimpath \
         -ldflags "-s -w -X main.version=${GRYPE_VERSION} -X main.gitCommit=${GRYPE_COMMIT} -X main.gitDescription=v${GRYPE_VERSION}" \
         -o /usr/local/bin/grype ./cmd/grype

FROM ${NODE_IMAGE}
# Runtime hardening: pull the latest patched OS packages (the base digest can lag
# an openssl/musl/zlib fix) and drop the npm/corepack/yarn CLIs the image never runs —
# they ship their own dependency trees (tar, pacote, sigstore, minimatch …) that the
# release grype gate would otherwise flag.
RUN apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
       /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
COPY --from=tools /usr/local/bin/buildctl /usr/local/bin/buildctl
COPY --from=tools /usr/local/bin/crane /usr/local/bin/crane
COPY --from=tools /usr/local/bin/cosign /usr/local/bin/cosign
COPY --from=tools /usr/local/bin/syft /usr/local/bin/syft
COPY --from=tools /usr/local/bin/grype /usr/local/bin/grype
WORKDIR /app
# F-0.3: node_modules is built OUTSIDE Docker by the docker:build script
# (`pnpm deploy --filter plugin --prod --legacy .docker-build`) so the
# install runs against pnpm-lock.yaml. The deps stage that used
# `npm install --omit=dev` was removed — caret-range drift on rebuild
# is no longer possible.
COPY .docker-build/node_modules ./node_modules
COPY .docker-build/package.json .
COPY .docker-build/lib/ /app
# /var/cache/grype: the vulnerability DB (GRYPE_DB_CACHE_DIR). Every deploy
# mounts a volume here; pre-creating it node-owned makes a fresh Docker named
# volume inherit that ownership (k8s mounts a world-writable emptyDir).
RUN mkdir -p /app/tmp /app/uploads /var/cache/grype \
    && chown -R node:node /app/tmp /app/uploads /var/cache/grype
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health || exit 1
CMD ["node", "--import", "@pipeline-builder/api-server/otel-bootstrap", "index.js"]