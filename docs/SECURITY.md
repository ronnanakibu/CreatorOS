# Creator OS — Security Architecture & Controls (v2.3)

## 1. Authentication & Session Durability (`SEC-03`, `SEC-05`)
- **Password Hashing**: Async `crypto.scrypt` (`N=16384`, 16-byte random salt, 64-byte derived key, constant-time `crypto.timingSafeEqual`) so login/registration never blocks the Node event loop.
- **Durable Cookie Sessions**: Sessions persist in the store/PostgreSQL and are issued via `HttpOnly`, `SameSite=Lax`, `Path=/` (`Secure` in production) cookies (`creator_os_session`). Browser JS cannot read the session token.
- **Per-Session Double-Submit CSRF Protection (`SEC-03`)**: Every session stores a SHA-256 `csrfTokenHash` and sets a companion `creator_os_csrf` cookie. All cookie-authenticated state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) must supply a matching `X-CSRF-Token` header verified via constant-time comparison. Legacy `X-Requested-With` header bypasses are removed.

## 2. Strict 5-Role Workspace RBAC & Single-Use Invitations (`SEC-01`, `SEC-02`)
- **Roles**: `OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`.
- **Escalation & Last-Owner Protections (`server/auth/rbac.ts`)**:
  - Direct invitation or role promotion to `OWNER` is blocked (`400`/`403`).
  - `ADMIN` cannot modify or remove an `OWNER` or peer `ADMIN`.
  - No user can demote or remove themselves; the last `OWNER` cannot be removed or demoted.
  - Ownership changes require the explicit Owner-only `POST /api/v1/workspaces/:wsId/transfer-ownership` endpoint with exact workspace name confirmation.
- **Single-Use Hashed Invitations**: Invitations generate 32-byte cryptographic tokens (`inv_...`), store only SHA-256 hashes, never auto-attach on login, enforce exact recipient email matching on `POST /api/v1/invitations/accept`, and reject token replays (`409`).

## 3. Multi-Tenant Isolation, Backups & Workspace Deletion (`SEC-04`, `DATA-01`, `DATA-06`)
- Every workspace API endpoint verifies membership and filters all entity lookups (`projects`, `assets`, `variants`, `publishJobs`, `comments`, `analytics`, `backups`) by `workspaceId`.
- Backups (`server/store/workspaceBackup.ts`) are strictly tenant-scoped; cross-tenant restore attempts fail closed.
- Owner-confirmed workspace deletion (`DELETE /api/v1/workspaces/:wsId`) revokes upstream OAuth tokens where supported, purges all tenant collections (including audit, activity, and analytics tables), deletes private media files, and writes a `WorkspaceTombstone`.

## 4. Secret Encryption Keyring & Log Redaction (`SEC-07`, `SEC-08`, `SEC-09`)
- **Versioned AES-256-GCM Keyring (`server/auth/crypto.ts`)**: OAuth access/refresh tokens are encrypted at rest with versioned keys (`TOKEN_ENCRYPTION_KEYS` + `TOKEN_ENCRYPTION_ACTIVE_KEY_VERSION`) and support zero-downtime rotation via `reencryptSecretToken`. No plaintext tokens are stored on disk or returned to clients.
- **Fail-Closed Production Startup**: `validateProductionConfig()` refuses to start in `NODE_ENV=production` when `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEYS`, `APP_URL`, or explicit `ALLOWED_ORIGINS` are missing or weak.
- **Structured Log Redaction**: `redactUrlForLog` strips sensitive query params (`token`, `code`, `state`, `access_token`, `refresh_token`, `inviteToken`), and `logStructured` recursively redacts secret field names.
- **Strict OAuth `postMessage`**: OAuth callback popups post only to the exact application `targetOrigin` (never `'*'`), and `ConnectionsPage.tsx` verifies `event.origin === window.location.origin` and popup source identity.

## 5. Media Validation, Rate Limiting & AI Prompt Isolation (`MEDIA-01`, `SEC-06`, `INT-03`)
- **Server-Side Magic-Byte & Container Validation**: `validateUploadedFileAsync` inspects real file bytes (MP4/MOV container boxes, WebM EBML, PNG/JPEG/WebP, MP3/WAV, UTF-8 text without NUL bytes) with zero fallback to client `Content-Type` headers. Path traversal is blocked by `resolveSafeStoragePath`.
- **Distributed Rate Limiting & CORS**: Route-specific rate limiters use a pluggable `RateLimitStore` (`PostgresRateLimitStore` for multi-instance Cloud Run) and strict exact-origin CORS allowlists.
- **AI Prompt Boundary**: Disabled by default (`NOT_CONFIGURED`). When enabled server-side and opted into by a workspace owner, untrusted user content is wrapped inside `<UNTRUSTED_USER_CONTENT>` delimiters and responses are validated with Zod without overwriting manual metadata.
