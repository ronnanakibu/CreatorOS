import { createRequire } from 'node:module';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import multer from 'multer';
import type * as ArchiverFactory from 'archiver';

const require = createRequire(import.meta.url);
const { ZipArchive } = require('archiver') as {
  ZipArchive: new (options?: { zlib?: { level?: number } }) => ArchiverFactory.Archiver;
};
import type {
  Asset,
  ChannelProfile,
  ContentProject,
  Idea,
  PlatformKey,
  PublicUser,
  PublishJob,
  ResearchClaim,
  ResearchSource,
  ScriptVersion,
  StoryboardScene,
  Workspace,
  WorkspaceRole,
} from '../../shared/domain';
import {
  clearSessionCookie,
  createAssetAccessToken,
  CSRF_COOKIE_NAME,
  generateCsrfToken,
  generateOpaqueSessionSecret,
  hashCsrfToken,
  hashInvitationToken,
  hashPasswordAsync,
  hashSessionToken,
  isDemoAccessEnabled,
  isRegistrationEnabled,
  parseCookies,
  SESSION_COOKIE_NAME,
  setCsrfCookie,
  setSessionCookie,
  verifyAssetAccessToken,
  verifyCsrfForCookieMutation,
  verifyOriginForPreAuthMutation,
  verifyPasswordAsync,
  verifySessionToken,
} from '../auth/security';
import { checkQuotaLimit, defaultWorkspaceQuotas } from '../auth/rbac';
import { assertAIProviderEnabled, getAIProviderStatus } from '../services/aiBoundary';
import {
  applyManualMetadataEdit,
  buildDeterministicMetadataFromScript,
  buildHandoffDocuments,
  checkProjectFactLedgerReadiness,
  computeScriptBeatsDuration,
  createDefaultScriptBeats,
  detectNearDuplicateIdeas,
  reorderStoryboardScenes,
  switchVariantAuthoringMode,
  validateManualPublishReadiness,
  validatePlatformMetadata,
} from '../services/domainLogic';
import { getObjectStorageAdapter } from '../services/objectStorage';
import {
  getPlatformIntegrationsSnapshot,
  isOfficialApiAvailableForPlatform,
} from '../services/socialCapabilities';
import type { HttpTransport } from '../services/socialAdapters';
import {
  getDataDir,
  MAX_UPLOAD_BYTES,
  resolveSafeStoragePath,
  safeUnlink,
  validateUploadedFileAsync,
} from '../services/storage';
import { getTaskDispatcherHealth, verifyWorkerDispatchAuth } from '../services/taskDispatcher';
import {
  drainDueBackgroundJobs,
  executeNextBackgroundJob,
  getLocalWorkerHealth,
  runSchedulerTick,
} from '../services/workerEngine';
import {
  appendActivityEvent,
  appendAuditEvent,
  computeWorkspaceUsage,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  ensureProjectVariants,
  getDemoAnalyticsFixture,
  getStorePath,
  loadState,
  newId,
  releaseInFlightStorageBytes,
  reserveInFlightStorageBytes,
  saveState,
  toPublicSocialConnection,
} from '../store/repository';
import {
  acceptInvitationSchema,
  assetUploadMetadataSchema,
  channelProfileSchema,
  confirmManualPublishSchema,
  createClaimSchema,
  createIdeaSchema,
  createProjectSchema,
  createPublishJobSchema,
  createSceneSchema,
  createSourceSchema,
  createWorkspaceSchema,
  loginSchema,
  platformKeySchema,
  registerSchema,
  reorderScenesSchema,
  saveScriptVersionSchema,
  updateClaimSchema,
  updateIdeaSchema,
  updateProjectSchema,
  updatePublishJobSchema,
  updateSceneSchema,
  updateUserPreferencesSchema,
  updateVariantSchema,
  updateWorkspaceSchema,
} from '../validation/schemas';
import { registerV22WorkspaceRoutes, requirePermission } from './v22Routes';

interface AuthenticatedRequest extends Request {
  authUser?: {
    id: string;
    email: string;
    isDemoSession: boolean;
    sessionId?: string;
  };
  workspaceRole?: WorkspaceRole;
  workspace?: Workspace;
}

const uploadTempDir = path.join(os.tmpdir(), 'creator-os-uploads');
fs.mkdirSync(uploadTempDir, { recursive: true });

const upload = multer({
  dest: uploadTempDir,
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
});

function toPublicUser(u: {
  id: string;
  email: string;
  displayName: string;
  preferences?: { locale: 'en' | 'id'; theme: 'dark' | 'light'; timezone: string };
  createdAt: string;
}): PublicUser {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    preferences: u.preferences || { locale: 'en', theme: 'dark', timezone: 'Asia/Jakarta' },
    createdAt: u.createdAt,
  };
}

function sendError(res: Response, status: number, code: string, message: string, details?: unknown) {
  return res.status(status).json({ error: { code, message, details } });
}

function getReqOrigin(req: Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

export async function getReadinessReport(): Promise<{
  ready: boolean;
  version: string;
  persistence: {
    driver: 'json' | 'sqlite' | 'postgres';
    ready: boolean;
    schemaVersion: number | null;
    workspacesCount: number;
    detail: string;
  };
  objectStorage: {
    driver: 'local' | 'gcs';
    ready: boolean;
    status: string;
    detail: string;
  };
  taskDispatcher: {
    mode: 'local' | 'cloud_tasks';
    ready: boolean;
    status: string;
    detail: string;
  };
  deploymentMode: 'PERSONAL_SINGLE_INSTANCE';
  localWorker: ReturnType<typeof getLocalWorkerHealth>;
  optionalIntegrations: {
    aiProvider: string;
  };
  timestamp: string;
}> {
  const rawDriver = (process.env.PERSISTENCE_DRIVER || 'json').trim().toLowerCase();
  const driver =
    rawDriver === 'json' || rawDriver === 'sqlite'
      ? (rawDriver as 'json' | 'sqlite')
      : (rawDriver as 'postgres' | 'json' | 'sqlite');

  let persistenceReady = false;
  let schemaVersion: number | null = null;
  let workspacesCount = 0;
  let persistenceDetail = '';

  if (driver !== 'json' && driver !== 'sqlite') {
    persistenceReady = false;
    persistenceDetail = `PERSISTENCE_DRIVER="${driver}" is unsupported in personal single-instance mode (use PERSISTENCE_DRIVER=json or PERSISTENCE_DRIVER=sqlite).`;
  } else {
    try {
      const dataDir = getDataDir();
      fs.mkdirSync(dataDir, { recursive: true });
      // Real write -> atomic rename -> unlink probe verifying DATA_DIR durability
      const probeSrc = path.join(dataDir, `.ready-probe-${process.pid}-${Date.now()}.tmp`);
      const probeDst = path.join(dataDir, `.ready-probe-${process.pid}-${Date.now()}.ren`);
      fs.writeFileSync(probeSrc, 'ok', 'utf8');
      fs.renameSync(probeSrc, probeDst);
      safeUnlink(probeDst);

      const st = loadState();
      if (driver === 'sqlite') {
        const dbPath = path.join(path.resolve(dataDir), 'creator-os.db');
        fs.accessSync(dbPath, fs.constants.R_OK | fs.constants.W_OK);
        persistenceReady = true;
        schemaVersion = st.schemaVersion;
        workspacesCount = st.workspaces.length;
        persistenceDetail = `SQLite store readable/writable in ${dataDir}.`;
      } else {
        const storePath = getStorePath();
        fs.accessSync(storePath, fs.constants.R_OK | fs.constants.W_OK);
        persistenceReady = true;
        schemaVersion = st.schemaVersion;
        workspacesCount = st.workspaces.length;
        persistenceDetail = `Local JSON store readable/writable with atomic rename verified in ${dataDir}.`;
      }
    } catch (err) {
      persistenceReady = false;
      persistenceDetail = err instanceof Error ? err.message : 'Local store unavailable.';
    }
  }

  let objectStorage;
  try {
    objectStorage = await getObjectStorageAdapter().checkHealth();
  } catch (err) {
    objectStorage = {
      driver: ((process.env.OBJECT_STORAGE_DRIVER || 'local').trim().toLowerCase() === 'gcs'
        ? 'gcs'
        : 'local') as 'local' | 'gcs',
      ready: false,
      status: 'NOT_PROVISIONED' as const,
      detail: err instanceof Error ? err.message : 'Object storage driver invalid.',
    };
  }
  const taskDispatcher = getTaskDispatcherHealth();
  const localWorker = getLocalWorkerHealth();
  const ready = persistenceReady && objectStorage.ready && taskDispatcher.ready;

  return {
    ready,
    version: '2.4.0-personal',
    deploymentMode: 'PERSONAL_SINGLE_INSTANCE',
    persistence: {
      driver,
      ready: persistenceReady,
      schemaVersion,
      workspacesCount,
      detail: persistenceDetail,
    },
    objectStorage,
    taskDispatcher,
    localWorker,
    optionalIntegrations: {
      aiProvider: getAIProviderStatus().status,
    },
    timestamp: new Date().toISOString(),
  };
}

function issuePersistedSession(
  req: Request,
  res: Response,
  user: { id: string; email: string },
  isDemoSession: boolean
): { token: string; csrfToken: string } {
  const state = loadState();
  const { sessionId, rawToken, tokenHash, csrfToken, csrfTokenHash, expiresAt } =
    generateOpaqueSessionSecret();
  const now = new Date().toISOString();
  state.sessions.unshift({
    id: sessionId,
    userId: user.id,
    email: user.email,
    isDemoSession,
    tokenHash,
    csrfTokenHash,
    userAgent: String(req.headers['user-agent'] || 'CreatorOS Client').slice(0, 180),
    createdAt: now,
    lastActiveAt: now,
    expiresAt,
    revokedAt: null,
  });
  // Prune expired/revoked sessions beyond 200 entries
  if (state.sessions.length > 200) {
    state.sessions = state.sessions.slice(0, 200);
  }
  saveState(state);
  setSessionCookie(req, res, rawToken, csrfToken);
  return { token: rawToken, csrfToken };
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  let rawToken: string | null = null;
  let usedCookie = false;

  if (header && header.startsWith('Bearer ')) {
    rawToken = header.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      rawToken = cookies[SESSION_COOKIE_NAME];
      usedCookie = true;
    }
  }

  if (!rawToken) {
    return sendError(res, 401, 'UNAUTHORIZED', 'Authentication required. Please sign in.');
  }

  const state = loadState();
  const nowMs = Date.now();
  const tokenHash = hashSessionToken(rawToken);
  const persisted = state.sessions.find((s) => s.tokenHash === tokenHash);

  if (persisted) {
    if (persisted.revokedAt || new Date(persisted.expiresAt).getTime() <= nowMs) {
      return sendError(
        res,
        401,
        'SESSION_REVOKED_OR_EXPIRED',
        'Your session has expired or been signed out. Please sign in again.'
      );
    }

    // Enforce per-session cryptographic CSRF token + Origin + Sec-Fetch-Site for cookie mutations (SEC-02)
    if (usedCookie) {
      const csrfCheck = verifyCsrfForCookieMutation(req, persisted.csrfTokenHash);
      if (!csrfCheck.ok) {
        return sendError(
          res,
          403,
          'CSRF_VERIFICATION_FAILED',
          csrfCheck.reason || 'Cross-site request blocked. Provide valid X-CSRF-Token header.'
        );
      }
    }

    const user = state.users.find((u) => u.id === persisted.userId);
    if (!user) {
      return sendError(res, 401, 'USER_NOT_FOUND', 'Account not found.');
    }
    persisted.lastActiveAt = new Date(nowMs).toISOString();
    req.authUser = {
      id: user.id,
      email: user.email,
      isDemoSession: persisted.isDemoSession,
      sessionId: persisted.id,
    };
    return next();
  }

  // Fallback for legacy HMAC tokens (Bearer-only for mutations; cookie mutations require persisted session CSRF)
  if (usedCookie) {
    const csrfCheck = verifyCsrfForCookieMutation(req, null);
    if (!csrfCheck.ok) {
      return sendError(
        res,
        403,
        'CSRF_VERIFICATION_FAILED',
        csrfCheck.reason || 'Session CSRF state is missing; refresh session and retry.'
      );
    }
  }

  const payload = verifySessionToken(rawToken);
  if (!payload) {
    return sendError(res, 401, 'SESSION_INVALID', 'Your session has expired or is invalid. Please sign in again.');
  }
  const user = state.users.find((u) => u.id === payload.sub);
  if (!user) {
    return sendError(res, 401, 'USER_NOT_FOUND', 'Account not found.');
  }
  req.authUser = {
    id: user.id,
    email: user.email,
    isDemoSession: payload.isDemoSession,
    sessionId: payload.sid,
  };
  return next();
}

