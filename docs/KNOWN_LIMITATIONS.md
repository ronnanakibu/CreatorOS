# Creator OS — Known Limitations & External Prerequisites (v2.2)

Creator OS v2.2 is classified as **`Production Candidate — External Setup Pending`**. The items below are explicit, truthful boundaries—never simulated or hidden.

## 1. External OAuth Credentials & Platform Reviews Required for Official API Mode
- **YouTube Shorts**: Requires owner-provided `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET`, Google Cloud YouTube Data API v3 + YouTube Analytics API enabled, registered callback URIs, and Google OAuth sensitive-scope verification for public users. Daily YouTube Data API quotas (~10,000 units/day default) apply.
- **Instagram Reels**: Requires owner-provided `META_APP_ID` and `META_APP_SECRET`, Meta App Review for publishing/insights/comments scopes, and an **Instagram Professional (Business or Creator) account linked to a Facebook Page**. Personal Instagram accounts are unsupported by Meta Graph API. Video publishing also requires a publicly reachable HTTPS signed media URL (`APP_URL`).
- **TikTok**: Requires owner-provided `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` and Content Posting API approval. Until `TIKTOK_APP_AUDITED=true` is set after passing TikTok's official audit, Creator OS strictly restricts official TikTok uploads to **`SELF_ONLY` (private draft)** privacy. TikTok comment replies are not supported by the standard API and honestly return `501 CAPABILITY_UNSUPPORTED`.

## 2. Optional AI Provider Boundary
- AI Assistance (`AI_GATEWAY` / `AI_ASSISTED` metadata) remains **`NOT_CONFIGURED`** and disabled by default. No Gemini, OpenAI, Anthropic, or external model calls occur unless the owner explicitly configures server-side provider secrets and enables AI mode per workspace.

## 3. File-Backed Persistence Scaling Boundary
- The current v2.2 persistence engine uses atomic file-backed JSON storage (`.data/store.json`) and local private file uploads (`.data/uploads/`). This is reliable for single-instance servers or Cloud Run deployments backed by a mounted persistent volume (`DATA_DIR`), and includes automated backups and restore.
- For multi-region horizontal auto-scaling across concurrent stateless replicas, migrating `.data/store.json` to a managed transactional database (Cloud SQL / Firestore) and `.data/uploads/` to Cloud Storage buckets is recommended as the next infrastructure step.

## 4. External Infrastructure Deployment
- A production `Dockerfile` and Cloud Run deployment runbook are included and the production bundle builds cleanly (`vite build`), while final Cloud Run provisioning, Secret Manager binding, and custom domain DNS remain owner-executed cloud operations.
