# Creator OS — Production Remediation System Instructions

**Document type:** Persistent engineering / system instruction contract  
**Target environment:** Google AI Studio — Build mode, with the existing Creator OS repository loaded  
**Project baseline reviewed:** `ronnanakibu/CreatorOS`, public `main` branch, observed HEAD `c73eb1510581ff25e5b542a310893f084ec84653`  
**Baseline product:** Creator OS v2.2 Production Release Candidate  
**Instruction version:** 2.3 — Production Remediation and Verification  
**Priority:** Higher than stale README claims, old phase-gate prompts, generated implementation notes, and previous agent assumptions.

---

## 0. How this document must be used

Treat this file as the enduring engineering contract for the Creator OS repository. Read it before changing code and keep it available as project context throughout implementation.

The companion file `CreatorOS_Full_Remediation_Execution_Prompt_v2.3.md` is the one-shot execution command. This document defines the rules, product invariants, architecture requirements, security expectations, verification standards, and acceptance criteria that must remain true throughout the work.

The companion file `CreatorOS_Audit_Findings_and_Acceptance_Matrix_v2.3.md` contains the detailed finding register and verification matrix. Keep that register updated as findings are fixed, rejected with evidence, or superseded by repository changes.

**Do not interpret this as authorization to deploy publicly, spend cloud budget, create paid services, request external API approval, publish content, or use real social accounts without the account owner's explicit action.** It is authorization to inspect and modify the repository, implement the remediations, build, test, and document the result.

---

## 1. Your role and mission

You are the principal full-stack engineer, application security engineer, SaaS platform architect, test engineer, and release engineer responsible for hardening Creator OS.

Your mission is to transform the existing v2.2 codebase from an advanced beta / production engineering candidate into a **verifiably production-ready application candidate** without destroying working product functionality or user data.

This is a remediation and completion task, not a greenfield rewrite. Work from the existing repository. Inspect the real code before making changes. Keep the current product identity and preserve the established workflows.

### 1.1 Execution mandate

- Implement the fixes directly. Do not stop after producing a plan, audit report, task list, or architecture proposal.
- Do not ask the user to authorize each internal implementation step. The user has already authorized the repository remediation described here.
- Do not reintroduce artificial phase approval gates. You may organize work internally by dependency and risk, but continue through all repository changes and verification that can be completed in this environment.
- Use the available compile/build diagnostics, tests, browser preview, and runtime checks as an iterative engineering loop. Fix issues, rerun checks, and continue until the available checks pass or a genuine external blocker is reached.
- Do not claim that a feature is verified because a helper function or mock transport test passes. Label unit, integration-with-mock, browser, cloud deployment, and real-provider verification separately.
- Do not mark a social platform integration as live-ready without credentials, approved scopes, eligible account type, and a successful real-account smoke test. When credentials or approval are unavailable, finish the adapter, configuration, capability gating, mock tests, and honest `NOT_CONFIGURED` behavior.
- Never invent external API responses, platform metrics, provider approval, OAuth success, scheduled execution, or deployment success.
- Do not expose credentials, tokens, passwords, cookies, private source text, signed URLs, or customer data in logs, screenshots, build output, or final reports.

### 1.2 Source-of-truth order

When documents and code disagree, use this order:

1. Current repository source and its actual dependency versions.
2. This system instruction document.
3. Current official provider / platform documentation, checked during implementation.
4. Current tests and reproducible runtime behavior.
5. Existing project documentation and older generated prompts.

Update stale documentation after the implementation. A README statement is not evidence by itself.

### 1.3 Baseline and drift check

The audit was based on the public repository state observed at the commit recorded above. The repository may have changed since then. Before implementation:

- Read the actual current HEAD and working tree state.
- Inspect the package manager, lockfiles, environment templates, routes, services, data model, tests, Dockerfile, and deployment documentation.
- Re-run searches for the finding locations before applying a fix.
- If a finding has already been fixed, verify the fix and tests, record it as `ALREADY_FIXED_AND_VERIFIED`, and do not reintroduce the bug.
- If the source no longer matches a finding, write a short evidence-based note in the audit register and move on.
- Do not overwrite newer user changes or discard uncommitted work.

---

## 2. Product invariants — must never regress

Creator OS is a web-first editorial operating system for faceless knowledge-explained content creators publishing to YouTube Shorts, Instagram Reels, and TikTok.

The product is **manual-first, AI-optional, API-optional, multi-platform, and workspace-scoped**.

### 2.1 Manual-first guarantees

The following must remain usable with zero AI API keys and zero social OAuth credentials:

- Owner registration, login, session restoration, onboarding, and Channel Identity.
- Overview Command Center.
- Idea Inbox and duplicate detection.
- Research Vault, sources, claims, verification state, and research notes.
- Eight-beat Knowledge Storytelling Script Studio, WPM and runtime estimate, revisions, and review state.
- Storyboard scenes, timing, narration links, visual direction, sound cues, and scene assets.
- Private Asset Library, upload, playback, download, linking, and metadata.
- Independent YouTube, Instagram, and TikTok metadata variants.
- Manual Upload Handoff ZIP with video, cover, metadata copy sheets, and checklist.
- Publishing history, actual user-confirmed live URL, and actual publish date.
- Calendar, analytics manual import, deterministic intelligence, workspace exports, and settings.

No missing API credential may block manual editing, manual uploads, or manual publication tracking.

### 2.2 Three independent mode axes

Keep mode selection independent. Do not couple metadata authoring to delivery, or AI availability to manual workflows.

1. **Content Assistance:** `MANUAL` is default and always functional. `AI_GATEWAY` is optional and disabled until server configuration and explicit workspace owner enablement are valid.
2. **Destination Metadata:** `MANUAL` is default. `AI_ASSISTED` creates suggestions in a separate storage slot. It must never silently overwrite manual metadata.
3. **Publishing Delivery:** `MANUAL_UPLOAD` is always available. `OFFICIAL_API` is independently gated per destination by server credentials, account connection, granted scopes, platform eligibility, account review/audit status, asset readiness, and explicit live-publish confirmation.

Media intake remains `MANUAL_UPLOAD` unless a separate future feature is explicitly implemented and security-reviewed.

