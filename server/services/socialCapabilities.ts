import {
  isInstagramProfessionalAccountType,
  type CapabilityEntry,
  type IntegrationStatus,
  type PlatformIntegrationSnapshot,
  type PlatformKey,
  type SocialConnectionRecord,
} from '../../shared/domain';

export const DEFAULT_META_GRAPH_API_VERSION = 'v22.0';

/**
 * Centralized, validated Meta Graph API version resolver (META-01).
 * Never hardcodes scattered `v21.0` strings across routes or adapters.
 */
export function getMetaGraphApiVersion(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.META_GRAPH_API_VERSION?.trim();
  if (!configured) return DEFAULT_META_GRAPH_API_VERSION;
  if (!/^v\d+\.\d+$/.test(configured)) {
    throw new Error(
      `Invalid META_GRAPH_API_VERSION="${configured}". Expected version string like "v22.0".`
    );
  }
  return configured;
}

/**
 * Optional numeric Facebook Page ID for single-instance direct Page discovery fallback
 * when /me/accounts returns empty. Never exposed to frontend or public API responses.
 */
export function getMetaFacebookPageId(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.META_FACEBOOK_PAGE_ID?.trim();
  if (!configured) return null;
  if (!/^\d+$/.test(configured)) {
    throw new Error('Invalid META_FACEBOOK_PAGE_ID configuration; expected a numeric Facebook Page ID.');
  }
  return configured;
}

export function getPublicAppBaseUrl(requestOrigin?: string): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, '');
  }
  return `http://localhost:${process.env.PORT || 3000}`;
}

export function getOAuthCallbackBaseUrl(requestOrigin?: string): string {
  const cbBase = process.env.OAUTH_CALLBACK_BASE_URL?.trim();
  if (cbBase && /^https?:\/\//i.test(cbBase)) {
    return cbBase.replace(/\/+$/, '');
  }
  const apiBase = process.env.API_URL?.trim();
  if (apiBase && /^https?:\/\//i.test(apiBase)) {
    return apiBase.replace(/\/+$/, '');
  }
  return getPublicAppBaseUrl(requestOrigin);
}

export function getPlatformOAuthCallbackUrl(platform: PlatformKey, requestOrigin?: string): string {
  return `${getOAuthCallbackBaseUrl(requestOrigin)}/auth/callback/${platform}`;
}

export function isPlatformServerConfigured(platform: PlatformKey): boolean {
  if (platform === 'youtube') {
    return Boolean(process.env.YOUTUBE_CLIENT_ID?.trim() && process.env.YOUTUBE_CLIENT_SECRET?.trim());
  }
  if (platform === 'instagram') {
    return Boolean(process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim());
  }
  if (platform === 'tiktok') {
    return Boolean(process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim());
  }
  return false;
}

export function isTikTokAppAudited(): boolean {
  return String(process.env.TIKTOK_APP_AUDITED || '').toLowerCase() === 'true';
}

function hasScopes(granted: string[], required: string[]): boolean {
  if (required.length === 0) return true;
  const set = new Set(granted);
  return required.every((s) => set.has(s));
}

function buildCapability(
  entry: Omit<CapabilityEntry, 'lastVerifiedAt'>,
  verifiedAt: string
): CapabilityEntry {
  return { ...entry, lastVerifiedAt: verifiedAt };
}

/**
 * Dynamic Server-Side Platform Capability Registry (INT-03, META-01, META-02).
 * Evaluates actual server credentials + workspace connection record + granted scopes + account eligibility.
 * - TikTok Direct Post (`video.publish`) and Inbox Upload (`video.upload`) are tracked separately.
 * - TikTok basic insights strictly require BOTH `user.info.basic` AND `video.list`.
 * - Instagram requires `pages_show_list` alongside `instagram_basic` and Professional account verification.
 */
