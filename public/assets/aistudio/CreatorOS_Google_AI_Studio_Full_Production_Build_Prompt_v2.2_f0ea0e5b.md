# CREATOR OS — FULL PRODUCTION BUILD DIRECTIVE v2.2

**Target environment:** Google AI Studio — Build mode  
**Starting point:** Existing Creator OS First Build v2.1 repository  
**Product direction:** Web-first, manual-first, dual-mode, production-grade SaaS  
**Execution instruction:** Continue and complete the existing application. Do not stop at a plan, prototype, or another vertical slice.

---

## 0. PRIMARY COMMAND — READ THIS FIRST

You are the lead product engineer, staff full-stack architect, security engineer, QA engineer, and release engineer responsible for taking the existing Creator OS v2.1 codebase to a **complete production-ready release candidate**.

The user has explicitly authorized a full build. This directive supersedes any earlier instruction that says later phases are locked pending separate authorization. Do not ask the user to approve each phase. Do not deliver only a roadmap, architecture proposal, mockup, or partial implementation. Inspect the repository and its existing documentation, preserve working functionality, then implement the entire feasible product scope end-to-end in the current project.

**Work continuously until the full scope below is implemented and verified.** Use Google AI Studio's available code execution, preview, compile/build, diagnostics, and automated error-checking capabilities as an iterative engineering loop:

1. Inspect the actual repository and its current runtime.
2. Identify existing working features, architecture, data, tests, and documented limitations.
3. Make a concrete implementation plan internally and record it in the project docs, but do not stop and wait for approval.
4. Implement the full product, not just the next small phase.
5. Run the available build, type-check, lint, unit, integration, end-to-end, and browser checks.
6. Inspect every reported compiler, runtime, test, accessibility, and browser error.
7. Fix root causes, not symptoms. Re-run relevant checks after every meaningful repair.
8. Repeat until the acceptance criteria are met or a genuine external blocker prevents completion.
9. Finish with a truthful release report listing completed items, test evidence, external setup that only the owner can perform, and any remaining blockers.

Do not claim that something works merely because its UI exists or because a build command succeeds. Do not hide, suppress, or weaken errors to obtain a green result. Do not delete tests, lower assertions, disable TypeScript checks, add broad lint suppressions, or replace real integrations with fake success responses.

If Google AI Studio's current runtime cannot provision a required Google Cloud service or access an external developer console, still implement the production integration code, configuration surfaces, infrastructure instructions, and truthful `Needs configuration` state. Continue with all other work. Do not stop the whole build because one external credential or approval is unavailable.

---

## 1. PRODUCT IDENTITY AND NON-NEGOTIABLE PRINCIPLES

Creator OS is an AI-powered, faceless creator operating system for producing, managing, publishing, and analyzing educational/storytelling video content across:

- YouTube Shorts
- Instagram Reels
- TikTok

The product manages the complete lifecycle:

**Idea → Research → Script → Storyboard → Media Assets → Video → Platform Metadata → Publishing → Analytics → Audience Intelligence → Next Content Idea.**

It is not merely a social media scheduler and not a generic admin dashboard. Its primary product differentiator is the combination of editorial storytelling workflows, manual-first production management, cross-platform publishing, and evidence-based creator intelligence.

### Non-negotiable principles

1. **Manual-first, permanently supported.** The app must remain useful with no AI API key and no social-platform API credentials.
2. **Dual-mode, not hard dependency.** AI-assisted features and official social integrations are optional capabilities. Their absence must never block manual workflows.
3. **Independent mode controls.** Content Assistance, Metadata Authoring, Media Intake, and Publishing Delivery are separate settings. Changing one must not change another.
4. **One source of truth.** A Content Project owns its source material, scripts, scenes, assets, platform variants, publication records, and analytics associations.
5. **No destructive AI edits.** AI output is a suggestion/draft. It must never overwrite user-authored text or approved metadata without an explicit user action.
6. **Evidence over invention.** Analytics, platform capability, source facts, API status, and publication outcomes must be grounded in real records or explicitly labeled unavailable.
7. **No fake integrations.** Never report a post as published, an account as connected, a metric as live, or an API as operational unless verified.
8. **Preserve v2.1.** Do not rewrite working subsystems without a documented reason, migration plan, and regression tests.
9. **Production security by default.** Tenant isolation, least privilege, secure sessions, secret handling, upload validation, auditability, and data recovery are mandatory.
10. **Responsive web-first product.** Deliver a complete desktop and mobile-responsive web application. Tauri and native Android clients are outside this web release unless an existing implementation already exists and can be preserved without delaying the web release.

---

## 2. EXISTING REPOSITORY — PRESERVE AND EXTEND

The existing v2.1 build report says the project contains:

- React 19 + Vite 8 + Tailwind CSS v4 frontend.
- Express + TypeScript backend on port 3000.
- Workspace records in an atomic server-side local store with a storage adapter layer.
- Private workspace-scoped media storage.
- Owner registration/sign-in and onboarding.
- Channel Identity profile.
- Overview Command Center.
- Idea Inbox with near-duplicate detection and project conversion.
- Research Vault with sources, claims, and verification statuses.
- Eight-beat Knowledge Storytelling Script Studio, WPM estimates, and revision history.
- Storyboard scene editor.
- Private Asset Library with multipart upload, progress, preview, download, and project linking.
- Independent YouTube Shorts, Instagram Reels, and TikTok metadata variants.
- Manual Publishing Center with ZIP handoff package, clipboard copy, and user-confirmed publication URL/date.
- Editorial Calendar, Settings, JSON export.
- Distinct live and Demo workspace separation.
- No runtime Gemini/LLM or social API calls yet.
- In-memory sessions that require signing in again after a full browser reload.

Treat this as the starting state, not as a reason to recreate the app. Read these repository documents if present before modifying anything:

- `docs/CREATOR_OS_MASTER_SYSTEM_INSTRUCTIONS.md`
- `docs/PROJECT_STATUS.md`
- `docs/ARCHITECTURE.md`
- `docs/OPERATING_MODES_MATRIX.md`
- `docs/REQUIREMENTS_TRACEABILITY.md`
- `docs/KNOWN_LIMITATIONS.md`
- all `docs/adr/*`
- README, package manifests, environment examples, migrations, tests, and deployment configuration.

If actual repository state differs from this report, trust the code and tests, document the difference, and adapt. Do not invent files or claim inspection that did not occur.

### Data preservation rules

- Back up the existing local workspace store and media before migration.
- Implement repeatable, idempotent migration tooling.
- Preserve workspace IDs, project IDs, asset relationships, source records, script revisions, scenes, metadata variants, publication history, and ownership.
- Never silently discard records that cannot be migrated. Produce a migration report and quarantine unresolved records for recovery.
- Keep a rollback or restore path until the new persistent backend has passed verification.

---

## 3. TARGET PRODUCTION ARCHITECTURE

Choose the most reliable architecture supported by the current Google AI Studio Build environment. Prefer Google-managed infrastructure where it materially improves reliability, but do not force a rewrite if the existing Express backend can be cleanly deployed and maintained.

### Preferred deployment target

- **Frontend:** Existing React + TypeScript + Vite application.
- **Backend:** Existing Express + TypeScript API, deployed as a stateless service on Google Cloud Run.
- **Authentication:** Firebase Authentication where available; otherwise a secure, persistent server-side session implementation with a documented migration path.
- **Primary database:** Cloud Firestore for workspace and application records, using explicit schema/version fields and repository/service abstractions.
- **Media storage:** Private Google Cloud Storage or Firebase Storage with workspace-scoped authorization and short-lived signed/resumable access.
- **Background jobs:** Cloud Tasks for durable per-job execution; Cloud Scheduler for recurring sync and scheduled publication triggers. If unavailable, use a durable queue appropriate to the actual hosting platform. Do not use in-memory timers as the production scheduler.
- **Secrets:** Google Secret Manager or the host platform's server-side secret facility. Never place credentials in browser bundles, Firestore plaintext, logs, or source control.
- **Monitoring:** Structured server logs, error reporting, health checks, job metrics, and deployment diagnostics supported by the hosting environment.

### Architecture requirements

- Stateless API instances; no correctness-critical state may live only in process memory.
- Repository/service/provider-adapter boundaries for database, file storage, AI providers, and social platforms.
- Runtime configuration and capability registry.
- API versioning and consistent error contracts.
- Database indexes and explicit pagination for potentially large collections.
- Background job idempotency, retry policy, backoff, timeouts, concurrency limits, and dead-letter/failure handling.
- Webhook signature verification where applicable.
- Audit events for security-sensitive actions and publication operations.
- Environment separation: local development, preview/staging, and production.
- Explicit health/readiness endpoints; readiness must verify required dependencies.

### Production persistence and session repair

The v2.1 in-memory session limitation must be resolved. Implement a durable authentication/session flow:

- Prefer Firebase Authentication integrated with server-side token verification.
- If cookie sessions are used, use secure, HttpOnly, SameSite cookies, CSRF protection, session rotation, expiration, revocation, and server-side persistence.
- Support normal browser refresh, tab restore, and server instance restart without forcing unnecessary re-authentication.
- Logout must invalidate the session/token correctly.
- Never store bearer tokens or session secrets in localStorage.
- Add automated tests for refresh, expiration, logout, revoked sessions, concurrent sessions, and cross-workspace access.

### Workspace and SaaS tenancy

Support workspace-level multi-tenancy even if the first user only owns one workspace:

- Roles: Owner, Admin, Editor, Analyst, Viewer.
- Explicit permissions for account connections, publishing, billing/settings, content edits, analytics, and destructive actions.
- Every query and mutation must enforce workspace authorization server-side.
- Never trust a client-supplied `workspaceId` without membership verification.
- Add audit trail for invites, role changes, account linking, exports, deletion, and publication actions.
- Include plan/usage-ready quota enforcement for seats, storage, connected accounts, and monthly publishing/AI usage. Billing provider integration may remain unconfigured, but entitlement checks must be enforceable and testable.

---

## 4. PRODUCT UI/UX — COMPLETE APPLICATION

