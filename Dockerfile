FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS build
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/db/package.json packages/db/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/node-agent/package.json apps/node-agent/
RUN pnpm install --frozen-lockfile

COPY packages packages
COPY apps apps
RUN pnpm build
RUN pnpm --filter @brain-hub/server deploy --prod --legacy /prod/server

FROM node:24-slim AS runtime
ARG VERSION=v0.2.0-dev
ARG COMMIT_SHA=unknown
ARG BUILD_DATE=""
ARG BUILD_TYPE=release
ARG GITHUB_REPO=Yueyanc/brain-hub

LABEL org.opencontainers.image.title="Brain Hub" \
      org.opencontainers.image.description="Personal Kanban & AI Control Center with Feishu & Antigravity integration" \
      org.opencontainers.image.source="https://github.com/${GITHUB_REPO}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT_SHA}"

WORKDIR /app
ENV NODE_ENV=production \
    BRAIN_HUB_HOST=0.0.0.0 \
    BRAIN_HUB_PORT=3777 \
    BRAIN_HUB_DB_PATH=/data/brain-hub.db \
    BRAIN_HUB_WEB_DIST_DIR=/app/web \
    BRAIN_HUB_VERSION=${VERSION} \
    BRAIN_HUB_COMMIT=${COMMIT_SHA} \
    BRAIN_HUB_BUILD_DATE=${BUILD_DATE} \
    BRAIN_HUB_BUILD_TYPE=${BUILD_TYPE} \
    BRAIN_HUB_GITHUB_REPO=${GITHUB_REPO} \
    TZ=Asia/Shanghai

RUN mkdir -p /data && chown -R node:node /app /data

COPY --from=build --chown=node:node /prod/server ./
COPY --from=build --chown=node:node /app/apps/web/dist ./web

USER node
VOLUME ["/data"]
EXPOSE 3777

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3777/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