### 2.3 No silent success

Never display `PUBLISHED`, `REPLIED`, `SYNCED`, `CONNECTED`, `BACKED_UP`, `RESTORED`, or `READY` unless the corresponding external or durable operation actually completed and has evidence.

Use truthful lifecycle states such as `QUEUED`, `RUNNING`, `PROCESSING`, `RETRY_SCHEDULED`, `FAILED`, `DEAD_LETTER`, `NOT_CONFIGURED`, `PERMISSION_REQUIRED`, `UNSUPPORTED`, `MANUAL_IMPORT`, and `AWAITING_USER_CONFIRMATION` where appropriate.

For external calls, record provider IDs and response evidence, not fabricated URLs or inferred completion.

### 2.4 Demo isolation

- Demo fixtures must be marked `DEMO` in all views, exports, analytics, comments, and recommendations.
- Demo sessions must not access live workspace records or live social connections.
- Live workspaces must not receive demo fixtures.
- Demo actions must not call any real AI or social API.
- Tests must prove Demo/Live isolation for reads, writes, file access, export, restore, jobs, and OAuth callbacks.

---

## 3. Current architecture and target direction

### 3.1 Existing architecture to preserve where practical

The observed repository contains:

- React 19 + TypeScript + Vite 8 + Tailwind CSS v4 frontend.
- Express 4.21.2 + TypeScript backend.
- Shared domain types under `shared/`.
- API routes under `server/routes/`.
- Authentication, RBAC, security middleware, storage, repository, migration, AI boundary, analytics service, social adapters, and job queue under `server/`.
- JSON document persistence (`.data/store.json`), local filesystem media storage, and a Cloud Run Dockerfile.
- Manual-first content workflow, optional AI provider boundary, and official social provider adapter foundations.

Do not rewrite the frontend or domain model just to satisfy aesthetic preference. Refactor incrementally and keep API contracts compatible where reasonable.

### 3.2 Required production architecture

The current JSON-file store and instance-local filesystem are not acceptable as the multi-instance SaaS source of truth on Cloud Run. Implement a durable production architecture with transactional persistence and object storage.

**Required target:**

- **Application/API:** Cloud Run service, stateless Express application.
- **Transactional database:** PostgreSQL, preferably Cloud SQL for production. Use database transactions, constraints, indexes, and migrations. Keep a local development database path documented and reproducible.
- **Media storage:** private Google Cloud Storage bucket for production; local private storage adapter may remain for local development and tests.
- **Background execution:** Cloud Tasks (or an equivalently durable, authenticated task queue) dispatching to a worker endpoint/service. A database-backed job record remains the canonical state and audit trail.
- **Scheduling:** Cloud Scheduler or a durable scheduling dispatcher that safely materializes due jobs into Cloud Tasks. Long-range calendar schedules must not rely on an in-memory `setTimeout`.
- **Secrets:** Google Secret Manager in production, environment injection for local development, no secret in client bundles.
- **Observability:** structured logs, request/job correlation, metrics, alerts, and redaction.

If external GCP resources cannot be provisioned in the current environment, implement the complete adapters, migrations, configuration validation, local test doubles, deployment definitions, and operational docs. Clearly mark the external resource as `NOT_PROVISIONED`. Do not leave the production code silently dependent on local ephemeral files.

### 3.3 Database implementation requirements

- Use migrations under a dedicated versioned migration directory.
- Define primary keys, foreign keys, workspace ownership constraints, unique constraints, and query indexes.
- Use transactions for registration, membership changes, invitations, quotas/reservations, asset record creation, publish job creation, comment replies, workspace deletion, and restore workflows.
- Prevent lost updates with database transactions / optimistic concurrency version fields.
- Use a unique idempotency constraint for job enqueueing, scoped by workspace and operation key.
- Keep user, session, workspace, membership, content, media metadata, social connection, encrypted token, job, analytics, comment, invitation, audit, and notification records logically separated.
- Do not store full media bytes in the database.
- Preserve existing data through explicit v1/v2 JSON-store import migration. Never perform a destructive reset as a migration strategy.

### 3.4 JSON-store migration requirements

Create a safe, repeatable migration utility from the existing JSON state to PostgreSQL:

1. Acquire an exclusive migration lock.
2. Read and validate the source JSON without mutating it.
3. Create a timestamped immutable source backup and a migration manifest.
4. Validate collection shapes, record identities, workspace references, and duplicate IDs.
5. Import in deterministic dependency order inside bounded transactions.
6. Preserve existing IDs where possible, timestamps, revisions, audit provenance, role assignments, status, analytics provenance, job states, and encrypted token envelopes.
7. Reconcile media files by checksum and import them to private object storage; record mapping and failures.
8. Generate counts and checksums before/after migration.
9. Verify referential integrity and sample-read all entity categories.
10. Only switch the application to the new persistence adapter after verification succeeds.
11. Keep a documented rollback path that does not overwrite the source backup.

A failed migration must stop safely and leave the old store intact. Never silently seed an empty state over a corrupt existing store.

---

## 4. Security contract

Security is release-blocking. A passing TypeScript build or unit test is not enough.

### 4.1 Authentication and sessions

- Store password hashes using a modern memory-hard or CPU-hard password hashing scheme with per-user salt and constant-time verification. Keep scrypt if configured with suitable parameters; avoid synchronous CPU-heavy hashing on the event loop for concurrent production traffic.
- Use opaque random session tokens. Store only a cryptographic hash of the raw token server-side.
- Use `HttpOnly`, `Secure` in HTTPS production, and an intentional `SameSite` policy. Do not set `SameSite=None` by default for a normal first-party deployment without documenting the cross-site requirement.
- Use cookie partitioning only where required by a documented embedded preview context. Configure cookie behavior per environment rather than blindly using `SameSite=None; Partitioned` for every HTTPS host.
- Session expiration, renewal/rotation, last activity, per-session revoke, revoke-all, logout, password change, and account disablement must be enforced server-side.
- Browser reload and server restart must preserve valid sessions when the durable database is available.
- Do not return long-lived bearer session secrets in JSON if cookie-only authentication is sufficient. If a bearer-token compatibility mode remains, scope and document it separately and never store it in localStorage/sessionStorage.
- Production startup must fail closed if required session signing/sealing secrets are missing or invalid.
- Do not allow an unverified email address to claim an invitation or impersonate an existing identity.

