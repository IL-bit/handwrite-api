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

## Проверено

- Prisma Client generation.
- Production build.
- ESLint и Prettier check.
- Unit-тесты.
- Prisma schema generation.
- Production dependency audit.

## Ожидает внешней проверки

- `test:integration` и `test:e2e` на выделенной PostgreSQL database через `TEST_DATABASE_URL`.
- Запуск именно на Node.js 24.15+ LTS: текущая локальная среда использует неподдерживаемый Node.js 25.
- Railway deploy и healthcheck после предоставления проекта/окружения Railway.
- Production webhook до предоставления bot username, token, публичного HTTPS URL, secret и Telegram ID администратора.

## Заблокировано последующими решениями

- Production G-code и PlotterGateway: нет реальных параметров GRBL/workspace/transport.
- Финальные pricing/payment rules: решения владельца перечислены в [open-questions.md](open-questions.md).

Этап 2 реализован без модулей заказов, цен, платежей, файлов и производства.
