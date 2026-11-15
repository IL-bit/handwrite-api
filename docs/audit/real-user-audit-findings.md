# HandWrite KGZ — фактический сквозной аудит

## 1. Паспорт аудита

| Поле                      | Значение                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| Дата                      | 2026-11-14, Asia/Bishkek                                                                             |
| Аудируемый commit         | `610af8f58aeaf66a9694dc43a1248559701f5fba` (`feat: complete resilient order creation flow`)          |
| Локальное окружение       | Windows, Node.js `25.2.1`, npm `11.6.2`, Python `3.14.0`                                             |
| Ожидаемый runtime проекта | Node.js `>=24.15 <25`; локальная версия не соответствует `engines`                                   |
| База и storage            | `DATABASE_URL`, `TEST_DATABASE_URL` и S3-переменные отсутствуют                                      |
| Telegram                  | bot token, admin ID, webhook secret и staging chat отсутствуют                                       |
| Нативные зависимости      | `soffice` отсутствует; Python handwriting worker возвращает `DEPENDENCY_MISSING: cv2`                |
| Ограничение безопасности  | Скомпрометированные значения со скриншота не использовались; секреты не печатались и не записывались |
| Изменения продукта        | Продуктовый код, Prisma schema и тесты не изменялись                                                 |

Аудит выполнен по доступному локальному окружению: baseline-команды, unit/agent-тесты, статический trace публичных входов, FSM, workers, outbox и UI callbacks. Реальное выполнение через PostgreSQL, S3 и Telegram было невозможно. Поэтому отсутствие runtime-доказательства никогда не отмечено как `WORKING`.

## 2. Executive summary

Полный заказ от `/start` до `COMPLETED` и архива **не пройден**.

Самый ранний доказанный разрыв находится перед созданием первого заказа на чистой БД: bootstrap создаёт тарифы, опубликованный прайс и системные шрифты, но не создаёт инструменты и носители. Readiness закономерно формирует блокирующие `MEDIA_MISSING` и `TOOL_MISSING`, а `startOrder()` не пускает клиента дальше.

Дополнительно bootstrap опасен для уже настроенного сервиса: при старте он принудительно активирует три manifest-тарифа, закрывает отличающиеся действующие версии, публикует hardcoded цены и целиком заменяет карты тарифов и рисунков. Это может отменить осознанные настройки администратора и изменить будущую цену после рестарта.

Даже после ручной настройки каталога остаются разрывы:

- USDT показывается по наличию wallet env, хотя settlement/evidence policies равны `null`, а exchange-rate adapter всегда недоступен;
- приём тетради, создание слота выдачи и подтверждение передачи администратором требуют slash-команд, внутренних UUID и version;
- финальный архив создаётся на `READY` после производства, до фактического `COMPLETED`; событие `delivery.confirmed.v1` никем не потребляется;
- часть outbox-событий не имеет consumer, а исчерпавшие retry jobs/outbox почти не видны в админском экране;
- `/health/ready` может вернуть `200`, когда каталог блокирует все заказы или обязательные workers/LibreOffice неработоспособны.

Сводка findings: **P0 — 2, P1 — 5, P2 — 3, P3 — 0**.

## 3. Ответ на главный вопрос

**Нет.** На чистом состоянии новый клиент не может начать корректный заказ: каталог не содержит обязательных media/tool сущностей. На существующем состоянии рестарт способен заменить опубликованные коммерческие настройки. Администратор также не может провести тетрадь и выдачу до конца только кнопками, без знания команд и копирования внутренних ID.

Доказать фактическую работу оплаты, PostgreSQL-транзакций, S3, Telegram delivery, LibreOffice, compiler, plotter emulator и restart recovery не удалось из-за отсутствия выделенного runtime-окружения. Эти части отмечены `UNVERIFIED`, а не `WORKING`.

## 4. Карта модулей и статусы

