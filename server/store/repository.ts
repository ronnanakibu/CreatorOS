import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityEvent,
  AIUsageLog,
  AnalyticsSnapshot,
  Asset,
  AuditEvent,
  BackgroundJob,
  ChannelProfile,
  CommentRecord,
  ContentProject,
  DemoAnalyticsPayload,
  Idea,
  MigrationReport,
  NormalizedMetricFact,
  NotificationItem,
  OAuthPendingState,
  PersistedSession,
  PlatformKey,
  PlatformVariant,
  PublicSocialConnection,
  PublishJob,
  RawAnalyticsBatch,
  ResearchClaim,
  ResearchSource,
  ScriptVersion,
  SocialConnectionRecord,
  StoryboardScene,
  UserRecord,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceTombstone,
  WorkspaceUsageSnapshot,
} from '../../shared/domain';
import { defaultWorkspaceQuotas } from '../auth/rbac';
import { hashPassword } from '../auth/security';
import { logStructured } from '../middleware/security';
import {
  computeScriptBeatsDuration,
  createDefaultScriptBeats,
  createEmptyMetadataFields,
} from '../services/domainLogic';
import { recoverInterruptedJobs } from '../services/jobQueue';
import { ensureStorageDir, getDataDir, resolveSafeStoragePath } from '../services/storage';
import {
  buildSqliteSyncSnapshot,
  getSqliteDbPath,
  getSqliteInitializedMarkerPath,
  loadStateFromSqlite,
  runSqliteMigrations,
  syncStateToSqlite,
  type SqliteSyncSnapshot,
} from '../persistence/sqliteStore';
import { openSqliteConnection, type SqliteDatabase } from '../persistence/sqliteDriver';
import { createPlayableDemoMp4Fixture } from './demoMp4Fixture';
import {
  CURRENT_SCHEMA_VERSION,
  findLatestVerifiedGlobalBackup,
  migrateStateToLatest,
  quarantineCorruptStoreFile,
  restoreStoreFromBackup,
  type CorruptStoreQuarantineReport,
  type QuarantinedRecord,
} from './migration';

export interface DatabaseState {
  schemaVersion: number;
  users: UserRecord[];
  workspaces: Workspace[];
  members: WorkspaceMember[];
  channels: ChannelProfile[];
  ideas: Idea[];
  projects: ContentProject[];
  researchSources: ResearchSource[];
  researchClaims: ResearchClaim[];
  scriptVersions: ScriptVersion[];
  storyboardScenes: StoryboardScene[];
  assets: Asset[];
  platformVariants: PlatformVariant[];
  publishJobs: PublishJob[];
  activityEvents: ActivityEvent[];
  auditEvents: AuditEvent[];
  sessions: PersistedSession[];
  socialConnections: SocialConnectionRecord[];
  oauthPendingStates: OAuthPendingState[];
  backgroundJobs: BackgroundJob[];
  rawAnalyticsBatches: RawAnalyticsBatch[];
  normalizedMetrics: NormalizedMetricFact[];
  analyticsSnapshots: AnalyticsSnapshot[];
  comments: CommentRecord[];
  notifications: NotificationItem[];
  invitations: WorkspaceInvitation[];
  aiUsageLogs: AIUsageLog[];
  workspaceTombstones: WorkspaceTombstone[];
  quarantinedRecords: QuarantinedRecord[];
  migrationReports: MigrationReport[];
}

export class StoreCorruptionError extends Error {
  constructor(
    message: string,
    public readonly quarantineReport: CorruptStoreQuarantineReport
  ) {
    super(message);
    this.name = 'StoreCorruptionError';
  }
}

export class StoreMissingError extends Error {
  constructor(
    message: string,
    public readonly storePath: string
  ) {
    super(message);
    this.name = 'StoreMissingError';
  }
}

export class SingleWriterLockError extends Error {
  constructor(
    message: string,
    public readonly lockPath: string,
    public readonly existingPid: number | null
  ) {
    super(message);
    this.name = 'SingleWriterLockError';
  }
}

export const DEMO_WORKSPACE_ID = 'ws_demo_creator_os';
export const DEMO_USER_ID = 'usr_demo_creator_os';
export const DEMO_USER_EMAIL = 'demo@creator-os.local';

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function getStorePath(): string {
  const baseDir = getDataDir();
  fs.mkdirSync(baseDir, { recursive: true });
  return path.join(baseDir, 'store.json');
}

export function getInitializedMarkerPath(dataDir: string = getDataDir()): string {
  return path.join(path.resolve(dataDir), '.store.initialized');
}

export function getProcessLockPath(dataDir: string = getDataDir()): string {
  return path.join(path.resolve(dataDir), '.creator-os.lock');
}

const ownedLockPaths = new Set<string>();

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists under another UID
    return code === 'EPERM';
  }
}

/**
 * Acquires an exclusive single-writer lockfile inside DATA_DIR so two live processes
 * cannot silently corrupt store.json on the same mounted volume (P1-02 / v2.4 single-instance).
 */
export function acquireDataDirProcessLock(dataDir: string = getDataDir()): {
  lockPath: string;
  pid: number;
} {
  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const lockPath = getProcessLockPath(resolvedDir);
  const payload = JSON.stringify(
    {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      nodeVersion: process.version,
    },
    null,
    2
  );

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeSync(fd, payload, 0, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      ownedLockPaths.add(lockPath);
      return { lockPath, pid: process.pid };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err;
      }

      // Inspect existing lockfile
      let existingPid: number | null = null;
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const parsed = JSON.parse(raw) as { pid?: unknown };
        if (typeof parsed?.pid === 'number') {
          existingPid = parsed.pid;
        }
      } catch {
        existingPid = null;
      }

      if (existingPid === process.pid) {
        ownedLockPaths.add(lockPath);
        return { lockPath, pid: process.pid };
      }

      if (existingPid !== null && isProcessAlive(existingPid)) {
        throw new SingleWriterLockError(
          `DATA_DIR "${resolvedDir}" is already locked by running process PID ${existingPid}. Refusing to start a second concurrent writer.`,
          lockPath,
          existingPid
        );
      }

      // Stale lockfile from a dead process — remove and retry once
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore race
      }
    }
  }

  throw new SingleWriterLockError(
    `Failed to acquire exclusive DATA_DIR lock at ${lockPath}.`,
    lockPath,
    null
  );
}

