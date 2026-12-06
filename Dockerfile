# syntax=docker/dockerfile:1
FROM node:24-slim AS build
RUN corepack enable
WORKDIR /app

# Install deps first for layer caching.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile

COPY server server
COPY web web
RUN pnpm -r build \
 && pnpm --filter server deploy --prod --legacy /out

FROM node:24-slim
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    WEB_DIR=/app/web \
    CACHE_MOUNT_PATH=/cache
WORKDIR /app/server
COPY --from=build /out ./
COPY --from=build /app/web/dist /app/web
COPY server/docker-entrypoint.sh /usr/local/bin/condenser-entrypoint
RUN mkdir -p /data && chmod 755 /usr/local/bin/condenser-entrypoint
# No USER: the entrypoint fixes /data ownership as root, then drops to APP_UID (default 33).
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["condenser-entrypoint"]
CMD ["node", "dist/index.js"]
