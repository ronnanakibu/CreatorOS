import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createServerApp } from '../server';
import { createFullInstanceBackup, parsePositiveRetentionCount } from '../scripts/backup';
import { bootstrapOwnerAccount } from '../scripts/bootstrap-owner';
import { restoreFullInstanceBackup, verifyFullInstanceBackup } from '../scripts/restore';
import {
  isDemoAccessEnabled,
  isRegistrationEnabled,
  resolveCookieSecurityAttributes,
  validateProductionConfig,
} from './auth/security';
import { evaluateMemberRemoval, evaluateMemberRoleChange } from './auth/rbac';
import {
  buildContentSecurityPolicy,
  createRateLimiter,
  InMemoryRateLimitStore,
  redactForLog,
  redactInlineSecrets,
  redactUrlForLog,
  setRateLimitStore,
  type RateLimitStore,
} from './middleware/security';
import { migrateJsonStoreToPostgres } from './persistence/jsonToPostgresMigration';
import { getAIProviderStatus, invokeOptionalAIProvider } from './services/aiBoundary';
import { createBackgroundJobRecord } from './services/jobQueue';
import { getObjectStorageAdapter } from './services/objectStorage';
import { fetchOfficialPlatformAnalytics, type HttpTransport } from './services/socialAdapters';
import { resolveSafeStoragePath } from './services/storage';
import { dispatchBackgroundJob } from './services/taskDispatcher';
import { runGuardedWorkerTick } from './services/workerEngine';
import { encryptSecretToken } from './auth/crypto';
import { createPlayableDemoMp4Fixture } from './store/demoMp4Fixture';
import {
  acquireDataDirProcessLock,
  getStorePath,
  loadState,
  releaseDataDirProcessLock,
  resetStateCacheForTests,
  SingleWriterLockError,
  StoreCorruptionError,
  StoreMissingError,
  withStateLock,
} from './store/repository';
import { createWorkspaceBackup, restoreWorkspaceBackup } from './store/workspaceBackup';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'creator-os-v24-'));
const tempDataDir = path.join(tempRoot, 'data');

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = tempDataDir;
process.env.SESSION_SECRET = 'v24-personal-production-test-session-secret-64-chars-0123456789';
process.env.TOKEN_ENCRYPTION_KEYS = JSON.stringify({
  '1': 'v24-personal-production-test-enc-key-v1-0123456789abcdef',
});
process.env.YOUTUBE_CLIENT_ID = 'v24-yt-client';
process.env.YOUTUBE_CLIENT_SECRET = 'v24-yt-secret';
process.env.META_APP_ID = 'v24-meta-app';
process.env.META_APP_SECRET = 'v24-meta-secret';
process.env.META_GRAPH_API_VERSION = 'v22.0';
process.env.DISABLE_AUTO_LOCAL_WORKER = 'true';

let server: http.Server;
let originUrl = '';
let baseUrl = '';

function makeJsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const v24MockTransport: HttpTransport = async (url) => {
  if (url.includes('oauth2.googleapis.com/token')) {
    return makeJsonResp(200, {
      access_token: 'yt_v24_access_tok',
      refresh_token: 'yt_v24_refresh_tok',
      expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/youtube.readonly',
    });
  }
  if (url.includes('googleapis.com/youtube/v3/channels')) {
    return makeJsonResp(200, {
      items: [{ id: 'UC_v24', snippet: { title: 'V24 Channel', customUrl: '@v24channel' } }],
    });
  }
  if (url.includes('graph.facebook.com') && url.includes('/ig_acct_v24/media?fields=')) {
    return makeJsonResp(200, {
      data: [
        {
          id: 'ig_media_v24_1',
          caption: 'How Satellites Keep Time',
          timestamp: '2026-11-28T10:00:00.000Z',
          like_count: 250,
          comments_count: 14,
        },
      ],
    });
  }
  if (url.includes('graph.facebook.com') && url.includes('/ig_media_v24_1/insights')) {
    return makeJsonResp(200, {
      data: [
        { name: 'plays', values: [{ value: 9420 }] },
        { name: 'impressions', values: [{ value: 11200 }] },
        { name: 'reach', values: [{ value: 8700 }] },
        { name: 'shares', values: [{ value: 132 }] },
        { name: 'saved', values: [{ value: 310 }] },
      ],
    });
  }
  return makeJsonResp(404, { error: 'unmatched mock url', url });
};

function extractCookies(res: Response): string {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(res.headers)
      : [res.headers.get('set-cookie') || ''];
  return rawList
    .filter(Boolean)
    .map((c) => c.split(';')[0])
    .join('; ');
}

function extractCsrfFromCookie(cookieHeader: string): string {
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'creator_os_csrf') {
      return decodeURIComponent(rest.join('='));
    }
  }
  return '';
}

async function reqJson(
  routePath: string,
  options: {
    method?: string;
    cookie?: string;
    csrfToken?: string;
    headers?: Record<string, string>;
    body?: unknown;
    absoluteUrl?: string;
  } = {}
) {
  const headers: Record<string, string> = {
    ...options.headers,
  };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.csrfToken) headers['X-CSRF-Token'] = options.csrfToken;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(options.absoluteUrl || `${baseUrl}${routePath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    headers: res.headers,
    cookieHeader: extractCookies(res),
    json,
    text,
  };
}

before(async () => {
  resetStateCacheForTests();
  const app = await createServerApp({
    httpTransport: v24MockTransport,
    skipProductionConfigCheck: true,
    skipVite: true,
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address() as { port: number };
  originUrl = `http://127.0.0.1:${addr.port}`;
  baseUrl = `${originUrl}/api/v1`;
  process.env.APP_URL = originUrl;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  resetStateCacheForTests();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

// ============================================================================
// 1. PRODUCTION CONFIG FAIL-CLOSED, DEFERRED CLOUD DRIVERS & ACCESS DEFAULTS
// ============================================================================

test('v2.4 Security Config: fail-closed secrets, HTTPS APP_URL, DATA_DIR, deferred cloud drivers & deprecated env vars', async () => {
  // Missing / weak secrets fail
  const weakSecret = validateProductionConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: 'too-short-secret',
    TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef',
    APP_URL: 'https://studio.example.com',
    DATA_DIR: '/app/.data',
  });
  assert.equal(weakSecret.valid, false);
  assert.ok(weakSecret.errors.some((e) => e.includes('at least 32')));

  // Non-HTTPS APP_URL fails
  const httpAppUrl = validateProductionConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    TOKEN_ENCRYPTION_KEY: 'fedcba9876543210fedcba9876543210',
    APP_URL: 'http://studio.example.com',
    DATA_DIR: '/app/.data',
  });
  assert.equal(httpAppUrl.valid, false);
  assert.ok(httpAppUrl.errors.some((e) => e.toLowerCase().includes('https')));

  // Unsupported deferred drivers fail closed
  const deferredDrivers = validateProductionConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    TOKEN_ENCRYPTION_KEY: 'fedcba9876543210fedcba9876543210',
    APP_URL: 'https://studio.example.com',
    DATA_DIR: '/app/.data',
    PERSISTENCE_DRIVER: 'postgres',
    OBJECT_STORAGE_DRIVER: 'gcs',
    WORKER_DISPATCH_MODE: 'cloud_tasks',
  });
  assert.equal(deferredDrivers.valid, false);
  assert.ok(deferredDrivers.errors.some((e) => e.includes('PERSISTENCE_DRIVER')));
  assert.ok(deferredDrivers.errors.some((e) => e.includes('OBJECT_STORAGE_DRIVER')));
  assert.ok(deferredDrivers.errors.some((e) => e.includes('WORKER_DISPATCH_MODE')));

  // Deprecated / ambiguous env vars fail closed in production
  const deprecatedVars = validateProductionConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    TOKEN_ENCRYPTION_KEY: 'fedcba9876543210fedcba9876543210',
    APP_URL: 'https://studio.example.com',
    DATA_DIR: '/app/.data',
    ALLOWED_ORIGINS: 'https://studio.example.com',
    GCS_BUCKET: 'old-bucket',
    INTERNAL_WORKER_SECRET: 'old-secret',
  });
  assert.equal(deprecatedVars.valid, false);
  assert.ok(deprecatedVars.errors.some((e) => e.includes('ALLOWED_ORIGINS')));
  assert.ok(deprecatedVars.errors.some((e) => e.includes('GCS_BUCKET')));
  assert.ok(deprecatedVars.errors.some((e) => e.includes('INTERNAL_WORKER_SECRET')));

  // Runtime adapters fail closed in production when deferred drivers selected
  assert.throws(
    () => getObjectStorageAdapter({ NODE_ENV: 'production', OBJECT_STORAGE_DRIVER: 'gcs' }),
    /UNSUPPORTED_STORAGE_DRIVER/
  );
  const prevNodeEnv = process.env.NODE_ENV;
  const prevWorkerMode = process.env.WORKER_DISPATCH_MODE;
  try {
    process.env.NODE_ENV = 'production';
    process.env.WORKER_DISPATCH_MODE = 'cloud_tasks';
    const fakeJob = createBackgroundJobRecord({
      workspaceId: 'ws_1',
      type: 'ANALYTICS_SYNC',
      platform: 'youtube',
      entityId: 'x',
      idempotencyKey: 'k1',
      createdBy: 'u1',
    });
    await assert.rejects(() => dispatchBackgroundJob(fakeJob), /UNSUPPORTED_WORKER_MODE/);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.WORKER_DISPATCH_MODE = prevWorkerMode;
  }

  // Deferred postgres migration fails closed by default and never falsely returns verifiedMatch=true when collections omitted
  await assert.rejects(
    () =>
      migrateJsonStoreToPostgres(loadState(), {
        query: async () => ({ rows: [], rowCount: 0 }),
        connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release: () => {} }),
        end: async () => {},
      }),
    /MIGRATION_DISABLED_IN_PERSONAL_MODE/
  );

  // Production defaults disable public registration and demo access
  assert.equal(isRegistrationEnabled({ NODE_ENV: 'production' }), false);
  assert.equal(isDemoAccessEnabled({ NODE_ENV: 'production' }), false);
  assert.equal(isRegistrationEnabled({ NODE_ENV: 'production', REGISTRATION_MODE: 'open' }), true);
  assert.equal(isDemoAccessEnabled({ NODE_ENV: 'production', DEMO_ACCESS_ENABLED: 'true' }), true);

  // Production cookie security NEVER weakens Secure via spoofed X-Forwarded-Host: localhost
  const prevEnv2 = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const attrs = resolveCookieSecurityAttributes({
      secure: false,
      headers: {
        host: 'studio.example.com',
        'x-forwarded-host': 'localhost:3000',
        'x-forwarded-proto': 'http',
      },
    } as any);
    assert.ok(attrs.includes('Secure'));
  } finally {
    process.env.NODE_ENV = prevEnv2;
  }
});