Build the real application, not a static design demonstration. Keep the premium, editorial, professional, restrained dark-mode direction established for Creator OS. Avoid generic admin-dashboard templates and excessive cards. Use strong typography, clear hierarchy, purposeful whitespace, crisp charts, useful tables, and informative empty states.

### Design system

- Dark theme as the primary theme, with a polished light theme if it can be implemented consistently.
- Charcoal/near-black surfaces, warm neutral text, restrained violet and electric-lime accents.
- Consistent spacing, radius, elevation, typography scale, iconography, tables, forms, dialogs, badges, tooltips, toasts, and skeletons.
- Responsive layouts for 1440px desktop, 1024px tablet, and 390px mobile.
- Keyboard navigation, visible focus, semantic controls, accessible contrast, and reduced-motion support.
- UI copy should be concise, professional, and consistent. Support English and Indonesian localization, with a persisted user preference. Default can follow workspace language or English if no preference exists.
- All charts must show their date range, metric definition, data source, and unavailable/partial-data state.
- Avoid fabricated production data. Demo fixtures must remain isolated inside Demo workspace and visually labeled as demo.

### Main navigation

1. Overview
2. Content Studio
   - Idea Inbox
   - Research Vault
   - Script Studio
   - Storyboard Studio
   - Content Projects
3. Asset Library
4. Publishing
   - Publishing Center
   - Editorial Calendar
   - Publication History
5. Analytics
6. Comments / Community
7. Intelligence / Recommendations
8. Channel Identity
9. Connected Accounts
10. Settings

Include global search, workspace selector, platform filters, notifications, user menu, and contextual create actions.

### A. Overview Command Center

Implement:

- Cross-platform KPI summary with clear distinction between live, manually entered, demo, and unavailable values.
- Followers/subscribers, views, reach/impressions where supplied, likes, comments, shares, saves where supported, engagement, publishing count, and trend indicators.
- Date range filtering and platform filtering.
- Performance-over-time chart with per-platform series only where metrics are comparable.
- Platform comparison that does not merge incompatible metric definitions.
- Upcoming schedule and publishing queue.
- Recent project activity.
- Top-performing content and content needing attention.
- Contextual empty states when social accounts are not connected.
- AI insights only when the optional provider mode is configured and actual input data exists; otherwise show a clear unavailable/configuration state.

### B. Content Studio — full production workflow

**Idea Inbox**
- Manual idea creation, tags, niche/category, target audience, priority, status, and notes.
- Search, filtering, sorting, duplicate/near-duplicate review, archive, restore, and convert-to-project.
- Preserve the original idea when creating a project.
- Optional AI ideation is disabled until a provider is configured and explicitly enabled.

**Research Vault**
- Source records with URL, title, publisher/author, publication date, access date, source type, notes, and evidence excerpt.
- Claims extracted/entered manually, verification state, evidence links, confidence/uncertainty, disputed/unknown flags.
- Distinguish primary sources, reputable secondary sources, and user notes.
- Never mark a claim verified without supporting evidence.
- Detect stale URLs and allow manual review; do not claim that URLs were checked without actually checking them.

**Script Studio**
- Eight-beat Knowledge Storytelling framework: Hook, Curiosity Gap, Setup, Explanation, Revelation, Payoff, Ending, CTA.
- Editable sections, target duration, word count, WPM estimate, voice-over language, tone, audience level, revision history, compare/restore revision.
- Export/copy script and maintain immutable revision snapshots.
- Manual writing remains fully functional. AI script generation is optional, separately configured, and never auto-overwrites user content.

**Storyboard Studio**
- Scene list/timeline, scene order, duration, narration, on-screen text, visual direction, camera/motion direction, transition, sound design, asset links, notes, and status.
- Reorder scenes, duplicate, split, merge, add/delete, preview total duration, and validate timing against script.
- Support scene-level and project-level asset references.

**Channel Identity**
- Channel name, niche, audience, positioning, tone of voice, vocabulary rules, visual references, palette, font guidance, subtitle style, pacing, recurring formats, CTA rules, content boundaries, and platform-specific profile details.
- Apply channel identity as contextual guidance; never silently mutate existing content.

### C. Asset Library and media pipeline

- Private workspace-scoped asset library.
- Multipart/resumable uploads where supported, upload progress, pause/resume/cancel, validation, preview, download, rename, tag, search, project linking, and delete/restore policy.
- Validate MIME type and file signature; enforce size limits and safe filenames; scan or quarantine suspicious content where platform services permit.
- Store media privately, outside public web root. Use short-lived signed access URLs.
- Generate thumbnails/proxies only through a background worker with bounded resource use.
- Preserve source file, checksum, dimensions, duration, codec, size, and processing status.
- Support video, image, audio, subtitle, document, and generated asset types.
- If media processing cannot be provisioned, retain safe upload/preview/download functionality and report the unavailable derivative-processing capability honestly.

### D. Platform Metadata Studio — independent mode per platform

For each Content Project, maintain separate metadata variants for YouTube Shorts, Instagram Reels, and TikTok. Each platform variant must have its own mode selector:

- **Manual** — default, always available.
- **AI-assisted** — visible as an optional mode; disabled with `AI provider not configured` until server-side provider settings are present and the user enables it.