export function releaseDataDirProcessLock(dataDir: string = getDataDir()): boolean {
  const lockPath = getProcessLockPath(dataDir);
  try {
    if (!fs.existsSync(lockPath)) {
      ownedLockPaths.delete(lockPath);
      return false;
    }
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (parsed?.pid === process.pid || ownedLockPaths.has(lockPath)) {
      fs.unlinkSync(lockPath);
      ownedLockPaths.delete(lockPath);
      return true;
    }
  } catch {
    if (ownedLockPaths.has(lockPath)) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
      ownedLockPaths.delete(lockPath);
      return true;
    }
  }
  return false;
}

// In-process async state mutation serializer so concurrent async routes never clobber writes
let stateMutexChain: Promise<void> = Promise.resolve();

export async function withStateLock<T>(fn: () => Promise<T> | T): Promise<T> {
  let releaseNext!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const previousGate = stateMutexChain;
  stateMutexChain = previousGate.then(() => currentGate);
  await previousGate;
  try {
    return await fn();
  } finally {
    releaseNext();
  }
}

// In-flight storage byte reservations so concurrent uploads cannot exceed workspace storage quota (QUOTA-01)
const inFlightStorageReservations = new Map<string, number>();

export function reserveInFlightStorageBytes(workspaceId: string, bytes: number): void {
  const current = inFlightStorageReservations.get(workspaceId) || 0;
  inFlightStorageReservations.set(workspaceId, current + Math.max(0, bytes));
}

export function releaseInFlightStorageBytes(workspaceId: string, bytes: number): void {
  const current = inFlightStorageReservations.get(workspaceId) || 0;
  const next = Math.max(0, current - Math.max(0, bytes));
  if (next === 0) {
    inFlightStorageReservations.delete(workspaceId);
  } else {
    inFlightStorageReservations.set(workspaceId, next);
  }
}

