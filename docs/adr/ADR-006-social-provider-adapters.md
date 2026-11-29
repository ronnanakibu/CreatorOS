# ADR-006: Future Social Platform Adapters & Capability Registry

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
Owner Directive #7 forbids social OAuth, YouTube Data/Analytics API, Meta/Instagram API, and TikTok Display/Content Posting API calls in this first build. Unsupported or unconfigured capabilities must be represented honestly.

## Decision
Implement a server-side `PlatformCapabilityRegistry` (`server/services/socialCapabilities.ts`) defining explicit capability matrices (`profileRead`, `videoPublish`, `scheduledPublish`, `publicDirectPost`, `draftOrInboxPublish`, `accountInsights`, `videoInsights`, `commentsRead`, `commentsReply`, `audienceDemographics`) for YouTube Shorts, Instagram Reels, and TikTok. All capabilities initialize to `not_configured` with required future OAuth scopes, app review/audit notes, and manual fallback guidance.

## Consequences
- Publishing Center can lock `OFFICIAL_API` per destination with exact prerequisite explanations while keeping `MANUAL_UPLOAD` 100% functional.
- Analytics and Comments routes show honest capability states rather than fake metrics or comments.
