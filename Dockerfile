# syntax=docker/dockerfile:1

FROM oven/bun:1.4.4-slim AS builder
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

FROM oven/bun:1.4.4-slim AS runner
WORKDIR /app

# Personal single-instance production defaults (v2.4)
ENV NODE_ENV=production
ENV PORT=8080
ENV DATA_DIR=/app/.data
ENV PERSISTENCE_DRIVER=json
ENV OBJECT_STORAGE_DRIVER=local
ENV WORKER_DISPATCH_MODE=local
ENV REGISTRATION_MODE=disabled
ENV DEMO_ACCESS_ENABLED=false
ENV AI_PROVIDER_ENABLED=false
ENV AI_GLOBAL_KILL_SWITCH=true

RUN if command -v groupadd >/dev/null 2>&1; then \
      groupadd --system --gid 1001 appgroup && \
      useradd --system --uid 1001 --gid appgroup --home-dir /app --no-create-home --shell /usr/sbin/nologin appuser; \
    else \
      addgroup --system --gid 1001 appgroup && \
      adduser --system --uid 1001 --ingroup appgroup --home /app --no-create-home appuser; \
    fi && \
    mkdir -p /app/.data /app/.data/storage && \
    chown -R 1001:1001 /app

COPY --from=builder --chown=1001:1001 /app/package.json ./package.json
COPY --from=builder --chown=1001:1001 /app/node_modules ./node_modules
COPY --from=builder --chown=1001:1001 /app/dist ./dist
COPY --from=builder --chown=1001:1001 /app/server ./server
COPY --from=builder --chown=1001:1001 /app/shared ./shared
COPY --from=builder --chown=1001:1001 /app/migrations ./migrations
COPY --from=builder --chown=1001:1001 /app/scripts ./scripts
COPY --from=builder --chown=1001:1001 /app/server.ts ./server.ts
COPY --from=builder --chown=1001:1001 /app/tsconfig.json ./tsconfig.json

USER 1001:1001

EXPOSE 8080

STOPSIGNAL SIGTERM

# Liveness probe (/health, alias /healthz): verifies the HTTP server process is alive
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || '8080') + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "run", "server.ts"]
