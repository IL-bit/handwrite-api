# Этап 10 — эксплуатационная готовность и production deployment

## Роль

Ты работаешь как Senior/Staff Engineer, отвечающий за production readiness, безопасность, эксплуатацию и передачу системы владельцу.

На этом этапе не добавляй новые бизнес-функции. Заверши, проверь и задокументируй уже реализованные модули: backend, Telegram, storage, DOCX processing, pricing/payments, compiler, production NC, archive/delivery и local plotter agent.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- все документы `docs/architecture/`, `docs/business/`, `docs/decisions/`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- `docs/development/open-questions.md`;
- ТЗ этапов 1–9;
- фактический код, migrations, scripts, `.env.example`, Railway configuration и local agent;
- весь Git status и незакоммиченные изменения.

Документация не является доказательством реализации. Каждое требование сверяй с фактическим кодом и реально выполненными тестами.

## Цель

Подготовить систему к ограниченной production-эксплуатации на одном Railway backend и одном физическом плоттере:

1. Все обязательные бизнес-решения утверждены либо функция явно выключена.
2. Production environment валидируется до старта.
3. Владелец получает полный список значений, которые должен добавить в Railway и на ноутбук агента.
4. Настоящие секреты отсутствуют в Git, документации, fixtures и logs.
5. Миграции, backup и restore проверены.
6. Object storage и retention проверены.
7. Telegram webhook безопасно настроен.
8. Фоновые jobs наблюдаемы и восстанавливаются после restart.
9. Платежи и административные операции защищены от повторов и IDOR.
10. Compiler/NC проходят safety checks, а plotter agent — hardware acceptance.
11. Существуют метрики, alerts и понятные runbooks.
12. Выполнены load, failure-recovery и security проверки.
13. Deployment и rollback воспроизводимы владельцем без автора кода.
14. Все известные остаточные риски перечислены и приняты владельцем.

## Границы этапа

### Входит

- final configuration audit;
- полный `.env.example` без секретов;
- owner ENV checklist;
- Railway deployment checklist;
- local agent installation/config checklist;
- production/staging separation;
- migration/rollback procedure;
- PostgreSQL backup/restore drill;
- object storage recovery/retention drill;
- health/readiness/liveness;
- structured logs, metrics и alerts;
- security/privacy review;
- dependency/supply-chain review;
- load/reliability tests;
- incident runbooks;
- production smoke test;
- go-live checklist и sign-off.

### Не входит

- новые тарифы и бизнес-правила;
- новый frontend;
- микросервисы;
- Kubernetes;
- Redis/BullMQ без измеренной необходимости;
- multi-region/high availability;
- несколько плоттеров одновременно;
- новый payment provider;
- автоматическая смена инструментов;
- «улучшения на будущее», не требуемые production readiness;
- секреты или реальные реквизиты в репозитории.

## Блокирующие условия

Production go-live запрещён, если выполняется хотя бы одно условие:

- есть неутверждённое правило, способное изменить цену/оплату/срок;
- production использует memory/local ephemeral storage;
- LibreOffice/page count не проверен в реальном Railway environment;
- migration from clean DB или upgrade from current DB не проходит;
- backup не восстановлен в отдельную test database;
- payment confirmation concurrency не проверена на PostgreSQL;
- receipt/DOCX upload проверяется только по расширению;
- Telegram admin authorization не проверяется server-side;
- real NC генерируется без verified plotter profile/hardware acceptance;
- local agent допускает raw remote commands или auto-resume из неизвестного состояния;
- `.env.example` содержит настоящий секрет;
- production secrets найдены в Git history/logs/artifacts;
- critical/high security finding не исправлен и не принят владельцем письменно;
- отсутствует rollback/incident runbook;
- health endpoint показывает healthy при недоступной критической зависимости.

## 1. Инвентаризация реализации

Перед любыми production-настройками создай фактическую матрицу:

```text
Module/feature
Implemented
Enabled in production
Required dependencies
Required env
Database migrations
Storage artifacts
Background jobs
Tests executed
Known limitations
Owner decision
```

Сопоставь каждый пункт этапов 1–9 с кодом. Статусы:

- `READY`;
- `READY_WITH_LIMITATION`;
- `DISABLED`;
- `BLOCKED`;
- `NOT_IMPLEMENTED`.

Не создавай ENV для `NOT_IMPLEMENTED` функции. Не помечай feature `READY`, если тест существует, но не запускался в необходимой среде.

## 2. Среды

Минимально разделить:

### Development

- локальная БД/тестовые credentials;
- Telegram polling либо выключенный бот;
- memory storage допустим только здесь;
- fake rate/storage/GRBL adapters;
- debug logs без секретов.

### Test/CI

- отдельная PostgreSQL database;
- fake Telegram/provider/storage либо isolated test bucket;
- deterministic clock/IDs/rates;
- plotter только simulator;
- тесты не обращаются к production services.

### Staging

- отдельный Railway service/database/bucket/bot или Telegram disabled;
- production-like LibreOffice, jobs и storage;
- тестовые реквизиты, не реальные платежи;
- local agent simulator либо выделенный безопасный hardware profile;
- миграция и smoke tests перед production.

### Production

