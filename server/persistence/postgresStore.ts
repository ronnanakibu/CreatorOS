import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import type { BackgroundJob } from '../../shared/domain';
import type { RateLimitResult, RateLimitStore } from '../middleware/security';

export interface SqlQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface SqlClientLike {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<SqlQueryResult<T>>;
  release(): void;
}

export interface SqlPoolLike {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<SqlQueryResult<T>>;
  connect(): Promise<SqlClientLike>;
  end(): Promise<void>;
}

export interface PostgresReadinessStatus {
  driver: 'postgres' | 'json';
  configured: boolean;
  ready: boolean;
  status: 'READY' | 'NOT_PROVISIONED' | 'DEGRADED';
  appliedMigrations: string[];
  detail: string;
}

let sharedPool: Pool | null = null;

export function getPostgresPool(env: NodeJS.ProcessEnv = process.env): Pool | null {
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) return null;
  if (!sharedPool) {
    sharedPool = new Pool({
      connectionString,
      max: Number(env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: Number(env.PG_CONNECT_TIMEOUT_MS || 5_000),
      ssl: env.PG_SSL === 'true' ? { rejectUnauthorized: env.PG_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined,
    });
  }
  return sharedPool;
}

export async function closePostgresPool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

export async function withPostgresTransaction<T>(
  pool: SqlPoolLike,
  fn: (client: SqlClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback secondary failure
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Runs versioned SQL migrations from `/migrations/*.sql` idempotently.
 * Tracks SHA-256 checksums in `schema_migrations` so modified migrations are detected.
 */
export async function runSqlMigrations(
  pool: SqlPoolLike,
  migrationsDir = path.resolve(process.cwd(), 'migrations')
): Promise<{ applied: string[]; skipped: string[] }> {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found at ${migrationsDir}`);
  }
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum_sha256 TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const existingResult = await pool.query<{ version: string; checksum_sha256: string }>(
    'SELECT version, checksum_sha256 FROM schema_migrations'
  );
  const existing = new Map(existingResult.rows.map((r) => [r.version, r.checksum_sha256]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    const prior = existing.get(file);
    if (prior) {
      if (prior !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${file}: expected ${prior}, found ${checksum}. Never mutate an applied migration.`
        );
      }
      skipped.push(file);
      continue;
    }

    await withPostgresTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version, checksum_sha256) VALUES ($1, $2)',
        [file, checksum]
      );
    });
    applied.push(file);
  }

  return { applied, skipped };
}

/**
 * Atomically claims the next due background job using `FOR UPDATE SKIP LOCKED`
 * so concurrent Cloud Run worker replicas cannot double-execute a job.
 */
export async function claimNextBackgroundJobSql(
  pool: SqlPoolLike,
  workerId: string,
  leaseSeconds = 120
): Promise<BackgroundJob | null> {
  return withPostgresTransaction(pool, async (client) => {
    const nowIso = new Date().toISOString();
    const leaseUntilIso = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    const selected = await client.query<{
      id: string;
      workspace_id: string;
      type: BackgroundJob['type'];
      platform: BackgroundJob['platform'];
      entity_id: string | null;
      idempotency_key: string;
      status: BackgroundJob['status'];
      attempts: number;
      max_attempts: number;
      next_run_at: string;
      payload: Record<string, string | number | boolean | null>;
      last_error_code: string | null;
      last_error_message: string | null;
      result_summary: string | null;
      created_by: string;
      created_at: string;
      updated_at: string;
      started_at: string | null;
      completed_at: string | null;
    }>(
      `
      SELECT *
      FROM background_jobs
      WHERE (status IN ('PENDING', 'RETRY_SCHEDULED') AND next_run_at <= $1)
         OR (status = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= $1)
      ORDER BY next_run_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
      `,
      [nowIso]
    );

    if (selected.rows.length === 0) return null;
    const row = selected.rows[0];
    const nextAttempts = Number(row.attempts) + 1;

    await client.query(
      `
      UPDATE background_jobs
      SET status = 'RUNNING',
          attempts = $2,
          lease_owner = $3,
          lease_expires_at = $4,
          heartbeat_at = $5,
          started_at = COALESCE(started_at, $5),
          updated_at = $5
      WHERE id = $1
      `,
      [row.id, nextAttempts, workerId, leaseUntilIso, nowIso]
    );

    return {
      id: row.id,
      workspaceId: row.workspace_id,
      type: row.type,
      platform: row.platform,
      entityId: row.entity_id,
      idempotencyKey: row.idempotency_key,
      status: 'RUNNING',
      attempts: nextAttempts,
      maxAttempts: row.max_attempts,
      nextRunAt: row.next_run_at,
      leaseOwner: workerId,
      leaseExpiresAt: leaseUntilIso,
      heartbeatAt: nowIso,
      payload: row.payload || {},
      lastErrorCode: row.last_error_code,
      lastErrorMessage: row.last_error_message,
      resultSummary: row.result_summary,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: nowIso,
      startedAt: row.started_at || nowIso,
      completedAt: row.completed_at,
    };
  });
}

