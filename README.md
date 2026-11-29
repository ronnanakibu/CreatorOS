# Creator OS — v2.2 Production Release Candidate

**Status:** `Production Candidate — External Setup Pending`

Creator OS is a web-first editorial operating system for faceless knowledge-explained creators managing **YouTube Shorts**, **Instagram Reels**, and **TikTok** from a single workspace.

## What Works Immediately (Zero External Keys Required)
- **Manual-First Production Pipeline**: Ideas Inbox, Citation-backed Research Vault, 8-Beat Script Editor with version snapshots, Storyboard timing cards, Private Video/Cover Asset Library with signed playback URLs, Platform-Specific Metadata Variants (`Manual` and locked `AI-assisted` side-by-side without silent overwrites), Publishing Queue, Weekly/Monthly Calendar, and downloadable **Manual Upload Handoff ZIP** packages.
- **Durable Authentication & Multi-Role Collaboration**: Persistent HttpOnly cookie sessions that survive browser reload and server restart, CSRF origin/token protection, scrypt password hashing, 5-role workspace RBAC (`OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`), collaborator invitations, usage quotas, and workspace backup/restore exports.
- **Analytics & Deterministic Intelligence**: Dual raw + normalized cross-platform metrics store with CSV/JSON **Manual Import** (`MANUAL_IMPORT` provenance), SVG trend chart, and deterministic evidence-based insights (never fabricated metrics or speculative causal claims) with one-click follow-up idea creation.
- **Channel Identity & Connected Accounts**: Per-platform brand pillar/style profile editor and official OAuth 2.0 integration readiness UI for YouTube Shorts, Instagram Professional Reels, and TikTok.
- **Editorial Polish & Accessibility**: Dark obsidian default + high-contrast Light theme toggle, EN/ID interface language toggle, responsive desktop/tablet/mobile layouts (`1440px`, `1024px`, `390px`, `360px`), and isolated `DEMO` workspace sandbox.

## Architecture & Operating Modes
Creator OS maintains **three independent operating mode axes**:
1. **Content Assistance**: `Manual` (default, active) vs. `AI API/Gateway` (locked `NOT_CONFIGURED` until server-side provider env vars + owner workspace toggle are enabled; workspace kill switch supported).
2. **Media Intake**: `Manual Upload` (private server-side asset storage with signed short-lived playback/download URLs).
3. **Publishing Delivery** (per destination): `Manual Upload` (default, always available) vs. `Official API` (unlocked per platform only after server OAuth secrets, account connection, and capability verification pass).

## Quick Start (Local Development)
```bash
npm install
npm run dev       # Express + Vite middleware on http://localhost:3000
npm test          # Runs 16 unit, integration, and v2.2 production-readiness tests
npm run lint      # TypeScript strict type-check (tsc --noEmit)
npm run build     # Production Vite bundle into dist/
```

## Production Deployment (Cloud Run / Docker)
A production `Dockerfile` is included at the repository root. Configure required server secrets (`SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, `APP_URL`, plus optional YouTube/Meta/TikTok OAuth credentials) before enabling official platform publishing. See [`docs/DEPLOYMENT_RUNBOOK.md`](docs/DEPLOYMENT_RUNBOOK.md) and [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md).

## Key Documentation
- [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) — Current release status, verified test/QA evidence, and remaining external setup items
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture, data store, job queue, and adapter boundaries
- [`docs/SECURITY.md`](docs/SECURITY.md) — Session durability, CSRF, RBAC, AES-256-GCM token encryption, rate limiting, and secret hygiene
- [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) — Official YouTube, Instagram Professional, and TikTok OAuth setup, scopes, and capability matrix
- [`docs/DATA_MIGRATION.md`](docs/DATA_MIGRATION.md) — Idempotent v1→v2 schema migration, backups, and quarantine handling
- [`docs/OPERATING_MODES_MATRIX.md`](docs/OPERATING_MODES_MATRIX.md) — Exact behavior of Manual vs. AI and Manual Upload vs. Official API modes
- [`docs/REQUIREMENTS_TRACEABILITY.md`](docs/REQUIREMENTS_TRACEABILITY.md) — Requirement-by-requirement verification trace
- [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) — Honest constraints and external platform prerequisites
