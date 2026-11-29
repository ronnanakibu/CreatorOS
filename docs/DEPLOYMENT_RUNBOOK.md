# Creator OS — Deployment & Operations Runbook (v2.2)

## 1. Runtime Topology
Creator OS runs as a single Node.js (`tsx server.ts`) HTTP service serving both:
- The versioned REST API (`/api/v1/*`, `/health`, `/api/v1/ready`, `/auth/callback/:platform`)
- The compiled React SPA (`dist/` in production; Vite dev middleware in development)

## 2. Environment Variables (`.env.example`)
Set the following environment variables as **server-side secrets** (for example via Google Secret Manager on Cloud Run). Never expose them with a `VITE_` prefix.

### Core Security & Runtime (Required for Production)
| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Set to `production` in deployed environments (`Secure` cookies enabled, static `dist/` served). |
| `PORT` | HTTP listen port (default `3000`; Cloud Run injects `PORT`). |
| `APP_URL` | Exact external HTTPS base URL (e.g. `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app`). Used to derive OAuth callback URIs. |
| `SESSION_SECRET` | High-entropy 32+ byte secret for HMAC signing of media URLs and session protections. |
| `TOKEN_ENCRYPTION_KEY` | 32-byte key (base64 or 64-char hex) for AES-256-GCM encryption of OAuth tokens at rest. |
| `DATA_DIR` | Optional persistent volume mount path for `.data/` (`store.json`, `uploads/`, `backups/`). |

### Official Social Platform OAuth (Optional — Unlock Official API Mode)
| Platform | Variables |
| --- | --- |
| YouTube Shorts | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` |
| Instagram Reels (Professional) | `META_APP_ID`, `META_APP_SECRET` |
| TikTok | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_APP_AUDITED` (`false` until TikTok audit approval) |

### Optional AI Provider Boundary (Disabled by Default)
| Variable | Purpose |
| --- | --- |
| `AI_PROVIDER_TYPE` | `none` (default) or future configured provider identifier. |
| `AI_PROVIDER_API_KEY` | Server-side provider key. Leaving empty keeps AI mode strictly `NOT_CONFIGURED`. |
| `AI_PROVIDER_MODEL` | Explicit model identifier when configured. |

## 3. Cloud Run Container Build & Deploy
A production `Dockerfile` is included at the repository root:
```bash
# Build container image
docker build -t creator-os:v2.2 .

# Run locally to verify production image
docker run --rm -p 3000:3000 \
  -e NODE_ENV=production \
  -e APP_URL="https://your-service-url" \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e TOKEN_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  creator-os:v2.2
```

For Google Cloud Run deployment:
1. Build and push the image to Artifact Registry (`gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT/REPO/creator-os:v2.2`).
2. Mount a persistent Cloud Storage FUSE volume or Filestore volume at `/app/.data` (or configure `DATA_DIR`) if using file-backed persistence across scale-to-zero restarts.
3. Inject `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, and any OAuth secrets via Secret Manager (`--set-secrets`).
4. Configure startup/liveness probes against `/health` and `/api/v1/ready`.

## 4. Health & Readiness Checks
- `GET /health`: Returns `200 OK` with process uptime and service status.
- `GET /api/v1/ready`: Verifies storage readability, schema version (`2`), active job queue runner state, and returns `{ ready: true, schemaVersion: 2, ... }`.

## 5. Backups, Restore & Incident Recovery
- **Automated Pre-Migration Snapshot**: Whenever a v1→v2 schema migration executes, a full backup is written to `.data/backups/`.
- **On-Demand Workspace Backup**: Workspace `OWNER` can download a JSON workspace backup snapshot from **Settings → Workspace, Sessions & Backups** (`GET /api/v1/workspaces/:workspaceId/backup`) or trigger a server-side snapshot (`POST /api/v1/workspaces/:workspaceId/backup`).
- **Restore**: `POST /api/v1/workspaces/:workspaceId/restore` validates snapshot integrity and restores workspace records without leaking cross-workspace data.
- **Dead-Letter Jobs**: Failed background jobs transition to `DEAD_LETTER` after exponential backoff retries and can be inspected and manually retried from the Publishing & Jobs queue.
