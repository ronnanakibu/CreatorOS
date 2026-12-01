import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creator-os-step5-test-'));
process.env.STORAGE_DIR = tempStorageDir;

import { createApiRouter } from '../routes/api';
import { loadState, resetStateCacheForTests } from '../store/repository';
import { createPlayableDemoMp4Fixture } from '../store/demoMp4Fixture';
import { mapRetentionToActs, parseRetentionCurveInput } from './retentionMapper';
import { getOrGenerateDailyCompanionPlan } from './companionService';
import type { ContentProject, ScriptVersion } from '../../shared/domain';

let baseUrl = '';
let server: ReturnType<express.Express['listen']>;

test.before(async () => {
  process.env.STORAGE_DIR = tempStorageDir;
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
  resetStateCacheForTests();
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

test('parseRetentionCurveInput parses CSV mm:ss timestamps and JSON points', () => {
  const csvPts = parseRetentionCurveInput(
    'csv',
    'timestamp,retentionPct\n0:00,100%\n0:12,82\n0:30,54\n0:48,49'
  );
  assert.equal(csvPts.length, 4);
  assert.deepEqual(csvPts[1], { sec: 12, retentionPct: 82 });
  assert.deepEqual(csvPts[3], { sec: 48, retentionPct: 49 });

  const jsonPts = parseRetentionCurveInput(
    'json',
    JSON.stringify([
      { sec: 20, retentionPct: 60 },
      { sec: 0, retentionPct: 99 },
      { sec: 40, retentionPct: 45 },
    ])
  );
  assert.equal(jsonPts.length, 3);
  assert.equal(jsonPts[0].sec, 0);
  assert.equal(jsonPts[2].sec, 40);
});

test('mapRetentionToActs maps retention drop-off across Hook, Konflik, Reveal, Payoff', () => {
  const project: ContentProject = {
    id: 'proj_ret_1',
    workspaceId: 'ws_1',
    channelId: null,
    sourceIdeaId: null,
    title: 'Kenapa kapal tidak jatuh ke samping',
    summary: '',
    category: 'Sains',
    status: 'PUBLISHED',
    contentAssistanceMode: 'MANUAL',
    targetDurationSec: 40,
    wordsPerMinute: 140,
    tone: 'Storytelling',
    plannedPublishDate: null,
    transcriptNotes: '',
    productionNotes: '',
    version: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'usr_1',
    updatedBy: 'usr_1',
  };
  const scriptVersion: ScriptVersion = {
    id: 'scr_1',
    workspaceId: 'ws_1',
    projectId: project.id,
    versionNumber: 1,
    label: 'v1',
    reviewState: 'APPROVED',
    hookAlternatives: [],
    beats: [
      { id: 'b1', order: 1, type: 'HOOK', narration: 'Hook', purpose: '', visualCue: '', soundCue: '', claimIds: [], estimatedDurationSec: 5 },
      { id: 'b2', order: 2, type: 'ESCALATION', narration: 'Konflik', purpose: '', visualCue: '', soundCue: '', claimIds: [], estimatedDurationSec: 15 },
      { id: 'b3', order: 3, type: 'REVELATION', narration: 'Reveal', purpose: '', visualCue: '', soundCue: '', claimIds: [], estimatedDurationSec: 12 },
      { id: 'b4', order: 4, type: 'PAYOFF', narration: 'Payoff', purpose: '', visualCue: '', soundCue: '', claimIds: [], estimatedDurationSec: 8 },
    ],
    estimatedTotalDurationSec: 40,
    note: '',
    createdBy: 'usr_1',
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  const mapped = mapRetentionToActs({
    project,
    scriptVersion,
    points: [
      { sec: 0, retentionPct: 100 },
      { sec: 5, retentionPct: 90 },
      { sec: 20, retentionPct: 58 },
      { sec: 32, retentionPct: 52 },
      { sec: 40, retentionPct: 48 },
    ],
    provenance: 'MANUAL_IMPORT',
    observedAt: '2026-12-01T01:00:00.000Z',
  });

  assert.equal(mapped.segments.length, 4);
  assert.equal(mapped.segments[0].key, 'HOOK');
  assert.equal(mapped.segments[1].key, 'KONFLIK');
  assert.equal(mapped.segments[1].dropPct, 32);
  assert.equal(mapped.worstSegment?.key, 'KONFLIK');
});

test('getOrGenerateDailyCompanionPlan caches 1/day OpenRouter calls and counts failures against cap', async () => {
  const reg = await apiJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'companion-tester@studio.example',
      password: 'StrongPassword123!',
      displayName: 'Companion Tester',
      workspaceName: 'Companion Studio',
    },
  });
  assert.equal(reg.status, 201);
  const wsId = reg.json.workspaces[0].id as string;
  const userId = reg.json.user.id as string;

  const state = loadState();
  const ws = state.workspaces.find((w) => w.id === wsId)!;

  // 1. Without API key -> falls back cleanly to RULE_BASED without counting attempts
  const noKeyPlan = await getOrGenerateDailyCompanionPlan({
    state,
    workspace: ws,
    userId,
    env: { OPENROUTER_API_KEY: '', OPENROUTER_DAILY_CAP: '45' },
  });
  assert.equal(noKeyPlan.source, 'RULE_BASED');
  assert.equal(noKeyPlan.dailyAttemptsUsed, 0);

  // 2. With mock OpenRouter success -> called once, cached on second call
  let calls = 0;
  const successBody = {
    choices: [
      {
        message: {
          content: JSON.stringify({
            headline: 'Satu naskah siap difinalisasi.',
            todaySummary: 'Prioritaskan naskah yang paling dekat ke Publish.',
            todayTasks: [
              {
                actionType: 'DEVELOP_IDEA',
                projectId: null,
                title: 'Mulai riset topik berikutnya',
                subtitle: 'Masukkan sumber awal ke Fact Ledger.',
              },
            ],
            tomorrowDrafts: ['Rekam VO pagi hari.'],
            attentionNote: 'Perhatikan transisi Hook ke Konflik.',
          }),
        },
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 80 },
  };
  const successTransport = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => successBody,
      text: async () => JSON.stringify(successBody),
    };
  };

  const firstCall = await getOrGenerateDailyCompanionPlan({
    state,
    workspace: ws,
    userId,
    transport: successTransport,
    env: {
      OPENROUTER_API_KEY: 'sk-or-test-key',
      OPENROUTER_MODEL: 'google/gemma-3-27b-it:free',
      OPENROUTER_DAILY_CAP: '45',
    },
  });
  assert.equal(firstCall.source, 'OPENROUTER');
  assert.equal(firstCall.cached, false);
  assert.equal(firstCall.dailyAttemptsUsed, 1);
  assert.equal(firstCall.headline, 'Satu naskah siap difinalisasi.');

  const secondCall = await getOrGenerateDailyCompanionPlan({
    state,
    workspace: ws,
    userId,
    transport: successTransport,
    env: {
      OPENROUTER_API_KEY: 'sk-or-test-key',
      OPENROUTER_MODEL: 'google/gemma-3-27b-it:free',
      OPENROUTER_DAILY_CAP: '45',
    },
  });
  assert.equal(secondCall.cached, true);
  assert.equal(calls, 1, 'OpenRouter must be invoked at most once per workspace per day');

  // 3. Another workspace hits a failing OpenRouter response -> failed attempt counted & fallback used
  const reg2 = await apiJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'companion-fail@studio.example',
      password: 'StrongPassword123!',
      displayName: 'Fail Tester',
      workspaceName: 'Fail Studio',
    },
  });
  assert.equal(reg2.status, 201);
  const stateAfter = loadState();
  const ws2 = stateAfter.workspaces.find((w) => w.id === reg2.json.workspaces[0].id)!;
  let failCalls = 0;
  const failTransport = async () => {
    failCalls += 1;
    return {
      ok: false,
      status: 429,
      json: async () => ({ error: 'rate limited' }),
      text: async () => JSON.stringify({ error: 'rate limited' }),
    };
  };

  const failedPlan = await getOrGenerateDailyCompanionPlan({
    state: stateAfter,
    workspace: ws2,
    userId: reg2.json.user.id as string,
    transport: failTransport,
    env: { OPENROUTER_API_KEY: 'sk-or-test-key', OPENROUTER_DAILY_CAP: '45' },
  });
  assert.equal(failedPlan.source, 'RULE_BASED_FALLBACK');
  assert.equal(failedPlan.dailyAttemptsUsed, 2, 'Failed attempt must count toward daily budget');

  // Repeating on same day must NOT retry OpenRouter again for ws2
  const retrySameDay = await getOrGenerateDailyCompanionPlan({
    state: stateAfter,
    workspace: ws2,
    userId: reg2.json.user.id as string,
    transport: failTransport,
    env: { OPENROUTER_API_KEY: 'sk-or-test-key', OPENROUTER_DAILY_CAP: '45' },
  });
  assert.equal(retrySameDay.source, 'RULE_BASED_FALLBACK');
  assert.equal(failCalls, 1);
});

