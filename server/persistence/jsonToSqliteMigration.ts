import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../services/storage';
import { createStoreBackup, migrateStateToLatest } from '../store/migration';
import type { DatabaseState } from '../store/repository';
import { openSqliteConnection } from './sqliteDriver';
import {
  getSqliteDbPath,
  getSqliteInitializedMarkerPath,
  loadStateFromSqlite,
  runSqliteMigrations,
  syncStateToSqlite,
} from './sqliteStore';

export interface JsonToSqliteMigrationReport {
  dryRun: boolean;
  migratedAt: string;
  durationMs: number;
  jsonPath: string;
  dbPath: string;
  backupPath: string | null;
  sourceChecksumSha256: string;
  sourceCounts: Record<string, number>;
  sqliteCounts: Record<string, number>;
  verifiedMatch: boolean;
  deepVerified: boolean;
  warnings: string[];
}

export function summarizeDatabaseStateCounts(state: DatabaseState): Record<string, number> {
  return {
    users: state.users.length,
    workspaces: state.workspaces.length,
    members: state.members.length,
    channels: state.channels.length,
    ideas: state.ideas.length,
    projects: state.projects.length,
    researchSources: state.researchSources.length,
    researchClaims: state.researchClaims.length,
    scriptVersions: state.scriptVersions.length,
    storyboardScenes: state.storyboardScenes.length,
    assets: state.assets.length,
    platformVariants: state.platformVariants.length,
    publishJobs: state.publishJobs.length,
    activityEvents: state.activityEvents.length,
    auditEvents: state.auditEvents.length,
    sessions: state.sessions.length,
    socialConnections: state.socialConnections.length,
    oauthPendingStates: state.oauthPendingStates.length,
    backgroundJobs: state.backgroundJobs.length,
    rawAnalyticsBatches: state.rawAnalyticsBatches.length,
    normalizedMetrics: state.normalizedMetrics.length,
    analyticsSnapshots: state.analyticsSnapshots.length,
    comments: state.comments.length,
    notifications: state.notifications.length,
    invitations: state.invitations.length,
    aiUsageLogs: state.aiUsageLogs.length,
    workspaceTombstones: state.workspaceTombstones.length,
    quarantinedRecords: state.quarantinedRecords.length,
    migrationReports: state.migrationReports.length,
  };
}