| Модуль                           | Публичная точка входа / caller            | Выход / consumer                   | Runtime-наблюдение                                                                 | Retry / ownership / restart                                            | Статус        | Findings                  |
| -------------------------------- | ----------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------- | ------------------------- |
| Config / main                    | `main.ts`, env validation                 | Nest app                           | build проходит; production validation останавливается без DB                       | shutdown hooks включены; production dependencies не входят в readiness | `PARTIAL`     | AUD-009                   |
| Health                           | `GET /health`, `/live`, `/ready`          | Railway healthcheck                | controller unit-тесты входят в зелёный unit baseline; реальный endpoint не запущен | проверяет DB, последнюю migration и storage                            | `PARTIAL`     | AUD-009                   |
| Prisma / migrations              | startup, workers, services                | PostgreSQL                         | DB отсутствует; migrate deploy не выполнялся                                       | constraints и 15 migrations найдены статически                         | `UNVERIFIED`  | —                         |
| Users                            | Telegram update → `UsersService`          | `User`                             | только unit-тесты; public chain не запускался                                      | Telegram ID unique; admin guard сверяет allowlist, роль и block        | `UNVERIFIED`  | —                         |
| Bot / transport                  | `POST /telegram/webhook`, polling/webhook | Telegram API, DB sessions          | webhook/runtime не запускался; 185 unit-тестов всего проекта зелёные               | update claim, retry, stale screen и in-memory rate limit есть          | `PARTIAL`     | AUD-004, AUD-008, AUD-010 |
| Catalog bootstrap                | application bootstrap                     | tariffs, fonts, pricing, readiness | статически отсутствует seed tool/media; dirty reconcile заменяет настройки         | advisory lock и metadata есть, но reconcile деструктивен               | `BROKEN`      | AUD-001, AUD-002          |
| Catalog query/admin/readiness    | Telegram buttons                          | order/pricing flow                 | runtime без DB невозможен                                                          | ownership admin; readiness обнаруживает missing media/tool             | `PARTIAL`     | AUD-001, AUD-002          |
| Orders                           | Telegram callbacks                        | persisted FSM/order events         | integration не запущен                                                             | ownership и idempotency присутствуют в коде                            | `UNVERIFIED`  | —                         |
| Document processing              | Telegram file → storage/job               | analysis, drawing notifications    | `soffice` отсутствует; DB/storage chain не запускался                              | DB worker с attempts/lease существует                                  | `UNVERIFIED`  | AUD-007, AUD-009          |
| Pricing / capacity               | analyzed order → quote                    | immutable quote/invoice            | unit-тесты зелёные, три runtime quote не пересчитаны                               | PostgreSQL advisory lock для reservation                               | `PARTIAL`     | AUD-002                   |
| Invoices                         | accepted quote                            | invoice/outbox/jobs                | DB chain не запускался                                                             | obligation keys и expiry job есть                                      | `UNVERIFIED`  | AUD-003, AUD-006          |
| Payments                         | receipt/hash → admin review               | order state, production event      | bank/USDT runtime не запускался                                                    | manual review и duplicate guards есть; USDT disabled                   | `PARTIAL`     | AUD-003, AUD-006, AUD-007 |
| Handwriting                      | Telegram PDF wizard                       | asset, release event               | worker health фактически упал: `cv2` отсутствует                                   | DB worker/retry есть; внешний Python runtime не готов                  | `UNVERIFIED`  | AUD-007, AUD-009          |
| Compiler                         | admin production card / slash command     | SVG/artifacts/outbox               | integration не запущен                                                             | persisted job/retry есть                                               | `UNVERIFIED`  | AUD-006, AUD-007          |
| Production                       | payment outbox / admin UI                 | jobs, NC, runs, delivery events    | agent unit-тесты зелёные; реальный order не дошёл                                  | reconciliation `PAID` without job есть                                 | `UNVERIFIED`  | AUD-007                   |
| Plotter gateway                  | `/agent/v1/*`                             | execution events                   | emulator с backend не запускался                                                   | credential guard, lease, replay/rate guards найдены                    | `UNVERIFIED`  | —                         |
| Plotter agent                    | CLI/simulator                             | gateway API                        | build, lint и 22 теста проходят                                                    | journal/process-lock/safety покрыты тестами                            | `UNVERIFIED`  | —                         |
| Delivery                         | production outbox, Telegram               | `COMPLETED`, notification          | public runtime не запускался; admin UI разрыв доказан кодом                        | persisted jobs/outbox, ownership checks                                | `UNREACHABLE` | AUD-004, AUD-005          |
| Archive                          | production completion event               | ZIP/storage/retention              | runtime не запускался; неправильная точка snapshot доказана кодом                  | persisted jobs и retention есть                                        | `BROKEN`      | AUD-005, AUD-007, AUD-010 |
| Support                          | Telegram menu + notifications             | ticket/messages                    | runtime не запускался                                                              | ownership/rate limits есть; admin inbox отсутствует                    | `PARTIAL`     | AUD-008                   |
| Storage                          | memory/S3 adapter                         | private object stream              | S3 credentials отсутствуют; memory adapter unit-тест зелёный                       | reconciliation command существует                                      | `UNVERIFIED`  | AUD-009                   |
| Workers / outbox / notifications | bootstrap timers                          | downstream modules / Telegram      | runtime с DB не запускался                                                         | persistent attempts есть, но orphan/exhausted visibility неполна       | `BROKEN`      | AUD-006, AUD-007          |

