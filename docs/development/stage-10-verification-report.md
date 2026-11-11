# Stage 10 verification report

Дата: 2026-11-11. Base commit: `d068ac99879cb11df03227951cb3625ab0dfa151`; Stage 10 changes are an uncommitted working tree at report time. Verdict: **NO-GO**.

## Enabled and disabled

- Code paths available but not production-enabled: backend foundation, Telegram webhook, DOCX/S3, compiler, archive/delivery and manual production.
- Intentionally disabled/blocked: pricing publication, bank payment, USDT, real NC execution, PlotterGateway production and hardware agent.
- Stage 9A simulator remains the only local-agent transport.

## Verification executed

| Gate                                                 | Result                                                                           |
| ---------------------------------------------------- | -------------------------------------------------------------------------------- |
| backend lint / format / build                        | PASS                                                                             |
| backend unit                                         | PASS: 33 suites, 110 tests                                                       |
| agent lint / build / simulator tests                 | PASS: 10 suites, 22 tests                                                        |
| Prisma format/generate                               | PASS; schema drift repaired without a new migration                              |
| production ENV validation                            | PASS with non-secret placeholder production configuration                        |
| ENV/example parity                                   | PASS in unit suite                                                               |
| targeted tracked-files/Git-history secret signatures | PASS                                                                             |
| `git diff --check`                                   | PASS; only line-ending warnings                                                  |
| `npm audit --omit=dev --offline`                     | PASS: 0 production advisories in local cache                                     |
| online `npm audit --omit=dev`                        | BLOCKED: registry DNS unavailable; approval retry unavailable                    |
| `npm ci` on supported runtime                        | BLOCKED: local host is Node 25, project requires Node 24.15; clean CI gate added |
| integration/e2e                                      | BLOCKED: `TEST_DATABASE_URL` absent, 6 integration and 3 e2e suites fail closed  |
| migrate deploy / clean and upgrade DB                | BLOCKED: PostgreSQL unavailable                                                  |

## External results

- Backup/restore: not executed; no Railway database. **Blocker**.
- Load/resource/failure recovery: not executed on production-like runtime. **Blocker**.
- Security: code review, unit file/authorization controls and targeted secret scan passed; real PostgreSQL IDOR/concurrency, S3 policy/recovery, online dependency audit and alert delivery remain. **Blocker**.
- Hardware pilot: not executed; no verified profile/transport/GRBL measurements. **Blocker**.
- Staging/production smoke: not executed. **Blocker**.

## Owner-provided Railway values still missing

`DATABASE_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_ID`, `TELEGRAM_WEBHOOK_URL`, `STORAGE_BUCKET`, `STORAGE_REGION`, optional `STORAGE_ENDPOINT`, optional static `STORAGE_ACCESS_KEY_ID` + `STORAGE_SECRET_ACCESS_KEY`, verified `LIBREOFFICE_PATH`, approved document/compiler/G-code/archive limits, `PAYMENT_CARD_NUMBER`, `PAYMENT_CARD_RECIPIENT`, `PAYMENT_RECEIPT_MAX_SIZE_BYTES`, `PAYMENT_RECEIPT_RETENTION_DAYS`, delivery TTL/reminder/policy and, only after hardware acceptance, `PLOTTER_GATEWAY_PUBLIC_URL`.

USDT variables beyond the public wallet are not implemented and must not be invented. `USDT_TRC20_WALLET` remains unused until an approved provider/settlement implementation exists.

## Local agent values still missing

`PLOTTER_AGENT_BACKEND_URL`, `PLOTTER_AGENT_DEVICE_CODE`, `PLOTTER_AGENT_CREDENTIAL`, `PLOTTER_AGENT_PROFILE_CHECKSUM`, `PLOTTER_AGENT_DATA_DIRECTORY`. Serial/TCP/COM/baud variables are not accepted by Stage 9A and are therefore not configuration yet.

## Automatically generated secrets/identifiers

`TELEGRAM_WEBHOOK_SECRET`, one-time enrollment token, long-lived agent credential, lease tokens, idempotency keys and public IDs. Values are never written to this report.

## Known risks and next acceptance actions

1. Run CI on Node 24.15 with isolated PostgreSQL; pass clean migration, integration/e2e and online production audit.
2. Deploy isolated staging with private S3 and LibreOffice/fonts; run storage reconciliation, load/failure and smoke suites.
3. Complete and record backup restore with RPO/RTO.
4. Approve pricing/payment/privacy/retention decisions and keep unavailable features disabled until then.
5. Complete stages 9B–9E and hardware acceptance before enabling gateway or physical motion.
6. Configure/test continuous alerts and owner notification route.

Runbooks: [Railway deployment](../deployment/railway-deployment.md), [rollback](../deployment/rollback.md), [incident response](../operations/incident-response.md), [backup/restore](../operations/backup-and-restore.md), [security review](../security/security-review.md).