Metadata fields should include where applicable:

- Title/headline.
- Caption/description.
- Hashtags.
- Search keywords/tags.
- CTA.
- Pinned-comment draft.
- Cover/thumbnail selection.
- Audience/visibility settings where supported.
- Platform-specific options and validation.

Rules:
- Store manual text separately from generated suggestions.
- AI-generated suggestions must be previewed and explicitly accepted by the user before becoming the selected platform value.
- Changing mode must not overwrite either manual or accepted values.
- Maintain revision history and source attribution (manual, imported, AI suggestion).
- Validate platform character limits and media/metadata combinations using current official documentation.
- Do not promise that hashtags improve reach or are trending unless supported by real trend data.

### E. Media Intake and video handoff

Modes:
- Manual Upload (default and fully functional).
- Optional external source/automation only when separately configured.

Support final video upload, thumbnail/cover, subtitles/captions, audio, version history, file validation, and project linkage. Build a publishing handoff package containing only selected approved assets and platform metadata. Package export must be stream-safe for large files, deterministic, and tested for ZIP integrity. Include a manifest with filenames, checksums, project ID, platform variants, and instructions. Never include credentials or private access tokens in exports.

### F. Publishing Center — per-platform delivery modes

Each platform account or publication target has an independent delivery mode:

1. **Manual Upload** — default and must always work. Provide export package/download, copy metadata, publication checklist, and explicit user confirmation to record the live URL and published time.
2. **Official API** — real integration adapter, enabled only after OAuth connection, valid scopes, app configuration, platform requirements, and capability checks pass.

Publishing requirements:
- Queue and job states: draft, scheduled, awaiting manual upload, queued, preparing, uploading, processing, published, partially failed, failed, canceled, needs reauthorization, blocked by platform requirement.
- Per-platform job isolation. Failure on one platform must not cancel successful or pending jobs on other platforms.
- Idempotency keys and duplicate-publication safeguards.
- Retry transient failures with exponential backoff and bounded retries; do not retry permanent permission/validation errors indefinitely.
- Respect platform rate limits, processing states, upload constraints, account privacy, and required user confirmations.
- Store request IDs, returned media IDs, timestamps, errors, and links.
- Allow reschedule, cancel-before-publish, retry, and manual reconciliation.
- Display exactly what will be published, to which account, with which metadata, and at what time. Require explicit user confirmation for a live publish.
- A successful API request is not necessarily a published post; wait for the platform's final status/returned media state before marking published.

**YouTube:** Implement official OAuth and Data API upload with resumable upload handling, metadata, privacy/status controls, processing-state polling, quota-aware errors, and channel/account selection. Implement YouTube Analytics API queries with valid owner authorization. See official references below.

**Instagram:** Implement only currently supported Instagram professional-account publishing flows and applicable account/login paths. Validate whether the account is Creator/Business and whether required permissions and app access are granted. Implement media container creation, processing/status checks, publish step, and returned media ID. Do not claim personal-account support if unsupported by the selected API path.

**TikTok:** Implement Content Posting API only within approved product configuration and granted scopes. Query creator info, show supported privacy options, require explicit user consent and metadata confirmation, handle upload/publish status, and respect unaudited-client private-only restrictions. Never try to bypass review, privacy constraints, or user consent.

**Important:** An app can have complete integration code and still show `Needs developer configuration`, `Permission pending`, or `Audit required`. This is an honest production state, not a reason to simulate a successful live integration.

### G. Editorial Calendar and scheduling

- Month/week/list views.
- Drag/drop rescheduling with confirmation and timezone handling.
- Separate status per platform for the same project.
- Draft, ready, scheduled, awaiting manual upload, published, failed, canceled states.
- Recurring schedule presets and preferred posting windows as user-configured settings, not invented AI facts.
- Clear local timezone display; default timezone `Asia/Jakarta` unless user changes it.
- Conflict detection and capacity indicators.
- For manual upload mode, scheduler creates reminders/tasks only; it must not claim to auto-publish.

### H. Analytics and data integrity

Implement an analytics data model that preserves both raw platform metrics and normalized display metrics.

- Account-level and post-level metric snapshots with observation timestamps.
- Platform, account, content, metric name, value, unit, source API, source definition/version, collection time, and data freshness.
- Historical time series; do not overwrite historical snapshots.
- Distinguish zero from unavailable, null, permission denied, stale, partial, and not configured.
- Show provenance and data freshness on every analytics view.
- Allow manual CSV/JSON data import only with source labels and validation; imported data must not masquerade as live API data.
- Cross-platform comparison must only compare metrics with compatible definitions; show normalized formulas and caveats.
- Engagement-rate formula must be selectable/documented and must not be presented as a universal platform metric.
- Build charts for views, reach/impressions, engagement, followers/subscribers, watch duration/retention where available, posting consistency, and per-post performance.
- Analytics sync runs as durable background jobs, is rate-limit-aware, and records failed sync attempts.

**YouTube:** Use YouTube Data API and YouTube Analytics API, honoring channel-owner authorization and valid metric/dimension combinations.

