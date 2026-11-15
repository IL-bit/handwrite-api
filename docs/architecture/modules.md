# Границы модулей

Catalog commercial data is released by the existing `CatalogModule` and
`PricingModule`. `CATALOG_BOOTSTRAP_MANIFEST` is the single source for the
initial versioned release; `src/operations/catalog-release.ts` applies it once
under a PostgreSQL advisory lock and `catalog-verify.ts` reuses domain
readiness. Application startup never seeds or rewrites commercial data.

Admin tool/media creation remains inside the catalog boundary: entity creation,
all explicit price rules, activation, pricing publication, audit and operation
marker are one serializable transaction. No second catalog or pricing engine is
introduced.

## Зависимости

```text
Bot ─┬─> Users
     ├─> Orders ─> DocumentProcessing ─> Storage
     ├─> Pricing ─> ProductionCapacity (read-only contract)
     ├─> Invoices ─> Pricing
     ├─> Payments ─> Invoices, Storage
     └─> Delivery

Orders ─> HandwritingCatalog, ToolCatalog, MediaCatalog
Compiler ─> Orders (snapshot input), Storage
Production ─> Compiler, PlotterGateway (future)
Archive ─> Orders, Payments, Compiler, Storage

Все модули -> Database
Надёжные побочные эффекты -> Jobs/Outbox
```

Зависимость означает использование публичного контракта. Модуль не импортирует чужие Prisma-запросы, внутренние DTO или приватные сервисы.

## Модули MVP

| Модуль | Ответственность | Не отвечает за |
|---|---|---|
| `BotModule` | Telegram updates, команды, callback, FSM/сценарии, представление | цены, переходы статусов, права на ресурсы |
| `UsersModule` | Telegram-профиль, роль, серверная проверка администратора | Telegram UI |
| `OrdersModule` | заказ, выбранные опции, допустимые переходы, история | вычисление цены и проведение платежа |
| `DocumentProcessingModule` | безопасная приёмка DOCX, извлечение метаданных, page count через renderer | генерация toolpath/G-code |
| `PricingModule` | версии прайса, правила скидок, предварительный расчёт | неизменяемость выставленного счёта |
| `InvoicesModule` | выпуск и срок действия счёта, price snapshot, доплаты | проверка банковского чека |
| `PaymentsModule` | попытки оплаты, чек/TXID, ручная атомарная проверка, возврат | расчёт цены |
| `CatalogModule` | тарифы, инструменты, носители, готовые почерки и их активность | персональные glyph-наборы |
| `HandwritingModule` | индивидуальные наборы символов и их жизненный цикл | компоновка страницы |
| `ProductionModule` | очередь, оценка времени, приоритет, статусы выполнения | геометрия и G-code |
| `DeliveryModule` | предложения встречи, ответы, фактическая передача | производство |
| `StorageModule` | безопасные object keys, upload/download/delete, metadata | бизнес-сроки хранения |
| `ArchiveModule` | manifest/report/ZIP, версии архива, срок удаления | первичные данные заказа |
| `NotificationsModule` | исходящие уведомления и шаблоны | принятие бизнес-решений |
| `DatabaseModule` | Prisma lifecycle и транзакции | repository-слой «на будущее» |
| `JobsModule` | PostgreSQL-backed отложенные и повторяемые задачи, outbox dispatcher | бизнес-правила задач |

`CatalogModule` объединяет небольшие справочники, чтобы не создавать отдельный модуль на каждую таблицу. Если управление почерками станет сложным, `HandwritingModule` остаётся отдельным из-за файлов, владения и долгого срока хранения.

На этапе 2 реализованы только `UsersModule` и `BotModule`. `BotModule` использует публичный `UsersService`, но не выполняет Prisma-запросы пользователя. Техническая идемпотентность Telegram updates находится внутри `BotModule`, так как относится к входному transport. `NotificationsModule` не создан: единственный исходящий канал пока не создаёт дублирования.

На этапе 3 реализованы `OrdersModule`, `DocumentProcessingModule` и `StorageModule`. Публичный `OrdersService` создаёт, настраивает и отменяет принадлежащий пользователю draft, а согласие A3 связывает с текущим analysis. `DocumentProcessingService` принимает ограниченный поток DOCX; PostgreSQL-backed worker выполняет анализ и очистку. `StorageModule` экспортирует потоковый контракт, S3-compatible production adapter и memory fake.

На этапе 4 добавлены `CatalogModule`, `PricingModule` и `InvoicesModule` в границах `Invoice(DRAFT)`. `CatalogModule` владеет тарифами и их версиями, инструментами, носителями и metadata почерков. `PricingModule` валидирует versioned JSON rules без DSL, собирает только серверный immutable input и считает Decimal breakdown. `InvoicesModule` принимает актуальный quote транзакционно и копирует полный price snapshot. С 2026-11-15 каноническая коммерческая конфигурация публикуется явной pre-deploy release-командой; startup её не пересобирает.