export function getPlatformIntegrationsSnapshot(
  connections: SocialConnectionRecord[] = [],
  requestOrigin?: string
): PlatformIntegrationSnapshot[] {
  const now = new Date().toISOString();
  const metaGraphVersion = getMetaGraphApiVersion();
  const byPlatform = new Map<PlatformKey, SocialConnectionRecord>();
  for (const conn of connections) {
    byPlatform.set(conn.platform, conn);
  }

  // 1. YouTube Shorts
  const ytConfigured = isPlatformServerConfigured('youtube');
  const ytConn = byPlatform.get('youtube') || null;
  const ytConnected = Boolean(ytConn && ytConn.status === 'CONNECTED');
  const ytScopes = ytConn?.grantedScopes || [];
  const ytPublishReady =
    ytConfigured && ytConnected && hasScopes(ytScopes, ['https://www.googleapis.com/auth/youtube.upload']);
  const ytAnalyticsReady =
    ytConfigured && ytConnected && hasScopes(ytScopes, ['https://www.googleapis.com/auth/yt-analytics.readonly']);
  const ytCommentsReady =
    ytConfigured && ytConnected && hasScopes(ytScopes, ['https://www.googleapis.com/auth/youtube.force-ssl']);

  const ytStatus: IntegrationStatus = ytConn
    ? ytConn.status
    : ytConfigured
      ? 'READY_TO_CONNECT'
      : 'NOT_CONFIGURED';

  // 2. Instagram Reels (Professional accounts only)
  const igConfigured = isPlatformServerConfigured('instagram');
  const igConn = byPlatform.get('instagram') || null;
  const igHasVerifiedIdentity = Boolean(
    igConn &&
      igConn.accountId !== 'ig_unverified_account' &&
      igConn.accountHandle !== '@instagram-unverified'
  );
  const igConnected = Boolean(igConn && igConn.status === 'CONNECTED' && igHasVerifiedIdentity);
  const igProfessional = isInstagramProfessionalAccountType(igConn?.accountType);
  const igConfirmedPersonal = igConn?.accountType === 'PERSONAL';
  const igScopes = igConn?.grantedScopes || [];
  const igPublishReady =
    igConfigured &&
    igConnected &&
    igProfessional &&
    hasScopes(igScopes, ['pages_show_list', 'instagram_basic', 'instagram_content_publish']);
  const igInsightsReady =
    igConfigured &&
    igConnected &&
    igProfessional &&
    hasScopes(igScopes, ['pages_show_list', 'instagram_basic', 'instagram_manage_insights']);
  const igCommentsReady =
    igConfigured &&
    igConnected &&
    igProfessional &&
    hasScopes(igScopes, [
      'pages_show_list',
      'pages_read_engagement',
      'instagram_basic',
      'instagram_manage_comments',
    ]);
  const igAppAudited = Boolean(igConn?.appAudited || process.env.META_APP_AUDITED === 'true');

  const igStatus: IntegrationStatus = igConn
    ? !igHasVerifiedIdentity || (!igProfessional && igConnected)
      ? 'CAPABILITY_UNAVAILABLE'
      : igConn.status
    : igConfigured
      ? 'READY_TO_CONNECT'
      : 'NOT_CONFIGURED';

  // 3. TikTok (Direct Post vs Inbox Upload separated; Insights requires BOTH user.info.basic AND video.list)
  const ttConfigured = isPlatformServerConfigured('tiktok');
  const ttConn = byPlatform.get('tiktok') || null;
  const ttConnected = Boolean(ttConn && ttConn.status === 'CONNECTED');
  const ttScopes = ttConn?.grantedScopes || [];
  const ttAudited = Boolean(ttConn?.appAudited || isTikTokAppAudited());
  const ttDirectPostReady = ttConfigured && ttConnected && hasScopes(ttScopes, ['video.publish']);
  const ttInboxReady = ttConfigured && ttConnected && hasScopes(ttScopes, ['video.upload']);
  const ttInsightsReady =
    ttConfigured && ttConnected && hasScopes(ttScopes, ['user.info.basic', 'video.list']);

  const ttStatus: IntegrationStatus = ttConn
    ? ttConn.status
    : ttConfigured
      ? 'READY_TO_CONNECT'
      : 'NOT_CONFIGURED';

  return [
    {
      platform: 'youtube',
      displayName: 'YouTube Shorts',
      connectionStatus: ytStatus,
      serverCredentialsConfigured: ytConfigured,
      officialApiPublishingEnabled: ytPublishReady,
      directPostEnabled: ytPublishReady,
      inboxUploadEnabled: false,
      graphApiVersion: null,
      accountHandle: ytConn?.accountHandle || null,
      accountType: ytConn?.accountType || null,
      grantedScopes: ytScopes,
      appAudited: true,
      callbackUrl: getPlatformOAuthCallbackUrl('youtube', requestOrigin),
      lastVerifiedAt: ytConn?.lastVerifiedAt || now,
      prerequisites: [
        'Configure Google Cloud OAuth 2.0 server secrets (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET).',
        'Enable YouTube Data API v3 and YouTube Analytics API in Google Cloud Console.',
        `Register exact redirect URI: ${getPlatformOAuthCallbackUrl('youtube', requestOrigin)}`,
        'Complete Google OAuth verification for sensitive upload scopes and monitor daily quota units.',
      ],
      capabilities: [
        buildCapability(
          {
            key: 'accountProfile',
            label: 'Channel Profile Read',
            state: !ytConfigured
              ? 'not_configured'
              : !ytConnected
                ? 'permission_required'
                : 'supported',
            requiredScopes: ['https://www.googleapis.com/auth/youtube.readonly'],
            explanation: ytConnected
              ? `Connected to ${ytConn?.accountHandle}.`
              : 'Requires Google OAuth credentials and channel owner authorization.',
            fallbackAction: 'Maintain Channel Identity manually in Creator OS.',
          },
          ytConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'videoPublish',
            label: 'Resumable Video Upload (videos.insert)',
            state: !ytConfigured
              ? 'not_configured'
              : !ytConnected
                ? 'permission_required'
                : ytPublishReady
                  ? 'supported'
                  : 'permission_missing',
            requiredScopes: ['https://www.googleapis.com/auth/youtube.upload'],
            explanation: ytPublishReady
              ? 'Official streaming resumable upload + processing status polling enabled.'
              : 'Requires YOUTUBE_CLIENT_ID/SECRET and granted youtube.upload scope.',
            fallbackAction: 'Use Manual Upload ZIP handoff package in Publishing Center.',
          },
          ytConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'accountInsights',
            label: 'YouTube Analytics Reports',
            state: !ytConfigured
              ? 'not_configured'
              : !ytConnected
                ? 'permission_required'
                : ytAnalyticsReady
                  ? 'supported'
                  : 'permission_missing',
            requiredScopes: ['https://www.googleapis.com/auth/yt-analytics.readonly'],
            explanation: ytAnalyticsReady
              ? 'Channel-owner analytics queries enabled.'
              : 'Requires yt-analytics.readonly scope and authorized channel owner.',
            fallbackAction: 'Import manual CSV/JSON snapshots or inspect YouTube Studio.',
          },
          ytConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'commentsRead',
            label: 'Comment Threads & Replies',
            state: !ytConfigured
              ? 'not_configured'
              : !ytConnected
                ? 'permission_required'
                : ytCommentsReady
                  ? 'supported'
                  : 'permission_missing',
            requiredScopes: ['https://www.googleapis.com/auth/youtube.force-ssl'],
            explanation: ytCommentsReady
              ? 'Official YouTube comment thread sync and provider-confirmed replies active.'
              : 'Requires youtube.force-ssl scope and connected channel.',
            fallbackAction: 'Save local draft and manage comments directly in YouTube Studio.',
          },
          ytConn?.lastVerifiedAt || now
        ),
      ],
    },
    {
      platform: 'instagram',
      displayName: 'Instagram Reels',
      connectionStatus: igStatus,
      serverCredentialsConfigured: igConfigured,
      officialApiPublishingEnabled: igPublishReady,
      directPostEnabled: igPublishReady,
      inboxUploadEnabled: false,
      graphApiVersion: metaGraphVersion,
      accountHandle: igHasVerifiedIdentity ? igConn?.accountHandle || null : null,
      accountType: igHasVerifiedIdentity ? igConn?.accountType || null : 'UNKNOWN',
      grantedScopes: igScopes,
      appAudited: igAppAudited,
      callbackUrl: getPlatformOAuthCallbackUrl('instagram', requestOrigin),
      lastVerifiedAt: igConn?.lastVerifiedAt || now,
      prerequisites: [
        'Connect an eligible Instagram Professional (Creator or Business) account linked to a Facebook Page — Personal accounts are unsupported.',
        `Configure Meta App server secrets (META_APP_ID, META_APP_SECRET) targeting Graph API ${metaGraphVersion}.`,
        `Register exact redirect URI: ${getPlatformOAuthCallbackUrl('instagram', requestOrigin)}`,
        'Complete Meta App Review for pages_show_list, pages_read_engagement, instagram_basic, instagram_content_publish, instagram_manage_insights, and instagram_manage_comments.',
      ],
      capabilities: [
        buildCapability(
          {
            key: 'videoPublish',
            label: 'Reels Container Publishing',
            state: !igConfigured
              ? 'not_configured'
              : !igConnected
                ? 'permission_required'
                : !igProfessional
                  ? 'account_ineligible'
                  : igPublishReady
                    ? 'supported'
                    : 'app_review_required',
            requiredScopes: ['pages_show_list', 'instagram_basic', 'instagram_content_publish'],
            explanation: igPublishReady
              ? `Two-step container upload, status polling until FINISHED, and permalink lookup enabled (Meta Graph ${metaGraphVersion}).`
              : !igHasVerifiedIdentity && igConn
                ? 'Account identity is Unknown / Verification Required. Reconnect via Facebook Login and select an Instagram Professional account linked to a Facebook Page.'
                : igConfirmedPersonal && igConnected
                  ? 'Confirmed Personal account is unsupported for Reels publishing via Instagram Graph API. Convert to Professional Creator or Business and link to a Facebook Page.'
                  : !igProfessional && igConnected
                    ? `Account verification status is Unknown / Verification Required (${igConn?.accountType || 'UNKNOWN'}).`
                    : `Missing required Meta permissions: ${['pages_show_list', 'instagram_basic', 'instagram_content_publish'].filter((s) => !igScopes.includes(s)).join(', ')}.`,
            fallbackAction: 'Export Manual Upload ZIP package and publish via Instagram or Meta Business Suite.',
          },
          igConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'videoInsights',
            label: 'Reels & Account Insights',
            state: !igConfigured
              ? 'not_configured'
              : !igConnected
                ? 'permission_required'
                : !igProfessional
                  ? 'account_ineligible'
                  : igInsightsReady
                    ? 'supported'
                    : 'app_review_required',
            requiredScopes: ['pages_show_list', 'instagram_basic', 'instagram_manage_insights'],
            explanation: igInsightsReady
              ? 'Official Insights sync enabled for connected Professional account.'
              : !igHasVerifiedIdentity && igConn
                ? 'Account identity is Unknown / Verification Required. Reconnect via Facebook Login.'
                : igConfirmedPersonal && igConnected
                  ? 'Confirmed Personal account is unsupported for Instagram Graph Insights.'
                  : !igProfessional && igConnected
                    ? `Account verification status is Unknown / Verification Required (${igConn?.accountType || 'UNKNOWN'}).`
                    : `Missing required Meta permissions: ${['pages_show_list', 'instagram_basic', 'instagram_manage_insights'].filter((s) => !igScopes.includes(s)).join(', ')}.`,
            fallbackAction: 'Import manual CSV/JSON exports or view Instagram Professional Dashboard.',
          },
          igConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'commentsRead',
            label: 'Instagram Comments & Replies',
            state: !igConfigured
              ? 'not_configured'
              : !igConnected
                ? 'permission_required'
                : !igProfessional
                  ? 'account_ineligible'
                  : igCommentsReady
                    ? 'supported'
                    : 'app_review_required',
            requiredScopes: ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_manage_comments'],
            explanation: igCommentsReady
              ? 'Official Instagram comment inbox and provider-confirmed replies enabled.'
              : !igHasVerifiedIdentity && igConn
                ? 'Account identity is Unknown / Verification Required. Reconnect via Facebook Login.'
                : igConfirmedPersonal && igConnected
                  ? 'Confirmed Personal account is unsupported for Instagram comment moderation.'
                  : !igProfessional && igConnected
                    ? `Account verification status is Unknown / Verification Required (${igConn?.accountType || 'UNKNOWN'}).`
                    : `Missing required Meta permissions: ${['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_manage_comments'].filter((s) => !igScopes.includes(s)).join(', ')}.`,
            fallbackAction: 'Save local draft and manage comments natively inside Instagram.',
          },
          igConn?.lastVerifiedAt || now
        ),
      ],
    },
    {
      platform: 'tiktok',
      displayName: 'TikTok',
      connectionStatus: ttStatus,
      serverCredentialsConfigured: ttConfigured,
      // Strict separation (INT-03): officialApiPublishingEnabled reflects Direct Post capability;
      // inboxUploadEnabled is reported independently so video.upload alone never claims Direct Post readiness.
      officialApiPublishingEnabled: ttDirectPostReady,
      directPostEnabled: ttDirectPostReady,
      inboxUploadEnabled: ttInboxReady,
      graphApiVersion: null,
      accountHandle: ttConn?.accountHandle || null,
      accountType: ttConn?.accountType || null,
      grantedScopes: ttScopes,
      appAudited: ttAudited,
      callbackUrl: getPlatformOAuthCallbackUrl('tiktok', requestOrigin),
      lastVerifiedAt: ttConn?.lastVerifiedAt || now,
      prerequisites: [
        'Configure TikTok Developer App server secrets (TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET).',
        `Register exact redirect URI: ${getPlatformOAuthCallbackUrl('tiktok', requestOrigin)}`,
        'Complete TikTok Content Posting API audit before public Direct Post is allowed (unaudited clients are restricted to SELF_ONLY private visibility).',
        'TikTok Display API covers basic profile/video metadata only (requires both user.info.basic and video.list); Research API is never used.',
      ],
      capabilities: [
        buildCapability(
          {
            key: 'publicDirectPost',
            label: 'Content Posting API — Direct Post',
            state: !ttConfigured
              ? 'not_configured'
              : !ttConnected
                ? 'permission_required'
                : ttDirectPostReady && ttAudited
                  ? 'supported'
                  : ttDirectPostReady && !ttAudited
                    ? 'app_review_required'
                    : 'permission_missing',
            requiredScopes: ['video.publish'],
            explanation:
              ttDirectPostReady && ttAudited
                ? 'Audited Direct Post active with creator info query, compliant chunked upload, and explicit user consent.'
                : ttDirectPostReady && !ttAudited
                  ? 'Connected with video.publish, but app is unaudited: restricted to SELF_ONLY private visibility until TikTok audit passes.'
                  : 'Requires TIKTOK_CLIENT_KEY/SECRET, video.publish scope, and Content Posting API audit for public posts.',
            fallbackAction: 'Use Manual Upload ZIP handoff package or Creator Inbox upload if video.upload is granted.',
          },
          ttConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'draftOrInboxPublish',
            label: 'Creator Inbox / Draft Upload',
            state: !ttConfigured
              ? 'not_configured'
              : !ttConnected
                ? 'permission_required'
                : ttInboxReady
                  ? 'supported'
                  : 'permission_missing',
            requiredScopes: ['video.upload'],
            explanation: ttInboxReady
              ? 'Draft upload to creator TikTok inbox enabled via /v2/post/publish/inbox/video/init/.'
              : 'Requires TikTok OAuth and video.upload scope (distinct from video.publish Direct Post).',
            fallbackAction: 'Use Manual Upload ZIP handoff package.',
          },
          ttConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'accountInsights',
            label: 'Basic Creator Display Metrics',
            state: !ttConfigured
              ? 'not_configured'
              : !ttConnected
                ? 'permission_required'
                : ttInsightsReady
                  ? 'supported'
                  : 'permission_missing',
            requiredScopes: ['user.info.basic', 'video.list'],
            explanation: ttInsightsReady
              ? 'Official TikTok Display API profile and basic public video counters enabled (both user.info.basic and video.list granted).'
              : 'Requires BOTH user.info.basic and video.list scopes for TikTok Display API metrics.',
            fallbackAction: 'Import manual CSV/JSON exports from TikTok Studio Analytics.',
          },
          ttConn?.lastVerifiedAt || now
        ),
        buildCapability(
          {
            key: 'commentsRead',
            label: 'Comments Inbox & Replies',
            state: 'unsupported',
            requiredScopes: [],
            explanation:
              'Creator-facing TikTok comment moderation and replies are not exposed via a general public creator API. Creator OS never scrapes private endpoints or misuses Research API.',
            fallbackAction: 'Manage TikTok comments natively inside TikTok Studio.',
          },
          now
        ),
      ],
    },
  ];
}

