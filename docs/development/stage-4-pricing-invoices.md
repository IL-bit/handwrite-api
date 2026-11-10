# Этап 4 — CatalogModule, PricingModule и черновик счёта

## Роль

Ты работаешь как Senior/Staff Backend Engineer. Реализуй управляемые каталоги, версионированные правила цены, детерминированный расчёт и принятие клиентом ценового предложения.

На этом этапе разрешён только `Invoice(DRAFT)` как зафиксированный результат принятого расчёта. Не показывай платёжные реквизиты, не фиксируй USDT-курс, не запускай 10-минутный таймер и не подтверждай оплату — это этап 5.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/prisma-schema.md`;
- `docs/business/pricing.md`;
- `docs/business/order-lifecycle.md`;
- `docs/business/production-queue.md`;
- `docs/development/open-questions.md`;
- `docs/development/stage-1-foundation.md`;
- `docs/development/stage-2-users-telegram.md`;
- `docs/development/stage-3-orders-docx.md`;
- фактический код, migrations и тесты предыдущих этапов;
- текущее состояние Git и незакоммиченные изменения.

Не начинай этап 4, если документ заказа ещё нельзя безопасно проанализировать или этап 3 не завершён. Не подменяй отсутствующие бизнес-решения предположениями.

## Цель

После этапа:

1. Администратор управляет тарифами, инструментами, носителями, готовыми почерками и pricing rules без изменения исходного кода.
2. Изменения прайса публикуются новой неизменяемой версией.
3. Клиент завершает настройку заказа и получает подробный расчёт в KGS.
4. Сервер не доверяет суммам и коэффициентам из Telegram callback.
5. Клиент принимает актуальный quote.
6. Система создаёт неизменяемый `Invoice(DRAFT)` с полным price snapshot.
7. Любое изменение заказа после расчёта инвалидирует quote и требует пересчёта.

## Границы этапа

### Входит

- `CatalogModule`;
- metadata готовых и пользовательских почерков, только необходимая для выбора и цены;
- `PricingModule`;
- `InvoicesModule` в границах `DRAFT`;
- версии тарифов и pricing configuration;
- line-item breakdown;
- скидки, promo и minimum order только после утверждения правил;
- выбор тарифа, почерка, носителя и инструментов по найденным категориям;
- клиентское подтверждение quote;
- административный Telegram-интерфейс публикации pricing version;
- audit и тесты денежных расчётов.

### Не входит

- платёжные реквизиты;
- выбор банковской карты или USDT;
- обменный курс;
- `Invoice.ISSUED`, `PAID`, `EXPIRED` и 10-минутный таймер;
- receipt/TXID;
- возвраты;
- автоматический анализ производственной загруженности, если `ProductionModule` ещё отсутствует;
- создание индивидуального glyph-набора;
- CompilerModule, G-code и производство;
- полноценный web back office;
- сложный rule engine или выполнение кода/формул из БД.

## Решения владельца до реализации

Следующие значения нельзя придумывать или использовать как production defaults:

1. Цена тарифа «Мед».
2. Цена тарифа «Чертежник».
3. Включённые рисунки и определения «зарисовка»/«чертёж».
4. Цены рисунков уровней `SIMPLE`, `MEDIUM`, `COMPLEX`.
5. Кто и когда подтверждает сложность рисунка.
6. Доплаты за инструменты и правило их расчёта: за заказ, страницу, использование или количество смен.
7. Цены носителей.
8. Коэффициенты готовых и индивидуальных почерков.
9. Разовая стоимость создания индивидуального почерка и правило повторной оплаты.
10. Minimum order.
11. Пороги и проценты скидок по объёму.
12. Скидка первого заказа и определение «первого».
13. Совместимость скидок и порядок их применения.
14. Правила promo: срок, minimum amount/pages, общий и пользовательский лимит.
15. Правила округления KGS.
16. Срочная доплата и процесс ручного согласования до появления Production capacity estimator.

Из исходных требований окончательно подтверждена только цена базового тарифа `10 KGS/page`. Даже её внеси через опубликованную конфигурацию, а не константу в сервисе.

Если часть решений не принята, соответствующие компоненты цены должны быть выключены в production configuration. Тестовые значения допускаются только в fixtures с явным названием `TEST_*`.

## Архитектурные границы

```text
BotModule
  -> CatalogQueries
  -> PricingApplicationService
       -> Orders read contract
       -> DocumentAnalysis read contract
       -> CatalogModule
       -> CapacityEstimatorPort
       -> Pricing repository
  -> InvoicesApplicationService

