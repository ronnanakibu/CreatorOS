#!/usr/bin/env bash
# Idempotent VPS deployment script for Creator OS v2.4 backend (creator-api.ronnproject.my.id)
# Preserves existing PM2 bots (ronn-ai, ronn-ai-staging) and existing Caddy site blocks.
set -euo pipefail

APP_DIR="${APP_DIR:-/root/ronn.creator-os}"
DATA_DIR_HOST="/srv/creator-os/data"
BACKUP_DIR_HOST="/srv/creator-os/backups"
CADDY_SNIPPET_SRC="${APP_DIR}/scripts/vps/creator-api.caddy"
CADDYFILE="/etc/caddy/Caddyfile"
BEGIN_MARKER="# BEGIN CREATOR-OS-BACKEND"
END_MARKER="# END CREATOR-OS-BACKEND"

echo "=== 1. Pre-flight Resource & PM2 Check ==="
free -m
df -h /srv /root
if command -v pm2 >/dev/null 2>&1; then
  pm2 list
fi

cd "${APP_DIR}"

echo "=== 2. Check Loopback Port 8080 ==="
if ss -ltn | grep -qE '(:8080\s)'; then
  if ! docker ps --format '{{.Names}}' | grep -qx 'creator-os'; then
    echo "ERROR: Port 8080 is already in use by another process. Aborting without modifying existing services." >&2
    exit 1
  fi
fi

echo "=== 3. Prepare Persistent Storage & Backups Outside Repo ==="
mkdir -p "${DATA_DIR_HOST}" "${BACKUP_DIR_HOST}"
chown -R 1001:1001 "${DATA_DIR_HOST}" "${BACKUP_DIR_HOST}"
chmod 700 "${DATA_DIR_HOST}" "${BACKUP_DIR_HOST}"

echo "=== 4. Ensure .env.production Exists (Never Overwrite Existing Secrets) ==="
if [ ! -f "${APP_DIR}/.env.production" ]; then
  cp "${APP_DIR}/.env.production.example" "${APP_DIR}/.env.production"
  SESSION_SEC="$(openssl rand -hex 32)"
  ENC_KEY="$(openssl rand -hex 32)"
  sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=\"${SESSION_SEC}\"|" "${APP_DIR}/.env.production"
  sed -i "s|^TOKEN_ENCRYPTION_KEYS=.*|TOKEN_ENCRYPTION_KEYS={\"1\":\"${ENC_KEY}\"}|" "${APP_DIR}/.env.production"
  chmod 600 "${APP_DIR}/.env.production"
  echo "Created .env.production with fresh 256-bit secrets (chmod 600)."
else
  chmod 600 "${APP_DIR}/.env.production"
  echo "Preserved existing .env.production."
fi

echo "=== 5. Build & Start Backend-Only Container (Dockerfile.api) ==="
docker compose -f "${APP_DIR}/compose.prod.yaml" up -d --build

echo "=== 6. Wait for Readiness Probe ==="
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8080/readyz >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
curl -fsS http://127.0.0.1:8080/healthz
echo ""
curl -fsS http://127.0.0.1:8080/readyz
echo ""
curl -fsS http://127.0.0.1:8080/api/v1/auth/config
echo ""

echo "=== 7. Configure Caddy (Preserve Existing Sites) ==="
if ! command -v caddy >/dev/null 2>&1; then
  echo "Caddy not found; install Caddy from its official repository before enabling HTTPS." >&2
  exit 1
fi

if ! grep -qF "${BEGIN_MARKER}" "${CADDYFILE}"; then
  cp "${CADDYFILE}" "${CADDYFILE}.bak.$(date +%Y%m%d%H%M%S)"
  {
    echo ""
    echo "${BEGIN_MARKER}"
    cat "${CADDY_SNIPPET_SRC}"
    echo "${END_MARKER}"
  } >> "${CADDYFILE}"
fi

caddy validate --config "${CADDYFILE}"
systemctl reload caddy

echo "=== 8. Post-Deploy PM2 & Resource Verification ==="
if command -v pm2 >/dev/null 2>&1; then
  pm2 list
fi
docker stats --no-stream creator-os
echo "VPS backend deployment complete."
