import fs from 'node:fs';
import {
  isInstagramProfessionalAccountType,
  type AnalyticsSnapshot,
  type Asset,
  type CommentRecord,
  type PlatformKey,
  type PlatformVariant,
  type PublishJob,
  type SocialConnectionRecord,
} from '../../shared/domain';
import { decryptSecretToken, encryptSecretToken } from '../auth/crypto';
import type { DatabaseState } from '../store/repository';
import { newId } from '../store/repository';
import {
  checkProjectFactLedgerReadiness,
  validatePlatformMetadata,
} from './domainLogic';
import {
  getMetaGraphApiVersion,
  getPlatformOAuthCallbackUrl,
  isOfficialApiAvailableForPlatform,
  isPlatformServerConfigured,
  isTikTokAppAudited,
} from './socialCapabilities';
import { isVideoMimeType, resolveSafeStoragePath } from './storage';

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  json: () => Promise<any>;
  text: () => Promise<string>;
}

export type HttpTransport = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer | Uint8Array;
  }
) => Promise<HttpResponseLike>;

const defaultTransport: HttpTransport = (url, init) =>
  fetch(url, init as RequestInit) as unknown as Promise<HttpResponseLike>;

export class SocialAdapterError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly retryAfterMs: number | null;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    retryable = false,
    retryAfterMs: number | null = null
  ) {
    super(message);
    this.name = 'SocialAdapterError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(res: HttpResponseLike): number | null {
  const raw = res.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return dateMs - Date.now();
  }
  return null;
}

export interface TikTokChunkPlan {
  chunkSize: number;
  totalChunkCount: number;
  ranges: Array<{ index: number; start: number; end: number; length: number }>;
}

const TIKTOK_MIN_CHUNK = 5 * 1024 * 1024; // 5 MB
const TIKTOK_DEFAULT_CHUNK = 10 * 1024 * 1024; // 10 MB (within 5 MB - 64 MB)
const TIKTOK_MAX_FINAL_CHUNK = 128 * 1024 * 1024; // 128 MB

/**
 * Computes TikTok Content Posting API compliant chunking (INT-04):
 * - Files <= 5 MB upload in a single chunk of exact file size.
 * - Larger files use standard chunks of 5 MB - 64 MB (default 10 MB), with final chunk
 *   allowed up to 128 MB (merged if trailing remainder < 5 MB).
 */
export function planTikTokUploadChunks(
  videoSizeBytes: number,
  preferredChunkSize = TIKTOK_DEFAULT_CHUNK
): TikTokChunkPlan {
  if (!Number.isInteger(videoSizeBytes) || videoSizeBytes <= 0) {
    throw new SocialAdapterError('INVALID_VIDEO_SIZE', 'Video file must be non-empty (> 0 bytes).', 400, false);
  }
  if (videoSizeBytes <= TIKTOK_MIN_CHUNK) {
    return {
      chunkSize: videoSizeBytes,
      totalChunkCount: 1,
      ranges: [{ index: 0, start: 0, end: videoSizeBytes - 1, length: videoSizeBytes }],
    };
  }

  const chunkSize = Math.min(64 * 1024 * 1024, Math.max(TIKTOK_MIN_CHUNK, preferredChunkSize));
  const fullChunks = Math.floor(videoSizeBytes / chunkSize);
  const remainder = videoSizeBytes % chunkSize;

  const ranges: Array<{ index: number; start: number; end: number; length: number }> = [];
  if (remainder === 0) {
    for (let i = 0; i < fullChunks; i++) {
      const start = i * chunkSize;
      const end = start + chunkSize - 1;
      ranges.push({ index: i, start, end, length: chunkSize });
    }
  } else if (remainder < TIKTOK_MIN_CHUNK && chunkSize + remainder <= TIKTOK_MAX_FINAL_CHUNK) {
    // Merge trailing small remainder (< 5 MB) into the final chunk (up to 128 MB permitted by TikTok)
    for (let i = 0; i < fullChunks - 1; i++) {
      const start = i * chunkSize;
      const end = start + chunkSize - 1;
      ranges.push({ index: i, start, end, length: chunkSize });
    }
    const lastStart = (fullChunks - 1) * chunkSize;
    ranges.push({
      index: fullChunks - 1,
      start: lastStart,
      end: videoSizeBytes - 1,
      length: videoSizeBytes - lastStart,
    });
  } else {
    for (let i = 0; i < fullChunks; i++) {
      const start = i * chunkSize;
      const end = start + chunkSize - 1;
      ranges.push({ index: i, start, end, length: chunkSize });
    }
    const lastStart = fullChunks * chunkSize;
    ranges.push({
      index: fullChunks,
      start: lastStart,
      end: videoSizeBytes - 1,
      length: videoSizeBytes - lastStart,
    });
  }

  return {
    chunkSize,
    totalChunkCount: ranges.length,
    ranges,
  };
}

function readByteRangeFromSource(
  source: { filePath?: string; buffer?: Buffer },
  start: number,
  length: number
): Buffer {
  if (source.buffer) {
    return source.buffer.subarray(start, start + length);
  }
  if (!source.filePath) {
    throw new SocialAdapterError('MEDIA_SOURCE_MISSING', 'No media file path or buffer provided.', 400, false);
  }
  const fd = fs.openSync(source.filePath, 'r');
  try {
    const out = Buffer.allocUnsafe(length);
    const bytesRead = fs.readSync(fd, out, 0, length, start);
    return bytesRead === length ? out : out.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

export interface PublishPreflightResult {
  ok: true;
  connection: SocialConnectionRecord;
  asset: Asset;
  variant: PlatformVariant;
  assetFilePath: string;
}

/**
 * Authoritative preflight validation for Official API publishing (PUBLISH-01, PUBLISH-02).
 * Invoked BOTH at enqueue time AND again inside the worker before contacting any external API.
 */
export function validateOfficialPublishPreflight(params: {
  state: DatabaseState;
  workspaceId: string;
  job: PublishJob;
  requireFileOnDisk?: boolean;
}): PublishPreflightResult {
  const { state, workspaceId, job } = params;
  const workspace = state.workspaces.find((w) => w.id === workspaceId);
  if (!workspace) {
    throw new SocialAdapterError('WORKSPACE_DELETED', 'Workspace no longer exists.', 404, false);
  }
  if (workspace.isDemo) {
    throw new SocialAdapterError(
      'DEMO_PUBLISH_BLOCKED',
      'Official API publishing is blocked in the isolated Demo Workspace.',
      403,
      false
    );
  }
  if (job.workspaceId !== workspaceId) {
    throw new SocialAdapterError('CROSS_TENANT_BLOCKED', 'Publish job does not belong to this workspace.', 403, false);
  }
  if (job.deliveryMode !== 'OFFICIAL_API') {
    throw new SocialAdapterError(
      'WRONG_DELIVERY_MODE',
      'Publish job is configured for Manual Upload, not Official API.',
      400,
      false
    );
  }
  if (!job.userConfirmedLivePublish) {
    throw new SocialAdapterError(
      'LIVE_PUBLISH_CONFIRMATION_REQUIRED',
      'Explicit user confirmation is required before publishing via Official API.',
      400,
      false
    );
  }

  const project = state.projects.find((p) => p.id === job.projectId && p.workspaceId === workspaceId);
  if (!project) {
    throw new SocialAdapterError('PROJECT_NOT_FOUND', 'Linked project not found in this workspace.', 404, false);
  }

  const projectClaims = state.researchClaims.filter(
    (c) => c.workspaceId === workspaceId && c.projectId === project.id
  );
  const factCheck = checkProjectFactLedgerReadiness(projectClaims);
  if (!factCheck.ok) {
    throw new SocialAdapterError(
      factCheck.code || 'UNVERIFIED_CLAIMS_BLOCKED',
      factCheck.message || 'Unverified claims block publishing.',
      400,
      false
    );
  }

  const connection = state.socialConnections.find(
    (c) => c.workspaceId === workspaceId && c.platform === job.platform
  );
  if (!connection || connection.status !== 'CONNECTED') {
    throw new SocialAdapterError(
      'ACCOUNT_NOT_CONNECTED',
      `${job.platform} account is not connected (${connection?.status || 'NOT_CONNECTED'}).`,
      403,
      false
    );
  }

  const tiktokMode = job.tiktokPublishMode || 'DIRECT_POST';
  const avail = isOfficialApiAvailableForPlatform(job.platform, [connection], tiktokMode);
  if (!avail.available) {
    throw new SocialAdapterError('CAPABILITY_UNAVAILABLE', avail.reason, 403, false);
  }
  if (
    job.platform === 'tiktok' &&
    tiktokMode === 'DIRECT_POST' &&
    (job.tiktokPrivacyLevel || 'SELF_ONLY') !== 'SELF_ONLY' &&
    process.env.TIKTOK_APP_AUDITED !== 'true'
  ) {
    throw new SocialAdapterError(
      'TIKTOK_AUDIT_REQUIRED',
      'TikTok Direct Post non-private visibility requires an audited TikTok app (TIKTOK_APP_AUDITED=true). Select SELF_ONLY or INBOX_DRAFT.',
      403,
      false
    );
  }

  // Asset ownership, type, and detected video MIME check (SEC-04, PUBLISH-01)
  const asset = state.assets.find(
    (a) => a.id === job.assetId && a.workspaceId === workspaceId && !a.deletedAt
  );
  if (!asset) {
    throw new SocialAdapterError(
      'BLOCKED_ASSET',
      'A non-deleted video asset from this workspace is required before publishing.',
      400,
      false
    );
  }
  if (asset.assetType !== 'MASTER_VIDEO' && asset.assetType !== 'PLATFORM_VIDEO') {
    throw new SocialAdapterError(
      'INVALID_PUBLISH_ASSET_TYPE',
      `Asset "${asset.originalName}" has type "${asset.assetType}"; only MASTER_VIDEO or PLATFORM_VIDEO assets may be published.`,
      400,
      false
    );
  }
  if (!isVideoMimeType(asset.detectedMimeType)) {
    throw new SocialAdapterError(
      'INVALID_PUBLISH_ASSET_MIME',
      `Asset "${asset.originalName}" has detected MIME "${asset.detectedMimeType}", which is not a valid video container.`,
      400,
      false
    );
  }

  const assetFilePath = resolveSafeStoragePath(asset.storageRelPath);
  if (params.requireFileOnDisk !== false && !fs.existsSync(assetFilePath)) {
    throw new SocialAdapterError(
      'ASSET_FILE_MISSING',
      'Video asset binary file is missing from private storage.',
      404,
      false
    );
  }

  // Variant ownership, project linkage, approval state, and platform metadata validation (PUBLISH-02)
  const variant = state.platformVariants.find(
    (v) =>
      v.id === job.variantId &&
      v.workspaceId === workspaceId &&
      v.projectId === job.projectId &&
      v.platform === job.platform
  );
  if (!variant) {
    throw new SocialAdapterError(
      'BLOCKED_METADATA',
      'Approved platform metadata variant belonging to this project and platform is required.',
      400,
      false
    );
  }
  if (variant.approvalState !== 'APPROVED') {
    throw new SocialAdapterError(
      'METADATA_NOT_APPROVED',
      `Platform metadata variant for ${job.platform} must be APPROVED before Official API publishing (current: ${variant.approvalState}).`,
      400,
      false
    );
  }
  const issues = validatePlatformMetadata(job.platform, variant.manual);
  const errors = issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new SocialAdapterError(
      'BLOCKED_METADATA',
      `Platform metadata validation failed: ${errors.map((e) => e.message).join(' ')}`,
      400,
      false
    );
  }

  return { ok: true, connection, asset, variant, assetFilePath };
}

export interface OAuthAuthorizationRequest {
  platform: PlatformKey;
  state: string;
  codeChallenge: string;
  requestOrigin?: string;
}

export function buildPlatformOAuthUrl(req: OAuthAuthorizationRequest): {
  url: string;
  redirectUri: string;
  scopes: string[];
} {
  if (!isPlatformServerConfigured(req.platform)) {
    throw new SocialAdapterError(
      'PLATFORM_NOT_CONFIGURED',
      `${req.platform.toUpperCase()} server OAuth credentials are not configured. Add the required environment variables on the server first.`,
      503,
      false
    );
  }

  const redirectUri = getPlatformOAuthCallbackUrl(req.platform, req.requestOrigin);

  if (req.platform === 'youtube') {
    const scopes = [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/yt-analytics.readonly',
      'https://www.googleapis.com/auth/youtube.force-ssl',
    ];
    const params = new URLSearchParams({
      client_id: process.env.YOUTUBE_CLIENT_ID!,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: scopes.join(' '),
      state: req.state,
      code_challenge: req.codeChallenge,
      code_challenge_method: 'S256',
    });
    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      redirectUri,
      scopes,
    };
  }

  if (req.platform === 'instagram') {
    const metaVersion = getMetaGraphApiVersion();
    // Includes pages_show_list (Page->IG discovery) and pages_read_engagement (comment moderation) (META-02)
    const scopes = [
      'pages_show_list',
      'pages_read_engagement',
      'instagram_basic',
      'instagram_content_publish',
      'instagram_manage_insights',
      'instagram_manage_comments',
    ];
    const params = new URLSearchParams({
      client_id: process.env.META_APP_ID!,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(','),
      state: req.state,
    });
    return {
      url: `https://www.facebook.com/${metaVersion}/dialog/oauth?${params.toString()}`,
      redirectUri,
      scopes,
    };
  }

  // TikTok OAuth v2 with PKCE
  const scopes = ['user.info.basic', 'video.list', 'video.upload', 'video.publish'];
  const params = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY!,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(','),
    state: req.state,
    code_challenge: req.codeChallenge,
    code_challenge_method: 'S256',
  });
  return {
    url: `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`,
    redirectUri,
    scopes,
  };
}

