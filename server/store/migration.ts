import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MigrationReport, WorkspaceRole } from '../../shared/domain';
import { defaultWorkspaceQuotas } from '../auth/rbac';
import type { DatabaseState } from './repository';

export const CURRENT_SCHEMA_VERSION = 3;

export interface QuarantinedRecord {
  collection: string;
  reason: string;
  quarantinedAt: string;
  raw: unknown;
}

export interface CorruptStoreQuarantineReport {
  quarantinedAt: string;
  sourceStorePath: string;
  quarantinedRawPath: string;
  reportPath: string;
  sizeBytes: number;
  sha256: string;
  errorMessage: string;
}

const VALID_ROLES = new Set<WorkspaceRole>(['OWNER', 'ADMIN', 'EDITOR', 'ANALYST', 'VIEWER']);

function countCollections(raw: Record<string, unknown>): Record<string, number> {
  const keys = [
    'users',
    'workspaces',
    'members',
    'channels',
    'ideas',
    'projects',
    'researchSources',
    'researchClaims',
    'scriptVersions',
    'storyboardScenes',
    'assets',
    'platformVariants',
    'publishJobs',
    'activityEvents',
    'auditEvents',
    'sessions',
    'socialConnections',
    'backgroundJobs',
    'rawAnalyticsBatches',
    'normalizedMetrics',
    'analyticsSnapshots',
    'comments',
    'notifications',
    'invitations',
    'aiUsageLogs',
    'workspaceTombstones',
  ];
  const counts: Record<string, number> = {};
  for (const key of keys) {
    const val = raw[key];
    counts[key] = Array.isArray(val) ? val.length : 0;
  }
  return counts;
}

export function createStoreBackup(storePath: string, reason = 'manual'): string | null {
  if (!fs.existsSync(storePath)) return null;
  const backupsDir = path.join(path.dirname(storePath), 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupsDir, `store_${reason}_${stamp}.json`);
  const rawBytes = fs.readFileSync(storePath);
  const checksum = crypto.createHash('sha256').update(rawBytes).digest('hex');
  fs.writeFileSync(backupPath, rawBytes);
  fs.writeFileSync(`${backupPath}.sha256`, checksum, 'utf8');
  return backupPath;
}

export function listStoreBackups(storePath: string): Array<{
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
  checksumVerified: boolean;
}> {
  const backupsDir = path.join(path.dirname(storePath), 'backups');
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((f) => f.endsWith('.json'))
    .map((filename) => {
      const fullPath = path.join(backupsDir, filename);
      const stat = fs.statSync(fullPath);
      const shaPath = `${fullPath}.sha256`;
      let checksumVerified = false;
      if (fs.existsSync(shaPath)) {
        const expected = fs.readFileSync(shaPath, 'utf8').trim();
        const actual = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
        checksumVerified = expected === actual;
      }
      return {
        filename,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        checksumVerified,
      };
    })
    .sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1));
}

/**
 * Preserves a corrupt store file byte-for-byte in `<DATA_DIR>/quarantine/` along with a diagnostic report (DATA-02).
 * Never silently deletes or overwrites the corrupt file.
 */
