# Этап 5 — InvoicesModule и PaymentsModule

## Роль

Ты работаешь как Senior/Staff Backend Engineer. Реализуй выпуск неизменяемых счетов и безопасный процесс ручной проверки банковской и USDT TRC20 оплаты.

Не начинай производственную очередь, CompilerModule, генерацию архивов, выдачу и PlotterGatewayModule. Подтверждение оплаты должно только подготовить заказ к следующему этапу, но не запускать производство.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/storage.md`;
- `docs/architecture/events.md`;
- `docs/business/payments.md`;
- `docs/business/order-lifecycle.md`;
- `docs/business/pricing.md`;
- `docs/development/open-questions.md`;
- `docs/development/stage-1-foundation.md`;
- `docs/development/stage-2-users-telegram.md`;
- `docs/development/stage-3-orders-docx.md`;
- `docs/development/stage-4-pricing-invoices.md`;
- фактический код, migrations и тесты предыдущих этапов;
- текущее состояние Git и незакоммиченные изменения.

Не начинай этап 5, если `PriceQuote` и `Invoice(DRAFT)` не реализованы и не покрыты тестами. Не изменяй суммы accepted quote при выпуске счёта.

## Цель

После этапа:

1. Клиент выбирает банковский перевод или USDT TRC20.
2. `Invoice(DRAFT)` атомарно становится неизменяемым `ISSUED`.
3. Для USDT фиксируются курс, KGS/USDT суммы, источник и округление.
4. Клиент получает snapshot реквизитов и 10-минутный срок.
5. Для банковского перевода клиент отправляет безопасно проверенный PDF-чек.
6. Для USDT клиент может отправить TXID и/или подтверждение согласно утверждённому правилу.
7. Администратор подтверждает или отклоняет попытку оплаты.
8. Подтверждение атомарно переводит invoice в `PAID` и заказ в `PAID`, когда оплачены все обязательные счета.
9. Истёкший неоплаченный invoice закрывает initial order и планирует удаление временного DOCX по утверждённой политике.
10. Дополнительная сумма оформляется новым `Invoice(SURCHARGE)`, а не изменением старого счёта.

## Границы этапа

### Входит

- `InvoicesModule`: `DRAFT -> ISSUED -> PAID | EXPIRED | CANCELLED`;
- `PaymentsModule`;
- банковский перевод на карту;
- USDT только в сети TRC20;
- exchange-rate adapter;
- PDF receipt upload и storage;
- необязательный TXID;
- ручная admin review;
- причины отклонения;
- 10-минутный expiry;
- повторные payment attempts;
- surcharge invoices;
- durable jobs/outbox для expiry, уведомлений и cleanup;
- audit, concurrency и security tests.

### Не входит

- QR-оплата;
- банковский API/acquiring;
- автоматическое подтверждение транзакции через blockchain explorer;
- хранение seed phrase/private key;
- перевод средств системой;
- автоматический refund;
- подписки и recurring payments;
- multi-currency кроме KGS base и USDT settlement;
- production queue;
- ZIP-архив заказа;
- бухгалтерская/фискальная интеграция, если владелец отдельно её не потребовал.

## Блокирующие решения владельца

До production-реализации необходимо утвердить:

1. Номер/реквизиты банковской карты и безопасный способ их хранения/обновления.
2. USDT TRC20 wallet address.
3. Источник курса KGS/USDT.
4. Формулу курса, допустимый age ответа, fallback и timeout.
5. Точность и направление округления USDT.
6. Что именно клиент должен успеть за 10 минут: отправить подтверждение или получить admin confirmation.
7. Рекомендуемое правило: своевременный `SUBMITTED/UNDER_REVIEW` приостанавливает expiry до решения администратора.
8. Допустимая недоплата/переплата и порядок её обработки.
9. Обязателен ли PDF receipt для USDT или достаточно TXID.
10. Можно ли повторно выпустить initial invoice после expiry и сколько раз.
11. Срок хранения receipt и финансовой metadata.
12. Правила refund и кто имеет право его фиксировать.
13. Готовые причины отклонения платежа.
14. Нужно ли проверять уникальность TXID глобально и допускается ли один TXID для нескольких invoices.
15. Что происходит с заказом, если surcharge invoice истёк после оплаты initial invoice.

Не придумывай эти правила. Если решение не принято, соответствующий flow остаётся выключенным или блокируется безопасным admin review.

## Архитектурные границы

```text
BotModule
  -> InvoicesApplicationService
       -> Pricing/Quote read contract
       -> ExchangeRatePort
       -> PaymentDetailsProvider
  -> PaymentsApplicationService
       -> StorageModule
       -> InvoicesModule
       -> OrdersModule
       -> Jobs/Outbox