## 5. Интеграционные швы

| Шов                       | Статический trace                                       | Наблюдаемое выполнение                              | Статус        | Finding          |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------- | ------------- | ---------------- |
| Telegram → Users          | webhook → transport → bot → `upsertTelegramUser`        | нет staging bot/DB                                  | `UNVERIFIED`  | —                |
| Bot → Catalog             | `startOrder()` вызывает readiness и published queries   | чистый bootstrap не создаёт media/tools             | `BROKEN`      | AUD-001          |
| Catalog → Pricing         | pricing rules ссылаются на version/entity IDs           | bootstrap заменяет карты опубликованных rules       | `BROKEN`      | AUD-002          |
| Bot → Order               | callbacks вызывают owner-scoped services                | нет DB execution                                    | `UNVERIFIED`  | —                |
| Order → Document          | Telegram download → storage → document job              | нет Telegram/S3/LibreOffice                         | `UNVERIFIED`  | —                |
| Document → Drawing        | completed analysis → assessments/notification           | нет worker runtime                                  | `UNVERIFIED`  | —                |
| Document → Tool selection | content categories → per-category UI                    | нет worker runtime                                  | `UNVERIFIED`  | —                |
| Order → Capacity          | deadline/urgency → DB estimator → reservation           | нет DB runtime                                      | `UNVERIFIED`  | —                |
| Pricing → Quote           | pricing snapshot/checksum → quote                       | нет DB runtime                                      | `UNVERIFIED`  | AUD-002          |
| Quote → Invoice           | accepted quote → immutable invoice snapshot             | нет DB runtime                                      | `UNVERIFIED`  | —                |
| Payment → Order           | admin review transaction updates order                  | нет DB runtime                                      | `UNVERIFIED`  | AUD-003          |
| Payment → Production      | `payment.confirmed.v1` → production outbox worker       | consumer существует; execution отсутствует          | `UNVERIFIED`  | AUD-007          |
| Handwriting → Production  | hold release outbox → production worker                 | consumer существует; execution отсутствует          | `UNVERIFIED`  | AUD-007          |
| Order → Compiler          | selected current file/font/tools queried by compilation | нет DB/storage runtime                              | `UNVERIFIED`  | —                |
| Compiler → Production     | completed compilation → NC generation                   | execution отсутствует; completion outbox orphan     | `PARTIAL`     | AUD-006          |
| Production → Plotter      | verified profile/NC → gateway assignment                | нет gateway/emulator chain                          | `UNVERIFIED`  | —                |
| Production → Delivery     | `delivery.ready.v1` / notebook intake event             | consumer существует; UI admin path incomplete       | `PARTIAL`     | AUD-004          |
| Delivery → Order          | confirm/handover → `COMPLETED`                          | code path есть, public admin initiation unreachable | `UNREACHABLE` | AUD-004          |
| Completion → Archive      | archive listens to production completion at `READY`     | delivery completion event has no consumer           | `BROKEN`      | AUD-005          |
| Workers → Bot             | several job/outbox notification paths                   | exhausted state and orphan events incomplete        | `BROKEN`      | AUD-006, AUD-007 |

## 6. Baseline

