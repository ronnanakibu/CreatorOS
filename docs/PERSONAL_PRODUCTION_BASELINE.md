# Creator OS — Personal Production Baseline Fingerprint (v2.4)

**Fingerprinted At (UTC):** 2026-11-29  
**Target Release:** Private, single-owner, single-instance production deployment on a host with a durable mounted filesystem (`DATA_DIR`).

---

## 1. Source Control & Workspace Snapshot

| Check | Observed Value |
|---|---|
| Active working directory | `/app/applet` |
| Git metadata (`.git`) | **Not present** (`git status` returned `fatal: not a git repository (or any of the parent directories): .git`). No commit SHA is fabricated. |
| Active snapshot identity | **v2.3 workspace** (matches the workspace audited in `docs/FINAL_VERIFICATION_REPORT_v2.3.md`, **NOT** the older public GitHub `main` v2.2 commit `c73eb1510581ff25e5b542a310893f084ec84653`). |
| Installed runtimes | `node v22.23.5`, `npm 10.9.9`, `bun 1.4.4` |
| Missing host tools in sandbox | `docker`, `psql`, `pg_isready` (not installed in container) |
| Existing local data directory | `.data/` exists (`store.json` 41,669 bytes, `backups/`, `storage/`, `workspace-backups/`). Preserved untouched throughout remediation. |

## 2. Concrete File Fingerprint (Pre-v2.4 Remediation)

| Category | Verified Active Files | Notes |
|---|---|---|
| Package & Lockfile | `package.json`, `bun.lock` (82,700 bytes) | No `package-lock.json`, `pnpm-lock.yaml`, or `yarn.lock`. `bun audit` showed 1 moderate vulnerability: `minimatch@10.2.6` (`archiver > readdir-glob > minimatch`, `GHSA-g3hv-75wg-m249`). `"lint"` script was `"tsc --noEmit"` (no ESLint). |
| Server Entry & Routes | `server.ts`, `server/routes/api.ts`, `server/routes/v22Routes.ts`, `server/validation/schemas.ts` | Express 4.21.2 with `SPA_FALLBACK_REGEX`, `/health`, `/ready`, `/api/v1/*`, `/auth/callback/*`. |
| Auth, Crypto & RBAC | `server/auth/security.ts`, `server/auth/crypto.ts`, `server/auth/rbac.ts`, `server/middleware/security.ts` | Per-session cryptographic `X-CSRF-Token`, exact CORS (removed `.run.app` suffix), versioned AES-256-GCM keyring, log redaction. Identified gaps: dynamic `x-forwarded-host` origin inclusion, rate-limiter fail-open on store error, CSP `script-src 'unsafe-inline'`, OAuth callback not session-bound, peer-ADMIN removal allowed, public registration/demo enabled in production. |
| Persistence & Media | `server/store/repository.ts`, `server/store/migration.ts`, `server/store/workspaceBackup.ts`, `server/services/storage.ts`, `server/services/objectStorage.ts` | Local JSON store (`store.json`) with corrupt-store quarantine (`StoreCorruptionError`) and atomic rename writes. Identified gaps: no in-process write serialization lock, no fsync before rename, no single-process lockfile, no missing-after-initialized guard, no symlink realpath confinement, ZIP export silently omits missing media, workspace backup does not copy media binaries. |
| Background Workers & Social/AI | `server/services/workerEngine.ts`, `server/services/jobQueue.ts`, `server/services/taskDispatcher.ts`, `server/services/socialAdapters.ts`, `server/services/socialCapabilities.ts`, `server/services/analyticsService.ts`, `server/services/aiBoundary.ts` | Local worker & job queue helpers present; no guarded periodic local worker loop on server boot; AI env var aliases mismatched `.env.example`; workspace AI kill switch bypassed on project/variant mode toggles; Instagram analytics skipped `/{mediaId}/insights`. |
| Deferred Cloud-Only Modules | `server/persistence/postgresStore.ts`, `server/persistence/jsonToPostgresMigration.ts`, `migrations/0001_initial_schema.sql`, `GcsObjectStorage`, `CloudTasksDispatcher` | Present in repository from v2.3, but incomplete for multi-instance Cloud Run (PostgreSQL runtime not wired, migrator dropped 9/26 collections, GCS missing from stream/ZIP/publish/backup, Cloud Tasks missing OIDC JWT verification). |
| Tests & CI | `server/services/domainLogic.test.ts`, `server/api.integration.test.ts`, `server/v22.production.test.ts`, `server/v23.remediation.test.ts`, `.github/workflows/ci.yml` | Baseline: 24/24 tests passed locally; contained vacuous assertion at `v23.remediation.test.ts:483` (`'analytics_read'` vs `'accountInsights'`) and stripped `caption` fields. |
| Packaging & Docs | `Dockerfile`, `.dockerignore`, `.env.example`, `docs/FINAL_VERIFICATION_REPORT_v2.3.md`, `docs/DEPLOYMENT_RUNBOOK.md` | No `compose.prod.yaml`, no `.env.production.example`, no owner bootstrap script, no full backup/restore CLI scripts. |