- отдельные secrets/database/bucket/bot;
- webhook;
- private object storage;
- verified plotter/agent;
- минимальный log level и redaction;
- только утверждённые features.

Нельзя использовать production DB/bucket/token в development или automated tests.

## 3. Правила ENV

- `src/config/env.validation.ts` является единственным source of truth для runtime ENV schema.
- `.env.example` автоматически/вручную сверяется с этой schema в CI.
- Неизвестные устаревшие переменные должны отклоняться либо выявляться отдельной проверкой.
- У каждой переменной есть тип, range, default, conditional requirement и secret flag.
- Production defaults не могут молча включать опасную функцию.
- Feature-specific ENV обязательны только при включённой feature.
- Секреты не имеют небезопасных значений по умолчанию.
- Business pricing, promo, compiler geometry rules, plotter profile versions и retention snapshots не должны жить только в ENV.
- Изменение ENV, влияющее на существующий invoice/archive/delivery/compilation, не меняет уже сохранённый snapshot задним числом.
- Production config validation запускается отдельной командой до deploy и повторно при startup.

## 4. Кто предоставляет значения

### Владелец вводит или получает самостоятельно

- Telegram bot token из BotFather;
- свой Telegram user ID администратора;
- банковские реквизиты и display name;
- публичный USDT TRC20 receiving address;
- выбранный exchange-rate provider/API key;
- выбранный S3-compatible storage bucket/region/endpoint и scoped credentials;
- публичный Railway domain после создания service;
- утверждённые file/receipt/archive retention limits;
- реальные параметры GRBL/рабочего поля/пера;
- local serial port/baud либо подтверждённый TCP endpoint;
- каталог данных local agent;
- бизнес-решения по ценам/скидкам/выдаче — через versioned DB configuration, не ENV.

### Railway/инфраструктура предоставляет

- `PORT`;
- `DATABASE_URL` PostgreSQL plugin;
- public service domain;
- deployment/revision metadata, если используется;
- при Railway-compatible storage plugin — его endpoint/credentials.

### Система генерирует криптографически

- `TELEGRAM_WEBHOOK_SECRET`;
- one-time agent enrollment token;
- long-lived agent credential;
- lease tokens;
- idempotency/public IDs;
- encryption/HMAC keys только если фактическая реализация их требует.

Генерируемые секреты создаются CSPRNG, показываются минимально необходимое число раз и ротируются по runbook. Не проси владельца придумывать секрет вручную.

### Не являются ENV

- private key/seed phrase USDT;
- Telegram user data;
- document/receipt contents;
- pricing values и promo rules;
- handwriting glyph assets;
- G-code/NC;
- полный GRBL settings dump, если он хранится versioned profile в БД;
- agent credential plaintext на backend;
- storage signed URLs.

## 5. Финальный Railway ENV — обязательный аудит

Ниже — предварительный полный inventory. В финальный `.env.example` включаются только переменные, реально читаемые кодом после этапов 1–9.

### Application

```env
NODE_ENV=production
HOST=0.0.0.0
PORT=                      # Railway задаёт автоматически
PUBLIC_BASE_URL=https://<railway-domain>
LOG_LEVEL=info
```

| Переменная        | Кто задаёт                     | Обязательность | Примечание                            |
| ----------------- | ------------------------------ | -------------- | ------------------------------------- |
| `NODE_ENV`        | владелец/Railway               | обязательно    | Только `production`                   |
| `HOST`            | владелец                       | обязательно    | `0.0.0.0` для Railway                 |
| `PORT`            | Railway                        | обязательно    | Не фиксировать вручную без причины    |
| `PUBLIC_BASE_URL` | владелец после создания domain | обязательно    | HTTPS, без trailing path              |
| `LOG_LEVEL`       | владелец                       | обязательно    | Обычно `info`; `debug/trace` временно |

Если `PUBLIC_BASE_URL` не используется фактическим кодом, не добавляй его только ради документации.

### PostgreSQL

```env
DATABASE_URL=<Railway-variable-reference-to-PostgreSQL-DATABASE_URL>
```

| Переменная     | Кто задаёт         | Обязательность | Примечание                                                                                                            |
| -------------- | ------------------ | -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | Railway PostgreSQL | обязательно    | Создать Railway reference на фактическое имя PostgreSQL service; TLS/connection limit проверяются; значение секретное |

Не добавляй отдельные `DB_HOST/DB_PASSWORD`, если Prisma использует только `DATABASE_URL`.

### Telegram

```env
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=<from-BotFather>
TELEGRAM_ADMIN_ID=<owner-numeric-id>
TELEGRAM_TRANSPORT=webhook
TELEGRAM_WEBHOOK_URL=https://<railway-domain>/telegram/webhook
TELEGRAM_WEBHOOK_SECRET=<generated-random-secret>
```

Владелец предоставляет token/admin ID/domain. Webhook secret генерируется системой/скриптом. Production polling запрещён. После deploy выполнить отдельный проверяемый `setWebhook` step и сверить `getWebhookInfo`, не печатая token.

### Object storage

