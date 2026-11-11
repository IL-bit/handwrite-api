# Rollback

1. Stop the rollout and disable only the affected feature flag or worker where possible. Preserve all financial, production, assignment and audit rows.
2. Check whether the previous application commit is compatible with every already-applied migration. If not, forward-fix; do not downgrade schema destructively.
3. Redeploy the recorded rollback commit, keep migrations out of the rollback command, and verify `/health/ready`, queue state and webhook.
4. For Telegram incidents, disable webhook or `TELEGRAM_ENABLED`; for agent incidents disable `PLOTTER_GATEWAY_ENABLED` and return to the manual Stage 7 procedure.
5. Use database restore only for confirmed data loss/corruption, into a new database first. Cut over only after verification and owner approval.
6. Reconcile stuck leases/jobs and unknown physical outcomes; never automatically resume or delete history.

Forbidden in production: `git reset --hard`, `prisma migrate reset`, `prisma db push --force-reset`, broad S3 deletion, rewriting paid invoices or reusing a physical assignment after an unknown result.
