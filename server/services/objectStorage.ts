import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { createAssetAccessToken } from '../auth/security';
import {
  deleteStoredFile,
  ensureStorageDir,
  getPrivateStorageRoot,
  persistUploadedFile,
  resolveSafeStoragePath,
  safeUnlink,
} from './storage';

export interface ObjectStorageHealth {
  driver: 'local' | 'gcs';
  ready: boolean;
  status: 'READY' | 'NOT_PROVISIONED' | 'DEGRADED';
  detail: string;
}

export interface ObjectStorageAdapter {
  readonly driver: 'local' | 'gcs';
  putFileFromTemp(params: {
    tempFilePath: string;
    workspaceId: string;
    assetId: string;
    safeExt: string;
    contentType: string;
  }): Promise<{ storageRelPath: string }>;
  createReadStream(
    storageRelPath: string,
    range?: { start: number; end: number }
  ): Promise<{ stream: Readable; sizeBytes: number }>;
  stat(storageRelPath: string): Promise<{ exists: boolean; sizeBytes: number }>;
  deleteObject(storageRelPath: string): Promise<boolean>;
  getSignedDownloadUrl(params: {
    assetId: string;
    workspaceId: string;
    userId: string;
    storageRelPath: string;
    disposition: 'inline' | 'attachment';
    ttlSeconds?: number;
  }): Promise<{ url: string; expiresInSec: number; driver: 'local' | 'gcs' }>;
  checkHealth(): Promise<ObjectStorageHealth>;
}

/**
 * Local private filesystem object storage adapter for development, tests,
 * and single-node local Docker verification.
 */
export class LocalPrivateObjectStorage implements ObjectStorageAdapter {
  readonly driver = 'local' as const;

  async putFileFromTemp(params: {
    tempFilePath: string;
    workspaceId: string;
    assetId: string;
    safeExt: string;
    contentType: string;
  }): Promise<{ storageRelPath: string }> {
    const storageRelPath = persistUploadedFile(
      params.tempFilePath,
      params.workspaceId,
      params.assetId,
      params.safeExt
    );
    return { storageRelPath };
  }

  async createReadStream(
    storageRelPath: string,
    range?: { start: number; end: number }
  ): Promise<{ stream: Readable; sizeBytes: number }> {
    const absPath = resolveSafeStoragePath(storageRelPath);
    const stat = fs.statSync(absPath);
    const stream = range
      ? fs.createReadStream(absPath, { start: range.start, end: range.end })
      : fs.createReadStream(absPath);
    return { stream, sizeBytes: stat.size };
  }

  async stat(storageRelPath: string): Promise<{ exists: boolean; sizeBytes: number }> {
    try {
      const absPath = resolveSafeStoragePath(storageRelPath);
      if (!fs.existsSync(absPath)) return { exists: false, sizeBytes: 0 };
      const st = fs.statSync(absPath);
      return { exists: true, sizeBytes: st.size };
    } catch {
      return { exists: false, sizeBytes: 0 };
    }
  }

  async deleteObject(storageRelPath: string): Promise<boolean> {
    return deleteStoredFile(storageRelPath);
  }

  async getSignedDownloadUrl(params: {
    assetId: string;
    workspaceId: string;
    userId: string;
    storageRelPath: string;
    disposition: 'inline' | 'attachment';
    ttlSeconds?: number;
  }): Promise<{ url: string; expiresInSec: number; driver: 'local' | 'gcs' }> {
    const ttl = params.ttlSeconds ?? 300;
    const token = createAssetAccessToken(
      params.assetId,
      params.workspaceId,
      params.userId,
      params.disposition,
      ttl
    );
    const rawApiBase = process.env.API_URL?.trim();
    const apiBase =
      rawApiBase && /^https?:\/\//i.test(rawApiBase) ? rawApiBase.replace(/\/+$/, '') : '';
    return {
      url: `${apiBase}/api/v1/assets/stream?token=${encodeURIComponent(token)}`,
      expiresInSec: ttl,
      driver: 'local',
    };
  }

  async checkHealth(): Promise<ObjectStorageHealth> {
    try {
      const root = getPrivateStorageRoot();
      ensureStorageDir(root);
      const probeFile = path.join(root, `.healthcheck.${process.pid}.tmp`);
      fs.writeFileSync(probeFile, 'ok', 'utf8');
      safeUnlink(probeFile);
      return {
        driver: 'local',
        ready: true,
        status: 'READY',
        detail: `Private local storage writable at ${root}.`,
      };
    } catch (error) {
      return {
        driver: 'local',
        ready: false,
        status: 'DEGRADED',
        detail: error instanceof Error ? error.message : 'Local private storage is not writable.',
      };
    }
  }
}

