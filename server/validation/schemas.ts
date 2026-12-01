import { z } from 'zod';

export const platformKeySchema = z.enum(['youtube', 'instagram', 'tiktok']);
export const contentAssistanceModeSchema = z.enum(['MANUAL', 'AI_GATEWAY']);
export const metadataAuthoringModeSchema = z.enum(['MANUAL', 'AI_ASSISTED']);
export const publishingDeliveryModeSchema = z.enum(['MANUAL_UPLOAD', 'OFFICIAL_API']);

export const registerSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  displayName: z.string().trim().min(2).max(80),
  workspaceName: z.string().trim().min(2).max(80).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(1).max(128),
});

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  timezone: z.string().trim().min(2).max(60).default('UTC'),
  language: z.string().trim().min(2).max(20).default('en'),
});

export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  timezone: z.string().trim().min(2).max(60).optional(),
  language: z.string().trim().min(2).max(20).optional(),
  onboardingCompleted: z.boolean().optional(),
  aiKillSwitchEnabled: z.boolean().optional(),
  defaults: z
    .object({
      contentAssistanceMode: contentAssistanceModeSchema.optional(),
      metadataAuthoringMode: metadataAuthoringModeSchema.optional(),
      mediaIntakeMode: z.enum(['MANUAL_UPLOAD', 'EXTERNAL_AUTOMATION']).optional(),
      publishingDeliveryMode: publishingDeliveryModeSchema.optional(),
      autoDeleteAssetAfterPublish: z.boolean().optional(),
      defaultHashtags: z.string().trim().max(300).optional(),
      captionToneNotes: z.string().trim().max(500).optional(),
    })
    .optional(),
});

export const channelProfileSchema = z.object({
  name: z.string().trim().min(1).max(100),
  handle: z.string().trim().max(80).default(''),
  primaryPlatform: platformKeySchema.default('youtube'),
  niche: z.string().trim().max(200).default(''),
  targetAudience: z.string().trim().max(300).default(''),
  language: z.string().trim().max(40).default('English'),
  region: z.string().trim().max(60).default('Global'),
  toneOfVoice: z.string().trim().max(300).default(''),
  vocabularyRules: z.string().trim().max(500).default(''),
  visualPalette: z.string().trim().max(200).default(''),
  typographyStyle: z.string().trim().max(200).default(''),
  subtitleStyle: z.string().trim().max(200).default(''),
  thumbnailStyle: z.string().trim().max(200).default(''),
  storytellingPreferences: z.string().trim().max(500).default(''),
  bannedCliches: z.string().trim().max(500).default(''),
  ctaStyle: z.string().trim().max(300).default(''),
  publishingCadence: z.string().trim().max(120).default(''),
  defaultMetadataNotes: z.string().trim().max(500).default(''),
});

export const createIdeaSchema = z.object({
  title: z.string().trim().min(2).max(180),
  premise: z.string().trim().max(2000).default(''),
  category: z.string().trim().max(80).default('Science & Systems'),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  targetAudience: z.string().trim().max(200).default('Curious general audience'),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
  status: z.enum(['INBOX', 'SHORTLISTED', 'CONVERTED', 'REJECTED', 'ARCHIVED']).default('INBOX'),
  estimatedFormat: z.string().trim().max(60).default('Short-form 9:16'),
  estimatedDurationSec: z.number().int().min(5).max(3600).default(55),
  rejectionNotes: z.string().trim().max(1000).default(''),
});

export const updateIdeaSchema = createIdeaSchema.partial();

export const createProjectSchema = z.object({
  title: z.string().trim().min(2).max(180),
  summary: z.string().trim().max(2000).default(''),
  category: z.string().trim().max(80).default('Science & Systems'),
  channelId: z.string().nullable().optional(),
  sourceIdeaId: z.string().nullable().optional(),
  targetDurationSec: z.number().int().min(5).max(3600).default(55),
  wordsPerMinute: z.number().int().min(80).max(260).default(155),
  tone: z.string().trim().max(120).default('Clear, investigative, grounded'),
  plannedPublishDate: z.string().nullable().optional(),
});

export const updateProjectSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  summary: z.string().trim().max(2000).optional(),
  category: z.string().trim().max(80).optional(),
  channelId: z.string().nullable().optional(),
  status: z
    .enum([
      'IDEA',
      'RESEARCH',
      'SCRIPTING',
      'STORYBOARDING',
      'PRODUCTION',
      'METADATA',
      'READY_TO_PUBLISH',
      'PUBLISHED',
      'ARCHIVED',
    ])
    .optional(),
  contentAssistanceMode: contentAssistanceModeSchema.optional(),
  targetDurationSec: z.number().int().min(5).max(3600).optional(),
  wordsPerMinute: z.number().int().min(80).max(260).optional(),
  tone: z.string().trim().max(120).optional(),
  plannedPublishDate: z.string().nullable().optional(),
  transcriptNotes: z.string().max(10000).optional(),
  productionNotes: z.string().max(5000).optional(),
});

const safeUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL must use http:// or https://' }
  );

