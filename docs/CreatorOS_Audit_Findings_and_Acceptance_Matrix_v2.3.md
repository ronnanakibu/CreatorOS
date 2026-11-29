# Creator OS — Audit Findings and Acceptance Matrix

**Audit package version:** 2.3  
**Repository:** `https://github.com/ronnanakibu/CreatorOS`  
**Observed baseline:** public `main`, commit `c73eb1510581ff25e5b542a310893f084ec84653`  
**Audit method:** static source inspection of the repository tree and selected files. This is not a live penetration test, real provider account test, or independently executed production deployment test.  
**Purpose:** provide Google AI Studio with a traceable remediation register and measurable acceptance tests.

> Important: re-check each finding against the current HEAD before applying it. The code may have changed after the baseline inspection. A finding may be marked already fixed only when the current code and a regression test prove it.

---

## Status vocabulary

- `CONFIRMED`: current code reproduces the finding.
- `FIXED_PENDING_TEST`: code changed, regression test not yet passing.
- `FIXED_AND_VERIFIED`: code changed and specific acceptance tests pass.
- `ALREADY_FIXED_AND_VERIFIED`: current repository already contains a correct, tested fix.
- `NOT_APPLICABLE_WITH_EVIDENCE`: current code does not contain the issue; attach exact path/test evidence.
- `EXTERNAL_SETUP_PENDING`: code is complete but a cloud resource, secret, provider review, or real account is unavailable.

Severity:

- **P0 — Critical:** tenant data compromise, global destructive action, or direct security bypass with severe impact.
- **P1 — High:** privilege escalation, data loss, false external success, broken critical operation, or production architecture blocker.
- **P2 — Medium:** reliability, compliance, compatibility, or correctness issue that should be fixed before public SaaS launch.
- **P3 — Low:** maintainability, polish, or documentation-only issue without immediate security/data impact.

---

# 1. Critical / high-severity findings

## SEC-01 — ADMIN can grant OWNER role

- **Severity:** P1 — High.
- **Observed paths:** `server/auth/rbac.ts`, `server/routes/v22Routes.ts`, `server/validation/schemas.ts`.
- **Observed behavior:** `ADMIN` receives `members:manage`. The member role update endpoint accepts all roles, including `OWNER`, and does not require the actor to be an existing OWNER before assigning that role.
- **Impact:** an ADMIN may promote itself or another user to OWNER, bypassing the intended governance boundary.
- **Required fix:** OWNER grant/transfer/demotion must be an OWNER-only operation. ADMIN may manage only the non-owner roles allowed by policy. Protect self-role changes, last-owner invariant, and concurrent mutations in a database transaction.
- **Acceptance tests:**
  1. ADMIN self-promotion to OWNER returns `403`.
  2. ADMIN promotion of another member to OWNER returns `403`.
  3. ADMIN demotion of an existing OWNER returns `403`.
  4. OWNER may perform an allowed owner-transfer flow with explicit confirmation and audit event.
  5. Last OWNER cannot be removed/demoted without a completed transfer.
  6. Concurrent requests cannot leave a workspace with zero owners.

## SEC-02 — CSRF bypass + broad credentialed CORS

- **Severity:** P1 — High.
- **Observed paths:** `server/auth/security.ts`, `server/middleware/security.ts`, `server/routes/api.ts`, `src/lib/api.ts`.
- **Observed behavior:** cookie-authenticated mutations are accepted when `X-Requested-With` equals `CreatorOS-Web` or `XMLHttpRequest`. This is a static custom header, not a per-session CSRF secret. CORS accepts any origin whose string ends with `.run.app` and allows the `X-Requested-With` header with credentials.
- **Impact:** the intended CSRF guarantee is not actually a synchronizer/double-submit token guarantee. The broad `.run.app` origin rule expands the set of origins that may make credentialed cross-origin requests.
- **Required fix:** issue a random session-bound CSRF token, require matching cookie/bootstrap value plus `X-CSRF-Token` on cookie-authenticated mutations, compare safely, validate exact Origin, remove wildcard suffix acceptance, and use exact CORS origins. Configure cookie SameSite behavior intentionally for first-party and embedded preview deployments.
- **Acceptance tests:** missing token, mismatched token, stale token, wrong-session token, hostile Cloud Run origin, arbitrary HTTPS origin, untrusted preflight, and correct same-origin request.

## SEC-03 — Tenant-scoped OWNER can restore the global store

- **Severity:** P0 — Critical.
- **Observed paths:** `server/routes/v22Routes.ts`, `server/store/migration.ts`.
- **Observed behavior:** a workspace route protected by `workspace:delete` calls `restoreStoreFromBackup(getStorePath(), filename)`. `getStorePath()` resolves the global application store. The restore helper replaces the global store file, not only the requesting workspace's records.
- **Impact:** a tenant OWNER may roll back/replace global records and affect other workspaces, users, memberships, sessions, connections, and jobs. This violates tenant isolation and can cause cross-tenant data loss.
- **Required fix:** remove global restore from tenant routes. Implement workspace-scoped restore for tenant data only. Global database restore must be a separate operator-only disaster-recovery procedure. Validate tenant identity and import only tenant-owned records in a transaction.
- **Acceptance tests:** create Workspace A and B, create distinct data in each, restore A's backup, then prove B, global users, sessions, connections, and unrelated jobs are unchanged. Test that tenant Owner cannot enumerate or select global platform backups.

