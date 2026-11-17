# Жизненный цикл счёта и платежа

## Счёт

```text
DRAFT -> ISSUED -> PAID
                  |-> EXPIRED
                  |-> CANCELLED
```

`ISSUED` неизменяем: сумма, валюта, USDT rate, реквизиты snapshot и breakdown не редактируются. Исправление требует отмены до оплаты и нового invoice.

10 минут отсчитываются от `issuedAt` до `expiresAt`. Job истечения выполняет условный переход только если invoice всё ещё `ISSUED`. Если payment under review поступил до срока, рекомендуем приостановить автоматическое закрытие до решения администратора; это требует подтверждения владельца.

## Попытка оплаты

```text
SUBMITTED -> UNDER_REVIEW -> CONFIRMED
                         `-> REJECTED
CONFIRMED -> REFUNDED (только отдельной админ-операцией)
```

Для банковской оплаты обязателен валидный PDF receipt. Для USDT обязательны TXID (64 hex, нормализован в нижний регистр) и скриншот перевода (JPEG/PNG/WebP, тип определяется по сигнатуре). В счёте сохраняются сеть TRC20, адрес из snapshot, курс `KGS_PER_USDT`, источник `ADMIN_MANUAL` и время фиксации. TXID уникален среди попыток `UNDER_REVIEW` и `CONFIRMED` (частичный уникальный индекс).

## Источник реквизитов

Реквизиты хранятся в БД: версионируемая таблица `payment_method_configs`. Записи неизменяемы, на метод допускается одна версия `ACTIVE`. Любое изменение, включая вкл/выкл, создаёт новую версию в одной транзакции с проверкой `expectedVersion`. Env-переменные `PAYMENT_CARD_NUMBER`, `PAYMENT_CARD_RECIPIENT` и `USDT_TRC20_WALLET` используются только для однократного bootstrap версии 1 при пустой таблице.

Snapshot счёта читается внутри транзакции `DRAFT → ISSUED`. Формат `instructionVersion: 2`:

```ts
{ method: 'BANK_CARD', cardNumber, recipient?, bankName?, clientNote?, configId, configVersion, instructionVersion: 2 }
{ method: 'USDT_TRC20', network: 'TRC20', walletAddress, clientNote?, configId, configVersion, instructionVersion: 2, …поля курса }
```

Экраны клиента и администратора читают и `instructionVersion: 1` (счета до версионирования), и `2` (`readPaymentDetailsSnapshot`).

Клиент видит способ, только если он доступен сейчас (`getAvailableMethods()`): карта — включена, есть номер и настроены лимит и срок хранения чеков; USDT — включён, есть кошелёк и действующий ручной курс.

## Подтверждение

В одной транзакции:

1. Блокируется/условно обновляется `PaymentAttempt` в `UNDER_REVIEW`.
2. Проверяется, что invoice не оплачен другой попыткой и сумма допустима.
3. Attempt становится `CONFIRMED`, invoice — `PAID`.
4. Пересчитывается, оплачены ли все обязательные invoices заказа.
5. Записывается audit event и outbox message.
6. Если в snapshot счёта есть строка `HANDWRITING_SETUP`, дополнительно пишется outbox `handwriting.setup-paid.v1`: после него подготовка своего шрифта получает `paidAt`, и генерация SFF стартует сама (до этого JSON не создаётся ни ботом, ни worker-ом, ни операторским fallback). Повторные загрузки шаблона после оплаты бесплатны (до лимита).

Повторное нажатие тем же администратором безопасно. Конфликтующая попытка получает понятный результат без второго события.

## Отклонение и повтор

Отклонение сохраняет код причины и короткое сообщение, безопасное для клиента. Клиент может отправить новую попытку по действующему invoice. После expiry нужен новый invoice; предыдущая финансовая история не удаляется.

## Истечение и удаление DOCX

Истечение invoice и удаление файла — разные durable jobs. Source удаляется только если заказ не оплачен, нет активного replacement invoice и файл действительно временный. Ошибка удаления повторяется, но не стирает метаданные заказа.

## Фактическая реализация этапа 5

- Безопасная временная review policy: валидный `UNDER_REVIEW`, созданный до `expiresAt`, приостанавливает expiry; после rejection просроченный job ставится повторно. Владелец должен явно подтвердить policy до production.
- Bank flow включается только при реквизитах в админке, размере и retention receipt.
- USDT включён решением владельца от 15.11.2026: ручной ежедневный курс (`ManualExchangeRateAdapter`), округление вверх до 6 знаков, обязательные TXID и скриншот (см. `approved-payment-rules.md`).
- Автоматическая очистка source после initial expiry, refund и blockchain verification выключены. Финансовая история и rejected attempts не удаляются.
- Confirmation атомарно оплачивает один obligation, снимает surcharge hold после оплаты всех obligations и не создаёт production jobs.
