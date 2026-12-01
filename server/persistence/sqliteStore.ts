import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityEvent,
  AIUsageLog,
  AnalyticsSnapshot,
  Asset,
  AuditEvent,
  BackgroundJob,
  ChannelProfile,
  CommentRecord,
  ContentProject,
  Idea,
  MigrationReport,
  NormalizedMetricFact,
  NotificationItem,
  OAuthPendingState,
  PersistedSession,
  PlatformKey,
  PlatformVariant,
  PublishJob,
  RawAnalyticsBatch,
  ResearchClaim,
  ResearchSource,
  ScriptVersion,
  SocialConnectionRecord,
  StoryboardScene,
  UserRecord,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceTombstone,
} from '../../shared/domain';
import type { RateLimitResult, RateLimitStore } from '../middleware/security';
import { getDataDir } from '../services/storage';
import type { QuarantinedRecord } from '../store/migration';
import type { DatabaseState } from '../store/repository';
import { openSqliteConnection, type SqliteDatabase, type SqliteInputParam } from './sqliteDriver';

export interface SqliteReadinessStatus {
  driver: 'sqlite';
  configured: boolean;
  ready: boolean;
  status: 'READY' | 'NOT_PROVISIONED' | 'DEGRADED';
  dbPath: string;
  appliedMigrations: string[];
  schemaVersion: number | null;
  detail: string;
}

export interface ProjectBundle {
  project: ContentProject;
  sources: ResearchSource[];
  claims: ResearchClaim[];
  scriptVersions: ScriptVersion[];
  storyboardScenes: StoryboardScene[];
  platformVariants: PlatformVariant[];
  assets: Asset[];
  publishJobs: PublishJob[];
}

export function getSqliteDbPath(dataDir: string = getDataDir()): string {
  const baseDir = path.resolve(dataDir);
  fs.mkdirSync(baseDir, { recursive: true });
  return path.join(baseDir, 'creator-os.db');
}

export function getSqliteInitializedMarkerPath(dataDir: string = getDataDir()): string {
  return path.join(path.resolve(dataDir), '.sqlite.initialized');
}

function getDefaultSqliteMigrationsDir(): string {
  return path.resolve(process.cwd(), 'migrations', 'sqlite');
}

