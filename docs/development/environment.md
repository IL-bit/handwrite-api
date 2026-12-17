# Окружение и конфигурация

## Требования

- Node.js `24.15+` LTS; нечётные ветки Node.js, включая 25, не являются production runtime.
- npm `11+`.
- PostgreSQL и отдельная PostgreSQL database для integration/e2e тестов.

Версии npm-зависимостей зафиксированы в `package-lock.json`. Docker не требуется.

## Переменные

| Переменная                               |         Обязательна | Значение по умолчанию | Назначение                                                                                        |
| ---------------------------------------- | ------------------: | --------------------- | ------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                               |                 нет | `development`         | `development`, `test` или `production`                                                            |
| `HOST`                                   |                 нет | `0.0.0.0`             | Адрес, на котором слушает HTTP server                                                             |
| `PORT`                                   |                 нет | `3000`                | Целое число от 1 до 65535                                                                         |
| `DATABASE_URL`                           |                  да | —                     | PostgreSQL connection URL                                                                         |
| `LOG_LEVEL`                              |                 нет | `info`                | `fatal`, `error`, `warn`, `info`, `debug`, `trace` или `silent`                                   |
| `TELEGRAM_ENABLED`                       |                 нет | `false`               | Явно включает Telegram transport                                                                  |
| `TELEGRAM_BOT_TOKEN`                     | при включённом боте | —                     | Token из BotFather; не логируется и не хранится в Git                                             |
| `TELEGRAM_ADMIN_ID`                      | при включённом боте | —                     | Положительный Telegram user ID первоначального администратора                                     |
| `TELEGRAM_TRANSPORT`                     |                 нет | `polling`             | `polling` для development или `webhook` для production                                            |
| `TELEGRAM_WEBHOOK_URL`                   |         для webhook | —                     | Полный публичный HTTPS URL `/telegram/webhook`                                                    |
| `TELEGRAM_WEBHOOK_SECRET`                |         для webhook | —                     | Случайная строка 32–256 символов из `A-Z`, `a-z`, `0-9`, `_`, `-`                                 |
| `DOCUMENT_MAX_SIZE_BYTES`                |                 нет | `20000000`            | Максимальный размер DOCX (1 KiB–50 MB)                                                            |
| `DOCUMENT_MAX_ZIP_ENTRIES`               |                 нет | `2000`                | Максимум ZIP entries                                                                              |
| `DOCUMENT_MAX_UNCOMPRESSED_BYTES`        |                 нет | `100000000`           | Максимальный распакованный размер                                                                 |
| `DOCUMENT_MAX_COMPRESSION_RATIO`         |                 нет | `100`                 | Максимальная степень сжатия entry                                                                 |
| `STORAGE_PROVIDER`                       |      production: да | `memory`              | `memory` для dev/test, `s3` для production                                                        |
| `STORAGE_BUCKET`                         |            для `s3` | —                     | Приватный bucket                                                                                  |
| `STORAGE_REGION`                         |            для `s3` | —                     | Регион S3-compatible provider                                                                     |
| `STORAGE_ENDPOINT`                       |                 нет | AWS endpoint          | Endpoint альтернативного provider                                                                 |
| `STORAGE_ACCESS_KEY_ID`                  |                 нет | credential chain      | Static access key; только вместе с secret                                                         |
| `STORAGE_SECRET_ACCESS_KEY`              |                 нет | credential chain      | Static secret; скрывается в логах                                                                 |
| `STORAGE_FORCE_PATH_STYLE`               |                 нет | `false`               | `true` только для MinIO и других path-style S3; Railway buckets требуют `false`                   |
| `LIBREOFFICE_PATH`                       |                 нет | `soffice`             | Путь к LibreOffice CLI                                                                            |
| `LIBREOFFICE_TIMEOUT_MS`                 |                 нет | `90000`               | Timeout renderer process                                                                          |
| `COMPILER_WORKER_ENABLED`                |                 нет | `true`                | Включает PostgreSQL-backed compilation worker                                                     |
| `COMPILER_WORKER_CONCURRENCY`            |                 нет | `1`                   | Prototype worker выполняет один job                                                               |
| `COMPILER_JOB_TIMEOUT_MS`                |                 нет | `120000`              | Общий timeout compilation                                                                         |
| `COMPILER_MAX_PAGES`                     |                 нет | `100`                 | Максимум handwritten layout pages                                                                 |
| `COMPILER_MAX_CHARACTERS`                |                 нет | `250000`              | Максимум Unicode code points                                                                      |
| `COMPILER_MAX_STROKES`                   |                 нет | `1000000`             | Максимум strokes                                                                                  |
| `COMPILER_MAX_POINTS`                    |                 нет | `2000000`             | Максимум vector points                                                                            |
| `COMPILER_MAX_ARTIFACT_SIZE_BYTES`       |                 нет | `10000000`            | Максимальный размер одного artifact                                                               |
| `COMPILER_TEMP_DIRECTORY`                |                 нет | system temp           | Root уникальных временных каталогов                                                               |
| `HANDWRITING_PRECHECK_TIMEOUT_MS`        |                 нет | `120000`              | Timeout быстрой предпроверки PDF-шаблона (10 000–600 000)                                         |
| `HANDWRITING_MAX_PAID_RETRIES`           |                 нет | `3`                   | Бесплатные повторы загрузки шаблона после оплаты подготовки                                       |
| `PRODUCTION_WORKER_ENABLED`              |                 нет | `true`                | Consumer подтверждённых payment events                                                            |
| `PRODUCTION_WORKER_CONCURRENCY`          |                 нет | `1`                   | Зафиксировано в 1 для одного физического плоттера                                                 |
| `PRODUCTION_AUTO_NC_ENABLED`             |                 нет | `false`               | Автогенерация NC после компиляции (ровно один подходящий VERIFIED-профиль); печать всегда вручную |
| `GCODE_MAX_LINES`                        |                 нет | `1000000`             | Максимальное число строк одного NC                                                                |
| `GCODE_MAX_FILE_SIZE_BYTES`              |                 нет | `50000000`            | Максимальный размер одного NC                                                                     |
| `GCODE_GENERATION_TIMEOUT_MS`            |                 нет | `120000`              | Timeout генерации/валидации набора NC                                                             |
| `ARCHIVE_WORKER_ENABLED`                 |                 нет | `true`                | Generation/retention worker                                                                       |
| `ARCHIVE_MAX_ENTRIES`                    |                 нет | `500`                 | Максимум entries, включая manifest/report                                                         |
| `ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES`    |                 нет | `250000000`           | Суммарный лимит source entries                                                                    |
| `ARCHIVE_MAX_FILE_SIZE_BYTES`            |                 нет | `100000000`           | Лимит одного source entry                                                                         |
| `ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS` |                 нет | `48`                  | Строго 48 часов после первого confirmation                                                        |
| `ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED` |                 нет | `true`                | Явное admin confirmation обязательно                                                              |
| `ARCHIVE_DOWNLOAD_TIMEOUT_MS`            |                 нет | `900000`              | Предельное время одного backend stream                                                            |
| `DELIVERY_TIMEZONE`                      |                 нет | `Asia/Bishkek`        | Валидная IANA-зона отображения                                                                    |
| `DELIVERY_PROPOSAL_TTL_HOURS`            |                 нет | `24`                  | Срок ответа на предложение                                                                        |
| `DELIVERY_REMINDER_BEFORE_MINUTES`       |                 нет | `120`                 | Время reminder до встречи                                                                         |
| `DELIVERY_COMPLETION_POLICY`             |                 нет | `ADMIN_AND_CLIENT`    | Snapshot правила завершения Delivery                                                              |

