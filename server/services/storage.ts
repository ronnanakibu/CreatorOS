import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logStructured } from '../middleware/security';

let legacyStorageDirWarned = false;

/**
 * Canonical data directory resolver (DATA-05):
 * Uses `DATA_DIR` first, with backward-compatible fallback to legacy `STORAGE_DIR`.
 */
export function getDataDir(): string {
  if (process.env.DATA_DIR && process.env.DATA_DIR.trim()) {
    return path.resolve(process.env.DATA_DIR.trim());
  }
  if (process.env.STORAGE_DIR && process.env.STORAGE_DIR.trim()) {
    if (!legacyStorageDirWarned && process.env.NODE_ENV !== 'test') {
      legacyStorageDirWarned = true;
      logStructured('warn', 'deprecated_env_var', {
        deprecated: 'STORAGE_DIR',
        canonical: 'DATA_DIR',
        message: 'STORAGE_DIR is deprecated; please set DATA_DIR instead.',
      });
    }
    return path.resolve(process.env.STORAGE_DIR.trim());
  }
  return path.resolve(process.cwd(), '.data');
}

export function getPrivateStorageRoot(): string {
  return path.resolve(getDataDir(), 'storage');
}

// Keep exported constant for backward-compatible imports (points to initial resolved storage root)
export const PRIVATE_STORAGE_ROOT = getPrivateStorageRoot();

export const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB

export const VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
]);

const EXTENSION_ALLOWED_MIMES: Record<string, string[]> = {
  '.mp4': ['video/mp4'],
  '.m4v': ['video/mp4', 'video/x-m4v'],
  '.mov': ['video/quicktime', 'video/mp4'],
  '.webm': ['video/webm'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.webp': ['image/webp'],
  '.mp3': ['audio/mpeg'],
  '.wav': ['audio/wav'],
  '.m4a': ['audio/mp4', 'video/mp4'],
  '.ogg': ['audio/ogg'],
  '.srt': ['application/x-subrip'],
  '.vtt': ['text/vtt'],
  '.txt': ['text/plain'],
  '.md': ['text/markdown', 'text/plain'],
  '.pdf': ['application/pdf'],
};

export function ensureStorageDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup errors
  }
}

/**
 * Resolves a relative storage path safely inside private storage root using
 * path.resolve + realpath symlink verification + trailing path.sep confinement.
 */