function createInitialState(): DatabaseState {
  const now = '2026-11-26T12:00:00.000Z';
  const demoPassword = hashPassword('demo-isolated-workspace-readonly-seed');

  const demoUser: UserRecord = {
    id: DEMO_USER_ID,
    email: DEMO_USER_EMAIL,
    displayName: 'Demo Editorial Studio (DEMO)',
    passwordHash: demoPassword.hash,
    passwordSalt: demoPassword.salt,
    preferences: {
      locale: 'en',
      theme: 'dark',
      timezone: 'Asia/Jakarta',
    },
    createdAt: now,
    updatedAt: now,
  };

  const demoWorkspace: Workspace = {
    id: DEMO_WORKSPACE_ID,
    name: 'Atlas Explained [DEMO Workspace]',
    timezone: 'Asia/Jakarta',
    language: 'en',
    isDemo: true,
    onboardingCompleted: true,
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
    createdBy: DEMO_USER_ID,
  };

  const demoMember: WorkspaceMember = {
    workspaceId: DEMO_WORKSPACE_ID,
    userId: DEMO_USER_ID,
    role: 'OWNER',
    joinedAt: now,
  };

  const demoChannel: ChannelProfile = {
    id: 'ch_demo_atlas',
    workspaceId: DEMO_WORKSPACE_ID,
    name: 'Atlas Explained [DEMO]',
    handle: '@atlasexplained_demo',
    primaryPlatform: 'youtube',
    niche: 'Systems engineering, infrastructure, and everyday physics explained visually',
    targetAudience: 'Curious adults 20-45 who enjoy clear, non-clickbait mini-documentaries',
    language: 'English',
    region: 'North America / Global',
    toneOfVoice: 'Calm, authoritative, intellectually generous, zero hype',
    vocabularyRules: 'Use concrete physical analogies; define technical terms on first mention.',
    visualPalette: 'Deep slate backgrounds, blueprint white lines, muted amber callouts',
    typographyStyle: 'Geometric sans titles with crisp monospace numeric callouts',
    subtitleStyle: 'Center-lower 2-line captions, high contrast, no word-by-word bounce',
    thumbnailStyle: 'Single diagram subject + 3-word contrast statement',
    storytellingPreferences: 'Open on a visible paradox; resolve mechanism with primary-source facts.',
    bannedCliches: 'You will not believe, mind-blowing secret, scientists are shocked, smash subscribe',
    ctaStyle: 'Pose one focused follow-up question in the closing beat.',
    publishingCadence: '3 Shorts/Reels/TikToks per week (Tue / Thu / Sun)',
    defaultMetadataNotes: 'Always cite primary engineering or institutional source in description.',
    createdAt: now,
    updatedAt: now,
  };

  const demoIdea1: Idea = {
    id: 'idea_demo_1',
    workspaceId: DEMO_WORKSPACE_ID,
    title: 'Why submarine cables survive 8,000 meters of pressure without crushing',
    premise: 'Most of the internet crosses the ocean floor inside a cable barely thicker than a garden hose.',
    category: 'Infrastructure',
    tags: ['fiber-optics', 'oceans', 'engineering'],
    targetAudience: 'Tech & engineering curious viewers',
    priority: 'HIGH',
    status: 'CONVERTED',
    estimatedFormat: 'Short-form 9:16',
    estimatedDurationSec: 54,
    rejectionNotes: '',
    convertedProjectId: 'proj_demo_cables',
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
    updatedBy: DEMO_USER_ID,
  };

  const demoIdea2: Idea = {
    id: 'idea_demo_2',
    workspaceId: DEMO_WORKSPACE_ID,
    title: 'How mechanical watch escapements turn one spring into 28,800 exact ticks',
    premise: 'Without a battery or microchip, an anchor-shaped piece of steel regulates time using geometry.',
    category: 'Mechanical Systems',
    tags: ['horology', 'physics', 'mechanics'],
    targetAudience: 'Design & engineering enthusiasts',
    priority: 'HIGH',
    status: 'SHORTLISTED',
    estimatedFormat: 'Short-form 9:16',
    estimatedDurationSec: 58,
    rejectionNotes: '',
    convertedProjectId: null,
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
    updatedBy: DEMO_USER_ID,
  };

  const demoIdea3: Idea = {
    id: 'idea_demo_3',
    workspaceId: DEMO_WORKSPACE_ID,
    title: 'Why railway tracks use crushed gravel instead of solid concrete everywhere',
    premise: 'Ballast looks low-tech, yet its angular stones lock together to absorb thermal expansion and drain water.',
    category: 'Civil Engineering',
    tags: ['trains', 'materials', 'infrastructure'],
    targetAudience: 'Everyday engineering audience',
    priority: 'MEDIUM',
    status: 'INBOX',
    estimatedFormat: 'Short-form 9:16',
    estimatedDurationSec: 48,
    rejectionNotes: '',
    convertedProjectId: null,
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
    updatedBy: DEMO_USER_ID,
  };

  const demoProject: ContentProject = {
    id: 'proj_demo_cables',
    workspaceId: DEMO_WORKSPACE_ID,
    channelId: demoChannel.id,
    sourceIdeaId: demoIdea1.id,
    title: 'Why Undersea Internet Cables Are Thinner Than a Garden Hose',
    summary: 'Explains how deep-sea fiber cables resist 800 atmospheres of pressure using solid copper-polyethylene construction and zero air gaps.',
    category: 'Infrastructure',
    status: 'READY_TO_PUBLISH',
    contentAssistanceMode: 'MANUAL',
    targetDurationSec: 55,
    wordsPerMinute: 155,
    tone: 'Clear, grounded documentary',
    plannedPublishDate: '2026-11-28T16:00:00.000Z',
    transcriptNotes: 'Manual VO recorded at 154 WPM. Clean pause before the revelation beat at 0:31.',
    productionNotes: 'Master 9:16 render uploaded to Asset Library. Ready for manual handoff export.',
    version: 3,
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
    updatedBy: DEMO_USER_ID,
  };

  const demoSource1: ResearchSource = {
    id: 'src_demo_1',
    workspaceId: DEMO_WORKSPACE_ID,
    projectId: demoProject.id,
    title: 'Submarine Cable Frequently Asked Questions — TeleGeography',
    url: 'https://www2.telegeography.com/submarine-cable-faqs-frequently-asked-questions',
    publisher: 'TeleGeography',
    author: 'TeleGeography Research',
    publicationDate: '2025-04-12',
    accessedAt: now,
    sourceType: 'OFFICIAL_DOCS',
    extractedNotes: 'Deep-sea cables are roughly 17-21 mm in diameter because heavy steel armor is only needed near shallow coasts where anchors and fishing gear pose risks.',
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
  };

  const demoClaim1: ResearchClaim = {
    id: 'clm_demo_1',
    workspaceId: DEMO_WORKSPACE_ID,
    projectId: demoProject.id,
    statement: 'Deep-ocean fiber-optic cables measure roughly 17 to 21 millimeters across, similar to a standard garden hose.',
    sourceIds: [demoSource1.id],
    verificationStatus: 'VERIFIED',
    uncertaintyNote: 'Exact outer diameter varies slightly by cable vendor and repeater spacing.',
    contradictions: '',
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
  };

  const demoClaim2: ResearchClaim = {
    id: 'clm_demo_2',
    workspaceId: DEMO_WORKSPACE_ID,
    projectId: demoProject.id,
    statement: 'Because the cable core is solid-packed with gel, copper, and polyethylene rather than hollow air chambers, hydrostatic pressure has no cavity to implode.',
    sourceIds: [demoSource1.id],
    verificationStatus: 'PRELIMINARY',
    uncertaintyNote: 'Verify exact polymer yield spec from vendor datasheet before citing specific MPa numbers.',
    contradictions: '',
    createdAt: now,
    updatedAt: now,
    createdBy: DEMO_USER_ID,
  };

  const baseBeats = createDefaultScriptBeats();
  baseBeats[0].narration =
    'Almost every message you send across an ocean travels inside a cable thinner than a garden hose—sitting five miles underwater.';
  baseBeats[0].visualCue = 'Cross-section diagram comparing a 19mm deep-sea cable next to a garden hose.';
  baseBeats[0].claimIds = [demoClaim1.id];
  baseBeats[1].narration =
    'At that depth, water pressure would flatten a steel submarine. So why does a skinny plastic-coated cable survive for twenty-five years?';
  baseBeats[1].visualCue = 'Depth gauge descending to 8,000 meters with pressure counter.';
  baseBeats[2].narration =
    'Near the coast, undersea cables are wrapped in thick double layers of galvanized steel armor to stop ship anchors and fishing trawlers.';
  baseBeats[2].visualCue = 'Animated coastal shelf showing heavy armored cable.';
  baseBeats[3].narration =
    'Once the seabed drops past two thousand meters, engineers strip almost all of that armor away—making the cable dramatically thinner right where pressure peaks.';
  baseBeats[3].visualCue = 'Layers peel back smoothly as the seabed plunges deeper.';
  baseBeats[4].narration =
    'Pressure only crushes objects when there is empty air inside to collapse. Deep-sea cables pack glass fibers inside a gel-filled tube, surrounded by a solid copper conductor and dense polyethylene.';
  baseBeats[4].visualCue = 'Exploded 5-layer schematic highlighting zero internal air voids.';
  baseBeats[4].claimIds = [demoClaim2.id];
  baseBeats[5].narration =
    'With nothing compressible inside, eight hundred atmospheres of ocean pressure simply pushes evenly against solid material.';
  baseBeats[5].visualCue = 'Uniform inward force arrows balancing symmetrically around core.';
  baseBeats[6].narration =
    'That is why the fragile-looking wire on the abyssal plain is actually safer than the heavily armored section near the beach.';
  baseBeats[6].visualCue = 'Split comparison: shallow anchor hazard vs calm abyssal plain.';
  baseBeats[7].narration =
    'What other piece of invisible global infrastructure would you like cut open next?';
  baseBeats[7].visualCue = 'Clean end-card diagram with subtle prompt.';

  const computedScript = computeScriptBeatsDuration(baseBeats, demoProject.wordsPerMinute);
  const demoScriptV1: ScriptVersion = {
    id: 'scr_demo_v1',
    workspaceId: DEMO_WORKSPACE_ID,
    projectId: demoProject.id,
    versionNumber: 1,
    label: 'Manual Draft v1 — Verified Structure',
    reviewState: 'APPROVED',
    hookAlternatives: [
      'The cable carrying your trans-Atlantic internet is thinner than a garden hose.',
      'Why engineers remove steel armor from undersea cables at the deepest part of the ocean.',
    ],
    beats: computedScript.beats,
    estimatedTotalDurationSec: computedScript.totalSec,
    note: 'Manual editorial pass complete; linked primary TeleGeography reference.',
    createdAt: now,
    createdBy: DEMO_USER_ID,
  };

  const demoScenes: StoryboardScene[] = [
    {
      id: 'scn_demo_1',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      sceneNumber: 1,
      durationSec: 7,
      linkedBeatId: computedScript.beats[0].id,
      narrationExcerpt: computedScript.beats[0].narration,
      visualConcept: 'Top-down blueprint comparison of 19mm deep-sea cable vs garden hose.',
      compositionNotes: 'Center vertical split, dark slate canvas, crisp white vector measurements.',
      assetId: null,
      motionDirection: 'Slow 4% push-in on measurement callout.',
      transitionType: 'Match cut',
      soundMusicCue: 'Low underwater ambient pulse + subtle mechanical click.',
      subtitleText: 'Thinner than a garden hose — 5 miles underwater.',
      productionStatus: 'READY',
      notes: 'Keep text clear of bottom TikTok UI safe zone.',
      updatedAt: now,
    },
    {
      id: 'scn_demo_2',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      sceneNumber: 2,
      durationSec: 12,
      linkedBeatId: computedScript.beats[3].id,
      narrationExcerpt: computedScript.beats[3].narration,
      visualConcept: 'Bathymetric cross-section dropping from continental shelf to abyssal plain.',
      compositionNotes: 'Animated depth counter in JetBrains Mono along right margin.',
      assetId: null,
      motionDirection: 'Vertical camera track following cable line downward.',
      transitionType: 'Layer peel wipe',
      soundMusicCue: 'Soft bass swell descending pitch.',
      subtitleText: 'Engineers actually REMOVE the steel armor in the deep ocean.',
      productionStatus: 'READY',
      notes: 'Double check 2,000m label readability on 390px phone screen.',
      updatedAt: now,
    },
    {
      id: 'scn_demo_3',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      sceneNumber: 3,
      durationSec: 15,
      linkedBeatId: computedScript.beats[4].id,
      narrationExcerpt: computedScript.beats[4].narration,
      visualConcept: 'Exploded coaxial cross-section showing glass fibers, water-blocking gel, copper tube, and polyethylene.',
      compositionNotes: 'Callout labels staggered left/right; highlight solid core.',
      assetId: null,
      motionDirection: '3D-style orthographic ring separation.',
      transitionType: 'Hard cut',
      soundMusicCue: 'Crisp layered clicks as each sleeve separates.',
      subtitleText: 'Zero air gaps = nothing for pressure to crush.',
      productionStatus: 'READY',
      notes: 'Matched to voice-over cadence.',
      updatedAt: now,
    },
  ];

  // Genuine playable 9:16 H.264 MP4 fixture for Demo workspace video preview, range streaming, & ZIP export (UX-01)
  const demoAssetId = 'ast_demo_master_mp4';
  const demoRelPath = path.join(DEMO_WORKSPACE_ID, `${demoAssetId}.mp4`);
  const mp4Bytes = createPlayableDemoMp4Fixture();
  const absDemoPath = resolveSafeStoragePath(demoRelPath);
  ensureStorageDir(path.dirname(absDemoPath));
  fs.writeFileSync(absDemoPath, mp4Bytes);
  const demoChecksum = crypto.createHash('sha256').update(mp4Bytes).digest('hex');

  const demoAsset: Asset = {
    id: demoAssetId,
    workspaceId: DEMO_WORKSPACE_ID,
    projectId: demoProject.id,
    platformTarget: 'all',
    assetType: 'MASTER_VIDEO',
    originalName: 'demo_undersea_cables_9x16_master.mp4',
    mimeType: 'video/mp4',
    detectedMimeType: 'video/mp4',
    sizeBytes: mp4Bytes.length,
    checksumSha256: demoChecksum,
    storageRelPath: demoRelPath,
    width: 180,
    height: 320,
    durationSec: 1,
    tags: ['demo', 'master-video', '9x16'],
    processingStatus: 'ORIGINAL_READY',
    notes: 'DEMO fixture video file (browser-playable 9:16 H.264 MP4 for testing preview, private download, and ZIP handoff export).',
    deletedAt: null,
    createdAt: now,
    createdBy: DEMO_USER_ID,
  };

  const ytManual = {
    ...createEmptyMetadataFields('youtube'),
    title: 'Why Undersea Internet Cables Are Thinner Than a Garden Hose',
    captionDescription:
      'Over 95% of intercontinental internet traffic crosses the ocean floor inside cables barely 19mm wide. Here is the engineering reason engineers strip off steel armor at 8,000 meters.\n\nSource: TeleGeography Submarine Cable FAQs.',
    hashtags: ['#engineering', '#infrastructure', '#shorts'],
    keywordsTags: ['submarine cables', 'undersea internet', 'fiber optics', 'engineering explained'],
    ctaText: 'Which piece of hidden infrastructure should we cut open next?',
    pinnedCommentDraft: 'Primary engineering reference: TeleGeography Submarine Cable FAQs.',
    visibility: 'PUBLIC' as const,
  };

  const igManual = {
    ...createEmptyMetadataFields('instagram'),
    title: 'Undersea Cables vs 800 Atmospheres',
    captionDescription:
      'Near the shore, undersea internet cables wear thick steel armor. Five miles down—where pressure would crush a submarine—engineers strip that armor away.\n\nSave this breakdown if you like quiet engineering explainers.',
    hashtags: ['#engineeringexplained', '#infrastructure', '#deepsea', '#science'],
    keywordsTags: ['fiber optics', 'ocean engineering'],
    ctaText: 'Comment which hidden system you want diagrammed next.',
    pinnedCommentDraft: '',
    visibility: 'PUBLIC' as const,
  };

  const ttManual = {
    ...createEmptyMetadataFields('tiktok'),
    title: 'Why deep-sea internet cables have almost no armor',
    captionDescription:
      'Why does a 19mm fiber cable survive 800 atmospheres on the ocean floor? Zero air pockets inside.',
    hashtags: ['#engineering', '#learnontiktok', '#infrastructure'],
    keywordsTags: ['undersea cables', 'how things work'],
    ctaText: 'What hidden infrastructure should we explain next?',
    pinnedCommentDraft: '',
    visibility: 'PUBLIC' as const,
  };

  const demoVariants: PlatformVariant[] = (
    [
      ['youtube', ytManual],
      ['instagram', igManual],
      ['tiktok', ttManual],
    ] as const
  ).map(([platform, manual]) => ({
    id: `var_demo_${platform}`,
    workspaceId: DEMO_WORKSPACE_ID,
    projectId: demoProject.id,
    platform,
    authoringMode: 'MANUAL',
    manual,
    aiSuggestion: null,
    aiProvenance: null,
    approvalState: 'APPROVED',
    approvedVersion: 1,
    approvedAt: now,
    approvedBy: DEMO_USER_ID,
    version: 1,
    revisions: [
      {
        version: 1,
        savedAt: now,
        savedBy: DEMO_USER_ID,
        authoringMode: 'MANUAL',
        manualSnapshot: manual,
      },
    ],
    updatedAt: now,
    updatedBy: DEMO_USER_ID,
  }));

  const demoPublishJobs: PublishJob[] = [
    {
      id: 'pub_demo_yt',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      platform: 'youtube',
      deliveryMode: 'MANUAL_UPLOAD',
      publicationMethod: 'MANUAL',
      assetId: demoAsset.id,
      variantId: 'var_demo_youtube',
      variantVersionSnapshot: 1,
      status: 'READY_FOR_MANUAL_UPLOAD',
      plannedDate: '2026-11-28T16:00:00.000Z',
      timezone: 'America/New_York',
      handoffExportedAt: null,
      userProvidedPublicUrl: null,
      userProvidedPublishedAt: null,
      confirmationNotes: '',
      confirmedAt: null,
      confirmedBy: null,
      confirmationProvenance: null,
      createdAt: now,
      updatedAt: now,
      createdBy: DEMO_USER_ID,
      updatedBy: DEMO_USER_ID,
    },
    {
      id: 'pub_demo_ig',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      platform: 'instagram',
      deliveryMode: 'MANUAL_UPLOAD',
      publicationMethod: 'MANUAL',
      assetId: demoAsset.id,
      variantId: 'var_demo_instagram',
      variantVersionSnapshot: 1,
      status: 'MANUALLY_PUBLISHED',
      plannedDate: '2026-11-25T15:00:00.000Z',
      timezone: 'America/New_York',
      handoffExportedAt: '2026-11-25T14:40:00.000Z',
      userProvidedPublicUrl: 'https://www.instagram.com/reel/DEMO_EXAMPLE_ONLY/',
      userProvidedPublishedAt: '2026-11-25T15:08:00.000Z',
      confirmationNotes: 'DEMO fixture — uploaded natively in Instagram app (user-provided confirmation).',
      confirmedAt: '2026-11-25T15:10:00.000Z',
      confirmedBy: DEMO_USER_ID,
      confirmationProvenance: 'USER_PROVIDED',
      createdAt: now,
      updatedAt: now,
      createdBy: DEMO_USER_ID,
      updatedBy: DEMO_USER_ID,
    },
  ];

  const demoActivity: ActivityEvent[] = [
    {
      id: 'act_demo_1',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      actorEmail: DEMO_USER_EMAIL,
      action: 'PROJECT_CREATED',
      summary: 'Converted idea into Content Project in Manual mode.',
      createdAt: now,
    },
    {
      id: 'act_demo_2',
      workspaceId: DEMO_WORKSPACE_ID,
      projectId: demoProject.id,
      actorEmail: DEMO_USER_EMAIL,
      action: 'ASSET_UPLOADED',
      summary: 'Uploaded demo_undersea_cables_9x16_master.mp4 to private Asset Library.',
      createdAt: now,
    },
  ];

  const demoAudit: AuditEvent[] = [
    {
      id: 'aud_demo_1',
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      actorEmail: DEMO_USER_EMAIL,
      action: 'WORKSPACE_SEEDED',
      entityType: 'workspace',
      entityId: DEMO_WORKSPACE_ID,
      summary: 'Isolated DEMO workspace initialized in Manual-First mode.',
      metadata: { isDemo: true, aiEnabled: false, officialApiEnabled: false },
      createdAt: now,
    },
  ];

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    users: [demoUser],
    workspaces: [demoWorkspace],
    members: [demoMember],
    channels: [demoChannel],
    ideas: [demoIdea1, demoIdea2, demoIdea3],
    projects: [demoProject],
    researchSources: [demoSource1],
    researchClaims: [demoClaim1, demoClaim2],
    scriptVersions: [demoScriptV1],
    storyboardScenes: demoScenes,
    assets: [demoAsset],
    platformVariants: demoVariants,
    publishJobs: demoPublishJobs,
    activityEvents: demoActivity,
    auditEvents: demoAudit,
    sessions: [],
    socialConnections: [],
    oauthPendingStates: [],
    backgroundJobs: [],
    rawAnalyticsBatches: [],
    normalizedMetrics: [],
    analyticsSnapshots: [],
    comments: getDemoCommentsFixture(),
    notifications: [
      {
        id: 'ntf_demo_welcome',
        workspaceId: DEMO_WORKSPACE_ID,
        level: 'INFO',
        title: 'Demo Workspace Ready (DEMO)',
        message:
          'You are viewing isolated sample data. Switch to a Live Workspace to manage your real production channels.',
        actionUrl: '/settings',
        readAt: null,
        createdAt: now,
      },
    ],
    invitations: [],
    aiUsageLogs: [],
    workspaceTombstones: [],
    quarantinedRecords: [],
    migrationReports: [],
  };
}

