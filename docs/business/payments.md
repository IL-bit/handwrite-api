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

Для банковской оплаты обязателен валидный PDF receipt. Для USDT сохраняются сеть TRC20, адрес snapshot, KGS/USDT, rate source/time/method и необязательный TXID. Уникальность TXID можно применять только после нормализации и с учётом отсутствующего значения.

## Подтверждение

В одной транзакции:

1. Блокируется/условно обновляется `PaymentAttempt` в `UNDER_REVIEW`.
2. Проверяется, что invoice не оплачен другой попыткой и сумма допустима.
3. Attempt становится `CONFIRMED`, invoice — `PAID`.
4. Пересчитывается, оплачены ли все обязательные invoices заказа.
5. Записывается audit event и outbox message.

Повторное нажатие тем же администратором безопасно. Конфликтующая попытка получает понятный результат без второго события.

## Отклонение и повтор

Отклонение сохраняет код причины и короткое сообщение, безопасное для клиента. Клиент может отправить новую попытку по действующему invoice. После expiry нужен новый invoice; предыдущая финансовая история не удаляется.

## Истечение и удаление DOCX

Истечение invoice и удаление файла — разные durable jobs. Source удаляется только если заказ не оплачен, нет активного replacement invoice и файл действительно временный. Ошибка удаления повторяется, но не стирает метаданные заказа.

## Фактическая реализация этапа 5

- Безопасная временная review policy: валидный `UNDER_REVIEW`, созданный до `expiresAt`, приостанавливает expiry; после rejection просроченный job ставится повторно. Владелец должен явно подтвердить policy до production.
- Bank flow включается только при серверных реквизитах, размере и retention receipt.
- USDT issuance/evidence выключены: provider, max age, rounding, under/overpayment и достаточность TXID не утверждены. Реализованы typed port, freshness validation и Decimal `KGS_PER_USDT` calculation для fake tests, production adapter не выбран.
- Автоматическая очистка source после initial expiry, refund и blockchain verification выключены. Финансовая история и rejected attempts не удаляются.
- Confirmation атомарно оплачивает один obligation, снимает surcharge hold после оплаты всех obligations и не создаёт production jobs.
