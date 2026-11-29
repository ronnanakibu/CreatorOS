# Creator OS Personal Production Package v2.4

This package changes the release target from SaaS/Cloud Run multi-instance to a **private single-owner, single-instance deployment**.

## Files

1. `CreatorOS_Personal_Production_Remediation_Prompt_v2.4.md` — paste this entire prompt into the coding agent that has the active Creator OS workspace open. It instructs the agent to fingerprint the source, fix critical security/data-integrity/deployment issues, add tests, build production packaging, and report only verified outcomes.
2. `CreatorOS_Personal_Production_Deployment_Checklist_v2.4.md` — operational checklist for the owner after remediation.

## How to use

1. Open the actual Creator OS project workspace in the coding agent.
2. Confirm the agent is operating on the source you intend to deploy. Do not replace the active workspace with GitHub `main` automatically.
3. Paste the complete remediation prompt.
4. Let the agent implement changes and execute tests in the active workspace.
5. Review `docs/PERSONAL_PRODUCTION_VERIFICATION.md` and the final readiness status before deploying.
6. Deploy only to a host with persistent storage, one application instance, HTTPS, and an access-control layer.

## Important source discrepancy

The independent 2026-11-29 v2.3 report audited a workspace without Git metadata. The public GitHub `main` branch was observed at `c73eb1510581ff25e5b542a310893f084ec84653`, a v2.2 initialization commit. These snapshots are not proven identical. The prompt explicitly makes source fingerprinting the first step to prevent accidentally overwriting newer v2.3 work with the older public branch.

## Scope

This package deliberately defers PostgreSQL, GCS, Cloud Tasks, Redis, Kubernetes, multiple replicas, billing, and SaaS onboarding. It does **not** defer security, data integrity, private media safety, reproducible builds, durable backups, or accurate feature state.
