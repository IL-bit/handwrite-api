# Тестирование

## Команды

| Команда                    | Назначение                                                           |
| -------------------------- | -------------------------------------------------------------------- |
| `npm test`                 | Unit-тесты конфигурации, Orders, DOCX, storage, Users, Bot и Pricing |
| `npm run test:watch`       | Unit-тесты в watch mode                                              |
| `npm run test:cov`         | Unit-тесты с coverage report                                         |
| `npm run test:integration` | Prisma/PostgreSQL, user upsert и конкурентная идемпотентность        |
| `npm run test:e2e`         | HTTP foundation и Telegram-сценарии с fake transport                 |
| `npm run lint`             | ESLint для source и tests                                            |
| `npm run format:check`     | Проверка Prettier                                                    |
| `npm run build`            | Production TypeScript build                                          |

Jest запускается через Node.js VM modules, потому что NestJS 12 и Prisma 7 используются как ESM.

## PostgreSQL tests

Integration и e2e требуют `TEST_DATABASE_URL`, указывающий только на выделенную тестовую PostgreSQL database. Test setup переносит его в `DATABASE_URL` и выполняет `prisma migrate deploy` перед suite. Команды не очищают database автоматически и не должны указывать на development или production данные.

PowerShell:

```powershell
$env:TEST_DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/handwrite_test?schema=public'
npm run test:integration
npm run test:e2e
```

Для проверки миграций с нуля следует использовать пустую выделенную database. Integration tests проверяют `SystemMetadata`, user upsert, Telegram idempotency, один активный draft при конкуренции, ownership и запрет изменения отменённого заказа. E2E проверяет HTTP foundation и Telegram-команды/callback через fake transport без запросов к Telegram API. Созданные тестовые записи удаляются после suite. SQLite не используется.

Unit DOCX fixtures генерируются во временном каталоге и покрывают минимальный OOXML, отсутствие обязательных parts и запрещённый DTD. Structural analyzer проверяется на A3, formatting, table, image и page break. Реальные golden DOCX/page count требуют зафиксированного LibreOffice/font image и выполняются после подготовки renderer environment.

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
git diff --check
```

Перед merge также проверяются отсутствие `.env`, `dist`, `coverage`, `.jest-cache` и generated Prisma Client в Git.

Fake transport вызывает тот же `BotService`, который используется Telegraf-адаптером, и сохраняет ответы в памяти. Настоящий bot token и production bucket в automated tests не используются. Pricing admin-команды используют draft/checksum confirmation. Hardware acceptance остаётся отдельным набором для будущего plotter/GRBL этапа.

## Payments

Unit suite покрывает invoice/payment transitions, TRON hash format, Decimal rounding/freshness и PDF signature/structure/active-content limits. `payments.integration-spec.ts` на PostgreSQL запускает concurrent confirm двух attempts и проверяет ровно один `PAID`/outbox event.

Полные `confirm/expire` и `reject/confirm`, Telegram payment e2e и clean-database migration остаются обязательными до production и не считаются пройденными без `TEST_DATABASE_URL`. Настоящие реквизиты, provider API, Telegram и production bucket в тестах не используются.