Admin Bot
  -> PaymentReviewService
```

- `InvoicesModule` владеет суммой, payment snapshot, сроком и статусом счёта.
- `PaymentsModule` владеет попытками оплаты и review.
- `OrdersModule` решает, оплачен ли весь заказ, через публичную команду/контракт.
- `PricingModule` не подтверждает платежи и не меняет существующий invoice.
- `BotModule` не выполняет денежную логику и не читает Prisma напрямую.
- Exchange-rate provider и storage являются инфраструктурными adapter-ами.

Не создавай отдельную strategy hierarchy для двух методов оплаты, если достаточно двух явных веток с общим контрактом выпуска.

## Предлагаемая структура

Создавай только используемые файлы:

```text
src/modules/
  invoices/
    invoices.module.ts
    invoices.service.ts
    invoice-state.ts
    payment-details.provider.ts
    dto/
    invoices.service.spec.ts

  payments/
    payments.module.ts
    payments.service.ts
    payment-review.service.ts
    payment-state.ts
    receipt-validator.service.ts
    exchange-rate/
      exchange-rate.port.ts
      <provider>.adapter.ts
    dto/
    payments.service.spec.ts
```

Если `InvoicesModule` уже создан на этапе 4, расширяй его без дублирования. Receipt validation может переиспользовать безопасные streaming/storage primitives этапа 3, но не DOCX-specific validator.

## 1. Состояния счёта

```text
DRAFT -> ISSUED -> PAID
  |         |       `-> REFUNDED      # только если правило утверждено
  |         |-> EXPIRED
  |         `-> CANCELLED
  `-> CANCELLED
```

Правила:

- `DRAFT` не имеет платёжных реквизитов и payment expiry;
- `ISSUED` полностью неизменяем по сумме, валюте, breakdown, payment method, rate и реквизитам;
- изменить payment method можно только отменой неоплаченного invoice и выпуском replacement invoice из того же accepted quote/snapshot;
- `PAID` нельзя отменить обычной операцией;
- refund — отдельный audit operation, не возврат статуса в `ISSUED`;
- повторный transition возвращает идемпотентный результат или понятный conflict;
- invoice status не заменяет payment attempt status.

### Replacement invoice

Если клиент меняет способ оплаты или invoice истёк:

- старый invoice сохраняется;
- создаётся новый invoice с `replacesInvoiceId`;
- amount KGS и price snapshot копируются без пересчёта, если accepted quote ещё допустим по бизнес-правилу;
- USDT rate фиксируется заново только для нового invoice;
- одновременно допускается один активный invoice одной обязанности;
- `quoteId` не должен иметь простой unique constraint, запрещающий replacement; используй partial unique/active obligation constraint.

## 2. Модель Invoice

Расширь draft invoice полями:

```text
Invoice
- id
- publicId
- orderId
- quoteId
- kind: INITIAL | SURCHARGE
- obligationKey
- status
- replacesInvoiceId: nullable
- paymentMethod: BANK_CARD | USDT_TRC20, nullable до issuance
- amountKgs
- amountUsdt: nullable
- exchangeRate: nullable
- exchangeRateSource: nullable
- exchangeRateObservedAt: nullable
- exchangeRateFixedAt: nullable
- exchangeRateRounding: nullable
- paymentDetailsSnapshot: nullable до issuance
- priceSnapshot
- issuedAt: nullable
- expiresAt: nullable
- paidAt: nullable
- cancelledAt: nullable
- refundedAt: nullable
- version
- createdAt
- updatedAt
```

DB check constraints должны обеспечивать:

- `ISSUED` имеет method, issuedAt, expiresAt и payment details;
- USDT invoice имеет положительные amountUsdt/rate, source и rate timestamps;
- BANK_CARD invoice не имеет USDT-полей;
- `expiresAt > issuedAt`;
- `PAID` имеет `paidAt`;
- суммы положительны;
- поля snapshot не меняются после issuance на уровне сервиса и тестов.

`obligationKey` идентифицирует финансовое обязательство, например `INITIAL:{orderId}` или `SURCHARGE:{adjustmentId}`. Replacement invoices разделяют один obligation key; оплачивается только один из них.

## 3. Выпуск счёта

Клиент выбирает метод оплаты для текущего `Invoice(DRAFT)`.

В одной транзакции/операции выпуска:

1. Проверить ownership, order state, accepted quote и актуальность draft.
2. Проверить отсутствие оплаченного/активного replacement по obligation key.
3. Загрузить реквизиты сервером.
4. Для USDT получить и валидировать свежий курс до транзакции, затем передать immutable rate input.
5. Рассчитать amountUsdt Decimal-арифметикой по утверждённому rounding rule.
6. Зафиксировать payment details snapshot.
7. Установить `issuedAt` и `expiresAt = issuedAt + 10 minutes` по server clock.
8. Условно перевести `DRAFT -> ISSUED`.
9. Создать expiry job и audit/outbox message в той же транзакции.
10. После commit отправить реквизиты через Telegram.

Если Telegram-ответ не отправился, invoice остаётся `ISSUED`; уведомление повторяется job-ом, но invoice и курс не создаются повторно.

Не вызывай внешний rate provider внутри долгой DB transaction.

## 4. Payment details snapshot

### Банковская карта

Snapshot содержит только необходимые клиенту реквизиты:

```text
method
masked/display card number или утверждённый номер
recipient display name, если разрешено
payment instruction version
```

Если полный номер необходим клиенту, он хранится как secret/config value с минимальным доступом и выводится только в целевом Telegram-сообщении. Не логировать и не помещать в audit metadata.

Описание перевода может рекомендовать:

- сумму;
- public order/invoice ID;
- Telegram username только если он существует.

Не считать описание перевода механизмом безопасности.

### USDT TRC20

Snapshot содержит:

```text
network: TRC20
wallet address
amountKgs
amountUsdt
exchangeRate
rate source
rate observed/fixed time
rounding rule
invoice public ID
```

Явно предупреждай, что перевод через другую сеть может быть потерян. Backend никогда не хранит private key, seed phrase или право отправки средств.

## 5. ExchangeRatePort

Контракт возвращает:

```text
base: KGS
quote: USDT
rate
source
observedAt
fetchedAt
providerRequestId: nullable
```

Требования:

- HTTPS и короткий timeout;
- строгая schema validation ответа;
- Decimal parsing из строки;
- rate > 0 и не старше утверждённого age;
- ограниченные retries только для временных ошибок;
- provider error не выдаётся клиенту целиком;
- отсутствие курса блокирует USDT issuance, но не банковский метод;
- fallback provider используется только по утверждённой политике и сохраняется как фактический source;
- никаких «последних известных» курсов без max age;
- tests используют fake provider, не реальный internet.

Не добавляй несколько provider adapters «на будущее». Реализуй один выбранный источник и fake.

## 6. Расчёт USDT

