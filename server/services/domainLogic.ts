import type {
  Asset,
  ContentProject,
  Idea,
  ManualPublishStatus,
  MetadataAuthoringMode,
  MetadataValidationIssue,
  PlatformKey,
  PlatformMetadataFields,
  PlatformVariant,
  PublishJob,
  ResearchClaim,
  ScriptBeat,
  ScriptBeatType,
  ScriptVersion,
  StoryboardScene,
  WorkspaceModeDefaults,
} from '../../shared/domain';

export const DEFAULT_SCRIPT_BEAT_ORDER: Array<{
  type: ScriptBeatType;
  label: string;
  defaultPurpose: string;
}> = [
  {
    type: 'HOOK',
    label: 'Hook',
    defaultPurpose: 'Open with a striking contrast, paradox, or clear visual question.',
  },
  {
    type: 'CURIOSITY_GAP',
    label: 'Curiosity Gap',
    defaultPurpose: 'Frame the specific unanswered mechanism that keeps viewers watching.',
  },
  {
    type: 'SETUP',
    label: 'Setup',
    defaultPurpose: 'Supply only the baseline context required to understand the subject.',
  },
  {
    type: 'ESCALATION',
    label: 'Escalation',
    defaultPurpose: 'Deepen stakes, reveal a complication, or build the mental model.',
  },
  {
    type: 'EXPLANATION',
    label: 'Explanation',
    defaultPurpose: 'Explain the mechanism using plain language, analogy, and verified facts.',
  },
  {
    type: 'REVELATION',
    label: 'Revelation',
    defaultPurpose: 'Deliver the core counterintuitive or memorable insight.',
  },
  {
    type: 'PAYOFF',
    label: 'Payoff',
    defaultPurpose: 'Resolve the opening question and tie every piece together cleanly.',
  },
  {
    type: 'ENDING_CTA',
    label: 'Ending / CTA',
    defaultPurpose: 'Close naturally with a thoughtful prompt or next question.',
  },
];

export function estimateSpeechDurationSec(text: string, wordsPerMinute = 155): number {
  const safeWpm = Math.max(80, Math.min(260, wordsPerMinute || 155));
  const words = text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  if (words === 0) return 0;
  return Math.max(1, Math.round((words / safeWpm) * 60));
}

export function computeScriptBeatsDuration(
  beats: ScriptBeat[],
  wordsPerMinute = 155
): { beats: ScriptBeat[]; totalSec: number } {
  const normalized = beats.map((beat, index) => {
    const est = estimateSpeechDurationSec(beat.narration, wordsPerMinute);
    return {
      ...beat,
      order: index + 1,
      estimatedDurationSec: est,
    };
  });
  const totalSec = normalized.reduce((sum, b) => sum + b.estimatedDurationSec, 0);
  return { beats: normalized, totalSec };
}

export function createDefaultScriptBeats(): ScriptBeat[] {
  return DEFAULT_SCRIPT_BEAT_ORDER.map((item, idx) => ({
    id: `beat_${idx + 1}_${item.type.toLowerCase()}`,
    type: item.type,
    order: idx + 1,
    narration: '',
    estimatedDurationSec: 0,
    purpose: item.defaultPurpose,
    visualCue: '',
    soundCue: '',
    claimIds: [],
  }));
}

export function reorderStoryboardScenes(
  scenes: StoryboardScene[],
  orderedIds: string[]
): { scenes: StoryboardScene[]; totalDurationSec: number } {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const reordered: StoryboardScene[] = [];
  for (const id of orderedIds) {
    const found = byId.get(id);
    if (found) {
      reordered.push(found);
      byId.delete(id);
    }
  }
  for (const remaining of byId.values()) {
    reordered.push(remaining);
  }
  const numbered = reordered.map((scene, idx) => ({
    ...scene,
    sceneNumber: idx + 1,
  }));
  const totalDurationSec = numbered.reduce((sum, s) => sum + Math.max(0, s.durationSec), 0);
  return { scenes: numbered, totalDurationSec };
}

