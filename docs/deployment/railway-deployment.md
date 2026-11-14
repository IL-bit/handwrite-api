# Railway deployment

## Contract

- Runtime: Node.js `24.15.0` from `.nvmrc`; one replica only while in-process workers and in-memory rate limits are used.
- Build: `npm ci && npm run prisma:generate && npm run build`.
- Pre-deploy: `npm run config:validate && npm run prisma:migrate:deploy`.
- Pre-deploy timeout: set an explicit value after measuring staging; never leave it unlimited.
- Start: `npm run start:prod`.
- Healthcheck: `/health/ready`; liveness for external monitoring: `/health/live`.
- Drain time: allow graceful shutdown; workers release only through their implemented shutdown hooks.

Railway runs pre-deploy after build with service variables; a non-zero result blocks deployment. Its deployment healthcheck is not continuous monitoring. See the official [pre-deploy](https://docs.railway.com/deployments/pre-deploy-command) and [healthcheck](https://docs.railway.com/deployments/healthchecks) behavior.

## First staging deployment

1. Create isolated staging service, PostgreSQL database, private bucket and staging bot. Configure polling or webhook transport before expecting readiness to become green.
2. Fill [owner-env-checklist.md](owner-env-checklist.md); keep payments, gateway and physical production disabled.
3. Run CI, take a database backup, deploy, and verify `/health/ready` returns `200` with database, migrations, storage, current bootstrap release, Standard catalog, Telegram transport, LibreOffice and mandatory workers `up`. Handwriting health is required only when that capability is enabled.
4. Confirm `soffice --version`, fonts, DOCX golden page count, S3 upload/read/delete and `npm run storage:reconcile`.
5. Register Telegram webhook separately with `secret_token`; verify `getWebhookInfo` without printing the token.
6. Execute the release smoke checklist. Record commit, migration list, timings and reviewer.

## Production

Promote the same verified commit. Keep one replica and enable features in order: Telegram intake, approved pricing, approved bank payment, compiler, manual production, then agent only after hardware acceptance. Railway must inject `PORT`; the app listens on `0.0.0.0`. Do not attach an ephemeral filesystem as object storage.

If readiness fails, inspect structured logs and dependency status. Do not bypass `/health/ready` with liveness. Roll back through [rollback.md](rollback.md).
