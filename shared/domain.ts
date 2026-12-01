export type ContentAssistanceMode = 'MANUAL' | 'AI_GATEWAY';
export type MetadataAuthoringMode = 'MANUAL' | 'AI_ASSISTED';
export type MediaIntakeMode = 'MANUAL_UPLOAD' | 'EXTERNAL_AUTOMATION';
export type PublishingDeliveryMode = 'MANUAL_UPLOAD' | 'OFFICIAL_API';

export type IntegrationStatus =
  | 'NOT_CONFIGURED'
  | 'READY_TO_CONNECT'
  | 'DISABLED'
  | 'CONNECTED'
  | 'PERMISSION_MISSING'
  | 'NEEDS_REAUTH'
  | 'REVIEW_REQUIRED'
  | 'RATE_LIMITED'
  | 'TEMPORARILY_UNAVAILABLE'
  | 'CAPABILITY_UNAVAILABLE'
  | 'ERROR';

export type PlatformKey = 'youtube' | 'instagram' | 'tiktok';
export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'ANALYST' | 'VIEWER';
export type AppLocale = 'en' | 'id';
export type AppTheme = 'dark' | 'light';

export interface WorkspaceModeDefaults {
  contentAssistanceMode: ContentAssistanceMode;
  metadataAuthoringMode: MetadataAuthoringMode;
  mediaIntakeMode: MediaIntakeMode;
  publishingDeliveryMode: PublishingDeliveryMode;
  autoDeleteAssetAfterPublish?: boolean;
  defaultHashtags?: string;
  captionToneNotes?: string;
}

export interface WorkspaceQuotaConfig {
  planTier: 'STARTER_LOCAL' | 'PRO_READY' | 'STUDIO_READY';
  maxSeats: number;
  maxStorageBytes: number;
  maxConnectedAccounts: number;
  maxMonthlyPublishes: number;
  maxMonthlyAiRequests: number;
}

export interface WorkspaceUsageSnapshot {
  seatsUsed: number;
  storageBytesUsed: number;
  connectedAccountsUsed: number;
  monthlyPublishesUsed: number;
  monthlyAiRequestsUsed: number;
}

export interface UserPreferences {
  locale: AppLocale;
  theme: AppTheme;
  timezone: string;
}

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  passwordSalt: string;
  preferences?: UserPreferences;
  createdAt: string;
  updatedAt: string;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  preferences: UserPreferences;
  createdAt: string;
}

