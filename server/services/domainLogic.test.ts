import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContentSecurityPolicy } from '../middleware/security';
import {
  applyManualMetadataEdit,
  buildDeterministicMetadataFromScript,
  buildHandoffDocuments,
  checkProjectFactLedgerReadiness,
  computeScriptBeatsDuration,
  createDefaultScriptBeats,
  createEmptyMetadataFields,
  detectNearDuplicateIdeas,
  estimateSpeechDurationSec,
  reorderStoryboardScenes,
  switchVariantAuthoringMode,
  validateManualPublishReadiness,
  validatePlatformMetadata,
} from './domainLogic';
import type {
  ContentProject,
  Idea,
  PlatformVariant,
  PublishJob,
  ResearchClaim,
  ScriptVersion,
  StoryboardScene,
} from '../../shared/domain';

test('estimateSpeechDurationSec calculates speaking duration accurately from WPM', () => {
  assert.equal(estimateSpeechDurationSec('', 150), 0);
  // 150 words at 150 WPM = 60 seconds
  const text150 = Array(150).fill('word').join(' ');
  assert.equal(estimateSpeechDurationSec(text150, 150), 60);
});

test('computeScriptBeatsDuration preserves all 8 Knowledge Storytelling beats and rolls up duration', () => {
  const beats = createDefaultScriptBeats();
  assert.equal(beats.length, 8);
  assert.deepEqual(
    beats.map((b) => b.type),
    ['HOOK', 'CURIOSITY_GAP', 'SETUP', 'ESCALATION', 'EXPLANATION', 'REVELATION', 'PAYOFF', 'ENDING_CTA']
  );
  beats[0].narration = Array(30).fill('hello').join(' '); // ~12s at 150wpm
  beats[4].narration = Array(60).fill('mechanism').join(' '); // ~24s at 150wpm
  const result = computeScriptBeatsDuration(beats, 150);
  assert.equal(result.beats[0].estimatedDurationSec, 12);
  assert.equal(result.beats[4].estimatedDurationSec, 24);
  assert.equal(result.totalSec, 36);
});

test('reorderStoryboardScenes keeps stable IDs, renumbers sequentially, and totals duration', () => {
  const scenes: StoryboardScene[] = [
    { id: 's1', sceneNumber: 1, durationSec: 8 } as StoryboardScene,
    { id: 's2', sceneNumber: 2, durationSec: 14 } as StoryboardScene,
    { id: 's3', sceneNumber: 3, durationSec: 11 } as StoryboardScene,
  ];
  const res = reorderStoryboardScenes(scenes, ['s3', 's1', 's2']);
  assert.deepEqual(
    res.scenes.map((s) => ({ id: s.id, num: s.sceneNumber })),
    [
      { id: 's3', num: 1 },
      { id: 's1', num: 2 },
      { id: 's2', num: 3 },
    ]
  );
  assert.equal(res.totalDurationSec, 33);
});

test('switchVariantAuthoringMode blocks AI_ASSISTED when AI is unconfigured and never overwrites manual edits', () => {
  const manual = {
    ...createEmptyMetadataFields('youtube'),
    title: 'My handcrafted title',
    captionDescription: 'Carefully researched manual description.',
  };
  const variant: PlatformVariant = {
    id: 'var_1',
    workspaceId: 'ws_1',
    projectId: 'proj_1',
    platform: 'youtube',
    authoringMode: 'MANUAL',
    manual,
    aiSuggestion: null,
    aiProvenance: null,
    approvalState: 'APPROVED',
    approvedVersion: 1,
    approvedAt: '2026-11-26T00:00:00Z',
    approvedBy: 'usr_1',
    version: 1,
    revisions: [],
    updatedAt: '2026-11-26T00:00:00Z',
    updatedBy: 'usr_1',
  };

  const blocked = switchVariantAuthoringMode(variant, 'AI_ASSISTED', false, 'usr_1', '2026-11-26T01:00:00Z');
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'AI_PROVIDER_NOT_CONFIGURED');
  }
  assert.equal(variant.manual.title, 'My handcrafted title');

  // Even when enabled later, switching modes preserves manual data untouched
  const allowed = switchVariantAuthoringMode(variant, 'AI_ASSISTED', true, 'usr_1', '2026-11-26T01:00:00Z');
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.variant.authoringMode, 'AI_ASSISTED');
    assert.equal(allowed.variant.manual.title, 'My handcrafted title');
    assert.equal(allowed.variant.manual.captionDescription, 'Carefully researched manual description.');
  }
});

