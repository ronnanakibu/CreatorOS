import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// Isolate storage directory BEFORE importing server modules
const tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creator-os-v22-test-'));
process.env.STORAGE_DIR = tempStorageDir;
process.env.TOKEN_ENCRYPTION_KEY = 'test-master-encryption-key-for-v22-suite-32bytes';

import { decryptSecretToken, encryptSecretToken } from './auth/crypto';
import { checkQuotaLimit, defaultWorkspaceQuotas, hasWorkspacePermission } from './auth/rbac';
import { createApiRouter } from './routes/api';
import { createOAuthCallbackRouter } from './routes/v22Routes';
import { normalizeAIMetadataSuggestion } from './services/aiBoundary';
import {
  buildDeterministicIntelligence,
  parseManualAnalyticsImport,
  summarizeAnalyticsSnapshots,
} from './services/analyticsService';
import {
  createBackgroundJobRecord,
  enqueueIdempotentJob,
  recoverInterruptedJobs,
  transitionJobFailure,
} from './services/jobQueue';
import type { HttpResponseLike, HttpTransport } from './services/socialAdapters';
import { drainDueBackgroundJobs } from './services/workerEngine';
import {
  createStoreBackup,
  migrateStateToLatest,
  restoreStoreFromBackup,
} from './store/migration';
import { getStorePath, loadState, resetStateCacheForTests } from './store/repository';
import { createPlayableDemoMp4Fixture } from './store/demoMp4Fixture';

// ============================================================================
// 1. UNIT TESTS: CRYPTO, RBAC, MIGRATION, JOBS, ANALYTICS & INTELLIGENCE
// ============================================================================

test('AES-256-GCM token encryption round-trip and tamper resistance', () => {
  const secret = 'ya29.a0AfB_test_oauth_access_token_secret_value';
  const envelope = encryptSecretToken(secret);
  assert.equal(envelope.algorithm, 'aes-256-gcm');
  assert.notEqual(envelope.ciphertext, secret);
  assert.equal(decryptSecretToken(envelope), secret);

  const tampered = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -2) + 'AA' };
  assert.throws(() => decryptSecretToken(tampered));
});

test('5-role RBAC permission matrix and quota enforcement', () => {
  assert.equal(hasWorkspacePermission('OWNER', 'workspace:delete'), true);
  assert.equal(hasWorkspacePermission('ADMIN', 'workspace:delete'), false);
  assert.equal(hasWorkspacePermission('ADMIN', 'members:manage'), true);
  assert.equal(hasWorkspacePermission('EDITOR', 'content:write'), true);
  assert.equal(hasWorkspacePermission('EDITOR', 'members:manage'), false);
  assert.equal(hasWorkspacePermission('ANALYST', 'analytics:import'), true);
  assert.equal(hasWorkspacePermission('ANALYST', 'content:write'), false);
  assert.equal(hasWorkspacePermission('VIEWER', 'workspace:read'), true);
  assert.equal(hasWorkspacePermission('VIEWER', 'content:write'), false);
  assert.equal(hasWorkspacePermission('VIEWER', 'publishing:execute'), false);

  const quotas = defaultWorkspaceQuotas();
  const usage = {
    seatsUsed: quotas.maxSeats,
    storageBytesUsed: 0,
    connectedAccountsUsed: 0,
    monthlyPublishesUsed: 0,
    monthlyAiRequestsUsed: 0,
  };
  assert.equal(checkQuotaLimit(quotas, usage, 'seats', 1).allowed, false);
  assert.equal(checkQuotaLimit(quotas, usage, 'publishes', 1).allowed, true);
});

