# ADR-003: Manual-First Operating Modes & Deferred Async Jobs

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
The First Build Contract mandates a Manual-First operating baseline across four independent dimensions: Content Assistance (`MANUAL` / `AI_GATEWAY`), Media Intake (`MANUAL_UPLOAD`), Metadata Authoring (`MANUAL` / `AI_ASSISTED`), and Publishing Delivery (`MANUAL_UPLOAD` / `OFFICIAL_API`). No fake in-memory production scheduler is permitted (§5.3).

## Decision
- Persist explicit mode settings at workspace level with per-project/destination overrides.
- Store manual metadata and future AI suggestions in completely separate structures (`manual` vs `aiSuggestion`) so switching modes never overwrites manual edits.
- Defer Cloud Tasks / Cloud Scheduler durable job workers to Phase 5 when Official API publishing is enabled. Do not ship a fake `setTimeout` production scheduler.

## Consequences
- Zero data loss across mode switches.
- Honest representation of manual publishing vs deferred background API dispatch.