test('applyManualMetadataEdit preserves revisions and invalidates APPROVED state on edit (COS-PUB-001)', () => {
  const initialManual = { ...createEmptyMetadataFields('youtube'), title: 'Approved Title v1' };
  const variant: PlatformVariant = {
    id: 'var_1',
    workspaceId: 'ws_1',
    projectId: 'proj_1',
    platform: 'youtube',
    authoringMode: 'MANUAL',
    manual: initialManual,
    aiSuggestion: null,
    aiProvenance: null,
    approvalState: 'APPROVED',
    approvedVersion: 1,
    approvedAt: '2026-11-26T00:00:00Z',
    approvedBy: 'usr_1',
    version: 1,
    revisions: [
      {
        version: 1,
        savedAt: '2026-11-26T00:00:00Z',
        savedBy: 'usr_1',
        authoringMode: 'MANUAL',
        manualSnapshot: initialManual,
      },
    ],
    updatedAt: '2026-11-26T00:00:00Z',
    updatedBy: 'usr_1',
  };

  const updated = applyManualMetadataEdit(
    variant,
    { ...initialManual, title: 'Edited Title v2' },
    'usr_1',
    '2026-11-26T02:00:00Z'
  );
  assert.equal(updated.approvalInvalidated, true);
  assert.equal(updated.variant.approvalState, 'DRAFT');
  assert.equal(updated.variant.version, 2);
  assert.equal(updated.variant.revisions.length, 2);
  assert.equal(updated.variant.revisions[0].manualSnapshot.title, 'Approved Title v1');
  assert.equal(updated.variant.revisions[1].manualSnapshot.title, 'Edited Title v2');
});

test('validatePlatformMetadata enforces documented YouTube limits and marks unverified limits honestly', () => {
  const ytOver = {
    ...createEmptyMetadataFields('youtube'),
    title: 'A'.repeat(105),
  };
  const ytIssues = validatePlatformMetadata('youtube', ytOver);
  assert.ok(ytIssues.some((i) => i.field === 'title' && i.severity === 'error' && i.limitVerified));

  const ttFields = {
    ...createEmptyMetadataFields('tiktok'),
    captionDescription: 'B'.repeat(2300),
  };
  const ttIssues = validatePlatformMetadata('tiktok', ttFields);
  assert.ok(ttIssues.some((i) => i.field === 'captionDescription' && i.severity === 'info' && !i.limitVerified));
});

test('validateManualPublishReadiness blocks READY_FOR_MANUAL_UPLOAD when asset or metadata is missing', () => {
  const job: PublishJob = {
    id: 'pub_1',
    platform: 'youtube',
    deliveryMode: 'MANUAL_UPLOAD',
    status: 'DRAFT',
  } as PublishJob;

  const noAsset = validateManualPublishReadiness(job, 'READY_FOR_MANUAL_UPLOAD', null, null);
  assert.equal(noAsset.ok, false);
  if (!noAsset.ok) assert.equal(noAsset.code, 'BLOCKED_ASSET');
});

test('detectNearDuplicateIdeas flags similar titles without merging', () => {
  const existing: Idea[] = [
    { id: 'i1', title: 'Why submarine cables survive deep ocean pressure' } as Idea,
    { id: 'i2', title: 'How mechanical watch escapements regulate time' } as Idea,
  ];
  const matches = detectNearDuplicateIdeas(existing, 'Why deep ocean submarine cables survive pressure');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'i1');
});

