import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type {
  PlatformKey,
  Workspace,
  WorkspaceInvitation,
  WorkspaceRole,
} from '../../shared/domain';
import {
  encryptSecretToken,
  generateOAuthStateNonce,
  generatePkcePair,
} from '../auth/crypto';
import {
  checkQuotaLimit,
  defaultWorkspaceQuotas,
  evaluateInviteRole,
  evaluateMemberRemoval,
  evaluateMemberRoleChange,
  hasWorkspacePermission,
  type WorkspacePermission,
} from '../auth/rbac';
import {
  generateInvitationToken,
  hashSessionToken,
  parseCookies,
  SESSION_COOKIE_NAME,
} from '../auth/security';
import { buildContentSecurityPolicy, logStructured } from '../middleware/security';
import {
  assertAIProviderEnabled,
  getAIProviderStatus,
  invokeOptionalAIProvider,
  normalizeAIMetadataSuggestion,
} from '../services/aiBoundary';
import {
  buildDeterministicIntelligence,
  parseManualAnalyticsImportDetailed,
  persistAnalyticsBatch,
  summarizeAnalyticsSnapshots,
  type EngagementFormulaId,
} from '../services/analyticsService';
import { getOrGenerateDailyCompanionPlan } from '../services/companionService';
import {
  createRetentionBatchRecord,
  extractStoredRetentionBatches,
  getDemoRetentionSample,
  mapRetentionToActs,
  parseRetentionCurveInput,
} from '../services/retentionMapper';
import { applyManualMetadataEdit } from '../services/domainLogic';
import {
  createBackgroundJobRecord,
  enqueueIdempotentJob,
  replayDeadLetterJob,
  requestJobCancellation,
} from '../services/jobQueue';
import {
  buildPlatformOAuthUrl,
  exchangeOAuthCode,
  refreshPlatformAccessToken,
  revokePlatformConnection,
  SocialAdapterError,
  validateOfficialPublishPreflight,
  type HttpTransport,
} from '../services/socialAdapters';
import {
  getPlatformIntegrationsSnapshot,
  getPublicAppBaseUrl,
} from '../services/socialCapabilities';
import { dispatchBackgroundJob } from '../services/taskDispatcher';
import { executeNextBackgroundJob } from '../services/workerEngine';
import {
  appendActivityEvent,
  appendAuditEvent,
  appendNotification,
  computeWorkspaceUsage,
  getDemoAnalyticsFixture,
  loadState,
  newId,
  saveState,
  toPublicSocialConnection,
} from '../store/repository';
import {
  createWorkspaceBackup,
  listWorkspaceBackups,
  restoreWorkspaceBackup,
} from '../store/workspaceBackup';
import {
  acceptAiVariantSchema,
  batchExecuteOfficialPublishSchema,
  executeOfficialPublishSchema,
  inviteMemberSchema,
  manualAnalyticsImportSchema,
  platformKeySchema,
  replyCommentSchema,
  saveCommentDraftSchema,
  transferOwnershipSchema,
  updateAssetSchema,
  updateMemberRoleSchema,
} from '../validation/schemas';

export interface WorkspaceAuthRequest extends Request {
  authUser?: {
    id: string;
    email: string;
    isDemoSession: boolean;
    sessionId?: string;
  };
  workspaceRole?: WorkspaceRole;
  workspace?: Workspace;
}

function sendError(res: Response, status: number, code: string, message: string, details?: unknown) {
  return res.status(status).json({ error: { code, message, details } });
}

export function requirePermission(permission: WorkspacePermission) {
  return (req: WorkspaceAuthRequest, res: Response, next: NextFunction) => {
    const role = req.workspaceRole;
    if (!role || !hasWorkspacePermission(role, permission)) {
      return sendError(
        res,
        403,
        'INSUFFICIENT_ROLE_PERMISSION',
        `Your workspace role (${role || 'NONE'}) does not permit "${permission}".`
      );
    }
    return next();
  };
}

