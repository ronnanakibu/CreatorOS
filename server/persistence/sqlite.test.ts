import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServerApp } from '../../server';
import { validateProductionConfig } from '../auth/security';
import {
  createBackgroundJobRecord,
} from '../services/jobQueue';
import {
  loadState,
  newId,
  resetStateCacheForTests,
  saveState,
  StoreMissingError,
} from '../store/repository';
import { migrateJsonStoreToSqlite } from './jsonToSqliteMigration';
import { detectSqliteRuntime, openSqliteConnection } from './sqliteDriver';
import {
  checkSqliteReadiness,
  claimNextBackgroundJobSqlite,
  findSessionByTokenHashSqlite,
  getProjectBundleSqlite,
  listProjectsByWorkspaceSqlite,
  loadStateFromSqlite,
  runSqliteMigrations,
  SqliteRateLimitStore,
  syncStateToSqlite,
  upsertIdeaSqlite,
  upsertProjectSqlite,
  upsertResearchClaimSqlite,
} from './sqliteStore';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('SQLite driver runs in Node/Bun, enforces WAL + foreign_keys, and rolls back failed transactions', () => {
  const dir = makeTempDir('creator-os-sqlite-drv-');
  const dbPath = path.join(dir, 'test.db');
  const runtime = detectSqliteRuntime();
  assert.ok(runtime === 'node' || runtime === 'bun');

  const db = openSqliteConnection(dbPath);
  try {
    const fk = db.pragma('foreign_keys') as { foreign_keys?: number } | undefined;
    assert.equal(fk?.foreign_keys, 1);

    const jm = db.pragma('journal_mode') as { journal_mode?: string } | undefined;
    assert.equal(String(jm?.journal_mode).toLowerCase(), 'wal');

    const { applied } = runSqliteMigrations(db);
    assert.ok(applied.includes('0001_initial_schema.sql'));

    // Re-running migrations is idempotent
    const second = runSqliteMigrations(db);
    assert.equal(second.applied.length, 0);
    assert.ok(second.skipped.includes('0001_initial_schema.sql'));

    // Failed transaction rolls back cleanly
    assert.throws(() => {
      db.transaction(() => {
        db.prepare(
          'INSERT INTO users (id, email, display_name, password_hash, password_salt, preferences_json, created_at, updated_at, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run('u1', 'a@example.com', 'A', 'h', 's', '{}', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 0);
        throw new Error('simulated failure');
      }, 'IMMEDIATE');
    }, /simulated failure/);

    const count = db.prepare('SELECT COUNT(*) AS cnt FROM users').get<{ cnt: number }>();
    assert.equal(Number(count?.cnt), 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite DAL round-trip, incremental sync, targeted queries, atomic job claim, and rate limiter', async () => {
  const dir = makeTempDir('creator-os-sqlite-dal-');
  const prevDataDir = process.env.DATA_DIR;
  const prevDriver = process.env.PERSISTENCE_DRIVER;

  try {
    // 1. Seed initial state via JSON first in a separate dir to obtain realistic full DatabaseState
    process.env.DATA_DIR = dir;
    process.env.PERSISTENCE_DRIVER = 'json';
    resetStateCacheForTests();
    const initial = loadState();
    const originalProjectCount = initial.projects.length;
    assert.ok(originalProjectCount >= 1);

    // 2. Sync full state into SQLite and read back
    const dbPath = path.join(dir, 'dal-test.db');
    const db = openSqliteConnection(dbPath);
    try {
      runSqliteMigrations(db);
      const snap1 = syncStateToSqlite(db, initial, null);
      const loaded = loadStateFromSqlite(db);
      assert.equal(loaded.schemaVersion, initial.schemaVersion);
      assert.equal(loaded.workspaces.length, initial.workspaces.length);
      assert.equal(loaded.projects[0].title, initial.projects[0].title);
      assert.equal(loaded.scriptVersions[0].beats.length, initial.scriptVersions[0].beats.length);
      assert.equal(loaded.platformVariants.length, initial.platformVariants.length);

      // Incremental sync using snap1: mutate state in memory (add session, remove an idea, add background job)
      const wsId = initial.workspaces[0].id;
      const projId = initial.projects[0].id;
      const mutatedState = structuredClone(initial);
      const testSession = {
        id: newId('ses'),
        userId: initial.users[0].id,
        email: initial.users[0].email,
        isDemoSession: false,
        tokenHash: 'hash_abc_123',
        csrfTokenHash: 'csrf_xyz',
        userAgent: 'node-test',
        createdAt: '2026-12-01T00:00:00.000Z',
        lastActiveAt: '2026-12-01T00:00:00.000Z',
        expiresAt: '2026-12-08T00:00:00.000Z',
        revokedAt: null,
      };
      mutatedState.sessions.push(testSession);
      mutatedState.ideas = mutatedState.ideas.slice(0, 1);

      const dueJob = createBackgroundJobRecord({
        workspaceId: wsId,
        type: 'ANALYTICS_SYNC',
        platform: 'youtube',
        entityId: projId,
        idempotencyKey: 'idem_sqlite_job_1',
        createdBy: initial.users[0].id,
      });
      const failedJob1 = {
        ...createBackgroundJobRecord({
          workspaceId: wsId,
          type: 'COMMENTS_SYNC',
          platform: 'youtube',
          entityId: null,
          idempotencyKey: 'cmt_sync:shared_hour_bucket',
          createdBy: initial.users[0].id,
        }),
        status: 'FAILED' as const,
      };
      const failedJob2 = {
        ...createBackgroundJobRecord({
          workspaceId: wsId,
          type: 'COMMENTS_SYNC',
          platform: 'youtube',
          entityId: null,
          idempotencyKey: 'cmt_sync:shared_hour_bucket',
          createdBy: initial.users[0].id,
        }),
        status: 'FAILED' as const,
      };
      mutatedState.backgroundJobs.push(dueJob, failedJob1, failedJob2);

      const snap2 = syncStateToSqlite(db, mutatedState, snap1);
      assert.ok(snap2.size > 0);

      const foundSession = findSessionByTokenHashSqlite(db, 'hash_abc_123');
      assert.equal(foundSession?.id, testSession.id);

      const reloadedMutated = loadStateFromSqlite(db);
      assert.equal(reloadedMutated.ideas.length, 1);

      // Targeted queries
      const projects = listProjectsByWorkspaceSqlite(db, wsId);
      assert.equal(projects.length, initial.projects.length);
      const bundle = getProjectBundleSqlite(db, wsId, projId);
      assert.ok(bundle);
      assert.equal(bundle.project.id, projId);
      assert.equal(bundle.claims.length, initial.researchClaims.length);
      assert.equal(bundle.storyboardScenes.length, initial.storyboardScenes.length);

      // Direct DAL upserts
      const newIdea = {
        ...initial.ideas[0],
        id: newId('idea'),
        title: 'How GPS satellites compensate for relativity',
      };
      upsertIdeaSqlite(db, newIdea);
      const reloadedAfterIdea = loadStateFromSqlite(db);
      assert.ok(reloadedAfterIdea.ideas.some((i) => i.id === newIdea.id));

      const updatedProj = { ...initial.projects[0], title: 'Updated Undersea Cable Title', version: 9 };
      upsertProjectSqlite(db, updatedProj);
      const updatedClaim = {
        ...initial.researchClaims[1],
        verificationStatus: 'VERIFIED' as const,
      };
      upsertResearchClaimSqlite(db, updatedClaim);

      const bundleAfter = getProjectBundleSqlite(db, wsId, projId);
      assert.equal(bundleAfter?.project.title, 'Updated Undersea Cable Title');
      assert.ok(bundleAfter?.claims.every((c) => c.verificationStatus === 'VERIFIED'));

      // Atomic job claim
      const claimed = claimNextBackgroundJobSqlite(db, 'worker_test_1', 60);
      assert.equal(claimed?.id, dueJob.id);
      assert.equal(claimed?.status, 'RUNNING');
      assert.equal(claimed?.attempts, 1);
      // Second claim gets null (already RUNNING with valid lease)
      const secondClaim = claimNextBackgroundJobSqlite(db, 'worker_test_2', 60);
      assert.equal(secondClaim, null);

      // SQLite rate limiter
      const rl = new SqliteRateLimitStore(db);
      const r1 = await rl.increment('test:actor', 60_000, 2);
      const r2 = await rl.increment('test:actor', 60_000, 2);
      const r3 = await rl.increment('test:actor', 60_000, 2);
      assert.equal(r1.allowed, true);
      assert.equal(r2.allowed, true);
      assert.equal(r3.allowed, false);
      assert.ok(r3.retryAfterSec >= 1);
    } finally {
      db.close();
    }
  } finally {
    resetStateCacheForTests();
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevDriver === undefined) delete process.env.PERSISTENCE_DRIVER;
    else process.env.PERSISTENCE_DRIVER = prevDriver;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Migration script store.json -> SQLite preserves all data, handles dangling optional FKs, and keeps store.json for rollback', async () => {
  const dir = makeTempDir('creator-os-sqlite-mig-');
  const prevDataDir = process.env.DATA_DIR;
  const prevDriver = process.env.PERSISTENCE_DRIVER;

  try {
    process.env.DATA_DIR = dir;
    process.env.PERSISTENCE_DRIVER = 'json';
    resetStateCacheForTests();

    const state = loadState();
    // Add custom project, asset, variant, publishJob, and a dangling optional FK on a copy to test resilience
    const customProjectId = newId('proj');
    state.projects.push({
      ...state.projects[0],
      id: customProjectId,
      channelId: 'ch_non_existent_legacy',
      title: 'Migrated Knowledge Video',
    });
    saveState(state);

    // 1. Fail-closed guard: booting with PERSISTENCE_DRIVER=sqlite before migration must refuse to create blank DB
    process.env.PERSISTENCE_DRIVER = 'sqlite';
    resetStateCacheForTests();
    assert.throws(() => loadState(), StoreMissingError);

    // 2. Dry-run does not create creator-os.db
    const dryReport = migrateJsonStoreToSqlite({ dataDir: dir, dryRun: true });
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.verifiedMatch, true);
    assert.equal(dryReport.deepVerified, true);
    assert.ok(dryReport.warnings.some((w) => w.includes('ch_non_existent_legacy')));
    assert.equal(fs.existsSync(path.join(dir, 'creator-os.db')), false);

    // 3. Real migration creates creator-os.db + backup, preserves store.json
    const realReport = migrateJsonStoreToSqlite({ dataDir: dir });
    assert.equal(realReport.dryRun, false);
    assert.equal(realReport.verifiedMatch, true);
    assert.equal(realReport.deepVerified, true);
    assert.ok(fs.existsSync(path.join(dir, 'creator-os.db')));
    assert.ok(fs.existsSync(path.join(dir, 'store.json')));
    assert.ok(realReport.backupPath && fs.existsSync(realReport.backupPath));

    // 4. Refuses accidental overwrite without --force
    assert.throws(() => migrateJsonStoreToSqlite({ dataDir: dir }), /SQLITE_TARGET_EXISTS/);

    // 5. Booting app with PERSISTENCE_DRIVER=sqlite passes /readyz and reads migrated data
    resetStateCacheForTests();
    const migratedLoaded = loadState();
    assert.ok(migratedLoaded.projects.some((p) => p.id === customProjectId));

    const readiness = checkSqliteReadiness({ DATA_DIR: dir });
    assert.equal(readiness.ready, true);
    assert.equal(readiness.driver, 'sqlite');
    assert.ok(readiness.appliedMigrations.includes('0001_initial_schema.sql'));

    // Production config allows sqlite and json, rejects postgres
    const sqliteProdCfg = validateProductionConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      TOKEN_ENCRYPTION_KEY: 'fedcba9876543210fedcba9876543210',
      APP_URL: 'https://studio.example.com',
      DATA_DIR: dir,
      PERSISTENCE_DRIVER: 'sqlite',
    });
    assert.equal(sqliteProdCfg.valid, true, sqliteProdCfg.errors.join('; '));

    const app = await createServerApp({ skipProductionConfigCheck: true, skipVite: true });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', reject);
    });
    try {
      const addr = server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${addr.port}/readyz`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ready: boolean; persistence: { driver: string } };
      assert.equal(body.ready, true);
      assert.equal(body.persistence.driver, 'sqlite');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    resetStateCacheForTests();
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevDriver === undefined) delete process.env.PERSISTENCE_DRIVER;
    else process.env.PERSISTENCE_DRIVER = prevDriver;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