Формула зависит от формата rate source и должна быть названа явно, например:

```text
KGS_PER_USDT: amountUsdt = amountKgs / rate
USDT_PER_KGS: amountUsdt = amountKgs × rate
```

Запрещено хранить двусмысленное поле `exchangeRate` без `rateConvention`.

Требования:

- только Decimal;
- scale USDT утверждается владельцем;
- rounding direction утверждается владельцем;
- итоговая сумма и формула покрыты boundary tests;
- amountUsdt после issuance не меняется;
- рыночное изменение курса не влияет на выпущенный invoice;
- replacement invoice получает новый курс.

## 7. Срок оплаты

`expiresAt` вычисляется server-side от `issuedAt`. Клиентский таймер — только отображение; source of truth находится в БД.

Expiry job:

1. Загружает invoice с блокировкой/условным update.
2. Проверяет `status == ISSUED` и `expiresAt <= now`.
3. Проверяет payment attempts по утверждённому правилу.
4. Переводит invoice в `EXPIRED` только один раз.
5. Для initial obligation вызывает переход заказа/cleanup policy.
6. Создаёт audit/outbox notification в той же транзакции.

### Рекомендуемая политика review

Если клиент отправил валидное подтверждение до `expiresAt`:

- attempt становится `UNDER_REVIEW`;
- expiry invoice приостанавливается до admin decision;
- admin confirmation после 10 минут допустим;
- при rejection после срока invoice становится `EXPIRED` или требует replacement по утверждённому правилу.

Эта политика должна быть подтверждена владельцем. Нельзя считать честную оплату просроченной только потому, что администратор не успел открыть чек, если владелец согласен с рекомендацией.

Jobs используют UTC и database/server clock, а не timezone клиента.

## 8. PaymentAttempt

```text
PaymentAttempt
- id
- publicId
- invoiceId
- method
- status: SUBMITTED | UNDER_REVIEW | CONFIRMED | REJECTED | REFUNDED
- receiptFileId: nullable
- transactionHash: nullable
- submittedAmount: nullable
- submittedCurrency: nullable
- submittedAt
- reviewedByUserId: nullable
- reviewedAt: nullable
- rejectionReasonCode: nullable
- rejectionMessage: nullable
- version
- createdAt
- updatedAt
```

Правила:

- method должен совпадать с invoice;
- попытка принимается только для активного invoice и до срока либо по утверждённой grace/review policy;
- один receipt/TXID может относиться только к одной активной попытке согласно утверждённым правилам;
- отклонённая попытка не удаляется;
- новый attempt допускается только если invoice ещё активен;
- клиент не может менять attempt после `UNDER_REVIEW`;
- submitted amount не считается истинным фактом без admin verification;
- клиент не передаёт status/reviewer/reason code.

## 9. Банковский PDF-чек

Используй streaming и `StorageModule` этапа 3.

До скачивания:

- принять только Telegram document;
- проверить size limit;
- extension `.pdf` и declared MIME считать недоверенными;
- привязать upload к конкретному invoice пользователя;
- запретить receipt для чужого/неактивного invoice.

После скачивания:

- проверить PDF signature `%PDF-`;
- проверить, что parser открывает структуру;
- ограничить число страниц, object count, decompressed streams и общий размер;
- не исполнять JavaScript, embedded files, launch actions и external references;
- вычислить SHA-256;
- сохранить в private object storage под server-generated key;
- не использовать исходное имя в пути;
- при доступном безопасном malware scanner применять quarantine до review;
- не извлекать и не логировать полный текст receipt без необходимости.

Receipt содержит финансовые и персональные данные. Signed URL выдаётся только администратору после server-side authorization и имеет короткий TTL. Клиенту не возвращается storage key.

Если PDF невалиден, object удаляется/карантинируется, attempt не становится `UNDER_REVIEW`, клиент получает безопасную причину.

