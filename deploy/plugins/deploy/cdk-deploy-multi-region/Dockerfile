# CDK Deploy Multi-Region Plugin — AWS CDK Application Deployment (Multiple Regions)
# Used by CodeBuildStep in CodePipeline via pipeline-core Builder
# Synthesizes once, then deploys CDK stacks across multiple AWS regions
# Supports sequential and parallel deployment strategies
# Includes rollback-on-failure for safe multi-region rollouts
#
# See deploy/cdk-deploy/Dockerfile for the canonical layout. This variant
# adds GNU `parallel` for the parallel deploy strategy.

ARG NODE_VERSION=26.14.0
FROM plugin-aws-cli-base:1.0

# Build steps below need root (apt, writes under /usr/local, /opt or /etc);
# the image drops back to the unprivileged `plugin` user (uid 1000) at the end.
USER root
ARG NODE_VERSION

# Python (CDK apps) + parallel (for cross-region fan-out).
# libatomic1: the official Node tarball links libatomic.so.1, which the 26.10
# base no longer carries ("error while loading shared libraries").
RUN apt-retry-install python3 python3-pip parallel libatomic1

# Node.js — official tarball, pinned version + pinned digest (nodejs.org
# SHASUMS256.txt for this release), installed under /usr/local.
# Node 25+ no longer bundles corepack, so it is installed from npm (pinned).
# npm itself is upgraded past the one Node bundles: Node 26.13.1 ships npm
# 11.20.0, whose own node_modules carry undici 6.28.0 (GHSA-2m5v-pch6-74hx,
# GHSA-qrxm-fqhp-jwvm, GHSA-xjj6-f33q-929c, GHSA-rfgv-xxqx-mfg5) and
# brace-expansion 5.0.9 (GHSA-6j4f-fj2g-mc7p, GHSA-qhr7-859c-m2p7), all High.
# Node 26.14.0 (2026-11-30) itself bundles npm 11.21.3; the pin stays so the
# npm version is explicit and checked.
# npm 11.21.3 bundles undici 6.29.1 and brace-expansion 5.0.12.
ARG COREPACK_VERSION=0.36.0
ARG NPM_VERSION=11.21.3
ARG NODE_SHA256_AMD64=a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c
ARG NODE_SHA256_ARM64=206121672327663b8b41d73a3a72bd412f4e5d336aad55cbdb3abe4af06787c7
RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) NODE_ARCH=x64;   sum="${NODE_SHA256_AMD64}" ;; \
      arm64) NODE_ARCH=arm64; sum="${NODE_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    fetch-verified "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz" "$sum" /tmp/node.tar.gz; \
    tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1; \
    rm /tmp/node.tar.gz; \
    node --version; \
    npm install -g "npm@${NPM_VERSION}"; \
    npm --version; \
    npm install -g "corepack@${COREPACK_VERSION}"; \
    corepack enable

# Docker CLI — required for CDK Docker image assets.
# Signing key pinned by fingerprint (Docker's published CE release key).
RUN fetch-apt-key https://download.docker.com/linux/ubuntu/gpg /etc/apt/keyrings/docker.gpg \
       9DC858229FC7DD38854AE2D88D81803C0EBFCD88 \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
       https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
       > /etc/apt/sources.list.d/docker.list \
    && apt-retry-install docker-ce-cli

# AWS CLI v2 — inherited from plugin-aws-cli-base.

# AWS CDK + TS toolchain.
# TypeScript is HELD on 6.x (6.0.3, the newest 6 release) — checked 2026-11-18.
# typescript@7 (latest 7.0.2) is the native Go compiler: its package exports
# only lib/version.cjs, with no JS compiler API, and ts-node 10.9.2 (still the
# newest) drives that API — so CDK apps run via `ts-node` would break. Revisit
# when ts-node (or a replacement such as tsx) supports TypeScript 7.
RUN npm install -g aws-cdk@2.1149.0 typescript@6.0.3 ts-node@10.9.2

# Runtime `npm install -g` (the spec installs yarn/pnpm for projects that use
# them) goes to a prefix the plugin user owns: the Node install under
# /usr/local stays root-owned, so it works with and without CodeBuild `run-as`.
RUN install -d -o 1000 -g 1000 /opt/npm-global
ENV NPM_CONFIG_PREFIX=/opt/npm-global
ENV PATH="/opt/npm-global/bin:${PATH}"

# ─── Runtime configuration defaults ───
ENV CDK_DEPLOY_ACTION=deploy
ENV CDK_STACK=""
ENV CDK_REGIONS=""
ENV CDK_PRIMARY_REGION=""
ENV CDK_DEPLOY_STRATEGY=sequential
ENV CDK_CONTEXT=""
ENV CDK_REQUIRE_APPROVAL=never
ENV CDK_ROLLBACK_ON_FAILURE=true
ENV CDK_OUTPUTS_FILE=cdk-outputs.json

WORKDIR /app
USER 1000:1000
CMD ["bash"]