## DATA-01 — Restore writes disk but does not invalidate repository cache

- **Severity:** P1 — High.
- **Observed paths:** `server/store/migration.ts`, `server/store/repository.ts`.
- **Observed behavior:** `restoreStoreFromBackup()` replaces the store file, but the repository's module-level `cachedState` is not invalidated/reloaded by the restore function.
- **Impact:** the application can report a successful restore while subsequent reads continue to use pre-restore in-memory data. A subsequent save may overwrite the restored snapshot.
- **Required fix:** expose a repository-level restore/reload operation that validates, commits, invalidates cache, reloads the committed state, and only then returns success. Keep migration and repository responsibilities explicit; avoid unsafe circular imports.
- **Acceptance tests:** load cache, restore a different snapshot, read restored entity, mutate and save, restart repository/server, and verify all reads reflect restored data.

## DATA-02 — Corrupt store may be replaced by a new initial store

- **Severity:** P1 — High.
- **Observed path:** `server/store/repository.ts`, `loadState()`.
- **Observed behavior:** exceptions during read/parse/migration are caught; execution can fall through to `createInitialState()` and `saveState()` at the existing store path.
- **Impact:** malformed or unreadable production data may be replaced by a new seeded state, causing data loss and potentially overwriting the only copy of the corrupted store.
- **Required fix:** fail closed if an existing store is unreadable. Preserve original bytes in a quarantine path and diagnostic record; only recover from a verified backup under an explicit policy. Never silently initialize over an existing corrupt file.
- **Acceptance tests:** malformed JSON, truncated file, wrong schema, I/O permission error, and failed migration must preserve the original file and must not create a fresh store over it. Verify recovery from a good backup is explicit and checksum-verified.

## SEC-04 — Upload MIME validation can trust client-declared MIME

- **Severity:** P1 — High.
- **Observed path:** `server/services/storage.ts`, `validateUploadedFile()`.
- **Observed behavior:** allowlist validation accepts a file if either detected MIME or declared MIME matches. The detector also falls back to the declared MIME for unknown signatures.
- **Impact:** a file named `.mp4` with request `Content-Type: video/mp4` but non-video bytes can pass the MIME gate. The magic-byte check is therefore not authoritative.
- **Required fix:** inspect actual bytes/container; require extension, detected format, and allowed media category to agree. A declared MIME must never rescue failed detection. Validate text and subtitles independently.
- **Acceptance tests:** invalid bytes + `.mp4` + declared `video/mp4` rejected; actual MP4 accepted; extension/MIME mismatch rejected; truncated video rejected; image renamed `.mp4` rejected; allowed text/subtitle validated separately.

## JOB-01 — Job queue helpers exist but no real durable worker is evident

- **Severity:** P1 — High.
- **Observed paths:** `server/services/jobQueue.ts`, `server/routes/v22Routes.ts`.
- **Observed behavior:** `jobQueue.ts` provides record, idempotency, retry, and restart-recovery helpers but no worker/runner/dispatcher is defined there. Official publish route marks a job RUNNING and directly awaits `executeOfficialPlatformPublish()` within the HTTP request. Analytics sync enqueues a job and returns `202`, but no worker path is evident for executing it.
- **Impact:** long uploads occupy request execution; analytics jobs may remain queued indefinitely; retry transitions may not lead to actual retries; app restart/scale-to-zero can strand work.
- **Required fix:** implement DB-backed durable job execution, authenticated task dispatch, worker leases, heartbeats, retry policy, dead-letter, cancellation, reconciliation, and scheduled-job dispatcher. HTTP route should enqueue and return `202`.
- **Acceptance tests:** dispatch after process restart, duplicate task delivery, two workers racing for one job, provider failure/retry, dead-letter, cancellation, due schedule, expired lease, and analytics sync job actually executing or explicitly failing.

## INT-01 — Live comment reply is recorded locally but not sent to provider

- **Severity:** P1 — High.
- **Observed path:** `server/routes/v22Routes.ts`, `/comments/:commentId/reply`; `server/services/socialAdapters.ts`.
- **Observed behavior:** for a live workspace, route checks connection, writes `replyDraft`, sets status `REPLIED`, and returns success. The inspected social adapter module has no actual YouTube/Instagram comment reply call.
- **Impact:** UI may claim a comment was replied to when no reply was posted on the social platform.
- **Required fix:** save a draft or enqueue a `COMMENT_REPLY` job, invoke the official provider API, persist remote reply ID/provider success, and only then set `REPLIED`. If provider capability is unavailable, keep a draft and show `NOT_SENT`/`UNSUPPORTED`.
- **Acceptance tests:** no connection, missing scope, provider 4xx, provider 5xx, network timeout, provider success, and duplicate worker execution. No scenario may mark `REPLIED` without provider confirmation.

