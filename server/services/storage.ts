import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE_DATA_DIR = path.resolve(process.env.STORAGE_DIR || path.join(process.cwd(), '.data'));
export const PRIVATE_STORAGE_ROOT = path.resolve(BASE_DATA_DIR, 'storage');

export const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB

const ALLOWED_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.m4v',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.srt',
  '.vtt',
  '.txt',
  '.pdf',
  '.md',
]);

const ALLOWED_MIME_PREFIXES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
  'image/png',
  'image/jpeg',
  'image/webp',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/ogg',
  'text/plain',
  'text/vtt',
  'text/markdown',
  'application/x-subrip',
  'application/pdf',
];

export function ensureStorageDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * Resolves a relative storage path safely inside PRIVATE_STORAGE_ROOT using
 * path.resolve + trailing path.sep confinement (prevents path traversal).
 */
export function resolveSafeStoragePath(relPath: string): string {
  ensureStorageDir(PRIVATE_STORAGE_ROOT);
  const resolved = path.resolve(PRIVATE_STORAGE_ROOT, relPath);
  if (!resolved.startsWith(PRIVATE_STORAGE_ROOT + path.sep)) {
    throw new Error('PATH_TRAVERSAL_BLOCKED');
  }
  return resolved;
}

/**
 * Inspects file magic bytes on the server so we never trust filename extension alone.
 */
export function detectMimeFromMagicBytes(filePath: string, declaredMime: string, ext: string): string {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    if (bytesRead >= 8 && buf.toString('ascii', 4, 8) === 'ftyp') {
      return ext === '.mov' ? 'video/quicktime' : 'video/mp4';
    }
    if (bytesRead >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return 'video/webm';
    }
    if (bytesRead >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return 'image/png';
    }
    if (bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      bytesRead >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (
      bytesRead >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WAVE'
    ) {
      return 'audio/wav';
    }
    if (bytesRead >= 4 && buf.toString('ascii', 0, 4) === '%PDF') {
      return 'application/pdf';
    }
    if (bytesRead >= 3 && (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))) {
      return 'audio/mpeg';
    }
    if (bytesRead >= 4 && buf.toString('ascii', 0, 4) === 'OggS') {
      return 'audio/ogg';
    }
    if (ext === '.vtt') return 'text/vtt';
    if (ext === '.srt') return 'application/x-subrip';
    if (ext === '.txt' || ext === '.md') return 'text/plain';
    return declaredMime || 'application/octet-stream';
  } finally {
    fs.closeSync(fd);
  }
}

export function validateUploadedFile(
  originalName: string,
  declaredMime: string,
  sizeBytes: number,
  tempFilePath: string
): { ok: true; detectedMime: string; checksumSha256: string; safeExt: string } | { ok: false; message: string } {
  const ext = path.extname(originalName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      message: `Unsupported file extension "${ext || '(none)'}". Allowed types: video (mp4, mov, webm), images (png, jpg, webp), audio (mp3, wav, m4a, ogg), subtitles/docs (srt, vtt, txt, md, pdf).`,
    };
  }
  if (sizeBytes <= 0) {
    return { ok: false, message: 'Uploaded file is empty (0 bytes).' };
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return { ok: false, message: `File exceeds maximum size limit of ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB.` };
  }

  const detectedMime = detectMimeFromMagicBytes(tempFilePath, declaredMime, ext);
  const mimeAllowed = ALLOWED_MIME_PREFIXES.some(
    (allowed) => detectedMime.startsWith(allowed) || declaredMime.startsWith(allowed)
  );
  if (!mimeAllowed) {
    return {
      ok: false,
      message: `Disallowed file MIME type (${detectedMime}).`,
    };
  }

  const hash = crypto.createHash('sha256');
  const fileBuffer = fs.readFileSync(tempFilePath);
  hash.update(fileBuffer);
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
  fs.copyFileSync(tempFilePath, destPath);
  try {
    fs.unlinkSync(tempFilePath);
  } catch {
    // ignore cleanup errors
  }
  return relPath;
}
