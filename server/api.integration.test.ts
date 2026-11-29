import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// Isolate storage directory BEFORE importing server modules
const tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creator-os-test-'));
process.env.STORAGE_DIR = tempStorageDir;

import { createApiRouter } from './routes/api';
import { resetStateCacheForTests } from './store/repository';

let baseUrl = '';
let server: ReturnType<express.Express['listen']>;

test.before(async () => {
  resetStateCacheForTests();
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempStorageDir, { recursive: true, force: true });
});

async function apiJson(
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

test('full manual vertical slice: auth, workspace isolation, project, upload/download, metadata, ZIP export, and manual confirmation', async () => {
  // 1. Anonymous requests are blocked
  const anon = await apiJson('/auth/me');
  assert.equal(anon.status, 401);

  // 2. Register User A (Live Owner Workspace)
  const regA = await apiJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'alice@studio.example',
      password: 'StrongPassword123!',
      displayName: 'Alice Creator',
      workspaceName: 'Alice Knowledge Studio',
    },
  });
  assert.equal(regA.status, 201);
  const tokenA = regA.json.token as string;
  const wsA = regA.json.workspaces[0].id as string;

  // 3. Register User B and verify strict cross-workspace isolation (403 Forbidden)
  const regB = await apiJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'bob@studio.example',
      password: 'AnotherPassword123!',
      displayName: 'Bob Creator',
      workspaceName: 'Bob Studio',
    },
  });
  assert.equal(regB.status, 201);
  const tokenB = regB.json.token as string;

  const crossRead = await apiJson(`/workspaces/${wsA}/overview`, { token: tokenB });
  assert.equal(crossRead.status, 403);
  assert.equal(crossRead.json.error.code, 'WORKSPACE_FORBIDDEN');

  // 4. Verify Demo workspace isolation
  const demoAuth = await apiJson('/auth/demo', { method: 'POST' });
  assert.equal(demoAuth.status, 200);
  const demoToken = demoAuth.json.token as string;
  const demoWsId = demoAuth.json.workspaces[0].id as string;
  assert.equal(demoAuth.json.workspaces[0].isDemo, true);

  const demoCrossRead = await apiJson(`/workspaces/${wsA}/overview`, { token: demoToken });
  assert.equal(demoCrossRead.status, 403);

  const liveIntoDemo = await apiJson(`/workspaces/${demoWsId}/overview`, { token: tokenA });
  assert.equal(liveIntoDemo.status, 403);

  // 5. Verify Live Analytics is honestly NOT_CONFIGURED (no fabricated KPIs)
  const liveAnalytics = await apiJson(`/workspaces/${wsA}/analytics`, { token: tokenA });
  assert.equal(liveAnalytics.status, 200);
  assert.equal(liveAnalytics.json.status, 'NOT_CONFIGURED');
  assert.equal(liveAnalytics.json.demoData, null);

  // 6. Verify AI Gateway endpoint strictly refuses calls when unconfigured
  const aiCall = await apiJson(`/workspaces/${wsA}/ai/invoke`, {
    method: 'POST',
    token: tokenA,
    body: { task: 'generateScript' },
  });
  assert.equal(aiCall.status, 503);
  assert.equal(aiCall.json.error.code, 'AI_PROVIDER_NOT_CONFIGURED');

  // 7. Create Idea -> Convert to Project -> Add Source & Claim -> Save Script Revision
  const ideaRes = await apiJson(`/workspaces/${wsA}/ideas`, {
    method: 'POST',
    token: tokenA,
    body: {
      title: 'Why airplane windows are rounded instead of square',
      premise: 'Square corners concentrated metal fatigue stress in early pressurized jets.',
      category: 'Aerospace',
      priority: 'HIGH',
    },
  });
  assert.equal(ideaRes.status, 201);
  const ideaId = ideaRes.json.idea.id as string;

  const convertRes = await apiJson(`/workspaces/${wsA}/ideas/${ideaId}/convert`, {
    method: 'POST',
    token: tokenA,
  });
  assert.equal(convertRes.status, 201);
  const projectId = convertRes.json.project.id as string;

  // Claim marked VERIFIED without source must fail
  const badClaim = await apiJson(`/workspaces/${wsA}/projects/${projectId}/claims`, {
    method: 'POST',
    token: tokenA,
    body: {
      statement: 'Unverified claim attempting verified status',
      verificationStatus: 'VERIFIED',
      sourceIds: [],
    },
  });
  assert.equal(badClaim.status, 400);
  assert.equal(badClaim.json.error.code, 'CLAIM_SOURCE_REQUIRED');

  const srcRes = await apiJson(`/workspaces/${wsA}/projects/${projectId}/sources`, {
    method: 'POST',
    token: tokenA,
    body: {
      title: 'FAA Metal Fatigue Engineering Report',
      url: 'https://www.faa.gov/example-report',
      publisher: 'FAA',
      sourceType: 'OFFICIAL_DOCS',
      extractedNotes: 'Rounded corners distribute cabin pressurization stress evenly.',
    },
  });
  assert.equal(srcRes.status, 201);
  const sourceId = srcRes.json.source.id as string;

  const goodClaim = await apiJson(`/workspaces/${wsA}/projects/${projectId}/claims`, {
    method: 'POST',
    token: tokenA,
    body: {
      statement: 'Rounded airplane window corners reduce stress concentration from cabin pressurization cycles.',
      verificationStatus: 'VERIFIED',
      sourceIds: [sourceId],
    },
  });
  assert.equal(goodClaim.status, 201);

  // 8. Manual video upload into Private Asset Library & authorized signed download
  const validMp4Header = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
  ]);
  const form = new FormData();
  form.append('file', new Blob([validMp4Header], { type: 'video/mp4' }), 'airplane_windows_master.mp4');
  form.append('projectId', projectId);
  form.append('assetType', 'MASTER_VIDEO');
  form.append('platformTarget', 'youtube');

  const uploadRes = await fetch(`${baseUrl}/workspaces/${wsA}/assets/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: form,
  });
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  const assetId = uploadJson.asset.id as string;
  assert.equal(uploadJson.asset.detectedMimeType, 'video/mp4');

  // Signed access URL works and returns exact unmodified bytes
  const accessUrlRes = await apiJson(`/workspaces/${wsA}/assets/${assetId}/access-url`, { token: tokenA });
  assert.equal(accessUrlRes.status, 200);
  const streamRes = await fetch(`${baseUrl.replace('/api/v1', '')}${accessUrlRes.json.url}`);
  assert.equal(streamRes.status, 200);
  const downloadedBytes = Buffer.from(await streamRes.arrayBuffer());
  assert.deepEqual(downloadedBytes, validMp4Header);

  // 9. Platform Metadata Variant: Manual save + AI mode rejection preserving manual data
  const saveYt = await apiJson(`/workspaces/${wsA}/projects/${projectId}/variants/youtube`, {
    method: 'PATCH',
    token: tokenA,
    body: {
      manual: {
        title: 'Why Airplane Windows Are Always Rounded',
        captionDescription: 'Manual engineering explanation of fuselage stress.',
        hashtags: ['#aerospace', '#shorts'],
        keywordsTags: ['aviation', 'engineering'],
        categoryOrAudience: 'Education',
        ctaText: 'Which aviation design detail should we explain next?',
        pinnedCommentDraft: 'Source: FAA Metal Fatigue Report.',
        coverAssetId: null,
        coverAltText: '',
        visibility: 'PUBLIC',
        madeForKids: false,
        extraOptions: {},
      },
    },
  });
  assert.equal(saveYt.status, 200);
  const ytVariantId = saveYt.json.variant.id as string;

  const tryAiMode = await apiJson(`/workspaces/${wsA}/projects/${projectId}/variants/youtube`, {
    method: 'PATCH',
    token: tokenA,
    body: { authoringMode: 'AI_ASSISTED' },
  });
  assert.equal(tryAiMode.status, 409);
  assert.equal(tryAiMode.json.error.code, 'AI_PROVIDER_NOT_CONFIGURED');

  // 10. Publishing Center: Official API blocked; Manual Upload ZIP export + User-Provided Confirmation
  const tryOfficialApi = await apiJson(`/workspaces/${wsA}/publishing`, {
    method: 'POST',
    token: tokenA,
    body: {
      projectId,
      platform: 'youtube',
      deliveryMode: 'OFFICIAL_API',
    },
  });
  assert.equal(tryOfficialApi.status, 409);
  assert.equal(tryOfficialApi.json.error.code, 'OFFICIAL_API_LOCKED');

  const pubJobRes = await apiJson(`/workspaces/${wsA}/publishing`, {
    method: 'POST',
    token: tokenA,
    body: {
      projectId,
      platform: 'youtube',
      deliveryMode: 'MANUAL_UPLOAD',
      assetId,
      variantId: ytVariantId,
      plannedDate: '2026-12-02T15:00:00.000Z',
    },
  });
  assert.equal(pubJobRes.status, 201);
  const jobId = pubJobRes.json.job.id as string;

  const readyRes = await apiJson(`/workspaces/${wsA}/publishing/${jobId}`, {
    method: 'PATCH',
    token: tokenA,
    body: { status: 'READY_FOR_MANUAL_UPLOAD' },
  });
  assert.equal(readyRes.status, 200);

  // Download ZIP handoff package and confirm valid PKZIP header
  const zipRes = await fetch(`${baseUrl}/workspaces/${wsA}/publishing/${jobId}/package`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(zipRes.status, 200);
  assert.match(zipRes.headers.get('content-type') || '', /application\/zip/);
  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  assert.equal(zipBuf[0], 0x50); // 'P'
  assert.equal(zipBuf[1], 0x4b); // 'K'
  assert.ok(zipBuf.length > 200);

  // Confirm Manual Publication (user-provided provenance)
  const confirmRes = await apiJson(`/workspaces/${wsA}/publishing/${jobId}/confirm-manual`, {
    method: 'POST',
    token: tokenA,
    body: {
      userProvidedPublicUrl: 'https://youtube.com/shorts/manual_upload_xyz',
      userProvidedPublishedAt: '2026-12-02T15:12:00Z',
      confirmationNotes: 'Uploaded directly in YouTube Studio.',
    },
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.json.job.status, 'MANUALLY_PUBLISHED');
  assert.equal(confirmRes.json.job.publicationMethod, 'MANUAL');
  assert.equal(confirmRes.json.job.confirmationProvenance, 'USER_PROVIDED');
});