```env
STORAGE_PROVIDER=s3
STORAGE_BUCKET=<private-bucket>
STORAGE_REGION=<provider-region>
STORAGE_ENDPOINT=<https-endpoint-if-required>
STORAGE_ACCESS_KEY_ID=<scoped-access-key>
STORAGE_SECRET_ACCESS_KEY=<scoped-secret>
STORAGE_FORCE_PATH_STYLE=false
```

Владелец создаёт private bucket и credentials с минимальными правами только на необходимый bucket/prefix. Если provider использует workload identity/credential chain, static key variables удаляются.

Production startup должен отклонять `memory`/ephemeral filesystem provider.

### Document processing

```env
DOCUMENT_MAX_SIZE_BYTES=20000000
DOCUMENT_MAX_ZIP_ENTRIES=2000
DOCUMENT_MAX_UNCOMPRESSED_BYTES=100000000
DOCUMENT_MAX_COMPRESSION_RATIO=100
DOCUMENT_ANALYSIS_TIMEOUT_MS=
LIBREOFFICE_PATH=soffice
LIBREOFFICE_TIMEOUT_MS=90000
```

Владелец утверждает business/file limits; технические defaults подтверждаются load/security tests. `LIBREOFFICE_PATH` определяется Railway image. Наличие бинарника и нужных шрифтов проверяется deployment smoke test.

Не добавляй `DOCUMENT_ANALYSIS_TIMEOUT_MS`, если код использует только `LIBREOFFICE_TIMEOUT_MS`/job timeout.

### Payment details

```env
PAYMENT_CARD_NUMBER=<owner-card-number>
PAYMENT_CARD_RECIPIENT=<approved-display-name>
USDT_TRC20_WALLET=<public-receiving-address>
INVOICE_PAYMENT_WINDOW_SECONDS=600
PAYMENT_RECEIPT_MAX_SIZE_BYTES=<approved-limit>
PAYMENT_RECEIPT_RETENTION_DAYS=<approved-days>
```

Владелец вводит только реквизиты и утверждённые limits. Никогда не добавлять CVV, интернет-банк пароль, private key или seed phrase.

Если payment method выключен, его реквизиты могут отсутствовать; config validation должна явно показать, какой метод активен.

### Exchange rate

```env
EXCHANGE_RATE_PROVIDER=<approved-provider-code>
EXCHANGE_RATE_API_URL=<official-api-url>
EXCHANGE_RATE_API_KEY=<provider-secret-if-required>
EXCHANGE_RATE_TIMEOUT_MS=<approved-timeout>
EXCHANGE_RATE_MAX_AGE_SECONDS=<approved-age>
```

Владелец регистрируется у provider и получает API key. Формула, direction и rounding хранятся в versioned payment configuration и тестах; URL/key не определяют бизнес-правило.

### Jobs/outbox

Добавляй только если такие параметры реально существуют:

```env
JOB_WORKER_ENABLED=true
JOB_WORKER_CONCURRENCY=1
JOB_POLL_INTERVAL_MS=
JOB_LEASE_SECONDS=
JOB_MAX_ATTEMPTS=
```

При одном Railway instance concurrency выбирается по измерениям. При разделении web/worker каждый service получает свой набор feature flags, но одну БД. Нельзя запускать polling jobs несколькими несовместимыми механизмами.

### Compiler

```env
COMPILER_WORKER_ENABLED=true
COMPILER_WORKER_CONCURRENCY=1
COMPILER_JOB_TIMEOUT_MS=120000
COMPILER_MAX_PAGES=100
COMPILER_MAX_CHARACTERS=250000
COMPILER_MAX_STROKES=1000000
COMPILER_MAX_POINTS=2000000
COMPILER_MAX_ARTIFACT_SIZE_BYTES=10000000
COMPILER_TEMP_DIRECTORY=
```

`COMPILER_TEMP_DIRECTORY` можно оставить пустым для system temp только после проверки Railway writable space/cleanup. Layout/optimizer/geometry settings находятся в versioned DB config, не здесь.

### Production/NC

Используй точные имена, реализованные этапом 7. Предварительный bootstrap inventory:

```env
PRODUCTION_WORKER_ENABLED=true
PRODUCTION_WORKER_CONCURRENCY=1
GCODE_MAX_LINES=
GCODE_MAX_FILE_SIZE_BYTES=
GCODE_GENERATION_TIMEOUT_MS=
PRODUCTION_SIGNED_URL_TTL_SECONDS=

PLOTTER_PROFILE_BOOTSTRAP_ENABLED=false
PLOTTER_CODE=
PLOTTER_FIRMWARE_NAME=GRBL
PLOTTER_FIRMWARE_VERSION=
PLOTTER_WORKSPACE_MIN_X_MM=0
PLOTTER_WORKSPACE_MAX_X_MM=
PLOTTER_WORKSPACE_MIN_Y_MM=0
PLOTTER_WORKSPACE_MAX_Y_MM=
PLOTTER_WORKSPACE_MIN_Z_MM=
PLOTTER_WORKSPACE_MAX_Z_MM=
PLOTTER_TRAVEL_FEED_MM_PER_MINUTE=
PLOTTER_DRAW_FEED_MM_PER_MINUTE=
PLOTTER_Z_FEED_MM_PER_MINUTE=
PLOTTER_Z_UP_MM=
PLOTTER_Z_DOWN_MM=
PLOTTER_GCODE_DECIMAL_PLACES=3
PLOTTER_HOMING_POLICY=MANUAL
```

