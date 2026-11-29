# ADR-008: Durable Background Job Queue and Cloud Run Deployment Model

- **Status:** Accepted & Implemented (v2.2)
- **Date:** 2026-11-26

## Context
Official social publishing, analytics sync, and comment ingestion involve slow third-party APIs that can fail transiently, hit rate limits, or be interrupted by container restarts. A production candidate needs durable job tracking, idempotent execution, backoff retries, dead-letter visibility, and a clean Cloud Run container build.

## Decision
1. **Persisted Job Queue (`server/services/jobQueue.ts`)**: Store every async job (`PUBLISH_VIDEO`, `SYNC_ANALYTICS`, `SYNC_COMMENTS`, `REFRESH_OAUTH_TOKEN`) inside `backgroundJobs[]` with an `idempotencyKey`, attempt counter, `nextRunAt` backoff timestamp, and `DEAD_LETTER` terminal state after max attempts.
2. **Restart Recovery**: On server startup, any job left in `RUNNING` state from an unexpected crash is safely recovered back to `QUEUED` (or `DEAD_LETTER` if attempts exhausted) before processing resumes.
3. **Per-Platform Isolation**: Multi-platform publishing creates independent jobs per platform so a YouTube, Instagram, or TikTok failure never blocks sibling destinations or manual upload handoffs.
4. **Cloud Run Container (`Dockerfile`)**: Package the Express + compiled Vite static build into a single Node 22 container listening on `$PORT` with `/health` and `/api/v1/ready` endpoints.

## Consequences
- Zero external Redis/RabbitMQ broker dependency is required for single-instance or persistent-volume Cloud Run deployments, while the job contract cleanly mirrors a future Cloud Tasks / Pub/Sub worker if horizontal scaling is needed later.
- Failed jobs remain transparent to operators and can be retried safely without duplicating published posts.