## 10. USDT-подтверждение

На первом этапе подтверждение остаётся ручным.

- Принимать TXID как необязательную строго валидированную строку ожидаемого формата TRON transaction hash после проверки официального формата.
- Нормализовать регистр согласно формату.
- Не принимать explorer URL вместо TXID без парсинга allowlisted host.
- Не считать валидный формат доказательством оплаты.
- Администратор вручную сверяет network, wallet, amount, confirmations и отсутствие повторного использования.
- Не делать запрос к произвольному URL, предоставленному клиентом.
- Если blockchain API не утверждён, не реализовывать автоматическую проверку.

Глобальная/частичная уникальность непустого TXID должна соответствовать утверждённому правилу и реализовываться DB constraint, где возможно.

## 11. Admin review

Административный Telegram-раздел «Оплаты» показывает:

- invoice public ID и order public ID;
- метод;
- ожидаемую сумму и валюту;
- submitted amount, если клиент его указал;
- время issuance/submission/expiry;
- receipt через короткоживущий защищённый доступ или безопасную Telegram-пересылку;
- TXID;
- предыдущие attempts;
- кнопки `CONFIRM`, `REJECT`, `BACK`.

Перед подтверждением показать отдельный confirmation screen с суммой и invoice ID. Callback не содержит сумму или роль.

Все review actions:

- повторно проверяют admin ID/role;
- проверяют актуальный attempt/invoice state;
- используют version/idempotency key;
- записывают reviewer и timestamp;
- не позволяют администратору подтверждать собственным клиентским callback;
- применяют правило «четырёх глаз» к заказам, созданным с аккаунта самого администратора: `PaymentReviewService.confirm/reject` без явного `allowSelfReview: true` отклоняют такую оплату с `ForbiddenException(PAYMENT_SELF_REVIEW_FORBIDDEN)`. Флаг передаёт только бот и только при `PAYMENT_SELF_REVIEW_POLICY=ALLOW_WITH_CONFIRMATION` (default, пока администратор один) после второго подтверждения на экране самопроверки; аудит получает `metadata.selfReview: true`. При `FORBID` кнопки решения для своей оплаты не показываются (см. `docs/operations/payments.md`);
- не раскрывают receipt другим пользователям;
- не выполняют переход только из-за видимости кнопки.

## 12. Атомарное подтверждение

В одной DB transaction:

1. Условно заблокировать `PaymentAttempt(UNDER_REVIEW)`.
2. Загрузить invoice и проверить `ISSUED`/review grace policy.
3. Убедиться, что obligation ещё не оплачен другой попыткой/replacement invoice.
4. Проверить method и обязательные evidence fields.
5. Перевести attempt в `CONFIRMED`.
6. Перевести invoice в `PAID`, установить `paidAt`.
7. Отменить другие active replacement invoices/attempts того же obligation безопасным статусом.
8. Проверить все обязательные obligations заказа.
9. Если оплачены — вызвать публичный transition заказа `AWAITING_PAYMENT -> PAID`.
10. Зафиксировать `OrderEvent`, audit и outbox notifications.

Внешние Telegram/storage/rate API внутри транзакции не вызываются.

Две параллельные confirmation операции должны привести ровно к одному `PAID` и одному бизнес-событию.

## 13. Отклонение

Причины имеют стабильный code и безопасный клиентский текст, например:

```text
UNREADABLE_RECEIPT
AMOUNT_MISMATCH
WRONG_RECIPIENT
WRONG_NETWORK
TRANSACTION_NOT_FOUND
TRANSACTION_ALREADY_USED
OTHER
```

`OTHER` требует короткого сообщения администратора с ограничением длины и без чувствительных данных.

Отклонение:

- не удаляет attempt/receipt немедленно;
- не меняет amount invoice;
- допускает новую попытку только по действующему invoice;
- после expiry следует утверждённому replacement policy;
- отправляет клиенту причину после commit;
- безопасно повторяется.

