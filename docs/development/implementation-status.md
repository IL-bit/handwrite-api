# Статус реализации

Обновлено: 2026-11-15.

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
- `CatalogModule`: versioned tariffs, tools, media types, preset/custom handwriting metadata, ownership/active filtering и audit admin operations.
- `PricingModule`: строгая schema v1 для JSON rules, immutable publish workflow с checksum, Decimal pipeline, line-item breakdown и server-side quote assembly.
- `InvoicesModule`: идемпотентное принятие актуального quote и immutable `Invoice(DRAFT)` price snapshot без платёжных полей.
- `InvoicesModule` этапа 5: immutable issuance/replacement/expiry, obligation keys, surcharge adjustments и атомарные jobs/outbox.
- `PaymentsModule`: bounded private PDF receipt, manual review, idempotent confirmation/rejection, durable expiry worker и payment hold.
- SQL migration этапа 5 с check constraints, partial unique indexes и triggers для immutable invoice/payment evidence.
- Миграция этапа 4 с monetary checks, restrictive FK, partial unique indexes и DB triggers для immutable pricing/quote/invoice snapshots.
- Типизированные Telegram admin-команды управления каталогами и draft/edit/preview/validate/publish прайса с повторной admin-проверкой и явным checksum confirmation.
- Инвалидация offered quote и отмена draft invoice при изменении заказа или замене DOCX.
- `CompilerModule`: immutable compilation snapshot, PostgreSQL-backed job/lease, checksum validation и private artifact publication.
- `NormalizedDocument v1`, millimeter PageLayout, официальные contour-ассеты Inter/Montserrat, тестовый prototype asset, vector layers, platform-neutral toolpath и deterministic nearest-neighbor optimizer.
- Safe per-page SVG preview, manifest/result/statistics, simulation estimate и owner/admin artifact checksum verification.
- Миграция этапа 6 с versioned handwriting/config records, compilation/artifact/job tables, constraints, partial indexes и immutable snapshot triggers.
- Документированный compiler supported subset; base `CompilationArtifact` по-прежнему не содержит NC, production artifacts отделены.
- `ProductionModule`: idempotent paid-order queue, explainable deadline/service/aging ordering, manual rank audit и initial/reprint jobs.
- Versioned `PlotterProfile` schema v1 с admin hardware checklist, checksum, одной active verified version и DB immutability.
- Rotation/translation placement, pre/post workspace and forbidden-zone validation, deterministic GRBL line generator и independent parser round-trip.
- Immutable NC artifacts per page/tool, production manifest, checksum-checked admin download service и calibrated duration model.
- Manual production run/operation state machine с обязательным safety checklist, единственным active run, abort/failure history и aggregate `READY` transition.
- Telegram admin read-only production queue; backend не содержит Serial/WebSocket/ESP32 transport.
- `ArchiveModule`: immutable source snapshot, deterministic streaming ZIP через `yazl`, canonical manifest/report, source SHA-256 validation, versioned private objects и regeneration.
- Admin download attempts отделяют stream completion от явного confirmation; только первое confirmation запускает идемпотентное удаление ZIP через 48 часов. Receipt policy — исключать PDF.
- `DeliveryModule`: versioned proposals/reminders/expiry, owner/admin authorization, `ADMIN_AND_CLIENT` completion, notebook intake/custody и explicit production media hold.
- Миграция этапа 8 с Archive/Download/Job, Delivery/Proposal/Job и `OrderStatus.COMPLETED`.
- Stage 9A `PlotterGatewayModule`: enrollment/rotation/revocation, heartbeat, preassigned claim, lease/fencing, dual start authorization, permanent execution lock, typed events, reconciliation и scoped artifacts.
- Catalog readiness одновременно показывает published/draft, сохраняет явные нули, разделяет scope стандартных/рисуночных заказов и ведёт к отдельной публикации draft.
- Catalog release `2026-11-15.1`: schema v3, тарифы `15/20/25`, allowance `ANY` `0/3/5`, тарифные доплаты `12/8/7`, четыре носителя, `BLUE_PEN`, коэффициенты Inter/Montserrat `1.1`, custom `1.0` и setup `0`.
- Runtime bootstrap заменён на Railway pre-deploy `migrate → catalog:release → catalog:verify`; повторный release с тем же checksum является read-only no-op.
- Создание tool/media в Telegram атомарно создаёт, активирует и публикует позицию с пятью категориями инструмента и operation-id idempotency.
- Встроенная поддержка: durable `SupportTicket`/`SupportMessage`, ownership, rate limits, идемпотентность Telegram update, ответ/закрытие администратора и доставка через `BotNotification`.
- Custom font fulfillment: versioned PDF template, bounded private client PDF, operator TTF validation/versioning и закрытый reviewed stroke-asset import. TTF сам по себе не активирует профиль.
- Pending custom profile доступен только владельцу для quote/payment; `HANDWRITING_NOT_READY` устойчиво блокирует compilation/production и снимается после активации asset без автоматического запуска плоттера.
- Отдельный `apps/plotter-agent`: process lock, atomic journal, independent NC validator, send-response engine и deterministic simulator. Реальный transport не выбран.

## Проверено

- Prisma Client generation.
- Production build.
- ESLint и Prettier check.
- Unit-тесты.
- Prisma schema generation.
- Offline production dependency audit: `npm audit --omit=dev --offline` reports 0; online advisory refresh remains required.
- Pricing table/invariant unit suite с тестовыми decimal rules.
- Backend unit suite: 190 тестов в 52 suites. Agent simulator/journal/security suite проверяется отдельно.

