# Creator OS — Known Limitations & External Setup Prerequisites (v2.3)

Creator OS v2.3 is classified as **`PRODUCTION_CANDIDATE — EXTERNAL SETUP PENDING`**. All repository-level remediation items are implemented and verified; the constraints below are strictly external infrastructure, platform review, or out-of-scope product boundaries.

## 1. Unprovisioned Cloud Infrastructure (Owner Action Required)
- **PostgreSQL (`Cloud SQL`)**: Relational migrations (`migrations/0001_initial_schema.sql`), `FOR UPDATE SKIP LOCKED` job claiming, `PostgresRateLimitStore`, and the JSON→PostgreSQL migration utility are implemented and contract-tested, but no live Cloud SQL instance has been provisioned yet. Until `PERSISTENCE_DRIVER=postgres` is configured, the app runs against local `$DATA_DIR/store.json`.
- **Google Cloud Storage (`GCS`)**: `GcsObjectStorageAdapter` is implemented, but no live private GCS bucket is provisioned yet. Local private disk storage (`$DATA_DIR/media/`) is active by default.
- **Google Cloud Tasks / Cloud Scheduler**: `taskDispatcher.ts` supports Cloud Tasks HTTP push dispatch, but until a live queue is provisioned (`TASK_DISPATCH_MODE=cloud_tasks`), jobs run asynchronously via the in-process worker engine.
- **Container Engine Build**: `Dockerfile` and `.dockerignore` are authored and wired into `.github/workflows/ci.yml`; the sandbox environment does not run a Docker daemon, so live `docker build` verification runs in GitHub Actions CI or on the owner's Docker host.

## 2. External Social Platform Credentials & App Approvals
- **YouTube, Instagram Professional & TikTok OAuth**: Server credentials are intentionally absent by default. Until configured and external platform reviews pass (Google OAuth verification, Meta App Review with Facebook Page–linked Instagram Professional account, TikTok Content Posting API audit), **Official API** delivery remains locked per platform and **Manual Upload Handoff** remains the active default.
- **TikTok Comment Inbox**: TikTok's public creator APIs do not provide comment inbox read/reply endpoints; Creator OS honestly skips TikTok during comment sync and surfaces this limitation in the UI.
- **TikTok Unaudited Direct Post**: Until `TIKTOK_APP_AUDITED=true` is set after passing TikTok's audit, Direct Post blocks non-`SELF_ONLY` visibility (`403 TIKTOK_AUDIT_REQUIRED`).

## 3. Out-of-Scope / Optional Integrations
- **Transactional Email Delivery**: Collaborator invitations generate cryptographic one-time invite links/tokens displayed once to the inviter with an explicit notice that outbound email delivery is not configured. Recipients accept invitations via the invite link or Settings → Team token acceptance form.
- **Optional AI Assistance**: Disabled by default (`AI_PROVIDER_ENABLED=false` / `NOT_CONFIGURED`). No AI calls occur unless server-side credentials are injected and the workspace owner explicitly enables AI mode.