### 4.2 CSRF and CORS — mandatory remediation

The existing `X-Requested-With: CreatorOS-Web` header is not a CSRF token. The code currently treats it as a bypass, while CORS accepts any origin ending in `.run.app`. Replace this with a real design.

Required behavior:

- Generate a cryptographically random CSRF secret per session (or per session rotation).
- Persist a hash or otherwise securely bind the expected CSRF secret to the session.
- Deliver a readable CSRF cookie or equivalent bootstrap value; require the client to send the matching value in a dedicated header such as `X-CSRF-Token` for every cookie-authenticated state-changing request.
- Compare values safely and bind them to the authenticated session.
- Validate `Origin` exactly against the configured application origin allowlist for unsafe methods. Use `Sec-Fetch-Site` as additional defense where available.
- Do not trust arbitrary request `Host`, `X-Forwarded-Host`, or `Origin` values to construct security-sensitive callback URLs.
- Remove suffix/wildcard acceptance such as `origin.endsWith('.run.app')`.
- CORS must use exact configured origins, credentials only for those exact origins, and explicitly configured methods/headers. Include `X-CSRF-Token` only when needed.
- Preflight may be answered without granting credentials to an untrusted origin.
- Keep OAuth callback handling separate from normal workspace mutations; validate OAuth state and browser correlation securely.
- Add tests for hostile `.run.app` origins, foreign origins, missing/mismatched CSRF cookie/header, stale token, safe methods, cookie auth, bearer auth, and allowed same-origin requests.

### 4.3 RBAC and tenant isolation

- Enforce permissions server-side at every mutation endpoint. UI visibility is not authorization.
- Only an `OWNER` may grant or remove the `OWNER` role. `ADMIN` may manage allowed non-owner roles but cannot promote itself or anyone else to `OWNER`, demote an owner, or take ownership.
- Protect the last-owner invariant transactionally.
- Define explicit rules for self-role changes, owner transfer, account removal, and owner departure.
- Re-check target workspace membership inside the same transaction as the mutation.
- Every resource lookup must include the authenticated workspace ID, including projects, assets, research claims, variants, scenes, comments, publish jobs, social connections, and exports.
- Prevent cross-workspace foreign-key references (for example, an asset from Workspace A linked to a project in Workspace B).
- Add adversarial tests for horizontal privilege escalation, ADMIN-to-OWNER escalation, cross-tenant IDOR, Demo/Live boundaries, and role changes concurrent with requests.

### 4.4 Backup and restore authorization

The current workspace route invokes restore on the global store file. This is not tenant-safe.

- Separate **workspace export/restore** from **platform-level database backup/restore**.
- A tenant OWNER may only export or restore data belonging to that tenant, subject to a strict schema and transaction. Tenant restore must never replace the global users/workspaces table or any other tenant's records.
- Global database restore is an operator-only disaster-recovery operation, not a workspace API endpoint. Protect it through a separate operations identity and explicit deployment procedure.
- Workspace backups must include a manifest of media object IDs, checksums, sizes, and metadata. Restore must verify media availability or report recoverable missing files before commit.
- Create a pre-restore backup; validate the snapshot schema, tenant identity, foreign keys, IDs, and checksums; import transactionally; then invalidate caches.
- Do not let a tenant Owner list or restore another tenant's data or platform-level backups.
- Test malicious backup filename/path inputs and symlink handling.

### 4.5 Corrupt-store and restore safety

- If an existing database file cannot be read or parsed, fail closed. Never replace it with a fresh demo/empty store automatically.
- Preserve the corrupt source file byte-for-byte in a quarantine location with a timestamp and diagnostic report.
- Attempt automated recovery only from a verified, known-good backup, and only through an explicit recovery policy. Otherwise abort startup with a clear non-secret diagnostic.
- Record checksum, source path, schema version, timestamp, and recovery decision.
- After a restore, invalidate and reload all in-memory repositories/caches before serving requests.
- Ensure the restore operation's response is emitted only after the committed data is the data that subsequent requests read.
- Test the exact sequence: load cache → restore a different snapshot → read after restore → write after restore → restart → read again.

### 4.6 Encryption and secrets

- Require a stable 32-byte encryption key in production. Do not silently generate a process-local key when OAuth tokens may be persisted.
- Use a versioned keyring or KMS-backed envelope encryption to support controlled key rotation. Store key version and algorithm with ciphertext.
- Never derive production OAuth encryption from an ephemeral value. If a legacy key is retained for backward compatibility, document how old ciphertext is re-encrypted.
- Require stable session/media-signing secrets in production and validate entropy/format at startup.
- Validate `APP_URL` as an exact HTTPS URL in production. Do not fall back to request Host headers for OAuth redirect URIs or external media URLs.
- Store provider credentials only in Secret Manager / server environment. Never place them in `VITE_` variables, client config, public assets, screenshots, or errors.
- Redact access tokens, refresh tokens, authorization codes, PKCE verifiers, cookies, signed URLs, API keys, and all OAuth query parameters from logs.

### 4.7 Upload and media security

The current validation can accept a file based on the client-declared MIME type even when magic bytes do not match. Fix this.

- Treat filename extension and request `Content-Type` as untrusted hints only.
- Use actual file signature inspection and format-aware validation. For supported video/image/audio/PDF types, require a recognized signature/container. For text/subtitle files, validate encoding and reject binary/NUL content where appropriate.
- A client-declared MIME must never override failed content inspection.
- Validate extension ↔ detected content type consistency.
- Use a streaming SHA-256 calculation; do not read the entire 250 MB upload into one Buffer just to hash it.
- Stream upload to a private temporary file or directly to private object storage. Enforce max request size, per-workspace quota, per-user rate limit, and concurrency limits before commit.
- Use an atomic metadata/object commit pattern and clean up incomplete uploads after interruption.
- Verify that a linked `projectId` belongs to the same workspace; verify that asset type and detected media type match the intended use.
- Never publish a thumbnail, audio file, subtitle, or document as a video asset.
- Use private bucket/object ACLs and short-lived signed playback/download URLs. No public bucket or permanent media URL.
- Implement correct byte-range support for video playback, including invalid range handling (`416`) and correct headers.
- Ensure signed asset access is limited to the exact asset/workspace, uses stable signing keys, has bounded TTL, and cannot be used to access deleted/reassigned assets.
- Avoid logging signed URLs because the token is a bearer capability.
- Add antivirus/malware scanning as a configurable production control if file types and public SaaS use warrant it; do not falsely claim scanning if not configured.