let cachedState: DatabaseState | null = null;
let cachedDriver: string | null = null;
let cachedDataDir: string | null = null;
let activeSqliteDb: SqliteDatabase | null = null;
let activeSqlitePath: string | null = null;
let cachedSqliteSnapshot: SqliteSyncSnapshot | null = null;

export function getPersistenceDriver(env: NodeJS.ProcessEnv = process.env): 'json' | 'sqlite' {
  const raw = (env.PERSISTENCE_DRIVER || 'json').trim().toLowerCase();
  if (raw === 'json' || raw === 'sqlite') return raw;
  throw new Error(
    `UNSUPPORTED_PERSISTENCE_DRIVER: PERSISTENCE_DRIVER="${raw}" is not supported (expected "json" or "sqlite").`
  );
}

export function closePersistenceConnections(): void {
  if (activeSqliteDb) {
    try {
      activeSqliteDb.close();
    } catch {
      // ignore close errors during shutdown/test reset
    }
    activeSqliteDb = null;
    activeSqlitePath = null;
    cachedSqliteSnapshot = null;
  }
}

export function getActiveSqliteDatabase(): SqliteDatabase {
  const dbPath = getSqliteDbPath();
  if (activeSqliteDb && activeSqliteDb.isOpen && activeSqlitePath === dbPath) {
    return activeSqliteDb;
  }
  closePersistenceConnections();
  const db = openSqliteConnection(dbPath);
  runSqliteMigrations(db);
  activeSqliteDb = db;
  activeSqlitePath = dbPath;
  return db;
}