function getRequestOrigin(req: Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

/**
 * Mounts v2.2 production routes onto an already authenticated + workspace-authorized router.
 */
export function registerV22WorkspaceRoutes(
  wsRouter: express.Router,
  options: { httpTransport?: HttpTransport } = {}
): void {
  // =========================================================================
  // GLOBAL SEARCH & NOTIFICATIONS
  // =========================================================================

  wsRouter.get('/search', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const q = String(req.query.q || '').trim().toLowerCase();
    const state = loadState();
    if (!q) {
      return res.json({ query: '', results: [] });
    }

    const results: Array<{
      type: 'project' | 'idea' | 'asset' | 'source' | 'publishJob';
      id: string;
      title: string;
      subtitle: string;
      url: string;
    }> = [];

    for (const p of state.projects) {
      if (
        p.workspaceId === wsId &&
        (p.title.toLowerCase().includes(q) ||
          p.summary.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q))
      ) {
        results.push({
          type: 'project',
          id: p.id,
          title: p.title,
          subtitle: `${p.category} · ${p.status.replace(/_/g, ' ')}`,
          url: `/content/${p.id}`,
        });
      }
    }

    for (const idea of state.ideas) {
      if (
        idea.workspaceId === wsId &&
        (idea.title.toLowerCase().includes(q) ||
          idea.premise.toLowerCase().includes(q) ||
          idea.tags.some((t) => t.toLowerCase().includes(q)))
      ) {
        results.push({
          type: 'idea',
          id: idea.id,
          title: idea.title,
          subtitle: `Idea · ${idea.status} · ${idea.priority}`,
          url: '/content',
        });
      }
    }

    for (const a of state.assets) {
      if (
        a.workspaceId === wsId &&
        !a.deletedAt &&
        (a.originalName.toLowerCase().includes(q) ||
          a.notes.toLowerCase().includes(q) ||
          (a.tags || []).some((t) => t.toLowerCase().includes(q)))
      ) {
        results.push({
          type: 'asset',
          id: a.id,
          title: a.originalName,
          subtitle: `Asset · ${a.assetType} · ${a.platformTarget}`,
          url: '/assets',
        });
      }
    }

    for (const s of state.researchSources) {
      if (
        s.workspaceId === wsId &&
        (s.title.toLowerCase().includes(q) ||
          s.publisher.toLowerCase().includes(q) ||
          s.extractedNotes.toLowerCase().includes(q))
      ) {
        results.push({
          type: 'source',
          id: s.id,
          title: s.title,
          subtitle: `Research Source · ${s.publisher || s.sourceType}`,
          url: `/content/${s.projectId}`,
        });
      }
    }

    return res.json({ query: q, results: results.slice(0, 25) });
  });

  wsRouter.get('/notifications', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const notifications = state.notifications.filter((n) => n.workspaceId === wsId).slice(0, 50);
    const unreadCount = notifications.filter((n) => !n.readAt).length;
    return res.json({ notifications, unreadCount });
  });

  wsRouter.post('/notifications/:notificationId/read', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const item = state.notifications.find(
      (n) => n.id === req.params.notificationId && n.workspaceId === wsId
    );
    if (!item) return sendError(res, 404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
    item.readAt = new Date().toISOString();
    saveState(state);
    return res.json({ notification: item });
  });

  wsRouter.post('/notifications/read-all', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const now = new Date().toISOString();
    for (const n of state.notifications) {
      if (n.workspaceId === wsId && !n.readAt) {
        n.readAt = now;
      }
    }
    saveState(state);
    return res.json({ ok: true });
  });

  // =========================================================================
  // RBAC MEMBERS, INVITATIONS, QUOTAS, BACKUPS & WORKSPACE DELETION
  // =========================================================================

  wsRouter.get('/members', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const members = state.members
      .filter((m) => m.workspaceId === wsId)
      .map((m) => {
        const user = state.users.find((u) => u.id === m.userId);
        return {
          ...m,
          email: user?.email || 'unknown',
          displayName: user?.displayName || 'Workspace Member',
        };
      });
    const invitations = state.invitations
      .filter((i) => i.workspaceId === wsId)
      .map(({ tokenHash: _redacted, ...rest }) => rest);
    const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
    const usage = computeWorkspaceUsage(state, wsId);
    return res.json({
      currentRole: req.workspaceRole,
      members,
      invitations,
      quotas,
      usage,
    });
  });

  wsRouter.post(
    '/invitations',
    requirePermission('members:manage'),
    (req: WorkspaceAuthRequest, res) => {
      if (req.workspace!.isDemo) {
        return sendError(res, 403, 'DEMO_RESTRICTED', 'Invitations are disabled in the isolated Demo workspace.');
      }
      const parsed = inviteMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid invitation');
      }

      const rolePolicy = evaluateInviteRole(req.workspaceRole!, parsed.data.role);
      if (!rolePolicy.allowed) {
        return sendError(res, 403, rolePolicy.code || 'FORBIDDEN', rolePolicy.message || 'Cannot invite this role.');
      }

      const wsId = req.workspace!.id;
      const state = loadState();
      const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
      // computeWorkspaceUsage already counts members + active non-expired pending invitations (QUOTA-01)
      const usage = computeWorkspaceUsage(state, wsId);
      const quotaCheck = checkQuotaLimit(quotas, usage, 'seats', 1);
      if (!quotaCheck.allowed) {
        return sendError(res, 403, 'QUOTA_EXCEEDED', quotaCheck.message || 'Seat quota reached.');
      }

      const normalizedEmail = parsed.data.email.toLowerCase();
      const existingUser = state.users.find(
        (u) => u.email.toLowerCase() === normalizedEmail && u.id !== 'usr_demo_creator_os'
      );
      if (
        existingUser &&
        state.members.some((m) => m.workspaceId === wsId && m.userId === existingUser.id)
      ) {
        return sendError(res, 409, 'ALREADY_MEMBER', 'This user is already a member of the workspace.');
      }

      // SEC-05: Never auto-add existing users or auto-accept on signup.
      // Issue a single-use hashed invitation token that the recipient must explicitly accept.
      const now = new Date().toISOString();
      const { rawToken, tokenHash } = generateInvitationToken();
      const invitation: WorkspaceInvitation = {
        id: newId('inv'),
        workspaceId: wsId,
        email: normalizedEmail,
        role: parsed.data.role,
        status: 'PENDING',
        tokenHash,
        deliveryStatus: 'LINK_ONLY_EMAIL_NOT_CONFIGURED',
        invitedBy: req.authUser!.email,
        createdAt: now,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        acceptedAt: null,
        acceptedByUserId: null,
      };
      state.invitations.unshift(invitation);
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'MEMBER_INVITED',
        entityType: 'invitation',
        entityId: invitation.id,
        summary: `Issued single-use invitation link for ${normalizedEmail} as ${parsed.data.role}.`,
        metadata: { role: parsed.data.role, deliveryStatus: invitation.deliveryStatus ?? null },
      });
      saveState(state);

      const { tokenHash: _redacted, ...publicInvitation } = invitation;
      const baseUrl = getPublicAppBaseUrl(getRequestOrigin(req));
      const inviteUrl = `${baseUrl}/settings?inviteToken=${encodeURIComponent(rawToken)}`;
      return res.status(201).json({
        invitation: publicInvitation,
        inviteToken: rawToken,
        inviteUrl,
        deliveryNote:
          'Email delivery is not configured. Share this one-time invitation token or link directly with the invited recipient; it cannot be viewed again.',
      });
    }
  );

  wsRouter.patch(
    '/members/:userId',
    requirePermission('members:manage'),
    (req: WorkspaceAuthRequest, res) => {
      const parsed = updateMemberRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid workspace role.');
      }
      const wsId = req.workspace!.id;
      const state = loadState();
      const target = state.members.find(
        (m) => m.workspaceId === wsId && m.userId === req.params.userId
      );
      if (!target) return sendError(res, 404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');

      const ownersCount = state.members.filter(
        (m) => m.workspaceId === wsId && m.role === 'OWNER'
      ).length;

      // Authoritative RBAC escalation & self-mutation guard (SEC-01)
      const evaluation = evaluateMemberRoleChange({
        actorRole: req.workspaceRole!,
        targetCurrentRole: target.role,
        targetNextRole: parsed.data.role,
        isSelf: target.userId === req.authUser!.id,
        ownersCount,
      });
      if (!evaluation.allowed) {
        const status = evaluation.code === 'LAST_OWNER_REQUIRED' ? 400 : 403;
        return sendError(res, status, evaluation.code || 'FORBIDDEN', evaluation.message || 'Role change forbidden.');
      }

      const previousRole = target.role;
      target.role = parsed.data.role;
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'MEMBER_ROLE_UPDATED',
        entityType: 'member',
        entityId: target.userId,
        summary: `Changed workspace member role from ${previousRole} to ${target.role}.`,
        metadata: { previousRole, role: target.role },
      });
      saveState(state);
      return res.json({ member: target });
    }
  );

  wsRouter.delete(
    '/members/:userId',
    requirePermission('members:manage'),
    (req: WorkspaceAuthRequest, res) => {
      if (req.workspace!.isDemo) {
        return sendError(res, 403, 'DEMO_RESTRICTED', 'Cannot remove members from the Demo workspace.');
      }
      const wsId = req.workspace!.id;
      const state = loadState();
      const targetIdx = state.members.findIndex(
        (m) => m.workspaceId === wsId && m.userId === req.params.userId
      );
      if (targetIdx === -1) return sendError(res, 404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');

      const target = state.members[targetIdx];
      const ownersCount = state.members.filter(
        (m) => m.workspaceId === wsId && m.role === 'OWNER'
      ).length;

      const evaluation = evaluateMemberRemoval({
        actorRole: req.workspaceRole!,
        targetCurrentRole: target.role,
        isSelf: target.userId === req.authUser!.id,
        ownersCount,
      });
      if (!evaluation.allowed) {
        const status = evaluation.code === 'LAST_OWNER_REQUIRED' ? 400 : 403;
        return sendError(res, status, evaluation.code || 'FORBIDDEN', evaluation.message || 'Member removal forbidden.');
      }

      state.members.splice(targetIdx, 1);
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'MEMBER_REMOVED',
        entityType: 'member',
        entityId: target.userId,
        summary: `Removed member (${target.role}) from workspace.`,
        metadata: { removedRole: target.role },
      });
      saveState(state);
      return res.json({ removed: true, userId: target.userId });
    }
  );

  wsRouter.post(
    '/transfer-ownership',
    requirePermission('workspace:transfer_ownership'),
    (req: WorkspaceAuthRequest, res) => {
      if (req.workspace!.isDemo) {
        return sendError(res, 403, 'DEMO_RESTRICTED', 'Ownership transfer is disabled in the Demo workspace.');
      }
      const parsed = transferOwnershipSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid transfer request.');
      }
      if (parsed.data.confirmWorkspaceName !== req.workspace!.name) {
        return sendError(
          res,
          400,
          'CONFIRMATION_MISMATCH',
          `Type the exact workspace name "${req.workspace!.name}" to confirm ownership transfer.`
        );
      }

      const wsId = req.workspace!.id;
      const state = loadState();
      const actorMember = state.members.find(
        (m) => m.workspaceId === wsId && m.userId === req.authUser!.id
      );
      const targetMember = state.members.find(
        (m) => m.workspaceId === wsId && m.userId === parsed.data.targetUserId
      );
      if (!actorMember || actorMember.role !== 'OWNER') {
        return sendError(res, 403, 'OWNER_ONLY_ACTION', 'Only a workspace OWNER can transfer ownership.');
      }
      if (!targetMember) {
        return sendError(res, 404, 'MEMBER_NOT_FOUND', 'Target user is not a member of this workspace.');
      }
      if (targetMember.userId === actorMember.userId) {
        return sendError(res, 400, 'INVALID_TRANSFER_TARGET', 'You are already an Owner of this workspace.');
      }

      targetMember.role = 'OWNER';
      actorMember.role = 'ADMIN';
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'WORKSPACE_OWNERSHIP_TRANSFERRED',
        entityType: 'workspace',
        entityId: wsId,
        summary: `Transferred workspace ownership to member ${targetMember.userId}; previous owner moved to ADMIN.`,
        metadata: { newOwnerUserId: targetMember.userId, previousOwnerUserId: actorMember.userId },
      });
      saveState(state);
      return res.json({
        transferred: true,
        newOwner: targetMember,
        previousOwner: actorMember,
      });
    }
  );

  wsRouter.delete(
    '/invitations/:invitationId',
    requirePermission('members:manage'),
    (req: WorkspaceAuthRequest, res) => {
      const wsId = req.workspace!.id;
      const state = loadState();
      const inv = state.invitations.find(
        (i) => i.id === req.params.invitationId && i.workspaceId === wsId
      );
      if (!inv) return sendError(res, 404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
      inv.status = 'REVOKED';
      saveState(state);
      const { tokenHash: _redacted, ...publicInvitation } = inv;
      return res.json({ invitation: publicInvitation });
    }
  );

  wsRouter.get('/quotas', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    return res.json({
      quotas: req.workspace!.quotas || defaultWorkspaceQuotas(),
      usage: computeWorkspaceUsage(state, wsId),
    });
  });

  // Strictly tenant-scoped workspace backups with media checksum integrity (SEC-03, DATA-01, DATA-04)
  wsRouter.get('/backups', requirePermission('workspace:backup_restore'), (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    return res.json({
      scope: 'WORKSPACE_ONLY',
      workspaceId: wsId,
      schemaVersion: state.schemaVersion,
      backups: listWorkspaceBackups(wsId),
      migrationReports: state.migrationReports || [],
      quarantinedCount: (state.quarantinedRecords || []).length,
    });
  });

  wsRouter.post('/backups', requirePermission('workspace:backup_restore'), async (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    try {
      const created = await createWorkspaceBackup(state, wsId, 'owner_snapshot');
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'WORKSPACE_BACKUP_CREATED',
        entityType: 'workspace',
        entityId: wsId,
        summary: `Created tenant-scoped workspace backup "${created.filename}" (${created.manifest.mediaFiles.length} verified media file(s)).`,
        metadata: { filename: created.filename, mediaCount: created.manifest.mediaFiles.length },
      });
      saveState(state);
      return res.status(201).json({
        created: true,
        scope: 'WORKSPACE_ONLY',
        filename: created.filename,
        manifest: created.manifest,
        backups: listWorkspaceBackups(wsId),
      });
    } catch (err) {
      return sendError(res, 500, 'BACKUP_FAILED', (err as Error).message || 'Failed to create workspace backup.');
    }
  });

  wsRouter.post('/backups/restore', requirePermission('workspace:delete'), async (req: WorkspaceAuthRequest, res) => {
    if (req.workspace!.isDemo) {
      return sendError(res, 403, 'DEMO_RESTRICTED', 'Backup restore is restricted to live workspace Owners.');
    }
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
    if (!filename) return sendError(res, 400, 'VALIDATION_ERROR', 'Provide backup filename to restore.');
    const wsId = req.workspace!.id;
    const state = loadState();
    try {
      const result = await restoreWorkspaceBackup(state, wsId, filename);
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'WORKSPACE_BACKUP_RESTORED',
        entityType: 'workspace',
        entityId: wsId,
        summary: `Atomically restored tenant workspace from "${filename}" (${result.verifiedMediaCount} verified media asset(s)).`,
        metadata: { filename, preRestoreFilename: result.preRestoreFilename },
      });
      saveState(state);
      return res.json(result);
    } catch (err) {
      const msg = (err as Error).message || 'Restore failed.';
      const status = msg.includes('CROSS_TENANT') ? 403 : 400;
      return sendError(res, status, 'RESTORE_FAILED', msg);
    }
  });

  // Complete workspace deletion with OAuth revocation, job cancellation, tombstone, and physical media purge (DATA-06)
  wsRouter.delete('/', requirePermission('workspace:delete'), async (req: WorkspaceAuthRequest, res) => {
    if (req.workspace!.isDemo) {
      return sendError(res, 403, 'DEMO_RESTRICTED', 'The isolated Demo workspace cannot be deleted.');
    }
    const confirmName = typeof req.body?.confirmName === 'string' ? req.body.confirmName.trim() : '';
    if (confirmName !== req.workspace!.name) {
      return sendError(
        res,
        400,
        'CONFIRMATION_MISMATCH',
        `Type the exact workspace name "${req.workspace!.name}" to confirm deletion.`
      );
    }
    const wsId = req.workspace!.id;
    const state = loadState();

    // 1. Pre-delete tenant-scoped safety backup
    try {
      await createWorkspaceBackup(state, wsId, 'pre_delete');
    } catch {
      // Proceed even if a media asset is already missing
    }

    // 2. Revoke remote OAuth tokens for all connected accounts
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    const revokedConnections: Array<{ platform: PlatformKey; revokedRemotely: boolean }> = [];
    for (const conn of wsConnections) {
      try {
        const rev = await revokePlatformConnection(conn, options.httpTransport);
        revokedConnections.push({ platform: conn.platform, revokedRemotely: rev.revokedRemotely });
      } catch {
        revokedConnections.push({ platform: conn.platform, revokedRemotely: false });
      }
    }

    // 3. Collect all physical media storage paths before removing records
    const storagePaths = state.assets
      .filter((a) => a.workspaceId === wsId && a.storageRelPath)
      .map((a) => a.storageRelPath);

    // 4. Delete ALL workspace-scoped records across every collection (zero residue)
    state.workspaces = state.workspaces.filter((w) => w.id !== wsId);
    state.members = state.members.filter((m) => m.workspaceId !== wsId);
    state.channels = state.channels.filter((c) => c.workspaceId !== wsId);
    state.ideas = state.ideas.filter((i) => i.workspaceId !== wsId);
    state.projects = state.projects.filter((p) => p.workspaceId !== wsId);
    state.researchSources = state.researchSources.filter((s) => s.workspaceId !== wsId);
    state.researchClaims = state.researchClaims.filter((c) => c.workspaceId !== wsId);
    state.scriptVersions = state.scriptVersions.filter((s) => s.workspaceId !== wsId);
    state.storyboardScenes = state.storyboardScenes.filter((s) => s.workspaceId !== wsId);
    state.assets = state.assets.filter((a) => a.workspaceId !== wsId);
    state.platformVariants = state.platformVariants.filter((v) => v.workspaceId !== wsId);
    state.publishJobs = state.publishJobs.filter((j) => j.workspaceId !== wsId);
    state.socialConnections = state.socialConnections.filter((c) => c.workspaceId !== wsId);
    state.oauthPendingStates = state.oauthPendingStates.filter((o) => o.workspaceId !== wsId);
    state.backgroundJobs = state.backgroundJobs.filter((j) => j.workspaceId !== wsId);
    state.activityEvents = state.activityEvents.filter((e) => e.workspaceId !== wsId);
    state.auditEvents = state.auditEvents.filter((e) => e.workspaceId !== wsId);
    state.aiUsageLogs = state.aiUsageLogs.filter((l) => l.workspaceId !== wsId);
    state.rawAnalyticsBatches = state.rawAnalyticsBatches.filter((b) => b.workspaceId !== wsId);
    state.normalizedMetrics = state.normalizedMetrics.filter((m) => m.workspaceId !== wsId);
    state.analyticsSnapshots = state.analyticsSnapshots.filter((a) => a.workspaceId !== wsId);
    state.comments = state.comments.filter((c) => c.workspaceId !== wsId);
    state.notifications = state.notifications.filter((n) => n.workspaceId !== wsId);
    state.invitations = state.invitations.filter((i) => i.workspaceId !== wsId);

    // 5. Enqueue durable MEDIA_PURGE cleanup job + record tombstone
    const now = new Date().toISOString();
    const purgeJob = createBackgroundJobRecord({
      workspaceId: wsId,
      type: 'MEDIA_PURGE',
      platform: null,
      entityId: wsId,
      idempotencyKey: `media_purge:${wsId}:${now}`,
      payload: { storagePathsJson: JSON.stringify(storagePaths) },
      createdBy: req.authUser!.id,
    });
    state.backgroundJobs.unshift(purgeJob);
    state.workspaceTombstones.unshift({
      workspaceId: wsId,
      deletedAt: now,
      deletedByUserId: req.authUser!.id,
      mediaPurgeJobId: purgeJob.id,
      purgedAssetCount: 0,
    });
    saveState(state);

    // Execute physical media purge immediately so local/object storage files are cleaned up deterministically
    const purgeOutcome = await executeNextBackgroundJob({
      targetJobId: purgeJob.id,
      transport: options.httpTransport,
    });

    return res.json({
      deleted: true,
      deletedWorkspaceId: wsId,
      revokedConnections,
      mediaPurgeJobId: purgeJob.id,
      mediaPurgeStatus: purgeOutcome.status,
      mediaPurgeSummary: purgeOutcome.summary,
    });
  });

  // =========================================================================
  // ASSET UPDATE & RESTORE (ENHANCES V2.1 ASSET LIBRARY)
  // =========================================================================

  wsRouter.patch('/assets/:assetId', requirePermission('assets:write'), (req: WorkspaceAuthRequest, res) => {
    const parsed = updateAssetSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid asset update.');
    }
    const wsId = req.workspace!.id;
    const state = loadState();
    const asset = state.assets.find((a) => a.id === req.params.assetId && a.workspaceId === wsId);
    if (!asset) return sendError(res, 404, 'ASSET_NOT_FOUND', 'Asset not found.');
    if (parsed.data.originalName !== undefined) asset.originalName = parsed.data.originalName;
    if (parsed.data.notes !== undefined) asset.notes = parsed.data.notes;
    if (parsed.data.tags !== undefined) asset.tags = parsed.data.tags;
    if (parsed.data.projectId !== undefined) {
      if (parsed.data.projectId !== null) {
        const validProject = state.projects.find(
          (p) => p.id === parsed.data.projectId && p.workspaceId === wsId
        );
        if (!validProject) {
          return sendError(
            res,
            404,
            'PROJECT_NOT_FOUND',
            'Linked project does not belong to this workspace.'
          );
        }
      }
      asset.projectId = parsed.data.projectId;
    }
    if (parsed.data.platformTarget !== undefined) asset.platformTarget = parsed.data.platformTarget;
    saveState(state);
    return res.json({ asset });
  });

  wsRouter.post('/assets/:assetId/restore', requirePermission('assets:write'), (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const asset = state.assets.find((a) => a.id === req.params.assetId && a.workspaceId === wsId);
    if (!asset) return sendError(res, 404, 'ASSET_NOT_FOUND', 'Asset not found.');
    asset.deletedAt = null;
    saveState(state);
    return res.json({ asset });
  });

  // =========================================================================
  // OFFICIAL SOCIAL INTEGRATIONS (OAUTH URL, REFRESH, DISCONNECT)
  // =========================================================================

  wsRouter.get(
    '/integrations/:platform/oauth/url',
    requirePermission('connections:manage'),
    (req: WorkspaceAuthRequest, res) => {
      if (req.workspace!.isDemo) {
        return sendError(
          res,
          403,
          'DEMO_RESTRICTED',
          'Live OAuth account connections are disabled in the isolated Demo workspace.'
        );
      }
      const platformParse = platformKeySchema.safeParse(req.params.platform);
      if (!platformParse.success) {
        return sendError(res, 400, 'INVALID_PLATFORM', 'Supported platforms: youtube, instagram, tiktok.');
      }
      const platform = platformParse.data;
      const state = loadState();
      const wsId = req.workspace!.id;

      const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
      const usage = computeWorkspaceUsage(state, wsId);
      const alreadyConnected = state.socialConnections.some(
        (c) => c.workspaceId === wsId && c.platform === platform && c.status === 'CONNECTED'
      );
      if (!alreadyConnected) {
        const qCheck = checkQuotaLimit(quotas, usage, 'connections', 1);
        if (!qCheck.allowed) {
          return sendError(res, 403, 'QUOTA_EXCEEDED', qCheck.message || 'Connected account quota reached.');
        }
      }

      const oauthState = generateOAuthStateNonce();
      const { codeVerifier, codeChallenge } = generatePkcePair();
      const reqOrigin = getRequestOrigin(req);

      try {
        const { url, redirectUri, scopes } = buildPlatformOAuthUrl({
          platform,
          state: oauthState,
          codeChallenge,
          requestOrigin: reqOrigin,
        });

        // Clean expired states and persist new state with 10-minute TTL
        const nowMs = Date.now();
        state.oauthPendingStates = state.oauthPendingStates.filter(
          (s) => new Date(s.expiresAt).getTime() > nowMs
        );
        state.oauthPendingStates.push({
          state: oauthState,
          workspaceId: wsId,
          userId: req.authUser!.id,
          platform,
          codeVerifier,
          redirectUri,
          createdAt: new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + 10 * 60 * 1000).toISOString(),
        });
        saveState(state);

        return res.json({ url, redirectUri, scopes, platform });
      } catch (err) {
        if (err instanceof SocialAdapterError) {
          return sendError(res, err.statusCode, err.code, err.message);
        }
        return sendError(res, 500, 'OAUTH_INIT_ERROR', 'Unable to initialize OAuth URL.');
      }
    }
  );

  wsRouter.post(
    '/integrations/:platform/refresh',
    requirePermission('connections:manage'),
    async (req: WorkspaceAuthRequest, res) => {
      const platformParse = platformKeySchema.safeParse(req.params.platform);
      if (!platformParse.success) {
        return sendError(res, 400, 'INVALID_PLATFORM', 'Unsupported platform.');
      }
      const platform = platformParse.data;
      const wsId = req.workspace!.id;
      const state = loadState();
      const conn = state.socialConnections.find(
        (c) => c.workspaceId === wsId && c.platform === platform
      );
      if (!conn) {
        return sendError(res, 404, 'CONNECTION_NOT_FOUND', `No ${platform} connection exists for this workspace.`);
      }
      try {
        const refreshed = await refreshPlatformAccessToken(conn, options.httpTransport);
        conn.encryptedAccessToken = refreshed.encryptedAccessToken;
        conn.encryptedRefreshToken = refreshed.encryptedRefreshToken;
        conn.tokenExpiresAt = refreshed.tokenExpiresAt;
        conn.status = 'CONNECTED';
        conn.lastVerifiedAt = new Date().toISOString();
        conn.lastError = null;
        conn.updatedAt = conn.lastVerifiedAt;
        saveState(state);
        return res.json({ connection: toPublicSocialConnection(conn) });
      } catch (err) {
        const e = err instanceof SocialAdapterError ? err : new SocialAdapterError('REFRESH_FAILED', (err as Error).message, 502);
        conn.status = e.statusCode === 401 ? 'NEEDS_REAUTH' : 'ERROR';
        conn.lastError = e.message;
        conn.updatedAt = new Date().toISOString();
        appendNotification(state, {
          workspaceId: wsId,
          level: 'WARNING',
          title: `${platform.toUpperCase()} Reauthorization Required`,
          message: e.message,
          actionUrl: '/connections',
        });
        saveState(state);
        return sendError(res, e.statusCode, e.code, e.message);
      }
    }
  );

  wsRouter.delete(
    '/integrations/:platform',
    requirePermission('connections:manage'),
    async (req: WorkspaceAuthRequest, res) => {
      const platformParse = platformKeySchema.safeParse(req.params.platform);
      if (!platformParse.success) {
        return sendError(res, 400, 'INVALID_PLATFORM', 'Unsupported platform.');
      }
      const platform = platformParse.data;
      const wsId = req.workspace!.id;
      const state = loadState();
      const idx = state.socialConnections.findIndex(
        (c) => c.workspaceId === wsId && c.platform === platform
      );
      if (idx === -1) {
        return sendError(res, 404, 'CONNECTION_NOT_FOUND', `No connected ${platform} account found.`);
      }
      const [removed] = state.socialConnections.splice(idx, 1);
      const revokeResult = await revokePlatformConnection(removed, options.httpTransport);

      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'SOCIAL_ACCOUNT_DISCONNECTED',
        entityType: 'socialConnection',
        entityId: removed.id,
        summary: `Disconnected ${platform} account (${removed.accountHandle}).`,
        metadata: { platform, revokedRemotely: revokeResult.revokedRemotely },
      });
      saveState(state);
      return res.json({ disconnected: true, platform, revokedRemotely: revokeResult.revokedRemotely });
    }
  );

  // =========================================================================
  // OFFICIAL API PUBLISHING EXECUTION (ASYNC 202 QUEUE + PREFLIGHT + BATCH)
  // =========================================================================

  wsRouter.post(
    '/publishing/:jobId/execute-official',
    requirePermission('publishing:execute'),
    async (req: WorkspaceAuthRequest, res) => {
      if (req.workspace!.isDemo) {
        return sendError(
          res,
          403,
          'DEMO_RESTRICTED',
          'Official API publishing is blocked in the isolated Demo workspace.'
        );
      }
      const parsed = executeOfficialPublishSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(
          res,
          400,
          'CONFIRMATION_REQUIRED',
          'Explicit live-publish user confirmation is required before calling an Official Social API.'
        );
      }

      const wsId = req.workspace!.id;
      const state = loadState();
      const job = state.publishJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
      if (!job) return sendError(res, 404, 'PUBLISH_JOB_NOT_FOUND', 'Publishing job not found.');

      const now = new Date().toISOString();
      if (parsed.data.tiktokPrivacyLevel) {
        job.tiktokPrivacyLevel = parsed.data.tiktokPrivacyLevel;
      }
      if (parsed.data.tiktokPublishMode) {
        job.tiktokPublishMode = parsed.data.tiktokPublishMode;
      }
      if (parsed.data.scheduledAt) {
        job.plannedDate = parsed.data.scheduledAt;
      }

      // Run strict preflight validation (video MIME, file presence, metadata limits, OAuth/scopes/audit, TikTok mode) (PUBLISH-01, PUBLISH-02)
      let preflight;
      try {
        preflight = validateOfficialPublishPreflight({
          state,
          workspaceId: wsId,
          job: {
            ...job,
            deliveryMode: 'OFFICIAL_API',
            publicationMethod: 'OFFICIAL_API',
            userConfirmedLivePublish: true,
          },
        });
      } catch (err) {
        const adapterErr =
          err instanceof SocialAdapterError
            ? err
            : new SocialAdapterError('PREFLIGHT_FAILED', (err as Error).message, 400, false);
        return sendError(res, adapterErr.statusCode, adapterErr.code, adapterErr.message);
      }

      const idempotencyKey =
        parsed.data.idempotencyKey ||
        String(req.headers['idempotency-key'] || `pub:${job.id}:v${preflight.variant.version}`);

      const runAt = parsed.data.scheduledAt && new Date(parsed.data.scheduledAt).getTime() > Date.now()
        ? new Date(parsed.data.scheduledAt).toISOString()
        : now;

      const candidateBg = createBackgroundJobRecord({
        workspaceId: wsId,
        type: 'OFFICIAL_PUBLISH',
        platform: job.platform,
        entityId: job.id,
        idempotencyKey,
        runAt,
        payload: {
          publishJobId: job.id,
          platform: job.platform,
          assetId: preflight.asset.id,
          tiktokPublishMode: job.tiktokPublishMode || null,
          requestOrigin: getRequestOrigin(req),
        },
        createdBy: req.authUser!.id,
      });

      const { job: bgJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidateBg);
      if (deduplicated) {
        return res.status(200).json({
          accepted: true,
          deduplicated: true,
          backgroundJob: bgJob,
          publishJob: job,
        });
      }

      state.backgroundJobs.unshift(bgJob);
      job.deliveryMode = 'OFFICIAL_API';
      job.publicationMethod = 'OFFICIAL_API';
      job.userConfirmedLivePublish = true;
      job.tiktokPrivacyLevel = parsed.data.tiktokPrivacyLevel || job.tiktokPrivacyLevel || 'SELF_ONLY';
      job.tiktokPublishMode = parsed.data.tiktokPublishMode || job.tiktokPublishMode || null;
      job.idempotencyKey = idempotencyKey;
      job.status = runAt > now ? 'SCHEDULED' : 'QUEUED_FOR_API';
      job.providerErrorMessage = null;
      job.updatedAt = now;

      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'OFFICIAL_API_PUBLISH_QUEUED',
        entityType: 'publishJob',
        entityId: job.id,
        summary: `Queued Official API ${job.platform} publish job (${bgJob.id}) for asynchronous worker execution.`,
        metadata: {
          platform: job.platform,
          backgroundJobId: bgJob.id,
          tiktokMode: job.tiktokPublishMode || null,
          scheduledFor: runAt,
        },
      });
      saveState(state);

      // Dispatch asynchronously via Cloud Tasks or local worker (JOB-01 — never blocks HTTP request!)
      const dispatch = await dispatchBackgroundJob(bgJob, {
        onLocalExecute: async (jobId) => {
          await executeNextBackgroundJob({
            targetJobId: jobId,
            transport: options.httpTransport,
          });
        },
      });

      return res.status(202).json({
        accepted: true,
        deduplicated: false,
        publishJob: job,
        backgroundJob: bgJob,
        dispatch,
      });
    }
  );

  // Batch multi-platform official publish: creates independent child jobs per destination (PUBLISH-02)
  wsRouter.post(
    '/publishing/batch-execute',
    requirePermission('publishing:execute'),
    async (req: WorkspaceAuthRequest, res) => {
      if (req.workspace!.isDemo) {
        return sendError(res, 403, 'DEMO_RESTRICTED', 'Official API publishing is blocked in the Demo workspace.');
      }
      const parsed = batchExecuteOfficialPublishSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid batch publish request.');
      }

      const wsId = req.workspace!.id;
      const state = loadState();
      const batchId = newId('batch');
      const now = new Date().toISOString();
      const queued: Array<{ publishJobId: string; platform: PlatformKey; backgroundJobId: string; deduplicated: boolean }> = [];
      const rejected: Array<{ publishJobId: string; platform: PlatformKey | null; code: string; message: string }> = [];

      for (const pubId of parsed.data.publishJobIds) {
        const job = state.publishJobs.find((j) => j.id === pubId && j.workspaceId === wsId);
        if (!job) {
          rejected.push({ publishJobId: pubId, platform: null, code: 'PUBLISH_JOB_NOT_FOUND', message: 'Publishing job not found.' });
          continue;
        }
        if (parsed.data.tiktokPrivacyLevel) job.tiktokPrivacyLevel = parsed.data.tiktokPrivacyLevel;
        if (parsed.data.tiktokPublishMode) job.tiktokPublishMode = parsed.data.tiktokPublishMode;

        try {
          const preflight = validateOfficialPublishPreflight({
            state,
            workspaceId: wsId,
            job: {
              ...job,
              deliveryMode: 'OFFICIAL_API',
              publicationMethod: 'OFFICIAL_API',
              userConfirmedLivePublish: true,
            },
          });
          const idempotencyKey = `batch:${batchId}:${job.id}:v${preflight.variant.version}`;
          const candidateBg = createBackgroundJobRecord({
            workspaceId: wsId,
            type: 'OFFICIAL_PUBLISH',
            platform: job.platform,
            entityId: job.id,
            idempotencyKey,
            payload: {
              batchId,
              publishJobId: job.id,
              platform: job.platform,
              assetId: preflight.asset.id,
              tiktokPublishMode: job.tiktokPublishMode || null,
              requestOrigin: getRequestOrigin(req),
            },
            createdBy: req.authUser!.id,
          });
          const { job: bgJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidateBg);
          if (!deduplicated) {
            state.backgroundJobs.unshift(bgJob);
          }
          job.batchId = batchId;
          job.deliveryMode = 'OFFICIAL_API';
          job.publicationMethod = 'OFFICIAL_API';
          job.userConfirmedLivePublish = true;
          job.idempotencyKey = idempotencyKey;
          job.status = 'QUEUED_FOR_API';
          job.updatedAt = now;
          queued.push({ publishJobId: job.id, platform: job.platform, backgroundJobId: bgJob.id, deduplicated });
        } catch (err) {
          const adapterErr =
            err instanceof SocialAdapterError
              ? err
              : new SocialAdapterError('PREFLIGHT_FAILED', (err as Error).message, 400, false);
          rejected.push({
            publishJobId: job.id,
            platform: job.platform,
            code: adapterErr.code,
            message: adapterErr.message,
          });
        }
      }

      saveState(state);

      // Independently dispatch every queued child job so failure on one platform never blocks another
      for (const item of queued) {
        const bg = state.backgroundJobs.find((b) => b.id === item.backgroundJobId);
        if (bg && !item.deduplicated) {
          await dispatchBackgroundJob(bg, {
            onLocalExecute: async (jobId) => {
              await executeNextBackgroundJob({ targetJobId: jobId, transport: options.httpTransport });
            },
          });
        }
      }

      return res.status(202).json({
        batchId,
        queued,
        rejected,
      });
    }
  );

  wsRouter.get('/jobs', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const jobs = state.backgroundJobs.filter((j) => j.workspaceId === wsId).slice(0, 100);
    return res.json({ jobs });
  });

  wsRouter.post('/jobs/:jobId/cancel', requirePermission('publishing:execute'), (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const job = state.backgroundJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
    if (!job) return sendError(res, 404, 'JOB_NOT_FOUND', 'Background job not found.');
    if (job.status === 'SUCCEEDED' || job.status === 'CANCELLED') {
      return sendError(res, 409, 'JOB_ALREADY_TERMINAL', `Jobs in ${job.status} state cannot be cancelled.`);
    }
    requestJobCancellation(job);
    saveState(state);
    return res.json({ job });
  });

  wsRouter.post('/jobs/:jobId/retry', requirePermission('publishing:execute'), async (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const job = state.backgroundJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
    if (!job) return sendError(res, 404, 'JOB_NOT_FOUND', 'Background job not found.');
    try {
      replayDeadLetterJob(job);
    } catch (err) {
      return sendError(res, 409, 'JOB_NOT_REPLAYABLE', (err as Error).message);
    }
    saveState(state);
    await dispatchBackgroundJob(job, {
      onLocalExecute: async (jobId) => {
        await executeNextBackgroundJob({ targetJobId: jobId, transport: options.httpTransport });
      },
    });
    return res.status(202).json({ replayed: true, job });
  });

  // =========================================================================
  // ANALYTICS (IMMUTABLE RAW BATCH + DEDUPLICATED NORMALIZED FACTS + MULTI-PLATFORM SYNC)
  // =========================================================================

  wsRouter.get('/analytics/summary', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const formulaParam = String(req.query.formula || 'ALL_INTERACTIONS_PER_VIEW') as EngagementFormulaId;
    const formula: EngagementFormulaId =
      formulaParam === 'LIKES_COMMENTS_PER_VIEW' ? 'LIKES_COMMENTS_PER_VIEW' : 'ALL_INTERACTIONS_PER_VIEW';
    const platformParam = String(req.query.platform || 'all');
    const platformFilter =
      platformParam === 'youtube' || platformParam === 'instagram' || platformParam === 'tiktok'
        ? platformParam
        : 'all';

    const snapshots = state.analyticsSnapshots.filter((s) => s.workspaceId === wsId);
    const summary = summarizeAnalyticsSnapshots(snapshots, formula, platformFilter);
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    const confirmedManualJobs = state.publishJobs
      .filter((j) => j.workspaceId === wsId && (j.status === 'MANUALLY_PUBLISHED' || j.status === 'PUBLISHED_API'))
      .map((j) => ({
        ...j,
        projectTitle: state.projects.find((p) => p.id === j.projectId)?.title || 'Project',
      }));

    return res.json({
      isDemo: req.workspace!.isDemo,
      demoFixture: req.workspace!.isDemo ? getDemoAnalyticsFixture() : null,
      normalizedSummary: summary,
      snapshots: platformFilter === 'all' ? snapshots : snapshots.filter((s) => s.platform === platformFilter),
      rawBatchCount: state.rawAnalyticsBatches.filter((b) => b.workspaceId === wsId).length,
      normalizedFactCount: state.normalizedMetrics.filter((m) => m.workspaceId === wsId).length,
      confirmedPublications: confirmedManualJobs,
      platforms: getPlatformIntegrationsSnapshot(wsConnections, getRequestOrigin(req)),
    });
  });

  wsRouter.post(
    '/analytics/import',
    requirePermission('analytics:import'),
    (req: WorkspaceAuthRequest, res) => {
      const parsed = manualAnalyticsImportSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid import payload.');
      }
      const wsId = req.workspace!.id;
      try {
        const detailed = parseManualAnalyticsImportDetailed({
          workspaceId: wsId,
          format: parsed.data.format,
          content: parsed.data.content,
          sourceLabel: parsed.data.sourceLabel,
        });
        const state = loadState();
        const persisted = persistAnalyticsBatch({
          state,
          workspaceId: wsId,
          provenance: 'MANUAL_IMPORT',
          sourceApi: `Manual ${parsed.data.format.toUpperCase()} Import (${parsed.data.sourceLabel})`,
          sourceVersion: 'v2.3-rfc4180',
          importedBy: req.authUser!.email,
          rawPayload: {
            format: parsed.data.format,
            sourceLabel: parsed.data.sourceLabel,
            contentPreview: parsed.data.content.slice(0, 4000),
          },
          snapshots: detailed.snapshots,
          rowErrors: detailed.rowErrors,
        });
        const importedCount = persisted.snapshotsAdded.length;
        const batchIds = persisted.batches.map((b) => b.id);
        appendAuditEvent(state, {
          workspaceId: wsId,
          actorId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          action: 'MANUAL_ANALYTICS_IMPORTED',
          entityType: 'analytics',
          entityId: wsId,
          summary: `Imported ${importedCount} MANUAL_IMPORT snapshot(s) (${persisted.deduplicatedCount} deduplicated, ${detailed.rowErrors.length} row error(s)) from "${parsed.data.sourceLabel}".`,
          metadata: {
            importedCount,
            deduplicatedCount: persisted.deduplicatedCount,
            rowErrorCount: detailed.rowErrors.length,
            batchCount: batchIds.length,
          },
        });
        saveState(state);
        return res.status(201).json({
          importedCount,
          deduplicatedCount: persisted.deduplicatedCount,
          rowErrors: detailed.rowErrors,
          batchIds,
          snapshots: persisted.snapshotsAdded,
        });
      } catch (err) {
        return sendError(res, 400, 'ANALYTICS_IMPORT_ERROR', (err as Error).message);
      }
    }
  );

  // Per-platform analytics sync: enqueues independent durable jobs for EVERY eligible connected platform (INT-02)
  wsRouter.post('/analytics/sync', requirePermission('analytics:read'), async (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const wsConnections = state.socialConnections.filter(
      (c) => c.workspaceId === wsId && c.status === 'CONNECTED'
    );
    if (wsConnections.length === 0) {
      return sendError(
        res,
        503,
        'ANALYTICS_API_NOT_CONFIGURED',
        'No connected official social accounts exist in this workspace. Connect YouTube, Instagram Professional, or TikTok in Connected Accounts, or import labeled CSV/JSON exports.'
      );
    }

    const capabilities = getPlatformIntegrationsSnapshot(wsConnections, getRequestOrigin(req));
    const hourBucket = new Date().toISOString().slice(0, 13);
    const queuedJobs = [];
    const skippedPlatforms: Array<{ platform: PlatformKey; reason: string }> = [];

    for (const conn of wsConnections) {
      const cap = capabilities.find((c) => c.platform === conn.platform);
      const analyticsCap = cap?.capabilities.find(
        (entry) => entry.key === 'accountInsights' || entry.key === 'videoInsights'
      );
      if (!analyticsCap || analyticsCap.state !== 'supported') {
        skippedPlatforms.push({
          platform: conn.platform,
          reason: analyticsCap?.explanation || `Analytics scope not granted for ${conn.platform}.`,
        });
        continue;
      }
      const candidate = createBackgroundJobRecord({
        workspaceId: wsId,
        type: 'ANALYTICS_SYNC',
        platform: conn.platform,
        entityId: conn.id,
        idempotencyKey: `anl_sync:${wsId}:${conn.platform}:${hourBucket}`,
        payload: { connectionId: conn.id, platform: conn.platform },
        createdBy: req.authUser!.id,
      });
      const { job: savedJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidate);
      if (!deduplicated) {
        state.backgroundJobs.unshift(savedJob);
      }
      queuedJobs.push({ job: savedJob, deduplicated });
    }

    if (queuedJobs.length === 0) {
      return sendError(
        res,
        409,
        'ANALYTICS_SCOPES_MISSING',
        skippedPlatforms.map((s) => `${s.platform}: ${s.reason}`).join(' ')
      );
    }

    saveState(state);

    for (const item of queuedJobs) {
      if (!item.deduplicated) {
        await dispatchBackgroundJob(item.job, {
          onLocalExecute: async (jobId) => {
            await executeNextBackgroundJob({ targetJobId: jobId, transport: options.httpTransport });
          },
        });
      }
    }

    return res.status(202).json({
      queued: true,
      jobs: queuedJobs.map((q) => q.job),
      job: queuedJobs[0].job,
      deduplicated: queuedJobs.every((q) => q.deduplicated),
      skippedPlatforms,
    });
  });

  // Retention Mapper: maps YouTube Studio retention curve points onto storytelling acts (Hook/Konflik/Reveal/Payoff)
  wsRouter.get(
    '/analytics/retention',
    requirePermission('analytics:read'),
    (req: WorkspaceAuthRequest, res) => {
      const wsId = req.workspace!.id;
      const state = loadState();
      const requestedProjectId =
        typeof req.query.projectId === 'string' && req.query.projectId.trim()
          ? req.query.projectId.trim()
          : null;

      const wsProjects = state.projects
        .filter((p) => p.workspaceId === wsId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const storedCurves = extractStoredRetentionBatches(state.rawAnalyticsBatches, wsId);

      const matchedCurve = requestedProjectId
        ? storedCurves.find((c) => c.payload.projectId === requestedProjectId) || null
        : storedCurves[0] || null;

      const targetProject =
        (requestedProjectId && wsProjects.find((p) => p.id === requestedProjectId)) ||
        (matchedCurve?.payload.projectId &&
          wsProjects.find((p) => p.id === matchedCurve.payload.projectId)) ||
        wsProjects[0] ||
        null;

      const latestScript = targetProject
        ? state.scriptVersions
            .filter((s) => s.workspaceId === wsId && s.projectId === targetProject.id)
            .sort((a, b) => b.versionNumber - a.versionNumber)[0] || null
        : null;

      let retention;
      if (matchedCurve) {
        retention = mapRetentionToActs({
          project: targetProject,
          scriptVersion: latestScript,
          points: matchedCurve.payload.points,
          provenance: 'MANUAL_IMPORT',
          observedAt: matchedCurve.batch.importedAt,
          videoTitleOverride: matchedCurve.payload.videoTitle,
        });
      } else if (req.workspace!.isDemo) {
        retention = getDemoRetentionSample(targetProject, latestScript);
      } else {
        retention = {
          projectId: targetProject?.id || null,
          videoTitle: targetProject?.title || 'Belum ada kurva retensi',
          platform: 'youtube' as const,
          durationSec: targetProject?.targetDurationSec || 48,
          provenance: 'UNAVAILABLE' as const,
          observedAt: null,
          points: [],
          segments: [],
          worstSegment: null,
        };
      }

      // Per-platform 28-day table (never sums views across platforms)
      const snapshots = state.analyticsSnapshots.filter((s) => s.workspaceId === wsId);
      const perPlatform = (['youtube', 'instagram', 'tiktok'] as PlatformKey[]).map((plat) => {
        const sum = summarizeAnalyticsSnapshots(snapshots, 'ALL_INTERACTIONS_PER_VIEW', plat);
        return {
          platform: plat,
          views: sum.totalViews,
          likes: sum.totalLikes,
          comments: sum.totalComments,
          shares: sum.totalShares,
          latestObservedAt: sum.latestObservedAt,
          snapshotCount: sum.snapshotCount,
        };
      });

      return res.json({
        retention,
        perPlatform,
        projects: wsProjects.map((p) => ({ id: p.id, title: p.title, targetDurationSec: p.targetDurationSec })),
        importedCurvesCount: storedCurves.length,
      });
    }
  );

  wsRouter.post(
    '/analytics/retention/import',
    requirePermission('analytics:import'),
    (req: WorkspaceAuthRequest, res) => {
      const wsId = req.workspace!.id;
      const body = (req.body || {}) as {
        format?: unknown;
        projectId?: unknown;
        videoTitle?: unknown;
        content?: unknown;
      };
      const format = body.format === 'json' ? 'json' : 'csv';
      const content = typeof body.content === 'string' ? body.content : '';
      const projectId =
        typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;

      if (!content.trim()) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Tempelkan isi CSV/JSON retensi terlebih dahulu.');
      }

      const state = loadState();
      const project = projectId
        ? state.projects.find((p) => p.id === projectId && p.workspaceId === wsId) || null
        : null;
      if (projectId && !project) {
        return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan di workspace ini.');
      }

      try {
        const points = parseRetentionCurveInput(format, content);
        const videoTitle =
          (typeof body.videoTitle === 'string' && body.videoTitle.trim()) ||
          project?.title ||
          'Video YouTube';

        const batch = createRetentionBatchRecord({
          workspaceId: wsId,
          projectId: project?.id || null,
          videoTitle,
          importedBy: req.authUser!.id,
          points,
        });
        state.rawAnalyticsBatches.unshift(batch);

        appendAuditEvent(state, {
          workspaceId: wsId,
          actorId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          action: 'RETENTION_CURVE_IMPORTED',
          entityType: 'analytics',
          entityId: batch.id,
          summary: `Imported YouTube retention curve (${points.length} points) for "${videoTitle}".`,
          metadata: { projectId: project?.id || null, pointCount: points.length },
        });
        saveState(state);

        const latestScript = project
          ? state.scriptVersions
              .filter((s) => s.workspaceId === wsId && s.projectId === project.id)
              .sort((a, b) => b.versionNumber - a.versionNumber)[0] || null
          : null;

        const mapped = mapRetentionToActs({
          project,
          scriptVersion: latestScript,
          points,
          provenance: 'MANUAL_IMPORT',
          observedAt: batch.importedAt,
          videoTitleOverride: videoTitle,
        });
        return res.status(201).json({ retention: mapped, batchId: batch.id });
      } catch (err) {
        return sendError(
          res,
          400,
          'RETENTION_IMPORT_ERROR',
          err instanceof Error ? err.message : 'Gagal membaca data retensi.'
        );
      }
    }
  );

  // Beranda AI Companion: max 1 OpenRouter call/day per workspace with deterministic rule-based fallback
  wsRouter.get('/companion/today', async (req: WorkspaceAuthRequest, res) => {
    const state = loadState();
    const plan = await getOrGenerateDailyCompanionPlan({
      state,
      workspace: req.workspace!,
      userId: req.authUser!.id,
    });
    return res.json({ companion: plan });
  });

  // =========================================================================
  // UNIFIED COMMENTS INBOX & HONEST REPLY EXECUTION (INT-01, INT-02)
  // =========================================================================

  wsRouter.get('/comments', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    const platformParam = String(req.query.platform || 'all');
    const statusParam = String(req.query.status || 'all');

    let comments = state.comments.filter((c) => c.workspaceId === wsId);
    if (platformParam !== 'all') {
      comments = comments.filter((c) => c.platform === platformParam);
    }
    if (statusParam !== 'all') {
      comments = comments.filter((c) => c.status === statusParam);
    }

    return res.json({
      isDemo: req.workspace!.isDemo,
      comments,
      platforms: getPlatformIntegrationsSnapshot(wsConnections, getRequestOrigin(req)),
    });
  });

  wsRouter.post('/comments/sync', requirePermission('comments:moderate'), async (req: WorkspaceAuthRequest, res) => {
    if (req.workspace!.isDemo) {
      return sendError(res, 403, 'DEMO_RESTRICTED', 'Live comment sync is disabled in the Demo workspace.');
    }
    const wsId = req.workspace!.id;
    const state = loadState();
    const wsConnections = state.socialConnections.filter(
      (c) => c.workspaceId === wsId && c.status === 'CONNECTED'
    );
    if (wsConnections.length === 0) {
      return sendError(
        res,
        503,
        'COMMENTS_API_NOT_CONFIGURED',
        'No connected official social accounts exist for comment sync.'
      );
    }

    const capabilities = getPlatformIntegrationsSnapshot(wsConnections, getRequestOrigin(req));
    const hourBucket = new Date().toISOString().slice(0, 13);
    const queuedJobs = [];
    const skippedPlatforms: Array<{ platform: PlatformKey; reason: string }> = [];

    for (const conn of wsConnections) {
      const cap = capabilities.find((c) => c.platform === conn.platform);
      const commentsReadCap = cap?.capabilities.find((entry) => entry.key === 'commentsRead');
      if (!commentsReadCap || commentsReadCap.state !== 'supported') {
        skippedPlatforms.push({
          platform: conn.platform,
          reason:
            conn.platform === 'tiktok'
              ? 'TikTok public creator APIs do not support comment inbox sync.'
              : commentsReadCap?.explanation || `Comment moderation scope not granted for ${conn.platform}.`,
        });
        continue;
      }
      const candidate = createBackgroundJobRecord({
        workspaceId: wsId,
        type: 'COMMENTS_SYNC',
        platform: conn.platform,
        entityId: conn.id,
        idempotencyKey: `cmt_sync:${wsId}:${conn.platform}:${hourBucket}`,
        payload: { connectionId: conn.id, platform: conn.platform },
        createdBy: req.authUser!.id,
      });
      const { job: savedJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidate);
      if (!deduplicated) {
        state.backgroundJobs.unshift(savedJob);
      }
      queuedJobs.push({ job: savedJob, deduplicated });
    }

    if (queuedJobs.length === 0) {
      return sendError(
        res,
        409,
        'COMMENTS_SYNC_UNAVAILABLE',
        skippedPlatforms.map((s) => `${s.platform}: ${s.reason}`).join(' ')
      );
    }

    saveState(state);
    for (const item of queuedJobs) {
      if (!item.deduplicated) {
        await dispatchBackgroundJob(item.job, {
          onLocalExecute: async (jobId) => {
            await executeNextBackgroundJob({ targetJobId: jobId, transport: options.httpTransport });
          },
        });
      }
    }

    return res.status(202).json({
      queued: true,
      jobs: queuedJobs.map((q) => q.job),
      skippedPlatforms,
    });
  });

  // Save reply draft without ever claiming the comment was REPLIED (INT-01)
  wsRouter.post(
    '/comments/:commentId/draft',
    requirePermission('comments:moderate'),
    (req: WorkspaceAuthRequest, res) => {
      const parsed = saveCommentDraftSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Provide reply draft text.');
      }
      const wsId = req.workspace!.id;
      const state = loadState();
      const comment = state.comments.find((c) => c.id === req.params.commentId && c.workspaceId === wsId);
      if (!comment) return sendError(res, 404, 'COMMENT_NOT_FOUND', 'Comment not found.');

      comment.replyDraft = parsed.data.replyDraft;
      if (comment.status !== 'REPLIED') {
        comment.status = 'DRAFT_SAVED';
      }
      saveState(state);
      return res.json({ comment });
    }
  );

  // Live comment reply: enqueues durable COMMENT_REPLY job; NEVER marks REPLIED before provider confirms providerReplyId (INT-01)
  wsRouter.post(
    '/comments/:commentId/reply',
    requirePermission('comments:moderate'),
    async (req: WorkspaceAuthRequest, res) => {
      const parsed = replyCommentSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Provide reply text and explicit user confirmation.');
      }
      const wsId = req.workspace!.id;
      const state = loadState();
      const comment = state.comments.find((c) => c.id === req.params.commentId && c.workspaceId === wsId);
      if (!comment) return sendError(res, 404, 'COMMENT_NOT_FOUND', 'Comment not found.');

      if (comment.platform === 'tiktok') {
        comment.status = 'UNSUPPORTED';
        comment.replyDraft = parsed.data.replyText;
        comment.replyErrorMessage = 'TikTok comment replies are unsupported by public creator APIs.';
        saveState(state);
        return sendError(
          res,
          501,
          'CAPABILITY_UNSUPPORTED',
          'TikTok comment replies are unsupported by public creator APIs. Reply natively in TikTok Studio.'
        );
      }

      if (req.workspace!.isDemo) {
        comment.replyDraft = parsed.data.replyText;
        comment.status = 'DRAFT_SAVED';
        comment.replyErrorMessage = null;
        saveState(state);
        return res.json({
          comment,
          note: 'Saved as DRAFT_SAVED inside the isolated DEMO workspace only (no external social API call made).',
        });
      }

      const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
      const conn = wsConnections.find((c) => c.platform === comment.platform && c.status === 'CONNECTED');
      const cap = getPlatformIntegrationsSnapshot(wsConnections, getRequestOrigin(req)).find(
        (p) => p.platform === comment.platform
      );
      const commentsReplyCap = cap?.capabilities.find((entry) => entry.key === 'commentsRead');
      if (!conn || !commentsReplyCap || commentsReplyCap.state !== 'supported') {
        return sendError(
          res,
          503,
          'PLATFORM_NOT_CONNECTED',
          commentsReplyCap?.explanation ||
            `Connect your official ${comment.platform} account with comment moderation permissions to post replies.`
        );
      }

      const candidateBg = createBackgroundJobRecord({
        workspaceId: wsId,
        type: 'COMMENT_REPLY',
        platform: comment.platform,
        entityId: comment.id,
        idempotencyKey: `cmt_reply:${wsId}:${comment.id}:${parsed.data.replyText.slice(0, 48)}`,
        payload: {
          commentId: comment.id,
          platform: comment.platform,
          replyText: parsed.data.replyText,
        },
        createdBy: req.authUser!.id,
      });
      const { job: bgJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidateBg);
      if (!deduplicated) {
        state.backgroundJobs.unshift(bgJob);
      }

      comment.replyDraft = parsed.data.replyText;
      comment.status = 'QUEUED';
      comment.replyJobId = bgJob.id;
      comment.replyErrorMessage = null;

      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'COMMENT_REPLY_QUEUED',
        entityType: 'comment',
        entityId: comment.id,
        summary: `Queued official ${comment.platform} comment reply job (${bgJob.id}).`,
        metadata: { platform: comment.platform, backgroundJobId: bgJob.id },
      });
      saveState(state);

      if (!deduplicated) {
        await dispatchBackgroundJob(bgJob, {
          onLocalExecute: async (jobId) => {
            await executeNextBackgroundJob({ targetJobId: jobId, transport: options.httpTransport });
          },
        });
      }

      return res.status(202).json({
        queued: true,
        deduplicated,
        comment,
        backgroundJob: bgJob,
      });
    }
  );

  // =========================================================================
  // EVIDENCE-BASED INTELLIGENCE & RECOMMENDATIONS
  // =========================================================================

  wsRouter.get('/intelligence', (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const recommendations = buildDeterministicIntelligence({
      projects: state.projects.filter((p) => p.workspaceId === wsId),
      claims: state.researchClaims.filter((c) => c.workspaceId === wsId),
      scripts: state.scriptVersions.filter((s) => s.workspaceId === wsId),
      publishJobs: state.publishJobs.filter((j) => j.workspaceId === wsId),
      snapshots: state.analyticsSnapshots.filter((s) => s.workspaceId === wsId),
      comments: state.comments.filter((c) => c.workspaceId === wsId),
    });
    return res.json({
      isDemo: req.workspace!.isDemo,
      aiProvider: getAIProviderStatus(req.workspace),
      recommendations,
    });
  });

  // =========================================================================
  // OPTIONAL AI METADATA SUGGESTION + EXPLICIT USER ACCEPTANCE
  // =========================================================================

  wsRouter.post(
    '/projects/:projectId/variants/:platform/ai-suggest',
    requirePermission('content:write'),
    async (req: WorkspaceAuthRequest, res) => {
      const platformParse = platformKeySchema.safeParse(req.params.platform);
      if (!platformParse.success) return sendError(res, 400, 'INVALID_PLATFORM', 'Unsupported platform.');
      const platform = platformParse.data;
      const wsId = req.workspace!.id;
      const state = loadState();

      try {
        assertAIProviderEnabled('generatePlatformMetadata', req.workspace);
      } catch (err) {
        const e = err as { statusCode?: number; code?: string; message: string };
        return sendError(res, e.statusCode || 503, e.code || 'AI_PROVIDER_NOT_CONFIGURED', e.message);
      }

      const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
      const usage = computeWorkspaceUsage(state, wsId);
      const qCheck = checkQuotaLimit(quotas, usage, 'ai', 1);
      if (!qCheck.allowed) {
        return sendError(res, 403, 'QUOTA_EXCEEDED', qCheck.message || 'Monthly AI request quota reached.');
      }

      const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
      if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
      const variant = state.platformVariants.find(
        (v) => v.projectId === project.id && v.platform === platform && v.workspaceId === wsId
      );
      if (!variant) return sendError(res, 404, 'VARIANT_NOT_FOUND', 'Platform variant not found.');

      try {
        const { result, usageLog } = await invokeOptionalAIProvider<Record<string, unknown>>({
          taskName: 'generatePlatformMetadata',
          workspace: req.workspace!,
          userId: req.authUser!.id,
          promptVersion: 'meta-v1',
          inputContext: {
            platform,
            projectTitle: project.title,
            projectSummary: project.summary,
            tone: project.tone,
            currentManualTitle: variant.manual.title,
          },
        });

        // Store strictly in separate aiSuggestion object — NEVER overwrite variant.manual!
        variant.aiSuggestion = normalizeAIMetadataSuggestion(platform, result.output, variant.manual);
        variant.aiProvenance = {
          provider: result.provider,
          model: result.model,
          promptVersion: result.promptVersion,
          generatedAt: result.generatedAt,
        };
        variant.updatedAt = result.generatedAt;
        state.aiUsageLogs.unshift({ id: newId('aiu'), ...usageLog });
        saveState(state);
        return res.json({ variant });
      } catch (err) {
        const e = err as { statusCode?: number; code?: string; message: string };
        return sendError(res, e.statusCode || 502, e.code || 'AI_REQUEST_FAILED', e.message);
      }
    }
  );

  wsRouter.post(
    '/projects/:projectId/variants/:platform/accept-ai',
    requirePermission('content:write'),
    (req: WorkspaceAuthRequest, res) => {
      const platformParse = platformKeySchema.safeParse(req.params.platform);
      if (!platformParse.success) return sendError(res, 400, 'INVALID_PLATFORM', 'Unsupported platform.');
      const parsed = acceptAiVariantSchema.safeParse(req.body || {});
      if (!parsed.success) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid accept payload.');

      const platform = platformParse.data;
      const wsId = req.workspace!.id;
      const state = loadState();
      const idx = state.platformVariants.findIndex(
        (v) => v.projectId === req.params.projectId && v.platform === platform && v.workspaceId === wsId
      );
      if (idx === -1) return sendError(res, 404, 'VARIANT_NOT_FOUND', 'Platform variant not found.');

      const existing = state.platformVariants[idx];
      if (!existing.aiSuggestion) {
        return sendError(res, 400, 'NO_AI_SUGGESTION', 'No AI suggestion draft exists to accept.');
      }

      const now = new Date().toISOString();
      const { variant: next } = applyManualMetadataEdit(
        existing,
        existing.aiSuggestion,
        req.authUser!.id,
        now
      );
      if (next.revisions[0]) {
        next.revisions[0].sourceAttribution = 'AI_ACCEPTED';
      }
      state.platformVariants[idx] = next;
      appendActivityEvent(state, {
        workspaceId: wsId,
        projectId: existing.projectId,
        actorEmail: req.authUser!.email,
        action: 'AI_METADATA_ACCEPTED',
        summary: `Explicitly accepted reviewed AI metadata suggestion for ${platform} (v${next.version}).`,
      });
      saveState(state);
      return res.json({ variant: next });
    }
  );
}