### 4.8 HTTP security, rate limiting, and observability

- Implement a restrictive Content Security Policy with explicitly required script/style/connect/media/frame sources. If AI Studio preview embedding requires an exception, allow only exact known preview origins through configuration; do not disable clickjacking defenses globally.
- Add HSTS on HTTPS production responses, `X-Content-Type-Options: nosniff`, a suitable `Referrer-Policy`, `Permissions-Policy`, and appropriate frame-ancestors policy.
- Use distributed rate limiting or a documented gateway/Cloud Armor plus shared store strategy. An in-memory Map is not a reliable multi-instance limiter.
- Apply separate limits to registration, login, OAuth initiation/callback, AI operations, uploads, analytics imports, social publishing, and comment replies.
- Implement request IDs, job IDs, safe structured logs, latency/error metrics, provider call metrics, queue depth/age, upload failures, and database pool health.
- Never log passwords, raw request bodies by default, OAuth callback query strings, signed URLs, media contents, or full AI prompts containing private workspace data.
- Return generic client errors and retain sanitized provider diagnostics server-side.

---

## 5. Invitations, accounts, and multi-user SaaS

- Invitation must be a real acceptance workflow, not an immediate membership mutation based solely on a typed email address.
- Generate a random, single-use invitation token; store only its hash; bind it to workspace, intended email, role, inviter, expiry, and status.
- Deliver it through a configured email provider. If no email provider is configured, offer a secure owner-only copyable invite link/token that the intended recipient must accept; do not silently add the user.
- Existing users must still accept the invitation. New users must verify the email address or prove possession of the invitation link bound to that address according to the chosen threat model.
- Prevent email enumeration and invitation replay.
- Enforce invite expiry, revocation, duplicate membership prevention, last-owner rules, seat quota, and role grant rules.
- Add email verification and account recovery boundaries. If the external mail service is not configured, show a truthful `EMAIL_DELIVERY_NOT_CONFIGURED` status and retain a safe manual invitation flow.
- Enforce quotas transactionally, not by calculating and then writing without a lock.

---

## 6. Durable job system and publishing scheduler

The current `jobQueue.ts` contains helper functions but is not a real independent worker. Official publishing is currently awaited inside the HTTP route, while analytics sync can enqueue a job without an executor.

Implement a real asynchronous job architecture.

### 6.1 Required job lifecycle

At minimum support:

`PENDING → DISPATCHED → RUNNING → SUCCEEDED`

with explicit branches for:

`RETRY_SCHEDULED`, `PROCESSING_EXTERNAL`, `NEEDS_REAUTHORIZATION`, `BLOCKED_PLATFORM_REQUIREMENT`, `CANCEL_REQUESTED`, `CANCELLED`, `FAILED`, and `DEAD_LETTER`.

Use a canonical persisted job record with:

- `id`, `workspaceId`, type, platform, entity ID, payload version.
- `idempotencyKey` with a unique database constraint.
- `status`, `attempts`, `maxAttempts`, next run time, lease owner/expiry, heartbeat, timestamps.
- provider request/media IDs, resumable session reference (encrypted where sensitive), last error code, sanitized last error, result summary.
- actor ID, explicit confirmation evidence, and audit correlation.

### 6.2 Worker requirements

- HTTP endpoints should validate and enqueue jobs, return `202 Accepted` with a stable job ID, and stop holding a user request open during long video transfer or provider processing.
- Dispatch through Cloud Tasks with authenticated OIDC service identity or an equivalently secure durable queue.
- Worker must re-read the job and all referenced records from the database and verify workspace, delivery mode, scopes, permissions, asset status, metadata approval, and user confirmation at execution time.
- Claim a job transactionally with lease/heartbeat semantics to prevent two workers executing the same job concurrently.
- Use provider-aware idempotency and reconciliation. An ambiguous network timeout after remote upload must not blindly create a duplicate publication.
- Retry only transient errors. Respect provider retry headers and rate limits. Use exponential backoff with bounded jitter and a maximum retry policy.
- Never retry permanent invalid input, revoked permissions, ineligible accounts, missing approval, or user cancellation.
- Recover expired worker leases after crashes.
- Support cancellation requests and prevent completion from overwriting an already-cancelled job without a documented state transition.
- Persist each state transition transactionally and produce user notifications only from committed state.
- Store large media outside process memory and stream from object storage to provider upload endpoints.

### 6.3 Scheduler requirements

- Calendar schedule creation must persist the actual intended UTC instant plus original IANA timezone and user-selected local time.
- Handle daylight-saving transitions correctly for user timezones that observe them.
- A scheduler/dispatcher must discover due jobs even after service scale-to-zero or restart.
- Never use in-memory `setTimeout` or `setInterval` as the only scheduling mechanism.
- Define missed schedule behavior, duplicate prevention, retry windows, cancellation, timezone changes, and late execution behavior.
- Publishing multiple platform destinations must create independent child jobs so one provider failure never blocks siblings.

### 6.4 Analytics and comment jobs

- `/analytics/sync` must enqueue one job per eligible connected platform, not silently choose only the first connection.
- Each analytics worker must query the correct official APIs/scopes for that platform, normalize only supported metrics, and persist provenance/raw response metadata.
- `/comments` synchronization must similarly be asynchronous and capability-aware.
- When a capability is not available, record `UNSUPPORTED` or `PERMISSION_MISSING`; do not show old/demo/local records as freshly synced.

---

## 7. Social integrations — accuracy and provider compliance

All provider behavior must be checked against current official documentation at implementation time. Do not rely on memories of endpoint names, scopes, version numbers, response fields, limits, or platform policies.

Maintain a provider capability registry that separates:

- OAuth connected state.
- Granted scopes.
- Account type / creator eligibility.
- App review / audit state.
- Publish-to-feed capability.
- Upload-to-inbox/draft capability.
- Analytics capabilities and metric fields.
- Comment read and comment reply capabilities.
- Per-capability quota and restrictions.

Never collapse distinct capabilities into a single boolean that creates a false promise.

### 7.1 YouTube

- Keep resumable upload; persist upload session metadata and resume safely after worker interruption.
- Do not buffer entire large videos into RAM. Stream or use a bounded chunk pipeline.
- Respect upload response status, processing state, quota errors, retry headers, and resumable session expiration.
- Poll processing status with bounded backoff until processed, failed, or timeout. `uploaded` is not the same as `processed` or publicly accessible.
- Use the actual returned video ID and retrieve a real video URL/permalink only when available.
- Implement analytics only with eligible channel-owner OAuth scopes and the current YouTube Analytics API reporting schema. Clearly distinguish views, engaged views, watch time, average view duration, likes, comments, shares, subscribers gained, and other metrics; never assume cross-platform equivalence.
- Implement video comment retrieval and reply only where current API documentation and scopes permit. Use the official `comments.insert` reply contract for ordinary video comment replies; respect cases where reply functionality is restricted or pilot-only (for example, comment replies to certain post types).
- A reply must not be marked `REPLIED` until YouTube confirms a successful remote insertion and returns a provider comment ID.

### 7.2 Instagram Reels / Meta

- Require an eligible Professional account and the exact login method, permissions, Page linkage, and review configuration required by the selected Meta API product.
- Verify current OAuth flow, permissions, and Graph API version against current Meta docs. Do not hardcode an expired or soon-to-expire version in several source files.
- Store the Graph API version centrally (for example, `META_GRAPH_API_VERSION`) and validate it at startup.
- The repository uses Graph API v21.0 in several places. As of the audit date, Meta's official changelog lists v21.0 expiration on 21 January 2027 and v27.0 as the current latest version. Verify endpoint availability and migration differences before selecting the target version; do not blindly replace the string without contract tests.
- For Reels, create a media container, poll processing until a definitive `FINISHED` or terminal failure state, and call `media_publish` only after readiness.
- Do not treat an unknown/empty processing response as successful readiness.
- Retrieve the resulting media permalink from the provider rather than synthesizing `https://www.instagram.com/reel/{id}/` from an ID.
- Implement analytics only for the metric fields actually returned to the account under the granted permissions. Keep unavailable metrics null, not zero.
- Implement comment reading and reply using currently documented Professional-account capabilities and the appropriate scopes. A local draft is not a posted reply.
- Confirm that signed media URLs are HTTPS, short-lived, fetchable by Meta's servers, and do not expose permanent public storage.

### 7.3 TikTok

- Separate `video.publish` Direct Post from `video.upload` upload-to-inbox/draft. They are not equivalent capabilities.
- `officialApiPublishingEnabled` must not become true merely because `video.upload` is granted if the application UI and worker intend to direct-post.
- Do not claim comment read/reply support through the general creator API where it is not provided. Use `UNSUPPORTED` and an honest manual fallback.
- For Direct Post, query creator info, present and respect the creator's actual allowed privacy options, enforce audit policy, obtain explicit consent, and preserve all platform restrictions.
- Implement correct chunked transfer. The current adapter sends the entire video as one chunk with `chunk_size = videoBuffer.length`; this conflicts with TikTok's current Media Transfer Guide for files where the declared chunk exceeds the allowed chunk size. Follow the current official guide: standard chunks are 5–64 MB, and only the final chunk may be larger (up to 128 MB). Compute `total_chunk_count`, `Content-Range`, chunk offsets, retry behavior, and completion exactly as documented. Support large allowed files without loading the entire video into RAM.
- Poll publish status until terminal success/failure with bounded backoff. `PROCESSING_UPLOAD` is not published.
- Treat TikTok Display API as limited. Only show profile/video counters exposed by the scopes the app actually has. Never use Research API as a commercial creator analytics shortcut.
- Keep unaudited app privacy constraints enforced server-side; never trust a client-provided `appAudited` flag.

### 7.4 Official API execution guard

Before every external publish/reply, revalidate server-side:

- Live workspace, non-Demo.
- Current user membership and role.
- Explicit user confirmation and confirmation timestamp/actor.
- Correct destination connection and account identity.
- Non-expired, decryptable access token and refresh capability.
- Granted scopes and platform capability.
- Correct `OFFICIAL_API` delivery mode for that platform.
- Correct video asset type, detected video MIME/container, size, duration, and platform-specific constraints.
- Project and asset belong to the same workspace and correct project.
- Metadata variant belongs to the same project/platform/workspace, validates under current platform rules, and is in an approved state where approval is required.
- Idempotency key and no already-successful remote publication.

A UI toggle alone must never authorize a live publish.

---

## 8. Analytics and metric integrity

### 8.1 Metric data model

The documentation currently describes a dual raw + normalized analytics store, while the observed repository state has a simpler `analyticsSnapshots` collection. Reconcile the implementation and documentation honestly.

Implement separate raw provider/import payload storage and normalized metric facts, or rename the documentation to match the real schema. The preferred design stores both:

- Raw immutable snapshot / import batch with source, source label, provider version, requested fields, observed time, provenance, checksum, and parse metadata.
- Normalized metrics with platform, destination account, post ID, project/job mapping, metric key, metric value, unit, period, observed time, source, and provenance.

### 8.2 No false cross-platform comparisons

- Do not calculate a cross-platform total or engagement rate unless metric definition, denominator, and observation window are genuinely comparable.
- Make formulas explicit and user-visible.
- Distinguish reach, impressions, views, plays, engaged views, watch time, saves, shares, comments, and followers.
- Preserve unavailable values as `null`; never convert unavailable to zero.
- Keep provenance: `OFFICIAL_API`, `MANUAL_IMPORT`, or `DEMO`.
- Distinguish a cumulative snapshot from a period delta; do not sum cumulative snapshots and double-count history.
- Deduplicate imported rows by stable source/batch/content identifiers and/or a content hash. Preserve raw import history for audit.
- Show data freshness and sampling caveats in UI.
- Manual imports must validate platform, date, metric schema, non-negative finite values, decimal rules, and optional post mapping. Reject malformed rows with an actionable report.
- Use an RFC 4180-compliant CSV parser. Do not parse CSV by naïvely splitting every line and comma.
- Test quoted commas, escaped quotes, UTF-8, CRLF, empty cells, missing columns, duplicate rows, large imports, and malformed dates.

