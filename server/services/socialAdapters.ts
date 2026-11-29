import type {
  Asset,
  PlatformKey,
  PlatformVariant,
  PublishJob,
  SocialConnectionRecord,
} from '../../shared/domain';
import { decryptSecretToken, encryptSecretToken } from '../auth/crypto';
import {
  getPlatformOAuthCallbackUrl,
  isPlatformServerConfigured,
  isTikTokAppAudited,
} from './socialCapabilities';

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

  constructor(code: string, message: string, statusCode = 400, retryable = false) {
    super(message);
    this.name = 'SocialAdapterError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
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
    const scopes = [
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
      url: `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`,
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

    // Fetch channel profile via YouTube Data API v3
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
    const query = new URLSearchParams({
      client_id: process.env.META_APP_ID!,
      client_secret: process.env.META_APP_SECRET!,
      redirect_uri: params.redirectUri,
      code: params.code,
    });
    const tokenRes = await transport(`https://graph.facebook.com/v21.0/oauth/access_token?${query}`, {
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
    const tokenJson = await tokenRes.json();
    const accessToken = String(tokenJson.access_token || '');
    if (!accessToken) {
      throw new SocialAdapterError('OAUTH_INVALID_TOKEN', 'Meta token response missing access_token.', 502);
    }

    // Verify granted permissions and Instagram Professional account eligibility
    const meRes = await transport(
      `https://graph.facebook.com/v21.0/me/accounts?fields=instagram_business_account{id,username,name,account_type}&access_token=${encodeURIComponent(accessToken)}`,
      { method: 'GET' }
    );
    const meJson = meRes.ok ? await meRes.json().catch(() => ({})) : {};
    const igAcct = meJson?.data?.[0]?.instagram_business_account;
    const rawType = String(igAcct?.account_type || '').toUpperCase();
    const accountType: SocialConnectionRecord['accountType'] =
      rawType === 'BUSINESS'
        ? 'PROFESSIONAL_BUSINESS'
        : rawType === 'CREATOR' || rawType === 'MEDIA_CREATOR'
          ? 'PROFESSIONAL_CREATOR'
          : igAcct?.id
            ? 'PROFESSIONAL_BUSINESS'
            : 'PERSONAL';

    const permRes = await transport(
      `https://graph.facebook.com/v21.0/me/permissions?access_token=${encodeURIComponent(accessToken)}`,
      { method: 'GET' }
    );
    const permJson = permRes.ok ? await permRes.json().catch(() => ({})) : {};
    const grantedScopes: string[] = Array.isArray(permJson?.data)
      ? permJson.data
          .filter((p: any) => p.status === 'granted' && typeof p.permission === 'string')
          .map((p: any) => p.permission)
      : [];

    return {
      accountId: String(igAcct?.id || 'ig_unverified_account'),
      accountHandle: igAcct?.username ? `@${igAcct.username}` : '@instagram-account',
      accountName: String(igAcct?.name || igAcct?.username || 'Instagram Account'),
      accountType,
      grantedScopes,
      accessToken,
      refreshToken: null,
      expiresInSec: typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 5184000,
      appAudited: grantedScopes.includes('instagram_content_publish'),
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
  publicUrl: string | null;
  publishedAt: string;
}

/**
 * Official per-platform publishing adapters.
 * Strictly enforces:
 * - explicit user confirmation for live publish
 * - valid OAuth connection and granted scopes
 * - Instagram Professional account eligibility
 * - TikTok creator info query + privacy level guard (unaudited clients restricted to SELF_ONLY)
 * - final platform processing status verification before marking PUBLISHED_API
 */
export async function executeOfficialPlatformPublish(
  params: {
    connection: SocialConnectionRecord;
    job: PublishJob;
    variant: PlatformVariant;
    asset: Asset;
    videoBuffer: Buffer;
    publicMediaUrl?: string;
  },
  transport: HttpTransport = defaultTransport
): Promise<OfficialPublishOutcome> {
  const { connection, job, variant, asset, videoBuffer } = params;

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

  const accessToken = decryptSecretToken(connection.encryptedAccessToken);
  const meta = variant.manual;

  // 1. YOUTUBE RESUMABLE UPLOAD (videos.insert + status polling)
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

    const initRes = await transport(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(videoBuffer.length),
          'X-Upload-Content-Type': asset.detectedMimeType || 'video/mp4',
        },
        body: JSON.stringify({
          snippet: {
            title: meta.title.slice(0, 100),
            description: descriptionWithTags.slice(0, 5000),
            tags: meta.keywordsTags.slice(0, 30),
            categoryId: '27', // Education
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
        initRes.status === 429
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

    const uploadUrl = initRes.headers.get('location');
    if (!uploadUrl) {
      throw new SocialAdapterError('YOUTUBE_MISSING_UPLOAD_URI', 'YouTube did not return a resumable Location header.', 502);
    }

    const putRes = await transport(uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': asset.detectedMimeType || 'video/mp4',
        'Content-Length': String(videoBuffer.length),
      },
      body: videoBuffer,
    });
    if (!putRes.ok) {
      throw new SocialAdapterError(
        'YOUTUBE_UPLOAD_TRANSFER_FAILED',
        `YouTube media transfer failed (HTTP ${putRes.status}).`,
        502,
        putRes.status >= 500
      );
    }
    const uploaded = await putRes.json();
    const videoId = String(uploaded?.id || '');
    if (!videoId) {
      throw new SocialAdapterError('YOUTUBE_MISSING_VIDEO_ID', 'YouTube upload did not return a video ID.', 502);
    }

    // Verify processing state via videos.list before declaring PUBLISHED_API
    const statusRes = await transport(
      `https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${encodeURIComponent(videoId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const statusJson = statusRes.ok ? await statusRes.json().catch(() => ({})) : {};
    const uploadStatus = statusJson?.items?.[0]?.status?.uploadStatus || 'uploaded';
    const finalStatus = uploadStatus === 'processed' ? 'PUBLISHED_API' : 'PROCESSING_API';

    return {
      platform: 'youtube',
      finalStatus,
      providerRequestId: `yt_req_${videoId}`,
      providerMediaId: videoId,
      publicUrl: `https://youtube.com/shorts/${videoId}`,
      publishedAt: new Date().toISOString(),
    };
  }

  // 2. INSTAGRAM PROFESSIONAL REELS CONTAINER PUBLISHING
  if (connection.platform === 'instagram') {
    if (
      connection.accountType !== 'PROFESSIONAL_CREATOR' &&
      connection.accountType !== 'PROFESSIONAL_BUSINESS'
    ) {
      throw new SocialAdapterError(
        'INSTAGRAM_ACCOUNT_INELIGIBLE',
        'Instagram Official API publishing only supports Professional (Creator or Business) accounts.',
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
      `https://graph.facebook.com/v21.0/${encodeURIComponent(connection.accountId)}/media`,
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
        createRes.status >= 500 || createRes.status === 429
      );
    }
    const containerJson = await createRes.json();
    const creationId = String(containerJson?.id || '');
    if (!creationId) {
      throw new SocialAdapterError('INSTAGRAM_MISSING_CONTAINER_ID', 'Meta Graph API did not return a container ID.', 502);
    }

    // Check container processing status before publishing
    const checkRes = await transport(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`,
      { method: 'GET' }
    );
    const checkJson = checkRes.ok ? await checkRes.json().catch(() => ({})) : {};
    if (checkJson?.status_code && checkJson.status_code !== 'FINISHED') {
      return {
        platform: 'instagram',
        finalStatus: 'PROCESSING_API',
        providerRequestId: creationId,
        providerMediaId: creationId,
        publicUrl: null,
        publishedAt: new Date().toISOString(),
      };
    }

    const publishRes = await transport(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(connection.accountId)}/media_publish`,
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
        publishRes.status >= 500
      );
    }
    const pubJson = await publishRes.json();
    const mediaId = String(pubJson?.id || '');
    return {
      platform: 'instagram',
      finalStatus: 'PUBLISHED_API',
      providerRequestId: creationId,
      providerMediaId: mediaId,
      publicUrl: mediaId ? `https://www.instagram.com/reel/${mediaId}/` : null,
      publishedAt: new Date().toISOString(),
    };
  }

  // 3. TIKTOK CONTENT POSTING API — DIRECT POST
  if (!connection.grantedScopes.includes('video.publish')) {
    throw new SocialAdapterError(
      'TIKTOK_SCOPE_MISSING',
      'TikTok Direct Post requires granted video.publish scope.',
      403,
      false
    );
  }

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

  // Step 1: Mandatory creator_info query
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
      creatorInfoRes.status >= 500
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

  // Step 2: Direct Post video/init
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
        video_size: videoBuffer.length,
        chunk_size: videoBuffer.length,
        total_chunk_count: 1,
      },
    }),
  });
  if (!initRes.ok) {
    throw new SocialAdapterError(
      'TIKTOK_INIT_FAILED',
      `TikTok Direct Post init failed (HTTP ${initRes.status}).`,
      502,
      initRes.status >= 500 || initRes.status === 429
    );
  }
  const initJson = await initRes.json();
  const publishId = String(initJson?.data?.publish_id || '');
  const uploadUrl = String(initJson?.data?.upload_url || '');
  if (!publishId || !uploadUrl) {
    throw new SocialAdapterError('TIKTOK_MISSING_UPLOAD_TARGET', 'TikTok init did not return publish_id and upload_url.', 502);
  }

  // Step 3: Upload video bytes
  const putRes = await transport(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': asset.detectedMimeType || 'video/mp4',
      'Content-Range': `bytes 0-${videoBuffer.length - 1}/${videoBuffer.length}`,
      'Content-Length': String(videoBuffer.length),
    },
    body: videoBuffer,
  });
  if (!putRes.ok) {
    throw new SocialAdapterError(
      'TIKTOK_UPLOAD_FAILED',
      `TikTok video chunk upload failed (HTTP ${putRes.status}).`,
      502,
      putRes.status >= 500
    );
  }

  // Step 4: Poll publish status
  const statusRes = await transport('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({ publish_id: publishId }),
  });
  const statusJson = statusRes.ok ? await statusRes.json().catch(() => ({})) : {};
  const ttStatus = String(statusJson?.data?.status || 'PROCESSING_UPLOAD');
  const finalStatus = ttStatus === 'PUBLISH_COMPLETE' ? 'PUBLISHED_API' : 'PROCESSING_API';

  return {
    platform: 'tiktok',
    finalStatus,
    providerRequestId: publishId,
    providerMediaId: String(statusJson?.data?.publicaly_available_post_id?.[0] || publishId),
    publicUrl: null,
    publishedAt: new Date().toISOString(),
  };
}
