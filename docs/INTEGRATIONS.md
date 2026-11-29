# Creator OS — Official Social Platform Integrations Guide (v2.2)

Creator OS implements official server-side OAuth 2.0 + publishing/analytics/comment adapters for **YouTube Shorts**, **Instagram Reels (Professional)**, and **TikTok**.

> **Honest Readiness Rule:** Without configured server credentials and completed platform reviews, every platform truthfully reports `NOT_CONFIGURED` / `Needs developer configuration`, while **Manual Upload** and **Manual Handoff ZIP Export** remain 100% functional.

## 1. Exact OAuth Redirect Callback URIs
Register these exact redirect URIs in your Google Cloud, Meta for Developers, and TikTok for Developers consoles:

### Development Environment (`ais-dev`)
- **YouTube**: `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/youtube`
- **Instagram (Meta)**: `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/instagram`
- **TikTok**: `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/tiktok`

### Shared / Production Preview Environment (`ais-pre`)
- **YouTube**: `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/youtube`
- **Instagram (Meta)**: `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/instagram`
- **TikTok**: `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/tiktok`

---

## 2. Platform Capability & Compliance Matrix

| Platform | Required Env Secrets | Required OAuth Scopes | Publishing API | Analytics API | Comment Read/Reply | Critical External Constraints |
| --- | --- | --- | --- | --- | --- | --- |
| **YouTube Shorts** | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | `youtube.readonly`, `youtube.upload`, `yt-analytics.readonly`, `youtube.force-ssl` | Resumable `videos.insert` | YouTube Analytics v2 (`reports`) | Supported (`commentThreads`, `comments.insert`) | Google OAuth verification required for sensitive upload scopes; default YouTube Data API quota is 10,000 units/day (~1,600 units per upload). |
| **Instagram Reels** | `META_APP_ID`, `META_APP_SECRET` | `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`, `pages_show_list` | Meta Graph Reels container create → poll status → `media_publish` | Media & Account Insights | Supported (with `instagram_manage_comments`) | **Professional account required** (Business or Creator linked to a Facebook Page). Personal Instagram accounts are rejected cleanly with guidance. Video container requires publicly reachable HTTPS signed media URL. Meta App Review required for public users. |
| **TikTok** | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_APP_AUDITED` | `user.info.basic`, `video.upload`, `video.publish`, `video.list` | Content Posting API (`post/publish/video/init` + status poll) | Video list / basic stats (where granted) | **Explicitly Unsupported (`501 CAPABILITY_UNSUPPORTED`)** | Unaudited TikTok apps are strictly enforced to **`SELF_ONLY` (private draft)** privacy by Creator OS (`TIKTOK_APP_AUDITED=false`). Public direct posting requires passing TikTok Content Posting API audit. Comment reply API is not available in standard Creator API and returns truthful `501` with manual fallback. |

---

## 3. Token Storage, Refresh & Failure Isolation
- **Encrypted Vault**: All OAuth tokens are stored encrypted with AES-256-GCM (`server/auth/crypto.ts`). Plaintext access/refresh tokens never touch `.data/store.json`.
- **Single-Use PKCE + State**: Each OAuth start persists a short-lived state record and PKCE verifier; replaying a callback state fails with `400`.
- **Per-Platform Failure Isolation**: When a creator publishes to multiple destinations (e.g., YouTube + Instagram + TikTok), each destination runs as an isolated publish job. A failure or missing credential on one platform never rolls back or blocks other platforms or Manual Upload handoff.
- **Safe Disconnect**: Disconnecting an account revokes/clears the stored encrypted token bundle and switches future jobs back to `Manual Upload` without deleting published history or metadata.