## INT-02 — Analytics sync only enqueues and has no verified executor

- **Severity:** P1 — High.
- **Observed path:** `server/routes/v22Routes.ts`, `/analytics/sync`; `server/services/analyticsService.ts`; `server/services/socialAdapters.ts`.
- **Observed behavior:** sync route creates one `ANALYTICS_SYNC` job based on `wsConnections[0]` and returns `202`. The inspected social adapter does not expose a complete platform analytics report/query implementation or a worker executing this job.
- **Impact:** dashboard may imply a sync operation that never runs; other connected platforms are ignored.
- **Required fix:** enqueue one idempotent job per eligible platform; add official analytics adapter methods and worker handlers where scopes/API support them; otherwise return truthful unsupported/configuration status. Track sync result and provider provenance.
- **Acceptance tests:** all connected platforms create independent jobs; unsupported scopes produce truthful state; worker persists only actual returned metrics; no data is labelled live from a queued-only job.

## INT-03 — TikTok chunked upload is implemented as a single full-size chunk

- **Severity:** P1 — High.
- **Observed path:** `server/services/socialAdapters.ts`, TikTok Direct Post block.
- **Observed behavior:** `video_size`, `chunk_size`, and `total_chunk_count: 1` are set to the complete video size, then the full buffer is sent in one PUT. The current TikTok Media Transfer Guide describes standard chunks of 5–64 MB and a final chunk that may be larger up to 128 MB.
- **Impact:** uploads larger than the provider's permitted chunk size can fail; large buffers increase memory pressure.
- **Required fix:** stream the video in compliant chunks, compute chunk count and byte ranges correctly, retry individual chunks safely, and poll status to terminal completion. Verify the current official guide and endpoint reference before coding.
- **Acceptance tests:** test file sizes below, at, and above chunk boundaries; multi-chunk upload; last chunk behavior; transient chunk failure; resumed chunk; invalid range; terminal status success/failure.

## INT-04 — TikTok capability detection may unlock a false Direct Post state

- **Severity:** P1 — High.
- **Observed path:** `server/services/socialCapabilities.ts`.
- **Observed behavior:** `officialApiPublishingEnabled` is set from `ttDirectPostReady || ttInboxReady`, where `ttInboxReady` is based on `video.upload`. The Direct Post adapter requires `video.publish`. The `accountInsights` state uses `ttProfileReady` based only on `user.info.basic`, while its declared required scopes also list `video.list`.
- **Impact:** UI can claim Official API publish or insights availability when the required direct-post/list-video capability is missing.
- **Required fix:** expose distinct Direct Post, upload-to-inbox, profile read, video list, and analytics capabilities. Do not treat `video.upload` as Direct Post. Require every documented scope for each capability.
- **Acceptance tests:** enumerate all meaningful TikTok scope combinations and verify UI/API readiness matches what the execution adapter can actually do.

## DATA-03 — JSON + local media store is not multi-instance Cloud Run persistence