Admin Bot
  -> CatalogAdminService
  -> PricingConfigurationAdminService
```

- `CatalogModule` хранит доступные варианты и версии сущностей.
- `PricingModule` вычисляет quote только из явно переданного immutable input.
- `InvoicesModule` фиксирует принятый quote и не пересчитывает цену.
- `OrdersModule` владеет выбором клиента и проверяет принадлежность заказа.
- `BotModule` форматирует сообщения, но не вычисляет сумму.
- `ProductionModule` в будущем реализует `CapacityEstimatorPort`; Pricing не читает чужие таблицы напрямую.

Не создавай общий универсальный rule engine. Явные типизированные правила проще проверять и сопровождать.

## Предлагаемая структура

Создавай только используемые файлы:

```text
src/modules/
  catalog/
    catalog.module.ts
    catalog-query.service.ts
    catalog-admin.service.ts
    catalog.types.ts
    dto/

  pricing/
    pricing.module.ts
    pricing.service.ts
    pricing.types.ts
    pricing-rules.ts
    pricing-configuration.service.ts
    capacity-estimator.port.ts
    dto/
    pricing.service.spec.ts

  invoices/
    invoices.module.ts
    invoices.service.ts
    invoice-state.ts
    invoices.service.spec.ts
```

Не создавай отдельную strategy на каждый тариф, скидку или line item без реальной вариативности. Один читаемый pricing pipeline предпочтительнее набора абстрактных классов.

## 1. Каталоги

### Тарифы

Используй стабильную сущность и неизменяемые версии:

```text
Tariff
- id
- code: BASIC | MEDICAL | DRAFTING
- isActive
- createdAt
- updatedAt

