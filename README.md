# Creator OS — v2.3 Production Remediation Release Candidate

**Status:** `PRODUCTION_CANDIDATE — EXTERNAL SETUP PENDING`

Creator OS is a web-first editorial operating system for faceless knowledge-explained creators managing **YouTube Shorts**, **Instagram Reels**, and **TikTok** from a single workspace.

## What Works Immediately (Zero External Keys Required)
- **Manual-First Production Pipeline**: Ideas Inbox, Citation-backed Research Vault, 8-Beat Script Editor with version snapshots, Storyboard timing cards, Private Video/Cover Asset Library with async magic-byte container validation & signed playback URLs, Platform-Specific Metadata Variants (`Manual` and locked `AI-assisted` side-by-side without silent overwrites), Publishing Queue, Weekly/Monthly Calendar, and downloadable **Manual Upload Handoff ZIP** packages.
- **Hardened Authentication, CSRF & 5-Role RBAC**: Persistent HttpOnly cookie sessions that survive browser reload and server restart, per-session double-submit `X-CSRF-Token` validation (`creator_os_csrf` cookie, zero `X-Requested-With` bypass), async `scrypt` password hashing, strict 5-role workspace RBAC (`OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`) with privilege-escalation/last-owner guards and Owner-only Ownership Transfer, single-use hashed collaborator invitation links/tokens with explicit acceptance, atomic usage quotas, and **tenant-scoped workspace backup/restore** (plus full owner-confirmed workspace deletion with tombstones).
- **Analytics & Deterministic Intelligence**: Dual raw + normalized cross-platform metrics store with RFC 4180 CSV & JSON **Manual Import** (`MANUAL_IMPORT` provenance), cumulative metric anti-double-counting, SVG trend chart, and deterministic evidence-based insights (never fabricated metrics or speculative causal claims).
- **Official Social Integrations & Async Worker Architecture**: Centralized Meta Graph API (`v22.0`), YouTube resumable streaming upload, Instagram Reels container `status_code` polling + real `permalink` retrieval, TikTok Direct Post (`video.publish`) vs Inbox Upload (`video.upload`) capability separation & chunk planner, non-blocking `202 Accepted` async job execution (`Cloud Tasks` + local worker with leases, `Retry-After` backoff, cancellation, and DLQ replay), and honest comment sync/reply status.
- **Production Persistence & Container Readiness**: Relational PostgreSQL schema (`migrations/0001_initial_schema.sql`), `FOR UPDATE SKIP LOCKED` job claiming, `PostgresRateLimitStore`, JSON→PostgreSQL migration tool, GCS private object storage adapter (V4 signed URLs), versioned AES-256-GCM token encryption keyring, fail-closed production startup validation, non-root `Dockerfile`, `.dockerignore`, and GitHub Actions CI.
- **Editorial Polish & Isolated Demo Sandbox**: Dark obsidian default + high-contrast Light theme toggle, EN/ID locale toggle, responsive desktop/mobile layouts, and an isolated `DEMO` workspace featuring a genuine playable 180×320 H.264 MP4 fixture.

## Architecture & Operating Modes
Creator OS maintains **three independent operating mode axes**:
1. **Content Assistance**: `Manual` (default, active) vs. `AI API/Gateway` (locked `NOT_CONFIGURED` until server-side provider env vars + owner workspace opt-in are enabled; wraps user text in `<UNTRUSTED_USER_CONTENT>` and validates output with Zod).
2. **Media Intake**: `Manual Upload` (private local or GCS storage with async magic-byte validation and short-lived signed playback/download URLs).
3. **Publishing Delivery** (per destination): `Manual Upload` (default, always available) vs. `Official API` (unlocked per platform only after server OAuth secrets, account connection, capability verification, and metadata approval preflight pass).

## Quick Start (Local Development)
```bash
npm install
npm run dev        # Express + Vite middleware on http://localhost:3000
npm run typecheck  # TypeScript strict type-check (tsc --noEmit)
npm test           # Runs 24 unit, integration, v2.2 & v2.3 remediation tests
npm run build      # Production Vite bundle into dist/
```

## Production Deployment (Cloud Run / Docker)
A non-root multi-stage `Dockerfile` (`PORT=8080`, `DATA_DIR=/app/.data`, `HEALTHCHECK` on `/health`) and `.github/workflows/ci.yml` are included. In production (`NODE_ENV=production`), startup fails closed unless strong `SESSION_SECRET`, versioned `TOKEN_ENCRYPTION_KEYS`, `APP_URL`, and explicit `ALLOWED_ORIGINS` are configured. See [`docs/DEPLOYMENT_RUNBOOK.md`](docs/DEPLOYMENT_RUNBOOK.md) and [`docs/PRODUCTION_REMEDIATION_REPORT.md`](docs/PRODUCTION_REMEDIATION_REPORT.md).

## Key Documentation
- [`docs/PRODUCTION_REMEDIATION_REPORT.md`](docs/PRODUCTION_REMEDIATION_REPORT.md) — Complete v2.3 finding-by-finding acceptance matrix & external setup prerequisites
- [`docs/VERIFICATION_EVIDENCE.md`](docs/VERIFICATION_EVIDENCE.md) — Exact commands, test counts, live Chromium QA telemetry, and honest unprovisioned boundaries
- [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) — Current v2.3 release classification and milestone summary
- [`docs/SECURITY.md`](docs/SECURITY.md) — CSRF, RBAC, versioned AES-256-GCM keyring, log redaction, fail-closed config, and rate limiting
- [`docs/DEPLOYMENT_RUNBOOK.md`](docs/DEPLOYMENT_RUNBOOK.md) — Cloud Run, Cloud SQL PostgreSQL, GCS, Cloud Tasks, and Secret Manager operations
- [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) — Official YouTube, Instagram Professional (`v22.0`), and TikTok OAuth callback URIs, scopes, and capability matrix
- [`docs/DATA_MIGRATION.md`](docs/DATA_MIGRATION.md) — Schema v3 migration, corrupt-store quarantine, tenant-scoped backups, and JSON→PostgreSQL migration
- [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) — Honest constraints and external platform prerequisites