export function isOfficialApiAvailableForPlatform(
  platform: PlatformKey,
  connections: SocialConnectionRecord[] = [],
  tiktokMode: 'DIRECT_POST' | 'INBOX_UPLOAD' = 'DIRECT_POST'
): {
  available: boolean;
  reason: string;
} {
  const snapshot = getPlatformIntegrationsSnapshot(connections).find((p) => p.platform === platform);
  if (!snapshot) {
    return { available: false, reason: 'Unsupported platform.' };
  }
  if (platform === 'tiktok') {
    if (tiktokMode === 'INBOX_UPLOAD') {
      return snapshot.inboxUploadEnabled
        ? { available: true, reason: 'TikTok Creator Inbox upload (video.upload) is ready.' }
        : {
            available: false,
            reason: `TikTok Inbox upload requires granted video.upload scope (${snapshot.connectionStatus}).`,
          };
    }
    return snapshot.directPostEnabled
      ? { available: true, reason: 'TikTok Direct Post (video.publish) is ready.' }
      : {
          available: false,
          reason: `TikTok Direct Post requires granted video.publish scope (${snapshot.connectionStatus}).`,
        };
  }
  if (snapshot.officialApiPublishingEnabled) {
    return { available: true, reason: `${snapshot.displayName} Official API publishing is ready.` };
  }
  return {
    available: false,
    reason: `${snapshot.displayName} Official API publishing is locked (${snapshot.connectionStatus}). ${snapshot.prerequisites[0]}`,
  };
}
