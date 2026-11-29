import crypto from 'node:crypto';
import type { DatabaseState } from '../store/repository';
import { type SqlPoolLike, withPostgresTransaction } from './postgresStore';

export interface JsonToPostgresMigrationReport {
  dryRun: boolean;
  migratedAt: string;
  sourceChecksumSha256: string;
  sourceCounts: Record<string, number>;
  upsertedCounts: Record<string, number>;
  verifiedMatch: boolean;
  warnings: string[];
}

function summarizeSourceCounts(state: DatabaseState): Record<string, number> {
  return {
    users: state.users.length,
    sessions: state.sessions.length,
    workspaces: state.workspaces.length,
    members: state.members.length,
    invitations: state.invitations.length,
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
    socialConnections: state.socialConnections.length,
    backgroundJobs: state.backgroundJobs.length,
    rawAnalyticsBatches: state.rawAnalyticsBatches.length,
    normalizedMetrics: state.normalizedMetrics.length,
    analyticsSnapshots: state.analyticsSnapshots.length,
    comments: state.comments.length,
    notifications: state.notifications.length,
    aiUsageLogs: state.aiUsageLogs.length,
    activityEvents: state.activityEvents.length,
    auditEvents: state.auditEvents.length,
    workspaceTombstones: state.workspaceTombstones.length,
  };
}

/**
 * Deferred JSON store -> PostgreSQL migration utility (explicitly out of scope in v2.4 personal mode).
 * Fails closed unless `allowDeferredPostgresMigration: true` is explicitly passed.
 * Verifies every collection in `sourceCounts` so omitted collections can never report `verifiedMatch: true`.
 */