| Команда                                      | Результат      | Доказательство                                          |
| -------------------------------------------- | -------------- | ------------------------------------------------------- |
| `npm run prisma:generate`                    | FAIL           | exit 1: `DATABASE_URL` отсутствует                      |
| `npm run format:check`                       | PASS           | Prettier: all matched files use style                   |
| `npm run lint`                               | PASS           | exit 0                                                  |
| `npm test`                                   | PASS           | 51 suites, 185 tests                                    |
| `npm run test:integration`                   | FAIL / BLOCKED | 6 suites не стартовали; `TEST_DATABASE_URL is required` |
| `npm run test:e2e`                           | FAIL / BLOCKED | 3 suites не стартовали; `TEST_DATABASE_URL is required` |
| `npm run build`                              | PASS           | Nest build и build-assets verification, exit 0          |
| `npm run security:secrets`                   | PASS           | supported secret signatures не найдены                  |
| `npm run config:validate`                    | FAIL / BLOCKED | `DATABASE_URL is required`                              |
| `npm run agent:build`                        | PASS           | exit 0                                                  |
| `npm run agent:test`                         | PASS           | 10 suites, 22 tests                                     |
| `npm run agent:lint`                         | PASS           | exit 0                                                  |
| `python -m unittest ...`                     | PARTIAL        | 6 tests discovered, 2 passed, 4 skipped                 |
| `python handwriting-engine/worker.py health` | FAIL           | `DEPENDENCY_MISSING`, module `cv2` absent               |
| `soffice --version`                          | FAIL / BLOCKED | executable absent                                       |

Зелёные unit-тесты не использованы как доказательство рабочего пользовательского пути.

## 7. JOURNEY-01…JOURNEY-10

| Journey                        | Фактический результат                                                       | Статус        | Evidence / blocker                                          |
| ------------------------------ | --------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------- |
| JOURNEY-01 Первый запуск       | `/start` через реальный Telegram не выполнен                                | `UNVERIFIED`  | нет staging bot/DB; тексты и menu изучены только статически |
| JOURNEY-02 Подготовка продаж   | чистый bootstrap оставляет blocking media/tool issues; UI не выполнен       | `BROKEN`      | AUD-001; DB отсутствует                                     |
| JOURNEY-03 Обычный заказ       | ни один заказ не дошёл до оплаты/production/completion                      | `UNVERIFIED`  | ранний clean-DB разрыв + нет runtime resources              |
| JOURNEY-04 Рисунки             | assessment/notification path найден, но не выполнен                         | `UNVERIFIED`  | нет DOCX renderer/DB/Telegram                               |
| JOURNEY-05 Тетрадь             | admin intake требует slash command и UUID/version                           | `UNREACHABLE` | AUD-004                                                     |
| JOURNEY-06 Собственный почерк  | wizard существует; engine health фактически не проходит локально            | `UNVERIFIED`  | отсутствуют Python dependencies и runtime storage/DB        |
| JOURNEY-07 Express             | DB estimator и reservation найдены; фактическая конкуренция не проверена    | `UNVERIFIED`  | нет PostgreSQL runtime                                      |
| JOURNEY-08 Ошибки/restart      | unit paths есть; реальные restart/storage/worker failures не выполнены      | `UNVERIFIED`  | нет runtime resources                                       |
| JOURNEY-09 Поддержка           | user/admin callbacks найдены; admin inbox отсутствует; delivery не проверен | `PARTIAL`     | AUD-008                                                     |
| JOURNEY-10 Второй пользователь | owner checks найдены в коде, но атаки через public entrypoint не выполнены  | `UNVERIFIED`  | нет двух staging personas/DB                                |

## 8. Findings

### AUD-001 — Clean bootstrap не создаёт инструменты и носители

- Severity: `P0`
- Status: `NOT_IMPLEMENTED`
- Modules: Catalog bootstrap, Catalog readiness, Bot
- Предусловие: чистая БД после migrations, production bootstrap включён.
- Шаг: запустить app, затем клиент нажимает «Оформить заказ».
- Ожидание: bootstrap создаёт минимум один активный носитель, один инструмент и явные опубликованные цены, включая допустимый `0`.
- Факт: manifest содержит tariffs, drawing prices и font releases, но не tools/media; bootstrap их не создаёт. Readiness явно создаёт blocking `MEDIA_MISSING` и `TOOL_MISSING`; `startOrder()` блокирует flow при `ready=false`.
- Влияние: основной заказ на чистом развертывании невозможен.
- Evidence: `catalog-bootstrap.manifest.ts`, `catalog-bootstrap.service.ts`; `catalog-readiness.service.ts:482-495,563-573`; `bot.service.ts:6328-6356`.
- Root cause: bootstrap manifest и reconcile реализованы не для полного продаваемого каталога.
- Workaround: администратор вручную создаёт media/tool и публикует все соответствующие цены через Telegram UI; runtime этого workaround не проверен.
- Связи: AUD-002, AUD-009.