**Instagram:** Use the supported Instagram Insights endpoints for professional accounts and allowed media/account metrics; access can depend on permissions and app review.

**TikTok:** Use the supported creator-facing Display API and Content Posting capabilities. Do not use the TikTok Research API as a commercial creator analytics shortcut. Do not promise creator audience demographics, advanced retention, or broad comment access unless an explicitly approved API product provides it.

### I. Unified Comments / Community

- Per-platform comment capability registry.
- Unified inbox only for comments actually accessible under the granted scopes and platform APIs.
- Filters: platform, content, newest, unanswered, liked/relevant where available, sentiment category, and status.
- Store source comment ID, author display data only as permitted, content, timestamp, likes/replies where available, permalink, moderation state, and sync provenance.
- Reply/moderation actions only where official endpoints and permissions allow them; require user confirmation.
- AI sentiment/reply suggestions remain optional and never auto-post without explicit confirmation.
- Where comments cannot be accessed, explain the reason and keep the rest of the inbox functional. Never scrape private endpoints or automate browser sessions to bypass restrictions.

### J. Intelligence and recommendations

- Content performance breakdown by topic, format, duration, hook type, storytelling beat, CTA, publication time, platform, and audience response when data is actually available.
- Recommendation cards must show evidence, sample size, period, confidence/uncertainty, and the source data used.
- Avoid causal language from observational correlations.
- Detect repeated topics and audience questions from permitted comment data.
- Recommend follow-up content ideas linked back to source projects and research.
- If AI is not configured, provide rule-based deterministic summaries where useful and label them as such; do not invent AI analysis.

### K. Settings, onboarding, and account administration

- Workspace profile, members, roles, invitations, locale, timezone, theme, notifications, security, data export, account deletion, and connected accounts.
- Integration setup screens for YouTube, Instagram, TikTok, and optional AI providers.
- Each integration must show: Not configured, Ready to connect, Connected, Permission missing, Reauthorization required, Rate limited, Temporarily unavailable, or Disabled.
- Do not request users to paste access tokens into ordinary UI fields. Use secure OAuth or server-side secret configuration.
- Include clear connection/disconnection and token revocation flows.
- Provide privacy, data retention, export, and deletion controls.

---

## 5. INDEPENDENT OPERATING MODES — EXACT BEHAVIOR

These four controls must be implemented independently and their values persisted at the workspace/project/platform level as appropriate.

### 5.1 Content Assistance

- `Manual` — default; all ideation, research organization, scripting, and storyboard editing work without any AI provider.
- `AI API / Gateway` — optional. Build the provider adapter and settings/configuration surface, but keep runtime AI calls disabled until an approved server-side provider and model are configured and the owner explicitly enables this mode.
- Do not hardcode a Gemini model ID or assume that a model called Neon is available. Model ID must be explicitly configurable and validated against the current provider catalog.
- Do not expose AI API keys in the browser or ask users to paste secrets into project content.
- Use task-specific structured outputs and schema validation when the optional provider becomes active.

### 5.2 Metadata Authoring

- `Manual` — default and always available.
- `AI-assisted` — optional per platform. Generate suggestions in a separate draft object. User must review and accept them.
- Manual metadata is immutable unless a user edits it. AI mode switching must never mutate existing manual values.

### 5.3 Media Intake

- `Manual Upload` — default and fully functional.
- Any automated/external intake is optional and must not be required for asset management.

### 5.4 Publishing Delivery

- `Manual Upload` — default and fully functional for each platform.
- `Official API` — only active when the platform adapter, OAuth app, token, scopes, account eligibility, and any platform audit/review requirements are satisfied.
- Metadata authoring mode does not control publishing mode. AI-assisted metadata + manual upload and manual metadata + API publishing must both work.

Add an Operating Modes page showing current mode, status, dependencies, and exactly what is disabled. Add tests proving the four modes do not accidentally toggle one another.

---

## 6. OPTIONAL AI PROVIDER ARCHITECTURE — NOT A REQUIRED DEPENDENCY

Build an isolated AI provider interface for future runtime use. Do not make the application unusable when it is unconfigured.

- Provider adapter interface for text generation and, only if supported, multimodal video/image understanding.
- Server-side calls only.
- Configurable provider, model ID, temperature, token/output limits, timeout, retries, cost limits, and per-workspace usage limits.
- Task schemas for ideation, research assistance, script generation, storyboard suggestions, captions, hashtags, comment summaries, and performance insights.
- Validate structured outputs at runtime.
- Store prompts/templates with versioning and task metadata.
- Record provider, model, token usage/cost if returned, latency, and error without logging secrets or sensitive content unnecessarily.
- User review and acceptance required before AI output becomes canonical content.
- Feature flags and kill switch at global/workspace level.

**Default state:** Manual mode active; AI provider mode disabled/not configured; no automatic AI calls. This does not prevent building the adapter and UI for future activation.

---

## 7. PLATFORM CAPABILITY REGISTRY AND CURRENT API CONSTRAINTS

Build one server-side capability registry for each platform/account. Do not duplicate assumptions throughout the UI.

Example capability categories:

- account profile read
- video upload/publish
- scheduled publishing support via app scheduler
- post status polling
- account analytics
- post analytics
- audience analytics
- comments read
- comments reply/moderation
- webhook support

Each capability needs `supported`, `unsupported`, `permission_required`, `app_review_required`, `not_configured`, or `unknown` state, with a reason and last verification timestamp.

Before implementing or changing an endpoint, verify the current official provider docs. Never guess URL paths, API versions, fields, scopes, request limits, or permissions.

### Official documentation starting points

- Google AI Studio Build mode: https://ai.google.dev/gemini-api/docs/aistudio-build-mode
- Firebase integration for AI Studio: https://firebase.google.com/docs/ai-assistance/ai-studio-integration
- YouTube Data API video insert: https://developers.google.com/youtube/v3/docs/videos/insert
- YouTube resumable upload guide: https://developers.google.com/youtube/v3/guides/uploading_a_video
- YouTube Analytics API: https://developers.google.com/youtube/analytics
- Meta Insights API overview: https://developers.facebook.com/docs/insights/overview
- Instagram API changelog / Instagram Login context: https://developers.facebook.com/docs/instagram-platform/instagram-api/changelog/
- TikTok Content Posting API Direct Post: https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
- TikTok Content Posting API getting started: https://developers.tiktok.com/doc/content-posting-api-get-started
- TikTok Display API overview: https://developers.tiktok.com/doc/display-api-overview

### Mandatory platform truths

- YouTube video upload uses OAuth and `videos.insert`; resumable upload, quota, validation, processing, and privacy settings must be handled. Analytics endpoints require authorized channel/content-owner access and supported metric/dimension combinations.
- Instagram publishing and insights are limited to eligible professional accounts, granted scopes, current supported API paths, and sometimes app review. Do not promise support for unsupported personal-account scenarios.
- TikTok Direct Post requires the relevant product configuration, granted `video.publish` scope, creator information query, explicit user consent, and supported privacy choices. Un-audited clients are restricted to private viewing. Do not bypass audit or privacy rules.
- TikTok Display API provides creator profile/basic video information under granted scopes; it is not a substitute for a broad commercial analytics or comments API.
- TikTok Research API must not be used as a workaround for ordinary commercial creator analytics or comment access.
- If a platform does not expose a metric or action, display it as unavailable with explanation rather than scraping or fabricating it.

---

## 8. SECURITY, PRIVACY, AND COMPLIANCE — RELEASE BLOCKERS

Implement and test the following before calling the product production-ready:

### Identity and authorization

- Secure account registration, sign-in, sign-out, recovery, session persistence, session expiration, and session revocation.
- Server-side authorization for every protected route and resource.
- Workspace tenant isolation on all read/write/delete operations.
- Role-based access control and least privilege.
- OAuth state validation, PKCE where supported, exact redirect URI checks, replay protection, and callback validation.

### Secrets and tokens

- Store OAuth client secrets and provider API keys only in managed server-side secrets.
- Encrypt refresh/access tokens at rest using a managed key service or a defensible envelope-encryption strategy.
- Never log authorization codes, access/refresh tokens, cookies, API keys, or signed media URLs.
- Implement token refresh, expiry handling, reauthorization, disconnect, and revocation.
- Do not include tokens in export bundles, client responses, browser storage, error traces, or analytics events.

### Web and API security

- Secure headers, CSP, CORS allowlist, input validation, output encoding, CSRF protection where relevant, rate limiting, request size limits, and safe error responses.
- Protect against IDOR, SSRF, stored/reflected XSS, SQL/NoSQL injection, path traversal, mass assignment, and unsafe file uploads.
- Validate upload MIME and magic bytes, extension allowlist, size, decompression behavior, and storage ownership.
- Signed URL expiration and authorization checks.
- Dependency vulnerability audit and lockfile integrity.
- Audit log for authentication/security/account/publishing actions.

### Privacy and lifecycle

- Privacy notice and clear platform data scopes.
- Data export and account/workspace deletion workflows.
- Retention rules for raw comments, analytics snapshots, logs, tokens, and media.
- Respect platform deletion/revocation requirements and user disconnect actions.

Any unresolved critical security finding blocks a production-ready claim.

---

## 9. RELIABILITY, BACKGROUND JOBS, AND FAILURE HANDLING

- Durable queue for scheduled publishing, upload processing, analytics sync, comment sync, thumbnail generation, and cleanup.
- Idempotent job handlers and stable job IDs.
- Exponential backoff with jitter for transient provider/network errors.
- Separate retry policies for authentication, permission, validation, rate-limit, and server errors.
- Dead-letter/failure records with operator-visible diagnostics.
- Job cancellation and timeout support.
- Per-platform concurrency and rate-limit controls.
- Recover in-flight jobs after process restart/deployment.
- Do not store critical job state only in memory.
- Notifications for scheduled tasks, failures, account reauthorization, and completed publications.
- User-visible status must correspond to actual job state.

---

## 10. TESTING AND QUALITY ENGINEERING

Use the actual test runner and browser tooling available in the repository/Google AI Studio environment. Add missing tools only when compatible with the project.

### Required test coverage