export function createEmptyMetadataFields(platform: PlatformKey): PlatformMetadataFields {
  return {
    title: '',
    captionDescription: '',
    hashtags: [],
    keywordsTags: [],
    categoryOrAudience: platform === 'youtube' ? 'Education' : 'Knowledge / Educational',
    ctaText: '',
    pinnedCommentDraft: '',
    coverAssetId: null,
    coverAltText: '',
    visibility: 'PUBLIC',
    madeForKids: false,
    extraOptions:
      platform === 'youtube'
        ? { format: 'Shorts (9:16)', allowRemix: 'Allow' }
        : platform === 'instagram'
          ? { shareToFeed: 'Yes', hideLikeCount: 'No' }
          : { allowComments: 'Yes', allowDuet: 'Yes', allowStitch: 'Yes' },
  };
}

/**
 * Mode-switching contract:
 * - Never overwrites `variant.manual`.
 * - Rejects switching to `AI_ASSISTED` when AI provider is not configured.
 */
export function switchVariantAuthoringMode(
  variant: PlatformVariant,
  targetMode: MetadataAuthoringMode,
  aiProviderConfigured: boolean,
  actorId: string,
  nowIso: string
): { ok: true; variant: PlatformVariant } | { ok: false; code: string; message: string } {
  if (targetMode === 'AI_ASSISTED' && !aiProviderConfigured) {
    return {
      ok: false,
      code: 'AI_PROVIDER_NOT_CONFIGURED',
      message:
        'AI-assisted metadata mode is unavailable because no AI provider is configured. Your manual metadata remains untouched.',
    };
  }
  return {
    ok: true,
    variant: {
      ...variant,
      authoringMode: targetMode,
      // Explicitly preserve manual fields and existing aiSuggestion untouched
      manual: { ...variant.manual },
      updatedAt: nowIso,
      updatedBy: actorId,
    },
  };
}

/**
 * Updating manual metadata:
 * - Preserves versioned revision history.
 * - Invalidates APPROVED state if manual fields changed (COS-PUB-001).
 */
export function applyManualMetadataEdit(
  variant: PlatformVariant,
  nextManual: PlatformMetadataFields,
  actorId: string,
  nowIso: string
): { variant: PlatformVariant; approvalInvalidated: boolean } {
  const prevSerialized = JSON.stringify(variant.manual);
  const nextSerialized = JSON.stringify(nextManual);
  const changed = prevSerialized !== nextSerialized;

  const nextVersion = changed ? variant.version + 1 : variant.version;
  const approvalInvalidated = changed && variant.approvalState === 'APPROVED';

  const revisions = changed
    ? [
        ...variant.revisions,
        {
          version: nextVersion,
          savedAt: nowIso,
          savedBy: actorId,
          authoringMode: variant.authoringMode,
          manualSnapshot: nextManual,
        },
      ].slice(-25)
    : variant.revisions;

  return {
    approvalInvalidated,
    variant: {
      ...variant,
      manual: nextManual,
      version: nextVersion,
      approvalState: approvalInvalidated ? 'DRAFT' : variant.approvalState,
      approvedVersion: approvalInvalidated ? null : variant.approvedVersion,
      approvedAt: approvalInvalidated ? null : variant.approvedAt,
      approvedBy: approvalInvalidated ? null : variant.approvedBy,
      revisions,
      updatedAt: nowIso,
      updatedBy: actorId,
    },
  };
}

/**
 * Validates platform metadata using documented limits only (§7.10).
 * Where limits vary or are not fixed universally, emits a non-blocking `limitVerified: false` info note.
 */