Конфигурация валидируется до запуска приложения. Ошибочные значения останавливают запуск без вывода содержимого `DATABASE_URL`. `.env` игнорируется Git; `.env.example` содержит только placeholders.

## Локальный запуск

1. Скопировать `.env.example` в `.env` и заменить placeholders локальными значениями.
2. Установить зависимости: `npm ci`.
3. Сгенерировать Prisma Client: `npm run prisma:generate`.
4. Создать локальную миграцию при изменении schema: `npm run prisma:migrate:dev -- --name <name>`.
5. Запустить приложение: `npm run start:dev`.

Существующие миграции применяются командой `npm run prisma:migrate:deploy`. `prisma db push` не используется как основной workflow.

`GET /health/live` проверяет только процесс. `GET /health/ready` и совместимый alias `GET /health` возвращают `200` только при доступных PostgreSQL, обязательной migration и storage; иначе `503`. Ответ не содержит URL, credentials, версий среды или stack trace. CORS не включён; security headers выставляются глобально, доверяется ровно один Railway proxy hop. Лимит JSON body — 256 KiB, URL-encoded body — 100 KiB.

## Telegram transport

Для локальной разработки задать `TELEGRAM_ENABLED=true`, token, admin ID и `TELEGRAM_TRANSPORT=polling`. Запускать только один polling process на один token. Nest lifecycle останавливает polling при штатном завершении.

Production допускает только `webhook`. `TELEGRAM_WEBHOOK_URL` должен вести на `https://<host>/telegram/webhook`, а Railway secret `TELEGRAM_WEBHOOK_SECRET` — совпадать с `secret_token`, переданным Telegram API `setWebhook`. Приложение проверяет заголовок `X-Telegram-Bot-Api-Secret-Token`. Приложение само вызывает `setWebhook` при старте с этими URL и secret; ошибка регистрации пишется в лог и не останавливает запуск. Все instances с одним token должны иметь одинаковые URL и secret, иначе они перезапишут настройку друг друга.

`TELEGRAM_ENABLED=false` используется для migrations и тестов без внешнего Telegram API. В production включённый bot с polling, HTTP webhook URL или коротким/недопустимым secret останавливает запуск. JSON body ограничен 256 KiB; webhook дополнительно ограничен 600 принятыми запросами в минуту на instance, а команды пользователя — 10 updates за 10 секунд. Эти in-memory limits защищают от случайного спама, но не являются распределённой гарантией; при горизонтальном масштабировании лимит настраивается также на Railway proxy или переносится в общее хранилище.

## Логи