export const createSourceSchema = z.object({
  title: z.string().trim().min(2).max(240),
  url: safeUrlSchema.default(''),
  publisher: z.string().trim().max(140).default(''),
  author: z.string().trim().max(140).default(''),
  publicationDate: z.string().trim().max(40).default(''),
  sourceType: z
    .enum([
      'PRIMARY_RESEARCH',
      'OFFICIAL_DOCS',
      'REVIEW_ARTICLE',
      'NEWS_REPORT',
      'EXPERT_COMMENTARY',
      'GENERAL_WEB',
    ])
    .default('PRIMARY_RESEARCH'),
  extractedNotes: z.string().trim().max(4000).default(''),
});

export const createClaimSchema = z.object({
  statement: z.string().trim().min(3).max(1000),
  sourceIds: z.array(z.string()).max(20).default([]),
  verificationStatus: z.enum(['UNVERIFIED', 'VERIFIED', 'DISPUTED', 'PRELIMINARY']).default('UNVERIFIED'),
  uncertaintyNote: z.string().trim().max(800).default(''),
  contradictions: z.string().trim().max(800).default(''),
});

export const updateClaimSchema = createClaimSchema.partial();

export const scriptBeatSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    'HOOK',
    'CURIOSITY_GAP',
    'SETUP',
    'ESCALATION',
    'EXPLANATION',
    'REVELATION',
    'PAYOFF',
    'ENDING_CTA',
  ]),
  order: z.number().int().min(1).max(100),
  narration: z.string().max(4000),
  estimatedDurationSec: z.number().min(0).max(1200).optional(),
  purpose: z.string().max(400).default(''),
  visualCue: z.string().max(600).default(''),
  soundCue: z.string().max(400).default(''),
  claimIds: z.array(z.string()).max(20).default([]),
});

export const saveScriptVersionSchema = z.object({
  label: z.string().trim().min(1).max(120).default('Manual revision'),
  reviewState: z.enum(['DRAFT', 'IN_REVIEW', 'APPROVED']).default('DRAFT'),
  hookAlternatives: z.array(z.string().max(400)).max(10).default([]),
  beats: z.array(scriptBeatSchema).min(1).max(40),
  note: z.string().trim().max(500).default(''),
});

export const createSceneSchema = z.object({
  durationSec: z.number().min(1).max(600).default(5),
  linkedBeatId: z.string().nullable().default(null),
  narrationExcerpt: z.string().max(1500).default(''),
  visualConcept: z.string().max(1500).default(''),
  compositionNotes: z.string().max(1000).default(''),
  assetId: z.string().nullable().default(null),
  motionDirection: z.string().max(500).default(''),
  transitionType: z.string().max(120).default('Hard cut'),
  soundMusicCue: z.string().max(500).default(''),
  subtitleText: z.string().max(500).default(''),
  productionStatus: z.enum(['PLANNED', 'IN_PROGRESS', 'READY']).default('PLANNED'),
  notes: z.string().max(1000).default(''),
});

export const updateSceneSchema = createSceneSchema.partial();

export const reorderScenesSchema = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});

export const platformMetadataFieldsSchema = z.object({
  title: z.string().max(500).default(''),
  captionDescription: z.string().max(8000).default(''),
  hashtags: z.array(z.string().trim().max(80)).max(50).default([]),
  keywordsTags: z.array(z.string().trim().max(80)).max(50).default([]),
  categoryOrAudience: z.string().max(120).default('Education'),
  ctaText: z.string().max(400).default(''),
  pinnedCommentDraft: z.string().max(1500).default(''),
  coverAssetId: z.string().nullable().default(null),
  coverAltText: z.string().max(400).default(''),
  visibility: z.enum(['PUBLIC', 'UNLISTED', 'PRIVATE']).default('PUBLIC'),
  madeForKids: z.boolean().default(false),
  extraOptions: z.record(z.string(), z.string().max(300)).default({}),
});

export const updateVariantSchema = z.object({
  authoringMode: metadataAuthoringModeSchema.optional(),
  manual: platformMetadataFieldsSchema.optional(),
  approvalState: z.enum(['DRAFT', 'APPROVED']).optional(),
});

export const tiktokPublishModeSchema = z.enum(['DIRECT_POST', 'INBOX_UPLOAD']);

export const createPublishJobSchema = z.object({
  projectId: z.string().min(1),
  platform: platformKeySchema,
  deliveryMode: publishingDeliveryModeSchema.default('MANUAL_UPLOAD'),
  assetId: z.string().nullable().default(null),
  variantId: z.string().nullable().default(null),
  plannedDate: z.string().nullable().default(null),
  scheduledLocalTime: z.string().trim().max(40).nullable().optional(),
  timezone: z.string().trim().min(2).max(60).default('UTC'),
  tiktokPublishMode: tiktokPublishModeSchema.nullable().optional(),
});

