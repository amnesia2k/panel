# syntax=docker/dockerfile:1
# Builds one release tarball for one architecture:
#   docker buildx build --platform linux/amd64 --build-arg VERSION=0.1.0 \
#     -f installer/release/Dockerfile --output type=local,dest=dist/release .
# Use installer/release/build.mjs rather than calling this by hand.
#
# Every download is pinned by version and SHA-256; every base image by digest.

ARG UBUNTU_IMAGE=ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb
ARG BUN_IMAGE=oven/bun:1.3.12-debian@sha256:1b709c9dd883fc1af38c210f7ea5222c552a8d470ea73efbd4b8fcfee798a64b

# ── helper: built on Ubuntu 22.04 so it links the oldest glibc we support ──
FROM ${UBUNTU_IMAGE} AS helper
ARG TARGETARCH
ARG VERSION
ARG GO_VERSION=1.25.14
ARG GO_SHA256_amd64=a21ae5633a269bcd7e90cf767e48225633795e99d831742cbf3397064fee7712
ARG GO_SHA256_arm64=9bf234ea70ffec9347fdf6b22ce4add51717d3386a38a441e8c8743fceb5eaee
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gcc libc6-dev libpam0g-dev \
 && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in amd64) sha="$GO_SHA256_amd64" ;; arm64) sha="$GO_SHA256_arm64" ;; *) exit 1 ;; esac; \
    curl -fsSLo /tmp/go.tgz "https://go.dev/dl/go${GO_VERSION}.linux-${TARGETARCH}.tar.gz"; \
    echo "$sha  /tmp/go.tgz" | sha256sum -c -; \
    tar -C /usr/local -xzf /tmp/go.tgz; rm /tmp/go.tgz
# msteinert/pam compiles with -std=c99, which hides RTLD_NEXT on glibc 2.35
# (Ubuntu 22.04) unless _GNU_SOURCE is defined.
ENV PATH=/usr/local/go/bin:$PATH GOTOOLCHAIN=local CGO_ENABLED=1 CGO_CFLAGS="-O2 -g -D_GNU_SOURCE"
WORKDIR /src
COPY apps/helper/go.mod apps/helper/go.sum ./
RUN go mod download
COPY apps/helper/ ./
RUN go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/panel-helper ./cmd/panel-helper

# ── API and web ──
FROM ${BUN_IMAGE} AS app
WORKDIR /src
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/language-servers/package.json packages/language-servers/
# The driver packs are workspace members, so the frozen lockfile needs their
# manifests; their drivers ship as separate signed packs, never in here.
COPY packages/driver-packs/cassandra/package.json packages/driver-packs/cassandra/
COPY packages/driver-packs/neo4j/package.json packages/driver-packs/neo4j/
COPY packages/driver-packs/oracle/package.json packages/driver-packs/oracle/
COPY packages/driver-packs/sqlserver/package.json packages/driver-packs/sqlserver/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/helper/package.json apps/helper/
RUN bun install --frozen-lockfile
COPY packages/protocol packages/protocol
COPY apps/api apps/api
COPY apps/web apps/web
RUN cd packages/protocol && bun run build \
 && cd /src/apps/api && bun run build \
 && cd /src/apps/web && bun run build

# ── the API's production dependencies only ──
# A fresh stage, because `bun install --production` on top of a full install
# prunes nothing: the tarball carried turbo, TypeScript, ESLint and the whole
# web toolchain (470 MB unpacked). The filter skips the web app and the root
# devDependencies; the web app ships as static files.
FROM ${BUN_IMAGE} AS prod-deps
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/language-servers/package.json packages/language-servers/
COPY packages/driver-packs/cassandra/package.json packages/driver-packs/cassandra/
COPY packages/driver-packs/neo4j/package.json packages/driver-packs/neo4j/
COPY packages/driver-packs/oracle/package.json packages/driver-packs/oracle/
COPY packages/driver-packs/sqlserver/package.json packages/driver-packs/sqlserver/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/helper/package.json apps/helper/
# The code editor's language servers ship too (packages/language-servers):
# the helper runs them as a folder's owner, so nothing is downloaded on the
# user's server.
RUN bun install --frozen-lockfile --production --ignore-scripts --filter @panel/api --filter @panel/language-servers
# Drop what never runs on the server, to stay inside the disk budget
# (PLAN.md 2.4): source maps, TypeScript sources and type definitions, docs,
# and each package's own test folder (at the package root only, so a
# runtime module that happens to be called "test" deeper down survives).
# Licence files are kept. Saves about 45 MB.
RUN set -eu; \
    find /src/node_modules -type f \( -name '*.map' -o -name '*.ts' -o -name '*.mts' -o -name '*.cts' \
      -o \( -iname '*.md' ! -iname 'licen[cs]e*' ! -iname 'copying*' ! -iname 'notice*' \) \) -delete; \
    find /src/node_modules/.bun -mindepth 4 -maxdepth 4 -type d -path '*/node_modules/*/test*' \
      \( -name test -o -name tests -o -name __tests__ \) -prune -exec rm -rf {} +; \
    find /src/node_modules/.bun -mindepth 5 -maxdepth 5 -type d -path '*/node_modules/@*/*/test*' \
      \( -name test -o -name tests -o -name __tests__ \) -prune -exec rm -rf {} +
