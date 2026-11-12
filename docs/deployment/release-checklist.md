# Release and go-live checklist

## Implementation matrix

| Module/feature             | Status                | Production enabled | Dependencies/artifacts/jobs     | Evidence and limitation                                        |
| -------------------------- | --------------------- | -----------------: | ------------------------------- | -------------------------------------------------------------- |
| Foundation/config/database | READY_WITH_LIMITATION |                 no | PostgreSQL, migrations          | unit/build pass; clean/upgrade DB external                     |
| Users/Telegram             | READY_WITH_LIMITATION |                 no | bot token, webhook, admin ID    | authorization tests pass; real webhook missing                 |
| Orders/DOCX/storage        | READY_WITH_LIMITATION |                 no | S3, LibreOffice, analysis jobs  | validators pass; real S3/renderer missing                      |
| Catalog/pricing            | BLOCKED               |                 no | versioned DB config             | business rules/categories incomplete                           |
| Bank payments              | DISABLED              |                 no | card details, receipt retention | concurrency needs PostgreSQL; owner policy missing             |
| USDT payments              | NOT_IMPLEMENTED       |                 no | provider/settlement policy      | disabled adapter only                                          |
| Compiler                   | READY_WITH_LIMITATION |                 no | approved asset/config, worker   | distinct release checksums; visual/hardware acceptance missing |
| NC/manual production       | BLOCKED               |                 no | verified plotter profile        | hardware acceptance missing                                    |
| Archive/delivery           | READY_WITH_LIMITATION |                 no | S3, workers, owner policy       | real streaming/concurrency missing                             |
| Plotter gateway            | DISABLED              |                 no | HTTPS URL, enrolled device      | simulator protocol only                                        |
| Local agent                | DISABLED              |                 no | protected credential, transport | simulator only; no serial/TCP adapter                          |
| Observability/recovery     | BLOCKED               |                 no | alerts, backup restore, staging | runbooks exist; drills not executed                            |

## Release gates

- [ ] Record version/commit, rollback target and migration list/checksums.
- [ ] `npm ci`, generate, lint, format, unit, integration, e2e and builds pass on Node 24/PostgreSQL.
- [ ] `npm audit --omit=dev`, `npm run security:secrets`, `git diff --check` pass.
- [ ] Clean migration and production-like upgrade migration pass.
- [ ] Backup restore and storage reconciliation drills pass.
- [ ] Railway staging readiness, LibreOffice/fonts and production smoke pass.
- [ ] Pricing/payment/privacy/retention owner decisions are signed.
- [ ] Alerts have thresholds, owner and tested notification route.
- [ ] Verified plotter profile, simulator recovery and hardware pilot pass.

## Current decision

`NO-GO`. External PostgreSQL tests, backup/restore, Railway/S3/LibreOffice, approved commercial/privacy rules, metrics/alerts and hardware acceptance are outstanding. Do not enable production feature flags until every applicable checkbox has evidence.