// ============================================================================
// 2. RBAC, LOG REDACTION, CSP, RATE LIMITER FAIL-SAFE, STORAGE SYMLINK SAFETY
// ============================================================================

test('v2.4 Hardening: ADMIN peer/self lock, log redaction, CSP without unsafe-inline, fail-safe rate limiter & symlink block', async (t) => {
  // ADMIN cannot demote/modify/remove peer ADMIN or self
  assert.equal(
    evaluateMemberRoleChange({
      actorRole: 'ADMIN',
      targetCurrentRole: 'ADMIN',
      targetNextRole: 'EDITOR',
      isSelf: false,
      ownersCount: 1,
    }).allowed,
    false
  );
  assert.equal(
    evaluateMemberRemoval({
      actorRole: 'ADMIN',
      targetCurrentRole: 'ADMIN',
      isSelf: false,
      ownersCount: 1,
    }).allowed,
    false
  );
  assert.equal(
    evaluateMemberRemoval({
      actorRole: 'ADMIN',
      targetCurrentRole: 'ADMIN',
      isSelf: true,
      ownersCount: 1,
    }).allowed,
    false
  );
  // OWNER can still manage ADMIN
  assert.equal(
    evaluateMemberRoleChange({
      actorRole: 'OWNER',
      targetCurrentRole: 'ADMIN',
      targetNextRole: 'EDITOR',
      isSelf: false,
      ownersCount: 1,
    }).allowed,
    true
  );

  // Deep + URL-encoded secret redaction
  const encodedUrl = redactUrlForLog('/api/v1/assets/stream?token%3DSUPER_SECRET_TOK&next=ok');
  assert.equal(encodedUrl.includes('SUPER_SECRET_TOK'), false);
  const inlineRedacted = redactInlineSecrets(
    'Failed fetch https://example.com/cb?access_token=ABC123456&code%3DXYZ987654'
  );
  assert.equal(inlineRedacted.includes('ABC123456'), false);
  assert.equal(inlineRedacted.includes('XYZ987654'), false);
  const objRedacted = redactForLog({
    nested: {
      password: 'plain-password',
      csrfToken: 'plain-csrf',
      note: 'token=INLINE_SECRET_999',
    },
  }) as any;
  assert.equal(objRedacted.nested.password, '[REDACTED]');
  assert.equal(objRedacted.nested.csrfToken, '[REDACTED]');
  assert.equal(String(objRedacted.nested.note).includes('INLINE_SECRET_999'), false);

  // CSP never allows unsafe-inline in script-src and supports per-request nonce
  const baseCsp = buildContentSecurityPolicy();
  assert.equal(baseCsp.includes("script-src 'self' 'unsafe-inline'"), false);
  const nonceCsp = buildContentSecurityPolicy('nonceABC123');
  assert.ok(nonceCsp.includes("script-src 'self' 'nonce-nonceABC123'"));
  assert.ok(nonceCsp.includes("form-action 'self'"));

  // Rate limiter NEVER fails open when primary store throws
  const brokenStore: RateLimitStore = {
    async increment() {
      throw new Error('simulated store outage');
    },
  };
  setRateLimitStore(brokenStore);
  const prevForceRl = process.env.FORCE_RATE_LIMIT_IN_TEST;
  process.env.FORCE_RATE_LIMIT_IN_TEST = 'true';
  try {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'v24_failsafe' });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      let status = 200;
      let calledNext = false;
      const fakeReq = { ip: '198.51.100.7', socket: { remoteAddress: '198.51.100.7' } } as any;
      const fakeRes = {
        setHeader() {},
        status(code: number) {
          status = code;
          return this;
        },
        json() {
          return this;
        },
      } as any;
      await limiter(fakeReq, fakeRes, () => {
        calledNext = true;
      });
      statuses.push(calledNext ? 200 : status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  } finally {
    if (prevForceRl === undefined) {
      delete process.env.FORCE_RATE_LIMIT_IN_TEST;
    } else {
      process.env.FORCE_RATE_LIMIT_IN_TEST = prevForceRl;
    }
    // Restore clean in-memory store
    setRateLimitStore(new InMemoryRateLimitStore());
  }

  // Path traversal & null-byte escape blocked in private storage
  assert.throws(() => resolveSafeStoragePath('/etc/passwd'), /PATH_TRAVERSAL_BLOCKED/);
  assert.throws(() => resolveSafeStoragePath('ws_sym/bad\0.mp4'), /PATH_TRAVERSAL_BLOCKED/);

  // Symlink escape blocked in private storage (platform-aware setup on Windows)
  await t.test('blocks symlink escape in private storage', (subT) => {
    const storageRoot = path.join(tempDataDir, 'storage');
    fs.mkdirSync(path.join(storageRoot, 'ws_sym'), { recursive: true });
    const outsideFile = path.join(tempRoot, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'secret', 'utf8');
    const symlinkPath = path.join(storageRoot, 'ws_sym', 'escape.mp4');

    if (process.platform === 'win32') {
      try {
        fs.symlinkSync(outsideFile, symlinkPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        assert.equal(code, 'EPERM', `Unexpected Windows symlink error code: ${code}`);
        subT.skip(
          'ENVIRONMENT_BLOCKED: Windows symlink creation requires Administrator or Developer Mode (EPERM)'
        );
        return;
      }
    } else {
      fs.symlinkSync(outsideFile, symlinkPath);
    }

    try {
      assert.throws(() => resolveSafeStoragePath('ws_sym/escape.mp4'), /SYMLINK_ESCAPE_BLOCKED/);
    } finally {
      if (fs.existsSync(symlinkPath)) {
        fs.unlinkSync(symlinkPath);
      }
    }
  });
});

// ============================================================================
// 3. HTTP SECURITY: PROD REG/DEMO GATING, CSRF, HOST/ORIGIN, CROSS-WS FK, AI KILL SWITCH, OAUTH BINDING, ZIP 409
// ============================================================================