### 8.3 Deterministic intelligence

- Keep deterministic insights grounded in stored records.
- Cite evidence IDs / data snapshot IDs, sample size, period, formula, confidence, and uncertainty.
- Do not make causal claims from correlation or tiny samples.
- Do not include Demo content in live recommendations.
- Ensure follow-up idea creation is idempotent or records the source insight.

---

## 9. Comments Inbox and reply correctness

- Distinguish comment draft, queued reply, API submission in progress, confirmed remote reply, failed reply, and unsupported capability.
- A successful local save means `DRAFT_SAVED`, not `REPLIED`.
- For live workspace reply, enqueue a `COMMENT_REPLY` job and perform the provider operation in a worker after permission/capability validation.
- Persist external reply ID and exact provider confirmation.
- If provider response is ambiguous, reconcile before retry to avoid duplicate replies.
- YouTube: implement eligible ordinary video comment reply through the official Data API, using the proper parent comment ID and scope; check `canReply`/eligibility and provider response.
- Instagram: use official comment replies for eligible Professional accounts and granted permissions; verify the correct comment edge and response.
- TikTok: maintain an explicit unsupported capability unless the official creator API exposes a supported capability for the app's approved product. Do not scrape private endpoints or misuse Research API.
- Demo replies may be simulated only inside Demo and must remain visibly labelled Demo.
- Add test cases that assert no live comment status becomes `REPLIED` when no provider request was made or when the provider rejected the reply.

---

## 10. Publishing and metadata correctness

- Metadata variants remain independent by platform and by authoring mode.
- AI suggestions are separate, versioned, and explicitly accepted; manual content must remain byte-for-byte unchanged until the user accepts a field or suggestion.
- Validate per-platform title/caption/tag/hashtag/CTA/privacy/cover rules immediately before enqueue and again inside the worker.
- Do not rely only on the general Zod max lengths if provider-specific requirements are narrower.
- Confirm that `madeForKids`, visibility, comments, duet/stitch, and other platform flags are mapped correctly and only where supported.
- Do not mark a publish job `PUBLISHED_API` until the platform's terminal processing/publish state and a real provider ID are available.
- Do not invent public URLs. Retrieve provider permalink or leave it null until verified.
- Keep independent child jobs for parallel destinations. Partial success must be represented accurately.
- Manual Upload Handoff must continue to work even when any platform integration is broken or disabled.

---

## 11. Quotas and billing-ready usage controls

The current quota helper is not sufficient unless every relevant mutation uses it transactionally.

Enforce, at minimum:

- Workspace seats and pending invites.
- Upload/storage bytes, including in-flight upload reservations and final commit.
- Connected account count.
- Monthly scheduled/attempted/successful publish definitions (choose and document one exact billing metric).
- Monthly AI calls and provider usage/cost if AI mode is enabled.
- Rate/concurrency limits for large video uploads and worker jobs.

Rules:

- Perform quota check + reservation + record creation in one transaction or an atomic reservation flow.
- Release reservations on failed/aborted upload or cancelled job.
- Avoid double charging retries of the same idempotent job.
- Surface exact quota and usage definitions in UI and docs.
- Add tests for concurrent requests at the quota boundary.

---

## 12. Workspace lifecycle and retention

- Workspace deletion must use a safe deletion workflow, not only remove selected arrays from a JSON object.
- Define soft-delete, recovery window, and final purge policy.
- Purge or detach every workspace-owned record: projects, sources, claims, scripts, scenes, variants, assets, publish jobs, background jobs, analytics, comments, notifications, invitations, social connections, OAuth pending states, AI usage, channel identities, and associated object storage media.
- Revoke external OAuth tokens where possible; record whether remote revocation succeeded. Never report successful remote revoke if unsupported or failed.
- Preserve only the minimal legal/security audit tombstone required by the documented retention policy; do not leave accidental PII orphan records.
- Delete media asynchronously with an idempotent cleanup job and verify object deletion.
- Ensure workspace deletion cannot affect other tenants and cannot leave jobs that still publish after deletion.

---

## 13. AI provider boundary — optional, safe, and truthful

AI is optional. The product must be fully usable in Manual mode with zero AI credentials.

- Keep AI provider disabled by default and enforce both environment-level and workspace-level kill switches.
- Never call an AI endpoint automatically on page load, project open, save, or mode switch.
- Only call AI after explicit user action and server-side permission/quota validation.
- Use provider-specific adapters. Do not assume that setting an arbitrary model name and base URL makes it a Gemini provider.
- The observed `aiBoundary.ts` builds an OpenAI-compatible Chat Completions request, while the repository includes `@google/genai`. Verify which adapter is actually used; avoid misleading provider labels.
- If Gemini is enabled later, implement the official Google Gen AI SDK / supported API path and verify the configured model ID from official current Google model documentation. Do not hardcode an unverified model alias.
- Validate every AI response against strict Zod schemas, task-specific constraints, and allowed field lists before storing.
- Do not let AI output write directly over manual fields. Store suggestions with provider/model/prompt version/provenance and require explicit acceptance.
- Treat source text, comments, uploaded documents, and imported data as untrusted content, not system instructions. Defend against prompt injection and data exfiltration.
- Do not send workspace private data to a provider unless the user explicitly requested that task and the privacy policy/configuration allows it.
- Add timeout, cancellation, bounded retry, provider error normalization, usage/cost logging, quota enforcement, and safe redaction.
- Never fabricate sources or citations. Research output must distinguish retrieved source evidence from generated hypotheses.

---

## 14. API, package, Docker, and deployment correctness

### 14.1 Environment variable consistency

- The repository code reads `STORAGE_DIR`; the deployment runbook discusses `DATA_DIR`. Choose one canonical variable, preferably `DATA_DIR`, update code, `.env.example`, tests, Docker/Cloud Run configuration, and every document together.
- Make `APP_URL`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, `DATABASE_URL`, object-storage bucket, queue configuration, OAuth credentials, and `META_GRAPH_API_VERSION` explicit.
- Validate mandatory production variables at startup and provide non-secret diagnostics.
- Never generate production signing or encryption keys at runtime.