TariffVersion
- id
- tariffId
- version
- displayName
- description
- pricePerPageKgs
- includedDrawingType
- includedDrawingCount
- validFrom
- validTo: nullable
- createdByUserId
- createdAt
```

Требования:

- `code` стабилен и не используется как отображаемый текст;
- версия после публикации не редактируется;
- одновременно активна только одна версия тарифа на момент времени;
- деактивация тарифа запрещает новые заказы, но не ломает старые quotes/invoices;
- удаление использованной версии запрещено;
- `pricePerPageKgs` — точный Decimal, не `number`/float.

### Инструменты

```text
Tool
- id
- code
- displayName
- type: PEN | PENCIL
- color
- variant: nullable
- isActive
- sortOrder
- createdAt
- updatedAt
```

Синие ручки могут иметь несколько вариантов. Не моделируй их как три hardcoded поля.

Цена инструмента хранится в pricing configuration version, а не как изменяемое поле, способное задним числом повлиять на invoice.

### Носители

```text
MediaType
- id
- code: SEPARATE_SHEETS | CLIENT_NOTEBOOK | ...
- displayName
- requiresMeeting
- isActive
- metadata
```

Физический остаток тетрадей не реализуется на этом этапе. Не превращай справочник носителей в складскую систему.

### Почерки

Для выбора достаточно:

```text
HandwritingProfile
- id
- ownerId: nullable для готового почерка
- type: PRESET | CUSTOM
- name
- status: DRAFT | ACTIVE | INACTIVE
- formatVersion
- previewStorageKey: nullable
- createdAt
- updatedAt
```

Геометрия glyph и assets пользовательского почерка остаются будущему Compiler/Handwriting этапу. Клиент видит только активные preset-профили и свои активные custom-профили.

Коэффициент цены и разовая стоимость берутся из pricing version; не хранить единственный изменяемый коэффициент как источник истины.

## 2. Выбор параметров заказа

После успешного `DocumentAnalysis` клиент выбирает:

1. Активный тариф.
2. Активный готовый либо принадлежащий ему индивидуальный почерк.
3. Носитель.
4. Инструмент для каждой реально обнаруженной категории:
   - основной текст;
   - заголовки;
   - обозначения;
   - выделения;
   - рисунки/чертежи.

Требования:

- сервер сам получает категории из текущего completed analysis;
- отсутствующая категория не показывается и не создаёт доплату;
- курсив не создаёт отдельную категорию инструмента;
- клиент не может выбрать inactive tool/tariff/handwriting/media;
- custom handwriting проверяется по `ownerId`;
- выбор относится к текущему analysis version;
- замена DOCX инвалидирует выборы категорий, quote и draft invoice;
- повторный callback безопасен;
- никакие суммы и коэффициенты не принимаются от клиента.

Добавь `OrderToolSelection` с unique `(orderId, analysisId, category)`, если модель ещё отсутствует.

## 3. Versioned pricing configuration

Используй draft/published workflow:

```text
PricingConfigurationVersion
- id
- version
- status: DRAFT | PUBLISHED | RETIRED
- currency: KGS
- rules: JSON или нормализованный набор типизированных полей
- checksum
- createdByUserId
- publishedByUserId: nullable
- createdAt
- publishedAt: nullable
```

Рекомендуется хранить одну валидируемую структуру rules в JSON только если:

- существует строгая schema validation;
- неизвестные поля запрещены;
- monetary values сериализуются строками/Decimal без float;
- нет исполняемого кода, expression language или SQL;
- размер и глубина JSON ограничены;
- версия schema явно сохранена;
- публикация создаёт immutable checksum.

Если правила проще и стабильнее выразить нормализованными таблицами, используй их. Не дублируй одно правило одновременно в JSON и таблице.

### Минимальная структура правил

```text
schemaVersion
tariffPricesByVersion
drawingPricesByTypeAndComplexity
toolChargesByToolAndCategory
mediaPrices
handwritingCoefficients
customHandwritingSetupPrices
volumeDiscounts
firstOrderDiscount
promoPolicy
minimumOrderKgs
urgencyPolicy
roundingPolicy
```

Необъявленное правило считается выключенным, а не равным нулю, если нулевая цена может скрыть ошибку конфигурации.

## 4. Публикация прайса

Администратор должен управлять прайсом через Telegram без редактирования исходного кода.

Минимальный безопасный процесс:

1. Создать draft на основе последней опубликованной версии.
2. Изменить одно конкретное правило через типизированный сценарий.
3. Показать diff старой и новой версии.
4. Выполнить server-side validation и тестовый расчёт контрольных сценариев.
5. Потребовать явное подтверждение публикации.
6. В транзакции опубликовать новую версию и закрыть предыдущий active interval.
7. Записать audit event с администратором и checksum, без полного дублирования чувствительных данных.

Запрещено:

- принимать произвольный JSON/JavaScript/формулу от Telegram как исполняемое правило;
- редактировать опубликованную версию;
- публиковать отрицательные цены, пересекающиеся диапазоны скидок или неизвестные catalog IDs;
- автоматически публиковать draft после одного сообщения;
- полагаться только на скрытую admin-кнопку.

Если полный admin UI слишком велик для этапа, реализуй строго типизированные команды для основных правил. Нельзя считать требование «цены без изменения кода» выполненным только через seed или `.env`.

## 5. PricingInput

Перед расчётом PricingModule собирает immutable input:

```text
orderId
userId
orderVersion
documentAnalysisId
documentAnalysisVersion
pageCount
paperSizes
contentCategories
drawingCandidates
tariffVersionId
handwritingProfileId
toolSelections
mediaTypeId
requestedDeadline
urgency
capacityEstimate
promoCode: nullable
customerFacts
pricingConfigurationVersionId
calculatedAt
```

`customerFacts` содержит только доказанные сервером признаки, например число завершённых оплаченных заказов. Клиент не передаёт `isFirstOrder`.

Перед расчётом проверить:

- order принадлежит пользователю и остаётся `CONFIGURING`;
- analysis текущий и `COMPLETED`;
- A3 consent получен для текущего analysis, если требуется;
- все catalog entries активны для нового quote;
- все обнаруженные категории имеют допустимый tool selection;
- pricing version опубликована;
- page count положительный;
- нет unresolved warnings, блокирующих расчёт;
- express имеет реальный capacity/manual approval либо помечается `REQUIRES_REVIEW`.

## 6. Pricing pipeline

Расчёт должен быть детерминированным и выполняться в фиксированном порядке:

```text
1. Base pages: pageCount × tariff price per page
2. Billable drawings beyond included allowance
3. Tool charges only for categories actually present
4. Handwriting coefficient and/or one-time setup charge
5. Media charge
6. Urgency surcharge, только при подтверждённом правиле
7. Subtotal
8. Volume/first-order discounts
9. Promo discount
10. Minimum order adjustment
11. Currency rounding
12. Total KGS
```

Порядок является предварительным и должен быть подтверждён владельцем. После утверждения он фиксируется тестами и `schemaVersion`.

Требования:

- Decimal arithmetic на всех этапах;
- округление только в явно определённых точках;
- total не может быть отрицательным;
- скидка не превышает применимую базу;
- line items хранят amount before/after, quantity, unit price, rule code и безопасное explanation;
- одинаковый input и pricing version дают одинаковый output;
- результат не зависит от текущего времени, кроме переданного `calculatedAt`;
- сервис не читает `process.env` и не обращается к Telegram;
- mutation published rules во время расчёта невозможна.

Не оптимизируй pipeline стратегиями/DSL до появления реальной сложности.

## 7. Рисунки и сложность

На этапе 3 embedded images были только кандидатами. Перед pricing требуется подтверждённый список:

```text
OrderDrawingAssessment
- id
- orderId
- analysisId
- candidateIndex/stableKey
- drawingType: SKETCH | DRAWING
- complexity: SIMPLE | MEDIUM | COMPLEX
- source: AUTOMATIC | ADMIN
- status: PROPOSED | CONFIRMED
- assessedByUserId: nullable
- reason: nullable
- createdAt
- updatedAt
```

Если автоматическая оценка ещё недостоверна:

- она может создать `PROPOSED`;
- invoice draft блокируется до admin `CONFIRMED`;
- администратор видит preview/candidate metadata;
- ручная корректировка требует причины и audit;
- клиент видит количество включённых и оплачиваемых рисунков до принятия quote.

Не выдавай приблизительную сложность за окончательную.

## 8. Скидки и promo

### Скидки

- Volume tiers не пересекаются и имеют понятные inclusive/exclusive границы.
- First-order discount определяется по серверным завершённым/оплаченным заказам согласно утверждённому правилу.
- Порядок stacking хранится в pricing version.
- Изменение скидки не влияет на уже созданный quote/invoice snapshot.

### Promo

Минимальная модель:

```text
PromoCode
- id
- normalizedCode: unique
- status
- discountType: FIXED | PERCENT
- discountValue
- startsAt
- endsAt
- minimumAmountKgs: nullable
- minimumPageCount: nullable
- totalUsageLimit: nullable
- perUserUsageLimit: nullable
- createdAt
- updatedAt

