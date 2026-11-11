# PostgreSQL backup and restore

Status: **not executed; go-live blocker**. A backup is not accepted until it has been restored into an isolated database and verified.

## Drill

1. Record source service, engine major version, commit/migration, reviewer, start time, intended RPO/RTO and access approver without copying credentials.
2. Create a Railway volume backup or PITR recovery point. Railway restore must create a new service/database; never overwrite the source.
3. Restore into an isolated test service with Telegram/workers/gateway disabled and a separate bucket/bot.
4. Point a temporary backend at the restored database, run `npm run prisma:migrate:deploy`, then verify `/health/ready` against a test storage provider.
5. Compare counts and sampled immutable checksums for users/orders/events, quotes/invoices/payments, jobs/outbox, compilations/production/artifacts, archives/deliveries and device/assignments. Do not export credential hashes into the report.
6. Run authorization and critical lifecycle read tests. Record actual RPO/RTO and discrepancies.
7. Delete the isolated restoration only after reviewer approval. Keep the drill report, not secrets or row contents.

For point-in-time recovery, Railway documents that restoration creates a new sibling service and cutover remains manual: [Railway PITR](https://docs.railway.com/volumes/point-in-time-recovery). Database cutover requires owner approval, a write freeze, updated `DATABASE_URL`, readiness verification and a rollback window. Never use reset or destructive migration commands.
