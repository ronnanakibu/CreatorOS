# ADR-007: Persistent HttpOnly Sessions, CSRF Protection, and AES-256-GCM Token Vault

- **Status:** Accepted & Implemented (v2.2)
- **Date:** 2026-11-26

## Context
Creator OS v2.1 relied on in-memory bearer sessions that were cleared on server restart and stored no external OAuth credentials. Upgrading to v2.2 requires durable browser sessions across reloads/restarts, strict multi-role RBAC, CSRF protection for cookie-backed auth, and encrypted storage for official social platform OAuth tokens.

## Decision
1. **Durable Cookie Sessions**: Persist SHA-256 hashed session tokens in the v2 store (`sessions[]`), issuing `HttpOnly`, `SameSite=Lax` cookies (`creator_os_session`) alongside a double-submit CSRF cookie (`creator_os_csrf`). Provide `GET /api/v1/auth/session` for clean SPA boot and keep `GET /api/v1/auth/me` strictly `401` when unauthenticated.
2. **Default-Deny Workspace RBAC**: Enforce 5 workspace roles (`OWNER`, `ADMIN`, `EDITOR`, `ANALYST`, `VIEWER`) centrally in middleware (`server/auth/rbac.ts` and `server/routes/api.ts`) so `VIEWER` and `ANALYST` cannot mutate content, assets, or publishing state.
3. **AES-256-GCM Token Vault**: Encrypt all OAuth access and refresh tokens via `server/auth/crypto.ts` using random 12-byte IVs and authenticated tags derived from `TOKEN_ENCRYPTION_KEY`. Store only encrypted envelopes in `oauthTokenVault[]`.

## Consequences
- Browser reloads and server restarts preserve active sessions cleanly while allowing per-session and global revocation.
- Raw OAuth tokens never appear on disk, in API responses, or in audit logs; tampered ciphertext fails closed.
- Production deployments must inject a stable `TOKEN_ENCRYPTION_KEY` and `SESSION_SECRET` via Secret Manager.
