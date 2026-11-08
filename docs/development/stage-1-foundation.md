# Этап 1 — базовая инфраструктура NestJS backend

## Роль

Ты работаешь как Senior/Staff Backend Engineer. Реализуй только базовую инфраструктуру проекта HandWrite. Не начинай Telegram Bot, пользователей, заказы, тарифы, платежи, обработку DOCX, очередь производства, CompilerModule и PlotterGatewayModule.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/decisions/ADR-001-modular-monolith.md`;
- `docs/decisions/ADR-002-database.md`;
- `docs/decisions/ADR-004-background-jobs.md`;
- `docs/development/environment.md`;
- текущее состояние репозитория и незакоммиченные изменения.

Не восстанавливай и не перезаписывай пользовательские изменения без явного разрешения.

## Цель

Создать минимальное, безопасное и проверяемое NestJS-приложение, готовое для последующей реализации бизнес-модулей:

- TypeScript и NestJS;
- PostgreSQL и Prisma ORM;
- типизированная и валидируемая конфигурация;
- структурированные безопасные логи;
- единый формат ошибок;
- health endpoint;
- первая минимальная миграция;
- unit, integration и e2e инфраструктура;
- инструкции локального запуска и Railway deployment.

## Технические ограничения

- Использовать Node.js 24 LTS. Не фиксировать Node.js 25 как production runtime: Prisma рекомендует поддерживаемые LTS-релизы.
- Использовать актуальные стабильные версии NestJS, Prisma и зависимостей, совместимые с Node.js 24.
- Зафиксировать версии через `package-lock.json`.
- Не добавлять Docker, Redis, BullMQ, Swagger, authentication, event bus или сторонний cloud service.
- Не создавать пустые бизнес-модули и директории «на будущее».
- Не создавать универсальный repository layer поверх Prisma.
- Не добавлять `@nestjs/event-emitter` и PostgreSQL jobs, пока нет первой реальной фоновой задачи.
- Не хранить секреты в коде, тестовых fixtures, логах или документации.

## Требуемые зависимости

Выбери минимальный совместимый набор:

- NestJS core: `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`;
- конфигурация: `@nestjs/config`;
- внешние DTO: `class-validator`, `class-transformer`;
- Prisma: текущие стабильные `prisma` и `@prisma/client`, а также официальный PostgreSQL adapter, если он требуется выбранной версией Prisma;
- PostgreSQL driver, требуемый Prisma adapter;
- logging: `nestjs-pino` и `pino-http`/`pino` в минимально необходимом составе;
- env loading/validation: один понятный механизм; не подключать одновременно несколько валидаторов без причины;
- tests: Jest/Supertest через стандартный NestJS toolchain.

Перед установкой проверь актуальные официальные требования. Не копируй устаревшую конфигурацию Prisma 6 в Prisma 7 и наоборот.

## Структура

Создавай только реально используемые файлы. Ожидаемая минимальная структура:

```text
prisma/
  schema.prisma
  migrations/

src/
  main.ts
  app.module.ts

  config/
    app.config.ts
    env.validation.ts

  database/
    database.module.ts
    prisma.service.ts

  health/
    health.controller.ts
    health.module.ts

  common/
    errors/
      global-exception.filter.ts

test/
  app.e2e-spec.ts
  jest-e2e.json