Владелец получает значения только из hardware acceptance. Нельзя переносить неподтверждённые `2000/700 мм/с`. Feed variables явно используют `mm/min`.

Если verified `PlotterProfile` полностью хранится в БД, bootstrap ENV выключается и hardware values не дублируются в Railway. Финальный checklist должен сказать владельцу, вводить ли эти значения реально.

### Archive/Delivery

```env
ARCHIVE_WORKER_ENABLED=true
ARCHIVE_WORKER_CONCURRENCY=1
ARCHIVE_MAX_ENTRIES=
ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES=
ARCHIVE_MAX_FILE_SIZE_BYTES=
ARCHIVE_GENERATION_TIMEOUT_MS=
ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS=48
ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED=true

DELIVERY_TIMEZONE=Asia/Bishkek
DELIVERY_PROPOSAL_TTL_HOURS=
DELIVERY_REMINDER_BEFORE_MINUTES=
DELIVERY_COMPLETION_POLICY=ADMIN_AND_CLIENT
```

Владелец утверждает retention, proposal TTL, reminder и completion policy. Эти значения snapshot-ятся в создаваемые записи, чтобы изменение ENV не меняло старые договорённости.

### PlotterGateway backend

```env
PLOTTER_GATEWAY_ENABLED=true
PLOTTER_AGENT_PROTOCOL_VERSION=1
PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS=
PLOTTER_AGENT_OFFLINE_AFTER_SECONDS=
PLOTTER_ASSIGNMENT_LEASE_SECONDS=
PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS=
PLOTTER_RUN_ARM_TTL_SECONDS=
PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES=
PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS=
PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS=
```

Long-lived agent credential не вводится в Railway вручную, если backend генерирует enrollment/credential flow. В БД хранится hash. Дополнительный signing/HMAC secret добавляется только если фактический protocol его использует; тогда он генерируется CSPRNG и ротируется по runbook.

### Observability

Не добавляй сторонний monitoring service автоматически. Сначала используй Railway logs/metrics и существующие structured logs.

Если выбран внешний provider, добавь только его реально используемые переменные, например:

```env
OTEL_EXPORTER_OTLP_ENDPOINT=
OTEL_EXPORTER_OTLP_HEADERS=
SENTRY_DSN=
```

Наличие примера не означает обязательность зависимости. DSN/header считаются секретами и проходят redaction.

## 6. ENV local plotter agent

Эти значения задаются на ноутбуке владельца, а не в Railway:

```env
PLOTTER_AGENT_BACKEND_URL=https://<railway-domain>
PLOTTER_AGENT_DEVICE_CODE=<registered-device-code>
PLOTTER_AGENT_CREDENTIAL=<bootstrap-or-dev-only>
PLOTTER_AGENT_DATA_DIRECTORY=<absolute-local-path>
PLOTTER_AGENT_LOG_LEVEL=info
PLOTTER_AGENT_POLL_INTERVAL_MS=
PLOTTER_AGENT_REQUEST_TIMEOUT_MS=

GRBL_TRANSPORT=serial
GRBL_SERIAL_PORT=<confirmed-COM-port>
GRBL_SERIAL_BAUD_RATE=<confirmed-baud>
GRBL_CONNECT_TIMEOUT_MS=
GRBL_ACK_TIMEOUT_MS=
GRBL_STATUS_POLL_INTERVAL_MS=
GRBL_STREAMING_MODE=send-response
```

В production credential хранится в Windows Credential Manager/DPAPI либо утверждённом защищённом store. ENV допускается только как bootstrap/dev fallback. В финальной инструкции укажи точное место хранения и команды enrollment/rotation, не публикуя token.

Если transport TCP, в итоговый agent `.env.example` включаются только подтверждённые TCP variables, а serial variables удаляются или делаются mutually exclusive.

## 7. Итоговый owner ENV checklist

Создай отдельный документ `docs/deployment/owner-env-checklist.md` с таблицей:

```text
Variable
Where: Railway | local agent | external provider
Required when
Secret: yes/no
Who creates it
Where to obtain it
Safe placeholder/example
Validation rules
Can rotate without downtime
Rotation procedure link
Current status: READY | MISSING | NOT_USED
```

Документ должен начинаться с короткого списка «Что вам нужно подготовить»:

1. BotFather token.
2. Telegram numeric admin ID.
3. Railway project/domain и PostgreSQL plugin.
4. Private S3-compatible bucket и scoped keys.
5. Банковские реквизиты.
6. Публичный USDT TRC20 address.
7. Exchange-rate provider account/API key.
8. Утверждённые upload/receipt/retention limits.
9. Реальный verified plotter profile/GRBL settings.
10. COM port/baud либо выбранный transport.
11. Отдельный Windows user/data directory для agent.

Рядом укажи, что система создаст сама:

- webhook secret;
- enrollment token;
- agent credential;
- lease/idempotency/public IDs.

Не включай реальные значения в документ. В итоговом отчёте перечисли только имена отсутствующих переменных.