export function resolveSafeStoragePath(relPath: string): string {
  if (!relPath || typeof relPath !== 'string' || relPath.includes('\0')) {
    throw new Error('PATH_TRAVERSAL_BLOCKED');
  }
  if (path.isAbsolute(relPath)) {
    throw new Error('PATH_TRAVERSAL_BLOCKED');
  }
  const root = getPrivateStorageRoot();
  ensureStorageDir(root);
  const realRoot = fs.realpathSync(root);
  const resolved = path.resolve(realRoot, relPath);
  if (!resolved.startsWith(realRoot + path.sep)) {
    throw new Error('PATH_TRAVERSAL_BLOCKED');
  }

  // Block symlinks at the target itself (even dangling symlinks)
  try {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw new Error('SYMLINK_ESCAPE_BLOCKED');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  // Walk up to deepest existing path/ancestor and verify realpath stays within realRoot
  let current = resolved;
  while (current !== realRoot) {
    if (fs.existsSync(current)) {
      const realCurrent = fs.realpathSync(current);
      if (realCurrent !== realRoot && !realCurrent.startsWith(realRoot + path.sep)) {
        throw new Error('SYMLINK_ESCAPE_BLOCKED');
      }
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error('PATH_TRAVERSAL_BLOCKED');
    }
    current = parent;
  }

  return resolved;
}

export function deleteStoredFile(relPath: string): boolean {
  try {
    const abs = resolveSafeStoragePath(relPath);
    if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Validates that an ISO-BMFF container (MP4/MOV/M4V/M4A) has valid top-level box framing
 * starting with `ftyp` and contains a `moov` or `mdat` box (prevents spoofed text/junk files).
 */
function hasValidIsoBmffStructure(filePath: string, fileSize: number): {
  valid: boolean;
  majorBrand: string;
} {
  if (fileSize < 16) return { valid: false, majorBrand: '' };
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const read = fs.readSync(fd, header, 0, 16, 0);
    if (read < 12) return { valid: false, majorBrand: '' };
    const boxType = header.toString('ascii', 4, 8);
    if (boxType !== 'ftyp') return { valid: false, majorBrand: '' };
    const majorBrand = header.toString('ascii', 8, 12);

    // Walk top-level ISO-BMFF boxes (bounded iterations) to ensure file is structurally intact
    let offset = 0;
    let foundStructuralBox = false;
    let boxesVisited = 0;
    const boxHeader = Buffer.alloc(16);

    while (offset + 8 <= fileSize && boxesVisited < 64) {
      const n = fs.readSync(fd, boxHeader, 0, Math.min(16, fileSize - offset), offset);
      if (n < 8) break;
      const size32 = boxHeader.readUInt32BE(0);
      const type = boxHeader.toString('ascii', 4, 8);
      if (!/^[\x20-\x7e]{4}$/.test(type)) {
        return { valid: false, majorBrand };
      }
      if (type === 'moov' || type === 'mdat' || type === 'moof') {
        foundStructuralBox = true;
      }
      let boxSize = size32;
      if (size32 === 1) {
        if (n < 16) return { valid: false, majorBrand };
        boxSize = Number(boxHeader.readBigUInt64BE(8));
      } else if (size32 === 0) {
        boxSize = fileSize - offset;
      }
      if (boxSize < 8 || offset + boxSize > fileSize) {
        return { valid: false, majorBrand };
      }
      offset += boxSize;
      boxesVisited += 1;
      if (foundStructuralBox && boxesVisited >= 2) {
        return { valid: true, majorBrand };
      }
    }

    return { valid: foundStructuralBox, majorBrand };
  } finally {
    fs.closeSync(fd);
  }
}

function isValidUtf8TextFile(filePath: string, sampleBytes = 8192): { valid: boolean; sample: string } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(sampleBytes);
    const bytesRead = fs.readSync(fd, buf, 0, sampleBytes, 0);
    if (bytesRead <= 0) return { valid: false, sample: '' };
    const slice = buf.subarray(0, bytesRead);
    // Reject binary NUL bytes or excessive non-printable control characters
    let controlCount = 0;
    for (let i = 0; i < slice.length; i++) {
      const b = slice[i];
      if (b === 0x00) return { valid: false, sample: '' };
      if (b < 0x09 || (b > 0x0d && b < 0x20)) {
        controlCount += 1;
      }
    }
    if (controlCount > Math.max(4, Math.floor(slice.length * 0.02))) {
      return { valid: false, sample: '' };
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(slice);
    return { valid: true, sample: text };
  } catch {
    return { valid: false, sample: '' };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Authoritatively inspects file magic bytes and container structure on the server (SEC-04).
 * NEVER trusts client-declared Content-Type or falls back to `declaredMime`.
 */
export function detectMimeFromMagicBytes(
  filePath: string,
  _declaredMime: string,
  ext: string
): string | null {
  const stat = fs.statSync(filePath);
  if (stat.size <= 0) return null;

  const fd = fs.openSync(filePath, 'r');
  let buf: Buffer;
  let bytesRead = 0;
  try {
    buf = Buffer.alloc(32);
    bytesRead = fs.readSync(fd, buf, 0, 32, 0);
  } finally {
    fs.closeSync(fd);
  }

  // ISO-BMFF containers (MP4, MOV, M4V, M4A)
  if (bytesRead >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const structure = hasValidIsoBmffStructure(filePath, stat.size);
    if (!structure.valid) {
      return null;
    }
    const brand = structure.majorBrand.trim();
    if (ext === '.m4a' || brand === 'M4A') return 'audio/mp4';
    if (ext === '.mov' || brand === 'qt') return 'video/quicktime';
    if (ext === '.m4v') return 'video/x-m4v';
    return 'video/mp4';
  }

  // WebM / Matroska EBML header
  if (bytesRead >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'video/webm';
  }

  // PNG
  if (
    bytesRead >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG
  if (bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // WEBP
  if (
    bytesRead >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }

  // WAV
  if (
    bytesRead >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return 'audio/wav';
  }

  // PDF
  if (bytesRead >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') {
    return 'application/pdf';
  }

  // MP3 (ID3 tag or MPEG frame sync)
  if (
    bytesRead >= 3 &&
    (buf.toString('ascii', 0, 3) === 'ID3' ||
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0x00))
  ) {
    return 'audio/mpeg';
  }

  // OGG
  if (bytesRead >= 4 && buf.toString('ascii', 0, 4) === 'OggS') {
    return 'audio/ogg';
  }

  // Strictly validated UTF-8 text/subtitle formats (only for text extensions)
  if (ext === '.vtt' || ext === '.srt' || ext === '.txt' || ext === '.md') {
    const textCheck = isValidUtf8TextFile(filePath);
    if (!textCheck.valid) return null;
    if (ext === '.vtt') {
      const normalized = textCheck.sample.replace(/^\uFEFF/, '').trimStart();
      if (!normalized.startsWith('WEBVTT')) return null;
      return 'text/vtt';
    }
    if (ext === '.srt') return 'application/x-subrip';
    if (ext === '.md') return 'text/markdown';
    return 'text/plain';
  }

  return null;
}

/**
 * Computes SHA-256 via streaming read without buffering entire media files in memory (MEDIA-01).
 */
export function computeFileSha256Stream(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => reject(err));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function isVideoMimeType(mimeType: string | null | undefined): boolean {
  if (!mimeType) return false;
  return VIDEO_MIME_TYPES.has(mimeType.toLowerCase().split(';')[0].trim());
}

/**
 * Streaming upload validation (SEC-04, MEDIA-01).
 * Rejects spoofed files where magic bytes/container structure do not match the declared extension.
 */
export async function validateUploadedFileAsync(
  originalName: string,
  declaredMime: string,
  sizeBytes: number,
  tempFilePath: string
): Promise<
  | { ok: true; detectedMime: string; checksumSha256: string; safeExt: string }
  | { ok: false; code: string; message: string }
> {
  const ext = path.extname(originalName).toLowerCase();
  const allowedMimesForExt = EXTENSION_ALLOWED_MIMES[ext];
  if (!allowedMimesForExt) {
    return {
      ok: false,
      code: 'UNSUPPORTED_EXTENSION',
      message: `Unsupported file extension "${ext || '(none)'}". Allowed types: video (mp4, mov, webm, m4v), images (png, jpg, webp), audio (mp3, wav, m4a, ogg), subtitles/docs (srt, vtt, txt, md, pdf).`,
    };
  }

  if (sizeBytes <= 0) {
    return {
      ok: false,
      code: 'EMPTY_FILE',
      message: 'Uploaded file is empty (0 bytes).',
    };
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      message: `File exceeds maximum size limit of ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB.`,
    };
  }

  const detectedMime = detectMimeFromMagicBytes(tempFilePath, declaredMime, ext);
  if (!detectedMime) {
    return {
      ok: false,
      code: 'INVALID_FILE_SIGNATURE',
      message: `File contents failed server-side magic-byte and container validation for "${ext}" (client Content-Type is not trusted).`,
    };
  }

  if (!allowedMimesForExt.includes(detectedMime)) {
    return {
      ok: false,
      code: 'MIME_EXTENSION_MISMATCH',
      message: `Detected file content (${detectedMime}) does not match extension "${ext}".`,
    };
  }

  const checksumSha256 = await computeFileSha256Stream(tempFilePath);
  return {
    ok: true,
    detectedMime,
    checksumSha256,
    safeExt: ext,
  };
}

/**
 * Synchronous wrapper kept only for legacy callers/unit tests; new routes use validateUploadedFileAsync().
 */
export function validateUploadedFile(
  originalName: string,
  declaredMime: string,
  sizeBytes: number,
  tempFilePath: string
): { ok: true; detectedMime: string; checksumSha256: string; safeExt: string } | { ok: false; message: string } {
  const ext = path.extname(originalName).toLowerCase();
  const allowedMimesForExt = EXTENSION_ALLOWED_MIMES[ext];
  if (!allowedMimesForExt) {
    return {
      ok: false,
      message: `Unsupported file extension "${ext || '(none)'}".`,
    };
  }
  if (sizeBytes <= 0) {
    return { ok: false, message: 'Uploaded file is empty (0 bytes).' };
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return { ok: false, message: `File exceeds maximum size limit of ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB.` };
  }
  const detectedMime = detectMimeFromMagicBytes(tempFilePath, declaredMime, ext);
  if (!detectedMime || !allowedMimesForExt.includes(detectedMime)) {
    return {
      ok: false,
      message: `File contents failed server-side signature validation for "${ext}" (detected: ${detectedMime || 'unknown'}).`,
    };
  }
  // Bounded streaming chunk loop using fd so even sync helper avoids reading 250MB at once
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(tempFilePath, 'r');
  try {
    const chunk = Buffer.alloc(65536);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return {
    ok: true,
    detectedMime,
    checksumSha256: hash.digest('hex'),
    safeExt: ext,
  };
}

export function persistUploadedFile(
  tempFilePath: string,
  workspaceId: string,
  assetId: string,
  safeExt: string
): string {
  const safeWorkspaceSegment = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeAssetSegment = assetId.replace(/[^a-zA-Z0-9_-]/g, '');
  const relPath = path.join(safeWorkspaceSegment, `${safeAssetSegment}${safeExt}`);
  const destPath = resolveSafeStoragePath(relPath);
  ensureStorageDir(path.dirname(destPath));
  try {
    fs.renameSync(tempFilePath, destPath);
  } catch {
    fs.copyFileSync(tempFilePath, destPath);
    safeUnlink(tempFilePath);
  }
  return relPath;
}
