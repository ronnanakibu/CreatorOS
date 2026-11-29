import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../server/services/storage';
import { verifyFullInstanceBackup } from './restore';

export interface FullBackupMediaEntry {
  relPath: string;
  sizeBytes: number;
  sha256: string;
}

export interface FullInstanceBackupManifest {
  formatVersion: 1;
  appVersion: string;
  createdAt: string;
  schemaVersion: number | null;
  storeFilename: 'store.json';
  storeSizeBytes: number;
  storeChecksumSha256: string;
  recordCounts: Record<string, number>;
  mediaFiles: FullBackupMediaEntry[];
  totalMediaBytes: number;
}

export interface InvalidBackupCandidate {
  name: string;
  reason: string;
}

export interface FullBackupResult {
  backupDir: string;
  manifestPath: string;
  manifest: FullInstanceBackupManifest;
  prunedBackups: string[];
  invalidCandidates: InvalidBackupCandidate[];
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

function validateStorageRoot(dataDir: string, srcStorageDir: string): void {
  if (!fs.existsSync(srcStorageDir)) return;
  const rootLstat = fs.lstatSync(srcStorageDir);
  if (rootLstat.isSymbolicLink()) {
    throw new Error(`SYMLINK_IN_STORAGE_BLOCKED: Refusing to follow symlinked storage root at ${srcStorageDir}`);
  }
  if (!rootLstat.isDirectory()) {
    throw new Error(`INVALID_STORAGE_ROOT: Expected directory at ${srcStorageDir}`);
  }
  const realDataDir = fs.realpathSync(dataDir);
  const realStorageDir = fs.realpathSync(srcStorageDir);
  if (realStorageDir !== realDataDir && !realStorageDir.startsWith(realDataDir + path.sep)) {
    throw new Error(`STORAGE_BOUNDARY_VIOLATION: Storage root resolves outside DATA_DIR: ${srcStorageDir}`);
  }
}

function walkFilesSafely(rootDir: string, currentDir: string = rootDir, acc: string[] = []): string[] {
  if (!fs.existsSync(currentDir)) return acc;
  if (currentDir === rootDir) {
    const rootLstat = fs.lstatSync(rootDir);
    if (rootLstat.isSymbolicLink()) {
      throw new Error(`SYMLINK_IN_STORAGE_BLOCKED: Refusing to follow symlinked storage root at ${rootDir}`);
    }
    if (!rootLstat.isDirectory()) {
      throw new Error(`INVALID_STORAGE_ROOT: Expected directory at ${rootDir}`);
    }
  }
  const realRoot = fs.realpathSync(rootDir);
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const lstat = fs.lstatSync(fullPath);
    if (lstat.isSymbolicLink()) {
      throw new Error(`SYMLINK_IN_STORAGE_BLOCKED: Refusing to follow symlink at ${fullPath}`);
    }
    const realFull = fs.realpathSync(fullPath);
    if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
      throw new Error(`STORAGE_BOUNDARY_VIOLATION: Path escaped storage root: ${fullPath}`);
    }
    if (lstat.isDirectory()) {
      walkFilesSafely(rootDir, fullPath, acc);
    } else if (lstat.isFile()) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function writeFileAtomicFsync(filePath: string, content: string, mode = 0o600): void {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmpPath, 'wx', mode);
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

export function parsePositiveRetentionCount(raw: unknown, source = 'retentionCount'): number {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(
      `INVALID_RETENTION_COUNT: ${source} must be a positive integer (>= 1); received "${String(raw)}".`
    );
  }
  return num;
}

/**
 * Creates a full verified backup of Creator OS DATA_DIR (store.json + all private storage/ media)
 * with SHA-256 manifest, strict permissions, and non-destructive retention pruning.
 */
