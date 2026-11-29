# Creator OS — v2.4 Personal Single-Instance Production Release (`2.4.0-personal`)

**Status:** `PERSONAL_PRODUCTION_CANDIDATE` (Docker build & live container runtime verification pending on target Docker host)

Creator OS is a web-first editorial operating system for faceless knowledge-explained creators managing **YouTube Shorts**, **Instagram Reels**, and **TikTok** from a single private workspace.

## What Works Immediately (Zero External Keys Required)
- **Manual-First Production Pipeline**: Ideas Inbox, Citation-backed Research Vault, 8-Beat Script Editor with version snapshots, Storyboard timing cards, Private Video/Cover Asset Library with async magic-byte container validation & signed playback URLs, Platform-Specific Metadata Variants (`Manual` and locked `AI-assisted` side-by-side without silent overwrites), Publishing Queue, Weekly/Monthly Calendar, and downloadable **Manual Upload Handoff ZIP** packages.
- **Private Single-Owner Security, CSRF & RBAC**: Persistent HttpOnly cookie sessions, per-session double-submit `X-CSRF-Token` validation (`creator_os_csrf` cookie, zero `X-Requested-With` bypass), async `scrypt` password hashing, strict 5-role workspace RBAC (`OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`), public registration and demo access disabled by default in production (`REGISTRATION_MODE=disabled`, `DEMO_ACCESS_ENABLED=false`), CLI owner bootstrap (`npm run bootstrap:owner`), versioned AES-256-GCM token encryption keyring (`TOKEN_ENCRYPTION_KEYS`), and tenant-scoped workspace backup/restore.
- **Durable Single-Instance Persistence**: Atomic JSON store (`PERSISTENCE_DRIVER=json`) with `.creator-os.lock` single-writer lockfile, `.store.initialized` missing-store fail-closed guard, local private media storage (`OBJECT_STORAGE_DRIVER=local`), guarded in-process local background worker (`WORKER_DISPATCH_MODE=local`), and SHA-256 verified full-instance backup/restore (`scripts/backup.ts` / `scripts/restore.ts`).
- **Analytics & Deterministic Intelligence**: Dual raw + normalized cross-platform metrics store with RFC 4180 CSV & JSON **Manual Import** (`MANUAL_IMPORT` provenance), cumulative metric anti-double-counting, SVG trend chart, and deterministic evidence-based insights.
- **Optional Official Social Integrations & AI Boundary**: YouTube Data API v3, Instagram Graph API (`v22.0`), TikTok Login Kit / Content Posting API, and server-side AI Gateway (`AI_PROVIDER_ENABLED=false`, `AI_GLOBAL_KILL_SWITCH=true` by default) remain cleanly locked until explicitly configured.
- **Editorial Polish & Isolated Dev Demo**: Dark obsidian default + high-contrast Light theme toggle, EN/ID locale toggle, responsive desktop/mobile layouts, and an isolated `DEMO` workspace (enabled in development, disabled in production).

## Architecture & Operating Modes
Creator OS `2.4.0-personal` is scoped to a **private, single-owner, single-instance deployment** (`PERSISTENCE_DRIVER=json`, `OBJECT_STORAGE_DRIVER=local`, `WORKER_DISPATCH_MODE=local`) on one host with a durable `DATA_DIR` volume. Multi-tenant SaaS, PostgreSQL/Cloud SQL, GCS, and Cloud Tasks are explicitly deferred and fail closed if selected in production.

## Quick Start (Local Development)
```bash
bun install --frozen-lockfile
npm run dev        # Express + Vite middleware on http://localhost:3000
npm run typecheck  # TypeScript strict type-check (tsc --noEmit)
npm run lint       # Oxlint zero-warning check
npm test           # Unit, integration, v2.2, v2.3 & v2.4 personal production tests
npm run build      # Production Vite bundle into dist/
```

## Personal Production Deployment (Docker / Compose)
A non-root multi-stage `Dockerfile` (UID/GID `1001`, `PORT=8080`, `DATA_DIR=/app/.data`, `HEALTHCHECK` on `/health`) and `compose.prod.yaml` (`127.0.0.1:8080:8080`, `creator_os_data:/app/.data`) are included.

1. Copy `.env.production.example` to `.env.production` and set strong 64-hex-char `SESSION_SECRET` and `TOKEN_ENCRYPTION_KEYS` plus your HTTPS `APP_URL`.
2. Start with `docker compose -f compose.prod.yaml up -d --build`.
3. Verify `http://127.0.0.1:8080/healthz`, `http://127.0.0.1:8080/readyz`, and bootstrap your single owner account.
4. On Windows Docker Desktop, use `scripts/windows/Backup-CreatorOS.ps1`, `Verify-CreatorOSBackup.ps1`, and `Restore-CreatorOS.ps1` for safe backups (verified before pruning, rejecting symlinked `storage/`) and transactional restores with `.pre-restore-*` rollback & `/readyz` checks (keep `TOKEN_ENCRYPTION_KEYS` backed up separately in a password manager).

See [`docs/PERSONAL_PRODUCTION_DEPLOYMENT.md`](docs/PERSONAL_PRODUCTION_DEPLOYMENT.md) for full Linux and **Windows Docker Desktop** instructions.

## Key Documentation
- [`docs/PERSONAL_PRODUCTION_DEPLOYMENT.md`](docs/PERSONAL_PRODUCTION_DEPLOYMENT.md) — Personal single-instance production deployment runbook (Linux & Windows Docker Desktop)
- [`docs/PERSONAL_PRODUCTION_VERIFICATION.md`](docs/PERSONAL_PRODUCTION_VERIFICATION.md) — v2.4 verification evidence, readiness verdict, and Docker host checklist
- [`docs/DOCKER_BUILD_REMEDIATION_REPORT.md`](docs/DOCKER_BUILD_REMEDIATION_REPORT.md) — v2.4 Docker build, env template, port alignment, and Windows compatibility remediation report
- [`docs/SECURITY.md`](docs/SECURITY.md) — CSRF, RBAC, versioned AES-256-GCM keyring, log redaction, fail-closed config, and rate limiting
- [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) — Official YouTube, Instagram Professional (`v22.0`), and TikTok OAuth callback URIs, scopes, and capability matrix
- [`docs/DATA_MIGRATION.md`](docs/DATA_MIGRATION.md) — Schema v3 migration, corrupt-store quarantine, and tenant-scoped backups
- [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) — Honest constraints and external platform prerequisites
