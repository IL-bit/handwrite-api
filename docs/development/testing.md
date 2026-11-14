# Тестирование

## Команды

| Команда                     | Назначение                                                           |
| --------------------------- | -------------------------------------------------------------------- |
| `npm test`                  | Unit-тесты конфигурации, Orders, DOCX, storage, Users, Bot и Pricing |
| `npm run test:watch`        | Unit-тесты в watch mode                                              |
| `npm run test:cov`          | Unit-тесты с coverage report                                         |
| `npm run test:integration`  | Prisma/PostgreSQL, user upsert и конкурентная идемпотентность        |
| `npm run test:e2e`          | HTTP foundation и Telegram-сценарии с fake transport                 |
| `npm run lint`              | ESLint для source и tests                                            |
| `npm run format:check`      | Проверка Prettier                                                    |
| `npm run build`             | Production TypeScript build                                          |
| `npm run agent:test`        | Simulator, protocol, journal and agent safety                        |
| `npm run agent:build`       | Local agent TypeScript build                                         |
| `npm run security:secrets`  | Targeted secret signatures in tracked files and Git history          |
| `npm run storage:reconcile` | Dry-run DB/object inventory, size and SHA-256 reconciliation         |

Jest запускается через Node.js VM modules, потому что NestJS 12 и Prisma 7 используются как ESM.

## PostgreSQL tests

Integration и e2e требуют `TEST_DATABASE_URL`, указывающий на отдельную disposable PostgreSQL database. По умолчанию test setup fail-closed принимает только локальную database `handwrite_test` на `127.0.0.1`, `localhost` или `::1`, затем переносит URL в `DATABASE_URL` и выполняет `prisma migrate deploy` перед suite. Команды не очищают database целиком, но создают и удаляют тестовые записи.

PowerShell:

```powershell
$env:TEST_DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/handwrite_test?schema=public'
npm run test:integration
npm run test:e2e
```

Удалённая test database разрешается только явным двойным allowlist точного host и database name. Нельзя указывать shared, staging или production database:

```powershell
$env:TEST_DATABASE_URL='postgresql://USER:PASSWORD@test-db.example.com:5432/test_database?sslmode=verify-full'
$env:ALLOW_REMOTE_TEST_DATABASE='true'
$env:TEST_DATABASE_ALLOWED_HOSTS='test-db.example.com'
$env:TEST_DATABASE_ALLOWED_NAMES='test_database'
npm run test:integration
npm run test:e2e
```

Реквизиты задаются только в окружении процесса и не сохраняются в `.env`, shell scripts или Git. Для provider-specific TLS следует использовать выданную провайдером trust configuration; отключать шифрование нельзя.

Для проверки миграций с нуля следует использовать пустую выделенную database. Integration tests проверяют `SystemMetadata`, user upsert, Telegram idempotency, один активный draft при конкуренции, ownership и запрет изменения отменённого заказа. E2E проверяет HTTP foundation и Telegram-команды/callback через fake transport без запросов к Telegram API. Созданные тестовые записи удаляются после suite. SQLite не используется.

Unit DOCX fixtures генерируются во временном каталоге и покрывают минимальный OOXML, отсутствие обязательных parts и запрещённый DTD. Structural analyzer проверяется на A3, formatting, table, image и page break. Реальные golden DOCX/page count требуют зафиксированного LibreOffice/font image и выполняются после подготовки renderer environment.

Compiler unit suite использует in-memory validated OOXML parts и фиксированный polyline asset. Она проверяет normalization, heading/format categories, explicit page break, A4 bounds, deterministic vectorization, missing glyph/unsupported table, optimizer geometry/draw-distance invariants, toolpath state machine и SVG escaping/security. PostgreSQL compilation lease/idempotency, storage publication/cleanup и full worker e2e требуют `TEST_DATABASE_URL` и отдельного integration fixture.

Production unit suite проверяет profile cross-field validation/checksum, rotation `0/90/180/270`, inclusive workspace и forbidden-segment rejection, deterministic golden GRBL lines, parser allowlist, rejection `$`/arcs/exponent notation, round-trip draw geometry, final pen-up, queue aging/stability и state machines. `production.integration-spec.ts` на PostgreSQL проверяет concurrent initial job idempotency и DB trigger неизменяемости verified profile.