test('HTTP endpoints: retention unavailability, manual import, and companion today', async () => {
  const reg = await apiJson('/auth/register', {
    method: 'POST',
    body: {
      email: 'http-ret@studio.example',
      password: 'StrongPassword123!',
      displayName: 'HTTP Retention User',
      workspaceName: 'HTTP Retention Studio',
    },
  });
  assert.equal(reg.status, 201);
  const token = reg.json.token as string;
  const wsId = reg.json.workspaces[0].id as string;

  // Empty live workspace has zero fabricated retention points
  const emptyRet = await apiJson(`/workspaces/${wsId}/analytics/retention`, { token });
  assert.equal(emptyRet.status, 200);
  assert.equal(emptyRet.json.retention.provenance, 'UNAVAILABLE');
  assert.equal(emptyRet.json.retention.points.length, 0);
  assert.equal(emptyRet.json.perPlatform.length, 3);

  // Import YouTube retention curve CSV
  const imported = await apiJson(`/workspaces/${wsId}/analytics/retention/import`, {
    method: 'POST',
    token,
    body: {
      format: 'csv',
      videoTitle: 'Kenapa Pesawat Tidak Lewat Tibet',
      content: 'time,retentionPct\n0,100\n6,89\n18,64\n36,55\n48,51',
    },
  });
  assert.equal(imported.status, 201);
  assert.equal(imported.json.retention.provenance, 'MANUAL_IMPORT');
  assert.equal(imported.json.retention.segments.length, 4);

  // Subsequent GET reads imported curve
  const fetchedRet = await apiJson(`/workspaces/${wsId}/analytics/retention`, { token });
  assert.equal(fetchedRet.status, 200);
  assert.equal(fetchedRet.json.retention.provenance, 'MANUAL_IMPORT');
  assert.equal(fetchedRet.json.retention.videoTitle, 'Kenapa Pesawat Tidak Lewat Tibet');
  assert.equal(fetchedRet.json.importedCurvesCount, 1);

  // Companion endpoint returns valid structure without needing API key
  const compRes = await apiJson(`/workspaces/${wsId}/companion/today`, { token });
  assert.equal(compRes.status, 200);
  assert.ok(compRes.json.companion.headline);
  assert.ok(Array.isArray(compRes.json.companion.todayTasks));
  assert.ok(Array.isArray(compRes.json.companion.tomorrowDrafts));
});