### AUD-002 — Bootstrap перезаписывает ручные коммерческие настройки при рестарте

- Severity: `P0`
- Status: `BROKEN`
- Modules: Catalog bootstrap, Pricing
- Предусловие: администратор изменил/отключил manifest-тариф или опубликовал собственные tariff/drawing prices.
- Шаг: перезапустить backend.
- Ожидание: reconcile только добавляет отсутствующие системные данные и сохраняет пользовательские настройки.
- Факт: tariff upsert всегда пишет `isActive: true`; отличающаяся текущая версия закрывается и заменяется manifest-версией; `tariffPricesByVersion` строится заново только из трёх manifest-тарифов; drawing prices целиком заменяются manifest-матрицей; новая pricing version автоматически публикуется.
- Влияние: изменение цены после рестарта, потеря доступности пользовательского тарифа и отмена админского решения; риск денег и доверия.
- Evidence: `catalog-bootstrap.service.ts:228-306,335-377`.
- Root cause: seed/release migration смешана с постоянным startup reconciliation и использует destructive assignment вместо add-if-missing.
- Workaround: отсутствует безопасный автоматический. Можно вручную переопубликовать прайс после каждого рестарта, но следующий restart повторит проблему.
- Связи: AUD-001, AUD-009.

### AUD-003 — USDT рекламируется, но backend policy отключена

- Severity: `P1`
- Status: `NOT_IMPLEMENTED`
- Modules: Bot, Invoices, Payments
- Предусловие: владелец задаёт валидный `USDT_TRC20_WALLET`.
- Шаг: клиент подтверждает quote и нажимает «USDT TRC20».
- Ожидание: фиксируются проверяемый курс, rounding, сумма и политика evidence.
- Факт: кнопка зависит только от wallet env. `InvoicesModule` регистрирует disabled exchange adapter и `USDT_SETTLEMENT_POLICY=null`; `PaymentsModule` регистрирует `USDT_EVIDENCE_POLICY=null`; invoice issuance выбрасывает service unavailable до создания USDT invoice.
- Влияние: заявленный способ оплаты всегда заканчивается тупиком.
- Evidence: `bot.service.ts:389-390,7826-7834`; `invoices.module.ts:16-21`; `payments.module.ts:18`; `invoices.service.ts:681-689`; `payments.service.ts:234-237`.
- Workaround: не задавать USDT wallet и использовать банковскую карту.
- Связи: AUD-009.

### AUD-004 — Тетрадь и выдача недостижимы из штатного admin UI

- Severity: `P1`
- Status: `UNREACHABLE`
- Modules: Bot, Delivery, Production
- Предусловие: оплаченный notebook order или order в `READY`.
- Шаг: администратор открывает «Выдача».
- Ожидание: карточки с кнопками для intake, proposal, handover и понятными подтверждениями.
- Факт: экран возвращает строки с internal delivery UUID, enum status и version. Изменения доступны только командами `/notebook_intake`, `/delivery_propose`, `/delivery_handover` с ручным UUID/version/ISO. Кнопок для этих admin actions нет.
- Влияние: notebook production остаётся на media hold; стандартный заказ нельзя штатно довести до handover/`COMPLETED` без знания внутреннего протокола.
- Evidence: `bot.service.ts:5950-6023,6084-6120,6156-6184`; admin menu содержит только вход в список.
- Workaround: slash-команды с внутренними ID; это прямо запрещённый для целевого UX обход.
- Связи: AUD-005, AUD-010.

### AUD-005 — «Финальный» архив создаётся до финального статуса заказа

- Severity: `P1`
- Status: `BROKEN`
- Modules: Production, Delivery, Archive, Outbox
- Предусловие: производство завершено, заказ переходит в `READY`.
- Шаг: production worker публикует `production.completed.v1`; позже клиент подтверждает получение.
- Ожидание: archive строится из финальной версии `COMPLETED` или обновляется после delivery confirmation.
- Факт: ArchiveWorker потребляет production completion только при `order.status === READY`; snapshot прямо требует `OrderStatus.READY`. Delivery затем переводит order в `COMPLETED` и публикует `delivery.confirmed.v1`, но consumer этого event отсутствует.
- Влияние: archive manifest не представляет финальный lifecycle; completion seam формально разорван.
- Evidence: `production-run.service.ts:390-421`; `archive-worker.service.ts:250-283`; `archive-application.service.ts:404-414`; `delivery-application.service.ts:516-546`.
- Workaround: admin regenerate archive после delivery через slash command и internal order ID.
- Связи: AUD-004, AUD-006, AUD-010.