function requireWorkspaceMember(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = req.authUser;
  if (!user) {
    return sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  }
  const workspaceId = String(req.params.workspaceId || '');
  const state = loadState();
  const workspace = state.workspaces.find((w) => w.id === workspaceId);
  if (!workspace) {
    return sendError(res, 404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  }
  const membership = state.members.find((m) => m.workspaceId === workspaceId && m.userId === user.id);
  if (!membership) {
    return sendError(
      res,
      403,
      'WORKSPACE_FORBIDDEN',
      'You do not have access to this workspace.'
    );
  }
  // Enforce strict Demo/Live isolation
  if (user.isDemoSession && !workspace.isDemo) {
    return sendError(res, 403, 'DEMO_ISOLATION_VIOLATION', 'Demo sessions cannot access live workspaces.');
  }
  if (!user.isDemoSession && workspace.isDemo) {
    return sendError(res, 403, 'DEMO_ISOLATION_VIOLATION', 'Live accounts cannot write into the isolated Demo workspace.');
  }
  req.workspace = workspace;
  req.workspaceRole = membership.role;
  return next();
}

export function createApiRouter(options: { httpTransport?: HttpTransport } = {}): express.Router {
  const router = express.Router();

  // Health & Readiness endpoints (API-02)
  router.get(['/health', '/healthz'], (_req, res) => {
    res.json({
      status: 'ok',
      version: '2.4.0-personal',
      mode: 'MANUAL_FIRST',
      deploymentMode: 'PERSONAL_SINGLE_INSTANCE',
      aiProvider: getAIProviderStatus().status,
      timestamp: new Date().toISOString(),
    });
  });

  router.get(['/ready', '/readyz'], async (_req, res) => {
    const report = await getReadinessReport();
    return res.status(report.ready ? 200 : 503).json(report);
  });

  // Public auth capability discovery for LoginPage (registration & demo gating in personal mode)
  router.get('/auth/config', (_req, res) => {
    return res.json({
      registrationEnabled: isRegistrationEnabled(process.env),
      demoEnabled: isDemoAccessEnabled(process.env),
      deploymentMode: 'PERSONAL_SINGLE_INSTANCE',
    });
  });

  // Internal worker & scheduler dispatch endpoints (JOB-01 — authenticated)
  router.post('/internal/worker/dispatch', async (req, res) => {
    if (!verifyWorkerDispatchAuth(req.headers)) {
      return sendError(res, 401, 'WORKER_AUTH_REQUIRED', 'Unauthorized worker dispatch request.');
    }
    const targetJobId = typeof req.body?.jobId === 'string' ? req.body.jobId.trim() : undefined;
    if (targetJobId) {
      const result = await executeNextBackgroundJob({
        targetJobId,
        transport: options.httpTransport,
      });
      return res.json(result);
    }
    const results = await drainDueBackgroundJobs({
      maxJobs: Number(req.body?.maxJobs) || 10,
      transport: options.httpTransport,
    });
    return res.json({ executedCount: results.length, results });
  });

  router.post('/internal/scheduler/tick', async (req, res) => {
    if (!verifyWorkerDispatchAuth(req.headers)) {
      return sendError(res, 401, 'WORKER_AUTH_REQUIRED', 'Unauthorized scheduler tick request.');
    }
    const executeDueJobs = req.body?.executeDueJobs !== false;
    const result = await runSchedulerTick({
      executeDueJobs,
      transport: options.httpTransport,
    });
    return res.json(result);
  });

  // =========================================================================
  // AUTH ROUTES (DURABLE SERVER-PERSISTED SESSIONS + HTTPONLY COOKIES + CSRF)
  // =========================================================================

  router.post('/auth/register', async (req, res) => {
    if (!isRegistrationEnabled(process.env)) {
      return sendError(
        res,
        403,
        'REGISTRATION_DISABLED',
        'Public registration is disabled on this private instance. Provision the owner account via CLI (npm run bootstrap:owner).'
      );
    }
    const originCheck = verifyOriginForPreAuthMutation(req);
    if (!originCheck.ok) {
      return sendError(res, 403, 'ORIGIN_FORBIDDEN', originCheck.reason || 'Cross-site registration blocked.');
    }
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid registration data', parsed.error.flatten());
    }
    const { email, password, displayName, workspaceName } = parsed.data;
    const normalizedEmail = email.toLowerCase();
    const state = loadState();
    if (state.users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
      return sendError(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }

    const now = new Date().toISOString();
    const { hash, salt } = await hashPasswordAsync(password);
    const userId = newId('usr');
    const newUser = {
      id: userId,
      email: normalizedEmail,
      displayName,
      passwordHash: hash,
      passwordSalt: salt,
      preferences: {
        locale: 'en' as const,
        theme: 'dark' as const,
        timezone: 'Asia/Jakarta',
      },
      createdAt: now,
      updatedAt: now,
    };
    state.users.push(newUser);

    const workspaceId = newId('ws');
    const workspace: Workspace = {
      id: workspaceId,
      name: workspaceName || `${displayName}'s Studio`,
      timezone: 'Asia/Jakarta',
      language: 'en',
      isDemo: false,
      onboardingCompleted: false,
      defaults: {
        contentAssistanceMode: 'MANUAL',
        metadataAuthoringMode: 'MANUAL',
        mediaIntakeMode: 'MANUAL_UPLOAD',
        publishingDeliveryMode: 'MANUAL_UPLOAD',
      },
      quotas: defaultWorkspaceQuotas(),
      aiKillSwitchEnabled: false,
      createdAt: now,
      updatedAt: now,
      createdBy: userId,
    };
    state.workspaces.push(workspace);
    state.members.push({
      workspaceId,
      userId,
      role: 'OWNER',
      joinedAt: now,
    });

    // NOTE (SEC-05): Pending invitations are NEVER auto-accepted by email match on signup.
    // Invited recipients must explicitly accept via single-use invitation token at POST /api/v1/invitations/accept.

    appendAuditEvent(state, {
      workspaceId,
      actorId: userId,
      actorEmail: normalizedEmail,
      action: 'USER_REGISTERED',
      entityType: 'workspace',
      entityId: workspaceId,
      summary: `Created live workspace "${workspace.name}" in Manual-First mode.`,
      metadata: { isDemo: false },
    });

    saveState(state);
    const { token, csrfToken } = issuePersistedSession(req, res, { id: userId, email: normalizedEmail }, false);
    const memberWsIds = new Set(state.members.filter((m) => m.userId === userId).map((m) => m.workspaceId));
    const workspaces = state.workspaces.filter((w) => memberWsIds.has(w.id) && !w.isDemo);
    return res.status(201).json({
      token,
      csrfToken,
      user: toPublicUser(newUser),
      workspaces,
    });
  });

  router.post('/auth/login', async (req, res) => {
    const originCheck = verifyOriginForPreAuthMutation(req);
    if (!originCheck.ok) {
      return sendError(res, 403, 'ORIGIN_FORBIDDEN', originCheck.reason || 'Cross-site sign-in blocked.');
    }
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Enter a valid email and password.');
    }
    const { email, password } = parsed.data;
    const normalizedEmail = email.toLowerCase();
    const state = loadState();
    const user = state.users.find((u) => u.email.toLowerCase() === normalizedEmail);
    const passwordValid =
      user && user.id !== DEMO_USER_ID
        ? await verifyPasswordAsync(password, user.passwordHash, user.passwordSalt)
        : false;
    if (!user || !passwordValid) {
      return sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const memberWsIds = new Set(state.members.filter((m) => m.userId === user.id).map((m) => m.workspaceId));
    const workspaces = state.workspaces.filter((w) => memberWsIds.has(w.id) && !w.isDemo);

    if (workspaces[0]) {
      appendAuditEvent(state, {
        workspaceId: workspaces[0].id,
        actorId: user.id,
        actorEmail: user.email,
        action: 'USER_SIGNED_IN',
        entityType: 'user',
        entityId: user.id,
        summary: 'Signed in to live Creator OS workspace.',
        metadata: { isDemo: false },
      });
      saveState(state);
    }

    const { token, csrfToken } = issuePersistedSession(req, res, { id: user.id, email: user.email }, false);
    return res.json({
      token,
      csrfToken,
      user: toPublicUser(user),
      workspaces,
    });
  });

  router.post('/auth/demo', (req, res) => {
    if (!isDemoAccessEnabled(process.env)) {
      return sendError(
        res,
        403,
        'DEMO_DISABLED',
        'Demo workspace access is disabled in production on this private instance.'
      );
    }
    const originCheck = verifyOriginForPreAuthMutation(req);
    if (!originCheck.ok) {
      return sendError(res, 403, 'ORIGIN_FORBIDDEN', originCheck.reason || 'Cross-site demo session blocked.');
    }
    const state = loadState();
    const demoUser = state.users.find((u) => u.id === DEMO_USER_ID);
    const demoWs = state.workspaces.find((w) => w.id === DEMO_WORKSPACE_ID);
    if (!demoUser || !demoWs) {
      return sendError(res, 500, 'DEMO_UNAVAILABLE', 'Demo workspace could not be loaded.');
    }
    const { token, csrfToken } = issuePersistedSession(req, res, { id: demoUser.id, email: demoUser.email }, true);
    return res.json({
      token,
      csrfToken,
      user: toPublicUser(demoUser),
      workspaces: [demoWs],
    });
  });

  router.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const sid = req.authUser?.sessionId;
    if (sid) {
      const ses = state.sessions.find((s) => s.id === sid && s.userId === req.authUser!.id);
      if (ses) {
        ses.revokedAt = new Date().toISOString();
        saveState(state);
      }
    }
    clearSessionCookie(req, res);
    return res.json({ loggedOut: true });
  });

  router.post('/auth/logout-all', requireAuth, (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const now = new Date().toISOString();
    let revokedCount = 0;
    for (const s of state.sessions) {
      if (s.userId === req.authUser!.id && !s.revokedAt) {
        s.revokedAt = now;
        revokedCount += 1;
      }
    }
    saveState(state);
    clearSessionCookie(req, res);
    return res.json({ loggedOutAll: true, revokedCount });
  });

  router.get('/auth/sessions', requireAuth, (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const nowMs = Date.now();
    const sessions = state.sessions
      .filter(
        (s) =>
          s.userId === req.authUser!.id &&
          !s.revokedAt &&
          new Date(s.expiresAt).getTime() > nowMs
      )
      .map((s) => ({
        id: s.id,
        isCurrent: s.id === req.authUser!.sessionId,
        isDemoSession: s.isDemoSession,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
        lastActiveAt: s.lastActiveAt,
        expiresAt: s.expiresAt,
      }));
    return res.json({ sessions });
  });

  router.delete('/auth/sessions/:sessionId', requireAuth, (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const target = state.sessions.find(
      (s) => s.id === req.params.sessionId && s.userId === req.authUser!.id
    );
    if (!target) return sendError(res, 404, 'SESSION_NOT_FOUND', 'Session not found.');
    target.revokedAt = new Date().toISOString();
    saveState(state);
    if (target.id === req.authUser!.sessionId) {
      clearSessionCookie(req, res);
    }
    return res.json({ revoked: true, sessionId: target.id });
  });

  router.patch('/auth/preferences', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = updateUserPreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid preferences.');
    }
    const state = loadState();
    const user = state.users.find((u) => u.id === req.authUser!.id);
    if (!user) return sendError(res, 404, 'USER_NOT_FOUND', 'User not found.');
    user.preferences = {
      locale: parsed.data.locale ?? user.preferences?.locale ?? 'en',
      theme: parsed.data.theme ?? user.preferences?.theme ?? 'dark',
      timezone: parsed.data.timezone ?? user.preferences?.timezone ?? 'Asia/Jakarta',
    };
    user.updatedAt = new Date().toISOString();
    saveState(state);
    return res.json({ user: toPublicUser(user) });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const user = state.users.find((u) => u.id === req.authUser!.id)!;
    const memberWsIds = new Set(state.members.filter((m) => m.userId === user.id).map((m) => m.workspaceId));
    const workspaces = state.workspaces.filter((w) =>
      memberWsIds.has(w.id) && (req.authUser!.isDemoSession ? w.isDemo : !w.isDemo)
    );
    return res.json({
      user: toPublicUser(user),
      isDemoSession: req.authUser!.isDemoSession,
      workspaces,
    });
  });

  router.get('/auth/session', (req: AuthenticatedRequest, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (!cookieToken) {
      return res.json({ authenticated: false, user: null, isDemoSession: false, workspaces: [], csrfToken: null });
    }
    const tokenHash = hashSessionToken(cookieToken);
    const state = loadState();
    const session = state.sessions.find((s) => s.tokenHash === tokenHash && !s.revokedAt);
    if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
      return res.json({ authenticated: false, user: null, isDemoSession: false, workspaces: [], csrfToken: null });
    }
    const user = state.users.find((u) => u.id === session.userId);
    if (!user) {
      return res.json({ authenticated: false, user: null, isDemoSession: false, workspaces: [], csrfToken: null });
    }

    // Ensure session has a bound CSRF token and matching cookie
    const existingCsrfCookie = cookies[CSRF_COOKIE_NAME];
    let csrfToken: string;
    if (
      session.csrfTokenHash &&
      existingCsrfCookie &&
      hashCsrfToken(existingCsrfCookie) === session.csrfTokenHash
    ) {
      csrfToken = existingCsrfCookie;
    } else {
      const generated = generateCsrfToken();
      session.csrfTokenHash = generated.csrfTokenHash;
      csrfToken = generated.csrfToken;
      setCsrfCookie(req, res, csrfToken);
    }

    session.lastActiveAt = new Date().toISOString();
    saveState(state);
    const memberWsIds = new Set(state.members.filter((m) => m.userId === user.id).map((m) => m.workspaceId));
    const workspaces = state.workspaces.filter((w) =>
      memberWsIds.has(w.id) && (session.isDemoSession ? w.isDemo : !w.isDemo)
    );
    return res.json({
      authenticated: true,
      csrfToken,
      user: toPublicUser(user),
      isDemoSession: session.isDemoSession,
      workspaces,
    });
  });

  // =========================================================================
  // EXPLICIT RECIPIENT-BOUND INVITATION ACCEPTANCE (SEC-05)
  // =========================================================================

  router.post('/invitations/accept', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.authUser!.isDemoSession) {
      return sendError(res, 403, 'DEMO_RESTRICTED', 'Sign in with a live account to accept workspace invitations.');
    }
    const parsed = acceptInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Provide a valid invitation token.');
    }

    const tokenHash = hashInvitationToken(parsed.data.token);
    const state = loadState();
    const invitation = state.invitations.find((inv) => inv.tokenHash === tokenHash);
    if (!invitation) {
      return sendError(res, 404, 'INVITATION_NOT_FOUND', 'Invitation token is invalid or unrecognized.');
    }
    if (invitation.status !== 'PENDING') {
      return sendError(res, 409, 'INVITATION_NOT_PENDING', `This invitation has already been ${invitation.status.toLowerCase()}.`);
    }
    if (new Date(invitation.expiresAt).getTime() <= Date.now()) {
      invitation.status = 'EXPIRED';
      saveState(state);
      return sendError(res, 410, 'INVITATION_EXPIRED', 'This invitation token has expired. Ask a workspace owner to send a new invitation.');
    }

    if (invitation.email.toLowerCase() !== req.authUser!.email.toLowerCase()) {
      return sendError(
        res,
        403,
        'INVITATION_EMAIL_MISMATCH',
        'This invitation was issued to a different email address. Sign in with the invited email account.'
      );
    }

    const workspace = state.workspaces.find((w) => w.id === invitation.workspaceId && !w.isDemo);
    if (!workspace) {
      return sendError(res, 404, 'WORKSPACE_NOT_FOUND', 'Target workspace no longer exists.');
    }

    const now = new Date().toISOString();
    let membership = state.members.find(
      (m) => m.workspaceId === workspace.id && m.userId === req.authUser!.id
    );
    if (!membership) {
      membership = {
        workspaceId: workspace.id,
        userId: req.authUser!.id,
        role: invitation.role,
        joinedAt: now,
      };
      state.members.push(membership);
    }
    invitation.status = 'ACCEPTED';
    invitation.acceptedAt = now;
    invitation.acceptedByUserId = req.authUser!.id;

    appendAuditEvent(state, {
      workspaceId: workspace.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'INVITATION_ACCEPTED',
      entityType: 'invitation',
      entityId: invitation.id,
      summary: `${req.authUser!.email} explicitly accepted workspace invitation as ${invitation.role}.`,
      metadata: { role: invitation.role },
    });
    saveState(state);

    return res.json({
      accepted: true,
      workspace,
      membership,
    });
  });

  // =========================================================================
  // PRIVATE SIGNED ASSET STREAMING (NO PUBLIC URLS + RFC 9110 416 RANGE)
  // =========================================================================

  router.get('/assets/stream', (req, res) => {
    const token = String(req.query.token || '');
    const payload = verifyAssetAccessToken(token);
    if (!payload) {
      return sendError(res, 401, 'ASSET_TOKEN_INVALID', 'Asset access link expired or invalid.');
    }
    const state = loadState();
    const asset = state.assets.find(
      (a) => a.id === payload.assetId && a.workspaceId === payload.workspaceId && !a.deletedAt
    );
    if (!asset) {
      return sendError(res, 404, 'ASSET_NOT_FOUND', 'Asset not found.');
    }
    try {
      const absPath = resolveSafeStoragePath(asset.storageRelPath);
      if (!fs.existsSync(absPath)) {
        return sendError(res, 404, 'ASSET_FILE_MISSING', 'Stored media file is missing on server.');
      }
      const stat = fs.statSync(absPath);
      const safeDownloadName = asset.originalName.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', asset.detectedMimeType || asset.mimeType);
      res.setHeader('Content-Disposition', `${payload.disposition}; filename="${safeDownloadName}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Accept-Ranges', 'bytes');

      const range = req.headers.range;
      if (range && payload.disposition === 'inline') {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!match || (!match[1] && !match[2])) {
          res.status(416);
          res.setHeader('Content-Range', `bytes */${stat.size}`);
          return res.end();
        }
        let start: number;
        let end: number;
        if (!match[1] && match[2]) {
          // Suffix byte range: bytes=-N
          const suffix = parseInt(match[2], 10);
          if (!Number.isFinite(suffix) || suffix <= 0 || stat.size === 0) {
            res.status(416);
            res.setHeader('Content-Range', `bytes */${stat.size}`);
            return res.end();
          }
          start = Math.max(0, stat.size - suffix);
          end = stat.size - 1;
        } else {
          start = parseInt(match[1], 10);
          end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
        }
        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          start >= stat.size ||
          start > end
        ) {
          res.status(416);
          res.setHeader('Content-Range', `bytes */${stat.size}`);
          return res.end();
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        return fs.createReadStream(absPath, { start, end }).pipe(res);
      }
      res.setHeader('Content-Length', String(stat.size));
      return fs.createReadStream(absPath).pipe(res);
    } catch {
      return sendError(res, 403, 'ASSET_PATH_FORBIDDEN', 'Asset path validation failed.');
    }
  });

  // =========================================================================
  // WORKSPACE-SCOPED ROUTES (ALL SERVER-AUTHORIZED)
  // =========================================================================

  router.post('/workspaces', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.authUser!.isDemoSession) {
      return sendError(res, 403, 'DEMO_RESTRICTED', 'Create a live account to create additional workspaces.');
    }
    const parsed = createWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid workspace input');
    }
    const state = loadState();
    const now = new Date().toISOString();
    const ws: Workspace = {
      id: newId('ws'),
      name: parsed.data.name,
      timezone: parsed.data.timezone,
      language: parsed.data.language,
      isDemo: false,
      onboardingCompleted: false,
      defaults: {
        contentAssistanceMode: 'MANUAL',
        metadataAuthoringMode: 'MANUAL',
        mediaIntakeMode: 'MANUAL_UPLOAD',
        publishingDeliveryMode: 'MANUAL_UPLOAD',
      },
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
    };
    state.workspaces.push(ws);
    state.members.push({
      workspaceId: ws.id,
      userId: req.authUser!.id,
      role: 'OWNER',
      joinedAt: now,
    });
    appendAuditEvent(state, {
      workspaceId: ws.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'WORKSPACE_CREATED',
      entityType: 'workspace',
      entityId: ws.id,
      summary: `Created workspace "${ws.name}".`,
      metadata: {},
    });
    saveState(state);
    return res.status(201).json({ workspace: ws });
  });

  const wsRouter = express.Router({ mergeParams: true });
  wsRouter.use(requireAuth, requireWorkspaceMember, (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const role = req.workspaceRole;
    if (!role) return sendError(res, 403, 'WORKSPACE_ACCESS_DENIED', 'Workspace role missing.');
    const method = req.method.toUpperCase();
    const p = req.path || '/';
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }
    // Notifications mark-read is allowed for any workspace member; analytics routes enforce their own permission.
    if (p.startsWith('/notifications') || p.startsWith('/analytics')) {
      return next();
    }
    if (role === 'VIEWER' || role === 'ANALYST') {
      return sendError(
        res,
        403,
        'INSUFFICIENT_ROLE_PERMISSION',
        `Your workspace role (${role}) is read-only for this workspace action.`
      );
    }
    return next();
  });

  wsRouter.patch('/', requirePermission('workspace:manage'), (req: AuthenticatedRequest, res) => {
    const parsed = updateWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid workspace update');
    }
    const data = parsed.data;
    const state = loadState();
    const ws = state.workspaces.find((w) => w.id === req.workspace!.id)!;
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === ws.id);
    const nextKillSwitch = data.aiKillSwitchEnabled ?? ws.aiKillSwitchEnabled ?? false;
    const aiStatus = getAIProviderStatus({ ...ws, aiKillSwitchEnabled: nextKillSwitch });

    if (data.defaults?.contentAssistanceMode === 'AI_GATEWAY' && !aiStatus.enabled) {
      return sendError(
        res,
        409,
        'AI_PROVIDER_NOT_CONFIGURED',
        'AI API/Gateway mode is not configured or kill-switched. Configure server-side AI provider secrets before enabling it.'
      );
    }
    if (data.defaults?.metadataAuthoringMode === 'AI_ASSISTED' && !aiStatus.enabled) {
      return sendError(
        res,
        409,
        'AI_PROVIDER_NOT_CONFIGURED',
        'AI-assisted metadata mode requires a configured AI provider. Manual mode remains active.'
      );
    }
    if (data.defaults?.publishingDeliveryMode === 'OFFICIAL_API') {
      const anyOfficialReady = getPlatformIntegrationsSnapshot(wsConnections, getReqOrigin(req)).some(
        (p) => p.officialApiPublishingEnabled
      );
      if (!anyOfficialReady) {
        return sendError(
          res,
          409,
          'OFFICIAL_API_NOT_CONFIGURED',
          'Official API publishing is locked until at least one platform OAuth connection, required scopes, and app approvals are configured.'
        );
      }
    }

    const now = new Date().toISOString();
    if (data.name !== undefined) ws.name = data.name;
    if (data.timezone !== undefined) ws.timezone = data.timezone;
    if (data.language !== undefined) ws.language = data.language;
    if (data.onboardingCompleted !== undefined) ws.onboardingCompleted = data.onboardingCompleted;
    if (data.aiKillSwitchEnabled !== undefined) ws.aiKillSwitchEnabled = data.aiKillSwitchEnabled;
    if (data.defaults) {
      ws.defaults = { ...ws.defaults, ...data.defaults };
    }
    ws.updatedAt = now;

    appendAuditEvent(state, {
      workspaceId: ws.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'WORKSPACE_UPDATED',
      entityType: 'workspace',
      entityId: ws.id,
      summary: `Updated workspace settings for "${ws.name}".`,
      metadata: {
        contentAssistanceMode: ws.defaults.contentAssistanceMode,
        metadataAuthoringMode: ws.defaults.metadataAuthoringMode,
        mediaIntakeMode: ws.defaults.mediaIntakeMode,
        publishingDeliveryMode: ws.defaults.publishingDeliveryMode,
        aiKillSwitchEnabled: Boolean(ws.aiKillSwitchEnabled),
      },
    });
    saveState(state);
    return res.json({ workspace: ws });
  });

  // Integrations & operating modes status
  wsRouter.get('/integrations', (req: AuthenticatedRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    return res.json({
      workspaceDefaults: req.workspace!.defaults,
      aiProvider: getAIProviderStatus(req.workspace),
      platforms: getPlatformIntegrationsSnapshot(wsConnections, getReqOrigin(req)),
      connections: wsConnections.map(toPublicSocialConnection),
    });
  });

  // Explicit guard if anything ever attempts to invoke an AI task
  wsRouter.post('/ai/invoke', (req: AuthenticatedRequest, res) => {
    const taskName = typeof req.body?.task === 'string' ? req.body.task : 'unknown';
    try {
      assertAIProviderEnabled(taskName, req.workspace);
      return sendError(
        res,
        400,
        'USE_TASK_SPECIFIC_ENDPOINT',
        'Use a task-specific draft endpoint (e.g. /projects/:projectId/variants/:platform/ai-suggest) so suggestions never overwrite manual content.'
      );
    } catch (err) {
      const e = err as { statusCode?: number; code?: string; message: string };
      return sendError(res, e.statusCode || 503, e.code || 'AI_PROVIDER_NOT_CONFIGURED', e.message);
    }
  });

  // Overview summary (real workspace records; zero fabricated live KPIs)
  wsRouter.get('/overview', (req: AuthenticatedRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const projects = state.projects.filter((p) => p.workspaceId === wsId);
    const ideas = state.ideas.filter((i) => i.workspaceId === wsId);
    const assets = state.assets.filter((a) => a.workspaceId === wsId && !a.deletedAt);
    const jobs = state.publishJobs.filter((j) => j.workspaceId === wsId);
    const channels = state.channels.filter((c) => c.workspaceId === wsId);
    const recentAudit = state.auditEvents.filter((e) => e.workspaceId === wsId).slice(0, 12);
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    const notificationsUnreadCount = state.notifications.filter(
      (n) => n.workspaceId === wsId && !n.readAt
    ).length;

    const statusCounts: Record<string, number> = {};
    for (const p of projects) {
      statusCounts[p.status] = (statusCounts[p.status] || 0) + 1;
    }

    const publishStatusCounts: Record<string, number> = {};
    for (const j of jobs) {
      publishStatusCounts[j.status] = (publishStatusCounts[j.status] || 0) + 1;
    }

    return res.json({
      workspace: req.workspace,
      currentRole: req.workspaceRole,
      quotas: req.workspace!.quotas || defaultWorkspaceQuotas(),
      usage: computeWorkspaceUsage(state, wsId),
      notificationsUnreadCount,
      summary: {
        totalIdeas: ideas.length,
        activeIdeas: ideas.filter((i) => i.status === 'INBOX' || i.status === 'SHORTLISTED').length,
        totalProjects: projects.length,
        projectStatusCounts: statusCounts,
        totalAssets: assets.length,
        videoAssetsCount: assets.filter((a) => a.assetType === 'MASTER_VIDEO' || a.assetType === 'PLATFORM_VIDEO').length,
        totalPublishJobs: jobs.length,
        manuallyPublishedCount: jobs.filter((j) => j.status === 'MANUALLY_PUBLISHED' || j.status === 'PUBLISHED_API').length,
        readyForManualUploadCount: jobs.filter((j) => j.status === 'READY_FOR_MANUAL_UPLOAD').length,
        publishStatusCounts,
        channelsCount: channels.length,
      },
      upcomingJobs: jobs
        .filter((j) => j.status !== 'CANCELLED')
        .sort((a, b) => (a.plannedDate || '9999').localeCompare(b.plannedDate || '9999'))
        .slice(0, 8)
        .map((j) => ({
          ...j,
          projectTitle: projects.find((p) => p.id === j.projectId)?.title || 'Untitled Project',
        })),
      recentProjects: [...projects]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6),
      recentAudit,
      analytics: req.workspace!.isDemo ? getDemoAnalyticsFixture() : null,
      aiProvider: getAIProviderStatus(req.workspace),
      platforms: getPlatformIntegrationsSnapshot(wsConnections, getReqOrigin(req)),
    });
  });

  // Analytics endpoint (honest NOT_CONFIGURED for live workspaces; DEMO fixture only for Demo workspace)
  wsRouter.get('/analytics', (req: AuthenticatedRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    const manualPublications = state.publishJobs
      .filter((j) => j.workspaceId === wsId && (j.status === 'MANUALLY_PUBLISHED' || j.status === 'PUBLISHED_API'))
      .map((j) => ({
        jobId: j.id,
        projectId: j.projectId,
        projectTitle: state.projects.find((p) => p.id === j.projectId)?.title || 'Untitled',
        platform: j.platform,
        publicationMethod: j.publicationMethod,
        userProvidedPublicUrl: j.userProvidedPublicUrl,
        userProvidedPublishedAt: j.userProvidedPublishedAt,
        confirmationProvenance: j.confirmationProvenance,
      }));

    if (req.workspace!.isDemo) {
      return res.json({
        mode: 'DEMO',
        status: 'DEMO_STATIC',
        demoData: getDemoAnalyticsFixture(),
        manualPublications,
        platforms: getPlatformIntegrationsSnapshot(wsConnections, getReqOrigin(req)),
      });
    }

    const snapshots = state.analyticsSnapshots.filter((s) => s.workspaceId === wsId);
    return res.json({
      mode: 'LIVE',
      status: snapshots.length > 0 ? 'MANUAL_IMPORT_AVAILABLE' : 'NOT_CONFIGURED',
      demoData: null,
      manualPublications,
      snapshots,
      platforms: getPlatformIntegrationsSnapshot(wsConnections, getReqOrigin(req)),
      explanation:
        'Connect official YouTube, Instagram Professional, or TikTok accounts in Connected Accounts for live metrics, or import labeled CSV/JSON exports.',
    });
  });

  // Audit log & workspace JSON export
  wsRouter.get('/audit', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const events = state.auditEvents.filter((e) => e.workspaceId === req.workspace!.id).slice(0, 100);
    return res.json({ events });
  });

  wsRouter.get('/export', (req: AuthenticatedRequest, res) => {
    const wsId = req.workspace!.id;
    const state = loadState();
    const bundle = {
      exportedAt: new Date().toISOString(),
      workspace: req.workspace,
      channels: state.channels.filter((c) => c.workspaceId === wsId),
      ideas: state.ideas.filter((i) => i.workspaceId === wsId),
      projects: state.projects.filter((p) => p.workspaceId === wsId),
      researchSources: state.researchSources.filter((s) => s.workspaceId === wsId),
      researchClaims: state.researchClaims.filter((c) => c.workspaceId === wsId),
      scriptVersions: state.scriptVersions.filter((s) => s.workspaceId === wsId),
      storyboardScenes: state.storyboardScenes.filter((s) => s.workspaceId === wsId),
      assets: state.assets.filter((a) => a.workspaceId === wsId && !a.deletedAt),
      platformVariants: state.platformVariants.filter((v) => v.workspaceId === wsId),
      publishJobs: state.publishJobs.filter((j) => j.workspaceId === wsId),
    };
    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'WORKSPACE_DATA_EXPORTED',
      entityType: 'workspace',
      entityId: wsId,
      summary: 'Exported workspace JSON snapshot.',
      metadata: {},
    });
    saveState(state);
    res.setHeader('Content-Disposition', `attachment; filename="creator-os-${wsId}-export.json"`);
    return res.json(bundle);
  });

  // =========================================================================
  // CHANNEL IDENTITY
  // =========================================================================

  wsRouter.get('/channels', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const channels = state.channels.filter((c) => c.workspaceId === req.workspace!.id);
    return res.json({ channels });
  });

  wsRouter.post('/channels', (req: AuthenticatedRequest, res) => {
    const parsed = channelProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid channel profile');
    }
    const state = loadState();
    const now = new Date().toISOString();
    const channel: ChannelProfile = {
      id: newId('ch'),
      workspaceId: req.workspace!.id,
      ...parsed.data,
      createdAt: now,
      updatedAt: now,
    };
    state.channels.push(channel);
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'CHANNEL_CREATED',
      entityType: 'channel',
      entityId: channel.id,
      summary: `Created channel identity "${channel.name}".`,
      metadata: { primaryPlatform: channel.primaryPlatform },
    });
    saveState(state);
    return res.status(201).json({ channel });
  });

  wsRouter.patch('/channels/:channelId', (req: AuthenticatedRequest, res) => {
    const parsed = channelProfileSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid channel update');
    }
    const state = loadState();
    const ch = state.channels.find(
      (c) => c.id === req.params.channelId && c.workspaceId === req.workspace!.id
    );
    if (!ch) return sendError(res, 404, 'CHANNEL_NOT_FOUND', 'Channel profile not found.');
    Object.assign(ch, parsed.data, { updatedAt: new Date().toISOString() });
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'CHANNEL_UPDATED',
      entityType: 'channel',
      entityId: ch.id,
      summary: `Updated channel identity "${ch.name}".`,
      metadata: {},
    });
    saveState(state);
    return res.json({ channel: ch });
  });

  wsRouter.delete('/channels/:channelId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const idx = state.channels.findIndex(
      (c) => c.id === req.params.channelId && c.workspaceId === req.workspace!.id
    );
    if (idx === -1) return sendError(res, 404, 'CHANNEL_NOT_FOUND', 'Channel profile not found.');
    const [removed] = state.channels.splice(idx, 1);
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'CHANNEL_DELETED',
      entityType: 'channel',
      entityId: removed.id,
      summary: `Deleted channel identity "${removed.name}".`,
      metadata: {},
    });
    saveState(state);
    return res.json({ deleted: true });
  });

  // =========================================================================
  // IDEA INBOX
  // =========================================================================

  wsRouter.get('/ideas', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const ideas = state.ideas
      .filter((i) => i.workspaceId === req.workspace!.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return res.json({ ideas });
  });

  wsRouter.post('/ideas', (req: AuthenticatedRequest, res) => {
    const parsed = createIdeaSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid idea fields');
    }
    const state = loadState();
    const wsIdeas = state.ideas.filter((i) => i.workspaceId === req.workspace!.id);
    const nearDuplicates = detectNearDuplicateIdeas(wsIdeas, parsed.data.title);
    const now = new Date().toISOString();
    const idea: Idea = {
      id: newId('idea'),
      workspaceId: req.workspace!.id,
      ...parsed.data,
      convertedProjectId: null,
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
      updatedBy: req.authUser!.id,
    };
    state.ideas.unshift(idea);
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'IDEA_CREATED',
      entityType: 'idea',
      entityId: idea.id,
      summary: `Added idea "${idea.title}" to Inbox.`,
      metadata: { priority: idea.priority },
    });
    saveState(state);
    return res.status(201).json({ idea, nearDuplicates });
  });

  wsRouter.patch('/ideas/:ideaId', (req: AuthenticatedRequest, res) => {
    const parsed = updateIdeaSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid idea update');
    }
    const state = loadState();
    const idea = state.ideas.find(
      (i) => i.id === req.params.ideaId && i.workspaceId === req.workspace!.id
    );
    if (!idea) return sendError(res, 404, 'IDEA_NOT_FOUND', 'Idea not found.');
    Object.assign(idea, parsed.data, {
      updatedAt: new Date().toISOString(),
      updatedBy: req.authUser!.id,
    });
    saveState(state);
    return res.json({ idea });
  });

  wsRouter.delete('/ideas/:ideaId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const idx = state.ideas.findIndex(
      (i) => i.id === req.params.ideaId && i.workspaceId === req.workspace!.id
    );
    if (idx === -1) return sendError(res, 404, 'IDEA_NOT_FOUND', 'Idea not found.');
    const [removed] = state.ideas.splice(idx, 1);
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'IDEA_DELETED',
      entityType: 'idea',
      entityId: removed.id,
      summary: `Removed idea "${removed.title}".`,
      metadata: {},
    });
    saveState(state);
    return res.json({ deleted: true });
  });

  wsRouter.post('/ideas/:ideaId/convert', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const idea = state.ideas.find(
      (i) => i.id === req.params.ideaId && i.workspaceId === req.workspace!.id
    );
    if (!idea) return sendError(res, 404, 'IDEA_NOT_FOUND', 'Idea not found.');
    if (idea.convertedProjectId) {
      const existingProj = state.projects.find(
        (p) => p.id === idea.convertedProjectId && p.workspaceId === req.workspace!.id
      );
      if (existingProj) return res.json({ project: existingProj, idea });
    }
    const now = new Date().toISOString();
    const defaultChannel = state.channels.find((c) => c.workspaceId === req.workspace!.id) || null;
    const project: ContentProject = {
      id: newId('proj'),
      workspaceId: req.workspace!.id,
      channelId: defaultChannel?.id || null,
      sourceIdeaId: idea.id,
      title: idea.title,
      summary: idea.premise,
      category: idea.category,
      status: 'RESEARCH',
      contentAssistanceMode: 'MANUAL',
      targetDurationSec: idea.estimatedDurationSec || 55,
      wordsPerMinute: 155,
      tone: defaultChannel?.toneOfVoice || 'Clear, investigative, grounded',
      plannedPublishDate: null,
      transcriptNotes: '',
      productionNotes: '',
      version: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
      updatedBy: req.authUser!.id,
    };
    state.projects.unshift(project);
    idea.status = 'CONVERTED';
    idea.convertedProjectId = project.id;
    idea.updatedAt = now;
    idea.updatedBy = req.authUser!.id;

    // Seed initial empty 8-beat manual script version
    const initialBeats = createDefaultScriptBeats();
    const initialScript: ScriptVersion = {
      id: newId('scr'),
      workspaceId: req.workspace!.id,
      projectId: project.id,
      versionNumber: 1,
      label: 'Initial Manual Structure',
      reviewState: 'DRAFT',
      hookAlternatives: [],
      beats: initialBeats,
      estimatedTotalDurationSec: 0,
      note: 'Created from Idea Inbox in Manual mode.',
      createdAt: now,
      createdBy: req.authUser!.id,
    };
    state.scriptVersions.push(initialScript);
    ensureProjectVariants(state, req.workspace!.id, project.id, req.authUser!.id);

    appendActivityEvent(state, {
      workspaceId: req.workspace!.id,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'IDEA_CONVERTED',
      summary: `Converted idea "${idea.title}" into Content Project.`,
    });
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'PROJECT_CREATED_FROM_IDEA',
      entityType: 'project',
      entityId: project.id,
      summary: `Converted idea into project "${project.title}".`,
      metadata: { ideaId: idea.id },
    });
    saveState(state);
    return res.status(201).json({ project, idea });
  });

  // =========================================================================
  // CONTENT PROJECTS + RESEARCH + SCRIPT + STORYBOARD + PLATFORM VARIANTS
  // =========================================================================

  wsRouter.get('/projects', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const projects = state.projects
      .filter((p) => p.workspaceId === wsId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((p) => {
        const claims = state.researchClaims.filter((c) => c.projectId === p.id && c.workspaceId === wsId);
        return {
          ...p,
          sourcesCount: state.researchSources.filter((s) => s.projectId === p.id && s.workspaceId === wsId).length,
          claimsCount: claims.length,
          claimsVerifiedCount: claims.filter((c) => c.verificationStatus === 'VERIFIED').length,
          scriptVersionsCount: state.scriptVersions.filter((s) => s.projectId === p.id && s.workspaceId === wsId).length,
          scenesCount: state.storyboardScenes.filter((s) => s.projectId === p.id && s.workspaceId === wsId).length,
          assetsCount: state.assets.filter((a) => a.projectId === p.id && a.workspaceId === wsId && !a.deletedAt).length,
          publishJobsCount: state.publishJobs.filter((j) => j.projectId === p.id && j.workspaceId === wsId).length,
        };
      });
    return res.json({ projects });
  });

  wsRouter.post('/projects', (req: AuthenticatedRequest, res) => {
    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid project data');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const now = new Date().toISOString();
    if (parsed.data.channelId) {
      const validChannel = state.channels.find(
        (c) => c.id === parsed.data.channelId && c.workspaceId === wsId
      );
      if (!validChannel) {
        return sendError(res, 404, 'CHANNEL_NOT_FOUND', 'Selected channel does not belong to this workspace.');
      }
    }
    if (parsed.data.sourceIdeaId) {
      const validIdea = state.ideas.find(
        (i) => i.id === parsed.data.sourceIdeaId && i.workspaceId === wsId
      );
      if (!validIdea) {
        return sendError(res, 404, 'IDEA_NOT_FOUND', 'Source idea does not belong to this workspace.');
      }
    }
    const defaultChannel = state.channels.find((c) => c.workspaceId === wsId) || null;
    const project: ContentProject = {
      id: newId('proj'),
      workspaceId: wsId,
      channelId: parsed.data.channelId ?? defaultChannel?.id ?? null,
      sourceIdeaId: parsed.data.sourceIdeaId ?? null,
      title: parsed.data.title,
      summary: parsed.data.summary,
      category: parsed.data.category,
      status: 'RESEARCH',
      contentAssistanceMode: 'MANUAL',
      targetDurationSec: parsed.data.targetDurationSec,
      wordsPerMinute: parsed.data.wordsPerMinute,
      tone: parsed.data.tone,
      plannedPublishDate: parsed.data.plannedPublishDate ?? null,
      transcriptNotes: '',
      productionNotes: '',
      version: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
      updatedBy: req.authUser!.id,
    };
    state.projects.unshift(project);

    const initialScript: ScriptVersion = {
      id: newId('scr'),
      workspaceId: req.workspace!.id,
      projectId: project.id,
      versionNumber: 1,
      label: 'Initial Manual Structure',
      reviewState: 'DRAFT',
      hookAlternatives: [],
      beats: createDefaultScriptBeats(),
      estimatedTotalDurationSec: 0,
      note: 'Initial 8-beat Knowledge Storytelling structure.',
      createdAt: now,
      createdBy: req.authUser!.id,
    };
    state.scriptVersions.push(initialScript);
    ensureProjectVariants(state, req.workspace!.id, project.id, req.authUser!.id);

    appendActivityEvent(state, {
      workspaceId: req.workspace!.id,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'PROJECT_CREATED',
      summary: `Created Content Project "${project.title}" in Manual mode.`,
    });
    appendAuditEvent(state, {
      workspaceId: req.workspace!.id,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'PROJECT_CREATED',
      entityType: 'project',
      entityId: project.id,
      summary: `Created project "${project.title}".`,
      metadata: {},
    });
    saveState(state);
    return res.status(201).json({ project });
  });

  wsRouter.get('/projects/:projectId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    const variants = ensureProjectVariants(state, wsId, project.id, req.authUser!.id);
    const sources = state.researchSources.filter((s) => s.projectId === project.id && s.workspaceId === wsId);
    const claims = state.researchClaims.filter((c) => c.projectId === project.id && c.workspaceId === wsId);
    const scriptVersions = state.scriptVersions
      .filter((s) => s.projectId === project.id && s.workspaceId === wsId)
      .sort((a, b) => b.versionNumber - a.versionNumber);
    const storyboardScenes = state.storyboardScenes
      .filter((s) => s.projectId === project.id && s.workspaceId === wsId)
      .sort((a, b) => a.sceneNumber - b.sceneNumber);
    const assets = state.assets.filter((a) => a.projectId === project.id && a.workspaceId === wsId && !a.deletedAt);
    const workspaceAssets = state.assets.filter((a) => a.workspaceId === wsId && !a.deletedAt);
    const publishJobs = state.publishJobs.filter((j) => j.projectId === project.id && j.workspaceId === wsId);
    const activityEvents = state.activityEvents
      .filter((e) => e.projectId === project.id && e.workspaceId === wsId)
      .slice(0, 40);

    const validations: Record<PlatformKey, ReturnType<typeof validatePlatformMetadata>> = {
      youtube: validatePlatformMetadata('youtube', variants.find((v) => v.platform === 'youtube')!.manual),
      instagram: validatePlatformMetadata('instagram', variants.find((v) => v.platform === 'instagram')!.manual),
      tiktok: validatePlatformMetadata('tiktok', variants.find((v) => v.platform === 'tiktok')!.manual),
    };

    return res.json({
      project,
      sources,
      claims,
      scriptVersions,
      storyboardScenes,
      assets,
      workspaceAssets,
      variants,
      validations,
      publishJobs,
      activityEvents,
      aiProvider: getAIProviderStatus(req.workspace),
    });
  });

  wsRouter.patch('/projects/:projectId', (req: AuthenticatedRequest, res) => {
    const parsed = updateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid project update');
    }
    if (parsed.data.contentAssistanceMode === 'AI_GATEWAY' && !getAIProviderStatus(req.workspace).enabled) {
      return sendError(
        res,
        409,
        'AI_PROVIDER_NOT_CONFIGURED',
        'AI API/Gateway mode is not configured or kill-switched. Project remains in Manual mode with all edits preserved.'
      );
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find(
      (p) => p.id === req.params.projectId && p.workspaceId === wsId
    );
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    if (parsed.data.channelId) {
      const validChannel = state.channels.find(
        (c) => c.id === parsed.data.channelId && c.workspaceId === wsId
      );
      if (!validChannel) {
        return sendError(res, 404, 'CHANNEL_NOT_FOUND', 'Selected channel does not belong to this workspace.');
      }
    }

    const prevStatus = project.status;
    Object.assign(project, parsed.data, {
      version: project.version + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: req.authUser!.id,
    });
    if (parsed.data.status && parsed.data.status !== prevStatus) {
      appendActivityEvent(state, {
        workspaceId: req.workspace!.id,
        projectId: project.id,
        actorEmail: req.authUser!.email,
        action: 'STATUS_CHANGED',
        summary: `Project status updated from ${prevStatus} to ${project.status}.`,
      });
    }
    saveState(state);
    return res.json({ project });
  });

  wsRouter.delete('/projects/:projectId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const idx = state.projects.findIndex((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (idx === -1) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');
    const [removed] = state.projects.splice(idx, 1);
    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'PROJECT_DELETED',
      entityType: 'project',
      entityId: removed.id,
      summary: `Deleted project "${removed.title}".`,
      metadata: {},
    });
    saveState(state);
    return res.json({ deleted: true });
  });

  // Research Sources
  wsRouter.post('/projects/:projectId/sources', (req: AuthenticatedRequest, res) => {
    const parsed = createSourceSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid research source');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    const now = new Date().toISOString();
    const source: ResearchSource = {
      id: newId('src'),
      workspaceId: wsId,
      projectId: project.id,
      ...parsed.data,
      accessedAt: now,
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
    };
    state.researchSources.unshift(source);
    project.updatedAt = now;
    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'SOURCE_ADDED',
      summary: `Added research source "${source.title}".`,
    });
    saveState(state);
    return res.status(201).json({ source });
  });

  wsRouter.delete('/projects/:projectId/sources/:sourceId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const idx = state.researchSources.findIndex(
      (s) => s.id === req.params.sourceId && s.projectId === req.params.projectId && s.workspaceId === wsId
    );
    if (idx === -1) return sendError(res, 404, 'SOURCE_NOT_FOUND', 'Research source not found.');
    state.researchSources.splice(idx, 1);
    // Unlink removed source from claims
    for (const claim of state.researchClaims) {
      if (claim.workspaceId === wsId && claim.projectId === req.params.projectId) {
        claim.sourceIds = claim.sourceIds.filter((id) => id !== req.params.sourceId);
      }
    }
    saveState(state);
    return res.json({ deleted: true });
  });

  // Research Claims
  wsRouter.post('/projects/:projectId/claims', (req: AuthenticatedRequest, res) => {
    const parsed = createClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid claim');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    // Enforce evidence rule: a claim marked VERIFIED must reference at least one source in this project
    const validSourceIds = new Set(
      state.researchSources
        .filter((s) => s.projectId === project.id && s.workspaceId === wsId)
        .map((s) => s.id)
    );
    const filteredSourceIds = parsed.data.sourceIds.filter((id) => validSourceIds.has(id));
    if (parsed.data.verificationStatus === 'VERIFIED' && filteredSourceIds.length === 0) {
      return sendError(
        res,
        400,
        'CLAIM_SOURCE_REQUIRED',
        'A factual claim cannot be marked VERIFIED without linking at least one source in this project.'
      );
    }

    const now = new Date().toISOString();
    const claim: ResearchClaim = {
      id: newId('clm'),
      workspaceId: wsId,
      projectId: project.id,
      ...parsed.data,
      sourceIds: filteredSourceIds,
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
    };
    state.researchClaims.unshift(claim);
    project.updatedAt = now;
    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'CLAIM_ADDED',
      summary: `Logged factual claim (${claim.verificationStatus}).`,
    });
    saveState(state);
    return res.status(201).json({ claim });
  });

  wsRouter.patch('/projects/:projectId/claims/:claimId', (req: AuthenticatedRequest, res) => {
    const parsed = updateClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid claim update');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const claim = state.researchClaims.find(
      (c) => c.id === req.params.claimId && c.projectId === req.params.projectId && c.workspaceId === wsId
    );
    if (!claim) return sendError(res, 404, 'CLAIM_NOT_FOUND', 'Research claim not found.');

    let nextSourceIds = claim.sourceIds;
    if (parsed.data.sourceIds !== undefined) {
      const validSourceIds = new Set(
        state.researchSources
          .filter((s) => s.projectId === req.params.projectId && s.workspaceId === wsId)
          .map((s) => s.id)
      );
      const foreignSource = parsed.data.sourceIds.find((id) => !validSourceIds.has(id));
      if (foreignSource) {
        return sendError(
          res,
          404,
          'SOURCE_NOT_FOUND',
          'Referenced research source does not belong to this project or workspace.'
        );
      }
      nextSourceIds = parsed.data.sourceIds;
    }
    const nextStatus = parsed.data.verificationStatus ?? claim.verificationStatus;
    if (nextStatus === 'VERIFIED' && nextSourceIds.length === 0) {
      return sendError(
        res,
        400,
        'CLAIM_SOURCE_REQUIRED',
        'Attach at least one project research source before marking a claim VERIFIED.'
      );
    }

    Object.assign(claim, parsed.data, {
      sourceIds: nextSourceIds,
      updatedAt: new Date().toISOString(),
    });
    saveState(state);
    return res.json({ claim });
  });

  wsRouter.delete('/projects/:projectId/claims/:claimId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const idx = state.researchClaims.findIndex(
      (c) => c.id === req.params.claimId && c.projectId === req.params.projectId && c.workspaceId === wsId
    );
    if (idx === -1) return sendError(res, 404, 'CLAIM_NOT_FOUND', 'Research claim not found.');
    state.researchClaims.splice(idx, 1);
    saveState(state);
    return res.json({ deleted: true });
  });

  // Script Versions (save new revision preserving full revision history)
  wsRouter.post('/projects/:projectId/scripts', (req: AuthenticatedRequest, res) => {
    const parsed = saveScriptVersionSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid script payload');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    const existing = state.scriptVersions.filter(
      (s) => s.projectId === project.id && s.workspaceId === wsId
    );
    const maxVersion = existing.reduce((m, s) => Math.max(m, s.versionNumber), 0);
    const computed = computeScriptBeatsDuration(
      parsed.data.beats.map((b) => ({
        ...b,
        estimatedDurationSec: b.estimatedDurationSec ?? 0,
      })),
      project.wordsPerMinute
    );

    const now = new Date().toISOString();
    const version: ScriptVersion = {
      id: newId('scr'),
      workspaceId: wsId,
      projectId: project.id,
      versionNumber: maxVersion + 1,
      label: parsed.data.label,
      reviewState: parsed.data.reviewState,
      hookAlternatives: parsed.data.hookAlternatives,
      beats: computed.beats,
      estimatedTotalDurationSec: computed.totalSec,
      note: parsed.data.note,
      createdAt: now,
      createdBy: req.authUser!.id,
    };
    state.scriptVersions.push(version);
    project.updatedAt = now;
    if (project.status === 'IDEA' || project.status === 'RESEARCH') {
      project.status = 'SCRIPTING';
    }
    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'SCRIPT_REVISION_SAVED',
      summary: `Saved Script Revision v${version.versionNumber} (${version.label}, ~${version.estimatedTotalDurationSec}s est.).`,
    });
    saveState(state);
    return res.status(201).json({ scriptVersion: version });
  });

  // Storyboard Scenes
  wsRouter.post('/projects/:projectId/scenes', (req: AuthenticatedRequest, res) => {
    const parsed = createSceneSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid scene data');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    const existing = state.storyboardScenes.filter(
      (s) => s.projectId === project.id && s.workspaceId === wsId
    );
    const now = new Date().toISOString();
    const scene: StoryboardScene = {
      id: newId('scn'),
      workspaceId: wsId,
      projectId: project.id,
      sceneNumber: existing.length + 1,
      ...parsed.data,
      updatedAt: now,
    };
    state.storyboardScenes.push(scene);
    project.updatedAt = now;
    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'SCENE_ADDED',
      summary: `Added storyboard Scene ${scene.sceneNumber} (${scene.durationSec}s).`,
    });
    saveState(state);
    return res.status(201).json({ scene });
  });

  wsRouter.patch('/projects/:projectId/scenes/:sceneId', (req: AuthenticatedRequest, res) => {
    const parsed = updateSceneSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid scene update');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const scene = state.storyboardScenes.find(
      (s) => s.id === req.params.sceneId && s.projectId === req.params.projectId && s.workspaceId === wsId
    );
    if (!scene) return sendError(res, 404, 'SCENE_NOT_FOUND', 'Storyboard scene not found.');
    Object.assign(scene, parsed.data, { updatedAt: new Date().toISOString() });
    saveState(state);
    return res.json({ scene });
  });

  wsRouter.delete('/projects/:projectId/scenes/:sceneId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const idx = state.storyboardScenes.findIndex(
      (s) => s.id === req.params.sceneId && s.projectId === req.params.projectId && s.workspaceId === wsId
    );
    if (idx === -1) return sendError(res, 404, 'SCENE_NOT_FOUND', 'Storyboard scene not found.');
    state.storyboardScenes.splice(idx, 1);
    const remaining = state.storyboardScenes
      .filter((s) => s.projectId === req.params.projectId && s.workspaceId === wsId)
      .sort((a, b) => a.sceneNumber - b.sceneNumber);
    remaining.forEach((s, i) => {
      s.sceneNumber = i + 1;
    });
    saveState(state);
    return res.json({ deleted: true, scenes: remaining });
  });

  wsRouter.post('/projects/:projectId/scenes/reorder', (req: AuthenticatedRequest, res) => {
    const parsed = reorderScenesSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Provide orderedIds array.');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const projectScenes = state.storyboardScenes.filter(
      (s) => s.projectId === req.params.projectId && s.workspaceId === wsId
    );
    const result = reorderStoryboardScenes(projectScenes, parsed.data.orderedIds);
    // Persist updated scene numbers back to store
    const numById = new Map(result.scenes.map((s) => [s.id, s.sceneNumber]));
    for (const s of projectScenes) {
      s.sceneNumber = numById.get(s.id) ?? s.sceneNumber;
      s.updatedAt = new Date().toISOString();
    }
    saveState(state);
    return res.json({ scenes: result.scenes, totalDurationSec: result.totalDurationSec });
  });

  // Deterministic script-to-metadata draft generator ("Buat dari naskah")
  wsRouter.post('/projects/:projectId/variants/draft-from-script', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    const variants = ensureProjectVariants(state, wsId, project.id, req.authUser!.id);
    const latestScript =
      state.scriptVersions
        .filter((s) => s.projectId === project.id && s.workspaceId === wsId)
        .sort((a, b) => b.versionNumber - a.versionNumber)[0] || null;

    const drafts: Record<PlatformKey, ReturnType<typeof buildDeterministicMetadataFromScript>> = {
      youtube: buildDeterministicMetadataFromScript({
        project,
        scriptVersion: latestScript,
        platform: 'youtube',
        workspaceDefaults: req.workspace!.defaults,
        existing: variants.find((v) => v.platform === 'youtube')?.manual,
      }),
      instagram: buildDeterministicMetadataFromScript({
        project,
        scriptVersion: latestScript,
        platform: 'instagram',
        workspaceDefaults: req.workspace!.defaults,
        existing: variants.find((v) => v.platform === 'instagram')?.manual,
      }),
      tiktok: buildDeterministicMetadataFromScript({
        project,
        scriptVersion: latestScript,
        platform: 'tiktok',
        workspaceDefaults: req.workspace!.defaults,
        existing: variants.find((v) => v.platform === 'tiktok')?.manual,
      }),
    };

    return res.json({ drafts });
  });

  // Platform Metadata Variants (Independent Dual Mode per Destination)
  wsRouter.patch('/projects/:projectId/variants/:platform', (req: AuthenticatedRequest, res) => {
    const platformParsed = platformKeySchema.safeParse(req.params.platform);
    if (!platformParsed.success) {
      return sendError(res, 400, 'INVALID_PLATFORM', 'Platform must be youtube, instagram, or tiktok.');
    }
    const parsed = updateVariantSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid metadata payload');
    }

    const state = loadState();
    const wsId = req.workspace!.id;
    const project = state.projects.find((p) => p.id === req.params.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    ensureProjectVariants(state, wsId, project.id, req.authUser!.id);
    const idx = state.platformVariants.findIndex(
      (v) => v.workspaceId === wsId && v.projectId === project.id && v.platform === platformParsed.data
    );
    let variant = state.platformVariants[idx];
    const now = new Date().toISOString();

    if (parsed.data.authoringMode && parsed.data.authoringMode !== variant.authoringMode) {
      const switched = switchVariantAuthoringMode(
        variant,
        parsed.data.authoringMode,
        getAIProviderStatus(req.workspace).enabled,
        req.authUser!.id,
        now
      );
      if (!switched.ok) {
        return sendError(res, 409, switched.code, switched.message);
      }
      variant = switched.variant;
      appendAuditEvent(state, {
        workspaceId: wsId,
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'METADATA_MODE_CHANGED',
        entityType: 'platformVariant',
        entityId: variant.id,
        summary: `Changed ${variant.platform} metadata authoring mode to ${variant.authoringMode}.`,
        metadata: { platform: variant.platform, mode: variant.authoringMode },
      });
    }

    let approvalInvalidated = false;
    if (parsed.data.manual) {
      if (parsed.data.manual.coverAssetId) {
        const validCover = state.assets.find(
          (a) => a.id === parsed.data.manual!.coverAssetId && a.workspaceId === wsId && !a.deletedAt
        );
        if (!validCover) {
          return sendError(res, 404, 'ASSET_NOT_FOUND', 'Selected cover asset does not belong to this workspace.');
        }
      }
      const applied = applyManualMetadataEdit(variant, parsed.data.manual, req.authUser!.id, now);
      variant = applied.variant;
      approvalInvalidated = applied.approvalInvalidated;
    }

    if (parsed.data.approvalState === 'APPROVED' && !approvalInvalidated) {
      variant = {
        ...variant,
        approvalState: 'APPROVED',
        approvedVersion: variant.version,
        approvedAt: now,
        approvedBy: req.authUser!.id,
        updatedAt: now,
        updatedBy: req.authUser!.id,
      };
    } else if (parsed.data.approvalState === 'DRAFT') {
      variant = {
        ...variant,
        approvalState: 'DRAFT',
        approvedVersion: null,
        approvedAt: null,
        approvedBy: null,
        updatedAt: now,
        updatedBy: req.authUser!.id,
      };
    }

    state.platformVariants[idx] = variant;
    project.updatedAt = now;
    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'VARIANT_SAVED',
      summary: `Saved ${variant.platform} manual metadata (v${variant.version})${approvalInvalidated ? ' — prior approval cleared for re-review' : ''}.`,
    });
    saveState(state);
    return res.json({
      variant,
      approvalInvalidated,
      validation: validatePlatformMetadata(variant.platform, variant.manual),
    });
  });

  // =========================================================================
  // ASSET LIBRARY (PRIVATE MANUAL VIDEO & MEDIA UPLOAD)
  // =========================================================================

  wsRouter.get('/assets', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const assetType = typeof req.query.assetType === 'string' ? req.query.assetType : undefined;

    const assets = state.assets
      .filter((a) => a.workspaceId === wsId && !a.deletedAt)
      .filter((a) => (!projectId ? true : a.projectId === projectId))
      .filter((a) => (!assetType ? true : a.assetType === assetType))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((a) => ({
        ...a,
        projectTitle: a.projectId
          ? state.projects.find((p) => p.id === a.projectId && p.workspaceId === wsId)?.title || null
          : null,
      }));
    return res.json({ assets });
  });

  wsRouter.post('/assets/upload', requirePermission('assets:write'), (req: AuthenticatedRequest, res) => {
    upload.single('file')(req, res, async (uploadErr) => {
      if (uploadErr) {
        if (req.file?.path) safeUnlink(req.file.path);
        return sendError(res, 400, 'UPLOAD_ERROR', uploadErr.message || 'File upload failed.');
      }
      if (!req.file) {
        return sendError(res, 400, 'NO_FILE', 'Attach a file to upload.');
      }

      const tempFilePath = req.file.path;
      const fileSize = req.file.size;
      const wsId = req.workspace!.id;
      let reservedBytes = 0;

      try {
        const metaParsed = assetUploadMetadataSchema.safeParse({
          projectId: req.body.projectId || null,
          platformTarget: req.body.platformTarget || 'all',
          assetType: req.body.assetType || 'MASTER_VIDEO',
          notes: req.body.notes || '',
          durationSec: req.body.durationSec ? Number(req.body.durationSec) : null,
          width: req.body.width ? Number(req.body.width) : null,
          height: req.body.height ? Number(req.body.height) : null,
        });

        if (!metaParsed.success) {
          return sendError(
            res,
            400,
            'VALIDATION_ERROR',
            metaParsed.error.issues[0]?.message || 'Invalid asset metadata'
          );
        }

        const state = loadState();

        // Enforce workspace storage quota atomically with in-flight byte reservation (QUOTA-01)
        reserveInFlightStorageBytes(wsId, fileSize);
        reservedBytes = fileSize;
        const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
        const usage = computeWorkspaceUsage(state, wsId);
        const quotaCheck = checkQuotaLimit(quotas, usage, 'storage', 0);
        if (!quotaCheck.allowed) {
          return sendError(
            res,
            403,
            'QUOTA_EXCEEDED',
            quotaCheck.message || 'Workspace storage quota exceeded.'
          );
        }

        // Verify project belongs to this workspace if provided
        if (metaParsed.data.projectId) {
          const proj = state.projects.find(
            (p) => p.id === metaParsed.data.projectId && p.workspaceId === wsId
          );
          if (!proj) {
            return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Linked project not found in this workspace.');
          }
        }

        // Streaming authoritative magic-byte & SHA-256 validation (MEDIA-01)
        const check = await validateUploadedFileAsync(
          req.file.originalname,
          req.file.mimetype,
          fileSize,
          tempFilePath
        );
        if (!check.ok) {
          return sendError(res, 400, 'FILE_VALIDATION_FAILED', check.message);
        }

        const assetId = newId('ast');
        const storageAdapter = getObjectStorageAdapter();
        const { storageRelPath } = await storageAdapter.putFileFromTemp({
          tempFilePath,
          workspaceId: wsId,
          assetId,
          safeExt: check.safeExt,
          contentType: check.detectedMime,
        });
        const now = new Date().toISOString();

        const asset: Asset = {
          id: assetId,
          workspaceId: wsId,
          projectId: metaParsed.data.projectId ?? null,
          platformTarget: metaParsed.data.platformTarget,
          assetType: metaParsed.data.assetType,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          detectedMimeType: check.detectedMime,
          sizeBytes: fileSize,
          checksumSha256: check.checksumSha256,
          storageRelPath,
          width: metaParsed.data.width ?? null,
          height: metaParsed.data.height ?? null,
          durationSec: metaParsed.data.durationSec ?? null,
          notes: metaParsed.data.notes,
          deletedAt: null,
          createdAt: now,
          createdBy: req.authUser!.id,
        };

        state.assets.unshift(asset);
        if (asset.projectId) {
          appendActivityEvent(state, {
            workspaceId: wsId,
            projectId: asset.projectId,
            actorEmail: req.authUser!.email,
            action: 'ASSET_UPLOADED',
            summary: `Uploaded ${asset.assetType} "${asset.originalName}" (${Math.round(asset.sizeBytes / 1024)} KB).`,
          });
        }
        appendAuditEvent(state, {
          workspaceId: wsId,
          actorId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          action: 'ASSET_UPLOADED',
          entityType: 'asset',
          entityId: asset.id,
          summary: `Uploaded private asset "${asset.originalName}".`,
          metadata: {
            assetType: asset.assetType,
            sizeBytes: asset.sizeBytes,
            detectedMime: asset.detectedMimeType,
            storageDriver: storageAdapter.driver,
          },
        });
        saveState(state);
        return res.status(201).json({ asset });
      } catch (err) {
        return sendError(
          res,
          500,
          'ASSET_UPLOAD_FAILED',
          err instanceof Error ? err.message : 'Unable to store uploaded asset.'
        );
      } finally {
        if (reservedBytes > 0) {
          releaseInFlightStorageBytes(wsId, reservedBytes);
        }
        // Guarantee temporary upload file is removed on every error/abort path (MEDIA-01)
        safeUnlink(tempFilePath);
      }
    });
  });

  wsRouter.get('/assets/:assetId/access-url', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const asset = state.assets.find(
      (a) => a.id === req.params.assetId && a.workspaceId === wsId && !a.deletedAt
    );
    if (!asset) return sendError(res, 404, 'ASSET_NOT_FOUND', 'Asset not found.');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    const token = createAssetAccessToken(asset.id, wsId, req.authUser!.id, disposition, 300);
    const rawApiBase = process.env.API_URL?.trim();
    const apiBase =
      rawApiBase && /^https?:\/\//i.test(rawApiBase) ? rawApiBase.replace(/\/+$/, '') : '';
    return res.json({
      url: `${apiBase}/api/v1/assets/stream?token=${encodeURIComponent(token)}`,
      expiresInSeconds: 300,
    });
  });

  wsRouter.delete('/assets/:assetId', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const asset = state.assets.find(
      (a) => a.id === req.params.assetId && a.workspaceId === wsId && !a.deletedAt
    );
    if (!asset) return sendError(res, 404, 'ASSET_NOT_FOUND', 'Asset not found.');

    // Protect assets referenced by manually published records
    const publishedRef = state.publishJobs.find(
      (j) => j.workspaceId === wsId && j.assetId === asset.id && j.status === 'MANUALLY_PUBLISHED'
    );
    if (publishedRef) {
      return sendError(
        res,
        409,
        'ASSET_REFERENCED_BY_PUBLICATION',
        'Cannot delete an asset linked to a confirmed publication record.'
      );
    }

    asset.deletedAt = new Date().toISOString();
    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'ASSET_DELETED',
      entityType: 'asset',
      entityId: asset.id,
      summary: `Archived asset "${asset.originalName}".`,
      metadata: {},
    });
    saveState(state);
    return res.json({ deleted: true });
  });

  // =========================================================================
  // PUBLISHING CENTER — MANUAL UPLOAD FIRST
  // =========================================================================

  wsRouter.get('/publishing', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const jobs = state.publishJobs
      .filter((j) => j.workspaceId === wsId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((job) => {
        const project = state.projects.find((p) => p.id === job.projectId && p.workspaceId === wsId) || null;
        const asset = job.assetId
          ? state.assets.find((a) => a.id === job.assetId && a.workspaceId === wsId && !a.deletedAt) || null
          : null;
        const variant = job.variantId
          ? state.platformVariants.find((v) => v.id === job.variantId && v.workspaceId === wsId) || null
          : state.platformVariants.find(
              (v) => v.projectId === job.projectId && v.platform === job.platform && v.workspaceId === wsId
            ) || null;
        const projectClaims = state.researchClaims.filter(
          (c) => c.projectId === job.projectId && c.workspaceId === wsId
        );
        return {
          ...job,
          projectTitle: project?.title || 'Untitled Project',
          claimsTotal: projectClaims.length,
          claimsVerified: projectClaims.filter((c) => c.verificationStatus === 'VERIFIED').length,
          asset,
          variant,
          validation: variant ? validatePlatformMetadata(job.platform, variant.manual) : [],
          officialApiStatus: isOfficialApiAvailableForPlatform(
            job.platform,
            state.socialConnections.filter((c) => c.workspaceId === wsId)
          ),
        };
      });
    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    return res.json({ jobs, platforms: getPlatformIntegrationsSnapshot(wsConnections, getReqOrigin(req)) });
  });

  wsRouter.post('/publishing', requirePermission('publishing:execute'), (req: AuthenticatedRequest, res) => {
    const parsed = createPublishJobSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid publishing job');
    }
    const state = loadState();
    const wsId = req.workspace!.id;

    // Enforce monthly publish quota on creation (QUOTA-01)
    const quotas = req.workspace!.quotas || defaultWorkspaceQuotas();
    const usage = computeWorkspaceUsage(state, wsId);
    const publishQuotaCheck = checkQuotaLimit(quotas, usage, 'publishes', 1);
    if (!publishQuotaCheck.allowed) {
      return sendError(
        res,
        403,
        'QUOTA_EXCEEDED',
        publishQuotaCheck.message || 'Monthly publishing quota reached for this workspace.'
      );
    }

    const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
    if (parsed.data.deliveryMode === 'OFFICIAL_API') {
      const check = isOfficialApiAvailableForPlatform(parsed.data.platform, wsConnections);
      if (!check.available) {
        return sendError(res, 409, 'OFFICIAL_API_LOCKED', check.reason);
      }
    }
    const project = state.projects.find((p) => p.id === parsed.data.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Content project not found.');

    const variants = ensureProjectVariants(state, wsId, project.id, req.authUser!.id);
    const chosenVariant =
      variants.find((v) => v.id === parsed.data.variantId) ||
      variants.find((v) => v.platform === parsed.data.platform) ||
      null;

    if (parsed.data.assetId) {
      const validAsset = state.assets.find(
        (a) => a.id === parsed.data.assetId && a.workspaceId === wsId && !a.deletedAt
      );
      if (!validAsset) {
        return sendError(res, 404, 'ASSET_NOT_FOUND', 'Selected asset not found in this workspace.');
      }
    }

    const now = new Date().toISOString();
    const job: PublishJob = {
      id: newId('pub'),
      workspaceId: wsId,
      projectId: project.id,
      platform: parsed.data.platform,
      deliveryMode: parsed.data.deliveryMode,
      publicationMethod: parsed.data.deliveryMode === 'OFFICIAL_API' ? 'OFFICIAL_API' : 'MANUAL',
      assetId: parsed.data.assetId,
      variantId: chosenVariant?.id || null,
      variantVersionSnapshot: chosenVariant?.version || null,
      status: 'DRAFT',
      plannedDate: parsed.data.plannedDate,
      scheduledLocalTime: parsed.data.scheduledLocalTime ?? null,
      timezone: parsed.data.timezone || req.workspace!.timezone || 'UTC',
      tiktokPublishMode: parsed.data.tiktokPublishMode ?? null,
      handoffExportedAt: null,
      userProvidedPublicUrl: null,
      userProvidedPublishedAt: null,
      confirmationNotes: '',
      confirmedAt: null,
      confirmedBy: null,
      confirmationProvenance: null,
      createdAt: now,
      updatedAt: now,
      createdBy: req.authUser!.id,
      updatedBy: req.authUser!.id,
    };

    state.publishJobs.unshift(job);
    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: project.id,
      actorEmail: req.authUser!.email,
      action: 'PUBLISH_JOB_CREATED',
      summary: `Created ${job.deliveryMode === 'OFFICIAL_API' ? 'Official API' : 'Manual Upload'} destination job for ${job.platform}.`,
    });
    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'PUBLISH_JOB_CREATED',
      entityType: 'publishJob',
      entityId: job.id,
      summary: `Prepared ${job.platform} destination handoff (${job.deliveryMode}).`,
      metadata: { platform: job.platform, deliveryMode: job.deliveryMode },
    });
    saveState(state);
    return res.status(201).json({ job });
  });

  wsRouter.patch('/publishing/:jobId', (req: AuthenticatedRequest, res) => {
    const parsed = updatePublishJobSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid update');
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const job = state.publishJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
    if (!job) return sendError(res, 404, 'PUBLISH_JOB_NOT_FOUND', 'Publishing job not found.');

    if (parsed.data.deliveryMode === 'OFFICIAL_API') {
      const wsConnections = state.socialConnections.filter((c) => c.workspaceId === wsId);
      const check = isOfficialApiAvailableForPlatform(job.platform, wsConnections);
      if (!check.available) {
        return sendError(res, 409, 'OFFICIAL_API_LOCKED', check.reason);
      }
    }

    const nextAssetId = parsed.data.assetId !== undefined ? parsed.data.assetId : job.assetId;
    const nextVariantId = parsed.data.variantId !== undefined ? parsed.data.variantId : job.variantId;
    const asset = nextAssetId
      ? state.assets.find((a) => a.id === nextAssetId && a.workspaceId === wsId && !a.deletedAt) || null
      : null;
    if (parsed.data.assetId && !asset) {
      return sendError(res, 404, 'ASSET_NOT_FOUND', 'Selected asset does not belong to this workspace.');
    }
    const variant = nextVariantId
      ? state.platformVariants.find(
          (v) => v.id === nextVariantId && v.workspaceId === wsId && v.projectId === job.projectId
        ) || null
      : null;
    if (parsed.data.variantId && !variant) {
      return sendError(res, 404, 'VARIANT_NOT_FOUND', 'Selected platform variant does not belong to this project/workspace.');
    }

    if (parsed.data.status) {
      if (parsed.data.status === 'MANUALLY_PUBLISHED') {
        return sendError(
          res,
          400,
          'CONFIRMATION_REQUIRED',
          'Use the Manual Publication Confirmation form with user-provided URL and publish date/time to mark MANUALLY_PUBLISHED.'
        );
      }
      const projectClaims = state.researchClaims.filter(
        (c) => c.projectId === job.projectId && c.workspaceId === wsId
      );
      const factCheck = checkProjectFactLedgerReadiness(projectClaims);
      if (!factCheck.ok && parsed.data.status !== 'CANCELLED' && parsed.data.status !== 'DRAFT') {
        return sendError(
          res,
          400,
          factCheck.code || 'UNVERIFIED_CLAIMS_BLOCKED',
          factCheck.message || 'Unverified claims block publishing.'
        );
      }
      const readiness = validateManualPublishReadiness(job, parsed.data.status, asset, variant);
      if (!readiness.ok) {
        return sendError(res, 400, readiness.code, readiness.message);
      }
    }

    const now = new Date().toISOString();
    if (parsed.data.assetId !== undefined) job.assetId = parsed.data.assetId;
    if (parsed.data.variantId !== undefined) {
      job.variantId = parsed.data.variantId;
      job.variantVersionSnapshot = variant?.version ?? null;
    }
    if (parsed.data.status !== undefined) job.status = parsed.data.status;
    if (parsed.data.plannedDate !== undefined) job.plannedDate = parsed.data.plannedDate;
    if (parsed.data.timezone !== undefined) job.timezone = parsed.data.timezone;
    if (parsed.data.confirmationNotes !== undefined) job.confirmationNotes = parsed.data.confirmationNotes;
    job.updatedAt = now;
    job.updatedBy = req.authUser!.id;

    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'PUBLISH_JOB_UPDATED',
      entityType: 'publishJob',
      entityId: job.id,
      summary: `Updated ${job.platform} publishing job status to ${job.status}.`,
      metadata: { platform: job.platform, status: job.status },
    });
    saveState(state);
    return res.json({ job });
  });

  wsRouter.post('/publishing/:jobId/confirm-manual', (req: AuthenticatedRequest, res) => {
    const parsed = confirmManualPublishSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Enter the user-provided public URL and publish timestamp.'
      );
    }
    const state = loadState();
    const wsId = req.workspace!.id;
    const job = state.publishJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
    if (!job) return sendError(res, 404, 'PUBLISH_JOB_NOT_FOUND', 'Publishing job not found.');

    const now = new Date().toISOString();
    job.publicationMethod = 'MANUAL';
    job.status = 'MANUALLY_PUBLISHED';
    job.userProvidedPublicUrl = parsed.data.userProvidedPublicUrl;
    job.userProvidedPublishedAt = parsed.data.userProvidedPublishedAt;
    job.confirmationNotes = parsed.data.confirmationNotes;
    job.confirmedAt = now;
    job.confirmedBy = req.authUser!.id;
    job.confirmationProvenance = 'USER_PROVIDED';
    job.updatedAt = now;
    job.updatedBy = req.authUser!.id;

    const project = state.projects.find((p) => p.id === job.projectId && p.workspaceId === wsId);
    if (project && project.status !== 'PUBLISHED') {
      project.status = 'PUBLISHED';
      project.updatedAt = now;
    }

    appendActivityEvent(state, {
      workspaceId: wsId,
      projectId: job.projectId,
      actorEmail: req.authUser!.email,
      action: 'MANUALLY_PUBLISHED_CONFIRMED',
      summary: `Creator confirmed manual publication on ${job.platform} (user-provided URL & timestamp recorded).`,
    });
    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'MANUALLY_PUBLISHED_CONFIRMED',
      entityType: 'publishJob',
      entityId: job.id,
      summary: `Confirmed manual upload on ${job.platform} (publicationMethod = MANUAL, user-provided).`,
      metadata: {
        platform: job.platform,
        publicationMethod: 'MANUAL',
        confirmationProvenance: 'USER_PROVIDED',
      },
    });
    saveState(state);
    return res.json({ job });
  });

  // Downloadable ZIP handoff package (unmodified video + metadata TXT/MD/JSON + checklist)
  wsRouter.get('/publishing/:jobId/package', (req: AuthenticatedRequest, res) => {
    const state = loadState();
    const wsId = req.workspace!.id;
    const job = state.publishJobs.find((j) => j.id === req.params.jobId && j.workspaceId === wsId);
    if (!job) return sendError(res, 404, 'PUBLISH_JOB_NOT_FOUND', 'Publishing job not found.');

    const project = state.projects.find((p) => p.id === job.projectId && p.workspaceId === wsId);
    if (!project) return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');

    const asset = job.assetId
      ? state.assets.find((a) => a.id === job.assetId && a.workspaceId === wsId && !a.deletedAt) || null
      : null;

    // Fail closed BEFORE streaming ZIP headers if an attached asset record or physical media file is missing (v2.4)
    let resolvedAssetAbsPath: string | null = null;
    if (job.assetId) {
      if (!asset) {
        return sendError(
          res,
          409,
          'ASSET_FILE_MISSING',
          'Attached video asset record is missing or deleted. Re-attach a valid asset before exporting.'
        );
      }
      try {
        const abs = resolveSafeStoragePath(asset.storageRelPath);
        if (!fs.existsSync(abs)) {
          return sendError(
            res,
            409,
            'ASSET_FILE_MISSING',
            `Attached media file "${asset.originalName}" is missing from private storage. Restore from backup or re-upload before exporting.`
          );
        }
        resolvedAssetAbsPath = abs;
      } catch {
        return sendError(
          res,
          409,
          'ASSET_FILE_MISSING',
          'Attached media file failed storage boundary verification and cannot be exported.'
        );
      }
    }

    const variant = job.variantId
      ? state.platformVariants.find((v) => v.id === job.variantId && v.workspaceId === wsId) || null
      : state.platformVariants.find(
          (v) => v.projectId === job.projectId && v.platform === job.platform && v.workspaceId === wsId
        ) || null;

    const docs = buildHandoffDocuments({ project, variant, asset, job });

    const now = new Date().toISOString();
    job.handoffExportedAt = now;
    job.updatedAt = now;
    appendAuditEvent(state, {
      workspaceId: wsId,
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'HANDOFF_PACKAGE_EXPORTED',
      entityType: 'publishJob',
      entityId: job.id,
      summary: `Exported manual handoff ZIP package for ${job.platform}.`,
      metadata: { hasAsset: Boolean(asset), platform: job.platform },
    });
    saveState(state);

    const slug = project.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'project';
    const zipFilename = `creator-os-${job.platform}-${slug}-handoff.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);
    res.setHeader('Cache-Control', 'private, no-store');

    const archive = new ZipArchive({ zlib: { level: 6 } });
    archive.on('error', () => {
      if (!res.headersSent) {
        sendError(res, 500, 'EXPORT_FAILED', 'Failed to bundle handoff ZIP archive.');
      }
    });
    archive.pipe(res);

    archive.append(docs.metadataTxt, { name: 'metadata.txt' });
    archive.append(docs.metadataMd, { name: 'metadata.md' });
    archive.append(docs.metadataJson, { name: 'metadata.json' });
    archive.append(docs.checklistTxt, { name: 'README-CHECKLIST.txt' });

    if (asset && resolvedAssetAbsPath) {
      const safeMediaName = path.basename(asset.originalName).replace(/[^a-zA-Z0-9._-]/g, '_');
      archive.file(resolvedAssetAbsPath, { name: `media/${safeMediaName}` });
    }

    void archive.finalize();
  });

  // Mount all v2.2 production routes onto workspace-authorized router
  registerV22WorkspaceRoutes(wsRouter, options);

  router.use('/workspaces/:workspaceId', wsRouter);

  return router;
}
