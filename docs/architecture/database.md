# Предварительная модель данных

Это концептуальная Prisma-схема, а не готовая миграция. Названия и типы уточняются после утверждения открытых бизнес-правил.

Полный предварительный синтаксический набросок: [prisma-schema.md](prisma-schema.md).

## Связи

```text
User 1---* Order 1---* OrderFile
               | 1---* OrderEvent
               | 1---* PriceQuote
               | 1---* Invoice 1---* PaymentAttempt
               | 1---* Compilation 1---* CompilationArtifact
               | 1---* ProductionJob
               | 1---* DeliveryProposal
               | 1---* Archive
               | *---1 TariffVersion
               | *---1 HandwritingProfile
               ` 1---* OrderToolSelection *---1 Tool

User 1---* HandwritingProfile 1---* HandwritingAsset
Tariff 1---* TariffVersion
PricingConfiguration 1---* PricingConfigurationVersion
```

## Ключевые сущности

### Identity и каталоги

- `User`: `id`, уникальный `telegramId` (`BigInt`), профиль Telegram, `role`, timestamps. Роль в БД позволяет рост; первоначальный admin ID из env синхронизируется/проверяется на сервере.
- `Tariff`: стабильная идентичность тарифа (`code`, `isActive`).
- `TariffVersion`: неизменяемая версия с названием, ценой за страницу, включёнными рисунками, валютой, `validFrom`, `validTo`.
- `Tool`: инструмент/цвет/тип, доступность. Цена не хранится здесь как единственный источник: она входит в версию прайса.
- `MediaType`: вид носителя и его доступность.
- `HandwritingProfile`: готовый или пользовательский почерк, владелец, статус, версия формата, коэффициент только как справочное текущее значение.
- `HandwritingAsset`: storage key исходного шаблона, glyph-набора, preview и metadata.

### Заказ и анализ документа

- `Order`: `publicId`, `userId`, `status`, `tariffVersionId`, `handwritingProfileId`, желаемый срок, `urgency`, носитель, подтверждение риска A3, timestamps и optimistic `version`.
- `OrderFile`: тип (`SOURCE_DOCX`, `PAYMENT_RECEIPT`, `PREVIEW`, ...), storage key, исходное безопасно отображаемое имя, MIME, размер, checksum, статус хранения, `deleteAfter`.
- `DocumentAnalysis`: версия анализатора, page count, paper sizes, категории, рисунки, предупреждения, структурированный результат JSON и timestamps. Повторный анализ создаёт новую версию.
- `OrderToolSelection`: категория контента -> выбранный tool. Unique `(orderId, category)`.
- `OrderEvent`: append-only audit с типом, actor (`USER`, `ADMIN`, `SYSTEM`), `actorUserId`, correlation/idempotency key и безопасной JSON metadata.

### Цена, счёт и платёж

- `PricingConfigurationVersion`: неизменяемый JSON правил с номером версии, валютой и периодом действия. Управляемая администратором конфигурация публикуется новой версией.
- `PriceQuote`: предварительный расчёт, входные факты, breakdown, итог, `pricingVersionId`, срок актуальности. Quote можно пересчитать.
- `Invoice`: неизменяемые `amountKgs`, опциональные `amountUsdt`, курс/источник/округление, `priceSnapshot`, `kind` (`INITIAL`, `SURCHARGE`), `status`, `issuedAt`, `expiresAt`, `paidAt`. Unique public ID.
- `PaymentAttempt`: одна попытка по конкретному счёту, метод, заявленная сумма, TXID, receipt file, status, reviewer, reason и timestamps. Несколько отклонённых попыток допустимы.

### Компиляция, производство и выдача

- `Compilation`: входной checksum, версии compiler/config, status, статистика до/после оптимизации, workspace validation, warnings/errors.
- `CompilationArtifact`: page number, tool, kind (`SVG`, `NC`, `PREVIEW`, `MANIFEST`), storage key, checksum, size. Unique `(compilationId, pageNumber, toolId, kind)` там, где применимо.
- `ProductionJob`: заказ, опциональная compilation, status, оценка, deadline, urgency class, `manualRank`, `queuedAt`, `startedAt`, `completedAt`, last error. Несколько jobs на заказ поддерживают перепечатку.
- `DeliveryProposal`: место, интервал времени, status, ответ клиента, автор и timestamps. История предложений сохраняется.
- `Delivery`: агрегат фактической выдачи: согласованное предложение, `handedOverAt`, подтверждения администратора/клиента, status.
- `Archive`: версия, storage key, checksum, status, `downloadedAt`, `deleteAfter`, generation error. Перегенерация создаёт новую версию/запись.

### Надёжность

- `OutboxMessage`: event type, aggregate ID, payload, `availableAt`, attempts, processedAt, lastError.
- `Job`: job type, payload, unique idempotency key, `runAt`, lock owner/expiry, attempts/maxAttempts, status, lastError.

## Ограничения и индексы

- Unique: `User.telegramId`, `Order.publicId`, `Invoice.publicId`, опубликованная версия конфигурации, idempotency keys.
- Индексы: `Order(userId, createdAt)`, `Order(status, createdAt)`, `Invoice(status, expiresAt)`, `PaymentAttempt(status, createdAt)`, `ProductionJob(status, queuedAt)`, `Job(status, runAt)`, `Archive(status, deleteAfter)`.
- Check constraints через SQL migration: суммы `>= 0`, page count `> 0` когда известен, `expiresAt > issuedAt`, USDT-поля заполнены совместно.
- Удаление пользователя/заказа каскадом запрещено для финансовой и audit-истории. Личные данные анонимизируются отдельной политикой, когда она будет утверждена.
- Состояния меняются только разрешёнными переходами в сервисах; прямые admin updates отсутствуют.

## Почему исходная схема изменена

- `Payment` разделён на неизменяемый `Invoice` и повторяемый `PaymentAttempt`.
- `totalPrice` в `Order` не является источником истины: оплаченные суммы определяются счетами.
- `Tariff` версионируется отдельной записью; старый заказ не меняется при редактировании каталога.
- `Font` переименован в `HandwritingProfile`, потому что пользовательский набор не обязан быть font package.
- `DeliveryProposal` отделён от факта `Delivery`, чтобы не терять историю согласований.
- `Compilation` отделена от `ProductionJob`, чтобы повторная печать могла использовать проверенный артефакт, а повторная компиляция — создавать новую версию.

## Реализация этапа 4

- Добавлены versioned `Tariff`/`TariffVersion`, `Tool`, `MediaType`, `HandwritingProfile`, привязанные к текущей версии analysis `OrderToolSelection` и `OrderDrawingAssessment`.
- `PricingConfigurationVersion` использует состояния `DRAFT -> PUBLISHED -> RETIRED`. Partial unique index разрешает только одну опубликованную версию; SQL trigger запрещает изменение опубликованных rules/checksum.
- `PriceQuote` хранит immutable inputs, breakdown, KGS Decimal(18,2), версии и checksum. Partial unique index оставляет один `OFFERED` quote на заказ, а trigger защищает snapshot и terminal statuses.
- `Invoice` на этом этапе имеет только `INITIAL`, `DRAFT | CANCELLED`, KGS amount и immutable `priceSnapshot`. Payment method, USDT, курс, реквизиты и payment expiry отсутствуют.
- Partial unique index разрешает один `Invoice(DRAFT)` на заказ. Изменение заказа supersede-ит quote и отменяет draft invoice.
- Денежные и счётчиковые check constraints, restrictive foreign keys и audit events дополняют проверки сервисов.

## Реализация этапа 5

- `Invoice` хранит obligation/replacement chain, неизменяемые KGS/price/payment snapshots, status-dependent timestamps и опциональный USDT rate snapshot.
- Partial unique indexes разрешают один `DRAFT|ISSUED` и один `PAID` invoice на obligation. SQL trigger разрешает только `DRAFT -> ISSUED|CANCELLED` и `ISSUED -> PAID|EXPIRED|CANCELLED`.
- `PaymentAttempt` отделён от invoice; evidence неизменяемо, review metadata меняется только при terminal transition. Непустой TXID пока не unique: правило повторного использования не утверждено.
- `PricingAdjustment` является обязательным источником surcharge invoice; `Order.paymentHold` не стирает факт основной оплаты.
- `PaymentJob` и `OutboxMessage` сохраняются атомарно с переходом. Финансовые foreign keys используют `RESTRICT`.

## Реализация этапа 6

- `HandwritingAsset` хранит immutable schema v1 JSON, version и SHA-256; один profile имеет не более одного active asset.
- `CompilerConfigurationVersion` хранит immutable layout/optimizer/simulation rules. Миграция устанавливает воспроизводимую configuration v1.
- `Compilation` ссылается на конкретные source, analysis, handwriting asset и configuration records, содержит immutable `inputSnapshot`/`inputChecksum` и отдельный job status.
- `CompilationArtifact` допускает только normalized/layout/vector/toolpath/SVG/manifest kinds. Storage key уникален, размер положителен, NC kind отсутствует.
- Partial unique index запрещает две active compilation одного заказа. SQL trigger запрещает изменение snapshot после insert.

## Реализация этапа 7

- `PlotterProfile` версионируется по `(plotterCode, version)` и checksum; partial unique index допускает один `VERIFIED` профиль, trigger запрещает изменение verified/retired snapshot.
- `ProductionJob` хранит deadline/service/manual rank snapshots, optimistic `version`, точные compilation/profile version/checksum и отдельные initial/reprint records.
- `ProductionArtifact` отделён от preview artifacts: один NC на `(job, page, tool)`, один manifest на job, положительные size/line count и DB-level immutability.
- `ProductionRun` и `ProductionOperation` сохраняют ручной checklist, actor, последовательность и failure history. Partial unique index не допускает два active run одного job.
- `OrderStatus` расширен состояниями `QUEUED`, `IN_PRODUCTION`, `READY`; terminal delivery status остаётся следующим этапом.

## Реализация этапа 8

- `Archive` версионируется по `(orderId, version)` и хранит source snapshot/checksum, ZIP metadata, первый подтверждённый download и неизменяемый `deleteAfter`. `ArchiveDownload` отделяет начало/завершение stream от явного confirmation; `ArchiveJob` обеспечивает retry generation/delete.
- `Delivery` уникален по `(orderId, type)` и snapshot-ит `completionPolicy`/версию правила. `DeliveryProposal` append-only по sequence; accepted proposal хранится отдельной ссылкой. `DeliveryJob` привязан к proposal version, поэтому late expiry/reminder не меняет новое предложение.
- `ProductionJob.mediaAvailable/mediaHoldReason` является явным hold тетради клиента. NC может быть подготовлен, но `READY_TO_PRINT` разрешается только после подтверждённого intake.
- `OrderStatus.COMPLETED` достигается один раз после admin handover и, для текущей policy, client receipt confirmation. Restrictive foreign keys сохраняют archive/delivery/audit history.

## Транзакционные границы

В одной транзакции выполняются: переход состояния агрегата, append `OrderEvent` и запись `OutboxMessage`/`Job`. Подтверждение платежа блокирует или условно обновляет invoice/payment rows и не допускает повторного зачисления. Внешний storage и Telegram вызываются после commit через jobs.

## Реализация этапа 9A

- `PlotterDevice` привязан к verified profile version; heartbeat хранит bounded current state.
- Enrollment token и `AgentCredential` содержат только SHA-256/prefix и lifecycle metadata.
- `PlotterAssignment` уникален для run и имеет active-device partial unique index, fencing epoch, lease hash/TTL, arm TTL и execution lock.
- `PlotterExecutionEvent` append-only, уникален по `(assignmentId, sequenceNumber)` и idempotency key.