export function getDemoCommentsFixture(): CommentRecord[] {
  return [
    {
      id: 'cmt_demo_1',
      workspaceId: DEMO_WORKSPACE_ID,
      platform: 'youtube',
      projectId: 'proj_demo_cables',
      externalPostId: 'demo_yt_cables_01',
      sourceCommentId: 'yt_cmt_demo_101',
      authorDisplay: 'Nadia K. [DEMO]',
      content: 'How do repair ships even find a single broken fiber cable 4 kilometers underwater?',
      publishedAt: '2026-11-24T14:20:00.000Z',
      likes: 84,
      replyCount: 2,
      permalink: 'https://youtube.com/shorts/demo-example',
      sentiment: 'QUESTION',
      status: 'UNANSWERED',
      replyDraft: '',
      repliedAt: null,
      provenance: 'DEMO_STATIC',
      syncedAt: '2026-11-26T12:00:00.000Z',
    },
    {
      id: 'cmt_demo_2',
      workspaceId: DEMO_WORKSPACE_ID,
      platform: 'instagram',
      projectId: 'proj_demo_cables',
      externalPostId: 'demo_ig_cables_01',
      sourceCommentId: 'ig_cmt_demo_202',
      authorDisplay: '@marco.builds [DEMO]',
      content: 'The cross-section diagram of polyethylene insulation vs steel armor made this click instantly.',
      publishedAt: '2026-11-25T09:10:00.000Z',
      likes: 41,
      replyCount: 0,
      permalink: 'https://instagram.com/reel/demo-example',
      sentiment: 'POSITIVE',
      status: 'UNANSWERED',
      replyDraft: '',
      repliedAt: null,
      provenance: 'DEMO_STATIC',
      syncedAt: '2026-11-26T12:00:00.000Z',
    },
  ];
}