test('v2.4 HTTP Security & Integrity: prod gating, CSRF, Host/Origin, cross-workspace FKs, AI kill switch, OAuth session binding, ZIP 409 & headers', async () => {
  // Verify /healthz, /readyz, Cache-Control: no-store on /api, and CSP without script unsafe-inline
  const hz = await reqJson('', { absoluteUrl: `${originUrl}/healthz` });
  assert.equal(hz.status, 200);
  assert.equal(hz.json.version, '2.4.0-personal');
  assert.equal(hz.json.deploymentMode, 'PERSONAL_SINGLE_INSTANCE');
  const cspHeader = hz.headers.get('content-security-policy') || '';
  assert.equal(cspHeader.includes("script-src 'self' 'unsafe-inline'"), false);

  const rz = await reqJson('', { absoluteUrl: `${originUrl}/readyz` });
  assert.equal(rz.status, 200);
  assert.equal(rz.json.ready, true);
  assert.equal(rz.json.persistence.driver, 'json');

  const apiHealth = await reqJson('/health');
  assert.equal(apiHealth.status, 200);
  assert.equal(apiHealth.headers.get('cache-control'), 'no-store');

  // Register two live accounts (A and B) while NODE_ENV=test
  const regA = await reqJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'ownerA@v24.test',
      password: 'StrongPassword123!',
      displayName: 'Owner A',
      workspaceName: 'Studio A',
    },
  });
  assert.equal(regA.status, 201);
  const cookieA = regA.cookieHeader;
  const csrfA = extractCsrfFromCookie(cookieA);
  const wsA = regA.json.workspaces[0].id as string;

  const regB = await reqJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'ownerB@v24.test',
      password: 'StrongPassword456!',
      displayName: 'Owner B',
      workspaceName: 'Studio B',
    },
  });
  assert.equal(regB.status, 201);
  const cookieB = regB.cookieHeader;
  const csrfB = extractCsrfFromCookie(cookieB);
  const wsB = regB.json.workspaces[0].id as string;

  // Production gating blocks public registration & demo access and enforces exact Origin/Host
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAppUrl = process.env.APP_URL;
  try {
    process.env.NODE_ENV = 'production';
    process.env.APP_URL = originUrl;

    const authCfg = await reqJson('/auth/config');
    assert.equal(authCfg.status, 200);
    assert.equal(authCfg.json.registrationEnabled, false);
    assert.equal(authCfg.json.demoEnabled, false);

    const blockedReg = await reqJson('/auth/register', {
      method: 'POST',
      headers: { Origin: originUrl },
      body: { email: 'public@attacker.test', password: 'StrongPassword123!', displayName: 'Public' },
    });
    assert.equal(blockedReg.status, 403);
    assert.equal(blockedReg.json.error.code, 'REGISTRATION_DISABLED');

    const blockedDemo = await reqJson('/auth/demo', {
      method: 'POST',
      headers: { Origin: originUrl },
    });
    assert.equal(blockedDemo.status, 403);
    assert.equal(blockedDemo.json.error.code, 'DEMO_DISABLED');

    // Forged Origin (*.run.app) rejected on cookie mutation
    const evilOrigin = await reqJson(`/workspaces/${wsA}/ideas`, {
      method: 'POST',
      cookie: cookieA,
      csrfToken: csrfA,
      headers: { Origin: 'https://evil.run.app' },
      body: { title: 'Blocked Cross-Origin Idea' },
    });
    assert.equal(evilOrigin.status, 403);

    // Forged X-Forwarded-Host rejected in production
    const evilFwdHost = await reqJson(`/workspaces/${wsA}/ideas`, {
      method: 'POST',
      cookie: cookieA,
      csrfToken: csrfA,
      headers: { Origin: originUrl, 'X-Forwarded-Host': 'evil-attacker.example.com' },
      body: { title: 'Blocked Forged Proxy Host' },
    });
    assert.equal(evilFwdHost.status, 403);

    // Static X-Requested-With header alone without X-CSRF-Token is rejected
    const staticHeaderOnly = await reqJson(`/workspaces/${wsA}/ideas`, {
      method: 'POST',
      cookie: cookieA,
      headers: { Origin: originUrl, 'X-Requested-With': 'CreatorOS-Web' },
      body: { title: 'Blocked Static Header CSRF' },
    });
    assert.equal(staticHeaderOnly.status, 403);
    assert.equal(staticHeaderOnly.json.error.code, 'CSRF_VERIFICATION_FAILED');

    // Exact APP_URL origin + valid CSRF succeeds!
    const validProdMutation = await reqJson(`/workspaces/${wsA}/ideas`, {
      method: 'POST',
      cookie: cookieA,
      csrfToken: csrfA,
      headers: { Origin: originUrl },
      body: { title: 'Valid Production Idea' },
    });
    assert.equal(validProdMutation.status, 201);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.APP_URL = prevAppUrl;
  }

  // Cross-workspace FK validation: create channel/idea/project/source in WS B, try linking from WS A
  const chB = await reqJson(`/workspaces/${wsB}/channels`, {
    method: 'POST',
    cookie: cookieB,
    csrfToken: csrfB,
    body: { name: 'Beta Channel', handle: '@beta', primaryPlatform: 'youtube' },
  });
  assert.equal(chB.status, 201);
  const ideaB = await reqJson(`/workspaces/${wsB}/ideas`, {
    method: 'POST',
    cookie: cookieB,
    csrfToken: csrfB,
    body: { title: 'Beta Secret Idea' },
  });
  assert.equal(ideaB.status, 201);
  const projB = await reqJson(`/workspaces/${wsB}/projects`, {
    method: 'POST',
    cookie: cookieB,
    csrfToken: csrfB,
    body: { title: 'Beta Secret Project', category: 'Finance' },
  });
  assert.equal(projB.status, 201);
  const srcB = await reqJson(`/workspaces/${wsB}/projects/${projB.json.project.id}/sources`, {
    method: 'POST',
    cookie: cookieB,
    csrfToken: csrfB,
    body: { title: 'Beta Source', url: 'https://example.com/beta', sourceType: 'REVIEW_ARTICLE' },
  });
  assert.equal(srcB.status, 201);

  // WS A cannot create project pointing to WS B's channelId or sourceIdeaId
  const badProjChan = await reqJson(`/workspaces/${wsA}/projects`, {
    method: 'POST',
    cookie: cookieA,
    csrfToken: csrfA,
    body: { title: 'Cross-Tenant Channel Ref', channelId: chB.json.channel.id },
  });
  assert.equal(badProjChan.status, 404);
  const badProjIdea = await reqJson(`/workspaces/${wsA}/projects`, {
    method: 'POST',
    cookie: cookieA,
    csrfToken: csrfA,
    body: { title: 'Cross-Tenant Idea Ref', sourceIdeaId: ideaB.json.idea.id },
  });
  assert.equal(badProjIdea.status, 404);

  // Create valid project & asset in WS A
  const projA = await reqJson(`/workspaces/${wsA}/projects`, {
    method: 'POST',
    cookie: cookieA,
    csrfToken: csrfA,
    body: { title: 'Alpha Valid Project', category: 'Physics' },
  });
  assert.equal(projA.status, 201);
  const projectAId = projA.json.project.id as string;

  const claimA = await reqJson(`/workspaces/${wsA}/projects/${projectAId}/claims`, {
    method: 'POST',
    cookie: cookieA,
    csrfToken: csrfA,
    body: { statement: 'Draft claim', sourceIds: [], verificationStatus: 'PRELIMINARY' },
  });
  assert.equal(claimA.status, 201);

  // WS A cannot attach WS B's sourceId onto WS A's claim
  const badClaimPatch = await reqJson(
    `/workspaces/${wsA}/projects/${projectAId}/claims/${claimA.json.claim.id}`,
    {
      method: 'PATCH',
      cookie: cookieA,
      csrfToken: csrfA,
      body: { sourceIds: [srcB.json.source.id], verificationStatus: 'VERIFIED' },
    }
  );
  assert.equal(badClaimPatch.status, 404);

  // Upload real MP4 into WS A, then reject PATCH /assets/:id with WS B's projectId
  const mp4Bytes = new Uint8Array(createPlayableDemoMp4Fixture());
  const fd = new FormData();
  fd.append('file', new Blob([mp4Bytes], { type: 'video/mp4' }), 'v24_clip.mp4');
  fd.append('assetType', 'MASTER_VIDEO');
  fd.append('projectId', projectAId);
  const uploadRes = await fetch(`${baseUrl}/workspaces/${wsA}/assets/upload`, {
    method: 'POST',
    headers: { Cookie: cookieA, 'X-CSRF-Token': csrfA },
    body: fd,
  });
  assert.equal(uploadRes.status, 201);
  const assetA = ((await uploadRes.json()) as { asset: { id: string; storageRelPath: string } }).asset;

  const badAssetPatch = await reqJson(`/workspaces/${wsA}/assets/${assetA.id}`, {
    method: 'PATCH',
    cookie: cookieA,
    csrfToken: csrfA,
    body: { projectId: projB.json.project.id },
  });
  assert.equal(badAssetPatch.status, 404);

  // Workspace AI kill switch blocks project & variant AI mode even when server AI env is configured
  const prevAiEn = process.env.AI_PROVIDER_ENABLED;
  const prevAiName = process.env.AI_PROVIDER;
  const prevAiKey = process.env.AI_API_KEY;
  const prevAiModel = process.env.AI_MODEL;
  const prevAiBase = process.env.AI_BASE_URL;
  const prevAiKill = process.env.AI_GLOBAL_KILL_SWITCH;
  try {
    process.env.AI_PROVIDER_ENABLED = 'true';
    process.env.AI_GLOBAL_KILL_SWITCH = 'false';
    process.env.AI_PROVIDER = 'openai_compatible';
    process.env.AI_API_KEY = 'fake-test-key';
    process.env.AI_MODEL = 'fake-model';
    process.env.AI_BASE_URL = 'https://ai.example.test/v1/chat/completions';

    // Enable workspace-level AI kill switch on WS A
    const ksRes = await reqJson(`/workspaces/${wsA}`, {
      method: 'PATCH',
      cookie: cookieA,
      csrfToken: csrfA,
      body: { aiKillSwitchEnabled: true },
    });
    assert.equal(ksRes.status, 200);

    const projAiBlocked = await reqJson(`/workspaces/${wsA}/projects/${projectAId}`, {
      method: 'PATCH',
      cookie: cookieA,
      csrfToken: csrfA,
      body: { contentAssistanceMode: 'AI_GATEWAY' },
    });
    assert.equal(projAiBlocked.status, 409);

    const varAiBlocked = await reqJson(`/workspaces/${wsA}/projects/${projectAId}/variants/youtube`, {
      method: 'PATCH',
      cookie: cookieA,
      csrfToken: csrfA,
      body: { authoringMode: 'AI_ASSISTED' },
    });
    assert.equal(varAiBlocked.status, 409);

    // Zero outbound transport calls when kill-switched
    let transportCalls = 0;
    const wsObj = loadState().workspaces.find((w) => w.id === wsA)!;
    assert.equal(getAIProviderStatus(wsObj).enabled, false);
    await assert.rejects(() =>
      invokeOptionalAIProvider(
        {
          taskName: 'generatePlatformMetadata',
          workspace: wsObj,
          userId: 'u1',
          promptVersion: 'v2.4',
          inputContext: { title: 'Test' },
        },
        async () => {
          transportCalls += 1;
          return makeJsonResp(200, {});
        }
      )
    );
    assert.equal(transportCalls, 0);
  } finally {
    process.env.AI_PROVIDER_ENABLED = prevAiEn;
    process.env.AI_PROVIDER = prevAiName;
    process.env.AI_API_KEY = prevAiKey;
    process.env.AI_MODEL = prevAiModel;
    process.env.AI_BASE_URL = prevAiBase;
    process.env.AI_GLOBAL_KILL_SWITCH = prevAiKill;
  }

  // OAuth callback session binding + per-request CSP nonce (no unsafe-inline)
  const oauthInit = await reqJson(`/workspaces/${wsA}/integrations/youtube/oauth/url`, {
    cookie: cookieA,
  });
  assert.equal(oauthInit.status, 200);
  const oauthState = new URL(oauthInit.json.url).searchParams.get('state')!;

  // Missing session cookie -> 403
  const cbNoCookie = await fetch(`${originUrl}/auth/callback/youtube?code=c1&state=${oauthState}`);
  assert.equal(cbNoCookie.status, 403);
  const cbCsp = cbNoCookie.headers.get('content-security-policy') || '';
  const cbScriptSrc = cbCsp.split(';').find((d) => d.trim().startsWith('script-src')) || '';
  assert.ok(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/.test(cbScriptSrc));
  assert.equal(cbScriptSrc.includes("'unsafe-inline'"), false);

  // Mismatched session cookie (Owner B trying to complete Owner A's OAuth state) -> 403
  const cbWrongUser = await fetch(`${originUrl}/auth/callback/youtube?code=c1&state=${oauthState}`, {
    headers: { Cookie: cookieB },
  });
  assert.equal(cbWrongUser.status, 403);

  // Initiating Owner A's session cookie -> 200 connected + nonce in <script nonce="...">
  const cbRightUser = await fetch(`${originUrl}/auth/callback/youtube?code=c1&state=${oauthState}`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(cbRightUser.status, 200);
  const cbHtml = await cbRightUser.text();
  assert.ok(cbHtml.includes('OAUTH_AUTH_SUCCESS'));
  assert.ok(/<script nonce="[A-Za-z0-9+/=]+">/.test(cbHtml));

  // ZIP export succeeds when video exists, and returns 409 ASSET_FILE_MISSING if media file is missing!
  const pubJob = await reqJson(`/workspaces/${wsA}/publishing`, {
    method: 'POST',
    cookie: cookieA,
    csrfToken: csrfA,
    body: { projectId: projectAId, platform: 'youtube', assetId: assetA.id },
  });
  assert.equal(pubJob.status, 201);

  const goodZipRes = await fetch(`${baseUrl}/workspaces/${wsA}/publishing/${pubJob.json.job.id}/package`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(goodZipRes.status, 200);
  const zipBuf = Buffer.from(await goodZipRes.arrayBuffer());
  assert.equal(zipBuf.subarray(0, 2).toString('ascii'), 'PK');
  assert.ok(zipBuf.length > 500);

  // Temporarily remove media file on disk -> ZIP export MUST fail 409 instead of silently omitting video
  const absAssetPath = resolveSafeStoragePath(assetA.storageRelPath);
  const savedBytes = fs.readFileSync(absAssetPath);
  fs.unlinkSync(absAssetPath);
  try {
    const missingZip = await reqJson(`/workspaces/${wsA}/publishing/${pubJob.json.job.id}/package`, {
      cookie: cookieA,
    });
    assert.equal(missingZip.status, 409);
    assert.equal(missingZip.json.error.code, 'ASSET_FILE_MISSING');
  } finally {
    fs.writeFileSync(absAssetPath, savedBytes);
  }
});