## Ожидает внешней проверки

- `test:integration` и `test:e2e` на выделенной PostgreSQL database через `TEST_DATABASE_URL`.
- Запуск именно на Node.js 24.15+ LTS: текущая локальная среда использует неподдерживаемый Node.js 25.
- Railway deploy и healthcheck после предоставления проекта/окружения Railway.
- Production webhook до предоставления bot username, token, публичного HTTPS URL, secret и Telegram ID администратора.
- PostgreSQL integration/e2e и применение миграции этапа 3: `TEST_DATABASE_URL` не задан.
- Применение миграции этапа 4 на чистом PostgreSQL и concurrency suites publish/accept: `TEST_DATABASE_URL` не задан.
- LibreOffice renderer/golden page count: `soffice` отсутствует в текущем окружении.
- S3 contract против реального private bucket и Railway spike: provider/bucket/credentials не предоставлены.
- PostgreSQL migration/concurrency suite этапа 5 и Telegram payment e2e: `TEST_DATABASE_URL`/утверждённый transport flow не предоставлены.
- PostgreSQL compilation job concurrency/storage publication/e2e и clean-database migration этапа 6: `TEST_DATABASE_URL` не задан.
- Representative benchmark и golden compilation на реальном DOCX/утверждённом handwriting asset ожидают fixtures и production-like runtime.
- PostgreSQL production migration/concurrency/storage publication/e2e ожидают `TEST_DATABASE_URL`.
- PostgreSQL archive/download retention и delivery proposal/completion concurrency/e2e ожидают `TEST_DATABASE_URL`; real S3 streaming/delete contract не проверен.
- Hardware acceptance profile/NC на реальном плоттере не выполнена; безопасные feeds, Z positions, workspace и GRBL settings не подтверждены.
- Telegram acceptance цепочек support/PDF/TTF/pending-order и clean PostgreSQL migration `20261113120000_support_font_fulfillment` ожидают `TEST_DATABASE_URL`, bot credentials и оператора.

## Заблокировано последующими решениями

- Production readiness NC: software generator реализован fail-closed, но ни один hardware profile не подтверждён реальными GRBL/workspace/Z/feed измерениями.
- Production PlotterGateway transport: protocol/simulator 9A реализован, но Serial/TCP, firmware handshake и stages 9B–9E заблокированы hardware spike/acceptance.
- Production quote: analyzer сохраняет поддержанные `MAIN_TEXT`, `HEADINGS` и `EMPHASIS`; правила автоматического определения `LABELS` и `DRAWINGS` остаются неутверждёнными.
- Единственный неутверждённый денежный параметр — будущая разовая цена подготовки собственного TTF; до решения опубликовано явное значение `0 KGS`.
- Promo и urgency surcharge намеренно отсутствуют; express возвращает `UNAVAILABLE`/требует manual review.
- Выбор S3-compatible provider, retention отменённых/заменённых файлов, renderer image и фиксированный набор шрифтов.
- Payment card/wallet, exchange-rate provider/max age/rounding, TXID/evidence uniqueness, under/overpayment/refund, reissue и receipt/source retention.
- Сроки удаления client handwriting PDF, operator TTF и support messages, а также approved local/external TTF converter и его privacy policy не утверждены. До решения автоматическое удаление и внешняя передача отключены.
- Включение receipt в ZIP, долгосрочный retention исходных DOCX/NC/receipt, допустимые места/неявка и число уведомлений остаются решениями владельца. Текущий fail-closed состав ZIP receipt не содержит.

Payment code работает fail-closed: bank receipt выключен без явного size/retention, USDT полностью выключен без approved policy/provider, source cleanup/refund не выполняются. Подтверждение полной оплаты создаёт только queue job и не запускает физический плоттер.

Кодовые границы этапов 4–7 реализованы без выдуманных hardware defaults. Compiler и Production работают fail-closed; NC возможен только через явно verified profile, а физическое выполнение остаётся ручным.

## Этап 10 — production readiness

Реализованы раздельные `/health/live` и `/health/ready` (PostgreSQL, последняя обязательная migration, object storage), safe headers/один trusted proxy hop, отдельная production ENV validation command, автоматическая parity-проверка `.env.example`/`.env.agent.example`, targeted secret scan current/history и read-only storage reconciliation с SHA-256 и orphan key hashes. Добавлен CI contract для Node 24/PostgreSQL и backend/agent gates.

Финальный `prisma:generate` обнаружил и исправил schema drift этапа 8: Archive/Delivery models/enums, `OrderStatus.COMPLETED`, media hold fields и фактический composite unique PlotterProfile теперь присутствуют в `schema.prisma` и совпадают с уже существующими migrations. Новая migration не создавалась.

Созданы owner ENV, Railway/local-agent deployment, release/rollback, monitoring, backup/restore, incident, Telegram/payment/storage/compiler/plotter и security/privacy/rotation runbooks. Финальный статус: `NO-GO`. Не выполнены внешние PostgreSQL integration/e2e, clean/upgrade migration, backup restore, S3 recovery, Railway/LibreOffice smoke, load/failure suite, continuous metrics/alerts and hardware pilot. Pricing, bank/USDT payments and physical agent remain disabled or blocked до owner decisions и acceptance evidence.
