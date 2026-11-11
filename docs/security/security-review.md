# Security review

Reviewed from current code on 2026-11-11. Result: **NO-GO** until external checks below pass.

## Implemented controls

- Global DTO whitelist with unknown fields rejected; bounded JSON/forms/uploads and DOCX ZIP/XML/PDF validation.
- Server-side Telegram admin, ownership and device scope checks; webhook secret uses timing-safe comparison.
- Private storage abstraction, immutable financial/production snapshots, unpredictable public IDs and durable idempotency.
- Production rejects memory storage and Telegram polling; agent rejects hardware/production mode.
- Structured logging with request IDs and redaction; bodies, signed URLs, locations and credentials are not intentionally logged.
- Security headers, CORS disabled, one trusted Railway proxy hop, webhook/agent/user rate limits.
- Strict NC allowlist/workspace validation; no remote shell, raw command or serial endpoint.
- Automated ENV parity and targeted current/history secret-signature scan.

## Outstanding evidence/findings

| Finding                                                              | Severity              | Disposition                                              |
| -------------------------------------------------------------------- | --------------------- | -------------------------------------------------------- |
| no real PostgreSQL IDOR/concurrency/e2e run in this environment      | high                  | block production                                         |
| no real S3 policy/contract/recovery test                             | high                  | block uploads/production                                 |
| no continuous metrics/alert delivery                                 | high                  | block go-live                                            |
| no approved OS-protected agent credential adapter/hardware transport | critical for hardware | gateway disabled                                         |
| pricing/payment/privacy decisions incomplete                         | critical for commerce | pricing/payments disabled                                |
| no hardware acceptance/pilot                                         | critical for motion   | NC execution blocked                                     |
| in-memory rate limits are per instance                               | medium                | one replica + Railway edge limit; revisit before scaling |
| targeted secret scan is not a full entropy scanner                   | medium                | add approved CI scanner before go-live                   |

Run `npm audit --omit=dev`, `npm run security:secrets`, integration/e2e security suites and an independent dependency/license review for every release. Absence of audit findings is not proof of security.
