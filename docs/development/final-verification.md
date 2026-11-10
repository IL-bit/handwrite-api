# Финальная проверка этапов 0–10

## Назначение

Этот документ — ТЗ на независимый итоговый аудит проекта HandWrite.

Задача проверки: установить по фактическому коду, migrations, тестам и внешним acceptance-проверкам, какие этапы действительно завершены, какие выполнены частично, какие не реализованы и какие заблокированы решениями владельца или инфраструктурой.

Это не этап реализации. Во время проверки запрещено исправлять код, форматировать файлы, устанавливать новые зависимости, создавать migrations, менять ENV, выполнять deploy, подтверждать платежи и запускать плоттер. Любые исправления выполняются отдельной задачей после утверждения отчёта.

## Роль аудитора

Ты работаешь как независимый Senior/Staff Engineer и production reviewer.

Не доверяй:

- названиям коммитов;
- `implementation-status.md` без проверки;
- наличию файла или класса как доказательству завершения;
- unit-тестам как доказательству интеграционной готовности;
- сгенерированному Prisma Client, если текущая `schema.prisma` не проходит validation;
- документации, если фактический код ей противоречит;
- словам «готово», если тест не запускался в необходимой среде.

Каждый вывод должен иметь проверяемое доказательство: файл/строка, migration, команда с exit code, тест, конфигурация либо явно отсутствующий artifact.

## Правила работы

1. Сначала прочитай `AGENTS.md`, если он существует.
2. Проверь `git status` и не меняй существующие пользовательские изменения.
3. Не восстанавливай, не удаляй и не перезаписывай файлы.
4. Не используй destructive Git/Prisma/storage команды.
5. Не выводи значения секретов. Проверяй только наличие/отсутствие.
6. Не открывай `.env` целиком в отчёте.
7. Не используй production DB/bucket/Telegram/payment/plotter для автоматического теста.
8. Integration/e2e запускай только с явно выделенной test PostgreSQL.
9. Hardware-тесты не запускай без владельца и утверждённого safety runbook.
10. Если проверка невозможна, ставь `NOT_VERIFIED`, а не `PASSED`.
11. Если код существует, но не собирается или нарушает критический invariant, ставь `BROKEN`.
12. После аудита сохрани только отчёт; код не исправляй.

## Статусы

Используй только эти статусы:

| Статус            | Значение                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `DONE`            | Реализация существует, обязательные автоматические и внешние проверки выполнены                       |
| `PARTIAL`         | Существенная часть реализована, но часть требований отсутствует                                       |
| `NOT_IMPLEMENTED` | Требуемого модуля/поведения нет                                                                       |
| `BLOCKED`         | Реализация намеренно остановлена из-за отсутствующего решения, credential, provider или hardware data |
| `NOT_VERIFIED`    | Код существует, но требуемую проверку нельзя было выполнить в текущей среде                           |
| `BROKEN`          | Реализация/схема/сборка/критический тест фактически не работает                                       |
| `OUT_OF_SCOPE`    | Требование было явно и обоснованно исключено утверждённым решением                                    |

Не используй проценты готовности: они скрывают критические блокеры.

## Итоговый результат

Создай:

```text
docs/development/final-audit-report.md
```

Отчёт должен содержать:

1. `GO` или `NO-GO`.
2. Критические блокеры.
3. Таблицу этапов 0–10.
4. Доказательства по каждому этапу.
5. Результаты всех запущенных команд с exit code.
6. Что не удалось проверить и почему.
7. Отсутствующие ENV — только имена переменных.
8. Неутверждённые бизнес-решения.
9. Внешние проверки Railway/S3/Telegram/LibreOffice/payment/hardware.
10. Рекомендованный следующий шаг в порядке критичности.

## 1. Снимок репозитория

Зафиксируй без изменений:

```text
current branch
HEAD commit
git status --short
Node.js version
npm version
package version
OS
наличие package-lock.json
список migrations
список src/modules
список test suites
наличие local agent
наличие deployment/operations/security docs
```