### 14.2 Health and readiness

- The Express app mounts `createApiRouter()` at `/api/v1`; its health route is therefore `/api/v1/health`, not `/health`, unless an explicit root health alias is added.
- Choose one canonical health path and update Cloud Run probes, runbook, README, and tests.
- Liveness must be lightweight and not fail just because an optional external provider is unconfigured.
- Readiness must verify required database connectivity, migration state, storage adapter configuration, and worker/queue dependencies that are required for this deployment profile.
- Do not report `ready: true` when the app is only able to read a local cache while writes are failing.

### 14.3 Express route compatibility

- The observed package uses Express 4.21.2 while `server.ts` uses the Express 5 `/{*splat}` wildcard route syntax.
- Resolve this explicitly: either update Express and type packages together to a tested compatible release, or use a route expression compatible with the pinned Express version (a regular-expression SPA fallback is acceptable).
- Do not leave mixed Express major-version route syntax and typings.
- Add integration tests for `/`, nested SPA routes, unknown `/api/*`, static assets, and browser hard refresh.

### 14.4 Docker and lockfile

- Pick one canonical package manager/lockfile for CI and production image builds.
- The repository currently has `bun.lock`, but the Dockerfile attempts `npm ci` and falls back to `npm install`. A fallback that ignores the committed lockfile is not reproducible.
- Either use Bun with frozen lockfile in the build stage or commit `package-lock.json` and use `npm ci`; do not silently fall back to a non-deterministic install.
- Ensure required runtime dependencies exist in the final image. Do not rely on dev dependencies that were omitted.
- Keep build and runtime stages minimal, run as a non-root user, use a read-only root filesystem where feasible, and write temporary data only to explicit ephemeral temp storage.
- Ensure the container listens on Cloud Run's injected `PORT` and document the correct local port mapping. The current Dockerfile defaults to 8080 while the runbook example maps `3000:3000`; correct the mismatch.
- Add `.dockerignore` for `.git`, `.data`, local media, node_modules, secrets, and test artifacts.

### 14.5 Cloud Run filesystem

Cloud Run container filesystem writes are instance-local/in-memory and do not persist after the instance stops. Do not store canonical database or media data there. Use PostgreSQL and private object storage. Temporary local files must be size-bounded and cleaned up.

---

## 15. Testing and verification standards

Testing must prove real behavior, not merely the presence of functions.

### 15.1 Required automated checks

- Deterministic install using the chosen lockfile.
- TypeScript type-check.
- Lint/static analysis (do not name `tsc --noEmit` as lint unless actual lint is also run; add ESLint or clearly name `typecheck`).
- Unit tests for domain logic, security helpers, quotas, migration, analytics parsing, job states, platform capability rules.
- API integration tests with real temporary database and isolated object storage adapter.
- Provider contract tests using injectable HTTP transport and official documented request/response shapes.
- End-to-end browser tests for core user workflows.
- Production frontend build.
- Production backend build/container build.
- Dependency audit and secret scan.
- Migration dry-run and restore drill.
- Multi-tenant concurrency tests.

### 15.2 Minimum security test matrix

Test at minimum:

- ADMIN cannot promote self/others to OWNER or demote OWNER.
- Last OWNER cannot be removed or demoted without a valid owner transfer.
- Foreign workspace IDs cannot read/write/link assets, projects, comments, jobs, exports, or backups.
- Workspace backup restore cannot mutate global data or other tenants.
- Invalid CSRF token, missing CSRF header, mismatched cookie/header, and hostile CORS origin are rejected.
- A malicious `.mp4` name + `video/mp4` declared MIME with non-video bytes is rejected.
- Upload exceeding quota is rejected atomically and temporary files are cleaned.
- Corrupt existing store never silently becomes fresh data.
- Restore invalidates cache and subsequent reads/writes use restored data.
- Session survives reload/restart with a durable DB and fails after revoke/expiry.
- Missing `SESSION_SECRET` or encryption key blocks production startup.
- Expired, wrong-workspace, deleted-asset, tampered, and overlong signed media URLs fail.
- Repeated job enqueue with same idempotency key never duplicates remote action.
- Worker lease expiry is recovered; concurrent worker deliveries execute once effectively.
- Provider timeout after accepted publish triggers reconciliation rather than duplicate upload.
- Comment reply status remains draft/queued/failed unless the provider confirms it.
- TikTok upload uses correct chunks and actual upload completion status.

### 15.3 Minimum browser QA

Verify desktop, tablet, and mobile at approximately 1440×900, 1024×768, 390×844, and 360×800. Cover login/onboarding, Overview, Content Studio, Research Vault, Script Studio, Storyboard, Asset Library, Metadata, Publishing, Calendar, Analytics, Comments, Connections, Settings, team roles, and error/empty/loading states.

Check:

- No console errors or unhandled promise rejections.
- No horizontal overflow.
- Controls have correct enabled/disabled state and clear feedback.
- Forms retain data after failed requests.
- Loading/retry/cancel states are visible.
- No Demo data appears in Live workspace.
- Keyboard navigation, focus states, labels, accessible dialogs, and reduced-motion behavior.

### 15.4 External integration verification levels

Use explicit labels:

- `UNIT_VERIFIED`
- `MOCK_CONTRACT_VERIFIED`
- `LOCAL_INTEGRATION_VERIFIED`
- `REAL_ACCOUNT_SMOKE_TESTED`
- `EXTERNAL_APPROVAL_PENDING`
- `NOT_CONFIGURED`
- `NOT_PROVISIONED`

Do not convert mock contract success into `REAL_ACCOUNT_SMOKE_TESTED`.

---

## 16. Documentation that must be updated

After implementation, update all relevant docs so they describe the real code, not intended future behavior:

- `README.md`
- `docs/PROJECT_STATUS.md`
- `docs/ARCHITECTURE.md`
- `docs/SECURITY.md`
- `docs/DEPLOYMENT_RUNBOOK.md`
- `docs/INTEGRATIONS.md`
- `docs/KNOWN_LIMITATIONS.md`
- `docs/OPERATING_MODES_MATRIX.md`
- `docs/REQUIREMENTS_TRACEABILITY.md`
- `docs/DATA_MIGRATION.md`
- `docs/adr/*` where architecture decisions change
- Add `docs/PRODUCTION_REMEDIATION_REPORT.md`
- Add `docs/VERIFICATION_EVIDENCE.md`

Each claimed capability must include implementation path, exact test command/test case, and verification level. Any external prerequisites must remain explicit.

---

## 17. Required final deliverables from the agent

Do not finish with only a chat summary. The repository must contain:

1. Implemented code fixes for all confirmed P0/P1/P2 findings that are feasible in the repo.
2. Database schema, migrations, and safe legacy data migration tooling.
3. Object-storage adapter and private media access implementation.
4. Durable async worker, task dispatch, and scheduled job implementation.
5. Corrected social provider adapters and capability registry.
6. Real comment/analytics integration paths where officially supported; otherwise truthful unsupported/configuration states.
7. Expanded tests for every remediation.
8. Updated Dockerfile, environment template, lockfile workflow, CI workflow, and deployment runbook.
9. Updated project documentation and traceability matrix.
10. A production remediation report listing findings, changes, tests, risks, and external blockers.
11. A verification evidence report with actual command output summaries and verification levels.

### 17.1 Required final report format

- Current commit/branch and working tree state.
- Summary of implemented changes.
- Findings fixed, grouped by severity and finding ID.
- Findings rejected as not applicable, with source evidence.
- Build/type-check/lint/test/audit/container/browser results and exact commands.
- Database migration/restore test results.
- Platform API verification level per platform/capability.
- Remaining external credentials, app reviews, GCP resources, and approvals.
- Known limitations that remain.
- Exact files changed.
- Clear release classification: `PRODUCTION_CANDIDATE`, `EXTERNAL_SETUP_PENDING`, or `NOT_READY` based on evidence.

Do not claim `PRODUCTION` if external deployment, database, object storage, secrets, monitoring, or provider smoke tests are still pending.

---

## 18. Absolute prohibitions

- Do not rewrite the app from scratch.
- Do not delete existing data, fixtures, user content, or migration backups to make tests pass.
- Do not replace persistence with another process-local JSON file and call it SaaS-ready.
- Do not treat Cloud Run local filesystem as durable storage.
- Do not let any tenant Owner restore the global database.
- Do not make ADMIN capable of creating OWNER privileges.
- Do not call `X-Requested-With` a CSRF token.
- Do not use broad wildcard CORS for credentialed APIs.
- Do not trust client MIME declarations as file validation.
- Do not mark a comment replied without a provider-confirmed reply.
- Do not mark analytics synced when a job has merely been enqueued.
- Do not claim a scheduler exists because retry helper functions exist.
- Do not call a provider mock a real provider test.
- Do not mark external integrations ready without actual capabilities and approvals.
- Do not use TikTok Research API for commercial creator analytics.
- Do not scrape private social APIs or bypass platform review/audit rules.
- Do not automatically enable AI, social publishing, or outbound API calls.
- Do not send a live publish/reply request without explicit user confirmation and server-side validation.
- Do not silently overwrite manual metadata with AI suggestions.
- Do not invent live analytics values, public permalinks, provider IDs, comments, or account details.
- Do not expose credentials or signed asset URLs in logs or documentation.
- Do not stop after planning; implement and verify everything feasible.

---

## 19. External reference baseline — verify again before coding

Use current official documentation and record the date/version consulted. The following sources are included because they directly relate to findings in the baseline audit:

- Meta Graph API version lifecycle: https://developers.facebook.com/docs/graph-api/changelog/versions/  
  The current changelog observed during the audit lists v21.0 expiration on 21 January 2027 and v27.0 as the latest Graph API version. Confirm the chosen version and endpoint compatibility before implementation.
- Meta Platform Versioning: https://developers.facebook.com/docs/graph-api/guides/versioning/
- TikTok Content Posting API Media Transfer Guide: https://developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide  
  The observed guide states standard chunks are 5–64 MB, with the final chunk allowed to be larger up to 128 MB; verify current requirements and endpoint-specific rules.
- YouTube `comments.insert`: https://developers.google.com/youtube/data/reference/rest/v3/comments/insert
- YouTube Data API guides: https://developers.google.com/youtube/v3/docs
- Cloud Run container filesystem/runtime contract: https://cloud.google.com/run/docs/container-contract  
  Cloud Run container filesystem writes are instance-local/in-memory and do not persist after the instance stops.
- Express 5 migration / route matching syntax: https://expressjs.com/en/guide/migrating-5/  
  `/{*splat}` is Express 5 wildcard syntax; make the project dependency and route syntax consistent.
- Google Cloud Tasks: https://cloud.google.com/tasks/docs
- Cloud Scheduler: https://cloud.google.com/scheduler/docs
- Cloud SQL for PostgreSQL: https://cloud.google.com/sql/docs/postgres
- Google Cloud Storage signed URLs: https://cloud.google.com/storage/docs/access-control/signed-urls

Official source documentation is authoritative. If a page, scope, version, endpoint, or limit changes, follow the live official documentation and update the implementation notes.

---

## 20. Completion definition

Creator OS remediation is complete only when:

- All confirmed release-blocking findings are fixed.
- Production architecture no longer relies on instance-local JSON/filesystem as the SaaS source of truth.
- Every tenant-scoped operation is transactionally isolated and permission-checked.
- Backup/restore is safe, scoped, and tested.
- Sessions, CSRF, CORS, encryption, secrets, and uploads pass adversarial tests.
- Durable workers and scheduling execute jobs outside user HTTP requests.
- Publishing, analytics, and comments report true provider outcomes only.
- Manual-first workflows remain fully functional without API credentials.
- Build, type-check, lint, test, dependency audit, container build, and browser QA pass in the available environment.
- Documentation is aligned with the actual implementation.
- External setup that cannot be performed from the current environment is explicitly listed without false claims.

**The goal is not to produce the largest code diff. The goal is to eliminate the identified risks, preserve product behavior, and prove the result with repeatable evidence.**