export interface ExchangedOAuthResult {
  accountId: string;
  accountHandle: string;
  accountName: string;
  accountType: SocialConnectionRecord['accountType'];
  grantedScopes: string[];
  accessToken: string;
  refreshToken: string | null;
  expiresInSec: number | null;
  appAudited: boolean;
}

export const REQUIRED_META_CORE_PERMISSIONS = ['pages_show_list', 'instagram_basic'] as const;
export const REQUIRED_META_ALL_PERMISSIONS = [
  'pages_show_list',
  'pages_read_engagement',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
  'instagram_manage_comments',
] as const;

export interface DiscoveredInstagramAccount {
  pageId: string;
  pageName: string;
  accountId: string;
  accountHandle: string;
  accountName: string;
  accountType: SocialConnectionRecord['accountType'];
}

export function normalizeInstagramAccountType(
  rawType?: unknown
): SocialConnectionRecord['accountType'] {
  const normalized = typeof rawType === 'string' ? rawType.trim().toUpperCase() : '';
  if (normalized === 'BUSINESS') return 'PROFESSIONAL_BUSINESS';
  if (normalized === 'CREATOR' || normalized === 'MEDIA_CREATOR') return 'PROFESSIONAL_CREATOR';
  if (normalized === 'PERSONAL') return 'PERSONAL';
  return 'UNKNOWN';
}

async function parseJsonResponseSafely(
  res: HttpResponseLike,
  contextLabel: string
): Promise<{ parsed: any; rawText: string }> {
  if (typeof res.text === 'function') {
    const rawText = await res.text();
    if (!rawText) return { parsed: {}, rawText: '' };
    try {
      return { parsed: JSON.parse(rawText), rawText };
    } catch {
      throw new SocialAdapterError(
        'INSTAGRAM_ACCOUNT_DISCOVERY_FAILED',
        `${contextLabel} returned malformed JSON (HTTP ${res.status}).`,
        502,
        res.status >= 500
      );
    }
  }
  try {
    const parsed = await res.json();
    return { parsed: parsed ?? {}, rawText: '' };
  } catch {
    throw new SocialAdapterError(
      'INSTAGRAM_ACCOUNT_DISCOVERY_FAILED',
      `${contextLabel} returned malformed JSON (HTTP ${res.status}).`,
      502,
      res.status >= 500
    );
  }
}

function throwMetaGraphError(
  status: number,
  body: any,
  fallbackCode: string,
  contextLabel: string
): never {
  const errObj = body?.error && typeof body.error === 'object' ? body.error : {};
  const metaCode = typeof errObj.code === 'number' ? errObj.code : null;
  const metaSubcode = typeof errObj.error_subcode === 'number' ? errObj.error_subcode : null;
  const metaType = typeof errObj.type === 'string' ? errObj.type : null;
  const rawMsg = typeof errObj.message === 'string' ? errObj.message : '';
  const safeMsg = rawMsg.replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]');

  const detail = [
    `HTTP ${status}`,
    metaType ? `type=${metaType}` : null,
    metaCode !== null ? `code=${metaCode}` : null,
    metaSubcode !== null ? `subcode=${metaSubcode}` : null,
    safeMsg ? `message=${safeMsg}` : null,
  ]
    .filter(Boolean)
    .join(', ');

  if (status === 429 || metaCode === 4 || metaCode === 17 || metaCode === 32 || metaCode === 613) {
    throw new SocialAdapterError(
      'META_RATE_LIMITED',
      `${contextLabel} rate limited by Meta Graph API (${detail}).`,
      429,
      true
    );
  }

  if (
    status === 404 ||
    metaCode === 803 ||
    (metaCode === 100 && /does not exist|unsupported get request/i.test(safeMsg))
  ) {
    throw new SocialAdapterError(
      'META_PAGE_NOT_FOUND',
      `${contextLabel} target was not found (${detail}).`,
      404,
      false
    );
  }

  if (
    status === 401 ||
    status === 403 ||
    metaCode === 10 ||
    metaCode === 190 ||
    (metaCode !== null && metaCode >= 200 && metaCode <= 299)
  ) {
    throw new SocialAdapterError(
      fallbackCode === 'META_PAGE_ACCESS_DENIED' ? 'META_PAGE_ACCESS_DENIED' : 'META_PAGE_PERMISSION_MISSING',
      `${contextLabel} denied due to missing Meta permissions or authorization (${detail}).`,
      403,
      false
    );
  }

  throw new SocialAdapterError(
    fallbackCode,
    `${contextLabel} failed (${detail}).`,
    status >= 500 ? 502 : 400,
    status >= 500
  );
}

async function transportWithTimeout(
  transport: HttpTransport,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string | Buffer | Uint8Array },
  timeoutMs = 15_000
): Promise<HttpResponseLike> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      transport(url, init),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new SocialAdapterError(
              'META_GRAPH_TIMEOUT',
              'Meta Graph API request timed out.',
              504,
              true
            )
          );
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new SocialAdapterError(
        'META_GRAPH_TIMEOUT',
        'Meta Graph API request timed out.',
        504,
        true
      );
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function verifyMetaPermissions(
  params: { metaVersion: string; accessToken: string },
  transport: HttpTransport = defaultTransport
): Promise<{ grantedScopes: string[]; missingPermissions: string[] }> {
  const permUrl = `https://graph.facebook.com/${params.metaVersion}/me/permissions?access_token=${encodeURIComponent(
    params.accessToken
  )}`;
  const permRes = await transportWithTimeout(transport, permUrl, { method: 'GET' });
  const { parsed: permJson } = await parseJsonResponseSafely(permRes, 'Meta /me/permissions');
  if (!permRes.ok) {
    throwMetaGraphError(
      permRes.status,
      permJson,
      'META_PAGE_PERMISSION_MISSING',
      'Meta /me/permissions'
    );
  }
  const grantedScopes: string[] = Array.isArray(permJson?.data)
    ? permJson.data
        .filter((p: any) => p?.status === 'granted' && typeof p?.permission === 'string')
        .map((p: any) => p.permission)
    : [];
  const missingPermissions = REQUIRED_META_ALL_PERMISSIONS.filter(
    (perm) => !grantedScopes.includes(perm)
  );
  const missingCore = REQUIRED_META_CORE_PERMISSIONS.filter(
    (perm) => !grantedScopes.includes(perm)
  );
  if (missingCore.length > 0) {
    throw new SocialAdapterError(
      'META_PAGE_PERMISSION_MISSING',
      `Missing required Meta OAuth permission(s): ${missingCore.join(', ')}.`,
      403,
      false
    );
  }
  return { grantedScopes, missingPermissions };
}