/**
 * Shared PostgreSQL rate limit store for multi-instance Cloud Run deployments (SEC-08).
 */
export class PostgresRateLimitStore implements RateLimitStore {
  constructor(private readonly pool: SqlPoolLike) {}

  async increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult> {
    const now = Date.now();
    const resetIso = new Date(now + windowMs).toISOString();
    const nowIso = new Date(now).toISOString();

    const result = await this.pool.query<{ count: number; reset_at: string }>(
      `
      INSERT INTO rate_limit_buckets (bucket_key, count, reset_at)
      VALUES ($1, 1, $2)
      ON CONFLICT (bucket_key) DO UPDATE
      SET count = CASE WHEN rate_limit_buckets.reset_at <= $3 THEN 1 ELSE rate_limit_buckets.count + 1 END,
          reset_at = CASE WHEN rate_limit_buckets.reset_at <= $3 THEN $2 ELSE rate_limit_buckets.reset_at END
      RETURNING count, reset_at
      `,
      [key, resetIso, nowIso]
    );

    const row = result.rows[0];
    const count = Number(row?.count || 1);
    const resetAtMs = row?.reset_at ? new Date(row.reset_at).getTime() : now + windowMs;
    if (count > maxRequests) {
      return {
        allowed: false,
        count,
        retryAfterSec: Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
      };
    }
    return { allowed: true, count, retryAfterSec: 0 };
  }
}

export async function checkPostgresReadiness(
  env: NodeJS.ProcessEnv = process.env,
  poolOverride?: SqlPoolLike
): Promise<PostgresReadinessStatus> {
  const driver = (env.PERSISTENCE_DRIVER || 'json').trim().toLowerCase() === 'postgres' ? 'postgres' : 'json';
  if (driver !== 'postgres') {
    return {
      driver: 'json',
      configured: false,
      ready: true,
      status: 'READY',
      appliedMigrations: [],
      detail: 'Running local single-node JSON persistence adapter (development/test mode).',
    };
  }

  const pool: SqlPoolLike | null =
    poolOverride || (getPostgresPool(env) as unknown as SqlPoolLike | null);
  if (!pool) {
    return {
      driver: 'postgres',
      configured: false,
      ready: false,
      status: 'NOT_PROVISIONED',
      appliedMigrations: [],
      detail: 'PERSISTENCE_DRIVER=postgres is set but DATABASE_URL is not configured.',
    };
  }

  try {
    await pool.query('SELECT 1 AS ok');
    const migrations = await pool.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC'
    );
    return {
      driver: 'postgres',
      configured: true,
      ready: true,
      status: 'READY',
      appliedMigrations: migrations.rows.map((r) => r.version),
      detail: `PostgreSQL connected (${migrations.rows.length} SQL migrations applied).`,
    };
  } catch (error) {
    return {
      driver: 'postgres',
      configured: true,
      ready: false,
      status: 'DEGRADED',
      appliedMigrations: [],
      detail: error instanceof Error ? error.message : 'PostgreSQL readiness check failed.',
    };
  }
}