Pino пишет структурированные JSON-логи. `x-request-id` принимается только в безопасном формате или генерируется сервером и возвращается в response header. Authorization, cookies, токены, пароли и database URL скрываются. Request/response body целиком не логируются, успешные `/health` access logs отключены.

## Railway

Настроить service на Node.js 24 LTS и PostgreSQL plugin, затем задать переменные из таблицы. Railway предоставляет `PORT`; `HOST` должен оставаться `0.0.0.0`.

- Build: `npm ci && npm run prisma:generate && npm run build`
- Pre-deploy: `npm run config:validate && npm run prisma:migrate:deploy`
- Start: `npm run start:prod`
- Healthcheck path: `/health/ready`

Миграции должны выполняться pre-deploy командой до запуска новой версии; Railway pre-deploy получает конечный timeout. Секреты задаются только в Railway variables и не добавляются в репозиторий или build logs. Пока rate limits и workers in-process, production запускается в одном replica.

Для этапа 3 production обязан использовать `STORAGE_PROVIDER=s3`; memory adapter при `NODE_ENV=production` отклоняется. До deploy нужно проверить LibreOffice и шрифты в Railway image. При отсутствии `soffice` analysis получает `RENDERER_UNAVAILABLE`, приблизительный page count не подставляется.

## Payment configuration

| Переменная                       | Default                   | Назначение                                                                            |
| -------------------------------- | ------------------------- | ------------------------------------------------------------------------------------- |
| `PAYMENT_CARD_NUMBER`            | —                         | Серверный номер карты; скрывается в логах                                             |
| `PAYMENT_CARD_RECIPIENT`         | —                         | Display name; требует card number                                                     |
| `USDT_TRC20_WALLET`              | —                         | Только публичный receiving address TRC20                                              |
| `INVOICE_PAYMENT_WINDOW_SECONDS` | `600`                     | Server-side payment window                                                            |
| `PAYMENT_RECEIPT_MAX_SIZE_BYTES` | `10000000`                | `0` выключает PDF upload; диапазон `0..20000000` (20 MB)                              |
| `PAYMENT_RECEIPT_RETENTION_DAYS` | `180`                     | Срок хранения чеков, дней; диапазон `1..3650`                                         |
| `PAYMENT_SELF_REVIEW_POLICY`     | `ALLOW_WITH_CONFIRMATION` | Проверка оплаты своего заказа администратором: `FORBID` или `ALLOW_WITH_CONFIRMATION` |

Bank payment остаётся выключенным без card number и receipt limits/retention: если явно задать `PAYMENT_RECEIPT_MAX_SIZE_BYTES=0`, карта, включённая в `⚙️ Способы оплаты`, **скрыта от клиентов**, экран админа показывает «⚠️ включена, но клиенты её НЕ видят» с именами переменных, а при старте пишется `BANK_CARD_HIDDEN_RECEIPTS_NOT_CONFIGURED`. Пустое значение (`NAME=`) означает значение по умолчанию. USDT остаётся выключенным даже при wallet address, пока не выбран exchange-rate provider и не утверждена settlement/evidence policy. Private key/seed phrase не являются конфигурацией backend.

## Compiler configuration

Env управляет только deployment limits и worker lifecycle. Layout rules, numeric precision, optimizer budget, supported paper sizes и simulation timings находятся в immutable `CompilerConfigurationVersion` и входят в checksum результата. Миграция этапа 6 создаёт configuration v1. Системные профили Inter/Montserrat автоматически получают проверенные versioned SFF JSON; runtime не скачивает и не генерирует шрифты.

## Production configuration

Env задаёт только worker lifecycle и технические лимиты NC. Hardware values не берутся из env и не имеют defaults: администратор создаёт versioned `PlotterProfile(DRAFT)`, проводит физические измерения и явно подтверждает checklist перед `VERIFIED`. Production startup не требует профиль, но генерация NC без verified profile блокируется. `PRODUCTION_WORKER_CONCURRENCY` валидируется только как `1`, пока поддерживается один физический плоттер.

## Archive и delivery configuration

Production запускается только с конечными archive limits; retention принимает только `48`, confirmation нельзя отключить. Receipt policy не является env-toggle: PDF-чек отсутствует в ZIP до отдельного утверждённого изменения privacy policy. Delivery timestamps хранятся в UTC, `DELIVERY_TIMEZONE` используется для отображения и валидируется как IANA timezone. TTL, reminder и completion policy в production задаются явно; изменение completion policy влияет только на новые Delivery records.

## Plotter gateway configuration

Railway: `PLOTTER_GATEWAY_ENABLED`, HTTPS `PLOTTER_GATEWAY_PUBLIC_URL`, protocol version, heartbeat/offline timing, lease/renew timing, arm TTL, event limit, download TTL and enrollment TTL. Cross-field validation requires offline greater than heartbeat and lease greater than twice renew.

Laptop only: backend URL, device code, protected credential, enrolled profile checksum, dedicated data directory, poll/request/ACK timeouts, `GRBL_TRANSPORT=simulator` and send-response mode. Railway never receives GRBL settings; the laptop never receives database, storage or bot secrets.