export function validatePlatformMetadata(
  platform: PlatformKey,
  fields: PlatformMetadataFields
): MetadataValidationIssue[] {
  const issues: MetadataValidationIssue[] = [];

  if (platform === 'youtube') {
    if (!fields.title.trim()) {
      issues.push({
        field: 'title',
        severity: 'warning',
        message: 'YouTube video title is required before manual upload.',
        limitVerified: true,
      });
    } else if (fields.title.length > 100) {
      issues.push({
        field: 'title',
        severity: 'error',
        message: `YouTube title exceeds 100 characters (${fields.title.length}/100).`,
        limitVerified: true,
      });
    }
    if (fields.captionDescription.length > 5000) {
      issues.push({
        field: 'captionDescription',
        severity: 'error',
        message: `YouTube description exceeds 5,000 characters (${fields.captionDescription.length}/5000).`,
        limitVerified: true,
      });
    }
    const tagsCombined = fields.keywordsTags.join(',');
    if (tagsCombined.length > 500) {
      issues.push({
        field: 'keywordsTags',
        severity: 'error',
        message: `YouTube tags total exceeds 500 characters (${tagsCombined.length}/500).`,
        limitVerified: true,
      });
    }
  } else if (platform === 'instagram') {
    if (!fields.captionDescription.trim()) {
      issues.push({
        field: 'captionDescription',
        severity: 'warning',
        message: 'Instagram Reels caption is currently empty.',
        limitVerified: true,
      });
    } else if (fields.captionDescription.length > 2200) {
      issues.push({
        field: 'captionDescription',
        severity: 'error',
        message: `Instagram caption exceeds 2,200 characters (${fields.captionDescription.length}/2200).`,
        limitVerified: true,
      });
    }
    issues.push({
      field: 'hashtags',
      severity: 'info',
      message: 'Instagram hashtag count guidance varies by account surface (limit not verified as a hard API constant).',
      limitVerified: false,
    });
  } else if (platform === 'tiktok') {
    if (!fields.captionDescription.trim()) {
      issues.push({
        field: 'captionDescription',
        severity: 'warning',
        message: 'TikTok caption/description is currently empty.',
        limitVerified: true,
      });
    }
    if (fields.captionDescription.length > 2200) {
      issues.push({
        field: 'captionDescription',
        severity: 'info',
        message: `TikTok caption is ${fields.captionDescription.length} characters; confirm exact current limit in TikTok app (limit not verified across all regions).`,
        limitVerified: false,
      });
    }
  }

  return issues;
}

export function checkProjectFactLedgerReadiness(claims: ResearchClaim[]): {
  ok: boolean;
  total: number;
  verified: number;
  unverifiedCount: number;
  code: string | null;
  message: string | null;
} {
  const total = claims.length;
  const verified = claims.filter((c) => c.verificationStatus === 'VERIFIED').length;
  const unverifiedCount = total - verified;
  if (total > 0 && unverifiedCount > 0) {
    return {
      ok: false,
      total,
      verified,
      unverifiedCount,
      code: 'UNVERIFIED_CLAIMS_BLOCKED',
      message: `${unverifiedCount} dari ${total} klaim belum terverifikasi. Verifikasi semua klaim di Fact Ledger sebelum publish.`,
    };
  }
  return { ok: true, total, verified, unverifiedCount: 0, code: null, message: null };
}