## 8. `.env.example` и config audit

Финальный `.env.example`:

- содержит все и только реально читаемые переменные;
- сгруппирован по модулям;
- содержит безопасные placeholders;
- не содержит production domain, card, wallet, token или credentials;
- объясняет feature flags и conditional requirements;
- использует одинаковые имена с config schema/docs;
- не содержит deprecated aliases;
- не дублирует business config из БД;
- проходит automated parity test с env schema.

Создай отдельный `.env.agent.example` для local agent. Не смешивай Railway и Windows значения.

Автоматическая проверка должна выявлять:

- runtime variable отсутствует в example/docs;
- example variable не используется/schema не знает её;
- secret имеет непустой пример;
- production feature включена без обязательных зависимостей;
- mutually exclusive transport variables заданы вместе;
- numeric values вне range;
- URL без HTTPS в production.

## 9. Secret management и rotation

### Обязательные правила

- Railway secrets задаются через Variables UI/API, не `.env` в Git.
- Local agent credential хранится OS-protected.
- Secrets никогда не передаются query string.
- Logs/config errors показывают имя переменной, но не значение.
- Secret scan проверяет текущие files и Git history.
- Утёкший secret сначала отзывается/ротируется, затем удаляется из history по отдельной безопасной процедуре.
- Rotation runbook содержит rollback и проверку нового credential.
- Доступ к production Railway/storage/provider ограничен владельцем и минимальным числом операторов.
- Старые credentials отзываются после подтверждения новых.

### Rotation matrix

Подготовь процедуру для:

- Telegram bot token;
- webhook secret;
- PostgreSQL credentials;
- storage access keys;
- exchange-rate API key;
- agent credential;
- optional observability DSN/header;
- encryption/signing key, если он существует.

Не обещай zero-downtime rotation, если provider/реализация её не поддерживает. Укажи фактическое окно и последствия.

## 10. Railway deployment

Предварительный deployment contract:

```text
Runtime: Node.js 24 LTS
Build: npm ci && npm run prisma:generate && npm run build
Pre-deploy: npm run prisma:migrate:deploy
Start: npm run start:prod
Healthcheck: /health или разделённый readiness endpoint
```

Проверь фактические scripts. Не документируй команду, которой нет.

Требования:

- exact Node version зафиксирована поддерживаемым способом Railway;
- `npm ci`, не mutable install;
- lockfile committed;
- build не требует production secrets без причины;
- migrations выполняются один раз pre-deploy;
- для pre-deploy migration задан конечный timeout: зависшая миграция должна завершить deploy ошибкой, а не ждать бесконечно;
- несколько app instances не запускают destructive bootstrap;
- Telegram webhook не перерегистрируется каждым instance;
- startup graceful, shutdown завершает/освобождает jobs безопасно;
- deploy не удаляет local/temp files broad command-ом;
- healthcheck timeout соответствует startup/migration model;
- Railway deployment healthcheck не считается непрерывным production monitoring; для uptime/alerts используется отдельная проверка;
- Railway restart не теряет durable jobs.

Docker не добавлять, если Railway buildpack/Nixpacks предоставляет Node, LibreOffice и шрифты. Если без Docker невозможно воспроизводимо установить renderer dependencies, подготовь ADR и получи решение владельца до добавления container image.

## 11. Web и worker processes

Для текущей нагрузки предпочитай простую схему:

- один web service;
- PostgreSQL-backed workers либо в том же process, либо один отдельный worker service, если compiler/archive блокируют web;
- один local plotter agent.

Решение принимается по измерениям CPU/memory/job duration.

Если web и worker разделены:

- общая code version;
- разные start commands/feature flags;
- migrations не запускаются обоими;
- Telegram webhook обслуживает только web;
- compiler/archive/production concurrency задаётся worker;
- health endpoints различают web readiness и worker health;
- jobs используют leases и переживают restart.

Не добавляй Redis только из-за разделения processes.

## 12. Health, readiness и liveness

Раздели понятия:

- liveness: process/event loop работает;
- readiness: app может принимать полезный трафик;
- dependency status: DB/storage/renderer/jobs/Telegram/agent.

Публичный health response содержит только безопасный summary. Детальный admin/metrics status защищён.

Readiness считается false минимум при:

- недоступной PostgreSQL;
- неприменённых обязательных migrations;
- invalid production config;
- критическом storage failure для включённого upload flow.

Offline plotter agent не обязан делать весь Telegram backend unready, но создаёт alert и блокирует production assignments. Недоступный exchange provider блокирует только USDT issuance, а не банковскую оплату.

## 13. Миграции

- Все schema changes представлены Prisma migrations.
- Проверить путь `empty DB -> latest`.
- Проверить upgrade production-like snapshot -> latest.
- Миграции не используют `db push`.
- Destructive/long-running operations выделены и оценены.
- Для zero/minimal downtime использовать expand-contract, если deploy требует совместимости версий.
- Seed идемпотентен и не содержит production secrets/prices без утверждения.
- Перед destructive migration существует verified backup.
- Rollback приложения не предполагает автоматический откат irreversible migration.
- Migration runbook содержит duration, locks, failure handling и verification queries.