- **Severity:** P1 — High.
- **Observed paths:** `server/store/repository.ts`, `server/services/storage.ts`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT_RUNBOOK.md`.
- **Observed behavior:** canonical state is JSON file with module cache and media files are stored locally. Cloud Run container filesystem is instance-local/in-memory and does not persist after the instance stops. Multiple Cloud Run instances also do not share a process cache or file-write lock.
- **Impact:** scale-to-zero, redeploy, instance replacement, concurrent instances, and simultaneous writes can produce missing files, stale reads, lost updates, or inconsistent sessions/jobs.
- **Required fix:** use a transactional database (PostgreSQL / Cloud SQL) as source of truth and private object storage (Cloud Storage) for media. Use durable task queue for workers and scheduling. Keep local filesystem adapters only for local development/tests.
- **Acceptance tests:** persistence after instance restart, multiple app instances reading/writing same records, concurrent update tests, upload/download across separate instances, and migration/restore drills.

---

# 2. Medium-severity production hardening findings

## SEC-05 — Invitation can create membership without an explicit recipient acceptance

- **Severity:** P1/P2 depending on email verification state.
- **Observed paths:** `server/routes/v22Routes.ts` invitation creation; `server/routes/api.ts` registration route; `server/validation/schemas.ts`.
- **Observed behavior:** an existing account can be added directly to membership by entering its email. A pending invitation may be auto-accepted when a user registers with the same email. No email verification / one-time recipient-bound acceptance token was evident in the inspected flow.
- **Impact:** an admin can add an account without recipient acceptance; an unverified email can potentially be claimed by a registrant to accept a pending invite.
- **Required fix:** hashed, single-use invitation tokens bound to workspace/email/role/expiry; explicit accept; recipient email ownership proof; existing accounts also accept. If no email provider exists, use a secure manual copy link/token and do not auto-add.
- **Acceptance tests:** existing user invite pending; recipient accepts; wrong user rejects; expired/revoked/replayed token rejects; registration with unverified address does not auto-join.

## SEC-06 — Production secrets may silently fall back to ephemeral process keys

- **Severity:** P1.
- **Observed paths:** `server/auth/security.ts`, `server/auth/crypto.ts`, `.env.example`, deployment docs.
- **Observed behavior:** signing/encryption helpers can generate random process-local fallback keys when env secrets are absent. Persisted OAuth ciphertext and signed asset links may then fail after restart/instance change.
- **Impact:** encrypted tokens become undecryptable, sessions/signatures may fail across instances, and production configuration errors are hidden.
- **Required fix:** fail production startup if stable secrets are missing/invalid; use versioned keyring/KMS strategy; validate `APP_URL`; provide explicit dev-only fallback.
- **Acceptance tests:** prod boot fails on missing keys; same key decrypts across process restart; rotated key decrypts old records during migration; wrong key fails closed.

## SEC-07 — Security headers are incomplete

- **Severity:** P2.
- **Observed path:** `server/middleware/security.ts`.
- **Observed behavior:** inspected middleware sets `nosniff`, referrer, and permissions headers but does not implement a restrictive CSP or HSTS. It intentionally omits `X-Frame-Options` globally to support preview iframe.
- **Impact:** insufficient defense-in-depth for script injection and clickjacking; embedded preview requirement is handled too broadly.
- **Required fix:** CSP with explicit `frame-ancestors` allowlist for exact required preview origins; HSTS for HTTPS production; keep appropriate anti-sniff/referrer/permissions policy. Avoid globally disabling frame protection.
- **Acceptance tests:** response headers in dev and production; blocked untrusted framing; required preview origin works; CSP does not break application runtime.

## SEC-08 — In-memory rate limits are not distributed

- **Severity:** P2.
- **Observed path:** `server/middleware/security.ts`.
- **Observed behavior:** `createRateLimiter()` uses process-local Map buckets. `server.ts` applies auth rate limiting, but OAuth callbacks and other expensive operations need specific protection.
- **Impact:** limits reset per instance/restart and are ineffective across a horizontally scaled service.
- **Required fix:** shared/distributed rate limiting or documented Cloud Armor / gateway controls plus app-level limits. Add route-specific policies for auth, OAuth, upload, analytics import, AI, publish, and reply.
- **Acceptance tests:** shared counter across two app instances; correct Retry-After; limits do not block ordinary use.

## SEC-09 — OAuth callback popup uses wildcard postMessage target

- **Severity:** P2.
- **Observed path:** `server/routes/v22Routes.ts`, `createOAuthCallbackRouter()`.
- **Observed behavior:** callback HTML posts `OAUTH_AUTH_SUCCESS` / `OAUTH_AUTH_ERROR` to `window.opener` with target origin `'*'`.
- **Impact:** unnecessarily broad message delivery; opener must also validate source/origin to avoid accepting forged messages.
- **Required fix:** constrain target origin where possible using validated configured app origin; validate `event.origin`, `event.source`, and message shape in the opener; do not transmit tokens in messages.
- **Acceptance tests:** valid same-app popup message accepted; untrusted origin/window rejected; message cannot alter arbitrary workspace state.

## MEDIA-01 — Upload hashing loads full file into memory

- **Severity:** P2.
- **Observed path:** `server/services/storage.ts`, `validateUploadedFile()`.
- **Observed behavior:** file bytes are read synchronously with `fs.readFileSync()` to compute SHA-256 after upload. Publishing route also reads whole video into a Buffer.
- **Impact:** memory spikes and event-loop blocking under large or concurrent video files.
- **Required fix:** streaming hashing, bounded streams, object-storage streaming, and provider chunk pipelines. Avoid full-file buffering in request/worker code.
- **Acceptance tests:** concurrent large uploads under memory threshold, correct checksum, cancellation cleanup, slow provider transfer.

## QUOTA-01 — Quotas are calculated but not consistently enforced

- **Severity:** P2.
- **Observed paths:** `server/auth/rbac.ts`, `server/store/repository.ts`, asset upload, publishing create/execute routes.
- **Observed behavior:** quota helper exists and is used in some routes (e.g. invitation/account connection/AI), but storage quota is not enforced in inspected upload path and publish quota enforcement is not evident on publish creation/execution.
- **Impact:** workspace can exceed configured storage and publish limits; concurrent requests can race.
- **Required fix:** transactional quota reservation on seats, pending invites, bytes, connected accounts, publishing, and AI usage. Define billing semantics explicitly and release reservation on failure/cancellation.
- **Acceptance tests:** quota boundary, concurrent upload reservation, failed upload releases usage, idempotent publish not double charged, retry semantics.

## DATA-04 — `DATA_DIR` and `STORAGE_DIR` are inconsistent

- **Severity:** P2.
- **Observed paths:** `server/store/repository.ts`, `server/services/storage.ts`, `.env.example`, `docs/DEPLOYMENT_RUNBOOK.md`.
- **Observed behavior:** code reads `STORAGE_DIR`; runbook describes `DATA_DIR` for persistence mount.
- **Impact:** deployment may mount/configure one path while application writes to another.
- **Required fix:** choose one canonical variable and apply consistently to store, uploads, backups, test fixtures, Docker, Cloud Run, and docs.
- **Acceptance tests:** configured path is used consistently by DB adapter/local adapter and health/readiness; no unintended writes to current working directory.

## DATA-05 — Global file backup is not a complete media backup

- **Severity:** P2.
- **Observed paths:** `server/store/migration.ts`, `server/store/repository.ts`, asset storage.
- **Observed behavior:** JSON backup snapshots metadata but does not copy or version media files under local private storage.
- **Impact:** restored database records may point to missing video files; workspace restore may be incomplete.
- **Required fix:** workspace backup manifest with object IDs, checksums, sizes, and version/retention; snapshot or object versioning for media; verify availability before restore commit.
- **Acceptance tests:** restore metadata and media from a backup; missing media is explicitly reported and does not silently become a successful full restore.

## DATA-06 — Workspace deletion may leave orphaned events and media

- **Severity:** P2.
- **Observed path:** workspace deletion route in `server/routes/v22Routes.ts`.
- **Observed behavior:** inspected deletion block removes many workspace collections but does not visibly remove all activity/audit records and physical media files; check additional collections on current HEAD.
- **Impact:** orphaned storage, stale jobs/events, residual identifiers/PII, and unwanted cost.
- **Required fix:** lifecycle policy plus transaction for metadata, durable asynchronous media purge, OAuth revoke attempts, and an explicit retention/tombstone policy.
- **Acceptance tests:** after deletion, no executable job remains; all tenant media objects are deleted or in purge queue; residual audit data complies with policy; other tenant records unchanged.

## ANALYTICS-01 — CSV parsing is not RFC 4180-compliant

- **Severity:** P2.
- **Observed path:** `server/services/analyticsService.ts`, `parseManualAnalyticsImport()`.
- **Observed behavior:** CSV is parsed with `.split(',')` and line splitting.
- **Impact:** quoted commas, escaped quotes, and multiline fields may corrupt rows or shift columns.
- **Required fix:** use a well-maintained RFC 4180 parser and strict schema validation with row-level diagnostics.
- **Acceptance tests:** quoted comma, escaped quote, UTF-8, CRLF, embedded newline, missing column, duplicate row, malformed date, large file.

## ANALYTICS-02 — Raw/normalized analytics documentation may not match data model

- **Severity:** P2.
- **Observed paths:** `docs/ARCHITECTURE.md`, `docs/DATA_MIGRATION.md`, `shared/domain.ts`, `server/store/repository.ts`, `server/services/analyticsService.ts`.
- **Observed behavior:** docs describe dual `rawAnalyticsSnapshots` and `normalizedMetrics`; inspected `DatabaseState` contains a simpler `analyticsSnapshots` collection.
- **Impact:** engineers, UI, and future sync adapters may assume a normalized schema that does not exist.
- **Required fix:** implement the separate raw + normalized schema or update docs/claims accurately. Prefer immutable raw imports/provider payloads plus normalized metric facts.
- **Acceptance tests:** raw payload retained, normalized rows link to source batch, provenance preserved, duplicate import handled, totals do not double count cumulative snapshots.

## META-01 — Meta Graph API version is hardcoded to v21.0

- **Severity:** P2, time-sensitive.
- **Observed path:** `server/services/socialAdapters.ts` and OAuth URLs.
- **Observed behavior:** several provider requests are hardcoded to `v21.0`.
- **Current documentation baseline:** Meta's official changelog observed on 29 November 2026 lists v21.0 expiration on 21 January 2027 and v27.0 as the latest Graph API version. Verify per-endpoint compatibility before migration.
- **Impact:** API version may soon be deprecated and can change behavior or be shut off.
- **Required fix:** centralize version configuration, validate exact supported version and scopes, migrate with provider contract tests, and document upgrade/rollback.
- **Acceptance tests:** no scattered hardcoded version; contract tests target chosen version; startup rejects invalid config; integration docs match actual version.

## META-02 — Instagram container status and permalink handling need hardening

- **Severity:** P2.
- **Observed path:** `server/services/socialAdapters.ts`.
- **Observed behavior:** the adapter checks status once; an unknown or empty state can proceed to publish, while a non-FINISHED truthy state returns PROCESSING. After publish, it synthesizes a Reels URL from media ID rather than fetching a provider permalink.
- **Impact:** premature publish attempt or inaccurate public URL/status.
- **Required fix:** poll container state until terminal ready/error with deadline/backoff; publish only on FINISHED; retrieve actual permalink from provider.
- **Acceptance tests:** FINISHED, IN_PROGRESS, ERROR, empty/malformed response, timeout, publish rejected, permalink absent, valid permalink.

## SOCIAL-01 — Instagram OAuth scopes / account discovery must be verified

- **Severity:** P2.
- **Observed path:** `server/services/socialAdapters.ts`, OAuth URL and exchange functions; `docs/INTEGRATIONS.md`.
- **Observed behavior:** Facebook Login-style account discovery queries `/me/accounts` and Page-linked Instagram account fields. Verify that requested scopes exactly cover discovery and account eligibility. Do not infer account type from a fallback default when verification failed.
- **Impact:** OAuth may connect the wrong account, misclassify a personal account, or be missing required permissions.
- **Required fix:** follow current Meta login method, scopes, account linkage requirements, permission status, and professional account verification; fail closed on incomplete discovery.
- **Acceptance tests:** Creator, Business, Personal, missing Page, missing scope, rejected app review, multiple Pages, and no account returned.

## SOCIAL-02 — Token refresh, disconnect, and capability state require robust lifecycle

- **Severity:** P2.
- **Observed paths:** `server/services/socialAdapters.ts`, `server/routes/v22Routes.ts`, `server/services/socialCapabilities.ts`.
- **Observed behavior:** refresh/disconnect exists but should be checked for proactive expiry, provider-specific refresh behavior, IG revocation limitations, atomic token rotation, and UI state reconciliation.
- **Impact:** expired connections, stale capability states, lost refresh tokens, or a false remote-disconnect confirmation.
- **Required fix:** background token refresh before expiry where supported, atomic encrypted token update, explicit `NEEDS_REAUTH`, honest remote revocation result, and capability refresh after disconnect/reconnect.
- **Acceptance tests:** refresh success, rotation, refresh failure, expired token, missing refresh token, remote revoke unsupported, remote revoke failed, and reconnect.

## PUBLISH-01 — Official publishing lacks complete execution preflight

- **Severity:** P2.
- **Observed paths:** `server/routes/v22Routes.ts`, `server/services/socialAdapters.ts`, `server/services/domainLogic.ts`.
- **Observed behavior:** worker/route must be checked for asset type, project linkage, full metadata validation, approval state, asset readiness, and platform constraints immediately before provider call. The inspected route confirms workspace ownership but does not establish all business preflight conditions.
- **Impact:** wrong asset or incomplete/unapproved metadata may be sent to a real account.
- **Required fix:** centralized server-side preflight validation called at enqueue and worker execution. Recheck at execution time; require correct video asset and approved variant where the product's review workflow requires it.
- **Acceptance tests:** wrong asset type, cross-project asset, invalid metadata, unapproved variant, deleted asset, missing connection, changed mode, changed scopes, no live confirmation.

## PUBLISH-02 — Whole video is read into memory for provider publishing

- **Severity:** P2.
- **Observed path:** `server/routes/v22Routes.ts`, official publish route; `server/services/socialAdapters.ts`.
- **Observed behavior:** `fs.readFileSync()` reads the full media file into `videoBuffer`.
- **Impact:** concurrent uploads can exhaust memory; long request blocks and worker reliability degrade.
- **Required fix:** use Cloud Storage streaming/readable streams or bounded file chunks; do not buffer the whole video.
- **Acceptance tests:** large file + concurrent jobs under memory limit; interrupted upload resumes safely; checksums match.

## EXPRESS-01 — Express 4 dependency with Express 5 wildcard route syntax

- **Severity:** P2.
- **Observed paths:** `package.json`, `server.ts`.
- **Observed behavior:** package declares Express 4.21.2, while SPA fallback uses `/{*splat}`, which is Express 5 wildcard syntax.
- **Impact:** route registration or deep-link handling can break depending on path matcher behavior.
- **Required fix:** align runtime package and types, or replace route with syntax compatible with pinned Express major. Do not mix major-version syntax.
- **Acceptance tests:** app startup, `/`, nested SPA route, refresh nested route, unknown API route 404, static assets.

## DEPLOY-01 — Health endpoint path mismatch

- **Severity:** P2.
- **Observed paths:** `server.ts`, `server/routes/api.ts`, `docs/DEPLOYMENT_RUNBOOK.md`.
- **Observed behavior:** app mounts API router under `/api/v1`; health route inside router is `/api/v1/health`, while runbook says `GET /health`.
- **Impact:** liveness/readiness probe may target a non-existent route.
- **Required fix:** choose canonical path, optionally add root alias, update docs/probes/tests consistently.
- **Acceptance tests:** real production container returns the documented health and readiness paths.

## DEPLOY-02 — Docker port mapping mismatch

- **Severity:** P2.
- **Observed paths:** `Dockerfile`, `docs/DEPLOYMENT_RUNBOOK.md`.
- **Observed behavior:** Dockerfile sets `PORT=8080`, while the local Docker runbook example maps `3000:3000`.
- **Impact:** container may be running but unreachable through the documented local port.
- **Required fix:** align port mapping, exposed port, Cloud Run injected port handling, and docs.
- **Acceptance tests:** build container, run with documented command, query health path, verify listening port.

## DEPLOY-03 — Package manager / lockfile installation is not deterministic

- **Severity:** P2.
- **Observed paths:** `package.json`, `bun.lock`, `Dockerfile`.
- **Observed behavior:** repository includes Bun lockfile, Dockerfile attempts `npm ci` then falls back to `npm install`. npm does not use `bun.lock`, so fallback may resolve versions outside the committed lock.
- **Impact:** non-reproducible builds and dependency drift.
- **Required fix:** choose one canonical package manager; use frozen lockfile install in CI and Docker with no silent non-frozen fallback.
- **Acceptance tests:** repeat clean container builds use same dependency graph and frozen install succeeds.

## API-01 — AI provider boundary may be mislabeled as Gemini-capable

- **Severity:** P2.
- **Observed paths:** `server/services/aiBoundary.ts`, `package.json`, `.env.example`, deployment docs.
- **Observed behavior:** `@google/genai` appears as a dependency, but inspected AI boundary builds an OpenAI-compatible Chat Completions payload and defaults to the OpenAI endpoint. This does not by itself prove a Google Gemini SDK adapter.
- **Impact:** choosing a Gemini model name may not create a valid Gemini integration and can produce misleading settings.
- **Required fix:** provider-specific adapters and exact provider/model validation. Keep disabled by default; implement Gemini via current official Google Gen AI API/SDK only when explicitly configured.
- **Acceptance tests:** no calls when disabled/unconfigured; OpenAI-compatible provider tests; Gemini-specific mock contract test; invalid model/provider configuration rejected; manual mode unaffected.

## UX-01 — Demo MP4 fixture may not be a playable MP4

- **Severity:** P3 / P2 if used to verify video preview.
- **Observed path:** `server/store/repository.ts`, `createMinimalValidMp4Fixture()`.
- **Observed behavior:** fixture bytes include `ftyp` and `free` boxes but no obvious `moov`/media sample structure.
- **Impact:** fixture may be accepted by extension/signature checks or ZIP tests but fail real browser video decoding.
- **Required fix:** use a known-good tiny test MP4 generated from a valid public/test fixture, clearly marked Demo/test, or avoid describing the fixture as playable.
- **Acceptance tests:** browser can load metadata, seek, and play the fixture; test still remains isolated to Demo.

## API-02 — Health/readiness endpoint semantics need correction

- **Severity:** P2.
- **Observed path:** `server/routes/api.ts`.
- **Observed behavior:** readiness appears to check store readability/schema, but does not establish actual database write readiness, object storage readiness, or queue dependency readiness for production architecture.
- **Impact:** platform may route traffic to an instance whose dependencies cannot support required writes/jobs.
- **Required fix:** separate lightweight liveness from readiness that probes required dependencies using bounded timeouts. Optional AI/social provider absence must not fail readiness for manual-first deployment.
- **Acceptance tests:** DB unavailable, object store unavailable, worker queue unavailable, optional API missing, migration pending, and healthy dependencies.

## QA-01 — Tests are mostly local/mocked and do not independently prove production

- **Severity:** P2.
- **Observed paths:** test files, README, `docs/PROJECT_STATUS.md`, `package.json`.
- **Observed behavior:** repository tests use injected mock transport for social API behavior. Documentation references Playwright QA and dependency audit, but independent audit cannot infer those runs from the code alone.
- **Impact:** mock contracts can pass while OAuth scopes, provider response fields, real media URLs, processing timing, and production deployment fail.
- **Required fix:** add GitHub Actions CI and maintain explicit verification levels. Add gated real-account smoke tests only when credentials are available. Never claim real-account verification from mocks.
- **Acceptance tests:** CI runs on pull requests; each integration status lists `MOCK_CONTRACT_VERIFIED` vs `REAL_ACCOUNT_SMOKE_TESTED`; test evidence timestamps and commit IDs recorded.

---

# 3. Requirement-level acceptance matrix

The remediation is not complete until each row has a passing test or an explicit external blocker.

| ID | Requirement | Acceptance evidence |
|---|---|---|
| SEC-01 | Owner role grants restricted to Owner | RBAC adversarial API tests |
| SEC-02 | Session-bound CSRF + exact CORS | CSRF/CORS integration suite |
| SEC-03 | Tenant cannot restore global DB | Cross-tenant backup restore test |
| DATA-01 | Restore invalidates repository cache | Cache → restore → read/write → restart test |
| DATA-02 | Corrupt store fails safely | Corrupt file preserved; no silent re-seed |
| SEC-04 | Upload signature validation authoritative | MIME spoof / signature test suite |
| JOB-01 | Durable background worker | Dispatch/restart/retry/lease tests |
| INT-01 | Reply only marked when provider confirms | Comment provider mock contract and false-success test |
| INT-02 | Analytics sync executes per platform | Multi-platform job dispatch and persisted metrics test |
| INT-03 | TikTok chunk transfer compliant | Boundary and multi-chunk contract tests |
| INT-04 | TikTok capability matrix accurate | Scope-combination table tests |
| DATA-03 | Production DB + object storage | Multi-instance persistence and storage tests |
| SEC-05 | Invitation acceptance is recipient-bound | Token expiry/replay/identity tests |
| SEC-06 | Production secrets stable and required | Startup fail-closed + cross-process crypto tests |
| SEC-07 | CSP/HSTS/frame policy | Response-header and iframe origin tests |
| SEC-08 | Shared rate limits | Multi-instance rate-limit test or gateway evidence |
| SEC-09 | OAuth popup origin validation | postMessage origin/source tests |
| MEDIA-01 | Streaming hash and publish | Memory-bound large file test |
| QUOTA-01 | All usage quotas enforced | Concurrent quota boundary tests |
| DATA-04 | Canonical data dir | Config integration test |
| DATA-05 | Backup includes media integrity | Backup/restore media checksum test |
| DATA-06 | Workspace deletion complete | No orphan jobs/media test |
| ANALYTICS-01 | Standards-compliant CSV | RFC 4180 parser tests |
| ANALYTICS-02 | Schema/docs consistent | Migration and model traceability |
| META-01 | Configurable current Graph version | API adapter contract tests |
| META-02 | Instagram terminal state + permalink | Processing-state tests |
| SOCIAL-01 | Correct Instagram login/scopes/account type | OAuth scenario tests |
| SOCIAL-02 | Token lifecycle honest | Refresh/revoke/expiry tests |
| PUBLISH-01 | Server-side publish preflight | Asset/metadata/scope/approval tests |
| PUBLISH-02 | No full-file buffering | Large upload concurrency/memory test |
| EXPRESS-01 | Express route version compatible | Runtime route/deep-link tests |
| DEPLOY-01 | Health path consistent | Container health smoke test |
| DEPLOY-02 | Docker port consistent | Container startup test |
| DEPLOY-03 | Frozen dependency build | Clean deterministic Docker/CI install |
| API-01 | AI provider adapter accurate | Per-provider request/response tests |
| UX-01 | Demo video is actually playable | Browser playback check |
| API-02 | Readiness checks required deps | dependency failure matrix |
| QA-01 | CI and verification levels explicit | GitHub Actions + evidence report |

---

# 4. External prerequisites — never fake these

These items require owner-side configuration or approval and may remain pending after code remediation:

- Google Cloud project, Cloud SQL instance, Cloud Storage bucket, Cloud Tasks queues, Cloud Scheduler job, Artifact Registry, Secret Manager, IAM service accounts, and deployment configuration.
- YouTube OAuth client, enabled APIs, scopes, consent-screen requirements, and any Google verification / quota approval.
- Meta app credentials, current API permission configuration, Instagram Professional account eligibility, Page linkage if required by the selected login product, and App Review.
- TikTok developer credentials, Content Posting API product access, granted scopes, and audit approval before public Direct Post.
- Optional AI provider credentials/model access. AI must remain disabled until configured and owner-enabled.
- Email delivery provider for invitation verification. If absent, use a secure manual invite-accept link flow without auto-adding users.
- Production domain DNS, HTTPS, secrets, monitoring, backup policy, and Cloud Run deployment.

Record each as `EXTERNAL_SETUP_PENDING` with exact required configuration and the UI behavior users will see.

---

# 5. Official reference links for implementation verification

Re-check official documentation immediately before changing integrations:

- Meta Graph API version lifecycle: https://developers.facebook.com/docs/graph-api/changelog/versions/
- Meta platform versioning: https://developers.facebook.com/docs/graph-api/guides/versioning/
- TikTok Content Posting API media transfer: https://developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide
- YouTube `comments.insert`: https://developers.google.com/youtube/data/reference/rest/v3/comments/insert
- YouTube Data API docs: https://developers.google.com/youtube/v3/docs
- Cloud Run container contract: https://cloud.google.com/run/docs/container-contract
- Express 5 migration notes: https://expressjs.com/en/guide/migrating-5/
- Cloud Tasks: https://cloud.google.com/tasks/docs
- Cloud Scheduler: https://cloud.google.com/scheduler/docs
- Cloud SQL PostgreSQL: https://cloud.google.com/sql/docs/postgres
- Cloud Storage signed URLs: https://cloud.google.com/storage/docs/access-control/signed-urls

---

# 6. Required status update after every major implementation pass

Keep a short running record in `docs/PRODUCTION_REMEDIATION_REPORT.md`:

- What changed.
- What finding IDs were addressed.
- Tests run and actual results.
- Any regression found and fixed.
- Any external setup still missing.

Do not mark a finding `FIXED_AND_VERIFIED` until the acceptance test passes on the current code. Do not mark a real platform integration verified if only mocked.
