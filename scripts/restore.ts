import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  acquireDataDirProcessLock,
  getInitializedMarkerPath,
  releaseDataDirProcessLock,
} from '../server/store/repository';
import type { FullInstanceBackupManifest } from './backup';

export interface VerifyBackupResult {
  valid: boolean;
  backupDir: string;
  manifest: FullInstanceBackupManifest;
  verifiedMediaCount: number;
}

export interface RestoreFullBackupResult {
  restored: boolean;
  verifyOnly: boolean;
  backupDir: string;
  targetDataDir: string;
  preRestoreSnapshotDir: string | null;
  verifiedMediaCount: number;
  storeChecksumSha256: string;
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Verifies a full-instance backup bundle (manifest + store.json JSON/checksum/size + every media file checksum/size).
 * Throws immediately on any missing file, checksum mismatch, or boundary violation.
 */
export async function verifyFullInstanceBackup(backupDirInput: string): Promise<VerifyBackupResult> {
  const backupDir = path.resolve(backupDirInput);
  if (!fs.existsSync(backupDir) || !fs.statSync(backupDir).isDirectory()) {
    throw new Error(`BACKUP_NOT_FOUND: Backup directory does not exist: ${backupDir}`);
  }

  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`MANIFEST_MISSING: Missing manifest.json in ${backupDir}`);
  }

  let manifest: FullInstanceBackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as FullInstanceBackupManifest;
  } catch (err) {
    throw new Error(
      `MANIFEST_CORRUPT: Failed to parse manifest.json (${err instanceof Error ? err.message : 'parse error'}).`
    );
  }

  if (
    manifest.formatVersion !== 1 ||
    manifest.storeFilename !== 'store.json' ||
    typeof manifest.storeChecksumSha256 !== 'string' ||
    !Array.isArray(manifest.mediaFiles)
  ) {
    throw new Error('MANIFEST_INVALID: manifest.json is missing required fields.');
  }

  const storePath = path.join(backupDir, 'store.json');
  if (!fs.existsSync(storePath)) {
    throw new Error(`STORE_BACKUP_MISSING: store.json missing in ${backupDir}`);
  }

  const storeStat = fs.statSync(storePath);
  if (storeStat.size !== manifest.storeSizeBytes) {
    throw new Error(
      `STORE_SIZE_MISMATCH: Expected ${manifest.storeSizeBytes} bytes, found ${storeStat.size}.`
    );
  }

  const actualStoreHash = await sha256File(storePath);
  if (actualStoreHash !== manifest.storeChecksumSha256) {
    throw new Error('STORE_CHECKSUM_MISMATCH: store.json SHA-256 verification failed.');
  }

  // Verify JSON parses cleanly
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('store.json root must be a plain object.');
    }
  } catch (err) {
    throw new Error(
      `STORE_JSON_INVALID: store.json is not valid JSON (${err instanceof Error ? err.message : 'parse error'}).`
    );
  }

  // Verify every media binary listed in manifest
  const storageRoot = path.join(backupDir, 'storage');
  for (const media of manifest.mediaFiles) {
    if (
      !media.relPath ||
      media.relPath.includes('\0') ||
      path.isAbsolute(media.relPath) ||
      media.relPath.split(/[\\/]/).includes('..')
    ) {
      throw new Error(`MANIFEST_PATH_TRAVERSAL_BLOCKED: Illegal media path "${media.relPath}"`);
    }
    const mediaAbs = path.resolve(storageRoot, media.relPath);
    if (!mediaAbs.startsWith(storageRoot + path.sep)) {
      throw new Error(`MANIFEST_PATH_TRAVERSAL_BLOCKED: Media path escapes storage root: "${media.relPath}"`);
    }
    if (!fs.existsSync(mediaAbs)) {
      throw new Error(`MEDIA_BACKUP_MISSING: Missing media file "${media.relPath}" in backup.`);
    }
    const lstat = fs.lstatSync(mediaAbs);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      throw new Error(`MEDIA_BACKUP_INVALID: Expected regular file for "${media.relPath}".`);
    }
    if (lstat.size !== media.sizeBytes) {
      throw new Error(
        `MEDIA_SIZE_MISMATCH: "${media.relPath}" expected ${media.sizeBytes} bytes, found ${lstat.size}.`
      );
    }
    const actualMediaHash = await sha256File(mediaAbs);
    if (actualMediaHash !== media.sha256) {
      throw new Error(`MEDIA_CHECKSUM_MISMATCH: "${media.relPath}" SHA-256 verification failed.`);
    }
  }

  return {
    valid: true,
    backupDir,
    manifest,
    verifiedMediaCount: manifest.mediaFiles.length,
  };
}