// ============================================================================
// 4. DATA INTEGRITY: CORRUPT/MISSING STORE, LOCKING, WORKSPACE MEDIA BACKUP, FULL BACKUP/RESTORE, BOOTSTRAP CLI, LOCAL WORKER & IG INSIGHTS
// ============================================================================

test('v2.4 Data Integrity, Backup/Restore, Owner Bootstrap CLI, Guarded Worker & Instagram Insights', async () => {
  // 4a. Single-writer process lock rejects live PID & recovers stale dead PID
  const lockTestDir = path.join(tempRoot, 'lock-test');
  fs.mkdirSync(lockTestDir, { recursive: true });
  // Simulate another live PID (parent pid or init pid 1) holding the lock
  const otherLivePid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : 1;
  fs.writeFileSync(
    path.join(lockTestDir, '.creator-os.lock'),
    JSON.stringify({ pid: otherLivePid, startedAt: new Date().toISOString() }),
    'utf8'
  );
  assert.throws(() => acquireDataDirProcessLock(lockTestDir), SingleWriterLockError);

  // Simulate stale dead PID -> lock acquired cleanly & released cleanly
  fs.writeFileSync(
    path.join(lockTestDir, '.creator-os.lock'),
    JSON.stringify({ pid: 99999999, startedAt: new Date().toISOString() }),
    'utf8'
  );
  const acquired = acquireDataDirProcessLock(lockTestDir);
  assert.equal(acquired.pid, process.pid);
  assert.equal(releaseDataDirProcessLock(lockTestDir), true);
  assert.equal(fs.existsSync(acquired.lockPath), false);

  // 4b. withStateLock serializes concurrent async mutations
  const order: number[] = [];
  await Promise.all([
    withStateLock(async () => {
      await new Promise((r) => setTimeout(r, 25));
      order.push(1);
    }),
    withStateLock(async () => {
      order.push(2);
    }),
  ]);
  assert.deepEqual(order, [1, 2]);

  // 4c. Corrupt store quarantined & missing store after init fails closed (never re-seeds)
  const isolatedDir = path.join(tempRoot, 'isolated-failclosed');
  const prevDir = process.env.DATA_DIR;
  try {
    process.env.DATA_DIR = isolatedDir;
    resetStateCacheForTests();
    // Genuine first boot succeeds
    const initState = loadState();
    assert.ok(initState.workspaces.length >= 1);
    assert.ok(fs.existsSync(path.join(isolatedDir, '.store.initialized')));

    // Delete store.json while .store.initialized exists -> StoreMissingError (fail closed!)
    fs.unlinkSync(getStorePath());
    resetStateCacheForTests();
    assert.throws(() => loadState(), StoreMissingError);

    // Corrupt store.json -> StoreCorruptionError + quarantined
    fs.writeFileSync(getStorePath(), '{corrupt-json', 'utf8');
    resetStateCacheForTests();
    assert.throws(() => loadState(), StoreCorruptionError);
  } finally {
    process.env.DATA_DIR = prevDir;
    resetStateCacheForTests();
  }

  // 4d. Workspace backup bundles media binaries & restores deleted media file cleanly
  const stateBeforeWsBackup = loadState();
  const liveWs = stateBeforeWsBackup.workspaces.find((w) => !w.isDemo)!;
  const wsAsset = stateBeforeWsBackup.assets.find((a) => a.workspaceId === liveWs.id && !a.deletedAt)!;
  const wsAssetAbs = resolveSafeStoragePath(wsAsset.storageRelPath);
  const origMediaBytes = fs.readFileSync(wsAssetAbs);
  const wsBackup = await createWorkspaceBackup(stateBeforeWsBackup, liveWs.id, 'v24-media-bundle');
  assert.equal(wsBackup.manifest.mediaFiles.length, 1);

  // Delete live media binary on disk, then restore workspace backup -> media binary is restored identically!
  fs.unlinkSync(wsAssetAbs);
  assert.equal(fs.existsSync(wsAssetAbs), false);
  const wsRestored = await restoreWorkspaceBackup(loadState(), liveWs.id, wsBackup.filename);
  assert.equal(wsRestored.restored, true);
  assert.equal(fs.existsSync(wsAssetAbs), true);
  assert.deepEqual(fs.readFileSync(wsAssetAbs), origMediaBytes);

  // 4e. Restart persistence: reload state from disk with same DATA_DIR preserves everything
  const countBeforeRestart = loadState().projects.length;
  resetStateCacheForTests();
  const reloadedState = loadState();
  assert.equal(reloadedState.projects.length, countBeforeRestart);

  // 4f. Full-instance backup (scripts/backup.ts) + staging restore (scripts/restore.ts) + corrupt backup rejection
  const fullBackupRoot = path.join(tempRoot, 'full-backups');
  const backupRes = await createFullInstanceBackup({
    dataDir: tempDataDir,
    backupRoot: fullBackupRoot,
    retentionCount: 5,
  });
  assert.ok(backupRes.manifest.mediaFiles.length >= 1);
  assert.ok(fs.existsSync(backupRes.manifestPath));

  // Restore into clean staging dir
  const stagingRestoreDir = path.join(tempRoot, 'staging-restore');
  const restoreRes = await restoreFullInstanceBackup({
    backupDir: backupRes.backupDir,
    targetDataDir: stagingRestoreDir,
  });
  assert.equal(restoreRes.restored, true);
  assert.equal(restoreRes.verifiedMediaCount, backupRes.manifest.mediaFiles.length);
  assert.ok(fs.existsSync(path.join(stagingRestoreDir, 'store.json')));
  assert.ok(fs.existsSync(path.join(stagingRestoreDir, 'storage', wsAsset.storageRelPath)));

  // Tamper with a backed-up media file -> restore MUST fail & leave existing live target untouched!
  const tamperedMediaPath = path.join(backupRes.backupDir, 'storage', backupRes.manifest.mediaFiles[0].relPath);
  fs.appendFileSync(tamperedMediaPath, Buffer.from('CORRUPT'));
  const liveMarkerBefore = fs.readFileSync(path.join(stagingRestoreDir, 'store.json'), 'utf8');
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backupRes.backupDir,
        targetDataDir: stagingRestoreDir,
      }),
    /MEDIA_SIZE_MISMATCH|MEDIA_CHECKSUM_MISMATCH/
  );
  assert.equal(fs.readFileSync(path.join(stagingRestoreDir, 'store.json'), 'utf8'), liveMarkerBefore);

  // 4g. Owner bootstrap CLI helper: rejects weak password, creates owner cleanly, rejects duplicate
  const bootstrapDir = path.join(tempRoot, 'bootstrap-owner-test');
  await assert.rejects(
    () =>
      bootstrapOwnerAccount({
        email: 'solo@creator.local',
        password: 'short',
        dataDir: bootstrapDir,
      }),
    /WEAK_PASSWORD/
  );
  const bootstrapped = await bootstrapOwnerAccount({
    email: 'solo@creator.local',
    password: 'MyVeryStrongOwnerPass2026!',
    displayName: 'Solo Owner',
    workspaceName: 'Private Knowledge Studio',
    dataDir: bootstrapDir,
  });
  assert.equal(bootstrapped.email, 'solo@creator.local');
  assert.equal(bootstrapped.workspaceName, 'Private Knowledge Studio');

  // Duplicate bootstrap refused
  await assert.rejects(
    () =>
      bootstrapOwnerAccount({
        email: 'solo@creator.local',
        password: 'MyVeryStrongOwnerPass2026!',
        dataDir: bootstrapDir,
      }),
    /OWNER_ALREADY_EXISTS/
  );

  // 4h. Guarded local worker loop prevents concurrent duplicate execution
  const [tick1, tick2] = await Promise.all([
    runGuardedWorkerTick({ transport: v24MockTransport }),
    runGuardedWorkerTick({ transport: v24MockTransport }),
  ]);
  // One executes, the concurrent call skips cleanly rather than double-executing
  assert.ok(tick1.skippedConcurrent || tick2.skippedConcurrent);
  assert.ok(!tick1.skippedConcurrent || !tick2.skippedConcurrent);

  // 4i. Instagram analytics adapter fetches per-media /{mediaId}/insights (P2-04)
  const igAnalytics = await fetchOfficialPlatformAnalytics(
    {
      workspaceId: liveWs.id,
      connection: {
        id: 'soc_ig_v24',
        workspaceId: liveWs.id,
        platform: 'instagram',
        status: 'CONNECTED',
        accountId: 'ig_acct_v24',
        accountHandle: '@v24.ig',
        accountName: 'V24 IG',
        accountType: 'PROFESSIONAL_BUSINESS',
        grantedScopes: ['instagram_basic', 'instagram_manage_insights'],
        appAudited: true,
        encryptedAccessToken: encryptSecretToken('ig_access_tok_v24'),
        encryptedRefreshToken: null,
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        lastVerifiedAt: new Date().toISOString(),
        lastError: null,
        connectedBy: 'u1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    },
    v24MockTransport
  );
  assert.equal(igAnalytics.snapshots.length, 1);
  assert.equal(igAnalytics.snapshots[0].metrics.views, 9420);
  assert.equal(igAnalytics.snapshots[0].metrics.impressions, 11200);
  assert.equal(igAnalytics.snapshots[0].metrics.reach, 8700);
  assert.equal(igAnalytics.snapshots[0].metrics.shares, 132);
  assert.equal(igAnalytics.snapshots[0].metrics.saves, 310);
  assert.equal(igAnalytics.snapshots[0].metrics.likes, 250);
  assert.equal(igAnalytics.snapshots[0].metrics.comments, 14);
  assert.equal(igAnalytics.snapshots[0].metrics.avgViewDurationSec, null);
});

