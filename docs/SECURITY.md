# Creator OS — Security Architecture & Controls (v2.2)

## 1. Authentication & Session Durability
- **Password Storage**: Per-user random salt with Node.js `crypto.scryptSync` and constant-time comparison (`crypto.timingSafeEqual`). Passwords are never stored or returned in plaintext.
- **Persistent Sessions**: Server-side session records are stored in `.data/store.json` (using SHA-256 hashed session tokens) and delivered to the browser via `HttpOnly`, `SameSite=Lax` cookies (`creator_os_session`, `Secure` enabled automatically when `NODE_ENV=production` or HTTPS `APP_URL`).
- **Session Lifecycle**: Sessions survive full browser reloads and server restarts until expiration or explicit revocation (`POST /api/v1/auth/logout`, `POST /api/v1/auth/sessions/:id/revoke`, or `POST /api/v1/auth/sessions/revoke-all`).
- **Bootstrap Separation**: `GET /api/v1/auth/session` returns `{ authenticated: false }` (`200`) for clean browser boot without console 401 noise, while `GET /api/v1/auth/me` strictly returns `401` for unauthenticated API requests.

## 2. CSRF & Request Origin Protection
- Every authenticated browser session receives an accompanying readable CSRF cookie (`creator_os_csrf`) and token value.
- All state-changing HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`) on authenticated routes enforce double-submit CSRF token validation (`X-CSRF-Token` header matching the session/cookie CSRF secret) plus `Origin`/`Referer` host verification when present.

## 3. Workspace Isolation & 5-Role RBAC
- Every workspace API route verifies active workspace membership on the server (`req.workspaceMembership`). Cross-workspace resource access is blocked with `403`/`404`.
- **Roles** (`server/auth/rbac.ts`):
  - `OWNER`: Full workspace governance, billing/quotas, team role management, backups/restore, AI kill switch, OAuth connections, publishing, content CRUD.
  - `ADMIN`: Team management (except demoting/removing last `OWNER`), OAuth connections, publishing, analytics, content CRUD.
  - `EDITOR`: Content ideation, research, scripts, storyboards, asset upload, metadata editing, manual handoff, publishing execution. Blocked from team/security governance.
  - `ANALYST`: Read access across workspace + analytics CSV/JSON import and insight generation. Blocked from content/asset/publishing mutations.
  - `VIEWER`: Strictly read-only access across workspace. Default-deny workspace write guard blocks all mutations (`403 FORBIDDEN`).
- **DEMO Workspace Isolation**: Demo sessions are strictly scoped to the dedicated `ws_demo_creator_os` workspace with `DEMO` provenance labeling; live workspaces never inherit demo fixtures.

## 4. Secret Hygiene & Encrypted OAuth Token Vault
- **Server-Only Credentials**: Provider credentials (`YOUTUBE_CLIENT_ID/SECRET`, `META_APP_ID/SECRET`, `TIKTOK_CLIENT_KEY/SECRET`, optional `AI_PROVIDER_API_KEY`) are read exclusively on the server via `process.env` and never bundled into Vite client code or returned by API responses.
- **Encryption at Rest**: OAuth access tokens and refresh tokens are encrypted using **AES-256-GCM** (`server/auth/crypto.ts`) with random 12-byte IVs and authenticated tags keyed from `TOKEN_ENCRYPTION_KEY` (or a persisted server-side fallback key in local development, with production startup guidance requiring explicit env injection).
- **Tamper Detection**: Modifying ciphertext or auth tag causes decryption to throw and fail closed. Verified in automated test suite (`server/v22.production.test.ts`).
- **OAuth Anti-Replay**: Authorization flows generate single-use PKCE `code_verifier`/`code_challenge` and server-persisted `state` tokens that expire after 10 minutes and are burned on first callback consumption.

## 5. Private Media Storage & Upload Hardening
- Uploaded videos, thumbnails, and images are stored outside the public web root (`.data/uploads/<workspaceId>/`).
- Playback and download require short-lived HMAC-SHA256 signed URLs (`exp`, `sig`, `workspaceId`, `assetId`) verified via `timingSafeEqual`.
- Uploads validate MIME allowlists, file extensions, size limits, and workspace storage quotas before committing.

## 6. HTTP Security Headers, Rate Limiting & Validation
- Security headers applied globally: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `X-Frame-Options` (aligned with AI Studio iframe preview requirements), and `Content-Security-Policy` baseline.
- In-memory sliding-window rate limits protect auth endpoints (`login`/`register`), OAuth callbacks, and heavy write endpoints.
- All v2.2 request payloads are validated with strict Zod schemas (`server/validation/schemas.ts`) and reject unknown/malformed payloads with structured `400` error envelopes.

## 7. Dependency Audit
- Executed `bun audit --audit-level=high` across 311 packages on the v2.2 build: **0 high/critical vulnerabilities found**.
