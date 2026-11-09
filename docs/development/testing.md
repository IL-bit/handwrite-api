# Тестирование

## Команды

| Команда                    | Назначение                                                    |
| -------------------------- | ------------------------------------------------------------- |
| `npm test`                 | Unit-тесты конфигурации, ошибок, redaction, Users и Bot       |
| `npm run test:watch`       | Unit-тесты в watch mode                                       |
| `npm run test:cov`         | Unit-тесты с coverage report                                  |
| `npm run test:integration` | Prisma/PostgreSQL, user upsert и конкурентная идемпотентность |
| `npm run test:e2e`         | HTTP foundation и Telegram-сценарии с fake transport          |
| `npm run lint`             | ESLint для source и tests                                     |
| `npm run format:check`     | Проверка Prettier                                             |
| `npm run build`            | Production TypeScript build                                   |

Jest запускается через Node.js VM modules, потому что NestJS 12 и Prisma 7 используются как ESM.

## PostgreSQL tests

Integration и e2e требуют `TEST_DATABASE_URL`, указывающий только на выделенную тестовую PostgreSQL database. Test setup переносит его в `DATABASE_URL` и выполняет `prisma migrate deploy` перед suite. Команды не очищают database автоматически и не должны указывать на development или production данные.

PowerShell:

```powershell
$env:TEST_DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/handwrite_test?schema=public'
npm run test:integration
npm run test:e2e
```

Для проверки миграций с нуля следует использовать пустую выделенную database. Integration tests проверяют `SystemMetadata`, повторный user upsert, обновление username, admin role и конкурентную доставку одного `updateId`. E2E проверяет HTTP foundation и Telegram-команды/callback через fake transport без запросов к Telegram API. Созданные тестовые записи удаляются после suite. SQLite не используется.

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

Fake transport вызывает тот же `BotService`, который используется Telegraf-адаптером, и сохраняет ответы в памяти. Настоящий bot token в automated tests не используется. Тесты pricing, payments, файлов, очереди, compiler и archive добавляются только вместе с соответствующими бизнес-модулями. Hardware acceptance остаётся отдельным набором для будущего plotter/GRBL этапа.
