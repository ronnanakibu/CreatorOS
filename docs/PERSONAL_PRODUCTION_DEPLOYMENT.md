# Creator OS v2.4 — Personal Single-Instance Production Deployment Runbook

**Release:** `2.4.0-personal`  
**Deployment Model:** Private, single-owner, single-instance deployment on one host/VM with a durable persistent filesystem (`DATA_DIR`).  
**Manual-First Default:** All core workflows (ideas, research vault, claim verification, scripts, storyboards, private video upload, platform metadata, ZIP handoff packages, manual publishing tracking, and manual/CSV analytics) operate with zero AI keys and zero social API credentials.

> **Out of Scope for v2.4:** Public multi-tenant SaaS, horizontal scale-out, PostgreSQL/Cloud SQL, GCS/remote object storage, Cloud Tasks, Redis, and Kubernetes. Selecting deferred cloud drivers (`PERSISTENCE_DRIVER=postgres`, `OBJECT_STORAGE_DRIVER=gcs`, `WORKER_DISPATCH_MODE=cloud_tasks`) fails closed at startup in production.

---

## 1. Prerequisites

1. **Host:** One Linux server, homelab host, or VPS with persistent disk storage (minimum 2 vCPU, 2 GB RAM, plus disk space for your uploaded videos and backups).
2. **Container Runtime (Recommended):** Docker Engine 24+ with Docker Compose v2 (`docker compose`), **or** Bun `1.4.4+` / Node.js `22+` for direct host execution.
3. **HTTPS Access:** An HTTPS reverse proxy (e.g., Caddy or Nginx + Let's Encrypt), Tailscale Serve (`https://...ts.net`), or Cloudflare Tunnel terminating TLS in front of Creator OS.
   - Creator OS enforces `https://` for `APP_URL` and sets `Secure` on session/CSRF cookies in production.
4. **Backup Destination:** A separate host directory, external drive, or off-host synced backup folder outside `DATA_DIR`.

---

## 2. Prepare Persistent Directories & Secrets

Create the host directories for persistent application state and backups:

```bash
mkdir -p /srv/creator-os/data /srv/creator-os/backups
# Match the non-root container user (UID/GID 1001) if using Docker:
sudo chown -R 1001:1001 /srv/creator-os/data
```

Copy the production environment template and lock its file permissions:

```bash
cp .env.production.example .env.production
chmod 600 .env.production
```

Generate strong random secrets (never reuse values across environments):

```bash
openssl rand -hex 32   # Use for SESSION_SECRET (64 hex chars)
openssl rand -hex 32   # Use for TOKEN_ENCRYPTION_KEYS["1"] (64 hex chars)
```

Edit `.env.production` and set at minimum:

```env
NODE_ENV="production"
PORT="8080"
APP_URL="https://creator.yourdomain.example"
TRUST_PROXY="1"

DATA_DIR="/app/.data"
PERSISTENCE_DRIVER="json"
OBJECT_STORAGE_DRIVER="local"
WORKER_DISPATCH_MODE="local"
LOCAL_WORKER_INTERVAL_MS="15000"
AUTO_RECOVER_FROM_VERIFIED_BACKUP="false"

REGISTRATION_MODE="disabled"
DEMO_ACCESS_ENABLED="false"

SESSION_SECRET="<paste-first-64-hex-char-secret>"
TOKEN_ENCRYPTION_KEYS='{"1":"<paste-second-64-hex-char-secret>"}'
SESSION_COOKIE_SAMESITE="lax"
ALLOWED_FRAME_ANCESTORS="'none'"

AI_PROVIDER_ENABLED="false"
AI_GLOBAL_KILL_SWITCH="true"
```

### Important Security Rules for `.env.production`
- Keep `REGISTRATION_MODE="disabled"` and `DEMO_ACCESS_ENABLED="false"` so unauthenticated visitors cannot register accounts or enter a demo workspace.
- Key versions in `TOKEN_ENCRYPTION_KEYS` must be positive integer strings (`"1"`, `"2"`, etc.).
- Set `TRUST_PROXY="1"` when behind one reverse proxy (Caddy/Nginx/Cloudflare Tunnel). Set `TRUST_PROXY="false"` if no reverse proxy sits in front of the container. Never set `TRUST_PROXY="true"` blindly.
- Do not set deprecated variables (`ALLOWED_ORIGINS`, `GCS_BUCKET`, `TOKEN_ENCRYPTION_ACTIVE_KEY_VERSION`, `TASK_DISPATCH_MODE`, `INTERNAL_WORKER_SECRET`) — production startup rejects them fail-closed.

---

## 3. Deploy with Docker Compose (Recommended)

Review `compose.prod.yaml`. By default it binds `127.0.0.1:8080:8080` so the container is only reachable through your local HTTPS reverse proxy (or Tailscale/Cloudflare tunnel), mounts a persistent volume to `/app/.data`, sets `stop_grace_period: 30s`, and configures a container readiness `healthcheck` against `/ready` (overriding the `Dockerfile` image's default liveness `HEALTHCHECK` on `/health`).

> **Liveness vs. Readiness:**
> - **Liveness (`/health` or `/healthz`):** Confirms the HTTP server process is responsive and returns application metadata (`status: "ok"`).
> - **Readiness (`/ready` or `/readyz`):** Confirms the JSON store, local object storage, and local background worker loop are initialized and ready to serve traffic (`ready: true`).

If you want to bind-mount `/srv/creator-os/data` instead of a named Docker volume, replace the `creator_os_data:/app/.data` line in `compose.prod.yaml` with `/srv/creator-os/data:/app/.data`.

Build and start the container:

```bash
docker compose -f compose.prod.yaml up -d --build
```

Confirm the container is healthy:

```bash
docker compose -f compose.prod.yaml ps
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/readyz
curl -fsS http://127.0.0.1:8080/api/v1/auth/config
```

Expected `/api/v1/auth/config` output:

```json
{"registrationEnabled":false,"demoEnabled":false,"deploymentMode":"PERSONAL_SINGLE_INSTANCE"}
```

---

## 4. Bootstrap the Single Owner Account

Because public registration is disabled in production, provision your single owner account once via the CLI bootstrap script.

### Inside Docker:

```bash
docker compose -f compose.prod.yaml exec \
  -e OWNER_EMAIL="you@yourdomain.example" \
  -e OWNER_PASSWORD="Use-A-Strong-Unique-Password-2026!" \
  -e OWNER_NAME="Your Name" \
  -e OWNER_WORKSPACE_NAME="Your Studio Name" \
  creator-os bun run scripts/bootstrap-owner.ts
```

### Direct Host Execution (without Docker):

```bash
DATA_DIR="/srv/creator-os/data" \
OWNER_EMAIL="you@yourdomain.example" \
OWNER_PASSWORD="Use-A-Strong-Unique-Password-2026!" \
OWNER_NAME="Your Name" \
OWNER_WORKSPACE_NAME="Your Studio Name" \
npm run bootstrap:owner
```

**Fail-Closed Behavior:** Re-running `bootstrap:owner` for an existing email refuses with `OWNER_ALREADY_EXISTS` and will not overwrite credentials.

---

## 5. Configure HTTPS Reverse Proxy

### Example: Caddy (`/etc/caddy/Caddyfile`)

```caddyfile
creator.yourdomain.example {
    reverse_proxy 127.0.0.1:8080 {
        header_up X-Forwarded-Proto {scheme}
        header_up X-Forwarded-Host {host}
    }
}
```

### Alternative: Private Tailscale Access (No Public Exposure)

```bash
tailscale serve --bg http://127.0.0.1:8080
```

Set `APP_URL="https://<your-machine>.<your-tailnet>.ts.net"` and `TRUST_PROXY="1"` in `.env.production`, then restart Creator OS.

After HTTPS is live, open `APP_URL` in your browser and confirm:
- Only the **Sign In** form is shown (no **Create Account** tab, no **Demo Workspace** button).
- Signing in with your bootstrapped owner account redirects to `/overview`.
- Browser DevTools shows `0` console errors and `0` CSP violations.
- AI Gateway and unconfigured Social Integrations show honest locked/not-configured states while manual workflows operate fully.

---

## 6. Windows Local Docker Desktop Deployment (PowerShell)

Use this section when running Creator OS `2.4.0-personal` on a **Windows desktop** with Docker Desktop (Linux containers / WSL 2 backend). All commands below use **PowerShell** and a persistent Docker named volume (`creator_os_data`) so Linux `chmod`/`chown`, Bash scripts, and `cron` are not required on the Windows host.

### 6.1 Verify Docker Desktop & Daemon Status

```powershell
Get-Command docker | Select-Object Source
docker --version
docker compose version
docker info --format "{{.ServerVersion}}"
```

If `docker` is missing or `docker info` fails, install/start **Docker Desktop for Windows** with the WSL 2 backend enabled before continuing.

### 6.2 Create `.env.production` Safely in PowerShell

```powershell
Copy-Item .env.production.example .env.production
```

Generate two independent 64-hex-character secrets using the .NET cryptographic RNG:

```powershell
function New-HexSecret {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  return ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}

"SESSION_SECRET=$(New-HexSecret)"
"TOKEN_ENCRYPTION_KEY_1=$(New-HexSecret)"
```

Edit `.env.production` and replace `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEYS={"1":"<paste-second-secret>"}`, and `APP_URL`.
- For HTTPS via Cloudflare Tunnel, Tailscale Serve, or local Caddy for Windows, set `APP_URL="https://creator.yourdomain.example"` and `TRUST_PROXY="1"`.
- For temporary localhost-only HTTP testing without a TLS proxy, set `APP_URL="http://127.0.0.1:8080"`, `TRUST_PROXY="false"`, and `ALLOW_HTTP_APP_URL_IN_PROD="true"`.

### 6.3 Start, Inspect Logs, Check Health & Stop

```powershell
# Build image and start container using persistent Docker named volume (creator_os_data)
docker compose -f compose.prod.yaml up -d --build

# Check container status and recent logs
docker compose -f compose.prod.yaml ps
docker compose -f compose.prod.yaml logs --tail=50 creator-os

# Verify health, readiness, and locked-down auth config on localhost:8080
Invoke-RestMethod -Uri http://127.0.0.1:8080/healthz
Invoke-RestMethod -Uri http://127.0.0.1:8080/readyz
Invoke-RestMethod -Uri http://127.0.0.1:8080/api/v1/auth/config

# Graceful stop (preserves creator_os_data volume; NEVER pass -v unless wiping data)
docker compose -f compose.prod.yaml stop
```

### 6.4 Bootstrap Owner Account on Windows

```powershell
docker compose -f compose.prod.yaml exec `
  -e OWNER_EMAIL="you@yourdomain.example" `
  -e OWNER_PASSWORD="Use-A-Strong-Unique-Password-2026!" `
  -e OWNER_NAME="Your Name" `
  -e OWNER_WORKSPACE_NAME="Your Studio Name" `
  creator-os bun run scripts/bootstrap-owner.ts
```

### 6.5 Windows Backup & Restore (`scripts/windows/*.ps1`)

Creator OS provides three PowerShell wrappers that reuse `scripts/backup.ts` and `scripts/restore.ts` inside the `creator-os:2.4-personal` container (UID/GID `1001:1001`, mounting `creator_os_data` at `/app/.data`):

- **Short Maintenance Interruption:** `Backup-CreatorOS.ps1` and `Restore-CreatorOS.ps1` temporarily stop the `creator-os` Compose service before reading/writing `creator_os_data` so `store.json` and `storage/` are never copied mid-write, then automatically restart the service in a `finally` block if it was running before.
- **Secrets Warning (`.env.production` & `TOKEN_ENCRYPTION_KEYS`):** Full-instance backups contain `store.json`, `storage/`, and `manifest.json` — they do **not** contain `.env.production`. Keep `SESSION_SECRET` and `TOKEN_ENCRYPTION_KEYS` backed up separately in a password manager or encrypted offline storage (never in ordinary backup folders or Git). Losing `TOKEN_ENCRYPTION_KEYS` makes previously encrypted social integration credentials unrecoverable.
- **External Backup Storage:** By default backups are stored at `%LOCALAPPDATA%\CreatorOS\backups` (outside the Git repository and Docker volume). Periodically copy verified backups to an external USB drive or encrypted off-host storage.

#### First Backup (and Retention)

```powershell
# Default: backs up to %LOCALAPPDATA%\CreatorOS\backups and retains 14 verified backups
.\scripts\windows\Backup-CreatorOS.ps1

# Custom destination and retention count:
.\scripts\windows\Backup-CreatorOS.ps1 -BackupRoot "D:\CreatorOS-Backups" -RetentionCount 14
```

#### Verify a Backup (Read-Only, Never Touches Live Volume)

```powershell
.\scripts\windows\Verify-CreatorOSBackup.ps1 -BackupPathOrName "creator-os-backup-<TIMESTAMP>"
```

#### Restore Preview & Recovery After Accidental Data Loss

```powershell
# 1. Preview what will be restored without modifying creator_os_data:
.\scripts\windows\Restore-CreatorOS.ps1 -BackupName "creator-os-backup-<TIMESTAMP>" -WhatIf

# 2. Restore (verifies SHA-256 manifest first, prompts for explicit "RESTORE" confirmation,
#    stops service, preserves a .pre-restore-* snapshot, restarts, and verifies /readyz):
.\scripts\windows\Restore-CreatorOS.ps1 -BackupName "creator-os-backup-<TIMESTAMP>"
```

#### Rollback, Retention & Storage Guarantees

- **Transactional Restore Rollback:** `scripts/restore.ts` snapshots the previous `store.json`, `storage/`, and `.store.initialized` into `.pre-restore-<TIMESTAMP>` before touching live paths, stages/fsyncs the initialization marker to a temporary file before atomic rename, and tracks rollback operations individually. If any commit step fails, newly installed partial data is removed, the original `store.json`, `storage/`, and `.store.initialized` are restored, `.pre-restore-*` is preserved, and the process lock is released (if rollback itself encounters an error, `RESTORE_ROLLBACK_INCOMPLETE` is thrown with the original cause and failed operations).
- **Recovering `.pre-restore-*` Manually (if ever needed):** After any restore, the prior state remains inside the volume at `/app/.data/.pre-restore-<TIMESTAMP>` (`store.json`, `storage/`, `.store.initialized`). Stop Creator OS (`docker compose -f compose.prod.yaml stop`), inspect or copy those files back into `/app/.data/` inside a helper container, and start Creator OS again.
- **Service Restart & Readiness:** `Backup-CreatorOS.ps1` and `Restore-CreatorOS.ps1` wrap `docker compose stop` and the backup/restore operation inside `try/finally`, only restart `creator-os` if it was running before the operation, and wait for `/readyz` (`ready: true`). Even if `docker compose stop` or backup/restore fails while the service was initially running, the wrapper still attempts to restart and reports both the primary error and the recovered service state (or prints `docker compose -f compose.prod.yaml up -d` if manual recovery is needed).
- **Retention Semantics:** `scripts/backup.ts` validates the newly created backup **and every existing backup candidate** with `verifyFullInstanceBackup()` before pruning older backups. Incomplete or corrupt candidates are preserved for investigation (reported in `invalidCandidates`) and never occupy valid retention slots; failed backups never prune existing backups, and at least `1` verified good backup is always preserved.
- **Symlink Restrictions:** `DATA_DIR/storage` and all media files inside it must be real directories/regular files. Symlinked storage roots, nested symlinks, and junctions resolving outside `DATA_DIR` are rejected fail-closed.

---

## 7. Direct Host Deployment (Linux Alternative to Docker)

If running directly on a Linux host without Docker:

```bash
bun install --frozen-lockfile
npm run build
set -a; source .env.production; set +a
DATA_DIR="/srv/creator-os/data" bun run server.ts
```

Run it under a process supervisor (e.g., `systemd`) configured with `KillSignal=SIGTERM` and `TimeoutStopSec=30` so Creator OS drains in-flight requests, stops the local worker loop, and removes `.creator-os.lock` cleanly on stop.

> **Single-Writer Lock:** Never point two live Creator OS processes at the same `DATA_DIR`. A second process will fail closed at startup with `DATA_DIR_LOCKED` to protect `store.json` from concurrent writes.

---

## 8. Backups & Verified Restore Procedures (Linux)

Full-instance backups capture `store.json`, all uploaded media files under `storage/`, and a SHA-256 `manifest.json`.

### Create a Verified Full Backup

```bash
./scripts/backup.sh \
  --data-dir /srv/creator-os/data \
  --backup-dir /srv/creator-os/backups \
  --retain 14
```

If using a named Docker volume, copy/mount the volume or execute inside a helper container that mounts both the data volume (read-only) and `/srv/creator-os/backups`.

Recommended daily cron job (03:15 local time):

```cron
15 3 * * * cd /srv/creator-os/app && ./scripts/backup.sh --data-dir /srv/creator-os/data --backup-dir /srv/creator-os/backups --retain 14 >> /var/log/creator-os-backup.log 2>&1
```

### Verify Backup Integrity Without Modifying Live Data

```bash
./scripts/restore.sh \
  --backup-dir /srv/creator-os/backups/creator-os-backup-<TIMESTAMP> \
  --verify-only
```

### Restore Procedure (Always Stop the Server First)

1. Stop Creator OS so no writes occur during restore:
   ```bash
   docker compose -f compose.prod.yaml stop
   ```
2. Test restore into a staging directory first (recommended):
   ```bash
   ./scripts/restore.sh \
     --backup-dir /srv/creator-os/backups/creator-os-backup-<TIMESTAMP> \
     --target-dir /tmp/creator-os-restore-check
   ```
3. Restore into the live `DATA_DIR` (the script automatically snapshots the existing directory before replacing it):
   ```bash
   ./scripts/restore.sh \
     --backup-dir /srv/creator-os/backups/creator-os-backup-<TIMESTAMP> \
     --target-dir /srv/creator-os/data
   ```
4. Ensure ownership (`chown -R 1001:1001 /srv/creator-os/data` for Docker) and start Creator OS:
   ```bash
   docker compose -f compose.prod.yaml up -d
   curl -fsS http://127.0.0.1:8080/readyz
   ```

---

## 9. Safe Upgrades & Rollback

1. Take a fresh backup before upgrading (`./scripts/backup.sh ...`).
2. Pull the new revision and rebuild:
   ```bash
   docker compose -f compose.prod.yaml up -d --build
   ```
3. Verify `/healthz` and `/readyz` return HTTP `200` and `"ready": true`.
4. If an upgrade fails, stop the container, check out the previous Git tag/commit, restore the pre-upgrade backup if schema changed, and restart.

---

## 10. Rotating Token Encryption Keys

To rotate AES-256-GCM keys without breaking existing encrypted social tokens:

1. Generate a new 64-hex-char key (`openssl rand -hex 32`).
2. Add it as the next integer version in `.env.production` while keeping the previous key:
   ```env
   TOKEN_ENCRYPTION_KEYS='{"1":"<old-key>","2":"<new-key>"}'
   ```
3. Restart Creator OS. New tokens encrypt with version `2`, while existing version `1` tokens continue decrypting seamlessly.
4. Once all connections have been re-encrypted (via key rotation or reconnect), you may retire version `1`.

---

## 11. Optional Integrations (Disabled by Default)

Creator OS does not require any external API credentials to run. Whenever you decide to enable optional integrations later:

- **YouTube Data API v3 / Analytics:** Set `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET`, register `${APP_URL}/auth/callback/youtube` in Google Cloud Console, and restart.
- **Instagram Graph API (Professional accounts only):** Set `META_APP_ID`, `META_APP_SECRET`, and `META_GRAPH_API_VERSION="v22.0"`, register `${APP_URL}/auth/callback/instagram`, and restart.
- **TikTok Login Kit & Content Posting API:** Set `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET`, register `${APP_URL}/auth/callback/tiktok`, keep `TIKTOK_APP_AUDITED="false"` until TikTok approves your app audit, and restart.
- **Server-Side AI Provider:** Only when desired, set `AI_PROVIDER_ENABLED="true"`, `AI_GLOBAL_KILL_SWITCH="false"`, `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, and `AI_BASE_URL` (if required). Workspace-level AI kill switches remain independently enforceable from **Settings**.