.env.example
.gitignore
package.json
package-lock.json
prisma.config.ts
tsconfig.json
tsconfig.build.json
nest-cli.json
```

Имена можно скорректировать под актуальный NestJS/Prisma API. Не создавай папку, если в ней нет используемого файла.

## 1. Bootstrap приложения

Настрой `main.ts`:

- `ConfigModule` загружается глобально;
- глобальный `ValidationPipe` использует `transform: true`, `whitelist: true`, `forbidNonWhitelisted: true`;
- отключено раскрытие внутренних stack trace клиенту в production;
- установлен разумный лимит JSON/urlencoded body;
- CORS не должен быть открыт для всех автоматически: для текущего Telegram-only backend он либо выключен, либо явно конфигурируется;
- используется graceful shutdown;
- порт и host берутся из валидированной конфигурации;
- startup log не содержит секретов и полный `DATABASE_URL`.

Не включай глобальный prefix без реальной необходимости. Если выберешь `/api`, зафиксируй решение в документации и тестах.

## 2. Конфигурация

Создай типизированную конфигурацию минимум для:

```env
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE?schema=public
LOG_LEVEL=info
```

Требования:

- отсутствие `DATABASE_URL` или неверный `PORT` останавливает запуск с понятной ошибкой;
- неизвестные значения `NODE_ENV` и `LOG_LEVEL` отклоняются;
- конфигурация парсится один раз;
- бизнес-цены и будущие параметры плоттера не добавляются на этом этапе;
- `.env.example` содержит только безопасные placeholders;
- `.env` игнорируется Git.

## 3. Логирование

Настрой Pino:

- JSON-логи в production;
- человекочитаемый transport допустим только в development и только если не усложняет зависимости;
- request ID/correlation ID возвращается в response header;
- redact минимум для `authorization`, `cookie`, `set-cookie`, Telegram token, password, access/refresh token, `DATABASE_URL` и request body полей с секретами;
- health checks можно логировать на пониженном уровне или исключить из шумных access logs;
- Prisma query logging с параметрами выключен в production.

Не логируй целиком request/response body.

## 4. Ошибки

Создай глобальный exception filter с единым публичным форматом:

```json
{
  "statusCode": 400,
  "code": "VALIDATION_ERROR",
  "message": "Request validation failed",
  "details": [],
  "path": "/example",
  "timestamp": "2026-11-08T00:00:00.000Z",
  "requestId": "..."
}
```

Требования:

- ожидаемые `HttpException` сохраняют корректный HTTP status;
- ошибки DTO имеют предсказуемый `VALIDATION_ERROR` и безопасные details;
- неизвестные ошибки возвращают `500`, нейтральное сообщение и не содержат stack/SQL/internal message;
- полная неизвестная ошибка логируется сервером с request ID, но проходит redaction;
- формат ошибки покрыт e2e тестами.

Не создавай сложную иерархию custom exceptions на этом этапе.

## 5. Prisma и PostgreSQL

Используй актуальную конфигурацию выбранной major-версии Prisma.

Минимальная схема должна подтверждать работу миграций, но не дублировать будущую бизнес-схему. Допустима одна техническая модель:

```text
SystemMetadata
- key: unique string
- value: JSON
- createdAt
- updatedAt
```

Если техническая таблица не нужна для проверки работоспособности, допустима пустая первая миграция с PostgreSQL extension/настройками только при реальной необходимости. Не переносить весь предварительный schema sketch из документации в миграцию этапа 1.

`PrismaService` должен:

- иметь единственный lifecycle подключения;
- поддерживать graceful shutdown стандартным способом текущей версии Prisma/NestJS;
- не содержать бизнес-запросов;
- не логировать query parameters и секреты.

Все изменения схемы — только через migrations. `prisma db push` не использовать как основной workflow.

## 6. Health endpoint

Добавь `GET /health`:

- `200` при работающем приложении и доступной БД;
- `503` при недоступной БД;
- ответ содержит только безопасные поля, например `status`, `timestamp`, `database`;
- не раскрывает host, database name, credentials, версии ОС или stack trace.

Отдельную зависимость `@nestjs/terminus` добавляй только если она действительно упрощает реализацию. Для одной проверки БД достаточно маленького controller/service.

## 7. Скрипты

В `package.json` должны быть рабочие команды:

```text
npm run build
npm run start:dev
npm run start:prod
npm run lint
npm run format:check
npm test
npm run test:watch
npm run test:cov
npm run test:e2e
npm run prisma:generate
npm run prisma:migrate:dev
npm run prisma:migrate:deploy
```

Не добавляй скрипт, который не запускается или требует неописанную зависимость.

## 8. Тесты

### Unit

- валидная конфигурация корректно парсится;
- отсутствующая/неверная обязательная переменная отклоняется;
- exception filter не раскрывает внутреннюю ошибку;
- redaction покрывает секретные поля, если это можно проверить без хрупкой привязки к Pino internals.

### Integration

- Prisma подключается к тестовой PostgreSQL;
- миграции применяются на чистую БД;
- простой read/write технической модели работает, если модель создана.

Не использовать SQLite вместо PostgreSQL: он не проверяет реальные ограничения и поведение выбранной БД.

### E2E

- `GET /health` возвращает `200` при доступной БД;
- неизвестный маршрут возвращает единый безопасный `404`;
- некорректный запрос возвращает единый validation response;
- production-mode `500` не содержит stack/internal message.

Тесты должны завершаться без открытых handles.

## 9. Документация

Обнови:

- `docs/development/environment.md` — фактические переменные и запуск;
- `docs/development/testing.md` — реальные команды и требования к test DB;
- `docs/development/implementation-status.md` — этап 1 после успешной проверки;
- при отклонении от ADR создай новый ADR, не переписывай историю решения молча.

Добавь короткий корневой `README.md` только если его удаление не является незавершённым пользовательским изменением. Если tracked `README.md` уже удалён до начала работы, не восстанавливай его без подтверждения владельца.

## Проверка перед завершением

Выполни минимум:

```text
npm run lint
npm run format:check
npm test
npm run test:e2e
npm run build
npm audit --omit=dev
```

Integration/e2e проверки, требующие PostgreSQL, нельзя объявлять успешными без реально доступной тестовой БД. Если БД отсутствует, чётко укажи, какие проверки не запущены и почему.

Проверь также:

- `git diff --check`;
- отсутствие секретов в tracked files;
- отсутствие `.env`, `dist`, coverage и generated Prisma artifacts в Git;
- отсутствие случайного изменения архитектурных документов и пользовательских файлов.

## Критерии завершения

Этап считается завершённым, только если:

1. Приложение собирается и запускается на Node.js 24 LTS.
2. Конфигурация валидируется до запуска NestJS.
3. PostgreSQL/Prisma подключены через воспроизводимую migration workflow.
4. `/health` корректно различает доступную и недоступную БД.
5. Ошибки имеют единый формат и не раскрывают internals.
6. Логи структурированы и скрывают секреты.
7. Lint, format check, unit, e2e и build проходят; DB-dependent проверки либо проходят, либо явно зафиксированы как непроверенные из-за отсутствия БД.
8. Документация соответствует фактической реализации.
9. Бизнес-модули следующих этапов не созданы.
10. В репозитории нет настоящих секретов и лишних зависимостей.

## Формат итогового отчёта

После реализации сообщи только:

- что создано;
- какие файлы и зависимости затронуты;
- какие команды проверки прошли;
- что не удалось проверить;
- какие решения владельца нужны перед этапом 2.

После этого остановись и не начинай этап 2 без явного разрешения.

## Официальные источники

- [NestJS documentation](https://docs.nestjs.com/)
- [Prisma system requirements](https://www.prisma.io/docs/orm/reference/system-requirements)
- [Prisma configuration reference](https://www.prisma.io/docs/orm/reference/prisma-config-reference)