export async function createFullInstanceBackup(options: {
  dataDir?: string;
  backupRoot?: string;
  retentionCount?: number;
} = {}): Promise<FullBackupResult> {
  const retentionCount =
    options.retentionCount !== undefined
      ? parsePositiveRetentionCount(options.retentionCount, 'retentionCount')
      : parsePositiveRetentionCount(process.env.BACKUP_RETENTION_COUNT || '14', 'BACKUP_RETENTION_COUNT');

  const dataDir = path.resolve(options.dataDir || getDataDir());
  const storePath = path.join(dataDir, 'store.json');
  if (!fs.existsSync(storePath)) {
    throw new Error(`BACKUP_SOURCE_MISSING: Cannot find store.json at ${storePath}`);
  }

  // Validate store.json parses cleanly BEFORE copying
  const rawStore = fs.readFileSync(storePath, 'utf8');
  let parsedStore: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawStore) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Root JSON is not an object.');
    }
    parsedStore = parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `BACKUP_SOURCE_CORRUPT: store.json failed JSON validation (${err instanceof Error ? err.message : 'parse error'}). Refusing to back up corrupt store.`
    );
  }

  const backupRoot = path.resolve(
    options.backupRoot || process.env.BACKUP_DIR || path.join(dataDir, 'full-backups')
  );
  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const finalName = `creator-os-backup-${stamp}`;
  const stagingDir = path.join(backupRoot, `.staging-${finalName}-${crypto.randomBytes(3).toString('hex')}`);
  const finalDir = path.join(backupRoot, finalName);

  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });

  try {
    // 1. Copy store.json and compute checksum
    const destStorePath = path.join(stagingDir, 'store.json');
    fs.copyFileSync(storePath, destStorePath);
    try {
      fs.chmodSync(destStorePath, 0o600);
    } catch {
      // ignore chmod errors on unsupported fs
    }
    const storeStat = fs.statSync(destStorePath);
    const storeChecksumSha256 = await sha256File(destStorePath);

    // 2. Copy all private storage media files and compute SHA-256 per file
    const srcStorageDir = path.join(dataDir, 'storage');
    validateStorageRoot(dataDir, srcStorageDir);
    const destStorageDir = path.join(stagingDir, 'storage');
    const mediaFiles: FullBackupMediaEntry[] = [];
    let totalMediaBytes = 0;

    if (fs.existsSync(srcStorageDir)) {
      const files = walkFilesSafely(srcStorageDir).sort();
      for (const srcAbs of files) {
        const relPath = path.relative(srcStorageDir, srcAbs).split(path.sep).join('/');
        if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
          throw new Error(`INVALID_MEDIA_RELPATH: ${relPath}`);
        }
        const destAbs = path.resolve(destStorageDir, relPath);
        if (!destAbs.startsWith(destStorageDir + path.sep)) {
          throw new Error(`BACKUP_PATH_TRAVERSAL_BLOCKED: ${relPath}`);
        }
        fs.mkdirSync(path.dirname(destAbs), { recursive: true, mode: 0o700 });
        fs.copyFileSync(srcAbs, destAbs);
        try {
          fs.chmodSync(destAbs, 0o600);
        } catch {
          // ignore
        }
        const st = fs.statSync(destAbs);
        const sha256 = await sha256File(destAbs);
        mediaFiles.push({ relPath, sizeBytes: st.size, sha256 });
        totalMediaBytes += st.size;
      }
    }

    // 3. Build record count summary
    const recordCounts: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsedStore)) {
      if (Array.isArray(value)) {
        recordCounts[key] = value.length;
      }
    }

    const manifest: FullInstanceBackupManifest = {
      formatVersion: 1,
      appVersion: '2.4.0-personal',
      createdAt: new Date().toISOString(),
      schemaVersion: typeof parsedStore.schemaVersion === 'number' ? parsedStore.schemaVersion : null,
      storeFilename: 'store.json',
      storeSizeBytes: storeStat.size,
      storeChecksumSha256,
      recordCounts,
      mediaFiles,
      totalMediaBytes,
    };

    const manifestPath = path.join(stagingDir, 'manifest.json');
    writeFileAtomicFsync(manifestPath, JSON.stringify(manifest, null, 2), 0o600);

    // 4. Atomically promote staging directory to final backup directory
    fs.renameSync(stagingDir, finalDir);
    try {
      fs.chmodSync(finalDir, 0o700);
    } catch {
      // ignore
    }

    // 5. Verify newly generated backup integrity BEFORE pruning any older backups
    await verifyFullInstanceBackup(finalDir);

    // 6. Non-destructive retention pruning:
    //    - Validate every candidate with verifyFullInstanceBackup()
    //    - Count ONLY fully verified backups toward retention quota
    //    - Preserve malformed/corrupt candidates for investigation (reported in invalidCandidates)
    //    - Never prune finalDir or leave < 1 verified good backup
    const effectiveRetention = Math.max(1, retentionCount);
    const prunedBackups: string[] = [];
    const invalidCandidates: InvalidBackupCandidate[] = [];
    const candidateDirs = fs
      .readdirSync(backupRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('creator-os-backup-'))
      .sort((a, b) => b.name.localeCompare(a.name));

    const verifiedDirs: Array<{ name: string; fullPath: string }> = [];
    for (const entry of candidateDirs) {
      const fullPath = path.join(backupRoot, entry.name);
      if (fullPath === finalDir) {
        verifiedDirs.push({ name: entry.name, fullPath });
        continue;
      }
      try {
        await verifyFullInstanceBackup(fullPath);
        verifiedDirs.push({ name: entry.name, fullPath });
      } catch (verifyErr) {
        invalidCandidates.push({
          name: entry.name,
          reason: verifyErr instanceof Error ? verifyErr.message : String(verifyErr),
        });
      }
    }

    if (verifiedDirs.length > effectiveRetention) {
      const toRemove = verifiedDirs.slice(effectiveRetention).filter((d) => d.fullPath !== finalDir);
      for (const old of toRemove) {
        fs.rmSync(old.fullPath, { recursive: true, force: true });
        prunedBackups.push(old.name);
      }
    }

    return {
      backupDir: finalDir,
      manifestPath: path.join(finalDir, 'manifest.json'),
      manifest,
      prunedBackups,
      invalidCandidates,
    };
  } catch (err) {
    // Clean up failed staging directory without touching any prior backups
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

async function main() {
  const args = process.argv.slice(2);
  let dataDir = process.env.DATA_DIR;
  let backupRoot = process.env.BACKUP_DIR;
  let retentionCount: number | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && args[i + 1]) {
      dataDir = args[++i];
    } else if (args[i] === '--backup-dir' && args[i + 1]) {
      backupRoot = args[++i];
    } else if (args[i] === '--retention' || args[i] === '--retain') {
      const val = args[i + 1];
      if (!val) {
        throw new Error(`INVALID_RETENTION_COUNT: ${args[i]} requires a positive integer value.`);
      }
      retentionCount = parsePositiveRetentionCount(val, args[i]);
      i++;
    }
  }

  const result = await createFullInstanceBackup({ dataDir, backupRoot, retentionCount });
  console.log(
    JSON.stringify(
      {
        status: 'backup_created',
        backupDir: result.backupDir,
        storeChecksumSha256: result.manifest.storeChecksumSha256,
        mediaCount: result.manifest.mediaFiles.length,
        totalMediaBytes: result.manifest.totalMediaBytes,
        prunedBackups: result.prunedBackups,
        invalidCandidates: result.invalidCandidates,
      },
      null,
      2
    )
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