export function getDemoAnalyticsFixture(): DemoAnalyticsPayload {
  return {
    isDemo: true,
    label: 'DEMO FIXTURE — Synthetic sample data only (not from live social APIs)',
    window: 'Last 30 days (DEMO)',
    freshness: 'DEMO_STATIC',
    kpis: {
      views: { value: 148200, definition: 'DEMO combined plays across sample Shorts/Reels/TikTok' },
      followers: { value: 12450, definition: 'DEMO audience count across sample channels' },
      engagementRate: { value: '6.4%', formula: '(likes + comments + shares) / views [DEMO]' },
      publishedCount: { value: 11, definition: 'DEMO manually confirmed short-form posts' },
    },
    timeSeries: [
      { date: '2026-11-01', youtubeViews: 8200, instagramViews: 5100, tiktokViews: 3200 },
      { date: '2026-11-06', youtubeViews: 11400, instagramViews: 7800, tiktokViews: 4400 },
      { date: '2026-11-11', youtubeViews: 14900, instagramViews: 9600, tiktokViews: 5100 },
      { date: '2026-11-16', youtubeViews: 18600, instagramViews: 11200, tiktokViews: 6300 },
      { date: '2026-11-21', youtubeViews: 21400, instagramViews: 13200, tiktokViews: 7800 },
    ],
    platformBreakdown: [
      {
        platform: 'youtube',
        views: 74500,
        likes: 4120,
        comments: 318,
        shares: 640,
        avgViewDurationSec: 41,
        note: 'DEMO YouTube Shorts sample (not live YouTube Analytics API)',
      },
      {
        platform: 'instagram',
        views: 46900,
        likes: 2890,
        comments: 145,
        shares: 920,
        avgViewDurationSec: null,
        note: 'DEMO Instagram Reels sample (average duration unavailable/null)',
      },
      {
        platform: 'tiktok',
        views: 26800,
        likes: 1710,
        comments: 92,
        shares: 410,
        avgViewDurationSec: 34,
        note: 'DEMO TikTok sample (not live TikTok Display API)',
      },
    ],
    topVideos: [
      {
        title: 'Why Undersea Internet Cables Are Thinner Than a Garden Hose [DEMO]',
        platform: 'youtube',
        views: 38400,
        publishedAt: '2026-11-18',
        note: 'DEMO sample',
      },
      {
        title: 'How Airport Runways Get Their Numbers [DEMO]',
        platform: 'instagram',
        views: 29100,
        publishedAt: '2026-11-12',
        note: 'DEMO sample',
      },
    ],
  };
}

function finalizeHydratedState(
  migrated: DatabaseState,
  options: { forcePersist?: boolean } = {}
): DatabaseState {
  // Recover any in-flight background jobs left running with expired/missing leases before a restart
  const recovery = recoverInterruptedJobs(migrated.backgroundJobs);
  migrated.backgroundJobs = recovery.jobs;

  // Ensure demo comments fixture exists in Demo workspace
  const hasDemoComments = migrated.comments.some((c) => c.workspaceId === DEMO_WORKSPACE_ID);
  let mutated = false;
  if (!hasDemoComments && migrated.workspaces.some((w) => w.id === DEMO_WORKSPACE_ID)) {
    migrated.comments.push(...getDemoCommentsFixture());
    mutated = true;
  }

  // Upgrade legacy 40-byte unplayable demo MP4 fixture to real playable H.264 MP4 (UX-01)
  const demoAsset = migrated.assets.find((a) => a.id === 'ast_demo_master_mp4');
  if (demoAsset) {
    const abs = resolveSafeStoragePath(demoAsset.storageRelPath);
    const playableFixture = createPlayableDemoMp4Fixture();
    const expectedChecksum = crypto.createHash('sha256').update(playableFixture).digest('hex');
    const needsUpgrade =
      !fs.existsSync(abs) ||
      fs.statSync(abs).size < 200 ||
      demoAsset.sizeBytes < 200;

    if (needsUpgrade) {
      ensureStorageDir(path.dirname(abs));
      fs.writeFileSync(abs, playableFixture);
      demoAsset.sizeBytes = playableFixture.length;
      demoAsset.checksumSha256 = expectedChecksum;
      demoAsset.width = 180;
      demoAsset.height = 320;
      demoAsset.durationSec = 1;
      demoAsset.notes =
        'DEMO fixture video file (browser-playable 9:16 H.264 MP4 for testing preview, private download, and ZIP handoff export).';
      mutated = true;
    }
  }

  cachedState = migrated;
  cachedDriver = getPersistenceDriver();
  cachedDataDir = path.resolve(getDataDir());
  if (options.forcePersist || recovery.recoveredCount > 0 || mutated) {
    saveState(cachedState);
  }
  return cachedState;
}