## 14. PostgreSQL backup и restore drill

Не считать включённый backup достаточным без восстановления.

Проверить:

1. Как Railway создаёт backups/snapshots и какой retention.
2. Кто имеет право инициировать backup/restore.
3. Как экспортировать logical backup при необходимости.
4. Как восстановить в отдельную test database.
5. Как применить migrations после restore.
6. Как сверить counts/constraints/checksums критических таблиц.
7. Как переключить приложение либо экспортировать данные обратно.
8. Как удалить тестовое восстановление после проверки.

Restore drill должен проверить минимум:

- users/orders/events;
- immutable quotes/invoices/payments;
- jobs/outbox;
- compilation/production/archive metadata;
- delivery;
- device/assignment metadata без раскрытия credentials.

Зафиксировать RPO/RTO, фактическое время восстановления, дату и reviewer. Не использовать production secret в отчёте.

## 15. Object storage recovery

Проверить:

- bucket private;
- credentials scoped;
- encryption at rest/provider policy;
- versioning/lifecycle, если поддерживается и нужен;
- multipart incomplete upload cleanup;
- retention rules не конфликтуют с app jobs;
- checksum metadata;
- signed URL TTL;
- восстановление случайно удалённого test object;
- inventory orphan DB rows/objects;
- удаление только точного object key.

Создай reconciliation command/job в dry-run режиме:

- DB file/artifact metadata без object;
- object без DB owner;
- checksum mismatch;
- archive past delete date;
- temporary upload past retention.

Destructive cleanup запускается только после review dry-run output и имеет idempotency/audit.

## 16. Privacy и retention audit

Для каждого типа данных зафиксировать:

```text
Data type
Purpose
Storage location
Who can access
Retention start/end
Deletion/anonymization job
Backup implications
Audit requirement
Owner decision
```

Минимум:

- Telegram profile;
- source DOCX;
- extracted analysis;
- payment receipt/TXID;
- quote/invoice/payment metadata;
- handwriting assets;
- SVG/NC/compilation artifacts;
- ZIP archives;
- delivery location/messages;
- order/audit events;
- device events/local agent logs.

Удаление ZIP не означает удаление финансовых или исходных данных. Индивидуальный почерк не удаляется с заказом. Полная Telegram-переписка не архивируется без отдельной причины.

Подготовь owner-facing procedure для удаления/анонимизации пользовательских данных с учётом финансовой истории и backups. Юридические сроки владелец подтверждает отдельно.

## 17. Логи

Pino production logs:

- структурированный JSON;
- request/correlation ID;
- event/job/order public ID только при необходимости;
- стабильный error code;
- duration/status;
- redaction authorization/cookie/token/password/database URL/card/storage/exchange/agent secrets;
- request/response body не логируется целиком;
- document/receipt text, raw Telegram updates, signed URLs и NC content не логируются;
- stack trace только server-side для unexpected error;
- log level управляется ENV;
- retention и доступ ограничены.

Проверь redaction тестами на реальных shapes всех adapters, а не только synthetic object.

## 18. Метрики

Минимальные operational metrics без high-cardinality personal labels:

### HTTP/Telegram

- request/update rate;
- latency/error rate;
- webhook rejected/duplicate updates;
- notification failures;
- rate-limit hits.

### Database/jobs

- DB connectivity/pool saturation;
- pending/running/failed jobs;
- oldest job age;
- retries/dead jobs;
- outbox lag;
- worker heartbeat.

### Files/compiler

- upload validation failures by code;
- renderer duration/failures;
- compiler duration/queue;
- artifact sizes;
- missing glyph/unsupported feature counts;
- storage errors.

### Payments

- issued/expired invoices;
- under-review age;
- confirmation/rejection counts;
- expiry/confirm race conflicts;
- rate provider errors/staleness.

### Production/agent

- production queue length/oldest age/deadline risk;
- NC validation failures;
- device heartbeat age;
- assignment states;
- GRBL errors/alarms;
- reconciliation count;
- execution durations/failures.

Не использовать Telegram ID, username, document filename, full order ID, TXID или storage key как metric label.

## 19. Alerts

Обязательные actionable alerts:

- backend/readiness unavailable;
- PostgreSQL unavailable/pool exhausted;
- migrations failed;
- oldest critical job/outbox lag выше threshold;
- repeated worker crash/job failure;
- storage upload/download/delete failures;
- renderer/compiler failure spike;
- payment under review слишком долго;
- invoice expiry job not running;
- archive delete failures;
- plotter agent offline во время active assignment;
- GRBL alarm/reconciliation required;
- backup/restore verification overdue;
- secret/credential authentication failures spike;
- disk/temp/cache nearing limit.

Каждый alert имеет owner, severity, threshold, notification channel и runbook link. Не создавай alert без действия оператора.

## 20. SLO и capacity assumptions

Для малого сервиса зафиксируй реалистичные цели, не enterprise SLA:

- backend availability target;
- Telegram response latency для синхронных команд;
- максимальный age queued analysis/compiler jobs;
- payment review operational target;
- archive generation target;
- agent heartbeat/offline detection;
- acceptable data loss RPO и recovery RTO.