Команды:

```powershell
git status --short --branch
git log -10 --oneline
node --version
npm --version
Get-Content package.json -Raw
rg --files src prisma test apps docs
```

Не включай полный environment dump.

## 2. Проверка документации этапа 0

Проверь наличие и непротиворечивость:

- architecture overview/modules/database/events/storage/compiler/plotter;
- order, pricing, payment, production и delivery lifecycles;
- ADR;
- roadmap;
- open questions;
- environment/testing/status docs;
- ТЗ этапов 1–10.

Проверки:

- относительные Markdown-ссылки существуют;
- code fences сбалансированы;
- README не утверждает устаревший статус;
- архитектура соответствует фактическим модулям;
- открытые вопросы не помечены решёнными без decision record;
- документация не содержит секретов/реальных реквизитов.

Этап 0 может быть `DONE`, даже если код последующих этапов отсутствует, но документация должна честно говорить об этом.

## 3. Глобальные автоматические проверки

Запускай в текущем worktree только команды, которые не изменяют tracked files.

```text
npm run lint
npm run format:check
npm test
npm run build
npm run prisma:generate
npx prisma validate
git diff --check
npm audit --omit=dev
```

Правила:

- для `prisma generate/validate` разрешён безопасный фиктивный синтаксически корректный `DATABASE_URL`, если команда не подключается к БД;
- `npm audit` требует сеть; при отсутствии сети ставь `NOT_VERIFIED`;
- не запускай `npm run format`;
- не запускай `npm ci` в рабочем каталоге с пользовательскими изменениями; при необходимости используй чистый временный clone/worktree;
- build success со старым generated client не заменяет `prisma validate`;
- warning unsupported Node.js version является отдельным blocker/limitation.

Для каждой команды запиши:

```text
command
exit code
passed/failed/not run
краткая причина
```

## 4. Prisma и migrations

Проверь отдельно:

- `schema.prisma` проходит `prisma validate`;
- все relation types ссылаются на существующие models;
- generated client соответствует текущей schema;
- migration directories упорядочены и не дублируются;
- каждая модель этапов имеет migration;
- нет models только в schema без migration;
- нет migration с отсутствующим runtime code;
- check constraints, partial indexes и immutable triggers действительно присутствуют;
- `prisma db push` не используется как production workflow.

Обязательно выявляй dangling relations, stale generated client и частично начатый следующий этап.

### Clean-database migration

Только при наличии `TEST_DATABASE_URL`, указывающего на выделенную test database:

1. Проверить host/database name и запретить production-like target.
2. Применить migrations на пустую test DB.
3. Запустить `prisma generate`.
4. Выполнить integration suite.
5. Проверить constraints/indexes/triggers.

Если dedicated DB отсутствует — `NOT_VERIFIED`, не создавай её автоматически в production infrastructure.

## 5. Этап 1 — базовая инфраструктура

Проверь:

- NestJS bootstrap;
- Node.js 24 LTS constraint;
- typed ENV validation;
- DTO global validation policy;
- Pino/request ID/redaction;
- global exception filter;
- Prisma/PostgreSQL adapter;
- health `200/503`;
- graceful shutdown;
- `.env.example` без секретов;
- unit/integration/e2e infrastructure;
- Railway instructions.

Доказательства:

- config/logger/error/health tests;
- build/lint/format;
- `prisma validate/generate`;
- clean DB migration;
- health e2e с доступной и недоступной DB.

Если Node runtime не соответствует `package.json.engines`, автоматические проверки могут быть полезны, но этап остаётся `NOT_VERIFIED` на целевом runtime.

## 6. Этап 2 — UsersModule и BotModule

Проверь:

- Telegram user upsert без дубликатов;
- `telegramId` без потери точности;
- roles/client/admin/blocking;
- server-side admin guard;
- `/start`, `/help`, `/cancel`;
- client/admin menus;
- callback acknowledgement;
- durable update idempotency/retry/lease;
- webhook secret и production polling prohibition;
- graceful shutdown;
- fake Telegram tests;
- отсутствие бизнес-логики заказов в handlers.