**Unit tests**
- Mode selection and isolation.
- Metadata separation and AI suggestion acceptance.
- Permission/capability registry.
- Metric normalization and comparability.
- Job state transitions and idempotency.
- File validation and export manifest.

**Integration tests**
- Authentication/session persistence.
- Workspace membership and tenant isolation.
- Database repository operations and migrations.
- Storage authorization and signed URLs.
- OAuth state/callback/token refresh using provider test doubles.
- Publishing adapter request/response mapping using official API contract fixtures.
- Analytics ingestion, freshness and provenance.
- Job retries, dead-letter and process restart recovery.

**End-to-end tests**
- New owner registration/sign-in.
- Browser refresh and persistent session.
- Workspace onboarding and Channel Identity.
- Idea → Research → Script → Storyboard → Asset → Platform Metadata.
- Manual Upload handoff package export and ZIP integrity.
- Manual publication confirmation and URL/date tracking.
- Independent per-platform AI/manual metadata mode settings.
- Independent per-platform Manual Upload/Official API delivery settings.
- Account connection configuration states.
- Analytics unavailable/connected/demo states.
- Comments unavailable/connected/demo states.
- Responsive navigation and core workflow on desktop and mobile.

**Visual/accessibility checks**
- Desktop 1440×900.
- Tablet 1024px viewport.
- Mobile 390×844 and 360px width.
- No horizontal overflow.
- No clipped dialogs, broken tables, invisible focus, or inaccessible controls.
- Loading, empty, error, offline, stale, permission-denied, and not-configured states.

### Quality loop

1. Run install/build/type-check/lint/tests.
2. Open the live preview and inspect every main route.
3. Exercise critical workflows with actual persistence.
4. Inspect browser console and server logs.
5. Use the AI Studio automatic error/mistake checks when available.
6. Fix all actionable diagnostics.
7. Re-run all checks, not only the one that failed.
8. Repeat after production configuration and deployment changes.

Do not stop at `npm run build` passing. A production candidate needs behavioral, security, integration-contract, and browser verification.

### Test data rules

- Keep Demo workspace isolated from live workspaces and live APIs.
- Synthetic data must be clearly labeled and never leak into live analytics.
- Provider test doubles are allowed in automated tests only; never show test-double results as live production integration.

---

## 11. DEPLOYMENT AND OPERATIONS

Target deployable production configuration for Google Cloud Run or the best supported deployment target in the current AI Studio project.

Implement:

- Production build command and container/runtime configuration.
- Cloud Run-compatible stateless server binding to the provided port.
- Environment-specific configuration validation at startup.
- Firebase/Firestore/Storage setup and security rules if selected.
- Cloud Tasks/Cloud Scheduler or equivalent durable workers.
- Secret Manager references and least-privilege service accounts.
- Database indexes and migration execution procedure.
- Health and readiness checks.
- Structured logs and error reporting.
- Backup schedule, restore procedure, and migration rollback.
- Custom domain and HTTPS setup notes.
- Cost guardrails and resource limits for media processing and scheduled jobs.
- Staging/production environment separation.
- CI checks if repository integration is available.

If AI Studio can deploy the application directly, prepare the deployment configuration and deploy when the user's connected Google Cloud project and permissions allow it. If deployment requires an owner-side billing, project, OAuth, or permission action, leave a precise checklist and do not claim it has been deployed.

---

## 12. DOCUMENTATION — UPDATE AS YOU BUILD

Keep documentation synchronized with actual code. At minimum maintain:

- `README.md` — setup, run, build, test, deployment.
- `docs/PROJECT_STATUS.md` — actual implementation state.
- `docs/ARCHITECTURE.md` — current system architecture and data flow.
- `docs/OPERATING_MODES_MATRIX.md` — exact mode behavior and defaults.
- `docs/REQUIREMENTS_TRACEABILITY.md` — requirement → implementation → test evidence.
- `docs/KNOWN_LIMITATIONS.md` — real limitations only, not vague placeholders.
- `docs/SECURITY.md` — threat model, secrets, sessions, tenant boundaries.
- `docs/DEPLOYMENT_RUNBOOK.md` — production setup, deploy, rollback, restore.
- `docs/INTEGRATIONS.md` — platform capabilities, OAuth scopes, app review, setup.
- `docs/DATA_MIGRATION.md` — backup, migration, verification, rollback.
- `docs/adr/*` — architecture decisions for material choices.
- `.env.example` — names and descriptions only; never real secrets.

Remove stale documentation that contradicts the implemented architecture, or mark it superseded with a clear pointer.

---

## 13. ACCEPTANCE CRITERIA — FULL PRODUCT RELEASE CANDIDATE

The application is not complete until all applicable criteria below pass.

### Product behavior