Значения утверждает владелец после load tests и реальной операционной способности. Не обещай клиенту production deadline только на основании технического SLO.

## 21. Load и resource tests

Тестируй representative, а не бессмысленный высокий RPS:

- параллельные Telegram updates;
- несколько одновременных DOCX uploads в пределах limits;
- ZIP bomb/security rejection;
- LibreOffice/Compiler memory и timeout;
- storage streaming;
- pricing/payment concurrency;
- job backlog/restart recovery;
- archive streaming large order;
- production queue ordering;
- agent event/progress throttling.

Измерь CPU, memory, DB connections, temp disk, storage bandwidth и job latency. По результатам установи worker concurrency/limits.

Plotter физически один: load test не запускает несколько hardware runs. Device protocol тестируется simulator-ом.

## 22. Failure/chaos scenarios

Проверить контролируемо:

- Railway restart во время Telegram update;
- restart во время analysis/compiler/archive job;
- PostgreSQL временно недоступна;
- object storage timeout/partial stream;
- LibreOffice завис/отсутствует;
- exchange provider timeout/invalid rate;
- confirm payment одновременно с expiry;
- webhook duplicate/out-of-order update;
- worker lease expiry;
- agent offline до/после physical start;
- lost final agent event/HTTP response;
- GRBL alarm/disconnect;
- corrupted local agent journal;
- archive delete race/download;
- secret revoked/rotated.

Результат каждого сценария: нет двойной оплаты/печати/удаления, состояние либо восстановлено, либо явно `RECONCILIATION_REQUIRED/FAILED` с runbook.

## 23. Security review

### Authentication/authorization

- Telegram admin ID проверяется на backend для каждой операции;
- client ownership/IDOR tests для order/file/invoice/archive/delivery;
- agent credential/device scope;
- signed URLs выдаются после authorization;
- public IDs непредсказуемы, но не заменяют permission check.

### Input/files

- DTO whitelist/forbid extra fields;
- body/file size limits;
- DOCX ZIP/XML safety;
- PDF validation/quarantine;
- no arbitrary URL fetch;
- filenames/path traversal/Zip Slip;
- SVG escaping;
- NC strict allowlist/workspace validation.

### Network/platform

- HTTPS only;
- webhook secret;
- CORS выключен либо allowlisted;
- safe headers;
- proxy trust настроен только под Railway;
- rate limits для webhook/client/admin/agent;
- no debug endpoints/Prisma Studio in production;
- no remote shell/raw GRBL endpoint.

### Data/secrets

- secret scan;
- log redaction;
- private bucket;
- credential rotation/revocation;
- least privilege;
- retention/privacy.

### Dependencies

- `npm audit --omit=dev`;
- review direct/runtime dependencies и advisories;
- lockfile integrity;
- abandoned/native packages assessment;
- licenses при необходимости;
- не считать отсутствие audit findings полной security guarantee.

Critical/high findings исправляются до go-live либо функция выключается.

## 24. Runbooks

Подготовь короткие пошаговые документы:

- deploy;
- rollback app version;
- migration failure;
- database restore;
- storage outage/orphan reconciliation;
- Telegram webhook/token rotation;
- payment review/refund record;
- stuck/failed jobs;
- LibreOffice/compiler failure;
- archive regeneration/delete failure;
- delivery correction;
- agent offline;
- GRBL alarm/emergency abort;
- lost connectivity/reconciliation/reprint;
- credential compromise/rotation;
- disable risky feature flag.

Каждый runbook содержит prerequisites, безопасные команды, expected result, verification, rollback/escalation и запреты на destructive broad commands.

## 25. CI gates

Обязательные проверки pull request/release:

```text
npm ci
npm run lint
npm run format:check
npm run typecheck или npm run build
npm test
npm run test:e2e
npm run prisma:generate
migration from clean PostgreSQL
git diff --check
secret scan
```

Дополнительно по модулям:

- pricing/payment concurrency;
- file/storage security;
- compiler golden/invariants;
- NC parser/workspace/golden;
- archive retention;
- agent protocol/simulator/restart.

Не добавляй script в checklist, если package.json его не содержит. Исправь scripts/docs, а не скрывай пропуск.

## 26. Release artifacts

Release должен иметь:

- commit SHA/version;
- dependency lockfile;
- migration list/checksum;
- backend build;
- local agent build/checksum;
- compiler/plotter/protocol schema versions;
- release notes;
- known limitations;
- rollback target;
- test/acceptance summary без секретов.

Agent binary/package перед установкой проверяется по checksum. Автоматический self-update не включается.

## 27. Production smoke test

После deploy без реальных денежных потерь/опасного движения:

1. Health/readiness.
2. Database migration version.
3. Telegram `/start` и admin guard.
4. Test DOCX upload/analyze в отдельном тестовом заказе.
5. Storage upload/read/delete test object.
6. Pricing quote с утверждённой config.
7. Payment flow только безопасным тестовым/manual способом; не подтверждать реальную оплату без перевода.
8. Compiler preview.
9. NC validation без физического запуска.
10. Archive generation/download/delete с test retention override только в staging.
11. Delivery proposal test user/staging bot.
12. Agent heartbeat/simulator.