### AUD-006 — Outbox содержит события без consumer

- Severity: `P2`
- Status: `BROKEN`
- Modules: Invoices, Payments, Compiler, Delivery, Outbox
- Предусловие: соответствующая business transaction завершена.
- Шаг: дождаться обработки outbox.
- Ожидание: каждый event имеет владельца-consumer либо не записывается в outbox.
- Факт: producer найдены для `invoice.issued.v1`, `payment.submitted.v1`, `payment.rejected.v1`, `compilation.completed.v1`, `delivery.confirmed.v1`; consumer в проекте не найден. Для части функций уведомления отдельно идут через job tables, поэтому outbox остаётся perpetual pending.
- Влияние: бесконечный рост pending rows, ложная operational картина, невозможность доказать end-to-end completion.
- Evidence: поиск всех `eventType` producers/consumers в `src/modules`; consumers фильтруют другие конкретные типы.
- Workaround: нет; вручную помечать outbox обработанным нельзя считать штатным решением.
- Связи: AUD-005, AUD-007.

### AUD-007 — Исчерпанные workers/outbox почти не видны и не восстанавливаются из admin UI

- Severity: `P1`
- Status: `PARTIAL`
- Modules: Bot, document, payment, compiler, production, delivery, archive, notifications
- Предусловие: job/outbox достиг лимита attempts после повторяемой ошибки.
- Шаг: открыть «Состояние системы».
- Ожидание: admin видит каждый exhausted class, error code, age, entity и безопасный retry/reconcile action.
- Факт: экран считает только `documentJob PENDING`, `telegramNotification FAILED` и draft pricing. Он не показывает failed document jobs, payment/compiler/archive/delivery jobs, exhausted outbox, bot notifications, stuck processing, `PAID` without production, `READY` without delivery или `COMPLETED` without archive.
- Влияние: основной заказ может зависнуть без видимой причины и пути восстановления.
- Evidence: `bot.service.ts:4003-4027`; worker queries используют `attempts < 5/10` и перестают выбирать exhausted rows.
- Workaround: прямые SQL/логи и внутренние service calls; не подходит оператору.
- Связи: AUD-005, AUD-006, AUD-009.

### AUD-008 — У администратора нет inbox поддержки

- Severity: `P2`
- Status: `UNREACHABLE`
- Modules: Bot, Support, Telegram notifications
- Предусловие: есть open ticket; notification потеряно, устарело или недоступно.
- Шаг: администратор открывает admin menu.
- Ожидание: раздел «Поддержка» со списком ожидающих tickets.
- Факт: admin menu не содержит Support; admin может открыть ticket только по callback из конкретного notification. User inbox есть.
- Влияние: обращение может быть сохранено, но оператор не может штатно найти его повторно.
- Evidence: `keyboards/admin-menu.keyboard.ts`; callbacks `admin:support:*` существуют только для конкретного ticket.
- Workaround: искать старое notification-сообщение.
- Связи: AUD-007.

### AUD-009 — Readiness не отражает продаваемость и critical worker dependencies

- Severity: `P1`
- Status: `PARTIAL`
- Modules: Health, Catalog bootstrap/readiness, Telegram, document/handwriting workers
- Предусловие: DB/migration/storage доступны, но bootstrap failed, catalog blocked, Telegram/LibreOffice/worker dependency отсутствует.
- Шаг: вызвать `/health/ready`.
- Ожидание: `503` для состояния, в котором основной сервис не способен принять и провести заказ.
- Факт: endpoint проверяет только `SELECT 1`, одну hardcoded migration и storage health. Catalog bootstrap ловит ошибку и не роняет app. Catalog readiness, transport, worker flags/dependencies, LibreOffice и handwriting health не входят в ответ.
- Влияние: Railway может пометить deploy healthy, когда пользовательский путь не работает.
- Evidence: `health.controller.ts:38-83`; `catalog-bootstrap.service.ts:50-79`.
- Workaround: отдельные ручные smoke-команды после deploy.
- Связи: AUD-001, AUD-002, AUD-003, AUD-007.

