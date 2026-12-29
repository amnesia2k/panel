# Dev/test image: builds everything from source and runs panel-helper (root)
# and panel-api (user "panel") together on Debian 12, mirroring the
# production privilege split. Not used for releases.
#
# Base images are pinned by version and digest so a re-pushed tag can't
# change what we build on (CODEBASE.md › Supply-chain hygiene). To bump:
#   docker buildx imagetools inspect <image:tag> --format '{{json .Manifest.Digest}}'

FROM golang:1.25-bookworm@sha256:3b4a11519ad929d1e1d261a12cff056f0c85b735253d7d861346b9c6f8b36437 AS helper
# libpam0g-dev: the helper checks passwords through PAM (cgo).
RUN apt-get update && apt-get install -y --no-install-recommends libpam0g-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /src/apps/helper
COPY apps/helper/go.mod apps/helper/go.sum ./
RUN go mod download
COPY apps/helper/ ./
RUN CGO_ENABLED=1 go build -trimpath -ldflags "-s -w -X main.version=dev-container" -o /out/panel-helper ./cmd/panel-helper

# bun installs and builds; the API itself runs on Node (see below).
FROM oven/bun:1.3.12-debian@sha256:1b709c9dd883fc1af38c210f7ea5222c552a8d470ea73efbd4b8fcfee798a64b AS web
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
# Drop dev dependencies so the runtime image carries only what the API loads.
RUN bun install --frozen-lockfile --production

# The API runs on Node 22, the runtime it is tested on (Nest 11 + CommonJS).
FROM node:22.22-bookworm-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752
RUN groupadd --system panel \
 && useradd --system --gid panel --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin panel
COPY --from=helper /out/panel-helper /opt/panel/current/bin/panel-helper
# bun's isolated install links packages with relative symlinks, so the
# workspace layout is copied as-is rather than flattened.
COPY --from=web /src/node_modules /opt/panel/current/workspace/node_modules
COPY --from=web /src/packages/protocol /opt/panel/current/workspace/packages/protocol
COPY --from=web /src/apps/api /opt/panel/current/workspace/apps/api
COPY --from=web /src/apps/web/dist /opt/panel/current/web
COPY dev/config.container.toml /etc/panel/config.toml
# The same PAM service file the installer writes on a real server.
COPY installer/files/pam.d-panel /etc/pam.d/panel
COPY installer/files/pam.d-panel-terminal /etc/pam.d/panel-terminal
COPY dev/entrypoint.sh /entrypoint.sh
EXPOSE 8443
ENTRYPOINT ["/bin/sh", "/entrypoint.sh"]