test('cookie+CSRF video upload and multi-platform variant approval + publish job creation succeed', async () => {
  const regRes = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'upload-flow@studio.example',
      password: 'StrongPassword123!',
      displayName: 'Upload Flow User',
      workspaceName: 'Upload Flow Studio',
    }),
  });
  assert.equal(regRes.status, 201);
  const regJson = (await regRes.json()) as {
    csrfToken: string;
    workspaces: Array<{ id: string }>;
  };
  const wsId = regJson.workspaces[0].id;
  const setCookies =
    typeof regRes.headers.getSetCookie === 'function' ? regRes.headers.getSetCookie() : [];
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
  assert.ok(cookieHeader.includes('creator_os_session='), 'Session cookie must be issued');

  // Create a project first
  const projRes = await fetch(`${baseUrl}/workspaces/${wsId}/projects`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': regJson.csrfToken,
    },
    body: JSON.stringify({
      title: 'Kenapa sinyal hilang di terowongan',
      summary: 'Penjelasan singkat soal gelombang radio',
      targetDurationSec: 45,
    }),
  });
  assert.equal(projRes.status, 201);
  const projJson = (await projRes.json()) as { project: { id: string } };
  const projectId = projJson.project.id;

  // Missing X-CSRF-Token on cookie mutation is rejected 403
  const fdMissingCsrf = new FormData();
  fdMissingCsrf.append(
    'file',
    new Blob([new Uint8Array(createPlayableDemoMp4Fixture())], { type: 'video/mp4' }),
    'test-vertical.mp4'
  );
  fdMissingCsrf.append('projectId', projectId);
  fdMissingCsrf.append('assetType', 'MASTER_VIDEO');
  fdMissingCsrf.append('platformTarget', 'all');
  const blockedUpload = await fetch(`${baseUrl}/workspaces/${wsId}/assets/upload`, {
    method: 'POST',
    headers: { Cookie: cookieHeader },
    body: fdMissingCsrf,
  });
  assert.equal(blockedUpload.status, 403);

  // Valid cookie + X-CSRF-Token upload succeeds with 201 and returns Asset
  const fdValid = new FormData();
  fdValid.append(
    'file',
    new Blob([new Uint8Array(createPlayableDemoMp4Fixture())], { type: 'video/mp4' }),
    'test-vertical.mp4'
  );
  fdValid.append('projectId', projectId);
  fdValid.append('assetType', 'MASTER_VIDEO');
  fdValid.append('platformTarget', 'all');
  const okUpload = await fetch(`${baseUrl}/workspaces/${wsId}/assets/upload`, {
    method: 'POST',
    headers: {
      Cookie: cookieHeader,
      'X-CSRF-Token': regJson.csrfToken,
    },
    body: fdValid,
  });
  assert.equal(okUpload.status, 201);
  const uploadJson = (await okUpload.json()) as { asset: { id: string; originalName: string } };
  assert.equal(uploadJson.asset.originalName, 'test-vertical.mp4');

  // Approve variants for youtube, instagram, tiktok and create publish jobs cleanly
  for (const platform of ['youtube', 'instagram', 'tiktok'] as const) {
    const varRes = await fetch(`${baseUrl}/workspaces/${wsId}/projects/${projectId}/variants/${platform}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': regJson.csrfToken,
      },
      body: JSON.stringify({
        manual: {
          title: 'Kenapa sinyal hilang di terowongan',
          captionDescription: 'Penjelasan singkat soal gelombang radio #sains',
          hashtags: ['#sains'],
        },
        approvalState: 'APPROVED',
      }),
    });
    assert.equal(varRes.status, 200);
    const varJson = (await varRes.json()) as { variant: { id: string; approvalState: string } };
    assert.equal(varJson.variant.approvalState, 'APPROVED');

    const jobRes = await fetch(`${baseUrl}/workspaces/${wsId}/publishing`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': regJson.csrfToken,
      },
      body: JSON.stringify({
        projectId,
        platform,
        deliveryMode: 'MANUAL_UPLOAD',
        assetId: uploadJson.asset.id,
        variantId: varJson.variant.id,
        plannedDate: null,
        timezone: 'Asia/Jakarta',
      }),
    });
    assert.equal(jobRes.status, 201);
  }
});
