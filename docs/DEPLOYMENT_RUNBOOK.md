# Creator OS — Deployment & Operations Runbook (v2.3)

## 1. Runtime Topology
Creator OS runs as a containerized Node/Bun TypeScript HTTP service (`server.ts`) serving:
- Versioned REST API (`/api/v1/*`), health probes (`/health`, `/ready`), internal worker endpoints (`/api/v1/internal/worker/execute`, `/api/v1/internal/worker/tick`), and OAuth callbacks (`/auth/callback/:platform`)
- Compiled React SPA (`dist/` in production; Vite dev middleware in development) via Express 4 safe regex fallback (`SPA_FALLBACK_REGEX`)

## 2. Environment Variables (`.env.example`)
Configure all secrets via Google Secret Manager or platform secret injection. Never prefix server secrets with `VITE_`. In production (`NODE_ENV=production`), `validateProductionConfig()` fails closed on startup if required security settings are missing or weak.

### Core Security & Runtime (Required in Production)
| Variable | Purpose |
| :--- | :--- |
| `NODE_ENV` | Set to `production` (`Secure` cookies, strict production config checks, static `dist/` serving). |
| `PORT` | HTTP listen port (`8080` in `Dockerfile` / Cloud Run; `3000` in local dev). |
| `APP_URL` | Exact external HTTPS base URL (`https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app` or custom domain). |
| `ALLOWED_ORIGINS` | Comma-separated exact CORS origin allowlist (no wildcard `*` in production). |
| `SESSION_SECRET` | High-entropy 32+ byte secret for HMAC signing of signed asset URLs and session protections. |
| `TOKEN_ENCRYPTION_KEYS` | Versioned JSON keyring for AES-256-GCM OAuth token encryption, e.g. `{"1":"<32-byte-secret>","2":"<new-32-byte-secret>"}`. |
| `TOKEN_ENCRYPTION_ACTIVE_KEY_VERSION` | Active numeric key version (e.g. `2`). Older tokens decrypt seamlessly and can be rotated via `reencryptSecretToken`. |
| `DATA_DIR` | Canonical local data directory (default `.data`; `STORAGE_DIR` is deprecated with warning). |

### Production Persistence, Storage & Async Dispatch (Recommended for Multi-Instance Cloud Run)
| Variable | Purpose |
| :--- | :--- |
| `PERSISTENCE_DRIVER` | `json` (local single-instance default) or `postgres` (Cloud SQL PostgreSQL). |
| `DATABASE_URL` | PostgreSQL connection string (required when `PERSISTENCE_DRIVER=postgres`). |
| `OBJECT_STORAGE_DRIVER` | `local` (default) or `gcs` (private Google Cloud Storage bucket). |
| `GCS_BUCKET` | Private GCS bucket name for media uploads and V4 signed download URLs. |
| `TASK_DISPATCH_MODE` | `local` (in-process async worker) or `cloud_tasks` (Google Cloud Tasks). |
| `CLOUD_TASKS_QUEUE` / `CLOUD_TASKS_LOCATION` / `GCP_PROJECT_ID` | Cloud Tasks dispatch target for `/api/v1/internal/worker/execute`. |
| `INTERNAL_WORKER_SECRET` | Shared secret or Cloud Tasks OIDC audience protecting `/api/v1/internal/worker/*`. |

### Official Social Platform OAuth (Optional — Unlock Official API Mode)
| Platform | Variables |
| :--- | :--- |
| YouTube Shorts | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` |
| Instagram Reels (Professional) | `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION` (default `v22.0`) |
| TikTok | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_APP_AUDITED` (`false` until TikTok audit passes) |

### Registered OAuth Callback URLs
- Development (`ais-dev`):
  - `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/youtube`
  - `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/instagram`
  - `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/tiktok`
- Shared/Preview (`ais-pre`):
  - `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/youtube`
  - `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/instagram`
  - `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/tiktok`

## 3. Container Build & Cloud Run Deployment
The root `Dockerfile` uses non-root `oven/bun:1-slim` (`appuser`), frozen lockfile installation (`bun install --frozen-lockfile`), exposes `PORT=8080`, copies `migrations/`, and defines a `HEALTHCHECK` against `/health`.

```bash
docker build -t creator-os:v2.3 .
docker run --rm -p 8080:8080 \
  -e NODE_ENV=production \
  -e PORT=8080 \
  -e APP_URL="https://your-service-url" \
  -e ALLOWED_ORIGINS="https://your-service-url" \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e TOKEN_ENCRYPTION_KEYS='{"1":"'"$(openssl rand -hex 32)"'"}' \
  -e TOKEN_ENCRYPTION_ACTIVE_KEY_VERSION=1 \
  creator-os:v2.3
```

## 4. Health, Readiness, Backups & Incident Recovery
- `GET /health`: Lightweight liveness probe (`200 OK`).
- `GET /ready`: Readiness probe verifying store/DB availability, schema version (`3`), and active persistence/storage drivers.
- **Corrupt Store Quarantine (`DATA-02`)**: Corrupt `store.json` fails closed (`StoreCorruptionError`) and writes both a raw quarantine copy and a `.report.json` under `$DATA_DIR/quarantine/`.
- **Tenant-Scoped Backups (`DATA-01`)**: `OWNER` can create, list, download, and restore single-workspace backups under **Settings → Workspace, Sessions & Backups** without impacting other tenants.
- **PostgreSQL Migration (`DATA-03`)**: Apply `migrations/0001_initial_schema.sql` and run `server/persistence/jsonToPostgresMigration.ts` (dry-run supported) when migrating from local JSON to Cloud SQL.
- **Dead-Letter Queue (`JOB-01`)**: Failed background jobs can be inspected, cancelled (`POST /jobs/:jobId/cancel`), or replayed from `DEAD_LETTER` (`POST /jobs/:jobId/replay`).