### AUD-010 — Archive actions требуют slash-команд и внутренних ID

- Severity: `P2`
- Status: `UNREACHABLE`
- Modules: Bot, Archive
- Предусловие: есть ready archive.
- Шаг: администратор открывает «Архивы».
- Ожидание: карточка по public order number с Download, Confirm и Regenerate.
- Факт: список показывает archive UUID/order public ID, но не содержит buttons; download, confirmation и regeneration доступны только slash-командами с archive/download/order IDs.
- Влияние: retention и безопасное подтверждение скачивания требуют знания внутренней архитектуры.
- Evidence: `bot.service.ts:5839-5948`.
- Workaround: slash-команды.
- Связи: AUD-004, AUD-005.

## 9. UX клиента

Статически хорошие части: стартовое сообщение описывает услугу без внутренних терминов; main menu содержит заказ, историю, шрифты, тарифы, FAQ и поддержку; quote показывает line items и срок; stale callbacks имеют recovery screen; notebook и custom handwriting объясняют hold.

Нельзя подтвердить фактический Telegram rendering, edit/deactivate behavior и длину всех callbacks. Доказанные проблемы: clean catalog блокирует первый order; USDT-кнопка может вести в unavailable; завершение зависит от недостижимого admin flow.

## 10. UX администратора

Каталог и pricing имеют button/wizard paths, но runtime не выполнен. Delivery и Archive экраны раскрывают внутренние UUID/status/version и отправляют оператора к slash protocol. Support inbox отсутствует. System status не показывает большинство классов отказов.

## 11. Данные, FSM, outbox и workers

- Order FSM и optimistic updates присутствуют, но не выполнялись на PostgreSQL.
- Bootstrap нарушает ownership admin configuration на restart (AUD-002).
- Persistent jobs существуют для document/payment/compiler/archive/delivery; retry exhaustion не операционализирован (AUD-007).
- Producer → consumer matrix неполна (AUD-006).
- Archive привязан к production-ready snapshot, а не order-completed snapshot (AUD-005).

## 12. Безопасность

Подтверждено кодом/тестами, но не public runtime: webhook secret сравнивается constant-time; global ValidationPipe использует whitelist + forbid; agent routes используют credential guard и DTO; admin guard сверяет configured Telegram ID, DB role и block; ownership checks присутствуют в order/payment/support/delivery/archive services; security secret scan зелёный; логи имеют redact list.

`UNVERIFIED`: IDOR через реальные callbacks, S3 private ACL/presigned behavior, receipt/document MIME end-to-end, oversized body through proxy, two-user attacks, credential rotation, log redaction на реальном exception payload.

## 13. NOT_IMPLEMENTED и UNREACHABLE

- `NOT_IMPLEMENTED`: clean seed media/tools (AUD-001); работающий USDT settlement/evidence (AUD-003).
- `UNREACHABLE`: admin delivery/notebook actions (AUD-004); admin support inbox (AUD-008); archive actions (AUD-010).

## 14. UNVERIFIED и причины

- Clean и dirty PostgreSQL migration/reconcile: нет `DATABASE_URL`/`TEST_DATABASE_URL`.
- Все десять journeys через Telegram: нет staging token/admin/chat/webhook.
- S3 contract и orphan cleanup: нет тестового bucket credentials.
- DOCX render/analyze/A3: `soffice` отсутствует.
- Handwriting template/process: Python dependencies отсутствуют (`cv2`), 4 integration tests skipped.
- Bank payment review, quote expiry, duplicate hash/receipt: DB chain не стартовал.
- Compiler → SVG → NC: integration test blocked by DB.
- Plotter gateway + agent emulator: нет backend DB/runtime/device fixture connection.
- Restart/concurrency/long-running scenarios: нет постоянного runtime.
- Railway no-Docker deployment: нет доступа к staging service/variables/logs.
- Fixtures (valid A4, formatted, A3, drawings, corrupt, oversize DOCX; receipt PDF; handwriting PDF; TTF/asset): не отправлялись в public chain. Unit-тесты создают отдельные synthetic ZIP/PDF/font buffers, но они не считаются audit fixtures.

## 15. Что подтверждено полностью в доступной области