`production.e2e-spec.ts` проверяет, что оплаченный заказ появляется в объяснимой Telegram admin queue, а клиент не получает production data.

`pricing.service.spec.ts` использует только явно названные `TEST_*` rules и покрывает Decimal base price, drawing allowance, фактически присутствующие tool categories, handwriting/media, границы скидок, minimum order, округление, determinism, immutability и monotonic base amount. PostgreSQL migration/concurrency проверки publish и quote acceptance должны выполняться на чистой выделенной database; без неё этап 4 не считается полностью проверенным.

Без `TEST_DATABASE_URL` DB-dependent suites намеренно завершаются ошибкой с понятным сообщением, поэтому их нельзя принять за успешно пропущенные.

## Обязательная проверка

```text
npm run lint
npm run format:check
npm test
npm run test:integration
npm run test:e2e
npm run build
npm run prisma:generate
npm run prisma:migrate:deploy
npm audit --omit=dev
npm run agent:lint
npm run agent:test
npm run agent:build
npm run security:secrets
git diff --check
```

Перед merge также проверяются отсутствие `.env`, `dist`, `coverage`, `.jest-cache` и generated Prisma Client в Git.

Fake transport вызывает тот же `BotService`, который используется Telegraf-адаптером, и сохраняет ответы в памяти. Настоящий bot token и production bucket в automated tests не используются. Pricing admin-команды используют draft/checksum confirmation. Hardware acceptance выполняется по `docs/operations/hardware-acceptance-report.md`; без заполненного отчёта software tests не разрешают считать NC production-ready.

## Payments

Unit suite покрывает invoice/payment transitions, TRON hash format, Decimal rounding/freshness и PDF signature/structure/active-content limits. `payments.integration-spec.ts` на PostgreSQL запускает concurrent confirm двух attempts и проверяет ровно один `PAID`/outbox event.

Полные `confirm/expire` и `reject/confirm`, Telegram payment e2e и clean-database migration остаются обязательными до production и не считаются пройденными без `TEST_DATABASE_URL`. Настоящие реквизиты, provider API, Telegram и production bucket в тестах не используются.

## Compiler

Целевой unit suite запускается вместе с `npm test`. Перед production обязательны clean-database migration, два конкурентных worker-а, restart/late worker, artifact cleanup, private S3 contract и повторная компиляция одного input в двух чистых запусках. Benchmark фиксирует normalization/layout/vector/optimization/preview time, strokes/points throughput, peak memory и artifact sizes; без утверждённого representative DOCX его результаты не считаются production limits.

## Production

Перед merge отдельно запускаются golden G-code и workspace suites вместе с `npm test`, PostgreSQL production integration через `TEST_DATABASE_URL`, clean migration и storage checksum flow. Физические corner/Z/feed/tool-change/abort тесты выполняются оператором на расходном листе; measured values, profile checksum, NC checksum, reviewer и timestamp сохраняются в acceptance report.

## Archive и Delivery

Unit suite проверяет canonical manifest round-trip, deterministic ZIP listing/bytes, standard-library extraction, Zip Slip/case collision, Markdown escaping, отсутствие receipt/storage/payment identifiers, source checksum mismatch, size/entry limits и retention fake clock. Delivery suite проверяет terminal state transitions; application/integration coverage должна дополнительно запускаться на выделенном PostgreSQL для proposal/download/confirmation races.

Перед production обязательны clean migration, два archive workers, active-download/delete race, missing-object delete, regeneration, proposal accept/reschedule race, late reminder и единственный `ORDER_COMPLETED`. Реальный private S3 contract должен подтвердить streaming upload/delete semantics. Без `TEST_DATABASE_URL` PostgreSQL concurrency/e2e не считаются пройденными.

## Plotter gateway 9A

`npm run agent:test` покрывает fragmented GRBL responses, lost acknowledgement without resend, alarm stop, final Idle, independent NC allowlist/workspace validation и journal restart/corruption. `agent:build`/`agent:lint` проверяют deployable process. PostgreSQL enrollment/claim/fencing/event concurrency и real HTTP contract требуют `TEST_DATABASE_URL`; hardware suites 9B–9E simulator не заменяет.