export const updatePublishJobSchema = z.object({
  deliveryMode: publishingDeliveryModeSchema.optional(),
  assetId: z.string().nullable().optional(),
  variantId: z.string().nullable().optional(),
  status: z
    .enum([
      'DRAFT',
      'SCHEDULED',
      'READY_FOR_MANUAL_UPLOAD',
      'MANUAL_UPLOAD_IN_PROGRESS',
      'MANUALLY_PUBLISHED_PENDING_CONFIRMATION',
      'MANUALLY_PUBLISHED',
      'QUEUED_FOR_API',
      'UPLOADING_API',
      'PROCESSING_API',
      'PUBLISHED_API',
      'PARTIALLY_FAILED',
      'FAILED',
      'NEEDS_REAUTHORIZATION',
      'BLOCKED_PLATFORM_REQUIREMENT',
      'CANCELLED',
      'NEEDS_CORRECTION',
      'BLOCKED_ASSET',
      'BLOCKED_METADATA',
    ])
    .optional(),
  plannedDate: z.string().nullable().optional(),
  scheduledLocalTime: z.string().trim().max(40).nullable().optional(),
  timezone: z.string().trim().min(2).max(60).optional(),
  tiktokPublishMode: tiktokPublishModeSchema.nullable().optional(),
  confirmationNotes: z.string().max(1500).optional(),
});

export const confirmManualPublishSchema = z.object({
  userProvidedPublicUrl: z
    .string()
    .trim()
    .min(8, 'Enter the public URL of the published video')
    .max(2000)
    .refine(
      (val) => {
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
          return false;
        }
      },
      { message: 'Public URL must start with https:// or http://' }
    ),
  userProvidedPublishedAt: z.string().trim().min(4, 'Enter the actual publish date and time').max(60),
  confirmationNotes: z.string().trim().max(1500).default(''),
});

export const workspaceRoleSchema = z.enum(['OWNER', 'ADMIN', 'EDITOR', 'ANALYST', 'VIEWER']);

export const updateUserPreferencesSchema = z.object({
  locale: z.enum(['en', 'id']).optional(),
  theme: z.enum(['dark', 'light']).optional(),
  timezone: z.string().trim().min(2).max(60).optional(),
});

export const inviteMemberSchema = z.object({
  email: z.string().trim().email().max(180),
  role: z.enum(['ADMIN', 'EDITOR', 'ANALYST', 'VIEWER']).default('EDITOR'),
});

export const updateMemberRoleSchema = z.object({
  role: z.enum(['OWNER', 'ADMIN', 'EDITOR', 'ANALYST', 'VIEWER']),
});

export const updateAssetSchema = z.object({
  originalName: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  projectId: z.string().nullable().optional(),
  platformTarget: z.enum(['youtube', 'instagram', 'tiktok', 'all']).optional(),
});

export const acceptInvitationSchema = z.object({
  token: z.string().trim().min(16, 'Provide a valid invitation token').max(200),
});

export const transferOwnershipSchema = z.object({
  targetUserId: z.string().trim().min(1).max(120),
  confirmWorkspaceName: z.string().trim().min(1).max(120),
});

export const executeOfficialPublishSchema = z.object({
  userConfirmedLivePublish: z.literal(true),
  tiktokPrivacyLevel: z
    .enum(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'])
    .optional(),
  tiktokPublishMode: tiktokPublishModeSchema.optional(),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
  scheduledAt: z.string().trim().max(60).optional(),
});

export const batchExecuteOfficialPublishSchema = z.object({
  publishJobIds: z.array(z.string().min(1)).min(1).max(20),
  userConfirmedLivePublish: z.literal(true),
  tiktokPrivacyLevel: z
    .enum(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'])
    .optional(),
  tiktokPublishMode: tiktokPublishModeSchema.optional(),
});

export const manualAnalyticsImportSchema = z.object({
  format: z.enum(['csv', 'json']),
  sourceLabel: z.string().trim().min(2).max(120).default('Creator Manual Export'),
  content: z.string().min(5).max(500_000),
});

export const saveCommentDraftSchema = z.object({
  replyDraft: z.string().trim().min(1).max(1000),
});

export const replyCommentSchema = z.object({
  replyText: z.string().trim().min(1).max(1000),
  userConfirmedReply: z.literal(true),
});

export const acceptAiVariantSchema = z.object({
  fields: z.array(z.string()).optional(),
});

export const assetUploadMetadataSchema = z.object({
  projectId: z.string().nullable().optional(),
  platformTarget: z.enum(['youtube', 'instagram', 'tiktok', 'all']).default('all'),
  assetType: z
    .enum([
      'MASTER_VIDEO',
      'PLATFORM_VIDEO',
      'THUMBNAIL',
      'SCENE_IMAGE',
      'VOICEOVER_AUDIO',
      'MUSIC_SFX',
      'SUBTITLE_TRANSCRIPT',
      'RESEARCH_DOC',
    ])
    .default('MASTER_VIDEO'),
  notes: z.string().max(1000).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  durationSec: z.number().min(0).max(86400).nullable().optional(),
  width: z.number().int().min(0).max(16000).nullable().optional(),
  height: z.number().int().min(0).max(16000).nullable().optional(),
});
