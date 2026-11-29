import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  WorkspaceBackupManifest,
  WorkspaceBackupMediaEntry,
} from '../../shared/domain';
import {
  computeFileSha256Stream,
  getDataDir,
  resolveSafeStoragePath,
} from '../services/storage';
import { CURRENT_SCHEMA_VERSION } from './migration';
import { type DatabaseState, saveState } from './repository';

export interface WorkspaceBackupPayload {
  workspace: DatabaseState['workspaces'][number];
  members: DatabaseState['members'];
  channels: DatabaseState['channels'];
  ideas: DatabaseState['ideas'];
  projects: DatabaseState['projects'];
  researchSources: DatabaseState['researchSources'];
  researchClaims: DatabaseState['researchClaims'];
  scriptVersions: DatabaseState['scriptVersions'];
  storyboardScenes: DatabaseState['storyboardScenes'];
  assets: DatabaseState['assets'];
  platformVariants: DatabaseState['platformVariants'];
  publishJobs: DatabaseState['publishJobs'];
  activityEvents: DatabaseState['activityEvents'];
  auditEvents: DatabaseState['auditEvents'];
  rawAnalyticsBatches: DatabaseState['rawAnalyticsBatches'];
  normalizedMetrics: DatabaseState['normalizedMetrics'];
  analyticsSnapshots: DatabaseState['analyticsSnapshots'];
  comments: DatabaseState['comments'];
  notifications: DatabaseState['notifications'];
}

export interface WorkspaceBackupEnvelope {
  manifest: WorkspaceBackupManifest;
  data: WorkspaceBackupPayload;
}

function getWorkspaceBackupDir(workspaceId: string): string {
  const safeWs = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeWs) throw new Error('Invalid workspace identifier.');
  const dir = path.resolve(getDataDir(), 'workspace-backups', safeWs);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function computePayloadChecksum(data: WorkspaceBackupPayload): string {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

/**
 * Exports a strictly tenant-scoped workspace backup containing ONLY `workspaceId` records
 * plus a media integrity manifest with SHA-256 checksums for every active asset (SEC-03, DATA-04).
 */
export async function createWorkspaceBackup(
  state: DatabaseState,
  workspaceId: string,
  reason = 'manual'
): Promise<{
  filename: string;
  filePath: string;
  manifest: WorkspaceBackupManifest;
}> {
  const workspace = state.workspaces.find((w) => w.id === workspaceId);
  if (!workspace) {
    throw new Error('Workspace not found for backup.');
  }

  const assets = state.assets.filter((a) => a.workspaceId === workspaceId);
  const mediaFiles: WorkspaceBackupMediaEntry[] = [];

  for (const asset of assets) {
    if (asset.deletedAt) continue;
    const abs = resolveSafeStoragePath(asset.storageRelPath);
    if (fs.existsSync(abs)) {
      const stat = fs.statSync(abs);
      const checksumSha256 = await computeFileSha256Stream(abs);
      mediaFiles.push({
        assetId: asset.id,
        storageRelPath: asset.storageRelPath,
        checksumSha256,
        sizeBytes: stat.size,
        detectedMimeType: asset.detectedMimeType,
      });
    }
  }

  const data: WorkspaceBackupPayload = {
    workspace,
    members: state.members.filter((m) => m.workspaceId === workspaceId),
    channels: state.channels.filter((c) => c.workspaceId === workspaceId),
    ideas: state.ideas.filter((i) => i.workspaceId === workspaceId),
    projects: state.projects.filter((p) => p.workspaceId === workspaceId),
    researchSources: state.researchSources.filter((s) => s.workspaceId === workspaceId),
    researchClaims: state.researchClaims.filter((c) => c.workspaceId === workspaceId),
    scriptVersions: state.scriptVersions.filter((sv) => sv.workspaceId === workspaceId),
    storyboardScenes: state.storyboardScenes.filter((sc) => sc.workspaceId === workspaceId),
    assets,
    platformVariants: state.platformVariants.filter((v) => v.workspaceId === workspaceId),
    publishJobs: state.publishJobs.filter((j) => j.workspaceId === workspaceId),
    activityEvents: state.activityEvents.filter((e) => e.workspaceId === workspaceId),
    auditEvents: state.auditEvents.filter((e) => e.workspaceId === workspaceId),
    rawAnalyticsBatches: state.rawAnalyticsBatches.filter((b) => b.workspaceId === workspaceId),
    normalizedMetrics: state.normalizedMetrics.filter((m) => m.workspaceId === workspaceId),
    analyticsSnapshots: state.analyticsSnapshots.filter((s) => s.workspaceId === workspaceId),
    comments: state.comments.filter((c) => c.workspaceId === workspaceId),
    notifications: state.notifications.filter((n) => n.workspaceId === workspaceId),
  };

  const manifest: WorkspaceBackupManifest = {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    workspaceId,
    workspaceName: workspace.name,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    recordCounts: {
      members: data.members.length,
      channels: data.channels.length,
      ideas: data.ideas.length,
      projects: data.projects.length,
      researchSources: data.researchSources.length,
      researchClaims: data.researchClaims.length,
      scriptVersions: data.scriptVersions.length,
      storyboardScenes: data.storyboardScenes.length,
      assets: data.assets.length,
      platformVariants: data.platformVariants.length,
      publishJobs: data.publishJobs.length,
      rawAnalyticsBatches: data.rawAnalyticsBatches.length,
      normalizedMetrics: data.normalizedMetrics.length,
      analyticsSnapshots: data.analyticsSnapshots.length,
      comments: data.comments.length,
    },
    mediaFiles,
    payloadChecksumSha256: computePayloadChecksum(data),
  };

  const envelope: WorkspaceBackupEnvelope = { manifest, data };
  const dir = getWorkspaceBackupDir(workspaceId);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `ws_${safeReason}_${stamp}.json`;
  const filePath = path.join(dir, filename);

  // Copy active media binaries into a companion bundle directory so backups are self-contained (v2.4)
  const mediaBundleDir = `${filePath.replace(/\.json$/, '')}.media`;
  if (mediaFiles.length > 0) {
    fs.mkdirSync(mediaBundleDir, { recursive: true, mode: 0o700 });
    for (const media of mediaFiles) {
      const srcAbs = resolveSafeStoragePath(media.storageRelPath);
      const destAbs = path.resolve(mediaBundleDir, media.storageRelPath);
      if (!destAbs.startsWith(mediaBundleDir + path.sep)) {
        throw new Error('PATH_TRAVERSAL_BLOCKED');
      }
      fs.mkdirSync(path.dirname(destAbs), { recursive: true, mode: 0o700 });
      fs.copyFileSync(srcAbs, destAbs);
      try {
        fs.chmodSync(destAbs, 0o600);
      } catch {
        // ignore chmod on unsupported fs
      }
    }
  }

  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(envelope, null, 2), 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);

  return { filename, filePath, manifest };
}

