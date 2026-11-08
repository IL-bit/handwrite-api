# Roadmap

Переход к следующему этапу — только после тестов, обновления документации и при отсутствии незакрытого критического решения.

## Этап 0. Архитектура — выполнен

Цель: определить границы, данные, процессы, риски и неизвестные параметры.

- Результат: документы в `docs/`.
- Критерий: владелец просмотрел architecture/database/lifecycles/open questions и утвердил либо скорректировал решения.
- Тесты: проверка полноты требований и непротиворечивости state transitions вручную.

## Этап 1. Базовая инфраструктура

Цель: минимальное запускаемое NestJS-приложение.

- Модули: Config, Database, Logging, Errors, Health, Jobs foundation.
- Задачи: bootstrap, Prisma/PostgreSQL, env validation, Pino redaction, global validation pipe (`whitelist`, `forbidNonWhitelisted`), exception filter, migrations, unit/integration/e2e harness.
- Зависимости: утверждённые ADR 001/002/004.
- Результат: health endpoint и migration pipeline на Railway без Docker.
- Критерий: запуск падает при неверном env; миграции воспроизводимы; production errors не раскрывают internals.
- Тесты: config unit, DB integration, health e2e, logger redaction.

## Этап 2. Пользователи и Telegram shell

Цель: безопасный клиентский и административный вход.

- Модули: Users, Bot, Notifications.
- Задачи: Telegram update adapter, user upsert, menus, server-side admin guard, callback ownership/idempotency, базовый FSM.
- Зависимости: этап 1, bot token/admin ID.
- Результат: клиент и администратор видят разрешённые действия; бизнес-данные ещё не создаются.
- Критерий: чужой callback и admin command отвергаются; повтор update безопасен.
- Тесты: handler unit, mocked Telegram integration, authorization e2e.

## Этап 3. Заказ и безопасный DOCX intake

Цель: создать заказ и достоверно проанализировать документ.

- Модули: Orders, DocumentProcessing, Storage, Catalog foundation.
- Задачи: upload validation/quarantine, object storage, order options, A3 consent, LibreOffice deployment spike, page count и document facts.
- Зависимости: storage provider, file limit, тестовые DOCX, Railway spike.
- Результат: quote-ready snapshot документа без компиляции G-code.
- Критерий: invalid/malicious files отвергаются; page count совпадает с golden render; temporary retention работает.
- Тесты: signature/MIME/size, ownership/IDOR, corrupted DOCX, golden documents, storage integration.

## Этап 4. Каталоги и цена

Цель: конфигурируемый, объяснимый расчёт без захардкоженных неутверждённых цен.

- Модули: Catalog, Handwriting metadata, Pricing, Invoices.
- Задачи: versioned tariffs/rules, tools/media, breakdown, discounts/promos, capacity input stub, immutable invoice snapshot.
- Зависимости: решения о ценах, округлении, скидках, minimum order.
- Результат: пользователь подтверждает quote, получает неизменяемый invoice.
- Критерий: один input даёт детерминированный результат; новый прайс не меняет старый invoice.
- Тесты: table-driven pricing, boundaries, promo concurrency, snapshots, property tests для total.

## Этап 5. Платежи

Цель: безопасная ручная проверка карты и USDT.

- Модули: Payments, Jobs, Notifications.
- Задачи: PDF receipt, USDT rate snapshot adapter, review UI, atomic confirm/reject, 10-minute expiry, cleanup jobs, surcharge invoices.
- Зависимости: rate source/rounding, правила under-review/expiry/refund/receipt retention.
- Результат: оплаченный заказ готов к производственному pipeline.
- Критерий: двойное подтверждение невозможно; сбой уведомления не откатывает платёж; cleanup не удаляет оплаченный source.
- Тесты: transaction races, retries, timer boundaries, rejected/resubmitted attempts, USDT rounding.

## Этап 6. Compiler spikes и контракт

Цель: снизить главные технические риски до разработки очереди и обещания сроков.

- Модули: Compiler experimental slice.
- Задачи: промежуточная модель, handwriting glyph prototype, DOCX -> page/vector preview, простой toolpath, hardware-independent statistics.
- Зависимости: реальные образцы почерка и документов, правила категорий/размеров.
- Результат: утверждённый `CompilationResult` и измеримая оценка времени; production G-code ещё может быть заблокирован.
- Критерий: golden preview стабилен; геометрия воспроизводима; статистика считается.
- Тесты: parser/layout golden tests, geometry invariants, corrupt assets.

Порядок изменён относительно исходного: compiler spike расположен до полной очереди, потому что очередь и срочная цена требуют реалистичной оценки длительности.

## Этап 7. Очередь и производство MVP

Цель: управлять оплаченной работой при ручном запуске плоттера.

- Модули: Production, Compiler production pipeline.
- Задачи: queue sorting/aging/manual rank, estimates, compile jobs, previews, per-page/per-tool artifacts, ручные статусы производства.
- Зависимости: этап 6, утверждённый priority policy.
- Результат: объяснимая очередь и комплект артефактов для ручного производства.
- Критерий: starvation scenarios проходят; restart не теряет job; failure/retry виден администратору.
- Тесты: sorting scenarios, jobs integration, compiler regression, path optimization invariants.

## Этап 8. Архив и выдача

Цель: завершить операционный цикл.

- Модули: Archive, Delivery.
- Задачи: versioned ZIP/manifest/report, download audit, delete-after-download, предложения встречи, подтверждение передачи.
- Зависимости: retention/completion rules.
- Результат: заказ доходит до `COMPLETED`, архив безопасно управляется.
- Критерий: архив до первого скачивания не удаляется; regeneration не теряет первичные данные.
- Тесты: manifest, authorization, cleanup timing, delivery state machine.

## Этап 9. Plotter integration

Цель: безопасная автоматизированная передача заданий.

- Модули: PlotterGateway и отдельный local agent.
- Задачи: hardware spike, versioned profile, protocol, device auth, lease/reconnect, tool-change pause, emergency flow.
- Зависимости: реальные GRBL settings и выбранный транспорт.
- Результат: контролируемый запуск на одном плоттере.
- Критерий: workspace escape невозможен; reconnect не дублирует команды; оператор может безопасно остановить процесс.
- Тесты: GRBL simulator, disconnect/power-loss, checksum/profile mismatch, hardware acceptance.

## Этап 10. Эксплуатационная готовность

Цель: production readiness.

- Задачи: backup/restore drill, rate limits, metrics/alerts, load tests, security review, runbooks, privacy/retention audit.
- Критерий: восстановление проверено, критические alert/runbook существуют, нет high severity findings.