test('v2.4 Backup/Restore Hardening: retention pruning, --retain alias, tamper/corruption rejection & pre-restore snapshot', async () => {
  // 1. Invalid retention count rejected fail-closed
  for (const bad of [0, -1, 1.5, Number.NaN, 'abc', '']) {
    assert.throws(() => parsePositiveRetentionCount(bad), /INVALID_RETENTION_COUNT/);
  }

  const testDir = path.join(tempRoot, 'backup-hardening');
  const srcData = path.join(testDir, 'data');
  const bkpRoot = path.join(testDir, 'backups');
  const targetDir = path.join(testDir, 'target');
  await bootstrapOwnerAccount({
    email: 'bkp-owner@creator.local',
    password: 'StrongBackupPassword2026!',
    dataDir: srcData,
  });
  fs.mkdirSync(path.join(srcData, 'storage', 'ws_bkp'), { recursive: true });
  const mediaRel = 'ws_bkp/clip.mp4';
  const originalMedia = Buffer.from('original-video-bytes-12345');
  fs.writeFileSync(path.join(srcData, 'storage', mediaRel), originalMedia);

  await assert.rejects(
    () => createFullInstanceBackup({ dataDir: srcData, backupRoot: bkpRoot, retentionCount: 0 }),
    /INVALID_RETENTION_COUNT/
  );

  // 2. Retention pruning preserves newest N backups and always keeps >= 1
  const b1 = await createFullInstanceBackup({ dataDir: srcData, backupRoot: bkpRoot, retentionCount: 5 });
  await new Promise((r) => setTimeout(r, 15));
  const b2 = await createFullInstanceBackup({ dataDir: srcData, backupRoot: bkpRoot, retentionCount: 5 });
  await new Promise((r) => setTimeout(r, 15));
  const b3 = await createFullInstanceBackup({ dataDir: srcData, backupRoot: bkpRoot, retentionCount: 2 });
  assert.equal(b3.prunedBackups.length, 1);
  assert.equal(fs.existsSync(b1.backupDir), false);
  assert.equal(fs.existsSync(b2.backupDir), true);
  assert.equal(fs.existsSync(b3.backupDir), true);

  await new Promise((r) => setTimeout(r, 15));
  const b4 = await createFullInstanceBackup({ dataDir: srcData, backupRoot: bkpRoot, retentionCount: 1 });
  assert.equal(fs.existsSync(b4.backupDir), true);
  const remaining = fs.readdirSync(bkpRoot).filter((n) => n.startsWith('creator-os-backup-'));
  assert.equal(remaining.length, 1);

  // 3. --retain CLI alias works and rejects invalid --retain 0
  const tsxCli = path.resolve('node_modules', 'tsx', 'dist', 'cli.mjs');
  await new Promise((r) => setTimeout(r, 15));
  const cliOut = execFileSync(
    process.execPath,
    [tsxCli, 'scripts/backup.ts', '--data-dir', srcData, '--backup-dir', bkpRoot, '--retain', '1'],
    { encoding: 'utf8' }
  );
  const cliParsed = JSON.parse(cliOut);
  assert.equal(cliParsed.status, 'backup_created');
  assert.ok(cliParsed.mediaCount >= 1);

  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [tsxCli, 'scripts/backup.ts', '--data-dir', srcData, '--backup-dir', bkpRoot, '--retain', '0'],
        { encoding: 'utf8', stdio: 'pipe' }
      ),
    /INVALID_RETENTION_COUNT/
  );

  // 4. Verification error cases on disposable backup copies
  await assert.rejects(
    () => verifyFullInstanceBackup(path.join(testDir, 'does-not-exist')),
    /BACKUP_NOT_FOUND/
  );

  const missingManifestDir = path.join(testDir, 'bad-missing-manifest');
  fs.cpSync(cliParsed.backupDir, missingManifestDir, { recursive: true });
  fs.unlinkSync(path.join(missingManifestDir, 'manifest.json'));
  await assert.rejects(() => verifyFullInstanceBackup(missingManifestDir), /MANIFEST_MISSING/);

  const invalidManifestDir = path.join(testDir, 'bad-invalid-manifest');
  fs.cpSync(cliParsed.backupDir, invalidManifestDir, { recursive: true });
  fs.writeFileSync(path.join(invalidManifestDir, 'manifest.json'), '{"formatVersion":99}', 'utf8');
  await assert.rejects(() => verifyFullInstanceBackup(invalidManifestDir), /MANIFEST_INVALID/);

  const corruptStoreDir = path.join(testDir, 'bad-corrupt-store');
  fs.cpSync(cliParsed.backupDir, corruptStoreDir, { recursive: true });
  fs.writeFileSync(path.join(corruptStoreDir, 'store.json'), '{broken', 'utf8');
  await assert.rejects(
    () => verifyFullInstanceBackup(corruptStoreDir),
    /STORE_SIZE_MISMATCH|STORE_CHECKSUM_MISMATCH|STORE_JSON_INVALID/
  );

  const missingMediaDir = path.join(testDir, 'bad-missing-media');
  fs.cpSync(cliParsed.backupDir, missingMediaDir, { recursive: true });
  fs.unlinkSync(path.join(missingMediaDir, 'storage', mediaRel));
  await assert.rejects(() => verifyFullInstanceBackup(missingMediaDir), /MEDIA_BACKUP_MISSING/);

  const badMediaChecksumDir = path.join(testDir, 'bad-media-checksum');
  fs.cpSync(cliParsed.backupDir, badMediaChecksumDir, { recursive: true });
  // Same byte length, different content -> specifically triggers MEDIA_CHECKSUM_MISMATCH
  fs.writeFileSync(
    path.join(badMediaChecksumDir, 'storage', mediaRel),
    Buffer.from('tampered-video-bytes-12345')
  );
  await assert.rejects(() => verifyFullInstanceBackup(badMediaChecksumDir), /MEDIA_CHECKSUM_MISMATCH/);

  // 5. Restore preserves pre-restore snapshot and keeps source backup intact
  await bootstrapOwnerAccount({
    email: 'old-target@creator.local',
    password: 'OldTargetPassword2026!',
    dataDir: targetDir,
  });
  const restoreRes = await restoreFullInstanceBackup({
    backupDir: cliParsed.backupDir,
    targetDataDir: targetDir,
  });
  assert.equal(restoreRes.restored, true);
  assert.ok(restoreRes.preRestoreSnapshotDir && fs.existsSync(restoreRes.preRestoreSnapshotDir));
  assert.equal(fs.existsSync(path.join(restoreRes.preRestoreSnapshotDir, 'store.json')), true);
  assert.equal(fs.existsSync(cliParsed.backupDir), true);
  assert.deepEqual(fs.readFileSync(path.join(targetDir, 'storage', mediaRel)), originalMedia);
});