function resolveInstagramAccountFromPage(page: any, expectedPageId?: string): {
  account: DiscoveredInstagramAccount | null;
  connectedOnlyLabel: string | null;
} {
  const pageId = typeof page?.id === 'string' ? page.id.trim() : '';
  if (expectedPageId && (!pageId || pageId !== expectedPageId)) {
    throw new SocialAdapterError(
      'INSTAGRAM_PAGE_ID_MISMATCH',
      `Meta direct Page lookup returned Page ID "${pageId || 'missing'}" which does not match configured META_FACEBOOK_PAGE_ID "${expectedPageId}".`,
      502,
      false
    );
  }
  const rawPageName = typeof page?.name === 'string' ? page.name.trim() : '';
  if (expectedPageId && !rawPageName) {
    throw new SocialAdapterError(
      'META_PAGE_NOT_FOUND',
      `Meta direct Page lookup for Page ID "${expectedPageId}" did not return a valid Page name.`,
      502,
      false
    );
  }
  const pageName = rawPageName || 'Facebook Page';
  const igBiz = page?.instagram_business_account;
  if (igBiz && typeof igBiz.id === 'string' && igBiz.id.trim()) {
    const igId = igBiz.id.trim();
    const rawUsername = typeof igBiz.username === 'string' ? igBiz.username.trim() : '';
    const igName = (typeof igBiz.name === 'string' && igBiz.name.trim()) || rawUsername || pageName;
    const normalizedType = normalizeInstagramAccountType(igBiz.account_type);
    // graph.facebook.com Page.instagram_business_account only returns eligible Professional IG accounts
    // and does not expose account_type on IGUser; classify omitted subtype honestly as PROFESSIONAL.
    const resolvedAccountType = normalizedType === 'UNKNOWN' ? 'PROFESSIONAL' : normalizedType;
    return {
      account: {
        pageId: pageId || 'unknown_page',
        pageName,
        accountId: igId,
        accountHandle: rawUsername ? `@${rawUsername}` : `ig:${igId}`,
        accountName: igName,
        accountType: resolvedAccountType,
      },
      connectedOnlyLabel: null,
    };
  }
  if (page?.connected_instagram_account?.id) {
    const connectedId = String(page.connected_instagram_account.id).trim();
    const connectedUser =
      typeof page.connected_instagram_account.username === 'string' &&
      page.connected_instagram_account.username.trim()
        ? `@${page.connected_instagram_account.username.trim()}`
        : `ig:${connectedId}`;
    return {
      account: null,
      connectedOnlyLabel: `${pageName} (${connectedUser})`,
    };
  }
  return { account: null, connectedOnlyLabel: null };
}

async function discoverDirectPageInstagramAccount(
  params: { metaVersion: string; accessToken: string; pageId: string },
  transport: HttpTransport
): Promise<DiscoveredInstagramAccount> {
  if (!/^\d+$/.test(params.pageId)) {
    throw new SocialAdapterError(
      'META_INVALID_PAGE_ID',
      'Invalid META_FACEBOOK_PAGE_ID configuration; expected a numeric Facebook Page ID.',
      400,
      false
    );
  }
  // Never request access_token in fields; always query with the Facebook User Access Token.
  const directUrl = `https://graph.facebook.com/${params.metaVersion}/${encodeURIComponent(
    params.pageId
  )}?fields=${encodeURIComponent(
    'id,name,instagram_business_account{id,username,name},connected_instagram_account{id,username,name}'
  )}&access_token=${encodeURIComponent(params.accessToken)}`;

  const res = await transportWithTimeout(transport, directUrl, { method: 'GET' });
  const { parsed: json } = await parseJsonResponseSafely(res, `Meta /${params.pageId}`);
  if (!res.ok) {
    throwMetaGraphError(res.status, json, 'META_PAGE_ACCESS_DENIED', `Meta /${params.pageId}`);
  }

  const resolved = resolveInstagramAccountFromPage(json, params.pageId);
  if (resolved.account) {
    return resolved.account;
  }
  if (resolved.connectedOnlyLabel) {
    throw new SocialAdapterError(
      'INSTAGRAM_ACCOUNT_NOT_LINKED',
      `Configured Facebook Page ${resolved.connectedOnlyLabel} returned connected_instagram_account without an eligible instagram_business_account. A connected_instagram_account alone is not eligible for Facebook Login Instagram Graph API access; ensure the Instagram account is Professional (Creator or Business), linked as the Page's instagram_business_account in Meta Business Portfolio / Page Settings, and selected during Facebook Login.`,
      422,
      false
    );
  }
  throw new SocialAdapterError(
    'INSTAGRAM_ACCOUNT_NOT_LINKED',
    `Configured Facebook Page "${String(json?.name || params.pageId)}" (${params.pageId}) does not have a linked instagram_business_account.`,
    422,
    false
  );
}

export async function discoverInstagramBusinessAccount(
  params: { metaVersion: string; accessToken: string; maxPages?: number; configuredPageId?: string | null },
  transport: HttpTransport = defaultTransport
): Promise<DiscoveredInstagramAccount> {
  const rawConfiguredPageId =
    params.configuredPageId !== undefined
      ? params.configuredPageId?.trim() || null
      : process.env.META_FACEBOOK_PAGE_ID?.trim() || null;
  if (rawConfiguredPageId && !/^\d+$/.test(rawConfiguredPageId)) {
    throw new SocialAdapterError(
      'META_INVALID_PAGE_ID',
      'Invalid META_FACEBOOK_PAGE_ID configuration; expected a numeric Facebook Page ID.',
      400,
      false
    );
  }

  const maxPages = Math.max(1, Math.min(params.maxPages ?? 10, 25));
  // Note: Graph API IGUser on graph.facebook.com supports {id,username,name} (requesting account_type
  // on IGUser triggers #100 nonexisting field on graph.facebook.com).
  let nextUrl: string | null =
    `https://graph.facebook.com/${params.metaVersion}/me/accounts?fields=${encodeURIComponent(
      'id,name,instagram_business_account{id,username,name},connected_instagram_account{id,username,name}'
    )}&limit=100&access_token=${encodeURIComponent(params.accessToken)}`;

  const seenPageIds = new Set<string>();
  const discovered: DiscoveredInstagramAccount[] = [];
  const connectedOnlyPages: string[] = [];

  for (let pageIndex = 0; pageIndex < maxPages && nextUrl; pageIndex++) {
    const res = await transportWithTimeout(transport, nextUrl, { method: 'GET' });
    const { parsed: json } = await parseJsonResponseSafely(res, 'Meta /me/accounts');
    if (!res.ok) {
      throwMetaGraphError(res.status, json, 'META_PAGE_DISCOVERY_FAILED', 'Meta /me/accounts');
    }

    const entries: any[] = Array.isArray(json?.data) ? json.data : [];
    for (const page of entries) {
      const pageId = typeof page?.id === 'string' ? page.id.trim() : '';
      if (pageId) {
        if (seenPageIds.has(pageId)) continue;
        seenPageIds.add(pageId);
      }
      const resolved = resolveInstagramAccountFromPage(page);
      if (resolved.account) {
        discovered.push(resolved.account);
      } else if (resolved.connectedOnlyLabel) {
        connectedOnlyPages.push(resolved.connectedOnlyLabel);
      }
    }

    const candidateNext =
      typeof json?.paging?.next === 'string' && json.paging.next.trim()
        ? json.paging.next.trim()
        : null;
    if (!candidateNext || entries.length === 0) {
      nextUrl = null;
    } else {
      nextUrl = candidateNext;
    }
  }

  if (discovered.length === 0 && rawConfiguredPageId) {
    return discoverDirectPageInstagramAccount(
      {
        metaVersion: params.metaVersion,
        accessToken: params.accessToken,
        pageId: rawConfiguredPageId,
      },
      transport
    );
  }

  if (discovered.length === 0) {
    if (connectedOnlyPages.length > 0) {
      throw new SocialAdapterError(
        'INSTAGRAM_ACCOUNT_NOT_LINKED',
        `Facebook Page(s) ${connectedOnlyPages.join(', ')} returned connected_instagram_account without an eligible instagram_business_account. A connected_instagram_account alone is not eligible for Facebook Login Instagram Graph API access; ensure the Instagram account is Professional (Creator or Business), linked as the Page's instagram_business_account in Meta Business Portfolio / Page Settings, and selected during Facebook Login.`,
        422,
        false
      );
    }
    throw new SocialAdapterError(
      'INSTAGRAM_ACCOUNT_NOT_LINKED',
      'No accessible Facebook Page with a linked instagram_business_account was found for this authorization.',
      422,
      false
    );
  }

  if (discovered.length > 1) {
    const handles = discovered.map((d) => `${d.accountHandle} (Page: ${d.pageName})`).join(', ');
    throw new SocialAdapterError(
      'INSTAGRAM_MULTIPLE_ACCOUNTS_FOUND',
      `Multiple Instagram Professional accounts are accessible (${handles}). Select only the single target Page/Instagram asset during Meta authorization.`,
      409,
      false
    );
  }

  return discovered[0];
}