Integration/e2e без PostgreSQL не считать выполненными.

## 7. Этап 3 — Orders, Storage и DOCX

Проверь:

- один active draft;
- ownership/IDOR/optimistic version;
- order state transitions/audit;
- Telegram draft flow;
- streaming upload/size/checksum;
- S3 production adapter и memory fake;
- server-generated object keys;
- ZIP/OOXML/XML safety;
- path traversal/zip bomb limits;
- document analysis;
- LibreOffice -> PDF page count;
- A3 consent, связанный с analysis version;
- replacement/cancel cleanup;
- durable analysis/notification jobs.

Обязательные внешние проверки:

- `soffice` в production-like environment;
- golden page count;
- private S3-compatible bucket contract;
- Railway temp/storage limits.

Если LibreOffice или S3 не проверены, этап максимум `NOT_VERIFIED/PARTIAL`, даже при unit-тестах.

## 8. Этап 4 — Catalog, Pricing и Invoice(DRAFT)

Проверь:

- versioned tariffs/tools/media/handwriting metadata;
- admin publish workflow;
- immutable published pricing version/checksum;
- Decimal arithmetic;
- line-item breakdown;
- current analysis/catalog validation;
- custom handwriting ownership;
- quote version/expiry/invalidation;
- idempotent acceptance;
- immutable `Invoice(DRAFT)` snapshot;
- отсутствие hardcoded неутверждённых production prices;
- concurrency publish/accept/promo limits, если promo реализован.

Отдельно проверь approved pricing decision document. Если production version не может быть опубликована из-за открытых правил, ставь `BLOCKED`, даже если engine реализован.

## 9. Этап 5 — Payments

Проверь:

- immutable invoice issuance/replacement;
- obligation keys;
- card/USDT conditional configuration;
- exchange rate adapter или fail-closed disabled state;
- Decimal rate/rounding;
- 10-minute durable expiry;
- review policy;
- bounded private PDF receipt;
- manual admin confirmation/rejection;
- atomic confirm/expire/reject races;
- surcharge/payment hold;
- source cleanup eligibility;
- notification/outbox jobs;
- no private key/seed phrase.

Обязательные внешние/owner решения:

- card/wallet;
- rate provider/max age/rounding;
- under/overpayment/refund;
- TXID/evidence rules;
- receipt/source retention.

Наличие fail-closed кода без утверждённых реквизитов означает `BLOCKED`, а не production `DONE`.

## 10. Этап 6 — Compiler prototype

Проверь:

- immutable compilation input/checksum;
- versioned normalized document/IR;
- millimeter layout;
- handwriting asset/version/checksum;
- Unicode/missing glyph behavior;
- vector layers/tool mapping;
- platform-neutral toolpath state machine;
- deterministic optimizer;
- idle distance не увеличивается;
- geometry fingerprint/draw distance сохраняются;
- safe deterministic SVG;
- artifacts/manifest/result/statistics;
- job lease/retry/idempotency;
- limits/timeouts;
- supported-features document;
- отсутствие production NC/G-code.

Обязательные проверки:

- compiler unit/golden/invariant suite;
- clean DB migration;
- PostgreSQL job concurrency;
- storage publication;
- deterministic checksums в двух чистых запусках;
- representative benchmark;
- реальные fixtures и утверждённый handwriting asset.

Если Prisma schema невалидна либо migration не применяется, этап `BROKEN/NOT_VERIFIED`, даже если 72 unit-теста проходят.

## 11. Этап 7 — ProductionModule и NC

Не считать этап реализованным по наличию будущих relation fields в Prisma.

Проверь наличие:

- `ProductionModule` runtime code;
- `PlotterProfile` model + migration;
- `ProductionJob/Run/Operation` models + migration;
- MediaPlacement/WorkspaceValidator;
- GCodeGenerator + strict parser/round-trip validator;
- NC per page/tool;
- production manifest;
- queue deadline/slack/aging/manual rank;
- Telegram admin UI;
- reprint flow;
- operator checklist;
- golden/property/concurrency tests;
- verified hardware profile и acceptance report.