/**
 * Public OAuth callback handler supporting popup postMessage flow per AI Studio iframe constraints.
 * Handles `/auth/callback/:platform`, `/auth/callback/:platform/`, `/auth/callback`, `/auth/callback/`.
 */
export function createOAuthCallbackRouter(options: { httpTransport?: HttpTransport } = {}): express.Router {
  const router = express.Router();

  const handleCallback = async (req: Request, res: Response) => {
    const stateParam = String(req.query.state || '').trim();
    const codeParam = String(req.query.code || '').trim();
    const errorParam = String(req.query.error || '').trim();
    const pathPlatform = req.params.platform ? String(req.params.platform) : '';

    const targetOrigin = (() => {
      try {
        return new URL(getPublicAppBaseUrl(getRequestOrigin(req))).origin;
      } catch {
        return getRequestOrigin(req);
      }
    })();

    const renderPopupResult = (
      ok: boolean,
      message: string,
      platform?: string,
      statusCode?: number
    ) => {
      const safeMsg = message.replace(/[<>&"']/g, '');
      const payloadJson = JSON.stringify({
        type: ok ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR',
        platform: platform || pathPlatform || null,
        message: safeMsg,
      });
      // SEC-09 + v2.4 CSP hardening: exact origin postMessage + per-request cryptographic script nonce (zero unsafe-inline)
      const scriptNonce = crypto.randomBytes(16).toString('base64');
      const targetOriginJson = JSON.stringify(targetOrigin);
      const fallbackUrlJson = JSON.stringify(`${targetOrigin}/connections`);
      res
        .status(statusCode ?? (ok ? 200 : 400))
        .setHeader('Content-Security-Policy', buildContentSecurityPolicy(scriptNonce))
        .setHeader('Cache-Control', 'no-store')
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Creator OS — Account Authorization</title></head>
  <body style="background:#0D1015;color:#F3F5F7;font-family:system-ui,sans-serif;padding:32px;">
    <h2 style="margin:0 0 8px;">${ok ? 'Account connected' : 'Authorization could not complete'}</h2>
    <p style="color:#A0AAB7;font-size:14px;">${safeMsg}</p>
    <script nonce="${scriptNonce}">
      (function () {
        var payload = ${payloadJson};
        var targetOrigin = ${targetOriginJson};
        var fallbackUrl = ${fallbackUrlJson};
        if (window.opener) {
          window.opener.postMessage(payload, targetOrigin);
          setTimeout(function () { window.close(); }, 350);
        } else {
          window.location.href = fallbackUrl;
        }
      })();
    </script>
  </body>
</html>`);
    };

    if (errorParam) {
      return renderPopupResult(false, `Provider declined authorization: ${errorParam}`);
    }
    if (!stateParam || !codeParam) {
      return renderPopupResult(false, 'Missing OAuth state or authorization code.');
    }

    const db = loadState();
    const pendingIdx = db.oauthPendingStates.findIndex((s) => s.state === stateParam);
    if (pendingIdx === -1) {
      return renderPopupResult(false, 'OAuth state is invalid or already consumed (replay blocked).');
    }

    const pendingPreview = db.oauthPendingStates[pendingIdx];

    // Bind callback to the initiating authenticated user session to prevent login-CSRF / account-linking hijack (v2.4)
    const cookies = parseCookies(req.headers.cookie);
    const rawSessionCookie = cookies[SESSION_COOKIE_NAME];
    const nowMs = Date.now();
    const activeSession = rawSessionCookie
      ? db.sessions.find(
          (s) =>
            s.tokenHash === hashSessionToken(rawSessionCookie) &&
            !s.revokedAt &&
            new Date(s.expiresAt).getTime() > nowMs
        )
      : null;

    if (!activeSession || activeSession.userId !== pendingPreview.userId) {
      return renderPopupResult(
        false,
        'OAuth callback rejected: active authenticated session does not match the user who initiated authorization.',
        pendingPreview.platform,
        403
      );
    }

    const [pending] = db.oauthPendingStates.splice(pendingIdx, 1);
    saveState(db);

    if (new Date(pending.expiresAt).getTime() < nowMs) {
      return renderPopupResult(false, 'OAuth authorization session expired. Start again from Connected Accounts.', pending.platform);
    }

    if (pathPlatform && pathPlatform !== pending.platform) {
      return renderPopupResult(false, 'OAuth platform mismatch.', pending.platform);
    }

    try {
      const exchanged = await exchangeOAuthCode(
        {
          platform: pending.platform,
          code: codeParam,
          codeVerifier: pending.codeVerifier,
          redirectUri: pending.redirectUri,
        },
        options.httpTransport
      );

      const now = new Date().toISOString();
      const encryptedAccessToken = encryptSecretToken(exchanged.accessToken);
      const encryptedRefreshToken = exchanged.refreshToken
        ? encryptSecretToken(exchanged.refreshToken)
        : null;
      const tokenExpiresAt = exchanged.expiresInSec
        ? new Date(Date.now() + exchanged.expiresInSec * 1000).toISOString()
        : null;

      const existingIdx = db.socialConnections.findIndex(
        (c) => c.workspaceId === pending.workspaceId && c.platform === pending.platform
      );
      const record = {
        id: existingIdx !== -1 ? db.socialConnections[existingIdx].id : newId('soc'),
        workspaceId: pending.workspaceId,
        platform: pending.platform,
        status: 'CONNECTED' as const,
        accountId: exchanged.accountId,
        accountHandle: exchanged.accountHandle,
        accountName: exchanged.accountName,
        accountType: exchanged.accountType,
        grantedScopes: exchanged.grantedScopes,
        appAudited: exchanged.appAudited,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        lastVerifiedAt: now,
        lastError: null,
        connectedBy: pending.userId,
        createdAt: existingIdx !== -1 ? db.socialConnections[existingIdx].createdAt : now,
        updatedAt: now,
      };

      if (existingIdx !== -1) {
        db.socialConnections[existingIdx] = record;
      } else {
        db.socialConnections.push(record);
      }

      const actor = db.users.find((u) => u.id === pending.userId);
      appendAuditEvent(db, {
        workspaceId: pending.workspaceId,
        actorId: pending.userId,
        actorEmail: actor?.email || 'owner',
        action: 'SOCIAL_ACCOUNT_CONNECTED',
        entityType: 'socialConnection',
        entityId: record.id,
        summary: `Connected ${pending.platform} account ${record.accountHandle} (${record.accountType}).`,
        metadata: {
          platform: pending.platform,
          accountType: record.accountType,
          scopesCount: record.grantedScopes.length,
        },
      });
      appendNotification(db, {
        workspaceId: pending.workspaceId,
        level: 'SUCCESS',
        title: `${pending.platform.toUpperCase()} Account Connected`,
        message: `Connected ${record.accountHandle}. Capability checks updated automatically.`,
        actionUrl: '/connections',
      });
      saveState(db);

      logStructured('info', 'oauth_connected', {
        workspaceId: pending.workspaceId,
        platform: pending.platform,
        accountType: record.accountType,
      });

      return renderPopupResult(
        true,
        `${pending.platform.toUpperCase()} (${record.accountHandle}) connected cleanly. This window will close automatically.`,
        pending.platform
      );
    } catch (err) {
      logStructured('error', 'oauth_callback_failed', {
        platform: pending.platform,
        error: (err as Error).message,
      });
      return renderPopupResult(
        false,
        (err as Error).message || 'Token exchange failed.',
        pending.platform
      );
    }
  };

  router.get(['/auth/callback/:platform', '/auth/callback/:platform/'], handleCallback);
  router.get(['/auth/callback', '/auth/callback/'], handleCallback);

  return router;
}
