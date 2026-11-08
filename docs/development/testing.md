# Тестирование

## Команды

| Команда                    | Назначение                                                          |
| -------------------------- | ------------------------------------------------------------------- |
| `npm test`                 | Unit-тесты конфигурации, фильтра ошибок, redaction и health failure |
| `npm run test:watch`       | Unit-тесты в watch mode                                             |
| `npm run test:cov`         | Unit-тесты с coverage report                                        |
| `npm run test:integration` | Prisma/PostgreSQL migration и read/write test                       |
| `npm run test:e2e`         | HTTP health, 404, validation и безопасный 500                       |
| `npm run lint`             | ESLint для source и tests                                           |
| `npm run format:check`     | Проверка Prettier                                                   |
| `npm run build`            | Production TypeScript build                                         |

Jest запускается через Node.js VM modules, потому что NestJS 12 и Prisma 7 используются как ESM.

## PostgreSQL tests

Integration и e2e требуют `TEST_DATABASE_URL`, указывающий только на выделенную тестовую PostgreSQL database. Test setup переносит его в `DATABASE_URL` и выполняет `prisma migrate deploy` перед suite. Команды не очищают database автоматически и не должны указывать на development или production данные.

PowerShell:

```powershell
$env:TEST_DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/handwrite_test?schema=public'
npm run test:integration
npm run test:e2e
```

Для проверки миграций с нуля следует использовать пустую выделенную database. Integration test создаёт уникальную запись `SystemMetadata`, читает её и удаляет после проверки. E2E проверяет реальную доступность PostgreSQL через `/health`. SQLite не используется.

Без `TEST_DATABASE_URL` DB-dependent suites намеренно завершаются ошибкой с понятным сообщением, поэтому их нельзя принять за успешно пропущенные.

## Обязательная проверка этапа 1

```text
npm run lint
npm run format:check
npm test
npm run test:integration
npm run test:e2e
npm run build
npm audit --omit=dev
git diff --check
```

Перед merge также проверяются отсутствие `.env`, `dist`, `coverage`, `.jest-cache` и generated Prisma Client в Git.

## Следующие этапы

Тесты pricing, payments, файлов, очереди, compiler, archive и Telegram добавляются только вместе с соответствующими бизнес-модулями. Hardware acceptance остаётся отдельным набором для будущего plotter/GRBL этапа.