test('buildHandoffDocuments produces human-readable TXT, MD, JSON, and manual checklist', () => {
  const docs = buildHandoffDocuments({
    project: { id: 'p1', title: 'Submarine Cables', category: 'Infrastructure' } as ContentProject,
    variant: {
      id: 'v1',
      version: 2,
      authoringMode: 'MANUAL',
      manual: {
        ...createEmptyMetadataFields('youtube'),
        title: 'Why Cables Survive',
        captionDescription: 'Manual description here.',
        hashtags: ['#engineering'],
      },
    } as PlatformVariant,
    asset: null,
    job: {
      id: 'j1',
      platform: 'youtube',
      deliveryMode: 'MANUAL_UPLOAD',
      status: 'READY_FOR_MANUAL_UPLOAD',
      plannedDate: '2026-12-01',
      timezone: 'UTC',
    } as PublishJob,
  });

  assert.match(docs.metadataTxt, /Why Cables Survive/);
  assert.match(docs.metadataTxt, /Manual upload by creator/);
  assert.match(docs.checklistTxt, /Confirm Manual Publication/);
  const parsedJson = JSON.parse(docs.metadataJson);
  assert.equal(parsedJson.publicationMethod, 'MANUAL');
});

test('CSP relaxes only for the Vite dev server, never for production or nonce responses', () => {
  const previousEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    const dev = buildContentSecurityPolicy(undefined, { viteDevServer: true });
    assert.ok(dev.includes("script-src 'self' 'unsafe-inline'"));
    assert.ok(dev.includes("connect-src 'self'"));
    assert.ok(dev.includes('ws://localhost:* ws://127.0.0.1:*'));

    const nonce = buildContentSecurityPolicy('abc', { viteDevServer: true });
    assert.ok(nonce.includes("script-src 'self' 'nonce-abc'"));
    assert.equal(nonce.includes("script-src 'self' 'unsafe-inline'"), false);

    process.env.NODE_ENV = 'production';
    const prod = buildContentSecurityPolicy(undefined, { viteDevServer: true });
    assert.equal(prod, buildContentSecurityPolicy());
    assert.equal(prod.includes('ws://'), false);
  } finally {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
});

test('Fact Ledger readiness blocks publishing when any project claim is not VERIFIED', () => {
  const emptyCheck = checkProjectFactLedgerReadiness([]);
  assert.equal(emptyCheck.ok, true);

  const mixedClaims = [
    { id: 'c1', verificationStatus: 'VERIFIED' },
    { id: 'c2', verificationStatus: 'UNVERIFIED' },
  ] as ResearchClaim[];
  const blocked = checkProjectFactLedgerReadiness(mixedClaims);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'UNVERIFIED_CLAIMS_BLOCKED');
  assert.equal(blocked.verified, 1);
  assert.equal(blocked.total, 2);

  const allVerified = checkProjectFactLedgerReadiness([
    { id: 'c1', verificationStatus: 'VERIFIED' },
    { id: 'c2', verificationStatus: 'VERIFIED' },
  ] as ResearchClaim[]);
  assert.equal(allVerified.ok, true);
});

test('buildDeterministicMetadataFromScript composes title, caption, and default hashtags without AI', () => {
  const beats = createDefaultScriptBeats();
  beats[0].narration = 'Chat yang barusan kamu kirim mungkin lewat dasar laut.';
  beats[6].narration = 'Jadi internet itu bukan awan. Dia punya alamat.';

  const draft = buildDeterministicMetadataFromScript({
    project: {
      id: 'p1',
      title: 'Kenapa internet kamu lewat dasar laut?',
      summary: 'Ringkasan kabel laut.',
    } as ContentProject,
    scriptVersion: { id: 's1', beats } as ScriptVersion,
    platform: 'youtube',
    workspaceDefaults: {
      contentAssistanceMode: 'MANUAL',
      metadataAuthoringMode: 'MANUAL',
      mediaIntakeMode: 'MANUAL_UPLOAD',
      publishingDeliveryMode: 'MANUAL_UPLOAD',
      defaultHashtags: '#teknologi #sains',
    },
  });

  assert.equal(draft.title, 'Kenapa internet kamu lewat dasar laut?');
  assert.ok(draft.captionDescription.includes('dasar laut'));
  assert.ok(draft.captionDescription.includes('#teknologi #sains'));
  assert.deepEqual(draft.hashtags, ['#teknologi', '#sains']);
});