export function buildDeterministicMetadataFromScript(input: {
  project: ContentProject;
  scriptVersion: ScriptVersion | null;
  platform: PlatformKey;
  workspaceDefaults?: WorkspaceModeDefaults;
  existing?: PlatformMetadataFields;
}): PlatformMetadataFields {
  const base = input.existing ? { ...input.existing } : createEmptyMetadataFields(input.platform);
  const hookBeat = input.scriptVersion?.beats.find((b) => b.type === 'HOOK')?.narration?.trim();
  const payoffBeat = input.scriptVersion?.beats.find((b) => b.type === 'PAYOFF')?.narration?.trim();
  const endingBeat = input.scriptVersion?.beats.find((b) => b.type === 'ENDING_CTA')?.narration?.trim();

  const defaultHashtags = (input.workspaceDefaults?.defaultHashtags || '')
    .split(/[\s,]+/)
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h}`));

  const fallbackHashtags = ['#edukasi', '#penjelasan'];
  const hashtags = defaultHashtags.length > 0 ? defaultHashtags : base.hashtags.length > 0 ? base.hashtags : fallbackHashtags;

  const titleCandidate = (input.project.title || hookBeat || 'Video Baru').trim().slice(0, 100);
  const summaryParts = [
    hookBeat || input.project.summary,
    payoffBeat && payoffBeat !== hookBeat ? payoffBeat : '',
  ]
    .map((s) => s?.trim())
    .filter(Boolean);
  const captionBody = summaryParts.join(' ').trim() || input.project.title;
  const hashtagTail = hashtags.join(' ');
  const fullCaption = hashtagTail ? `${captionBody} ${hashtagTail}`.trim() : captionBody;

  return {
    ...base,
    title: titleCandidate,
    captionDescription:
      input.platform === 'youtube' ? fullCaption.slice(0, 5000) : fullCaption.slice(0, 2200),
    hashtags,
    ctaText: endingBeat || base.ctaText,
  };
}

export function validateManualPublishReadiness(
  job: PublishJob,
  nextStatus: ManualPublishStatus,
  asset: Asset | null,
  variant: PlatformVariant | null
): { ok: true } | { ok: false; code: string; message: string } {
  if (
    nextStatus === 'READY_FOR_MANUAL_UPLOAD' ||
    nextStatus === 'MANUAL_UPLOAD_IN_PROGRESS' ||
    nextStatus === 'MANUALLY_PUBLISHED_PENDING_CONFIRMATION'
  ) {
    if (!asset || asset.deletedAt) {
      return {
        ok: false,
        code: 'BLOCKED_ASSET',
        message: 'Select a valid uploaded video asset from the Asset Library before marking ready for manual upload.',
      };
    }
    if (!variant) {
      return {
        ok: false,
        code: 'BLOCKED_METADATA',
        message: 'Attach a platform metadata variant before marking ready for manual upload.',
      };
    }
    const issues = validatePlatformMetadata(job.platform, variant.manual);
    const blockingErrors = issues.filter((i) => i.severity === 'error');
    if (blockingErrors.length > 0) {
      return {
        ok: false,
        code: 'BLOCKED_METADATA',
        message: blockingErrors.map((e) => e.message).join(' '),
      };
    }
  }
  return { ok: true };
}

export function detectNearDuplicateIdeas(
  existingIdeas: Idea[],
  candidateTitle: string,
  excludeId?: string
): Array<{ id: string; title: string; similarity: number }> {
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2)
    );
  const candTokens = tokenize(candidateTitle);
  if (candTokens.size === 0) return [];

  const matches: Array<{ id: string; title: string; similarity: number }> = [];
  for (const idea of existingIdeas) {
    if (excludeId && idea.id === excludeId) continue;
    const ideaTokens = tokenize(idea.title);
    if (ideaTokens.size === 0) continue;
    let intersection = 0;
    for (const token of candTokens) {
      if (ideaTokens.has(token)) intersection++;
    }
    const union = candTokens.size + ideaTokens.size - intersection;
    const similarity = union > 0 ? intersection / union : 0;
    if (similarity >= 0.45) {
      matches.push({ id: idea.id, title: idea.title, similarity: Number(similarity.toFixed(2)) });
    }
  }
  return matches.sort((a, b) => b.similarity - a.similarity);
}

export function buildHandoffDocuments(params: {
  project: ContentProject;
  variant: PlatformVariant | null;
  asset: Asset | null;
  job: PublishJob;
}): {
  metadataTxt: string;
  metadataMd: string;
  metadataJson: string;
  checklistTxt: string;
} {
  const { project, variant, asset, job } = params;
  const meta = variant ? variant.manual : createEmptyMetadataFields(job.platform);
  const hashtagsLine = meta.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
  const tagsLine = meta.keywordsTags.join(', ');
  const platformLabel =
    job.platform === 'youtube'
      ? 'YouTube Shorts'
      : job.platform === 'instagram'
        ? 'Instagram Reels'
        : 'TikTok';

  const metadataTxt = [
    `CREATOR OS — MANUAL UPLOAD METADATA`,
    `Project: ${project.title}`,
    `Destination: ${platformLabel}`,
    `Delivery Mode: ${job.deliveryMode} (Manual upload by creator — not uploaded by Creator OS)`,
    `Metadata Mode: ${variant?.authoringMode ?? 'MANUAL'} | Revision v${variant?.version ?? 1}`,
    `Selected Asset: ${asset ? `${asset.originalName} (${asset.mimeType}, ${asset.sizeBytes} bytes, SHA-256 ${asset.checksumSha256.slice(0, 12)})` : 'No asset selected'}`,
    `Planned Date: ${job.plannedDate ?? 'Unscheduled'} (${job.timezone})`,
    ``,
    `--- TITLE ---`,
    meta.title || '(none)',
    ``,
    `--- CAPTION / DESCRIPTION ---`,
    meta.captionDescription || '(none)',
    ``,
    `--- HASHTAGS ---`,
    hashtagsLine || '(none)',
    ``,
    `--- KEYWORDS / TAGS ---`,
    tagsLine || '(none)',
    ``,
    `--- CTA ---`,
    meta.ctaText || '(none)',
    ``,
    `--- PINNED COMMENT DRAFT ---`,
    meta.pinnedCommentDraft || '(none)',
    ``,
    `--- PUBLISHING OPTIONS ---`,
    `Visibility: ${meta.visibility}`,
    `Category / Audience: ${meta.categoryOrAudience}`,
    `Made for kids: ${meta.madeForKids ? 'Yes' : 'No'}`,
    ...Object.entries(meta.extraOptions).map(([k, v]) => `${k}: ${v}`),
  ].join('\n');

  const metadataMd = [
    `# ${project.title} — ${platformLabel} Manual Handoff`,
    ``,
    `- **Delivery Mode:** \`${job.deliveryMode}\``,
    `- **Metadata Authoring Mode:** \`${variant?.authoringMode ?? 'MANUAL'}\` (v${variant?.version ?? 1})`,
    `- **Selected Media File:** ${asset ? `\`${asset.originalName}\`` : '_Not selected_'}`,
    `- **Planned Publish Date:** ${job.plannedDate ?? 'Unscheduled'} (${job.timezone})`,
    ``,
    `## Title`,
    meta.title || '_None_',
    ``,
    `## Caption / Description`,
    meta.captionDescription || '_None_',
    ``,
    `## Hashtags`,
    hashtagsLine || '_None_',
    ``,
    `## Keywords / Tags`,
    tagsLine || '_None_',
    ``,
    `## Call to Action`,
    meta.ctaText || '_None_',
    ``,
    `## Pinned Comment Draft`,
    meta.pinnedCommentDraft || '_None_',
  ].join('\n');

  const metadataJson = JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      publicationMethod: 'MANUAL',
      notice: 'Prepared by Creator OS for manual native upload. Creator OS has not uploaded this asset.',
      project: { id: project.id, title: project.title, category: project.category },
      job: {
        id: job.id,
        platform: job.platform,
        deliveryMode: job.deliveryMode,
        status: job.status,
        plannedDate: job.plannedDate,
        timezone: job.timezone,
      },
      asset: asset
        ? {
            id: asset.id,
            originalName: asset.originalName,
            mimeType: asset.mimeType,
            sizeBytes: asset.sizeBytes,
            checksumSha256: asset.checksumSha256,
          }
        : null,
      variant: variant
        ? {
            id: variant.id,
            version: variant.version,
            authoringMode: variant.authoringMode,
            manual: variant.manual,
          }
        : null,
    },
    null,
    2
  );

  const checklistTxt = [
    `CREATOR OS — MANUAL UPLOAD CHECKLIST (${platformLabel})`,
    `==========================================================`,
    `1. Verify final video playback from the included media file: ${asset ? asset.originalName : '(attach video)'}`,
    `2. Open ${platformLabel} native studio / app and upload the unmodified video file.`,
    `3. Copy Title, Caption/Description, Hashtags, and Keywords from metadata.txt or Creator OS.`,
    `4. Confirm visibility (${meta.visibility}) and audience settings before publishing.`,
    `5. If using a pinned comment, post the draft from metadata.txt after publication.`,
    `6. Return to Creator OS -> Publishing Center -> Confirm Manual Publication`,
    `   and record the user-provided public URL and actual publish timestamp.`,
    ``,
    `NOTE: Creator OS records manual publications as user-confirmed (publicationMethod = MANUAL).`,
  ].join('\n');

  return { metadataTxt, metadataMd, metadataJson, checklistTxt };
}
