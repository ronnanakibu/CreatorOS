# Creator OS — Personal Production Deployment Checklist v2.4

This checklist is for the private, single-owner, single-instance deployment described in `CreatorOS_Personal_Production_Remediation_Prompt_v2.4.md`.

It assumes the implementation agent has created and tested the actual production Dockerfile, Compose file, bootstrap command, health routes, backup command, and restore command. **Do not copy guessed commands from this checklist if the implementation produced different verified commands.** The final repository runbook is authoritative.

## 1. Hosting requirements

- [ ] One VPS/VM or hosting service with a durable mounted filesystem/volume.
- [ ] Exactly one running application instance and one application process while JSON persistence is used.
- [ ] Persistent volume mounted to the canonical `DATA_DIR`.
- [ ] Reverse proxy or private tunnel in front of the app.
- [ ] HTTPS enabled; no direct public HTTP access to the application port.
- [ ] Access restricted through VPN/private network or an identity-aware access proxy where practical.
- [ ] Host and volume backups are configured independently of the application container.

**Do not use ephemeral container storage as the only copy of the JSON store or media.** Do not deploy JSON mode behind autoscaling or multiple replicas.

## 2. Production secrets and configuration

- [ ] `NODE_ENV=production`.
- [ ] `APP_URL` is the exact public HTTPS origin.
- [ ] `PORT` matches the container/runtime configuration.
- [ ] `DATA_DIR` is set to the mounted persistent path.
- [ ] `SESSION_SECRET` is generated from a cryptographically secure random source and stored outside Git.
- [ ] Token encryption key is generated and stored securely if token encryption is enabled.
- [ ] `CORS_ALLOWED_ORIGINS` contains only exact required origins; leave empty for same-origin deployment where supported.
- [ ] Trusted proxy configuration matches the actual reverse proxy; do not trust arbitrary forwarded headers.
- [ ] Public registration is disabled after the first owner account is created.
- [ ] Production demo-login/guest access is disabled.
- [ ] AI is disabled by default; set a global kill switch until explicitly configured.
- [ ] Social OAuth credentials remain absent until the owner is ready to configure and test each provider.
- [ ] No real secret exists in `.env.example`, `.env.production.example`, Git history, client bundle, logs, or screenshots.

Example secret generation on a trusted host (store the results in the host's secret manager or protected environment file; do not commit them):

```bash
openssl rand -hex 32
```

## 3. Filesystem and permissions

- [ ] Persistent data directory exists before startup.
- [ ] Only the service account/container user can read/write the data directory.
- [ ] The application can create a temporary file, atomically rename it, and delete the probe file.
- [ ] The store, media, and backup paths resolve beneath the intended data root.
- [ ] The data root is not exposed by the static web server or reverse proxy.
- [ ] The backup target is not inside a directory that the application can accidentally overwrite during restore.

## 4. Initial owner bootstrap

- [ ] Use the documented one-time bootstrap CLI/command.
- [ ] Create one strong owner account; do not use a built-in default/demo password.
- [ ] Confirm the owner can log in and log out.
- [ ] Confirm direct public registration is rejected.
- [ ] Confirm demo login/guest-session shortcuts are unavailable in production.
- [ ] Remove bootstrap-only secrets/settings after successful creation, as documented.

## 5. Deployment and smoke tests

Use the exact command sequence in `docs/PERSONAL_PRODUCTION_DEPLOYMENT.md`.

- [ ] Build the image using the lockfile in frozen mode.
- [ ] Run the container as non-root.
- [ ] Confirm the app port is bound to loopback or a private interface, not publicly exposed.
- [ ] Confirm the health endpoint is healthy.
- [ ] Confirm the readiness endpoint validates the persistent data path, store, media path, and local worker.
- [ ] Log in as owner.
- [ ] Create a test idea/project and save script/storyboard/metadata.
- [ ] Upload a small supported media file.
- [ ] Verify media playback, seeking/range requests, and download.
- [ ] Export a manual handoff ZIP and verify the expected files are present.
- [ ] Verify zero-key mode: AI and social features show unconfigured/disabled, and no mock or false success is shown.
- [ ] Restart/replace the container while keeping the same volume; verify the test project and media remain accessible.
- [ ] Run the backup command and verify archive manifest/checksums.
- [ ] Restore into a clean staging directory and verify both JSON records and media.
- [ ] Confirm failed restore does not modify the live data directory.

## 6. Backup and recovery operations

- [ ] Take a backup before every release update or schema migration.
- [ ] Include both JSON store and all private media.
- [ ] Keep at least one recent local backup and one off-host/offsite copy.
- [ ] Restrict backup permissions; encrypt offsite copies if they contain private content or tokens.
- [ ] Test restore periodically in a separate directory/instance.
- [ ] Never delete the only known-good backup.
- [ ] Never use `docker compose down -v` or delete the persistent volume as a routine update step.

## 7. Update and rollback

- [ ] Review the changelog and migration notes before updating.
- [ ] Take and verify a backup.
- [ ] Pull/build the new image from the intended commit/tag.
- [ ] Deploy one container only, keeping the existing volume.
- [ ] Wait for readiness and run the smoke test.
- [ ] If readiness or data checks fail, stop the new container and roll back to the prior image while preserving the volume.
- [ ] Do not restore an old backup over current data unless the owner explicitly chooses that recovery point.

## 8. Go/no-go decision

Mark **GO** only when all mandatory security, persistence, media, container, restart, backup, and restore gates have real evidence. If Docker or the persistent-volume host test was not available, classify the app as a candidate rather than claiming full production readiness.