export function runSqliteMigrations(
  db: SqliteDatabase,
  migrationsDir: string = getDefaultSqliteMigrationsDir()
): { applied: string[]; skipped: string[] } {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`SQLite migrations directory not found at ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum_sha256 TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const existingRows = db
    .prepare('SELECT version, checksum_sha256 FROM schema_migrations')
    .all<{ version: string; checksum_sha256: string }>();
  const existing = new Map(existingRows.map((r) => [r.version, r.checksum_sha256]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    const prior = existing.get(file);
    if (prior) {
      if (prior !== checksum) {
        throw new Error(
          `SQLite migration checksum mismatch for ${file}: expected ${prior}, found ${checksum}. Never mutate an applied migration.`
        );
      }
      skipped.push(file);
      continue;
    }

    db.transaction(() => {
      db.exec(sql);
      db.prepare(
        'INSERT INTO schema_migrations (version, checksum_sha256, applied_at) VALUES (?, ?, ?)'
      ).run(file, checksum, new Date().toISOString());
    }, 'IMMEDIATE');
    applied.push(file);
  }

  return { applied, skipped };
}

export function getSqliteSchemaVersion(db: SqliteDatabase): number | null {
  const row = db
    .prepare("SELECT value FROM store_meta WHERE key = 'schema_version'")
    .get<{ value: string }>();
  if (!row) return null;
  const parsed = Number(row.value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function hasSqliteCoreData(db: SqliteDatabase): boolean {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM workspaces').get<{ cnt: number }>();
  const userRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get<{ cnt: number }>();
  return Number(row?.cnt || 0) > 0 || Number(userRow?.cnt || 0) > 0;
}

export function parseJsonPayload<T>(raw: string, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `SQLITE_CORRUPT_PAYLOAD (${context}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export function loadStateFromSqlite(db: SqliteDatabase): DatabaseState {
  const schemaVersion = getSqliteSchemaVersion(db) ?? 3;

  const users = db
    .prepare(
      `SELECT id, email, display_name, password_hash, password_salt, preferences_json, created_at, updated_at
       FROM users ORDER BY sort_order ASC, created_at ASC`
    )
    .all<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string;
      password_salt: string;
      preferences_json: string;
      created_at: string;
      updated_at: string;
    }>()
    .map(
      (r): UserRecord => ({
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        passwordHash: r.password_hash,
        passwordSalt: r.password_salt,
        preferences: parseJsonPayload(r.preferences_json || '{}', `users:${r.id}`),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })
    );

  const workspaces = db
    .prepare(
      `SELECT id, name, timezone, language, is_demo, onboarding_completed, defaults_json, quotas_json, ai_kill_switch_enabled, created_by, created_at, updated_at
       FROM workspaces ORDER BY sort_order ASC, created_at ASC`
    )
    .all<{
      id: string;
      name: string;
      timezone: string;
      language: string;
      is_demo: number;
      onboarding_completed: number;
      defaults_json: string;
      quotas_json: string;
      ai_kill_switch_enabled: number;
      created_by: string;
      created_at: string;
      updated_at: string;
    }>()
    .map(
      (r): Workspace => ({
        id: r.id,
        name: r.name,
        timezone: r.timezone,
        language: r.language,
        isDemo: Boolean(r.is_demo),
        onboardingCompleted: Boolean(r.onboarding_completed),
        defaults: parseJsonPayload(r.defaults_json, `workspaces.defaults:${r.id}`),
        quotas: parseJsonPayload(r.quotas_json || '{}', `workspaces.quotas:${r.id}`),
        aiKillSwitchEnabled: Boolean(r.ai_kill_switch_enabled),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        createdBy: r.created_by,
      })
    );

  const members = db
    .prepare(
      `SELECT workspace_id, user_id, role, joined_at
       FROM workspace_members ORDER BY sort_order ASC, joined_at ASC`
    )
    .all<{
      workspace_id: string;
      user_id: string;
      role: WorkspaceMember['role'];
      joined_at: string;
    }>()
    .map(
      (r): WorkspaceMember => ({
        workspaceId: r.workspace_id,
        userId: r.user_id,
        role: r.role,
        joinedAt: r.joined_at,
      })
    );

  const sessions = db
    .prepare(
      `SELECT id, user_id, email, is_demo_session, token_hash, csrf_token_hash, user_agent, created_at, last_active_at, expires_at, revoked_at
       FROM sessions ORDER BY sort_order ASC, created_at ASC`
    )
    .all<{
      id: string;
      user_id: string;
      email: string;
      is_demo_session: number;
      token_hash: string;
      csrf_token_hash: string;
      user_agent: string;
      created_at: string;
      last_active_at: string;
      expires_at: string;
      revoked_at: string | null;
    }>()
    .map(
      (r): PersistedSession => ({
        id: r.id,
        userId: r.user_id,
        email: r.email,
        isDemoSession: Boolean(r.is_demo_session),
        tokenHash: r.token_hash,
        csrfTokenHash: r.csrf_token_hash || undefined,
        userAgent: r.user_agent,
        createdAt: r.created_at,
        lastActiveAt: r.last_active_at,
        expiresAt: r.expires_at,
        revokedAt: r.revoked_at,
      })
    );

  const loadPayloads = <T>(table: string, orderBy = 'sort_order ASC'): T[] =>
    db
      .prepare(`SELECT payload_json FROM ${table} ORDER BY ${orderBy}`)
      .all<{ payload_json: string }>()
      .map((r, idx) => parseJsonPayload<T>(r.payload_json, `${table}#${idx}`));

  const oauthPendingStates = db
    .prepare(
      `SELECT state, workspace_id, user_id, platform, code_verifier, redirect_uri, created_at, expires_at
       FROM oauth_pending_states ORDER BY sort_order ASC, created_at ASC`
    )
    .all<{
      state: string;
      workspace_id: string;
      user_id: string;
      platform: PlatformKey;
      code_verifier: string;
      redirect_uri: string;
      created_at: string;
      expires_at: string;
    }>()
    .map(
      (r): OAuthPendingState => ({
        state: r.state,
        workspaceId: r.workspace_id,
        userId: r.user_id,
        platform: r.platform,
        codeVerifier: r.code_verifier,
        redirectUri: r.redirect_uri,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
      })
    );

  const rawAnalyticsBatches = db
    .prepare(
      `SELECT id, workspace_id, platform, provenance, source_api, source_version, checksum_sha256, imported_by, imported_at, record_count, rejected_count, payload_summary, raw_payload_json
       FROM raw_analytics_batches ORDER BY sort_order ASC, imported_at ASC`
    )
    .all<{
      id: string;
      workspace_id: string;
      platform: PlatformKey;
      provenance: RawAnalyticsBatch['provenance'];
      source_api: string;
      source_version: string;
      checksum_sha256: string;
      imported_by: string;
      imported_at: string;
      record_count: number;
      rejected_count: number;
      payload_summary: string;
      raw_payload_json: string;
    }>()
    .map(
      (r): RawAnalyticsBatch => ({
        id: r.id,
        workspaceId: r.workspace_id,
        platform: r.platform,
        provenance: r.provenance,
        sourceApi: r.source_api,
        sourceVersion: r.source_version,
        checksumSha256: r.checksum_sha256,
        importedBy: r.imported_by,
        importedAt: r.imported_at,
        recordCount: Number(r.record_count),
        rejectedCount: Number(r.rejected_count),
        payloadSummary: r.payload_summary,
        rawPayload: parseJsonPayload<unknown>(r.raw_payload_json, `raw_analytics_batches:${r.id}`),
      })
    );

  const normalizedMetrics = db
    .prepare(
      `SELECT id, workspace_id, batch_id, platform, project_id, publish_job_id, external_post_id, post_title, metric_key, value, unit, period_start, period_end, aggregation_type, observed_at, provenance, source_api, source_definition, dedupe_key
       FROM normalized_metric_facts ORDER BY sort_order ASC, observed_at ASC`
    )
    .all<{
      id: string;
      workspace_id: string;
      batch_id: string;
      platform: PlatformKey;
      project_id: string | null;
      publish_job_id: string | null;
      external_post_id: string | null;
      post_title: string;
      metric_key: NormalizedMetricFact['metricKey'];
      value: number | null;
      unit: NormalizedMetricFact['unit'];
      period_start: string;
      period_end: string;
      aggregation_type: NormalizedMetricFact['aggregationType'];
      observed_at: string;
      provenance: NormalizedMetricFact['provenance'];
      source_api: string;
      source_definition: string;
      dedupe_key: string;
    }>()
    .map(
      (r): NormalizedMetricFact => ({
        id: r.id,
        workspaceId: r.workspace_id,
        batchId: r.batch_id,
        platform: r.platform,
        projectId: r.project_id,
        publishJobId: r.publish_job_id,
        externalPostId: r.external_post_id,
        postTitle: r.post_title,
        metricKey: r.metric_key,
        value: r.value === null || r.value === undefined ? null : Number(r.value),
        unit: r.unit,
        periodStart: r.period_start,
        periodEnd: r.period_end,
        aggregationType: r.aggregation_type,
        observedAt: r.observed_at,
        provenance: r.provenance,
        sourceApi: r.source_api,
        sourceDefinition: r.source_definition,
        dedupeKey: r.dedupe_key,
      })
    );

  const workspaceTombstones = db
    .prepare(
      `SELECT workspace_id, deleted_at, deleted_by_user_id, media_purge_job_id, purged_asset_count
       FROM workspace_tombstones ORDER BY sort_order ASC, deleted_at ASC`
    )
    .all<{
      workspace_id: string;
      deleted_at: string;
      deleted_by_user_id: string;
      media_purge_job_id: string | null;
      purged_asset_count: number;
    }>()
    .map(
      (r): WorkspaceTombstone => ({
        workspaceId: r.workspace_id,
        deletedAt: r.deleted_at,
        deletedByUserId: r.deleted_by_user_id,
        mediaPurgeJobId: r.media_purge_job_id,
        purgedAssetCount: Number(r.purged_asset_count),
      })
    );

  const quarantinedRecords = db
    .prepare(
      `SELECT collection, reason, quarantined_at, raw_json
       FROM quarantined_records ORDER BY sort_order ASC, id ASC`
    )
    .all<{
      collection: string;
      reason: string;
      quarantined_at: string;
      raw_json: string;
    }>()
    .map(
      (r): QuarantinedRecord => ({
        collection: r.collection,
        reason: r.reason,
        quarantinedAt: r.quarantined_at,
        raw: parseJsonPayload<unknown>(r.raw_json, 'quarantined_records'),
      })
    );

  const migrationReports = loadPayloads<MigrationReport>('migration_reports', 'sort_order ASC, id ASC');

  return {
    schemaVersion,
    users,
    workspaces,
    members,
    channels: loadPayloads<ChannelProfile>('channels'),
    ideas: loadPayloads<Idea>('ideas'),
    projects: loadPayloads<ContentProject>('projects'),
    researchSources: loadPayloads<ResearchSource>('research_sources'),
    researchClaims: loadPayloads<ResearchClaim>('research_claims'),
    scriptVersions: loadPayloads<ScriptVersion>('script_versions'),
    storyboardScenes: loadPayloads<StoryboardScene>('storyboard_scenes'),
    assets: loadPayloads<Asset>('assets'),
    platformVariants: loadPayloads<PlatformVariant>('platform_variants'),
    publishJobs: loadPayloads<PublishJob>('publish_jobs'),
    activityEvents: loadPayloads<ActivityEvent>('activity_events'),
    auditEvents: loadPayloads<AuditEvent>('audit_events'),
    sessions,
    socialConnections: loadPayloads<SocialConnectionRecord>('social_connections'),
    oauthPendingStates,
    backgroundJobs: loadPayloads<BackgroundJob>('background_jobs'),
    rawAnalyticsBatches,
    normalizedMetrics,
    analyticsSnapshots: loadPayloads<AnalyticsSnapshot>('analytics_snapshots'),
    comments: loadPayloads<CommentRecord>('comments'),
    notifications: loadPayloads<NotificationItem>('notifications'),
    invitations: loadPayloads<WorkspaceInvitation>('workspace_invitations'),
    aiUsageLogs: loadPayloads<AIUsageLog>('ai_usage_logs'),
    workspaceTombstones,
    quarantinedRecords,
    migrationReports,
  };
}

interface TableSyncSpec<T> {
  table: string;
  pkColumns: string[];
  getRows: (state: DatabaseState) => T[];
  getKey: (item: T) => string;
  getDeleteParams: (key: string) => SqliteInputParam[];
  upsertSql: string;
  getUpsertParams: (item: T, sortOrder: number) => SqliteInputParam[];
}

const SINGLE_PK_SPECS: Array<TableSyncSpec<unknown>> = [
  {
    table: 'users',
    pkColumns: ['id'],
    getRows: (s) => s.users,
    getKey: (u) => (u as UserRecord).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO users (id, email, display_name, password_hash, password_salt, preferences_json, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        email = excluded.email,
        display_name = excluded.display_name,
        password_hash = excluded.password_hash,
        password_salt = excluded.password_salt,
        preferences_json = excluded.preferences_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const u = raw as UserRecord;
      return [
        u.id,
        u.email,
        u.displayName,
        u.passwordHash,
        u.passwordSalt,
        JSON.stringify(u.preferences || {}),
        u.createdAt,
        u.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'workspaces',
    pkColumns: ['id'],
    getRows: (s) => s.workspaces,
    getKey: (w) => (w as Workspace).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO workspaces (id, name, timezone, language, is_demo, onboarding_completed, defaults_json, quotas_json, ai_kill_switch_enabled, created_by, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        timezone = excluded.timezone,
        language = excluded.language,
        is_demo = excluded.is_demo,
        onboarding_completed = excluded.onboarding_completed,
        defaults_json = excluded.defaults_json,
        quotas_json = excluded.quotas_json,
        ai_kill_switch_enabled = excluded.ai_kill_switch_enabled,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const w = raw as Workspace;
      return [
        w.id,
        w.name,
        w.timezone,
        w.language,
        Boolean(w.isDemo),
        Boolean(w.onboardingCompleted),
        JSON.stringify(w.defaults),
        JSON.stringify(w.quotas || {}),
        Boolean(w.aiKillSwitchEnabled),
        w.createdBy,
        w.createdAt,
        w.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'sessions',
    pkColumns: ['id'],
    getRows: (s) => s.sessions,
    getKey: (item) => (item as PersistedSession).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO sessions (id, user_id, email, is_demo_session, token_hash, csrf_token_hash, user_agent, created_at, last_active_at, expires_at, revoked_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        user_id = excluded.user_id,
        email = excluded.email,
        is_demo_session = excluded.is_demo_session,
        token_hash = excluded.token_hash,
        csrf_token_hash = excluded.csrf_token_hash,
        user_agent = excluded.user_agent,
        created_at = excluded.created_at,
        last_active_at = excluded.last_active_at,
        expires_at = excluded.expires_at,
        revoked_at = excluded.revoked_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const item = raw as PersistedSession;
      return [
        item.id,
        item.userId,
        item.email,
        Boolean(item.isDemoSession),
        item.tokenHash,
        item.csrfTokenHash || '',
        item.userAgent,
        item.createdAt,
        item.lastActiveAt,
        item.expiresAt,
        item.revokedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'workspace_members',
    pkColumns: ['workspace_id', 'user_id'],
    getRows: (s) => s.members,
    getKey: (m) => {
      const mem = m as WorkspaceMember;
      return `${mem.workspaceId}\u0000${mem.userId}`;
    },
    getDeleteParams: (k) => k.split('\u0000'),
    upsertSql: `
      INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, sort_order)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, user_id) DO UPDATE SET
        role = excluded.role,
        joined_at = excluded.joined_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const m = raw as WorkspaceMember;
      return [m.workspaceId, m.userId, m.role, m.joinedAt, sortOrder];
    },
  },
  {
    table: 'workspace_invitations',
    pkColumns: ['id'],
    getRows: (s) => s.invitations,
    getKey: (inv) => (inv as WorkspaceInvitation).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO workspace_invitations (id, workspace_id, email, role, status, token_hash, delivery_status, invited_by, accepted_by_user_id, accepted_at, revoked_at, created_at, expires_at, payload_json, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        email = excluded.email,
        role = excluded.role,
        status = excluded.status,
        token_hash = excluded.token_hash,
        delivery_status = excluded.delivery_status,
        invited_by = excluded.invited_by,
        accepted_by_user_id = excluded.accepted_by_user_id,
        accepted_at = excluded.accepted_at,
        revoked_at = excluded.revoked_at,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at,
        payload_json = excluded.payload_json,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const inv = raw as WorkspaceInvitation;
      return [
        inv.id,
        inv.workspaceId,
        inv.email,
        inv.role,
        inv.status,
        inv.tokenHash || null,
        inv.deliveryStatus || 'LINK_ONLY_EMAIL_NOT_CONFIGURED',
        inv.invitedBy,
        inv.acceptedByUserId || null,
        inv.acceptedAt || null,
        inv.revokedAt || null,
        inv.createdAt,
        inv.expiresAt,
        JSON.stringify(inv),
        sortOrder,
      ];
    },
  },
  {
    table: 'channels',
    pkColumns: ['id'],
    getRows: (s) => s.channels,
    getKey: (c) => (c as ChannelProfile).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO channels (id, workspace_id, primary_platform, name, handle, payload_json, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        primary_platform = excluded.primary_platform,
        name = excluded.name,
        handle = excluded.handle,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const c = raw as ChannelProfile;
      return [
        c.id,
        c.workspaceId,
        c.primaryPlatform,
        c.name,
        c.handle || '',
        JSON.stringify(c),
        c.createdAt,
        c.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'ideas',
    pkColumns: ['id'],
    getRows: (s) => s.ideas,
    getKey: (i) => (i as Idea).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO ideas (id, workspace_id, title, status, priority, converted_project_id, payload_json, created_by, updated_by, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        title = excluded.title,
        status = excluded.status,
        priority = excluded.priority,
        converted_project_id = excluded.converted_project_id,
        payload_json = excluded.payload_json,
        created_by = excluded.created_by,
        updated_by = excluded.updated_by,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const i = raw as Idea;
      return [
        i.id,
        i.workspaceId,
        i.title,
        i.status,
        i.priority,
        i.convertedProjectId,
        JSON.stringify(i),
        i.createdBy,
        i.updatedBy,
        i.createdAt,
        i.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'projects',
    pkColumns: ['id'],
    getRows: (s) => s.projects,
    getKey: (p) => (p as ContentProject).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO projects (id, workspace_id, channel_id, source_idea_id, title, status, content_assistance_mode, version, payload_json, created_by, updated_by, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        channel_id = excluded.channel_id,
        source_idea_id = excluded.source_idea_id,
        title = excluded.title,
        status = excluded.status,
        content_assistance_mode = excluded.content_assistance_mode,
        version = excluded.version,
        payload_json = excluded.payload_json,
        created_by = excluded.created_by,
        updated_by = excluded.updated_by,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const p = raw as ContentProject;
      return [
        p.id,
        p.workspaceId,
        p.channelId,
        p.sourceIdeaId,
        p.title,
        p.status,
        p.contentAssistanceMode,
        p.version,
        JSON.stringify(p),
        p.createdBy,
        p.updatedBy,
        p.createdAt,
        p.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'research_sources',
    pkColumns: ['id'],
    getRows: (s) => s.researchSources,
    getKey: (r) => (r as ResearchSource).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO research_sources (id, workspace_id, project_id, payload_json, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const r = raw as ResearchSource;
      return [r.id, r.workspaceId, r.projectId, JSON.stringify(r), r.createdAt, r.updatedAt, sortOrder];
    },
  },
  {
    table: 'research_claims',
    pkColumns: ['id'],
    getRows: (s) => s.researchClaims,
    getKey: (r) => (r as ResearchClaim).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO research_claims (id, workspace_id, project_id, verification_status, payload_json, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        verification_status = excluded.verification_status,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const r = raw as ResearchClaim;
      return [
        r.id,
        r.workspaceId,
        r.projectId,
        r.verificationStatus,
        JSON.stringify(r),
        r.createdAt,
        r.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'script_versions',
    pkColumns: ['id'],
    getRows: (s) => s.scriptVersions,
    getKey: (r) => (r as ScriptVersion).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO script_versions (id, workspace_id, project_id, version_number, review_state, payload_json, created_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        version_number = excluded.version_number,
        review_state = excluded.review_state,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const r = raw as ScriptVersion;
      return [
        r.id,
        r.workspaceId,
        r.projectId,
        r.versionNumber,
        r.reviewState,
        JSON.stringify(r),
        r.createdAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'storyboard_scenes',
    pkColumns: ['id'],
    getRows: (s) => s.storyboardScenes,
    getKey: (r) => (r as StoryboardScene).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO storyboard_scenes (id, workspace_id, project_id, scene_number, payload_json, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        scene_number = excluded.scene_number,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const r = raw as StoryboardScene;
      return [
        r.id,
        r.workspaceId,
        r.projectId,
        r.sceneNumber,
        JSON.stringify(r),
        r.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'assets',
    pkColumns: ['id'],
    getRows: (s) => s.assets,
    getKey: (a) => (a as Asset).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO assets (id, workspace_id, project_id, asset_type, detected_mime_type, size_bytes, checksum_sha256, storage_rel_path, deleted_at, payload_json, created_by, created_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        asset_type = excluded.asset_type,
        detected_mime_type = excluded.detected_mime_type,
        size_bytes = excluded.size_bytes,
        checksum_sha256 = excluded.checksum_sha256,
        storage_rel_path = excluded.storage_rel_path,
        deleted_at = excluded.deleted_at,
        payload_json = excluded.payload_json,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const a = raw as Asset;
      return [
        a.id,
        a.workspaceId,
        a.projectId,
        a.assetType,
        a.detectedMimeType,
        a.sizeBytes,
        a.checksumSha256,
        a.storageRelPath,
        a.deletedAt,
        JSON.stringify(a),
        a.createdBy,
        a.createdAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'platform_variants',
    pkColumns: ['id'],
    getRows: (s) => s.platformVariants,
    getKey: (v) => (v as PlatformVariant).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO platform_variants (id, workspace_id, project_id, platform, authoring_mode, approval_state, version, payload_json, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        platform = excluded.platform,
        authoring_mode = excluded.authoring_mode,
        approval_state = excluded.approval_state,
        version = excluded.version,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const v = raw as PlatformVariant;
      return [
        v.id,
        v.workspaceId,
        v.projectId,
        v.platform,
        v.authoringMode,
        v.approvalState,
        v.version,
        JSON.stringify(v),
        v.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'publish_jobs',
    pkColumns: ['id'],
    getRows: (s) => s.publishJobs,
    getKey: (pj) => (pj as PublishJob).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO publish_jobs (id, workspace_id, project_id, platform, delivery_mode, asset_id, variant_id, status, planned_date, timezone, idempotency_key, payload_json, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        platform = excluded.platform,
        delivery_mode = excluded.delivery_mode,
        asset_id = excluded.asset_id,
        variant_id = excluded.variant_id,
        status = excluded.status,
        planned_date = excluded.planned_date,
        timezone = excluded.timezone,
        idempotency_key = excluded.idempotency_key,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const pj = raw as PublishJob;
      return [
        pj.id,
        pj.workspaceId,
        pj.projectId,
        pj.platform,
        pj.deliveryMode,
        pj.assetId,
        pj.variantId,
        pj.status,
        pj.plannedDate,
        pj.timezone,
        pj.idempotencyKey || null,
        JSON.stringify(pj),
        pj.createdAt,
        pj.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'social_connections',
    pkColumns: ['id'],
    getRows: (s) => s.socialConnections,
    getKey: (sc) => (sc as SocialConnectionRecord).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO social_connections (id, workspace_id, platform, status, account_id, account_handle, encrypted_access_token_json, encrypted_refresh_token_json, token_expires_at, payload_json, created_at, updated_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        platform = excluded.platform,
        status = excluded.status,
        account_id = excluded.account_id,
        account_handle = excluded.account_handle,
        encrypted_access_token_json = excluded.encrypted_access_token_json,
        encrypted_refresh_token_json = excluded.encrypted_refresh_token_json,
        token_expires_at = excluded.token_expires_at,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const sc = raw as SocialConnectionRecord;
      return [
        sc.id,
        sc.workspaceId,
        sc.platform,
        sc.status,
        sc.accountId,
        sc.accountHandle,
        JSON.stringify(sc.encryptedAccessToken),
        sc.encryptedRefreshToken ? JSON.stringify(sc.encryptedRefreshToken) : null,
        sc.tokenExpiresAt,
        JSON.stringify(sc),
        sc.createdAt,
        sc.updatedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'oauth_pending_states',
    pkColumns: ['state'],
    getRows: (s) => s.oauthPendingStates,
    getKey: (o) => (o as OAuthPendingState).state,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO oauth_pending_states (state, workspace_id, user_id, platform, code_verifier, redirect_uri, created_at, expires_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(state) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        user_id = excluded.user_id,
        platform = excluded.platform,
        code_verifier = excluded.code_verifier,
        redirect_uri = excluded.redirect_uri,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const o = raw as OAuthPendingState;
      return [
        o.state,
        o.workspaceId,
        o.userId,
        o.platform,
        o.codeVerifier,
        o.redirectUri,
        o.createdAt,
        o.expiresAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'background_jobs',
    pkColumns: ['id'],
    getRows: (s) => s.backgroundJobs,
    getKey: (bj) => (bj as BackgroundJob).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO background_jobs (id, workspace_id, type, platform, entity_id, idempotency_key, status, attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, heartbeat_at, cancel_requested_at, payload_json, last_error_code, last_error_message, result_summary, created_by, created_at, updated_at, started_at, completed_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        type = excluded.type,
        platform = excluded.platform,
        entity_id = excluded.entity_id,
        idempotency_key = excluded.idempotency_key,
        status = excluded.status,
        attempts = excluded.attempts,
        max_attempts = excluded.max_attempts,
        next_run_at = excluded.next_run_at,
        lease_owner = excluded.lease_owner,
        lease_expires_at = excluded.lease_expires_at,
        heartbeat_at = excluded.heartbeat_at,
        cancel_requested_at = excluded.cancel_requested_at,
        payload_json = excluded.payload_json,
        last_error_code = excluded.last_error_code,
        last_error_message = excluded.last_error_message,
        result_summary = excluded.result_summary,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        started_at = excluded.started_at,
        completed_at = excluded.completed_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const bj = raw as BackgroundJob;
      return [
        bj.id,
        bj.workspaceId,
        bj.type,
        bj.platform,
        bj.entityId,
        bj.idempotencyKey,
        bj.status,
        bj.attempts,
        bj.maxAttempts,
        bj.nextRunAt,
        bj.leaseOwner || null,
        bj.leaseExpiresAt || null,
        bj.heartbeatAt || null,
        bj.cancelRequestedAt || null,
        JSON.stringify(bj),
        bj.lastErrorCode,
        bj.lastErrorMessage,
        bj.resultSummary,
        bj.createdBy,
        bj.createdAt,
        bj.updatedAt,
        bj.startedAt,
        bj.completedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'raw_analytics_batches',
    pkColumns: ['id'],
    getRows: (s) => s.rawAnalyticsBatches,
    getKey: (rb) => (rb as RawAnalyticsBatch).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO raw_analytics_batches (id, workspace_id, platform, provenance, source_api, source_version, checksum_sha256, imported_by, imported_at, record_count, rejected_count, payload_summary, raw_payload_json, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        platform = excluded.platform,
        provenance = excluded.provenance,
        source_api = excluded.source_api,
        source_version = excluded.source_version,
        checksum_sha256 = excluded.checksum_sha256,
        imported_by = excluded.imported_by,
        imported_at = excluded.imported_at,
        record_count = excluded.record_count,
        rejected_count = excluded.rejected_count,
        payload_summary = excluded.payload_summary,
        raw_payload_json = excluded.raw_payload_json,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const rb = raw as RawAnalyticsBatch;
      return [
        rb.id,
        rb.workspaceId,
        rb.platform,
        rb.provenance,
        rb.sourceApi,
        rb.sourceVersion,
        rb.checksumSha256,
        rb.importedBy,
        rb.importedAt,
        rb.recordCount,
        rb.rejectedCount,
        rb.payloadSummary,
        JSON.stringify(rb.rawPayload),
        sortOrder,
      ];
    },
  },
  {
    table: 'normalized_metric_facts',
    pkColumns: ['id'],
    getRows: (s) => s.normalizedMetrics,
    getKey: (mf) => (mf as NormalizedMetricFact).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO normalized_metric_facts (id, workspace_id, batch_id, platform, project_id, publish_job_id, external_post_id, post_title, metric_key, value, unit, period_start, period_end, aggregation_type, observed_at, provenance, source_api, source_definition, dedupe_key, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        batch_id = excluded.batch_id,
        platform = excluded.platform,
        project_id = excluded.project_id,
        publish_job_id = excluded.publish_job_id,
        external_post_id = excluded.external_post_id,
        post_title = excluded.post_title,
        metric_key = excluded.metric_key,
        value = excluded.value,
        unit = excluded.unit,
        period_start = excluded.period_start,
        period_end = excluded.period_end,
        aggregation_type = excluded.aggregation_type,
        observed_at = excluded.observed_at,
        provenance = excluded.provenance,
        source_api = excluded.source_api,
        source_definition = excluded.source_definition,
        dedupe_key = excluded.dedupe_key,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const mf = raw as NormalizedMetricFact;
      return [
        mf.id,
        mf.workspaceId,
        mf.batchId,
        mf.platform,
        mf.projectId,
        mf.publishJobId,
        mf.externalPostId,
        mf.postTitle,
        mf.metricKey,
        mf.value,
        mf.unit,
        mf.periodStart,
        mf.periodEnd,
        mf.aggregationType,
        mf.observedAt,
        mf.provenance,
        mf.sourceApi,
        mf.sourceDefinition,
        mf.dedupeKey,
        sortOrder,
      ];
    },
  },
  {
    table: 'analytics_snapshots',
    pkColumns: ['id'],
    getRows: (s) => s.analyticsSnapshots,
    getKey: (sn) => (sn as AnalyticsSnapshot).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO analytics_snapshots (id, workspace_id, batch_id, platform, external_post_id, observed_at, dedupe_key, payload_json, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        batch_id = excluded.batch_id,
        platform = excluded.platform,
        external_post_id = excluded.external_post_id,
        observed_at = excluded.observed_at,
        dedupe_key = excluded.dedupe_key,
        payload_json = excluded.payload_json,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const sn = raw as AnalyticsSnapshot;
      return [
        sn.id,
        sn.workspaceId,
        sn.batchId || null,
        sn.platform,
        sn.externalPostId,
        sn.observedAt,
        sn.dedupeKey || null,
        JSON.stringify(sn),
        sortOrder,
      ];
    },
  },
  {
    table: 'comments',
    pkColumns: ['id'],
    getRows: (s) => s.comments,
    getKey: (c) => (c as CommentRecord).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO comments (id, workspace_id, platform, source_comment_id, status, provider_reply_id, payload_json, synced_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        platform = excluded.platform,
        source_comment_id = excluded.source_comment_id,
        status = excluded.status,
        provider_reply_id = excluded.provider_reply_id,
        payload_json = excluded.payload_json,
        synced_at = excluded.synced_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const c = raw as CommentRecord;
      return [
        c.id,
        c.workspaceId,
        c.platform,
        c.sourceCommentId,
        c.status,
        c.providerReplyId || null,
        JSON.stringify(c),
        c.syncedAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'notifications',
    pkColumns: ['id'],
    getRows: (s) => s.notifications,
    getKey: (n) => (n as NotificationItem).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO notifications (id, workspace_id, level, read_at, payload_json, created_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        level = excluded.level,
        read_at = excluded.read_at,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const n = raw as NotificationItem;
      return [n.id, n.workspaceId, n.level, n.readAt, JSON.stringify(n), n.createdAt, sortOrder];
    },
  },
  {
    table: 'ai_usage_logs',
    pkColumns: ['id'],
    getRows: (s) => s.aiUsageLogs,
    getKey: (l) => (l as AIUsageLog).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO ai_usage_logs (id, workspace_id, user_id, task_name, status, payload_json, created_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        user_id = excluded.user_id,
        task_name = excluded.task_name,
        status = excluded.status,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const l = raw as AIUsageLog;
      return [l.id, l.workspaceId, l.userId, l.taskName, l.status, JSON.stringify(l), l.createdAt, sortOrder];
    },
  },
  {
    table: 'activity_events',
    pkColumns: ['id'],
    getRows: (s) => s.activityEvents,
    getKey: (e) => (e as ActivityEvent).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO activity_events (id, workspace_id, project_id, payload_json, created_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        project_id = excluded.project_id,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const e = raw as ActivityEvent;
      return [e.id, e.workspaceId, e.projectId, JSON.stringify(e), e.createdAt, sortOrder];
    },
  },
  {
    table: 'audit_events',
    pkColumns: ['id'],
    getRows: (s) => s.auditEvents,
    getKey: (e) => (e as AuditEvent).id,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO audit_events (id, workspace_id, actor_id, action, entity_type, entity_id, payload_json, created_at, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        actor_id = excluded.actor_id,
        action = excluded.action,
        entity_type = excluded.entity_type,
        entity_id = excluded.entity_id,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const e = raw as AuditEvent;
      return [
        e.id,
        e.workspaceId,
        e.actorId,
        e.action,
        e.entityType,
        e.entityId,
        JSON.stringify(e),
        e.createdAt,
        sortOrder,
      ];
    },
  },
  {
    table: 'workspace_tombstones',
    pkColumns: ['workspace_id'],
    getRows: (s) => s.workspaceTombstones,
    getKey: (t) => (t as WorkspaceTombstone).workspaceId,
    getDeleteParams: (k) => [k],
    upsertSql: `
      INSERT INTO workspace_tombstones (workspace_id, deleted_at, deleted_by_user_id, media_purge_job_id, purged_asset_count, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        deleted_at = excluded.deleted_at,
        deleted_by_user_id = excluded.deleted_by_user_id,
        media_purge_job_id = excluded.media_purge_job_id,
        purged_asset_count = excluded.purged_asset_count,
        sort_order = excluded.sort_order
    `,
    getUpsertParams: (raw, sortOrder) => {
      const t = raw as WorkspaceTombstone;
      return [
        t.workspaceId,
        t.deletedAt,
        t.deletedByUserId,
        t.mediaPurgeJobId,
        t.purgedAssetCount,
        sortOrder,
      ];
    },
  },
];

export type SqliteSyncSnapshot = Map<string, Map<string, string>>;

export function buildSqliteSyncSnapshot(state: DatabaseState): SqliteSyncSnapshot {
  const snapshot: SqliteSyncSnapshot = new Map();
  for (const spec of SINGLE_PK_SPECS) {
    const tableMap = new Map<string, string>();
    const rows = spec.getRows(state);
    rows.forEach((item, index) => {
      const key = spec.getKey(item);
      tableMap.set(key, `${index}:${JSON.stringify(item)}`);
    });
    snapshot.set(spec.table, tableMap);
  }
  snapshot.set(
    '__meta__',
    new Map([
      ['schemaVersion', String(state.schemaVersion)],
      ['quarantinedRecords', JSON.stringify(state.quarantinedRecords)],
      ['migrationReports', JSON.stringify(state.migrationReports)],
    ])
  );
  return snapshot;
}

export function syncStateToSqlite(
  db: SqliteDatabase,
  state: DatabaseState,
  previousSnapshot?: SqliteSyncSnapshot | null
): SqliteSyncSnapshot {
  const nextSnapshot = buildSqliteSyncSnapshot(state);

  db.transaction(() => {
    // 1. Delete removed rows in reverse topological order (children before parents)
    for (let i = SINGLE_PK_SPECS.length - 1; i >= 0; i--) {
      const spec = SINGLE_PK_SPECS[i];
      const nextTable = nextSnapshot.get(spec.table)!;
      const prevTable = previousSnapshot?.get(spec.table);

      const whereClause = spec.pkColumns.map((col) => `${col} = ?`).join(' AND ');
      const deleteStmt = db.prepare(`DELETE FROM ${spec.table} WHERE ${whereClause}`);

      if (prevTable) {
        for (const prevKey of prevTable.keys()) {
          if (!nextTable.has(prevKey)) {
            deleteStmt.run(...spec.getDeleteParams(prevKey));
          }
        }
      } else {
        // No in-memory baseline (e.g. cold overwrite): query current PKs from SQLite and remove stale ones
        const selectCols = spec.pkColumns.join(', ');
        const existingRows = db.prepare(`SELECT ${selectCols} FROM ${spec.table}`).all<Record<string, unknown>>();
        for (const row of existingRows) {
          const existingKey = spec.pkColumns.map((col) => String(row[col])).join('\u0000');
          if (!nextTable.has(existingKey)) {
            deleteStmt.run(...spec.getDeleteParams(existingKey));
          }
        }
      }
    }

    // 2. Upsert new or modified rows in topological order (parents before children)
    for (const spec of SINGLE_PK_SPECS) {
      const rows = spec.getRows(state);
      const nextTable = nextSnapshot.get(spec.table)!;
      const prevTable = previousSnapshot?.get(spec.table);
      const upsertStmt = db.prepare(spec.upsertSql);

      rows.forEach((item, index) => {
        const key = spec.getKey(item);
        const fingerprint = nextTable.get(key)!;
        if (!prevTable || prevTable.get(key) !== fingerprint) {
          upsertStmt.run(...spec.getUpsertParams(item, index));
        }
      });
    }

    // 3. Sync append-only/meta collections when changed
    const prevMeta = previousSnapshot?.get('__meta__');
    const nextMeta = nextSnapshot.get('__meta__')!;

    if (!prevMeta || prevMeta.get('quarantinedRecords') !== nextMeta.get('quarantinedRecords')) {
      db.exec('DELETE FROM quarantined_records');
      const ins = db.prepare(
        'INSERT INTO quarantined_records (collection, reason, quarantined_at, raw_json, sort_order) VALUES (?, ?, ?, ?, ?)'
      );
      state.quarantinedRecords.forEach((q, idx) => {
        ins.run(q.collection, q.reason, q.quarantinedAt, JSON.stringify(q.raw), idx);
      });
    }

    if (!prevMeta || prevMeta.get('migrationReports') !== nextMeta.get('migrationReports')) {
      db.exec('DELETE FROM migration_reports');
      const ins = db.prepare(
        'INSERT INTO migration_reports (from_schema_version, to_schema_version, migrated_at, payload_json, sort_order) VALUES (?, ?, ?, ?, ?)'
      );
      state.migrationReports.forEach((r, idx) => {
        ins.run(r.fromSchemaVersion, r.toSchemaVersion, r.migratedAt, JSON.stringify(r), idx);
      });
    }

    if (!prevMeta || prevMeta.get('schemaVersion') !== nextMeta.get('schemaVersion')) {
      db.prepare(
        `INSERT INTO store_meta (key, value) VALUES ('schema_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(String(state.schemaVersion));
    }

    db.prepare(
      `INSERT INTO store_meta (key, value) VALUES ('updated_at', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(new Date().toISOString());
  }, 'IMMEDIATE');

  return nextSnapshot;
}

// ============================================================================
// Targeted Data Access Helpers (for direct queries, workers & rate limiting)
// ============================================================================

export function findSessionByTokenHashSqlite(
  db: SqliteDatabase,
  tokenHash: string
): PersistedSession | null {
  const r = db
    .prepare(
      `SELECT id, user_id, email, is_demo_session, token_hash, csrf_token_hash, user_agent, created_at, last_active_at, expires_at, revoked_at
       FROM sessions WHERE token_hash = ? LIMIT 1`
    )
    .get<{
      id: string;
      user_id: string;
      email: string;
      is_demo_session: number;
      token_hash: string;
      csrf_token_hash: string;
      user_agent: string;
      created_at: string;
      last_active_at: string;
      expires_at: string;
      revoked_at: string | null;
    }>(tokenHash);

  if (!r) return null;
  return {
    id: r.id,
    userId: r.user_id,
    email: r.email,
    isDemoSession: Boolean(r.is_demo_session),
    tokenHash: r.token_hash,
    csrfTokenHash: r.csrf_token_hash || undefined,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    lastActiveAt: r.last_active_at,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
  };
}

export function listProjectsByWorkspaceSqlite(
  db: SqliteDatabase,
  workspaceId: string
): ContentProject[] {
  return db
    .prepare('SELECT payload_json FROM projects WHERE workspace_id = ? ORDER BY updated_at DESC, sort_order ASC')
    .all<{ payload_json: string }>(workspaceId)
    .map((r, idx) => parseJsonPayload<ContentProject>(r.payload_json, `projects:${workspaceId}:${idx}`));
}

export function getProjectBundleSqlite(
  db: SqliteDatabase,
  workspaceId: string,
  projectId: string
): ProjectBundle | null {
  const projRow = db
    .prepare('SELECT payload_json FROM projects WHERE id = ? AND workspace_id = ? LIMIT 1')
    .get<{ payload_json: string }>(projectId, workspaceId);
  if (!projRow) return null;

  const readByProj = <T>(table: string, orderBy = 'sort_order ASC'): T[] =>
    db
      .prepare(`SELECT payload_json FROM ${table} WHERE workspace_id = ? AND project_id = ? ORDER BY ${orderBy}`)
      .all<{ payload_json: string }>(workspaceId, projectId)
      .map((r, idx) => parseJsonPayload<T>(r.payload_json, `${table}:${projectId}:${idx}`));

  return {
    project: parseJsonPayload<ContentProject>(projRow.payload_json, `projects:${projectId}`),
    sources: readByProj<ResearchSource>('research_sources'),
    claims: readByProj<ResearchClaim>('research_claims'),
    scriptVersions: readByProj<ScriptVersion>('script_versions', 'version_number DESC'),
    storyboardScenes: readByProj<StoryboardScene>('storyboard_scenes', 'scene_number ASC'),
    platformVariants: readByProj<PlatformVariant>('platform_variants'),
    assets: readByProj<Asset>('assets', 'created_at DESC').filter((a) => !a.deletedAt),
    publishJobs: readByProj<PublishJob>('publish_jobs', 'updated_at DESC'),
  };
}

export function upsertProjectSqlite(db: SqliteDatabase, p: ContentProject): void {
  db.prepare(
    `INSERT INTO projects (id, workspace_id, channel_id, source_idea_id, title, status, content_assistance_mode, version, payload_json, created_by, updated_by, created_at, updated_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(id) DO UPDATE SET
       workspace_id = excluded.workspace_id,
       channel_id = excluded.channel_id,
       source_idea_id = excluded.source_idea_id,
       title = excluded.title,
       status = excluded.status,
       content_assistance_mode = excluded.content_assistance_mode,
       version = excluded.version,
       payload_json = excluded.payload_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(
    p.id,
    p.workspaceId,
    p.channelId,
    p.sourceIdeaId,
    p.title,
    p.status,
    p.contentAssistanceMode,
    p.version,
    JSON.stringify(p),
    p.createdBy,
    p.updatedBy,
    p.createdAt,
    p.updatedAt
  );
}

export function upsertResearchClaimSqlite(db: SqliteDatabase, claim: ResearchClaim): void {
  db.prepare(
    `INSERT INTO research_claims (id, workspace_id, project_id, verification_status, payload_json, created_at, updated_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(id) DO UPDATE SET
       verification_status = excluded.verification_status,
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`
  ).run(
    claim.id,
    claim.workspaceId,
    claim.projectId,
    claim.verificationStatus,
    JSON.stringify(claim),
    claim.createdAt,
    claim.updatedAt
  );
}

export function upsertIdeaSqlite(db: SqliteDatabase, idea: Idea): void {
  db.prepare(
    `INSERT INTO ideas (id, workspace_id, title, status, priority, converted_project_id, payload_json, created_by, updated_by, created_at, updated_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       status = excluded.status,
       priority = excluded.priority,
       converted_project_id = excluded.converted_project_id,
       payload_json = excluded.payload_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(
    idea.id,
    idea.workspaceId,
    idea.title,
    idea.status,
    idea.priority,
    idea.convertedProjectId,
    JSON.stringify(idea),
    idea.createdBy,
    idea.updatedBy,
    idea.createdAt,
    idea.updatedAt
  );
}

export function claimNextBackgroundJobSqlite(
  db: SqliteDatabase,
  workerId: string,
  leaseSeconds = 120
): BackgroundJob | null {
  return db.transaction(() => {
    const nowIso = new Date().toISOString();
    const leaseUntilIso = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    const row = db
      .prepare(
        `SELECT payload_json, attempts, started_at
         FROM background_jobs
         WHERE (status IN ('PENDING', 'RETRY_SCHEDULED') AND next_run_at <= ?)
            OR (status = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
         ORDER BY next_run_at ASC, sort_order ASC
         LIMIT 1`
      )
      .get<{ payload_json: string; attempts: number; started_at: string | null }>(nowIso, nowIso);

    if (!row) return null;
    const job = parseJsonPayload<BackgroundJob>(row.payload_json, 'claimNextBackgroundJobSqlite');
    const nextAttempts = Number(row.attempts) + 1;
    const updatedJob: BackgroundJob = {
      ...job,
      status: 'RUNNING',
      attempts: nextAttempts,
      leaseOwner: workerId,
      leaseExpiresAt: leaseUntilIso,
      heartbeatAt: nowIso,
      startedAt: job.startedAt || nowIso,
      updatedAt: nowIso,
    };

    db.prepare(
      `UPDATE background_jobs
       SET status = 'RUNNING',
           attempts = ?,
           lease_owner = ?,
           lease_expires_at = ?,
           heartbeat_at = ?,
           started_at = COALESCE(started_at, ?),
           updated_at = ?,
           payload_json = ?
       WHERE id = ?`
    ).run(
      nextAttempts,
      workerId,
      leaseUntilIso,
      nowIso,
      nowIso,
      nowIso,
      JSON.stringify(updatedJob),
      updatedJob.id
    );

    return updatedJob;
  }, 'IMMEDIATE');
}

export class SqliteRateLimitStore implements RateLimitStore {
  constructor(private readonly db: SqliteDatabase) {}

  async increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult> {
    const now = Date.now();
    const resetIso = new Date(now + windowMs).toISOString();
    const nowIso = new Date(now).toISOString();

    const row = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO rate_limit_buckets (bucket_key, count, reset_at)
           VALUES (?, 1, ?)
           ON CONFLICT(bucket_key) DO UPDATE SET
             count = CASE WHEN rate_limit_buckets.reset_at <= ? THEN 1 ELSE rate_limit_buckets.count + 1 END,
             reset_at = CASE WHEN rate_limit_buckets.reset_at <= ? THEN ? ELSE rate_limit_buckets.reset_at END`
        )
        .run(key, resetIso, nowIso, nowIso, resetIso);

      return this.db
        .prepare('SELECT count, reset_at FROM rate_limit_buckets WHERE bucket_key = ?')
        .get<{ count: number; reset_at: string }>(key);
    }, 'IMMEDIATE');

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

  reset(): void {
    this.db.exec('DELETE FROM rate_limit_buckets');
  }
}

export function checkSqliteReadiness(
  env: NodeJS.ProcessEnv = process.env,
  migrationsDir?: string
): SqliteReadinessStatus {
  const dataDir = env.DATA_DIR?.trim() || env.STORAGE_DIR?.trim() || getDataDir();
  const dbPath = path.join(path.resolve(dataDir), 'creator-os.db');

  if (!fs.existsSync(dbPath)) {
    return {
      driver: 'sqlite',
      configured: false,
      ready: false,
      status: 'NOT_PROVISIONED',
      dbPath,
      appliedMigrations: [],
      schemaVersion: null,
      detail: `SQLite database file not found at ${dbPath}.`,
    };
  }

  let db: SqliteDatabase | null = null;
  try {
    db = openSqliteConnection(dbPath);
    if (migrationsDir) {
      runSqliteMigrations(db, migrationsDir);
    }
    const migrations = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all<{ version: string }>()
      .map((r) => r.version);
    const schemaVersion = getSqliteSchemaVersion(db);
    return {
      driver: 'sqlite',
      configured: true,
      ready: true,
      status: 'READY',
      dbPath,
      appliedMigrations: migrations,
      schemaVersion,
      detail: `SQLite (${db.runtime}) ready at ${dbPath} (${migrations.length} migration(s) applied).`,
    };
  } catch (err) {
    return {
      driver: 'sqlite',
      configured: true,
      ready: false,
      status: 'DEGRADED',
      dbPath,
      appliedMigrations: [],
      schemaVersion: null,
      detail: err instanceof Error ? err.message : 'SQLite readiness check failed.',
    };
  } finally {
    db?.close();
  }
}