test('v2.4 Restore Transaction Rollback & Storage-Root Symlink / Retention Hardening', async (t) => {
  const txRoot = path.join(tempRoot, 'tx-rollback');
  const bkpSrcDir = path.join(txRoot, 'bkp-src');
  const bkpOutRoot = path.join(txRoot, 'bkp-out');
  await bootstrapOwnerAccount({
    email: 'tx-new@creator.local',
    password: 'TxNewPassword2026!',
    dataDir: bkpSrcDir,
  });
  fs.mkdirSync(path.join(bkpSrcDir, 'storage', 'ws_new'), { recursive: true });
  fs.writeFileSync(path.join(bkpSrcDir, 'storage', 'ws_new', 'new-clip.mp4'), Buffer.from('NEW_MEDIA_BYTES'));
  const backup = await createFullInstanceBackup({ dataDir: bkpSrcDir, backupRoot: bkpOutRoot, retentionCount: 5 });
  const backupStoreBefore = fs.readFileSync(path.join(backup.backupDir, 'store.json'), 'utf8');

  // Helper to seed an existing live target directory
  const seedLiveTarget = async (dir: string) => {
    await bootstrapOwnerAccount({
      email: 'tx-old@creator.local',
      password: 'TxOldPassword2026!',
      dataDir: dir,
    });
    fs.mkdirSync(path.join(dir, 'storage', 'ws_old'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'storage', 'ws_old', 'old-clip.mp4'), Buffer.from('OLD_MEDIA_BYTES'));
    fs.writeFileSync(path.join(dir, '.store.initialized'), 'original-init-marker', 'utf8');
  };

  // A. Failure AFTER storage_installed (before store.json replacement)
  const targetA = path.join(txRoot, 'target-after-storage');
  await seedLiveTarget(targetA);
  const origStoreA = fs.readFileSync(path.join(targetA, 'store.json'), 'utf8');
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetA,
        onCommitStep: (step) => {
          if (step === 'storage_installed') throw new Error('INJECTED_FAIL_AFTER_STORAGE');
        },
      }),
    /INJECTED_FAIL_AFTER_STORAGE/
  );
  assert.equal(fs.readFileSync(path.join(targetA, 'store.json'), 'utf8'), origStoreA);
  assert.deepEqual(
    fs.readFileSync(path.join(targetA, 'storage', 'ws_old', 'old-clip.mp4')),
    Buffer.from('OLD_MEDIA_BYTES')
  );
  assert.equal(fs.existsSync(path.join(targetA, 'storage', 'ws_new', 'new-clip.mp4')), false);
  assert.equal(fs.readFileSync(path.join(targetA, '.store.initialized'), 'utf8'), 'original-init-marker');
  assert.equal(fs.existsSync(path.join(targetA, '.creator-os.lock')), false);
  assert.ok(fs.readdirSync(targetA).some((n) => n.startsWith('.pre-restore-')));

  // B. Failure AFTER store_installed (before init marker)
  const targetB = path.join(txRoot, 'target-after-store');
  await seedLiveTarget(targetB);
  const origStoreB = fs.readFileSync(path.join(targetB, 'store.json'), 'utf8');
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetB,
        onCommitStep: (step) => {
          if (step === 'store_installed') throw new Error('INJECTED_FAIL_AFTER_STORE');
        },
      }),
    /INJECTED_FAIL_AFTER_STORE/
  );
  assert.equal(fs.readFileSync(path.join(targetB, 'store.json'), 'utf8'), origStoreB);
  assert.deepEqual(
    fs.readFileSync(path.join(targetB, 'storage', 'ws_old', 'old-clip.mp4')),
    Buffer.from('OLD_MEDIA_BYTES')
  );
  assert.equal(fs.existsSync(path.join(targetB, 'storage', 'ws_new', 'new-clip.mp4')), false);
  assert.equal(fs.readFileSync(path.join(targetB, '.store.initialized'), 'utf8'), 'original-init-marker');
  assert.equal(fs.existsSync(path.join(targetB, '.creator-os.lock')), false);
  assert.ok(fs.readdirSync(targetB).some((n) => n.startsWith('.pre-restore-')));

  // B2. Failure while writing/after staging the marker (marker_staged) & failure after marker_installed
  const targetMarkerStaged = path.join(txRoot, 'target-marker-staged');
  await seedLiveTarget(targetMarkerStaged);
  const origStoreMS = fs.readFileSync(path.join(targetMarkerStaged, 'store.json'));
  const origMarkerMS = fs.readFileSync(path.join(targetMarkerStaged, '.store.initialized'));
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetMarkerStaged,
        onCommitStep: (step) => {
          if (step === 'marker_staged') throw new Error('INJECTED_FAIL_MARKER_STAGED');
        },
      }),
    /INJECTED_FAIL_MARKER_STAGED/
  );
  assert.deepEqual(fs.readFileSync(path.join(targetMarkerStaged, 'store.json')), origStoreMS);
  assert.deepEqual(fs.readFileSync(path.join(targetMarkerStaged, '.store.initialized')), origMarkerMS);
  assert.deepEqual(
    fs.readFileSync(path.join(targetMarkerStaged, 'storage', 'ws_old', 'old-clip.mp4')),
    Buffer.from('OLD_MEDIA_BYTES')
  );
  assert.equal(fs.existsSync(path.join(targetMarkerStaged, 'storage', 'ws_new', 'new-clip.mp4')), false);
  assert.equal(fs.readdirSync(targetMarkerStaged).some((n) => n.startsWith('.restore-init-')), false);
  assert.equal(fs.existsSync(path.join(targetMarkerStaged, '.creator-os.lock')), false);
  assert.ok(fs.readdirSync(targetMarkerStaged).some((n) => n.startsWith('.pre-restore-')));

  // Directory at .store.initialized -> rejected fail-closed with INVALID_INIT_MARKER BEFORE touching live data
  const targetMarkerInstallFail = path.join(txRoot, 'target-marker-dir');
  await seedLiveTarget(targetMarkerInstallFail);
  const origStoreDirFail = fs.readFileSync(path.join(targetMarkerInstallFail, 'store.json'));
  fs.unlinkSync(path.join(targetMarkerInstallFail, '.store.initialized'));
  fs.mkdirSync(path.join(targetMarkerInstallFail, '.store.initialized', 'keep'), { recursive: true });
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetMarkerInstallFail,
      }),
    /INVALID_INIT_MARKER/
  );
  assert.deepEqual(fs.readFileSync(path.join(targetMarkerInstallFail, 'store.json')), origStoreDirFail);
  assert.deepEqual(
    fs.readFileSync(path.join(targetMarkerInstallFail, 'storage', 'ws_old', 'old-clip.mp4')),
    Buffer.from('OLD_MEDIA_BYTES')
  );
  assert.equal(fs.readdirSync(targetMarkerInstallFail).some((n) => n.startsWith('.pre-restore-')), false);
  assert.equal(fs.lstatSync(path.join(targetMarkerInstallFail, '.store.initialized')).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(targetMarkerInstallFail, '.creator-os.lock')), false);

  // Failure AFTER marker_installed (with original marker present -> restored byte-for-byte)
  const targetAfterMarkerWithOrig = path.join(txRoot, 'target-after-marker-orig');
  await seedLiveTarget(targetAfterMarkerWithOrig);
  const origStoreAM = fs.readFileSync(path.join(targetAfterMarkerWithOrig, 'store.json'));
  const origMarkerAM = fs.readFileSync(path.join(targetAfterMarkerWithOrig, '.store.initialized'));
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetAfterMarkerWithOrig,
        onCommitStep: (step) => {
          if (step === 'marker_installed') throw new Error('INJECTED_FAIL_AFTER_MARKER');
        },
      }),
    /INJECTED_FAIL_AFTER_MARKER/
  );
  assert.deepEqual(fs.readFileSync(path.join(targetAfterMarkerWithOrig, 'store.json')), origStoreAM);
  assert.deepEqual(fs.readFileSync(path.join(targetAfterMarkerWithOrig, '.store.initialized')), origMarkerAM);
  assert.deepEqual(
    fs.readFileSync(path.join(targetAfterMarkerWithOrig, 'storage', 'ws_old', 'old-clip.mp4')),
    Buffer.from('OLD_MEDIA_BYTES')
  );
  assert.equal(fs.existsSync(path.join(targetAfterMarkerWithOrig, '.creator-os.lock')), false);
  assert.ok(fs.readdirSync(targetAfterMarkerWithOrig).some((n) => n.startsWith('.pre-restore-')));

  // Failure AFTER marker_installed (with NO original marker -> marker must be absent after rollback)
  const targetAfterMarkerNoOrig = path.join(txRoot, 'target-after-marker-no-orig');
  await seedLiveTarget(targetAfterMarkerNoOrig);
  fs.unlinkSync(path.join(targetAfterMarkerNoOrig, '.store.initialized'));
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetAfterMarkerNoOrig,
        onCommitStep: (step) => {
          if (step === 'marker_installed') throw new Error('INJECTED_FAIL_AFTER_MARKER_NO_ORIG');
        },
      }),
    /INJECTED_FAIL_AFTER_MARKER_NO_ORIG/
  );
  assert.equal(fs.existsSync(path.join(targetAfterMarkerNoOrig, '.store.initialized')), false);
  assert.equal(fs.existsSync(path.join(targetAfterMarkerNoOrig, '.creator-os.lock')), false);

  // C. Failure on originally EMPTY target returns it to clean empty state
  const targetEmpty = path.join(txRoot, 'target-empty');
  await assert.rejects(
    () =>
      restoreFullInstanceBackup({
        backupDir: backup.backupDir,
        targetDataDir: targetEmpty,
        onCommitStep: (step) => {
          if (step === 'store_installed') throw new Error('INJECTED_FAIL_EMPTY_TARGET');
        },
      }),
    /INJECTED_FAIL_EMPTY_TARGET/
  );
  assert.equal(fs.existsSync(path.join(targetEmpty, 'store.json')), false);
  assert.equal(fs.existsSync(path.join(targetEmpty, 'storage')), false);
  assert.equal(fs.existsSync(path.join(targetEmpty, '.store.initialized')), false);
  assert.equal(fs.existsSync(path.join(targetEmpty, '.creator-os.lock')), false);
  assert.equal(fs.readFileSync(path.join(backup.backupDir, 'store.json'), 'utf8'), backupStoreBefore);

  // D. Retention validates candidates with verifyFullInstanceBackup(), ignores corrupt/incomplete candidates,
  //    preserves them for investigation, and preserves at least 1 known-good backup
  const retDir = path.join(txRoot, 'retention-corrupt-test');
  const retValid1 = await createFullInstanceBackup({ dataDir: bkpSrcDir, backupRoot: retDir, retentionCount: 5 });
  await new Promise((r) => setTimeout(r, 15));
  const retValid2 = await createFullInstanceBackup({ dataDir: bkpSrcDir, backupRoot: retDir, retentionCount: 5 });

  // Seed 4 invalid candidates (incomplete, valid-manifest+corrupt-store, valid-manifest+corrupt-media, valid-manifest+missing-media)
  const candIncomplete = path.join(retDir, 'creator-os-backup-9999-incomplete');
  fs.mkdirSync(candIncomplete, { recursive: true });

  const candCorruptStore = path.join(retDir, 'creator-os-backup-9999-corrupt-store');
  fs.cpSync(retValid1.backupDir, candCorruptStore, { recursive: true });
  fs.writeFileSync(path.join(candCorruptStore, 'store.json'), '{corrupted-store', 'utf8');

  const candCorruptMedia = path.join(retDir, 'creator-os-backup-9999-corrupt-media');
  fs.cpSync(retValid1.backupDir, candCorruptMedia, { recursive: true });
  fs.writeFileSync(path.join(candCorruptMedia, 'storage', 'ws_new', 'new-clip.mp4'), Buffer.from('TAMPERED_MEDIA!'));

  const candMissingMedia = path.join(retDir, 'creator-os-backup-9999-missing-media');
  fs.cpSync(retValid1.backupDir, candMissingMedia, { recursive: true });
  fs.unlinkSync(path.join(candMissingMedia, 'storage', 'ws_new', 'new-clip.mp4'));

  // RetentionCount = 1: prunes retValid1 & retValid2, keeps retValid3, preserves all 4 invalid candidates and reports them
  await new Promise((r) => setTimeout(r, 15));
  const retValid3 = await createFullInstanceBackup({ dataDir: bkpSrcDir, backupRoot: retDir, retentionCount: 1 });
  assert.equal(fs.existsSync(retValid3.backupDir), true);
  assert.equal(fs.existsSync(retValid1.backupDir), false);
  assert.equal(fs.existsSync(retValid2.backupDir), false);
  assert.equal(retValid3.invalidCandidates.length, 4);
  for (const invalidDir of [candIncomplete, candCorruptStore, candCorruptMedia, candMissingMedia]) {
    assert.equal(fs.existsSync(invalidDir), true);
  }

  // RetentionCount = 2: invalid candidates do NOT occupy valid retention slots; both retValid3 and retValid4 are kept
  await new Promise((r) => setTimeout(r, 15));
  const retValid4 = await createFullInstanceBackup({ dataDir: bkpSrcDir, backupRoot: retDir, retentionCount: 2 });
  assert.equal(fs.existsSync(retValid3.backupDir), true);
  assert.equal(fs.existsSync(retValid4.backupDir), true);

  // Corrupt source store -> backup fails closed and never prunes existing valid backups
  const corruptSrc = path.join(txRoot, 'corrupt-src');
  fs.mkdirSync(corruptSrc, { recursive: true });
  fs.writeFileSync(path.join(corruptSrc, 'store.json'), '{bad', 'utf8');
  await assert.rejects(
    () => createFullInstanceBackup({ dataDir: corruptSrc, backupRoot: retDir, retentionCount: 1 }),
    /BACKUP_SOURCE_CORRUPT/
  );
  assert.equal(fs.existsSync(retValid3.backupDir), true);
  assert.equal(fs.existsSync(retValid4.backupDir), true);

  // E. Reject symlinked DATA_DIR/storage root (platform-aware on Windows)
  await t.test('rejects symlinked DATA_DIR/storage root during backup', async (subT) => {
    const symDataDir = path.join(txRoot, 'sym-root-data');
    const symOutside = path.join(txRoot, 'sym-root-outside');
    await bootstrapOwnerAccount({
      email: 'sym-root@creator.local',
      password: 'SymRootPassword2026!',
      dataDir: symDataDir,
    });
    fs.rmSync(path.join(symDataDir, 'storage'), { recursive: true, force: true });
    fs.mkdirSync(symOutside, { recursive: true });
    fs.writeFileSync(path.join(symOutside, 'secret.txt'), 'outside', 'utf8');

    const storageLink = path.join(symDataDir, 'storage');
    if (process.platform === 'win32') {
      try {
        fs.symlinkSync(symOutside, storageLink, 'dir');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        assert.equal(code, 'EPERM', `Unexpected Windows symlink error code: ${code}`);
        subT.skip(
          'ENVIRONMENT_BLOCKED: Windows directory symlink creation requires Administrator or Developer Mode (EPERM)'
        );
        return;
      }
    } else {
      fs.symlinkSync(symOutside, storageLink, 'dir');
    }

    await assert.rejects(
      () => createFullInstanceBackup({ dataDir: symDataDir, backupRoot: path.join(txRoot, 'sym-bkp') }),
      /SYMLINK_IN_STORAGE_BLOCKED|STORAGE_BOUNDARY_VIOLATION/
    );
  });

  // F. RESTORE_ROLLBACK_INCOMPLETE: commit fails AND rollback fails -> explicit error with cause, snapshot intact, lock released
  const targetRollbackFail = path.join(txRoot, 'target-rollback-incomplete');
  await seedLiveTarget(targetRollbackFail);
  let capturedErr: unknown = null;
  try {
    await restoreFullInstanceBackup({
      backupDir: backup.backupDir,
      targetDataDir: targetRollbackFail,
      onCommitStep: (step) => {
        if (step === 'store_installed') {
          const snapDirName = fs.readdirSync(targetRollbackFail).find((n) => n.startsWith('.pre-restore-'));
          if (snapDirName) {
            fs.unlinkSync(path.join(targetRollbackFail, snapDirName, 'store.json'));
          }
          throw new Error('INJECTED_COMMIT_FAILURE');
        }
      },
    });
  } catch (err) {
    capturedErr = err;
  }
  assert.ok(capturedErr instanceof Error);
  assert.match(capturedErr.message, /RESTORE_ROLLBACK_INCOMPLETE/);
  assert.match(capturedErr.message, /store:/);
  assert.equal((capturedErr.cause as Error)?.message, 'INJECTED_COMMIT_FAILURE');
  assert.ok(fs.readdirSync(targetRollbackFail).some((n) => n.startsWith('.pre-restore-')));
  assert.equal(fs.existsSync(path.join(targetRollbackFail, '.creator-os.lock')), false);

  // G. Non-regular initialization marker edge cases (regular, missing, symlink, dangling symlink)
  const targetRegularMarker = path.join(txRoot, 'target-regular-marker');
  await seedLiveTarget(targetRegularMarker);
  const resRegular = await restoreFullInstanceBackup({
    backupDir: backup.backupDir,
    targetDataDir: targetRegularMarker,
  });
  assert.equal(resRegular.restored, true);
  assert.equal(fs.lstatSync(path.join(targetRegularMarker, '.store.initialized')).isFile(), true);

  const targetMissingMarker = path.join(txRoot, 'target-missing-marker');
  await seedLiveTarget(targetMissingMarker);
  fs.unlinkSync(path.join(targetMissingMarker, '.store.initialized'));
  const resMissing = await restoreFullInstanceBackup({
    backupDir: backup.backupDir,
    targetDataDir: targetMissingMarker,
  });
  assert.equal(resMissing.restored, true);
  assert.equal(fs.lstatSync(path.join(targetMissingMarker, '.store.initialized')).isFile(), true);

  await t.test('rejects symlink and dangling symlink at .store.initialized before touching live data', async (subT) => {
    const markerOutside = path.join(txRoot, 'marker-outside.txt');
    fs.writeFileSync(markerOutside, 'outside-marker', 'utf8');

    const targetSymMarker = path.join(txRoot, 'target-sym-marker');
    await seedLiveTarget(targetSymMarker);
    const origStoreSym = fs.readFileSync(path.join(targetSymMarker, 'store.json'));
    fs.unlinkSync(path.join(targetSymMarker, '.store.initialized'));

    if (process.platform === 'win32') {
      try {
        fs.symlinkSync(markerOutside, path.join(targetSymMarker, '.store.initialized'));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        assert.equal(code, 'EPERM', `Unexpected Windows symlink error code: ${code}`);
        subT.skip(
          'ENVIRONMENT_BLOCKED: Windows symlink creation requires Administrator or Developer Mode (EPERM)'
        );
        return;
      }
    } else {
      fs.symlinkSync(markerOutside, path.join(targetSymMarker, '.store.initialized'));
    }

    await assert.rejects(
      () => restoreFullInstanceBackup({ backupDir: backup.backupDir, targetDataDir: targetSymMarker }),
      /INVALID_INIT_MARKER/
    );
    assert.deepEqual(fs.readFileSync(path.join(targetSymMarker, 'store.json')), origStoreSym);
    assert.equal(fs.lstatSync(path.join(targetSymMarker, '.store.initialized')).isSymbolicLink(), true);
    assert.equal(fs.readdirSync(targetSymMarker).some((n) => n.startsWith('.pre-restore-')), false);
    assert.equal(fs.existsSync(path.join(targetSymMarker, '.creator-os.lock')), false);

    // Dangling symlink
    const targetDanglingMarker = path.join(txRoot, 'target-dangling-marker');
    await seedLiveTarget(targetDanglingMarker);
    const origStoreDang = fs.readFileSync(path.join(targetDanglingMarker, 'store.json'));
    fs.unlinkSync(path.join(targetDanglingMarker, '.store.initialized'));
    fs.symlinkSync(
      path.join(txRoot, 'does-not-exist-target.txt'),
      path.join(targetDanglingMarker, '.store.initialized')
    );

    await assert.rejects(
      () => restoreFullInstanceBackup({ backupDir: backup.backupDir, targetDataDir: targetDanglingMarker }),
      /INVALID_INIT_MARKER/
    );
    assert.deepEqual(fs.readFileSync(path.join(targetDanglingMarker, 'store.json')), origStoreDang);
    assert.equal(fs.lstatSync(path.join(targetDanglingMarker, '.store.initialized')).isSymbolicLink(), true);
    assert.equal(fs.readdirSync(targetDanglingMarker).some((n) => n.startsWith('.pre-restore-')), false);
    assert.equal(fs.existsSync(path.join(targetDanglingMarker, '.creator-os.lock')), false);
  });
});
