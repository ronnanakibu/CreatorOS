# ADR-005: Optional AI Provider Boundary (Disabled in Initial Build)

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
Owner Directive #1 strictly forbids calling Gemini, Gemini 4 Neon, any other model API, or an AI Gateway during the first build. Even though `@google/genai` is present in the starter `package.json`, product code must not import or call it.

## Decision
1. Define a typed server-side `AIProviderBoundary` interface (`server/services/aiBoundary.ts`) representing future tasks (`generateIdeas`, `generateScript`, `generatePlatformMetadata`, etc.) with `status: "NOT_CONFIGURED"` and `enabled: false`.
2. Any attempt to invoke AI endpoints returns HTTP `503` with error code `AI_PROVIDER_NOT_CONFIGURED` and setup documentation pointers.
3. Zero AI SDK imports exist anywhere in `src/` or `server/`. No browser UI asks for API keys.

## Consequences
- Guarantees 0 outbound AI calls and 0 fabricated AI suggestions in the first release.
- Preserves a clean Phase 3 activation seam when the owner configures server-side secrets.