Dangling schema references без models/migration означают `BROKEN`, не `PARTIAL`.

Без real hardware acceptance production NC остаётся `BLOCKED`, даже если generator реализован.

## 12. Этап 8 — ArchiveModule и DeliveryModule

Проверь наличие:

- ArchiveModule runtime code/migration;
- immutable source snapshot;
- streaming ZIP;
- manifest/report/checksums;
- receipt privacy policy;
- admin-only download;
- надёжное подтверждение первого скачивания;
- delete after 48h;
- regeneration/version history;
- exact object-key deletion;
- Delivery/Proposal models/module;
- client ownership/admin guard;
- timezone/proposal/reminder flow;
- notebook intake/custody;
- handover/client confirmation/completion policy;
- retention/privacy/concurrency/e2e tests.

Одни ТЗ/architecture docs означают `NOT_IMPLEMENTED`.

## 13. Этап 9 — PlotterGateway и local agent

Проверь наличие:

- backend `PlotterGatewayModule`;
- отдельный local agent build;
- device/credential/assignment/event migrations;
- enrollment/rotation/revocation;
- outbound HTTPS protocol;
- preassigned device, lease/fencing, `ARMED` и execution lock;
- scoped artifact download;
- local manifest/profile/checksum/G-code validation;
- один подтверждённый GRBL transport;
- protocol parser/backpressure;
- local journal/completion receipt;
- pause/abort/emergency/reconciliation;
- simulator/fault tests;
- Windows install/runbooks;
- hardware rollout 9A–9E.

Без backend module и agent приложения этап `NOT_IMPLEMENTED`. Без hardware transport acceptance — максимум `BLOCKED/NOT_VERIFIED`.

## 14. Этап 10 — production readiness

Проверь наличие и фактическое выполнение:

- implementation matrix;
- `.env.example` parity с backend schema;
- `.env.agent.example` parity;
- owner ENV checklist;
- Railway deployment/runbook;
- migrations/pre-deploy timeout;
- healthcheck и continuous monitoring;
- backup/restore drill;
- object storage recovery/reconciliation;
- privacy/retention audit;
- secret rotation;
- metrics/alerts;
- load/resource tests;
- failure/chaos tests;
- security review;
- deployment/rollback/incident runbooks;
- staging/production smoke tests;
- go-live sign-off.

Наличие `stage-10-production-readiness.md` без этих artifacts означает `NOT_IMPLEMENTED`.

## 15. ENV audit

Сравни:

```text
src/config/env.validation.ts
src/config/app.config.ts
все process.env/ConfigService usages
.env.example
.env.agent.example
docs/development/environment.md
docs/deployment/owner-env-checklist.md
Railway variables names без значений
```

Найди:

- runtime variable без schema/example/docs;
- example variable, которую код не читает;
- secret с реальным примером;
- production feature без conditional requirements;
- устаревшее имя/дублирующий alias;
- business rule, ошибочно помещённый только в ENV;
- backend и agent variables, смешанные в одном файле;
- значение, которое должен дать владелец, но оно не перечислено;
- secret, который система должна генерировать, но документ просит придумать вручную.

В отчёте показывай только имена отсутствующих переменных.

## 16. Security audit

Проверь минимум:

- admin authorization на каждом callback/command;
- IDOR order/file/invoice/archive/delivery;
- DTO whitelist/extra fields;
- rate limits;
- secret/log redaction;
- DOCX/PDF/ZIP/SVG safety;
- signed URL authorization/TTL;
- storage private;
- pricing/payment idempotency;
- G-code/workspace allowlist;
- agent credential scope;
- отсутствие remote shell/raw G-code endpoint;
- dependency audit;
- secrets в current tree и Git history.

Не выводи найденный secret. Укажи тип, файл и необходимость немедленной rotation.