export function quarantineCorruptStoreFile(
  storePath: string,
  errorMessage: string
): CorruptStoreQuarantineReport {
  const quarantineDir = path.join(path.dirname(storePath), 'quarantine');
  fs.mkdirSync(quarantineDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rawBytes = fs.readFileSync(storePath);
  const sha256 = crypto.createHash('sha256').update(rawBytes).digest('hex');
  const quarantinedRawPath = path.join(quarantineDir, `corrupt_store_${stamp}.json`);
  const reportPath = path.join(quarantineDir, `corrupt_store_${stamp}.report.json`);

  fs.writeFileSync(quarantinedRawPath, rawBytes);
  const report: CorruptStoreQuarantineReport = {
    quarantinedAt: new Date().toISOString(),
    sourceStorePath: storePath,
    quarantinedRawPath,
    reportPath,
    sizeBytes: rawBytes.length,
    sha256,
    errorMessage,
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  return report;
}

export function findLatestVerifiedGlobalBackup(storePath: string): string | null {
  const backupsDir = path.join(path.dirname(storePath), 'backups');
  const candidates = listStoreBackups(storePath);
  for (const candidate of candidates) {
    const fullPath = path.join(backupsDir, candidate.filename);
    try {
      const text = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.workspaces) && Array.isArray(parsed.users)) {
        const shaPath = `${fullPath}.sha256`;
        if (fs.existsSync(shaPath) && !candidate.checksumVerified) {
          continue;
        }
        return candidate.filename;
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Low-level operator DR restore helper.
 * IMPORTANT: Callers must ALWAYS go through `restoreGlobalStoreFromBackupAtomically()` in `repository.ts`
 * so the in-memory `cachedState` is invalidated and reloaded atomically (DATA-01).
 */
export function restoreStoreFromBackup(storePath: string, backupFilename: string): {
  restored: boolean;
  preRestoreBackupPath: string | null;
  counts: Record<string, number>;
} {
  const backupsDir = path.resolve(path.dirname(storePath), 'backups');
  const resolved = path.resolve(backupsDir, backupFilename);
  if (!resolved.startsWith(backupsDir + path.sep) || !fs.existsSync(resolved)) {
    throw new Error('Requested backup file was not found.');
  }
  const rawBytes = fs.readFileSync(resolved);
  const shaPath = `${resolved}.sha256`;
  if (fs.existsSync(shaPath)) {
    const expected = fs.readFileSync(shaPath, 'utf8').trim();
    const actual = crypto.createHash('sha256').update(rawBytes).digest('hex');
    if (expected !== actual) {
      throw new Error('Backup checksum verification failed; refusing to restore.');
    }
  }
  const rawText = rawBytes.toString('utf8');
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.workspaces)) {
    throw new Error('Backup file is malformed and cannot be restored.');
  }
  const preRestoreBackupPath = createStoreBackup(storePath, 'pre_restore');
  const tmpPath = `${storePath}.restore.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, rawText, 'utf8');
  fs.renameSync(tmpPath, storePath);
  return {
    restored: true,
    preRestoreBackupPath,
    counts: countCollections(parsed),
  };
}

/**
 * Repeatable, idempotent migration from schema v1/v2 -> v3.
 * Preserves every existing workspace, project, idea, research record, script revision,
 * scene, asset, metadata variant, publish job, and audit event without silent data loss.
 */
export function migrateStateToLatest(
  rawInput: Record<string, unknown>,
  options: { storePath?: string } = {}
): { state: DatabaseState; report: MigrationReport | null } {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new Error('Store root must be a JSON object.');
  }
  if (!Array.isArray(rawInput.workspaces) || !Array.isArray(rawInput.users)) {
    throw new Error('Store root is missing required core collections (users/workspaces).');
  }

  const fromVersion = typeof rawInput.schemaVersion === 'number' ? rawInput.schemaVersion : 1;
  if (fromVersion >= CURRENT_SCHEMA_VERSION) {
    const normalized = ensureV3Shape(rawInput);
    return { state: normalized.state, report: null };
  }

  const backupPath = options.storePath
    ? createStoreBackup(options.storePath, `pre_v${CURRENT_SCHEMA_VERSION}`)
    : null;
  const countsBefore = countCollections(rawInput);
  const { state, warnings, quarantined } = ensureV3Shape(rawInput);

  state.schemaVersion = CURRENT_SCHEMA_VERSION;
  state.quarantinedRecords = [...(state.quarantinedRecords || []), ...quarantined];

  const report: MigrationReport = {
    fromSchemaVersion: fromVersion,
    toSchemaVersion: CURRENT_SCHEMA_VERSION,
    migratedAt: new Date().toISOString(),
    backupPath,
    countsBefore,
    countsAfter: countCollections(state as unknown as Record<string, unknown>),
    quarantinedCount: quarantined.length,
    warnings,
  };

  state.migrationReports = [report, ...(state.migrationReports || [])].slice(0, 20);
  return { state, report };
}

function ensureV3Shape(raw: Record<string, unknown>): {
  state: DatabaseState;
  warnings: string[];
  quarantined: QuarantinedRecord[];
} {
  const warnings: string[] = [];
  const quarantined: QuarantinedRecord[] = [];
  const now = new Date().toISOString();

  const safeArray = <T>(name: string, validator?: (item: unknown) => boolean): T[] => {
    const val = raw[name];
    if (!Array.isArray(val)) return [];
    if (!validator) return val as T[];
    const valid: T[] = [];
    for (const item of val) {
      if (validator(item)) {
        valid.push(item as T);
      } else {
        quarantined.push({
          collection: name,
          reason: `Malformed record quarantined during migration in collection "${name}"`,
          quarantinedAt: now,
          raw: item,
        });
      }
    }
    return valid;
  };

  const users = safeArray<DatabaseState['users'][number]>(
    'users',
    (u) => Boolean(u && typeof u === 'object' && 'id' in u && 'email' in u)
  ).map((u) => ({
    ...u,
    preferences: u.preferences || {
      locale: 'en',
      theme: 'dark',
      timezone: 'Asia/Jakarta',
    },
  }));

  const workspaces = safeArray<DatabaseState['workspaces'][number]>(
    'workspaces',
    (w) => Boolean(w && typeof w === 'object' && 'id' in w && 'name' in w)
  ).map((w) => ({
    ...w,
    timezone: w.timezone || 'Asia/Jakarta',
    quotas: w.quotas || defaultWorkspaceQuotas(),
    aiKillSwitchEnabled: w.aiKillSwitchEnabled ?? false,
  }));

  const members = safeArray<DatabaseState['members'][number]>(
    'members',
    (m) => Boolean(m && typeof m === 'object' && 'workspaceId' in m && 'userId' in m)
  ).map((m) => {
    const legacyRole = String(m.role);
    let role: WorkspaceRole = 'EDITOR';
    if (VALID_ROLES.has(legacyRole as WorkspaceRole)) {
      role = legacyRole as WorkspaceRole;
    } else if (legacyRole === 'MEMBER') {
      role = 'EDITOR';
      warnings.push(`Upgraded legacy MEMBER role to EDITOR for user ${m.userId} in ${m.workspaceId}.`);
    }
    return { ...m, role };
  });

  const assets = safeArray<DatabaseState['assets'][number]>(
    'assets',
    (a) => Boolean(a && typeof a === 'object' && 'id' in a && 'workspaceId' in a)
  ).map((a) => ({
    ...a,
    tags: Array.isArray(a.tags) ? a.tags : [],
    processingStatus: a.processingStatus || 'ORIGINAL_READY',
  }));

  const state: DatabaseState = {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : CURRENT_SCHEMA_VERSION,
    users,
    workspaces,
    members,
    channels: safeArray('channels'),
    ideas: safeArray('ideas'),
    projects: safeArray('projects'),
    researchSources: safeArray('researchSources'),
    researchClaims: safeArray('researchClaims'),
    scriptVersions: safeArray('scriptVersions'),
    storyboardScenes: safeArray('storyboardScenes'),
    assets,
    platformVariants: safeArray('platformVariants'),
    publishJobs: safeArray('publishJobs'),
    activityEvents: safeArray('activityEvents'),
    auditEvents: safeArray('auditEvents'),
    sessions: safeArray('sessions'),
    socialConnections: safeArray('socialConnections'),
    oauthPendingStates: safeArray('oauthPendingStates'),
    backgroundJobs: safeArray('backgroundJobs'),
    rawAnalyticsBatches: safeArray('rawAnalyticsBatches'),
    normalizedMetrics: safeArray('normalizedMetrics'),
    analyticsSnapshots: safeArray('analyticsSnapshots'),
    comments: safeArray('comments'),
    notifications: safeArray('notifications'),
    invitations: safeArray('invitations'),
    aiUsageLogs: safeArray('aiUsageLogs'),
    workspaceTombstones: safeArray('workspaceTombstones'),
    quarantinedRecords: safeArray('quarantinedRecords'),
    migrationReports: safeArray('migrationReports'),
  };

  return { state, warnings, quarantined };
}