export function listWorkspaceBackups(workspaceId: string): Array<{
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
  workspaceId: string;
  mediaCount: number;
}> {
  const dir = getWorkspaceBackupDir(workspaceId);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((filename) => {
      const fullPath = path.join(dir, filename);
      const stat = fs.statSync(fullPath);
      let mediaCount = 0;
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Partial<WorkspaceBackupEnvelope>;
        mediaCount = parsed.manifest?.mediaFiles?.length ?? 0;
      } catch {
        mediaCount = 0;
      }
      return {
        filename,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        workspaceId,
        mediaCount,
      };
    })
    .sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1));
}

/**
 * Atomically restores ONLY the specified tenant workspace from its verified backup snapshot (SEC-03, DATA-01, DATA-04).
 * - Rejects cross-tenant backup files or path traversal
 * - Verifies JSON payload SHA-256 checksum
 * - Verifies every referenced media asset exists and matches SHA-256 checksum & size before mutating state
 * - Takes a pre-restore workspace snapshot
 * - Updates in-memory state + persists atomically via saveState() so cache and disk never diverge
 * - Never touches any other tenant workspace, other users, or global sessions
 */
export async function restoreWorkspaceBackup(
  state: DatabaseState,
  workspaceId: string,
  filename: string
): Promise<{
  restored: boolean;
  workspaceId: string;
  preRestoreFilename: string;
  counts: Record<string, number>;
  verifiedMediaCount: number;
}> {
  const dir = getWorkspaceBackupDir(workspaceId);
  const resolved = path.resolve(dir, filename);
  if (!resolved.startsWith(dir + path.sep) || !fs.existsSync(resolved)) {
    throw new Error('Requested workspace backup was not found.');
  }

  let envelope: WorkspaceBackupEnvelope;
  try {
    envelope = JSON.parse(fs.readFileSync(resolved, 'utf8')) as WorkspaceBackupEnvelope;
  } catch {
    throw new Error('Workspace backup file is corrupted JSON and cannot be restored.');
  }

  if (!envelope?.manifest || !envelope?.data || !envelope.data.workspace) {
    throw new Error('Workspace backup file is missing required manifest or data sections.');
  }
  if (envelope.manifest.workspaceId !== workspaceId || envelope.data.workspace.id !== workspaceId) {
    throw new Error('CROSS_TENANT_BACKUP_BLOCKED: Backup belongs to a different workspace.');
  }

  const computedChecksum = computePayloadChecksum(envelope.data);
  if (computedChecksum !== envelope.manifest.payloadChecksumSha256) {
    throw new Error('BACKUP_CHECKSUM_MISMATCH: Workspace backup integrity verification failed.');
  }

  // Verify referenced media files (preferring self-contained companion media bundle; falling back to live storage)
  const mediaBundleDir = `${resolved.replace(/\.json$/, '')}.media`;
  const mediaToRestoreFromBundle: Array<{ srcAbs: string; destAbs: string }> = [];

  for (const media of envelope.manifest.mediaFiles) {
    const liveAbs = resolveSafeStoragePath(media.storageRelPath);
    const bundledAbs = path.resolve(mediaBundleDir, media.storageRelPath);
    const hasBundledCopy =
      bundledAbs.startsWith(mediaBundleDir + path.sep) && fs.existsSync(bundledAbs);
    const verifyAbs = hasBundledCopy ? bundledAbs : liveAbs;

    if (!fs.existsSync(verifyAbs)) {
      throw new Error(
        `BACKUP_MEDIA_MISSING: Referenced asset file ${media.assetId} (${media.storageRelPath}) is missing from backup bundle and storage.`
      );
    }
    const st = fs.statSync(verifyAbs);
    if (st.size !== media.sizeBytes) {
      throw new Error(
        `BACKUP_MEDIA_CORRUPT: Asset ${media.assetId} size mismatch (expected ${media.sizeBytes}, found ${st.size}).`
      );
    }
    const actualHash = await computeFileSha256Stream(verifyAbs);
    if (actualHash !== media.checksumSha256) {
      throw new Error(
        `BACKUP_MEDIA_CORRUPT: Asset ${media.assetId} SHA-256 checksum mismatch.`
      );
    }
    if (hasBundledCopy) {
      mediaToRestoreFromBundle.push({ srcAbs: bundledAbs, destAbs: liveAbs });
    }
  }

  // Ensure every restored record strictly matches target workspaceId
  const belongsToTarget = (item: { workspaceId?: string; id?: string }) =>
    item.workspaceId === workspaceId;

  const preRestore = await createWorkspaceBackup(state, workspaceId, 'pre_restore');

  // Restore any bundled media binaries atomically with rollback on failure
  const restoredMediaBackups: Array<{ destAbs: string; rollbackPath: string | null }> = [];
  try {
    for (const item of mediaToRestoreFromBundle) {
      fs.mkdirSync(path.dirname(item.destAbs), { recursive: true });
      let rollbackPath: string | null = null;
      if (fs.existsSync(item.destAbs)) {
        rollbackPath = `${item.destAbs}.rollback.${crypto.randomBytes(4).toString('hex')}`;
        fs.copyFileSync(item.destAbs, rollbackPath);
      }
      const tmpDest = `${item.destAbs}.restore.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.copyFileSync(item.srcAbs, tmpDest);
      fs.renameSync(tmpDest, item.destAbs);
      restoredMediaBackups.push({ destAbs: item.destAbs, rollbackPath });
    }
  } catch (err) {
    // Roll back any already-replaced live media files
    for (const rb of restoredMediaBackups.reverse()) {
      try {
        if (rb.rollbackPath && fs.existsSync(rb.rollbackPath)) {
          fs.renameSync(rb.rollbackPath, rb.destAbs);
        } else if (fs.existsSync(rb.destAbs)) {
          fs.unlinkSync(rb.destAbs);
        }
      } catch {
        // best-effort rollback
      }
    }
    throw err;
  }

  // Clean up rollback temp files once media restore succeeded
  for (const rb of restoredMediaBackups) {
    if (rb.rollbackPath && fs.existsSync(rb.rollbackPath)) {
      try {
        fs.unlinkSync(rb.rollbackPath);
      } catch {
        // ignore
      }
    }
  }

  // Replace ONLY target workspaceId slices; preserve ALL other workspaces untouched
  state.workspaces = [
    ...state.workspaces.filter((w) => w.id !== workspaceId),
    envelope.data.workspace,
  ];
  state.members = [
    ...state.members.filter((m) => m.workspaceId !== workspaceId),
    ...envelope.data.members.filter(belongsToTarget),
  ];
  state.channels = [
    ...state.channels.filter((c) => c.workspaceId !== workspaceId),
    ...envelope.data.channels.filter(belongsToTarget),
  ];
  state.ideas = [
    ...state.ideas.filter((i) => i.workspaceId !== workspaceId),
    ...envelope.data.ideas.filter(belongsToTarget),
  ];
  state.projects = [
    ...state.projects.filter((p) => p.workspaceId !== workspaceId),
    ...envelope.data.projects.filter(belongsToTarget),
  ];
  state.researchSources = [
    ...state.researchSources.filter((s) => s.workspaceId !== workspaceId),
    ...envelope.data.researchSources.filter(belongsToTarget),
  ];
  state.researchClaims = [
    ...state.researchClaims.filter((c) => c.workspaceId !== workspaceId),
    ...envelope.data.researchClaims.filter(belongsToTarget),
  ];
  state.scriptVersions = [
    ...state.scriptVersions.filter((sv) => sv.workspaceId !== workspaceId),
    ...envelope.data.scriptVersions.filter(belongsToTarget),
  ];
  state.storyboardScenes = [
    ...state.storyboardScenes.filter((sc) => sc.workspaceId !== workspaceId),
    ...envelope.data.storyboardScenes.filter(belongsToTarget),
  ];
  state.assets = [
    ...state.assets.filter((a) => a.workspaceId !== workspaceId),
    ...envelope.data.assets.filter(belongsToTarget),
  ];
  state.platformVariants = [
    ...state.platformVariants.filter((v) => v.workspaceId !== workspaceId),
    ...envelope.data.platformVariants.filter(belongsToTarget),
  ];
  state.publishJobs = [
    ...state.publishJobs.filter((j) => j.workspaceId !== workspaceId),
    ...envelope.data.publishJobs.filter(belongsToTarget),
  ];
  state.activityEvents = [
    ...state.activityEvents.filter((e) => e.workspaceId !== workspaceId),
    ...envelope.data.activityEvents.filter(belongsToTarget),
  ];
  state.auditEvents = [
    ...state.auditEvents.filter((e) => e.workspaceId !== workspaceId),
    ...envelope.data.auditEvents.filter(belongsToTarget),
  ];
  state.rawAnalyticsBatches = [
    ...state.rawAnalyticsBatches.filter((b) => b.workspaceId !== workspaceId),
    ...(envelope.data.rawAnalyticsBatches || []).filter(belongsToTarget),
  ];
  state.normalizedMetrics = [
    ...state.normalizedMetrics.filter((m) => m.workspaceId !== workspaceId),
    ...(envelope.data.normalizedMetrics || []).filter(belongsToTarget),
  ];
  state.analyticsSnapshots = [
    ...state.analyticsSnapshots.filter((s) => s.workspaceId !== workspaceId),
    ...envelope.data.analyticsSnapshots.filter(belongsToTarget),
  ];
  state.comments = [
    ...state.comments.filter((c) => c.workspaceId !== workspaceId),
    ...envelope.data.comments.filter(belongsToTarget),
  ];
  state.notifications = [
    ...state.notifications.filter((n) => n.workspaceId !== workspaceId),
    ...envelope.data.notifications.filter(belongsToTarget),
  ];

  // Atomically commit both disk and in-memory repository cache (DATA-01)
  saveState(state);

  return {
    restored: true,
    workspaceId,
    preRestoreFilename: preRestore.filename,
    counts: envelope.manifest.recordCounts,
    verifiedMediaCount: envelope.manifest.mediaFiles.length,
  };
}
