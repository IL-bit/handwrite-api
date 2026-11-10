# Статус реализации

Обновлено: 2026-11-09.

## Выполнено

- Архитектура modular monolith и границы будущих модулей.
- Базовое NestJS 12 ESM-приложение для Node.js 24 LTS.
- Однократная типизированная валидация конфигурации на старте.
- Структурированные Pino-логи, request ID и redaction секретов.
- Единый безопасный формат HTTP errors и глобальная DTO validation policy.
- Prisma 7 с PostgreSQL adapter, технической моделью `SystemMetadata` и первой миграцией.
- `GET /health` с безопасными ответами `200`/`503`.
- Unit, PostgreSQL integration и HTTP e2e test infrastructure.
- Локальные и Railway инструкции для запуска, миграций и проверки.
- `UsersModule`: безопасная нормализация и повторный upsert Telegram profile, роли `CLIENT`/`ADMIN`, блокировка и проверка configured admin ID.
- `BotModule`: `/start`, `/help`, `/cancel`, client/admin menu, callback acknowledgement, неизвестные действия и in-memory anti-spam limit.
- Durable идемпотентность Telegram updates со статусами `PROCESSING`/`PROCESSED`/`FAILED`, retry и lease для прерванной обработки.
- Development polling с graceful shutdown и production webhook с secret header без автоматической регистрации webhook.
- Unit, PostgreSQL integration и e2e с fake Telegram transport для этапа 2.
- `OrdersModule`: один активный draft, ownership/optimistic version, конфигурация, отмена, A3 consent и append-only audit.
- `StorageModule`: потоковый контракт, S3-compatible production adapter и memory fake.
- `DocumentProcessingModule`: bounded upload, SHA-256, OOXML/ZIP/XML validation, structural analysis, LibreOffice/PDF page count adapter и PostgreSQL-backed jobs/cleanup.
- Durable Telegram notification после commit результата analysis с lease и ограниченными retry.
- Telegram-сценарий draft: срок в Asia/Bishkek, срочность, носитель, DOCX, status, замена, A3 и подтверждаемая отмена.
- Миграция этапа 3 с partial unique indexes для active draft и current source.

## Проверено

- Prisma Client generation.
- Production build.
- ESLint и Prettier check.
- Unit-тесты.
- Prisma schema generation.
- Production dependency audit.
- 39 unit-тестов этапов 1–3.

## Ожидает внешней проверки

- `test:integration` и `test:e2e` на выделенной PostgreSQL database через `TEST_DATABASE_URL`.
- Запуск именно на Node.js 24.15+ LTS: текущая локальная среда использует неподдерживаемый Node.js 25.
- Railway deploy и healthcheck после предоставления проекта/окружения Railway.
- Production webhook до предоставления bot username, token, публичного HTTPS URL, secret и Telegram ID администратора.
- PostgreSQL integration/e2e и применение миграции этапа 3: `TEST_DATABASE_URL` не задан.
- LibreOffice renderer/golden page count: `soffice` отсутствует в текущем окружении.
- S3 contract против реального private bucket и Railway spike: provider/bucket/credentials не предоставлены.

## Заблокировано последующими решениями

- Production G-code и PlotterGateway: нет реальных параметров GRBL/workspace/transport.
- Финальные pricing/payment rules: решения владельца перечислены в [open-questions.md](open-questions.md).
- Выбор S3-compatible provider, retention отменённых/заменённых файлов, renderer image и фиксированный набор шрифтов.

Код этапа 3 реализован, но этап не помечен завершённым до проверки private object storage, LibreOffice/fonts на Railway и DB-dependent suites. Pricing, invoices, payments, compiler и production не реализованы.