export async function exchangeOAuthCode(
  params: {
    platform: PlatformKey;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  },
  transport: HttpTransport = defaultTransport
): Promise<ExchangedOAuthResult> {
  if (!isPlatformServerConfigured(params.platform)) {
    throw new SocialAdapterError(
      'PLATFORM_NOT_CONFIGURED',
      `${params.platform} OAuth credentials are not configured on the server.`,
      503
    );
  }

  if (params.platform === 'youtube') {
    const body = new URLSearchParams({
      code: params.code,
      client_id: process.env.YOUTUBE_CLIENT_ID!,
      client_secret: process.env.YOUTUBE_CLIENT_SECRET!,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: params.codeVerifier,
    });
    const tokenRes = await transport('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!tokenRes.ok) {
      throw new SocialAdapterError(
        'OAUTH_TOKEN_EXCHANGE_FAILED',
        `YouTube OAuth token exchange failed (HTTP ${tokenRes.status}).`,
        502,
        tokenRes.status >= 500
      );
    }
    const tokenJson = await tokenRes.json();
    const accessToken = String(tokenJson.access_token || '');
    if (!accessToken) {
      throw new SocialAdapterError('OAUTH_INVALID_TOKEN', 'YouTube token response missing access_token.', 502);
    }

    const chanRes = await transport(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const chanJson = chanRes.ok ? await chanRes.json().catch(() => ({})) : {};
    const channel = chanJson?.items?.[0];
    return {
      accountId: String(channel?.id || 'youtube_channel'),
      accountHandle: String(channel?.snippet?.customUrl || channel?.snippet?.title || '@youtube-channel'),
      accountName: String(channel?.snippet?.title || 'YouTube Channel'),
      accountType: 'CHANNEL',
      grantedScopes: String(tokenJson.scope || '')
        .split(/\s+/)
        .filter(Boolean),
      accessToken,
      refreshToken: tokenJson.refresh_token ? String(tokenJson.refresh_token) : null,
      expiresInSec: typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 3600,
      appAudited: true,
    };
  }

  if (params.platform === 'instagram') {
    const metaVersion = getMetaGraphApiVersion();
    const query = new URLSearchParams({
      client_id: process.env.META_APP_ID!,
      client_secret: process.env.META_APP_SECRET!,
      redirect_uri: params.redirectUri,
      code: params.code,
    });
    const tokenRes = await transport(`https://graph.facebook.com/${metaVersion}/oauth/access_token?${query}`, {
      method: 'GET',
    });
    if (!tokenRes.ok) {
      throw new SocialAdapterError(
        'OAUTH_TOKEN_EXCHANGE_FAILED',
        `Meta/Instagram OAuth token exchange failed (HTTP ${tokenRes.status}).`,
        502,
        tokenRes.status >= 500
      );
    }
    const { parsed: tokenJson } = await parseJsonResponseSafely(tokenRes, 'Meta /oauth/access_token');
    const accessToken = String(tokenJson.access_token || '');
    if (!accessToken) {
      throw new SocialAdapterError('OAUTH_INVALID_TOKEN', 'Meta token response missing access_token.', 502);
    }

    const { grantedScopes } = await verifyMetaPermissions({ metaVersion, accessToken }, transport);
    const igAccount = await discoverInstagramBusinessAccount({ metaVersion, accessToken }, transport);

    return {
      accountId: igAccount.accountId,
      accountHandle: igAccount.accountHandle,
      accountName: igAccount.accountName,
      accountType: igAccount.accountType,
      grantedScopes,
      accessToken,
      refreshToken: null,
      expiresInSec: typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 5184000,
      appAudited: process.env.META_APP_AUDITED === 'true',
    };
  }

  // TikTok OAuth v2 token exchange
  const body = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY!,
    client_secret: process.env.TIKTOK_CLIENT_SECRET!,
    code: params.code,
    grant_type: 'authorization_code',
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  const tokenRes = await transport('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!tokenRes.ok) {
    throw new SocialAdapterError(
      'OAUTH_TOKEN_EXCHANGE_FAILED',
      `TikTok OAuth token exchange failed (HTTP ${tokenRes.status}).`,
      502,
      tokenRes.status >= 500
    );
  }
  const tokenJson = await tokenRes.json();
  const accessToken = String(tokenJson.access_token || '');
  if (!accessToken) {
    throw new SocialAdapterError('OAUTH_INVALID_TOKEN', 'TikTok token response missing access_token.', 502);
  }
  const userRes = await transport(
    'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username',
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const userJson = userRes.ok ? await userRes.json().catch(() => ({})) : {};
  const u = userJson?.data?.user;

  return {
    accountId: String(u?.open_id || tokenJson.open_id || 'tiktok_creator'),
    accountHandle: u?.username ? `@${u.username}` : '@tiktok-creator',
    accountName: String(u?.display_name || u?.username || 'TikTok Creator'),
    accountType: 'CREATOR',
    grantedScopes: String(tokenJson.scope || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    accessToken,
    refreshToken: tokenJson.refresh_token ? String(tokenJson.refresh_token) : null,
    expiresInSec: typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 86400,
    appAudited: isTikTokAppAudited(),
  };
}

export async function refreshPlatformAccessToken(
  connection: SocialConnectionRecord,
  transport: HttpTransport = defaultTransport
): Promise<{
  encryptedAccessToken: SocialConnectionRecord['encryptedAccessToken'];
  encryptedRefreshToken: SocialConnectionRecord['encryptedRefreshToken'];
  tokenExpiresAt: string;
}> {
  if (!connection.encryptedRefreshToken) {
    throw new SocialAdapterError(
      'REFRESH_TOKEN_UNAVAILABLE',
      `No refresh token is stored for ${connection.platform}. Reauthorize the account.`,
      400,
      false
    );
  }
  const refreshToken = decryptSecretToken(connection.encryptedRefreshToken);

  if (connection.platform === 'youtube') {
    const body = new URLSearchParams({
      client_id: process.env.YOUTUBE_CLIENT_ID || '',
      client_secret: process.env.YOUTUBE_CLIENT_SECRET || '',
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await transport('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new SocialAdapterError(
        'TOKEN_REFRESH_FAILED',
        `YouTube token refresh failed (HTTP ${res.status}). Reauthorization required.`,
        401,
        res.status >= 500
      );
    }
    const json = await res.json();
    return {
      encryptedAccessToken: encryptSecretToken(String(json.access_token)),
      encryptedRefreshToken: json.refresh_token
        ? encryptSecretToken(String(json.refresh_token))
        : connection.encryptedRefreshToken,
      tokenExpiresAt: new Date(Date.now() + Number(json.expires_in || 3600) * 1000).toISOString(),
    };
  }

  if (connection.platform === 'tiktok') {
    const body = new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY || '',
      client_secret: process.env.TIKTOK_CLIENT_SECRET || '',
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    const res = await transport('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new SocialAdapterError(
        'TOKEN_REFRESH_FAILED',
        `TikTok token refresh failed (HTTP ${res.status}). Reauthorization required.`,
        401,
        res.status >= 500
      );
    }
    const json = await res.json();
    return {
      encryptedAccessToken: encryptSecretToken(String(json.access_token)),
      encryptedRefreshToken: json.refresh_token
        ? encryptSecretToken(String(json.refresh_token))
        : connection.encryptedRefreshToken,
      tokenExpiresAt: new Date(Date.now() + Number(json.expires_in || 86400) * 1000).toISOString(),
    };
  }

  throw new SocialAdapterError(
    'REFRESH_NOT_SUPPORTED',
    'Instagram long-lived tokens are refreshed via Meta token exchange or account reauthorization.',
    400,
    false
  );
}

export async function revokePlatformConnection(
  connection: SocialConnectionRecord,
  transport: HttpTransport = defaultTransport
): Promise<{ revokedRemotely: boolean }> {
  try {
    const accessToken = decryptSecretToken(connection.encryptedAccessToken);
    if (connection.platform === 'youtube') {
      const res = await transport(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(accessToken)}`,
        { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
      );
      return { revokedRemotely: res.ok };
    }
    if (connection.platform === 'tiktok') {
      const body = new URLSearchParams({
        client_key: process.env.TIKTOK_CLIENT_KEY || '',
        client_secret: process.env.TIKTOK_CLIENT_SECRET || '',
        token: accessToken,
      });
      const res = await transport('https://open.tiktokapis.com/v2/oauth/revoke/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      return { revokedRemotely: res.ok };
    }
    if (connection.platform === 'instagram') {
      const metaVersion = getMetaGraphApiVersion();
      const res = await transport(
        `https://graph.facebook.com/${metaVersion}/me/permissions?access_token=${encodeURIComponent(accessToken)}`,
        { method: 'DELETE' }
      );
      return { revokedRemotely: res.ok };
    }
    return { revokedRemotely: false };
  } catch {
    return { revokedRemotely: false };
  }
}

export interface OfficialPublishOutcome {
  platform: PlatformKey;
  finalStatus: 'PUBLISHED_API' | 'PROCESSING_API';
  providerRequestId: string;
  providerMediaId: string;
  providerProcessingState: string;
  resumableUploadUri?: string | null;
  publicUrl: string | null;
  publishedAt: string;
}

/**
 * Official per-platform publishing adapters (MEDIA-01, META-01, SOCIAL-01, INT-04).
 * Supports streaming/chunked reads from `videoFilePath` (zero full-file memory buffering)
 * as well as `videoBuffer` for unit tests.
 */
export async function executeOfficialPlatformPublish(
  params: {
    connection: SocialConnectionRecord;
    job: PublishJob;
    variant: PlatformVariant;
    asset: Asset;
    videoFilePath?: string;
    videoBuffer?: Buffer;
    publicMediaUrl?: string;
    maxStatusPolls?: number;
    onResumableUriCreated?: (uri: string) => void;
    onHeartbeat?: () => void;
  },
  transport: HttpTransport = defaultTransport
): Promise<OfficialPublishOutcome> {
  const { connection, job, variant, asset } = params;

  if (!job.userConfirmedLivePublish) {
    throw new SocialAdapterError(
      'LIVE_PUBLISH_CONFIRMATION_REQUIRED',
      'Explicit user confirmation is required before publishing via Official API.',
      400,
      false
    );
  }
  if (connection.status !== 'CONNECTED') {
    throw new SocialAdapterError(
      'ACCOUNT_NOT_CONNECTED',
      `${connection.platform} account is not connected (${connection.status}).`,
      403,
      false
    );
  }
  if (!isVideoMimeType(asset.detectedMimeType)) {
    throw new SocialAdapterError(
      'INVALID_PUBLISH_ASSET_MIME',
      `Refusing to publish non-video asset (${asset.detectedMimeType}).`,
      400,
      false
    );
  }

  const videoSizeBytes = params.videoBuffer
    ? params.videoBuffer.length
    : params.videoFilePath
      ? fs.statSync(params.videoFilePath).size
      : 0;
  if (videoSizeBytes <= 0 && connection.platform !== 'instagram') {
    throw new SocialAdapterError('EMPTY_MEDIA', 'Video file is empty or unreadable.', 400, false);
  }

  const accessToken = decryptSecretToken(connection.encryptedAccessToken);
  const meta = variant.manual;
  const maxPolls = Math.max(1, params.maxStatusPolls ?? 3);

  // 1. YOUTUBE RESUMABLE STREAMING/CHUNKED UPLOAD (videos.insert + status polling)
  if (connection.platform === 'youtube') {
    if (!connection.grantedScopes.includes('https://www.googleapis.com/auth/youtube.upload')) {
      throw new SocialAdapterError(
        'MISSING_SCOPE',
        'YouTube connection lacks required scope https://www.googleapis.com/auth/youtube.upload.',
        403,
        false
      );
    }

    const privacyStatus =
      meta.visibility === 'PUBLIC'
        ? 'public'
        : meta.visibility === 'UNLISTED'
          ? 'unlisted'
          : 'private';
    const descriptionWithTags = [meta.captionDescription, meta.hashtags.join(' ')].filter(Boolean).join('\n\n');

    let uploadUrl = job.resumableUploadUri || null;
    if (!uploadUrl) {
      const initRes = await transport(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(videoSizeBytes),
            'X-Upload-Content-Type': asset.detectedMimeType || 'video/mp4',
          },
          body: JSON.stringify({
            snippet: {
              title: meta.title.slice(0, 100),
              description: descriptionWithTags.slice(0, 5000),
              tags: meta.keywordsTags.slice(0, 30),
              categoryId: '27',
            },
            status: {
              privacyStatus,
              selfDeclaredMadeForKids: Boolean(meta.madeForKids),
            },
          }),
        }
      );

      if (initRes.status === 403 || initRes.status === 429) {
        const txt = await initRes.text().catch(() => '');
        const quotaExceeded = txt.includes('quotaExceeded');
        throw new SocialAdapterError(
          quotaExceeded ? 'YOUTUBE_QUOTA_EXCEEDED' : 'YOUTUBE_PERMISSION_OR_RATE_LIMIT',
          quotaExceeded
            ? 'YouTube Data API daily upload quota exceeded.'
            : `YouTube resumable upload initialization rejected (HTTP ${initRes.status}).`,
          initRes.status,
          initRes.status === 429,
          parseRetryAfterMs(initRes)
        );
      }
      if (!initRes.ok) {
        throw new SocialAdapterError(
          'YOUTUBE_UPLOAD_INIT_FAILED',
          `YouTube resumable upload init failed (HTTP ${initRes.status}).`,
          502,
          initRes.status >= 500
        );
      }

      uploadUrl = initRes.headers.get('location');
      if (!uploadUrl) {
        throw new SocialAdapterError(
          'YOUTUBE_MISSING_UPLOAD_URI',
          'YouTube did not return a resumable Location header.',
          502
        );
      }
      params.onResumableUriCreated?.(uploadUrl);
    }

    // Stream upload in bounded chunks (8 MB multiple of 256 KB per YouTube resumable spec)
    const YT_CHUNK_SIZE = 8 * 1024 * 1024;
    let uploadedResponse: HttpResponseLike | null = null;
    for (let offset = 0; offset < videoSizeBytes; offset += YT_CHUNK_SIZE) {
      const length = Math.min(YT_CHUNK_SIZE, videoSizeBytes - offset);
      const end = offset + length - 1;
      const chunkBuf = readByteRangeFromSource(
        { filePath: params.videoFilePath, buffer: params.videoBuffer },
        offset,
        length
      );
      params.onHeartbeat?.();

      const putRes = await transport(uploadUrl, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': asset.detectedMimeType || 'video/mp4',
          'Content-Length': String(length),
          'Content-Range': `bytes ${offset}-${end}/${videoSizeBytes}`,
        },
        body: chunkBuf,
      });

      if (putRes.status === 308) {
        // Resume Incomplete — continue next chunk
        continue;
      }
      if (!putRes.ok) {
        throw new SocialAdapterError(
          'YOUTUBE_UPLOAD_TRANSFER_FAILED',
          `YouTube media transfer failed (HTTP ${putRes.status}).`,
          502,
          putRes.status >= 500 || putRes.status === 429,
          parseRetryAfterMs(putRes)
        );
      }
      uploadedResponse = putRes;
    }

    if (!uploadedResponse) {
      throw new SocialAdapterError('YOUTUBE_UPLOAD_INCOMPLETE', 'YouTube upload did not reach completion.', 502, true);
    }
    const uploaded = await uploadedResponse.json();
    const videoId = String(uploaded?.id || '');
    if (!videoId) {
      throw new SocialAdapterError('YOUTUBE_MISSING_VIDEO_ID', 'YouTube upload did not return a video ID.', 502);
    }

    // Poll processing state via videos.list; NEVER equate 'uploaded' with 'processed'
    let uploadStatus = 'uploaded';
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const statusRes = await transport(
        `https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${encodeURIComponent(videoId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      const statusJson = statusRes.ok ? await statusRes.json().catch(() => ({})) : {};
      uploadStatus = String(statusJson?.items?.[0]?.status?.uploadStatus || 'uploaded');
      if (uploadStatus === 'rejected' || uploadStatus === 'failed' || uploadStatus === 'deleted') {
        throw new SocialAdapterError(
          'YOUTUBE_PROCESSING_FAILED',
          `YouTube rejected or failed video processing (uploadStatus=${uploadStatus}).`,
          422,
          false
        );
      }
      if (uploadStatus === 'processed') break;
    }

    const finalStatus = uploadStatus === 'processed' ? 'PUBLISHED_API' : 'PROCESSING_API';
    return {
      platform: 'youtube',
      finalStatus,
      providerRequestId: `yt_req_${videoId}`,
      providerMediaId: videoId,
      providerProcessingState: uploadStatus,
      resumableUploadUri: uploadUrl,
      publicUrl: finalStatus === 'PUBLISHED_API' ? `https://youtube.com/shorts/${videoId}` : null,
      publishedAt: new Date().toISOString(),
    };
  }

  // 2. INSTAGRAM PROFESSIONAL REELS CONTAINER PUBLISHING (META-01, SOCIAL-01)
  if (connection.platform === 'instagram') {
    const metaVersion = getMetaGraphApiVersion();
    if (!isInstagramProfessionalAccountType(connection.accountType)) {
      throw new SocialAdapterError(
        'INSTAGRAM_ACCOUNT_INELIGIBLE',
        'Instagram Official API publishing only supports verified Professional (Creator or Business) accounts.',
        403,
        false
      );
    }
    if (!connection.grantedScopes.includes('instagram_content_publish')) {
      throw new SocialAdapterError(
        'INSTAGRAM_PERMISSION_MISSING',
        'Instagram connection is missing approved instagram_content_publish permission.',
        403,
        false
      );
    }
    if (!params.publicMediaUrl) {
      throw new SocialAdapterError(
        'INSTAGRAM_SIGNED_MEDIA_URL_REQUIRED',
        'Instagram Graph API container creation requires a short-lived HTTPS signed media URL.',
        400,
        false
      );
    }

    const caption = [meta.captionDescription, meta.hashtags.join(' ')].filter(Boolean).join('\n\n').slice(0, 2200);
    const createRes = await transport(
      `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(connection.accountId)}/media`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          media_type: 'REELS',
          video_url: params.publicMediaUrl,
          caption,
          access_token: accessToken,
        }),
      }
    );
    if (!createRes.ok) {
      throw new SocialAdapterError(
        'INSTAGRAM_CONTAINER_CREATE_FAILED',
        `Instagram Reels media container creation failed (HTTP ${createRes.status}).`,
        502,
        createRes.status >= 500 || createRes.status === 429,
        parseRetryAfterMs(createRes)
      );
    }
    const containerJson = await createRes.json();
    const creationId = String(containerJson?.id || '');
    if (!creationId) {
      throw new SocialAdapterError(
        'INSTAGRAM_MISSING_CONTAINER_ID',
        'Meta Graph API did not return a container ID.',
        502
      );
    }

    // Poll container status_code until FINISHED or terminal ERROR/EXPIRED.
    // NEVER publish on empty/unknown/IN_PROGRESS status (SOCIAL-01).
    let containerStatus = '';
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      params.onHeartbeat?.();
      const checkRes = await transport(
        `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(creationId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`,
        { method: 'GET' }
      );
      if (!checkRes.ok) {
        if (checkRes.status >= 500 || checkRes.status === 429) {
          throw new SocialAdapterError(
            'INSTAGRAM_STATUS_POLL_ERROR',
            `Instagram container status polling failed (HTTP ${checkRes.status}).`,
            502,
            true,
            parseRetryAfterMs(checkRes)
          );
        }
        containerStatus = 'UNKNOWN';
        break;
      }
      const checkJson = await checkRes.json().catch(() => ({}));
      containerStatus = String(checkJson?.status_code || '').toUpperCase();
      if (containerStatus === 'FINISHED') break;
      if (containerStatus === 'ERROR' || containerStatus === 'EXPIRED') {
        throw new SocialAdapterError(
          'INSTAGRAM_CONTAINER_FAILED',
          `Instagram media container failed processing (status_code=${containerStatus}${checkJson?.status ? `: ${checkJson.status}` : ''}).`,
          422,
          false
        );
      }
    }

    if (containerStatus !== 'FINISHED') {
      return {
        platform: 'instagram',
        finalStatus: 'PROCESSING_API',
        providerRequestId: creationId,
        providerMediaId: creationId,
        providerProcessingState: containerStatus || 'IN_PROGRESS',
        publicUrl: null,
        publishedAt: new Date().toISOString(),
      };
    }

    const publishRes = await transport(
      `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(connection.accountId)}/media_publish`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creation_id: creationId,
          access_token: accessToken,
        }),
      }
    );
    if (!publishRes.ok) {
      throw new SocialAdapterError(
        'INSTAGRAM_PUBLISH_FAILED',
        `Instagram media_publish failed (HTTP ${publishRes.status}).`,
        502,
        publishRes.status >= 500 || publishRes.status === 429,
        parseRetryAfterMs(publishRes)
      );
    }
    const pubJson = await publishRes.json();
    const mediaId = String(pubJson?.id || '');
    if (!mediaId) {
      throw new SocialAdapterError('INSTAGRAM_MISSING_MEDIA_ID', 'Instagram media_publish did not return a media ID.', 502);
    }

    // Fetch actual permalink from Meta Graph API instead of fabricating a synthetic reel URL (SOCIAL-01)
    let permalink: string | null = null;
    const permalinkRes = await transport(
      `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(mediaId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
      { method: 'GET' }
    );
    if (permalinkRes.ok) {
      const permJson = await permalinkRes.json().catch(() => ({}));
      if (typeof permJson?.permalink === 'string' && permJson.permalink.startsWith('https://')) {
        permalink = permJson.permalink;
      }
    }

    return {
      platform: 'instagram',
      finalStatus: 'PUBLISHED_API',
      providerRequestId: creationId,
      providerMediaId: mediaId,
      providerProcessingState: 'FINISHED',
      publicUrl: permalink,
      publishedAt: new Date().toISOString(),
    };
  }

  // 3. TIKTOK CONTENT POSTING API — DIRECT POST OR INBOX UPLOAD (INT-03, INT-04)
  const publishMode = job.tiktokPublishMode || 'DIRECT_POST';
  const requiredScope = publishMode === 'INBOX_UPLOAD' ? 'video.upload' : 'video.publish';
  if (!connection.grantedScopes.includes(requiredScope)) {
    throw new SocialAdapterError(
      'TIKTOK_SCOPE_MISSING',
      `TikTok ${publishMode === 'INBOX_UPLOAD' ? 'Inbox Upload' : 'Direct Post'} requires granted ${requiredScope} scope.`,
      403,
      false
    );
  }

  const chunkPlan = planTikTokUploadChunks(videoSizeBytes);
  let publishId = '';
  let uploadUrl = '';

  if (publishMode === 'DIRECT_POST') {
    const requestedPrivacy = job.tiktokPrivacyLevel || 'SELF_ONLY';
    const audited = Boolean(connection.appAudited || isTikTokAppAudited());
    if (!audited && requestedPrivacy !== 'SELF_ONLY') {
      throw new SocialAdapterError(
        'TIKTOK_AUDIT_REQUIRED',
        'Unaudited TikTok Content Posting clients are restricted to SELF_ONLY (private) visibility until TikTok audit passes.',
        403,
        false
      );
    }

    // Mandatory creator_info query
    const creatorInfoRes = await transport('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({}),
    });
    if (!creatorInfoRes.ok) {
      throw new SocialAdapterError(
        'TIKTOK_CREATOR_INFO_FAILED',
        `TikTok creator_info query failed (HTTP ${creatorInfoRes.status}).`,
        502,
        creatorInfoRes.status >= 500 || creatorInfoRes.status === 429,
        parseRetryAfterMs(creatorInfoRes)
      );
    }
    const creatorInfoJson = await creatorInfoRes.json();
    const allowedOptions: string[] = creatorInfoJson?.data?.privacy_level_options || ['SELF_ONLY'];
    if (!allowedOptions.includes(requestedPrivacy)) {
      throw new SocialAdapterError(
        'TIKTOK_PRIVACY_NOT_ALLOWED',
        `Selected TikTok privacy level "${requestedPrivacy}" is not permitted for this creator (${allowedOptions.join(', ')}).`,
        400,
        false
      );
    }

    const titleText = [meta.title || meta.captionDescription, meta.hashtags.join(' ')]
      .filter(Boolean)
      .join(' ')
      .slice(0, 2200);

    const initRes = await transport('https://open.tiktokapis.com/v2/post/publish/video/init/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        post_info: {
          title: titleText,
          privacy_level: requestedPrivacy,
          disable_duet: false,
          disable_comment: false,
          disable_stitch: false,
        },
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: videoSizeBytes,
          chunk_size: chunkPlan.chunkSize,
          total_chunk_count: chunkPlan.totalChunkCount,
        },
      }),
    });
    if (!initRes.ok) {
      throw new SocialAdapterError(
        'TIKTOK_INIT_FAILED',
        `TikTok Direct Post init failed (HTTP ${initRes.status}).`,
        502,
        initRes.status >= 500 || initRes.status === 429,
        parseRetryAfterMs(initRes)
      );
    }
    const initJson = await initRes.json();
    publishId = String(initJson?.data?.publish_id || '');
    uploadUrl = String(initJson?.data?.upload_url || '');
  } else {
    // Separate Creator Inbox / Draft Upload endpoint (video.upload scope)
    const initRes = await transport('https://open.tiktokapis.com/v2/post/publish/inbox/video/init/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: videoSizeBytes,
          chunk_size: chunkPlan.chunkSize,
          total_chunk_count: chunkPlan.totalChunkCount,
        },
      }),
    });
    if (!initRes.ok) {
      throw new SocialAdapterError(
        'TIKTOK_INBOX_INIT_FAILED',
        `TikTok Inbox upload init failed (HTTP ${initRes.status}).`,
        502,
        initRes.status >= 500 || initRes.status === 429,
        parseRetryAfterMs(initRes)
      );
    }
    const initJson = await initRes.json();
    publishId = String(initJson?.data?.publish_id || '');
    uploadUrl = String(initJson?.data?.upload_url || '');
  }

  if (!publishId || !uploadUrl) {
    throw new SocialAdapterError(
      'TIKTOK_MISSING_UPLOAD_TARGET',
      'TikTok init did not return publish_id and upload_url.',
      502
    );
  }
  params.onResumableUriCreated?.(uploadUrl);

  // Compliant multi-chunk PUT transfer with bounded per-chunk retry on transient 5xx/429
  for (const chunk of chunkPlan.ranges) {
    const chunkBuf = readByteRangeFromSource(
      { filePath: params.videoFilePath, buffer: params.videoBuffer },
      chunk.start,
      chunk.length
    );
    let uploadedChunk = false;
    let lastStatus = 500;
    let lastRetryAfterMs: number | null = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      params.onHeartbeat?.();
      const putRes = await transport(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': asset.detectedMimeType || 'video/mp4',
          'Content-Range': `bytes ${chunk.start}-${chunk.end}/${videoSizeBytes}`,
          'Content-Length': String(chunk.length),
        },
        body: chunkBuf,
      });
      if (putRes.ok || putRes.status === 206 || putRes.status === 201) {
        uploadedChunk = true;
        break;
      }
      lastStatus = putRes.status;
      lastRetryAfterMs = parseRetryAfterMs(putRes);
      if (putRes.status < 500 && putRes.status !== 429) {
        break;
      }
    }

    if (!uploadedChunk) {
      throw new SocialAdapterError(
        'TIKTOK_UPLOAD_FAILED',
        `TikTok chunk ${chunk.index + 1}/${chunkPlan.totalChunkCount} upload failed (HTTP ${lastStatus}).`,
        502,
        lastStatus >= 500 || lastStatus === 429,
        lastRetryAfterMs
      );
    }
  }

  // Poll TikTok publish status until terminal state or bounded attempts
  let ttStatus = 'PROCESSING_UPLOAD';
  let statusJson: any = {};
  for (let attempt = 0; attempt < maxPolls; attempt++) {
    const statusRes = await transport('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ publish_id: publishId }),
    });
    statusJson = statusRes.ok ? await statusRes.json().catch(() => ({})) : {};
    ttStatus = String(statusJson?.data?.status || 'PROCESSING_UPLOAD');
    if (ttStatus === 'FAILED') {
      throw new SocialAdapterError(
        'TIKTOK_PUBLISH_FAILED',
        `TikTok reported publish failure: ${statusJson?.data?.fail_reason || 'unknown reason'}.`,
        422,
        false
      );
    }
    if (ttStatus === 'PUBLISH_COMPLETE' || ttStatus === 'SEND_TO_USER_INBOX') {
      break;
    }
  }

  const finalStatus =
    ttStatus === 'PUBLISH_COMPLETE' || ttStatus === 'SEND_TO_USER_INBOX'
      ? 'PUBLISHED_API'
      : 'PROCESSING_API';

  return {
    platform: 'tiktok',
    finalStatus,
    providerRequestId: publishId,
    providerMediaId: String(statusJson?.data?.publicaly_available_post_id?.[0] || publishId),
    providerProcessingState: ttStatus,
    resumableUploadUri: uploadUrl,
    publicUrl: null,
    publishedAt: new Date().toISOString(),
  };
}

/**
 * Official comment reply execution (INT-01).
 * Only returns success when the upstream social API confirms the reply creation and returns a reply ID.
 */
export async function executeOfficialCommentReply(
  params: {
    connection: SocialConnectionRecord;
    comment: CommentRecord;
    replyText: string;
  },
  transport: HttpTransport = defaultTransport
): Promise<{ providerReplyId: string; repliedAt: string }> {
  const { connection, comment, replyText } = params;
  if (comment.platform === 'tiktok') {
    throw new SocialAdapterError(
      'COMMENT_REPLY_UNSUPPORTED',
      'TikTok does not expose a general creator comment reply API. Manage TikTok replies inside TikTok Studio.',
      501,
      false
    );
  }
  if (connection.status !== 'CONNECTED') {
    throw new SocialAdapterError(
      'ACCOUNT_NOT_CONNECTED',
      `${connection.platform} account is not connected (${connection.status}).`,
      403,
      false
    );
  }

  const accessToken = decryptSecretToken(connection.encryptedAccessToken);

  if (connection.platform === 'youtube') {
    if (!connection.grantedScopes.includes('https://www.googleapis.com/auth/youtube.force-ssl')) {
      throw new SocialAdapterError(
        'MISSING_SCOPE',
        'YouTube comment replies require the youtube.force-ssl scope.',
        403,
        false
      );
    }
    const res = await transport('https://www.googleapis.com/youtube/v3/comments?part=snippet', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        snippet: {
          parentId: comment.sourceCommentId,
          textOriginal: replyText,
        },
      }),
    });
    if (!res.ok) {
      throw new SocialAdapterError(
        'YOUTUBE_COMMENT_REPLY_FAILED',
        `YouTube comment reply failed (HTTP ${res.status}).`,
        res.status === 401 || res.status === 403 ? res.status : 502,
        res.status >= 500 || res.status === 429,
        parseRetryAfterMs(res)
      );
    }
    const json = await res.json();
    const replyId = String(json?.id || '');
    if (!replyId) {
      throw new SocialAdapterError(
        'YOUTUBE_COMMENT_REPLY_UNCONFIRMED',
        'YouTube did not return a confirmed reply comment ID.',
        502,
        false
      );
    }
    return { providerReplyId: replyId, repliedAt: new Date().toISOString() };
  }

  // Instagram Graph API comment reply
  const metaVersion = getMetaGraphApiVersion();
  if (!isInstagramProfessionalAccountType(connection.accountType)) {
    throw new SocialAdapterError(
      'INSTAGRAM_ACCOUNT_INELIGIBLE',
      'Instagram comment replies require a verified Professional Creator or Business account.',
      403,
      false
    );
  }
  const missingReplyScopes = ['instagram_manage_comments', 'pages_read_engagement'].filter(
    (s) => !connection.grantedScopes.includes(s)
  );
  if (missingReplyScopes.length > 0) {
    throw new SocialAdapterError(
      'INSTAGRAM_PERMISSION_MISSING',
      `Instagram comment replies require the following scope(s): ${missingReplyScopes.join(', ')}.`,
      403,
      false
    );
  }
  const res = await transport(
    `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(comment.sourceCommentId)}/replies`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: replyText,
        access_token: accessToken,
      }),
    }
  );
  if (!res.ok) {
    throw new SocialAdapterError(
      'INSTAGRAM_COMMENT_REPLY_FAILED',
      `Instagram comment reply failed (HTTP ${res.status}).`,
      res.status === 401 || res.status === 403 ? res.status : 502,
      res.status >= 500 || res.status === 429,
      parseRetryAfterMs(res)
    );
  }
  const json = await res.json();
  const replyId = String(json?.id || '');
  if (!replyId) {
    throw new SocialAdapterError(
      'INSTAGRAM_COMMENT_REPLY_UNCONFIRMED',
      'Meta Graph API did not return a confirmed reply ID.',
      502,
      false
    );
  }
  return { providerReplyId: replyId, repliedAt: new Date().toISOString() };
}

/**
 * Official analytics sync fetcher executed by durable `ANALYTICS_SYNC` worker (INT-02).
 * Returns raw API payload alongside normalized `LIVE_OFFICIAL_API` snapshots preserving nulls.
 */
export async function fetchOfficialPlatformAnalytics(
  params: {
    connection: SocialConnectionRecord;
    workspaceId: string;
    periodStart?: string;
    periodEnd?: string;
  },
  transport: HttpTransport = defaultTransport
): Promise<{
  sourceApi: string;
  sourceVersion: string;
  rawPayload: unknown;
  snapshots: AnalyticsSnapshot[];
}> {
  const { connection, workspaceId } = params;
  const now = new Date().toISOString();
  const periodEnd = params.periodEnd || now.slice(0, 10);
  const periodStart =
    params.periodStart || new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const accessToken = decryptSecretToken(connection.encryptedAccessToken);

  if (connection.platform === 'youtube') {
    if (!connection.grantedScopes.includes('https://www.googleapis.com/auth/yt-analytics.readonly')) {
      throw new SocialAdapterError(
        'MISSING_SCOPE',
        'YouTube Analytics sync requires yt-analytics.readonly scope.',
        403,
        false
      );
    }
    const query = new URLSearchParams({
      ids: 'channel==MINE',
      startDate: periodStart,
      endDate: periodEnd,
      metrics: 'views,likes,comments,shares,averageViewDuration,subscribersGained',
      dimensions: 'day',
    });
    const res = await transport(`https://youtubeanalytics.googleapis.com/v2/reports?${query.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new SocialAdapterError(
        'YOUTUBE_ANALYTICS_FAILED',
        `YouTube Analytics API returned HTTP ${res.status}.`,
        res.status === 401 || res.status === 403 ? res.status : 502,
        res.status >= 500 || res.status === 429,
        parseRetryAfterMs(res)
      );
    }
    const rawPayload = await res.json();
    const rows: unknown[][] = Array.isArray(rawPayload?.rows) ? rawPayload.rows : [];
    const snapshots: AnalyticsSnapshot[] = rows.map((row) => {
      const day = String(row[0] || periodEnd).slice(0, 10);
      return {
        id: newId('anl'),
        workspaceId,
        platform: 'youtube',
        projectId: null,
        publishJobId: null,
        externalPostId: `yt_channel_${connection.accountId}_${day}`,
        postTitle: `${connection.accountName} Daily Report (${day})`,
        periodStart: day,
        periodEnd: day,
        observedAt: now,
        provenance: 'LIVE_OFFICIAL_API',
        sourceApi: 'YouTube Analytics API v2',
        sourceDefinition: 'Official daily channel delta metrics from YouTube Analytics API v2.',
        freshness: 'FRESH',
        aggregationType: 'DELTA',
        metrics: {
          views: typeof row[1] === 'number' ? row[1] : null,
          impressions: null,
          reach: null,
          likes: typeof row[2] === 'number' ? row[2] : null,
          comments: typeof row[3] === 'number' ? row[3] : null,
          shares: typeof row[4] === 'number' ? row[4] : null,
          saves: null,
          followersDelta: typeof row[6] === 'number' ? row[6] : null,
          avgViewDurationSec: typeof row[5] === 'number' ? Math.round(row[5]) : null,
        },
      };
    });
    return {
      sourceApi: 'YouTube Analytics API v2',
      sourceVersion: 'v2',
      rawPayload,
      snapshots,
    };
  }

  if (connection.platform === 'instagram') {
    const metaVersion = getMetaGraphApiVersion();
    if (!isInstagramProfessionalAccountType(connection.accountType)) {
      throw new SocialAdapterError(
        'INSTAGRAM_ACCOUNT_INELIGIBLE',
        'Instagram Insights require a verified Professional Creator or Business account.',
        403,
        false
      );
    }
    if (!connection.grantedScopes.includes('instagram_manage_insights')) {
      throw new SocialAdapterError(
        'INSTAGRAM_PERMISSION_MISSING',
        'Instagram Insights sync requires instagram_manage_insights scope.',
        403,
        false
      );
    }
    const res = await transport(
      `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(
        connection.accountId
      )}/media?fields=id,caption,timestamp,like_count,comments_count,media_type,permalink&limit=25&access_token=${encodeURIComponent(
        accessToken
      )}`,
      { method: 'GET' }
    );
    if (!res.ok) {
      throw new SocialAdapterError(
        'INSTAGRAM_INSIGHTS_FAILED',
        `Instagram Graph API media/insights fetch failed (HTTP ${res.status}).`,
        res.status === 401 || res.status === 403 ? res.status : 502,
        res.status >= 500 || res.status === 429,
        parseRetryAfterMs(res)
      );
    }
    const mediaPayload = await res.json();
    const items: any[] = Array.isArray(mediaPayload?.data) ? mediaPayload.data : [];
    const insightsByMediaId: Record<string, Record<string, number | null>> = {};
    const insightsRawByMediaId: Record<string, unknown> = {};

    for (const item of items) {
      const mediaId = String(item?.id || '').trim();
      if (!mediaId) continue;
      const metricMap: Record<string, number | null> = {
        plays: typeof item?.plays === 'number' ? item.plays : null,
        impressions: typeof item?.impressions === 'number' ? item.impressions : null,
        reach: typeof item?.reach === 'number' ? item.reach : null,
        shares: typeof item?.shares === 'number' ? item.shares : null,
        saved: typeof item?.saved === 'number' ? item.saved : null,
      };
      try {
        const insRes = await transport(
          `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(
            mediaId
          )}/insights?metric=plays,impressions,reach,shares,saved&access_token=${encodeURIComponent(
            accessToken
          )}`,
          { method: 'GET' }
        );
        if (insRes.ok) {
          const insJson = await insRes.json();
          insightsRawByMediaId[mediaId] = insJson;
          const metricRows: any[] = Array.isArray(insJson?.data) ? insJson.data : [];
          for (const row of metricRows) {
            const name = String(row?.name || '').trim();
            const rawVal = Array.isArray(row?.values) ? row.values[0]?.value : row?.total_value?.value;
            if (name in metricMap && typeof rawVal === 'number' && Number.isFinite(rawVal)) {
              metricMap[name] = rawVal;
            }
          }
        } else {
          insightsRawByMediaId[mediaId] = { unavailableStatus: insRes.status };
        }
      } catch {
        // Keep honest null values when per-media insights endpoint is unavailable for a specific media type
      }
      insightsByMediaId[mediaId] = metricMap;
    }

    const rawPayload = {
      media: mediaPayload,
      insightsByMediaId: insightsRawByMediaId,
    };

    const snapshots: AnalyticsSnapshot[] = items.map((item) => {
      const mediaId = String(item?.id || '');
      const dateStr = String(item?.timestamp || now).slice(0, 10);
      const ins = insightsByMediaId[mediaId] || {};
      return {
        id: newId('anl'),
        workspaceId,
        platform: 'instagram',
        projectId: null,
        publishJobId: null,
        externalPostId: mediaId,
        postTitle: String(item?.caption || 'Instagram Media').slice(0, 120),
        periodStart: dateStr,
        periodEnd: periodEnd,
        observedAt: now,
        provenance: 'LIVE_OFFICIAL_API',
        sourceApi: `Meta Graph API ${metaVersion}`,
        sourceDefinition: 'Official Instagram Professional media + insights metrics (lifetime cumulative counts).',
        freshness: 'FRESH',
        aggregationType: 'CUMULATIVE',
        metrics: {
          views: typeof ins.plays === 'number' ? ins.plays : null,
          impressions: typeof ins.impressions === 'number' ? ins.impressions : null,
          reach: typeof ins.reach === 'number' ? ins.reach : null,
          likes: typeof item?.like_count === 'number' ? item.like_count : null,
          comments: typeof item?.comments_count === 'number' ? item.comments_count : null,
          shares: typeof ins.shares === 'number' ? ins.shares : null,
          saves: typeof ins.saved === 'number' ? ins.saved : null,
          followersDelta: null,
          avgViewDurationSec: null,
        },
      };
    });
    return {
      sourceApi: `Meta Graph API ${metaVersion}`,
      sourceVersion: metaVersion,
      rawPayload,
      snapshots,
    };
  }

  // TikTok Display API (strictly requires BOTH user.info.basic AND video.list)
  if (
    !connection.grantedScopes.includes('user.info.basic') ||
    !connection.grantedScopes.includes('video.list')
  ) {
    throw new SocialAdapterError(
      'TIKTOK_SCOPE_MISSING',
      'TikTok Display API analytics sync requires BOTH user.info.basic and video.list scopes.',
      403,
      false
    );
  }
  const res = await transport(
    'https://open.tiktokapis.com/v2/video/list/?fields=id,title,create_time,view_count,like_count,comment_count,share_count',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ max_count: 20 }),
    }
  );
  if (!res.ok) {
    throw new SocialAdapterError(
      'TIKTOK_ANALYTICS_FAILED',
      `TikTok Display API video/list failed (HTTP ${res.status}).`,
      res.status === 401 || res.status === 403 ? res.status : 502,
      res.status >= 500 || res.status === 429,
      parseRetryAfterMs(res)
    );
  }
  const rawPayload = await res.json();
  const videos: any[] = Array.isArray(rawPayload?.data?.videos) ? rawPayload.data.videos : [];
  const snapshots: AnalyticsSnapshot[] = videos.map((vid) => {
    const createdDate = vid?.create_time
      ? new Date(Number(vid.create_time) * 1000).toISOString().slice(0, 10)
      : periodEnd;
    return {
      id: newId('anl'),
      workspaceId,
      platform: 'tiktok',
      projectId: null,
      publishJobId: null,
      externalPostId: String(vid?.id || ''),
      postTitle: String(vid?.title || 'TikTok Video').slice(0, 120),
      periodStart: createdDate,
      periodEnd: periodEnd,
      observedAt: now,
      provenance: 'LIVE_OFFICIAL_API',
      sourceApi: 'TikTok Display API v2',
      sourceDefinition: 'Official TikTok Display API cumulative public video counters.',
      freshness: 'FRESH',
      aggregationType: 'CUMULATIVE',
      metrics: {
        views: typeof vid?.view_count === 'number' ? vid.view_count : null,
        impressions: null,
        reach: null,
        likes: typeof vid?.like_count === 'number' ? vid.like_count : null,
        comments: typeof vid?.comment_count === 'number' ? vid.comment_count : null,
        shares: typeof vid?.share_count === 'number' ? vid.share_count : null,
        saves: null,
        followersDelta: null,
        avgViewDurationSec: null,
      },
    };
  });
  return {
    sourceApi: 'TikTok Display API v2',
    sourceVersion: 'v2',
    rawPayload,
    snapshots,
  };
}

