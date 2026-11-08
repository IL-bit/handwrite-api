# Окружение и конфигурация

## Требования

- Node.js `24.15+` LTS; нечётные ветки Node.js, включая 25, не являются production runtime.
- npm `11+`.
- PostgreSQL и отдельная PostgreSQL database для integration/e2e тестов.

Версии npm-зависимостей зафиксированы в `package-lock.json`. Docker для этапа 1 не требуется.

## Переменные

| Переменная     | Обязательна | Значение по умолчанию | Назначение                                                      |
| -------------- | ----------: | --------------------- | --------------------------------------------------------------- |
| `NODE_ENV`     |         нет | `development`         | `development`, `test` или `production`                          |
| `HOST`         |         нет | `0.0.0.0`             | Адрес, на котором слушает HTTP server                           |
| `PORT`         |         нет | `3000`                | Целое число от 1 до 65535                                       |
| `DATABASE_URL` |          да | —                     | PostgreSQL connection URL                                       |
| `LOG_LEVEL`    |         нет | `info`                | `fatal`, `error`, `warn`, `info`, `debug`, `trace` или `silent` |

Конфигурация валидируется до запуска приложения. Ошибочные значения останавливают запуск без вывода содержимого `DATABASE_URL`. `.env` игнорируется Git; `.env.example` содержит только placeholders.

## Локальный запуск

1. Скопировать `.env.example` в `.env` и заменить placeholders локальными значениями.
2. Установить зависимости: `npm ci`.
3. Сгенерировать Prisma Client: `npm run prisma:generate`.
4. Создать локальную миграцию при изменении schema: `npm run prisma:migrate:dev -- --name <name>`.
5. Запустить приложение: `npm run start:dev`.

Существующие миграции применяются командой `npm run prisma:migrate:deploy`. `prisma db push` не используется как основной workflow.

`GET /health` возвращает `200`, если PostgreSQL доступен, и `503` после потери соединения. Ответ не содержит connection URL, версий среды или stack trace. CORS не включён. Лимит JSON body — 1 MiB, URL-encoded body — 100 KiB.

## Логи

Pino пишет структурированные JSON-логи. `x-request-id` принимается только в безопасном формате или генерируется сервером и возвращается в response header. Authorization, cookies, токены, пароли и database URL скрываются. Request/response body целиком не логируются, успешные `/health` access logs отключены.

## Railway

Настроить service на Node.js 24 LTS и PostgreSQL plugin, затем задать переменные из таблицы. Railway предоставляет `PORT`; `HOST` должен оставаться `0.0.0.0`.

- Build: `npm ci && npm run prisma:generate && npm run build`
- Pre-deploy: `npm run prisma:migrate:deploy`
- Start: `npm run start:prod`
- Healthcheck path: `/health`

Миграции должны выполняться pre-deploy командой до запуска новой версии. Секреты задаются только в Railway variables и не добавляются в репозиторий или build logs.