## 14. Дополнительные счета

Initial invoice никогда не изменяется после issuance/paid.

Surcharge flow:

1. Утверждённое изменение создаёт `PricingAdjustment` или новый quote типа surcharge с line-item breakdown.
2. Клиент видит причину и сумму доплаты.
3. После согласия создаётся `Invoice(DRAFT, SURCHARGE)` с уникальным obligation key.
4. Далее применяется обычный issuance/payment flow.
5. Заказ получает `paymentHold`, пока обязательный surcharge не оплачен.
6. Производство в будущем проверяет отсутствие unpaid mandatory obligations.

Запрещено:

- создавать произвольную сумму без pricing/admin adjustment record;
- менять `Order.totalPrice` как единственный источник истины;
- считать initial payment отменённым из-за surcharge;
- продолжать производство при обязательной неоплаченной доплате.

На этапе 5 достаточно инфраструктуры surcharge и одного тестового admin-approved сценария. Автоматическая оценка дополнительных рисунков остаётся соответствующему бизнес-этапу.

## 15. Состояние заказа

Рекомендуемые переходы этапа:

```text
CONFIGURING --issue initial invoice--> AWAITING_PAYMENT
AWAITING_PAYMENT --all obligations paid--> PAID
AWAITING_PAYMENT --initial invoice expired--> EXPIRED
PAID --mandatory surcharge created--> PAID + paymentHold
PAID + paymentHold --surcharge paid--> PAID without hold
```

Не возвращай заказ из `PAID` в `AWAITING_PAYMENT` из-за surcharge: это теряет факт основной оплаты. Используй отдельный hold/обязательства.

Переход в `EXPIRED` относится к initial invoice. Истечение surcharge после основной оплаты требует отдельного решения владельца и не должно удалять оплаченный source автоматически.

## 16. Очистка временного DOCX

После expiry initial invoice durable job может удалить временный source только если:

- order не имеет оплаченного initial obligation;
- нет active replacement invoice;
- нет своевременно submitted attempt under review;
- file всё ещё временный/current согласно storage policy;
- cleanup policy подтверждена владельцем.

В одной транзакции планируется deletion job и сохраняется audit. Сам storage delete выполняется после commit и идемпотентно.

Удаляется object, но сохраняются:

- order metadata;
- invoice/payment attempt metadata;
- checksums;
- события и причины;
- минимальная финансовая история согласно retention policy.

Ошибка удаления не должна менять финансовый status и должна повторяться отдельно.

## 17. Durable jobs и outbox

Минимальные типы:

```text
EXPIRE_INVOICE
SEND_INVOICE_MESSAGE
SEND_PAYMENT_REVIEW_NOTIFICATION
SEND_PAYMENT_RESULT_NOTIFICATION
DELETE_TEMPORARY_ORDER_FILE
RELEASE_PROMO_RESERVATION
```

Требования:

- job создаётся в той же transaction, что и бизнес-переход;
- idempotency key уникален по invoice/attempt/action;
- lease и retry переживают restart;
- permanent validation errors не повторяются бесконечно;
- last error хранит безопасный code, не receipt/token/card data;
- failed notifications видны администратору, но не откатывают payment confirmation;
- обработанные jobs очищаются по документированной retention policy.

Не добавляй Redis/BullMQ без измеренной необходимости.

## 18. Refund record

Если владелец требует учёт возврата на этом этапе, backend только фиксирует ручной факт:

```text
Refund
- id
- invoiceId
- paymentAttemptId
- amount
- currency
- reasonCode
- externalReference: nullable
- status: RECORDED
- recordedByUserId
- recordedAt
```

Система не отправляет деньги. Нельзя переводить invoice обратно в unpaid. Частичный refund требует отдельного утверждённого правила; без него разрешён только полный либо функция выключена.

## 19. Безопасность и приватность

