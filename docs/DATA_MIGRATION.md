# Creator OS — Data Schema Migration & Integrity Guide (v1 → v2)

## 1. Backward-Compatible Upgrade Guarantee
Creator OS v2.2 preserves all existing v2.1 workspace records (users, workspaces, ideas, research items, scripts, script versions, storyboards, uploaded assets, platform metadata variants, manual upload jobs, and audit logs) without destructive resets.

## 2. Automated Pre-Migration Backup
- Before upgrading an existing v1 store (`.data/store.json`), the migration engine (`server/store/migration.ts`) writes a timestamped JSON snapshot into `.data/backups/`.
- For this workspace, the verified pre-v2.2 backup was saved at:
  `.data/backups/pre_v22_store_20261127T001348Z.json`.

## 3. Schema v2 Additions (`shared/domain.ts`)
Migrating from `schemaVersion: 1` to `schemaVersion: 2` initializes the following durable collections while preserving all v1 collections untouched:
- `sessions[]`: Durable hashed HttpOnly cookie session records with expiration, user-agent, IP metadata, and revocation timestamps.
- `workspaceInvites[]`: Pending collaborator invitation records with role assignment (`OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`).
- `workspaceQuotas{}`: Per-workspace seat, monthly publish, storage MB, and monthly AI call quotas.
- `oauthStates[]`: Single-use PKCE/state records for official social OAuth flows.
- `oauthTokenVault[]`: AES-256-GCM encrypted token payloads keyed by `connectionId`.
- `socialConnections[]`: Connected YouTube, Instagram Professional, and TikTok account metadata and capability flags.
- `backgroundJobs[]`: Durable async job queue records with idempotency keys, retry attempts, backoff timestamps, and `DEAD_LETTER` state.
- `rawAnalyticsSnapshots[]` & `normalizedMetrics[]`: Dual raw + normalized analytics store with explicit `MANUAL_IMPORT`, `OFFICIAL_API`, or `DEMO` provenance.
- `comments[]`: Capability-aware comment inbox threads and reply audit state.
- `intelligenceInsights[]`: Deterministic evidence-backed insight records with sample size (`n`) and confidence tiers.
- `channelIdentities[]`: Per-platform brand pillar, visual style, tone, and pacing profiles.
- `migrationReports[]` & `quarantinedRecords[]`: Full audit trail of every migration execution plus safe quarantine for any malformed legacy records.

## 4. Idempotency & Quarantine Rules
- Running `migrateStoreToV2()` on an already-migrated `schemaVersion: 2` store is a strict no-op (verified in automated tests).
- If a legacy record fails structural validation (for example, missing `id` or broken foreign `workspaceId`), it is copied into `quarantinedRecords[]` with a diagnostic reason rather than crashing startup or silently dropping data.

## 5. Manual Export & Restore
Workspace `OWNER` users can generate downloadable workspace backups and execute validated restores via:
- `GET /api/v1/workspaces/:workspaceId/backup`
- `POST /api/v1/workspaces/:workspaceId/backup`
- `POST /api/v1/workspaces/:workspaceId/restore`