export interface GcsClientConfig {
  bucketName: string;
  signingEmail?: string;
  signingPrivateKey?: string;
  accessTokenProvider?: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

/**
 * Production private Google Cloud Storage (GCS) adapter (DATA-03).
 * Uses V4 signed URLs and authenticated GCS JSON/XML REST streaming without making objects public.
 * Reports `NOT_PROVISIONED` honestly when GCS_BUCKET_NAME is absent.
 */
export class GcsObjectStorage implements ObjectStorageAdapter {
  readonly driver = 'gcs' as const;
  private readonly bucketName: string;
  private readonly signingEmail: string;
  private readonly signingPrivateKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly accessTokenProvider?: () => Promise<string>;

  constructor(config: GcsClientConfig) {
    this.bucketName = config.bucketName.trim();
    this.signingEmail = (config.signingEmail || '').trim();
    this.signingPrivateKey = (config.signingPrivateKey || '').replace(/\\n/g, '\n');
    this.fetchImpl = config.fetchImpl || fetch;
    this.accessTokenProvider = config.accessTokenProvider;
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessTokenProvider) {
      return this.accessTokenProvider();
    }
    if (process.env.GCS_ACCESS_TOKEN?.trim()) {
      return process.env.GCS_ACCESS_TOKEN.trim();
    }
    // Cloud Run / GCE Metadata server ADC token fetch
    const resp = await this.fetchImpl(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' } }
    );
    if (!resp.ok) {
      throw new Error(`GCS ADC token fetch failed (${resp.status}). Provision GCS service account credentials.`);
    }
    const json = (await resp.json()) as { access_token?: string };
    if (!json.access_token) {
      throw new Error('GCS metadata token response omitted access_token.');
    }
    return json.access_token;
  }

  private normalizeObjectKey(relPath: string): string {
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (cleaned.includes('..')) {
      throw new Error('PATH_TRAVERSAL_BLOCKED');
    }
    return cleaned;
  }

