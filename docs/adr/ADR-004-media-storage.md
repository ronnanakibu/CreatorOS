# ADR-004: Private Media Upload & Manual Publishing Handoff Export

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
Manual video upload into a private Asset Library is the primary initial media workflow (§7.8). Assets must never be exposed via raw public URLs, must undergo server-side MIME/size/path validation, and must remain unaltered (no unsolicited re-encoding). Manual publishing requires downloadable handoff packages (§7.12).

## Decision
1. Store uploaded files in private server directory `.data/storage/{workspaceId}/{assetId}` outside `public/` and `dist/`, validating paths with `path.resolve` + trailing `path.sep` confinement.
2. Validate file size, extension, declared MIME, and magic-byte header signatures on the server, computing a SHA-256 checksum on upload.
3. Issue short-lived, workspace-scoped HMAC download tokens for authorized `<video>`/`<img>` preview and file download—never exposing direct filesystem paths or public URLs.
4. Stream ZIP handoff packages via `archiver` containing the unmodified media asset, `metadata.txt`, `metadata.md`, `metadata.json`, and `README-CHECKLIST.txt`, alongside individual downloads and copy-to-clipboard buttons.

## Consequences
- Real video files upload, preview, download, and bundle into platform-ready ZIP packages offline without cloud storage credentials.
- Clean boundary to swap local file IO for Firebase Storage / GCS signed URLs when cloud storage is provisioned.