- TypeScript build и bundled asset verification проходят.
- Prettier, ESLint и secret signature scan проходят.
- 51 unit suites / 185 tests проходят.
- Plotter agent build, lint и 10 suites / 22 tests проходят.
- Memory storage contract проходит unit-тест.
- Публичные HTTP routes ограничены health, Telegram webhook и agent API; все AppModule imports прослежены.
- Продуктовый код во время аудита не изменён.

Это не означает, что соответствующие пользовательские модули имеют статус `WORKING`.

## 16. Критический путь

```text
clean migrations
  → bootstrap tariffs/fonts/pricing
  → media = 0, tools = 0
  → CatalogReadiness: MEDIA_MISSING + TOOL_MISSING
  → /start → «Оформить заказ»
  → «Оформление временно недоступно»
  → заказ не создан и полный путь не начинается
```

Если оператор вручную настраивает каталог, следующими доказанными рисками являются restart overwrite (AUD-002), USDT dead end (AUD-003), delivery/notebook slash-only operations (AUD-004) и неверная точка создания final archive (AUD-005).

## 17. Evidence appendix

### Карта startup providers/workers

- Startup: `CatalogBootstrapService`, `CompilerResourcesService`, `CatalogReadinessService`, `TelegramTransport`.
- Polling workers: document, payment, handwriting, compilation, production outbox, delivery, archive.
- Maintenance: plotter offline reconciliation.
- CLI operation: storage reconciliation.

### Producer → event → consumer

| Producer                     | Event                                  | Consumer                                           |
| ---------------------------- | -------------------------------------- | -------------------------------------------------- |
| Invoice issue                | `invoice.issued.v1`                    | **нет**                                            |
| Invoice expiry               | `invoice.expired.v1`                   | Telegram transport                                 |
| Payment submit               | `payment.submitted.v1`                 | **нет**; admin notification идёт через PaymentJob  |
| Payment review               | `payment.confirmed.v1`                 | ProductionOutboxWorker                             |
| Payment rejection            | `payment.rejected.v1`                  | **нет**; result notification идёт через PaymentJob |
| Handwriting activation       | `order.production-hold-released.v1`    | ProductionOutboxWorker                             |
| Compilation                  | `compilation.completed.v1`             | **нет**                                            |
| Production create (notebook) | `delivery.notebook-intake-required.v1` | DeliveryWorker                                     |
| Production finish            | `delivery.ready.v1`                    | DeliveryWorker                                     |
| Production finish            | `production.completed.v1`              | ArchiveWorker                                      |
| Delivery jobs                | `delivery.notification-requested.v1`   | Telegram transport                                 |
| Delivery completion          | `delivery.confirmed.v1`                | **нет**                                            |

### Safe timeline

1. Repository state checked: only three pre-existing untracked development documents; not modified.
2. Baseline executed without injecting credentials.
3. No DB migration/reset, S3 write, Telegram send, payment or physical plotter action executed.
4. Source/import/FSM/callback/worker/outbox trace completed.
5. Only the two audit Markdown outputs were added.

## 18. Post-remediation verification — 2026-11-15

Исторические результаты разделов 1–17 описывают состояние аудита до исправлений. После реализации remediation выделенная пустая Railway PostgreSQL была подключена через явный test-only allowlist без сохранения credentials в репозитории.

Подтверждено на реальной PostgreSQL:

- все 15 migrations применились с нуля; повторный `migrate deploy` сообщает об отсутствии pending migrations;
- `npm run test:integration`: 7 suites, 11 tests — PASS, включая сохранение и повторное чтение tool/media после пересоздания Nest-модуля;
- `npm run test:e2e`: 3 suites, 14 tests — PASS;
- конкурентные users/orders/payments/compiler/production сценарии и DB trigger неизменяемости verified plotter profile выполнены фактически;
- локально после исправлений: `npm test` — 52 suites / 192 tests, `build`, `lint`, `format:check` и `security:secrets` — PASS.

Во время удалённого прогона дополнительно исправлены bounded transaction waits/retry для payment, compiler и production, безопасный explicit allowlist удалённой test database, а также изоляция polling workers от Jest lifecycle.

PostgreSQL migration/integration/e2e больше не относятся к `UNVERIFIED`. Полный пользовательский заказ всё ещё нельзя объявить фактически пройденным без Telegram staging, S3 contract, LibreOffice, handwriting runtime, compiler/plotter runtime и платёжных fixtures.