PromoReservation/Redemption
- promoCodeId
- userId
- orderId
- quoteId
- status: RESERVED | REDEEMED | RELEASED
- expiresAt
- createdAt
```

Требования:

- code нормализуется единообразно;
- lookup не раскрывает существование приватных promo лишними деталями;
- лимиты защищены транзакцией от конкурентного превышения;
- quote reservation имеет срок;
- отмена/истечение quote освобождает reservation;
- redemption происходит только на будущей оплате, а не при простом preview расчёта;
- фиксированная скидка не делает total отрицательным.

Не создавай Promo tables, если владелец решил отложить promo: выключенный компонент проще несуществующей сложной логики.

## 9. Срочность и производственная загрузка

Исходное требование запрещает фиксированную срочную доплату без анализа загруженности.

`PricingModule` использует read-only контракт:

```text
CapacityEstimate
- requestedDeadline
- earliestFeasibleCompletion
- estimatedQueuedSeconds
- estimatedOrderSeconds
- confidence
- status: FEASIBLE | REQUIRES_REVIEW | INFEASIBLE | UNAVAILABLE
- calculatedAt
- sourceVersion
```

Пока `ProductionModule` отсутствует:

- не создавай фиктивную очередь;
- production adapter возвращает `UNAVAILABLE`;
- express quote требует ручного admin review;
- администратор может ввести только утверждённую доплату и feasible deadline через типизированную операцию с причиной;
- без review draft invoice не создаётся;
- клиенту не обещается срок автоматически.

Manual surcharge становится отдельным line item с автором, причиной и pricing rule reference. Произвольная скрытая корректировка total запрещена.

## 10. PriceQuote

```text
PriceQuote
- id
- publicId
- orderId
- orderVersion
- documentAnalysisId
- pricingConfigurationVersionId
- tariffVersionId
- status: CALCULATED | REQUIRES_REVIEW | OFFERED | ACCEPTED | EXPIRED | SUPERSEDED
- inputs: immutable JSON snapshot
- breakdown: immutable JSON snapshot
- subtotalKgs
- discountKgs
- totalKgs
- calculatedAt
- offeredAt: nullable
- expiresAt
- acceptedAt: nullable
- checksum
```

Правила:

- quote неизменяем; пересчёт создаёт новый quote;
- новый quote помечает предыдущий актуальный `SUPERSEDED`;
- quote связан с `orderVersion` и analysis;
- любое изменение ценообразующего параметра увеличивает order version и инвалидирует quote;
- `expiresAt` относится к актуальности цены, а не к 10-минутному сроку оплаты;
- клиент принимает только текущий `OFFERED` quote;
- acceptance выполняется транзакционно и идемпотентно;
- breakdown достаточен для объяснения суммы без повторного чтения текущих правил.

## 11. Invoice(DRAFT)

После принятия quote в одной транзакции:

1. Проверить ownership, актуальность quote, order/analysis versions и отсутствие другого активного draft invoice.
2. Перевести quote `OFFERED -> ACCEPTED`.
3. Создать `Invoice(DRAFT)`.
4. Скопировать `amountKgs`, currency, breakdown, inputs, catalog/pricing versions и checksum в `priceSnapshot`.
5. Создать audit event.

Минимальная модель:

```text
Invoice
- id
- publicId: unique
- orderId
- quoteId: unique
- kind: INITIAL
- status: DRAFT
- amountKgs
- currency: KGS
- priceSnapshot
- createdAt
- cancelledAt: nullable
```

На этом этапе отсутствуют:

- `issuedAt`;
- `expiresAt` оплаты;
- payment method;
- card/wallet snapshot;
- `amountUsdt`;
- exchange rate;
- payment attempts.

Этап 5 атомарно дополнит/создаст платежный snapshot и переведёт invoice в `ISSUED`. Если выбранная схема требует всех полей заранее, они должны быть nullable до issuance с DB constraints, зависящими от status.

Draft invoice можно отменить до issuance при изменении заказа. Его price snapshot не редактируется; создаётся новый quote/draft.

## 12. Telegram UX клиента

После анализа документа:

1. Показать доступные тарифы с актуальными названиями и описаниями.
2. Показать готовые/собственные активные почерки.
3. Показать выбор носителя.
4. Для каждой найденной категории предложить доступный инструмент.
5. При необходимости сообщить об ожидании оценки рисунков или срочности.
6. Показать quote:
   - тариф и число страниц;
   - включённые и оплачиваемые рисунки;
   - доплаты;
   - скидки;
   - minimum adjustment;
   - итог KGS;
   - срок действия quote;
   - желаемый срок без ложной гарантии.
7. Кнопки «Подтвердить расчёт», «Изменить параметры», «Отменить».

После принятия сообщить, что расчёт зафиксирован и выбор способа оплаты будет следующим шагом. Не показывать несуществующие реквизиты.

Callback содержит только короткий action и opaque/public entity ID. Сервер заново проверяет user, state, checksum/version и текущий quote.

## 13. Telegram UX администратора

Минимальные разделы:

- «Каталоги» — активировать/деактивировать новые варианты без удаления истории;
- «Прайс» — создать draft, изменить правило, preview diff, validate, publish;
- «Требуют оценки» — рисунки и express feasibility;
- «Контрольный расчёт» — рассчитать fixture без создания invoice.

Все действия:

- защищены серверным admin guard;
- требуют подтверждения для publish/deactivate;
- имеют audit actor/timestamp;
- не позволяют редактировать immutable version;
- безопасны при повторном callback;
- используют Decimal validation и server-side IDs.

Не реализуй bulk import произвольного JSON через Telegram.

## 14. Конкуренция и идемпотентность

Обязательные сценарии:

- две публикации одного pricing draft дают только одну published version;
- quote во время смены active pricing version остаётся привязан к версии, с которой рассчитан;
- два accept callback создают один draft invoice;
- изменение заказа одновременно с accept приводит к безопасному conflict, а не неверному invoice;
- promo limit нельзя превысить параллельными запросами;
- inactive catalog item после расчёта не изменяет существующий quote, но может потребовать operational warning до issuance;
- повторный admin callback не дублирует version/audit;
- failed Telegram notification не откатывает сохранённый quote/invoice;
- истёкший quote нельзя принять.

Используй unique constraints, транзакции, conditional update и optimistic `version`. Process-local locks недостаточны.

## 15. Денежная безопасность

- В TypeScript money передаётся как Decimal/domain value или decimal string, не IEEE-754 `number`.
- В PostgreSQL использовать `numeric/decimal` с документированной precision/scale.
- В Telegram format отделён от calculation.
- Не парсить локализованную строку пользователя как сумму без строгой validation.
- Все значения `>= 0`, кроме явного signed line item discount внутри ограниченного контракта.
- Total вычисляется сервером из line items и дополнительно проверяется перед сохранением.
- Snapshot имеет checksum для обнаружения случайного изменения, но checksum не заменяет DB immutability/authorization.
- Не логировать promo code вместе с user identity и полным order context.

## 16. Тесты

### Unit: pricing table tests

- Base: `pages × pricePerPage`.
- BASIC: все подтверждённые рисунки billable.
- MEDICAL: первые 3 включены только после утверждения правила, остальные billable.
- DRAFTING: первые 5 включены только после утверждения правила, остальные billable.
- Отсутствующая категория не создаёт tool charge.
- Курсив не создаёт tool charge.
- Handwriting coefficient применяется в утверждённой точке pipeline.
- Media charge.
- Volume tiers на точных границах.
- First-order определён серверными facts.
- Promo fixed/percent, minimum conditions, expiry и limits.
- Discount stacking и minimum order.
- Rounding edge cases.
- Total никогда не отрицательный.
- Одинаковый input/version даёт одинаковый breakdown/checksum.
- Неутверждённое правило блокирует расчёт, а не молча даёт ноль.

### Property/invariant tests

- увеличение page count не уменьшает base amount;
- discount не превышает applicable base;
- сумма line items после adjustments равна total;
- serialization/deserialization Decimal не меняет значение;
- published configuration не мутируется;
- quote snapshot достаточно пересчитать/проверить без чтения текущего прайса.

### Integration

- migrations применяются на чистую PostgreSQL;
- одна active tariff/config version;
- использованную version нельзя удалить;
- publish transaction атомарна;
- concurrent promo reservation соблюдает limit;
- order version invalidates stale quote;
- один accepted quote создаёт один draft invoice;
- price snapshot не меняется после публикации нового прайса;
- inactive custom handwriting другого пользователя недоступен;
- Decimal round-trip через Prisma/PostgreSQL точен.

### E2E с fake Telegram

- клиент видит только активные catalog items;
- клиент не может выбрать чужой custom handwriting;
- категории инструментов соответствуют текущему analysis;
- сервер игнорирует подменённую сумму callback;
- quote показывает полный breakdown;
- stale/expired quote отклоняется;
- двойное подтверждение создаёт один draft invoice;
- express без capacity/manual review блокируется;
- клиент не может вызвать admin pricing action;
- администратор публикует новую версию через подтверждение;
- старый draft invoice сохраняет прежнюю сумму;
- платёжные реквизиты и payment actions отсутствуют.

Используй fixtures с явно тестовыми ценами. Не превращай их в production seed.

## 17. Конфигурация и seed

Бизнес-цены не хранить в `.env`.

Допустим bootstrap/seed только для стабильных catalog codes и первоначального ADMIN-created draft. Production pricing version должна публиковаться явным администраторским действием либо отдельной подтверждённой bootstrap-командой.

Seed должен быть:

- идемпотентным;
- безопасным для повторного запуска;
- без удаления пользовательских данных;
- без настоящих promo codes и неутверждённых цен;
- отделённым от migration.

Если Basic `10 KGS/page` создаётся bootstrap-командой, версия остаётся draft до подтверждения администратора вместе с остальными обязательными правилами.

## 18. Документация

После реализации обнови:

- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/business/pricing.md`;
- `docs/business/order-lifecycle.md`;
- `docs/development/environment.md`, если появились технические env;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- отдельный документ с утверждёнными business pricing rules и датой решения владельца.