function sanitizeRelationalIntegrity(
  inputState: DatabaseState,
  warnings: string[]
): DatabaseState {
  const state = structuredClone(inputState);
  const now = new Date().toISOString();

  const userIds = new Set(state.users.map((u) => u.id));
  const workspaceIds = new Set(state.workspaces.map((w) => w.id));

  const quarantine = (collection: string, reason: string, raw: unknown) => {
    warnings.push(`${collection}: ${reason}`);
    state.quarantinedRecords.push({
      collection,
      reason,
      quarantinedAt: now,
      raw,
    });
  };

  state.sessions = state.sessions.filter((s) => {
    if (!userIds.has(s.userId)) {
      quarantine('sessions', `Orphaned session "${s.id}" references missing user "${s.userId}"`, s);
      return false;
    }
    return true;
  });

  state.members = state.members.filter((m) => {
    if (!workspaceIds.has(m.workspaceId) || !userIds.has(m.userId)) {
      quarantine(
        'members',
        `Orphaned member (${m.workspaceId}/${m.userId}) references missing workspace or user`,
        m
      );
      return false;
    }
    return true;
  });

  state.invitations = state.invitations.filter((inv) => {
    if (!workspaceIds.has(inv.workspaceId)) {
      quarantine('invitations', `Orphaned invitation "${inv.id}" references missing workspace`, inv);
      return false;
    }
    return true;
  });

  state.channels = state.channels.filter((c) => {
    if (!workspaceIds.has(c.workspaceId)) {
      quarantine('channels', `Orphaned channel "${c.id}" references missing workspace`, c);
      return false;
    }
    return true;
  });
  const channelIds = new Set(state.channels.map((c) => c.id));

  state.ideas = state.ideas.filter((i) => {
    if (!workspaceIds.has(i.workspaceId)) {
      quarantine('ideas', `Orphaned idea "${i.id}" references missing workspace`, i);
      return false;
    }
    return true;
  });
  const ideaIds = new Set(state.ideas.map((i) => i.id));

  state.projects = state.projects.filter((p) => {
    if (!workspaceIds.has(p.workspaceId)) {
      quarantine('projects', `Orphaned project "${p.id}" references missing workspace`, p);
      return false;
    }
    if (p.channelId && !channelIds.has(p.channelId)) {
      warnings.push(`projects: Cleared dangling channelId "${p.channelId}" on project "${p.id}".`);
      p.channelId = null;
    }
    if (p.sourceIdeaId && !ideaIds.has(p.sourceIdeaId)) {
      warnings.push(`projects: Cleared dangling sourceIdeaId "${p.sourceIdeaId}" on project "${p.id}".`);
      p.sourceIdeaId = null;
    }
    return true;
  });
  const projectIds = new Set(state.projects.map((p) => p.id));

  const filterByWorkspaceAndProject = <
    T extends { id: string; workspaceId: string; projectId: string }
  >(
    collection: string,
    items: T[]
  ): T[] =>
    items.filter((item) => {
      if (!workspaceIds.has(item.workspaceId) || !projectIds.has(item.projectId)) {
        quarantine(
          collection,
          `Orphaned record "${item.id}" references missing workspace or project`,
          item
        );
        return false;
      }
      return true;
    });

  state.researchSources = filterByWorkspaceAndProject('researchSources', state.researchSources);
  state.researchClaims = filterByWorkspaceAndProject('researchClaims', state.researchClaims);
  state.scriptVersions = filterByWorkspaceAndProject('scriptVersions', state.scriptVersions);
  state.storyboardScenes = filterByWorkspaceAndProject('storyboardScenes', state.storyboardScenes);
  state.platformVariants = filterByWorkspaceAndProject('platformVariants', state.platformVariants);
  const variantIds = new Set(state.platformVariants.map((v) => v.id));

  state.assets = state.assets.filter((a) => {
    if (!workspaceIds.has(a.workspaceId)) {
      quarantine('assets', `Orphaned asset "${a.id}" references missing workspace`, a);
      return false;
    }
    if (a.projectId && !projectIds.has(a.projectId)) {
      warnings.push(`assets: Cleared dangling projectId "${a.projectId}" on asset "${a.id}".`);
      a.projectId = null;
    }
    return true;
  });
  const assetIds = new Set(state.assets.map((a) => a.id));

  state.publishJobs = state.publishJobs.filter((pj) => {
    if (!workspaceIds.has(pj.workspaceId) || !projectIds.has(pj.projectId)) {
      quarantine('publishJobs', `Orphaned publishJob "${pj.id}" references missing workspace/project`, pj);
      return false;
    }
    if (pj.assetId && !assetIds.has(pj.assetId)) {
      warnings.push(`publishJobs: Cleared dangling assetId "${pj.assetId}" on publishJob "${pj.id}".`);
      pj.assetId = null;
    }
    if (pj.variantId && !variantIds.has(pj.variantId)) {
      warnings.push(`publishJobs: Cleared dangling variantId "${pj.variantId}" on publishJob "${pj.id}".`);
      pj.variantId = null;
    }
    return true;
  });
  const publishJobIds = new Set(state.publishJobs.map((pj) => pj.id));

  state.socialConnections = state.socialConnections.filter((sc) => {
    if (!workspaceIds.has(sc.workspaceId)) {
      quarantine('socialConnections', `Orphaned socialConnection "${sc.id}"`, sc);
      return false;
    }
    return true;
  });

  state.oauthPendingStates = state.oauthPendingStates.filter((o) => {
    if (!workspaceIds.has(o.workspaceId) || !userIds.has(o.userId)) {
      quarantine('oauthPendingStates', `Orphaned oauthPendingState "${o.state}"`, o);
      return false;
    }
    return true;
  });

  state.backgroundJobs = state.backgroundJobs.filter((bj) => {
    if (!workspaceIds.has(bj.workspaceId)) {
      quarantine('backgroundJobs', `Orphaned backgroundJob "${bj.id}"`, bj);
      return false;
    }
    return true;
  });

  state.rawAnalyticsBatches = state.rawAnalyticsBatches.filter((rb) => {
    if (!workspaceIds.has(rb.workspaceId)) {
      quarantine('rawAnalyticsBatches', `Orphaned rawAnalyticsBatch "${rb.id}"`, rb);
      return false;
    }
    return true;
  });
  const batchIds = new Set(state.rawAnalyticsBatches.map((rb) => rb.id));

  state.normalizedMetrics = state.normalizedMetrics.filter((mf) => {
    if (!workspaceIds.has(mf.workspaceId) || !batchIds.has(mf.batchId)) {
      quarantine('normalizedMetrics', `Orphaned normalizedMetric "${mf.id}"`, mf);
      return false;
    }
    if (mf.projectId && !projectIds.has(mf.projectId)) {
      warnings.push(`normalizedMetrics: Cleared dangling projectId "${mf.projectId}" on metric "${mf.id}".`);
      mf.projectId = null;
    }
    if (mf.publishJobId && !publishJobIds.has(mf.publishJobId)) {
      warnings.push(`normalizedMetrics: Cleared dangling publishJobId "${mf.publishJobId}" on metric "${mf.id}".`);
      mf.publishJobId = null;
    }
    return true;
  });

  state.analyticsSnapshots = state.analyticsSnapshots.filter((sn) => {
    if (!workspaceIds.has(sn.workspaceId)) {
      quarantine('analyticsSnapshots', `Orphaned analyticsSnapshot "${sn.id}"`, sn);
      return false;
    }
    if (sn.batchId && !batchIds.has(sn.batchId)) {
      warnings.push(`analyticsSnapshots: Cleared dangling batchId "${sn.batchId}" on snapshot "${sn.id}".`);
      sn.batchId = null;
    }
    return true;
  });

  state.comments = state.comments.filter((c) => {
    if (!workspaceIds.has(c.workspaceId)) {
      quarantine('comments', `Orphaned comment "${c.id}"`, c);
      return false;
    }
    return true;
  });

  state.notifications = state.notifications.filter((n) => {
    if (!workspaceIds.has(n.workspaceId)) {
      quarantine('notifications', `Orphaned notification "${n.id}"`, n);
      return false;
    }
    return true;
  });

  state.aiUsageLogs = state.aiUsageLogs.filter((l) => {
    if (!workspaceIds.has(l.workspaceId)) {
      quarantine('aiUsageLogs', `Orphaned aiUsageLog "${l.id}"`, l);
      return false;
    }
    return true;
  });

  state.activityEvents = state.activityEvents.filter((e) => {
    if (!workspaceIds.has(e.workspaceId)) {
      quarantine('activityEvents', `Orphaned activityEvent "${e.id}"`, e);
      return false;
    }
    return true;
  });

  return state;
}