test('Idempotent v1 -> v2 schema migration, quarantine, backup and restore', () => {
  const migrationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creator-os-mig-'));
  try {
    const fakeStorePath = path.join(migrationDir, 'store.json');
    const v1State = {
      schemaVersion: 1,
      users: [{ id: 'u1', email: 'owner@test.dev', displayName: 'Owner', passwordHash: 'h', passwordSalt: 's', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
      workspaces: [
        {
          id: 'ws1',
          name: 'Legacy Studio',
          timezone: 'UTC',
          language: 'en',
          isDemo: false,
          onboardingCompleted: true,
          defaults: {
            contentAssistanceMode: 'MANUAL',
            metadataAuthoringMode: 'MANUAL',
            mediaIntakeMode: 'MANUAL_UPLOAD',
            publishingDeliveryMode: 'MANUAL_UPLOAD',
          },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          createdBy: 'u1',
        },
        { bad: 'malformed-workspace-missing-id' },
      ],
      members: [{ workspaceId: 'ws1', userId: 'u1', role: 'MEMBER', joinedAt: '2026-01-01T00:00:00.000Z' }],
      projects: [],
    };
    fs.writeFileSync(fakeStorePath, JSON.stringify(v1State, null, 2));

    const firstPass = migrateStateToLatest(v1State, { storePath: fakeStorePath });
    assert.ok(firstPass.report);
    assert.equal(firstPass.state.schemaVersion, 3);
    assert.equal(firstPass.state.members[0].role, 'EDITOR');
    assert.equal(firstPass.state.workspaces.length, 1);
    assert.equal(firstPass.state.quarantinedRecords.length, 1);
    assert.ok(firstPass.report?.backupPath && fs.existsSync(firstPass.report.backupPath));

    // Re-running migration on latest state is strictly idempotent
    const secondPass = migrateStateToLatest(
      firstPass.state as unknown as Record<string, unknown>,
      { storePath: fakeStorePath }
    );
    assert.equal(secondPass.report, null);
    assert.equal(secondPass.state.schemaVersion, 3);

    // Backup & restore drill
    fs.writeFileSync(fakeStorePath, JSON.stringify(firstPass.state, null, 2));
    const snap = createStoreBackup(fakeStorePath, 'drill');
    assert.ok(snap);
    const restoreRes = restoreStoreFromBackup(fakeStorePath, path.basename(snap!));
    assert.equal(restoreRes.restored, true);
  } finally {
    fs.rmSync(migrationDir, { recursive: true, force: true });
  }
});

test('Durable job queue: idempotency, backoff + dead-letter, and restart recovery', () => {
  const job1 = createBackgroundJobRecord({
    workspaceId: 'ws_1',
    type: 'OFFICIAL_PUBLISH',
    platform: 'youtube',
    entityId: 'pub_1',
    idempotencyKey: 'pub:pub_1:v1',
    maxAttempts: 2,
    createdBy: 'usr_1',
  });
  const first = enqueueIdempotentJob([], job1);
  assert.equal(first.deduplicated, false);

  const dup = enqueueIdempotentJob([first.job], { ...job1, id: 'bgj_other' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.job.id, first.job.id);

  const retry1 = transitionJobFailure(first.job, 'TRANSIENT_503', 'Service unavailable', true);
  assert.equal(retry1.status, 'RETRY_SCHEDULED');
  assert.equal(retry1.attempts, 1);

  const dead = transitionJobFailure(retry1, 'TRANSIENT_503', 'Service unavailable again', true);
  assert.equal(dead.status, 'DEAD_LETTER');
  assert.equal(dead.attempts, 2);

  // Restart recovery moves RUNNING jobs back to RETRY_SCHEDULED
  const runningJob = { ...job1, id: 'bgj_run', status: 'RUNNING' as const };
  const recovered = recoverInterruptedJobs([runningJob]);
  assert.equal(recovered.recoveredCount, 1);
  assert.equal(recovered.jobs[0].status, 'RETRY_SCHEDULED');
});

test('Dual raw + normalized analytics, CSV MANUAL_IMPORT provenance, and deterministic intelligence', () => {
  const csv = `platform,date,title,views,likes,comments,shares,saves
youtube,2026-11-18,Why Bridges Resonate,10000,500,50,100,
instagram,2026-11-19,Why Bridges Resonate,5000,300,25,,125`;

  const snapshots = parseManualAnalyticsImport({
    workspaceId: 'ws_1',
    format: 'csv',
    content: csv,
    sourceLabel: 'Studio CSV',
  });
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].provenance, 'MANUAL_IMPORT');
  assert.equal(snapshots[0].metrics.saves, null); // null preserved, never zeroed!
  assert.equal(snapshots[1].metrics.shares, null);

  const allInteractions = summarizeAnalyticsSnapshots(snapshots, 'ALL_INTERACTIONS_PER_VIEW', 'all');
  assert.equal(allInteractions.totalViews, 15000);
  // (500+300 + 50+25 + 100 + 125) / 15000 * 100 = 1100 / 15000 * 100 = 7.33%
  assert.equal(allInteractions.engagementRatePct, 7.33);

  const likesCommentsOnly = summarizeAnalyticsSnapshots(snapshots, 'LIKES_COMMENTS_PER_VIEW', 'all');
  // (800 + 75) / 15000 * 100 = 5.83%
  assert.equal(likesCommentsOnly.engagementRatePct, 5.83);

  const recs = buildDeterministicIntelligence({
    projects: [],
    claims: [],
    scripts: [],
    publishJobs: [],
    snapshots,
    comments: [],
  });
  assert.ok(recs.some((r) => r.id === 'intel_top_observed_post' && r.basis === 'DETERMINISTIC_RULES'));

  // AI suggestion normalization never mutates manual baseline
  const manual = {
    title: 'Manual Title',
    captionDescription: 'Manual Caption',
    hashtags: ['#manual'],
    keywordsTags: ['manual'],
    categoryOrAudience: 'Education',
    ctaText: 'Manual CTA',
    pinnedCommentDraft: '',
    coverAssetId: null,
    coverAltText: '',
    visibility: 'PRIVATE' as const,
    madeForKids: false,
    extraOptions: {},
  };
  const suggestion = normalizeAIMetadataSuggestion('youtube', { title: 'AI Proposed Title' }, manual);
  assert.equal(suggestion.title, 'AI Proposed Title');
  assert.equal(manual.title, 'Manual Title');
});

// ============================================================================
// 2. INTEGRATION & OFFICIAL PLATFORM API CONTRACT TESTS (MOCK HTTP TRANSPORT)
// ============================================================================

let baseUrl = '';
let originUrl = '';
let server: ReturnType<express.Express['listen']>;

// Track outgoing official API calls inside tests via injectable HttpTransport
const outboundCalls: Array<{ url: string; method: string }> = [];
let mockFailNextInstagramPublish = false;

const mockHttpTransport: HttpTransport = async (url, init) => {
  const method = (init?.method || 'GET').toUpperCase();
  outboundCalls.push({ url, method });

  const jsonRes = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponseLike => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    text: async () => JSON.stringify(body),
    json: async () => body,
  });

  // YouTube OAuth + Channel + Resumable Publish
  if (url.includes('oauth2.googleapis.com/token')) {
    return jsonRes(200, {
      access_token: 'yt_secret_access_token_xyz',
      refresh_token: 'yt_secret_refresh_token_abc',
      expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
    });
  }
  if (url.includes('googleapis.com/youtube/v3/channels')) {
    return jsonRes(200, {
      items: [{ id: 'UC_TEST_123', snippet: { title: 'Explained Lab', customUrl: '@explainedlab' } }],
    });
  }
  if (url.includes('upload/youtube/v3/videos') && method === 'POST') {
    return jsonRes(200, {}, { location: 'https://upload.googleapis.com/resumable/yt_session_1' });
  }
  if (url.includes('upload.googleapis.com/resumable/yt_session_1') && method === 'PUT') {
    return jsonRes(200, { id: 'yt_short_999' });
  }
  if (url.includes('googleapis.com/youtube/v3/videos?part=status')) {
    return jsonRes(200, {
      items: [{ id: 'yt_short_999', status: { uploadStatus: 'processed' } }],
    });
  }
  if (url.includes('oauth2.googleapis.com/revoke')) {
    return jsonRes(200, {});
  }

  // Meta / Instagram OAuth + Professional Account + Container Publish
  if (url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) {
    return jsonRes(200, { access_token: 'ig_secret_access_token_xyz', expires_in: 5184000 });
  }
  if (url.includes('graph.facebook.com') && url.includes('/me/accounts')) {
    return jsonRes(200, {
      data: [{ id: 'fb_page_1', instagram_business_account: { id: 'ig_biz_1', username: 'explained.ig', name: 'Explained IG', account_type: 'BUSINESS' } }],
    });
  }
  if (url.includes('graph.facebook.com') && url.includes('/me/permissions')) {
    return jsonRes(200, {
      data: [
        { permission: 'instagram_basic', status: 'granted' },
        { permission: 'instagram_content_publish', status: 'granted' },
        { permission: 'pages_show_list', status: 'granted' },
      ],
    });
  }
  if (url.includes('graph.facebook.com') && url.includes('/ig_biz_1/media') && !url.includes('media_publish')) {
    if (mockFailNextInstagramPublish) {
      mockFailNextInstagramPublish = false;
      return jsonRes(500, { error: { message: 'Instagram container creation failed upstream' } });
    }
    return jsonRes(200, { id: 'ig_container_777' });
  }
  if (url.includes('graph.facebook.com') && url.includes('ig_container_777?fields=status_code')) {
    return jsonRes(200, { status_code: 'FINISHED' });
  }
  if (url.includes('graph.facebook.com') && url.includes('/ig_biz_1/media_publish')) {
    return jsonRes(200, { id: 'ig_reel_888' });
  }

  // TikTok OAuth + User Info + Creator Info + Direct Post
  if (url.includes('open.tiktokapis.com/v2/oauth/token/')) {
    return jsonRes(200, {
      access_token: 'tt_secret_access_token_xyz',
      refresh_token: 'tt_secret_refresh_token_abc',
      expires_in: 86400,
      scope: 'user.info.basic,video.publish',
    });
  }
  if (url.includes('open.tiktokapis.com/v2/user/info/')) {
    return jsonRes(200, {
      data: { user: { open_id: 'tt_open_1', display_name: 'Explained TikTok', username: 'explainedtt' } },
    });
  }
  if (url.includes('open.tiktokapis.com/v2/post/publish/creator_info/query/')) {
    return jsonRes(200, {
      data: {
        privacy_level_options: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'],
        max_video_post_duration_sec: 180,
      },
    });
  }
  if (url.includes('open.tiktokapis.com/v2/post/publish/video/init/')) {
    return jsonRes(200, {
      data: {
        publish_id: 'tt_pub_555',
        upload_url: 'https://open-upload.tiktokapis.com/chunk/tt_pub_555',
      },
    });
  }
  if (url.includes('open-upload.tiktokapis.com/chunk/tt_pub_555') && method === 'PUT') {
    return jsonRes(201, {});
  }
  if (url.includes('open.tiktokapis.com/v2/post/publish/status/fetch/')) {
    return jsonRes(200, {
      data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['tt_post_555'] },
    });
  }

  return jsonRes(404, { error: `Unmocked URL: ${url}` });
};