- Все client operations проверяют ownership invoice/order.
- Все admin operations проверяют server-side admin ID/role.
- Public invoice ID непредсказуем, но не заменяет authorization.
- Card/wallet/rate provider credentials проходят redaction.
- Не логировать receipt content, полный card number, wallet вместе с user identity, TXID вместе с полным профилем, signed URLs и Telegram download URL.
- Receipt bucket/prefix приватный.
- Signed URL короткоживущий и одноцелевой, где provider позволяет.
- DTO запрещают лишние поля.
- Message/callback lengths ограничены.
- Rate limiting применяется к issuance, receipt upload и admin actions.
- Ошибки provider/storage/Prisma клиенту не раскрываются.
- Все денежные и state-changing callbacks требуют повторной server-side проверки current version.
- Не принимать URL клиента для скачивания receipt или проверки транзакции.

## 20. Тесты

### Unit

- invoice state transitions;
- replacement rules;
- KGS/USDT formula и rounding boundaries;
- rate freshness/schema validation;
- payment details snapshot;
- expiry decision для no-attempt/under-review/rejected cases;
- receipt metadata/signature validation;
- rejection reason mapping;
- surcharge obligation/hold;
- cleanup eligibility;
- публичные ошибки не содержат internals.

### Integration с PostgreSQL

- migrations на чистой БД;
- DB check constraints по status-dependent fields;
- один active invoice на obligation;
- два concurrent issuance создают один `ISSUED`;
- два concurrent confirmations дают один `PAID` и одно событие;
- replacement не может оплатить уже paid obligation;
- under-review attempt защищён от expiry согласно утверждённой политике;
- expiry job идемпотентен;
- surcharge hold снимается только после оплаты;
- outbox/job создаются атомарно;
- TXID uniqueness, если правило утверждено;
- Decimal round-trip точен.

### Storage/PDF integration

- валидный PDF сохраняется с checksum;
- переименованный не-PDF отклоняется;
- oversized/corrupted/active-content fixture обрабатывается безопасно;
- другой пользователь не получает receipt;
- delete/quarantine retry работает;
- production key не содержит исходного filename.

### E2E с fake Telegram/rate/storage

- клиент выбирает BANK_CARD и получает фиксированные реквизиты/expiry;
- клиент выбирает USDT и получает зафиксированную сумму/курс/TRC20;
- подмена amount/method в callback отклоняется;
- банковский PDF создаёт `UNDER_REVIEW`;
- USDT TXID создаёт attempt по утверждённому правилу;
- клиент не видит чужой invoice;
- клиент не может подтвердить свою оплату;
- администратор подтверждает/отклоняет attempt;
- повторный admin callback не дублирует оплату;
- timely under-review attempt не истекает согласно решению владельца;
- неоплаченный invoice истекает и планирует cleanup;
- смена метода создаёт replacement, старый invoice остаётся в истории;
- новый рыночный курс не меняет issued invoice;
- notification failure не откатывает `PAID`;
- production job не создаётся.

### Security tests

- IDOR invoice/receipt;
- callback tampering;
- malformed Decimal/TXID;
- PDF parser limits;
- logs redaction;
- duplicate Telegram update;
- race confirm/expire;
- race reject/confirm;
- rate provider timeout/invalid response;
- storage failure после download.

Автоматические тесты не используют реальные банковские реквизиты, wallet, rate API, Telegram или production bucket.

## 21. Конфигурация

Добавь только утверждённые значения:

```env
PAYMENT_CARD_NUMBER=
PAYMENT_CARD_RECIPIENT=
USDT_TRC20_WALLET=

EXCHANGE_RATE_PROVIDER=
EXCHANGE_RATE_API_URL=
EXCHANGE_RATE_API_KEY=
EXCHANGE_RATE_TIMEOUT_MS=
EXCHANGE_RATE_MAX_AGE_SECONDS=

INVOICE_PAYMENT_WINDOW_SECONDS=600
PAYMENT_RECEIPT_MAX_SIZE_BYTES=
PAYMENT_RECEIPT_RETENTION_DAYS=
PAYMENT_SELF_REVIEW_POLICY=ALLOW_WITH_CONFIRMATION
```

