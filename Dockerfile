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

RUN addgroup --system --gid 1001 appgroup && \
    adduser --system --uid 1001 --ingroup appgroup appuser && \
    mkdir -p /app/.data && \
    chown -R appuser:appgroup /app

COPY --from=builder --chown=appuser:appgroup /app/package.json ./package.json
COPY --from=builder --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=builder --chown=appuser:appgroup /app/dist ./dist
COPY --from=builder --chown=appuser:appgroup /app/server ./server
COPY --from=builder --chown=appuser:appgroup /app/shared ./shared
COPY --from=builder --chown=appuser:appgroup /app/scripts ./scripts
COPY --from=builder --chown=appuser:appgroup /app/server.ts ./server.ts
COPY --from=builder --chown=appuser:appgroup /app/tsconfig.json ./tsconfig.json

USER appuser

EXPOSE 8080

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || '8080') + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "run", "server.ts"]