test.before(async () => {
  // Configure test OAuth client credentials in process.env ONLY for this test process
  process.env.YOUTUBE_CLIENT_ID = 'yt_client_id_test';
  process.env.YOUTUBE_CLIENT_SECRET = 'yt_client_secret_test';
  process.env.META_APP_ID = 'meta_app_id_test';
  process.env.META_APP_SECRET = 'meta_app_secret_test';
  process.env.TIKTOK_CLIENT_KEY = 'tt_client_key_test';
  process.env.TIKTOK_CLIENT_SECRET = 'tt_client_secret_test';
  process.env.TIKTOK_APP_AUDITED = 'false';

  resetStateCacheForTests();
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRouter({ httpTransport: mockHttpTransport }));
  app.use(createOAuthCallbackRouter({ httpTransport: mockHttpTransport }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      originUrl = `http://127.0.0.1:${addr.port}`;
      baseUrl = `${originUrl}/api/v1`;
      process.env.APP_URL = originUrl;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempStorageDir, { recursive: true, force: true });
});

function extractCookiePair(setCookieHeader: string, cookieName: string): string {
  const regex = new RegExp(`${cookieName}=([^;]+)`);
  const match = setCookieHeader.match(regex);
  return match ? `${cookieName}=${match[1]}` : '';
}