# ssh2 (SSH tunnels to databases) is pure JavaScript, but it ships the C++
# source of an optional crypto add-on and pulls cpu-features (another
# optional add-on, with nan and buildcheck to build it). Scripts never run
# here, so neither is ever compiled, and ssh2 wraps both requires in
# try/catch and falls back to its JavaScript code. Remove the sources so
# the native check below still means "nothing native ships at all".
RUN set -eu; \
    rm -rf /src/node_modules/.bun/cpu-features@* /src/node_modules/.bun/nan@* /src/node_modules/.bun/buildcheck@*; \
    for dir in /src/node_modules/.bun/ssh2@*/node_modules/ssh2/lib/protocol/crypto; do \
      [ -d "$dir" ] && rm -rf "$dir/binding.gyp" "$dir/src"; \
    done; \
    find /src/node_modules/.bun -mindepth 3 -maxdepth 3 -type l -path '*/node_modules/*' \
      \( -name cpu-features -o -name nan -o -name buildcheck \) -delete
# Nothing may run a compiled native module on a user's server (PLAN.md 5.9.3):
# a database driver that slips one in (pg-native, a Mongo add-on) would
# fail on another CPU or glibc and is code nobody reviewed. Stop the build
# here instead of finding out on a server.
RUN set -eu; \
    native="$(find /src/node_modules /src/apps/api/node_modules /src/packages/language-servers/node_modules \
      \( -name '*.node' -o -name binding.gyp \) -print 2>/dev/null || true)"; \
    if [ -n "$native" ]; then echo "native modules in the release:"; echo "$native"; exit 1; fi

# ── private Node runtime ──
FROM ${UBUNTU_IMAGE} AS node
ARG TARGETARCH
ARG NODE_VERSION=22.24.0
ARG NODE_SHA256_amd64=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
ARG NODE_SHA256_arm64=2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152
RUN apt-get update \
 && apt-get install -y --no-install-recommends binutils ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in amd64) arch=x64; sha="$NODE_SHA256_amd64" ;; arm64) arch=arm64; sha="$NODE_SHA256_arm64" ;; *) exit 1 ;; esac; \
    curl -fsSLo /tmp/node.txz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.xz"; \
    echo "$sha  /tmp/node.txz" | sha256sum -c -; \
    mkdir -p /out/node/bin; \
    tar -xJf /tmp/node.txz -C /tmp; \
    # Only the binary and its licence: npm/npx/corepack are never used.
    cp "/tmp/node-v${NODE_VERSION}-linux-${arch}/bin/node" /out/node/bin/node; \
    # Debug symbols are for profiling Node itself, never used here: 17 MB.
    # Stripped after the checksum check, so the download is still verified.
    strip /out/node/bin/node; \
    cp "/tmp/node-v${NODE_VERSION}-linux-${arch}/LICENSE" /out/node/LICENSE

# ── assemble panel-<version>/ and the tarball ──
FROM ${UBUNTU_IMAGE} AS assemble
ARG TARGETARCH
ARG VERSION
WORKDIR /stage/panel-${VERSION}
COPY --from=helper /out/panel-helper bin/panel-helper
COPY installer/panelctl bin/panelctl
COPY installer/install.sh bin/install.sh
COPY --from=node /out/node runtime/node
# bun's isolated install links packages with relative symlinks, so the
# workspace layout is kept as-is.
COPY --from=prod-deps /src/node_modules api/node_modules
COPY --from=prod-deps /src/apps/api/node_modules api/apps/api/node_modules
COPY --from=app /src/packages/protocol/package.json api/packages/protocol/package.json
COPY --from=app /src/packages/protocol/dist api/packages/protocol/dist
COPY --from=app /src/apps/api/package.json api/apps/api/package.json
COPY --from=app /src/apps/api/dist api/apps/api/dist
COPY --from=app /src/apps/web/dist web
COPY --from=prod-deps /src/packages/language-servers/node_modules api/packages/language-servers/node_modules
COPY packages/language-servers/package.json packages/language-servers/eslint-server.cjs api/packages/language-servers/
COPY installer/systemd/panel-helper.service installer/systemd/panel-api.service installer/files/pam.d-panel installer/files/pam.d-panel-terminal share/
COPY LICENSE ./
RUN set -eu; \
    echo "${VERSION}" > VERSION; echo "${TARGETARCH}" > ARCH; \
    chmod 0755 bin/panel-helper bin/panelctl bin/install.sh runtime/node/bin/node; \
    mkdir -p /dist; \
    tar --owner=0 --group=0 --numeric-owner -C /stage -czf "/dist/panel-${VERSION}-linux-${TARGETARCH}.tar.gz" "panel-${VERSION}"

FROM scratch
COPY --from=assemble /dist/ /
