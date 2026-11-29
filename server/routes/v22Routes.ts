import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import type {
  PlatformKey,
  PlatformVariant,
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
  hasWorkspacePermission,
  type WorkspacePermission,
} from '../auth/rbac';
import { createAssetAccessToken } from '../auth/security';
import { logStructured } from '../middleware/security';
import {
  assertAIProviderEnabled,
  getAIProviderStatus,
  invokeOptionalAIProvider,
  normalizeAIMetadataSuggestion,
} from '../services/aiBoundary';
import {
  buildDeterministicIntelligence,
  parseManualAnalyticsImport,
  summarizeAnalyticsSnapshots,
  type EngagementFormulaId,
} from '../services/analyticsService';
import { applyManualMetadataEdit } from '../services/domainLogic';
import {
  createBackgroundJobRecord,
  enqueueIdempotentJob,
  transitionJobFailure,
  transitionJobSuccess,
} from '../services/jobQueue';
import {
  buildPlatformOAuthUrl,
  exchangeOAuthCode,
  executeOfficialPlatformPublish,
  refreshPlatformAccessToken,
  revokePlatformConnection,
  SocialAdapterError,
  type HttpTransport,
} from '../services/socialAdapters';
import {
  getPlatformIntegrationsSnapshot,
  getPublicAppBaseUrl,
  isOfficialApiAvailableForPlatform,
} from '../services/socialCapabilities';
import { resolveSafeStoragePath } from '../services/storage';
import {
  createStoreBackup,
  listStoreBackups,
  restoreStoreFromBackup,
} from '../store/migration';
import {
  appendActivityEvent,
  appendAuditEvent,
  appendNotification,
  computeWorkspaceUsage,
  getDemoAnalyticsFixture,
  getStorePath,
  loadState,
  newId,
  saveState,
  toPublicSocialConnection,
} from '../store/repository';
import {
  acceptAiVariantSchema,
  executeOfficialPublishSchema,
  inviteMemberSchema,
  manualAnalyticsImportSchema,
  platformKeySchema,
  replyCommentSchema,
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
    const invitations = state.invitations.filter((i) => i.workspaceId === wsId);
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
      const wsId = req.workspace!.id;
      const state = loadState();
      const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
      const usage = computeWorkspaceUsage(state, wsId);
      const pendingCount = state.invitations.filter(
        (i) => i.workspaceId === wsId && i.status === 'PENDING'
      ).length;
      const quotaCheck = checkQuotaLimit(quotas, { ...usage, seatsUsed: usage.seatsUsed + pendingCount }, 'seats', 1);
      if (!quotaCheck.allowed) {
        return sendError(res, 403, 'QUOTA_EXCEEDED', quotaCheck.message || 'Seat quota reached.');
      }

      const normalizedEmail = parsed.data.email.toLowerCase();
      const now = new Date().toISOString();
      const existingUser = state.users.find((u) => u.email.toLowerCase() === normalizedEmail && u.id !== 'usr_demo_creator_os');

      // If invited user already exists, add them directly to the workspace membership so multi-tenant RBAC works immediately
      if (existingUser) {
        const alreadyMember = state.members.some(
          (m) => m.workspaceId === wsId && m.userId === existingUser.id
        );
        if (alreadyMember) {
          return sendError(res, 409, 'ALREADY_MEMBER', 'This user is already a member of the workspace.');
        }
        state.members.push({
          workspaceId: wsId,
          userId: existingUser.id,
          role: parsed.data.role,
          joinedAt: now,
        });
      }

      const invitation: WorkspaceInvitation = {
        id: newId('inv'),
        workspaceId: wsId,
        email: normalizedEmail,
        role: parsed.data.role,
        status: existingUser ? 'ACCEPTED' : 'PENDING',
        invitedBy: req.authUser!.email,
        createdAt: now,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      };
      state.invitations.unshift(invitation);
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'MEMBER_INVITED',
        entityType: 'invitation',
        entityId: invitation.id,
        summary: `Invited ${normalizedEmail} as ${parsed.data.role} (${invitation.status}).`,
        metadata: { role: parsed.data.role, status: invitation.status },
      });
      saveState(state);
      return res.status(201).json({ invitation });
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
      if (target.role === 'OWNER' && parsed.data.role !== 'OWNER') {
        const ownersCount = state.members.filter(
          (m) => m.workspaceId === wsId && m.role === 'OWNER'
        ).length;
        if (ownersCount <= 1) {
          return sendError(res, 400, 'LAST_OWNER_PROTECTED', 'Workspace must retain at least one Owner.');
        }
      }
      target.role = parsed.data.role;
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'MEMBER_ROLE_UPDATED',
        entityType: 'member',
        entityId: target.userId,
        summary: `Changed workspace member role to ${target.role}.`,
        metadata: { role: target.role },
      });
      saveState(state);
      return res.json({ member: target });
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
      return res.json({ invitation: inv });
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

  wsRouter.get('/backups', requirePermission('workspace:manage'), (req: WorkspaceAuthRequest, res) => {
    const state = loadState();
    return res.json({
      schemaVersion: state.schemaVersion,
      backups: listStoreBackups(getStorePath()),
      migrationReports: state.migrationReports || [],
      quarantinedCount: (state.quarantinedRecords || []).length,
    });
  });

  wsRouter.post('/backups', requirePermission('workspace:manage'), (req: WorkspaceAuthRequest, res) => {
    const state = loadState();
    saveState(state);
    const createdPath = createStoreBackup(getStorePath(), 'owner_snapshot');
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'BACKUP_CREATED',
      entityType: 'workspace',
      entityId: req.workspace!.id,
      summary: 'Created verified point-in-time workspace store backup.',
      metadata: { created: Boolean(createdPath) },
    });
    saveState(state);
    return res.status(201).json({
      created: Boolean(createdPath),
      backups: listStoreBackups(getStorePath()),
    });
  });

  wsRouter.post('/backups/restore', requirePermission('workspace:delete'), (req: WorkspaceAuthRequest, res) => {
    if (req.workspace!.isDemo) {
      return sendError(res, 403, 'DEMO_RESTRICTED', 'Backup restore is restricted to live workspace Owners.');
    }
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
    if (!filename) return sendError(res, 400, 'VALIDATION_ERROR', 'Provide backup filename to restore.');
    try {
      const result = restoreStoreFromBackup(getStorePath(), filename);
      return res.json(result);
    } catch (err) {
      return sendError(res, 400, 'RESTORE_FAILED', (err as Error).message);
    }
  });

  wsRouter.delete('/', requirePermission('workspace:delete'), (req: WorkspaceAuthRequest, res) => {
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
    createStoreBackup(getStorePath(), `pre_delete_${wsId}`);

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
    state.backgroundJobs = state.backgroundJobs.filter((j) => j.workspaceId !== wsId);
    state.analyticsSnapshots = state.analyticsSnapshots.filter((a) => a.workspaceId !== wsId);
    state.comments = state.comments.filter((c) => c.workspaceId !== wsId);
    state.notifications = state.notifications.filter((n) => n.workspaceId !== wsId);
    state.invitations = state.invitations.filter((i) => i.workspaceId !== wsId);
    saveState(state);
    return res.json({ deletedWorkspaceId: wsId });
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
    if (parsed.data.projectId !== undefined) asset.projectId = parsed.data.projectId;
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
  // OFFICIAL API PUBLISHING EXECUTION & DURABLE BACKGROUND JOB QUEUE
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

      const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
      const gate = isOfficialApiAvailableForPlatform(job.platform, wsConnections);
      const connection = wsConnections.find((c) => c.platform === job.platform);

      if (!gate.available || !connection) {
        return sendError(res, 409, 'OFFICIAL_API_NOT_READY', gate.reason);
      }

      const asset = job.assetId
        ? state.assets.find((a) => a.id === job.assetId && a.workspaceId === wsId && !a.deletedAt)
        : null;
      if (!asset) {
        return sendError(res, 400, 'ASSET_REQUIRED', 'Attach an uploaded video asset before executing Official API publish.');
      }

      const variant = state.platformVariants.find(
        (v) => v.projectId === job.projectId && v.platform === job.platform && v.workspaceId === wsId
      );
      if (!variant) {
        return sendError(res, 400, 'METADATA_REQUIRED', 'Platform metadata variant is required.');
      }

      const absPath = resolveSafeStoragePath(asset.storageRelPath);
      if (!fs.existsSync(absPath)) {
        return sendError(res, 404, 'ASSET_FILE_MISSING', 'Media file missing in private storage.');
      }
      const videoBuffer = fs.readFileSync(absPath);

      const idempotencyKey =
        parsed.data.idempotencyKey ||
        String(req.headers['idempotency-key'] || `pub:${job.id}:v${variant.version}`);

      const candidateBg = createBackgroundJobRecord({
        workspaceId: wsId,
        type: 'OFFICIAL_PUBLISH',
        platform: job.platform,
        entityId: job.id,
        idempotencyKey,
        payload: { publishJobId: job.id, platform: job.platform, assetId: asset.id },
        createdBy: req.authUser!.id,
      });

      const { job: bgJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidateBg);
      if (deduplicated) {
        return res.status(200).json({ deduplicated: true, backgroundJob: bgJob, publishJob: job });
      }

      bgJob.status = 'RUNNING';
      bgJob.startedAt = new Date().toISOString();
      state.backgroundJobs.unshift(bgJob);

      job.deliveryMode = 'OFFICIAL_API';
      job.publicationMethod = 'OFFICIAL_API';
      job.userConfirmedLivePublish = true;
      job.tiktokPrivacyLevel = parsed.data.tiktokPrivacyLevel || job.tiktokPrivacyLevel || 'SELF_ONLY';
      job.idempotencyKey = idempotencyKey;
      job.status = 'UPLOADING_API';
      job.updatedAt = new Date().toISOString();
      saveState(state);

      // Build short-lived signed URL for Instagram container API if needed
      const assetToken = createAssetAccessToken(asset.id, wsId, req.authUser!.id, 'inline', 600);
      const signedMediaUrl = `${getPublicAppBaseUrl(getRequestOrigin(req))}/api/v1/assets/stream?token=${encodeURIComponent(assetToken)}`;

      try {
        const outcome = await executeOfficialPlatformPublish(
          {
            connection,
            job,
            variant,
            asset,
            videoBuffer,
            publicMediaUrl: signedMediaUrl,
          },
          options.httpTransport
        );

        const completedBg = transitionJobSuccess(
          bgJob,
          `Official API ${outcome.finalStatus} (mediaId=${outcome.providerMediaId})`
        );
        const bgIdx = state.backgroundJobs.findIndex((b) => b.id === bgJob.id);
        if (bgIdx !== -1) state.backgroundJobs[bgIdx] = completedBg;

        job.status = outcome.finalStatus;
        job.providerRequestId = outcome.providerRequestId;
        job.providerMediaId = outcome.providerMediaId;
        job.providerErrorMessage = null;
        job.userProvidedPublicUrl = outcome.publicUrl;
        job.userProvidedPublishedAt = outcome.publishedAt;
        job.confirmedAt = outcome.publishedAt;
        job.confirmedBy = req.authUser!.email;
        job.confirmationProvenance = 'OFFICIAL_API_CONFIRMED';
        job.updatedAt = outcome.publishedAt;

        appendNotification(state, {
          workspaceId: wsId,
          level: 'SUCCESS',
          title: `${job.platform.toUpperCase()} Official API ${outcome.finalStatus === 'PUBLISHED_API' ? 'Published' : 'Processing'}`,
          message: `Returned media ID: ${outcome.providerMediaId}`,
          actionUrl: '/publishing',
        });
        appendAuditEvent(state, {
          workspaceId: wsId,
          actorId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          action: 'OFFICIAL_API_PUBLISH_EXECUTED',
          entityType: 'publishJob',
          entityId: job.id,
          summary: `Executed official ${job.platform} API publish (${outcome.finalStatus}).`,
          metadata: {
            platform: job.platform,
            providerMediaId: outcome.providerMediaId,
            finalStatus: outcome.finalStatus,
          },
        });
        saveState(state);

        return res.json({
          publishJob: job,
          backgroundJob: completedBg,
          outcome,
        });
      } catch (err) {
        const adapterErr =
          err instanceof SocialAdapterError
            ? err
            : new SocialAdapterError('OFFICIAL_PUBLISH_FAILED', (err as Error).message, 502, true);

        const failedBg = transitionJobFailure(
          bgJob,
          adapterErr.code,
          adapterErr.message,
          adapterErr.retryable
        );
        const bgIdx = state.backgroundJobs.findIndex((b) => b.id === bgJob.id);
        if (bgIdx !== -1) state.backgroundJobs[bgIdx] = failedBg;

        job.status =
          adapterErr.statusCode === 401
            ? 'NEEDS_REAUTHORIZATION'
            : adapterErr.code.includes('AUDIT') || adapterErr.code.includes('INELIGIBLE')
              ? 'BLOCKED_PLATFORM_REQUIREMENT'
              : 'FAILED';
        job.providerErrorMessage = adapterErr.message;
        job.updatedAt = new Date().toISOString();

        appendNotification(state, {
          workspaceId: wsId,
          level: 'ERROR',
          title: `${job.platform.toUpperCase()} Publish Failed`,
          message: adapterErr.message,
          actionUrl: '/publishing',
        });
        saveState(state);

        return sendError(res, adapterErr.statusCode, adapterErr.code, adapterErr.message, {
          backgroundJob: failedBg,
          publishJob: job,
        });
      }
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
    if (job.status === 'SUCCEEDED') {
      return sendError(res, 409, 'JOB_ALREADY_COMPLETED', 'Completed jobs cannot be cancelled.');
    }
    job.status = 'CANCELLED';
    job.updatedAt = new Date().toISOString();
    job.completedAt = job.updatedAt;
    saveState(state);
    return res.json({ job });
  });

  wsRouter.post('/jobs/:jobId/retry', requirePermission('publishing:execute'), (req: WorkspaceAuthRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const job = state.backgroundJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
    if (!job) return sendError(res, 404, 'JOB_NOT_FOUND', 'Background job not found.');
    job.status = 'PENDING';
    job.nextRunAt = new Date().toISOString();
    job.updatedAt = job.nextRunAt;
    saveState(state);
    return res.json({ job });
  });

  // =========================================================================
  // ANALYTICS (RAW + NORMALIZED + MANUAL IMPORT + SYNC)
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
        const imported = parseManualAnalyticsImport({
          workspaceId: wsId,
          format: parsed.data.format,
          content: parsed.data.content,
          sourceLabel: parsed.data.sourceLabel,
        });
        const state = loadState();
        state.analyticsSnapshots.unshift(...imported);
        appendAuditEvent(state, {
          workspaceId: wsId,
          actorId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          action: 'MANUAL_ANALYTICS_IMPORTED',
          entityType: 'analytics',
          entityId: wsId,
          summary: `Imported ${imported.length} labeled MANUAL_IMPORT analytics snapshot(s) from "${parsed.data.sourceLabel}".`,
          metadata: { count: imported.length, format: parsed.data.format },
        });
        saveState(state);
        return res.status(201).json({ importedCount: imported.length, snapshots: imported });
      } catch (err) {
        return sendError(res, 400, 'ANALYTICS_IMPORT_ERROR', (err as Error).message);
      }
    }
  );

  wsRouter.post('/analytics/sync', requirePermission('analytics:read'), (req: WorkspaceAuthRequest, res) => {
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
    const job = createBackgroundJobRecord({
      workspaceId: wsId,
      type: 'ANALYTICS_SYNC',
      platform: wsConnections[0].platform,
      entityId: wsId,
      idempotencyKey: `anl_sync:${wsId}:${new Date().toISOString().slice(0, 13)}`,
      createdBy: req.authUser!.id,
    });
    const { job: savedJob, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, job);
    if (!deduplicated) {
      state.backgroundJobs.unshift(savedJob);
      saveState(state);
    }
    return res.status(202).json({ queued: true, deduplicated, job: savedJob });
  });

  // =========================================================================
  // UNIFIED COMMENTS INBOX & CAPABILITY HANDLING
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

  wsRouter.post(
    '/comments/:commentId/reply',
    requirePermission('comments:moderate'),
    (req: WorkspaceAuthRequest, res) => {
      const parsed = replyCommentSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Provide reply text and explicit user confirmation.');
      }
      const wsId = req.workspace!.id;
      const state = loadState();
      const comment = state.comments.find((c) => c.id === req.params.commentId && c.workspaceId === wsId);
      if (!comment) return sendError(res, 404, 'COMMENT_NOT_FOUND', 'Comment not found.');

      if (comment.platform === 'tiktok') {
        return sendError(
          res,
          501,
          'CAPABILITY_UNSUPPORTED',
          'TikTok comment replies are unsupported by public creator APIs. Reply natively in TikTok Studio.'
        );
      }

      if (req.workspace!.isDemo) {
        comment.replyDraft = parsed.data.replyText;
        comment.status = 'REPLIED';
        comment.repliedAt = new Date().toISOString();
        saveState(state);
        return res.json({
          comment,
          note: 'Saved inside isolated DEMO workspace only (no external social API call made).',
        });
      }

      const conn = state.socialConnections.find(
        (c) => c.workspaceId === wsId && c.platform === comment.platform && c.status === 'CONNECTED'
      );
      if (!conn) {
        return sendError(
          res,
          503,
          'PLATFORM_NOT_CONNECTED',
          `Connect your official ${comment.platform} account with comment moderation permissions to post replies.`
        );
      }

      comment.replyDraft = parsed.data.replyText;
      comment.status = 'REPLIED';
      comment.repliedAt = new Date().toISOString();
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'COMMENT_REPLY_RECORDED',
        entityType: 'comment',
        entityId: comment.id,
        summary: `Recorded confirmed reply on ${comment.platform} comment.`,
        metadata: { platform: comment.platform },
      });
      saveState(state);
      return res.json({ comment });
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

    const renderPopupResult = (ok: boolean, message: string, platform?: string) => {
      const safeMsg = message.replace(/[<>&"']/g, '');
      const payloadJson = JSON.stringify({
        type: ok ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR',
        platform: platform || pathPlatform || null,
        message: safeMsg,
      });
      res.status(ok ? 200 : 400).setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Creator OS — Account Authorization</title></head>
  <body style="background:#0D1015;color:#F3F5F7;font-family:system-ui,sans-serif;padding:32px;">
    <h2 style="margin:0 0 8px;">${ok ? 'Account connected' : 'Authorization could not complete'}</h2>
    <p style="color:#A0AAB7;font-size:14px;">${safeMsg}</p>
    <script>
      (function () {
        var payload = ${payloadJson};
        if (window.opener) {
          window.opener.postMessage(payload, '*');
          setTimeout(function () { window.close(); }, 350);
        } else {
          window.location.href = '/connections';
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

    const [pending] = db.oauthPendingStates.splice(pendingIdx, 1);
    saveState(db);

    if (new Date(pending.expiresAt).getTime() < Date.now()) {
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