export interface PersistedSession {
  id: string;
  userId: string;
  email: string;
  isDemoSession: boolean;
  tokenHash: string;
  csrfTokenHash?: string;
  userAgent: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface PublicSession {
  id: string;
  isCurrent: boolean;
  isDemoSession: boolean;
  userAgent: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  timezone: string;
  language: string;
  isDemo: boolean;
  onboardingCompleted: boolean;
  defaults: WorkspaceModeDefaults;
  quotas?: WorkspaceQuotaConfig;
  aiKillSwitchEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface WorkspaceMember {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceMemberWithProfile extends WorkspaceMember {
  email: string;
  displayName: string;
}

export interface WorkspaceInvitation {
  id: string;
  workspaceId: string;
  email: string;
  role: WorkspaceRole;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  tokenHash?: string;
  deliveryStatus?: 'LINK_ONLY_EMAIL_NOT_CONFIGURED' | 'DELIVERED';
  invitedBy: string;
  acceptedByUserId?: string | null;
  acceptedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface ChannelProfile {
  id: string;
  workspaceId: string;
  name: string;
  handle: string;
  primaryPlatform: PlatformKey;
  niche: string;
  targetAudience: string;
  language: string;
  region: string;
  toneOfVoice: string;
  vocabularyRules: string;
  visualPalette: string;
  typographyStyle: string;
  subtitleStyle: string;
  thumbnailStyle: string;
  storytellingPreferences: string;
  bannedCliches: string;
  ctaStyle: string;
  publishingCadence: string;
  defaultMetadataNotes: string;
  createdAt: string;
  updatedAt: string;
}

export type IdeaPriority = 'LOW' | 'MEDIUM' | 'HIGH';
export type IdeaStatus = 'INBOX' | 'SHORTLISTED' | 'CONVERTED' | 'REJECTED' | 'ARCHIVED';

export interface Idea {
  id: string;
  workspaceId: string;
  title: string;
  premise: string;
  category: string;
  tags: string[];
  targetAudience: string;
  priority: IdeaPriority;
  status: IdeaStatus;
  estimatedFormat: string;
  estimatedDurationSec: number;
  rejectionNotes: string;
  convertedProjectId: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
}

export type ProjectLifecycleStatus =
  | 'IDEA'
  | 'RESEARCH'
  | 'SCRIPTING'
  | 'STORYBOARDING'
  | 'PRODUCTION'
  | 'METADATA'
  | 'READY_TO_PUBLISH'
  | 'PUBLISHED'
  | 'ARCHIVED';

export interface ContentProject {
  id: string;
  workspaceId: string;
  channelId: string | null;
  sourceIdeaId: string | null;
  title: string;
  summary: string;
  category: string;
  status: ProjectLifecycleStatus;
  contentAssistanceMode: ContentAssistanceMode;
  targetDurationSec: number;
  wordsPerMinute: number;
  tone: string;
  plannedPublishDate: string | null;
  transcriptNotes: string;
  productionNotes: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
}

export type SourceType =
  | 'PRIMARY_RESEARCH'
  | 'OFFICIAL_DOCS'
  | 'REVIEW_ARTICLE'
  | 'NEWS_REPORT'
  | 'EXPERT_COMMENTARY'
  | 'GENERAL_WEB';

export interface ResearchSource {
  id: string;
  workspaceId: string;
  projectId: string;
  title: string;
  url: string;
  publisher: string;
  author: string;
  publicationDate: string;
  accessedAt: string;
  sourceType: SourceType;
  extractedNotes: string;
  lastCheckedAt?: string | null;
  urlStatus?: 'UNCHECKED' | 'OK' | 'STALE_OR_BROKEN';
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export type ClaimVerificationStatus = 'UNVERIFIED' | 'VERIFIED' | 'DISPUTED' | 'PRELIMINARY';

export interface ResearchClaim {
  id: string;
  workspaceId: string;
  projectId: string;
  statement: string;
  sourceIds: string[];
  verificationStatus: ClaimVerificationStatus;
  uncertaintyNote: string;
  contradictions: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export type ScriptBeatType =
  | 'HOOK'
  | 'CURIOSITY_GAP'
  | 'SETUP'
  | 'ESCALATION'
  | 'EXPLANATION'
  | 'REVELATION'
  | 'PAYOFF'
  | 'ENDING_CTA';

export interface ScriptBeat {
  id: string;
  type: ScriptBeatType;
  order: number;
  narration: string;
  estimatedDurationSec: number;
  purpose: string;
  visualCue: string;
  soundCue: string;
  claimIds: string[];
}

export type ScriptReviewState = 'DRAFT' | 'IN_REVIEW' | 'APPROVED';

export interface ScriptVersion {
  id: string;
  workspaceId: string;
  projectId: string;
  versionNumber: number;
  label: string;
  reviewState: ScriptReviewState;
  hookAlternatives: string[];
  beats: ScriptBeat[];
  estimatedTotalDurationSec: number;
  note: string;
  createdAt: string;
  createdBy: string;
}

export type SceneProductionStatus = 'PLANNED' | 'IN_PROGRESS' | 'READY';

export interface StoryboardScene {
  id: string;
  workspaceId: string;
  projectId: string;
  sceneNumber: number;
  durationSec: number;
  linkedBeatId: string | null;
  narrationExcerpt: string;
  visualConcept: string;
  compositionNotes: string;
  assetId: string | null;
  motionDirection: string;
  transitionType: string;
  soundMusicCue: string;
  subtitleText: string;
  productionStatus: SceneProductionStatus;
  notes: string;
  updatedAt: string;
}

export type AssetType =
  | 'MASTER_VIDEO'
  | 'PLATFORM_VIDEO'
  | 'THUMBNAIL'
  | 'SCENE_IMAGE'
  | 'VOICEOVER_AUDIO'
  | 'MUSIC_SFX'
  | 'SUBTITLE_TRANSCRIPT'
  | 'RESEARCH_DOC';

export interface Asset {
  id: string;
  workspaceId: string;
  projectId: string | null;
  platformTarget: PlatformKey | 'all';
  assetType: AssetType;
  originalName: string;
  mimeType: string;
  detectedMimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  storageRelPath: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  tags?: string[];
  processingStatus?: 'ORIGINAL_READY' | 'DERIVATIVES_UNAVAILABLE';
  notes: string;
  deletedAt: string | null;
  createdAt: string;
  createdBy: string;
}

export interface PlatformMetadataFields {
  title: string;
  captionDescription: string;
  hashtags: string[];
  keywordsTags: string[];
  categoryOrAudience: string;
  ctaText: string;
  pinnedCommentDraft: string;
  coverAssetId: string | null;
  coverAltText: string;
  visibility: 'PUBLIC' | 'UNLISTED' | 'PRIVATE';
  madeForKids: boolean;
  extraOptions: Record<string, string>;
}

export interface PlatformVariantRevision {
  version: number;
  savedAt: string;
  savedBy: string;
  authoringMode: MetadataAuthoringMode;
  sourceAttribution?: 'MANUAL' | 'AI_ACCEPTED' | 'IMPORTED';
  manualSnapshot: PlatformMetadataFields;
}

export interface PlatformVariant {
  id: string;
  workspaceId: string;
  projectId: string;
  platform: PlatformKey;
  authoringMode: MetadataAuthoringMode;
  manual: PlatformMetadataFields;
  aiSuggestion: PlatformMetadataFields | null;
  aiProvenance: { provider: string; model: string; promptVersion: string; generatedAt: string } | null;
  approvalState: 'DRAFT' | 'APPROVED';
  approvedVersion: number | null;
  approvedAt: string | null;
  approvedBy: string | null;
  version: number;
  revisions: PlatformVariantRevision[];
  updatedAt: string;
  updatedBy: string;
}

export type ManualPublishStatus =
  | 'DRAFT'
  | 'SCHEDULED'
  | 'READY_FOR_MANUAL_UPLOAD'
  | 'MANUAL_UPLOAD_IN_PROGRESS'
  | 'MANUALLY_PUBLISHED_PENDING_CONFIRMATION'
  | 'MANUALLY_PUBLISHED'
  | 'QUEUED_FOR_API'
  | 'UPLOADING_API'
  | 'PROCESSING_API'
  | 'PUBLISHED_API'
  | 'PARTIALLY_FAILED'
  | 'FAILED'
  | 'NEEDS_REAUTHORIZATION'
  | 'BLOCKED_PLATFORM_REQUIREMENT'
  | 'CANCELLED'
  | 'NEEDS_CORRECTION'
  | 'BLOCKED_ASSET'
  | 'BLOCKED_METADATA';

export interface PublishJob {
  id: string;
  workspaceId: string;
  projectId: string;
  platform: PlatformKey;
  deliveryMode: PublishingDeliveryMode;
  publicationMethod: 'MANUAL' | 'OFFICIAL_API';
  assetId: string | null;
  variantId: string | null;
  variantVersionSnapshot: number | null;
  status: ManualPublishStatus;
  plannedDate: string | null;
  timezone: string;
  scheduledLocalTime?: string | null;
  batchId?: string | null;
  idempotencyKey?: string;
  handoffExportedAt: string | null;
  userProvidedPublicUrl: string | null;
  userProvidedPublishedAt: string | null;
  confirmationNotes: string;
  confirmedAt: string | null;
  confirmedBy: string | null;
  confirmationProvenance: 'USER_PROVIDED' | 'OFFICIAL_API_CONFIRMED' | null;
  providerRequestId?: string | null;
  providerMediaId?: string | null;
  providerProcessingState?: string | null;
  providerErrorMessage?: string | null;
  resumableUploadUri?: string | null;
  userConfirmedLivePublish?: boolean;
  tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY' | null;
  tiktokPublishMode?: 'DIRECT_POST' | 'INBOX_UPLOAD' | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
}

export interface EncryptedTokenEnvelope {
  algorithm: 'aes-256-gcm';
  iv: string;
  authTag: string;
  ciphertext: string;
  keyVersion: number;
}

export type SocialAccountType =
  | 'CHANNEL'
  | 'PROFESSIONAL'
  | 'PROFESSIONAL_CREATOR'
  | 'PROFESSIONAL_BUSINESS'
  | 'PERSONAL'
  | 'CREATOR'
  | 'UNKNOWN';

export function isInstagramProfessionalAccountType(accountType?: string | null): boolean {
  return (
    accountType === 'PROFESSIONAL' ||
    accountType === 'PROFESSIONAL_CREATOR' ||
    accountType === 'PROFESSIONAL_BUSINESS'
  );
}

export interface SocialConnectionRecord {
  id: string;
  workspaceId: string;
  platform: PlatformKey;
  status: IntegrationStatus;
  accountId: string;
  accountHandle: string;
  accountName: string;
  accountType: SocialAccountType;
  grantedScopes: string[];
  appAudited: boolean;
  encryptedAccessToken: EncryptedTokenEnvelope;
  encryptedRefreshToken: EncryptedTokenEnvelope | null;
  tokenExpiresAt: string | null;
  lastVerifiedAt: string;
  lastError: string | null;
  connectedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicSocialConnection {
  id: string;
  workspaceId: string;
  platform: PlatformKey;
  status: IntegrationStatus;
  accountId: string;
  accountHandle: string;
  accountName: string;
  accountType: SocialConnectionRecord['accountType'];
  grantedScopes: string[];
  appAudited: boolean;
  tokenExpiresAt: string | null;
  lastVerifiedAt: string;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OAuthPendingState {
  state: string;
  workspaceId: string;
  userId: string;
  platform: PlatformKey;
  codeVerifier: string;
  redirectUri: string;
  createdAt: string;
  expiresAt: string;
}

export type BackgroundJobType =
  | 'OFFICIAL_PUBLISH'
  | 'ANALYTICS_SYNC'
  | 'COMMENTS_SYNC'
  | 'COMMENT_REPLY'
  | 'TOKEN_REFRESH'
  | 'MEDIA_PURGE'
  | 'MANUAL_REMINDER'
  | 'BACKUP_SNAPSHOT';

export type BackgroundJobStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'RETRY_SCHEDULED'
  | 'FAILED'
  | 'DEAD_LETTER'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED';

export interface BackgroundJob {
  id: string;
  workspaceId: string;
  type: BackgroundJobType;
  platform: PlatformKey | null;
  entityId: string | null;
  idempotencyKey: string;
  status: BackgroundJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  heartbeatAt?: string | null;
  cancelRequestedAt?: string | null;
  resumableUploadUri?: string | null;
  uploadedBytes?: number | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  payload: Record<string, string | number | boolean | null>;
  resultSummary: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export type AnalyticsProvenance =
  | 'LIVE_OFFICIAL_API'
  | 'MANUAL_IMPORT'
  | 'USER_CONFIRMED_PUBLICATION'
  | 'DEMO_STATIC';

export type MetricKey =
  | 'views'
  | 'impressions'
  | 'reach'
  | 'likes'
  | 'comments'
  | 'shares'
  | 'saves'
  | 'followersDelta'
  | 'avgViewDurationSec';

export interface RawAnalyticsBatch {
  id: string;
  workspaceId: string;
  platform: PlatformKey;
  provenance: AnalyticsProvenance;
  sourceApi: string;
  sourceVersion: string;
  checksumSha256: string;
  importedBy: string;
  importedAt: string;
  recordCount: number;
  rejectedCount: number;
  payloadSummary: string;
  rawPayload: unknown;
}

export interface NormalizedMetricFact {
  id: string;
  workspaceId: string;
  batchId: string;
  platform: PlatformKey;
  projectId: string | null;
  publishJobId: string | null;
  externalPostId: string | null;
  postTitle: string;
  metricKey: MetricKey;
  value: number | null;
  unit: 'count' | 'seconds';
  periodStart: string;
  periodEnd: string;
  aggregationType: 'CUMULATIVE' | 'DELTA';
  observedAt: string;
  provenance: AnalyticsProvenance;
  sourceApi: string;
  sourceDefinition: string;
  dedupeKey: string;
}

export interface AnalyticsSnapshot {
  id: string;
  workspaceId: string;
  platform: PlatformKey;
  projectId: string | null;
  publishJobId: string | null;
  externalPostId: string | null;
  postTitle: string;
  periodStart: string;
  periodEnd: string;
  observedAt: string;
  provenance: AnalyticsProvenance;
  sourceApi: string;
  sourceDefinition: string;
  freshness: 'FRESH' | 'STALE' | 'PARTIAL' | 'MANUAL_IMPORT' | 'DEMO_STATIC';
  aggregationType?: 'CUMULATIVE' | 'DELTA';
  batchId?: string | null;
  dedupeKey?: string | null;
  metrics: {
    views: number | null;
    impressions: number | null;
    reach: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    followersDelta: number | null;
    avgViewDurationSec: number | null;
  };
  rawPayloadSummary?: Record<string, string | number | null>;
}

export type CommentStatus =
  | 'UNANSWERED'
  | 'DRAFT_SAVED'
  | 'QUEUED'
  | 'SENDING'
  | 'REPLIED'
  | 'FAILED'
  | 'UNSUPPORTED'
  | 'HIDDEN';

export interface CommentRecord {
  id: string;
  workspaceId: string;
  platform: PlatformKey;
  projectId: string | null;
  externalPostId: string;
  sourceCommentId: string;
  authorDisplay: string;
  content: string;
  publishedAt: string;
  likes: number | null;
  replyCount: number | null;
  permalink: string | null;
  sentiment: 'POSITIVE' | 'NEUTRAL' | 'QUESTION' | 'CRITIQUE' | 'UNCLASSIFIED';
  status: CommentStatus;
  replyDraft: string;
  repliedAt: string | null;
  providerReplyId?: string | null;
  replyJobId?: string | null;
  replyErrorMessage?: string | null;
  provenance: 'LIVE_OFFICIAL_API' | 'DEMO_STATIC';
  syncedAt: string;
}

export interface NotificationItem {
  id: string;
  workspaceId: string;
  level: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';
  title: string;
  message: string;
  actionUrl: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface AIUsageLog {
  id: string;
  workspaceId: string;
  userId: string;
  taskName: string;
  provider: string;
  model: string;
  promptVersion: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  status: 'SUCCESS' | 'ERROR' | 'BLOCKED';
  errorCode: string | null;
  outputSnapshot?: unknown;
  createdAt: string;
}

export interface ActivityEvent {
  id: string;
  workspaceId: string;
  projectId: string;
  actorEmail: string;
  action: string;
  summary: string;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  workspaceId: string;
  actorId: string;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface WorkspaceTombstone {
  workspaceId: string;
  deletedAt: string;
  deletedByUserId: string;
  mediaPurgeJobId: string | null;
  purgedAssetCount: number;
}

export interface WorkspaceBackupMediaEntry {
  assetId: string;
  storageRelPath: string;
  checksumSha256: string;
  sizeBytes: number;
  detectedMimeType: string;
}

export interface WorkspaceBackupManifest {
  formatVersion: number;
  exportedAt: string;
  workspaceId: string;
  workspaceName: string;
  schemaVersion: number;
  recordCounts: Record<string, number>;
  mediaFiles: WorkspaceBackupMediaEntry[];
  payloadChecksumSha256: string;
}

export type CapabilityState =
  | 'supported'
  | 'unsupported'
  | 'pending_review'
  | 'app_review_required'
  | 'not_configured'
  | 'permission_required'
  | 'permission_missing'
  | 'account_ineligible'
  | 'unknown';

export interface CapabilityEntry {
  key: string;
  label: string;
  state: CapabilityState;
  requiredScopes: string[];
  explanation: string;
  fallbackAction: string;
  lastVerifiedAt: string;
}

export interface PlatformIntegrationSnapshot {
  platform: PlatformKey;
  displayName: string;
  connectionStatus: IntegrationStatus;
  serverCredentialsConfigured: boolean;
  officialApiPublishingEnabled: boolean;
  directPostEnabled?: boolean;
  inboxUploadEnabled?: boolean;
  graphApiVersion?: string | null;
  accountHandle: string | null;
  accountType: SocialConnectionRecord['accountType'] | null;
  grantedScopes: string[];
  appAudited: boolean;
  callbackUrl: string;
  lastVerifiedAt: string | null;
  prerequisites: string[];
  capabilities: CapabilityEntry[];
}

export interface AIProviderStatusSnapshot {
  enabled: boolean;
  configuredOnServer: boolean;
  workspaceKillSwitchEnabled?: boolean;
  status: IntegrationStatus;
  providerName: string | null;
  modelAlias: string | null;
  lastCheckedAt: string | null;
  requiredSecretNames: string[];
  explanation: string;
  availableTasks: string[];
}

export interface MetadataValidationIssue {
  field: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  limitVerified: boolean;
}

export interface IntelligenceRecommendation {
  id: string;
  title: string;
  summary: string;
  category: 'PACING' | 'RESEARCH' | 'METADATA' | 'CONSISTENCY' | 'ENGAGEMENT' | 'AUDIENCE_QUESTION';
  basis: 'DETERMINISTIC_RULES' | 'AI_SUGGESTION';
  evidence: string;
  sampleSize: number;
  period: string;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  uncertaintyNote: string;
  sourceProjectId: string | null;
  suggestedIdeaTitle: string | null;
}

export interface DemoAnalyticsPayload {
  isDemo: true;
  label: string;
  window: string;
  freshness: 'DEMO_STATIC';
  kpis: {
    views: { value: number; definition: string };
    followers: { value: number; definition: string };
    engagementRate: { value: string; formula: string };
    publishedCount: { value: number; definition: string };
  };
  timeSeries: Array<{
    date: string;
    youtubeViews: number;
    instagramViews: number;
    tiktokViews: number;
  }>;
  platformBreakdown: Array<{
    platform: PlatformKey;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    avgViewDurationSec: number | null;
    note: string;
  }>;
  topVideos: Array<{
    title: string;
    platform: PlatformKey;
    views: number;
    publishedAt: string;
    note: string;
  }>;
}

export interface MigrationReport {
  fromSchemaVersion: number;
  toSchemaVersion: number;
  migratedAt: string;
  backupPath: string | null;
  countsBefore: Record<string, number>;
  countsAfter: Record<string, number>;
  quarantinedCount: number;
  warnings: string[];
}
