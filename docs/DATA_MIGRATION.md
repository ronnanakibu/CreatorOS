# Creator OS — Data Persistence, Schema Migration & Backup Guide (v2.3)

## 1. Local & Production Storage Architecture
Creator OS supports two persistence drivers and two binary object-storage drivers:

| Layer | Local / Sandbox Default | Production Cloud Run Target |
| :--- | :--- | :--- |
| **Application State & Jobs** | `PERSISTENCE_DRIVER=json` (`$DATA_DIR/store.json`, schema v3, atomic temp-file rename) | `PERSISTENCE_DRIVER=postgres` (Cloud SQL PostgreSQL 16 via `DATABASE_URL` + `migrations/0001_initial_schema.sql` + `FOR UPDATE SKIP LOCKED`) |
| **Private Media Binaries** | `OBJECT_STORAGE_DRIVER=local` (`$DATA_DIR/media/`, signed `/api/v1/assets/stream?token=...`) | `OBJECT_STORAGE_DRIVER=gcs` (`GCS_BUCKET`, private uniform bucket-level access, V4 signed URLs) |

`DATA_DIR` is the canonical data directory environment variable (`STORAGE_DIR` remains temporarily supported with a structured deprecation warning).

---

## 2. Schema Migration (`v1 → v2 → v3`) & Fail-Closed Quarantine (`DATA-02`, `DATA-04`)
- `CURRENT_SCHEMA_VERSION = 3` (`server/store/migration.ts`).
- Migrations are idempotent and preserve all existing workspaces, projects, research sources, scripts, storyboards, assets, metadata variants, publishing records, analytics, and tombstones.
- **Fail-Closed Corruption Handling**: If `store.json` is malformed or fails structural validation on load, `repository.ts` throws `StoreCorruptionError` rather than resetting data, copying the raw corrupt file and writing a diagnostic `.report.json` under `$DATA_DIR/quarantine/`.

---

## 3. Tenant-Scoped Backups & Workspace Deletion (`DATA-01`, `DATA-06`)
- **Tenant-Scoped Backups (`server/store/workspaceBackup.ts`)**: Backups contain only records belonging to a single `workspaceId`. Restore validates exact workspace ownership (blocking cross-tenant restores) and atomically replaces only that workspace's records in live memory and on disk without touching other tenants.
- **Complete Workspace Deletion**: Owner-confirmed `DELETE /api/v1/workspaces/:wsId` attempts upstream OAuth revocation, deletes all tenant collections (including audit logs, activity logs, raw analytics batches, and normalized metrics), deletes private media objects, and writes a minimal `WorkspaceTombstone`.

---

## 4. Migrating Local JSON to PostgreSQL (`DATA-03`)
1. Provision Cloud SQL (PostgreSQL 16) and set `DATABASE_URL`.
2. Apply `migrations/0001_initial_schema.sql` using `runSqlMigrations` (`server/persistence/postgresStore.ts`).
3. Run `server/persistence/jsonToPostgresMigration.ts` in dry-run mode first to verify row counts and referential integrity, then execute the idempotent import.
4. Set `PERSISTENCE_DRIVER=postgres` and verify `GET /ready` reports PostgreSQL readiness.
