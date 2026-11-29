# Creator OS — Official Social Integrations & AI Boundary (v2.3)

Creator OS is **manual-first**: all core editorial, asset, metadata, ZIP handoff, manual upload confirmation, and CSV/JSON analytics import workflows operate with zero social OAuth credentials and zero AI keys.

---

## 1. Registered OAuth Callback URIs
Configure these exact redirect URIs in Google Cloud Console, Meta for Developers, and TikTok for Developers:

| Platform | Development (`ais-dev`) | Shared / Preview (`ais-pre`) |
| :--- | :--- | :--- |
| **YouTube Shorts** | `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/youtube` | `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/youtube` |
| **Instagram Reels** | `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/instagram` | `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/instagram` |
| **TikTok** | `https://ais-dev-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/tiktok` | `https://ais-pre-5f3dp7l43cxmfdjsls344t-538465159956.asia-southeast1.run.app/auth/callback/tiktok` |

---

## 2. Platform Capability & Protocol Matrix (v2.3)

| Platform | Official API Protocol Details | Required Env Vars | Capability & Guard Rules |
| :--- | :--- | :--- | :--- |
| **YouTube Shorts** | OAuth 2.0 + PKCE (`S256`); YouTube Data API v3 resumable streaming upload (`uploadType=resumable`); YouTube Analytics v2 reports; `commentThreads` sync & `comments.insert` replies. | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | Blocks non-video assets and unapproved variants at preflight; async `202 Accepted` execution via worker; supports `Retry-After` backoff and cancellation. |
| **Instagram Reels (Professional)** | Centralized Meta Graph API (`META_GRAPH_API_VERSION=v22.0`); requests `pages_show_list`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`; discovers linked IG Professional account via `/me/accounts`; creates Reels container using short-lived signed HTTPS media URL, polls `status_code` until `FINISHED`, publishes via `media_publish`, and fetches genuine `permalink` (never fabricated). | `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION` | Personal Instagram accounts are explicitly ineligible; requires Facebook Page linkage and Meta App Review for live publishing, insights, and comment replies. |
| **TikTok** | OAuth 2.0 + PKCE; separates **Direct Post** (`video.publish`) from **Inbox Upload** (`video.upload`) capability checks; deterministic chunk planner (`planTikTokUploadChunks`); `video.list` analytics sync. | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_APP_AUDITED` | Unaudited apps (`TIKTOK_APP_AUDITED=false`) fail closed with `403 TIKTOK_AUDIT_REQUIRED` for non-`SELF_ONLY` Direct Post visibility; comment inbox sync/reply is honestly marked unsupported (unavailable in TikTok public creator APIs). |

---

## 3. Multi-Platform Publishing & Comment Honesty
- **Independent Destination Jobs**: Batch publishing (`POST /api/v1/workspaces/:wsId/publishing/batch-execute`) creates independent child `BackgroundJob` entries linked by `batchId`; an upstream failure on one platform never cancels or blocks another platform.
- **Honest Comments**: Saving a local reply draft stores status `DRAFT_SAVED` only. Posting a live reply requires an eligible connected YouTube or Instagram account, returns `202 Accepted`, and transitions to `REPLIED` only after the provider returns a real `providerReplyId`.

---

## 4. Optional AI Provider Boundary (`INT-03`)
- Disabled by default (`AI_PROVIDER_ENABLED=false` → status `NOT_CONFIGURED`).
- Supports `gemini` and `openai_compatible` adapters only when both server-side env vars and the workspace owner's explicit AI opt-in are enabled.
- Wraps all user-provided inputs in `<UNTRUSTED_USER_CONTENT>` delimiters, validates structured JSON output with Zod, records audit telemetry, and stores suggestions separately without ever overwriting manual metadata.