function verifyDeepEquality(expected: DatabaseState, actual: DatabaseState): boolean {
  const keys = Object.keys(summarizeDatabaseStateCounts(expected)) as Array<keyof DatabaseState>;
  if (expected.schemaVersion !== actual.schemaVersion) return false;
  for (const key of keys) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) {
      return false;
    }
  }
  return true;
}

export function migrateJsonStoreToSqlite(
  options: {
    dataDir?: string;
    jsonPath?: string;
    dbPath?: string;
    dryRun?: boolean;
    force?: boolean;
    migrationsDir?: string;
  } = {}
): JsonToSqliteMigrationReport {
  const startedAt = Date.now();
  const dataDir = path.resolve(options.dataDir || getDataDir());
  const jsonPath = path.resolve(options.jsonPath || path.join(dataDir, 'store.json'));
  const dbPath = path.resolve(options.dbPath || getSqliteDbPath(dataDir));
  const dryRun = Boolean(options.dryRun);

  if (!fs.existsSync(jsonPath)) {
    throw new Error(`MIGRATION_SOURCE_MISSING: store.json not found at ${jsonPath}`);
  }

  const rawText = fs.readFileSync(jsonPath, 'utf8');
  const sourceChecksumSha256 = crypto.createHash('sha256').update(rawText, 'utf8').digest('hex');

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `MIGRATION_SOURCE_CORRUPT: store.json failed JSON parse (${err instanceof Error ? err.message : String(err)}).`
    );
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new Error('MIGRATION_SOURCE_INVALID: store.json root must be a plain object.');
  }

  const { state: upgraded } = migrateStateToLatest(parsedRaw as Record<string, unknown>);
  const warnings: string[] = [];
  const normalizedState = sanitizeRelationalIntegrity(upgraded, warnings);
  const sourceCounts = summarizeDatabaseStateCounts(normalizedState);

  if (dryRun) {
    return {
      dryRun: true,
      migratedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      jsonPath,
      dbPath,
      backupPath: null,
      sourceChecksumSha256,
      sourceCounts,
      sqliteCounts: { ...sourceCounts },
      verifiedMatch: true,
      deepVerified: true,
      warnings: [
        'Dry-run mode: no SQLite file was written and store.json was not modified.',
        ...warnings,
      ],
    };
  }

  if (fs.existsSync(dbPath) && !options.force) {
    throw new Error(
      `SQLITE_TARGET_EXISTS: Refusing to overwrite existing SQLite database at ${dbPath}. Pass --force to replace it cleanly.`
    );
  }

  // Always preserve a verified backup of store.json before creating/replacing SQLite
  const backupPath = createStoreBackup(jsonPath, 'pre_sqlite');
  const stagingDbPath = `${dbPath}.migrating.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;

  try {
    const stagingDb = openSqliteConnection(stagingDbPath);
    try {
      runSqliteMigrations(stagingDb, options.migrationsDir);
      syncStateToSqlite(stagingDb, normalizedState);

      const readBack = loadStateFromSqlite(stagingDb);
      const sqliteCounts = summarizeDatabaseStateCounts(readBack);
      const verifiedMatch = Object.keys(sourceCounts).every(
        (key) => sourceCounts[key] === sqliteCounts[key]
      );
      const deepVerified = verifyDeepEquality(normalizedState, readBack);

      if (!verifiedMatch || !deepVerified) {
        throw new Error(
          `SQLITE_MIGRATION_VERIFICATION_FAILED: Read-back verification failed (countsMatch=${verifiedMatch}, deepVerified=${deepVerified}).`
        );
      }

      // Collapse WAL back into main file before atomic rename
      stagingDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      stagingDb.exec('PRAGMA journal_mode = DELETE;');
    } finally {
      stagingDb.close();
    }

    // Remove stale WAL/SHM sidecars if replacing an existing DB
    if (fs.existsSync(dbPath)) {
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(`${dbPath}${suffix}`)) {
          fs.unlinkSync(`${dbPath}${suffix}`);
        }
      }
    }

    fs.renameSync(stagingDbPath, dbPath);
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {
      // ignore on unsupported filesystems
    }

    const markerPath = getSqliteInitializedMarkerPath(path.dirname(dbPath));
    fs.writeFileSync(markerPath, new Date().toISOString(), { encoding: 'utf8', mode: 0o600 });

    // Re-open final db briefly to enable WAL & confirm final read-back
    const finalDb = openSqliteConnection(dbPath);
    let finalCounts: Record<string, number>;
    let finalDeepVerified = false;
    try {
      const finalReadBack = loadStateFromSqlite(finalDb);
      finalCounts = summarizeDatabaseStateCounts(finalReadBack);
      finalDeepVerified = verifyDeepEquality(normalizedState, finalReadBack);
    } finally {
      finalDb.close();
    }

    return {
      dryRun: false,
      migratedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      jsonPath,
      dbPath,
      backupPath,
      sourceChecksumSha256,
      sourceCounts,
      sqliteCounts: finalCounts,
      verifiedMatch: Object.keys(sourceCounts).every((k) => sourceCounts[k] === finalCounts[k]),
      deepVerified: finalDeepVerified,
      warnings,
    };
  } catch (err) {
    for (const candidate of [stagingDbPath, `${stagingDbPath}-wal`, `${stagingDbPath}-shm`]) {
      try {
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}