async function cookieRequest(
  endpoint: string,
  options: {
    method?: string;
    cookie?: string;
    csrfToken?: string;
    body?: unknown;
    extraHeaders?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = { ...options.extraHeaders };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.csrfToken) headers['X-CSRF-Token'] = options.csrfToken;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie') || '';
  const json = await res.json().catch(() => null);
  return { status: res.status, json, setCookie };
}

test('End-to-end v2.2/v2.3 production flows: durable cookie session across restart, CSRF, 5-role RBAC, encrypted OAuth, official publishing & isolation', async () => {
  // 1. Register Owner -> receives HttpOnly session cookie + CSRF token
  const regOwner = await cookieRequest('/auth/register', {
    method: 'POST',
    body: {
      email: 'v22owner@studio.dev',
      displayName: 'V22 Owner',
      password: 'StrongPassword#2026',
      workspaceName: 'V22 Prod Studio',
    },
  });
  assert.equal(regOwner.status, 201);
  assert.ok(regOwner.setCookie.includes('creator_os_session='));
  assert.ok(regOwner.setCookie.includes('HttpOnly'));
  const ownerCookie = extractCookiePair(regOwner.setCookie, 'creator_os_session');
  const ownerCsrf = regOwner.json.csrfToken as string;
  assert.ok(ownerCsrf && ownerCsrf.length >= 32);
  const wsId = regOwner.json.workspaces[0].id as string;

  // 2. Simulate full server restart by clearing in-memory cache -> cookie session MUST survive!
  resetStateCacheForTests();
  const meAfterRestart = await cookieRequest('/auth/me', { cookie: ownerCookie });
  assert.equal(meAfterRestart.status, 200);
  assert.equal(meAfterRestart.json.user.email, 'v22owner@studio.dev');

  // 3. CSRF protection rejects cookie mutation without valid X-CSRF-Token (even with X-Requested-With)
  const csrfBlocked = await cookieRequest(`/workspaces/${wsId}/ideas`, {
    method: 'POST',
    cookie: ownerCookie,
    extraHeaders: { 'X-Requested-With': 'CreatorOS-Web' },
    body: { title: 'CSRF Attempt' },
  });
  assert.equal(csrfBlocked.status, 403);
  assert.equal(csrfBlocked.json.error.code, 'CSRF_VERIFICATION_FAILED');

  // 4. Register second user & invite them as VIEWER -> recipient explicitly accepts token -> verify VIEWER cannot mutate workspace
  const regViewer = await cookieRequest('/auth/register', {
    method: 'POST',
    body: {
      email: 'viewer@studio.dev',
      displayName: 'Studio Viewer',
      password: 'StrongPassword#2026',
      workspaceName: 'Viewer Personal',
    },
  });
  const viewerCookie = extractCookiePair(regViewer.setCookie, 'creator_os_session');
  const viewerCsrf = regViewer.json.csrfToken as string;

  const inv = await cookieRequest(`/workspaces/${wsId}/invitations`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { email: 'viewer@studio.dev', role: 'VIEWER' },
  });
  assert.equal(inv.status, 201);
  assert.equal(inv.json.invitation.status, 'PENDING');
  assert.ok(inv.json.inviteToken);

  const acceptInv = await cookieRequest('/invitations/accept', {
    method: 'POST',
    cookie: viewerCookie,
    csrfToken: viewerCsrf,
    body: { token: inv.json.inviteToken },
  });
  assert.equal(acceptInv.status, 200);
  assert.equal(acceptInv.json.membership.role, 'VIEWER');

  const viewerBlocked = await cookieRequest(`/workspaces/${wsId}/projects`, {
    method: 'POST',
    cookie: viewerCookie,
    csrfToken: viewerCsrf,
    body: { title: 'Viewer Cannot Create' },
  });
  assert.equal(viewerBlocked.status, 403);
  assert.equal(viewerBlocked.json.error.code, 'INSUFFICIENT_ROLE_PERMISSION');

  // 5. Create Project & Upload real MP4 magic bytes for Official API publishing contract tests
  const projRes = await cookieRequest(`/workspaces/${wsId}/projects`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { title: 'Why Submarines Implode', category: 'Physics' },
  });
  assert.equal(projRes.status, 201);
  const projectId = projRes.json.project.id as string;

  const mp4Bytes = createPlayableDemoMp4Fixture();
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(mp4Bytes)], { type: 'video/mp4' }), 'submarines_master.mp4');
  fd.append('assetType', 'MASTER_VIDEO');
  fd.append('projectId', projectId);
  const uploadRes = await fetch(`${baseUrl}/workspaces/${wsId}/assets/upload`, {
    method: 'POST',
    headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf },
    body: fd,
  });
  const uploadJson = (await uploadRes.json()) as { asset?: { id: string }; error?: unknown };
  assert.equal(uploadRes.status, 201, JSON.stringify(uploadJson));
  const assetId = uploadJson.asset!.id;

  // 6. Connect YouTube, Instagram Professional, and TikTok via OAuth URL + Callback
  for (const platform of ['youtube', 'instagram', 'tiktok'] as const) {
    const oauthInit = await cookieRequest(`/workspaces/${wsId}/integrations/${platform}/oauth/url`, {
      cookie: ownerCookie,
    });
    assert.equal(oauthInit.status, 200);
    const parsedUrl = new URL(oauthInit.json.url);
    const state = parsedUrl.searchParams.get('state');
    assert.ok(state);

    // Complete callback (authenticated with initiating user's session cookie)
    const cbRes = await fetch(`${originUrl}/auth/callback/${platform}?code=auth_code_123&state=${state}`, {
      headers: { Cookie: ownerCookie },
    });
    assert.equal(cbRes.status, 200);
    const html = await cbRes.text();
    assert.ok(html.includes('OAUTH_AUTH_SUCCESS'));

    // Replaying the same OAuth state MUST fail
    const replayRes = await fetch(`${originUrl}/auth/callback/${platform}?code=auth_code_123&state=${state}`, {
      headers: { Cookie: ownerCookie },
    });
    assert.equal(replayRes.status, 400);
  }

  // 7. Verify NO plaintext OAuth tokens exist on disk in store.json!
  const rawStoreText = fs.readFileSync(getStorePath(), 'utf8');
  assert.equal(rawStoreText.includes('yt_secret_access_token_xyz'), false);
  assert.equal(rawStoreText.includes('ig_secret_access_token_xyz'), false);
  assert.equal(rawStoreText.includes('tt_secret_access_token_xyz'), false);

  // 8. Official API Publishing Contract Tests (Async 202 + Worker Drain) & Per-Platform Failure Isolation
  // Approve platform metadata variants first (PUBLISH-02 strict preflight)
  for (const platform of ['youtube', 'instagram', 'tiktok'] as const) {
    const approveRes = await cookieRequest(`/workspaces/${wsId}/projects/${projectId}/variants/${platform}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      csrfToken: ownerCsrf,
      body: {
        manual: {
          title: 'Why Submarines Implode',
          captionDescription: 'Hull pressure physics explained in 45 seconds.',
          hashtags: ['#physics', '#engineering'],
        },
        approvalState: 'APPROVED',
      },
    });
    assert.equal(approveRes.status, 200);
  }

  const ytJob = await cookieRequest(`/workspaces/${wsId}/publishing`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { projectId, platform: 'youtube', assetId },
  });
  const igJob = await cookieRequest(`/workspaces/${wsId}/publishing`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { projectId, platform: 'instagram', assetId },
  });
  const ttJob = await cookieRequest(`/workspaces/${wsId}/publishing`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { projectId, platform: 'tiktok', assetId },
  });

  // 8a. TikTok unaudited app MUST block PUBLIC_TO_EVERYONE and enqueue+complete SELF_ONLY
  const ttBlocked = await cookieRequest(`/workspaces/${wsId}/publishing/${ttJob.json.job.id}/execute-official`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { userConfirmedLivePublish: true, tiktokPrivacyLevel: 'PUBLIC_TO_EVERYONE', idempotencyKey: 'tt-pub-1' },
  });
  assert.equal(ttBlocked.status, 403);
  assert.equal(ttBlocked.json.error.code, 'TIKTOK_AUDIT_REQUIRED');

  const ttOk = await cookieRequest(`/workspaces/${wsId}/publishing/${ttJob.json.job.id}/execute-official`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { userConfirmedLivePublish: true, tiktokPrivacyLevel: 'SELF_ONLY', idempotencyKey: 'tt-self-1' },
  });
  assert.equal(ttOk.status, 202);
  await drainDueBackgroundJobs({ transport: mockHttpTransport });
  const ttAfter = loadState().publishJobs.find((j) => j.id === ttJob.json.job.id);
  assert.equal(ttAfter?.status, 'PUBLISHED_API');

  // 8b. Instagram upstream error fails ONLY Instagram; YouTube still succeeds independently!
  mockFailNextInstagramPublish = true;
  const igEnqueue = await cookieRequest(`/workspaces/${wsId}/publishing/${igJob.json.job.id}/execute-official`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { userConfirmedLivePublish: true, idempotencyKey: 'ig-fail-1' },
  });
  assert.equal(igEnqueue.status, 202);

  const ytEnqueue = await cookieRequest(`/workspaces/${wsId}/publishing/${ytJob.json.job.id}/execute-official`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { userConfirmedLivePublish: true, idempotencyKey: 'yt-ok-1' },
  });
  assert.equal(ytEnqueue.status, 202);

  await drainDueBackgroundJobs({ transport: mockHttpTransport });
  const stateAfterBatch = loadState();
  const igAfter = stateAfterBatch.publishJobs.find((j) => j.id === igJob.json.job.id);
  const igBg = stateAfterBatch.backgroundJobs.find((b) => b.entityId === igJob.json.job.id);
  const ytAfter = stateAfterBatch.publishJobs.find((j) => j.id === ytJob.json.job.id);
  assert.equal(igBg?.status, 'RETRY_SCHEDULED');
  assert.ok(igAfter?.providerErrorMessage);
  assert.equal(ytAfter?.status, 'PUBLISHED_API');
  assert.equal(ytAfter?.providerMediaId, 'yt_short_999');

  // Duplicate idempotency key deduplicates without re-uploading
  const ytDup = await cookieRequest(`/workspaces/${wsId}/publishing/${ytJob.json.job.id}/execute-official`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { userConfirmedLivePublish: true, idempotencyKey: 'yt-ok-1' },
  });
  assert.equal(ytDup.status, 200);
  assert.equal(ytDup.json.deduplicated, true);

  // 9. Analytics CSV import & Intelligence endpoint
  const importRes = await cookieRequest(`/workspaces/${wsId}/analytics/import`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: {
      format: 'csv',
      sourceLabel: 'Studio CSV',
      content: 'platform,date,title,views,likes,comments\nyoutube,2026-11-20,Submarines,12000,800,45\ntiktok,2026-11-21,Submarines,19000,1500,88',
    },
  });
  assert.equal(importRes.status, 201);
  assert.equal(importRes.json.importedCount, 2);

  const intelRes = await cookieRequest(`/workspaces/${wsId}/intelligence`, { cookie: ownerCookie });
  assert.equal(intelRes.status, 200);
  assert.ok(intelRes.json.recommendations.length >= 1);

  // 10. Comments: TikTok comment reply returns explicit 501 CAPABILITY_UNSUPPORTED
  const db = loadState();
  const nowIso = new Date().toISOString();
  db.comments.push({
    id: 'cmt_tt_test',
    workspaceId: wsId,
    platform: 'tiktok',
    projectId,
    externalPostId: 'ext_post_tt_1',
    sourceCommentId: 'ext_tt_1',
    authorDisplay: '@viewer_tt',
    content: 'How thick is the hull?',
    publishedAt: nowIso,
    likes: 4,
    replyCount: 0,
    permalink: null,
    sentiment: 'QUESTION',
    status: 'UNANSWERED',
    replyDraft: '',
    repliedAt: null,
    provenance: 'DEMO_STATIC',
    syncedAt: nowIso,
  });
  const ttReply = await cookieRequest(`/workspaces/${wsId}/comments/cmt_tt_test/reply`, {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
    body: { replyText: 'About 5 inches of titanium.', userConfirmedReply: true },
  });
  assert.equal(ttReply.status, 501);
  assert.equal(ttReply.json.error.code, 'CAPABILITY_UNSUPPORTED');

  // 11. Disconnect YouTube & Logout revokes cookie session
  const discYt = await cookieRequest(`/workspaces/${wsId}/integrations/youtube`, {
    method: 'DELETE',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
  });
  assert.equal(discYt.status, 200);
  assert.equal(discYt.json.revokedRemotely, true);

  const logoutRes = await cookieRequest('/auth/logout', {
    method: 'POST',
    cookie: ownerCookie,
    csrfToken: ownerCsrf,
  });
  assert.equal(logoutRes.status, 200);
  const meAfterLogout = await cookieRequest('/auth/me', { cookie: ownerCookie });
  assert.equal(meAfterLogout.status, 401);
});