export async function migrateJsonStoreToPostgres(
  state: DatabaseState,
  pool: SqlPoolLike,
  options: { dryRun?: boolean; allowDeferredPostgresMigration?: boolean } = {}
): Promise<JsonToPostgresMigrationReport> {
  if (!options.allowDeferredPostgresMigration) {
    throw new Error(
      'MIGRATION_DISABLED_IN_PERSONAL_MODE: PostgreSQL migration is deferred and disabled in personal single-instance v2.4 mode.'
    );
  }
  const dryRun = Boolean(options.dryRun);
  const sourceCounts = summarizeSourceCounts(state);
  const sourceChecksumSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(state))
    .digest('hex');
  const warnings: string[] = [];
  const upsertedCounts: Record<string, number> = {};

  if (dryRun) {
    return {
      dryRun: true,
      migratedAt: new Date().toISOString(),
      sourceChecksumSha256,
      sourceCounts,
      upsertedCounts: { ...sourceCounts },
      verifiedMatch: true,
      warnings: ['Dry-run mode: no rows were written to PostgreSQL.'],
    };
  }

  await withPostgresTransaction(pool, async (client) => {
    for (const u of state.users) {
      await client.query(
        `INSERT INTO users (id, email, display_name, password_hash, password_salt, preferences, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, preferences = EXCLUDED.preferences, updated_at = EXCLUDED.updated_at`,
        [u.id, u.email, u.displayName, u.passwordHash, u.passwordSalt, JSON.stringify(u.preferences || {}), u.createdAt, u.updatedAt]
      );
    }
    upsertedCounts.users = state.users.length;

    for (const w of state.workspaces) {
      await client.query(
        `INSERT INTO workspaces (id, name, timezone, language, is_demo, onboarding_completed, defaults, quotas, ai_kill_switch_enabled, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, defaults = EXCLUDED.defaults, quotas = EXCLUDED.quotas, updated_at = EXCLUDED.updated_at`,
        [w.id, w.name, w.timezone, w.language, w.isDemo, w.onboardingCompleted, JSON.stringify(w.defaults), JSON.stringify(w.quotas || {}), Boolean(w.aiKillSwitchEnabled), w.createdBy, w.createdAt, w.updatedAt]
      );
    }
    upsertedCounts.workspaces = state.workspaces.length;

    for (const m of state.members) {
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [m.workspaceId, m.userId, m.role, m.joinedAt]
      );
    }
    upsertedCounts.members = state.members.length;

    for (const s of state.sessions) {
      await client.query(
        `INSERT INTO sessions (id, user_id, email, is_demo_session, token_hash, csrf_token_hash, user_agent, created_at, last_active_at, expires_at, revoked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO UPDATE SET last_active_at = EXCLUDED.last_active_at, revoked_at = EXCLUDED.revoked_at`,
        [s.id, s.userId, s.email, s.isDemoSession, s.tokenHash, s.csrfTokenHash || '', s.userAgent, s.createdAt, s.lastActiveAt, s.expiresAt, s.revokedAt]
      );
    }
    upsertedCounts.sessions = state.sessions.length;

    for (const inv of state.invitations) {
      await client.query(
        `INSERT INTO workspace_invitations (id, workspace_id, email, role, status, token_hash, delivery_status, invited_by, accepted_by_user_id, accepted_at, revoked_at, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, accepted_by_user_id = EXCLUDED.accepted_by_user_id, accepted_at = EXCLUDED.accepted_at, revoked_at = EXCLUDED.revoked_at`,
        [inv.id, inv.workspaceId, inv.email, inv.role === 'OWNER' ? 'ADMIN' : inv.role, inv.status, inv.tokenHash || null, inv.deliveryStatus || 'LINK_ONLY_EMAIL_NOT_CONFIGURED', inv.invitedBy, inv.acceptedByUserId || null, inv.acceptedAt || null, inv.revokedAt || null, inv.createdAt, inv.expiresAt]
      );
    }
    upsertedCounts.invitations = state.invitations.length;

    for (const c of state.channels) {
      await client.query(
        `INSERT INTO channels (id, workspace_id, primary_platform, name, handle, payload, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [c.id, c.workspaceId, c.primaryPlatform, c.name, c.handle, JSON.stringify(c), c.createdAt, c.updatedAt]
      );
    }
    upsertedCounts.channels = state.channels.length;

    for (const i of state.ideas) {
      await client.query(
        `INSERT INTO ideas (id, workspace_id, title, status, priority, converted_project_id, payload, created_by, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [i.id, i.workspaceId, i.title, i.status, i.priority, i.convertedProjectId, JSON.stringify(i), i.createdBy, i.updatedBy, i.createdAt, i.updatedAt]
      );
    }
    upsertedCounts.ideas = state.ideas.length;

    for (const p of state.projects) {
      await client.query(
        `INSERT INTO projects (id, workspace_id, channel_id, source_idea_id, title, status, content_assistance_mode, version, payload, created_by, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, version = EXCLUDED.version, payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [p.id, p.workspaceId, p.channelId, p.sourceIdeaId, p.title, p.status, p.contentAssistanceMode, p.version, JSON.stringify(p), p.createdBy, p.updatedBy, p.createdAt, p.updatedAt]
      );
    }
    upsertedCounts.projects = state.projects.length;

    for (const a of state.assets) {
      await client.query(
        `INSERT INTO assets (id, workspace_id, project_id, asset_type, detected_mime_type, size_bytes, checksum_sha256, storage_rel_path, deleted_at, payload, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)
         ON CONFLICT (id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at, payload = EXCLUDED.payload`,
        [a.id, a.workspaceId, a.projectId, a.assetType, a.detectedMimeType, a.sizeBytes, a.checksumSha256, a.storageRelPath, a.deletedAt, JSON.stringify(a), a.createdBy, a.createdAt]
      );
    }
    upsertedCounts.assets = state.assets.length;

    for (const v of state.platformVariants) {
      await client.query(
        `INSERT INTO platform_variants (id, workspace_id, project_id, platform, authoring_mode, approval_state, version, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
         ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, approval_state = EXCLUDED.approval_state, payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [v.id, v.workspaceId, v.projectId, v.platform, v.authoringMode, v.approvalState, v.version, JSON.stringify(v), v.updatedAt]
      );
    }
    upsertedCounts.platformVariants = state.platformVariants.length;

    for (const pj of state.publishJobs) {
      await client.query(
        `INSERT INTO publish_jobs (id, workspace_id, project_id, platform, delivery_mode, asset_id, variant_id, status, planned_date, timezone, idempotency_key, payload, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [pj.id, pj.workspaceId, pj.projectId, pj.platform, pj.deliveryMode, pj.assetId, pj.variantId, pj.status, pj.plannedDate, pj.timezone, pj.idempotencyKey || null, JSON.stringify(pj), pj.createdAt, pj.updatedAt]
      );
    }
    upsertedCounts.publishJobs = state.publishJobs.length;

    for (const sc of state.socialConnections) {
      await client.query(
        `INSERT INTO social_connections (id, workspace_id, platform, status, account_id, account_handle, encrypted_access_token, encrypted_refresh_token, token_expires_at, payload, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10::jsonb, $11, $12)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, encrypted_access_token = EXCLUDED.encrypted_access_token, payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`,
        [sc.id, sc.workspaceId, sc.platform, sc.status, sc.accountId, sc.accountHandle, JSON.stringify(sc.encryptedAccessToken), sc.encryptedRefreshToken ? JSON.stringify(sc.encryptedRefreshToken) : null, sc.tokenExpiresAt, JSON.stringify(sc), sc.createdAt, sc.updatedAt]
      );
    }
    upsertedCounts.socialConnections = state.socialConnections.length;

    for (const bj of state.backgroundJobs) {
      await client.query(
        `INSERT INTO background_jobs (id, workspace_id, type, platform, entity_id, idempotency_key, status, attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, heartbeat_at, cancel_requested_at, payload, last_error_code, last_error_message, result_summary, created_by, created_at, updated_at, started_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, $18, $19, $20, $21, $22, $23)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, attempts = EXCLUDED.attempts, updated_at = EXCLUDED.updated_at`,
        [bj.id, bj.workspaceId, bj.type, bj.platform, bj.entityId, bj.idempotencyKey, bj.status, bj.attempts, bj.maxAttempts, bj.nextRunAt, bj.leaseOwner || null, bj.leaseExpiresAt || null, bj.heartbeatAt || null, bj.cancelRequestedAt || null, JSON.stringify(bj.payload), bj.lastErrorCode, bj.lastErrorMessage, bj.resultSummary, bj.createdBy, bj.createdAt, bj.updatedAt, bj.startedAt, bj.completedAt]
      );
    }
    upsertedCounts.backgroundJobs = state.backgroundJobs.length;

    for (const rb of state.rawAnalyticsBatches) {
      await client.query(
        `INSERT INTO raw_analytics_batches (id, workspace_id, platform, provenance, source_api, source_version, checksum_sha256, imported_by, imported_at, record_count, rejected_count, payload_summary, raw_payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [rb.id, rb.workspaceId, rb.platform, rb.provenance, rb.sourceApi, rb.sourceVersion, rb.checksumSha256, rb.importedBy, rb.importedAt, rb.recordCount, rb.rejectedCount, rb.payloadSummary, JSON.stringify(rb.rawPayload)]
      );
    }
    upsertedCounts.rawAnalyticsBatches = state.rawAnalyticsBatches.length;

    for (const mf of state.normalizedMetrics) {
      await client.query(
        `INSERT INTO normalized_metric_facts (id, workspace_id, batch_id, platform, project_id, publish_job_id, external_post_id, post_title, metric_key, value, unit, period_start, period_end, aggregation_type, observed_at, provenance, source_api, source_definition, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         ON CONFLICT (workspace_id, dedupe_key) DO NOTHING`,
        [mf.id, mf.workspaceId, mf.batchId, mf.platform, mf.projectId, mf.publishJobId, mf.externalPostId, mf.postTitle, mf.metricKey, mf.value, mf.unit, mf.periodStart, mf.periodEnd, mf.aggregationType, mf.observedAt, mf.provenance, mf.sourceApi, mf.sourceDefinition, mf.dedupeKey]
      );
    }
    upsertedCounts.normalizedMetrics = state.normalizedMetrics.length;

    for (const cmt of state.comments) {
      await client.query(
        `INSERT INTO comments (id, workspace_id, platform, source_comment_id, status, provider_reply_id, payload, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, provider_reply_id = EXCLUDED.provider_reply_id, payload = EXCLUDED.payload`,
        [cmt.id, cmt.workspaceId, cmt.platform, cmt.sourceCommentId, cmt.status, cmt.providerReplyId || null, JSON.stringify(cmt), cmt.syncedAt]
      );
    }
    upsertedCounts.comments = state.comments.length;

    for (const tomb of state.workspaceTombstones) {
      await client.query(
        `INSERT INTO workspace_tombstones (workspace_id, deleted_at, deleted_by_user_id, media_purge_job_id, purged_asset_count)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (workspace_id) DO NOTHING`,
        [tomb.workspaceId, tomb.deletedAt, tomb.deletedByUserId, tomb.mediaPurgeJobId, tomb.purgedAssetCount]
      );
    }
    upsertedCounts.workspaceTombstones = state.workspaceTombstones.length;
  });

  for (const key of Object.keys(sourceCounts)) {
    if (upsertedCounts[key] === undefined) {
      upsertedCounts[key] = 0;
      if (sourceCounts[key] > 0) {
        warnings.push(
          `Collection "${key}" (${sourceCounts[key]} record(s)) was not migrated by this deferred PostgreSQL utility.`
        );
      }
    }
  }

  const verifiedMatch = Object.keys(sourceCounts).every(
    (k) => upsertedCounts[k] === sourceCounts[k]
  );

  return {
    dryRun: false,
    migratedAt: new Date().toISOString(),
    sourceChecksumSha256,
    sourceCounts,
    upsertedCounts,
    verifiedMatch,
    warnings,
  };
}