## 3. Reconciliation of v2.3 Findings for Personal Single-Instance Production (v2.4)

| v2.3 Finding | v2.4 Disposition | Rationale |
|---|---|---|
| **P1-01** — PostgreSQL not wired into runtime | **Deferred (Fail-Closed)** | Personal single-owner deployment runs strictly **one instance / one process / one writer** on a durable mounted volume (`DATA_DIR`). Startup now **fails closed** if `PERSISTENCE_DRIVER=postgres` is selected accidentally. |
| **P1-02** — JSON→PostgreSQL migration drops 9 collections | **Deferred (Fail-Closed + Fixed Verification)** | Migration utility is blocked by default in personal mode and its verification loop is fixed to evaluate all `Object.keys(sourceCounts)` so it can never falsely return `verifiedMatch: true`. |
| **P1-03** — GCS breaks stream/ZIP/publish/backup | **Deferred (Fail-Closed)** | Local private media storage on the mounted `DATA_DIR` volume is enforced. Startup **fails closed** if `OBJECT_STORAGE_DRIVER=gcs` is selected in personal production mode. |
| **P1-04** — Cloud Tasks OIDC auth & retry re-dispatch | **Deferred (Fail-Closed)** | In-process guarded local worker with restart recovery and retry scheduling is used. Startup **fails closed** if `WORKER_DISPATCH_MODE=cloud_tasks` is selected. |
| **P1-05** — Env/config/docs mismatch | **Fixed in v2.4** | Canonical configuration schema, `.env.production.example`, `.env.example`, `Dockerfile`, `compose.prod.yaml`, and `docs/PERSONAL_PRODUCTION_DEPLOYMENT.md` unified. |
| **P2-01** — Cross-workspace FKs & peer-ADMIN RBAC | **Fixed in v2.4** | Server-side workspace ownership enforced on every foreign key; `ADMIN` blocked from demoting/removing peer `ADMIN`s or themselves. |
| **P2-02** — Workspace AI kill switch bypass | **Fixed in v2.4** | Global & workspace AI kill switches enforced on every AI status, mode-toggle, and invocation path; global kill switch defaults to `true` in production. |
| **P2-03** — Security hardening (proxy trust, rate limiter, CSP, OAuth session binding) | **Fixed in v2.4** | Removed untrusted `x-forwarded-host` origin trust in production, bounded rate limiter with fail-closed fallback, nonce-based CSP without `script-src 'unsafe-inline'`, OAuth callback session binding, production registration & demo lockdown. |
| **P2-04** — Instagram media insights & vacuous assertions | **Fixed in v2.4** | Per-media `/{mediaId}/insights` fetch implemented honestly (null when provider omits metric) and vacuous/stripped test assertions fixed. |
| **P2-05** — `minimatch` advisory & fake `lint` script | **Fixed in v2.4** | Patched `minimatch` dependency resolution verified via `bun audit`; real ESLint flat config added to `npm run lint` alongside dedicated `npm run typecheck`. |
