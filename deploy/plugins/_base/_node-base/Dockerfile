# Pipeline Builder — Shared Node.js Base Image
#
# Build target tag: plugin-node-base:1.0
#
# One pinned Node, baked once, shared by every Node plugin (nodejs-bundle,
# eslint, prettier, typescript-check, jest, cypress, playwright, npm-publish,
# npm-audit, and the snyk/trivy/sonarcloud Node scanners). Replaces the
# per-plugin nvm installs. SINGLE-VERSION MODEL: bump NODE_BUILD/NODE_VERSION
# and rebuild to change.

FROM plugin-base:26.10

USER root

RUN apt-retry-install build-essential

# Official Node.js binary tarball (no nvm), pinned: the exact patch build +
# per-arch SHA-256 from https://nodejs.org/dist/v<build>/SHASUMS256.txt.
# NODE_HOME is owned by the plugin user so `npm install -g` (e.g. a pipeline
# installing pnpm/yarn) works non-root.
ARG NODE_VERSION=26
ARG NODE_BUILD=26.14.0
ARG NODE_SHA256_AMD64=9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1
ARG NODE_SHA256_ARM64=99064162db575e6a4cf77a6c34ea278b41d535808078766ec6ebd833915e872b
ENV NODE_HOME=/opt/node
RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) arch=x64;   sum="${NODE_SHA256_AMD64}" ;; \
      arm64) arch=arm64; sum="${NODE_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    fetch-verified "https://nodejs.org/dist/v${NODE_BUILD}/node-v${NODE_BUILD}-linux-${arch}.tar.xz" "$sum" /tmp/node.tar.xz; \
    mkdir -p "${NODE_HOME}"; \
    tar -xJf /tmp/node.tar.xz -C "${NODE_HOME}" --strip-components=1; \
    rm -f /tmp/node.tar.xz; \
    test -x "${NODE_HOME}/bin/node"; \
    chown -R 1000:1000 "${NODE_HOME}"

ENV PATH="${NODE_HOME}/bin:${PATH}"
ENV NODE_VERSION=${NODE_VERSION}
ENV PACKAGE_MANAGER=auto

RUN node --version && npm --version

WORKDIR /app
USER 1000:1000

# corepack is NOT bundled with Node 25+, so the official tarball above has no
# `corepack` binary. Plugins that run `corepack enable` (npm-publish,
# sentry-release, cdk-deploy, cdk-deploy-multi-region, dependency-check,
# license-checker) failed with "corepack: not found" after the move to Node 26.
# Installed from npm as the plugin user, into the uid-1000-owned NODE_HOME, so
# a plugin's later `corepack enable` can still write its shims there non-root.
ARG COREPACK_VERSION=0.36.0
RUN npm install -g "corepack@${COREPACK_VERSION}" && corepack --version

# npm itself, pinned and upgraded past the copy the Node tarball bundles. Node
# 26.13.1 ships npm 11.20.0, whose own node_modules carry undici 6.28.0 (four
# Highs, fixed in 6.29.1) and brace-expansion 5.0.9 (two Highs, fixed in 5.0.11)
# — inherited by every Node plugin, and fixable only by replacing npm.
# 11.20.0 -> 11.21.3 (2026-11-25), the newest 11.x, which bundles undici 6.29.1
# and brace-expansion 5.0.12. Same uid-1000-owned NODE_HOME as corepack above.
# Node 26.14.0 (2026-11-30) itself bundles npm 11.21.3; the pin stays so the
# npm version is explicit and checked.
# HELD at 11.x: npm 12 runs a dependency's install scripts only when it is on
# the `allow-scripts` allowlist, so `npm install` / `npm ci` of a user project
# silently skips every postinstall — Cypress's binary download, native modules,
# esbuild/husky setup — and the step then fails later, far from the cause.
# Taking npm 12 needs an explicit allow-scripts policy for user projects first.
ARG NPM_VERSION=11.21.3
RUN npm install -g "npm@${NPM_VERSION}" && npm --version | grep -qx "${NPM_VERSION}"
CMD ["bash"]