## 17. Проверки, требующие владельца/внешней среды

Собери отдельную таблицу:

| Проверка                   | Требуется                        | Статус | Следующее действие |
| -------------------------- | -------------------------------- | ------ | ------------------ |
| Node.js 24 LTS             | локальная/CI среда               |        |                    |
| PostgreSQL integration/e2e | `TEST_DATABASE_URL`              |        |                    |
| Clean migration            | выделенная test DB               |        |                    |
| Railway deploy             | проект/domain                    |        |                    |
| Telegram webhook           | bot token/admin ID/domain/secret |        |                    |
| LibreOffice golden render  | `soffice` + fonts                |        |                    |
| S3 contract                | private test bucket              |        |                    |
| Payment flow               | утверждённые реквизиты/rules     |        |                    |
| Exchange rate              | approved provider/key/rules      |        |                    |
| Compiler benchmark         | fixtures/handwriting asset       |        |                    |
| NC/hardware                | verified GRBL profile            |        |                    |
| Local agent                | Windows laptop/transport         |        |                    |
| Backup/restore             | Railway DB access                |        |                    |
| Production smoke           | staging/production access        |        |                    |

Без результата ставь `NOT_VERIFIED/BLOCKED`, не `DONE`.

## 18. Формат таблицы этапов

```markdown
| Этап | Статус | Что найдено | Что проверено | Что отсутствует/сломано | Доказательства      |
| ---- | ------ | ----------- | ------------- | ----------------------- | ------------------- |
| 0    | DONE   | ...         | ...           | ...                     | file:line / command |
```

Для каждого этапа обязательно укажи:

- runtime code;
- migration/data model;
- unit tests;
- integration/e2e;
- external/manual acceptance;
- configuration/docs;
- blockers.

## 19. Критичность findings

Используй:

- `P0`: риск потери денег/данных, опасного движения плоттера, secret leak или невозможность build/migrate/start;
- `P1`: ключевой flow не работает или не проверен в необходимой среде;
- `P2`: неполная эксплуатация, документация, observability или edge case;
- `P3`: низкорисковое качество/удобство.

Примеры `P0`:

- Prisma schema невалидна;
- migration нельзя применить;
- invoice можно подтвердить дважды;
- file/NC выходит за workspace;
- production secret в Git;
- backend повторно назначает уже исполняемый physical job;
- broad storage delete.

## 20. GO/NO-GO

Итог `GO` допустим только если:

- нет `P0/P1`;
- этапы, включённые в production, имеют `DONE`;
- выключенные этапы действительно fail-closed и не обещаются пользователю;
- migrations/backup/restore проверены;
- required external acceptance выполнен;
- owner ENV заполнен без раскрытия секретов;
- rollback/runbooks существуют.

Иначе итог `NO-GO` с конкретным минимальным перечнем действий до повторного аудита.

Допускается ограниченный `GO` только для явно урезанного scope, например Telegram intake без payments/production. В отчёте точно перечисли включённые и выключенные функции.

## 21. Итоговый ответ пользователю

После создания `final-audit-report.md` сообщи кратко:

- `GO` или `NO-GO`;
- какие этапы `DONE`;
- какие `PARTIAL/BROKEN/NOT_IMPLEMENTED/BLOCKED`;
- P0/P1 findings;
- какие проверки не запускались;
- следующий минимальный шаг.

Не исправляй найденные проблемы в рамках этого аудита. Остановись и дождись решения владельца.

## Критерии завершения аудита

Аудит завершён, если:

1. Проверены все этапы 0–10.
2. Каждый статус подкреплён доказательством.
3. Все доступные non-destructive команды запущены.
4. Отдельно отмечены отсутствующие DB/network/provider/hardware проверки.
5. Prisma schema и migration chain проверены независимо от build.
6. ENV/schema/example/docs сверены.
7. Secrets не раскрыты.
8. Код не изменён.
9. Создан только audit report.
10. Итог содержит честный `GO/NO-GO` и приоритетные действия.