function hydrateStateFromDisk(storeFile: string): DatabaseState {
  const raw = fs.readFileSync(storeFile, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Store JSON root must be a plain object.');
  }
  const obj = parsed as Record<string, unknown>;
  const requiredArrayKeys = [
    'users',
    'workspaces',
    'members',
    'projects',
    'assets',
    'sessions',
    'publishJobs',
  ];
  for (const key of requiredArrayKeys) {
    if (obj[key] !== undefined && !Array.isArray(obj[key])) {
      throw new Error(`Store JSON collection "${key}" is corrupted (expected array).`);
    }
  }

  const { state: migrated, report } = migrateStateToLatest(obj, { storePath: storeFile });

  // Ensure initialization marker is recorded once a valid store is loaded
  const markerPath = getInitializedMarkerPath(path.dirname(storeFile));
  if (!fs.existsSync(markerPath)) {
    try {
      fs.writeFileSync(markerPath, new Date().toISOString(), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore non-fatal marker write error on read-only probes
    }
  }
  return finalizeHydratedState(migrated, { forcePersist: Boolean(report) });
}

function hasPreviousInitializationEvidence(storeFile: string): boolean {
  const dir = path.dirname(storeFile);
  if (fs.existsSync(getInitializedMarkerPath(dir))) {
    return true;
  }
  const backupsDir = path.join(dir, 'backups');
  if (fs.existsSync(backupsDir)) {
    try {
      const files = fs.readdirSync(backupsDir);
      if (files.some((f) => f.endsWith('.json'))) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

function loadStateSqlite(): DatabaseState {
  const dataDir = path.resolve(getDataDir());
  const dbPath = getSqliteDbPath(dataDir);
  const sqliteMarker = getSqliteInitializedMarkerPath(dataDir);

  if (!fs.existsSync(dbPath)) {
    if (fs.existsSync(sqliteMarker)) {
      logStructured('error', 'sqlite_store_missing_after_initialization', { dbPath });
      throw new StoreMissingError(
        `SQLite database "${dbPath}" is missing even though this DATA_DIR was previously initialized. Refusing to silently create a blank database.`,
        dbPath
      );
    }

    const legacyStorePath = path.join(dataDir, 'store.json');
    if (fs.existsSync(legacyStorePath) || hasPreviousInitializationEvidence(legacyStorePath)) {
      logStructured('error', 'sqlite_migration_required_before_boot', {
        dbPath,
        legacyStorePath,
      });
      throw new StoreMissingError(
        `SQLite database "${dbPath}" does not exist yet while existing JSON store data is present in "${dataDir}". Run "npm run migrate:sqlite" first so store.json is migrated safely without data loss.`,
        dbPath
      );
    }

    const db = getActiveSqliteDatabase();
    const initial = createInitialState();
    initial.schemaVersion = CURRENT_SCHEMA_VERSION;
    cachedSqliteSnapshot = syncStateToSqlite(db, initial, null);
    cachedState = initial;
    cachedDriver = 'sqlite';
    cachedDataDir = dataDir;
    fs.writeFileSync(sqliteMarker, new Date().toISOString(), { encoding: 'utf8', mode: 0o600 });
    return cachedState;
  }

  const db = getActiveSqliteDatabase();
  const loaded = loadStateFromSqlite(db);
  cachedSqliteSnapshot = buildSqliteSyncSnapshot(loaded);
  if (!fs.existsSync(sqliteMarker)) {
    try {
      fs.writeFileSync(sqliteMarker, new Date().toISOString(), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore non-fatal marker write error
    }
  }
  return finalizeHydratedState(loaded);
}

/**
 * Loads application state with fail-closed corruption AND missing-store protection (DATA-02 / v2.4).
 * Supports both JSON (`store.json`) and SQLite (`creator-os.db`) persistence drivers.
 * NEVER overwrites a corrupt or unexpectedly missing store with fresh seed data.
 */
export function loadState(): DatabaseState {
  const driver = getPersistenceDriver();
  const currentDataDir = path.resolve(getDataDir());
  if (cachedState && cachedDriver === driver && cachedDataDir === currentDataDir) {
    return cachedState;
  }
  if (cachedDriver !== driver || cachedDataDir !== currentDataDir) {
    cachedState = null;
    closePersistenceConnections();
  }

  if (driver === 'sqlite') {
    return loadStateSqlite();
  }

  const storeFile = getStorePath();
  if (fs.existsSync(storeFile)) {
    try {
      return hydrateStateFromDisk(storeFile);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown store load error';
      const quarantineReport = quarantineCorruptStoreFile(storeFile, errorMessage);
      logStructured('error', 'store_corrupt_quarantined', {
        sourceStorePath: storeFile,
        quarantinedRawPath: quarantineReport.quarantinedRawPath,
        reportPath: quarantineReport.reportPath,
        errorMessage,
      });

      // Only recover automatically from a verified backup when explicitly configured
      if (process.env.AUTO_RECOVER_FROM_VERIFIED_BACKUP === 'true') {
        const latestBackup = findLatestVerifiedGlobalBackup(storeFile);
        if (latestBackup) {
          logStructured('warn', 'store_auto_recovering_from_verified_backup', {
            backupFilename: latestBackup,
          });
          restoreStoreFromBackup(storeFile, latestBackup);
          cachedState = null;
          return hydrateStateFromDisk(storeFile);
        }
      }

      throw new StoreCorruptionError(
        `Store file at ${storeFile} is corrupt and was quarantined to ${quarantineReport.quarantinedRawPath}. Refusing to re-seed over corrupt data.`,
        quarantineReport
      );
    }
  }

  // Distinguish genuine first boot from unexpectedly missing store.json after initialization
  if (hasPreviousInitializationEvidence(storeFile)) {
    if (process.env.AUTO_RECOVER_FROM_VERIFIED_BACKUP === 'true') {
      const latestBackup = findLatestVerifiedGlobalBackup(storeFile);
      if (latestBackup) {
        logStructured('warn', 'store_missing_auto_recovering_from_verified_backup', {
          backupFilename: latestBackup,
        });
        restoreStoreFromBackup(storeFile, latestBackup);
        cachedState = null;
        return hydrateStateFromDisk(storeFile);
      }
    }
    logStructured('error', 'store_missing_after_initialization', {
      storePath: storeFile,
    });
    throw new StoreMissingError(
      `Store file "${storeFile}" is missing even though this DATA_DIR was previously initialized. Refusing to silently create a blank store; restore from a verified backup.`,
      storeFile
    );
  }

  const initial = createInitialState();
  initial.schemaVersion = CURRENT_SCHEMA_VERSION;
  cachedState = initial;
  cachedDriver = 'json';
  cachedDataDir = currentDataDir;
  saveState(cachedState);
  return cachedState;
}

/**
 * Operator-only atomic global restore that invalidates and reloads repository cache (DATA-01).
 * NEVER expose this on tenant-scoped workspace routes.
 */
export function restoreGlobalStoreFromBackupAtomically(backupFilename: string): {
  restored: boolean;
  preRestoreBackupPath: string | null;
  counts: Record<string, number>;
  state: DatabaseState;
} {
  const storeFile = getStorePath();
  const result = restoreStoreFromBackup(storeFile, backupFilename);
  cachedState = null;
  const reloaded = loadState();
  return {
    ...result,
    state: reloaded,
  };
}

export function appendNotification(
  state: DatabaseState,
  input: Omit<NotificationItem, 'id' | 'createdAt' | 'readAt'>
): NotificationItem {
  const item: NotificationItem = {
    ...input,
    id: newId('ntf'),
    readAt: null,
    createdAt: new Date().toISOString(),
  };
  state.notifications.unshift(item);
  if (state.notifications.length > 300) {
    state.notifications = state.notifications.slice(0, 300);
  }
  return item;
}

export function computeWorkspaceUsage(state: DatabaseState, workspaceId: string): WorkspaceUsageSnapshot {
  const nowIso = new Date().toISOString();
  const monthPrefix = nowIso.slice(0, 7);

  const memberCount = state.members.filter((m) => m.workspaceId === workspaceId).length;
  const pendingInvitesCount = state.invitations.filter(
    (inv) => inv.workspaceId === workspaceId && inv.status === 'PENDING' && inv.expiresAt > nowIso
  ).length;
  const seatsUsed = memberCount + pendingInvitesCount;

  const committedStorageBytes = state.assets
    .filter((a) => a.workspaceId === workspaceId && !a.deletedAt)
    .reduce((sum, a) => sum + a.sizeBytes, 0);
  const reservedBytes = inFlightStorageReservations.get(workspaceId) || 0;
  const storageBytesUsed = committedStorageBytes + reservedBytes;

  const connectedAccountsUsed = state.socialConnections.filter(
    (c) => c.workspaceId === workspaceId && c.status === 'CONNECTED'
  ).length;

  // Monthly publishes: non-cancelled publish jobs created this month, deduplicated by idempotencyKey
  const seenPublishKeys = new Set<string>();
  let monthlyPublishesUsed = 0;
  for (const job of state.publishJobs) {
    if (
      job.workspaceId === workspaceId &&
      job.createdAt.startsWith(monthPrefix) &&
      job.status !== 'CANCELLED'
    ) {
      const dedupeKey = job.idempotencyKey ? `idem:${job.idempotencyKey}` : `id:${job.id}`;
      if (!seenPublishKeys.has(dedupeKey)) {
        seenPublishKeys.add(dedupeKey);
        monthlyPublishesUsed += 1;
      }
    }
  }

  const monthlyAiRequestsUsed = state.aiUsageLogs.filter(
    (l) => l.workspaceId === workspaceId && l.createdAt.startsWith(monthPrefix) && l.status !== 'BLOCKED'
  ).length;

  return {
    seatsUsed,
    storageBytesUsed,
    connectedAccountsUsed,
    monthlyPublishesUsed,
    monthlyAiRequestsUsed,
  };
}

export function toPublicSocialConnection(conn: SocialConnectionRecord): PublicSocialConnection {
  return {
    id: conn.id,
    workspaceId: conn.workspaceId,
    platform: conn.platform,
    status: conn.status,
    accountId: conn.accountId,
    accountHandle: conn.accountHandle,
    accountName: conn.accountName,
    accountType: conn.accountType,
    grantedScopes: conn.grantedScopes,
    appAudited: conn.appAudited,
    tokenExpiresAt: conn.tokenExpiresAt,
    lastVerifiedAt: conn.lastVerifiedAt,
    lastError: conn.lastError,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  };
}

/**
 * Atomically persists DatabaseState via temp file -> write -> fsync -> rename (v2.4 durability).
 * Cleans up temp file on error so a failed write leaves the previous valid store.json intact.
 */
export function saveState(state: DatabaseState): void {
  const driver = getPersistenceDriver();
  const currentDataDir = path.resolve(getDataDir());
  if (driver === 'sqlite') {
    const db = getActiveSqliteDatabase();
    cachedSqliteSnapshot = syncStateToSqlite(db, state, cachedSqliteSnapshot);
    cachedState = state;
    cachedDriver = 'sqlite';
    cachedDataDir = currentDataDir;
    const markerPath = getSqliteInitializedMarkerPath(currentDataDir);
    if (!fs.existsSync(markerPath)) {
      fs.writeFileSync(markerPath, new Date().toISOString(), { encoding: 'utf8', mode: 0o600 });
    }
    return;
  }

  const storeFile = getStorePath();
  const tmpFile = `${storeFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const serialized = JSON.stringify(state, null, 2);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpFile, 'wx', 0o600);
    fs.writeSync(fd, serialized, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpFile, storeFile);
    cachedState = state;
    cachedDriver = 'json';
    cachedDataDir = currentDataDir;
    const markerPath = getInitializedMarkerPath(path.dirname(storeFile));
    if (!fs.existsSync(markerPath)) {
      fs.writeFileSync(markerPath, new Date().toISOString(), { encoding: 'utf8', mode: 0o600 });
    }
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
      }
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

export function resetStateCacheForTests(): void {
  cachedState = null;
  cachedDriver = null;
  cachedDataDir = null;
  closePersistenceConnections();
  inFlightStorageReservations.clear();
}

export function appendAuditEvent(
  state: DatabaseState,
  event: Omit<AuditEvent, 'id' | 'createdAt'>
): AuditEvent {
  const full: AuditEvent = {
    ...event,
    id: newId('aud'),
    createdAt: new Date().toISOString(),
  };
  state.auditEvents.unshift(full);
  if (state.auditEvents.length > 500) {
    state.auditEvents = state.auditEvents.slice(0, 500);
  }
  return full;
}

export function appendActivityEvent(
  state: DatabaseState,
  event: Omit<ActivityEvent, 'id' | 'createdAt'>
): ActivityEvent {
  const full: ActivityEvent = {
    ...event,
    id: newId('act'),
    createdAt: new Date().toISOString(),
  };
  state.activityEvents.unshift(full);
  return full;
}

export function ensureProjectVariants(
  state: DatabaseState,
  workspaceId: string,
  projectId: string,
  actorId: string
): PlatformVariant[] {
  const platforms: PlatformKey[] = ['youtube', 'instagram', 'tiktok'];
  const now = new Date().toISOString();
  const existing = state.platformVariants.filter(
    (v) => v.workspaceId === workspaceId && v.projectId === projectId
  );
  let mutated = false;
  for (const platform of platforms) {
    if (!existing.some((v) => v.platform === platform)) {
      const manual = createEmptyMetadataFields(platform);
      const created: PlatformVariant = {
        id: newId('var'),
        workspaceId,
        projectId,
        platform,
        authoringMode: 'MANUAL',
        manual,
        aiSuggestion: null,
        aiProvenance: null,
        approvalState: 'DRAFT',
        approvedVersion: null,
        approvedAt: null,
        approvedBy: null,
        version: 1,
        revisions: [
          {
            version: 1,
            savedAt: now,
            savedBy: actorId,
            authoringMode: 'MANUAL',
            manualSnapshot: manual,
          },
        ],
        updatedAt: now,
        updatedBy: actorId,
      };
      state.platformVariants.push(created);
      existing.push(created);
      mutated = true;
    }
  }
  if (mutated) saveState(state);
  return existing;
}