На этапе 5 `InvoicesModule` расширен выпуском, replacement, expiry и surcharge obligations, а `PaymentsModule` владеет PDF/TXID evidence и ручным review. Выпуск и подтверждение создают PostgreSQL-backed jobs/outbox в одной транзакции. Exchange-rate adapter остаётся выключенным до выбора владельцем provider и settlement policy; production/Compiler не импортируются и при оплате не запускаются.

На этапе 6 добавлен `CompilerModule`. `CompilationApplicationService` разрешает запуск только администратору для `PAID` заказа без payment hold и фиксирует immutable input snapshot. `CompilationWorkerService` переиспользует `DocxValidatorService` и `StoragePort`, выполняет framework-independent normalization/layout/vector/toolpath pipeline и публикует private artifacts после проверки checksums. Модуль не импортирует Telegram DTO, pricing/payment logic и не создаёт NC/G-code.

На этапе 7 добавлен `ProductionModule`. Он получает `payment.confirmed.v1`, идемпотентно создаёт initial job, вычисляет объяснимую очередь, хранит versioned plotter profiles, публикует immutable NC/manifest через существующий `StoragePort` и ведёт ручные run/operation transitions. Geometry остаётся в `CompilerModule`; Telegram показывает read-only очередь и вызывает только публичные production services. `PlotterGatewayModule` добавлен позднее в ограниченном simulator-only scope этапа 9A.

На этапе 8 добавлены `ArchiveModule` и `DeliveryModule`. Archive собирает final ZIP только из immutable snapshot завершённого production, проверяет streams/checksums, владеет версиями, download attempts и retention jobs, но не удаляет source artifacts. Delivery владеет историей предложений, notebook intake/custody и подтверждениями передачи; финальный переход `READY -> COMPLETED` выполняется транзакционно только по зафиксированной completion policy. Оба модуля переиспользуют Database/Storage/outbox и не вводят отдельную jobs-инфраструктуру.

## Модули последующих этапов

| Модуль | Условие начала реализации |
|---|---|
| `CompilerModule` | утверждён формат промежуточной модели, получены тестовые DOCX и реальные параметры листа/почерка |
| `PlotterGatewayModule` | сняты настройки GRBL, выбран и проверен транспорт ESP32, согласован протокол локального агента |

## Предлагаемая структура исходников

Создавать директории только при начале соответствующего этапа.

```text
src/
  main.ts
  app.module.ts
  config/
  common/                 # только реально переиспользуемые guard/filter/type
  modules/
    bot/
    users/
    orders/
    document-processing/
    pricing/
    invoices/
    payments/
    catalog/
    handwriting/
    production/
    delivery/
    storage/
    archive/
    notifications/
    jobs/
    database/
    compiler/             # позднее
    plotter-gateway/       # позднее
```

Внутри модуля по умолчанию достаточно `module`, `controller/handler`, `service`, `dto` и тестов. Repository вводится только если он скрывает сложный запрос или даёт полезную границу тестирования; простые Prisma-запросы остаются в сервисе модуля.

## Технологии: предварительный выбор

| Технология | Решение | Причина / компромисс |
|---|---|---|
| `telegraf` | использовать через маленький Nest provider | `nestjs-telegraf` 2.9.1 не заявляет поддержку NestJS 12 и TypeScript 6; см. ADR-005 |
| `@nestjs/config` | использовать | стандартная интеграция; значения всё равно валидируются один раз при старте |
| Joi | не добавлять автоматически | для env можно использовать уже установленный валидатор; окончательно после bootstrap проекта |
| `class-validator` / `class-transformer` | использовать для внешних DTO | привычно для Nest; не применять к внутренним доменным объектам без нужды |
| Pino | использовать | структурированные быстрые логи; нужно настроить redaction |
| `@nestjs/event-emitter` | опционально | простой in-process dispatch, но нет долговечности |
| PostgreSQL jobs | использовать | нет Redis в MVP; нужны locking, retries и cleanup |
| BullMQ/Redis | не использовать в MVP | добавлять только при доказанной проблеме throughput/изоляции |
| LibreOffice headless | прототипировать | наиболее реалистичный page count, но Railway runtime и совместимость шрифтов требуют проверки |

## Plotter gateway этапа 9A

`PlotterGatewayModule` владеет device credentials, assignment lease/fencing, execution events и reconciliation boundary, но не открывает GRBL transport. `apps/plotter-agent` — отдельный process без импорта Nest/Prisma; в 9A поддержан только simulator, production adapter ожидает hardware spike.
