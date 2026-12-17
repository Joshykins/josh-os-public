# josh-os: one container holding the server and the built web app.
# Build context is the repo root.
FROM golang:1.27.5-bookworm AS messages
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /src/apps/messages-bridge
COPY apps/android/messages/go.* ../android/messages/
COPY apps/messages-bridge/go.* ./
RUN go mod download
COPY apps/android/messages/gm ../android/messages/gm
COPY apps/messages-bridge/linked ./linked
COPY apps/messages-bridge/*.go apps/messages-bridge/build.sh ./
RUN ./build.sh

FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /app

# Install with just the manifests first so Docker caches the pnpm store layer.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

COPY packages packages
COPY apps/server apps/server
COPY apps/web apps/web
COPY apps/messages-chrome apps/messages-chrome
# Railway passes the commit; the web build uses it to name itself so open
# apps can tell when a newer one is live.
ARG JOSH_OS_URL
ARG RAILWAY_PUBLIC_DOMAIN
ARG RAILWAY_GIT_COMMIT_SHA
ENV RAILWAY_GIT_COMMIT_SHA=$RAILWAY_GIT_COMMIT_SHA
RUN pnpm build

# Runtime: the server is one self-contained bundle, no node_modules needed.
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends curl ffmpeg libstdc++6 tini util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin messages
RUN pip install --no-cache-dir --only-binary=:all: matrix-synapse==1.167.0
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=messages /src/apps/messages-bridge/dist/josh-messages /app/messages-bridge/dist/
COPY apps/messages-bridge/setup.py apps/messages-bridge/start.sh apps/messages-bridge/phone.sh apps/messages-bridge/supervise.sh /app/messages-bridge/
ENV JOSH_MESSAGES_HOME=/data/messages
ENV JOSH_MESSAGES_PORT=29341
WORKDIR /app
COPY --from=build /app/apps/server/dist/index.js ./index.js
# The one-time move out of the previous app's database; start.sh runs it
# by itself the first time the container starts on the old volume.
COPY --from=build /app/apps/server/dist/migrate.js ./migrate.js
COPY --from=build /app/apps/server/start.sh ./start.sh
COPY --from=build /app/apps/web/dist ./web

ENV NODE_ENV=production
ENV JOSH_OS_WEB=/app/web
# SQLite lives on the mounted volume (Railway: attach a volume at /data).
# A new file name: the previous app's /data/josh-os.db is left untouched.
ENV JOSH_OS_DB=/data/josh-os-v2.db
ENV JOSH_OS_ARTWORK=/data/studio
ENV HOST=0.0.0.0

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "start.sh"]
