# ADR-001: Application Scaffold & Full-Stack Runtime

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
The Google AI Studio Build scaffold provides React 19, Vite 8, TypeScript 7, Tailwind CSS 4 (`@tailwindcss/vite`), Express 4.21, and `tsx`. The Master System Instructions (§5.1) direct us to preserve the existing supported scaffold rather than forcing Next.js, NestJS, or external SQL databases.

## Decision
Use a modular monolith served by a single Express + Vite entry point (`server.ts`) running on port 3000 (`tsx server.ts` in dev, Express serving built `dist/` in production). Mount `react-router-dom` for client routing across all required paths (`/login`, `/onboarding`, `/overview`, `/content`, `/content/:projectId`, `/calendar`, `/publishing`, `/analytics`, `/comments`, `/intelligence`, `/assets`, `/settings/*`).

## Consequences
- Preserves 100% compatibility with Google AI Studio Build and Cloud Run single-container deployment.
- Cleanly separates server-side API, auth, validation, private storage, and export packaging from browser code.
