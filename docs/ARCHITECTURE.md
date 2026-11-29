# Creator OS — System Architecture (v2.2)

## 1. High-Level Stack
- **Frontend**: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (`src/`), client-side routing via `react-router-dom`.
- **Backend**: Express 4 on Node.js (`server.ts`, `tsx server.ts`) serving `/api/v1/*`, `/health`, `/api/v1/ready`, `/auth/callback/:platform`, and static `dist/` in production (Vite middleware in dev).
- **Shared Domain Contract**: `/shared/domain.ts` defines canonical TypeScript models shared across backend services, validation schemas, and frontend views.
- **Persistence**: Atomic JSON document store (`.data/store.json`, schema v2) with automated pre-migration backups (`.data/backups/`) and private uploaded media storage (`.data/uploads/<workspaceId>/`).

## 2. Backend Module Layout
- `server/auth/crypto.ts`: AES-256-GCM authenticated encryption/decryption for OAuth token bundles (`TOKEN_ENCRYPTION_KEY`) and SHA-256 token hashing.
- `server/auth/security.ts`: Scrypt password hashing, HMAC-SHA256 signed media URLs, CSRF token generation/comparison, HttpOnly cookie helpers.
- `server/auth/rbac.ts`: 5-role workspace RBAC (`OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`) and default-deny write enforcement.
- `server/middleware/security.ts`: Security HTTP headers, sliding-window rate limits, request-ID logging, CSRF origin/token checks.
- `server/store/migration.ts`: Idempotent v1→v2 schema migration, backup writer, and malformed record quarantine.
- `server/store/repository.ts`: Thread-safe atomic file persistence, workspace isolation helpers, usage quota calculation, backup/restore, and deterministic DEMO sandbox seeding.
- `server/services/aiBoundary.ts`: Strict AI provider boundary (`NOT_CONFIGURED` by default, workspace kill switch, zero unconfigured outbound calls).
- `server/services/socialCapabilities.ts`: Real-time capability matrix per platform (YouTube Shorts, Instagram Reels Professional, TikTok unaudited `SELF_ONLY` enforcement & `501` comment reply guard).
- `server/services/socialAdapters.ts`: Official OAuth 2.0 PKCE/state flows, encrypted token persistence, and per-platform publishing/analytics/comments adapters.
- `server/services/jobQueue.ts`: Durable async job queue with idempotency keys, exponential backoff retries, dead-letter queue, and restart recovery.
- `server/services/analyticsService.ts`: Dual raw + normalized cross-platform metrics, CSV/JSON `MANUAL_IMPORT` parser, and deterministic evidence-based intelligence engine.
- `server/routes/api.ts` & `server/routes/v22Routes.ts`: Versioned `/api/v1` endpoints with Zod validation (`server/validation/schemas.ts`).

## 3. Frontend Module Layout
- `src/context/AuthContext.tsx`: Cookie-backed session bootstrap (`GET /api/v1/auth/session`), workspace switching, RBAC role awareness, and CSRF header injection (`src/lib/api.ts`).
- `src/lib/i18n.ts`: EN/ID dictionary and `document.documentElement.lang` synchronization.
- `src/components/AppShell.tsx`: Persistent desktop sidebar + mobile bottom navigation bar, global search (`⌘K`), EN/ID language toggle, Dark/Light theme toggle, and DEMO banner isolation.
- Pages: `OverviewPage`, `ContentStudioPage`, `ProjectDetailPage`, `AssetsPage`, `PublishingPage`, `CalendarPage`, `AnalyticsPage`, `CommentsPage`, `IntelligencePage`, `ChannelIdentityPage`, `ConnectionsPage`, `SettingsPage`, `LoginPage`.