/**
 * Restores a verified full-instance backup into `targetDataDir`.
 * - Verifies manifest + store + ALL media checksums BEFORE touching `targetDataDir`
 * - Acquires single-writer lock on `targetDataDir` so a live running server cannot be overwritten
 * - Stages restore and preserves a pre-restore safety snapshot so failed restores leave live data intact
 */
export async function restoreFullInstanceBackup(options: {
  backupDir: string;
  targetDataDir: string;
  verifyOnly?: boolean;
  skipProcessLock?: boolean;
  onCommitStep?: (
    step: 'storage_installed' | 'store_installed' | 'marker_staged' | 'marker_installed'
  ) => void;
}): Promise<RestoreFullBackupResult> {
  const verified = await verifyFullInstanceBackup(options.backupDir);
  const targetDataDir = path.resolve(options.targetDataDir);

  if (options.verifyOnly) {
    return {
      restored: false,
      verifyOnly: true,
      backupDir: verified.backupDir,
      targetDataDir,
      preRestoreSnapshotDir: null,
      verifiedMediaCount: verified.verifiedMediaCount,
      storeChecksumSha256: verified.manifest.storeChecksumSha256,
    };
  }

  fs.mkdirSync(targetDataDir, { recursive: true, mode: 0o700 });

  let lockHeld = false;
  if (!options.skipProcessLock) {
    acquireDataDirProcessLock(targetDataDir);
    lockHeld = true;
  }

  const stageId = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const stagedStorePath = path.join(targetDataDir, `.restore-store-${stageId}.tmp`);
  const stagedStorageDir = path.join(targetDataDir, `.restore-storage-${stageId}.tmp`);
  const stagedInitMarkerPath = path.join(targetDataDir, `.restore-init-${stageId}.tmp`);

  const liveStorePath = path.join(targetDataDir, 'store.json');
  const liveStorageDir = path.join(targetDataDir, 'storage');
  const initMarkerPath = getInitializedMarkerPath(targetDataDir);

  let hadOriginalStore = false;
  let hadOriginalStorage = false;
  let hadOriginalInitMarker = false;
  let originalInitMarkerBytes: Buffer | null = null;

  let preRestoreSnapshotDir: string | null = null;
  let storageMovedToSnapshot = false;
  let storageInstalled = false;
  let storeInstalled = false;
  let initMarkerWritten = false;

  try {
    let initMarkerLstat: fs.Stats | null = null;
    try {
      initMarkerLstat = fs.lstatSync(initMarkerPath);
    } catch (statErr) {
      if ((statErr as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw statErr;
      }
    }

    if (initMarkerLstat) {
      if (initMarkerLstat.isSymbolicLink()) {
        throw new Error(
          `INVALID_INIT_MARKER: Refusing restore because .store.initialized is a symbolic link (${initMarkerPath}).`
        );
      }
      if (!initMarkerLstat.isFile()) {
        throw new Error(
          `INVALID_INIT_MARKER: Refusing restore because .store.initialized is not a regular file (${initMarkerPath}).`
        );
      }
    }

    hadOriginalStore = fs.existsSync(liveStorePath);
    hadOriginalStorage = fs.existsSync(liveStorageDir);
    hadOriginalInitMarker = Boolean(initMarkerLstat);
    originalInitMarkerBytes = hadOriginalInitMarker ? fs.readFileSync(initMarkerPath) : null;
    // 1. Stage verified store.json & media binaries inside targetDataDir (same filesystem for atomic rename)
    fs.copyFileSync(path.join(verified.backupDir, 'store.json'), stagedStorePath);
    try {
      fs.chmodSync(stagedStorePath, 0o600);
    } catch {
      // ignore
    }

    fs.mkdirSync(stagedStorageDir, { recursive: true, mode: 0o700 });
    for (const media of verified.manifest.mediaFiles) {
      const srcAbs = path.resolve(verified.backupDir, 'storage', media.relPath);
      const dstAbs = path.resolve(stagedStorageDir, media.relPath);
      if (!dstAbs.startsWith(stagedStorageDir + path.sep)) {
        throw new Error(`RESTORE_PATH_TRAVERSAL_BLOCKED: ${media.relPath}`);
      }
      fs.mkdirSync(path.dirname(dstAbs), { recursive: true, mode: 0o700 });
      fs.copyFileSync(srcAbs, dstAbs);
      try {
        fs.chmodSync(dstAbs, 0o600);
      } catch {
        // ignore
      }
    }

    // 2. Snapshot existing live store, storage, and init marker before any live path is replaced
    if (hadOriginalStore || hadOriginalStorage || hadOriginalInitMarker) {
      const snapStamp = new Date().toISOString().replace(/[:.]/g, '-');
      preRestoreSnapshotDir = path.join(targetDataDir, `.pre-restore-${snapStamp}`);
      fs.mkdirSync(preRestoreSnapshotDir, { recursive: true, mode: 0o700 });
      if (hadOriginalStore) {
        fs.copyFileSync(liveStorePath, path.join(preRestoreSnapshotDir, 'store.json'));
      }
      if (hadOriginalInitMarker && originalInitMarkerBytes !== null) {
        fs.writeFileSync(path.join(preRestoreSnapshotDir, '.store.initialized'), originalInitMarkerBytes, {
          mode: 0o600,
        });
      }
      if (hadOriginalStorage) {
        fs.renameSync(liveStorageDir, path.join(preRestoreSnapshotDir, 'storage'));
        storageMovedToSnapshot = true;
      }
    }

    // 3. Journaled commit: install storage, install store.json, stage+fsync+rename initialization marker
    fs.renameSync(stagedStorageDir, liveStorageDir);
    storageInstalled = true;
    options.onCommitStep?.('storage_installed');

    fs.renameSync(stagedStorePath, liveStorePath);
    storeInstalled = true;
    options.onCommitStep?.('store_installed');

    const markerFd = fs.openSync(stagedInitMarkerPath, 'wx', 0o600);
    try {
      fs.writeSync(markerFd, new Date().toISOString(), 0, 'utf8');
      fs.fsyncSync(markerFd);
    } finally {
      fs.closeSync(markerFd);
    }
    options.onCommitStep?.('marker_staged');

    fs.renameSync(stagedInitMarkerPath, initMarkerPath);
    initMarkerWritten = true;
    options.onCommitStep?.('marker_installed');

    return {
      restored: true,
      verifyOnly: false,
      backupDir: verified.backupDir,
      targetDataDir,
      preRestoreSnapshotDir,
      verifiedMediaCount: verified.verifiedMediaCount,
      storeChecksumSha256: verified.manifest.storeChecksumSha256,
    };
  } catch (err) {
    // Journaled rollback: restore exact pre-restore state while preserving .pre-restore-* snapshot
    // Track every rollback failure explicitly; never silently swallow rollback errors.
    const rollbackFailures: string[] = [];

    if (initMarkerWritten) {
      try {
        if (hadOriginalInitMarker && originalInitMarkerBytes !== null) {
          fs.writeFileSync(initMarkerPath, originalInitMarkerBytes, { mode: 0o600 });
        } else if (!hadOriginalInitMarker && fs.existsSync(initMarkerPath)) {
          fs.unlinkSync(initMarkerPath);
        }
      } catch (rbErr) {
        rollbackFailures.push(`marker: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
      }
    }

    if (storeInstalled) {
      try {
        if (hadOriginalStore && preRestoreSnapshotDir) {
          const snapStore = path.join(preRestoreSnapshotDir, 'store.json');
          if (!fs.existsSync(snapStore)) {
            throw new Error(`Missing pre-restore store snapshot at ${snapStore}`);
          }
          fs.copyFileSync(snapStore, liveStorePath);
        } else if (!hadOriginalStore && fs.existsSync(liveStorePath)) {
          fs.unlinkSync(liveStorePath);
        }
      } catch (rbErr) {
        rollbackFailures.push(`store: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
      }
    }

    if (storageInstalled) {
      try {
        if (fs.existsSync(liveStorageDir)) {
          fs.rmSync(liveStorageDir, { recursive: true, force: true });
        }
      } catch (rbErr) {
        rollbackFailures.push(`storage_remove: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
      }
    }

    if (storageMovedToSnapshot && preRestoreSnapshotDir) {
      const movedStorage = path.join(preRestoreSnapshotDir, 'storage');
      if (fs.existsSync(movedStorage) && !fs.existsSync(liveStorageDir)) {
        try {
          fs.cpSync(movedStorage, liveStorageDir, { recursive: true });
        } catch (rbErr) {
          rollbackFailures.push(`storage_restore: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
        }
      }
    }

    for (const tmpPath of [stagedInitMarkerPath, stagedStorePath]) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (cleanupErr) {
        rollbackFailures.push(
          `staging_cleanup(${path.basename(tmpPath)}): ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`
        );
      }
    }
    try {
      if (fs.existsSync(stagedStorageDir)) fs.rmSync(stagedStorageDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      rollbackFailures.push(
        `staging_cleanup(storage): ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`
      );
    }

    if (rollbackFailures.length > 0) {
      const origMsg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `RESTORE_ROLLBACK_INCOMPLETE: Original commit error (${origMsg}); failed rollback operations: ${rollbackFailures.join('; ')}. Pre-restore snapshot preserved at ${preRestoreSnapshotDir ?? 'none'}.`,
        { cause: err }
      );
    }

    throw err;
  } finally {
    try {
      if (fs.existsSync(stagedInitMarkerPath)) fs.unlinkSync(stagedInitMarkerPath);
    } catch {
      // ignore if already reported in catch
    }
    if (lockHeld) {
      releaseDataDirProcessLock(targetDataDir);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  let backupDir = '';
  let targetDataDir = process.env.TARGET_DATA_DIR || '';
  let verifyOnly = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--backup-dir' && args[i + 1]) {
      backupDir = args[++i];
    } else if (args[i] === '--target-dir' && args[i + 1]) {
      targetDataDir = args[++i];
    } else if (args[i] === '--verify-only') {
      verifyOnly = true;
    }
  }

  if (!backupDir) {
    console.error(
      'Usage: tsx scripts/restore.ts --backup-dir <path-to-backup> [--target-dir <path>] [--verify-only]'
    );
    process.exit(1);
  }
  if (!verifyOnly && !targetDataDir) {
    console.error(
      'ERROR: Provide --target-dir <path> explicitly (for safety, restore never overwrites DATA_DIR implicitly).'
    );
    process.exit(1);
  }

  const result = await restoreFullInstanceBackup({
    backupDir,
    targetDataDir: targetDataDir || path.resolve('.restore-verify-noop'),
    verifyOnly,
  });

  console.log(JSON.stringify(result, null, 2));
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