Требования:

- secrets/реквизиты валидируются при включённом payment method;
- card/wallet format проходит строгую validation;
- production не запускает включённый метод без его реквизитов;
- API key и card details скрываются в logs/config errors;
- payment window можно конфигурировать для тестов через clock/config, но production default соответствует утверждённым 10 минутам;
- бизнес-правила rounding/underpayment/refund предпочтительно версионируются в pricing/payment configuration, а не меняются молча через env;
- `.env.example` содержит только placeholders.
- `PAYMENT_SELF_REVIEW_POLICY` (`FORBID` | `ALLOW_WITH_CONFIRMATION`, default `ALLOW_WITH_CONFIRMATION`) решает, может ли единственный администратор проверить оплату заказа, созданного с его же аккаунта; неизвестное значение — ошибка валидации.

Не хранить private key, seed phrase и секреты кошелька: backend должен знать только публичный receiving address.

## 22. Документация

После реализации обнови:

- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/events.md`;
- `docs/architecture/storage.md`;
- `docs/business/payments.md`;
- `docs/business/order-lifecycle.md`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- ADR выбранного exchange-rate provider и policy, если решение существенно и долгоживущее;
- отдельную запись утверждённых payment rules с датой решения владельца.

Не помещай реальные реквизиты в документацию.

## 23. Проверка перед завершением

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

- PostgreSQL concurrency tests `confirm/confirm`, `confirm/expire`, `reject/confirm`;
- fake exchange-rate contract tests;
- PDF/storage security tests;
- fake Telegram payment flow;
- migration from clean database;
- secret scan tracked files;
- проверку системных часов/timezone assumptions через fake clock.

Не объявляй этап завершённым, если реальные payment rules не утверждены, atomic confirmation не проверено на PostgreSQL или receipt security тестировалась только по расширению файла.

## Критерии завершения

Этап завершён, только если:

1. Draft invoice выпускается один раз с immutable payment snapshot.
2. BANK_CARD и USDT TRC20 используют только серверные реквизиты.
3. USDT amount/rate/source/rounding фиксируются и не меняются.
4. 10-минутный expiry выполняется durable job-ом и безопасен при повторе.
5. Своевременная попытка оплаты обрабатывается по явно утверждённой review policy.
6. PDF receipt проходит streaming, size, signature, structure и authorization проверки.
7. Admin confirmation атомарно и идемпотентно оплачивает ровно одно obligation.
8. Полностью оплаченный заказ переходит в `PAID` без запуска производства.
9. Отклонённые и replacement attempts сохраняют историю.
10. Surcharge создаётся отдельным invoice и не меняет initial invoice.
11. Cleanup не удаляет оплаченный source или файл с active replacement/review.
12. Секреты, реквизиты и receipt content не попадают в логи/репозиторий.
13. Unit, PostgreSQL concurrency, storage/PDF и Telegram e2e тесты проходят.
14. Документация соответствует фактическим payment rules.
15. Production/Compiler/Archive модули не начаты.

## Формат итогового отчёта

После реализации сообщи только:

- какие модули, migrations и зависимости добавлены;
- какие payment/review/rounding rules утверждены;
- какой rate provider выбран;
- как проверяется PDF и защищается receipt;
- какие concurrency/security проверки прошли;
- что осталось заблокировано;
- какие решения нужны перед этапом 6.

После этого остановись и не начинай Compiler/production без явного разрешения.

## Официальные источники

- [Telegram Bot API](https://core.telegram.org/bots/api)
- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [OWASP Transaction Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html)
- [TRON developer documentation](https://developers.tron.network/)
- [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