/**
 * Official comment inbox sync fetcher for YouTube and Instagram (TikTok honestly unsupported).
 */
export async function fetchOfficialPlatformComments(
  params: {
    connection: SocialConnectionRecord;
    workspaceId: string;
  },
  transport: HttpTransport = defaultTransport
): Promise<CommentRecord[]> {
  const { connection, workspaceId } = params;
  if (connection.platform === 'tiktok') {
    throw new SocialAdapterError(
      'COMMENTS_UNSUPPORTED',
      'TikTok comment sync is unsupported via official public creator APIs.',
      501,
      false
    );
  }
  const now = new Date().toISOString();
  const accessToken = decryptSecretToken(connection.encryptedAccessToken);

  if (connection.platform === 'youtube') {
    if (!connection.grantedScopes.includes('https://www.googleapis.com/auth/youtube.force-ssl')) {
      throw new SocialAdapterError('MISSING_SCOPE', 'YouTube comment sync requires youtube.force-ssl.', 403, false);
    }
    const res = await transport(
      `https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&allThreadsRelatedToChannelId=${encodeURIComponent(
        connection.accountId
      )}&maxResults=25`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!res.ok) {
      throw new SocialAdapterError(
        'YOUTUBE_COMMENTS_SYNC_FAILED',
        `YouTube commentThreads fetch failed (HTTP ${res.status}).`,
        502,
        res.status >= 500 || res.status === 429
      );
    }
    const json = await res.json();
    const items: any[] = Array.isArray(json?.items) ? json.items : [];
    return items.map((item) => {
      const top = item?.snippet?.topLevelComment;
      const snip = top?.snippet || {};
      const text = String(snip.textOriginal || snip.textDisplay || '');
      return {
        id: newId('cmt'),
        workspaceId,
        platform: 'youtube',
        projectId: null,
        externalPostId: String(item?.snippet?.videoId || ''),
        sourceCommentId: String(top?.id || item?.id || newId('ytcmt')),
        authorDisplay: String(snip.authorDisplayName || 'YouTube Viewer'),
        content: text,
        publishedAt: String(snip.publishedAt || now),
        likes: typeof snip.likeCount === 'number' ? snip.likeCount : null,
        replyCount: typeof item?.snippet?.totalReplyCount === 'number' ? item.snippet.totalReplyCount : null,
        permalink: item?.snippet?.videoId ? `https://youtube.com/watch?v=${item.snippet.videoId}` : null,
        sentiment: text.includes('?') ? 'QUESTION' : 'UNCLASSIFIED',
        status: 'UNANSWERED',
        replyDraft: '',
        repliedAt: null,
        provenance: 'LIVE_OFFICIAL_API',
        syncedAt: now,
      };
    });
  }

  // Instagram comments sync
  const metaVersion = getMetaGraphApiVersion();
  if (!isInstagramProfessionalAccountType(connection.accountType)) {
    throw new SocialAdapterError('INSTAGRAM_ACCOUNT_INELIGIBLE', 'Instagram Professional account required.', 403, false);
  }
  const missingCommentSyncScopes = ['instagram_manage_comments', 'pages_read_engagement'].filter(
    (s) => !connection.grantedScopes.includes(s)
  );
  if (missingCommentSyncScopes.length > 0) {
    throw new SocialAdapterError(
      'INSTAGRAM_PERMISSION_MISSING',
      `Instagram comments sync requires the following scope(s): ${missingCommentSyncScopes.join(', ')}.`,
      403,
      false
    );
  }
  const mediaRes = await transport(
    `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(
      connection.accountId
    )}/media?fields=id,permalink,comments{id,text,username,timestamp,like_count}&limit=10&access_token=${encodeURIComponent(
      accessToken
    )}`,
    { method: 'GET' }
  );
  if (!mediaRes.ok) {
    throw new SocialAdapterError(
      'INSTAGRAM_COMMENTS_SYNC_FAILED',
      `Instagram comments sync failed (HTTP ${mediaRes.status}).`,
      502,
      mediaRes.status >= 500 || mediaRes.status === 429
    );
  }
  const json = await mediaRes.json();
  const results: CommentRecord[] = [];
  for (const media of Array.isArray(json?.data) ? json.data : []) {
    for (const c of Array.isArray(media?.comments?.data) ? media.comments.data : []) {
      const text = String(c?.text || '');
      results.push({
        id: newId('cmt'),
        workspaceId,
        platform: 'instagram',
        projectId: null,
        externalPostId: String(media?.id || ''),
        sourceCommentId: String(c?.id || newId('igcmt')),
        authorDisplay: c?.username ? `@${c.username}` : 'Instagram Viewer',
        content: text,
        publishedAt: String(c?.timestamp || now),
        likes: typeof c?.like_count === 'number' ? c.like_count : null,
        replyCount: null,
        permalink: typeof media?.permalink === 'string' ? media.permalink : null,
        sentiment: text.includes('?') ? 'QUESTION' : 'UNCLASSIFIED',
        status: 'UNANSWERED',
        replyDraft: '',
        repliedAt: null,
        provenance: 'LIVE_OFFICIAL_API',
        syncedAt: now,
      });
    }
  }
  return results;
}