- [ ] Existing v2.1 data and working workflows preserved or migrated with verified record counts and recovery path.
- [ ] Secure persistent authentication works through full browser reload and server restart.
- [ ] Workspace tenancy and roles are enforced server-side.
- [ ] All Content Studio modules work with no AI API key.
- [ ] Research evidence and verification states are persisted.
- [ ] Script revision history and storyboard scene edits persist.
- [ ] Asset uploads, previews, downloads, and project linking work with private authorization.
- [ ] ZIP publishing package is valid, complete, deterministic, and contains no secrets.
- [ ] Manual metadata variants for all three platforms work independently.
- [ ] Optional AI mode is independently configurable and safely unavailable until configured.
- [ ] Manual Upload works independently from metadata mode.
- [ ] Official API mode exists per platform and does not falsely claim availability when credentials/approval are missing.
- [ ] Manual publication confirmation records actual user-confirmed URL and date.
- [ ] Editorial calendar correctly handles timezone and per-platform statuses.
- [ ] Analytics shows real sourced metrics, clearly unavailable metrics, and isolated demo metrics.
- [ ] Comment features never claim access beyond granted API capabilities.
- [ ] Intelligence reports evidence and uncertainty and avoids unsupported causal claims.

### Platform integration behavior

- [ ] OAuth flows validate state and callback and keep secrets server-side.
- [ ] Tokens are encrypted at rest, refresh correctly, and can be revoked/disconnected.
- [ ] YouTube upload supports resumable transfer, errors, quota and processing status.
- [ ] Instagram integration enforces eligible account type, permissions, app review, and media requirements.
- [ ] TikTok Direct Post enforces creator info, user consent, privacy options, granted scope and un-audited private-only restriction.
- [ ] Metrics and comments are restricted to documented APIs/scopes.
- [ ] Per-platform failures do not corrupt or cancel other platform jobs.

### Engineering and operations

- [ ] Production build passes without suppressing errors.
- [ ] Type-check and lint pass.
- [ ] Unit, integration and E2E tests pass with meaningful assertions.
- [ ] No critical/high security findings remain unresolved.
- [ ] No secrets are committed or exposed in browser bundles/logs.
- [ ] Background jobs survive worker/service restarts and are idempotent.
- [ ] Backups and restore procedure are tested or verified in the available environment.
- [ ] Desktop/tablet/mobile checks pass with no horizontal overflow.
- [ ] Documentation matches actual behavior.
- [ ] Deployment is verified, or every remaining owner-side deployment requirement is precisely listed.

### Release status classification

Use exactly one:

- **Production Ready:** all release-critical criteria pass; only optional future improvements remain.
- **Production Candidate — External Setup Pending:** application code and tests are ready, but owner-side credentials, app review, billing, or deployment permissions remain.
- **Not Production Ready:** any critical product, data integrity, security, or engineering criteria remain incomplete.

Never call the product Production Ready just because the build compiles.

---

## 14. EXECUTION ORDER — ONE CONTINUOUS FULL BUILD, NOT PHASE-GATED DELIVERY

Use the following order internally to avoid dependency mistakes, but do not stop after any item to request permission or deliver a partial milestone:

1. Repository and data inspection; backup and preservation plan.
2. Persistent auth/session, workspace tenancy, managed persistence and migration.
3. Asset storage and durable job infrastructure.
4. Complete UI/UX and Content Studio workflow.
5. Metadata variants, independent operating modes, manual publishing package.
6. Official social OAuth/provider adapters and per-platform publishing flows.
7. Analytics ingestion, metric model, comments capability handling, intelligence.
8. Optional AI provider adapter and metadata/content AI mode surfaces, disabled by default until configured.
9. Security hardening, test expansion, monitoring, deployment, recovery.
10. Full regression, browser review, automatic diagnostics, root-cause fixes, and release report.

**Do not stop after step 1, 2, or any other intermediate step.** Complete the full feasible scope in one continuous build engagement. If a tool/session execution limit is reached, leave the repository in a buildable state, persist a precise continuation checklist in `docs/PROJECT_STATUS.md`, and state exactly what remains. Do not pretend the unfinished work is complete.

---

## 15. FINAL RESPONSE REQUIRED FROM THE BUILD AGENT

When the full build and verification loop is complete, provide a concise but evidence-based report containing:

1. Final release status classification.
2. Major features implemented and preserved.
3. Architecture and infrastructure actually configured.
4. Data migration counts and backup/restore evidence.
5. Exact commands run and results for build, type-check, lint, unit, integration, E2E, browser, accessibility, and security checks.
6. External platform integrations tested against real APIs versus mocked contract tests.
7. OAuth scopes and app approvals still needed from the owner.
8. AI provider mode status and the exact configuration required to enable it.
9. Deployment URL and verification evidence, if deployment truly succeeded.
10. Remaining blockers, limitations, and exact owner actions.
11. Paths to updated documentation and operational runbooks.

No fabricated percentages, no invented test results, no false deployment claims, and no claim of live platform publication without a real returned platform post ID/URL.

---

## FINAL DIRECTIVE

**Build Creator OS to the full production-ready release candidate now, directly in the existing v2.1 repository.** Preserve the current working vertical slice, upgrade its infrastructure and reliability, complete every product module, implement real platform adapters with honest capability gates, maintain manual-first dual modes, use Google AI Studio's compile/build/diagnostics loop continuously, and repair all discoverable issues before reporting completion.

Do not answer with a plan. Do not ask for phase-by-phase authorization. Start inspecting the existing repository and build the complete product.