Не переписывай предварительные требования так, будто неутверждённые цены уже подтверждены.

## 19. Проверка перед завершением

Выполни минимум:

```text
npm run lint
npm run format:check
npm test
npm run test:e2e
npm run build
npm run prisma:generate
npm run prisma:migrate:deploy
git diff --check
```

Отдельно запусти:

- pricing table suite;
- Decimal/invariant tests;
- PostgreSQL concurrency tests для publish, quote acceptance и promo limits;
- migration from clean database;
- fake Telegram e2e;
- проверку отсутствия production цен в исходном коде и `.env`.

Не объявляй этап завершённым, если обязательные бизнес-правила не утверждены, production pricing version не может быть безопасно опубликована или тесты выполнялись только с mock database.

## Критерии завершения

Этап завершён, только если:

1. Каталоги управляются без изменения исходного кода и сохраняют историю версий.
2. Опубликованный прайс неизменяем и проходит строгую server-side validation.
3. Pricing использует только текущий подтверждённый analysis и серверные catalog/facts.
4. Все деньги рассчитываются Decimal-арифметикой.
5. Quote содержит полный immutable input/breakdown/version snapshot.
6. Изменение заказа инвалидирует старый quote.
7. Принятие quote идемпотентно создаёт один `Invoice(DRAFT)`.
8. Новый прайс не меняет существующие quotes и draft invoices.
9. Express без capacity estimate/manual review не получает выдуманную доплату или обещание срока.
10. Административные pricing actions защищены и аудируются.
11. Unit, invariant, PostgreSQL integration и Telegram e2e тесты проходят.
12. Payment method, USDT, реквизиты, receipt и 10-минутный таймер не реализованы.
13. Документация соответствует фактическому коду и принятым бизнес-решениям.

## Формат итогового отчёта

После реализации сообщи только:

- какие модули, migrations и зависимости добавлены;
- какие pricing rules владелец утвердил и какая версия опубликована;
- как устроены Decimal, quote snapshot и draft invoice;
- какие проверки прошли;
- какие компоненты отключены из-за отсутствующих решений;
- что требуется перед этапом 5.

После этого остановись и не начинай оплату без явного разрешения.

## Официальные источники

- [Prisma — Decimal](https://www.prisma.io/docs/orm/prisma-client/special-fields-and-types#working-with-decimal)
- [PostgreSQL numeric types](https://www.postgresql.org/docs/current/datatype-numeric.html)
- [OWASP Transaction Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html)