Реальный плоттер запускается только отдельным hardware acceptance/pilot runbook с оператором.

## 28. Go-live checklist

Перед включением production:

- owner ENV checklist заполнен без публикации значений;
- config validation проходит;
- migrations/backup/restore проверены;
- bucket private и storage test пройден;
- Telegram webhook проверен;
- admin ID правильный;
- payment реквизиты просмотрены владельцем;
- exchange rate/rounding проверены;
- pricing version опубликована;
- workers/jobs healthy;
- LibreOffice/fonts проверены;
- compiler golden suite пройдена;
- plotter profile verified;
- agent enrollment/credential rotation проверены;
- hardware pilot пройден;
- alerts/runbooks доступны;
- privacy/retention утверждены;
- known risks подписаны владельцем;
- rollback version известна.

Включай функции постепенно feature flags: Telegram intake -> pricing -> payments -> compiler -> manual production -> agent production. Не включай всё одновременно.

## 29. Rollback

Rollback plan должен различать:

- application rollback без schema incompatibility;
- feature disable;
- worker disable/drain;
- Telegram webhook disable;
- payment method disable;
- plotter gateway disable с возвратом к ручному этапу 7;
- data repair/reconciliation;
- restore database как крайняя операция.

Никогда не использовать `git reset --hard`, `prisma migrate reset`, `db push --force-reset` или broad storage delete в production runbook.

Перед rollback проверить совместимость старого приложения с уже применённой migration. Не откатывать финансовые/production события удалением строк.

## 30. Финальный комплект документов

Создай/обнови:

```text
docs/deployment/
  owner-env-checklist.md
  railway-deployment.md
  local-agent-installation.md
  release-checklist.md
  rollback.md

docs/operations/
  monitoring-and-alerts.md
  backup-and-restore.md
  incident-response.md
  telegram.md
  payments.md
  storage.md
  compiler.md
  plotter-agent.md

docs/security/
  security-review.md
  privacy-and-retention.md
  secret-rotation.md
```

Не создавай пустые файлы. Объединяй короткие runbooks, если отдельные документы не улучшают использование.

Обнови `implementation-status.md`: выполненное, выключенное, заблокированное и owner decisions.

## 31. Финальная проверка

Backend:

```text
npm ci
npm run lint
npm run format:check
npm test
npm run test:e2e
npm run build
npm run prisma:generate
npm run prisma:migrate:deploy
npm audit --omit=dev
git diff --check
```

Agent выполняет собственные install/lint/test/build/simulator команды.

Дополнительно:

- clean DB migration;
- production-like upgrade migration;
- backup/restore drill;
- storage recovery/reconciliation dry-run;
- env schema/example parity;
- secret scan files/history/release artifacts;
- dependency review;
- load/resource tests;
- failure/chaos suite;
- security/IDOR/file tests;
- hardware pilot acceptance;
- staging smoke;
- production smoke.

Непройденная проверка указывается как блокер, а не скрывается формулировкой «не запускалось».

## Критерии завершения

Этап завершён, только если:

1. Фактическая implementation matrix создана и не преувеличивает готовность.
2. `.env.example` и `.env.agent.example` полностью совпадают с runtime schemas и не содержат секретов.
3. Владелец получил точный owner ENV checklist: что вводить, где брать и как ротировать.
4. Railway deploy, migration и startup воспроизводимы.
5. Backup реально восстановлен в отдельную БД и проверен.
6. Object storage private, checksums/retention/reconciliation проверены.
7. Telegram webhook/admin authorization и rate limits проверены.
8. Payment/expiry concurrency и финансовые snapshots безопасны.
9. Compiler/NC invariants и hardware profile подтверждены.
10. Plotter agent проходит simulator, disconnect/restart и hardware pilot без duplicate/auto-resume.
11. Health, logs, metrics и actionable alerts работают.
12. Privacy/retention и secret rotation утверждены.
13. Нет непринятых critical/high security findings.
14. Load/failure tests подтверждают выбранные limits/concurrency.
15. Runbooks позволяют владельцу deploy, rollback и обработать основные incidents.
16. Staging и production smoke tests пройдены.
17. Все выключенные/заблокированные функции явно отражены в UI/docs/status.
18. Ни один production secret не находится в Git/history/release artifacts.

## Формат итогового отчёта

После завершения сообщи владельцу только:

- release version/commit;
- что включено и что выключено;
- какие проверки прошли;
- результаты backup/restore, load, security и hardware pilot;
- список имён ENV, которые владелец ещё должен заполнить отдельно для Railway и local agent;
- список автоматически генерируемых secrets без их значений;
- известные ограничения/риски;
- ссылки на deployment, rollback и incident runbooks;
- итоговый `GO` либо `NO-GO` с причинами.

Не показывай значения секретов в отчёте. После этого остановись и не начинай новые функции без отдельного решения владельца.

## Официальные источники

- [Railway documentation](https://docs.railway.com/)
- [NestJS deployment documentation](https://docs.nestjs.com/deployment)
- [Prisma production troubleshooting](https://www.prisma.io/docs/orm/more/production-troubleshooting)
- [PostgreSQL backup and restore](https://www.postgresql.org/docs/current/backup.html)
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/)
- [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