  /**
   * Generates a real GCS V4 Signed URL using RSA-SHA256 service account key.
   */
  generateV4SignedUrl(objectKey: string, ttlSeconds = 300, method: 'GET' | 'PUT' = 'GET'): string {
    if (!this.bucketName) {
      throw new Error('GCS_BUCKET_NAME is not configured.');
    }
    if (!this.signingEmail || !this.signingPrivateKey) {
      throw new Error('GCS_SIGNING_EMAIL and GCS_SIGNING_PRIVATE_KEY are required for V4 signed URLs.');
    }
    const now = new Date();
    const datestamp = now.toISOString().slice(0, 10).replace(/-/g, '');
    const timestamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const credentialScope = `${datestamp}/auto/storage/goog4_request`;
    const credential = `${this.signingEmail}/${credentialScope}`;
    const host = 'storage.googleapis.com';
    const canonicalUri = `/${encodeURIComponent(this.bucketName)}/${objectKey
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/')}`;

    const queryParams = new URLSearchParams([
      ['X-Goog-Algorithm', 'GOOG4-RSA-SHA256'],
      ['X-Goog-Credential', credential],
      ['X-Goog-Date', timestamp],
      ['X-Goog-Expires', String(Math.min(604800, Math.max(60, ttlSeconds)))],
      ['X-Goog-SignedHeaders', 'host'],
    ]);
    const canonicalQuery = Array.from(queryParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const canonicalHeaders = `host:${host}\n`;
    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const canonicalRequestHash = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
    const stringToSign = ['GOOG4-RSA-SHA256', timestamp, credentialScope, canonicalRequestHash].join('\n');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(stringToSign);
    const signature = signer.sign(this.signingPrivateKey, 'hex');

    return `https://${host}${canonicalUri}?${canonicalQuery}&X-Goog-Signature=${signature}`;
  }

  async putFileFromTemp(params: {
    tempFilePath: string;
    workspaceId: string;
    assetId: string;
    safeExt: string;
    contentType: string;
  }): Promise<{ storageRelPath: string }> {
    const safeWorkspace = params.workspaceId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeAsset = params.assetId.replace(/[^a-zA-Z0-9_-]/g, '');
    const objectKey = `${safeWorkspace}/${safeAsset}${params.safeExt}`;
    const token = await this.getAccessToken();
    const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
      this.bucketName
    )}/o?uploadType=media&name=${encodeURIComponent(objectKey)}`;

    const fileStream = fs.createReadStream(params.tempFilePath);
    try {
      const resp = await this.fetchImpl(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': params.contentType,
        },
        body: fileStream as unknown as BodyInit,
        // @ts-expect-error Node fetch requires duplex: 'half' when streaming request body
        duplex: 'half',
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`GCS upload failed (${resp.status}): ${errText.slice(0, 200)}`);
      }
      return { storageRelPath: objectKey };
    } finally {
      safeUnlink(params.tempFilePath);
    }
  }

  async createReadStream(
    storageRelPath: string,
    range?: { start: number; end: number }
  ): Promise<{ stream: Readable; sizeBytes: number }> {
    const objectKey = this.normalizeObjectKey(storageRelPath);
    const token = await this.getAccessToken();
    const meta = await this.stat(objectKey);
    if (!meta.exists) {
      throw new Error('Asset object not found in GCS bucket.');
    }
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
      this.bucketName
    )}/o/${encodeURIComponent(objectKey)}?alt=media`;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (range) {
      headers.Range = `bytes=${range.start}-${range.end}`;
    }
    const resp = await this.fetchImpl(url, { headers });
    if (!resp.ok || !resp.body) {
      throw new Error(`GCS download stream failed (${resp.status}).`);
    }
    const { Readable: NodeReadable } = await import('node:stream');
    return {
      stream: NodeReadable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream),
      sizeBytes: meta.sizeBytes,
    };
  }

  async stat(storageRelPath: string): Promise<{ exists: boolean; sizeBytes: number }> {
    const objectKey = this.normalizeObjectKey(storageRelPath);
    const token = await this.getAccessToken();
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
      this.bucketName
    )}/o/${encodeURIComponent(objectKey)}`;
    const resp = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (resp.status === 404) return { exists: false, sizeBytes: 0 };
    if (!resp.ok) throw new Error(`GCS stat failed (${resp.status}).`);
    const json = (await resp.json()) as { size?: string };
    return { exists: true, sizeBytes: Number(json.size || 0) };
  }

  async deleteObject(storageRelPath: string): Promise<boolean> {
    const objectKey = this.normalizeObjectKey(storageRelPath);
    const token = await this.getAccessToken();
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
      this.bucketName
    )}/o/${encodeURIComponent(objectKey)}`;
    const resp = await this.fetchImpl(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return resp.ok || resp.status === 404;
  }

  async getSignedDownloadUrl(params: {
    assetId: string;
    workspaceId: string;
    userId: string;
    storageRelPath: string;
    disposition: 'inline' | 'attachment';
    ttlSeconds?: number;
  }): Promise<{ url: string; expiresInSec: number; driver: 'local' | 'gcs' }> {
    const ttl = params.ttlSeconds ?? 300;
    const objectKey = this.normalizeObjectKey(params.storageRelPath);
    if (this.signingEmail && this.signingPrivateKey) {
      return {
        url: this.generateV4SignedUrl(objectKey, ttl, 'GET'),
        expiresInSec: ttl,
        driver: 'gcs',
      };
    }
    // Fallback to authenticated server-streamed proxy token if service-account signing key is not mounted
    const token = createAssetAccessToken(
      params.assetId,
      params.workspaceId,
      params.userId,
      params.disposition,
      ttl
    );
    return {
      url: `/api/v1/assets/stream?token=${encodeURIComponent(token)}`,
      expiresInSec: ttl,
      driver: 'gcs',
    };
  }

  async checkHealth(): Promise<ObjectStorageHealth> {
    if (!this.bucketName) {
      return {
        driver: 'gcs',
        ready: false,
        status: 'NOT_PROVISIONED',
        detail: 'GCS_BUCKET_NAME is not configured.',
      };
    }
    try {
      const token = await this.getAccessToken();
      const resp = await this.fetchImpl(
        `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucketName)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!resp.ok) {
        return {
          driver: 'gcs',
          ready: false,
          status: 'DEGRADED',
          detail: `GCS bucket check returned HTTP ${resp.status}.`,
        };
      }
      return {
        driver: 'gcs',
        ready: true,
        status: 'READY',
        detail: `Private GCS bucket "${this.bucketName}" reachable.`,
      };
    } catch (error) {
      return {
        driver: 'gcs',
        ready: false,
        status: 'NOT_PROVISIONED',
        detail: error instanceof Error ? error.message : 'GCS credentials unavailable.',
      };
    }
  }
}

export function getObjectStorageAdapter(env: NodeJS.ProcessEnv = process.env): ObjectStorageAdapter {
  const driver = (env.OBJECT_STORAGE_DRIVER || 'local').trim().toLowerCase();
  if (driver === 'local') {
    return new LocalPrivateObjectStorage();
  }
  if (driver === 'gcs') {
    if (env.NODE_ENV === 'production' && env.ALLOW_DEFERRED_CLOUD_DRIVERS !== 'true') {
      throw new Error(
        'UNSUPPORTED_STORAGE_DRIVER: OBJECT_STORAGE_DRIVER=gcs is deferred and disabled in personal single-instance production mode. Use OBJECT_STORAGE_DRIVER=local.'
      );
    }
    return new GcsObjectStorage({
      bucketName: env.GCS_BUCKET_NAME || '',
      signingEmail: env.GCS_SIGNING_EMAIL,
      signingPrivateKey: env.GCS_SIGNING_PRIVATE_KEY,
    });
  }
  throw new Error(
    `UNSUPPORTED_STORAGE_DRIVER: Unknown OBJECT_STORAGE_DRIVER="${driver}". Supported driver in personal mode: local.`
  );
}
