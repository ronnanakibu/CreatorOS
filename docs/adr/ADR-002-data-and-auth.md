# ADR-002: Authentication, Workspace Isolation & Data Persistence

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
No Firebase project (`firebase-applet-config.json`) is provisioned in the initial AI Studio scaffold. Per §5.4 and §7.1, the system must never fabricate Firebase credentials, yet must provide real authentication, server-side workspace isolation, RBAC (`OWNER`, `MEMBER`), durable persistence, and isolated Demo mode in the initial build.

## Decision
1. Define a workspace-scoped `CreatorRepository` interface aligned to Firestore's collection hierarchy (`users`, `workspaces`, `members`, `channels`, `ideas`, `projects`, `researchSources`, `claims`, `scriptVersions`, `storyboardScenes`, `assets`, `platformVariants`, `publishJobs`, `auditEvents`).
2. Implement an atomic durable server-side JSON store (`.data/store.json` with serialized write queue + temp-file rename) as the active initial adapter, plus an isolated seeded Demo workspace (`ws_demo_creator_os`).
3. Implement server-side authentication using `crypto.scrypt` password hashing and HMAC-SHA256 signed Bearer session tokens (`process.env.SESSION_SECRET` or ephemeral `crypto.randomBytes(32)`), kept strictly in React memory.
4. Enforce workspace membership checks on every `/api/v1/workspaces/:workspaceId/*` route on the server.

## Consequences
- Full persistence across page reloads/re-logins and strict tenant isolation work immediately without external credentials.
- Migrating to Firebase Auth + Cloud Firestore later requires only swapping the auth middleware and repository adapter while keeping all domain services and UI intact.
